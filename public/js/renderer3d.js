import * as THREE from 'three';
import { SKIN_TONES, HAIR_COLORS } from '/shared/presets.js';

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

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.5, 420);

    this.cameraModes = ['tele', 'coop', 'pro'];
    this.cameraModeIndex = 0;
    this.stadiumTime = 'night'; // 'night' | 'day'
    this.myTeamIndex = 0;

    // Camera smooth state
    this.camLookTarget = new THREE.Vector3(0, 0.5, 0);
    this.camPosCurrent = new THREE.Vector3(0, 26, 36);
    this.shakeIntensity = 0;

    // World groups
    this.stadiumGroup = new THREE.Group();
    this.scene.add(this.stadiumGroup);

    this.playerMeshes = new Map(); // id -> { root, torso, leftLeg, rightLeg, leftArm, rightArm, head, shadow, nameplateEl, interp }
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
    this.floodLights = [];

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
    this.ledGoalTimer = 3.2;
    this.triggerCameraShake(0.85);
    this._drawLedBanner(`GOOOAL!!  ${teamName.toUpperCase()}  •  OFFICE FC  •  GOOOAL!!`, colorHex || '#00f5a0');
  }

  _initLights() {
    this.hemiLight = new THREE.HemisphereLight(0xbbe0ff, 0x1a381d, 0.72);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff6e5, 1.55);
    this.sunLight.position.set(28, 56, 32);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.width = 2048;
    this.sunLight.shadow.mapSize.height = 2048;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 180;
    const d = 66;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);

    const fillLight = new THREE.DirectionalLight(0x88b4ff, 0.45);
    fillLight.position.set(-34, 38, -28);
    this.scene.add(fillLight);

    this._applyLightingMood();
  }

  _applyLightingMood() {
    if (this.stadiumTime === 'day') {
      this.scene.background = new THREE.Color(0x5fa6e8);
      this.scene.fog = new THREE.Fog(0x73b3ec, 115, 290);
      this.hemiLight.color.setHex(0xdff2ff);
      this.hemiLight.groundColor.setHex(0x2a5229);
      this.hemiLight.intensity = 0.92;
      this.sunLight.color.setHex(0xfff5dc);
      this.sunLight.intensity = 1.75;
    } else {
      this.scene.background = new THREE.Color(0x071020);
      this.scene.fog = new THREE.Fog(0x081326, 105, 275);
      this.hemiLight.color.setHex(0x7fb4ff);
      this.hemiLight.groundColor.setHex(0x112b17);
      this.hemiLight.intensity = 0.72;
      this.sunLight.color.setHex(0xf5f9ff);
      this.sunLight.intensity = 1.65;
    }
  }

  _createBallTexture() {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 128;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 256, 128);

    // Classic modern match-ball geometric pattern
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

    // Shot trail ribbon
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
    // Active human player glowing broadcast ring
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

    // Directional chevron attached to active ring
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

    // Next-switch subtle indicator ring
    this.nextSwitchRing = new THREE.Mesh(
      new THREE.RingGeometry(0.58, 0.74, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.36, depthWrite: false })
    );
    this.nextSwitchRing.rotation.x = -Math.PI / 2;
    this.nextSwitchRing.position.y = 0.025;
    this.scene.add(this.nextSwitchRing);

    // Opponent active player ring (in multiplayer)
    this.oppRing = new THREE.Mesh(
      new THREE.RingGeometry(0.66, 0.86, 28),
      new THREE.MeshBasicMaterial({ color: 0xff4d6d, side: THREE.DoubleSide, transparent: true, opacity: 0.72, depthWrite: false })
    );
    this.oppRing.rotation.x = -Math.PI / 2;
    this.oppRing.position.y = 0.028;
    this.scene.add(this.oppRing);

    // === Penalty Shootout 3D Aim Reticle (faces -X toward behind-kicker camera) ===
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

    // === Penalty Goalkeeper Dive Zone Preview (visible ONLY to defending player!) ===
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

    // Alternating lush stadium grass stripes
    const stripes = 18;
    const sw = W / stripes;
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#2c7e35' : '#256f2e';
      ctx.fillRect(i * sw, 0, sw + 1, H);
    }

    // Subtle organic grass micro-grain
    ctx.fillStyle = 'rgba(255,255,255,0.025)';
    for (let i = 0; i < 6500; i++) {
      ctx.fillRect(Math.random() * W, Math.random() * H, 2, 2);
    }
    ctx.fillStyle = 'rgba(0,0,0,0.03)';
    for (let i = 0; i < 5500; i++) {
      ctx.fillRect(Math.random() * W, Math.random() * H, 2, 2);
    }

    // Crisp stadium paint lines
    const marginX = 76;
    const marginY = 64;
    const pw = W - marginX * 2;
    const ph = H - marginY * 2;
    const sx = pw / pitch.length;
    const sz = ph / pitch.width;

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = 5;

    // Outer boundary
    ctx.strokeRect(marginX, marginY, pw, ph);

    // Halfway line & center circle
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

    // Penalty boxes & 6-yard boxes on both ends
    const penW = pitch.penaltyDepth * sx;
    const penH = pitch.penaltyWidth * sz;
    const sixW = penW * 0.36;
    const sixH = penH * 0.48;

    // Left box
    ctx.strokeRect(marginX, H / 2 - penH / 2, penW, penH);
    ctx.strokeRect(marginX, H / 2 - sixH / 2, sixW, sixH);
    ctx.beginPath();
    ctx.arc(marginX + penW * 0.72, H / 2, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(marginX + penW * 0.72, H / 2, pitch.centerRadius * 0.85 * sx, -0.68, 0.68);
    ctx.stroke();

    // Right box
    ctx.strokeRect(W - marginX - penW, H / 2 - penH / 2, penW, penH);
    ctx.strokeRect(W - marginX - sixW, H / 2 - sixH / 2, sixW, sixH);
    ctx.beginPath();
    ctx.arc(W - marginX - penW * 0.72, H / 2, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(W - marginX - penW * 0.72, H / 2, pitch.centerRadius * 0.85 * sx, Math.PI - 0.68, Math.PI + 0.68);
    ctx.stroke();

    // Corner arcs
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
    // Clear existing stadium meshes
    while (this.stadiumGroup.children.length > 0) {
      const child = this.stadiumGroup.children.pop();
      if (child.geometry) child.geometry.dispose();
    }
    this.netMeshes = [];
    this.cornerFlags = [];
    this.crowdBaseMatrices = [];

    const halfLen = pitch.length * 0.5;
    const halfWid = pitch.width * 0.5;

    // 1. Pitch plane with apron margin matching canvas texture
    const { tex, apronScaleX, apronScaleZ } = this._createPitchTexture(pitch);
    const pitchPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(pitch.length * apronScaleX, pitch.width * apronScaleZ),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.88, metalness: 0.02 })
    );
    pitchPlane.rotation.x = -Math.PI / 2;
    pitchPlane.receiveShadow = true;
    this.stadiumGroup.add(pitchPlane);

    // Outer stadium apron concrete deck
    const apron = new THREE.Mesh(
      new THREE.PlaneGeometry(pitch.length + 52, pitch.width + 46),
      new THREE.MeshStandardMaterial({ color: 0x162231, roughness: 0.95 })
    );
    apron.rotation.x = -Math.PI / 2;
    apron.position.y = -0.05;
    apron.receiveShadow = true;
    this.stadiumGroup.add(apron);

    // 2. Both 3D Goals with posts, crossbar, stanchions, and checkered rippling nets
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

      // Rear support frame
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

      // Back net mesh (subdivided so we can ripple it on goals!)
      const backNet = new THREE.Mesh(new THREE.PlaneGeometry(gw, gh, 10, 6), netMat);
      backNet.position.set(backX, gh / 2, 0);
      backNet.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      backNet.userData = { side, basePositions: Float32Array.from(backNet.geometry.attributes.position.array) };
      this.netMeshes.push(backNet);
      goalGroup.add(backNet);

      // Top & Side nets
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

    // 3. Corner Flags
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

    // 4. Glowing LED Perimeter Advertising Boards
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
    // Far sideline LED board (-Z)
    const ledNorth = new THREE.Mesh(new THREE.BoxGeometry(pitch.length + 6, 1.15, 0.35), this.ledBoardMat);
    ledNorth.position.set(0, 0.58, -halfWid - 3.6);
    this.stadiumGroup.add(ledNorth);

    // Left & right endline LED boards (with gaps behind goals)
    const segW = (pitch.width - pitch.goalWidth) * 0.48;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const ledEnd = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.15, segW), this.ledBoardMat);
        ledEnd.position.set(sx * (halfLen + 4.4), 0.58, sz * (pitch.goalWidth * 0.5 + segW * 0.5 + 1.2));
        this.stadiumGroup.add(ledEnd);
      }
    }

    // 5. Tiered Stadium Grandstands & Roof Canopies (North, West, East full height; South low so Broadcast Tele camera has clean view!)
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

        // Populate GPU-instanced fans along this tier
        const fanCount = Math.floor(len / 1.55);
        for (let f = 0; f < fanCount; f++) {
          if (Math.random() < 0.16) continue; // realistic small gaps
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

      // Team-colored front fascia ribbon
      const fascia = new THREE.Mesh(new THREE.BoxGeometry(len, 0.75, 0.25), bannerMat);
      fascia.position.set(0, 0.95, 0.92);
      g.add(fascia);

      // Stadium overhanging roof canopy
      if (hasRoof) {
        const roofDepth = tiers * 1.85 + 3.5;
        const roof = new THREE.Mesh(new THREE.BoxGeometry(len + 2, 0.45, roofDepth), roofMat);
        roof.position.set(0, 3.8 + tiers * 1.05, -(tiers * 0.85));
        roof.rotation.x = 0.08;
        g.add(roof);

        // Glowing stadium under-roof light strip
        const strip = new THREE.Mesh(
          new THREE.BoxGeometry(len - 2, 0.2, 0.35),
          new THREE.MeshBasicMaterial({ color: 0xe0f2fe })
        );
        strip.position.set(0, 3.5 + tiers * 1.05, 1.3);
        g.add(strip);
      }

      this.stadiumGroup.add(g);
    };

    // North Stand (main broadcast backdrop!)
    addStand(0, -halfWid - 7.5, pitch.length + 14, 7, 0, homeBannerMat, true);
    // West Stand (behind left goal)
    addStand(-halfLen - 8.5, 0, pitch.width + 10, 6, Math.PI / 2, homeBannerMat, true);
    // East Stand (behind right goal)
    addStand(halfLen + 8.5, 0, pitch.width + 10, 6, -Math.PI / 2, awayBannerMat, true);

    // 6. GPU-Instanced Animated Crowd (Single Draw Call -> Blazing 60 FPS!)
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

    // 7. Four Iconic Corner Floodlight Towers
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

  _createJerseyTexture(primaryHex, secondaryHex, number) {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d');
    ctx.fillStyle = primaryHex;
    ctx.fillRect(0, 0, 128, 128);

    // Athletic chest & collar stripe accent
    ctx.fillStyle = secondaryHex;
    ctx.fillRect(0, 0, 128, 16);
    ctx.fillRect(0, 108, 128, 12);
    ctx.globalAlpha = 0.25;
    ctx.fillRect(46, 16, 36, 92);
    ctx.globalAlpha = 1.0;

    // Crisp jersey number
    ctx.font = '900 54px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = secondaryHex;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(number), 64, 66);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _buildPlayerMesh(p, teamStyle) {
    const root = new THREE.Group();
    const isGk = p.role === 'GK';
    const jerseyColor = isGk ? teamStyle.gkColor : teamStyle.primaryColor;
    const accentColor = isGk ? '#111827' : teamStyle.secondaryColor;
    const shortsColor = isGk ? '#111827' : teamStyle.shortsColor;
    const skinHex = SKIN_TONES[p.seed % SKIN_TONES.length];
    const hairHex = HAIR_COLORS[(p.seed >> 2) % HAIR_COLORS.length];

    const skinMat = new THREE.MeshStandardMaterial({ color: skinHex, roughness: 0.65 });
    const hairMat = new THREE.MeshStandardMaterial({ color: hairHex, roughness: 0.8 });
    const jerseyTex = this._createJerseyTexture(jerseyColor, accentColor, p.number);
    const jerseyMat = new THREE.MeshStandardMaterial({ map: jerseyTex, roughness: 0.55 });
    const sleeveMat = new THREE.MeshStandardMaterial({ color: jerseyColor, roughness: 0.55 });
    const shortsMat = new THREE.MeshStandardMaterial({ color: shortsColor, roughness: 0.65 });
    const sockMat = new THREE.MeshStandardMaterial({ color: jerseyColor, roughness: 0.7 });
    const bootMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.35 });
    const gloveMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 });

    // Articulated body container (lets us tilt/dive/slide the whole character!)
    const body = new THREE.Group();
    root.add(body);

    // Torso
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.68, 0.32), jerseyMat);
    torso.position.y = 1.16;
    torso.castShadow = true;
    body.add(torso);

    // Shorts pelvis
    const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.50, 0.28, 0.30), shortsMat);
    pelvis.position.y = 0.76;
    pelvis.castShadow = true;
    body.add(pelvis);

    // Head + Hair
    const head = new THREE.Group();
    head.position.y = 1.69;
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.21, 14, 12), skinMat);
    skull.castShadow = true;
    head.add(skull);
    const hair = new THREE.Mesh(
      new THREE.SphereGeometry(0.215, 12, 10, 0, Math.PI * 2, 0, Math.PI * 0.58),
      hairMat
    );
    hair.position.y = 0.03;
    head.add(hair);
    body.add(head);

    // Left & Right Legs (pivoted at hip!)
    const makeLeg = (sideX) => {
      const pivot = new THREE.Group();
      pivot.position.set(sideX, 0.72, 0);
      const thigh = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.32, 0.2), shortsMat);
      thigh.position.y = -0.14;
      pivot.add(thigh);
      const shin = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.32, 0.16), sockMat);
      shin.position.y = -0.44;
      shin.castShadow = true;
      pivot.add(shin);
      const boot = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.12, 0.28), bootMat);
      boot.position.set(0, -0.64, 0.05);
      pivot.add(boot);
      return pivot;
    };
    const leftLeg = makeLeg(-0.14);
    const rightLeg = makeLeg(0.14);
    body.add(leftLeg);
    body.add(rightLeg);

    // Left & Right Arms (pivoted at shoulder!)
    const makeArm = (sideX) => {
      const pivot = new THREE.Group();
      pivot.position.set(sideX, 1.44, 0);
      const sleeve = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.24, 0.16), sleeveMat);
      sleeve.position.y = -0.10;
      pivot.add(sleeve);
      const forearm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.30, 0.13), isGk ? sleeveMat : skinMat);
      forearm.position.y = -0.34;
      pivot.add(forearm);
      if (isGk) {
        const glove = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.14, 0.16), gloveMat);
        glove.position.y = -0.52;
        pivot.add(glove);
      }
      return pivot;
    };
    const leftArm = makeArm(-0.35);
    const rightArm = makeArm(0.35);
    body.add(leftArm);
    body.add(rightArm);

    // Soft ground shadow disc
    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.48, 16),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false })
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.015;
    root.add(shadow);

    this.scene.add(root);

    // Clean floating HTML nameplate (only shown for active player / ball carrier / opponent active)
    const nameplateEl = document.createElement('div');
    nameplateEl.className = 'player-nameplate';
    nameplateEl.innerHTML = `<span class="np-num">${p.number}</span><span class="np-name"></span>`;
    nameplateEl.querySelector('.np-name').textContent = p.name;
    this.nameplateContainer.appendChild(nameplateEl);

    return {
      root,
      body,
      leftLeg,
      rightLeg,
      leftArm,
      rightArm,
      nameplateEl,
      interp: { x: p.x, z: p.z, facing: p.facing },
    };
  }

  _clearPlayers() {
    for (const entry of this.playerMeshes.values()) {
      this.scene.remove(entry.root);
      if (entry.nameplateEl && entry.nameplateEl.parentNode) {
        entry.nameplateEl.parentNode.removeChild(entry.nameplateEl);
      }
    }
    this.playerMeshes.clear();
  }

  renderSnapshot(snapshot, dt, isMultiplayer) {
    if (!snapshot) return;
    dt = Math.min(dt, 0.05);

    // 1. Rebuild stadium ONLY when pitch size or team colors change; rebuild player meshes cleanly when roster changes
    const pitchKey = `${snapshot.pitch.length}x${snapshot.pitch.width}|${snapshot.teams[0].name}:${snapshot.teams[0].primaryColor}:${snapshot.teams[0].secondaryColor}|${snapshot.teams[1].name}:${snapshot.teams[1].primaryColor}:${snapshot.teams[1].secondaryColor}`;
    const rosterKey = `${pitchKey}|${snapshot.teams[0].shortsColor}:${snapshot.teams[1].shortsColor}|${snapshot.players.map((p) => `${p.id}:${p.name}:${p.number}:${p.role}`).join(',')}`;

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

    // 2. Smoothly update ball + spin + ground shadow + shot trail
    const b = snapshot.ball;
    this.ballInterp.x = lerp(this.ballInterp.x, b.x, tLerp);
    this.ballInterp.y = lerp(this.ballInterp.y, b.y, tLerp);
    this.ballInterp.z = lerp(this.ballInterp.z, b.z, tLerp);

    this.ballMesh.position.set(this.ballInterp.x, this.ballInterp.y, this.ballInterp.z);
    this.ballMesh.rotation.z -= b.vx * dt * 2.2;
    this.ballMesh.rotation.x += b.vz * dt * 2.2;
    this.ballMesh.rotation.y += b.spinY * dt * 1.8;

    const shadowScale = Math.max(0.42, 1.0 - (this.ballInterp.y - 0.24) * 0.08);
    this.ballShadow.position.set(this.ballInterp.x, 0.02, this.ballInterp.z);
    this.ballShadow.scale.set(shadowScale, shadowScale, 1);

    // Shot trail when ball moves briskly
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

    // 3. Update articulated 3D footballers & floating broadcast nameplates
    const myCtrl = snapshot.control[this.myTeamIndex];
    const oppCtrl = snapshot.control[1 - this.myTeamIndex];
    const nowSec = performance.now() * 0.001;

    this.activeRing.visible = false;
    this.activeArrow.visible = false;
    this.nextSwitchRing.visible = false;
    this.oppRing.visible = false;

    const screenW = window.innerWidth;
    const screenH = window.innerHeight;
    const projVec = new THREE.Vector3();

    for (const p of snapshot.players) {
      const entry = this.playerMeshes.get(p.id);
      if (!entry) continue;

      entry.interp.x = lerp(entry.interp.x, p.x, tLerp);
      entry.interp.z = lerp(entry.interp.z, p.z, tLerp);
      entry.interp.facing = lerpAngle(entry.interp.facing, p.facing, tLerp);

      entry.root.position.set(entry.interp.x, 0, entry.interp.z);
      // In our mesh, front faces +Z, whereas engine facing=0 is +X! Rotate by PI/2 - facing.
      entry.root.rotation.y = Math.PI / 2 - entry.interp.facing;

      // Procedural athletic limb animation
      const body = entry.body;
      body.position.y = 0;
      body.rotation.set(0, 0, 0);

      if (p.anim === 'jog' || p.anim === 'sprint') {
        const amp = p.anim === 'sprint' ? 0.92 : 0.56;
        const swing = Math.sin(p.animT * 1.15) * amp;
        entry.leftLeg.rotation.x = swing;
        entry.rightLeg.rotation.x = -swing;
        entry.leftArm.rotation.x = -swing * 0.82;
        entry.rightArm.rotation.x = swing * 0.82;
        entry.leftArm.rotation.z = 0.08;
        entry.rightArm.rotation.z = -0.08;
        body.position.y = Math.abs(Math.cos(p.animT * 1.15)) * (p.anim === 'sprint' ? 0.11 : 0.06);
        body.rotation.x = p.anim === 'sprint' ? 0.16 : 0.07;
      } else if (p.anim === 'kick') {
        entry.rightLeg.rotation.x = -1.22;
        entry.leftLeg.rotation.x = 0.35;
        entry.leftArm.rotation.x = -0.7;
        entry.rightArm.rotation.x = 0.5;
        body.rotation.x = -0.14;
      } else if (p.anim === 'slide') {
        body.position.y = -0.35;
        body.rotation.x = -1.12;
        entry.rightLeg.rotation.x = -0.45;
        entry.leftLeg.rotation.x = 0.65;
        entry.leftArm.rotation.z = 0.8;
        entry.rightArm.rotation.z = -0.8;
      } else if (p.anim === 'tackle') {
        body.rotation.x = 0.35;
        entry.rightLeg.rotation.x = -0.95;
        entry.leftLeg.rotation.x = 0.45;
      } else if (p.anim === 'dive') {
        const dirSign = p.diveZ >= 0 ? 1 : -1;
        // Align head-first dive with character's facing direction!
        const facingFlip = Math.cos(entry.interp.facing) < 0 ? -1 : 1;
        body.position.y = 0.16 + p.diveY * 0.72;
        body.rotation.z = dirSign * facingFlip * 1.32;
        entry.leftArm.rotation.x = -2.65;
        entry.rightArm.rotation.x = -2.65;
        entry.leftLeg.rotation.x = 0.15;
        entry.rightLeg.rotation.x = -0.15;
      } else if (p.anim === 'celebrate') {
        const bounce = Math.abs(Math.sin(nowSec * 9.5));
        body.position.y = bounce * 0.36;
        entry.leftArm.rotation.z = 2.45;
        entry.rightArm.rotation.z = -2.45;
        entry.leftArm.rotation.x = 0;
        entry.rightArm.rotation.x = 0;
        entry.leftLeg.rotation.x = Math.sin(nowSec * 9.5) * 0.45;
        entry.rightLeg.rotation.x = -Math.sin(nowSec * 9.5) * 0.45;
      } else {
        // Athletic breathing idle
        entry.leftLeg.rotation.x = 0;
        entry.rightLeg.rotation.x = 0;
        entry.leftArm.rotation.x = 0;
        entry.rightArm.rotation.x = 0;
        entry.leftArm.rotation.z = 0.1;
        entry.rightArm.rotation.z = -0.1;
        body.position.y = Math.sin(nowSec * 3.2 + p.id) * 0.02;
      }

      // Ground cursors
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

      // Show crisp floating colleague nameplate for active player, ball carrier, or opponent active
      const showPlate = isMyActive || isOppActive || b.ownerId === p.id || (snapshot.phase === 'GOAL' && snapshot.lastGoal?.scorerId === p.id);
      if (showPlate) {
        projVec.set(entry.interp.x, 2.38, entry.interp.z).project(this.camera);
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

    // 3b. Penalty Shootout 3D Aim Reticle & GK Dive Target (strictly privacy-scoped!)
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

      // Hide ground rings during penalty shootout for clean broadcast framing
      this.activeRing.visible = false;
      this.activeArrow.visible = false;
      this.nextSwitchRing.visible = false;
      this.oppRing.visible = false;
    } else {
      this.penaltyAimGroup.visible = false;
      this.penaltyGkTarget.visible = false;
    }

    // 4. Animate Stadium Atmosphere (LED scrolling, corner flags, rippling goal nets, jumping crowd!)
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

    // Ripple goal net vertices when ball hits back of net!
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

    // GPU-Instanced Crowd Bounce!
    const nearGoalBoost = Math.abs(this.ballInterp.x) > snapshot.pitch.length * 0.32 ? 0.35 : 0;
    this.crowdExcitement = Math.max(nearGoalBoost, this.crowdExcitement - dt * 0.25);
    if (this.crowdMesh && this.crowdBaseMatrices.length > 0) {
      const dummy = new THREE.Object3D();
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

    // 5. Update FIFA / eFootball Broadcast Camera
    this._updateCamera(snapshot, dt);

    // 6. Render frame!
    this.renderer.render(this.scene, this.camera);
  }

  _updateCamera(snapshot, dt) {
    const mode = this.cameraModes[this.cameraModeIndex];
    const pitch = snapshot.pitch;
    const halfLen = pitch.length * 0.5;
    const bx = this.ballInterp.x;
    const bz = this.ballInterp.z;

    let desiredPos = new THREE.Vector3();
    let desiredLook = new THREE.Vector3();

    if (snapshot.mode === 'penalty' && snapshot.penalty) {
      // Cinematic Behind-the-Kicker EA FC / eFootball Penalty Camera!
      const pen = snapshot.penalty;
      if (snapshot.phase === 'AIMING' || snapshot.phase === 'RUNUP') {
        desiredPos.set(pen.spotX - 11.4, 3.85, 0);
        desiredLook.set(pen.goalX, 1.42, 0);
      } else if (snapshot.phase === 'FLIGHT') {
        desiredPos.set(pen.spotX - 9.6, 3.65, bz * 0.22);
        desiredLook.set(pen.goalX, Math.max(1.1, this.ballInterp.y * 0.65), bz * 0.55);
      } else {
        // Dramatic follow-through / celebration angle on RESULT
        desiredPos.set(pen.spotX - 8.2, 4.4, bz * 0.35 + (pen.lastOutcome === 'goal' ? 3.2 : 0));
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
      // Dramatic Broadcast Goal Celebration Zoom!
      const scorer = this.playerMeshes.get(snapshot.lastGoal.scorerId);
      const sx = scorer ? scorer.interp.x : bx;
      const sz = scorer ? scorer.interp.z : bz;
      desiredLook.set(sx, 1.35, sz);
      desiredPos.set(sx * 0.85, 8.5, sz + 14.5);
    } else if (mode === 'coop') {
      // High tactical Co-op Wide camera
      const lookX = Math.max(-halfLen * 0.65, Math.min(halfLen * 0.65, bx * 0.72 + snapshot.ball.vx * 0.14));
      const lookZ = bz * 0.35;
      desiredLook.set(lookX, 0.4, lookZ);
      desiredPos.set(lookX * 0.88, 33.5, lookZ + 38.5);
    } else if (mode === 'pro') {
      // Dynamic End-to-End behind-your-team camera
      const attackDir = (this.myTeamIndex === 0 ? 1 : -1) * (snapshot.half === 1 ? 1 : -1);
      desiredLook.set(bx + attackDir * 10, 0.8, bz * 0.6);
      desiredPos.set(bx - attackDir * 24, 15.5, bz * 0.72);
    } else {
      // Iconic FIFA / eFootball Broadcast Tele Camera!
      const lookAheadX = Math.max(-6, Math.min(6, snapshot.ball.vx * 0.22));
      const lookAheadZ = Math.max(-3, Math.min(3, snapshot.ball.vz * 0.14));
      const lookX = Math.max(-halfLen * 0.78, Math.min(halfLen * 0.78, bx * 0.84 + lookAheadX));
      const lookZ = bz * 0.56 + lookAheadZ;
      // Subtle dramatic zoom-in when ball approaches either penalty box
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
