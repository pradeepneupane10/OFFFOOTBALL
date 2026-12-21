import { FORMAT_CONFIGS, PLAY_STYLES, CELEBRATION_LABELS, sanitizeTeam } from './presets.js';

const GRAVITY = 20.5;          // m/s^2 tuned for crisp FIFA-like lofted arcs
const AIR_DRAG = 0.24;         // aerodynamic deceleration
const GRASS_FRICTION = 2.65;   // ground rolling deceleration
const MAGNUS_COEFF = 0.34;     // curve acceleration from spin x velocity
const BALL_RADIUS = 0.24;
const PLAYER_RADIUS = 0.54;
const POST_RADIUS = 0.14;

const DIFFICULTY_PARAMS = {
  easy: {
    aiReaction: 0.36,
    aiPassAcc: 0.76,
    aiShootAcc: 0.72,
    aiPressRate: 0.72,
    gkReaction: 0.28,
    gkDiveSpeed: 7.4,
    aiSprintFactor: 0.88,
  },
  medium: {
    aiReaction: 0.20,
    aiPassAcc: 0.87,
    aiShootAcc: 0.84,
    aiPressRate: 0.88,
    gkReaction: 0.19,
    gkDiveSpeed: 8.9,
    aiSprintFactor: 0.96,
  },
  pro: {
    aiReaction: 0.09,
    aiPassAcc: 0.95,
    aiShootAcc: 0.93,
    aiPressRate: 1.0,
    gkReaction: 0.12,
    gkDiveSpeed: 10.3,
    aiSprintFactor: 1.02,
  },
};

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function hypot2(x, z) {
  return Math.sqrt(x * x + z * z);
}

function normAngleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export class FootballEngine {
  constructor(options = {}) {
    this.format = FORMAT_CONFIGS[options.format] ? options.format : '5v5';
    this.cfg = FORMAT_CONFIGS[this.format];
    this.halfDurationSec = clamp(Number(options.halfDurationSec) || 120, 45, 360); // real seconds per half
    this.difficulty = DIFFICULTY_PARAMS[options.difficulty] ? options.difficulty : 'medium';
    this.diff = DIFFICULTY_PARAMS[this.difficulty];
    this.humanTeams = new Set(options.humanTeams || [0]); // [0] for solo, [0, 1] for 1v1 multiplayer

    this.teams = [
      sanitizeTeam(options.homeTeam, 0),
      sanitizeTeam(options.awayTeam, 1),
    ];

    this.score = [0, 0];
    this.half = 1;
    this.halfClock = 0; // 0 .. halfDurationSec
    this.phase = 'KICKOFF'; // KICKOFF, PLAY, GOAL, THROW_IN, CORNER, GOAL_KICK, HALFTIME, FULLTIME
    this.phaseTimer = 0.9;
    this.kickoffTeam = 0;
    this.setPieceTeam = 0;
    this.setPiecePos = { x: 0, z: 0 };
    this.setPieceTakerId = null;

    this.events = []; // transient events flushed every snapshot (sounds, banners, commentary)
    this.eventSeq = 1;
    this.lastGoalInfo = null;
    this.paused = false;
    this.simTime = 0;
    this.tickCount = 0;

    this.stats = {
      possessionTicks: [1, 1],
      shots: [0, 0],
      shotsOnTarget: [0, 0],
      passes: [0, 0],
      tackles: [0, 0],
    };

    // Per-team human control state
    this.teamControl = [
      this._createTeamControl(0),
      this._createTeamControl(1),
    ];

    // Ball state
    this.ball = {
      x: 0,
      y: BALL_RADIUS,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      spinX: 0,
      spinY: 0,
      spinZ: 0,
      ownerId: null,
      lastTouchTeam: 0,
      lastTouchPlayerId: null,
      prevTouchPlayerId: null,
      kickCooldown: 0,
      targetPlayerId: null, // expected receiver of an in-flight pass
      isShot: false,
      shotTeam: -1,
      netRipple: 0,
    };

    this.players = [];
    this._initPlayers();
    this._setupKickoff(0);
  }

  _createTeamControl(teamId) {
    return {
      teamId,
      activeId: null,
      nextSwitchId: null,
      input: {
        mx: 0,
        mz: 0,
        sprint: false,
        finesse: false,
        passBtn: false,
        throughBtn: false,
        shootBtn: false,
        lobBtn: false,
        switchSeq: 0,
      },
      prevBtns: {
        passBtn: false,
        throughBtn: false,
        shootBtn: false,
        lobBtn: false,
        switchSeq: 0,
      },
      chargeAction: null, // 'pass' | 'through' | 'shoot' | 'lob'
      chargeTime: 0,
      bufferedKick: null,
    };
  }

  _initPlayers() {
    this.players = [];
    const count = this.cfg.playersPerTeam;
    for (let team = 0; team < 2; team++) {
      const roster = this.teams[team].roster;
      const usedIndices = new Set();

      for (let i = 0; i < count; i++) {
        const slot = this.cfg.formation[i];
        // Pick the first unused player matching this formation slot's role (so Messi/Ronaldo always play FWD in 5v5, 7v7, and 11v11!)
        let pickIdx = roster.findIndex((r, idx) => !usedIndices.has(idx) && r.role === slot.role);
        if (pickIdx === -1) {
          pickIdx = roster.findIndex((_r, idx) => !usedIndices.has(idx));
        }
        if (pickIdx !== -1) usedIndices.add(pickIdx);

        const info = (pickIdx !== -1 ? roster[pickIdx] : null) || {
          name: `Player ${i + 1}`,
          number: i + 1,
          role: slot.role,
          pace: 80,
          shoot: 78,
          pass: 78,
        };
        const id = team * 16 + i;
        this.players.push({
          id,
          team,
          slotIndex: i,
          role: slot.role,
          fx: slot.fx,
          fz: slot.fz,
          name: info.name,
          number: info.number,
          pace: info.pace,
          shoot: info.shoot,
          pass: info.pass,
          style: info.style || (slot.role === 'GK' ? 'sweeper_keeper' : 'power_athlete'),
          celebration: info.celebration || 'knee_slide',
          height: info.height || 1.0,
          build: info.build || 1.0,
          skin: info.skin || '#e0ac69',
          hair: info.hair || 'short',
          hairColor: info.hairColor || '#1b1714',
          beard: Boolean(info.beard),
          bootColor: info.bootColor || '#00f5a0',
          x: 0,
          y: 0,
          z: 0,
          vx: 0,
          vz: 0,
          facing: team === 0 ? 0 : Math.PI,
          stamina: 1.0,
          animState: 'idle', // idle, jog, sprint, kick, tackle, slide, dive, celebrate
          animTimer: 0,
          stunTimer: 0,
          tackleCooldown: 0,
          kickAnimTimer: 0,
          diveDirZ: 0,
          diveDirY: 0,
          gkHoldTimer: 0,
          gkReactTimer: 0,
          gkTargetZ: 0,
          gkTargetY: 0,
          aiDecisionTimer: Math.random() * 0.2,
          aiRole: 'HOLD', // PRESS, COVER, SUPPORT, RUN, HOLD, GK
          dribblePhase: Math.random() * Math.PI * 2,
          appearanceSeed: (team * 31 + i * 17 + info.name.length * 7) % 1000,
        });
      }
    }
  }

  attackDir(team) {
    // Half 1: team 0 -> +1 (+X right), team 1 -> -1 (-X left)
    // Half 2: sides swap!
    const base = team === 0 ? 1 : -1;
    return this.half === 1 ? base : -base;
  }

  ownGoalX(team) {
    return -this.attackDir(team) * (this.cfg.length * 0.5);
  }

  oppGoalX(team) {
    return this.attackDir(team) * (this.cfg.length * 0.5);
  }

  getPlayer(id) {
    if (id === null || id === undefined) return null;
    for (let i = 0; i < this.players.length; i++) {
      if (this.players[i].id === id) return this.players[i];
    }
    return null;
  }

  getTeamPlayers(team) {
    return this.players.filter((p) => p.team === team);
  }

  emitEvent(type, payload = {}) {
    this.events.push({ seq: this.eventSeq++, type, ...payload });
  }

  consumeEvents() {
    if (this.events.length === 0) return [];
    const out = this.events;
    this.events = [];
    return out;
  }

  setTeamInput(teamId, input) {
    const tc = this.teamControl[teamId];
    if (!tc || !input) return;
    tc.input.mx = clamp(Number(input.mx) || 0, -1, 1);
    tc.input.mz = clamp(Number(input.mz) || 0, -1, 1);
    tc.input.sprint = Boolean(input.sprint);
    tc.input.finesse = Boolean(input.finesse);
    tc.input.passBtn = Boolean(input.passBtn);
    tc.input.throughBtn = Boolean(input.throughBtn);
    tc.input.shootBtn = Boolean(input.shootBtn);
    tc.input.lobBtn = Boolean(input.lobBtn);
    if (typeof input.switchSeq === 'number') {
      tc.input.switchSeq = input.switchSeq;
    }
  }

  setPaused(flag) {
    this.paused = Boolean(flag);
  }

  _resetBall(x, z, y = BALL_RADIUS) {
    const b = this.ball;
    b.x = x;
    b.y = y;
    b.z = z;
    b.vx = 0;
    b.vy = 0;
    b.vz = 0;
    b.spinX = 0;
    b.spinY = 0;
    b.spinZ = 0;
    b.ownerId = null;
    b.kickCooldown = 0;
    b.targetPlayerId = null;
    b.isShot = false;
    b.shotTeam = -1;
    b.netRipple = 0;
  }

  _setupKickoff(team) {
    this.phase = 'KICKOFF';
    this.kickoffTeam = team;
    this.setPieceTeam = team;
    this.phaseTimer = 1.05;
    this._resetBall(0, 0);

    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;

    for (const p of this.players) {
      const dir = this.attackDir(p.team);
      const ownX = this.ownGoalX(p.team);
      // Keep every player in their own half for kickoff
      let kx;
      let kz = p.fz * halfWid * 0.8;
      if (p.role === 'GK') {
        kx = ownX + dir * 2.4;
        kz = 0;
      } else {
        const clampedFx = Math.min(0.46, p.fx * 0.62);
        kx = ownX + dir * (clampedFx * this.cfg.length);
        // Ensure non-kicking team stays outside center circle
        if (p.team !== team) {
          const dCenter = hypot2(kx, kz);
          if (dCenter < this.cfg.centerRadius + 1.2) {
            kx = -dir * (this.cfg.centerRadius + 1.8);
          }
        }
      }
      p.x = kx;
      p.y = 0;
      p.z = kz;
      p.vx = 0;
      p.vz = 0;
      p.facing = dir > 0 ? 0 : Math.PI;
      p.animState = 'idle';
      p.animTimer = 0;
      p.stunTimer = 0;
      p.tackleCooldown = 0;
      p.gkHoldTimer = 0;
      p.kickAnimTimer = 0;
    }

    // Place kicking team's main forward on center spot
    const kickTeamPlayers = this.getTeamPlayers(team);
    const striker = kickTeamPlayers[kickTeamPlayers.length - 1];
    const dir = this.attackDir(team);
    striker.x = -dir * 0.7;
    striker.z = 0;
    striker.facing = dir > 0 ? 0 : Math.PI;
    this.ball.ownerId = striker.id;
    this.ball.lastTouchTeam = team;
    this.ball.lastTouchPlayerId = striker.id;
    this.setPieceTakerId = striker.id;

    // Select active players for both teams
    this.teamControl[team].activeId = striker.id;
    this.teamControl[team].chargeAction = null;
    this.teamControl[team].chargeTime = 0;
    this.teamControl[team].bufferedKick = null;

    const otherTeam = 1 - team;
    const otherPlayers = this.getTeamPlayers(otherTeam);
    this.teamControl[otherTeam].activeId = otherPlayers[otherPlayers.length - 1].id;
    this.teamControl[otherTeam].chargeAction = null;
    this.teamControl[otherTeam].chargeTime = 0;
    this.teamControl[otherTeam].bufferedKick = null;

    this.emitEvent('whistle', { kind: 'kickoff' });
    this.emitEvent('commentary', {
      text: this.half === 1 && this.halfClock < 1
        ? `Kick-off! ${this.teams[0].name} vs ${this.teams[1].name}!`
        : `${this.teams[team].name} gets play back underway.`,
    });
  }

  _setupSetPiece(type, team, x, z) {
    this.phase = type; // THROW_IN | CORNER | GOAL_KICK
    this.setPieceTeam = team;
    this.phaseTimer = 0.85;
    this.setPiecePos = { x, z };
    this._resetBall(x, z);

    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;
    const takers = this.getTeamPlayers(team);

    let taker;
    if (type === 'GOAL_KICK') {
      taker = takers[0]; // GK takes goal kick
    } else {
      // Nearest outfield player
      let bestDist = Infinity;
      for (const p of takers) {
        if (p.role === 'GK') continue;
        const d = hypot2(p.x - x, p.z - z);
        if (d < bestDist) {
          bestDist = d;
          taker = p;
        }
      }
    }

    const dir = this.attackDir(team);
    taker.x = clamp(x - dir * 0.6, -halfLen - 0.5, halfLen + 0.5);
    taker.z = clamp(z + (z > 0 ? 0.5 : -0.5), -halfWid - 0.6, halfWid + 0.6);
    if (type === 'GOAL_KICK') {
      taker.x = x - dir * 0.8;
      taker.z = z;
    }
    taker.vx = 0;
    taker.vz = 0;
    taker.facing = Math.atan2(-z, -x + dir * 10);
    taker.stunTimer = 0;

    this.setPieceTakerId = taker.id;
    this.ball.ownerId = taker.id;
    this.ball.lastTouchTeam = team;
    this.ball.lastTouchPlayerId = taker.id;
    this.teamControl[team].activeId = taker.id;
    this.teamControl[team].chargeAction = null;
    this.teamControl[team].chargeTime = 0;

    // Position teammates & defenders sensibly so set pieces feel authentic
    for (const p of this.players) {
      p.vx = 0;
      p.vz = 0;
      p.stunTimer = 0;
      p.gkHoldTimer = 0;
      if (p.id === taker.id) continue;

      if (type === 'CORNER') {
        const boxX = x - dir * (this.cfg.penaltyDepth * 0.55);
        if (p.role === 'GK') {
          p.x = this.ownGoalX(p.team) + this.attackDir(p.team) * 2.2;
          p.z = 0;
        } else if (p.team === team) {
          // Attackers crowd the box
          p.x = clamp(boxX + (Math.random() - 0.5) * 6, -halfLen + 3, halfLen - 3);
          p.z = (p.slotIndex % 2 === 0 ? -1 : 1) * (2.5 + (p.slotIndex % 3) * 3.0);
        } else {
          // Defenders mark in the box
          p.x = clamp(boxX + dir * 1.5 + (Math.random() - 0.5) * 5, -halfLen + 2.5, halfLen - 2.5);
          p.z = (p.slotIndex % 2 === 0 ? -1 : 1) * (2.0 + (p.slotIndex % 3) * 2.8);
        }
      } else if (type === 'GOAL_KICK') {
        const pDir = this.attackDir(p.team);
        const ownX = this.ownGoalX(p.team);
        if (p.role === 'GK') {
          p.x = ownX + pDir * 2.2;
          p.z = 0;
        } else {
          const factor = p.team === team ? 0.55 : 0.45;
          p.x = clamp(ownX + pDir * (p.fx * this.cfg.length * factor + 8), -halfLen + 5, halfLen - 5);
          p.z = p.fz * halfWid * 0.78;
        }
      } else if (type === 'THROW_IN') {
        // Push nearby opponents 5m back so throw-in isn't immediately blocked
        const d = hypot2(p.x - x, p.z - z);
        if (p.team !== team && d < 6.5) {
          const ang = Math.atan2(p.z - z, p.x - x);
          p.x = clamp(x + Math.cos(ang) * 7.0, -halfLen + 2, halfLen - 2);
          p.z = clamp(z + Math.sin(ang) * 7.0, -halfWid + 2, halfWid - 2);
        }
      }
    }

    const label = type === 'CORNER' ? 'Corner Kick' : type === 'GOAL_KICK' ? 'Goal Kick' : 'Throw-In';
    this.emitEvent('whistle', { kind: 'setpiece' });
    this.emitEvent('setpiece', { kind: type, team, label: `${label} — ${this.teams[team].shortName}` });
  }

  getDisplayMinutes() {
    const baseMin = this.half === 1 ? 0 : 45;
    const progress = clamp(this.halfClock / this.halfDurationSec, 0, 1);
    return Math.floor(baseMin + progress * 45);
  }

  getClockString() {
    const totalGameSec = (this.half === 1 ? 0 : 45 * 60) + (this.halfClock / this.halfDurationSec) * (45 * 60);
    const m = Math.floor(totalGameSec / 60);
    const s = Math.floor(totalGameSec % 60);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  step(dt) {
    if (this.paused || this.phase === 'FULLTIME') return;
    dt = Math.min(dt, 0.05);
    this.tickCount++;
    this.simTime += dt;

    // Handle Half-Time pause
    if (this.phase === 'HALFTIME') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this.half = 2;
        this.halfClock = 0;
        this._setupKickoff(1);
      }
      return;
    }

    // Handle Goal Celebration (Individual Legend Choreography!)
    if (this.phase === 'GOAL') {
      this.phaseTimer -= dt;
      // Slow-motion ball rolling into net for first 0.9s
      const ballDt = this.phaseTimer > 2.6 ? dt * 0.42 : dt;
      this._updateBallPhysics(ballDt, true);
      for (const p of this.players) {
        if (this.lastGoalInfo && p.id === this.lastGoalInfo.scorerId) {
          p.animState = 'celebrate';
          p.animTimer += dt;
          const celeb = p.celebration;
          const ct = p.animTimer;
          // Movement tailored to each individual celebration!
          let moveSpd = 4.2;
          if (celeb === 'siuuu') {
            // Sprint -> leap & 180° spin at t=0.65..1.25 -> plant wide stance!
            moveSpd = ct < 0.72 ? 5.8 : ct < 1.15 ? 2.4 : 0.0;
          } else if (celeb === 'arms_crossed') {
            // Brisk sprint -> icy dead-stop arms-folded pose!
            moveSpd = ct < 0.65 ? 5.2 : 0.0;
          } else if (celeb === 'knee_slide') {
            // Sprint -> fast turf glide decelerating smoothly!
            moveSpd = ct < 0.55 ? 6.4 : ct < 1.65 ? 5.5 * Math.max(0, 1 - (ct - 0.55) / 1.1) : 0.0;
          } else if (celeb === 'samba') {
            // Rhythmic slow celebratory groove!
            moveSpd = ct < 0.5 ? 3.2 : 0.4;
          } else if (celeb === 'sky_point') {
            // Iconic Messi calm celebratory jog looking skyward
            moveSpd = 3.1;
          } else if (celeb === 'airplane') {
            // Wide curving airplane run!
            moveSpd = 5.4;
          } else {
            moveSpd = ct < 0.6 ? 3.5 : 0.6;
          }

          if (moveSpd > 0.05) {
            const targetZ = p.z >= 0 ? this.cfg.width * 0.36 : -this.cfg.width * 0.36;
            const dz = targetZ - p.z;
            const dx = -this.attackDir(p.team) * 4;
            const len = hypot2(dx, dz) || 1;
            p.vx = (dx / len) * moveSpd;
            p.vz = (dz / len) * moveSpd;
            p.x += p.vx * dt;
            p.z += p.vz * dt;
            p.facing = Math.atan2(p.vz, p.vx);
          } else {
            p.vx *= 0.75;
            p.vz *= 0.75;
          }
        } else {
          p.vx *= 0.9;
          p.vz *= 0.9;
          p.animState = 'idle';
        }
      }
      if (this.phaseTimer <= 0) {
        this._setupKickoff(1 - this.lastGoalInfo.team);
      }
      return;
    }

    // Handle Kickoff / Set Piece brief freeze & restart
    if (this.phase === 'KICKOFF' || this.phase === 'THROW_IN' || this.phase === 'CORNER' || this.phase === 'GOAL_KICK') {
      this.phaseTimer -= dt;
      const team = this.setPieceTeam;
      const taker = this.getPlayer(this.setPieceTakerId);
      const tc = this.teamControl[team];

      if (taker) {
        // Keep ball tethered to taker
        this.ball.x = taker.x + Math.cos(taker.facing) * 0.75;
        this.ball.z = taker.z + Math.sin(taker.facing) * 0.75;
        this.ball.y = this.phase === 'THROW_IN' ? 1.55 : BALL_RADIUS;

        // Allow human to aim during set piece
        if (this.humanTeams.has(team)) {
          const inp = tc.input;
          if (hypot2(inp.mx, inp.mz) > 0.15) {
            taker.facing = Math.atan2(inp.mz, inp.mx);
          }
          const pressedAny = inp.passBtn || inp.throughBtn || inp.shootBtn || inp.lobBtn;
          const movedKickoff = this.phase === 'KICKOFF' && hypot2(inp.mx, inp.mz) > 0.45 && this.phaseTimer <= 0.35;
          if (this.phaseTimer <= 0.25 && (pressedAny || movedKickoff)) {
            this._executeSetPieceRestart(taker, tc);
          } else if (this.phaseTimer < -4.2) {
            // Auto-restart if player AFK on set piece
            this._executeSetPieceRestart(taker, tc, true);
          }
        } else if (this.phaseTimer <= 0) {
          this._executeSetPieceRestart(taker, tc, true);
        }
      } else {
        this.phase = 'PLAY';
      }
      return;
    }

    // === OPEN PLAY ===
    this.halfClock += dt;
    if (this.ball.kickCooldown > 0) this.ball.kickCooldown = Math.max(0, this.ball.kickCooldown - dt);
    if (this.ball.netRipple > 0) this.ball.netRipple = Math.max(0, this.ball.netRipple - dt * 1.4);

    // Track possession stats
    const owner = this.getPlayer(this.ball.ownerId);
    if (owner) {
      this.stats.possessionTicks[owner.team]++;
    }

    // 1. Update team switching hints & process human inputs
    for (let t = 0; t < 2; t++) {
      this._updateTeamControl(t, dt);
    }

    // 2. Assign non-swarming tactical AI roles for both teams
    this._assignTacticalRoles(0);
    this._assignTacticalRoles(1);

    // 3. Update every player's movement & animations
    for (const p of this.players) {
      this._updatePlayer(p, dt);
    }

    // 4. Resolve soft player-player separation so players don't stack on top of each other
    this._resolvePlayerCollisions();

    // 5. Update ball (dribble tether OR 3D aerodynamic physics + goal/out-of-bounds checks)
    this._updateBallControlAndInterceptions(dt);
    if (this.ball.ownerId === null) {
      this._updateBallPhysics(dt, false);
    } else {
      this._updateDribbleBall(dt);
    }

    // 6. Check half-time / full-time whistle (wait briefly if a shot is mid-flight toward goal!)
    if (this.phase === 'PLAY' && this.halfClock >= this.halfDurationSec) {
      const dangerousShot = this.ball.isShot && Math.abs(this.ball.x) > this.cfg.length * 0.28;
      if (!dangerousShot || this.halfClock >= this.halfDurationSec + 3.5) {
        if (this.half === 1) {
          this.phase = 'HALFTIME';
          this.phaseTimer = 4.2;
          this.emitEvent('whistle', { kind: 'halftime' });
          this.emitEvent('commentary', {
            text: `Half-Time! ${this.teams[0].shortName} ${this.score[0]} - ${this.score[1]} ${this.teams[1].shortName}`,
          });
        } else {
          this.phase = 'FULLTIME';
          this.emitEvent('whistle', { kind: 'fulltime' });
          const winner =
            this.score[0] > this.score[1]
              ? `${this.teams[0].name} takes the victory!`
              : this.score[1] > this.score[0]
              ? `${this.teams[1].name} wins the match!`
              : `It finishes all square in a thrilling draw!`;
          this.emitEvent('commentary', { text: `Full-Time! ${winner}` });
        }
      }
    }
  }

  _executeSetPieceRestart(taker, tc, isAuto = false) {
    const prevPhase = this.phase;
    this.phase = 'PLAY';
    const inp = tc.input;
    const aimX = !isAuto && hypot2(inp.mx, inp.mz) > 0.2 ? inp.mx : Math.cos(taker.facing);
    const aimZ = !isAuto && hypot2(inp.mx, inp.mz) > 0.2 ? inp.mz : Math.sin(taker.facing);

    if (prevPhase === 'KICKOFF') {
      // Short safe pass to nearby teammate or immediate dribble
      if (isAuto || inp.passBtn || inp.throughBtn) {
        this._performPass(taker, aimX, aimZ, 0.35, false);
      } else {
        // Let them dribble right from center spot
        this.ball.kickCooldown = 0.05;
      }
    } else if (prevPhase === 'CORNER') {
      // Lofted cross into the penalty box!
      const dir = this.attackDir(taker.team);
      const boxAimX = -dir * 0.35;
      const boxAimZ = taker.z > 0 ? -0.92 : 0.92;
      this._performLob(taker, isAuto ? boxAimX : aimX, isAuto ? boxAimZ : aimZ, 0.72, true);
    } else if (prevPhase === 'GOAL_KICK') {
      const dir = this.attackDir(taker.team);
      if (!isAuto && inp.passBtn) {
        this._performPass(taker, aimX, aimZ, 0.45, false);
      } else {
        this._performLob(taker, isAuto ? dir : aimX, isAuto ? (Math.random() - 0.5) * 0.5 : aimZ, 0.68, false);
      }
    } else if (prevPhase === 'THROW_IN') {
      this._performPass(taker, aimX, aimZ, 0.45, false, true);
    }
  }

  _updateTeamControl(teamId, dt) {
    const tc = this.teamControl[teamId];
    const teamPlayers = this.getTeamPlayers(teamId);
    const owner = this.getPlayer(this.ball.ownerId);

    // Ensure activeId is always valid
    let active = this.getPlayer(tc.activeId);
    if (!active || active.team !== teamId) {
      active = this._findBestSwitchCandidate(teamId, null);
      tc.activeId = active.id;
    }

    // Auto-switch to ball owner if our team has the ball
    if (owner && owner.team === teamId) {
      if (tc.activeId !== owner.id) {
        tc.activeId = owner.id;
        active = owner;
      }
    } else if (this.ball.ownerId === null && this.ball.targetPlayerId !== null) {
      // Auto-switch to pass receiver!
      const target = this.getPlayer(this.ball.targetPlayerId);
      if (target && target.team === teamId && target.role !== 'GK') {
        tc.activeId = target.id;
        active = target;
      }
    }

    // Compute next-switch hint (closest goal-side defender other than active)
    const nextCand = this._findBestSwitchCandidate(teamId, active.id);
    tc.nextSwitchId = nextCand ? nextCand.id : null;

    if (!this.humanTeams.has(teamId)) return;

    const inp = tc.input;
    const prev = tc.prevBtns;

    // Force player switch (Tab / C / LB)
    if (inp.switchSeq !== prev.switchSeq && (!owner || owner.team !== teamId)) {
      if (nextCand) {
        tc.activeId = nextCand.id;
        active = nextCand;
      }
    }

    const weHaveBall = owner && owner.team === teamId;
    const ballComingToActive =
      !owner &&
      hypot2(this.ball.x - active.x, this.ball.z - active.z) < 9.5 &&
      (this.ball.targetPlayerId === active.id || this.ball.lastTouchTeam === teamId);

    // Clear expired buffered kick
    if (tc.bufferedKick && this.simTime > tc.bufferedKick.expiresAt) {
      tc.bufferedKick = null;
    }

    if (weHaveBall || ballComingToActive) {
      // OFFENSE: Chargeable Pass, Through Ball, Cross/Lob, Shot
      const activeAction = inp.shootBtn
        ? 'shoot'
        : inp.lobBtn
        ? 'lob'
        : inp.throughBtn
        ? 'through'
        : inp.passBtn
        ? 'pass'
        : null;

      if (activeAction) {
        if (tc.chargeAction !== activeAction) {
          tc.chargeAction = activeAction;
          tc.chargeTime = 0.08;
        } else {
          tc.chargeTime = Math.min(0.75, tc.chargeTime + dt);
        }
      } else if (tc.chargeAction) {
        // Button released -> execute or buffer!
        const power = clamp(tc.chargeTime / 0.65, 0.16, 1.0);
        const dirLen = hypot2(inp.mx, inp.mz);
        const dirX = dirLen > 0.15 ? inp.mx / dirLen : Math.cos(active.facing);
        const dirZ = dirLen > 0.15 ? inp.mz / dirLen : Math.sin(active.facing);

        if (owner && owner.id === active.id) {
          this._dispatchKick(active, tc.chargeAction, dirX, dirZ, power, inp.finesse);
        } else {
          // Input buffer for crisp first-time volley / one-touch pass!
          tc.bufferedKick = {
            action: tc.chargeAction,
            dirX,
            dirZ,
            power,
            finesse: inp.finesse,
            expiresAt: this.simTime + 0.55,
          };
        }
        tc.chargeAction = null;
        tc.chargeTime = 0;
      }
    } else {
      // Cancel any stale charge when ball is lost
      tc.chargeAction = null;
      tc.chargeTime = 0;

      // DEFENSE:
      // 1. Pass button rising edge -> quick switch to best defender!
      if (inp.passBtn && !prev.passBtn) {
        const best = this._findBestSwitchCandidate(teamId, null);
        if (best && best.id !== active.id) {
          tc.activeId = best.id;
          active = best;
        }
      }
      // 2. Shoot button rising edge -> Standing Tackle
      if (inp.shootBtn && !prev.shootBtn) {
        this._attemptTackle(active, false);
      }
      // 3. Lob button rising edge -> Slide Tackle
      if (inp.lobBtn && !prev.lobBtn) {
        this._attemptTackle(active, true);
      }
    }

    prev.passBtn = inp.passBtn;
    prev.throughBtn = inp.throughBtn;
    prev.shootBtn = inp.shootBtn;
    prev.lobBtn = inp.lobBtn;
    prev.switchSeq = inp.switchSeq;
  }

  _findBestSwitchCandidate(teamId, excludeId) {
    const teamPlayers = this.getTeamPlayers(teamId);
    const ownX = this.ownGoalX(teamId);
    let best = null;
    let bestScore = Infinity;

    for (const p of teamPlayers) {
      if (p.role === 'GK' || p.id === excludeId) continue;
      const distBall = hypot2(p.x - this.ball.x, p.z - this.ball.z);
      // Slightly favor players on the goal-side of the ball
      const goalSideBonus = Math.abs(p.x - ownX) < Math.abs(this.ball.x - ownX) ? -2.2 : 0;
      const score = distBall + goalSideBonus;
      if (score < bestScore) {
        bestScore = score;
        best = p;
      }
    }
    return best || teamPlayers[1] || teamPlayers[0];
  }

  _dispatchKick(player, action, dirX, dirZ, power, finesse) {
    if (player.role === 'GK') {
      player.gkHoldTimer = 0;
    }
    if (action === 'pass') {
      this._performPass(player, dirX, dirZ, power, false);
    } else if (action === 'through') {
      this._performPass(player, dirX, dirZ, power, true);
    } else if (action === 'lob') {
      this._performLob(player, dirX, dirZ, power, false);
    } else if (action === 'shoot') {
      this._performShot(player, dirX, dirZ, power, finesse);
    }
  }

  _performPass(player, aimX, aimZ, power, isThrough = false, isThrow = false) {
    const teamPlayers = this.getTeamPlayers(player.team);
    const desiredDist = isThrough ? 12 + power * 24 : 7 + power * 24;
    const aimLen = hypot2(aimX, aimZ) || 1;
    const ax = aimX / aimLen;
    const az = aimZ / aimLen;

    let bestTarget = null;
    let bestScore = -Infinity;

    for (const mate of teamPlayers) {
      if (mate.id === player.id) continue;
      const dx = mate.x - player.x;
      const dz = mate.z - player.z;
      const dist = hypot2(dx, dz);
      if (dist < 2.2 || dist > 56) continue;

      const dot = (dx / dist) * ax + (dz / dist) * az;
      if (dot < 0.25) continue; // must be within ~75 deg cone of aim

      const distPenalty = Math.abs(dist - desiredDist) * 0.045;
      const forwardBonus = isThrough ? ((mate.x - player.x) * this.attackDir(player.team) > 0 ? 0.55 : -0.4) : 0;
      const score = dot * 2.4 - distPenalty + forwardBonus;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = mate;
      }
    }

    let tx, tz;
    if (bestTarget) {
      const dist = hypot2(bestTarget.x - player.x, bestTarget.z - player.z);
      const speedEst = isThrough ? 19 + power * 9 : 16 + power * 11;
      const travelT = clamp(dist / speedEst, 0.15, 1.35);
      const leadMult = isThrough ? 1.05 : 0.45;
      const leadX = bestTarget.vx * travelT * leadMult + (isThrough ? this.attackDir(player.team) * (3.2 + power * 5.0) : 0);
      const leadZ = bestTarget.vz * travelT * leadMult;
      tx = clamp(bestTarget.x + leadX, -this.cfg.length * 0.47, this.cfg.length * 0.47);
      tz = clamp(bestTarget.z + leadZ, -this.cfg.width * 0.47, this.cfg.width * 0.47);
      this.ball.targetPlayerId = bestTarget.id;
    } else {
      tx = player.x + ax * desiredDist;
      tz = player.z + az * desiredDist;
      this.ball.targetPlayerId = null;
    }

    const dx = tx - this.ball.x;
    const dz = tz - this.ball.z;
    const dist = hypot2(dx, dz) || 1;
    const st = PLAY_STYLES[player.style] || PLAY_STYLES.power_athlete;
    const passStatFactor = (0.92 + (player.pass / 100) * 0.14) * st.passSpeedMult;
    const speed = clamp((13.5 + dist * 0.58 + power * 6.5) * passStatFactor, 12.5, 31.0);

    this._launchBall(player, (dx / dist) * speed, isThrow ? 3.2 : 0.65, (dz / dist) * speed, 0, 0, false);
    this.stats.passes[player.team]++;
    this.emitEvent('kick', { kind: isThrow ? 'throw' : 'pass', power });
  }

  _performLob(player, aimX, aimZ, power, isCorner = false) {
    const aimLen = hypot2(aimX, aimZ) || 1;
    const ax = aimX / aimLen;
    const az = aimZ / aimLen;

    // Look for a teammate further downfield or inside the box for crossing
    const teamPlayers = this.getTeamPlayers(player.team);
    let bestTarget = null;
    let bestScore = -Infinity;
    const oppX = this.oppGoalX(player.team);

    for (const mate of teamPlayers) {
      if (mate.id === player.id || mate.role === 'GK') continue;
      const dx = mate.x - player.x;
      const dz = mate.z - player.z;
      const dist = hypot2(dx, dz);
      if (dist < 6 || dist > 62) continue;
      const dot = (dx / dist) * ax + (dz / dist) * az;
      if (dot < 0.22 && !isCorner) continue;
      const inBoxBonus = Math.abs(mate.x - oppX) < this.cfg.penaltyDepth + 4 ? 0.6 : 0;
      const score = dot * 2.0 + inBoxBonus - Math.abs(dist - (16 + power * 26)) * 0.03;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = mate;
      }
    }

    let dirX = ax;
    let dirZ = az;
    let dist = 18 + power * 26;
    if (bestTarget) {
      const leadX = bestTarget.x + bestTarget.vx * 0.75;
      const leadZ = bestTarget.z + bestTarget.vz * 0.75;
      const dx = leadX - this.ball.x;
      const dz = leadZ - this.ball.z;
      dist = hypot2(dx, dz) || 1;
      dirX = dx / dist;
      dirZ = dz / dist;
      this.ball.targetPlayerId = bestTarget.id;
    } else {
      this.ball.targetPlayerId = null;
    }

    const vy = clamp(7.2 + power * 5.2, 6.8, 12.6);
    const flightTime = (2 * vy) / GRAVITY;
    const horizSpeed = clamp((dist / Math.max(0.55, flightTime)) * 1.12, 11, 27);
    const curl = (isCorner ? (player.z > 0 ? -1 : 1) : (dirZ > 0 ? -0.6 : 0.6)) * 4.5;

    this._launchBall(player, dirX * horizSpeed, vy, dirZ * horizSpeed, 0, curl, false);
    this.stats.passes[player.team]++;
    this.emitEvent('kick', { kind: 'lob', power });
  }

  _performShot(player, aimX, aimZ, power, finesse = false) {
    const oppX = this.oppGoalX(player.team);
    const dir = this.attackDir(player.team);
    const goalHalfW = this.cfg.goalWidth * 0.5;

    // Smart goal-mouth aim assist: map player's lateral stick aim (aimZ) directly across the goal corners!
    let targetZ = clamp(aimZ * (goalHalfW * 0.98), -goalHalfW * 0.96, goalHalfW * 0.96);
    // If aiming strictly straight with no Z input, gently target away from the goalkeeper!
    if (Math.abs(aimZ) < 0.14) {
      const oppGk = this.getTeamPlayers(1 - player.team)[0];
      targetZ = oppGk && oppGk.z > 0 ? -goalHalfW * 0.58 : goalHalfW * 0.58;
    }

    // Small human-like imperfection based on player's shooting rating & overcharging
    const accError = (1 - player.shoot / 105) * (0.65 + power * 0.95);
    const jitterZ = (Math.random() - 0.5) * accError * 2.1;

    // Finesse shot aims slightly wider and curves back IN via Magnus force!
    const st = PLAY_STYLES[player.style] || PLAY_STYLES.power_athlete;
    let spinY = 0;
    if (finesse) {
      const curveSign = targetZ >= 0 ? -1 : 1; // curve inward toward goal corner
      spinY = curveSign * (11.5 + power * 7.5) * st.curveMult;
      // Offset initial launch slightly outward so Magnus bends it into the corner
      targetZ -= curveSign * (2.1 * st.curveMult);
    }

    const dx = oppX - this.ball.x;
    const dz = targetZ + jitterZ - this.ball.z;
    const dist = hypot2(dx, dz) || 1;
    const shootFactor = (0.9 + (player.shoot / 100) * 0.18) * st.shotPowerMult;
    const speed = clamp((finesse ? 18.5 : 21.0) + power * 14.5, 19, 37.5) * shootFactor;

    // Vertical arc: low driven shot at low power, rising top-corner rocket at high power, risk of skying > 0.93
    let vy = 1.6 + power * 5.6 + (dist > 22 ? 1.4 : 0);
    if (power > 0.93) vy += (power - 0.93) * 28;
    if (finesse) vy += 0.9;

    this.ball.targetPlayerId = null;
    this._launchBall(player, (dx / dist) * speed, vy, (dz / dist) * speed, -4.5 * power, spinY, true);
    this.stats.shots[player.team]++;

    // Predict rough on-target for stats
    if (Math.abs(targetZ + jitterZ) < goalHalfW + 0.3 && vy < 8.4) {
      this.stats.shotsOnTarget[player.team]++;
    }

    this.emitEvent('kick', { kind: finesse ? 'finesse' : 'shoot', power });
    if (power > 0.65) {
      this.emitEvent('commentary', {
        text: finesse
          ? `${player.name} bends a curling finesse effort!`
          : `${player.name} unleashes a thunderbolt!`,
      });
    }
  }

  _launchBall(player, vx, vy, vz, spinX, spinY, isShot) {
    const b = this.ball;
    b.ownerId = null;
    b.lastTouchTeam = player.team;
    b.prevTouchPlayerId = b.lastTouchPlayerId !== player.id ? b.lastTouchPlayerId : b.prevTouchPlayerId;
    b.lastTouchPlayerId = player.id;
    b.kickCooldown = 0.18;
    b.vx = vx;
    b.vy = vy;
    b.vz = vz;
    b.spinX = spinX;
    b.spinY = spinY;
    b.spinZ = 0;
    b.isShot = isShot;
    b.shotTeam = isShot ? player.team : -1;

    player.facing = Math.atan2(vz, vx);
    player.animState = 'kick';
    player.kickAnimTimer = 0.28;
    player.animTimer = 0;
  }

  _attemptTackle(player, isSlide) {
    if (player.stunTimer > 0 || player.tackleCooldown > 0 || player.role === 'GK') return;

    const tc = this.teamControl[player.team];
    const inp = tc.input;
    const towardBallX = this.ball.x - player.x;
    const towardBallZ = this.ball.z - player.z;
    const distBall = hypot2(towardBallX, towardBallZ);

    let dirX, dirZ;
    if (distBall < 4.5) {
      dirX = towardBallX / (distBall || 1);
      dirZ = towardBallZ / (distBall || 1);
    } else if (hypot2(inp.mx, inp.mz) > 0.2) {
      const l = hypot2(inp.mx, inp.mz);
      dirX = inp.mx / l;
      dirZ = inp.mz / l;
    } else {
      dirX = Math.cos(player.facing);
      dirZ = Math.sin(player.facing);
    }

    player.facing = Math.atan2(dirZ, dirX);
    const lungeSpeed = isSlide ? 12.2 : 9.4;
    player.vx = dirX * lungeSpeed;
    player.vz = dirZ * lungeSpeed;
    player.animState = isSlide ? 'slide' : 'tackle';
    player.animTimer = isSlide ? 0.42 : 0.24;
    player.tackleCooldown = isSlide ? 0.95 : 0.55;
    player.stamina = Math.max(0.08, player.stamina - (isSlide ? 0.11 : 0.05));

    // Check immediate tackle contact (Stopper defenders like Ramos, Maldini, Van Dijk get extra clean reach!)
    const st = PLAY_STYLES[player.style] || PLAY_STYLES.power_athlete;
    const reach = (isSlide ? 2.15 : 1.62) * st.tackleReachMult;
    const owner = this.getPlayer(this.ball.ownerId);
    if (distBall <= reach && this.ball.y < 1.3) {
      if (owner && owner.team !== player.team && owner.role !== 'GK') {
        owner.stunTimer = isSlide ? 0.72 : 0.55;
        owner.vx *= 0.25;
        owner.vz *= 0.25;
        this.stats.tackles[player.team]++;
        this.emitEvent('tackle', { isSlide });

        if (isSlide) {
          // Slide tackle pokes the ball loose forward!
          this._launchBall(player, dirX * 11.5, 1.4, dirZ * 11.5, 0, 0, false);
        } else {
          // Standing tackle wins clean possession!
          this.ball.ownerId = player.id;
          this.ball.lastTouchTeam = player.team;
          this.ball.lastTouchPlayerId = player.id;
          this.ball.kickCooldown = 0.15;
          this.teamControl[player.team].activeId = player.id;
        }
      } else if (!owner) {
        this.ball.ownerId = player.id;
        this.ball.lastTouchTeam = player.team;
        this.ball.lastTouchPlayerId = player.id;
      }
    } else {
      this.emitEvent('whoosh', { isSlide });
    }
  }

  // === 3-LAYER ANTI-BEEHIVE TACTICAL AI ===
  _assignTacticalRoles(team) {
    const teamPlayers = this.getTeamPlayers(team);
    const owner = this.getPlayer(this.ball.ownerId);
    const inPossession = owner && owner.team === team;

    const outfield = teamPlayers.filter((p) => p.role !== 'GK');
    for (const p of teamPlayers) {
      p.aiRole = p.role === 'GK' ? 'GK' : 'HOLD';
    }

    if (inPossession) {
      // Nearest 2 teammates offer passing triangles; forwards make forward runs into space
      const sorted = [...outfield]
        .filter((p) => p.id !== owner.id)
        .sort((a, b) => hypot2(a.x - this.ball.x, a.z - this.ball.z) - hypot2(b.x - this.ball.x, b.z - this.ball.z));
      if (sorted[0]) sorted[0].aiRole = 'SUPPORT';
      if (sorted[1]) sorted[1].aiRole = 'SUPPORT';
      for (const p of outfield) {
        if (p.id !== owner.id && (p.role === 'FWD' || (p.role === 'MID' && p.aiRole === 'HOLD'))) {
          p.aiRole = 'RUN';
        }
      }
    } else {
      // Out of possession: ONLY 1 defender presses the ball, 1-2 cover passing lanes, rest hold zonal shape!
      const sorted = [...outfield].sort((a, b) => {
        const da = hypot2(a.x - this.ball.x, a.z - this.ball.z);
        const db = hypot2(b.x - this.ball.x, b.z - this.ball.z);
        return da - db;
      });
      if (sorted[0]) sorted[0].aiRole = 'PRESS';
      if (sorted[1]) sorted[1].aiRole = 'COVER';
      if (sorted[2] && outfield.length >= 6) sorted[2].aiRole = 'COVER';
    }
  }

  _getDynamicHomePos(p) {
    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;
    const dir = this.attackDir(p.team);
    const ownX = this.ownGoalX(p.team);

    const owner = this.getPlayer(this.ball.ownerId);
    const inPossession = owner && owner.team === p.team;
    const ballNormX = clamp((this.ball.x - ownX) * dir / this.cfg.length, 0, 1);

    // Dynamic team compression & pitch shift
    const shiftX = (ballNormX - 0.5) * 0.36 * this.cfg.length + (inPossession ? 0.09 : -0.09) * this.cfg.length;
    const baseX = ownX + dir * (p.fx * this.cfg.length) + dir * shiftX;
    const baseZ = p.fz * halfWid * 0.86 + this.ball.z * 0.24;

    return {
      x: clamp(baseX, -halfLen + 3.5, halfLen - 3.5),
      z: clamp(baseZ, -halfWid + 2.5, halfWid - 2.5),
    };
  }

  _updatePlayer(p, dt) {
    // Decrement timers
    if (p.stunTimer > 0) p.stunTimer = Math.max(0, p.stunTimer - dt);
    if (p.tackleCooldown > 0) p.tackleCooldown = Math.max(0, p.tackleCooldown - dt);
    if (p.kickAnimTimer > 0) p.kickAnimTimer = Math.max(0, p.kickAnimTimer - dt);

    // Slide / tackle momentum lock
    if ((p.animState === 'slide' || p.animState === 'tackle') && p.animTimer > 0) {
      p.animTimer -= dt;
      p.vx *= Math.pow(0.08, dt);
      p.vz *= Math.pow(0.08, dt);
      this._integratePlayerPos(p, dt);
      if (p.animTimer <= 0) p.animState = 'idle';
      return;
    }

    // Stunned after being tackled
    if (p.stunTimer > 0) {
      p.vx *= Math.pow(0.04, dt);
      p.vz *= Math.pow(0.04, dt);
      p.animState = 'idle';
      this._integratePlayerPos(p, dt);
      return;
    }

    // Goalkeeper dedicated AI & controls
    if (p.role === 'GK') {
      this._updateGoalkeeper(p, dt);
      return;
    }

    const tc = this.teamControl[p.team];
    const isHumanControlled = this.humanTeams.has(p.team) && tc.activeId === p.id;

    let desiredVx = 0;
    let desiredVz = 0;
    let sprinting = false;

    if (isHumanControlled) {
      const inp = tc.input;
      const mag = hypot2(inp.mx, inp.mz);
      if (mag > 0.08) {
        const nx = inp.mx / Math.max(1, mag);
        const nz = inp.mz / Math.max(1, mag);
        sprinting = inp.sprint && p.stamina > 0.08;
        const speed = this._getPlayerSpeed(p, sprinting);
        desiredVx = nx * speed;
        desiredVz = nz * speed;
      }
    } else {
      const aiMove = this._computeOutfieldAIMove(p, dt);
      desiredVx = aiMove.vx;
      desiredVz = aiMove.vz;
      sprinting = aiMove.sprint;
    }

    // Smooth athletic acceleration & style-tuned turning agility (Messi/Modric turn razor-fast!)
    const st = PLAY_STYLES[p.style] || PLAY_STYLES.power_athlete;
    const accel = 16.5 * Math.min(1.3, st.turnRateMult);
    const blend = 1 - Math.exp(-accel * dt);
    p.vx += (desiredVx - p.vx) * blend;
    p.vz += (desiredVz - p.vz) * blend;

    const curSpeed = hypot2(p.vx, p.vz);
    if (curSpeed > 0.45) {
      const targetAngle = Math.atan2(p.vz, p.vx);
      const diff = normAngleDiff(targetAngle, p.facing);
      p.facing += diff * Math.min(1, 13 * st.turnRateMult * dt);
    }

    // Stamina management
    if (sprinting && curSpeed > 6.0) {
      p.stamina = Math.max(0.05, p.stamina - 0.095 * dt);
    } else {
      p.stamina = Math.min(1.0, p.stamina + (curSpeed < 1.5 ? 0.14 : 0.055) * dt);
    }

    // Animation state
    if (p.kickAnimTimer > 0) {
      p.animState = 'kick';
    } else if (curSpeed > 7.8) {
      p.animState = 'sprint';
      p.animTimer += dt * curSpeed * 1.15;
    } else if (curSpeed > 0.6) {
      p.animState = 'jog';
      p.animTimer += dt * curSpeed * 1.15;
    } else {
      p.animState = 'idle';
      p.animTimer += dt;
    }

    this._integratePlayerPos(p, dt);
  }

  _getPlayerSpeed(p, sprinting) {
    const paceFactor = 0.88 + (p.pace / 100) * 0.24; // ~1.0 to 1.10
    const staminaFactor = 0.78 + p.stamina * 0.22;
    const dribbleFactor = this.ball.ownerId === p.id ? 0.92 : 1.0;
    const base = sprinting ? 9.8 : 7.0;
    return base * paceFactor * staminaFactor * dribbleFactor;
  }

  _computeOutfieldAIMove(p, dt) {
    const owner = this.getPlayer(this.ball.ownerId);
    const dir = this.attackDir(p.team);
    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;

    // 1. If this AI player currently owns the ball -> make smart football decisions!
    if (owner && owner.id === p.id) {
      return this._computeAIBallCarrier(p, dt);
    }

    // 2. If ball is a pass heading specifically to this player -> run onto it!
    if (this.ball.ownerId === null && this.ball.targetPlayerId === p.id) {
      const predX = this.ball.x + this.ball.vx * 0.3;
      const predZ = this.ball.z + this.ball.vz * 0.3;
      return this._steerToward(p, predX, predZ, true);
    }

    const home = this._getDynamicHomePos(p);
    let tx = home.x;
    let tz = home.z;
    let sprint = false;

    if (p.aiRole === 'PRESS') {
      // Intercept loose ball or press opponent ball carrier smartly
      const leadX = this.ball.x + this.ball.vx * 0.22;
      const leadZ = this.ball.z + this.ball.vz * 0.22;
      tx = leadX;
      tz = leadZ;
      sprint = true;

      // Attempt timed AI tackle when close to opponent ball carrier
      if (owner && owner.team !== p.team && !this.humanTeams.has(p.team) || (owner && owner.team !== p.team && p.id !== this.teamControl[p.team].activeId)) {
        const d = hypot2(this.ball.x - p.x, this.ball.z - p.z);
        p.aiDecisionTimer -= dt;
        if (d < 1.55 && p.aiDecisionTimer <= 0) {
          p.aiDecisionTimer = this.diff.aiReaction + 0.35;
          if (Math.random() < this.diff.aiPressRate) {
            this._attemptTackle(p, false);
          }
        }
      }
    } else if (p.aiRole === 'COVER') {
      // Position goal-side between ball and own goal to cut passing lanes
      const ownX = this.ownGoalX(p.team);
      tx = this.ball.x * 0.55 + ownX * 0.3 + home.x * 0.15;
      tz = this.ball.z * 0.45 + home.z * 0.55;
      sprint = hypot2(tx - p.x, tz - p.z) > 6.5;
    } else if (p.aiRole === 'SUPPORT') {
      // Create crisp passing triangle ~10-14m away from teammate with ball
      const angle = p.fz >= 0 ? 0.55 : -0.55;
      tx = clamp(this.ball.x + dir * 7.5, -halfLen + 4, halfLen - 4);
      tz = clamp(this.ball.z + Math.sin(angle) * 13.5, -halfWid + 3, halfWid - 3);
      sprint = hypot2(tx - p.x, tz - p.z) > 8;
    } else if (p.aiRole === 'RUN') {
      // Make attacking runs into space behind the defense (while respecting pitch bounds)
      tx = clamp(home.x + dir * 9.5, -halfLen + 4.5, halfLen - 4.5);
      tz = clamp(home.z + Math.sin(this.simTime * 0.7 + p.slotIndex) * 4.5, -halfWid + 3.5, halfWid - 3.5);
      sprint = owner && Math.abs(owner.x - this.oppGoalX(p.team)) < this.cfg.length * 0.55;
    }

    const res = this._steerToward(p, tx, tz, sprint);
    if (!this.humanTeams.has(p.team)) {
      res.vx *= this.diff.aiSprintFactor;
      res.vz *= this.diff.aiSprintFactor;
    }
    return res;
  }

  _computeAIBallCarrier(p, dt) {
    const oppX = this.oppGoalX(p.team);
    const dir = this.attackDir(p.team);
    const distGoal = hypot2(oppX - p.x, 0 - p.z);

    p.aiDecisionTimer -= dt;
    if (p.aiDecisionTimer <= 0) {
      p.aiDecisionTimer = this.diff.aiReaction + 0.16 + Math.random() * 0.22;

      // 1. In shooting range? Take a shot!
      if (distGoal < 23 && (oppX - p.x) * dir > 3) {
        const oppGk = this.getTeamPlayers(1 - p.team)[0];
        const aimZ = oppGk && oppGk.z > 0 ? -0.78 : 0.78;
        const finesse = distGoal > 13 && Math.abs(p.z) > 6 && Math.random() < 0.45;
        const power = clamp(0.45 + distGoal / 40 + (Math.random() - 0.5) * 0.18, 0.38, 0.88);
        this._performShot(p, dir, aimZ + (1 - this.diff.aiShootAcc) * (Math.random() - 0.5), power, finesse);
        return { vx: 0, vz: 0, sprint: false };
      }

      // 2. Check nearest opponent pressure
      let nearestOppDist = Infinity;
      let nearestOpp = null;
      for (const opp of this.getTeamPlayers(1 - p.team)) {
        const d = hypot2(opp.x - p.x, opp.z - p.z);
        if (d < nearestOppDist) {
          nearestOppDist = d;
          nearestOpp = opp;
        }
      }

      // 3. Look for a strong forward pass or crossing opportunity
      const mates = this.getTeamPlayers(p.team).filter((m) => m.id !== p.id && m.role !== 'GK');
      let bestMate = null;
      let bestMateScore = -Infinity;
      for (const m of mates) {
        const d = hypot2(m.x - p.x, m.z - p.z);
        if (d < 5 || d > 36) continue;
        const advance = (m.x - p.x) * dir;
        // Check how open the teammate is
        let minDef = Infinity;
        for (const opp of this.getTeamPlayers(1 - p.team)) {
          minDef = Math.min(minDef, hypot2(opp.x - m.x, opp.z - m.z));
        }
        const score = advance * 0.75 + Math.min(minDef, 9) * 1.2 - Math.abs(d - 14) * 0.25;
        if (score > bestMateScore) {
          bestMateScore = score;
          bestMate = m;
        }
      }

      // Cross from wide wing near opponent box!
      if (distGoal < 26 && Math.abs(p.z) > this.cfg.width * 0.30 && bestMate && Math.random() < 0.55) {
        const dx = bestMate.x - p.x;
        const dz = bestMate.z - p.z;
        this._performLob(p, dx, dz, 0.52, false);
        return { vx: 0, vz: 0, sprint: false };
      }

      // Pass if pressed OR if a great forward option exists
      if (bestMate && (nearestOppDist < 4.8 || (bestMateScore > 8.5 && Math.random() < 0.55))) {
        const dx = bestMate.x - p.x;
        const dz = bestMate.z - p.z;
        const dist = hypot2(dx, dz);
        const isThrough = (bestMate.x - p.x) * dir > 7 && Math.random() < 0.35;
        const noise = (1 - this.diff.aiPassAcc) * 0.45;
        this._performPass(
          p,
          dx + (Math.random() - 0.5) * dist * noise,
          dz + (Math.random() - 0.5) * dist * noise,
          clamp(dist / 32, 0.22, 0.85),
          isThrough
        );
        return { vx: 0, vz: 0, sprint: false };
      }
    }

    // Dribble toward opponent goal while weaving subtly away from nearest defender
    let tx = oppX - dir * 8;
    let tz = p.z * 0.75;
    for (const opp of this.getTeamPlayers(1 - p.team)) {
      const dx = p.x - opp.x;
      const dz = p.z - opp.z;
      const d = hypot2(dx, dz);
      if (d < 5.5 && d > 0.1) {
        tz += (dz / d) * 6.5;
      }
    }
    tz = clamp(tz, -this.cfg.width * 0.42, this.cfg.width * 0.42);
    const res = this._steerToward(p, tx, tz, distGoal > 18);
    res.vx *= this.diff.aiSprintFactor;
    res.vz *= this.diff.aiSprintFactor;
    return res;
  }

  _steerToward(p, tx, tz, sprint) {
    const dx = tx - p.x;
    const dz = tz - p.z;
    const d = hypot2(dx, dz);
    if (d < 0.55) return { vx: 0, vz: 0, sprint: false };
    const wantSprint = sprint && p.stamina > 0.18 && d > 3.0;
    const speed = this._getPlayerSpeed(p, wantSprint) * Math.min(1, d / 1.8);
    return {
      vx: (dx / d) * speed,
      vz: (dz / d) * speed,
      sprint: wantSprint,
    };
  }

  // === DEDICATED GOALKEEPER AI + TRAJECTORY SOLVER ===
  _updateGoalkeeper(gk, dt) {
    const ownX = this.ownGoalX(gk.team);
    const dir = this.attackDir(gk.team);
    const goalHalfW = this.cfg.goalWidth * 0.5;
    const tc = this.teamControl[gk.team];
    const b = this.ball;

    // 1. If GK is holding the ball after a save
    if (b.ownerId === gk.id) {
      gk.vx *= 0.82;
      gk.vz *= 0.82;
      gk.facing = dir > 0 ? 0 : Math.PI;
      gk.animState = 'idle';
      gk.gkHoldTimer -= dt;
      if (gk.gkHoldTimer <= 0) {
        // Distribute cleanly to a wide defender or launch upfield
        const mates = this.getTeamPlayers(gk.team).filter((m) => m.id !== gk.id);
        const safeMate = mates[Math.floor(Math.random() * Math.min(3, mates.length))];
        if (safeMate) {
          this._performPass(gk, safeMate.x - gk.x, safeMate.z - gk.z, 0.42, false);
        } else {
          this._performLob(gk, dir, (Math.random() - 0.5) * 0.6, 0.7, false);
        }
      }
      this._integratePlayerPos(gk, dt);
      return;
    }

    // 2. Currently mid-dive
    if (gk.animState === 'dive' && gk.animTimer > 0) {
      gk.animTimer -= dt;
      gk.vx *= Math.pow(0.18, dt);
      gk.vz *= Math.pow(0.25, dt);
      this._integratePlayerPos(gk, dt);
      this._checkGoalkeeperSave(gk);
      if (gk.animTimer <= 0) gk.animState = 'idle';
      return;
    }

    // 3. Human GK rush command (holding Through Ball on defense!)
    const rushOut =
      this.humanTeams.has(gk.team) &&
      tc.input.throughBtn &&
      (!this.getPlayer(b.ownerId) || this.getPlayer(b.ownerId).team !== gk.team);

    // 4. Trajectory prediction when shot/ball flies toward our goal!
    const movingTowardGoal = b.ownerId === null && b.vx * dir < -4.0;
    let predictedSave = null;
    if (movingTowardGoal) {
      predictedSave = this._predictGoalLineIntercept(ownX + dir * 1.4, dir);
    }

    if (predictedSave && predictedSave.t > 0.04 && predictedSave.t < 1.35 && Math.abs(predictedSave.z) < goalHalfW + 1.4) {
      gk.gkReactTimer += dt;
      if (gk.gkReactTimer >= this.diff.gkReaction) {
        const dz = predictedSave.z - gk.z;
        const needDive = Math.abs(dz) > 1.05 && predictedSave.t < 0.62;
        if (needDive) {
          gk.animState = 'dive';
          gk.animTimer = 0.52;
          gk.diveDirZ = Math.sign(dz);
          gk.diveDirY = clamp(predictedSave.y / this.cfg.goalHeight, 0.1, 1.0);
          gk.vz = Math.sign(dz) * this.diff.gkDiveSpeed;
          gk.vx = (predictedSave.x - gk.x) * 2.0;
          gk.facing = Math.atan2(b.z - gk.z, b.x - gk.x);
          this._integratePlayerPos(gk, dt);
          this._checkGoalkeeperSave(gk);
          return;
        } else {
          // Sidestep briskly to intercept
          const moveSpeed = 7.8;
          gk.vz = clamp(dz * 7.0, -moveSpeed, moveSpeed);
          gk.vx = clamp((ownX + dir * 2.0 - gk.x) * 5.0, -4.5, 4.5);
          gk.facing = Math.atan2(b.z - gk.z, b.x - gk.x);
          gk.animState = Math.abs(gk.vz) > 1.2 ? 'jog' : 'idle';
          gk.animTimer += dt * 7;
          this._integratePlayerPos(gk, dt);
          this._checkGoalkeeperSave(gk);
          return;
        }
      }
    } else {
      gk.gkReactTimer = 0;
    }

    // 5. Default angle-bisector positioning (or rush out)
    let tx, tz;
    if (rushOut) {
      tx = b.x;
      tz = b.z;
    } else {
      const distBallToGoal = hypot2(b.x - ownX, b.z);
      const stepOut = clamp(1.9 + Math.max(0, 26 - distBallToGoal) * 0.14, 1.8, 5.2);
      tx = ownX + dir * stepOut;
      tz = clamp(b.z * 0.38, -(goalHalfW - 0.7), goalHalfW - 0.7);
    }

    const dx = tx - gk.x;
    const dz = tz - gk.z;
    const d = hypot2(dx, dz);
    const maxSpd = rushOut ? 8.2 : 6.4;
    if (d > 0.2) {
      gk.vx += ((dx / d) * Math.min(maxSpd, d * 5) - gk.vx) * Math.min(1, 12 * dt);
      gk.vz += ((dz / d) * Math.min(maxSpd, d * 5) - gk.vz) * Math.min(1, 12 * dt);
      gk.animState = 'jog';
      gk.animTimer += dt * 6;
    } else {
      gk.vx *= 0.8;
      gk.vz *= 0.8;
      gk.animState = 'idle';
    }
    gk.facing = Math.atan2(b.z - gk.z, b.x - gk.x);
    this._integratePlayerPos(gk, dt);
    this._checkGoalkeeperSave(gk);
  }

  _predictGoalLineIntercept(targetX, ownDir) {
    const b = this.ball;
    let x = b.x, y = b.y, z = b.z;
    let vx = b.vx, vy = b.vy, vz = b.vz;
    const stepDt = 0.05;
    for (let i = 1; i <= 28; i++) {
      const prevX = x;
      // Simplified aerodynamic + Magnus forward prediction
      const drag = Math.exp(-AIR_DRAG * stepDt);
      const magAx = b.spinY * vz * MAGNUS_COEFF;
      const magAz = -b.spinY * vx * MAGNUS_COEFF;
      vx = (vx + magAx * stepDt) * drag;
      vz = (vz + magAz * stepDt) * drag;
      vy -= GRAVITY * stepDt;
      x += vx * stepDt;
      y += vy * stepDt;
      z += vz * stepDt;
      if (y < BALL_RADIUS) {
        y = BALL_RADIUS;
        vy = Math.abs(vy) * 0.55;
      }
      // Check crossing targetX plane
      if ((ownDir > 0 && prevX >= targetX && x <= targetX) || (ownDir < 0 && prevX <= targetX && x >= targetX)) {
        return { x: targetX, y, z, t: i * stepDt };
      }
    }
    return null;
  }

  _checkGoalkeeperSave(gk) {
    const b = this.ball;
    if (b.kickCooldown > 0 && b.lastTouchPlayerId === gk.id) return;
    if (b.ownerId !== null && b.ownerId === gk.id) return;

    const d = hypot2(b.x - gk.x, b.z - gk.z);
    const reachHoriz = gk.animState === 'dive' ? 1.85 : 1.25;
    const reachHeight = gk.animState === 'dive' ? 2.45 : 2.15;

    if (d <= reachHoriz && b.y <= reachHeight) {
      // Disarm opposing striker if GK dives at feet
      const prevOwner = this.getPlayer(b.ownerId);
      if (prevOwner && prevOwner.team !== gk.team) {
        prevOwner.stunTimer = 0.5;
      }

      const shotSpeed = hypot2(b.vx, b.vz);
      if (shotSpeed > 23.5 || b.y > 1.75) {
        // Spectacular fingertip parry wide out of danger!
        const dir = this.attackDir(gk.team);
        const sideSign = b.z >= gk.z ? 1 : -1;
        this._launchBall(gk, dir * 10.5, 4.5, sideSign * 11.5, 0, 0, false);
        this.emitEvent('save', { kind: 'parry', gkName: gk.name });
        this.emitEvent('commentary', { text: `WHAT A SAVE by ${gk.name}! Tipped away from danger!` });
      } else {
        // Clean catch!
        b.ownerId = gk.id;
        b.vx = 0;
        b.vy = 0;
        b.vz = 0;
        b.isShot = false;
        b.lastTouchTeam = gk.team;
        b.lastTouchPlayerId = gk.id;
        gk.gkHoldTimer = 1.15;
        gk.animState = 'idle';
        this.teamControl[gk.team].activeId = gk.id;
        this.emitEvent('save', { kind: 'catch', gkName: gk.name });
      }
    }
  }

  _integratePlayerPos(p, dt) {
    const halfLen = this.cfg.length * 0.5 + 1.6;
    const halfWid = this.cfg.width * 0.5 + 1.6;
    p.x = clamp(p.x + p.vx * dt, -halfLen, halfLen);
    p.z = clamp(p.z + p.vz * dt, -halfWid, halfWid);
  }

  _resolvePlayerCollisions() {
    const minDist = PLAYER_RADIUS * 1.9;
    const n = this.players.length;
    for (let i = 0; i < n; i++) {
      const a = this.players[i];
      for (let j = i + 1; j < n; j++) {
        const b = this.players[j];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const dSq = dx * dx + dz * dz;
        if (dSq > 0.0001 && dSq < minDist * minDist) {
          const d = Math.sqrt(dSq);
          const overlap = (minDist - d) * 0.5;
          const nx = dx / d;
          const nz = dz / d;
          a.x -= nx * overlap;
          a.z -= nz * overlap;
          b.x += nx * overlap;
          b.z += nz * overlap;
        }
      }
    }
  }

  _updateBallControlAndInterceptions() {
    const b = this.ball;
    if (b.ownerId !== null) return;

    // Check if any outfield player captures/intercepts the free ball
    let bestCapturer = null;
    let bestDist = Infinity;

    for (const p of this.players) {
      if (p.role === 'GK' || p.stunTimer > 0) continue;
      if (b.kickCooldown > 0 && b.lastTouchPlayerId === p.id) continue;

      const d = hypot2(b.x - p.x, b.z - p.z);
      const maxReach = 1.12;
      const maxHeight = 1.75; // allows chest traps & headers!
      if (d <= maxReach && b.y <= maxHeight) {
        // Fast screaming shots shouldn't magnetize softly onto distant feet unless very close
        const ballSpeed = hypot2(b.vx, b.vz);
        if (ballSpeed > 22 && d > 0.72) continue;

        if (d < bestDist) {
          bestDist = d;
          bestCapturer = p;
        }
      }
    }

    if (bestCapturer) {
      const tc = this.teamControl[bestCapturer.team];

      // Check buffered first-time volley / one-touch pass!
      if (this.humanTeams.has(bestCapturer.team) && tc.activeId === bestCapturer.id && tc.bufferedKick) {
        const buf = tc.bufferedKick;
        tc.bufferedKick = null;
        b.ownerId = bestCapturer.id;
        this._dispatchKick(bestCapturer, buf.action, buf.dirX, buf.dirZ, buf.power, buf.finesse);
        return;
      }

      // Take smooth controlled possession
      b.ownerId = bestCapturer.id;
      b.vx = 0;
      b.vy = 0;
      b.vz = 0;
      b.spinX = 0;
      b.spinY = 0;
      b.isShot = false;
      b.targetPlayerId = null;
      b.prevTouchPlayerId = b.lastTouchPlayerId !== bestCapturer.id ? b.lastTouchPlayerId : b.prevTouchPlayerId;
      b.lastTouchTeam = bestCapturer.team;
      b.lastTouchPlayerId = bestCapturer.id;
      tc.activeId = bestCapturer.id;
      this.emitEvent('touch', {});
    }
  }

  _updateDribbleBall(dt) {
    const b = this.ball;
    const p = this.getPlayer(b.ownerId);
    if (!p) {
      b.ownerId = null;
      return;
    }

    const speed = hypot2(p.vx, p.vz);
    if (p.role === 'GK') {
      // GK holds ball securely in hands
      b.x = p.x + Math.cos(p.facing) * 0.55;
      b.z = p.z + Math.sin(p.facing) * 0.55;
      b.y = 1.12;
      return;
    }

    // Soft-tethered FIFA/eFootball dribble feel tuned by individual playing style!
    const st = PLAY_STYLES[p.style] || PLAY_STYLES.power_athlete;
    p.dribblePhase += dt * (3.5 + speed * 1.35 * st.strideFreq);
    const tapPulse = Math.max(0, Math.sin(p.dribblePhase)) * (speed > 7.5 ? 0.34 : 0.14) * st.dribbleTightness;
    const offset = (0.64 + (speed / 10.5) * 0.34 * st.dribbleTightness) + tapPulse;

    const targetX = p.x + Math.cos(p.facing) * offset;
    const targetZ = p.z + Math.sin(p.facing) * offset;

    const lerpAmt = 1 - Math.exp(-22 * dt);
    b.x += (targetX - b.x) * lerpAmt;
    b.z += (targetZ - b.z) * lerpAmt;
    b.y = BALL_RADIUS + tapPulse * 0.12;
    b.vx = p.vx;
    b.vz = p.vz;
    b.spinX = speed * 2.2;

    // Check if dribbling player accidentally ran out of bounds
    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;
    if (Math.abs(b.z) > halfWid + 0.15) {
      this._setupSetPiece('THROW_IN', 1 - p.team, clamp(b.x, -halfLen + 2, halfLen - 2), Math.sign(b.z) * halfWid);
    } else if (Math.abs(b.x) > halfLen + 0.15) {
      this._handleEndlineCross();
    }
  }

  _updateBallPhysics(dt, inGoalCelebration) {
    const b = this.ball;

    // Aerodynamic Drag + Magnus Curve Force (spinY x velocity)
    const drag = Math.exp(-AIR_DRAG * dt);
    const magAx = b.spinY * b.vz * MAGNUS_COEFF;
    const magAz = -b.spinY * b.vx * MAGNUS_COEFF;
    b.vx = (b.vx + magAx * dt) * drag;
    b.vz = (b.vz + magAz * dt) * drag;
    b.vy -= GRAVITY * dt;

    // Spin decay
    b.spinY *= Math.exp(-0.75 * dt);
    b.spinX *= Math.exp(-0.9 * dt);

    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.z += b.vz * dt;

    // Ground bounce & grass friction
    if (b.y <= BALL_RADIUS) {
      b.y = BALL_RADIUS;
      if (Math.abs(b.vy) > 1.4) {
        b.vy = -b.vy * 0.56;
        // Topspin kicks forward on bounce
        b.vx *= 0.92;
        b.vz *= 0.92;
      } else {
        b.vy = 0;
        const speed = hypot2(b.vx, b.vz);
        if (speed > 0.05) {
          const newSpeed = Math.max(0, speed - GRASS_FRICTION * dt);
          const ratio = newSpeed / speed;
          b.vx *= ratio;
          b.vz *= ratio;
        } else {
          b.vx = 0;
          b.vz = 0;
        }
      }
    }

    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;
    const goalHalfW = this.cfg.goalWidth * 0.5;
    const goalH = this.cfg.goalHeight;
    const goalDepth = this.cfg.goalDepth;

    // Inside goal net damping (during goal celebration!)
    if (inGoalCelebration) {
      const signX = Math.sign(b.x) || 1;
      const backNetX = signX * (halfLen + goalDepth - BALL_RADIUS);
      if (Math.abs(b.x) > Math.abs(backNetX)) {
        b.x = backNetX;
        b.vx = -b.vx * 0.22;
        b.netRipple = 1.0;
      }
      if (Math.abs(b.z) > goalHalfW - BALL_RADIUS) {
        b.z = Math.sign(b.z) * (goalHalfW - BALL_RADIUS);
        b.vz = -b.vz * 0.25;
        b.netRipple = 1.0;
      }
      if (b.y > goalH - BALL_RADIUS) {
        b.y = goalH - BALL_RADIUS;
        b.vy = -Math.abs(b.vy) * 0.25;
      }
      return;
    }

    // Check Goalpost & Crossbar collisions at both ends
    if (Math.abs(b.x) >= halfLen - BALL_RADIUS - POST_RADIUS && Math.abs(b.x) <= halfLen + BALL_RADIUS + POST_RADIUS) {
      const inWidth = Math.abs(b.z) <= goalHalfW + POST_RADIUS + BALL_RADIUS;
      const nearPost = Math.abs(Math.abs(b.z) - goalHalfW) <= POST_RADIUS + BALL_RADIUS && b.y <= goalH + POST_RADIUS;
      const nearCrossbar = inWidth && Math.abs(b.y - goalH) <= POST_RADIUS + BALL_RADIUS;

      if (nearPost) {
        b.vx = -b.vx * 0.72;
        b.vz += (b.z > 0 ? -1 : 1) * 3.5;
        b.x = Math.sign(b.x) * (halfLen - BALL_RADIUS - POST_RADIUS - 0.02);
        this.emitEvent('post', {});
        this.emitEvent('commentary', { text: `OFF THE POST! So close!` });
        return;
      }
      if (nearCrossbar) {
        b.vx = -b.vx * 0.68;
        b.vy = Math.abs(b.vy) * 0.6 + 2.5;
        b.x = Math.sign(b.x) * (halfLen - BALL_RADIUS - POST_RADIUS - 0.02);
        this.emitEvent('post', {});
        this.emitEvent('commentary', { text: `CLANG! Rattles the crossbar!` });
        return;
      }
    }

    // Check Endline / Goal!
    if (Math.abs(b.x) > halfLen + BALL_RADIUS * 0.45) {
      this._handleEndlineCross();
      return;
    }

    // Check Sidelines -> Throw-in
    if (Math.abs(b.z) > halfWid + BALL_RADIUS) {
      const awardTeam = 1 - b.lastTouchTeam;
      this._setupSetPiece('THROW_IN', awardTeam, clamp(b.x, -halfLen + 2, halfLen - 2), Math.sign(b.z) * halfWid);
    }
  }

  _handleEndlineCross() {
    const b = this.ball;
    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;
    const goalHalfW = this.cfg.goalWidth * 0.5;
    const goalH = this.cfg.goalHeight;

    // Did it enter the goal mouth?
    if (Math.abs(b.z) < goalHalfW - BALL_RADIUS * 0.15 && b.y < goalH - BALL_RADIUS * 0.1) {
      // Determine which team defended this goal
      const goalSideSign = Math.sign(b.x);
      const defendingTeam = this.ownGoalX(0) * goalSideSign > 0 ? 0 : 1;
      const scoringTeam = 1 - defendingTeam;

      this.score[scoringTeam]++;
      this.phase = 'GOAL';
      this.phaseTimer = 3.6;
      b.ownerId = null;
      b.netRipple = 1.0;

      const lastPlayer = this.getPlayer(b.lastTouchPlayerId);
      const prevPlayer = this.getPlayer(b.prevTouchPlayerId);
      const isOwnGoal = lastPlayer && lastPlayer.team !== scoringTeam;
      const scorer = lastPlayer || this.getTeamPlayers(scoringTeam)[this.cfg.playersPerTeam - 1];
      const assist = !isOwnGoal && prevPlayer && prevPlayer.team === scoringTeam && prevPlayer.id !== scorer.id ? prevPlayer : null;
      const shotSpeedKmh = Math.round(hypot2(b.vx, b.vz) * 3.6);
      scorer.animTimer = 0;

      this.lastGoalInfo = {
        team: scoringTeam,
        teamName: this.teams[scoringTeam].name,
        shortName: this.teams[scoringTeam].shortName,
        scorerId: scorer.id,
        scorerName: scorer.name,
        scorerNumber: scorer.number,
        celebration: scorer.celebration,
        celebrationLabel: CELEBRATION_LABELS[scorer.celebration] || '',
        assistName: assist ? assist.name : null,
        isOwnGoal,
        minute: `${this.getDisplayMinutes() + 1}'`,
        speedKmh: clamp(shotSpeedKmh, 38, 134),
      };

      this.emitEvent('goal', this.lastGoalInfo);
      this.emitEvent('commentary', {
        text: isOwnGoal
          ? `OWN GOAL! Unfortunate deflection off ${scorer.name}!`
          : `GOOOAL! ${scorer.name} (#${scorer.number}) fires it home for ${this.teams[scoringTeam].name}!`,
      });
      return;
    }

    // Missed shot / out over endline -> Corner Kick or Goal Kick
    const endSign = Math.sign(b.x);
    const defendingTeam = this.ownGoalX(0) * endSign > 0 ? 0 : 1;
    if (b.lastTouchTeam === defendingTeam) {
      // Corner Kick for attacking team
      const cornerZ = b.z >= 0 ? halfWid - 0.6 : -halfWid + 0.6;
      const cornerX = endSign * (halfLen - 0.6);
      this._setupSetPiece('CORNER', 1 - defendingTeam, cornerX, cornerZ);
    } else {
      // Goal Kick for defending team
      const gkX = endSign * (halfLen - 4.8);
      const gkZ = b.z >= 0 ? 2.5 : -2.5;
      this._setupSetPiece('GOAL_KICK', defendingTeam, gkX, gkZ);
    }
  }

  getSnapshot(includeEvents = true) {
    const totalPoss = this.stats.possessionTicks[0] + this.stats.possessionTicks[1];
    const poss0 = Math.round((this.stats.possessionTicks[0] / totalPoss) * 100);

    return {
      format: this.format,
      pitch: {
        length: this.cfg.length,
        width: this.cfg.width,
        goalWidth: this.cfg.goalWidth,
        goalHeight: this.cfg.goalHeight,
        goalDepth: this.cfg.goalDepth,
        penaltyDepth: this.cfg.penaltyDepth,
        penaltyWidth: this.cfg.penaltyWidth,
        centerRadius: this.cfg.centerRadius,
      },
      phase: this.phase,
      paused: this.paused,
      half: this.half,
      clock: this.getClockString(),
      score: [this.score[0], this.score[1]],
      teams: [
        {
          name: this.teams[0].name,
          shortName: this.teams[0].shortName,
          primaryColor: this.teams[0].primaryColor,
          secondaryColor: this.teams[0].secondaryColor,
          shortsColor: this.teams[0].shortsColor,
          gkColor: this.teams[0].gkColor,
        },
        {
          name: this.teams[1].name,
          shortName: this.teams[1].shortName,
          primaryColor: this.teams[1].primaryColor,
          secondaryColor: this.teams[1].secondaryColor,
          shortsColor: this.teams[1].shortsColor,
          gkColor: this.teams[1].gkColor,
        },
      ],
      control: [
        {
          activeId: this.teamControl[0].activeId,
          nextSwitchId: this.teamControl[0].nextSwitchId,
          chargeAction: this.teamControl[0].chargeAction,
          charge: clamp(this.teamControl[0].chargeTime / 0.65, 0, 1),
        },
        {
          activeId: this.teamControl[1].activeId,
          nextSwitchId: this.teamControl[1].nextSwitchId,
          chargeAction: this.teamControl[1].chargeAction,
          charge: clamp(this.teamControl[1].chargeTime / 0.65, 0, 1),
        },
      ],
      ball: {
        x: +this.ball.x.toFixed(3),
        y: +this.ball.y.toFixed(3),
        z: +this.ball.z.toFixed(3),
        vx: +this.ball.vx.toFixed(2),
        vy: +this.ball.vy.toFixed(2),
        vz: +this.ball.vz.toFixed(2),
        spinY: +this.ball.spinY.toFixed(2),
        ownerId: this.ball.ownerId,
        netRipple: +this.ball.netRipple.toFixed(2),
      },
      players: this.players.map((p) => ({
        id: p.id,
        team: p.team,
        role: p.role,
        name: p.name,
        number: p.number,
        x: +p.x.toFixed(2),
        z: +p.z.toFixed(2),
        vx: +p.vx.toFixed(2),
        vz: +p.vz.toFixed(2),
        facing: +p.facing.toFixed(2),
        stamina: +p.stamina.toFixed(2),
        anim: p.animState,
        animT: +p.animTimer.toFixed(2),
        diveZ: p.diveDirZ,
        diveY: +p.diveDirY.toFixed(2),
        seed: p.appearanceSeed,
        style: p.style,
        celeb: p.celebration,
        h: p.height,
        b: p.build,
        skin: p.skin,
        hair: p.hair,
        hairC: p.hairColor,
        beard: p.beard,
        bootC: p.bootColor,
      })),
      lastGoal: this.lastGoalInfo,
      stats: {
        possession: [poss0, 100 - poss0],
        shots: this.stats.shots,
        shotsOnTarget: this.stats.shotsOnTarget,
        passes: this.stats.passes,
        tackles: this.stats.tackles,
      },
      events: includeEvents ? this.consumeEvents() : [],
    };
  }
}
