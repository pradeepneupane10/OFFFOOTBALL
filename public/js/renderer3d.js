import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { SKIN_TONES, HAIR_COLORS, PLAY_STYLES } from '/shared/presets.js';

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export class StadiumRenderer {
  constructor(canvas, nameplateContainer) {
    this.canvas = canvas;
    this.nameplateContainer = nameplateContainer;

    this.isMobileGpu = window.matchMedia?.('(pointer: coarse)')?.matches || window.innerWidth < 900;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !this.isMobileGpu,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.isMobileGpu ? 1.65 : 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    // Reusable scratch math objects (ZERO per-frame GC allocations -> silky 60 FPS on mobile!)
    this._tmpAxis = new THREE.Vector3();
    this._tmpQuat = new THREE.Quaternion();
    this._tmpProj = new THREE.Vector3();
    this._tmpDummy = new THREE.Object3D();
    this._tmpPos = new THREE.Vector3();
    this._tmpLook = new THREE.Vector3();

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.5, 420);

    this.cameraModes = ['tele', 'coop', 'pro'];
    this.cameraModeIndex = 0;
    this.stadiumTime = 'night';
    this.myTeamIndex = 0;

    // Camera smooth state
    this.camLookTarget = new THREE.Vector3(0, 0.5, 0);
    this.camPosCurrent = new THREE.Vector3(0, 26, 36);
    this.shakeIntensity = 0;

    // Blender-authored sculpted 3D footballer GLB template
    this.playerTemplate = null;
    this.templateLoaded = false;
    this._loadBlenderFootballerModel();

    // World groups
    this.stadiumGroup = new THREE.Group();
    this.scene.add(this.stadiumGroup);

    this.playerMeshes = new Map();
    this.builtPitchKey = '';
    this.builtRosterKey = '';

    // Crowd instanced mesh
    this.crowdMesh = null;
    this.crowdBaseMatrices = [];
    this.crowdExcitement = 0;

    // Rippling nets & flags
    this.netMeshes = [];
    this.cornerFlags = [];
    this.ledBoardMat = null;
    this.ledBannerCanvas = null;
    this.ledBannerCtx = null;
    this.ledBannerTexture = null;
    this.ledGoalTimer = 0;

    // Active player & next-switch ground rings
    this.activeRing = null;
    this.activeArrow = null;
    this.nextSwitchRing = null;
    this.oppRing = null;

    // Penalty Shootout 3D Aim Reticle & GK Dive Target
    this.penaltyAimGroup = null;
    this.penaltyAimRingMat = null;
    this.penaltyGkTarget = null;
    this.penaltyGkTargetMat = null;

    // Ball + shadow + shot trail
    this.ballMesh = null;
    this.ballShadow = null;
    this.ballTrailPoints = [];
    this.ballTrailLine = null;
    this.ballInterp = { x: 0, y: 0.24, z: 0, vx: 0, vy: 0, vz: 0 };

    // Lights
    this.hemiLight = null;
    this.sunLight = null;

    this._initLights();
    this._initBall();
    this._initCursors();

    this._onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };
    window.addEventListener('resize', this._onResize);
  }

  _loadBlenderFootballerModel() {
    const loader = new GLTFLoader();
    loader.load(
      '/assets/models/footballer.glb',
      (gltf) => {
        this.playerTemplate = gltf.scene;
        this.playerTemplate.traverse((obj) => {
          if (obj.isMesh) {
            obj.castShadow = true;
            obj.receiveShadow = false;
          }
        });
        this.templateLoaded = true;
        // Force clean swap from any early placeholder to the sculpted Blender model
        this.builtRosterKey = '';
      },
      undefined,
      (err) => {
        console.warn('Could not load Blender footballer.glb, using fallback rig:', err);
      }
    );
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    this.renderer.dispose();
  }

  setMyTeam(teamIdx) {
    this.myTeamIndex = teamIdx === 1 ? 1 : 0;
  }

  setStadiumTime(mode) {
    this.stadiumTime = mode === 'day' ? 'day' : 'night';
    this._applyLightingMood();
  }

  cycleCamera() {
    this.cameraModeIndex = (this.cameraModeIndex + 1) % this.cameraModes.length;
    return this.getCameraModeLabel();
  }

  getCameraModeLabel() {
    const m = this.cameraModes[this.cameraModeIndex];
    return m === 'tele' ? 'Broadcast Tele' : m === 'coop' ? 'Co-op Wide' : 'End-to-End Pro';
  }

  triggerCameraShake(amount = 0.55) {
    this.shakeIntensity = Math.max(this.shakeIntensity, amount);
  }

  triggerGoalFlash(teamName, colorHex) {
    this.crowdExcitement = 1.0;
    this.ledGoalTimer = 3.6;
    this.triggerCameraShake(0.85);
    this._drawLedBanner(`GOOOAL!!  ${teamName.toUpperCase()}  •  OFFICE FC  •  GOOOAL!!`, colorHex || '#00f5a0');
  }

  _initLights() {
    this.hemiLight = new THREE.HemisphereLight(0xbbe0ff, 0x1a381d, 0.78);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff6e5, 1.65);
    this.sunLight.position.set(28, 56, 32);
    this.sunLight.castShadow = true;
    const shadowRes = this.isMobileGpu ? 1024 : 2048;
    this.sunLight.shadow.mapSize.width = shadowRes;
    this.sunLight.shadow.mapSize.height = shadowRes;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 180;
    const d = 66;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);

    const rimLight = new THREE.DirectionalLight(0x88c0ff, 0.58);
    rimLight.position.set(-34, 38, -28);
    this.scene.add(rimLight);

    this._applyLightingMood();
  }

  _applyLightingMood() {
    if (this.stadiumTime === 'day') {
      this.scene.background = new THREE.Color(0x5fa6e8);
      this.scene.fog = new THREE.Fog(0x73b3ec, 115, 290);
      this.hemiLight.color.setHex(0xdff2ff);
      this.hemiLight.groundColor.setHex(0x2a5229);
      this.hemiLight.intensity = 0.95;
      this.sunLight.color.setHex(0xfff5dc);
      this.sunLight.intensity = 1.75;
    } else {
      this.scene.background = new THREE.Color(0x071020);
      this.scene.fog = new THREE.Fog(0x081326, 105, 275);
      this.hemiLight.color.setHex(0x84b9ff);
      this.hemiLight.groundColor.setHex(0x133019);
      this.hemiLight.intensity = 0.78;
      this.sunLight.color.setHex(0xf7faff);
      this.sunLight.intensity = 1.68;
    }
  }

  _createBallTexture() {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 256, 128);

    const accents = ['#111827', '#00d4ff', '#111827', '#1e293b'];
    for (let y = 16; y < 128; y += 36) {
      for (let x = 16; x < 256; x += 44) {
        const ox = (Math.floor(y / 36) % 2) * 22;
        ctx.fillStyle = accents[(x + y) % accents.length];
        ctx.beginPath();
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * Math.PI * 2 - Math.PI / 2;
          const px = x + ox + Math.cos(a) * 11;
          const py = y + Math.sin(a) * 11;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _initBall() {
    const geo = new THREE.SphereGeometry(0.26, 20, 16);
    const mat = new THREE.MeshStandardMaterial({
      map: this._createBallTexture(),
      roughness: 0.34,
      metalness: 0.08,
    });
    this.ballMesh = new THREE.Mesh(geo, mat);
    this.ballMesh.castShadow = true;
    this.scene.add(this.ballMesh);

    const shGeo = new THREE.CircleGeometry(0.32, 16);
    const shMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.42, depthWrite: false });
    this.ballShadow = new THREE.Mesh(shGeo, shMat);
    this.ballShadow.rotation.x = -Math.PI / 2;
    this.ballShadow.position.y = 0.02;
    this.scene.add(this.ballShadow);

    const trailGeo = new THREE.BufferGeometry();
    const positions = new Float32Array(18 * 3);
    trailGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const trailMat = new THREE.LineBasicMaterial({
      color: 0x38f2ff,
      transparent: true,
      opacity: 0.55,
    });
    this.ballTrailLine = new THREE.Line(trailGeo, trailMat);
    this.ballTrailLine.frustumCulled = false;
    this.scene.add(this.ballTrailLine);
  }

  _initCursors() {
    const ringGeo = new THREE.RingGeometry(0.68, 0.92, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x00f5a0,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.activeRing = new THREE.Mesh(ringGeo, ringMat);
    this.activeRing.rotation.x = -Math.PI / 2;
    this.activeRing.position.y = 0.03;
    this.scene.add(this.activeRing);

    const triShape = new THREE.Shape();
    triShape.moveTo(1.38, 0);
    triShape.lineTo(0.95, 0.28);
    triShape.lineTo(0.95, -0.28);
    triShape.closePath();
    const triGeo = new THREE.ShapeGeometry(triShape);
    this.activeArrow = new THREE.Mesh(
      triGeo,
      new THREE.MeshBasicMaterial({ color: 0x00f5a0, side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthWrite: false })
    );
    this.activeArrow.rotation.x = -Math.PI / 2;
    this.activeArrow.position.y = 0.035;
    this.scene.add(this.activeArrow);

    this.nextSwitchRing = new THREE.Mesh(
      new THREE.RingGeometry(0.58, 0.74, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.36, depthWrite: false })
    );
    this.nextSwitchRing.rotation.x = -Math.PI / 2;
    this.nextSwitchRing.position.y = 0.025;
    this.scene.add(this.nextSwitchRing);

    this.oppRing = new THREE.Mesh(
      new THREE.RingGeometry(0.66, 0.86, 28),
      new THREE.MeshBasicMaterial({ color: 0xff4d6d, side: THREE.DoubleSide, transparent: true, opacity: 0.72, depthWrite: false })
    );
    this.oppRing.rotation.x = -Math.PI / 2;
    this.oppRing.position.y = 0.028;
    this.scene.add(this.oppRing);

    // Penalty Shootout 3D Aim Reticle
    this.penaltyAimGroup = new THREE.Group();
    this.penaltyAimRingMat = new THREE.MeshBasicMaterial({
      color: 0x00f5a0,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.94,
      depthTest: false,
    });
    const aimOuter = new THREE.Mesh(new THREE.RingGeometry(0.30, 0.40, 32), this.penaltyAimRingMat);
    const aimInner = new THREE.Mesh(new THREE.CircleGeometry(0.08, 16), this.penaltyAimRingMat);
    const crossH = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.05), this.penaltyAimRingMat);
    const crossV = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.95), this.penaltyAimRingMat);
    this.penaltyAimGroup.add(aimOuter, aimInner, crossH, crossV);
    this.penaltyAimGroup.rotation.y = -Math.PI / 2;
    this.penaltyAimGroup.renderOrder = 20;
    this.penaltyAimGroup.visible = false;
    this.scene.add(this.penaltyAimGroup);

    // Penalty Goalkeeper Dive Zone Preview
    this.penaltyGkTargetMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.72,
      depthTest: false,
    });
    this.penaltyGkTarget = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.62, 28), this.penaltyGkTargetMat);
    this.penaltyGkTarget.rotation.y = -Math.PI / 2;
    this.penaltyGkTarget.renderOrder = 19;
    this.penaltyGkTarget.visible = false;
    this.scene.add(this.penaltyGkTarget);
  }

  _createPitchTexture(pitch) {
    const W = 2048;
    const H = 1024;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');

    const stripes = 18;
    const sw = W / stripes;
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#2c7e35' : '#256f2e';
      ctx.fillRect(i * sw, 0, sw + 1, H);
    }

    ctx.fillStyle = 'rgba(255,255,255,0.025)';
    for (let i = 0; i < 6500; i++) {
      ctx.fillRect(Math.random() * W, Math.random() * H, 2, 2);
    }
    ctx.fillStyle = 'rgba(0,0,0,0.03)';
    for (let i = 0; i < 5500; i++) {
      ctx.fillRect(Math.random() * W, Math.random() * H, 2, 2);
    }

    const marginX = 76;
    const marginY = 64;
    const pw = W - marginX * 2;
    const ph = H - marginY * 2;
    const sx = pw / pitch.length;
    const sz = ph / pitch.width;

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = 5;

    ctx.strokeRect(marginX, marginY, pw, ph);

    ctx.beginPath();
    ctx.moveTo(W / 2, marginY);
    ctx.lineTo(W / 2, H - marginY);
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(W / 2, H / 2, pitch.centerRadius * sx, pitch.centerRadius * sz, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 7, 0, Math.PI * 2);
    ctx.fill();

    const penW = pitch.penaltyDepth * sx;
    const penH = pitch.penaltyWidth * sz;
    const sixW = penW * 0.36;
    const sixH = penH * 0.48;

    ctx.strokeRect(marginX, H / 2 - penH / 2, penW, penH);
    ctx.strokeRect(marginX, H / 2 - sixH / 2, sixW, sixH);
    ctx.beginPath();
    ctx.arc(marginX + penW * 0.68, H / 2, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(marginX + penW * 0.68, H / 2, pitch.centerRadius * 0.85 * sx, -0.68, 0.68);
    ctx.stroke();

    ctx.strokeRect(W - marginX - penW, H / 2 - penH / 2, penW, penH);
    ctx.strokeRect(W - marginX - sixW, H / 2 - sixH / 2, sixW, sixH);
    ctx.beginPath();
    ctx.arc(W - marginX - penW * 0.68, H / 2, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(W - marginX - penW * 0.68, H / 2, pitch.centerRadius * 0.85 * sx, Math.PI - 0.68, Math.PI + 0.68);
    ctx.stroke();

    const cr = 1.4 * sx;
    const corners = [
      [marginX, marginY, 0, Math.PI / 2],
      [W - marginX, marginY, Math.PI / 2, Math.PI],
      [W - marginX, H - marginY, Math.PI, Math.PI * 1.5],
      [marginX, H - marginY, Math.PI * 1.5, Math.PI * 2],
    ];
    for (const [cx, cy, a0, a1] of corners) {
      ctx.beginPath();
      ctx.arc(cx, cy, cr, a0, a1);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    return { tex, apronScaleX: W / pw, apronScaleZ: H / ph };
  }

  _createNetTexture() {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 128, 128);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
    ctx.lineWidth = 3;
    for (let i = 0; i <= 128; i += 16) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 128);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(128, i);
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(5, 2);
    return tex;
  }

  _drawLedBanner(text, accentColor = '#00f5a0') {
    if (!this.ledBannerCtx) return;
    const ctx = this.ledBannerCtx;
    const W = this.ledBannerCanvas.width;
    const H = this.ledBannerCanvas.height;

    const grad = ctx.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, '#091529');
    grad.addColorStop(0.5, '#102447');
    grad.addColorStop(1, '#091529');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = accentColor;
    ctx.fillRect(0, 0, W, 8);
    ctx.fillRect(0, H - 8, W, 8);

    ctx.font = '900 40px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    const repeated = `${text}    ★    ${text}    ★    ${text}`;
    ctx.fillText(repeated, 20, H / 2 + 2);
    this.ledBannerTexture.needsUpdate = true;
  }

  _rebuildStadium(pitch, teams) {
    while (this.stadiumGroup.children.length > 0) {
      const child = this.stadiumGroup.children.pop();
      if (child.geometry) child.geometry.dispose();
    }
    this.netMeshes = [];
    this.cornerFlags = [];
    this.crowdBaseMatrices = [];

    const halfLen = pitch.length * 0.5;
    const halfWid = pitch.width * 0.5;

    const { tex, apronScaleX, apronScaleZ } = this._createPitchTexture(pitch);
    const pitchPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(pitch.length * apronScaleX, pitch.width * apronScaleZ),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.88, metalness: 0.02 })
    );
    pitchPlane.rotation.x = -Math.PI / 2;
    pitchPlane.receiveShadow = true;
    this.stadiumGroup.add(pitchPlane);

    const apron = new THREE.Mesh(
      new THREE.PlaneGeometry(pitch.length + 52, pitch.width + 46),
      new THREE.MeshStandardMaterial({ color: 0x162231, roughness: 0.95 })
    );
    apron.rotation.x = -Math.PI / 2;
    apron.position.y = -0.05;
    apron.receiveShadow = true;
    this.stadiumGroup.add(apron);

    const postMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.28, metalness: 0.25 });
    const netTex = this._createNetTexture();
    const netMat = new THREE.MeshStandardMaterial({
      map: netTex,
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
      roughness: 0.9,
      depthWrite: false,
    });

    for (const side of [-1, 1]) {
      const goalGroup = new THREE.Group();
      const gx = side * halfLen;
      const gw = pitch.goalWidth;
      const gh = pitch.goalHeight;
      const gd = pitch.goalDepth;
      const postGeo = new THREE.CylinderGeometry(0.1, 0.1, gh, 12);

      const postLeft = new THREE.Mesh(postGeo, postMat);
      postLeft.position.set(gx, gh / 2, -gw / 2);
      postLeft.castShadow = true;
      goalGroup.add(postLeft);

      const postRight = new THREE.Mesh(postGeo, postMat);
      postRight.position.set(gx, gh / 2, gw / 2);
      postRight.castShadow = true;
      goalGroup.add(postRight);

      const barGeo = new THREE.CylinderGeometry(0.1, 0.1, gw + 0.2, 12);
      const crossbar = new THREE.Mesh(barGeo, postMat);
      crossbar.rotation.x = Math.PI / 2;
      crossbar.position.set(gx, gh, 0);
      crossbar.castShadow = true;
      goalGroup.add(crossbar);

      const backX = gx + side * gd;
      const backBar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, gw, 8), postMat);
      backBar.rotation.x = Math.PI / 2;
      backBar.position.set(backX, gh * 0.94, 0);
      goalGroup.add(backBar);

      for (const sz of [-1, 1]) {
        const topDepth = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, gd, 8), postMat);
        topDepth.rotation.z = Math.PI / 2;
        topDepth.position.set(gx + side * (gd / 2), gh * 0.97, sz * (gw / 2));
        goalGroup.add(topDepth);

        const backPost = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, gh * 0.95, 8), postMat);
        backPost.position.set(backX, gh * 0.47, sz * (gw / 2));
        goalGroup.add(backPost);
      }

      const backNet = new THREE.Mesh(new THREE.PlaneGeometry(gw, gh, 10, 6), netMat);
      backNet.position.set(backX, gh / 2, 0);
      backNet.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      backNet.userData = { side, basePositions: Float32Array.from(backNet.geometry.attributes.position.array) };
      this.netMeshes.push(backNet);
      goalGroup.add(backNet);

      const topNet = new THREE.Mesh(new THREE.PlaneGeometry(gd, gw), netMat);
      topNet.rotation.x = Math.PI / 2;
      topNet.position.set(gx + side * (gd / 2), gh, 0);
      goalGroup.add(topNet);

      for (const sz of [-1, 1]) {
        const sideNet = new THREE.Mesh(new THREE.PlaneGeometry(gd, gh), netMat);
        sideNet.position.set(gx + side * (gd / 2), gh / 2, sz * (gw / 2));
        goalGroup.add(sideNet);
      }

      this.stadiumGroup.add(goalGroup);
    }

    const poleMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
    const flagMat = new THREE.MeshStandardMaterial({ color: 0xffd100, side: THREE.DoubleSide });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.65, 8), poleMat);
        pole.position.set(sx * halfLen, 0.82, sz * halfWid);
        this.stadiumGroup.add(pole);

        const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.65, 0.42), flagMat);
        flag.position.set(sx * halfLen + 0.32, 1.42, sz * halfWid);
        this.cornerFlags.push(flag);
        this.stadiumGroup.add(flag);
      }
    }

    this.ledBannerCanvas = document.createElement('canvas');
    this.ledBannerCanvas.width = 1024;
    this.ledBannerCanvas.height = 96;
    this.ledBannerCtx = this.ledBannerCanvas.getContext('2d');
    this.ledBannerTexture = new THREE.CanvasTexture(this.ledBannerCanvas);
    this.ledBannerTexture.wrapS = THREE.RepeatWrapping;
    this.ledBannerTexture.colorSpace = THREE.SRGBColorSpace;
    this._drawLedBanner(
      `OFFICE FC STADIUM  •  ${teams[0].name.toUpperCase()} VS ${teams[1].name.toUpperCase()}  •  LIVE BROADCAST`,
      teams[0].primaryColor
    );

    this.ledBoardMat = new THREE.MeshBasicMaterial({ map: this.ledBannerTexture });
    const ledNorth = new THREE.Mesh(new THREE.BoxGeometry(pitch.length + 6, 1.15, 0.35), this.ledBoardMat);
    ledNorth.position.set(0, 0.58, -halfWid - 3.6);
    this.stadiumGroup.add(ledNorth);

    const segW = (pitch.width - pitch.goalWidth) * 0.48;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const ledEnd = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.15, segW), this.ledBoardMat);
        ledEnd.position.set(sx * (halfLen + 4.4), 0.58, sz * (pitch.goalWidth * 0.5 + segW * 0.5 + 1.2));
        this.stadiumGroup.add(ledEnd);
      }
    }

    const standMat = new THREE.MeshStandardMaterial({ color: 0x1b2738, roughness: 0.85 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.55, metalness: 0.35 });
    const homeBannerMat = new THREE.MeshStandardMaterial({ color: teams[0].primaryColor, roughness: 0.5 });
    const awayBannerMat = new THREE.MeshStandardMaterial({ color: teams[1].primaryColor, roughness: 0.5 });

    const crowdPositions = [];
    const crowdColors = [];
    const palette = [
      new THREE.Color(teams[0].primaryColor),
      new THREE.Color(teams[1].primaryColor),
      new THREE.Color('#ffffff'),
      new THREE.Color('#facc15'),
      new THREE.Color('#38bdf8'),
      new THREE.Color('#cbd5e1'),
    ];

    const addStand = (x, z, len, tiers, rotY, bannerMat, hasRoof) => {
      const g = new THREE.Group();
      g.position.set(x, 0, z);
      g.rotation.y = rotY;
      for (let t = 0; t < tiers; t++) {
        const tierH = 1.05;
        const tierD = 1.7;
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(len, tierH, tierD), standMat);
        mesh.position.set(0, 0.9 + t * tierH, -(t * tierD));
        mesh.receiveShadow = true;
        g.add(mesh);

        const fanCount = Math.floor(len / 1.55);
        for (let f = 0; f < fanCount; f++) {
          if (Math.random() < 0.16) continue;
          const localPos = new THREE.Vector3(
            -len / 2 + 1.2 + f * 1.55 + (Math.random() - 0.5) * 0.4,
            1.65 + t * tierH,
            -(t * tierD) + (Math.random() - 0.5) * 0.3
          );
          localPos.applyAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
          localPos.add(new THREE.Vector3(x, 0, z));
          crowdPositions.push(localPos);
          const pick = Math.random() < 0.55 ? palette[rotY === Math.PI / 2 ? 0 : rotY === -Math.PI / 2 ? 1 : f % 2] : palette[Math.floor(Math.random() * palette.length)];
          crowdColors.push(pick);
        }
      }

      const fascia = new THREE.Mesh(new THREE.BoxGeometry(len, 0.75, 0.25), bannerMat);
      fascia.position.set(0, 0.95, 0.92);
      g.add(fascia);

      if (hasRoof) {
        const roofDepth = tiers * 1.85 + 3.5;
        const roof = new THREE.Mesh(new THREE.BoxGeometry(len + 2, 0.45, roofDepth), roofMat);
        roof.position.set(0, 3.8 + tiers * 1.05, -(tiers * 0.85));
        roof.rotation.x = 0.08;
        g.add(roof);

        const strip = new THREE.Mesh(
          new THREE.BoxGeometry(len - 2, 0.2, 0.35),
          new THREE.MeshBasicMaterial({ color: 0xe0f2fe })
        );
        strip.position.set(0, 3.5 + tiers * 1.05, 1.3);
        g.add(strip);
      }

      this.stadiumGroup.add(g);
    };

    addStand(0, -halfWid - 7.5, pitch.length + 14, 7, 0, homeBannerMat, true);
    addStand(-halfLen - 8.5, 0, pitch.width + 10, 6, Math.PI / 2, homeBannerMat, true);
    addStand(halfLen + 8.5, 0, pitch.width + 10, 6, -Math.PI / 2, awayBannerMat, true);

    if (crowdPositions.length > 0) {
      const fanGeo = new THREE.BoxGeometry(0.56, 0.86, 0.42);
      const fanMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
      this.crowdMesh = new THREE.InstancedMesh(fanGeo, fanMat, crowdPositions.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < crowdPositions.length; i++) {
        dummy.position.copy(crowdPositions[i]);
        dummy.scale.set(0.9 + Math.random() * 0.2, 0.88 + Math.random() * 0.26, 1);
        dummy.updateMatrix();
        this.crowdMesh.setMatrixAt(i, dummy.matrix);
        this.crowdMesh.setColorAt(i, crowdColors[i]);
        this.crowdBaseMatrices.push({
          x: crowdPositions[i].x,
          y: crowdPositions[i].y,
          z: crowdPositions[i].z,
          phase: Math.random() * Math.PI * 2,
          sx: dummy.scale.x,
          sy: dummy.scale.y,
        });
      }
      this.crowdMesh.instanceMatrix.needsUpdate = true;
      if (this.crowdMesh.instanceColor) this.crowdMesh.instanceColor.needsUpdate = true;
      this.stadiumGroup.add(this.crowdMesh);
    }

    const towerMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.45 });
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xf8fbff });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const tx = sx * (halfLen + 14);
        const tz = sz * (halfWid + 12);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.85, 32, 8), towerMat);
        pole.position.set(tx, 16, tz);
        this.stadiumGroup.add(pole);

        const bank = new THREE.Mesh(new THREE.BoxGeometry(5.2, 3.2, 0.8), lampMat);
        bank.position.set(tx, 32.5, tz);
        bank.lookAt(0, 0, 0);
        this.stadiumGroup.add(bank);
      }
    }
  }

  _createProJerseyTexture(primaryHex, secondaryHex, teamShort, name, number) {
    // 512x512 Pro Kit Atlas: Left half (0..256) = Front (Club Crest + Sponsor), Right half (256..512) = Back (Name + Number!)
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d');

    ctx.fillStyle = primaryHex;
    ctx.fillRect(0, 0, 512, 512);

    // Subtle modern woven vertical pinstripe + diagonal chevron kit pattern
    ctx.fillStyle = 'rgba(255, 255, 255, 0.065)';
    for (let x = 0; x < 512; x += 22) {
      ctx.fillRect(x, 0, 7, 512);
    }
    ctx.fillStyle = 'rgba(0, 0, 0, 0.06)';
    for (let y = 0; y < 512; y += 36) {
      ctx.fillRect(0, y, 512, 4);
    }

    // Subtle waist/side contrast accent
    ctx.fillStyle = secondaryHex;
    ctx.globalAlpha = 0.22;
    ctx.fillRect(0, 478, 512, 34);
    ctx.globalAlpha = 1.0;

    // === LEFT HALF (0..256): FRONT CHEST ===
    // Circular Club Crest on left chest (viewer right at x ~ 172)
    ctx.save();
    ctx.beginPath();
    ctx.arc(174, 152, 24, 0, Math.PI * 2);
    ctx.fillStyle = '#091326';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = secondaryHex;
    ctx.stroke();
    ctx.font = '900 16px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = secondaryHex;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(teamShort || 'FC').slice(0, 3), 174, 153);
    ctx.restore();

    // Small manufacturer/star emblem on right chest
    ctx.fillStyle = secondaryHex;
    ctx.fillRect(70, 145, 26, 6);
    ctx.fillRect(76, 155, 18, 5);

    // Sleek chest sponsor graphic ("OFFICE FC")
    ctx.font = '900 24px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = secondaryHex;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('OFFICE FC', 128, 255);
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.fillRect(82, 274, 92, 4);

    // === RIGHT HALF (256..512): BACK OF JERSEY (LEGEND NAME & BOLD NUMBER) ===
    const displayName = String(name || '').toUpperCase().slice(0, 13);
    ctx.font = '900 28px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = secondaryHex;
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.strokeText(displayName, 384, 126);
    ctx.fillText(displayName, 384, 126);

    ctx.font = '900 156px "Segoe UI", system-ui, sans-serif';
    ctx.lineWidth = 8;
    ctx.strokeStyle = 'rgba(0,0,0,0.38)';
    ctx.strokeText(String(number), 384, 286);
    ctx.fillText(String(number), 384, 286);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false; // glTF 2.0 standard V-down UV orientation!
    return tex;
  }

  _createFaceTexture(skinHex, hairHex, hasBeard) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');

    // Base skin fill + soft realistic facial depth gradient
    ctx.fillStyle = skinHex;
    ctx.fillRect(0, 0, 256, 256);

    const shade = ctx.createRadialGradient(128, 120, 20, 128, 128, 132);
    shade.addColorStop(0, 'rgba(255, 240, 225, 0.14)');
    shade.addColorStop(0.7, 'rgba(0, 0, 0, 0.0)');
    shade.addColorStop(1, 'rgba(60, 25, 10, 0.22)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, 256, 256);

    // Subtle warm cheekbones
    ctx.fillStyle = 'rgba(215, 90, 75, 0.10)';
    ctx.beginPath(); ctx.ellipse(80, 148, 22, 14, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(176, 148, 22, 14, 0, 0, Math.PI * 2); ctx.fill();

    // Expressive Eyebrows (flipY=false -> V=0 is chin at top of canvas? Wait: in glTF flipY=false, V=0 is TOP of canvas y=0, V=1 is BOTTOM y=256!)
    // In our Blender head_uv: v = (co.z - 1.56)/0.27 -> Chin is v~0.08 (y~20), Eyes are v~0.52 (y~133), Forehead is v~0.75 (y~192)
    // Wait: with flipY=true (default Three.js CanvasTexture!), v=0 is BOTTOM (y=256) and v=1 is TOP (y=0)! Let's use flipY=true for face so y=0 is TOP of head (natural painting!).
    ctx.clearRect(0, 0, 256, 256);
    ctx.fillStyle = skinHex;
    ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, 256, 256);

    // Eyebrows (y ~ 102)
    ctx.strokeStyle = hairHex;
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(74, 104); ctx.quadraticCurveTo(94, 96, 112, 103); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(144, 103); ctx.quadraticCurveTo(162, 96, 182, 104); ctx.stroke();

    // Natural Shaded Eyes with Iris & Catchlights (y ~ 122)
    for (const ex of [94, 162]) {
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath(); ctx.ellipse(ex, 122, 15, 9, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#2c1e16';
      ctx.beginPath(); ctx.arc(ex, 122, 7.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#09090b';
      ctx.beginPath(); ctx.arc(ex, 122, 3.8, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(ex - 2.5, 119.5, 2.2, 0, Math.PI * 2); ctx.fill();
      // Upper lash line
      ctx.strokeStyle = 'rgba(20, 14, 10, 0.72)';
      ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.arc(ex, 124, 15, Math.PI * 1.12, Math.PI * 1.88); ctx.stroke();
    }

    // Subtle Nose shadow (y ~ 152)
    ctx.fillStyle = 'rgba(70, 35, 18, 0.24)';
    ctx.beginPath(); ctx.ellipse(128, 156, 12, 6, 0, 0, Math.PI * 2); ctx.fill();

    // Natural Athletic Mouth / Lips (y ~ 182)
    ctx.strokeStyle = 'rgba(135, 58, 48, 0.75)';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(106, 182); ctx.quadraticCurveTo(128, 188, 150, 182); ctx.stroke();

    // Optional clean athletic stubble/beard shading around jaw & chin
    if (hasBeard) {
      ctx.fillStyle = hairHex;
      ctx.globalAlpha = 0.36;
      ctx.beginPath();
      ctx.ellipse(128, 206, 54, 42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1.0;
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false; // glTF 2.0 standard V-down UV orientation!
    return tex;
  }

  _buildPlayerMesh(p, teamStyle) {
    const root = new THREE.Group();
    const isGk = p.role === 'GK';
    const jerseyColor = isGk ? teamStyle.gkColor : teamStyle.primaryColor;
    const accentColor = isGk ? '#111827' : teamStyle.secondaryColor;
    const shortsColor = isGk ? '#111827' : teamStyle.shortsColor;
    const skinHex = p.skin || SKIN_TONES[p.seed % SKIN_TONES.length];
    const hairHex = p.hairC || HAIR_COLORS[(p.seed >> 2) % HAIR_COLORS.length];
    const bootAccentHex = p.bootC || '#00f5a0';
    const hairStyle = p.hair || 'short';
    const hasBeard = Boolean(p.beard);

    const jerseyTex = this._createProJerseyTexture(jerseyColor, accentColor, teamStyle.shortName, p.name, p.number);
    const faceTex = this._createFaceTexture(skinHex, hairHex, hasBeard);

    const matJersey = new THREE.MeshStandardMaterial({ color: jerseyColor, roughness: 0.56, metalness: 0.03 });
    const matJerseyTorso = new THREE.MeshStandardMaterial({ map: jerseyTex, roughness: 0.55, metalness: 0.03 });
    const matTrim = new THREE.MeshStandardMaterial({ color: accentColor, roughness: 0.46, metalness: 0.06 });
    const matShorts = new THREE.MeshStandardMaterial({ color: shortsColor, roughness: 0.65, metalness: 0.02 });
    const matSocks = new THREE.MeshStandardMaterial({ color: jerseyColor, roughness: 0.70, metalness: 0.0 });
    const matSkin = new THREE.MeshStandardMaterial({ color: skinHex, roughness: 0.54, metalness: 0.0 });
    const matFace = new THREE.MeshStandardMaterial({ map: faceTex, roughness: 0.50, metalness: 0.0 });
    const matHair = new THREE.MeshStandardMaterial({ color: hairHex, roughness: 0.70, metalness: 0.03 });
    const matBoot = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.30, metalness: 0.24 });
    const matBootAccent = new THREE.MeshStandardMaterial({ color: bootAccentHex, roughness: 0.28, metalness: 0.28 });
    const matGlove = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.40, metalness: 0.04 });

    const disposables = [
      jerseyTex, faceTex, matJersey, matJerseyTorso, matTrim, matShorts,
      matSocks, matSkin, matFace, matHair, matBoot, matBootAccent, matGlove,
    ];

    const modelWrap = new THREE.Group();
    const hScale = p.h || 1.0;
    const bScale = p.b || 1.0;
    modelWrap.scale.set(bScale, hScale, bScale);
    root.add(modelWrap);

    const joints = {};
    let isBlenderRig = false;

    const mapMaterial = (origMat) => {
      const mn = origMat?.name || '';
      if (mn.includes('Mat_JerseyTorso')) return matJerseyTorso;
      if (mn.includes('Mat_Jersey')) return matJersey;
      if (mn.includes('Mat_Trim')) return matTrim;
      if (mn.includes('Mat_Shorts')) return matShorts;
      if (mn.includes('Mat_Socks')) return matSocks;
      if (mn.includes('Mat_Face')) return matFace;
      if (mn.includes('Mat_Skin')) return matSkin;
      if (mn.includes('Mat_Hair')) return matHair;
      if (mn.includes('Mat_BootAccent')) return matBootAccent;
      if (mn.includes('Mat_Boot')) return matBoot;
      if (mn.includes('Mat_Glove')) return matGlove;
      return origMat;
    };

    if (this.playerTemplate) {
      // === CLONE SEAMLESS CONTINUOUS SKINNED BLENDER ARMATURE (.glb) ===
      const clone = SkeletonUtils.clone(this.playerTemplate);
      modelWrap.add(clone);
      isBlenderRig = true;

      clone.traverse((obj) => {
        const n = obj.name || '';
        if (n.startsWith('Hair_Short')) obj.visible = hairStyle === 'short';
        else if (n.startsWith('Hair_Wavy')) obj.visible = hairStyle === 'wavy';
        else if (n.startsWith('Hair_Spiky')) obj.visible = hairStyle === 'spiky';
        else if (n.startsWith('Hair_Long')) obj.visible = hairStyle === 'long';
        else if (n.startsWith('Hair_Afro')) obj.visible = hairStyle === 'afro';
        else if (n.startsWith('FacialHair_Beard')) obj.visible = hasBeard;
        else if (n.startsWith('GKGlove_')) obj.visible = isGk;

        if (obj.isMesh) {
          obj.castShadow = true;
          obj.frustumCulled = false; // prevents skinned meshes popping out during dives/leaps!
          if (Array.isArray(obj.material)) {
            obj.material = obj.material.map(mapMaterial);
          } else if (obj.material) {
            obj.material = mapMaterial(obj.material);
          }
        }
      });

      const jNames = [
        'Pelvis', 'Spine', 'Chest', 'Neck', 'Head',
        'Shoulder_L', 'Elbow_L', 'Hand_L',
        'Shoulder_R', 'Elbow_R', 'Hand_R',
        'Hip_L', 'Knee_L', 'Ankle_L',
        'Hip_R', 'Knee_R', 'Ankle_R',
      ];
      for (const jn of jNames) {
        joints[jn] = clone.getObjectByName(jn) || null;
      }
    } else {
      const body = new THREE.Group();
      const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.52, 6, 12), matJersey);
      torso.position.y = 1.15;
      body.add(torso);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 10), matSkin);
      head.position.y = 1.68;
      body.add(head);
      modelWrap.add(body);
      joints.Pelvis = body;
    }

    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.50, 18),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.36, depthWrite: false })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.015;
    root.add(shadow);

    this.scene.add(root);

    const nameplateEl = document.createElement('div');
    nameplateEl.className = 'player-nameplate';
    nameplateEl.innerHTML = `<span class="np-num">${p.number}</span><span class="np-name"></span>`;
    nameplateEl.querySelector('.np-name').textContent = p.name;
    this.nameplateContainer.appendChild(nameplateEl);

    return {
      root,
      modelWrap,
      joints,
      disposables,
      isBlenderRig,
      basePelvisY: joints.Pelvis ? joints.Pelvis.position.y : 0.95,
      nameplateEl,
      interp: { x: p.x, z: p.z, facing: p.facing },
    };
  }

  _animateBlenderRig(entry, p, nowSec) {
    const j = entry.joints;
    if (!entry.isBlenderRig || !j.Pelvis) return;

    const st = PLAY_STYLES[p.style] || PLAY_STYLES.power_athlete;

    // Reset baseline joint transforms cleanly each frame
    j.Pelvis.position.set(0, entry.basePelvisY, 0);
    j.Pelvis.rotation.set(0, 0, 0);
    if (j.Spine) j.Spine.rotation.set(0, 0, 0);
    if (j.Chest) j.Chest.rotation.set(0, 0, 0);
    if (j.Neck) j.Neck.rotation.set(0, 0, 0);
    if (j.Head) j.Head.rotation.set(0, 0, 0);

    for (const s of ['L', 'R']) {
      if (j[`Shoulder_${s}`]) j[`Shoulder_${s}`].rotation.set(0, 0, 0);
      if (j[`Elbow_${s}`]) j[`Elbow_${s}`].rotation.set(0, 0, 0);
      if (j[`Hip_${s}`]) j[`Hip_${s}`].rotation.set(0, 0, 0);
      if (j[`Knee_${s}`]) j[`Knee_${s}`].rotation.set(0, 0, 0);
      if (j[`Ankle_${s}`]) j[`Ankle_${s}`].rotation.set(0, 0, 0);
    }

    // === 1. REALISTIC BIOMECHANICAL RUNNING & SPRINTING (INDIVIDUAL PLAY STYLES!) ===
    if (p.anim === 'jog' || p.anim === 'sprint') {
      const isSprint = p.anim === 'sprint';
      const phase = p.animT * (isSprint ? 1.18 : 1.05) * st.strideFreq;
      const legAmp = isSprint ? 0.96 : 0.56;

      const sinP = Math.sin(phase);
      const cosP = Math.cos(phase);

      // Pelvis vertical bounce & subtle athletic hip roll
      j.Pelvis.position.y = entry.basePelvisY + Math.abs(cosP) * (isSprint ? 0.095 : 0.048) - (p.style === 'low_gravity' ? 0.04 : 0);
      j.Pelvis.rotation.z = sinP * (p.style === 'flair_maestro' ? 0.11 : 0.055);
      j.Pelvis.rotation.y = sinP * 0.14;

      // Individual Playing Style Posture!
      const lean = st.torsoLean + (isSprint ? 0.14 : 0.04);
      if (j.Spine) {
        j.Spine.rotation.x = lean * 0.55;
        j.Spine.rotation.y = -sinP * 0.18; // natural counter-rotation!
      }
      if (j.Chest) {
        j.Chest.rotation.x = lean * 0.45;
        j.Chest.rotation.y = -sinP * 0.14;
        if (p.style === 'flair_maestro') {
          j.Chest.rotation.z = -sinP * 0.08; // Ronaldinho / Zidane gliding shoulder sway!
        }
      }
      if (j.Head) {
        j.Head.rotation.x = -lean * 0.65; // keep eyes locked level on the pitch!
        if (p.style === 'deep_playmaker') {
          j.Head.rotation.y = Math.sin(nowSec * 2.4 + p.id) * 0.24; // Xavi / Pirlo scanning!
        }
      }

      // Legs with realistic Knee Flexion on recovery phase (heel kicks back instead of stiff rods!)
      const leftHipX = sinP * legAmp;
      const rightHipX = -sinP * legAmp;
      const leftKneeBend = Math.max(0.12, Math.sin(phase - 1.15) * (isSprint ? 1.25 : 0.78) + (isSprint ? 0.35 : 0.18));
      const rightKneeBend = Math.max(0.12, Math.sin(phase + Math.PI - 1.15) * (isSprint ? 1.25 : 0.78) + (isSprint ? 0.35 : 0.18));

      j.Hip_L.rotation.x = leftHipX;
      j.Knee_L.rotation.x = leftKneeBend;
      j.Ankle_L.rotation.x = -leftKneeBend * 0.32;

      j.Hip_R.rotation.x = rightHipX;
      j.Knee_R.rotation.x = rightKneeBend;
      j.Ankle_R.rotation.x = -rightKneeBend * 0.32;

      // Arms pumping naturally with bent elbows + style-specific arm carry
      const armSpread = p.style === 'low_gravity' ? 0.34 : p.style === 'flair_maestro' ? 0.28 : 0.14;
      const armSwing = isSprint ? 0.85 : 0.52;
      j.Shoulder_L.rotation.set(-sinP * armSwing, 0, armSpread);
      j.Elbow_L.rotation.x = -(isSprint ? 1.25 : 0.82) - Math.max(0, -sinP) * 0.35;

      j.Shoulder_R.rotation.set(sinP * armSwing, 0, -armSpread);
      j.Elbow_R.rotation.x = -(isSprint ? 1.25 : 0.82) - Math.max(0, sinP) * 0.35;
      return;
    }

    // === 2. REALISTIC ATHLETIC KICKING BIOMECHANICS ===
    if (p.anim === 'kick') {
      // Plant left leg, whip right leg through with counter-twisting chest & balance arm!
      const isPower = p.style === 'power_athlete';
      j.Pelvis.position.y = entry.basePelvisY - 0.04;
      j.Pelvis.rotation.y = 0.28;
      if (j.Spine) {
        j.Spine.rotation.x = -0.14;
        j.Spine.rotation.y = -0.34;
        j.Spine.rotation.z = 0.16;
      }
      j.Hip_L.rotation.x = 0.25;
      j.Knee_L.rotation.x = 0.26;
      j.Hip_R.rotation.x = isPower ? -1.38 : -1.12;
      j.Knee_R.rotation.x = isPower ? 0.22 : 0.42;
      j.Ankle_R.rotation.x = 0.48; // locked laces strike!

      j.Shoulder_L.rotation.set(-0.65, 0, 0.85);
      j.Elbow_L.rotation.x = -0.65;
      j.Shoulder_R.rotation.set(0.75, 0, -0.35);
      j.Elbow_R.rotation.x = -0.85;
      return;
    }

    // === 3. SLIDE TACKLE ===
    if (p.anim === 'slide') {
      j.Pelvis.position.y = 0.34;
      j.Pelvis.rotation.x = -1.18;
      j.Pelvis.rotation.z = 0.22;
      if (j.Spine) j.Spine.rotation.x = 0.35;
      if (j.Head) j.Head.rotation.x = 0.55;
      j.Hip_R.rotation.x = -0.35;
      j.Knee_R.rotation.x = 0.08;
      j.Hip_L.rotation.x = 0.42;
      j.Knee_L.rotation.x = 1.45;
      j.Shoulder_L.rotation.set(0.3, 0, 0.85);
      j.Elbow_L.rotation.x = -0.5;
      j.Shoulder_R.rotation.set(-0.4, 0, -0.75);
      j.Elbow_R.rotation.x = -0.5;
      return;
    }

    // === 4. STANDING TACKLE LUNGE ===
    if (p.anim === 'tackle') {
      j.Pelvis.position.y = entry.basePelvisY - 0.16;
      if (j.Spine) j.Spine.rotation.x = 0.38;
      j.Hip_R.rotation.x = -0.95;
      j.Knee_R.rotation.x = 0.18;
      j.Hip_L.rotation.x = 0.52;
      j.Knee_L.rotation.x = 0.55;
      j.Shoulder_L.rotation.set(-0.4, 0, 0.55);
      j.Shoulder_R.rotation.set(0.5, 0, -0.55);
      j.Elbow_L.rotation.x = -0.7;
      j.Elbow_R.rotation.x = -0.7;
      return;
    }

    // === 5. GOALKEEPER FULL-STRETCH ATHLETIC DIVE ===
    if (p.anim === 'dive') {
      const dirSign = p.diveZ >= 0 ? 1 : -1;
      const facingFlip = Math.cos(entry.interp.facing) < 0 ? -1 : 1;
      const tilt = dirSign * facingFlip;
      j.Pelvis.position.y = 0.42 + p.diveY * 0.72;
      j.Pelvis.rotation.z = tilt * 1.38;
      if (j.Spine) j.Spine.rotation.z = tilt * 0.16;
      if (j.Chest) j.Chest.rotation.x = -0.14;
      // Both arms stretched fully overhead reaching for the top corner!
      j.Shoulder_L.rotation.set(-2.95, 0, 0.14);
      j.Shoulder_R.rotation.set(-2.95, 0, -0.14);
      j.Elbow_L.rotation.x = -0.12;
      j.Elbow_R.rotation.x = -0.12;
      // Dynamic split-leg dive silhouette
      j.Hip_L.rotation.x = 0.22;
      j.Knee_L.rotation.x = tilt > 0 ? 0.85 : 0.18;
      j.Hip_R.rotation.x = -0.14;
      j.Knee_R.rotation.x = tilt < 0 ? 0.85 : 0.18;
      return;
    }

    // === 6. SEVEN ICONIC INDIVIDUAL LEGEND CELEBRATIONS! ===
    if (p.anim === 'celebrate') {
      const t = p.animT;
      const celeb = p.celeb || 'knee_slide';

      if (celeb === 'siuuu') {
        // CRISTIANO RONALDO: Sprint -> Explosive 180° Mid-Air Spin Leap -> Wide-Legged SIUUU Slam!
        if (t < 0.65) {
          // Sprint approach
          const sp = t * 14;
          j.Pelvis.position.y = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.1;
          j.Hip_L.rotation.x = Math.sin(sp) * 0.9;
          j.Hip_R.rotation.x = -Math.sin(sp) * 0.9;
          j.Knee_L.rotation.x = Math.max(0.2, Math.sin(sp - 1.1) * 1.1 + 0.3);
          j.Knee_R.rotation.x = Math.max(0.2, Math.sin(sp + 2.0) * 1.1 + 0.3);
          j.Shoulder_L.rotation.set(-Math.sin(sp) * 0.8, 0, 0.2);
          j.Shoulder_R.rotation.set(Math.sin(sp) * 0.8, 0, -0.2);
          j.Elbow_L.rotation.x = -1.2;
          j.Elbow_R.rotation.x = -1.2;
        } else if (t < 1.25) {
          // High airborne 180° spin!
          const u = (t - 0.65) / 0.60;
          const jumpY = Math.sin(u * Math.PI) * 0.92;
          j.Pelvis.position.y = entry.basePelvisY + jumpY;
          j.Pelvis.rotation.y = u * Math.PI; // Iconic 180° spin!
          j.Shoulder_L.rotation.set(-1.9 * (1 - u * 0.6), 0, 0.55);
          j.Shoulder_R.rotation.set(-1.9 * (1 - u * 0.6), 0, -0.55);
          j.Elbow_L.rotation.x = -0.8;
          j.Elbow_R.rotation.x = -0.8;
          j.Knee_L.rotation.x = 0.65 * Math.sin(u * Math.PI);
          j.Knee_R.rotation.x = 0.65 * Math.sin(u * Math.PI);
        } else {
          // Iconic landed wide-stance SIUUU power pose!
          const slam = Math.min(1, (t - 1.25) * 6);
          j.Pelvis.position.y = entry.basePelvisY - 0.10 * slam;
          j.Pelvis.rotation.y = Math.PI;
          if (j.Spine) j.Spine.rotation.x = -0.18 * slam;
          if (j.Head) j.Head.rotation.x = -0.25 * slam;
          // Wide heroic legs
          j.Hip_L.rotation.set(-0.18, 0, 0.32 * slam);
          j.Hip_R.rotation.set(-0.18, 0, -0.32 * slam);
          j.Knee_L.rotation.x = 0.32 * slam;
          j.Knee_R.rotation.x = 0.32 * slam;
          // Arms slammed diagonally down & back!
          j.Shoulder_L.rotation.set(0.45 * slam, 0, 0.62 * slam);
          j.Shoulder_R.rotation.set(0.45 * slam, 0, -0.62 * slam);
          j.Elbow_L.rotation.x = -0.18;
          j.Elbow_R.rotation.x = -0.18;
        }
        return;
      }

      if (celeb === 'sky_point') {
        // LIONEL MESSI / KAKA: Calm proud jog, head tilted skyward, BOTH arms pointing high to the sky!
        const sp = t * 7.5;
        j.Pelvis.position.y = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.05;
        if (j.Spine) j.Spine.rotation.x = -0.10;
        if (j.Head) j.Head.rotation.x = -0.42; // looking up to the sky!
        j.Hip_L.rotation.x = Math.sin(sp) * 0.48;
        j.Hip_R.rotation.x = -Math.sin(sp) * 0.48;
        j.Knee_L.rotation.x = Math.max(0.12, Math.sin(sp - 1.0) * 0.65 + 0.2);
        j.Knee_R.rotation.x = Math.max(0.12, Math.sin(sp + 2.1) * 0.65 + 0.2);
        j.Shoulder_L.rotation.set(-2.75, 0, 0.22);
        j.Shoulder_R.rotation.set(-2.75, 0, -0.22);
        j.Elbow_L.rotation.x = -0.15;
        j.Elbow_R.rotation.x = -0.15;
        return;
      }

      if (celeb === 'arms_crossed') {
        // KYLIAN MBAPPE / IBRAHIMOVIC: Crisp stop, swagger lean-back, arms folded tightly across chest!
        if (t < 0.60) {
          const sp = t * 13;
          j.Pelvis.position.y = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.08;
          j.Hip_L.rotation.x = Math.sin(sp) * 0.78;
          j.Hip_R.rotation.x = -Math.sin(sp) * 0.78;
          j.Knee_L.rotation.x = 0.55;
          j.Knee_R.rotation.x = 0.55;
        } else {
          if (j.Spine) j.Spine.rotation.x = -0.14;
          if (j.Head) j.Head.rotation.x = Math.sin((t - 0.6) * 5.5) * 0.14; // icy nod
          j.Hip_L.rotation.set(0, 0, 0.10);
          j.Hip_R.rotation.set(0, 0, -0.10);
          // Arms crossed tightly over chest
          j.Shoulder_L.rotation.set(-0.75, 0.65, -0.45);
          j.Elbow_L.rotation.set(-1.35, 0, -0.65);
          j.Shoulder_R.rotation.set(-0.75, -0.65, 0.45);
          j.Elbow_R.rotation.set(-1.35, 0, 0.65);
        }
        return;
      }

      if (celeb === 'samba') {
        // RONALDINHO / NEYMAR / MARCELO: Joyful rhythmic Brazilian Samba Dance!
        const beat = t * 9.2;
        const sway = Math.sin(beat);
        j.Pelvis.position.y = entry.basePelvisY + Math.abs(Math.cos(beat)) * 0.10 - 0.05;
        j.Pelvis.rotation.z = sway * 0.18;
        j.Pelvis.rotation.y = sway * 0.25;
        if (j.Spine) j.Spine.rotation.z = -sway * 0.16;
        if (j.Chest) j.Chest.rotation.y = -sway * 0.22;
        j.Hip_L.rotation.x = Math.max(0, sway) * -0.45;
        j.Knee_L.rotation.x = 0.25 + Math.max(0, sway) * 0.65;
        j.Hip_R.rotation.x = Math.max(0, -sway) * -0.45;
        j.Knee_R.rotation.x = 0.25 + Math.max(0, -sway) * 0.65;
        // Expressive samba wave arms
        j.Shoulder_L.rotation.set(-1.2 + sway * 0.45, 0, 0.95 + sway * 0.35);
        j.Elbow_L.rotation.x = -0.95 + Math.cos(beat) * 0.45;
        j.Shoulder_R.rotation.set(-1.2 - sway * 0.45, 0, -0.95 + sway * 0.35);
        j.Elbow_R.rotation.x = -0.95 - Math.cos(beat) * 0.45;
        return;
      }

      if (celeb === 'knee_slide') {
        // SERGIO RAMOS / R9 / HAALAND / HENRY: Dramatic Turf Knee-Slide with Arms Wide!
        if (t < 0.50) {
          const sp = t * 14;
          j.Pelvis.position.y = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.08;
          j.Hip_L.rotation.x = Math.sin(sp) * 0.85;
          j.Hip_R.rotation.x = -Math.sin(sp) * 0.85;
        } else {
          j.Pelvis.position.y = 0.47;
          j.Pelvis.rotation.x = -0.22;
          if (j.Spine) j.Spine.rotation.x = -0.18;
          if (j.Head) j.Head.rotation.x = -0.28;
          // Both knees folded sliding across grass!
          j.Hip_L.rotation.set(-0.35, 0, 0.14);
          j.Knee_L.rotation.x = 1.92;
          j.Hip_R.rotation.set(-0.35, 0, -0.14);
          j.Knee_R.rotation.x = 1.92;
          // Arms spread triumphantly wide to the stadium!
          j.Shoulder_L.rotation.set(-0.35, 0, 1.42);
          j.Elbow_L.rotation.x = -0.35;
          j.Shoulder_R.rotation.set(-0.35, 0, -1.42);
          j.Elbow_R.rotation.x = -0.35;
        }
        return;
      }

      if (celeb === 'airplane') {
        // ZIDANE / MODRIC / DE BRUYNE / INIESTA: Classic banking Airplane Glide!
        const sp = t * 11;
        const bank = Math.sin(t * 3.8) * 0.24;
        j.Pelvis.position.y = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.08;
        j.Pelvis.rotation.z = bank;
        if (j.Spine) j.Spine.rotation.x = 0.20;
        j.Hip_L.rotation.x = Math.sin(sp) * 0.72;
        j.Hip_R.rotation.x = -Math.sin(sp) * 0.72;
        j.Knee_L.rotation.x = Math.max(0.15, Math.sin(sp - 1.0) * 0.9 + 0.25);
        j.Knee_R.rotation.x = Math.max(0.15, Math.sin(sp + 2.1) * 0.9 + 0.25);
        j.Shoulder_L.rotation.set(0, 0, 1.52);
        j.Shoulder_R.rotation.set(0, 0, -1.52);
        return;
      }

      // Default: 'fist_pump' (Buffon, Neuer, Maldini, Puyol, Van Dijk)
      const pump = Math.sin(t * 10);
      j.Pelvis.position.y = entry.basePelvisY + Math.max(0, pump) * 0.24;
      if (j.Spine) j.Spine.rotation.x = -0.12;
      if (j.Head) j.Head.rotation.x = -0.25;
      j.Shoulder_L.rotation.set(-2.1 + pump * 0.65, 0, 0.35);
      j.Elbow_L.rotation.x = -1.25;
      j.Shoulder_R.rotation.set(-2.1 + pump * 0.65, 0, -0.35);
      j.Elbow_R.rotation.x = -1.25;
      return;
    }

    // === 7. ATHLETIC READY / IDLE BREATHING STANCE ===
    const breath = Math.sin(nowSec * 3.1 + p.id);
    j.Pelvis.position.y = entry.basePelvisY - 0.025 + breath * 0.012;
    if (j.Spine) j.Spine.rotation.x = p.role === 'GK' ? 0.18 : 0.06;
    if (j.Head && p.role !== 'GK') {
      j.Head.rotation.y = Math.sin(nowSec * 1.4 + p.id) * 0.14;
    }
    // Slight athletic knee readiness
    j.Hip_L.rotation.set(-0.10, 0, 0.06);
    j.Knee_L.rotation.x = 0.18;
    j.Hip_R.rotation.set(-0.10, 0, -0.06);
    j.Knee_R.rotation.x = 0.18;

    if (p.role === 'GK') {
      // Goalkeeper ready set-position hands out!
      j.Pelvis.position.y = entry.basePelvisY - 0.08 + breath * 0.015;
      j.Hip_L.rotation.set(-0.24, 0, 0.18);
      j.Knee_L.rotation.x = 0.42;
      j.Hip_R.rotation.set(-0.24, 0, -0.18);
      j.Knee_R.rotation.x = 0.42;
      j.Shoulder_L.rotation.set(-0.55, 0, 0.42);
      j.Elbow_L.rotation.x = -0.85;
      j.Shoulder_R.rotation.set(-0.55, 0, -0.42);
      j.Elbow_R.rotation.x = -0.85;
    } else {
      j.Shoulder_L.rotation.set(0.05, 0, 0.14 + breath * 0.02);
      j.Elbow_L.rotation.x = -0.25;
      j.Shoulder_R.rotation.set(0.05, 0, -0.14 - breath * 0.02);
      j.Elbow_R.rotation.x = -0.25;
    }
  }

  _clearPlayers() {
    for (const entry of this.playerMeshes.values()) {
      this.scene.remove(entry.root);
      if (entry.disposables) {
        for (const d of entry.disposables) {
          if (d && typeof d.dispose === 'function') d.dispose();
        }
      }
      if (entry.nameplateEl && entry.nameplateEl.parentNode) {
        entry.nameplateEl.parentNode.removeChild(entry.nameplateEl);
      }
    }
    this.playerMeshes.clear();
  }

  renderSnapshot(snapshot, dt, isMultiplayer) {
    if (!snapshot) return;
    dt = Math.min(dt, 0.05);

    const pitchKey = `${snapshot.pitch.length}x${snapshot.pitch.width}|${snapshot.teams[0].name}:${snapshot.teams[0].primaryColor}:${snapshot.teams[0].secondaryColor}|${snapshot.teams[1].name}:${snapshot.teams[1].primaryColor}:${snapshot.teams[1].secondaryColor}`;
    const rosterKey = `${this.templateLoaded ? 'GLB' : 'FB'}|${pitchKey}|${snapshot.teams[0].shortsColor}:${snapshot.teams[1].shortsColor}|${snapshot.players.map((p) => `${p.id}:${p.name}:${p.number}:${p.role}:${p.hair}`).join(',')}`;

    if (pitchKey !== this.builtPitchKey) {
      this.builtPitchKey = pitchKey;
      this._rebuildStadium(snapshot.pitch, snapshot.teams);
    }

    if (rosterKey !== this.builtRosterKey) {
      this.builtRosterKey = rosterKey;
      this._clearPlayers();
      for (const p of snapshot.players) {
        this.playerMeshes.set(p.id, this._buildPlayerMesh(p, snapshot.teams[p.team]));
      }
      this.ballInterp.x = snapshot.ball.x;
      this.ballInterp.y = snapshot.ball.y;
      this.ballInterp.z = snapshot.ball.z;
      this.ballTrailPoints = [];
    }

    const smoothRate = isMultiplayer ? 20 : 38;
    const tLerp = 1 - Math.exp(-smoothRate * dt);

    // Ball update (with teleport snap on Kickoff/Set-Piece resets + true Quaternion rolling physics!)
    const b = snapshot.ball;
    const ballJump = Math.hypot(b.x - this.ballInterp.x, b.z - this.ballInterp.z);
    if (ballJump > 8.5) {
      this.ballInterp.x = b.x;
      this.ballInterp.y = b.y;
      this.ballInterp.z = b.z;
      this.ballTrailPoints = [];
    } else {
      this.ballInterp.x = lerp(this.ballInterp.x, b.x, tLerp);
      this.ballInterp.y = lerp(this.ballInterp.y, b.y, tLerp);
      this.ballInterp.z = lerp(this.ballInterp.z, b.z, tLerp);
    }

    this.ballMesh.position.set(this.ballInterp.x, this.ballInterp.y, this.ballInterp.z);

    // True World-Space Quaternion Rolling + Airborne 3D Spin (Zero Euler wobble, zero GC allocs!)
    const hSpeed = Math.hypot(b.vx, b.vz);
    const onGround = this.ballInterp.y <= 0.30;
    const tmpAxis = this._tmpAxis;
    const tmpQuat = this._tmpQuat;
    if (onGround && hSpeed > 0.05) {
      tmpAxis.set(b.vz / hSpeed, 0, -b.vx / hSpeed);
      tmpQuat.setFromAxisAngle(tmpAxis, (hSpeed / 0.26) * dt);
      this.ballMesh.quaternion.premultiply(tmpQuat);
    } else if (!onGround) {
      if (hSpeed > 0.2 && Math.abs(b.spinX || 0) > 0.05) {
        tmpAxis.set(b.vz / hSpeed, 0, -b.vx / hSpeed);
        tmpQuat.setFromAxisAngle(tmpAxis, (b.spinX || 0) * dt);
        this.ballMesh.quaternion.premultiply(tmpQuat);
      }
      if (Math.abs(b.spinY || 0) > 0.05) {
        tmpAxis.set(0, 1, 0);
        tmpQuat.setFromAxisAngle(tmpAxis, (b.spinY || 0) * dt);
        this.ballMesh.quaternion.premultiply(tmpQuat);
      }
    }

    const shadowScale = Math.max(0.35, 1.0 - (this.ballInterp.y - 0.24) * 0.075);
    this.ballShadow.position.set(this.ballInterp.x, 0.02, this.ballInterp.z);
    this.ballShadow.scale.set(shadowScale, shadowScale, 1);
    this.ballShadow.material.opacity = Math.max(0.10, 0.44 - (this.ballInterp.y - 0.24) * 0.035);

    const ballSpeed = Math.hypot(b.vx, b.vz);
    if (ballSpeed > 18 && b.ownerId === null) {
      this.ballTrailPoints.push(new THREE.Vector3(this.ballInterp.x, this.ballInterp.y, this.ballInterp.z));
      if (this.ballTrailPoints.length > 18) this.ballTrailPoints.shift();
    } else if (this.ballTrailPoints.length > 0) {
      this.ballTrailPoints.shift();
    }
    const posAttr = this.ballTrailLine.geometry.attributes.position;
    if (this.ballTrailPoints.length >= 2) {
      this.ballTrailLine.visible = true;
      for (let i = 0; i < 18; i++) {
        const pt = this.ballTrailPoints[Math.min(i, this.ballTrailPoints.length - 1)];
        posAttr.setXYZ(i, pt.x, pt.y, pt.z);
      }
      posAttr.needsUpdate = true;
    } else {
      this.ballTrailLine.visible = false;
    }

    // Update Blender-sculpted footballers + biomechanical animations + nameplates
    const myCtrl = snapshot.control[this.myTeamIndex];
    const oppCtrl = snapshot.control[1 - this.myTeamIndex];
    const nowSec = performance.now() * 0.001;

    this.activeRing.visible = false;
    this.activeArrow.visible = false;
    this.nextSwitchRing.visible = false;
    this.oppRing.visible = false;

    const screenW = window.innerWidth;
    const screenH = window.innerHeight;
    const projVec = this._tmpProj;

    for (const p of snapshot.players) {
      const entry = this.playerMeshes.get(p.id);
      if (!entry) continue;

      const pJump = Math.hypot(p.x - entry.interp.x, p.z - entry.interp.z);
      if (pJump > 6.5) {
        // Snap cleanly on Kickoff / Corner / Goal-Kick resets (no sliding across stadium!)
        entry.interp.x = p.x;
        entry.interp.z = p.z;
        entry.interp.facing = p.facing;
      } else {
        entry.interp.x = lerp(entry.interp.x, p.x, tLerp);
        entry.interp.z = lerp(entry.interp.z, p.z, tLerp);
        entry.interp.facing = lerpAngle(entry.interp.facing, p.facing, tLerp);
      }

      entry.root.position.set(entry.interp.x, 0, entry.interp.z);
      entry.root.rotation.y = Math.PI / 2 - entry.interp.facing;

      this._animateBlenderRig(entry, p, nowSec);

      const isMyActive = myCtrl && myCtrl.activeId === p.id;
      const isMyNext = myCtrl && myCtrl.nextSwitchId === p.id && b.ownerId !== p.id;
      const isOppActive = isMultiplayer && oppCtrl && oppCtrl.activeId === p.id;

      if (isMyActive) {
        this.activeRing.visible = true;
        this.activeRing.position.set(entry.interp.x, 0.03, entry.interp.z);
        this.activeArrow.visible = true;
        this.activeArrow.position.set(entry.interp.x, 0.035, entry.interp.z);
        this.activeArrow.rotation.z = -entry.interp.facing;
      } else if (isMyNext) {
        this.nextSwitchRing.visible = true;
        this.nextSwitchRing.position.set(entry.interp.x, 0.025, entry.interp.z);
      }

      if (isOppActive) {
        this.oppRing.visible = true;
        this.oppRing.position.set(entry.interp.x, 0.028, entry.interp.z);
      }

      const isPenaltyHero = snapshot.mode === 'penalty' && (p.id === myCtrl?.activeId || p.id === oppCtrl?.activeId);
      const showPlate =
        isMyActive ||
        isOppActive ||
        isPenaltyHero ||
        b.ownerId === p.id ||
        (snapshot.phase === 'GOAL' && snapshot.lastGoal?.scorerId === p.id);

      if (showPlate) {
        projVec.set(entry.interp.x, 2.32 * (p.h || 1.0), entry.interp.z).project(this.camera);
        if (projVec.z < 1) {
          const sx = (projVec.x * 0.5 + 0.5) * screenW;
          const sy = (-projVec.y * 0.5 + 0.5) * screenH;
          entry.nameplateEl.style.display = 'flex';
          entry.nameplateEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
          entry.nameplateEl.style.borderColor = isMyActive ? '#00f5a0' : snapshot.teams[p.team].primaryColor;
          entry.nameplateEl.classList.toggle('is-active', Boolean(isMyActive));
        } else {
          entry.nameplateEl.style.display = 'none';
        }
      } else {
        entry.nameplateEl.style.display = 'none';
      }
    }

    // Penalty Shootout 3D Aim Reticle & GK Dive Target
    if (snapshot.mode === 'penalty' && snapshot.penalty) {
      const pen = snapshot.penalty;
      const inAimWindow = snapshot.phase === 'AIMING' || snapshot.phase === 'RUNUP';
      if (inAimWindow && pen.aim) {
        this.penaltyAimGroup.visible = true;
        this.penaltyAimGroup.position.set(pen.goalX - 0.14, pen.aim.y, pen.aim.z);
        const pulse = 1 + Math.sin(nowSec * 9) * 0.08 + pen.aim.charge * 0.35;
        this.penaltyAimGroup.scale.set(pulse, pulse, 1);
        const col =
          pen.aim.charge > 0.88
            ? 0xff4d6d
            : pen.aim.finesse
            ? 0xfacc15
            : pen.aim.charge > 0.05 && pen.aim.charge < 0.24
            ? 0x38bdf8
            : 0x00f5a0;
        this.penaltyAimRingMat.color.setHex(col);
      } else {
        this.penaltyAimGroup.visible = false;
      }

      if (inAimWindow && pen.gkDive && this.myTeamIndex === pen.gkTeam) {
        this.penaltyGkTarget.visible = true;
        const gz = pen.gkDive.side * (snapshot.pitch.goalWidth * 0.34);
        const gy = pen.gkDive.high ? 1.85 : 0.78;
        this.penaltyGkTarget.position.set(pen.goalX - 0.32, gy, gz);
        const gScale = pen.gkDive.locked ? 1.18 : 1.0 + Math.sin(nowSec * 7) * 0.08;
        this.penaltyGkTarget.scale.set(gScale, gScale, 1);
        this.penaltyGkTargetMat.color.setHex(pen.gkDive.locked ? 0xfacc15 : 0x38bdf8);
      } else {
        this.penaltyGkTarget.visible = false;
      }

      this.activeRing.visible = false;
      this.activeArrow.visible = false;
      this.nextSwitchRing.visible = false;
      this.oppRing.visible = false;
    } else {
      this.penaltyAimGroup.visible = false;
      this.penaltyGkTarget.visible = false;
    }

    // Stadium atmosphere
    if (this.ledBannerTexture) {
      this.ledBannerTexture.offset.x = (nowSec * 0.09) % 1;
      if (this.ledGoalTimer > 0) {
        this.ledGoalTimer -= dt;
        if (this.ledGoalTimer <= 0) {
          this._drawLedBanner(
            `OFFICE FC STADIUM  •  ${snapshot.teams[0].name.toUpperCase()} VS ${snapshot.teams[1].name.toUpperCase()}  •  LIVE BROADCAST`,
            snapshot.teams[0].primaryColor
          );
        }
      }
    }

    for (let i = 0; i < this.cornerFlags.length; i++) {
      this.cornerFlags[i].rotation.y = Math.sin(nowSec * 5.2 + i) * 0.25;
    }

    for (const net of this.netMeshes) {
      const ripple = b.netRipple > 0.02 && Math.sign(b.x) === net.userData.side ? b.netRipple : 0;
      const attr = net.geometry.attributes.position;
      const base = net.userData.basePositions;
      for (let i = 0; i < attr.count; i++) {
        const bx = base[i * 3];
        const by = base[i * 3 + 1];
        const bz = base[i * 3 + 2];
        const wave = ripple > 0 ? Math.sin(nowSec * 28 + bx * 1.4 + by * 1.8) * 0.36 * ripple : 0;
        attr.setXYZ(i, bx, by, bz + wave);
      }
      attr.needsUpdate = true;
    }

    const nearGoalBoost = Math.abs(this.ballInterp.x) > snapshot.pitch.length * 0.32 ? 0.35 : 0;
    this.crowdExcitement = Math.max(nearGoalBoost, this.crowdExcitement - dt * 0.25);
    if (this.crowdMesh && this.crowdBaseMatrices.length > 0) {
      const dummy = this._tmpDummy;
      const jumpAmp = 0.06 + this.crowdExcitement * 0.45;
      const jumpFreq = 2.6 + this.crowdExcitement * 8.5;
      for (let i = 0; i < this.crowdBaseMatrices.length; i++) {
        const c = this.crowdBaseMatrices[i];
        const dy = Math.max(0, Math.sin(nowSec * jumpFreq + c.phase)) * jumpAmp;
        dummy.position.set(c.x, c.y + dy, c.z);
        dummy.scale.set(c.sx, c.sy, 1);
        dummy.updateMatrix();
        this.crowdMesh.setMatrixAt(i, dummy.matrix);
      }
      this.crowdMesh.instanceMatrix.needsUpdate = true;
    }

    this._updateCamera(snapshot, dt);
    this.renderer.render(this.scene, this.camera);
  }

  _updateCamera(snapshot, dt) {
    const mode = this.cameraModes[this.cameraModeIndex];
    const pitch = snapshot.pitch;
    const halfLen = pitch.length * 0.5;
    const bx = this.ballInterp.x;
    const bz = this.ballInterp.z;

    const desiredPos = this._tmpPos;
    const desiredLook = this._tmpLook;

    if (snapshot.mode === 'penalty' && snapshot.penalty) {
      const pen = snapshot.penalty;
      if (snapshot.phase === 'AIMING' || snapshot.phase === 'RUNUP') {
        desiredPos.set(pen.spotX - 12.6, 3.85, 0);
        desiredLook.set(pen.goalX, 1.32, 0);
      } else if (snapshot.phase === 'FLIGHT') {
        desiredPos.set(pen.spotX - 9.4, 3.6, bz * 0.22);
        desiredLook.set(pen.goalX, Math.max(1.1, this.ballInterp.y * 0.65), bz * 0.55);
      } else if (pen.lastOutcome === 'goal' && snapshot.lastGoal) {
        // Dramatic close-up camera showcasing the scorer's signature celebration!
        const scorer = this.playerMeshes.get(snapshot.lastGoal.scorerId);
        const sx = scorer ? scorer.interp.x : pen.spotX;
        const sz = scorer ? scorer.interp.z : 0;
        desiredLook.set(sx, 1.35, sz);
        desiredPos.set(sx - 5.2, 2.35, sz + 3.2);
      } else {
        desiredPos.set(pen.spotX - 8.2, 4.3, bz * 0.35);
        desiredLook.set(pen.goalX - 2.0, 1.35, bz * 0.45);
      }
      const penEase = 1 - Math.exp(-7.5 * dt);
      this.camPosCurrent.lerp(desiredPos, penEase);
      this.camLookTarget.lerp(desiredLook, penEase);
      this.camera.position.copy(this.camPosCurrent);
      if (this.shakeIntensity > 0.01) {
        this.camera.position.x += (Math.random() - 0.5) * this.shakeIntensity;
        this.camera.position.y += (Math.random() - 0.5) * this.shakeIntensity;
        this.shakeIntensity *= Math.exp(-7.5 * dt);
      }
      this.camera.lookAt(this.camLookTarget);
      return;
    }

    if (snapshot.phase === 'GOAL' && snapshot.lastGoal) {
      // Close-up broadcast celebration camera so you see SIUUU, Sky Point, Knee Slide, Samba up close!
      const scorer = this.playerMeshes.get(snapshot.lastGoal.scorerId);
      const sx = scorer ? scorer.interp.x : bx;
      const sz = scorer ? scorer.interp.z : bz;
      desiredLook.set(sx, 1.25, sz);
      desiredPos.set(sx + 2.8, 3.6, sz + 6.8);
    } else if (mode === 'coop') {
      const lookX = Math.max(-halfLen * 0.65, Math.min(halfLen * 0.65, bx * 0.72 + snapshot.ball.vx * 0.14));
      const lookZ = bz * 0.35;
      desiredLook.set(lookX, 0.4, lookZ);
      desiredPos.set(lookX * 0.88, 33.5, lookZ + 38.5);
    } else if (mode === 'pro') {
      const attackDir = (this.myTeamIndex === 0 ? 1 : -1) * (snapshot.half === 1 ? 1 : -1);
      desiredLook.set(bx + attackDir * 10, 0.8, bz * 0.6);
      desiredPos.set(bx - attackDir * 24, 15.5, bz * 0.72);
    } else {
      const lookAheadX = Math.max(-6, Math.min(6, snapshot.ball.vx * 0.22));
      const lookAheadZ = Math.max(-3, Math.min(3, snapshot.ball.vz * 0.14));
      const lookX = Math.max(-halfLen * 0.78, Math.min(halfLen * 0.78, bx * 0.84 + lookAheadX));
      const lookZ = bz * 0.56 + lookAheadZ;
      const boxZoom = Math.max(0, (Math.abs(bx) - halfLen * 0.45) / (halfLen * 0.55)) * 4.5;
      desiredLook.set(lookX, 0.6, lookZ);
      desiredPos.set(lookX * 0.92, 22.8 - boxZoom * 0.55, lookZ + 29.5 - boxZoom);
    }

    const camEase = 1 - Math.exp(-5.4 * dt);
    this.camPosCurrent.lerp(desiredPos, camEase);
    this.camLookTarget.lerp(desiredLook, camEase * 1.15);

    this.camera.position.copy(this.camPosCurrent);
    if (this.shakeIntensity > 0.01) {
      this.camera.position.x += (Math.random() - 0.5) * this.shakeIntensity;
      this.camera.position.y += (Math.random() - 0.5) * this.shakeIntensity;
      this.shakeIntensity *= Math.exp(-7.5 * dt);
    }
    this.camera.lookAt(this.camLookTarget);
  }
}
