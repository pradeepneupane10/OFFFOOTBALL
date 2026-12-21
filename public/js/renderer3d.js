import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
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

// Fast deterministic PRNG so procedural grass, crowd & textures look crisp and repeatable
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    // Reusable scratch math objects (ZERO per-frame GC allocations -> silky 60 FPS on mobile!)
    this._tmpAxis = new THREE.Vector3();
    this._tmpQuat = new THREE.Quaternion();
    this._tmpProj = new THREE.Vector3();
    this._tmpDummy = new THREE.Object3D();
    this._tmpPos = new THREE.Vector3();
    this._tmpLook = new THREE.Vector3();

    this.scene = new THREE.Scene();

    // True PBR Image-Based Lighting (IBL) via RoomEnvironment -> realistic skin, cloth, metallic goalposts & ball!
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.56;
    pmrem.dispose();

    // Cinematic Broadcast Telephoto Lens (FOV 34 deg — replaces wide 1990s arcade distortion!)
    this.camera = new THREE.PerspectiveCamera(34, window.innerWidth / window.innerHeight, 0.5, 480);

    this.cameraModes = ['tele', 'coop', 'pro'];
    this.cameraModeIndex = 0;
    this.stadiumTime = 'night';
    this.myTeamIndex = 0;

    // Camera smooth state
    this.camLookTarget = new THREE.Vector3(0, 0.6, 0);
    this.camPosCurrent = new THREE.Vector3(0, 26, 39);
    this.shakeIntensity = 0;

    // Shared procedural PBR normal maps (created once, reused cleanly across all players & pitch!)
    this.clothNormalMap = this._createClothNormalMap();
    this.turfNormalMap = this._createTurfNormalMap();

    // Blender-authored sculpted 3D footballer GLB template
    this.playerTemplate = null;
    this.templateLoaded = false;
    this._loadBlenderFootballerModel();

    // World groups & disposables
    this.stadiumGroup = new THREE.Group();
    this.scene.add(this.stadiumGroup);
    this.stadiumDisposables = [];

    this.skyMesh = null;
    this.skyTex = null;
    this.floodlightBeams = [];

    this.playerMeshes = new Map();
    this.builtPitchKey = '';
    this.builtRosterKey = '';

    // Live Stadium Jumbotrons
    this.jumbotronCanvas = null;
    this.jumbotronCtx = null;
    this.jumbotronTex = null;
    this.lastJumbotronKey = '';

    // Animated Stadium Camera Flashes & Waving Stand Flags (NO 1991 LEGO Cubes!)
    this.flashMesh = null;
    this.flashMeta = [];
    this.crowdExcitement = 0;

    // Rippling nets & flags
    this.netMeshes = [];
    this.cornerFlags = [];
    this.ledBoardMat = null;
    this.ledBannerCanvas = null;
    this.ledBannerCtx = null;
    this.ledBannerTexture = null;
    this.ledGoalTimer = 0;

    // Active player, pass-target preview, next-switch & opponent ground rings
    this.activeRing = null;
    this.activeArrow = null;
    this.passTargetRing = null;
    this.passTargetInner = null;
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
    this.fillLight = null;
    this.rimLight = null;

    this._initSkyDome();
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
    this._clearPlayers();
    this._disposeStadium();
    if (this.envRT) this.envRT.dispose();
    if (this.clothNormalMap) this.clothNormalMap.dispose();
    if (this.turfNormalMap) this.turfNormalMap.dispose();
    if (this.skyTex) this.skyTex.dispose();
    this.renderer.dispose();
  }

  setMyTeam(teamIdx) {
    this.myTeamIndex = teamIdx === 1 ? 1 : 0;
  }

  setStadiumTime(mode) {
    this.stadiumTime = mode === 'day' ? 'day' : 'night';
    this._updateSkyTexture();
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
    this.ledGoalTimer = 3.8;
    this.triggerCameraShake(0.75);
    this._drawLedBanner(`GOOOAL!!  ${teamName.toUpperCase()}  •  OFFICE FC 26  •  GOOOAL!!`, colorHex || '#00f5a0');
    this.lastJumbotronKey = '';
  }

  // ===========================================================================
  // PROCEDURAL NORMAL MAPS (Woven Athletic Cloth + Stadium Grass Blades)
  // ===========================================================================
  _createClothNormalMap() {
    const S = 256;
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(S, S);
    const d = img.data;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        // Fine athletic micro-mesh knit weave + soft organic vertical/diagonal jersey folds
        const weaveX = Math.sin(x * 1.55) * 0.14;
        const weaveY = Math.sin(y * 1.55) * 0.14;
        const foldX = Math.sin(x * 0.098 + Math.sin(y * 0.049) * 1.4) * 0.24;
        const foldY = Math.cos(y * 0.074 + Math.sin(x * 0.074)) * 0.12;
        const nx = Math.max(-1, Math.min(1, weaveX + foldX));
        const ny = Math.max(-1, Math.min(1, weaveY + foldY));
        const nz = Math.sqrt(Math.max(0.1, 1 - nx * nx - ny * ny));
        const idx = (y * S + x) * 4;
        d[idx] = Math.round((nx * 0.5 + 0.5) * 255);
        d[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        d[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(2, 2);
    tex.flipY = false;
    return tex;
  }

  _createTurfNormalMap() {
    const S = 256;
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(S, S);
    const d = img.data;
    const rand = mulberry32(90210);
    // Generate smooth grass-blade micro-height field then compute tangent normals
    const h = new Float32Array(S * S);
    for (let i = 0; i < S * S; i++) {
      const gx = i % S;
      const gy = (i / S) | 0;
      const tuft = Math.sin(gx * 0.25) * Math.cos(gy * 0.25) * 0.25;
      h[i] = (rand() - 0.5) * 0.9 + tuft;
    }
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const xm = (x - 1 + S) % S;
        const xp = (x + 1) % S;
        const ym = (y - 1 + S) % S;
        const yp = (y + 1) % S;
        const dx = (h[y * S + xp] - h[y * S + xm]) * 0.85;
        const dy = (h[yp * S + x] - h[ym * S + x]) * 0.85;
        const len = Math.hypot(dx, dy, 1.0);
        const idx = (y * S + x) * 4;
        d[idx] = Math.round((-dx / len * 0.5 + 0.5) * 255);
        d[idx + 1] = Math.round((-dy / len * 0.5 + 0.5) * 255);
        d[idx + 2] = Math.round((1.0 / len * 0.5 + 0.5) * 255);
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(34, 22);
    return tex;
  }

  // ===========================================================================
  // ATMOSPHERIC STADIUM SKY DOME (Rich Broadcast Twilight / Sunny Sky!)
  // ===========================================================================
  _initSkyDome() {
    const geo = new THREE.SphereGeometry(285, 32, 20);
    const mat = new THREE.MeshBasicMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.skyMesh = new THREE.Mesh(geo, mat);
    this.scene.add(this.skyMesh);
    this._updateSkyTexture();
  }

  _updateSkyTexture() {
    const W = 1024;
    const H = 512;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    const rand = mulberry32(4242);

    if (this.stadiumTime === 'day') {
      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0.0, '#1b5db8');
      grad.addColorStop(0.28, '#4c96e0');
      grad.addColorStop(0.47, '#a8d6f9');
      grad.addColorStop(0.54, '#e3f1fc');
      grad.addColorStop(1.0, '#46684f');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);

      // Soft sunlit cumulus clouds across upper hemisphere
      for (let i = 0; i < 65; i++) {
        const cx = rand() * W;
        const cy = 65 + rand() * 155;
        const rx = 38 + rand() * 92;
        const ry = 10 + rand() * 22;
        const cg = ctx.createRadialGradient(cx, cy, 4, cx, cy, rx);
        cg.addColorStop(0, 'rgba(255, 255, 255, 0.42)');
        cg.addColorStop(0.6, 'rgba(240, 248, 255, 0.16)');
        cg.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = cg;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // UEFA Champions League broadcast stadium night twilight sky (deep blue + warm stadium glow!)
      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0.0, '#040917');
      grad.addColorStop(0.25, '#09152b');
      grad.addColorStop(0.42, '#132a4f');
      grad.addColorStop(0.50, '#224573');
      grad.addColorStop(0.56, '#142640');
      grad.addColorStop(1.0, '#070f1d');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);

      // Subtle stadium light-pollution glow bands along the horizon
      for (let i = 0; i < 4; i++) {
        const gx = (i + 0.5) * (W / 4);
        const glow = ctx.createRadialGradient(gx, H * 0.5, 10, gx, H * 0.5, 190);
        glow.addColorStop(0, 'rgba(130, 190, 255, 0.24)');
        glow.addColorStop(0.5, 'rgba(65, 120, 200, 0.08)');
        glow.addColorStop(1, 'rgba(10, 20, 40, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, H * 0.2, W, H * 0.5);
      }

      // Faint high-altitude atmospheric clouds & crisp distant stars
      for (let i = 0; i < 40; i++) {
        const cx = rand() * W;
        const cy = 90 + rand() * 130;
        const rx = 50 + rand() * 110;
        const ry = 8 + rand() * 18;
        ctx.fillStyle = 'rgba(85, 130, 195, 0.08)';
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      for (let i = 0; i < 140; i++) {
        const sx = rand() * W;
        const sy = rand() * (H * 0.34);
        const alpha = 0.25 + rand() * 0.55;
        ctx.fillStyle = `rgba(225, 240, 255, ${alpha.toFixed(2)})`;
        ctx.fillRect(sx, sy, 1.5, 1.5);
      }
    }

    if (this.skyTex) this.skyTex.dispose();
    this.skyTex = new THREE.CanvasTexture(c);
    this.skyTex.colorSpace = THREE.SRGBColorSpace;
    this.skyMesh.material.map = this.skyTex;
    this.skyMesh.material.needsUpdate = true;
  }

  // ===========================================================================
  // 4-POINT BROADCAST STADIUM FLOODLIGHT RIG
  // ===========================================================================
  _initLights() {
    this.hemiLight = new THREE.HemisphereLight(0xa8d4ff, 0x204723, 0.72);
    this.scene.add(this.hemiLight);

    // Primary Broadcast Stadium Floodlight Key
    this.sunLight = new THREE.DirectionalLight(0xfff8ee, 1.85);
    this.sunLight.position.set(34, 62, 38);
    this.sunLight.castShadow = true;
    const shadowRes = this.isMobileGpu ? 1024 : 2048;
    this.sunLight.shadow.mapSize.width = shadowRes;
    this.sunLight.shadow.mapSize.height = shadowRes;
    this.sunLight.shadow.camera.near = 12;
    this.sunLight.shadow.camera.far = 200;
    const d = 68;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.00035;
    this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight);

    // Opposing Cool Stadium Floodlight Fill (creates iconic double-lit broadcast look!)
    this.fillLight = new THREE.DirectionalLight(0xbadbff, 0.75);
    this.fillLight.position.set(-42, 48, -32);
    this.scene.add(this.fillLight);

    // Subtle Rim Backlight separating players & hair crisply from the turf!
    this.rimLight = new THREE.DirectionalLight(0xd9ecff, 0.45);
    this.rimLight.position.set(-22, 26, 46);
    this.scene.add(this.rimLight);

    this._applyLightingMood();
  }

  _applyLightingMood() {
    const isDay = this.stadiumTime === 'day';
    if (isDay) {
      this.scene.background = new THREE.Color(0x6eb3ec);
      this.scene.fog = new THREE.FogExp2(0x8ec4ed, 0.0024);
      this.scene.environmentIntensity = 0.72;
      this.renderer.toneMappingExposure = 1.10;
      this.hemiLight.color.setHex(0xdff2ff);
      this.hemiLight.groundColor.setHex(0x2a5629);
      this.hemiLight.intensity = 0.88;
      this.sunLight.color.setHex(0xfff4d8);
      this.sunLight.intensity = 2.05;
      this.fillLight.color.setHex(0x9ed0ff);
      this.fillLight.intensity = 0.55;
      this.rimLight.intensity = 0.35;
    } else {
      this.scene.background = new THREE.Color(0x0b172c);
      this.scene.fog = new THREE.FogExp2(0x0e1d36, 0.0028);
      this.scene.environmentIntensity = 0.56;
      this.renderer.toneMappingExposure = 1.06;
      this.hemiLight.color.setHex(0x9bc5ff);
      this.hemiLight.groundColor.setHex(0x1b4220);
      this.hemiLight.intensity = 0.70;
      this.sunLight.color.setHex(0xfcfdff);
      this.sunLight.intensity = 1.90;
      this.fillLight.color.setHex(0x9cc8ff);
      this.fillLight.intensity = 0.76;
      this.rimLight.intensity = 0.48;
    }
    for (const beam of this.floodlightBeams) {
      beam.visible = !isDay;
    }
  }

  // ===========================================================================
  // MODERN CHAMPIONS-LEAGUE / WORLD-CUP MATCH BALL (Albedo + Stitched Normal Map!)
  // ===========================================================================
  _createBallAssets() {
    const W = 512;
    const H = 256;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');

    // Pearl-white thermally bonded synthetic leather base
    const baseGrad = ctx.createLinearGradient(0, 0, 0, H);
    baseGrad.addColorStop(0, '#eef2f6');
    baseGrad.addColorStop(0.5, '#ffffff');
    baseGrad.addColorStop(1, '#e6ecf2');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, W, H);

    // Subtle micro-dimple grain across ball leather
    const rand = mulberry32(777);
    ctx.fillStyle = 'rgba(0,0,0,0.035)';
    for (let i = 0; i < 2400; i++) {
      ctx.fillRect(rand() * W, rand() * H, 2, 2);
    }

    // Modern crisp geometric star panels (UEFA / World Cup inspired)
    const centers = [];
    for (let row = 0; row < 4; row++) {
      const y = 32 + row * 64;
      const cols = 6;
      for (let col = 0; col < cols; col++) {
        const x = ((col + (row % 2) * 0.5) / cols) * W;
        centers.push([x, y, (row + col) % 3]);
      }
    }

    // Seam lines connecting neighboring star centers
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.25)';
    ctx.lineWidth = 2.5;
    for (const [cx, cy] of centers) {
      ctx.beginPath();
      ctx.arc(cx, cy, 34, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Draw crisp navy/emerald/cyan modern match-ball stars
    const starColors = ['#0f172a', '#0284c7', '#0f172a'];
    const trimColors = ['#38bdf8', '#00f5a0', '#facc15'];
    for (const [cx, cy, ci] of centers) {
      for (const ox of [0, W, -W]) {
        ctx.save();
        ctx.translate(cx + ox, cy);
        ctx.beginPath();
        for (let k = 0; k < 10; k++) {
          const r = k % 2 === 0 ? 22 : 11;
          const a = (k / 10) * Math.PI * 2 - Math.PI / 2;
          const px = Math.cos(a) * r;
          const py = Math.sin(a) * r;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = starColors[ci];
        ctx.fill();
        ctx.lineWidth = 2.2;
        ctx.strokeStyle = trimColors[ci];
        ctx.stroke();
        ctx.restore();
      }
    }

    const albedo = new THREE.CanvasTexture(c);
    albedo.colorSpace = THREE.SRGBColorSpace;

    // Stitched seam normal map
    const nc = document.createElement('canvas');
    nc.width = 256;
    nc.height = 128;
    const nctx = nc.getContext('2d');
    nctx.fillStyle = '#8080ff';
    nctx.fillRect(0, 0, 256, 128);
    nctx.strokeStyle = '#6060e0';
    nctx.lineWidth = 3;
    for (const [cx, cy] of centers) {
      nctx.beginPath();
      nctx.arc(cx * 0.5, cy * 0.5, 14, 0, Math.PI * 2);
      nctx.stroke();
    }
    const normal = new THREE.CanvasTexture(nc);
    return { albedo, normal };
  }

  _initBall() {
    const { albedo, normal } = this._createBallAssets();
    const geo = new THREE.SphereGeometry(0.25, 28, 22);
    const mat = new THREE.MeshStandardMaterial({
      map: albedo,
      normalMap: normal,
      normalScale: new THREE.Vector2(0.55, 0.55),
      roughness: 0.24,
      metalness: 0.06,
    });
    this.ballMesh = new THREE.Mesh(geo, mat);
    this.ballMesh.castShadow = true;
    this.scene.add(this.ballMesh);

    // Soft radial contact shadow (replaces hard flat black circle!)
    const sc = document.createElement('canvas');
    sc.width = 64;
    sc.height = 64;
    const sctx = sc.getContext('2d');
    const sg = sctx.createRadialGradient(32, 32, 4, 32, 32, 30);
    sg.addColorStop(0, 'rgba(0,0,0,0.62)');
    sg.addColorStop(0.55, 'rgba(0,0,0,0.28)');
    sg.addColorStop(1, 'rgba(0,0,0,0)');
    sctx.fillStyle = sg;
    sctx.fillRect(0, 0, 64, 64);
    const shTex = new THREE.CanvasTexture(sc);
    const shMat = new THREE.MeshBasicMaterial({ map: shTex, transparent: true, opacity: 0.78, depthWrite: false });
    this.ballShadow = new THREE.Mesh(new THREE.PlaneGeometry(0.76, 0.76), shMat);
    this.ballShadow.rotation.x = -Math.PI / 2;
    this.ballShadow.position.y = 0.02;
    this.scene.add(this.ballShadow);

    const trailGeo = new THREE.BufferGeometry();
    const positions = new Float32Array(18 * 3);
    trailGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const trailMat = new THREE.LineBasicMaterial({
      color: 0xe0f7ff,
      transparent: true,
      opacity: 0.38,
    });
    this.ballTrailLine = new THREE.Line(trailGeo, trailMat);
    this.ballTrailLine.frustumCulled = false;
    this.scene.add(this.ballTrailLine);
  }

  _initCursors() {
    // Sleek EA FC / eFootball Ground Player Ring + Directional Aim Chevron
    const ringGeo = new THREE.RingGeometry(0.62, 0.80, 36);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x00f5a0,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
    this.activeRing = new THREE.Mesh(ringGeo, ringMat);
    this.activeRing.rotation.x = -Math.PI / 2;
    this.activeRing.position.y = 0.03;
    this.scene.add(this.activeRing);

    const triShape = new THREE.Shape();
    triShape.moveTo(1.26, 0);
    triShape.lineTo(0.86, 0.24);
    triShape.lineTo(0.86, -0.24);
    triShape.closePath();
    const triGeo = new THREE.ShapeGeometry(triShape);
    this.activeArrow = new THREE.Mesh(
      triGeo,
      new THREE.MeshBasicMaterial({ color: 0x00f5a0, side: THREE.DoubleSide, transparent: true, opacity: 0.92, depthWrite: false })
    );
    this.activeArrow.rotation.x = -Math.PI / 2;
    this.activeArrow.position.y = 0.035;
    this.scene.add(this.activeArrow);

    // LIVE PASS TARGET LOCK RING (Shows clearly WHICH teammate will receive your pass!)
    this.passTargetRing = new THREE.Mesh(
      new THREE.RingGeometry(0.66, 0.84, 32),
      new THREE.MeshBasicMaterial({
        color: 0x38f2ff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      })
    );
    this.passTargetRing.rotation.x = -Math.PI / 2;
    this.passTargetRing.position.y = 0.032;
    this.passTargetRing.visible = false;
    this.scene.add(this.passTargetRing);

    this.passTargetInner = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.50, 28),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      })
    );
    this.passTargetInner.rotation.x = -Math.PI / 2;
    this.passTargetInner.position.y = 0.033;
    this.passTargetInner.visible = false;
    this.scene.add(this.passTargetInner);

    this.nextSwitchRing = new THREE.Mesh(
      new THREE.RingGeometry(0.56, 0.70, 28),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.34, depthWrite: false })
    );
    this.nextSwitchRing.rotation.x = -Math.PI / 2;
    this.nextSwitchRing.position.y = 0.025;
    this.scene.add(this.nextSwitchRing);

    this.oppRing = new THREE.Mesh(
      new THREE.RingGeometry(0.62, 0.78, 28),
      new THREE.MeshBasicMaterial({ color: 0xff4d6d, side: THREE.DoubleSide, transparent: true, opacity: 0.70, depthWrite: false })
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
    const aimOuter = new THREE.Mesh(new THREE.RingGeometry(0.28, 0.36, 32), this.penaltyAimRingMat);
    const aimInner = new THREE.Mesh(new THREE.CircleGeometry(0.07, 16), this.penaltyAimRingMat);
    const crossH = new THREE.Mesh(new THREE.PlaneGeometry(0.86, 0.042), this.penaltyAimRingMat);
    const crossV = new THREE.Mesh(new THREE.PlaneGeometry(0.042, 0.86), this.penaltyAimRingMat);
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
    this.penaltyGkTarget = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.60, 28), this.penaltyGkTargetMat);
    this.penaltyGkTarget.rotation.y = -Math.PI / 2;
    this.penaltyGkTarget.renderOrder = 19;
    this.penaltyGkTarget.visible = false;
    this.scene.add(this.penaltyGkTarget);
  }

  // ===========================================================================
  // PHOTOREALISTIC PBR STADIUM TURF (2048x1024 Albedo + Roughness Map!)
  // ===========================================================================
  _createPitchAssets(pitch) {
    const W = 2048;
    const H = 1024;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    const rand = mulberry32(1337);

    // Deep natural UEFA broadcast stadium turf tones (replaces flat neon arcade green!)
    const stripes = 18;
    const sw = W / stripes;
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#2b6b30' : '#235c28';
      ctx.fillRect(i * sw, 0, sw + 1, H);
    }

    // Subtle horizontal cross-mow directional bands (authentic Premier League turf look!)
    const hStripes = 10;
    const sh = H / hStripes;
    for (let j = 0; j < hStripes; j++) {
      ctx.fillStyle = j % 2 === 0 ? 'rgba(255, 255, 255, 0.022)' : 'rgba(0, 0, 0, 0.022)';
      ctx.fillRect(0, j * sh, W, sh + 1);
    }

    // Organic lush grass-blade grain & tonal clumps
    for (let i = 0; i < 24000; i++) {
      const gx = rand() * W;
      const gy = rand() * H;
      const light = rand() > 0.48;
      ctx.fillStyle = light ? 'rgba(140, 210, 110, 0.048)' : 'rgba(12, 38, 16, 0.062)';
      ctx.fillRect(gx, gy, 1.5 + rand() * 3.5, 1.5 + rand() * 2.5);
    }

    const marginX = 76;
    const marginY = 64;
    const pw = W - marginX * 2;
    const ph = H - marginY * 2;
    const sx = pw / pitch.length;
    const sz = ph / pitch.width;

    // Realistic subtle goalmouth & penalty-spot turf wear (natural sandy-olive grass scuff!)
    const drawWear = (cx, cy, rx, ry, alpha) => {
      const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, rx);
      g.addColorStop(0, `rgba(125, 112, 68, ${alpha})`);
      g.addColorStop(0.55, `rgba(92, 102, 54, ${alpha * 0.45})`);
      g.addColorStop(1, 'rgba(92, 102, 54, 0)');
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1, ry / rx);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    const penW = pitch.penaltyDepth * sx;
    const penH = pitch.penaltyWidth * sz;
    const sixW = penW * 0.36;
    const sixH = penH * 0.48;

    drawWear(marginX + sixW * 0.25, H / 2, sixW * 0.72, sixH * 0.42, 0.26);
    drawWear(W - marginX - sixW * 0.25, H / 2, sixW * 0.72, sixH * 0.42, 0.26);
    drawWear(marginX + penW * 0.68, H / 2, 22, 22, 0.22);
    drawWear(W - marginX - penW * 0.68, H / 2, 22, 22, 0.22);
    drawWear(W / 2, H / 2, 26, 26, 0.14);

    // Subtle stadium perimeter darkening around outer pitch surround
    const edgeVig = ctx.createRadialGradient(W / 2, H / 2, H * 0.38, W / 2, H / 2, W * 0.62);
    edgeVig.addColorStop(0, 'rgba(0,0,0,0)');
    edgeVig.addColorStop(1, 'rgba(5, 16, 10, 0.28)');
    ctx.fillStyle = edgeVig;
    ctx.fillRect(0, 0, W, H);

    // Crisp Broadcast Chalk Lines
    ctx.strokeStyle = 'rgba(246, 250, 248, 0.92)';
    ctx.fillStyle = 'rgba(246, 250, 248, 0.92)';
    ctx.lineWidth = 4.6;

    ctx.strokeRect(marginX, marginY, pw, ph);

    ctx.beginPath();
    ctx.moveTo(W / 2, marginY);
    ctx.lineTo(W / 2, H - marginY);
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(W / 2, H / 2, pitch.centerRadius * sx, pitch.centerRadius * sz, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 6.5, 0, Math.PI * 2);
    ctx.fill();

    // Left Penalty Box & Arc
    ctx.strokeRect(marginX, H / 2 - penH / 2, penW, penH);
    ctx.strokeRect(marginX, H / 2 - sixH / 2, sixW, sixH);
    ctx.beginPath();
    ctx.arc(marginX + penW * 0.68, H / 2, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(marginX + penW * 0.68, H / 2, pitch.centerRadius * 0.85 * sx, -0.68, 0.68);
    ctx.stroke();

    // Right Penalty Box & Arc
    ctx.strokeRect(W - marginX - penW, H / 2 - penH / 2, penW, penH);
    ctx.strokeRect(W - marginX - sixW, H / 2 - sixH / 2, sixW, sixH);
    ctx.beginPath();
    ctx.arc(W - marginX - penW * 0.68, H / 2, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(W - marginX - penW * 0.68, H / 2, pitch.centerRadius * 0.85 * sx, Math.PI - 0.68, Math.PI + 0.68);
    ctx.stroke();

    // Corner Arcs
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

    const albedoTex = new THREE.CanvasTexture(c);
    albedoTex.colorSpace = THREE.SRGBColorSpace;
    albedoTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());

    // Matching Roughness Map (alternating mowed grass blades reflect stadium floodlights differently!)
    const rc = document.createElement('canvas');
    rc.width = 512;
    rc.height = 256;
    const rctx = rc.getContext('2d');
    const rsw = 512 / stripes;
    for (let i = 0; i < stripes; i++) {
      const val = i % 2 === 0 ? 198 : 226; // 0.77 vs 0.89 roughness -> silky floodlight stripe sheen!
      rctx.fillStyle = `rgb(${val},${val},${val})`;
      rctx.fillRect(i * rsw, 0, rsw + 1, 256);
    }
    const roughTex = new THREE.CanvasTexture(rc);

    return { albedoTex, roughTex, apronScaleX: W / pw, apronScaleZ: H / ph };
  }

  _createNetTexture() {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 128, 128);
    // Crisp modern stadium hexagonal/diamond tensioned goal netting
    ctx.strokeStyle = 'rgba(245, 250, 255, 0.80)';
    ctx.lineWidth = 2.4;
    const step = 16;
    for (let y = -16; y <= 144; y += step) {
      for (let x = -16; x <= 144; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, y + step * 0.5);
        ctx.lineTo(x + step * 0.5, y);
        ctx.lineTo(x + step, y + step * 0.5);
        ctx.lineTo(x + step * 0.5, y + step);
        ctx.closePath();
        ctx.stroke();
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(6, 2.4);
    return tex;
  }

  // ===========================================================================
  // PHOTOREALISTIC PROCEDURAL CROWD STAND TEXTURE (Eliminates 1991 LEGO Cubes!)
  // ===========================================================================
  _createCrowdStandTexture(teamA, teamB, primaryBias = 0) {
    const W = 1024;
    const H = 512;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    const rand = mulberry32(primaryBias === 1 ? 8801 : primaryBias === 2 ? 9902 : 7703);

    // Concrete tiered bowl base
    ctx.fillStyle = '#0e1726';
    ctx.fillRect(0, 0, W, H);

    const rows = 18;
    const rowH = H / rows;
    const skinTones = ['#d8a984', '#c58f6a', '#e6be9a', '#8d5d3f', '#b57d59', '#f0cfb2'];
    const darkCoats = ['#111827', '#1e293b', '#273142', '#172033', '#2d3748', '#0f172a', '#374151', '#1c2434'];

    const colA = new THREE.Color(teamA.primaryColor);
    const colB = new THREE.Color(teamB.primaryColor);
    // Slightly desaturate & tone crowd jerseys for realistic night-stadium depth (never neon!)
    const jerseyA = `#${colA.clone().lerp(new THREE.Color('#182232'), 0.25).getHexString()}`;
    const jerseyB = `#${colB.clone().lerp(new THREE.Color('#182232'), 0.25).getHexString()}`;

    // Vertical stadium stairway aisles
    const aisleXs = [128, 340, 512, 684, 896];
    const isNearAisle = (x) => aisleXs.some((ax) => Math.abs(x - ax) < 16);

    for (let r = 0; r < rows; r++) {
      const yTop = r * rowH;
      // Concrete tier step riser
      ctx.fillStyle = r % 2 === 0 ? '#141f31' : '#101a2a';
      ctx.fillRect(0, yTop, W, rowH);
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(0, yTop, W, 3);

      // Yellow safety concrete aisle stairs
      for (const ax of aisleXs) {
        ctx.fillStyle = '#253247';
        ctx.fillRect(ax - 13, yTop, 26, rowH);
        ctx.fillStyle = 'rgba(250, 204, 21, 0.36)';
        ctx.fillRect(ax - 12, yTop + rowH - 3, 24, 2);
      }

      // Densely packed realistic seated & cheering spectators!
      const fanStep = 8.4;
      for (let x = 5; x < W - 5; x += fanStep) {
        if (isNearAisle(x)) continue;
        if (rand() < 0.08) {
          // Empty stadium seat shell
          ctx.fillStyle = '#1d2d44';
          ctx.fillRect(x - 3, yTop + 8, 6, rowH - 10);
          continue;
        }
        const jx = x + (rand() - 0.5) * 2.5;
        const jy = yTop + 6 + rand() * 4;
        const roll = rand();
        let shirtCol;
        if (primaryBias === 1) {
          shirtCol = roll < 0.44 ? jerseyA : roll < 0.54 ? '#dbe4ee' : darkCoats[(rand() * darkCoats.length) | 0];
        } else if (primaryBias === 2) {
          shirtCol = roll < 0.44 ? jerseyB : roll < 0.54 ? '#dbe4ee' : darkCoats[(rand() * darkCoats.length) | 0];
        } else {
          shirtCol =
            roll < 0.24
              ? jerseyA
              : roll < 0.42
              ? jerseyB
              : roll < 0.50
              ? '#cfd9e6'
              : darkCoats[(rand() * darkCoats.length) | 0];
        }

        // Rounded shoulders / torso silhouette
        ctx.fillStyle = shirtCol;
        ctx.beginPath();
        ctx.ellipse(jx, jy + 10, 4.4, 7.5, 0, Math.PI, Math.PI * 2);
        ctx.fill();
        ctx.fillRect(jx - 4.4, jy + 10, 8.8, rowH - (jy - yTop) - 6);

        // Subtle club scarf across some fans
        if (rand() < 0.12) {
          ctx.fillStyle = primaryBias === 2 ? teamB.secondaryColor : teamA.secondaryColor;
          ctx.fillRect(jx - 3.5, jy + 7, 7, 2.2);
        }

        // Realistic head & hair crown
        const skin = skinTones[(rand() * skinTones.length) | 0];
        ctx.fillStyle = skin;
        ctx.beginPath();
        ctx.arc(jx, jy + 1.5, 2.7, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = rand() < 0.78 ? '#151210' : '#4a3728';
        ctx.beginPath();
        ctx.arc(jx, jy + 0.5, 2.7, Math.PI, Math.PI * 2);
        ctx.fill();
      }
    }

    // Authentic overhead stadium roof shadow falloff (upper rows tucked beneath canopy!)
    const shadowGrad = ctx.createLinearGradient(0, 0, 0, H);
    shadowGrad.addColorStop(0.0, 'rgba(3, 8, 18, 0.72)');
    shadowGrad.addColorStop(0.32, 'rgba(6, 12, 24, 0.28)');
    shadowGrad.addColorStop(0.82, 'rgba(0, 0, 0, 0.04)');
    shadowGrad.addColorStop(1.0, 'rgba(0, 0, 0, 0.35)');
    ctx.fillStyle = shadowGrad;
    ctx.fillRect(0, 0, W, H);

    // Subtle fan banners draped over front concrete fascia
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(0, H - 18, W, 18);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.repeat.set(2, 1);
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    return tex;
  }

  // ===========================================================================
  // ILLUMINATED GLASS VIP HOSPITALITY SKYBOX TIER TEXTURE
  // ===========================================================================
  _createVipSkyboxTexture() {
    const W = 512;
    const H = 96;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');

    ctx.fillStyle = '#0d1524';
    ctx.fillRect(0, 0, W, H);

    const boxes = 8;
    const bw = W / boxes;
    for (let i = 0; i < boxes; i++) {
      const bx = i * bw + 4;
      const w = bw - 8;
      // Warm golden-amber executive suite glow behind tinted glass
      const lg = ctx.createLinearGradient(0, 10, 0, H - 10);
      lg.addColorStop(0, '#ffe3a8');
      lg.addColorStop(0.35, '#d69e56');
      lg.addColorStop(0.75, '#4b3828');
      lg.addColorStop(1, '#1a1e2e');
      ctx.fillStyle = lg;
      ctx.fillRect(bx, 12, w, H - 24);

      // Overhead suite downlights
      ctx.fillStyle = '#fffbeb';
      ctx.fillRect(bx + 8, 15, 10, 3);
      ctx.fillRect(bx + w - 18, 15, 10, 3);

      // Subtle window mullion dividers & specular diagonal glass sheen
      ctx.fillStyle = 'rgba(10, 18, 32, 0.72)';
      ctx.fillRect(bx + w * 0.5 - 1.5, 12, 3, H - 24);
      ctx.fillStyle = 'rgba(200, 230, 255, 0.14)';
      ctx.beginPath();
      ctx.moveTo(bx, 12);
      ctx.lineTo(bx + w * 0.45, 12);
      ctx.lineTo(bx + w * 0.15, H - 12);
      ctx.lineTo(bx, H - 12);
      ctx.closePath();
      ctx.fill();
    }

    // Architectural brushed steel fascia borders
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, W, 11);
    ctx.fillRect(0, H - 11, W, 11);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.repeat.set(4, 1);
    return tex;
  }

  // ===========================================================================
  // SOFT VOLUMETRIC STADIUM FLOODLIGHT HAZE BEAM TEXTURE
  // ===========================================================================
  _createVolumetricBeamTexture() {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, 'rgba(220, 240, 255, 0.34)');
    grad.addColorStop(0.28, 'rgba(190, 225, 255, 0.14)');
    grad.addColorStop(0.70, 'rgba(160, 210, 255, 0.04)');
    grad.addColorStop(1.0, 'rgba(140, 200, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 256);
    const tex = new THREE.CanvasTexture(c);
    return tex;
  }

  // ===========================================================================
  // GIANT LIVE STADIUM JUMBOTRON VIDEO SCREEN
  // ===========================================================================
  _updateJumbotron(snapshot) {
    if (!this.jumbotronCtx || !snapshot) return;
    const t0 = snapshot.teams[0];
    const t1 = snapshot.teams[1];
    const clockStr =
      snapshot.mode === 'penalty'
        ? `PEN RD ${snapshot.penalty?.round || 1}`
        : `${Math.floor(snapshot.clock / 60)}:${String(Math.floor(snapshot.clock % 60)).padStart(2, '0')}`;
    const isGoal = snapshot.phase === 'GOAL' || this.ledGoalTimer > 0;
    const key = `${t0.shortName}|${t1.shortName}|${snapshot.score[0]}-${snapshot.score[1]}|${clockStr}|${isGoal ? 'G' : 'N'}`;
    if (key === this.lastJumbotronKey) return;
    this.lastJumbotronKey = key;

    const ctx = this.jumbotronCtx;
    const W = this.jumbotronCanvas.width;
    const H = this.jumbotronCanvas.height;

    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, isGoal ? '#052e23' : '#071226');
    bg.addColorStop(0.5, isGoal ? '#0c4a38' : '#0e2242');
    bg.addColorStop(1, isGoal ? '#052e23' : '#071226');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Top accent bar
    ctx.fillStyle = isGoal ? '#00f5a0' : '#38bdf8';
    ctx.fillRect(0, 0, W, 8);
    ctx.fillRect(0, H - 8, W, 8);

    if (isGoal) {
      ctx.font = '900 72px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#00f5a0';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('GOOOAL!!', W / 2, H * 0.40);
      ctx.font = '800 32px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`${t0.shortName}  ${snapshot.score[0]} - ${snapshot.score[1]}  ${t1.shortName}`, W / 2, H * 0.74);
    } else {
      ctx.font = '800 22px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('OFFICE FC ARENA  •  LIVE MATCHDAY', W / 2, 34);

      // Team Color Blocks
      ctx.fillStyle = t0.primaryColor;
      ctx.fillRect(28, 72, 16, 108);
      ctx.fillStyle = t1.primaryColor;
      ctx.fillRect(W - 44, 72, 16, 108);

      ctx.font = '900 54px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(t0.shortName, 118, 126);
      ctx.fillText(t1.shortName, W - 118, 126);

      ctx.font = '900 76px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#00f5a0';
      ctx.fillText(`${snapshot.score[0]} - ${snapshot.score[1]}`, W / 2, 126);

      ctx.font = '800 26px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#fde047';
      ctx.fillText(clockStr, W / 2, 212);
    }
    this.jumbotronTex.needsUpdate = true;
  }

  _drawLedBanner(text, accentColor = '#00f5a0') {
    if (!this.ledBannerCtx) return;
    const ctx = this.ledBannerCtx;
    const W = this.ledBannerCanvas.width;
    const H = this.ledBannerCanvas.height;

    const grad = ctx.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, '#071122');
    grad.addColorStop(0.5, '#0f2344');
    grad.addColorStop(1, '#071122');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = accentColor;
    ctx.fillRect(0, 0, W, 6);
    ctx.fillRect(0, H - 6, W, 6);

    ctx.font = '900 36px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.textBaseline = 'middle';
    const repeated = `${text}    ★    ${text}    ★    ${text}`;
    ctx.fillText(repeated, 20, H / 2 + 2);
    this.ledBannerTexture.needsUpdate = true;
  }

  _disposeStadium() {
    while (this.stadiumGroup.children.length > 0) {
      this.stadiumGroup.remove(this.stadiumGroup.children[0]);
    }
    for (const d of this.stadiumDisposables) {
      if (d && typeof d.dispose === 'function') d.dispose();
    }
    this.stadiumDisposables = [];
    this.netMeshes = [];
    this.cornerFlags = [];
    this.floodlightBeams = [];
    this.flashMesh = null;
    this.flashMeta = [];
  }

  _track(item) {
    this.stadiumDisposables.push(item);
    return item;
  }

  _rebuildStadium(pitch, teams) {
    this._disposeStadium();

    const halfLen = pitch.length * 0.5;
    const halfWid = pitch.width * 0.5;

    // 1. PHOTOREALISTIC PBR GRASS PITCH (Albedo + Grass Normal Map + Mowed Roughness Map!)
    const { albedoTex, roughTex, apronScaleX, apronScaleZ } = this._createPitchAssets(pitch);
    this._track(albedoTex);
    this._track(roughTex);
    const pitchGeo = this._track(new THREE.PlaneGeometry(pitch.length * apronScaleX, pitch.width * apronScaleZ));
    const pitchMat = this._track(
      new THREE.MeshStandardMaterial({
        map: albedoTex,
        normalMap: this.turfNormalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughnessMap: roughTex,
        roughness: 0.96,
        metalness: 0.02,
      })
    );
    const pitchPlane = new THREE.Mesh(pitchGeo, pitchMat);
    pitchPlane.rotation.x = -Math.PI / 2;
    pitchPlane.receiveShadow = true;
    this.stadiumGroup.add(pitchPlane);

    // Lush dark-emerald stadium technical turf apron + architectural perimeter track
    const turfApronGeo = this._track(new THREE.PlaneGeometry(pitch.length + 20, pitch.width + 18));
    const turfApronMat = this._track(new THREE.MeshStandardMaterial({ color: 0x1a4722, roughness: 0.92, metalness: 0.02 }));
    const turfApron = new THREE.Mesh(turfApronGeo, turfApronMat);
    turfApron.rotation.x = -Math.PI / 2;
    turfApron.position.y = -0.03;
    turfApron.receiveShadow = true;
    this.stadiumGroup.add(turfApron);

    const outerTrackGeo = this._track(new THREE.PlaneGeometry(pitch.length + 72, pitch.width + 66));
    const outerTrackMat = this._track(new THREE.MeshStandardMaterial({ color: 0x121c29, roughness: 0.94, metalness: 0.05 }));
    const outerTrack = new THREE.Mesh(outerTrackGeo, outerTrackMat);
    outerTrack.rotation.x = -Math.PI / 2;
    outerTrack.position.y = -0.07;
    outerTrack.receiveShadow = true;
    this.stadiumGroup.add(outerTrack);

    // 2. PRO BROADCAST GOALS (Glossy Aluminum Posts, Tensioned Back Stanchions, Hexagonal Netting!)
    const postMat = this._track(new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.22, metalness: 0.35 }));
    const stanchionMat = this._track(new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.55 }));
    const netTex = this._track(this._createNetTexture());
    const netMat = this._track(
      new THREE.MeshStandardMaterial({
        map: netTex,
        transparent: true,
        opacity: 0.78,
        side: THREE.DoubleSide,
        roughness: 0.85,
        depthWrite: false,
      })
    );

    for (const side of [-1, 1]) {
      const goalGroup = new THREE.Group();
      const gx = side * halfLen;
      const gw = pitch.goalWidth;
      const gh = pitch.goalHeight;
      const gd = pitch.goalDepth;
      const postGeo = this._track(new THREE.CylinderGeometry(0.095, 0.095, gh, 14));

      const postLeft = new THREE.Mesh(postGeo, postMat);
      postLeft.position.set(gx, gh / 2, -gw / 2);
      postLeft.castShadow = true;
      goalGroup.add(postLeft);

      const postRight = new THREE.Mesh(postGeo, postMat);
      postRight.position.set(gx, gh / 2, gw / 2);
      postRight.castShadow = true;
      goalGroup.add(postRight);

      const barGeo = this._track(new THREE.CylinderGeometry(0.095, 0.095, gw + 0.19, 14));
      const crossbar = new THREE.Mesh(barGeo, postMat);
      crossbar.rotation.x = Math.PI / 2;
      crossbar.position.set(gx, gh, 0);
      crossbar.castShadow = true;
      goalGroup.add(crossbar);

      // Rear net stanchion poles + ground frame (classic Champions League stadium look!)
      const backX = gx + side * gd;
      const backBar = new THREE.Mesh(this._track(new THREE.CylinderGeometry(0.045, 0.045, gw, 8)), stanchionMat);
      backBar.rotation.x = Math.PI / 2;
      backBar.position.set(backX, gh * 0.94, 0);
      goalGroup.add(backBar);

      const groundBack = new THREE.Mesh(this._track(new THREE.CylinderGeometry(0.045, 0.045, gw, 8)), stanchionMat);
      groundBack.rotation.x = Math.PI / 2;
      groundBack.position.set(backX, 0.05, 0);
      goalGroup.add(groundBack);

      for (const sz of [-1, 1]) {
        const topDepth = new THREE.Mesh(this._track(new THREE.CylinderGeometry(0.04, 0.04, gd, 8)), stanchionMat);
        topDepth.rotation.z = Math.PI / 2;
        topDepth.position.set(gx + side * (gd / 2), gh * 0.97, sz * (gw / 2));
        goalGroup.add(topDepth);

        const groundSide = new THREE.Mesh(this._track(new THREE.CylinderGeometry(0.04, 0.04, gd, 8)), stanchionMat);
        groundSide.rotation.z = Math.PI / 2;
        groundSide.position.set(gx + side * (gd / 2), 0.05, sz * (gw / 2));
        goalGroup.add(groundSide);

        const backPost = new THREE.Mesh(this._track(new THREE.CylinderGeometry(0.045, 0.045, gh * 1.15, 8)), stanchionMat);
        backPost.position.set(backX + side * 0.45, gh * 0.56, sz * (gw / 2));
        goalGroup.add(backPost);
      }

      const backNetGeo = this._track(new THREE.PlaneGeometry(gw, gh, 12, 6));
      const backNet = new THREE.Mesh(backNetGeo, netMat);
      backNet.position.set(backX, gh / 2, 0);
      backNet.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      backNet.userData = { side, basePositions: Float32Array.from(backNetGeo.attributes.position.array) };
      this.netMeshes.push(backNet);
      goalGroup.add(backNet);

      const topNet = new THREE.Mesh(this._track(new THREE.PlaneGeometry(gd, gw)), netMat);
      topNet.rotation.x = Math.PI / 2;
      topNet.position.set(gx + side * (gd / 2), gh, 0);
      goalGroup.add(topNet);

      for (const sz of [-1, 1]) {
        const sideNet = new THREE.Mesh(this._track(new THREE.PlaneGeometry(gd, gh)), netMat);
        sideNet.position.set(gx + side * (gd / 2), gh / 2, sz * (gw / 2));
        goalGroup.add(sideNet);
      }

      this.stadiumGroup.add(goalGroup);
    }

    // 3. CORNER FLAGS
    const poleMat = this._track(new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 }));
    const flagMat = this._track(new THREE.MeshStandardMaterial({ color: 0xfacc15, side: THREE.DoubleSide, roughness: 0.6 }));
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pole = new THREE.Mesh(this._track(new THREE.CylinderGeometry(0.032, 0.032, 1.62, 8)), poleMat);
        pole.position.set(sx * halfLen, 0.81, sz * halfWid);
        this.stadiumGroup.add(pole);

        const flag = new THREE.Mesh(this._track(new THREE.PlaneGeometry(0.62, 0.40)), flagMat);
        flag.position.set(sx * halfLen + 0.31, 1.40, sz * halfWid);
        this.cornerFlags.push(flag);
        this.stadiumGroup.add(flag);
      }
    }

    // 4. PERIMETER BROADCAST LED AD BOARDS (With dark metallic frame!)
    this.ledBannerCanvas = document.createElement('canvas');
    this.ledBannerCanvas.width = 1024;
    this.ledBannerCanvas.height = 96;
    this.ledBannerCtx = this.ledBannerCanvas.getContext('2d');
    this.ledBannerTexture = this._track(new THREE.CanvasTexture(this.ledBannerCanvas));
    this.ledBannerTexture.wrapS = THREE.RepeatWrapping;
    this.ledBannerTexture.colorSpace = THREE.SRGBColorSpace;
    this._drawLedBanner(
      `OFFICE FC 26  •  ${teams[0].name.toUpperCase()} VS ${teams[1].name.toUpperCase()}  •  CHAMPIONS BROADCAST`,
      teams[0].primaryColor
    );

    this.ledBoardMat = this._track(new THREE.MeshBasicMaterial({ map: this.ledBannerTexture }));
    const ledFrameMat = this._track(new THREE.MeshStandardMaterial({ color: 0x0b1220, roughness: 0.5, metalness: 0.45 }));

    const addLedBoard = (w, h, x, z, rotY) => {
      const g = new THREE.Group();
      g.position.set(x, h * 0.5, z);
      g.rotation.y = rotY;
      const frame = new THREE.Mesh(this._track(new THREE.BoxGeometry(w + 0.2, h + 0.08, 0.30)), ledFrameMat);
      g.add(frame);
      const face = new THREE.Mesh(this._track(new THREE.PlaneGeometry(w, h)), this.ledBoardMat);
      face.position.z = 0.16;
      g.add(face);
      this.stadiumGroup.add(g);
    };

    addLedBoard(pitch.length + 7, 1.05, 0, -halfWid - 4.0, 0);
    const segW = (pitch.width - pitch.goalWidth) * 0.48;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addLedBoard(segW, 1.05, sx * (halfLen + 4.8), sz * (pitch.goalWidth * 0.5 + segW * 0.5 + 1.3), sx > 0 ? -Math.PI / 2 : Math.PI / 2);
      }
    }

    // 5. TEAM TECHNICAL DUGOUTS / BENCHES (Along far North touchline!)
    const dugoutGlassMat = this._track(
      new THREE.MeshStandardMaterial({ color: 0x94c5f8, transparent: true, opacity: 0.28, roughness: 0.12, metalness: 0.6 })
    );
    const dugoutFrameMat = this._track(new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.7 }));
    for (const [idx, dx] of [[-1, -11.5], [1, 11.5]]) {
      const dg = new THREE.Group();
      dg.position.set(dx, 0, -halfWid - 2.6);
      const roof = new THREE.Mesh(this._track(new THREE.BoxGeometry(7.2, 0.12, 1.85)), dugoutGlassMat);
      roof.position.set(0, 2.05, 0);
      roof.rotation.x = 0.12;
      dg.add(roof);
      const backWall = new THREE.Mesh(this._track(new THREE.BoxGeometry(7.2, 2.0, 0.10)), dugoutGlassMat);
      backWall.position.set(0, 1.0, -0.88);
      dg.add(backWall);
      for (const px of [-3.55, 0, 3.55]) {
        const pillar = new THREE.Mesh(this._track(new THREE.BoxGeometry(0.12, 2.05, 0.12)), dugoutFrameMat);
        pillar.position.set(px, 1.02, -0.85);
        dg.add(pillar);
      }
      const seatCol = idx < 0 ? teams[0].primaryColor : teams[1].primaryColor;
      const seatMat = this._track(new THREE.MeshStandardMaterial({ color: seatCol, roughness: 0.55 }));
      const bench = new THREE.Mesh(this._track(new THREE.BoxGeometry(6.6, 0.52, 0.58)), seatMat);
      bench.position.set(0, 0.42, -0.35);
      dg.add(bench);
      this.stadiumGroup.add(dg);
    }

    // 6. PHOTOREALISTIC ENCLOSED MODERN EUROPEAN ARENA (Lower + VIP Glass + Upper + Steel Truss Roof!)
    const crowdTexMain = this._track(this._createCrowdStandTexture(teams[0], teams[1], 0));
    const crowdTexHome = this._track(this._createCrowdStandTexture(teams[0], teams[1], 1));
    const crowdTexAway = this._track(this._createCrowdStandTexture(teams[0], teams[1], 2));
    const vipTex = this._track(this._createVipSkyboxTexture());

    const concreteMat = this._track(new THREE.MeshStandardMaterial({ color: 0x162030, roughness: 0.88, metalness: 0.1 }));
    const steelTrussMat = this._track(new THREE.MeshStandardMaterial({ color: 0xdce6f2, roughness: 0.35, metalness: 0.55 }));
    const roofCanopyMat = this._track(new THREE.MeshStandardMaterial({ color: 0x152033, roughness: 0.52, metalness: 0.38 }));
    const vipMat = this._track(new THREE.MeshBasicMaterial({ map: vipTex }));
    const stripLightMat = this._track(new THREE.MeshBasicMaterial({ color: 0xeef6ff }));

    const flashPositions = [];
    const rand = mulberry32(2026);

    const buildModernStand = (x, z, len, rotY, crowdTex, accentHex, hasRoof = true) => {
      const g = new THREE.Group();
      g.position.set(x, 0, z);
      g.rotation.y = rotY;

      // Front perimeter wall & club fascia band
      const frontWall = new THREE.Mesh(this._track(new THREE.BoxGeometry(len, 1.65, 0.55)), concreteMat);
      frontWall.position.set(0, 0.82, 0.25);
      g.add(frontWall);

      const fascia = new THREE.Mesh(
        this._track(new THREE.BoxGeometry(len, 0.55, 0.18)),
        this._track(new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.5 }))
      );
      fascia.position.set(0, 1.38, 0.58);
      g.add(fascia);

      // LOWER CROWD TIER (smooth sloped photographic stadium crowd bowl — ZERO LEGO CUBES!)
      const lowerSlopeLen = 14.5;
      const lowerAngle = 0.44; // ~25 deg modern stadium rake
      const lowerMat = this._track(
        new THREE.MeshStandardMaterial({
          map: crowdTex,
          roughness: 0.92,
          metalness: 0.02,
        })
      );
      const lowerGeo = this._track(new THREE.PlaneGeometry(len, lowerSlopeLen));
      const lowerMesh = new THREE.Mesh(lowerGeo, lowerMat);
      lowerMesh.position.set(0, 1.55 + Math.sin(lowerAngle) * lowerSlopeLen * 0.5, -Math.cos(lowerAngle) * lowerSlopeLen * 0.5);
      lowerMesh.rotation.x = -(Math.PI / 2 - lowerAngle);
      g.add(lowerMesh);

      // Concrete structural backing under lower tier
      const lowerBack = new THREE.Mesh(this._track(new THREE.BoxGeometry(len, 8.2, 0.8)), concreteMat);
      lowerBack.position.set(0, 4.1, -Math.cos(lowerAngle) * lowerSlopeLen - 0.3);
      g.add(lowerBack);

      // ILLUMINATED GLASS VIP HOSPITALITY SKYBOX TIER!
      const vipY = 1.65 + Math.sin(lowerAngle) * lowerSlopeLen + 1.55;
      const vipZ = -Math.cos(lowerAngle) * lowerSlopeLen - 0.15;
      const vipTier = new THREE.Mesh(this._track(new THREE.BoxGeometry(len, 3.1, 1.1)), vipMat);
      vipTier.position.set(0, vipY, vipZ);
      g.add(vipTier);

      // UPPER CROWD TIER (dramatic steep Champions League second deck!)
      const upperSlopeLen = 13.5;
      const upperAngle = 0.54;
      const upperBaseY = vipY + 1.65;
      const upperBaseZ = vipZ + 0.25;
      const upperMesh = new THREE.Mesh(this._track(new THREE.PlaneGeometry(len, upperSlopeLen)), lowerMat);
      upperMesh.position.set(
        0,
        upperBaseY + Math.sin(upperAngle) * upperSlopeLen * 0.5,
        upperBaseZ - Math.cos(upperAngle) * upperSlopeLen * 0.5
      );
      upperMesh.rotation.x = -(Math.PI / 2 - upperAngle);
      g.add(upperMesh);

      // Upper stadium back wall
      const roofY = upperBaseY + Math.sin(upperAngle) * upperSlopeLen + 2.2;
      const backWallZ = upperBaseZ - Math.cos(upperAngle) * upperSlopeLen - 0.4;
      const upperWall = new THREE.Mesh(this._track(new THREE.BoxGeometry(len, roofY + 1, 0.9)), concreteMat);
      upperWall.position.set(0, roofY * 0.5, backWallZ);
      g.add(upperWall);

      // ARCHITECTURAL CANTILEVER STEEL ROOF + EXPOSED WHITE ROOF TRUSSES + LED STRIP!
      if (hasRoof) {
        const roofDepth = Math.abs(backWallZ) + 4.5;
        const roof = new THREE.Mesh(this._track(new THREE.BoxGeometry(len + 2.5, 0.55, roofDepth)), roofCanopyMat);
        roof.position.set(0, roofY, backWallZ * 0.5 + 1.4);
        roof.rotation.x = 0.06;
        g.add(roof);

        // Exposed white steel girder trusses along stadium canopy
        const trussCount = Math.max(4, Math.floor(len / 11));
        for (let t = 0; t <= trussCount; t++) {
          const tx = -len * 0.48 + (t / trussCount) * (len * 0.96);
          const truss = new THREE.Mesh(this._track(new THREE.BoxGeometry(0.45, 1.05, roofDepth - 1)), steelTrussMat);
          truss.position.set(tx, roofY - 0.55, backWallZ * 0.5 + 1.4);
          truss.rotation.x = 0.06;
          g.add(truss);
        }

        // Continuous glowing stadium roof fascia light bar
        const lightBar = new THREE.Mesh(this._track(new THREE.BoxGeometry(len - 1, 0.34, 0.42)), stripLightMat);
        lightBar.position.set(0, roofY - 0.55, 2.2);
        g.add(lightBar);
      }

      // Collect sparse camera-flash sparkle positions across the lower & upper tiers
      const flashes = Math.floor(len * 0.45);
      for (let f = 0; f < flashes; f++) {
        const isUpper = rand() > 0.55;
        const lx = (rand() - 0.5) * (len - 4);
        const tFrac = 0.15 + rand() * 0.72;
        const ly = isUpper
          ? upperBaseY + Math.sin(upperAngle) * upperSlopeLen * tFrac + 0.35
          : 1.65 + Math.sin(lowerAngle) * lowerSlopeLen * tFrac + 0.35;
        const lz = isUpper
          ? upperBaseZ - Math.cos(upperAngle) * upperSlopeLen * tFrac + 0.35
          : -Math.cos(lowerAngle) * lowerSlopeLen * tFrac + 0.35;
        const worldP = new THREE.Vector3(lx, ly, lz).applyAxisAngle(new THREE.Vector3(0, 1, 0), rotY).add(new THREE.Vector3(x, 0, z));
        flashPositions.push(worldP);
      }

      this.stadiumGroup.add(g);
    };

    // Main 4 enclosed stands + 4 angled corner bowls (eliminates ALL black corner voids!)
    buildModernStand(0, -halfWid - 7.8, pitch.length + 14, 0, crowdTexMain, teams[0].primaryColor, true);
    buildModernStand(0, halfWid + 9.5, pitch.length + 14, Math.PI, crowdTexMain, teams[1].primaryColor, false);
    buildModernStand(-halfLen - 8.6, 0, pitch.width + 12, Math.PI / 2, crowdTexHome, teams[0].primaryColor, true);
    buildModernStand(halfLen + 8.6, 0, pitch.width + 12, -Math.PI / 2, crowdTexAway, teams[1].primaryColor, true);

    // 4 Angled Corner Seating Bowls closing the arena cleanly!
    const cornerDistX = halfLen + 9.8;
    const cornerDistZ = halfWid + 9.2;
    buildModernStand(-cornerDistX, -cornerDistZ, 22, Math.PI * 0.25, crowdTexHome, teams[0].primaryColor, true);
    buildModernStand(cornerDistX, -cornerDistZ, 22, -Math.PI * 0.25, crowdTexAway, teams[1].primaryColor, true);
    buildModernStand(-cornerDistX, cornerDistZ, 22, Math.PI * 0.75, crowdTexHome, teams[0].primaryColor, false);
    buildModernStand(cornerDistX, cornerDistZ, 22, -Math.PI * 0.75, crowdTexAway, teams[1].primaryColor, false);

    // 7. TWO GIANT LIVE STADIUM JUMBOTRON VIDEO SCREENS (Mounted majestically above East & West stands!)
    this.jumbotronCanvas = document.createElement('canvas');
    this.jumbotronCanvas.width = 512;
    this.jumbotronCanvas.height = 256;
    this.jumbotronCtx = this.jumbotronCanvas.getContext('2d');
    this.jumbotronTex = this._track(new THREE.CanvasTexture(this.jumbotronCanvas));
    this.jumbotronTex.colorSpace = THREE.SRGBColorSpace;
    this.lastJumbotronKey = '';

    const jumboScreenMat = this._track(new THREE.MeshBasicMaterial({ map: this.jumbotronTex }));
    const jumboFrameMat = this._track(new THREE.MeshStandardMaterial({ color: 0x0c1322, roughness: 0.38, metalness: 0.65 }));

    for (const side of [-1, 1]) {
      const jg = new THREE.Group();
      jg.position.set(side * (halfLen + 19.5), 14.5, 0);
      jg.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
      const frame = new THREE.Mesh(this._track(new THREE.BoxGeometry(15.6, 7.8, 0.85)), jumboFrameMat);
      jg.add(frame);
      const screen = new THREE.Mesh(this._track(new THREE.PlaneGeometry(14.6, 6.9)), jumboScreenMat);
      screen.position.z = 0.45;
      jg.add(screen);
      this.stadiumGroup.add(jg);
    }

    // 8. SUBTLE ANIMATED STADIUM CAMERA FLASHES (Soft radial broadcast lens sparkles!)
    if (flashPositions.length > 0) {
      const fc = document.createElement('canvas');
      fc.width = 64;
      fc.height = 64;
      const fctx = fc.getContext('2d');
      const fg = fctx.createRadialGradient(32, 32, 1, 32, 32, 30);
      fg.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
      fg.addColorStop(0.28, 'rgba(220, 240, 255, 0.72)');
      fg.addColorStop(0.65, 'rgba(180, 220, 255, 0.16)');
      fg.addColorStop(1.0, 'rgba(180, 220, 255, 0.0)');
      fctx.fillStyle = fg;
      fctx.fillRect(0, 0, 64, 64);
      const flashTex = this._track(new THREE.CanvasTexture(fc));

      const fGeo = this._track(new THREE.PlaneGeometry(0.62, 0.62));
      const fMat = this._track(
        new THREE.MeshBasicMaterial({
          map: flashTex,
          color: 0xffffff,
          transparent: true,
          opacity: 0.90,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      this.flashMesh = new THREE.InstancedMesh(fGeo, fMat, flashPositions.length);
      for (let i = 0; i < flashPositions.length; i++) {
        this.flashMeta.push({
          x: flashPositions[i].x,
          y: flashPositions[i].y,
          z: flashPositions[i].z,
          phase: rand() * 40,
          speed: 1.5 + rand() * 2.5,
        });
      }
      this.stadiumGroup.add(this.flashMesh);
    }

    // 9. 4 CORNER FLOODLIGHT TOWERS + SOFT VOLUMETRIC NIGHT HAZE BEAMS!
    const towerMat = this._track(new THREE.MeshStandardMaterial({ color: 0x263448, metalness: 0.62, roughness: 0.38 }));
    const lampMat = this._track(new THREE.MeshBasicMaterial({ color: 0xf7fbff }));
    const beamTex = this._track(this._createVolumetricBeamTexture());
    const beamMat = this._track(
      new THREE.MeshBasicMaterial({
        map: beamTex,
        transparent: true,
        opacity: 0.22,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );

    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const tx = sx * (halfLen + 23);
        const tz = sz * (halfWid + 19);
        const pole = new THREE.Mesh(this._track(new THREE.CylinderGeometry(0.48, 0.95, 38, 10)), towerMat);
        pole.position.set(tx, 19, tz);
        this.stadiumGroup.add(pole);

        const bankGroup = new THREE.Group();
        bankGroup.position.set(tx, 38.5, tz);
        bankGroup.lookAt(0, 0, 0);

        const housing = new THREE.Mesh(this._track(new THREE.BoxGeometry(6.8, 3.8, 0.9)), towerMat);
        bankGroup.add(housing);
        const lamps = new THREE.Mesh(this._track(new THREE.PlaneGeometry(6.2, 3.2)), lampMat);
        lamps.position.z = 0.48;
        bankGroup.add(lamps);

        // Soft volumetric night floodlight cone descending gently toward pitch!
        const beamLen = 46;
        const beamGeo = this._track(new THREE.ConeGeometry(14.5, beamLen, 16, 1, true));
        beamGeo.translate(0, -beamLen * 0.5, 0);
        beamGeo.rotateX(-Math.PI / 2);
        const beam = new THREE.Mesh(beamGeo, beamMat);
        beam.position.z = 0.5;
        beam.visible = this.stadiumTime !== 'day';
        this.floodlightBeams.push(beam);
        bankGroup.add(beam);

        this.stadiumGroup.add(bankGroup);
      }
    }
  }

  // ===========================================================================
  // 1024x1024 PRO AUTHENTIC JERSEY ATLAS (Jacquard Knit + Embroidered Crest + Crisp Name & Number!)
  // ===========================================================================
  _createProJerseyTexture(primaryHex, secondaryHex, teamShort, name, number) {
    const c = document.createElement('canvas');
    c.width = 1024;
    c.height = 1024;
    const ctx = c.getContext('2d');

    ctx.fillStyle = primaryHex;
    ctx.fillRect(0, 0, 1024, 1024);

    // Subtle athletic shading gradient (authentic chest highlight + natural waist/hem AO!)
    const clothGrad = ctx.createLinearGradient(0, 0, 0, 1024);
    clothGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.08)');
    clothGrad.addColorStop(0.42, 'rgba(255, 255, 255, 0.01)');
    clothGrad.addColorStop(0.86, 'rgba(0, 0, 0, 0.14)');
    clothGrad.addColorStop(1.0, 'rgba(0, 0, 0, 0.28)');
    ctx.fillStyle = clothGrad;
    ctx.fillRect(0, 0, 1024, 1024);

    // Fine woven vertical jacquard knit stripes
    ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
    for (let x = 0; x < 1024; x += 32) {
      ctx.fillRect(x, 0, 10, 1024);
    }
    ctx.fillStyle = 'rgba(0, 0, 0, 0.045)';
    for (let x = 16; x < 1024; x += 32) {
      ctx.fillRect(x, 0, 4, 1024);
    }

    // Subtle breathable side-rib mesh accent panels
    ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
    ctx.fillRect(0, 0, 26, 1024);
    ctx.fillRect(486, 0, 52, 1024);
    ctx.fillRect(998, 0, 26, 1024);

    // Contrast hem trim accent
    ctx.fillStyle = secondaryHex;
    ctx.globalAlpha = 0.24;
    ctx.fillRect(0, 962, 1024, 62);
    ctx.globalAlpha = 1.0;

    // === LEFT HALF (0..512): FRONT CHEST ===
    // Authentic Shield Club Crest (left chest, viewer right x ~ 344)
    ctx.save();
    ctx.translate(344, 290);
    ctx.beginPath();
    ctx.moveTo(0, -48);
    ctx.lineTo(42, -32);
    ctx.lineTo(36, 20);
    ctx.quadraticCurveTo(0, 52, 0, 52);
    ctx.quadraticCurveTo(0, 52, -36, 20);
    ctx.lineTo(-42, -32);
    ctx.closePath();
    ctx.fillStyle = '#091426';
    ctx.fill();
    ctx.lineWidth = 7;
    ctx.strokeStyle = secondaryHex;
    ctx.stroke();
    ctx.font = '900 28px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = secondaryHex;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(teamShort || 'FC').slice(0, 3), 0, 4);
    ctx.restore();

    // Sleek athletic kit-maker emblem on right chest
    ctx.fillStyle = secondaryHex;
    ctx.beginPath();
    ctx.moveTo(136, 286);
    ctx.lineTo(188, 272);
    ctx.lineTo(182, 288);
    ctx.lineTo(136, 296);
    ctx.closePath();
    ctx.fill();
    ctx.fillRect(148, 302, 32, 8);

    // Crisp Heat-Pressed Chest Sponsor Graphic ("OFFICE FC")
    ctx.font = '900 48px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = secondaryHex;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.strokeText('OFFICE FC', 256, 495);
    ctx.fillText('OFFICE FC', 256, 495);
    ctx.fillStyle = secondaryHex;
    ctx.globalAlpha = 0.72;
    ctx.fillRect(166, 534, 180, 6);
    ctx.globalAlpha = 1.0;

    // === RIGHT HALF (512..1024): BACK OF JERSEY (LEGEND NAME & BOLD HEAT-PRESSED NUMBER) ===
    const displayName = String(name || '').toUpperCase().slice(0, 13);
    ctx.font = '900 56px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = secondaryHex;
    ctx.lineWidth = 8;
    ctx.strokeStyle = 'rgba(0,0,0,0.34)';
    ctx.strokeText(displayName, 768, 236);
    ctx.fillText(displayName, 768, 236);

    ctx.font = '900 320px "Segoe UI", system-ui, sans-serif';
    ctx.lineWidth = 14;
    ctx.strokeStyle = 'rgba(0,0,0,0.36)';
    ctx.strokeText(String(number), 768, 560);
    ctx.fillText(String(number), 768, 560);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false; // glTF 2.0 standard V-down UV orientation!
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    return tex;
  }

  // ===========================================================================
  // 512x512 REALISTIC NATURAL FACE TEXTURE (Seamless Skin Edges + Sculpted Depth!)
  // ===========================================================================
  _createFaceTexture(skinHex, hairHex, hasBeard) {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d');

    // Pure seamless skinHex base (edges stay 100% pure skinHex so back/sides of head match neck!)
    ctx.fillStyle = skinHex;
    ctx.fillRect(0, 0, 512, 512);

    // Subtle natural T-zone highlight & soft cheekbone/jaw contour ONLY in central facial zone
    const hi = ctx.createRadialGradient(256, 220, 18, 256, 250, 175);
    hi.addColorStop(0, 'rgba(255, 245, 235, 0.14)');
    hi.addColorStop(0.65, 'rgba(255, 245, 235, 0.03)');
    hi.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = hi;
    ctx.fillRect(0, 0, 512, 512);

    // Soft anatomical eye socket shadows
    for (const ex of [188, 324]) {
      const es = ctx.createRadialGradient(ex, 236, 8, ex, 236, 48);
      es.addColorStop(0, 'rgba(55, 26, 14, 0.18)');
      es.addColorStop(1, 'rgba(55, 26, 14, 0)');
      ctx.fillStyle = es;
      ctx.beginPath();
      ctx.ellipse(ex, 236, 48, 32, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Subtle warm cheek flush
    ctx.fillStyle = 'rgba(205, 82, 68, 0.08)';
    ctx.beginPath();
    ctx.ellipse(164, 294, 42, 26, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(348, 294, 42, 26, 0, 0, Math.PI * 2);
    ctx.fill();

    // Sculpted Athletic Eyebrows
    ctx.strokeStyle = hairHex;
    ctx.lineWidth = 12;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(148, 206);
    ctx.quadraticCurveTo(188, 190, 224, 204);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(288, 204);
    ctx.quadraticCurveTo(324, 190, 364, 206);
    ctx.stroke();

    // Realistic Detailed Eyes (Sclera + Iris + Pupil + Subtle Floodlight Catchlight + Lash Line)
    for (const ex of [188, 324]) {
      ctx.fillStyle = '#f2f4f7';
      ctx.beginPath();
      ctx.ellipse(ex, 240, 28, 16, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#332218';
      ctx.beginPath();
      ctx.arc(ex, 240, 13, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#09090b';
      ctx.beginPath();
      ctx.arc(ex, 240, 6.8, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.beginPath();
      ctx.arc(ex - 4.5, 235, 3.6, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(20, 12, 8, 0.78)';
      ctx.lineWidth = 4.6;
      ctx.beginPath();
      ctx.arc(ex, 244, 28, Math.PI * 1.12, Math.PI * 1.88);
      ctx.stroke();
    }

    // Nose bridge highlight & subtle underside shadow
    ctx.fillStyle = 'rgba(255, 248, 240, 0.14)';
    ctx.beginPath();
    ctx.ellipse(256, 274, 8, 28, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(65, 30, 14, 0.24)';
    ctx.beginPath();
    ctx.ellipse(256, 312, 22, 10, 0, 0, Math.PI * 2);
    ctx.fill();

    // Natural Shaded Lips / Mouth
    ctx.fillStyle = 'rgba(148, 68, 56, 0.42)';
    ctx.beginPath();
    ctx.ellipse(256, 362, 38, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(92, 36, 28, 0.78)';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(214, 362);
    ctx.quadraticCurveTo(256, 370, 298, 362);
    ctx.stroke();

    // Optional clean athletic stubble/beard shading around jaw & chin (kept well inside UV center!)
    if (hasBeard) {
      const bg = ctx.createRadialGradient(256, 404, 22, 256, 404, 118);
      bg.addColorStop(0, hairHex);
      bg.addColorStop(0.75, hairHex);
      bg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.save();
      ctx.globalAlpha = 0.34;
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.ellipse(256, 404, 116, 78, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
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

    const clothNormScale = new THREE.Vector2(0.40, 0.40);
    const matJersey = new THREE.MeshStandardMaterial({
      color: jerseyColor,
      normalMap: this.clothNormalMap,
      normalScale: clothNormScale,
      roughness: 0.68,
      metalness: 0.02,
    });
    const matJerseyTorso = new THREE.MeshStandardMaterial({
      map: jerseyTex,
      normalMap: this.clothNormalMap,
      normalScale: clothNormScale,
      roughness: 0.66,
      metalness: 0.02,
    });
    const matTrim = new THREE.MeshStandardMaterial({ color: accentColor, roughness: 0.52, metalness: 0.04 });
    const matShorts = new THREE.MeshStandardMaterial({
      color: shortsColor,
      normalMap: this.clothNormalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughness: 0.72,
      metalness: 0.02,
    });
    const matSocks = new THREE.MeshStandardMaterial({
      color: jerseyColor,
      normalMap: this.clothNormalMap,
      normalScale: new THREE.Vector2(0.25, 0.25),
      roughness: 0.76,
      metalness: 0.0,
    });
    const matSkin = new THREE.MeshStandardMaterial({ color: skinHex, roughness: 0.50, metalness: 0.0 });
    const matFace = new THREE.MeshStandardMaterial({ map: faceTex, roughness: 0.48, metalness: 0.0 });
    const matHair = new THREE.MeshStandardMaterial({ color: hairHex, roughness: 0.66, metalness: 0.04 });
    const matBoot = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.26, metalness: 0.22 });
    const matBootAccent = new THREE.MeshStandardMaterial({ color: bootAccentHex, roughness: 0.24, metalness: 0.26 });
    const matGlove = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.42, metalness: 0.02 });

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
          obj.frustumCulled = false;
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
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), matSkin);
      head.position.y = 1.68;
      body.add(head);
      modelWrap.add(body);
      joints.Pelvis = body;
    }

    // Soft grounded ambient occlusion shadow under boots
    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.46, 18),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.24, depthWrite: false })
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
      basePelvisY: joints.Pelvis ? joints.Pelvis.position.y : 0.96,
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

      j.Pelvis.position.y = entry.basePelvisY + Math.abs(cosP) * (isSprint ? 0.095 : 0.048) - (p.style === 'low_gravity' ? 0.04 : 0);
      j.Pelvis.rotation.z = sinP * (p.style === 'flair_maestro' ? 0.11 : 0.055);
      j.Pelvis.rotation.y = sinP * 0.14;

      const lean = st.torsoLean + (isSprint ? 0.14 : 0.04);
      if (j.Spine) {
        j.Spine.rotation.x = lean * 0.55;
        j.Spine.rotation.y = -sinP * 0.18;
      }
      if (j.Chest) {
        j.Chest.rotation.x = lean * 0.45;
        j.Chest.rotation.y = -sinP * 0.14;
        if (p.style === 'flair_maestro') {
          j.Chest.rotation.z = -sinP * 0.08;
        }
      }
      if (j.Head) {
        j.Head.rotation.x = -lean * 0.65;
        if (p.style === 'deep_playmaker') {
          j.Head.rotation.y = Math.sin(nowSec * 2.4 + p.id) * 0.24;
        }
      }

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

      const armSpread = p.style === 'low_gravity' ? 0.30 : p.style === 'flair_maestro' ? 0.24 : 0.12;
      const armSwing = isSprint ? 0.85 : 0.52;
      j.Shoulder_L.rotation.set(-sinP * armSwing, 0, armSpread);
      j.Elbow_L.rotation.x = -(isSprint ? 1.25 : 0.82) - Math.max(0, -sinP) * 0.35;

      j.Shoulder_R.rotation.set(sinP * armSwing, 0, -armSpread);
      j.Elbow_R.rotation.x = -(isSprint ? 1.25 : 0.82) - Math.max(0, sinP) * 0.35;
      return;
    }

    // === 2. REALISTIC ATHLETIC KICKING BIOMECHANICS ===
    if (p.anim === 'kick') {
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
      j.Ankle_R.rotation.x = 0.48;

      j.Shoulder_L.rotation.set(-0.65, 0, 0.78);
      j.Elbow_L.rotation.x = -0.65;
      j.Shoulder_R.rotation.set(0.75, 0, -0.32);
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
      j.Shoulder_L.rotation.set(0.3, 0, 0.78);
      j.Elbow_L.rotation.x = -0.5;
      j.Shoulder_R.rotation.set(-0.4, 0, -0.70);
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
      j.Shoulder_L.rotation.set(-0.4, 0, 0.48);
      j.Shoulder_R.rotation.set(0.5, 0, -0.48);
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
      j.Shoulder_L.rotation.set(-2.95, 0, 0.14);
      j.Shoulder_R.rotation.set(-2.95, 0, -0.14);
      j.Elbow_L.rotation.x = -0.12;
      j.Elbow_R.rotation.x = -0.12;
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
        if (t < 0.65) {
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
          const u = (t - 0.65) / 0.60;
          const jumpY = Math.sin(u * Math.PI) * 0.92;
          j.Pelvis.position.y = entry.basePelvisY + jumpY;
          j.Pelvis.rotation.y = u * Math.PI;
          j.Shoulder_L.rotation.set(-1.9 * (1 - u * 0.6), 0, 0.55);
          j.Shoulder_R.rotation.set(-1.9 * (1 - u * 0.6), 0, -0.55);
          j.Elbow_L.rotation.x = -0.8;
          j.Elbow_R.rotation.x = -0.8;
          j.Knee_L.rotation.x = 0.65 * Math.sin(u * Math.PI);
          j.Knee_R.rotation.x = 0.65 * Math.sin(u * Math.PI);
        } else {
          const slam = Math.min(1, (t - 1.25) * 6);
          j.Pelvis.position.y = entry.basePelvisY - 0.10 * slam;
          j.Pelvis.rotation.y = Math.PI;
          if (j.Spine) j.Spine.rotation.x = -0.18 * slam;
          if (j.Head) j.Head.rotation.x = -0.25 * slam;
          j.Hip_L.rotation.set(-0.18, 0, 0.32 * slam);
          j.Hip_R.rotation.set(-0.18, 0, -0.32 * slam);
          j.Knee_L.rotation.x = 0.32 * slam;
          j.Knee_R.rotation.x = 0.32 * slam;
          j.Shoulder_L.rotation.set(0.45 * slam, 0, 0.62 * slam);
          j.Shoulder_R.rotation.set(0.45 * slam, 0, -0.62 * slam);
          j.Elbow_L.rotation.x = -0.18;
          j.Elbow_R.rotation.x = -0.18;
        }
        return;
      }

      if (celeb === 'sky_point') {
        const sp = t * 7.5;
        j.Pelvis.position.y = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.05;
        if (j.Spine) j.Spine.rotation.x = -0.10;
        if (j.Head) j.Head.rotation.x = -0.42;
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
        if (t < 0.60) {
          const sp = t * 13;
          j.Pelvis.position.y = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.08;
          j.Hip_L.rotation.x = Math.sin(sp) * 0.78;
          j.Hip_R.rotation.x = -Math.sin(sp) * 0.78;
          j.Knee_L.rotation.x = 0.55;
          j.Knee_R.rotation.x = 0.55;
        } else {
          if (j.Spine) j.Spine.rotation.x = -0.14;
          if (j.Head) j.Head.rotation.x = Math.sin((t - 0.6) * 5.5) * 0.14;
          j.Hip_L.rotation.set(0, 0, 0.10);
          j.Hip_R.rotation.set(0, 0, -0.10);
          j.Shoulder_L.rotation.set(-0.75, 0.65, -0.45);
          j.Elbow_L.rotation.set(-1.35, 0, -0.65);
          j.Shoulder_R.rotation.set(-0.75, -0.65, 0.45);
          j.Elbow_R.rotation.set(-1.35, 0, 0.65);
        }
        return;
      }

      if (celeb === 'samba') {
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
        j.Shoulder_L.rotation.set(-1.2 + sway * 0.45, 0, 0.95 + sway * 0.35);
        j.Elbow_L.rotation.x = -0.95 + Math.cos(beat) * 0.45;
        j.Shoulder_R.rotation.set(-1.2 - sway * 0.45, 0, -0.95 + sway * 0.35);
        j.Elbow_R.rotation.x = -0.95 - Math.cos(beat) * 0.45;
        return;
      }

      if (celeb === 'knee_slide') {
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
          j.Hip_L.rotation.set(-0.35, 0, 0.14);
          j.Knee_L.rotation.x = 1.92;
          j.Hip_R.rotation.set(-0.35, 0, -0.14);
          j.Knee_R.rotation.x = 1.92;
          j.Shoulder_L.rotation.set(-0.35, 0, 1.38);
          j.Elbow_L.rotation.x = -0.42;
          j.Shoulder_R.rotation.set(-0.35, 0, -1.38);
          j.Elbow_R.rotation.x = -0.42;
        }
        return;
      }

      if (celeb === 'airplane') {
        const sp = t * 11;
        const bank = Math.sin(t * 3.8) * 0.24;
        j.Pelvis.position.y = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.08;
        j.Pelvis.rotation.z = bank;
        if (j.Spine) j.Spine.rotation.x = 0.20;
        j.Hip_L.rotation.x = Math.sin(sp) * 0.72;
        j.Hip_R.rotation.x = -Math.sin(sp) * 0.72;
        j.Knee_L.rotation.x = Math.max(0.15, Math.sin(sp - 1.0) * 0.9 + 0.25);
        j.Knee_R.rotation.x = Math.max(0.15, Math.sin(sp + 2.1) * 0.9 + 0.25);
        j.Shoulder_L.rotation.set(0, 0, 1.48);
        j.Shoulder_R.rotation.set(0, 0, -1.48);
        return;
      }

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
    j.Hip_L.rotation.set(-0.10, 0, 0.06);
    j.Knee_L.rotation.x = 0.18;
    j.Hip_R.rotation.set(-0.10, 0, -0.06);
    j.Knee_R.rotation.x = 0.18;

    if (p.role === 'GK') {
      j.Pelvis.position.y = entry.basePelvisY - 0.08 + breath * 0.015;
      j.Hip_L.rotation.set(-0.24, 0, 0.18);
      j.Knee_L.rotation.x = 0.42;
      j.Hip_R.rotation.set(-0.24, 0, -0.18);
      j.Knee_R.rotation.x = 0.42;
      j.Shoulder_L.rotation.set(-0.55, 0, 0.38);
      j.Elbow_L.rotation.x = -0.85;
      j.Shoulder_R.rotation.set(-0.55, 0, -0.38);
      j.Elbow_R.rotation.x = -0.85;
    } else {
      j.Shoulder_L.rotation.set(0.05, 0, 0.12 + breath * 0.02);
      j.Elbow_L.rotation.x = -0.25;
      j.Shoulder_R.rotation.set(0.05, 0, -0.12 - breath * 0.02);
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

    // Ball update (teleport snap on Kickoff/Set-Piece resets + true Quaternion rolling physics!)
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
      tmpQuat.setFromAxisAngle(tmpAxis, (hSpeed / 0.25) * dt);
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

    const shadowScale = Math.max(0.38, 1.0 - (this.ballInterp.y - 0.24) * 0.068);
    this.ballShadow.position.set(this.ballInterp.x, 0.02, this.ballInterp.z);
    this.ballShadow.scale.set(shadowScale, shadowScale, 1);
    this.ballShadow.material.opacity = Math.max(0.14, 0.78 - (this.ballInterp.y - 0.24) * 0.06);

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

    // Update Blender-sculpted footballers + biomechanical animations + pass preview + nameplates
    const myCtrl = snapshot.control[this.myTeamIndex];
    const oppCtrl = snapshot.control[1 - this.myTeamIndex];
    const nowSec = performance.now() * 0.001;

    this.activeRing.visible = false;
    this.activeArrow.visible = false;
    this.passTargetRing.visible = false;
    this.passTargetInner.visible = false;
    this.nextSwitchRing.visible = false;
    this.oppRing.visible = false;

    const screenW = window.innerWidth;
    const screenH = window.innerHeight;
    const projVec = this._tmpProj;
    const passPreviewId = snapshot.mode !== 'penalty' && myCtrl ? myCtrl.passPreviewId : null;

    for (const p of snapshot.players) {
      const entry = this.playerMeshes.get(p.id);
      if (!entry) continue;

      const pJump = Math.hypot(p.x - entry.interp.x, p.z - entry.interp.z);
      if (pJump > 6.5) {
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
      const isPassTarget = passPreviewId !== null && passPreviewId === p.id && !isMyActive;
      const isMyNext = myCtrl && myCtrl.nextSwitchId === p.id && b.ownerId !== p.id && !isPassTarget;
      const isOppActive = isMultiplayer && oppCtrl && oppCtrl.activeId === p.id;

      if (isMyActive) {
        this.activeRing.visible = true;
        this.activeRing.position.set(entry.interp.x, 0.03, entry.interp.z);
        this.activeArrow.visible = true;
        this.activeArrow.position.set(entry.interp.x, 0.035, entry.interp.z);
        this.activeArrow.rotation.z = -entry.interp.facing;
      } else if (isPassTarget) {
        const pulse = 1.0 + Math.sin(nowSec * 7.5) * 0.08;
        this.passTargetRing.visible = true;
        this.passTargetRing.position.set(entry.interp.x, 0.032, entry.interp.z);
        this.passTargetRing.scale.set(pulse, pulse, 1);
        this.passTargetInner.visible = true;
        this.passTargetInner.position.set(entry.interp.x, 0.033, entry.interp.z);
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
        isPassTarget ||
        isOppActive ||
        isPenaltyHero ||
        b.ownerId === p.id ||
        (snapshot.phase === 'GOAL' && snapshot.lastGoal?.scorerId === p.id);

      if (showPlate) {
        projVec.set(entry.interp.x, 2.30 * (p.h || 1.0), entry.interp.z).project(this.camera);
        if (projVec.z < 1) {
          const sx = (projVec.x * 0.5 + 0.5) * screenW;
          const sy = (-projVec.y * 0.5 + 0.5) * screenH;
          entry.nameplateEl.style.display = 'flex';
          entry.nameplateEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
          entry.nameplateEl.style.borderColor = isMyActive
            ? '#00f5a0'
            : isPassTarget
            ? '#38f2ff'
            : snapshot.teams[p.team].primaryColor;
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
      this.passTargetRing.visible = false;
      this.passTargetInner.visible = false;
      this.nextSwitchRing.visible = false;
      this.oppRing.visible = false;
    } else {
      this.penaltyAimGroup.visible = false;
      this.penaltyGkTarget.visible = false;
    }

    // Live Stadium Jumbotrons & Perimeter LED Ad Boards
    this._updateJumbotron(snapshot);
    if (this.ledBannerTexture) {
      this.ledBannerTexture.offset.x = (nowSec * 0.075) % 1;
      if (this.ledGoalTimer > 0) {
        this.ledGoalTimer -= dt;
        if (this.ledGoalTimer <= 0) {
          this._drawLedBanner(
            `OFFICE FC 26  •  ${snapshot.teams[0].name.toUpperCase()} VS ${snapshot.teams[1].name.toUpperCase()}  •  CHAMPIONS BROADCAST`,
            snapshot.teams[0].primaryColor
          );
          this.lastJumbotronKey = '';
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

    // Subtle stadium camera-flash sparkles in the stands (amplified on goals & big chances!)
    const nearGoalBoost = Math.abs(this.ballInterp.x) > snapshot.pitch.length * 0.32 ? 0.35 : 0;
    this.crowdExcitement = Math.max(nearGoalBoost, this.crowdExcitement - dt * 0.25);
    if (this.flashMesh && this.flashMeta.length > 0) {
      const dummy = this._tmpDummy;
      const threshold = 0.965 - this.crowdExcitement * 0.08;
      for (let i = 0; i < this.flashMeta.length; i++) {
        const fm = this.flashMeta[i];
        const v = Math.sin(nowSec * fm.speed + fm.phase) * Math.cos(nowSec * (fm.speed * 1.7) + fm.phase * 0.6);
        const s = v > threshold ? ((v - threshold) / (1 - threshold)) * 1.65 : 0.0001;
        dummy.position.set(fm.x, fm.y, fm.z);
        dummy.lookAt(this.camera.position);
        dummy.scale.set(s, s, 1);
        dummy.updateMatrix();
        this.flashMesh.setMatrixAt(i, dummy.matrix);
      }
      this.flashMesh.instanceMatrix.needsUpdate = true;
    }

    this._updateCamera(snapshot, dt);
    this.renderer.render(this.scene, this.camera);
  }

  // ===========================================================================
  // CINEMATIC BROADCAST TELEPHOTO CAMERA (Calibrated for FOV 34 deg!)
  // ===========================================================================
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
        desiredPos.set(pen.spotX - 15.0, 3.85, 0);
        desiredLook.set(pen.goalX, 1.42, 0);
      } else if (snapshot.phase === 'FLIGHT') {
        desiredPos.set(pen.spotX - 11.4, 3.65, bz * 0.22);
        desiredLook.set(pen.goalX, Math.max(1.15, this.ballInterp.y * 0.65), bz * 0.55);
      } else if (pen.lastOutcome === 'goal' && snapshot.lastGoal) {
        const scorer = this.playerMeshes.get(snapshot.lastGoal.scorerId);
        const sx = scorer ? scorer.interp.x : pen.spotX;
        const sz = scorer ? scorer.interp.z : 0;
        desiredLook.set(sx, 1.25, sz);
        desiredPos.set(sx - 6.2, 2.30, sz + 3.8);
      } else {
        desiredPos.set(pen.spotX - 10.2, 4.4, bz * 0.35);
        desiredLook.set(pen.goalX - 2.0, 1.40, bz * 0.45);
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
      const scorer = this.playerMeshes.get(snapshot.lastGoal.scorerId);
      const sx = scorer ? scorer.interp.x : bx;
      const sz = scorer ? scorer.interp.z : bz;
      desiredLook.set(sx, 1.22, sz);
      desiredPos.set(sx + 3.4, 3.4, sz + 8.2);
    } else if (mode === 'coop') {
      const lookX = Math.max(-halfLen * 0.64, Math.min(halfLen * 0.64, bx * 0.72 + snapshot.ball.vx * 0.14));
      const lookZ = bz * 0.34;
      desiredLook.set(lookX, 0.4, lookZ);
      desiredPos.set(lookX * 0.88, 37.5, lookZ + 47.0);
    } else if (mode === 'pro') {
      const attackDir = (this.myTeamIndex === 0 ? 1 : -1) * (snapshot.half === 1 ? 1 : -1);
      desiredLook.set(bx + attackDir * 10, 0.85, bz * 0.6);
      desiredPos.set(bx - attackDir * 29, 17.0, bz * 0.72);
    } else {
      // Broadcast Telephoto (EA SPORTS FC / Premier League live TV camera!)
      const lookAheadX = Math.max(-6, Math.min(6, snapshot.ball.vx * 0.22));
      const lookAheadZ = Math.max(-3, Math.min(3, snapshot.ball.vz * 0.14));
      const lookX = Math.max(-halfLen * 0.78, Math.min(halfLen * 0.78, bx * 0.84 + lookAheadX));
      const lookZ = bz * 0.55 + lookAheadZ;
      const boxZoom = Math.max(0, (Math.abs(bx) - halfLen * 0.45) / (halfLen * 0.55)) * 5.2;
      desiredLook.set(lookX, 0.65, lookZ);
      desiredPos.set(lookX * 0.92, 24.8 - boxZoom * 0.55, lookZ + 37.5 - boxZoom);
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
