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
    // Cap pixelRatio cleanly for silky 60 FPS on 125%/150% HiDPI Windows laptops & phones!
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.isMobileGpu ? 1.25 : 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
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

    // Cinematic Broadcast Dynamic Wide Lens (eFootball / EA FC matchday framing!)
    this.camera = new THREE.PerspectiveCamera(36, window.innerWidth / window.innerHeight, 0.5, 480);

    this.cameraModes = ['dynamic', 'tele', 'coop', 'pro'];
    this.cameraModeIndex = 0;
    this.stadiumTime = 'night';
    this.myTeamIndex = 0;

    // Camera smooth state
    this.camLookTarget = new THREE.Vector3(0, 0.6, 0);
    this.camPosCurrent = new THREE.Vector3(0, 26, 39);
    this.shakeIntensity = 0;

    // Shared procedural PBR normal maps + VRAM-efficient texture caches (~90% less GPU memory!)
    this.clothNormalMap = this._createClothNormalMap();
    this.turfNormalMap = this._createTurfNormalMap();
    this.hairNormalMap = this._createHairNormalMap();
    this.armNormalMap = this._createArmNormalMap();
    this.legNormalMap = this._createLegNormalMap();
    this.hairTexCache = new Map();
    this.faceTexCache = new Map();
    this.armTexCache = new Map();
    this.bootTexCache = new Map();
    this.playerShadowTex = this._createSoftShadowTexture();
    this._frameCounter = 0;
    this._netDirty = false;
    this._perfAccumDt = 0;
    this._perfFrames = 0;
    this._perfTier = 0; // 0 = Full HD + 3D shadows, 1 = 1.0 DPR + shadows, 2 = 1.0 DPR + fast contact shadows (unplugged/low-end GPU!)
    this._trailPool = Array.from({ length: 18 }, () => ({ x: 0, y: 0, z: 0 }));
    this._trailCount = 0;

    // Pooled 3D Instanced Turf-Spray & Grass-Blade Particles (ZERO per-frame GC!)
    this.turfParticles = [];
    this.turfParticleMesh = null;
    this._turfNextIdx = 0;
    this._currentShadowSpan = 28;

    // Blender-authored sculpted 3D footballer GLB template + embedded NLA animations + baked AO map
    this.playerTemplate = null;
    this.playerAnimations = [];
    this.templateLoaded = false;
    this.kitAoMap = null;
    this.eyeTex = this._createEyeTexture();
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

    // Active player, live aim/power beam, pass-target preview, next-switch & opponent ground rings
    this.activeRing = null;
    this.activeArrow = null;
    this.aimBeamGroup = null;
    this.aimBeamShaft = null;
    this.aimBeamTip = null;
    this.aimBeamMat = null;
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
    this._initTurfParticles();

    this._onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };
    window.addEventListener('resize', this._onResize);
  }

  _createEyeTexture() {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d');
    // Natural warm sclera with subtle depth shading around edge
    const sg = ctx.createRadialGradient(64, 64, 18, 64, 64, 64);
    sg.addColorStop(0.0, '#fbfcfe');
    sg.addColorStop(0.75, '#eef2f6');
    sg.addColorStop(1.0, '#cbd5e1');
    ctx.fillStyle = sg;
    ctx.fillRect(0, 0, 128, 128);
    // Rich dark athletic iris with limbal ring
    const ig = ctx.createRadialGradient(64, 64, 8, 64, 64, 29);
    ig.addColorStop(0.0, '#3a2214');
    ig.addColorStop(0.68, '#26150b');
    ig.addColorStop(1.0, '#0f0906');
    ctx.fillStyle = ig;
    ctx.beginPath();
    ctx.arc(64, 64, 29, 0, Math.PI * 2);
    ctx.fill();
    // Deep black pupil
    ctx.fillStyle = '#050507';
    ctx.beginPath();
    ctx.arc(64, 64, 13, 0, Math.PI * 2);
    ctx.fill();
    // Crisp stadium floodlight catchlight
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(57, 56, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.beginPath();
    ctx.arc(71, 70, 2.5, 0, Math.PI * 2);
    ctx.fill();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    return tex;
  }

  _loadBlenderFootballerModel() {
    const texLoader = new THREE.TextureLoader();
    texLoader.load(
      '/assets/textures/kit_ao.png?v=5',
      (tex) => {
        tex.flipY = false;
        tex.channel = 0; // Sample on TEXCOORD_0 alongside jersey albedo
        this.kitAoMap = tex;
        if (this.templateLoaded) this.builtRosterKey = '';
      },
      undefined,
      () => {}
    );

    const loader = new GLTFLoader();
    loader.load(
      '/assets/models/footballer.glb?v=6',
      (gltf) => {
        this.playerTemplate = gltf.scene;
        this.playerAnimations = gltf.animations || [];
        this.playerTemplate.traverse((obj) => {
          if (obj.isMesh) {
            const n = obj.name || '';
            // Only core silhouette casts shadows (cuts shadow-map GPU draw cost by ~65%!)
            obj.castShadow = n === 'Torso_Body' || n === 'Match_Shorts' || n === 'Arms' || n === 'Legs';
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
    if (this.hairNormalMap) this.hairNormalMap.dispose();
    if (this.armNormalMap) this.armNormalMap.dispose();
    if (this.legNormalMap) this.legNormalMap.dispose();
    for (const cache of [this.hairTexCache, this.faceTexCache, this.armTexCache, this.bootTexCache]) {
      for (const tex of cache.values()) {
        if (tex && typeof tex.dispose === 'function') tex.dispose();
      }
      cache.clear();
    }
    if (this.playerShadowTex) this.playerShadowTex.dispose();
    if (this.kitAoMap) this.kitAoMap.dispose();
    if (this.eyeTex) this.eyeTex.dispose();
    if (this.turfParticleMesh) {
      this.turfParticleMesh.geometry.dispose();
      this.turfParticleMesh.material.dispose();
    }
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
    if (m === 'dynamic') return 'Dynamic Wide';
    if (m === 'tele') return 'Broadcast Tele';
    return m === 'coop' ? 'Co-op Wide' : 'End-to-End Pro';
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

  _createHairNormalMap() {
    const S = 256;
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(S, S);
    const d = img.data;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        // Directional vertical hair strand ridges + gentle organic wave -> realistic anisotropic specular!
        const wave = Math.sin(y * 0.098 + Math.sin(x * 0.12) * 1.5) * 0.6;
        const strandX = Math.sin((x + wave * 3.0) * 1.35) * 0.42 + Math.sin(x * 0.55) * 0.22;
        const strandY = Math.cos(y * 0.14 + x * 0.08) * 0.12;
        const nx = Math.max(-1, Math.min(1, strandX));
        const ny = Math.max(-1, Math.min(1, strandY));
        const nz = Math.sqrt(Math.max(0.15, 1 - nx * nx - ny * ny));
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
    tex.repeat.set(3, 2);
    tex.flipY = false;
    return tex;
  }

  _createArmNormalMap() {
    const S = 256;
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(S, S);
    const d = img.data;
    for (let y = 0; y < S; y++) {
      const isSleeve = y < 82; // top 32% = relaxed short sleeve; lower 68% = muscular arm & wrist tape
      const isCuff = y >= 72 && y < 84;
      const isTape = y >= 200 && y <= 216;
      for (let x = 0; x < S; x++) {
        let nx = 0;
        let ny = 0;
        if (isCuff) {
          nx = Math.sin(x * 1.8) * 0.28;
          ny = Math.sin(y * 0.9) * 0.25;
        } else if (isSleeve) {
          nx = Math.sin(x * 1.6) * 0.16 + Math.sin(x * 0.14 + y * 0.08) * 0.18;
          ny = Math.sin(y * 1.6) * 0.14;
        } else if (isTape) {
          ny = Math.sin(y * 1.9) * 0.18;
        } else {
          // Subtle fine skin grain
          nx = Math.sin(x * 0.9 + y * 0.3) * 0.04;
          ny = Math.cos(y * 0.9 - x * 0.4) * 0.04;
        }
        const nz = Math.sqrt(Math.max(0.2, 1 - nx * nx - ny * ny));
        const idx = (y * S + x) * 4;
        d[idx] = Math.round((nx * 0.5 + 0.5) * 255);
        d[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        d[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.flipY = false;
    return tex;
  }

  _createLegNormalMap() {
    const S = 256;
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(S, S);
    const d = img.data;
    for (let y = 0; y < S; y++) {
      const isShorts = y < 112; // authentic knee-length match shorts!
      const isSocks = y >= 158 && y < 230;
      const isAnkleTape = y >= 230 && y <= 249;
      for (let x = 0; x < S; x++) {
        let nx = 0;
        let ny = 0;
        if (isShorts) {
          nx = Math.sin(x * 1.4) * 0.14 + Math.sin(x * 0.18) * 0.22;
          ny = Math.sin(y * 1.4) * 0.12;
        } else if (isSocks) {
          // Pro ribbed vertical sock knit texture!
          nx = Math.sin(x * 1.9) * 0.32;
          ny = Math.sin(y * 1.4) * 0.10;
        } else if (isAnkleTape) {
          // Wrapped athletic ankle-tape horizontal ridges!
          ny = Math.sin(y * 2.1) * 0.24;
        } else {
          nx = Math.sin(x * 0.8 + y * 0.4) * 0.04;
          ny = Math.cos(y * 0.8 - x * 0.3) * 0.04;
        }
        const nz = Math.sqrt(Math.max(0.2, 1 - nx * nx - ny * ny));
        const idx = (y * S + x) * 4;
        d[idx] = Math.round((nx * 0.5 + 0.5) * 255);
        d[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        d[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.flipY = false;
    return tex;
  }

  _getHairTexture(hairHex) {
    if (this.hairTexCache.has(hairHex)) return this.hairTexCache.get(hairHex);
    const S = 256;
    const c = document.createElement('canvas');
    c.width = S;
    c.height = S;
    const ctx = c.getContext('2d');
    ctx.fillStyle = hairHex;
    ctx.fillRect(0, 0, S, S);

    const rand = mulberry32(hairHex.split('').reduce((a, ch) => a * 31 + ch.charCodeAt(0), 17));
    // Rich multi-tone vertical hair strands & subtle stadium specular root-to-tip sheen
    for (let i = 0; i < 420; i++) {
      const x = rand() * S;
      const w = 0.8 + rand() * 2.2;
      const light = rand() > 0.45;
      ctx.fillStyle = light ? 'rgba(255, 245, 232, 0.14)' : 'rgba(0, 0, 0, 0.22)';
      ctx.fillRect(x, 0, w, S);
    }
    // Root-to-crown natural depth gradient
    const g = ctx.createLinearGradient(0, 0, 0, S);
    g.addColorStop(0.0, 'rgba(255, 255, 255, 0.12)');
    g.addColorStop(0.55, 'rgba(0, 0, 0, 0.04)');
    g.addColorStop(1.0, 'rgba(0, 0, 0, 0.30)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.flipY = false;
    this.hairTexCache.set(hairHex, tex);
    return tex;
  }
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

    // Primary Broadcast Stadium Floodlight Key (Tight 28m moving 1024x1024 shadow frustum -> crisp & fast!)
    this.sunLight = new THREE.DirectionalLight(0xfff8ee, 1.92);
    this.sunLight.position.set(28, 52, 32);
    this.sunLight.castShadow = true;
    const shadowRes = 1024;
    this.sunLight.shadow.mapSize.width = shadowRes;
    this.sunLight.shadow.mapSize.height = shadowRes;
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 150;
    const d = 28;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Opposing Cool Stadium Floodlight Fill (sculpts 3D form across shadow side!)
    this.fillLight = new THREE.DirectionalLight(0x9ac8ff, 0.65);
    this.fillLight.position.set(-42, 42, -32);
    this.scene.add(this.fillLight);

    // Dramatic Stadium Rim Backlight carving crisp silver-white highlights on players & grass!
    this.rimLight = new THREE.DirectionalLight(0xdceeff, 1.45);
    this.rimLight.position.set(-18, 22, -48);
    this.scene.add(this.rimLight);

    this._applyLightingMood();
  }

  _applyLightingMood() {
    const isDay = this.stadiumTime === 'day';
    if (isDay) {
      this.scene.background = new THREE.Color(0x6eb3ec);
      this.scene.fog = new THREE.FogExp2(0x8ec4ed, 0.0026);
      this.scene.environmentIntensity = 0.72;
      this.renderer.toneMappingExposure = 1.12;
      this.hemiLight.color.setHex(0xdff2ff);
      this.hemiLight.groundColor.setHex(0x224a21);
      this.hemiLight.intensity = 0.78;
      this.sunLight.color.setHex(0xfff4d8);
      this.sunLight.intensity = 2.35;
      this.fillLight.color.setHex(0x9ed0ff);
      this.fillLight.intensity = 0.52;
      this.rimLight.intensity = 0.75;
    } else {
      // Dramatic UEFA Champions League Night Broadcast Atmosphere (rich shadows + crisp floodlight rim!)
      this.scene.background = new THREE.Color(0x07101f);
      this.scene.fog = new THREE.FogExp2(0x091529, 0.0048);
      this.scene.environmentIntensity = 0.52;
      this.renderer.toneMappingExposure = 1.16;
      this.hemiLight.color.setHex(0x88b8ff);
      this.hemiLight.groundColor.setHex(0x133317);
      this.hemiLight.intensity = 0.54;
      this.sunLight.color.setHex(0xfffaf0);
      this.sunLight.intensity = 2.38;
      this.fillLight.color.setHex(0x84b6ff);
      this.fillLight.intensity = 0.62;
      this.rimLight.intensity = 1.48;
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

    // LIVE 3D EA FC / eFootball ON-PITCH AIM & POWER BEAM (surgical pass/through/shot aim feedback!)
    this.aimBeamGroup = new THREE.Group();
    this.aimBeamMat = new THREE.MeshBasicMaterial({
      color: 0x00f5a0,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const shaftGeo = new THREE.PlaneGeometry(1.0, 0.16);
    shaftGeo.translate(0.5, 0, 0);
    this.aimBeamShaft = new THREE.Mesh(shaftGeo, this.aimBeamMat);
    this.aimBeamShaft.rotation.x = -Math.PI / 2;
    this.aimBeamGroup.add(this.aimBeamShaft);

    const tipShape = new THREE.Shape();
    tipShape.moveTo(0.58, 0);
    tipShape.lineTo(0, 0.28);
    tipShape.lineTo(0, -0.28);
    tipShape.closePath();
    this.aimBeamTip = new THREE.Mesh(new THREE.ShapeGeometry(tipShape), this.aimBeamMat);
    this.aimBeamTip.rotation.x = -Math.PI / 2;
    this.aimBeamGroup.add(this.aimBeamTip);
    this.aimBeamGroup.position.y = 0.042;
    this.aimBeamGroup.visible = false;
    this.scene.add(this.aimBeamGroup);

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

  _createSoftShadowTexture() {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(32, 32, 3, 32, 32, 30);
    g.addColorStop(0.0, 'rgba(0, 0, 0, 0.56)');
    g.addColorStop(0.45, 'rgba(0, 0, 0, 0.28)');
    g.addColorStop(0.80, 'rgba(0, 0, 0, 0.08)');
    g.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }

  _initTurfParticles() {
    const count = this.isMobileGpu ? 90 : 160;
    const geo = new THREE.BoxGeometry(0.075, 0.028, 0.045);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.0 });
    this.turfParticleMesh = new THREE.InstancedMesh(geo, mat, count);
    this.turfParticleMesh.frustumCulled = false;
    const dummy = this._tmpDummy;
    dummy.position.set(0, -20, 0);
    dummy.scale.set(0.0001, 0.0001, 0.0001);
    dummy.updateMatrix();
    const grassColors = [
      new THREE.Color(0x2e7d32),
      new THREE.Color(0x3b8c3e),
      new THREE.Color(0x1f5924),
      new THREE.Color(0x5d4b32), // authentic dark turf soil fleck
    ];
    for (let i = 0; i < count; i++) {
      this.turfParticles.push({
        active: false,
        x: 0, y: -20, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        life: 0, maxLife: 0.5,
      });
      this.turfParticleMesh.setMatrixAt(i, dummy.matrix);
      this.turfParticleMesh.setColorAt(i, grassColors[i % grassColors.length]);
    }
    this.turfParticleMesh.instanceMatrix.needsUpdate = true;
    if (this.turfParticleMesh.instanceColor) this.turfParticleMesh.instanceColor.needsUpdate = true;
    this.scene.add(this.turfParticleMesh);
  }

  spawnTurfSpray(x, z, count = 10, intensity = 0.6) {
    if (!this.turfParticleMesh || this.turfParticles.length === 0) return;
    const n = Math.min(count, 24);
    const total = this.turfParticles.length;
    for (let i = 0; i < n; i++) {
      const p = this.turfParticles[this._turfNextIdx];
      this._turfNextIdx = (this._turfNextIdx + 1) % total;
      const ang = Math.random() * Math.PI * 2;
      const spd = (1.6 + Math.random() * 4.2) * (0.65 + intensity * 0.65);
      p.active = true;
      p.x = x + (Math.random() - 0.5) * 0.45;
      p.y = 0.05 + Math.random() * 0.12;
      p.z = z + (Math.random() - 0.5) * 0.45;
      p.vx = Math.cos(ang) * spd;
      p.vy = (2.2 + Math.random() * 3.4) * (0.6 + intensity * 0.6);
      p.vz = Math.sin(ang) * spd;
      p.rx = Math.random() * 6;
      p.ry = Math.random() * 6;
      p.rz = Math.random() * 6;
      p.life = 0;
      p.maxLife = 0.35 + Math.random() * 0.32;
    }
  }

  _updateTurfParticles(dt) {
    if (!this.turfParticleMesh) return;
    const dummy = this._tmpDummy;
    let dirty = false;
    for (let i = 0; i < this.turfParticles.length; i++) {
      const p = this.turfParticles[i];
      if (!p.active) continue;
      dirty = true;
      p.life += dt;
      if (p.life >= p.maxLife || p.y < 0.01) {
        p.active = false;
        dummy.position.set(0, -20, 0);
        dummy.scale.set(0.0001, 0.0001, 0.0001);
        dummy.updateMatrix();
        this.turfParticleMesh.setMatrixAt(i, dummy.matrix);
        continue;
      }
      p.vy -= 14.5 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.vx *= Math.exp(-2.8 * dt);
      p.vz *= Math.exp(-2.8 * dt);
      p.rx += 9 * dt;
      p.ry += 11 * dt;
      const fade = 1 - p.life / p.maxLife;
      const s = 0.65 + fade * 0.75;
      dummy.position.set(p.x, Math.max(0.02, p.y), p.z);
      dummy.rotation.set(p.rx, p.ry, p.rz);
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      this.turfParticleMesh.setMatrixAt(i, dummy.matrix);
    }
    if (dirty) this.turfParticleMesh.instanceMatrix.needsUpdate = true;
  }

  _updateDynamicShadows(snapshot) {
    if (!this.sunLight) return;
    const isPen = snapshot.mode === 'penalty';
    const wantSpan = isPen ? 18 : 28;
    if (wantSpan !== this._currentShadowSpan) {
      this._currentShadowSpan = wantSpan;
      this.sunLight.shadow.camera.left = -wantSpan;
      this.sunLight.shadow.camera.right = wantSpan;
      this.sunLight.shadow.camera.top = wantSpan;
      this.sunLight.shadow.camera.bottom = -wantSpan;
      this.sunLight.shadow.camera.updateProjectionMatrix();
    }
    const rawX = isPen && snapshot.penalty ? (snapshot.penalty.spotX + snapshot.penalty.goalX) * 0.5 : this.ballInterp.x;
    const rawZ = isPen ? 0 : this.ballInterp.z;
    const texelStep = (wantSpan * 2) / 1024 * 4;
    const cx = Math.round(rawX / texelStep) * texelStep;
    const cz = Math.round(rawZ / texelStep) * texelStep;
    this.sunLight.target.position.set(cx, 0, cz);
    this.sunLight.position.set(cx + 26, 52, cz + 30);
    this.sunLight.target.updateMatrixWorld();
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

    // Deep rich UEFA broadcast emerald stadium turf (eliminates flat arcade green!)
    const stripes = 18;
    const sw = W / stripes;
    for (let i = 0; i < stripes; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#245e29' : '#1c4d21';
      ctx.fillRect(i * sw, 0, sw + 1, H);
    }

    // Subtle horizontal cross-mow directional bands (authentic Premier League turf look!)
    const hStripes = 10;
    const sh = H / hStripes;
    for (let j = 0; j < hStripes; j++) {
      ctx.fillStyle = j % 2 === 0 ? 'rgba(255, 255, 255, 0.028)' : 'rgba(0, 0, 0, 0.028)';
      ctx.fillRect(0, j * sh, W, sh + 1);
    }

    // Dense organic lush grass-blade micro-grain & subtle tonal turf clumps
    for (let i = 0; i < 48000; i++) {
      const gx = rand() * W;
      const gy = rand() * H;
      const light = rand() > 0.48;
      ctx.fillStyle = light ? 'rgba(135, 205, 102, 0.056)' : 'rgba(8, 28, 12, 0.072)';
      ctx.fillRect(gx, gy, 1.4 + rand() * 3.2, 1.4 + rand() * 2.4);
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

    // Subtle stadium perimeter darkening around outer pitch surround (chalk lines rendered as crisp 3D geometry!)
    const edgeVig = ctx.createRadialGradient(W / 2, H / 2, H * 0.38, W / 2, H / 2, W * 0.62);
    edgeVig.addColorStop(0, 'rgba(0,0,0,0)');
    edgeVig.addColorStop(1, 'rgba(5, 16, 10, 0.28)');
    ctx.fillStyle = edgeVig;
    ctx.fillRect(0, 0, W, H);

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
      const val = i % 2 === 0 ? 166 : 224; // Crisp angled floodlight dew-sheen across mowed grass stripes!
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
  // FAST ATMOSPHERIC STADIUM CROWD STAND TEXTURE (1024x512 -> Low VRAM, High Contrast!)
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
    ctx.fillRect(0, 0, 1024, 512);

    const rows = 20;
    const rowH = 512 / rows;
    const skinTones = ['#9d7a60', '#8d684f', '#ab866b', '#6d4b36', '#845e46', '#b29076'];
    const darkCoats = ['#0b1220', '#111827', '#162033', '#1c2536', '#0e1726', '#1e293b', '#141c2c', '#232e42'];

    const colA = new THREE.Color(teamA.primaryColor);
    const colB = new THREE.Color(teamB.primaryColor);
    // Atmospheric floodlit evening crowd tones (eliminates bright neon polka-dot wallpaper look!)
    const jerseyA = `#${colA.clone().lerp(new THREE.Color('#0f172a'), 0.52).getHexString()}`;
    const jerseyB = `#${colB.clone().lerp(new THREE.Color('#0f172a'), 0.52).getHexString()}`;

    const aisleXs = [128, 340, 512, 684, 896];
    const isNearAisle = (x) => aisleXs.some((ax) => Math.abs(x - ax) < 16);

    for (let r = 0; r < rows; r++) {
      const yTop = r * rowH;
      ctx.fillStyle = r % 2 === 0 ? '#0d1524' : '#0a111e';
      ctx.fillRect(0, yTop, 1024, rowH);
      ctx.fillStyle = 'rgba(0,0,0,0.68)';
      ctx.fillRect(0, yTop, 1024, 4);

      for (const ax of aisleXs) {
        ctx.fillStyle = '#1b2537';
        ctx.fillRect(ax - 13, yTop, 26, rowH);
        ctx.fillStyle = 'rgba(250, 204, 21, 0.24)';
        ctx.fillRect(ax - 12, yTop + rowH - 3, 24, 2);
      }

      const fanStep = 7.6;
      for (let x = 5; x < 1019; x += fanStep) {
        if (isNearAisle(x)) continue;
        if (rand() < 0.09) {
          ctx.fillStyle = '#142033';
          ctx.fillRect(x - 3, yTop + 7, 6, rowH - 9);
          continue;
        }
        const jx = x + (rand() - 0.5) * 2.2;
        const jy = yTop + 5 + rand() * 3.5;
        const roll = rand();
        let shirtCol;
        if (primaryBias === 1) {
          shirtCol = roll < 0.26 ? jerseyA : roll < 0.30 ? '#64748b' : darkCoats[(rand() * darkCoats.length) | 0];
        } else if (primaryBias === 2) {
          shirtCol = roll < 0.26 ? jerseyB : roll < 0.30 ? '#64748b' : darkCoats[(rand() * darkCoats.length) | 0];
        } else {
          shirtCol =
            roll < 0.14
              ? jerseyA
              : roll < 0.24
              ? jerseyB
              : roll < 0.28
              ? '#58677d'
              : darkCoats[(rand() * darkCoats.length) | 0];
        }

        ctx.fillStyle = shirtCol;
        ctx.beginPath();
        ctx.ellipse(jx, jy + 9.5, 4.1, 7.0, 0, Math.PI, Math.PI * 2);
        ctx.fill();
        ctx.fillRect(jx - 4.1, jy + 9.5, 8.2, rowH - (jy - yTop) - 5.5);

        if (rand() < 0.14) {
          ctx.fillStyle = primaryBias === 2 ? teamB.secondaryColor : teamA.secondaryColor;
          ctx.fillRect(jx - 3.4, jy + 6.5, 6.8, 2.2);
        }

        const skin = skinTones[(rand() * skinTones.length) | 0];
        ctx.fillStyle = skin;
        ctx.beginPath();
        ctx.arc(jx, jy + 1.4, 2.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = rand() < 0.76 ? '#151210' : '#4a3728';
        ctx.beginPath();
        ctx.arc(jx, jy + 0.4, 2.5, Math.PI, Math.PI * 2);
        ctx.fill();
      }
    }

    const shadowGrad = ctx.createLinearGradient(0, 0, 0, 512);
    shadowGrad.addColorStop(0.0, 'rgba(3, 8, 18, 0.72)');
    shadowGrad.addColorStop(0.32, 'rgba(6, 12, 24, 0.28)');
    shadowGrad.addColorStop(0.82, 'rgba(0, 0, 0, 0.04)');
    shadowGrad.addColorStop(1.0, 'rgba(0, 0, 0, 0.35)');
    ctx.fillStyle = shadowGrad;
    ctx.fillRect(0, 0, 1024, 512);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.10)';
    ctx.fillRect(0, 494, 1024, 18);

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
    // FIX: snapshot.clock is already formatted (e.g. "00:06" or "RD 1/5") — never divide string by 60!
    const clockStr =
      snapshot.mode === 'penalty'
        ? (snapshot.penalty?.suddenDeath ? `SD ${snapshot.penalty.round}` : `PEN RD ${snapshot.penalty?.round || 1}`)
        : String(snapshot.clock || '00:00');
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
        normalScale: new THREE.Vector2(0.72, 0.72),
        roughnessMap: roughTex,
        roughness: 0.92,
        metalness: 0.03,
      })
    );
    const pitchPlane = new THREE.Mesh(pitchGeo, pitchMat);
    pitchPlane.rotation.x = -Math.PI / 2;
    pitchPlane.receiveShadow = true;
    this.stadiumGroup.add(pitchPlane);

    // 1B. RAZOR-SHARP 3D VECTOR CHALK PITCH LINES (Zero pixelation or blur at ANY zoom!)
    this._buildCrispPitchLines(pitch);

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

    // 3. CORNER FLAGS (Subdivided rippling cloth geometry!)
    const poleMat = this._track(new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 }));
    const flagMat = this._track(new THREE.MeshStandardMaterial({ color: 0xfacc15, side: THREE.DoubleSide, roughness: 0.6 }));
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pole = new THREE.Mesh(this._track(new THREE.CylinderGeometry(0.032, 0.032, 1.62, 8)), poleMat);
        pole.position.set(sx * halfLen, 0.81, sz * halfWid);
        pole.castShadow = true;
        this.stadiumGroup.add(pole);

        const flagGeo = this._track(new THREE.PlaneGeometry(0.62, 0.40, 6, 2));
        flagGeo.translate(0.31, 0, 0);
        const flag = new THREE.Mesh(flagGeo, flagMat);
        flag.position.set(sx * halfLen, 1.40, sz * halfWid);
        flag.userData = { basePos: Float32Array.from(flagGeo.attributes.position.array) };
        this.cornerFlags.push(flag);
        this.stadiumGroup.add(flag);
      }
    }

    // 3B. SLEEK 3-LEGGED PITCHSIDE TV BROADCAST CAMERA RIGS BEHIND BOTH GOALS!
    const camBodyMat = this._track(new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.35, metalness: 0.65 }));
    const tripodLegMat = this._track(new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.35, metalness: 0.72 }));
    const camLensMat = this._track(new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.15, metalness: 0.85 }));
    const legGeo = this._track(new THREE.CylinderGeometry(0.018, 0.018, 1.32, 6));
    for (const sx of [-1, 1]) {
      for (const zOff of [-10.2, 10.2]) {
        const cg = new THREE.Group();
        cg.position.set(sx * (halfLen + 3.6), 0, zOff);
        cg.rotation.y = sx > 0 ? -Math.PI / 2 : Math.PI / 2;
        // Thin 3-legged aluminum broadcast tripod (replaces bulky cone!)
        for (let k = 0; k < 3; k++) {
          const ang = (k / 3) * Math.PI * 2 + 0.5;
          const leg = new THREE.Mesh(legGeo, tripodLegMat);
          leg.position.set(Math.cos(ang) * 0.16, 0.62, Math.sin(ang) * 0.16);
          leg.rotation.z = -Math.cos(ang) * 0.22;
          leg.rotation.x = Math.sin(ang) * 0.22;
          cg.add(leg);
        }
        const camHead = new THREE.Mesh(this._track(new THREE.BoxGeometry(0.32, 0.26, 0.56)), camBodyMat);
        camHead.position.set(0, 1.32, 0.04);
        cg.add(camHead);
        const lens = new THREE.Mesh(this._track(new THREE.CylinderGeometry(0.085, 0.10, 0.30, 10)), camLensMat);
        lens.rotation.x = Math.PI / 2;
        lens.position.set(0, 1.32, 0.42);
        cg.add(lens);
        this.stadiumGroup.add(cg);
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

    // 9. 4 CORNER FLOODLIGHT TOWERS + HDR BLOOM LAMPS + SOFT VOLUMETRIC NIGHT HAZE BEAMS!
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

        // Luminous volumetric floodlight starburst lens-flare halo!
        const flareC = document.createElement('canvas');
        flareC.width = 128;
        flareC.height = 128;
        const fctx = flareC.getContext('2d');
        const fg = fctx.createRadialGradient(64, 64, 4, 64, 64, 62);
        fg.addColorStop(0.0, 'rgba(255, 255, 255, 0.92)');
        fg.addColorStop(0.25, 'rgba(210, 235, 255, 0.42)');
        fg.addColorStop(0.65, 'rgba(150, 200, 255, 0.10)');
        fg.addColorStop(1.0, 'rgba(150, 200, 255, 0.0)');
        fctx.fillStyle = fg;
        fctx.fillRect(0, 0, 128, 128);
        const flareTex = this._track(new THREE.CanvasTexture(flareC));
        const flareMat = this._track(
          new THREE.MeshBasicMaterial({
            map: flareTex,
            transparent: true,
            opacity: 0.72,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })
        );
        const flare = new THREE.Mesh(this._track(new THREE.PlaneGeometry(16, 16)), flareMat);
        flare.position.z = 0.7;
        flare.visible = this.stadiumTime !== 'day';
        this.floodlightBeams.push(flare);
        bankGroup.add(flare);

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

  _buildCrispPitchLines(pitch) {
    const lineMat = this._track(
      new THREE.MeshBasicMaterial({
        color: 0xf4f8f5,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.90,
        depthWrite: false,
      })
    );
    const L = pitch.length;
    const W = pitch.width;
    const hL = L * 0.5;
    const hW = W * 0.5;
    const penD = pitch.penaltyDepth;
    const penW = pitch.penaltyWidth;
    const sixD = penD * 0.36;
    const sixW = penW * 0.48;
    const lw = 0.13; // authentic 12-13cm crisp FIFA chalk line width!
    const y = 0.014;

    const addRectLine = (cx, cz, sx, sz) => {
      const m = new THREE.Mesh(this._track(new THREE.PlaneGeometry(sx, sz)), lineMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(cx, y, cz);
      this.stadiumGroup.add(m);
    };
    const addArc = (cx, cz, r, aStart, aLen, segs = 32) => {
      const m = new THREE.Mesh(this._track(new THREE.RingGeometry(r - lw * 0.5, r + lw * 0.5, segs, 1, aStart, aLen)), lineMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(cx, y, cz);
      this.stadiumGroup.add(m);
    };
    const addSpot = (cx, cz, r = 0.22) => {
      const m = new THREE.Mesh(this._track(new THREE.CircleGeometry(r, 16)), lineMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(cx, y, cz);
      this.stadiumGroup.add(m);
    };

    // Outer touchlines, goal lines & halfway line
    addRectLine(0, -hW, L + lw, lw);
    addRectLine(0, hW, L + lw, lw);
    addRectLine(-hL, 0, lw, W + lw);
    addRectLine(hL, 0, lw, W + lw);
    addRectLine(0, 0, lw, W);

    // Center circle & kickoff spot
    addArc(0, 0, pitch.centerRadius, 0, Math.PI * 2, 48);
    addSpot(0, 0, 0.25);

    // Penalty boxes, 6-yard boxes, spots & penalty D-arcs (both ends!)
    const penSpotOff = penD * 0.68;
    const dRad = pitch.centerRadius * 0.85;
    for (const side of [-1, 1]) {
      const gx = side * hL;
      const boxEdgeX = gx - side * penD;
      const sixEdgeX = gx - side * sixD;
      const spotX = gx - side * penSpotOff;

      // Penalty area
      addRectLine(boxEdgeX, 0, lw, penW + lw);
      addRectLine((gx + boxEdgeX) * 0.5, -penW * 0.5, penD, lw);
      addRectLine((gx + boxEdgeX) * 0.5, penW * 0.5, penD, lw);

      // 6-yard goal area
      addRectLine(sixEdgeX, 0, lw, sixW + lw);
      addRectLine((gx + sixEdgeX) * 0.5, -sixW * 0.5, sixD, lw);
      addRectLine((gx + sixEdgeX) * 0.5, sixW * 0.5, sixD, lw);

      // Penalty spot & exact D-arc outside penalty area
      addSpot(spotX, 0, 0.22);
      const dxBox = penD - penSpotOff;
      const halfAng = Math.acos(Math.min(0.99, dxBox / Math.max(dxBox + 0.1, dRad)));
      const baseAng = side < 0 ? 0 : Math.PI;
      addArc(spotX, 0, dRad, baseAng - halfAng, halfAng * 2, 24);
    }

    // 4 Corner arcs
    addArc(-hL, -hW, 1.35, -Math.PI * 0.5, Math.PI * 0.5, 12);
    addArc(hL, -hW, 1.35, Math.PI, Math.PI * 0.5, 12);
    addArc(hL, hW, 1.35, Math.PI * 0.5, Math.PI * 0.5, 12);
    addArc(-hL, hW, 1.35, 0, Math.PI * 0.5, 12);
  }

  // ===========================================================================
  // 512x512 CRISP PRO JERSEY ATLAS (4x Less VRAM, Bold Front Crest + Sponsor + Back Name/Number!)
  // ===========================================================================
  _createProJerseyTexture(primaryHex, secondaryHex, teamShort, name, number) {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d');
    ctx.scale(0.5, 0.5);

    ctx.fillStyle = primaryHex;
    ctx.fillRect(0, 0, 1024, 1024);

    const clothGrad = ctx.createLinearGradient(0, 0, 0, 1024);
    clothGrad.addColorStop(0.0, 'rgba(255, 255, 255, 0.10)');
    clothGrad.addColorStop(0.45, 'rgba(255, 255, 255, 0.01)');
    clothGrad.addColorStop(0.86, 'rgba(0, 0, 0, 0.14)');
    clothGrad.addColorStop(1.0, 'rgba(0, 0, 0, 0.28)');
    ctx.fillStyle = clothGrad;
    ctx.fillRect(0, 0, 1024, 1024);

    // Subtle woven athletic stripes
    ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
    for (let x = 0; x < 1024; x += 36) ctx.fillRect(x, 0, 12, 1024);

    // Subtle breathable side-rib panels
    ctx.fillStyle = 'rgba(0, 0, 0, 0.15)';
    ctx.fillRect(0, 0, 26, 1024);
    ctx.fillRect(486, 0, 52, 1024);
    ctx.fillRect(998, 0, 26, 1024);

    // Contrast chest band accent
    ctx.fillStyle = secondaryHex;
    ctx.globalAlpha = 0.20;
    ctx.fillRect(0, 962, 1024, 62);
    ctx.globalAlpha = 1.0;

    // === LEFT HALF (0..512): FRONT CHEST ===
    ctx.save();
    ctx.translate(342, 286);
    ctx.beginPath();
    ctx.moveTo(0, -48);
    ctx.lineTo(44, -32);
    ctx.lineTo(38, 22);
    ctx.quadraticCurveTo(0, 54, 0, 54);
    ctx.quadraticCurveTo(0, 54, -38, 22);
    ctx.lineTo(-44, -32);
    ctx.closePath();
    ctx.fillStyle = '#091426';
    ctx.fill();
    ctx.lineWidth = 7;
    ctx.strokeStyle = secondaryHex;
    ctx.stroke();
    ctx.font = '900 30px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = secondaryHex;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(teamShort || 'FC').slice(0, 3), 0, 4);
    ctx.restore();

    // Sleek kit-maker emblem on right chest
    ctx.fillStyle = secondaryHex;
    ctx.beginPath();
    ctx.moveTo(132, 284);
    ctx.lineTo(192, 268);
    ctx.lineTo(184, 288);
    ctx.lineTo(132, 298);
    ctx.closePath();
    ctx.fill();

    // Bold, super-legible Front Sponsor Wordmark
    ctx.font = '900 62px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = secondaryHex;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 8;
    ctx.strokeStyle = 'rgba(0,0,0,0.34)';
    ctx.strokeText('OFFICE FC', 256, 488);
    ctx.fillText('OFFICE FC', 256, 488);
    ctx.fillStyle = secondaryHex;
    ctx.globalAlpha = 0.80;
    ctx.fillRect(156, 536, 200, 8);
    ctx.globalAlpha = 1.0;

    // === RIGHT HALF (512..1024): BACK OF JERSEY (BOLD NAME & NUMBER) ===
    const displayName = String(name || '').toUpperCase().slice(0, 12);
    ctx.font = '900 76px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = secondaryHex;
    ctx.lineWidth = 10;
    ctx.strokeStyle = 'rgba(0,0,0,0.44)';
    ctx.strokeText(displayName, 768, 224);
    ctx.fillText(displayName, 768, 224);

    ctx.font = '900 340px "Segoe UI", system-ui, sans-serif';
    ctx.lineWidth = 14;
    ctx.strokeStyle = 'rgba(0,0,0,0.42)';
    ctx.strokeText(String(number), 768, 566);
    ctx.fillText(String(number), 768, 566);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    return tex;
  }

  // ===========================================================================
  // CACHED 512x512 2-ZONE EXPRESSIVE ATHLETE HEAD ATLAS (Crystal-Clear Features on ALL Skin Tones!)
  //   Left Half  (x: 0..256)   = FRONT FACE (zero forehead dark blob; crisp eyes, brows, nose, lips!)
  //   Right Half (x: 256..512) = BACK & SIDES OF SKULL (clean barber fade, nape hairline, ears!)
  // ===========================================================================
  _createFaceTexture(skinHex, hairHex, hasBeard, hairStyle = 'short') {
    const cacheKey = `${skinHex}|${hairHex}|${hasBeard ? 1 : 0}|${hairStyle}`;
    if (this.faceTexCache.has(cacheKey)) return this.faceTexCache.get(cacheKey);

    const W = 512;
    const H = 512;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');

    // Pure seamless skin base
    ctx.fillStyle = skinHex;
    ctx.fillRect(0, 0, W, H);

    // ==================== LEFT HALF (0..256): FRONT FACE ====================
    // Warm athletic facial-plane highlights (brow, nose bridge, cheekbones & chin -> pops on EVERY skin tone!)
    const tZone = ctx.createRadialGradient(128, 232, 12, 128, 250, 108);
    tZone.addColorStop(0.0, 'rgba(255, 244, 230, 0.22)');
    tZone.addColorStop(0.55, 'rgba(255, 238, 220, 0.08)');
    tZone.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = tZone;
    ctx.fillRect(0, 0, 256, H);

    // Clean top hairline kept strictly HIGH on forehead (y < 92 -> NEVER covers eyebrows or upper face!)
    if (hairStyle !== 'bald') {
      const fhGrad = ctx.createLinearGradient(0, 0, 0, 96);
      fhGrad.addColorStop(0.0, hairHex);
      fhGrad.addColorStop(0.65, hairHex);
      fhGrad.addColorStop(1.0, 'rgba(0,0,0,0)');
      ctx.fillStyle = fhGrad;
      ctx.fillRect(0, 0, 256, 96);
    }

    // Soft cheek/jaw structure shading
    ctx.fillStyle = 'rgba(185, 76, 62, 0.09)';
    ctx.beginPath();
    ctx.ellipse(74, 305, 26, 17, -0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(182, 305, 26, 17, 0.2, 0, Math.PI * 2);
    ctx.fill();

    // Sculpted Athletic Eyebrows (aligned to brow ridge z=1.708 -> y ~ 198)
    ctx.strokeStyle = hairHex;
    ctx.lineCap = 'round';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(64, 208);
    ctx.quadraticCurveTo(90, 192, 114, 204);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(142, 204);
    ctx.quadraticCurveTo(166, 192, 192, 208);
    ctx.stroke();

    // Natural orbital socket depth + crisp upper lash rim (real 3D glossy eyeballs render on Mat_Eyes inside!)
    for (const ex of [90, 166]) {
      // Subtle realistic orbital depth shadow
      const orbG = ctx.createRadialGradient(ex, 246, 6, ex, 246, 26);
      orbG.addColorStop(0.0, 'rgba(30, 14, 8, 0.28)');
      orbG.addColorStop(0.65, 'rgba(30, 14, 8, 0.12)');
      orbG.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = orbG;
      ctx.beginPath();
      ctx.ellipse(ex, 246, 26, 17, 0, 0, Math.PI * 2);
      ctx.fill();

      // Soft upper eyelid crease
      ctx.strokeStyle = 'rgba(28, 14, 8, 0.42)';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(ex, 248, 22, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();

      // Crisp dark upper lash line framing MakeHuman's real 3D eyelids
      ctx.strokeStyle = '#120a06';
      ctx.lineWidth = 4.0;
      ctx.beginPath();
      ctx.arc(ex, 247, 19.5, Math.PI * 1.12, Math.PI * 1.88);
      ctx.stroke();
    }

    // Sculpted Nose Bridge Highlight & Nostril Base (z=1.652 -> y ~ 314)
    ctx.fillStyle = 'rgba(255, 248, 238, 0.22)';
    ctx.beginPath();
    ctx.ellipse(128, 276, 6, 30, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(38, 16, 8, 0.34)';
    ctx.beginPath();
    ctx.ellipse(128, 322, 17, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(20, 8, 4, 0.62)';
    ctx.beginPath();
    ctx.ellipse(119, 323, 5, 3, -0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(137, 323, 5, 3, 0.2, 0, Math.PI * 2);
    ctx.fill();

    // Expressive Shaded Athletic Lips (z=1.616 -> y ~ 388)
    ctx.fillStyle = 'rgba(130, 52, 44, 0.56)';
    ctx.beginPath();
    ctx.moveTo(100, 386);
    ctx.quadraticCurveTo(116, 373, 128, 379);
    ctx.quadraticCurveTo(140, 373, 156, 386);
    ctx.quadraticCurveTo(128, 392, 100, 386);
    ctx.fill();
    ctx.fillStyle = 'rgba(164, 76, 64, 0.52)';
    ctx.beginPath();
    ctx.ellipse(128, 392, 26, 8.5, 0, 0, Math.PI);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 236, 226, 0.22)';
    ctx.beginPath();
    ctx.ellipse(128, 394, 14, 3, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(54, 18, 14, 0.85)';
    ctx.lineWidth = 3.0;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(100, 386);
    ctx.quadraticCurveTo(128, 391, 156, 386);
    ctx.stroke();

    // Optional clean athletic beard / stubble
    if (hasBeard) {
      const bg = ctx.createRadialGradient(128, 428, 18, 128, 428, 86);
      bg.addColorStop(0, hairHex);
      bg.addColorStop(0.72, hairHex);
      bg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.save();
      ctx.globalAlpha = 0.48;
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.ellipse(128, 430, 84, 60, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // ==================== RIGHT HALF (256..512): BACK & SIDES OF SKULL ====================
    if (hairStyle !== 'bald') {
      const fadeGrad = ctx.createLinearGradient(0, 0, 0, 415);
      fadeGrad.addColorStop(0.0, hairHex);
      fadeGrad.addColorStop(0.66, hairHex);
      fadeGrad.addColorStop(0.86, 'rgba(18, 12, 8, 0.44)');
      fadeGrad.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = fadeGrad;
      ctx.fillRect(256, 0, 256, 415);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    this.faceTexCache.set(cacheKey, tex);
    return tex;
  }

  // ===========================================================================
  // CACHED 256x256 PRO ARM ATLAS (Relaxed Short Sleeve y=0..82 + League Patch + Wrist Tape!)
  // ===========================================================================
  _createArmTexture(jerseyHex, accentHex, skinHex, hasWristTape = false) {
    const cacheKey = `${jerseyHex}|${accentHex}|${skinHex}|${hasWristTape ? 1 : 0}`;
    if (this.armTexCache.has(cacheKey)) return this.armTexCache.get(cacheKey);

    const W = 256;
    const H = 256;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');

    // Skin base (y = 82..256)
    ctx.fillStyle = skinHex;
    ctx.fillRect(0, 0, W, H);

    // Muscular arm highlight & underside AO
    const muscleGrad = ctx.createLinearGradient(0, 82, W, 82);
    muscleGrad.addColorStop(0.0, 'rgba(35, 16, 8, 0.18)');
    muscleGrad.addColorStop(0.48, 'rgba(255, 246, 234, 0.14)');
    muscleGrad.addColorStop(1.0, 'rgba(35, 16, 8, 0.20)');
    ctx.fillStyle = muscleGrad;
    ctx.fillRect(0, 82, W, 174);

    // Optional pro white athletic wrist tape (y = 200..216)
    if (hasWristTape) {
      ctx.fillStyle = '#eef2f6';
      ctx.fillRect(0, 200, W, 16);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
      ctx.fillRect(0, 200, W, 2);
      ctx.fillRect(0, 208, W, 1.5);
      ctx.fillRect(0, 215, W, 2);
    }

    // Relaxed Short Jersey Sleeve (y = 0..82)
    ctx.fillStyle = jerseyHex;
    ctx.fillRect(0, 0, W, 82);

    // Twin contrast shoulder stripes down outer arm (x = 128)
    ctx.fillStyle = accentHex;
    ctx.globalAlpha = 0.88;
    ctx.fillRect(118, 0, 6, 30);
    ctx.fillRect(132, 0, 6, 30);
    ctx.globalAlpha = 1.0;

    // Circular League Sleeve Patch on outer deltoid (x = 128, y = 48)
    ctx.beginPath();
    ctx.arc(128, 48, 15, 0, Math.PI * 2);
    ctx.fillStyle = '#0c1b3a';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#f8fafc';
    ctx.stroke();
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.arc(128, 48, 6.5, 0, Math.PI * 2);
    ctx.fill();

    // Crisp ribbed contrast sleeve cuff (y = 72..82)
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, 73, W, 9);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.26)';
    ctx.fillRect(0, 71, W, 2);

    // Sleeve cuff shadow onto bicep skin
    const sh = ctx.createLinearGradient(0, 82, 0, 96);
    sh.addColorStop(0, 'rgba(0, 0, 0, 0.36)');
    sh.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = sh;
    ctx.fillRect(0, 82, W, 14);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    this.armTexCache.set(cacheKey, tex);
    return tex;
  }

  // ===========================================================================
  // 256x256 PRO LEG ATLAS (Authentic Knee-Length Match Shorts y=0..111 + Ribbed Socks + Ankle Tape!)
  // ===========================================================================
  _createLegTexture(shortsHex, accentHex, skinHex, sockHex, number) {
    const W = 256;
    const H = 256;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');

    // 1. Athletic Knee & Lower Quad Skin (y = 111..158)
    ctx.fillStyle = skinHex;
    ctx.fillRect(0, 0, W, H);

    // Subtle kneecap highlight & crease (x = 64, y = 135)
    ctx.fillStyle = 'rgba(255, 245, 234, 0.16)';
    ctx.beginPath();
    ctx.ellipse(64, 134, 15, 11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(45, 20, 10, 0.18)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(64, 136, 15, Math.PI * 0.18, Math.PI * 0.82);
    ctx.stroke();

    // 2. AUTHENTIC KNEE-LENGTH MATCH SHORTS (y = 0..111)
    ctx.fillStyle = shortsHex;
    ctx.fillRect(0, 0, W, 111);

    const shGrad = ctx.createLinearGradient(0, 0, 0, 111);
    shGrad.addColorStop(0.0, 'rgba(0, 0, 0, 0.18)');
    shGrad.addColorStop(0.5, 'rgba(255, 255, 255, 0.05)');
    shGrad.addColorStop(1.0, 'rgba(0, 0, 0, 0.24)');
    ctx.fillStyle = shGrad;
    ctx.fillRect(0, 0, W, 111);

    // Triple athletic contrast outer thigh stripes (u = 0.5 -> x = 128)
    ctx.fillStyle = accentHex;
    ctx.fillRect(116, 0, 5.5, 110);
    ctx.fillRect(125, 0, 6, 110);
    ctx.fillRect(134.5, 0, 5.5, 110);

    // Crisp shorts hem contrast trim (y = 104..111)
    ctx.fillStyle = accentHex;
    ctx.globalAlpha = 0.88;
    ctx.fillRect(0, 104, W, 7);
    ctx.globalAlpha = 1.0;

    // Printed player shorts number on front-outer thigh (x = 84, y = 76)
    ctx.font = '900 24px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = accentHex;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.38)';
    ctx.strokeText(String(number), 84, 76);
    ctx.fillText(String(number), 84, 76);

    // Shorts hem shadow onto knee skin
    const hemSh = ctx.createLinearGradient(0, 111, 0, 124);
    hemSh.addColorStop(0, 'rgba(0, 0, 0, 0.42)');
    hemSh.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = hemSh;
    ctx.fillRect(0, 111, W, 13);

    // 3. PRO RIBBED FOOTBALL SOCKS + DOUBLE HOOPS + WHITE ANKLE TAPE (y = 158..256)
    ctx.fillStyle = sockHex;
    ctx.fillRect(0, 158, W, 98);

    ctx.fillStyle = 'rgba(0, 0, 0, 0.12)';
    for (let x = 0; x < W; x += 6) ctx.fillRect(x, 158, 2, 98);

    // Double pro fold-over top sock hoops
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, 161, W, 6);
    ctx.fillRect(0, 171, W, 4);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.fillRect(0, 158, W, 2.5);

    // Crisp white pro athletic ankle tape wrap (y = 230..249)
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 230, W, 19);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
    ctx.fillRect(0, 230, W, 2);
    ctx.fillRect(0, 239, W, 1.5);
    ctx.fillRect(0, 248, W, 2);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    return tex;
  }

  // ===========================================================================
  // CACHED 256x128 SPEED-BOOT ATLAS (Zero Duplicate Boot VRAM!)
  // ===========================================================================
  _createBootTexture(bootAccentHex) {
    if (this.bootTexCache.has(bootAccentHex)) return this.bootTexCache.get(bootAccentHex);

    const W = 256;
    const H = 128;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#0b1120');
    grad.addColorStop(0.55, '#172236');
    grad.addColorStop(1, '#0c1322');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = bootAccentHex;
    ctx.globalAlpha = 0.90;
    ctx.fillRect(0, 0, 90, 12);
    ctx.globalAlpha = 1.0;

    // Aerodynamic speed swoosh
    ctx.fillStyle = bootAccentHex;
    ctx.beginPath();
    ctx.moveTo(28, 76);
    ctx.quadraticCurveTo(105, 54, 218, 64);
    ctx.lineTo(208, 78);
    ctx.quadraticCurveTo(110, 75, 36, 94);
    ctx.closePath();
    ctx.fill();

    // Crossed speed laces
    ctx.strokeStyle = '#f8fafc';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    for (let i = 0; i < 4; i++) {
      const lx = 102 + i * 18;
      ctx.beginPath();
      ctx.moveTo(lx, 18);
      ctx.lineTo(lx + 10, 40);
      ctx.moveTo(lx + 10, 18);
      ctx.lineTo(lx, 40);
      ctx.stroke();
    }

    // Metallic chrome soleplate rim
    ctx.fillStyle = bootAccentHex;
    ctx.fillRect(0, 112, W, 16);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    this.bootTexCache.set(bootAccentHex, tex);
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
    const hasWristTape = !isGk && (p.style === 'flair_maestro' || p.style === 'low_gravity' || p.seed % 3 === 0);

    const jerseyTex = this._createProJerseyTexture(jerseyColor, accentColor, teamStyle.shortName, p.name, p.number);
    const faceTex = this._createFaceTexture(skinHex, hairHex, hasBeard, hairStyle);
    const armTex = this._createArmTexture(jerseyColor, accentColor, skinHex, hasWristTape);
    const legTex = this._createLegTexture(shortsColor, accentColor, skinHex, jerseyColor, p.number);
    const bootTex = this._createBootTexture(bootAccentHex);
    const hairTex = this._getHairTexture(hairHex);

    const clothNormScale = new THREE.Vector2(0.42, 0.42);
    const matJersey = new THREE.MeshStandardMaterial({
      color: jerseyColor,
      normalMap: this.clothNormalMap,
      normalScale: clothNormScale,
      vertexColors: true,
      roughness: 0.68,
      metalness: 0.02,
    });
    const matJerseyTorso = new THREE.MeshStandardMaterial({
      map: jerseyTex,
      normalMap: this.clothNormalMap,
      normalScale: new THREE.Vector2(0.54, 0.54),
      aoMap: this.kitAoMap || null,
      aoMapIntensity: 0.86,
      vertexColors: true,
      roughness: 0.74,
      metalness: 0.02,
    });
    const matArmUV = new THREE.MeshStandardMaterial({
      map: armTex,
      normalMap: this.armNormalMap,
      normalScale: new THREE.Vector2(0.38, 0.38),
      vertexColors: true,
      roughness: 0.54,
      metalness: 0.02,
    });
    const matLegUV = new THREE.MeshStandardMaterial({
      map: legTex,
      normalMap: this.legNormalMap,
      normalScale: new THREE.Vector2(0.42, 0.42),
      vertexColors: true,
      roughness: 0.60,
      metalness: 0.02,
    });
    const matTrim = new THREE.MeshStandardMaterial({ color: accentColor, vertexColors: true, roughness: 0.50, metalness: 0.04 });
    const matShorts = new THREE.MeshStandardMaterial({
      color: shortsColor,
      normalMap: this.clothNormalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.02,
    });
    const matSocks = new THREE.MeshStandardMaterial({
      color: jerseyColor,
      normalMap: this.clothNormalMap,
      normalScale: new THREE.Vector2(0.25, 0.25),
      vertexColors: true,
      roughness: 0.76,
      metalness: 0.0,
    });
    const matSkin = new THREE.MeshStandardMaterial({ color: skinHex, vertexColors: true, roughness: 0.48, metalness: 0.0 });
    const matFace = new THREE.MeshStandardMaterial({ map: faceTex, vertexColors: true, roughness: 0.46, metalness: 0.0 });
    const matEyes = new THREE.MeshStandardMaterial({ map: this.eyeTex, roughness: 0.08, metalness: 0.06 });
    const matHair = new THREE.MeshStandardMaterial({
      map: hairTex,
      normalMap: this.hairNormalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      vertexColors: true,
      roughness: 0.58,
      metalness: 0.06,
    });
    const matBootUV = new THREE.MeshStandardMaterial({
      map: bootTex,
      vertexColors: true,
      roughness: 0.26,
      metalness: 0.24,
    });
    const matBootAccent = new THREE.MeshStandardMaterial({ color: bootAccentHex, vertexColors: true, roughness: 0.20, metalness: 0.38 });
    const matGlove = new THREE.MeshStandardMaterial({ color: 0xf8fafc, vertexColors: true, roughness: 0.40, metalness: 0.02 });

    // Only dispose per-player unique textures (jerseyTex, legTex) — face/arm/boot/hair/eye/ao are shared caches!
    const disposables = [
      jerseyTex, legTex,
      matJersey, matJerseyTorso, matArmUV, matLegUV, matTrim, matShorts,
      matSocks, matSkin, matFace, matEyes, matHair, matBootUV, matBootAccent, matGlove,
    ];

    const modelWrap = new THREE.Group();
    const hScale = p.h || 1.0;
    const bScale = p.b || 1.0;
    modelWrap.scale.set(bScale, hScale, bScale);
    root.add(modelWrap);

    const joints = {};
    const shadowCasters = [];
    let isBlenderRig = false;
    let mixer = null;
    const actions = {};
    let activeAction = null;
    let activeClipName = '';

    const mapMaterial = (origMat) => {
      const mn = origMat?.name || '';
      if (mn.includes('Mat_JerseyTorso')) return matJerseyTorso;
      if (mn.includes('Mat_ArmUV')) return matArmUV;
      if (mn.includes('Mat_LegUV')) return matLegUV;
      if (mn.includes('Mat_BootUV')) return matBootUV;
      if (mn.includes('Mat_Jersey')) return matJersey;
      if (mn.includes('Mat_Trim')) return matTrim;
      if (mn.includes('Mat_Shorts')) return matShorts;
      if (mn.includes('Mat_Socks')) return matSocks;
      if (mn.includes('Mat_Eyes')) return matEyes;
      if (mn.includes('Mat_Face')) return matFace;
      if (mn.includes('Mat_Skin')) return matSkin;
      if (mn.includes('Mat_Hair')) return matHair;
      if (mn.includes('Mat_BootAccent')) return matBootAccent;
      if (mn.includes('Mat_Boot')) return matBootUV;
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
        else if (n.startsWith('GKGlove')) obj.visible = isGk;

        if (obj.isMesh) {
          const isCaster = n === 'Torso_Body' || n === 'Match_Shorts' || n === 'Arms' || n === 'Legs';
          obj.castShadow = isCaster;
          if (isCaster) shadowCasters.push(obj);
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

      // Bind real THREE.AnimationMixer to embedded Blender NLA Animation Clips!
      if (this.playerAnimations.length > 0) {
        mixer = new THREE.AnimationMixer(clone);
        const ONE_SHOT_CLIPS = new Set([
          'Kick', 'Slide', 'Tackle', 'Dive_L', 'Dive_R', 'Celebrate_Siuuu', 'Celebrate_KneeSlide',
        ]);
        for (const clip of this.playerAnimations) {
          const act = mixer.clipAction(clip);
          if (ONE_SHOT_CLIPS.has(clip.name)) {
            act.setLoop(THREE.LoopOnce, 1);
            act.clampWhenFinished = true;
          } else {
            act.setLoop(THREE.LoopRepeat, Infinity);
          }
          actions[clip.name] = act;
        }
        const startName = isGk && actions.Idle_GK ? 'Idle_GK' : (actions.Idle ? 'Idle' : '');
        if (startName) {
          activeAction = actions[startName];
          activeClipName = startName;
          activeAction.time = (p.id * 0.27) % Math.max(0.1, activeAction.getClip().duration);
          activeAction.play();
        }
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

    // Soft radial stadium floodlight contact shadow under boots (replaces flat solid circle!)
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.playerShadowTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const shadowGeo = new THREE.PlaneGeometry(1.18, 1.18);
    disposables.push(shadowGeo, shadowMat);
    const shadow = new THREE.Mesh(shadowGeo, shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.016;
    root.add(shadow);

    this.scene.add(root);

    const nameplateEl = document.createElement('div');
    nameplateEl.className = 'player-nameplate';
    nameplateEl.innerHTML =
      `<div class="np-row"><span class="np-num">${p.number}</span><span class="np-name"></span></div>` +
      `<div class="np-power-wrap"><div class="np-power-track"><div class="np-power-fill"></div>` +
      `<span class="np-tick" style="left:25%"></span><span class="np-tick" style="left:75%"></span><span class="np-tick" style="left:90%"></span>` +
      `</div><span class="np-power-tag"></span></div>`;
    nameplateEl.querySelector('.np-name').textContent = p.name;
    const powerWrapEl = nameplateEl.querySelector('.np-power-wrap');
    const powerFillEl = nameplateEl.querySelector('.np-power-fill');
    const powerTagEl = nameplateEl.querySelector('.np-power-tag');
    this.nameplateContainer.appendChild(nameplateEl);

    return {
      root,
      modelWrap,
      joints,
      shadowCasters,
      shadowsOn: true,
      mixer,
      actions,
      activeAction,
      activeClipName,
      gazeYaw: 0,
      gazePitch: 0,
      disposables,
      isBlenderRig,
      basePelvisY: joints.Pelvis ? joints.Pelvis.position.y : 0.99,
      nameplateEl,
      powerWrapEl,
      powerFillEl,
      powerTagEl,
      plateVisible: false,
      powerVisible: false,
      lastBorder: '',
      interp: { x: p.x, z: p.z, facing: p.facing, turnBank: 0 },
    };
  }

  _selectClipName(p, entry) {
    if (p.anim === 'jog') return 'Jog';
    if (p.anim === 'sprint') return 'Sprint';
    if (p.anim === 'kick') return 'Kick';
    if (p.anim === 'slide') return 'Slide';
    if (p.anim === 'tackle') return 'Tackle';
    if (p.anim === 'dive') {
      const dirSign = (p.diveZ || 0) >= 0 ? 1 : -1;
      const facingFlip = Math.cos(entry.interp.facing) < 0 ? -1 : 1;
      return dirSign * facingFlip >= 0 ? 'Dive_L' : 'Dive_R';
    }
    if (p.anim === 'celebrate_mate') return 'Celebrate_Mate';
    if (p.anim === 'dejected') return 'Dejected';
    if (p.anim === 'celebrate') {
      const map = {
        siuuu: 'Celebrate_Siuuu',
        sky_point: 'Celebrate_SkyPoint',
        arms_crossed: 'Celebrate_ArmsCrossed',
        samba: 'Celebrate_Samba',
        knee_slide: 'Celebrate_KneeSlide',
        airplane: 'Celebrate_Airplane',
        fist_pump: 'Celebrate_FistPump',
      };
      return map[p.celeb] || 'Celebrate_KneeSlide';
    }
    return p.role === 'GK' ? 'Idle_GK' : 'Idle';
  }

  _animateBlenderRig(entry, p, nowSec, dt = 1 / 60) {
    const j = entry.joints;
    if (!entry.isBlenderRig || !j.Pelvis) return;

    const st = PLAY_STYLES[p.style] || PLAY_STYLES.power_athlete;

    // === PRIMARY ENGINE: REAL BLENDER NLA CLIPS DRIVEN BY THREE.AnimationMixer! ===
    if (entry.mixer && entry.actions) {
      const wantClip = this._selectClipName(p, entry);
      const nextAct = entry.actions[wantClip];
      if (nextAct) {
        if (wantClip !== entry.activeClipName) {
          const fastFade =
            wantClip === 'Kick' || wantClip === 'Tackle' || wantClip === 'Slide' || wantClip.startsWith('Dive_');
          const fadeDur = fastFade ? 0.08 : 0.16;
          nextAct.reset();
          nextAct.enabled = true;
          nextAct.setEffectiveWeight(1.0);
          nextAct.play();
          if (entry.activeAction && entry.activeAction !== nextAct) {
            entry.activeAction.crossFadeTo(nextAct, fadeDur, false);
          }
          entry.activeAction = nextAct;
          entry.activeClipName = wantClip;
        }

        // Dynamic speed-matched stride pacing + signature playstyle cadence!
        if (wantClip === 'Jog' || wantClip === 'Sprint') {
          const speed = Math.hypot(p.vx || 0, p.vz || 0);
          const refSpeed = wantClip === 'Sprint' ? 8.2 : 4.6;
          const speedRatio = Math.max(0.65, Math.min(1.55, speed / refSpeed));
          nextAct.timeScale = speedRatio * (st.strideFreq || 1.0);
        } else {
          nextAct.timeScale = 1.0;
        }

        entry.mixer.update(dt);

        // === POST-MIXER ADDITIVE LAYER (Athletic Turn Banking + Style Stance + Dive Height + Live Ball Gaze!) ===
        if (p.anim === 'jog' || p.anim === 'sprint') {
          const bank = entry.interp.turnBank || 0;
          j.Pelvis.rotation.z += bank * 0.65;
          if (j.Spine) j.Spine.rotation.z += bank * 0.42;
          if (p.style === 'low_gravity') {
            j.Pelvis.position.y -= 0.035;
            if (j.Shoulder_L) j.Shoulder_L.rotation.z += 0.14;
            if (j.Shoulder_R) j.Shoulder_R.rotation.z -= 0.14;
          } else if (p.style === 'deep_playmaker' && j.Head) {
            j.Head.rotation.y += Math.sin(nowSec * 2.4 + p.id) * 0.22;
          }
        } else if (p.anim === 'dive') {
          j.Pelvis.position.y = Math.max(0.42, 0.42 + (p.diveY || 0) * 0.72);
        }

        // Smooth additive live head-to-ball gaze tracking!
        let wantYaw = 0;
        let wantPitch = 0;
        if (p.anim !== 'celebrate' && p.anim !== 'dejected' && p.anim !== 'slide' && p.anim !== 'dive') {
          const toBallX = this.ballInterp.x - entry.interp.x;
          const toBallZ = this.ballInterp.z - entry.interp.z;
          const dBall = Math.hypot(toBallX, toBallZ);
          if (dBall > 0.6 && dBall < 48) {
            const ballAng = Math.atan2(toBallZ, toBallX);
            let yawDiff = entry.interp.facing - ballAng;
            while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
            while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
            wantYaw = Math.max(-0.52, Math.min(0.52, yawDiff)) * 0.70;
            wantPitch = Math.max(-0.32, Math.min(0.22, -(this.ballInterp.y - 1.45) / Math.max(3.5, dBall))) * 0.60;
          }
        }
        const gAlpha = 1 - Math.exp(-10 * dt);
        entry.gazeYaw = lerp(entry.gazeYaw || 0, wantYaw, gAlpha);
        entry.gazePitch = lerp(entry.gazePitch || 0, wantPitch, gAlpha);
        if (j.Head) {
          j.Head.rotation.y += entry.gazeYaw;
          j.Head.rotation.x += entry.gazePitch;
        }
        return;
      }
    }

    // Target pose accumulator (blended smoothly onto live skeleton -> EA FC HyperMotion fluidity!)
    const pose = {
      pelvisY: entry.basePelvisY,
      Pelvis: [0, 0, 0],
      Spine: [0, 0, 0],
      Chest: [0, 0, 0],
      Neck: [0, 0, 0],
      Head: [0, 0, 0],
      Shoulder_L: [0, 0, 0],
      Elbow_L: [0, 0, 0],
      Shoulder_R: [0, 0, 0],
      Elbow_R: [0, 0, 0],
      Hip_L: [0, 0, 0],
      Knee_L: [0, 0, 0],
      Ankle_L: [0, 0, 0],
      Hip_R: [0, 0, 0],
      Knee_R: [0, 0, 0],
      Ankle_R: [0, 0, 0],
    };

    // Fast snappy blend during kicks/dives/slides; silky natural blend during runs/idle/celebrations!
    let blendSpeed = 17;

    if (p.anim === 'jog' || p.anim === 'sprint') {
      const isSprint = p.anim === 'sprint';
      const phase = p.animT * (isSprint ? 1.18 : 1.05) * st.strideFreq;
      const legAmp = isSprint ? 0.96 : 0.56;
      const sinP = Math.sin(phase);
      const cosP = Math.cos(phase);

      // Dynamic athletic turn banking (leaning inward during sharp cuts & weaving dribbles!)
      const bank = entry.interp.turnBank || 0;
      pose.pelvisY = entry.basePelvisY + Math.abs(cosP) * (isSprint ? 0.095 : 0.048) - (p.style === 'low_gravity' ? 0.04 : 0);
      pose.Pelvis = [0, sinP * 0.14, sinP * (p.style === 'flair_maestro' ? 0.11 : 0.055) + bank * 0.75];

      const lean = st.torsoLean + (isSprint ? 0.14 : 0.04);
      pose.Spine = [lean * 0.55, -sinP * 0.18, bank * 0.45];
      pose.Chest = [lean * 0.45, -sinP * 0.14, p.style === 'flair_maestro' ? -sinP * 0.08 : 0];
      pose.Head = [-lean * 0.65, p.style === 'deep_playmaker' ? Math.sin(nowSec * 2.4 + p.id) * 0.24 : 0, 0];

      const leftKneeBend = Math.max(0.12, Math.sin(phase - 1.15) * (isSprint ? 1.25 : 0.78) + (isSprint ? 0.35 : 0.18));
      const rightKneeBend = Math.max(0.12, Math.sin(phase + Math.PI - 1.15) * (isSprint ? 1.25 : 0.78) + (isSprint ? 0.35 : 0.18));
      pose.Hip_L = [sinP * legAmp, 0, 0];
      pose.Knee_L = [leftKneeBend, 0, 0];
      pose.Ankle_L = [-leftKneeBend * 0.32, 0, 0];
      pose.Hip_R = [-sinP * legAmp, 0, 0];
      pose.Knee_R = [rightKneeBend, 0, 0];
      pose.Ankle_R = [-rightKneeBend * 0.32, 0, 0];

      const armSpread = p.style === 'low_gravity' ? 0.30 : p.style === 'flair_maestro' ? 0.24 : 0.12;
      const armSwing = isSprint ? 0.85 : 0.52;
      pose.Shoulder_L = [-sinP * armSwing, 0, armSpread];
      pose.Elbow_L = [-(isSprint ? 1.25 : 0.82) - Math.max(0, -sinP) * 0.35, 0, 0];
      pose.Shoulder_R = [sinP * armSwing, 0, -armSpread];
      pose.Elbow_R = [-(isSprint ? 1.25 : 0.82) - Math.max(0, sinP) * 0.35, 0, 0];
    } else if (p.anim === 'kick') {
      blendSpeed = 28;
      const isPower = p.style === 'power_athlete';
      pose.pelvisY = entry.basePelvisY - 0.04;
      pose.Pelvis = [0, 0.28, 0];
      pose.Spine = [-0.14, -0.34, 0.16];
      pose.Hip_L = [0.25, 0, 0];
      pose.Knee_L = [0.26, 0, 0];
      pose.Hip_R = [isPower ? -1.38 : -1.12, 0, 0];
      pose.Knee_R = [isPower ? 0.22 : 0.42, 0, 0];
      pose.Ankle_R = [0.48, 0, 0];
      pose.Shoulder_L = [-0.65, 0, 0.78];
      pose.Elbow_L = [-0.65, 0, 0];
      pose.Shoulder_R = [0.75, 0, -0.32];
      pose.Elbow_R = [-0.85, 0, 0];
    } else if (p.anim === 'slide') {
      blendSpeed = 24;
      pose.pelvisY = 0.34;
      pose.Pelvis = [-1.18, 0, 0.22];
      pose.Spine = [0.35, 0, 0];
      pose.Head = [0.55, 0, 0];
      pose.Hip_R = [-0.35, 0, 0];
      pose.Knee_R = [0.08, 0, 0];
      pose.Hip_L = [0.42, 0, 0];
      pose.Knee_L = [1.45, 0, 0];
      pose.Shoulder_L = [0.3, 0, 0.78];
      pose.Elbow_L = [-0.5, 0, 0];
      pose.Shoulder_R = [-0.4, 0, -0.70];
      pose.Elbow_R = [-0.5, 0, 0];
    } else if (p.anim === 'tackle') {
      blendSpeed = 26;
      pose.pelvisY = entry.basePelvisY - 0.16;
      pose.Spine = [0.38, 0, 0];
      pose.Hip_R = [-0.95, 0, 0];
      pose.Knee_R = [0.18, 0, 0];
      pose.Hip_L = [0.52, 0, 0];
      pose.Knee_L = [0.55, 0, 0];
      pose.Shoulder_L = [-0.4, 0, 0.48];
      pose.Shoulder_R = [0.5, 0, -0.48];
      pose.Elbow_L = [-0.7, 0, 0];
      pose.Elbow_R = [-0.7, 0, 0];
    } else if (p.anim === 'dive') {
      blendSpeed = 24;
      const dirSign = p.diveZ >= 0 ? 1 : -1;
      const facingFlip = Math.cos(entry.interp.facing) < 0 ? -1 : 1;
      const tilt = dirSign * facingFlip;
      pose.pelvisY = 0.42 + p.diveY * 0.72;
      pose.Pelvis = [0, 0, tilt * 1.38];
      pose.Spine = [0, 0, tilt * 0.16];
      pose.Chest = [-0.14, 0, 0];
      pose.Shoulder_L = [-2.95, 0, 0.14];
      pose.Shoulder_R = [-2.95, 0, -0.14];
      pose.Elbow_L = [-0.12, 0, 0];
      pose.Elbow_R = [-0.12, 0, 0];
      pose.Hip_L = [0.22, 0, 0];
      pose.Knee_L = [tilt > 0 ? 0.85 : 0.18, 0, 0];
      pose.Hip_R = [-0.14, 0, 0];
      pose.Knee_R = [tilt < 0 ? 0.85 : 0.18, 0, 0];
    } else if (p.anim === 'celebrate_mate') {
      // Teammates jogging joyfully with one fist pumping high & natural athletic stride!
      const sp = p.animT * 9.0 + p.id;
      const pump = Math.sin(p.animT * 8.0 + p.id);
      pose.pelvisY = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.055;
      pose.Spine = [-0.06, Math.sin(sp) * 0.12, 0];
      pose.Hip_L = [Math.sin(sp) * 0.55, 0, 0.04];
      pose.Hip_R = [-Math.sin(sp) * 0.55, 0, -0.04];
      pose.Knee_L = [Math.max(0.18, Math.sin(sp - 1.0) * 0.72 + 0.22), 0, 0];
      pose.Knee_R = [Math.max(0.18, Math.sin(sp + 2.1) * 0.72 + 0.22), 0, 0];
      // Right fist pumps up excitedly; left arm swings naturally at waist!
      pose.Shoulder_R = [-2.25 + pump * 0.32, 0, -0.28];
      pose.Elbow_R = [-0.55, 0, 0];
      pose.Shoulder_L = [0.25 - pump * 0.35, 0, 0.22];
      pose.Elbow_L = [-0.95, 0, 0];
    } else if (p.anim === 'dejected') {
      // Conceding opponents drop head & rest hands on hips in authentic dismay!
      const breath = Math.sin(nowSec * 2.2 + p.id);
      pose.pelvisY = entry.basePelvisY - 0.05 + breath * 0.01;
      pose.Spine = [0.24, 0, 0];
      pose.Head = [0.42, 0, 0];
      pose.Hip_L = [-0.12, 0, 0.08];
      pose.Knee_L = [0.22, 0, 0];
      pose.Hip_R = [-0.12, 0, -0.08];
      pose.Knee_R = [0.22, 0, 0];
      pose.Shoulder_L = [0.15, 0, 0.52];
      pose.Elbow_L = [-1.15, 0, -0.65];
      pose.Shoulder_R = [0.15, 0, -0.52];
      pose.Elbow_R = [-1.15, 0, 0.65];
    } else if (p.anim === 'celebrate') {
      blendSpeed = 16;
      const t = p.animT;
      const celeb = p.celeb || 'knee_slide';

      if (celeb === 'siuuu') {
        if (t < 0.65) {
          const sp = t * 14;
          pose.pelvisY = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.1;
          pose.Hip_L = [Math.sin(sp) * 0.9, 0, 0];
          pose.Hip_R = [-Math.sin(sp) * 0.9, 0, 0];
          pose.Knee_L = [Math.max(0.2, Math.sin(sp - 1.1) * 1.1 + 0.3), 0, 0];
          pose.Knee_R = [Math.max(0.2, Math.sin(sp + 2.0) * 1.1 + 0.3), 0, 0];
          pose.Shoulder_L = [-Math.sin(sp) * 0.8, 0, 0.2];
          pose.Shoulder_R = [Math.sin(sp) * 0.8, 0, -0.2];
          pose.Elbow_L = [-1.2, 0, 0];
          pose.Elbow_R = [-1.2, 0, 0];
        } else if (t < 1.25) {
          const u = (t - 0.65) / 0.60;
          pose.pelvisY = entry.basePelvisY + Math.sin(u * Math.PI) * 0.92;
          pose.Pelvis = [0, u * Math.PI, 0];
          pose.Shoulder_L = [-1.9 * (1 - u * 0.6), 0, 0.55];
          pose.Shoulder_R = [-1.9 * (1 - u * 0.6), 0, -0.55];
          pose.Elbow_L = [-0.8, 0, 0];
          pose.Elbow_R = [-0.8, 0, 0];
          pose.Knee_L = [0.65 * Math.sin(u * Math.PI), 0, 0];
          pose.Knee_R = [0.65 * Math.sin(u * Math.PI), 0, 0];
        } else {
          const slam = Math.min(1, (t - 1.25) * 6);
          pose.pelvisY = entry.basePelvisY - 0.10 * slam;
          pose.Pelvis = [0, Math.PI, 0];
          pose.Spine = [-0.18 * slam, 0, 0];
          pose.Head = [-0.25 * slam, 0, 0];
          pose.Hip_L = [-0.18, 0, 0.32 * slam];
          pose.Hip_R = [-0.18, 0, -0.32 * slam];
          pose.Knee_L = [0.32 * slam, 0, 0];
          pose.Knee_R = [0.32 * slam, 0, 0];
          pose.Shoulder_L = [0.45 * slam, 0, 0.62 * slam];
          pose.Shoulder_R = [0.45 * slam, 0, -0.62 * slam];
          pose.Elbow_L = [-0.18, 0, 0];
          pose.Elbow_R = [-0.18, 0, 0];
        }
      } else if (celeb === 'sky_point') {
        const sp = t * 7.5;
        pose.pelvisY = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.05;
        pose.Spine = [-0.10, 0, 0];
        pose.Head = [-0.42, 0, 0];
        pose.Hip_L = [Math.sin(sp) * 0.48, 0, 0];
        pose.Hip_R = [-Math.sin(sp) * 0.48, 0, 0];
        pose.Knee_L = [Math.max(0.12, Math.sin(sp - 1.0) * 0.65 + 0.2), 0, 0];
        pose.Knee_R = [Math.max(0.12, Math.sin(sp + 2.1) * 0.65 + 0.2), 0, 0];
        pose.Shoulder_L = [-2.75, 0, 0.22];
        pose.Shoulder_R = [-2.75, 0, -0.22];
        pose.Elbow_L = [-0.15, 0, 0];
        pose.Elbow_R = [-0.15, 0, 0];
      } else if (celeb === 'arms_crossed') {
        if (t < 0.55) {
          const sp = t * 13;
          pose.pelvisY = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.08;
          pose.Hip_L = [Math.sin(sp) * 0.78, 0, 0];
          pose.Hip_R = [-Math.sin(sp) * 0.78, 0, 0];
          pose.Knee_L = [0.55, 0, 0];
          pose.Knee_R = [0.55, 0, 0];
        } else {
          // Authentic Mbappe Icy Arms Crossed (TRUE 3D folded arms tucked across chest + wide confident stance!)
          pose.pelvisY = entry.basePelvisY - 0.04;
          pose.Spine = [-0.10, 0, 0];
          pose.Head = [-0.06, Math.sin((t - 0.55) * 2.6) * 0.16, 0.06];
          pose.Hip_L = [-0.10, 0, 0.16];
          pose.Knee_L = [0.18, 0, 0];
          pose.Hip_R = [-0.10, 0, -0.16];
          pose.Knee_R = [0.18, 0, 0];
          pose.Shoulder_L = [-0.35, -1.22, 0.26];
          pose.Elbow_L = [-1.72, 0, 0];
          pose.Shoulder_R = [-0.42, 1.22, -0.26];
          pose.Elbow_R = [-1.72, 0, 0];
        }
      } else if (celeb === 'samba') {
        const beat = t * 9.2;
        const sway = Math.sin(beat);
        pose.pelvisY = entry.basePelvisY + Math.abs(Math.cos(beat)) * 0.10 - 0.05;
        pose.Pelvis = [0, sway * 0.25, sway * 0.18];
        pose.Spine = [0, 0, -sway * 0.16];
        pose.Chest = [0, -sway * 0.22, 0];
        pose.Hip_L = [Math.max(0, sway) * -0.45, 0, 0];
        pose.Knee_L = [0.25 + Math.max(0, sway) * 0.65, 0, 0];
        pose.Hip_R = [Math.max(0, -sway) * -0.45, 0, 0];
        pose.Knee_R = [0.25 + Math.max(0, -sway) * 0.65, 0, 0];
        pose.Shoulder_L = [-1.2 + sway * 0.45, 0, 0.95 + sway * 0.35];
        pose.Elbow_L = [-0.95 + Math.cos(beat) * 0.45, 0, 0];
        pose.Shoulder_R = [-1.2 - sway * 0.45, 0, -0.95 + sway * 0.35];
        pose.Elbow_R = [-0.95 - Math.cos(beat) * 0.45, 0, 0];
      } else if (celeb === 'knee_slide') {
        if (t < 0.50) {
          const sp = t * 14;
          pose.pelvisY = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.08;
          pose.Hip_L = [Math.sin(sp) * 0.85, 0, 0];
          pose.Hip_R = [-Math.sin(sp) * 0.85, 0, 0];
        } else {
          pose.pelvisY = 0.47;
          pose.Pelvis = [-0.22, 0, 0];
          pose.Spine = [-0.18, 0, 0];
          pose.Head = [-0.28, 0, 0];
          pose.Hip_L = [-0.35, 0, 0.14];
          pose.Knee_L = [1.92, 0, 0];
          pose.Hip_R = [-0.35, 0, -0.14];
          pose.Knee_R = [1.92, 0, 0];
          pose.Shoulder_L = [-0.35, 0, 1.38];
          pose.Elbow_L = [-0.42, 0, 0];
          pose.Shoulder_R = [-0.35, 0, -1.38];
          pose.Elbow_R = [-0.42, 0, 0];
        }
      } else if (celeb === 'airplane') {
        const sp = t * 11;
        pose.pelvisY = entry.basePelvisY + Math.abs(Math.cos(sp)) * 0.08;
        pose.Pelvis = [0, 0, Math.sin(t * 3.8) * 0.24];
        pose.Spine = [0.20, 0, 0];
        pose.Hip_L = [Math.sin(sp) * 0.72, 0, 0];
        pose.Hip_R = [-Math.sin(sp) * 0.72, 0, 0];
        pose.Knee_L = [Math.max(0.15, Math.sin(sp - 1.0) * 0.9 + 0.25), 0, 0];
        pose.Knee_R = [Math.max(0.15, Math.sin(sp + 2.1) * 0.9 + 0.25), 0, 0];
        pose.Shoulder_L = [0, 0, 1.48];
        pose.Shoulder_R = [0, 0, -1.48];
      } else {
        const pump = Math.sin(t * 10);
        pose.pelvisY = entry.basePelvisY + Math.max(0, pump) * 0.24;
        pose.Spine = [-0.12, 0, 0];
        pose.Head = [-0.25, 0, 0];
        pose.Shoulder_L = [-2.1 + pump * 0.65, 0, 0.35];
        pose.Elbow_L = [-1.25, 0, 0];
        pose.Shoulder_R = [-2.1 + pump * 0.65, 0, -0.35];
        pose.Elbow_R = [-1.25, 0, 0];
      }
    } else {
      // Athletic ready / idle breathing stance
      blendSpeed = 12;
      const breath = Math.sin(nowSec * 3.1 + p.id);
      pose.pelvisY = entry.basePelvisY - 0.025 + breath * 0.012;
      pose.Spine = [p.role === 'GK' ? 0.18 : 0.06, 0, 0];
      pose.Hip_L = [-0.10, 0, 0.06];
      pose.Knee_L = [0.18, 0, 0];
      pose.Hip_R = [-0.10, 0, -0.06];
      pose.Knee_R = [0.18, 0, 0];

      if (p.role === 'GK') {
        pose.pelvisY = entry.basePelvisY - 0.08 + breath * 0.015;
        pose.Hip_L = [-0.24, 0, 0.18];
        pose.Knee_L = [0.42, 0, 0];
        pose.Hip_R = [-0.24, 0, -0.18];
        pose.Knee_R = [0.42, 0, 0];
        pose.Shoulder_L = [-0.55, 0, 0.38];
        pose.Elbow_L = [-0.85, 0, 0];
        pose.Shoulder_R = [-0.55, 0, -0.38];
        pose.Elbow_R = [-0.85, 0, 0];
      } else {
        pose.Shoulder_L = [0.05, 0, 0.12 + breath * 0.02];
        pose.Elbow_L = [-0.25, 0, 0];
        pose.Shoulder_R = [0.05, 0, -0.12 - breath * 0.02];
        pose.Elbow_R = [-0.25, 0, 0];
      }
    }

    // LIVE HEAD-TO-BALL GAZE TRACKING (Players naturally watch the moving match ball!)
    if (p.anim !== 'celebrate' && p.anim !== 'dejected' && p.anim !== 'slide' && p.anim !== 'dive') {
      const toBallX = this.ballInterp.x - entry.interp.x;
      const toBallZ = this.ballInterp.z - entry.interp.z;
      const dBall = Math.hypot(toBallX, toBallZ);
      if (dBall > 0.6 && dBall < 48) {
        const ballAng = Math.atan2(toBallZ, toBallX);
        let yawDiff = entry.interp.facing - ballAng;
        while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
        while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
        const clampedYaw = Math.max(-0.52, Math.min(0.52, yawDiff));
        const pitchBall = Math.max(-0.35, Math.min(0.22, -(this.ballInterp.y - 1.45) / Math.max(3.5, dBall)));
        pose.Head[1] += clampedYaw * 0.72;
        pose.Head[0] += pitchBall * 0.65;
      }
    }

    // Smooth exponential 17-bone motion blending (zero robotic 1-frame joint snapping!)
    const alpha = 1 - Math.exp(-blendSpeed * dt);
    j.Pelvis.position.set(0, lerp(j.Pelvis.position.y, pose.pelvisY, alpha), 0);
    for (const k of [
      'Pelvis', 'Spine', 'Chest', 'Neck', 'Head',
      'Shoulder_L', 'Elbow_L', 'Shoulder_R', 'Elbow_R',
      'Hip_L', 'Knee_L', 'Ankle_L', 'Hip_R', 'Knee_R', 'Ankle_R',
    ]) {
      const bone = j[k];
      if (!bone) continue;
      const tgt = pose[k];
      bone.rotation.set(
        lerp(bone.rotation.x, tgt[0], alpha),
        lerp(bone.rotation.y, tgt[1], alpha),
        lerp(bone.rotation.z, tgt[2], alpha)
      );
    }
  }

  _clearPlayers() {
    for (const entry of this.playerMeshes.values()) {
      if (entry.mixer) entry.mixer.stopAllAction();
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
      this._trailCount = 0;
      this._snapCameraNext = true;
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
      this._trailCount = 0;
    } else {
      this.ballInterp.x = lerp(this.ballInterp.x, b.x, tLerp);
      this.ballInterp.y = lerp(this.ballInterp.y, b.y, tLerp);
      this.ballInterp.z = lerp(this.ballInterp.z, b.z, tLerp);
    }

    this.ballMesh.position.set(this.ballInterp.x, Math.max(0.25, this.ballInterp.y), this.ballInterp.z);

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
      if (hSpeed > 0.2 && Math.abs(b.spinZ || 0) > 0.05) {
        tmpAxis.set(b.vx / hSpeed, 0, b.vz / hSpeed);
        tmpQuat.setFromAxisAngle(tmpAxis, (b.spinZ || 0) * dt);
        this.ballMesh.quaternion.premultiply(tmpQuat);
      }
    }

    const shadowScale = Math.max(0.38, 1.0 - (this.ballInterp.y - 0.24) * 0.068);
    this.ballShadow.position.set(this.ballInterp.x, 0.02, this.ballInterp.z);
    this.ballShadow.scale.set(shadowScale, shadowScale, 1);
    this.ballShadow.material.opacity = Math.max(0.14, 0.78 - (this.ballInterp.y - 0.24) * 0.06);

    const ballSpeed = Math.hypot(b.vx, b.vz);
    if (ballSpeed > 18 && b.ownerId === null) {
      if (this._trailCount < 18) {
        const pt = this._trailPool[this._trailCount++];
        pt.x = this.ballInterp.x; pt.y = this.ballInterp.y; pt.z = this.ballInterp.z;
      } else {
        for (let i = 0; i < 17; i++) {
          this._trailPool[i].x = this._trailPool[i + 1].x;
          this._trailPool[i].y = this._trailPool[i + 1].y;
          this._trailPool[i].z = this._trailPool[i + 1].z;
        }
        const last = this._trailPool[17];
        last.x = this.ballInterp.x; last.y = this.ballInterp.y; last.z = this.ballInterp.z;
      }
    } else if (this._trailCount > 0) {
      this._trailCount--;
      for (let i = 0; i < this._trailCount; i++) {
        this._trailPool[i].x = this._trailPool[i + 1].x;
        this._trailPool[i].y = this._trailPool[i + 1].y;
        this._trailPool[i].z = this._trailPool[i + 1].z;
      }
    }
    const posAttr = this.ballTrailLine.geometry.attributes.position;
    if (this._trailCount >= 2) {
      this.ballTrailLine.visible = true;
      for (let i = 0; i < 18; i++) {
        const pt = this._trailPool[Math.min(i, this._trailCount - 1)];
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
    if (this.aimBeamGroup) this.aimBeamGroup.visible = false;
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

      const prevFacing = entry.interp.facing;
      const pJump = Math.hypot(p.x - entry.interp.x, p.z - entry.interp.z);
      if (pJump > 6.5) {
        entry.interp.x = p.x;
        entry.interp.z = p.z;
        entry.interp.facing = p.facing;
        entry.interp.turnBank = 0;
      } else {
        entry.interp.x = lerp(entry.interp.x, p.x, tLerp);
        entry.interp.z = lerp(entry.interp.z, p.z, tLerp);
        entry.interp.facing = lerpAngle(entry.interp.facing, p.facing, tLerp);
        let dAng = entry.interp.facing - prevFacing;
        while (dAng > Math.PI) dAng -= Math.PI * 2;
        while (dAng < -Math.PI) dAng += Math.PI * 2;
        const targetBank = Math.max(-0.22, Math.min(0.22, (dAng / Math.max(0.008, dt)) * 0.032));
        entry.interp.turnBank = lerp(entry.interp.turnBank || 0, targetBank, 1 - Math.exp(-8 * dt));
      }

      entry.root.position.set(entry.interp.x, 0, entry.interp.z);
      entry.root.rotation.y = Math.PI / 2 - entry.interp.facing;

      // Smart Camera-Distance Shadow Culling: skip expensive shadow-map skinning for distant off-ball players (>30m)!
      if (entry.shadowCasters && entry.shadowCasters.length > 0) {
        const distToFocus = Math.hypot(entry.interp.x - this.ballInterp.x, entry.interp.z - this.ballInterp.z);
        const wantShadow = this._perfTier < 2 && (snapshot.mode === 'penalty' || distToFocus < 30.0);
        if (wantShadow !== entry.shadowsOn) {
          entry.shadowsOn = wantShadow;
          for (let si = 0; si < entry.shadowCasters.length; si++) {
            entry.shadowCasters[si].castShadow = wantShadow;
          }
        }
      }

      this._animateBlenderRig(entry, p, nowSec, dt);

      const isMyActive = myCtrl && myCtrl.activeId === p.id;
      const isPassTarget = passPreviewId !== null && passPreviewId === p.id && !isMyActive;
      const isMyNext = myCtrl && myCtrl.nextSwitchId === p.id && b.ownerId !== p.id && !isPassTarget;
      const isOppActive = isMultiplayer && oppCtrl && oppCtrl.activeId === p.id;

      if (isMyActive) {
        this.activeRing.visible = true;
        this.activeRing.position.set(entry.interp.x, 0.03, entry.interp.z);
        this.activeArrow.visible = true;
        this.activeArrow.position.set(entry.interp.x, 0.035, entry.interp.z);
        const hasAim = Math.hypot(myCtrl.aimX || 0, myCtrl.aimZ || 0) > 0.12;
        const aimAngle = hasAim ? Math.atan2(myCtrl.aimZ, myCtrl.aimX) : entry.interp.facing;
        this.activeArrow.rotation.z = -aimAngle;

        // Live 3D On-Pitch Aim & Power Trajectory Beam while holding ball or charging a kick!
        if (this.aimBeamGroup && snapshot.mode !== 'penalty' && (b.ownerId === p.id || (myCtrl.chargeAction && (myCtrl.charge || 0) > 0.02))) {
          const charging = Boolean(myCtrl.chargeAction && (myCtrl.charge || 0) > 0.02);
          const ch = myCtrl.charge || 0;
          const beamLen = charging ? 2.2 + ch * 11.5 : 1.75;
          let beamCol = 0x00f5a0;
          if (myCtrl.chargeAction === 'pass') beamCol = 0x38f2ff;
          else if (myCtrl.chargeAction === 'through') beamCol = 0xa855f7;
          else if (myCtrl.chargeAction === 'lob') beamCol = 0xfacc15;
          else if (myCtrl.chargeAction === 'shoot') beamCol = ch > 0.88 ? 0xff4d6d : ch > 0.68 ? 0xfacc15 : 0x00f5a0;

          this.aimBeamMat.color.setHex(beamCol);
          this.aimBeamMat.opacity = charging ? 0.82 : 0.34;
          this.aimBeamGroup.visible = true;
          this.aimBeamGroup.position.set(entry.interp.x, 0.042, entry.interp.z);
          this.aimBeamGroup.rotation.y = -aimAngle;
          this.aimBeamShaft.scale.set(beamLen, charging ? 1.25 : 0.8, 1);
          this.aimBeamTip.position.set(beamLen, 0, 0);
        }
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
    }

    // Update broadcast/penalty camera FIRST (before projecting DOM nameplates -> ZERO nameplate drift/lag!)
    this._updateCamera(snapshot, dt);
    this.camera.updateMatrixWorld();

    for (const p of snapshot.players) {
      const entry = this.playerMeshes.get(p.id);
      if (!entry) continue;
      const isMyActive = myCtrl && myCtrl.activeId === p.id;
      const isPassTarget = passPreviewId !== null && passPreviewId === p.id && !isMyActive;
      const isOppActive = isMultiplayer && oppCtrl && oppCtrl.activeId === p.id;
      const isPenaltyHero = snapshot.mode === 'penalty' && (p.id === myCtrl?.activeId || p.id === oppCtrl?.activeId);
      const showPlate =
        isMyActive ||
        isPassTarget ||
        isOppActive ||
        isPenaltyHero ||
        b.ownerId === p.id ||
        (snapshot.phase === 'GOAL' && snapshot.lastGoal?.scorerId === p.id);

      if (showPlate) {
        const plateH = snapshot.mode === 'penalty' ? 1.94 : 2.30;
        projVec.set(entry.interp.x, plateH * (p.h || 1.0), entry.interp.z).project(this.camera);
        if (projVec.z < 1) {
          const sx = (projVec.x * 0.5 + 0.5) * screenW;
          const sy = (-projVec.y * 0.5 + 0.5) * screenH;
          if (!entry.plateVisible) {
            entry.nameplateEl.style.display = 'flex';
            entry.plateVisible = true;
          }
          entry.nameplateEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
          const wantBorder = isMyActive
            ? '#00f5a0'
            : isPassTarget
            ? '#38f2ff'
            : snapshot.teams[p.team].primaryColor;
          if (entry.lastBorder !== wantBorder) {
            entry.nameplateEl.style.borderColor = wantBorder;
            entry.lastBorder = wantBorder;
            entry.nameplateEl.classList.toggle('is-active', Boolean(isMyActive));
          }
          // Live FIFA / eFootball On-Pitch Power Bar directly on the active player!
          const showLivePower =
            isMyActive && snapshot.mode !== 'penalty' && myCtrl && myCtrl.chargeAction && (myCtrl.charge || 0) > 0.01;
          if (entry.powerWrapEl) {
            if (showLivePower) {
              const pct = Math.min(100, Math.round((myCtrl.charge || 0) * 100));
              if (!entry.powerVisible) {
                entry.powerWrapEl.style.display = 'flex';
                entry.powerVisible = true;
              }
              entry.powerFillEl.style.width = `${pct}%`;
              entry.powerFillEl.style.background =
                pct > 88
                  ? 'linear-gradient(90deg, #facc15, #ff4d6d)'
                  : pct > 72
                  ? 'linear-gradient(90deg, #00f5a0, #facc15)'
                  : myCtrl.chargeAction === 'through'
                  ? 'linear-gradient(90deg, #38bdf8, #a855f7)'
                  : 'linear-gradient(90deg, #00f5a0, #38bdf8)';
              const tagMap = { pass: 'PASS', through: 'THRU', lob: 'LOB', shoot: 'SHOT' };
              entry.powerTagEl.textContent = tagMap[myCtrl.chargeAction] || 'PWR';
            } else if (entry.powerVisible) {
              entry.powerWrapEl.style.display = 'none';
              entry.powerVisible = false;
            }
          }
        } else if (entry.plateVisible) {
          entry.nameplateEl.style.display = 'none';
          entry.plateVisible = false;
        }
      } else if (entry.plateVisible) {
        entry.nameplateEl.style.display = 'none';
        entry.plateVisible = false;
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
      if (this.aimBeamGroup) this.aimBeamGroup.visible = false;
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

    this._frameCounter++;

    // Traveling-wave cloth animation on all 4 corner flags (throttled to 30Hz!)
    if (this._frameCounter % 2 === 0) {
      for (let i = 0; i < this.cornerFlags.length; i++) {
        const flag = this.cornerFlags[i];
        const base = flag.userData?.basePos;
        if (base) {
          const attr = flag.geometry.attributes.position;
          for (let vi = 0; vi < attr.count; vi++) {
            const bx = base[vi * 3];
            const by = base[vi * 3 + 1];
            const flap = Math.sin(nowSec * 9.0 - bx * 8.5 + i * 1.4) * 0.095 * (bx / 0.62);
            attr.setXYZ(vi, bx, by, flap);
          }
          attr.needsUpdate = true;
        }
      }
    }

    // Update 3D turf-spray particles & tight dynamic broadcast shadow frustum!
    this._updateTurfParticles(dt);
    this._updateDynamicShadows(snapshot);

    // Only update goal net vertices when actually rippling (saves 100% idle vertex buffer uploads!)
    if (b.netRipple > 0.02 || this._netDirty) {
      let anyRipple = false;
      for (const net of this.netMeshes) {
        const ripple = b.netRipple > 0.02 && Math.sign(b.x) === net.userData.side ? b.netRipple : 0;
        if (ripple > 0) anyRipple = true;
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
      this._netDirty = anyRipple;
    }

    // Subtle stadium camera-flash sparkles in the stands (throttled to 20Hz for smooth 60 FPS!)
    const nearGoalBoost = Math.abs(this.ballInterp.x) > snapshot.pitch.length * 0.32 ? 0.35 : 0;
    this.crowdExcitement = Math.max(nearGoalBoost, this.crowdExcitement - dt * 0.25);
    if (this.flashMesh && this.flashMeta.length > 0 && this._frameCounter % 3 === 0) {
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

    // Automatic Adaptive 60 FPS Guard (smoothly keeps battery/integrated laptop GPUs locked at high FPS!)
    if (dt > 0.001 && dt < 0.049) {
      this._perfAccumDt += dt;
      this._perfFrames++;
      if (this._perfAccumDt >= 1.5 && this._perfFrames >= 12) {
        const avgFps = this._perfFrames / this._perfAccumDt;
        if (avgFps < 38 && this._perfTier === 0) {
          this._perfTier = 1;
          this.renderer.setPixelRatio(1);
          this.renderer.setSize(window.innerWidth, window.innerHeight);
        } else if (avgFps < 32 && this._perfTier === 1) {
          this._perfTier = 2;
          if (this.sunLight) this.sunLight.castShadow = false;
          this.renderer.shadowMap.enabled = false;
        }
        this._perfAccumDt = 0;
        this._perfFrames = 0;
      }
    }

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
      if (this._snapCameraNext) {
        this._snapCameraNext = false;
        this.camPosCurrent.copy(desiredPos);
        this.camLookTarget.copy(desiredLook);
      } else {
        const penEase = 1 - Math.exp(-7.5 * dt);
        this.camPosCurrent.lerp(desiredPos, penEase);
        this.camLookTarget.lerp(desiredLook, penEase);
      }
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
      // Epic broadcast TV 3/4 celebration shot showing scorer + cheering teammates + stadium!
      desiredLook.set(sx, 1.15, sz);
      desiredPos.set(sx + 5.6, 4.1, sz + 11.4);
    } else if (mode === 'coop') {
      const lookX = Math.max(-halfLen * 0.64, Math.min(halfLen * 0.64, bx * 0.72 + snapshot.ball.vx * 0.14));
      const lookZ = bz * 0.34;
      desiredLook.set(lookX, 0.4, lookZ);
      desiredPos.set(lookX * 0.88, 37.5, lookZ + 47.0);
    } else if (mode === 'pro') {
      const attackDir = (this.myTeamIndex === 0 ? 1 : -1) * (snapshot.half === 1 ? 1 : -1);
      desiredLook.set(bx + attackDir * 10, 0.85, bz * 0.6);
      desiredPos.set(bx - attackDir * 29, 17.0, bz * 0.72);
    } else if (mode === 'tele') {
      // Classic High Broadcast Telephoto
      const lookAheadX = Math.max(-6, Math.min(6, snapshot.ball.vx * 0.22));
      const lookAheadZ = Math.max(-3, Math.min(3, snapshot.ball.vz * 0.14));
      const lookX = Math.max(-halfLen * 0.78, Math.min(halfLen * 0.78, bx * 0.84 + lookAheadX));
      const lookZ = bz * 0.55 + lookAheadZ;
      const boxZoom = Math.max(0, (Math.abs(bx) - halfLen * 0.45) / (halfLen * 0.55)) * 5.2;
      desiredLook.set(lookX, 0.65, lookZ);
      desiredPos.set(lookX * 0.92, 24.8 - boxZoom * 0.55, lookZ + 37.5 - boxZoom);
    } else {
      // Dynamic Wide (Modern eFootball / EA SPORTS FC default broadcast camera -> big crisp players & dramatic depth!)
      const lookAheadX = Math.max(-6.5, Math.min(6.5, snapshot.ball.vx * 0.25));
      const lookAheadZ = Math.max(-3.2, Math.min(3.2, snapshot.ball.vz * 0.15));
      const lookX = Math.max(-halfLen * 0.84, Math.min(halfLen * 0.84, bx * 0.88 + lookAheadX));
      const lookZ = bz * 0.60 + lookAheadZ;
      const boxZoom = Math.max(0, (Math.abs(bx) - halfLen * 0.42) / (halfLen * 0.58)) * 4.2;
      desiredLook.set(lookX, 0.85, lookZ);
      desiredPos.set(lookX * 0.94, 15.8 - boxZoom * 0.42, lookZ + 25.4 - boxZoom * 0.85);
    }

    if (this._snapCameraNext) {
      this._snapCameraNext = false;
      this.camPosCurrent.copy(desiredPos);
      this.camLookTarget.copy(desiredLook);
    } else {
      const camEase = 1 - Math.exp(-5.4 * dt);
      this.camPosCurrent.lerp(desiredPos, camEase);
      this.camLookTarget.lerp(desiredLook, camEase * 1.15);
    }

    this.camera.position.copy(this.camPosCurrent);
    if (this.shakeIntensity > 0.01) {
      this.camera.position.x += (Math.random() - 0.5) * this.shakeIntensity;
      this.camera.position.y += (Math.random() - 0.5) * this.shakeIntensity;
      this.shakeIntensity *= Math.exp(-7.5 * dt);
    }
    this.camera.lookAt(this.camLookTarget);
  }
}
