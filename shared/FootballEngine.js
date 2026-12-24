import { FORMAT_CONFIGS, PLAY_STYLES, CELEBRATION_LABELS, sanitizeTeam } from './presets.js';
import {
  PHYS,
  clamp,
  safeNum,
  hypot2,
  sanitizeBallState,
  stepBallSubstepped,
  solveGroundPass,
  solveLoftedPass,
  solveBallisticShotToPlane,
  predictGoalPlaneIntercept,
  predictPassInterceptPoint,
} from './BallPhysics.js';

const BALL_RADIUS = PHYS.BALL_RADIUS;
const PLAYER_RADIUS = PHYS.PLAYER_RADIUS;
const POST_RADIUS = PHYS.POST_RADIUS;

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

function normAngleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function hexColorDist(hexA, hexB) {
  const parse = (h) => {
    const clean = String(h || '#000000').replace('#', '');
    return [
      parseInt(clean.slice(0, 2), 16) || 0,
      parseInt(clean.slice(2, 4), 16) || 0,
      parseInt(clean.slice(4, 6), 16) || 0,
    ];
  };
  const [r1, g1, b1] = parse(hexA);
  const [r2, g2, b2] = parse(hexB);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

// Authentic Away Alternate Clash Kit: prevents similar kits (e.g. Royal Blue vs Violet) from clashing!
export function resolveKitClash(homeTeam, awayTeam) {
  if (hexColorDist(homeTeam.primaryColor, awayTeam.primaryColor) < 122) {
    const homeIsLight = hexColorDist(homeTeam.primaryColor, '#ffffff') < 160;
    return {
      ...awayTeam,
      primaryColor: homeIsLight ? '#111827' : '#f8fafc',
      secondaryColor: homeIsLight ? '#facc15' : '#0f172a',
      shortsColor: homeIsLight ? '#0f172a' : '#1e293b',
    };
  }
  return awayTeam;
}

export class FootballEngine {
  constructor(options = {}) {
    this.format = FORMAT_CONFIGS[options.format] ? options.format : '5v5';
    this.cfg = FORMAT_CONFIGS[this.format];
    this.halfDurationSec = clamp(Number(options.halfDurationSec) || 120, 45, 360);
    this.difficulty = DIFFICULTY_PARAMS[options.difficulty] ? options.difficulty : 'medium';
    this.diff = DIFFICULTY_PARAMS[this.difficulty];
    this.humanTeams = new Set(options.humanTeams || [0]);

    const t0 = sanitizeTeam(options.homeTeam, 0);
    const t1 = resolveKitClash(t0, sanitizeTeam(options.awayTeam, 1));
    this.teams = [t0, t1];

    this.score = [0, 0];
    this.half = 1;
    this.halfClock = 0;
    this.phase = 'KICKOFF';
    this.phaseTimer = 0.9;
    this.kickoffTeam = 0;
    this.setPieceTeam = 0;
    this.setPiecePos = { x: 0, z: 0 };
    this.setPieceTakerId = null;

    this.events = [];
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

    this.teamControl = [
      this._createTeamControl(0),
      this._createTeamControl(1),
    ];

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
      lastShooterId: null,
      lastShooterTeam: -1,
      kickCooldown: 0,
      gkPuntProtection: 0,
      passOriginId: null,
      passGraceTimer: 0,
      targetPlayerId: null,
      passTargetTimer: 0,
      passAssistTimer: 0,
      pendingOffsideId: null,
      pendingOffsideX: 0,
      pendingOffsideZ: 0,
      isShot: false,
      shotTeam: -1,
      netRipple: 0,
      firstTouchTimer: 0,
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
      passPreviewId: null,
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
      chargeAction: null,
      chargeTime: 0,
      bufferedKick: null,
      waitReleaseAfterRestart: false,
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
          foot: info.foot || 'R',
          weakFoot: info.weakFoot || 4,
          strength: info.strength || 78,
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
          animState: 'idle',
          animTimer: 0,
          stunTimer: 0,
          tackleCooldown: 0,
          tackleHitDone: false,
          kickAnimTimer: 0,
          diveDirZ: 0,
          diveDirY: 0,
          gkHoldTimer: 0,
          gkReactTimer: 0,
          aiDecisionTimer: Math.random() * 0.2,
          aiRole: 'HOLD',
          dribblePhase: Math.random() * Math.PI * 2,
          dribbleTouchCooldown: 0,
          cutTimer: 0,
          appearanceSeed: (team * 31 + i * 17 + info.name.length * 7) % 1000,
        });
      }
    }
  }

  attackDir(team) {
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
    // Strict NaN-safe input sanitization
    tc.input.mx = clamp(safeNum(Number(input.mx), 0), -1, 1);
    tc.input.mz = clamp(safeNum(Number(input.mz), 0), -1, 1);
    tc.input.sprint = Boolean(input.sprint);
    tc.input.finesse = Boolean(input.finesse);
    tc.input.passBtn = Boolean(input.passBtn);
    tc.input.throughBtn = Boolean(input.throughBtn);
    tc.input.shootBtn = Boolean(input.shootBtn);
    tc.input.lobBtn = Boolean(input.lobBtn);
    if (typeof input.switchSeq === 'number' && Number.isFinite(input.switchSeq)) {
      tc.input.switchSeq = input.switchSeq;
    }
  }

  setPaused(flag) {
    this.paused = Boolean(flag);
  }

  _resetBall(x, z, y = BALL_RADIUS) {
    const b = this.ball;
    b.x = safeNum(x, 0);
    b.y = Math.max(BALL_RADIUS, safeNum(y, BALL_RADIUS));
    b.z = safeNum(z, 0);
    b.vx = 0;
    b.vy = 0;
    b.vz = 0;
    b.spinX = 0;
    b.spinY = 0;
    b.spinZ = 0;
    b.ownerId = null;
    b.kickCooldown = 0;
    b.gkPuntProtection = 0;
    b.passOriginId = null;
    b.passGraceTimer = 0;
    b.targetPlayerId = null;
    b.passTargetTimer = 0;
    b.passAssistTimer = 0;
    b.pendingOffsideId = null;
    b.isShot = false;
    b.shotTeam = -1;
    b.lastShooterId = null;
    b.lastShooterTeam = -1;
    b.netRipple = 0;
    b.firstTouchTimer = 0;
  }

  _setupKickoff(team) {
    this.phase = 'KICKOFF';
    this.kickoffTeam = team;
    this.setPieceTeam = team;
    this.phaseTimer = 1.0;
    this._resetBall(0, 0);

    const halfWid = this.cfg.width * 0.5;

    for (const p of this.players) {
      const dir = this.attackDir(p.team);
      const ownX = this.ownGoalX(p.team);
      let kx;
      let kz = p.fz * halfWid * 0.8;
      if (p.role === 'GK') {
        kx = ownX + dir * 2.4;
        kz = 0;
      } else {
        const clampedFx = Math.min(0.45, p.fx * 0.62);
        kx = ownX + dir * (clampedFx * this.cfg.length);
        if (p.team !== team) {
          const dCenter = hypot2(kx, kz);
          if (dCenter < this.cfg.centerRadius + 1.4) {
            kx = -dir * (this.cfg.centerRadius + 2.0);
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
      p.tackleHitDone = false;
      p.gkHoldTimer = 0;
      p.gkReactTimer = 0;
      p.gkFootControl = false;
      p.kickAnimTimer = 0;
      p.aiRole = p.role === 'GK' ? 'GK' : 'HOLD';
    }

    const kickTeamPlayers = this.getTeamPlayers(team);
    const striker = kickTeamPlayers[kickTeamPlayers.length - 1];
    const dir = this.attackDir(team);
    striker.x = -dir * 0.72;
    striker.z = 0;
    striker.facing = dir > 0 ? 0 : Math.PI;
    this.ball.ownerId = striker.id;
    this.ball.lastTouchTeam = team;
    this.ball.lastTouchPlayerId = striker.id;
    this.ball.prevTouchPlayerId = null;
    this.setPieceTakerId = striker.id;

    for (let t = 0; t < 2; t++) {
      const players = this.getTeamPlayers(t);
      this.teamControl[t].activeId = t === team ? striker.id : players[players.length - 1].id;
      this.teamControl[t].chargeAction = null;
      this.teamControl[t].chargeTime = 0;
      this.teamControl[t].bufferedKick = null;
    }

    this.emitEvent('whistle', { kind: 'kickoff' });
    this.emitEvent('commentary', {
      text: this.half === 1 && this.halfClock < 1
        ? `Kick-off! ${this.teams[0].name} vs ${this.teams[1].name}!`
        : `${this.teams[team].name} gets play back underway.`,
    });
  }

  _setupSetPiece(type, team, rawX, rawZ) {
    this.phase = type;
    this.setPieceTeam = team;
    this.phaseTimer = 0.85;

    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;
    // Clamp ball safely inside pitch geometry so restart NEVER immediately re-triggers out-of-bounds!
    const x = clamp(rawX, -halfLen + 0.55, halfLen - 0.55);
    const z = clamp(rawZ, -halfWid + 0.45, halfWid - 0.45);
    this.setPiecePos = { x, z };
    this._resetBall(x, z, type === 'THROW_IN' ? 1.52 : BALL_RADIUS);

    const takers = this.getTeamPlayers(team);
    let taker;
    if (type === 'GOAL_KICK') {
      taker = takers[0];
    } else {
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
    if (type === 'GOAL_KICK') {
      taker.x = clamp(x - dir * 0.75, -halfLen + 1.2, halfLen - 1.2);
      taker.z = z;
      taker.facing = dir > 0 ? 0 : Math.PI;
    } else if (type === 'THROW_IN') {
      taker.x = x;
      taker.z = Math.sign(rawZ || 1) * (halfWid + 0.35);
      taker.facing = rawZ >= 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
    } else if (type === 'FREE_KICK') {
      taker.x = clamp(x - dir * 0.72, -halfLen + 1.2, halfLen - 1.2);
      taker.z = z;
      taker.facing = dir > 0 ? 0 : Math.PI;
    } else {
      // Corner kick
      taker.x = clamp(x + Math.sign(x || 1) * 0.45, -halfLen - 0.3, halfLen + 0.3);
      taker.z = clamp(z + Math.sign(z || 1) * 0.45, -halfWid - 0.3, halfWid + 0.3);
      taker.facing = Math.atan2(-z, -x);
    }

    taker.vx = 0;
    taker.vz = 0;
    taker.stunTimer = 0;
    taker.animState = 'idle';

    this.setPieceTakerId = taker.id;
    this.ball.ownerId = taker.id;
    this.ball.lastTouchTeam = team;
    this.ball.lastTouchPlayerId = taker.id;
    this.teamControl[team].activeId = taker.id;
    this.teamControl[team].chargeAction = null;
    this.teamControl[team].chargeTime = 0;
    this.teamControl[team].bufferedKick = null;

    for (const p of this.players) {
      p.vx = 0;
      p.vz = 0;
      p.stunTimer = 0;
      p.gkHoldTimer = 0;
      p.gkFootControl = false;
      p.tackleHitDone = false;
      p.animState = 'idle';
      p.aiRole = p.role === 'GK' ? 'GK' : 'HOLD';
      if (p.id === taker.id) continue;

      if (type === 'CORNER') {
        const boxX = x - dir * (this.cfg.penaltyDepth * 0.52);
        if (p.role === 'GK') {
          p.x = this.ownGoalX(p.team) + this.attackDir(p.team) * 2.2;
          p.z = 0;
        } else if (p.team === team) {
          p.x = clamp(boxX + ((p.slotIndex % 3) - 1) * 2.5, -halfLen + 3.2, halfLen - 3.2);
          p.z = (p.slotIndex % 2 === 0 ? -1 : 1) * (2.2 + (p.slotIndex % 3) * 2.8);
        } else {
          p.x = clamp(boxX + dir * 1.4 + ((p.slotIndex % 3) - 1) * 2.2, -halfLen + 2.6, halfLen - 2.6);
          p.z = (p.slotIndex % 2 === 0 ? -1 : 1) * (1.8 + (p.slotIndex % 3) * 2.6);
        }
      } else if (type === 'GOAL_KICK') {
        const pDir = this.attackDir(p.team);
        const ownX = this.ownGoalX(p.team);
        if (p.role === 'GK') {
          p.x = ownX + pDir * 2.2;
          p.z = 0;
        } else {
          const factor = p.team === team ? 0.56 : 0.45;
          p.x = clamp(ownX + pDir * (p.fx * this.cfg.length * factor + 8), -halfLen + 5, halfLen - 5);
          p.z = p.fz * halfWid * 0.78;
        }
      } else if (type === 'THROW_IN' || type === 'FREE_KICK') {
        const minWall = type === 'FREE_KICK' ? 9.15 : 6.5;
        const d = hypot2(p.x - x, p.z - z);
        if (p.team !== team && d < minWall) {
          const ang = d > 0.01 ? Math.atan2(p.z - z, p.x - x) : (dir > 0 ? 0 : Math.PI);
          p.x = clamp(x + Math.cos(ang) * (minWall + 0.5), -halfLen + 2, halfLen - 2);
          p.z = clamp(z + Math.sin(ang) * (minWall + 0.5), -halfWid + 2, halfWid - 2);
        } else if (p.team === team && d < 2.2) {
          // Keep teammates from overlapping the set-piece taker!
          const ang = d > 0.01 ? Math.atan2(p.z - z, p.x - x) : Math.PI * 0.5;
          p.x = clamp(x + Math.cos(ang) * 2.6, -halfLen + 2, halfLen - 2);
          p.z = clamp(z + Math.sin(ang) * 2.6, -halfWid + 2, halfWid - 2);
        }
      }
    }

    this._resolvePlayerCollisions();

    const label =
      type === 'CORNER'
        ? 'Corner Kick'
        : type === 'GOAL_KICK'
        ? 'Goal Kick'
        : type === 'FREE_KICK'
        ? 'Free Kick'
        : 'Throw-In';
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
    dt = clamp(safeNum(dt, 1 / 60), 0.0001, 0.05);
    this.tickCount++;
    this.simTime += dt;

    // Half-time break (authentic +28% player stamina recovery!)
    if (this.phase === 'HALFTIME') {
      this.phaseTimer -= dt;
      if (this.phaseTimer <= 0) {
        this.half = 2;
        this.halfClock = 0;
        for (const p of this.players) {
          p.stamina = Math.min(1.0, p.stamina + 0.28);
        }
        this._setupKickoff(1);
      }
      return;
    }

    // Goal celebration (Individual Legend Choreography + Live Teammate & Opponent Reactions!)
    if (this.phase === 'GOAL') {
      this.phaseTimer -= dt;
      const ballDt = this.phaseTimer > 2.6 ? dt * 0.42 : dt;
      const goalEvs = stepBallSubstepped(this.ball, ballDt, this.cfg, { checkGoalFrame: true, inGoalNet: true });
      for (const ev of goalEvs) {
        if (ev.type === 'net') this.emitEvent('net', { speed: ev.speed });
      }

      const halfLen = this.cfg.length * 0.5;
      const halfWid = this.cfg.width * 0.5;
      const scoringTeam = this.lastGoalInfo ? this.lastGoalInfo.team : 0;
      const celebHero =
        this.lastGoalInfo && !this.lastGoalInfo.isOwnGoal
          ? this.getPlayer(this.lastGoalInfo.scorerId)
          : this.getTeamPlayers(scoringTeam).slice(-1)[0];

      const idleDecay = Math.exp(-8 * dt);
      for (const p of this.players) {
        if (celebHero && p.id === celebHero.id) {
          p.animState = 'celebrate';
          p.animTimer += dt;
          const celeb = p.celebration;
          const ct = p.animTimer;
          let moveSpd = 4.2;
          if (celeb === 'siuuu') {
            moveSpd = ct < 0.72 ? 5.8 : ct < 1.15 ? 2.4 : 0.0;
          } else if (celeb === 'arms_crossed') {
            moveSpd = ct < 0.65 ? 5.2 : 0.0;
          } else if (celeb === 'knee_slide') {
            moveSpd = ct < 0.55 ? 6.4 : ct < 1.65 ? 5.5 * Math.max(0, 1 - (ct - 0.55) / 1.1) : 0.0;
          } else if (celeb === 'samba') {
            moveSpd = ct < 0.5 ? 3.2 : 0.4;
          } else if (celeb === 'sky_point') {
            moveSpd = 3.1;
          } else if (celeb === 'airplane') {
            moveSpd = 5.4;
          } else {
            moveSpd = ct < 0.6 ? 3.5 : 0.6;
          }

          if (moveSpd > 0.05) {
            const targetZ = p.z >= 0 ? this.cfg.width * 0.34 : -this.cfg.width * 0.34;
            const dz = targetZ - p.z;
            const dx = -this.attackDir(p.team) * 4.5;
            const len = hypot2(dx, dz) || 1;
            p.vx = (dx / len) * moveSpd;
            p.vz = (dz / len) * moveSpd;
            this._integratePlayerPos(p, dt);
            p.x = clamp(p.x, -halfLen + 2.0, halfLen - 2.0);
            p.z = clamp(p.z, -halfWid + 2.0, halfWid - 2.0);
            p.facing = Math.atan2(p.vz, p.vx);
          } else {
            p.vx *= idleDecay;
            p.vz *= idleDecay;
          }
        } else if (p.team === scoringTeam && p.role !== 'GK' && celebHero) {
          // Teammates jog toward scorer pumping fists in celebration!
          const dx = celebHero.x - p.x;
          const dz = celebHero.z - p.z;
          const dist = hypot2(dx, dz);
          if (dist > 3.2 && dist < 24) {
            p.vx = (dx / dist) * 4.0;
            p.vz = (dz / dist) * 4.0;
            this._integratePlayerPos(p, dt);
            p.facing = Math.atan2(p.vz, p.vx);
          } else {
            p.vx *= idleDecay;
            p.vz *= idleDecay;
          }
          p.animState = 'celebrate_mate';
          p.animTimer += dt;
        } else {
          p.vx *= idleDecay;
          p.vz *= idleDecay;
          p.animState = p.team !== scoringTeam ? 'dejected' : 'idle';
          p.animTimer += dt;
        }
      }
      if (this.phaseTimer <= 0) {
        this._setupKickoff(1 - this.lastGoalInfo.team);
      }
      return;
    }

    // Kickoff / Set Piece restart (Ball stays strictly clamped inside pitch lines!)
    if (
      this.phase === 'KICKOFF' ||
      this.phase === 'THROW_IN' ||
      this.phase === 'CORNER' ||
      this.phase === 'GOAL_KICK' ||
      this.phase === 'FREE_KICK'
    ) {
      this.phaseTimer -= dt;
      const team = this.setPieceTeam;
      const taker = this.getPlayer(this.setPieceTakerId);
      const tc = this.teamControl[team];

      if (taker) {
        // Keep ball strictly on the set-piece spot (never swung outside touchline by facing!)
        this.ball.x = this.setPiecePos.x;
        this.ball.z = this.setPiecePos.z;
        this.ball.y = this.phase === 'THROW_IN' ? 1.52 : BALL_RADIUS;

        if (this.humanTeams.has(team)) {
          const inp = tc.input;
          const stickMag = hypot2(inp.mx, inp.mz);
          if (stickMag > 0.15) {
            // Clamp set-piece aim into the field of play so you can't accidentally throw straight out!
            let aimX = inp.mx;
            let aimZ = inp.mz;
            if (this.phase === 'THROW_IN') {
              if (this.setPiecePos.z > 0 && aimZ > -0.15) aimZ = -0.35;
              if (this.setPiecePos.z < 0 && aimZ < 0.15) aimZ = 0.35;
            } else if (this.phase === 'CORNER') {
              if (this.setPiecePos.x > 0 && aimX > -0.1) aimX = -0.25;
              if (this.setPiecePos.x < 0 && aimX < 0.1) aimX = 0.25;
              if (this.setPiecePos.z > 0 && aimZ > -0.1) aimZ = -0.35;
              if (this.setPiecePos.z < 0 && aimZ < 0.1) aimZ = 0.35;
            }
            taker.facing = Math.atan2(aimZ, aimX);
          }
          // Live cyan Pass Target preview ring during Kickoffs, Throw-Ins, Free Kicks & Goal Kicks!
          const dir = this.attackDir(team);
          const preAx = this.phase === 'KICKOFF' && stickMag <= 0.15 ? -dir : Math.cos(taker.facing);
          const preAz = this.phase === 'KICKOFF' && stickMag <= 0.15 ? 0.15 : Math.sin(taker.facing);
          const preMate = this._findBestPassTarget(taker, preAx, preAz, 0.42, false);
          tc.passPreviewId = preMate ? preMate.id : null;
          this.teamControl[1 - team].passPreviewId = null;

          const pressedAny = inp.passBtn || inp.throughBtn || inp.shootBtn || inp.lobBtn;
          const movedKickoff = this.phase === 'KICKOFF' && stickMag > 0.45 && this.phaseTimer <= 0.35;
          if (this.phaseTimer <= 0.25 && (pressedAny || movedKickoff)) {
            this._executeSetPieceRestart(taker, tc);
          } else if (this.phaseTimer < -4.2) {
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
    if (this.ball.gkPuntProtection > 0) this.ball.gkPuntProtection = Math.max(0, this.ball.gkPuntProtection - dt);
    if (this.ball.passGraceTimer > 0) this.ball.passGraceTimer = Math.max(0, this.ball.passGraceTimer - dt);
    if (this.ball.firstTouchTimer > 0) this.ball.firstTouchTimer = Math.max(0, this.ball.firstTouchTimer - dt);
    if (this.ball.netRipple > 0) this.ball.netRipple = Math.max(0, this.ball.netRipple - dt * 1.4);
    if (this.ball.passTargetTimer > 0) {
      this.ball.passTargetTimer -= dt;
      if (this.ball.passTargetTimer <= 0) {
        this.ball.targetPlayerId = null;
      }
    }
    if (this.ball.passAssistTimer > 0) {
      this.ball.passAssistTimer = Math.max(0, this.ball.passAssistTimer - dt);
    }

    const owner = this.getPlayer(this.ball.ownerId);
    if (owner) {
      this.stats.possessionTicks[owner.team]++;
    }

    // 1. Update human control & inputs
    for (let t = 0; t < 2; t++) {
      this._updateTeamControl(t, dt);
    }

    // 2. Assign non-swarming tactical AI roles
    this._assignTacticalRoles(0);
    this._assignTacticalRoles(1);

    // 3. Update every player's movement, stamina, active slide tackles, & animations
    for (const p of this.players) {
      this._updatePlayer(p, dt);
    }

    // 4. Multi-pass player-player collisions (with physical impulse + goalpost solid bounds)
    this._resolvePlayerCollisions();

    // 5. Substepped 3D Ball Physics + Swept Interceptions/Saves/Deflections/Goal Checks
    if (this.ball.ownerId === null) {
      this._updateFreeBallSubstepped(dt);
    } else {
      this._updateDribbleBall(dt);
    }

    // 6. Half-time / Full-time check
    if (this.phase === 'PLAY' && this.halfClock >= this.halfDurationSec) {
      const dangerousShot = this.ball.isShot && Math.abs(this.ball.x) > this.cfg.length * 0.28;
      if (!dangerousShot || this.halfClock >= this.halfDurationSec + 3.5) {
        if (this.half === 1) {
          this.phase = 'HALFTIME';
          this.phaseTimer = 4.2;
          for (let t = 0; t < 2; t++) {
            this.teamControl[t].chargeAction = null;
            this.teamControl[t].chargeTime = 0;
            this.teamControl[t].bufferedKick = null;
            this.teamControl[t].passPreviewId = null;
          }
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
    let aimX = !isAuto && hypot2(inp.mx, inp.mz) > 0.2 ? inp.mx : Math.cos(taker.facing);
    let aimZ = !isAuto && hypot2(inp.mx, inp.mz) > 0.2 ? inp.mz : Math.sin(taker.facing);

    // Guarantee restart aims strictly inward into the pitch!
    if (prevPhase === 'THROW_IN') {
      if (this.setPiecePos.z > 0 && aimZ > -0.15) aimZ = -0.5;
      if (this.setPiecePos.z < 0 && aimZ < 0.15) aimZ = 0.5;
    } else if (prevPhase === 'CORNER') {
      if (this.setPiecePos.x > 0 && aimX > -0.1) aimX = -0.3;
      if (this.setPiecePos.x < 0 && aimX < 0.1) aimX = 0.3;
      if (this.setPiecePos.z > 0 && aimZ > -0.1) aimZ = -0.6;
      if (this.setPiecePos.z < 0 && aimZ < 0.1) aimZ = 0.6;
    }

    if (prevPhase === 'KICKOFF') {
      if (isAuto || inp.passBtn || inp.throughBtn) {
        // Kickoff pass defaults safely BACKWARD to supporting teammate in own half (never straight to opponent!)
        const dir = this.attackDir(taker.team);
        const hasStickAim = !isAuto && hypot2(inp.mx, inp.mz) > 0.18;
        this._performPass(taker, hasStickAim ? aimX : -dir, hasStickAim ? aimZ : 0.18, 0.34, false, false);
      } else {
        this.ball.kickCooldown = 0.05;
      }
    } else if (prevPhase === 'CORNER') {
      const dir = this.attackDir(taker.team);
      const boxAimX = -dir * 0.35;
      const boxAimZ = this.setPiecePos.z > 0 ? -0.92 : 0.92;
      this._performLob(taker, isAuto ? boxAimX : aimX, isAuto ? boxAimZ : aimZ, 0.68, true, true);
    } else if (prevPhase === 'GOAL_KICK') {
      const dir = this.attackDir(taker.team);
      if (!isAuto && inp.passBtn) {
        this._performPass(taker, aimX, aimZ, 0.45, false, false, true);
      } else {
        this._performLob(taker, isAuto ? dir : aimX, isAuto ? (Math.random() - 0.5) * 0.45 : aimZ, 0.65, false, true);
      }
    } else if (prevPhase === 'THROW_IN') {
      this._performThrowIn(taker, aimX, aimZ, 0.45);
    } else if (prevPhase === 'FREE_KICK') {
      const distGoal = hypot2(this.oppGoalX(taker.team) - this.ball.x, this.ball.z);
      if (!isAuto && inp.shootBtn) {
        this._performShot(taker, aimX, aimZ, 0.72, inp.finesse, true);
      } else if (distGoal < 28 && (isAuto || inp.lobBtn)) {
        this._performShot(taker, aimX, aimZ, 0.68, true, true);
      } else if (!isAuto && inp.lobBtn) {
        this._performLob(taker, aimX, aimZ, 0.58, false, true);
      } else {
        this._performPass(taker, aimX, aimZ, 0.48, false, false, true);
      }
    }
    // Prevent held set-piece trigger button from firing a stray immediate kick/switch on frame 1 of PLAY!
    tc.prevBtns.passBtn = inp.passBtn;
    tc.prevBtns.throughBtn = inp.throughBtn;
    tc.prevBtns.shootBtn = inp.shootBtn;
    tc.prevBtns.lobBtn = inp.lobBtn;
    tc.waitReleaseAfterRestart = Boolean(inp.passBtn || inp.throughBtn || inp.shootBtn || inp.lobBtn);
    tc.chargeAction = null;
    tc.chargeTime = 0;
    tc.passPreviewId = null;
  }

  _updateTeamControl(teamId, dt) {
    const tc = this.teamControl[teamId];
    const owner = this.getPlayer(this.ball.ownerId);

    let active = this.getPlayer(tc.activeId);
    if (!active || active.team !== teamId) {
      active = this._findBestSwitchCandidate(teamId, null);
      tc.activeId = active.id;
    }

    if (owner && owner.team === teamId) {
      if (tc.activeId !== owner.id) {
        tc.activeId = owner.id;
        active = owner;
      }
    } else if (this.ball.ownerId === null && this.ball.targetPlayerId !== null && this.ball.lastTouchTeam === teamId) {
      const target = this.getPlayer(this.ball.targetPlayerId);
      if (target && target.team === teamId && target.role !== 'GK') {
        tc.activeId = target.id;
        active = target;
      }
    }

    const nextCand = this._findBestSwitchCandidate(teamId, active.id);
    tc.nextSwitchId = nextCand ? nextCand.id : null;

    if (!this.humanTeams.has(teamId)) return;

    const inp = tc.input;
    const prev = tc.prevBtns;

    if (inp.switchSeq !== prev.switchSeq && (!owner || owner.team !== teamId)) {
      if (nextCand) {
        tc.activeId = nextCand.id;
        active = nextCand;
      }
    }

    const weHaveBall = owner && owner.team === teamId;
    const distActiveBall = hypot2(this.ball.x - active.x, this.ball.z - active.z);
    const ballComingToActive =
      !owner &&
      (distActiveBall < 3.0 ||
        (distActiveBall < 12.0 && (this.ball.targetPlayerId === active.id || this.ball.lastTouchTeam === teamId)));

    // Compute live Pass Target preview ring whenever your player holds the ball!
    if (weHaveBall && owner.id === active.id) {
      const dirLen = hypot2(inp.mx, inp.mz);
      const ax = dirLen > 0.15 ? inp.mx / dirLen : Math.cos(active.facing);
      const az = dirLen > 0.15 ? inp.mz / dirLen : Math.sin(active.facing);
      const previewPower = tc.chargeAction ? clamp(tc.chargeTime / 0.82, 0.12, 1.0) : 0.32;
      const previewMate = this._findBestPassTarget(active, ax, az, previewPower, tc.chargeAction === 'through');
      tc.passPreviewId = previewMate ? previewMate.id : null;
    } else {
      tc.passPreviewId = null;
    }

    if (tc.bufferedKick && (this.simTime > tc.bufferedKick.expiresAt || this.ball.lastTouchTeam !== teamId)) {
      tc.bufferedKick = null;
    }

    // If user is still holding the button that triggered Kickoff/Throw-In/Corner, wait for clean release!
    const anyKickBtnDown = inp.passBtn || inp.throughBtn || inp.shootBtn || inp.lobBtn;
    if (tc.waitReleaseAfterRestart) {
      if (!anyKickBtnDown) {
        tc.waitReleaseAfterRestart = false;
      } else {
        prev.passBtn = inp.passBtn;
        prev.throughBtn = inp.throughBtn;
        prev.shootBtn = inp.shootBtn;
        prev.lobBtn = inp.lobBtn;
        prev.switchSeq = inp.switchSeq;
        return;
      }
    }

    if (weHaveBall || ballComingToActive) {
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
          tc.chargeTime = 0.05;
        } else {
          tc.chargeTime = Math.min(0.85, tc.chargeTime + dt);
        }
      } else if (tc.chargeAction) {
        // Precision FIFA/eFootball power curve (0.82s full charge -> easy to dial 20%, 55%, 80% power!)
        const rawNorm = clamp(tc.chargeTime / 0.82, 0.06, 1.0);
        const power = clamp(Math.pow(rawNorm, 1.08), 0.08, 1.0);
        const dirLen = hypot2(inp.mx, inp.mz);
        const dirX = dirLen > 0.15 ? inp.mx / dirLen : Math.cos(active.facing);
        const dirZ = dirLen > 0.15 ? inp.mz / dirLen : Math.sin(active.facing);

        if (owner && owner.id === active.id) {
          this._dispatchKick(active, tc.chargeAction, dirX, dirZ, power, inp.finesse);
        } else {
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
      // Cancel any stale charge & buffered kick when possession is lost!
      tc.chargeAction = null;
      tc.chargeTime = 0;
      if (owner && owner.team !== teamId) {
        tc.bufferedKick = null;
      }

      if (inp.passBtn && !prev.passBtn) {
        const best = this._findBestSwitchCandidate(teamId, null);
        if (best && best.id !== active.id) {
          tc.activeId = best.id;
          active = best;
        }
      }
      if (inp.shootBtn && !prev.shootBtn) {
        this._attemptTackle(active, false);
      }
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
      const goalSideBonus = Math.abs(p.x - ownX) < Math.abs(this.ball.x - ownX) ? -2.2 : 0;
      const stunPenalty = p.stunTimer > 0 ? 10.0 : 0;
      const score = distBall + goalSideBonus + stunPenalty;
      if (score < bestScore) {
        bestScore = score;
        best = p;
      }
    }
    return best || teamPlayers[1] || teamPlayers[0];
  }

  _dispatchKick(player, action, dirX, dirZ, power, finesse) {
    if (!player || player.stunTimer > 0) return;
    if (player.role === 'GK') {
      player.gkHoldTimer = 0;
    }
    if (action === 'pass') {
      this._performPass(player, dirX, dirZ, power, false, false);
    } else if (action === 'through') {
      this._performPass(player, dirX, dirZ, power, true, false);
    } else if (action === 'lob') {
      this._performLob(player, dirX, dirZ, power, false);
    } else if (action === 'shoot') {
      this._performShot(player, dirX, dirZ, power, finesse);
    }
  }

  _findBestPassTarget(player, ax, az, power, isThrough = false) {
    const teamPlayers = this.getTeamPlayers(player.team);
    // Power bar cleanly selects pass range: tap -> short 6-14m tiki-taka, full hold -> 30-46m driven switch!
    const desiredDist = isThrough ? 9 + power * 32 : 4.5 + power * 38;

    const scoreCandidate = (minDot) => {
      let bestTarget = null;
      let bestScore = -Infinity;
      for (const mate of teamPlayers) {
        if (mate.id === player.id) continue;
        const dx = mate.x - player.x;
        const dz = mate.z - player.z;
        const dist = hypot2(dx, dz);
        if (dist < 2.0 || dist > 62) continue;

        const dot = (dx / dist) * ax + (dz / dist) * az;
        if (dot < minDot) continue;

        // Penalize passing lanes directly blocked by an opposing defender
        let lanePenalty = 0;
        for (const opp of this.getTeamPlayers(1 - player.team)) {
          const odx = opp.x - player.x;
          const odz = opp.z - player.z;
          const proj = (odx * dx + odz * dz) / (dist * dist);
          if (proj > 0.12 && proj < 0.88) {
            const perp = Math.abs(odx * (-dz / dist) + odz * (dx / dist));
            if (perp < 1.35) lanePenalty += 0.50;
          }
        }

        // Stronger distance-match weighting when charging higher power so long holds bypass nearby players!
        const distWeight = 0.042 + power * 0.025;
        const distPenalty = Math.abs(dist - desiredDist) * distWeight;
        const forwardBonus = isThrough ? ((mate.x - player.x) * this.attackDir(player.team) > 0 ? 0.65 : -0.45) : 0;
        const gkAvoid = mate.role === 'GK' && isThrough ? -2.0 : 0;
        const score = dot * 3.25 - distPenalty + forwardBonus - lanePenalty + gkAvoid;
        if (score > bestScore) {
          bestScore = score;
          bestTarget = mate;
        }
      }
      return bestTarget;
    };

    // Pass 1: crisp intended aim cone (~±78 deg); Pass 2 fallback: wider cone (~±115 deg) so taps NEVER whiff into empty grass!
    return scoreCandidate(0.20) || scoreCandidate(-0.42);
  }

  // === REALISTIC PASSING PHYSICS (Exact Grass Energy Solver + Receiver Auto-Meet Assist!) ===
  _performPass(player, aimX, aimZ, power, isThrough = false, isThrow = false, preserveSpot = false) {
    if (isThrow) {
      this._performThrowIn(player, aimX, aimZ, power);
      return;
    }

    const desiredDist = isThrough ? 11 + power * 26 : 6.0 + power * 26;
    const aimLen = hypot2(aimX, aimZ) || 1;
    const ax = aimX / aimLen;
    const az = aimZ / aimLen;

    const bestTarget = this._findBestPassTarget(player, ax, az, power, isThrough);

    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;
    let tx, tz;
    if (bestTarget) {
      const rawDist = hypot2(bestTarget.x - player.x, bestTarget.z - player.z);
      const roughTime = clamp(rawDist / (13.5 + rawDist * 0.45 + power * 6.5), 0.14, 1.30);
      const leadMult = isThrough ? 0.94 : 0.46;
      const throughSpace = isThrough ? this.attackDir(player.team) * (2.6 + power * 5.2) : 0;
      tx = clamp(bestTarget.x + bestTarget.vx * roughTime * leadMult + throughSpace, -halfLen + 2.2, halfLen - 2.2);
      tz = clamp(bestTarget.z + bestTarget.vz * roughTime * leadMult, -halfWid + 1.8, halfWid - 1.8);
      this.ball.targetPlayerId = bestTarget.id;
      this.ball.passTargetTimer = clamp(roughTime + 0.95, 1.0, 2.5);
      this.ball.passAssistTimer = clamp(roughTime + 0.25, 0.35, 1.15);
    } else {
      tx = clamp(player.x + ax * desiredDist, -halfLen + 1.5, halfLen - 1.5);
      tz = clamp(player.z + az * desiredDist, -halfWid + 1.5, halfWid - 1.5);
      this.ball.targetPlayerId = null;
      this.ball.passTargetTimer = 0;
      this.ball.passAssistTimer = 0;
    }

    // Position ball cleanly at kicking foot contact point outside player's body (preserve exact set-piece spot!)
    const kickAngle = Math.atan2(tz - player.z, tx - player.x);
    if (!preserveSpot) this._placeBallAtKickFoot(player, kickAngle);

    const dx = tx - this.ball.x;
    const dz = tz - this.ball.z;
    const dist = Math.max(1.2, hypot2(dx, dz));
    const dirX = dx / dist;
    const dirZ = dz / dist;

    // Realistic body-turn penalty (off-balance 180° spin pass loses slight pace & adds subtle spread)
    const bodyTurn = Math.abs(normAngleDiff(kickAngle, player.facing));
    const balanceFactor = 1.0 - Math.max(0, bodyTurn - 1.2) * 0.08 * (1 - player.pass / 120);

    // Solve EXACT realistic grass rolling velocity + driven backspin!
    const st = PLAY_STYLES[player.style] || PLAY_STYLES.power_athlete;
    const solved = solveGroundPass(dist, power, player.pass, st.passSpeedMult, isThrough);

    // Subtle kinetic transfer from passer's forward momentum + prevent sprinting passer catching own pass!
    const playerAlongKick = player.vx * dirX + player.vz * dirZ;
    const forwardMom = Math.max(-1.0, Math.min(2.6, playerAlongKick * 0.18));
    const minClearSpd = Math.max(10.2, playerAlongKick + 4.6);
    const speed = clamp(Math.max(minClearSpd, (solved.speed + forwardMom) * balanceFactor), 10.2, 31.5);

    // Subtle natural bend on through-balls to curve around nearby defenders!
    let spinY = 0;
    if (isThrough && dist > 9) {
      let nearestSide = 0;
      let minPerp = 2.4;
      for (const opp of this.getTeamPlayers(1 - player.team)) {
        const odx = opp.x - this.ball.x;
        const odz = opp.z - this.ball.z;
        const proj = odx * dirX + odz * dirZ;
        if (proj > 2 && proj < dist - 2) {
          const side = odx * (-dirZ) + odz * dirX; // signed lateral offset of defender
          if (Math.abs(side) < minPerp) {
            minPerp = Math.abs(side);
            nearestSide = Math.sign(side) || 1;
          }
        }
      }
      if (nearestSide !== 0) {
        spinY = -nearestSide * 5.2 * st.curveMult;
      }
    }

    // Preserve aerial volley/header height if striking a mid-air pass!
    const isAerial = this.ball.y > BALL_RADIUS + 0.35;
    const launchVy = isAerial ? clamp(solved.vy + 0.5, 0.2, 3.2) : solved.vy;

    this._launchBall(player, dirX * speed, launchVy, dirZ * speed, solved.spinX, spinY, false);
    this._snapshotOffsideForPass(player, bestTarget);
    this.ball.passOriginId = player.id;
    this.ball.passGraceTimer = 0.14;
    this.emitEvent('kick', { kind: 'pass', power, x: this.ball.x, z: this.ball.z });
  }

  // FIFA Law 11 Offside Line Snapshot (computed at exact frame of kick!)
  _getSecondLastOpponentX(attackTeam) {
    const dir = this.attackDir(attackTeam);
    const opps = this.getTeamPlayers(1 - attackTeam);
    // Sort opponents by closeness to their own goal line (furthest in attackDir)
    const xs = opps.map((o) => o.x * dir).sort((a, b) => b - a);
    const secondLastSigned = xs.length >= 2 ? xs[1] : (xs[0] ?? 0);
    return secondLastSigned * dir;
  }

  _snapshotOffsideForPass(passer, target) {
    this.ball.pendingOffsideId = null;
    if (!target || target.team !== passer.team || target.role === 'GK') return;
    const dir = this.attackDir(passer.team);
    const inOppHalf = target.x * dir > 0.5;
    const aheadOfBall = (target.x - this.ball.x) * dir > 0.35;
    const secondLastX = this._getSecondLastOpponentX(passer.team);
    const aheadOfSecondLast = (target.x - secondLastX) * dir > 0.45;
    if (inOppHalf && aheadOfBall && aheadOfSecondLast) {
      this.ball.pendingOffsideId = target.id;
      this.ball.pendingOffsideX = target.x;
      this.ball.pendingOffsideZ = target.z;
    }
  }

  _performThrowIn(player, aimX, aimZ, power) {
    const aimLen = hypot2(aimX, aimZ) || 1;
    const ax = aimX / aimLen;
    const az = aimZ / aimLen;

    // Pick best nearby teammate inside the field (2-pass fallback cone so throws never miss!)
    const teamPlayers = this.getTeamPlayers(player.team);
    const findThrowTarget = (minDot) => {
      let best = null;
      let bestScore = -Infinity;
      for (const mate of teamPlayers) {
        if (mate.id === player.id || mate.role === 'GK') continue;
        const dx = mate.x - this.ball.x;
        const dz = mate.z - this.ball.z;
        const d = hypot2(dx, dz);
        if (d < 2.5 || d > 26) continue;
        const dot = (dx / d) * ax + (dz / d) * az;
        if (dot < minDot) continue;
        const score = dot * 2.2 - Math.abs(d - (9 + power * 10)) * 0.06;
        if (score > bestScore) {
          bestScore = score;
          best = mate;
        }
      }
      return best;
    };
    const bestTarget = findThrowTarget(0.20) || findThrowTarget(-0.35);

    let tx = this.ball.x + ax * (10 + power * 8);
    let tz = this.ball.z + az * (10 + power * 8);
    if (bestTarget) {
      tx = bestTarget.x + bestTarget.vx * 0.45;
      tz = bestTarget.z + bestTarget.vz * 0.45;
      this.ball.targetPlayerId = bestTarget.id;
      this.ball.passTargetTimer = 1.8;
      this.ball.passAssistTimer = 1.0;
    }

    const dx = tx - this.ball.x;
    const dz = tz - this.ball.z;
    const dist = Math.max(2.0, hypot2(dx, dz));
    const vy = clamp(3.4 + power * 2.4, 3.0, 5.8);
    const flightT = (vy + Math.sqrt(vy * vy + 2 * PHYS.GRAVITY * Math.max(0, this.ball.y - BALL_RADIUS))) / PHYS.GRAVITY;
    const speed = clamp((dist / Math.max(0.4, flightT)) * 1.06, 7.5, 16.5);

    this._launchBall(player, (dx / dist) * speed, vy, (dz / dist) * speed, -4.5, 0, false);
    this.ball.passOriginId = player.id;
    this.emitEvent('kick', { kind: 'throw', power, x: this.ball.x, z: this.ball.z });
  }

  _performLob(player, aimX, aimZ, power, isCorner = false, preserveSpot = false) {
    const aimLen = hypot2(aimX, aimZ) || 1;
    const ax = aimX / aimLen;
    const az = aimZ / aimLen;

    const teamPlayers = this.getTeamPlayers(player.team);
    const oppX = this.oppGoalX(player.team);
    const findLobTarget = (minDot) => {
      let best = null;
      let bestScore = -Infinity;
      for (const mate of teamPlayers) {
        if (mate.id === player.id || mate.role === 'GK') continue;
        const dx = mate.x - player.x;
        const dz = mate.z - player.z;
        const dist = hypot2(dx, dz);
        if (dist < 6 || dist > 64) continue;
        const dot = (dx / dist) * ax + (dz / dist) * az;
        if (dot < minDot && !isCorner) continue;
        const inBoxBonus = Math.abs(mate.x - oppX) < this.cfg.penaltyDepth + 4 ? 0.65 : 0;
        const score = dot * 2.0 + inBoxBonus - Math.abs(dist - (16 + power * 28)) * 0.03;
        if (score > bestScore) {
          bestScore = score;
          best = mate;
        }
      }
      return best;
    };
    const bestTarget = findLobTarget(0.22) || findLobTarget(-0.25);

    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;
    let tx = clamp(player.x + ax * (16 + power * 28), -halfLen + 2, halfLen - 2);
    let tz = clamp(player.z + az * (16 + power * 28), -halfWid + 2, halfWid - 2);

    if (bestTarget) {
      tx = clamp(bestTarget.x + bestTarget.vx * 0.85, -halfLen + 2.5, halfLen - 2.5);
      tz = clamp(bestTarget.z + bestTarget.vz * 0.85, -halfWid + 2.0, halfWid - 2.0);
      this.ball.targetPlayerId = bestTarget.id;
      this.ball.passTargetTimer = 2.4;
      this.ball.passAssistTimer = 1.4;
    } else {
      this.ball.targetPlayerId = null;
      this.ball.passTargetTimer = 0;
      this.ball.passAssistTimer = 0;
    }

    const kickAngle = Math.atan2(tz - player.z, tx - player.x);
    if (!preserveSpot) this._placeBallAtKickFoot(player, kickAngle);

    // Direction-consistent in-swinging corner / cross curl (works on BOTH left and right ends!)
    const dir = this.attackDir(player.team);
    const st = PLAY_STYLES[player.style] || PLAY_STYLES.power_athlete;
    let spinY = 0;
    if (isCorner) {
      // Whip corner inward toward the goal mouth / penalty spot regardless of end!
      const sideSign = Math.sign(this.ball.z || 1);
      spinY = sideSign * dir * 9.5 * st.curveMult;
    } else if (Math.abs(this.ball.z) > this.cfg.width * 0.25) {
      // Natural crossing curl bending away from goalkeeper!
      spinY = Math.sign(this.ball.z) * dir * 6.0 * st.curveMult;
    }

    // Exact iterative drag + Magnus aerodynamic lob solver!
    const solved = solveLoftedPass(this.ball.x, this.ball.y, this.ball.z, tx, tz, power, spinY);
    this._launchBall(player, solved.vx, solved.vy, solved.vz, solved.spinX, solved.spinY, false);
    if (!isCorner) this._snapshotOffsideForPass(player, bestTarget);
    this.ball.passOriginId = player.id;
    this.emitEvent('kick', { kind: 'lob', power, x: this.ball.x, z: this.ball.z });
  }

  _performShot(player, aimX, aimZ, power, finesse = false, preserveSpot = false) {
    const oppX = this.oppGoalX(player.team);
    const dir = this.attackDir(player.team);
    const goalHalfW = this.cfg.goalWidth * 0.5;

    let targetZ = clamp(aimZ * (goalHalfW * 0.94), -goalHalfW * 0.92, goalHalfW * 0.92);
    if (Math.abs(aimZ) < 0.14) {
      const oppGk = this.getTeamPlayers(1 - player.team)[0];
      targetZ = oppGk && oppGk.z > 0 ? -goalHalfW * 0.58 : goalHalfW * 0.58;
    }

    // Tight-angle byline shot guard: clamp aim inside visible goal window so shots don't hit outside side-net!
    const distFromEndline = Math.abs(oppX - player.x);
    if (distFromEndline < 5.5 && Math.abs(player.z) > goalHalfW) {
      const nearPostZ = Math.sign(player.z) * (goalHalfW - 0.85);
      targetZ = clamp(targetZ, Math.min(nearPostZ, 0), Math.max(nearPostZ, 0));
    }

    // Surgical shot accuracy: balanced elite strikers place corners accurately instead of wild RNG!
    const accError = (1 - player.shoot / 108) * (0.24 + power * 0.46);
    const jitterZ = (Math.random() - 0.5) * accError * 1.15;
    let aimTargetZ = targetZ + jitterZ;

    // Proven 4-quadrant direction-safe Magnus curve sign (bends INWARD into the corner for BOTH teams & halves!)
    const st = PLAY_STYLES[player.style] || PLAY_STYLES.power_athlete;
    let spinY = 0;
    if (finesse) {
      const cornerSign = aimTargetZ >= 0 ? 1 : -1;
      spinY = cornerSign * dir * (16.5 + power * 9.5) * st.curveMult;
      aimTargetZ += cornerSign * (1.85 * st.curveMult);
    }

    const kickAngle = Math.atan2(aimTargetZ - player.z, oppX - player.x);
    if (!preserveSpot) this._placeBallAtKickFoot(player, kickAngle);

    // Realistic body-balance + weak-foot shot physics!
    const shotBodyTurn = Math.abs(normAngleDiff(kickAngle, player.facing));
    const shotBalance = 1.0 - Math.max(0, shotBodyTurn - 1.1) * 0.065;
    const footInfo = this._computeFootFactor(player, kickAngle);
    const isGreenTimed = !finesse && power >= 0.48 && power <= 0.78 && shotBalance > 0.94 && !footInfo.isWeak;
    const timedBonus = isGreenTimed ? 1.035 : 1.0;

    const dx = oppX - this.ball.x;
    const dz = aimTargetZ - this.ball.z;
    const dist = Math.max(1.0, hypot2(dx, dz));
    const shootFactor = (0.90 + (player.shoot / 100) * 0.16) * st.shotPowerMult * shotBalance * footInfo.powerMult * timedBonus;

    // Authentic FIFA/eFootball Shoot Power Bar Progression (calibrated for real 9.81 m/s^2 gravity!):
    // - 0..25% power: Low driven placement / tap-in roller (15.5..22 m/s, 0.28..0.52m high)
    // - 25..75% power: Sweet-spot pro strike (22..32.5 m/s, 0.52..1.95m high into corner!)
    // - 75..90% power: Screaming upper-90 thunderbolt (32.5..37.5 m/s, 1.95..2.38m!)
    // - 90..100% power: Overcharged Red Zone (progressively risks rising over crossbar!)
    let baseSpeed;
    let targetY;
    const goalH = this.cfg.goalHeight;
    if (power < 0.25) {
      const u = power / 0.25;
      baseSpeed = 15.5 + u * 6.5;
      targetY = 0.28 + u * 0.24;
    } else if (power < 0.75) {
      const u = (power - 0.25) / 0.50;
      baseSpeed = 22.0 + u * 10.5;
      targetY = 0.52 + u * (goalH * 0.55);
    } else if (power < 0.90) {
      const u = (power - 0.75) / 0.15;
      baseSpeed = 32.5 + u * 5.0;
      targetY = goalH * 0.74 + u * (goalH * 0.18);
    } else {
      const u = (power - 0.90) / 0.10;
      baseSpeed = 37.5 + u * 2.5;
      targetY = goalH * 0.92 + u * 1.35;
    }
    if (finesse) {
      baseSpeed *= 0.92;
      targetY = Math.min(targetY + 0.18, goalH * 0.92 + Math.max(0, power - 0.90) * 8);
    }
    const speed = clamp(baseSpeed * shootFactor, 14.5, 40.5);

    const isHeader = this.ball.y > 1.25;
    // Authentic Knuckleball (>78% raw power strike) uses low topspin so aerodynamic vortex wobble kicks in!
    const isKnuckle = !isHeader && !finesse && power >= 0.78 && power <= 0.92 && !footInfo.isWeak && player.style === 'power_athlete';
    const spinX = isHeader ? 8.5 * power : isKnuckle ? 1.8 : finesse ? 7.2 * power : 11.8 * power;
    // Authentic 3D trivela / whip corkscrew spinZ on curling finesse strikes!
    const spinZ = finesse ? Math.sign(spinY || 1) * (6.5 + power * 6.0) * st.curveMult : 0;
    if (isHeader) {
      targetY = clamp(0.45 + power * (goalH * 0.65), 0.35, goalH * 1.15);
    }

    // Exact Earth-gravity aerodynamic ballistic solver -> shot arrives accurately at intended corner & power height!
    const solved = solveBallisticShotToPlane(
      this.ball.x,
      this.ball.y,
      this.ball.z,
      oppX,
      targetY,
      targetZ + jitterZ * footInfo.accPenalty,
      speed,
      spinX,
      spinY,
      spinZ
    );

    this.ball.targetPlayerId = null;
    this.ball.passTargetTimer = 0;
    this._launchBall(player, solved.vx, solved.vy, solved.vz, spinX, spinY, true, spinZ);
    this.ball.lastShooterId = player.id;
    this.ball.lastShooterTeam = player.team;
    this.stats.shots[player.team]++;

    if (Math.abs(targetZ + jitterZ) < goalHalfW - BALL_RADIUS * 0.5 && targetY < goalH - BALL_RADIUS * 0.5) {
      this.stats.shotsOnTarget[player.team]++;
    }

    this.emitEvent('kick', { kind: finesse ? 'finesse' : 'shoot', power, x: this.ball.x, z: this.ball.z });
    if (power > 0.65) {
      this.emitEvent('commentary', {
        text: isHeader
          ? `${player.name} powers a bullet header toward goal!`
          : finesse
          ? `${player.name} bends a curling finesse effort!`
          : `${player.name} unleashes a thunderbolt!`,
      });
    }
  }

  _placeBallAtKickFoot(player, kickAngle) {
    // Only snap foot-contact offset when ball is already owned/dribbling on grass (preserve aerial ball height!)
    if (this.ball.ownerId === player.id && this.ball.y <= BALL_RADIUS + 0.25) {
      const footDist = PLAYER_RADIUS + BALL_RADIUS + 0.08;
      this.ball.x = player.x + Math.cos(kickAngle) * footDist;
      this.ball.z = player.z + Math.sin(kickAngle) * footDist;
      this.ball.y = BALL_RADIUS;
    }
  }

  _computeFootFactor(player, kickAngle) {
    // Determines whether the strike favors the player's natural foot or forces a weak-foot strike!
    const diff = normAngleDiff(kickAngle, player.facing);
    const isLeft = player.foot === 'L';
    // Cutting hard across to the non-dominant side forces a weak-foot strike
    const isWeak = isLeft ? diff > 0.55 : diff < -0.55;
    if (!isWeak) return { isWeak: false, powerMult: 1.0, accPenalty: 1.0 };
    const wf = clamp(player.weakFoot || 4, 1, 5);
    return {
      isWeak: true,
      powerMult: 0.85 + (wf / 5) * 0.14, // 5* weak foot (CR7/R9/KDB) = 0.99; 2* = 0.906
      accPenalty: 1.32 - (wf / 5) * 0.28,
    };
  }

  _launchBall(player, vx, vy, vz, spinX, spinY, isShot, spinZ = 0) {
    const b = this.ball;
    b.ownerId = null;
    b.lastTouchTeam = player.team;
    b.prevTouchPlayerId = b.lastTouchPlayerId !== player.id ? b.lastTouchPlayerId : b.prevTouchPlayerId;
    b.lastTouchPlayerId = player.id;
    b.kickCooldown = 0.16;
    if (player.role === 'GK') b.gkPuntProtection = 0.24; // FIFA Law 12: cannot block GK punt release!
    b.vx = vx;
    b.vy = vy;
    b.vz = vz;
    b.spinX = spinX;
    b.spinY = spinY;
    b.spinZ = spinZ;
    b.isShot = isShot;
    b.shotTeam = isShot ? player.team : -1;
    sanitizeBallState(b);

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
    if (distBall < 4.5 && distBall > 0.05) {
      dirX = towardBallX / distBall;
      dirZ = towardBallZ / distBall;
    } else if (hypot2(inp.mx, inp.mz) > 0.2) {
      const l = hypot2(inp.mx, inp.mz);
      dirX = inp.mx / l;
      dirZ = inp.mz / l;
    } else {
      dirX = Math.cos(player.facing);
      dirZ = Math.sin(player.facing);
    }

    player.facing = Math.atan2(dirZ, dirX);
    const lungeSpeed = isSlide ? 12.2 : 9.2;
    player.vx = dirX * lungeSpeed;
    player.vz = dirZ * lungeSpeed;
    player.animState = isSlide ? 'slide' : 'tackle';
    player.animTimer = isSlide ? 0.42 : 0.24;
    player.tackleCooldown = isSlide ? 0.92 : 0.54;
    player.tackleHitDone = false;
    player.stamina = Math.max(0.08, player.stamina - (isSlide ? 0.11 : 0.05));

    const hitNow = this._checkActiveTackleContact(player);
    if (!hitNow) {
      this.emitEvent('whoosh', { isSlide });
    }
  }

  // Continuous live tackle hitbox throughout the ENTIRE slide/standing tackle lunge!
  _checkActiveTackleContact(player) {
    if (player.tackleHitDone) return false;
    const isSlide = player.animState === 'slide';
    const st = PLAY_STYLES[player.style] || PLAY_STYLES.power_athlete;
    const reach = (isSlide ? 1.88 : 1.54) * st.tackleReachMult;
    const maxBallHeight = isSlide ? 0.88 : 1.32;

    const dx = this.ball.x - player.x;
    const dz = this.ball.z - player.z;
    const distBall = hypot2(dx, dz);
    if (distBall > reach || this.ball.y > maxBallHeight) return false;

    const owner = this.getPlayer(this.ball.ownerId);
    if (owner && owner.team !== player.team && owner.role !== 'GK') {
      // Body-shielding physics: tackling directly through an opponent's back requires closer reach
      const toTackleX = player.x - owner.x;
      const toTackleZ = player.z - owner.z;
      const toLen = hypot2(toTackleX, toTackleZ) || 1;
      const frontDot = (toTackleX / toLen) * Math.cos(owner.facing) + (toTackleZ / toLen) * Math.sin(owner.facing);
      if (frontDot < -0.55 && distBall > reach * 0.72) {
        // Reckless slide tackle straight into the back of a player's legs -> Foul & Free Kick!
        const distBody = hypot2(player.x - owner.x, player.z - owner.z);
        if (isSlide && distBody < 1.15) {
          player.tackleHitDone = true;
          const defOwnX = this.ownGoalX(player.team);
          const defDir = this.attackDir(player.team);
          let fkX = owner.x;
          let fkZ = owner.z;
          if (Math.abs(fkX - defOwnX) < this.cfg.penaltyDepth && Math.abs(fkZ) < this.cfg.penaltyWidth * 0.5) {
            fkX = defOwnX + defDir * (this.cfg.penaltyDepth + 0.6);
            fkZ = clamp(fkZ, -9.5, 9.5);
          }
          this.emitEvent('commentary', { text: `FOUL! Slide tackle from behind by ${player.name}! Free kick awarded.` });
          this._setupSetPiece('FREE_KICK', owner.team, fkX, fkZ);
          return true;
        }
        return false; // Ball carrier's body shields the ball from behind!
      }

      player.tackleHitDone = true;
      owner.stunTimer = isSlide ? 0.72 : 0.52;
      owner.vx *= 0.25;
      owner.vz *= 0.25;
      this.ball.passAssistTimer = 0;
      this.ball.targetPlayerId = null;
      this.ball.passOriginId = null;
      this.stats.tackles[player.team]++;
      this.emitEvent('tackle', { isSlide, x: player.x, z: player.z });

      const dirX = Math.cos(player.facing);
      const dirZ = Math.sin(player.facing);
      if (isSlide) {
        this._launchBall(player, dirX * 11.2, 1.15, dirZ * 11.2, 4.0, 0, false);
      } else {
        this.ball.ownerId = player.id;
        this.ball.lastTouchTeam = player.team;
        this.ball.lastTouchPlayerId = player.id;
        this.ball.kickCooldown = 0.14;
        this.ball.firstTouchTimer = 0.12;
        this.teamControl[player.team].activeId = player.id;
      }
      return true;
    } else if (!owner && !(this.ball.kickCooldown > 0 && this.ball.lastTouchPlayerId === player.id)) {
      player.tackleHitDone = true;
      const dirX = Math.cos(player.facing);
      const dirZ = Math.sin(player.facing);
      if (isSlide) {
        this._launchBall(player, dirX * 12.5, 1.4, dirZ * 12.5, 3.0, 0, false);
      } else {
        this.ball.ownerId = player.id;
        this.ball.lastTouchTeam = player.team;
        this.ball.lastTouchPlayerId = player.id;
        this.teamControl[player.team].activeId = player.id;
      }
      this.emitEvent('tackle', { isSlide, x: player.x, z: player.z });
      return true;
    }
    return false;
  }

  // === 3-LAYER ANTI-BEEHIVE TACTICAL AI ===
  _assignTacticalRoles(team) {
    const teamPlayers = this.getTeamPlayers(team);
    const owner = this.getPlayer(this.ball.ownerId);
    const passInFlight =
      !owner &&
      this.ball.targetPlayerId !== null &&
      this.ball.lastTouchTeam === team &&
      this.ball.passTargetTimer > 0;
    const inPossession = Boolean((owner && owner.team === team) || passInFlight);
    const ballFocusId = owner ? owner.id : passInFlight ? this.ball.targetPlayerId : -1;

    const outfield = teamPlayers.filter((p) => p.role !== 'GK');
    for (const p of teamPlayers) {
      p.aiRole = p.role === 'GK' ? 'GK' : 'HOLD';
    }

    if (inPossession) {
      const sorted = [...outfield]
        .filter((p) => p.id !== ballFocusId)
        .sort((a, b) => hypot2(a.x - this.ball.x, a.z - this.ball.z) - hypot2(b.x - this.ball.x, b.z - this.ball.z));
      if (sorted[0]) sorted[0].aiRole = 'SUPPORT';
      if (sorted[1]) sorted[1].aiRole = 'SUPPORT';
      for (const p of outfield) {
        if (p.id !== ballFocusId && (p.role === 'FWD' || (p.role === 'MID' && p.aiRole === 'HOLD'))) {
          p.aiRole = 'RUN';
        }
      }
    } else {
      const sorted = [...outfield].sort(
        (a, b) => hypot2(a.x - this.ball.x, a.z - this.ball.z) - hypot2(b.x - this.ball.x, b.z - this.ball.z)
      );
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
    const passInFlight =
      !owner &&
      this.ball.targetPlayerId !== null &&
      this.ball.lastTouchTeam === p.team &&
      this.ball.passTargetTimer > 0;
    const inPossession = Boolean((owner && owner.team === p.team) || passInFlight);
    const ballNormX = clamp(((this.ball.x - ownX) * dir) / this.cfg.length, 0, 1);

    const shiftX = (ballNormX - 0.5) * 0.36 * this.cfg.length + (inPossession ? 0.09 : -0.09) * this.cfg.length;
    const baseX = ownX + dir * (p.fx * this.cfg.length) + dir * shiftX;
    const baseZ = p.fz * halfWid * 0.86 + this.ball.z * 0.24;

    return {
      x: clamp(baseX, -halfLen + 3.5, halfLen - 3.5),
      z: clamp(baseZ, -halfWid + 2.5, halfWid - 2.5),
    };
  }

  _updatePlayer(p, dt) {
    if (p.stunTimer > 0) p.stunTimer = Math.max(0, p.stunTimer - dt);
    if (p.tackleCooldown > 0) p.tackleCooldown = Math.max(0, p.tackleCooldown - dt);
    if (p.kickAnimTimer > 0) p.kickAnimTimer = Math.max(0, p.kickAnimTimer - dt);

    // Active slide / standing tackle lunge (checks continuous live ball contact!)
    if ((p.animState === 'slide' || p.animState === 'tackle') && p.animTimer > 0) {
      p.animTimer -= dt;
      const drag = Math.exp(-(p.animState === 'slide' ? 2.6 : 4.2) * dt);
      p.vx *= drag;
      p.vz *= drag;
      this._integratePlayerPos(p, dt);
      this._checkActiveTackleContact(p);
      if (p.animTimer <= 0) {
        p.animState = 'idle';
        p.tackleHitDone = false;
      }
      return;
    }

    if (p.stunTimer > 0) {
      const stunDrag = Math.exp(-5.0 * dt);
      p.vx *= stunDrag;
      p.vz *= stunDrag;
      p.animState = 'idle';
      this._integratePlayerPos(p, dt);
      return;
    }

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
      const defending = this.ball.ownerId !== null && this.ball.ownerId !== p.id && this.getPlayer(this.ball.ownerId)?.team !== p.team;
      const isJockey = defending && inp.finesse && !inp.sprint;
      if (mag > 0.06) {
        const nx = inp.mx / Math.max(1, mag);
        const nz = inp.mz / Math.max(1, mag);
        // Analog magnitude scaling: gentle tilt = slow close dribble, full tilt = brisk run!
        const analogScale = clamp(0.32 + Math.min(1, mag) * 0.68, 0.32, 1.0);
        sprinting = inp.sprint && p.stamina > 0.08 && mag > 0.45;
        const closeControl = inp.finesse && !sprinting && this.ball.ownerId === p.id;
        const speed = this._getPlayerSpeed(p, sprinting) * analogScale * (closeControl ? 0.72 : isJockey ? 0.76 : 1.0);
        desiredVx = nx * speed;
        desiredVz = nz * speed;
      } else if (defending && inp.sprint) {
        // eFootball 1-Button Smart Press (holding Sprint/Press without stick closes down ball carrier smoothly!)
        const carrier = this.getPlayer(this.ball.ownerId);
        if (carrier) {
          const ownX = this.ownGoalX(p.team);
          const pressX = carrier.x + Math.sign(ownX - carrier.x) * 0.85;
          const pressMove = this._steerToward(p, pressX, carrier.z, true);
          desiredVx = pressMove.vx * 0.92;
          desiredVz = pressMove.vz * 0.92;
          sprinting = pressMove.sprint;
        }
      }

      // FIFA / eFootball Pass-Receive Auto-Meet Assist!
      // Prevents the newly-switched receiver from accidentally running AWAY from your own pass
      // while your finger/thumb is still holding your previous movement direction!
      if (this.ball.ownerId === null && this.ball.targetPlayerId === p.id && this.ball.passAssistTimer > 0) {
        const intercept = predictPassInterceptPoint(this.ball, p.x, p.z, this._getPlayerSpeed(p, true), 1.2);
        const assistMove = this._steerToward(p, intercept.x, intercept.z, true);
        // Strong 80% lock onto ball intercept, 20% player micro-adjustment (Super Cancel with Sprint+Finesse!)
        if (!(inp.sprint && inp.finesse)) {
          desiredVx = assistMove.vx * 0.82 + desiredVx * 0.18;
          desiredVz = assistMove.vz * 0.82 + desiredVz * 0.18;
          sprinting = assistMove.sprint || sprinting;
        }
      }
    } else {
      const aiMove = this._computeOutfieldAIMove(p, dt);
      desiredVx = aiMove.vx;
      desiredVz = aiMove.vz;
      sprinting = aiMove.sprint;
    }

    const st = PLAY_STYLES[p.style] || PLAY_STYLES.power_athlete;
    // Realistic sprint momentum, plant-step deceleration & agility-scaled turning radius!
    if (p.cutTimer > 0) p.cutTimer = Math.max(0, p.cutTimer - dt);
    const curSpeedPre = hypot2(p.vx, p.vz);
    const desSpeed = hypot2(desiredVx, desiredVz);
    let turnSlowdown = 1.0;
    if (curSpeedPre > 3.5 && desSpeed > 3.5) {
      const dot = (p.vx * desiredVx + p.vz * desiredVz) / (curSpeedPre * desSpeed);
      if (dot < 0.22) {
        // High-agility players (Messi, Modric, Iniesta) cut sharply; powerhouses carve wider arcs!
        turnSlowdown = clamp(0.68 + (st.turnRateMult - 1.0) * 0.48, 0.68, 0.94);
        if (curSpeedPre > 6.2 && dot < -0.1) {
          p.cutTimer = Math.max(p.cutTimer, clamp(0.16 / st.turnRateMult, 0.07, 0.19));
        }
      }
    }
    if (p.cutTimer > 0) {
      turnSlowdown *= 0.86;
    }

    const staminaAccel = 0.78 + clamp(p.stamina, 0.05, 1.0) * 0.22;
    const accel = 16.0 * Math.min(1.35, st.turnRateMult) * staminaAccel;
    const blend = 1 - Math.exp(-accel * dt);
    p.vx += (desiredVx * turnSlowdown - p.vx) * blend;
    p.vz += (desiredVz * turnSlowdown - p.vz) * blend;

    this._integratePlayerPos(p, dt);

    const curSpeed = hypot2(p.vx, p.vz);
    if (curSpeed > 0.45) {
      const targetAngle = Math.atan2(p.vz, p.vx);
      const diff = normAngleDiff(targetAngle, p.facing);
      p.facing += diff * Math.min(1, 13 * st.turnRateMult * dt);
    }

    if (sprinting && curSpeed > 6.0) {
      p.stamina = Math.max(0.05, p.stamina - 0.095 * dt);
    } else {
      p.stamina = Math.min(1.0, p.stamina + (curSpeed < 1.5 ? 0.14 : 0.055) * dt);
    }

    if (p.kickAnimTimer > 0) {
      p.animState = 'kick';
    } else if (curSpeed > 7.8) {
      p.animState = 'sprint';
      p.animTimer = (p.animTimer + dt * curSpeed * 1.15) % (Math.PI * 200);
    } else if (curSpeed > 0.6) {
      p.animState = 'jog';
      p.animTimer = (p.animTimer + dt * curSpeed * 1.15) % (Math.PI * 200);
    } else {
      p.animState = 'idle';
      p.animTimer = (p.animTimer + dt) % 1000;
    }
  }

  _getPlayerSpeed(p, sprinting) {
    const paceFactor = 0.88 + (clamp(p.pace, 50, 99) / 100) * 0.24;
    const staminaFactor = 0.78 + clamp(p.stamina, 0.05, 1.0) * 0.22;
    const dribbleFactor = this.ball.ownerId === p.id ? 0.92 : 1.0;
    const base = sprinting ? 9.8 : 7.0;
    return clamp(base * paceFactor * staminaFactor * dribbleFactor, 3.5, 13.5);
  }

  _computeOutfieldAIMove(p, dt) {
    const owner = this.getPlayer(this.ball.ownerId);
    const dir = this.attackDir(p.team);
    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;

    if (owner && owner.id === p.id) {
      return this._computeAIBallCarrier(p, dt);
    }

    // Exact physical intercept point for pass receiver!
    if (this.ball.ownerId === null && this.ball.targetPlayerId === p.id) {
      const intercept = predictPassInterceptPoint(this.ball, p.x, p.z, this._getPlayerSpeed(p, true), 1.4);
      return this._steerToward(p, intercept.x, intercept.z, true);
    }

    const home = this._getDynamicHomePos(p);
    let tx = home.x;
    let tz = home.z;
    let sprint = false;

    if (p.aiRole === 'PRESS') {
      const intercept = this.ball.ownerId === null
        ? predictPassInterceptPoint(this.ball, p.x, p.z, this._getPlayerSpeed(p, true), 0.7)
        : { x: this.ball.x + this.ball.vx * 0.18, z: this.ball.z + this.ball.vz * 0.18 };
      tx = intercept.x;
      tz = intercept.z;
      sprint = true;

      if (owner && owner.team !== p.team && (!this.humanTeams.has(p.team) || p.id !== this.teamControl[p.team].activeId)) {
        const d = hypot2(this.ball.x - p.x, this.ball.z - p.z);
        p.aiDecisionTimer -= dt;
        if (d < 1.6 && p.aiDecisionTimer <= 0) {
          p.aiDecisionTimer = this.diff.aiReaction + 0.35;
          if (Math.random() < this.diff.aiPressRate) {
            this._attemptTackle(p, false);
          }
        }
      }
    } else if (p.aiRole === 'COVER') {
      const ownX = this.ownGoalX(p.team);
      tx = this.ball.x * 0.55 + ownX * 0.3 + home.x * 0.15;
      tz = this.ball.z * 0.45 + home.z * 0.55;
      sprint = hypot2(tx - p.x, tz - p.z) > 6.5;
    } else if (p.aiRole === 'SUPPORT') {
      const angle = p.fz >= 0 ? 0.55 : -0.55;
      tx = clamp(this.ball.x + dir * 7.5, -halfLen + 4, halfLen - 4);
      tz = clamp(this.ball.z + Math.sin(angle) * 13.5, -halfWid + 3, halfWid - 3);
      // Polite personal space: never run directly into own dribbling teammate!
      if (owner && owner.team === p.team) {
        const dOwn = hypot2(tx - owner.x, tz - owner.z);
        if (dOwn < 3.5) {
          tz = clamp(tz + (p.fz >= 0 ? 4.5 : -4.5), -halfWid + 3, halfWid - 3);
        }
      }
      sprint = hypot2(tx - p.x, tz - p.z) > 8;
    } else if (p.aiRole === 'RUN') {
      // Make smart ONSIDE attacking runs right on the last defender's shoulder!
      const secondLastX = this._getSecondLastOpponentX(p.team);
      const maxOnsideX = dir > 0 ? Math.max(0, Math.max(this.ball.x, secondLastX) - 0.9) : Math.min(0, Math.min(this.ball.x, secondLastX) + 0.9);
      let rawRunX = clamp(home.x + dir * 9.5, -halfLen + 4.5, halfLen - 4.5);
      if (dir > 0 && rawRunX > maxOnsideX) rawRunX = maxOnsideX;
      if (dir < 0 && rawRunX < maxOnsideX) rawRunX = maxOnsideX;
      tx = rawRunX;
      tz = clamp(home.z + Math.sin(this.simTime * 0.7 + p.slotIndex) * 4.5, -halfWid + 3.5, halfWid - 3.5);
      sprint = owner && Math.abs(owner.x - this.oppGoalX(p.team)) < this.cfg.length * 0.55;
    } else if (owner && owner.team !== p.team) {
      // Counter-attack tracking: HOLD defenders sprint back hard when beaten in their own defensive half!
      const ownX = this.ownGoalX(p.team);
      const ballCloserToOwn = Math.abs(this.ball.x - ownX) < Math.abs(p.x - ownX) + 4.0;
      const inOwnHalf = Math.abs(this.ball.x - ownX) < this.cfg.length * 0.52;
      sprint = inOwnHalf && ballCloserToOwn && hypot2(tx - p.x, tz - p.z) > 4.5;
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
    const ownX = this.ownGoalX(p.team);
    const dir = this.attackDir(p.team);
    const distGoal = hypot2(oppX - p.x, 0 - p.z);
    const distOwnGoal = hypot2(ownX - p.x, 0 - p.z);

    p.aiDecisionTimer -= dt;
    if (p.aiDecisionTimer <= 0) {
      p.aiDecisionTimer = this.diff.aiReaction + 0.16 + Math.random() * 0.22;

      // Elite long-shot specialists (shoot >= 85) can unleash curling 26m bangers when given space!
      const shootRange = p.shoot >= 85 ? 26.5 : 23.0;
      if (distGoal < shootRange && (oppX - p.x) * dir > 3) {
        const oppGk = this.getTeamPlayers(1 - p.team)[0];
        const aimZ = oppGk && oppGk.z > 0 ? -0.78 : 0.78;
        const finesse = distGoal > 13 && (Math.abs(p.z) > 6 || distGoal > 21) && Math.random() < 0.50;
        const power = clamp(0.45 + distGoal / 40 + (Math.random() - 0.5) * 0.18, 0.38, 0.88);
        this._performShot(p, dir, aimZ + (1 - this.diff.aiShootAcc) * (Math.random() - 0.5), power, finesse);
        return { vx: 0, vz: 0, sprint: false };
      }

      // Smart byline wing crossing (prevents AI wingers getting pinned in corner flag!)
      if (Math.abs(oppX - p.x) < 11 && Math.abs(p.z) > 12) {
        const boxMates = this.getTeamPlayers(p.team).filter((m) => m.id !== p.id && m.role !== 'GK');
        const target = boxMates.sort((a, b) => Math.abs(a.x - oppX) - Math.abs(b.x - oppX))[0];
        if (target) {
          this._performLob(p, target.x - p.x, target.z - p.z, 0.56, false);
          return { vx: 0, vz: 0, sprint: false };
        }
      }

      let nearestOppDist = Infinity;
      for (const opp of this.getTeamPlayers(1 - p.team)) {
        nearestOppDist = Math.min(nearestOppDist, hypot2(opp.x - p.x, opp.z - p.z));
      }

      // Safety clearance if pressed deeply inside own penalty box (prevents accidental AI own-goal backpasses!)
      if (distOwnGoal < this.cfg.penaltyDepth + 2 && nearestOppDist < 4.5) {
        this._performLob(p, dir, p.z >= 0 ? 0.55 : -0.55, 0.65, false);
        return { vx: 0, vz: 0, sprint: false };
      }

      const mates = this.getTeamPlayers(p.team).filter((m) => m.id !== p.id && m.role !== 'GK');
      let bestMate = null;
      let bestMateScore = -Infinity;
      for (const m of mates) {
        const d = hypot2(m.x - p.x, m.z - p.z);
        if (d < 5 || d > 36) continue;
        const advance = (m.x - p.x) * dir;
        let minDef = Infinity;
        for (const opp of this.getTeamPlayers(1 - p.team)) {
          minDef = Math.min(minDef, hypot2(opp.x - m.x, opp.z - m.z));
        }
        const score = advance * 0.78 + Math.min(minDef, 9) * 1.2 - Math.abs(d - 14) * 0.25;
        if (score > bestMateScore) {
          bestMateScore = score;
          bestMate = m;
        }
      }

      if (distGoal < 26 && Math.abs(p.z) > this.cfg.width * 0.30 && bestMate && Math.random() < 0.55) {
        this._performLob(p, bestMate.x - p.x, bestMate.z - p.z, 0.52, false);
        return { vx: 0, vz: 0, sprint: false };
      }

      if (bestMate && (nearestOppDist < 4.8 || (bestMateScore > 8.5 && Math.random() < 0.55))) {
        const dx = bestMate.x - p.x;
        const dz = bestMate.z - p.z;
        const dist = hypot2(dx, dz);
        const isThrough = (bestMate.x - p.x) * dir > 7 && Math.random() < 0.35;
        const noise = (1 - this.diff.aiPassAcc) * 0.42;
        this._performPass(
          p,
          dx + (Math.random() - 0.5) * dist * noise,
          dz + (Math.random() - 0.5) * dist * noise,
          clamp(dist / 32, 0.22, 0.85),
          isThrough,
          false
        );
        return { vx: 0, vz: 0, sprint: false };
      }
    }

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

  // === DEDICATED GOALKEEPER AI (Using Exact Shared BallPhysics Prediction!) ===
  _updateGoalkeeper(gk, dt) {
    const ownX = this.ownGoalX(gk.team);
    const dir = this.attackDir(gk.team);
    const goalHalfW = this.cfg.goalWidth * 0.5;
    const tc = this.teamControl[gk.team];
    const b = this.ball;
    const holdDamp = Math.exp(-10 * dt);

    if (b.ownerId === gk.id) {
      gk.vx *= holdDamp;
      gk.vz *= holdDamp;
      // Never carry ball backward over own goal line!
      const safeLineX = ownX + dir * 0.85;
      if (dir > 0 && gk.x < safeLineX) gk.x = safeLineX;
      if (dir < 0 && gk.x > safeLineX) gk.x = safeLineX;
      gk.facing = dir > 0 ? 0 : Math.PI;
      gk.animState = 'idle';
      gk.gkHoldTimer -= dt;
      if (gk.gkHoldTimer <= 0) {
        // Check if an opposing striker is pressing close — if so, boom a safe clearance upfield!
        let oppPressing = false;
        for (const opp of this.getTeamPlayers(1 - gk.team)) {
          if (hypot2(opp.x - gk.x, opp.z - gk.z) < 7.5) {
            oppPressing = true;
            break;
          }
        }
        const mates = this.getTeamPlayers(gk.team).filter((m) => m.id !== gk.id);
        const safeMate = !oppPressing ? mates[Math.floor(Math.random() * Math.min(3, mates.length))] : null;
        if (safeMate) {
          this._performPass(gk, safeMate.x - gk.x, safeMate.z - gk.z, 0.45, false, false);
        } else {
          this._performLob(gk, dir, (Math.random() - 0.5) * 0.6, 0.72, false);
        }
      }
      this._integratePlayerPos(gk, dt);
      return;
    }

    if (gk.animState === 'dive' && gk.animTimer > 0) {
      gk.animTimer -= dt;
      gk.vx *= Math.exp(-3.4 * dt);
      gk.vz *= Math.exp(-2.6 * dt);
      this._integratePlayerPos(gk, dt);
      this._checkGoalkeeperSave(gk);
      if (gk.animTimer <= 0) gk.animState = 'idle';
      return;
    }

    const rushOut =
      this.humanTeams.has(gk.team) &&
      tc.input.throughBtn &&
      (!this.getPlayer(b.ownerId) || this.getPlayer(b.ownerId).team !== gk.team);

    // FIFA Law 12: Never dive/parry a friendly backpass out for a corner! Step across & trap at feet cleanly!
    const isFriendlyBackpass = b.ownerId === null && b.lastTouchTeam === gk.team && !b.isShot;
    const movingTowardGoal = b.ownerId === null && b.vx * dir < -4.0 && !isFriendlyBackpass;
    // Sweeper-Keeper loose ball rush inside own penalty box when GK is closest!
    const ballInOwnBox = Math.abs(b.x - ownX) < this.cfg.penaltyDepth - 1.0 && Math.abs(b.z) < this.cfg.penaltyWidth * 0.44;
    let sweeperLoose = false;
    if (b.ownerId === null && ballInOwnBox && !movingTowardGoal && !isFriendlyBackpass) {
      const dGk = hypot2(b.x - gk.x, b.z - gk.z);
      let minOppD = Infinity;
      for (const opp of this.getTeamPlayers(1 - gk.team)) {
        minOppD = Math.min(minOppD, hypot2(b.x - opp.x, b.z - opp.z));
      }
      sweeperLoose = dGk < minOppD + 1.5;
    }
    let predictedSave = null;
    if (movingTowardGoal) {
      predictedSave = predictGoalPlaneIntercept(b, ownX + dir * 1.35, dir, 1.4);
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
          gk.vx = clamp((predictedSave.x - gk.x) * 2.0, -4.0, 4.0);
          gk.facing = Math.atan2(b.z - gk.z, b.x - gk.x);
          this._integratePlayerPos(gk, dt);
          this._checkGoalkeeperSave(gk);
          return;
        } else {
          const moveSpeed = 7.8;
          gk.vz = clamp(dz * 7.0, -moveSpeed, moveSpeed);
          gk.vx = clamp((ownX + dir * 1.9 - gk.x) * 5.0, -4.5, 4.5);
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

    let tx, tz;
    if (rushOut || isFriendlyBackpass || sweeperLoose) {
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
      const blend = 1 - Math.exp(-12 * dt);
      gk.vx += ((dx / d) * Math.min(maxSpd, d * 5) - gk.vx) * blend;
      gk.vz += ((dz / d) * Math.min(maxSpd, d * 5) - gk.vz) * blend;
      gk.animState = 'jog';
      gk.animTimer += dt * 6;
    } else {
      gk.vx *= holdDamp;
      gk.vz *= holdDamp;
      gk.animState = 'idle';
    }
    gk.facing = Math.atan2(b.z - gk.z, b.x - gk.x);
    this._integratePlayerPos(gk, dt);
    this._checkGoalkeeperSave(gk);
  }

  _checkGoalkeeperSave(gk) {
    const b = this.ball;
    if (b.kickCooldown > 0 && b.lastTouchPlayerId === gk.id) return false;
    if (b.ownerId !== null && b.ownerId === gk.id) return false;

    // Never illegally pull a ball back from behind the goal line!
    const halfLen = this.cfg.length * 0.5;
    if (Math.abs(b.x) >= halfLen + BALL_RADIUS * 0.6) return false;

    // Directional dive hitbox centered toward outstretched gloves along diveDirZ!
    const gloveZ = gk.animState === 'dive' ? gk.z + gk.diveDirZ * 0.45 : gk.z;
    const d = hypot2(b.x - gk.x, b.z - gloveZ);
    const reachHoriz = gk.animState === 'dive' ? 1.62 : 1.25;
    const reachHeight = gk.animState === 'dive' ? 2.48 : 2.15;

    if (d <= reachHoriz && b.y <= reachHeight) {
      const prevOwner = this.getPlayer(b.ownerId);
      if (prevOwner && prevOwner.team !== gk.team) {
        prevOwner.stunTimer = 0.5;
      }

      const isFriendlyPass = b.lastTouchTeam === gk.team && !b.isShot;
      const shotSpeed = hypot2(b.vx, b.vz);
      if (!isFriendlyPass && (shotSpeed > 22.0 || b.y > 1.75)) {
        const dir = this.attackDir(gk.team);
        const sideSign = b.z >= gk.z ? 1 : -1;
        const parryOut = clamp(shotSpeed * 0.36, 7.5, 14.0);
        const parryWide = clamp(shotSpeed * 0.42, 8.0, 14.5);
        b.passAssistTimer = 0;
        b.targetPlayerId = null;
        this._launchBall(gk, dir * parryOut, clamp(3.2 + b.y * 1.1, 3.0, 6.2), sideSign * parryWide, 0, 0, false);
        this.emitEvent('save', { kind: 'parry', gkName: gk.name });
        this.emitEvent('ooh', { intensity: 0.9 });
        this.emitEvent('commentary', { text: `WHAT A SAVE by ${gk.name}! Tipped away from danger!` });
      } else {
        if (isFriendlyPass && b.passOriginId !== null && b.passOriginId !== gk.id) {
          this.stats.passes[gk.team]++;
        }
        b.ownerId = gk.id;
        b.vx = 0;
        b.vy = 0;
        b.vz = 0;
        b.spinX = 0;
        b.spinY = 0;
        b.spinZ = 0;
        b.isShot = false;
        b.targetPlayerId = null;
        b.passAssistTimer = 0;
        b.passOriginId = null;
        b.lastTouchTeam = gk.team;
        b.lastTouchPlayerId = gk.id;
        gk.gkFootControl = isFriendlyPass;
        gk.gkHoldTimer = isFriendlyPass ? 0.65 : 1.1;
        gk.animState = 'idle';
        this.teamControl[gk.team].activeId = gk.id;
        this.emitEvent(isFriendlyPass ? 'touch' : 'save', isFriendlyPass ? {} : { kind: 'catch', gkName: gk.name });
      }
      return true;
    }
    return false;
  }

  _integratePlayerPos(p, dt) {
    const halfLen = this.cfg.length * 0.5 + 1.5;
    const halfWid = this.cfg.width * 0.5 + 1.5;
    let nx = p.x + p.vx * dt;
    let nz = p.z + p.vz * dt;

    // Zero normal velocity when pushing into stadium perimeter boundary!
    if (nx < -halfLen) {
      nx = -halfLen;
      if (p.vx < 0) p.vx = 0;
    } else if (nx > halfLen) {
      nx = halfLen;
      if (p.vx > 0) p.vx = 0;
    }
    if (nz < -halfWid) {
      nz = -halfWid;
      if (p.vz < 0) p.vz = 0;
    } else if (nz > halfWid) {
      nz = halfWid;
      if (p.vz > 0) p.vz = 0;
    }

    // Solid metallic goalpost collision for players (cannot run through posts!)
    const gHalfLen = this.cfg.length * 0.5;
    const gHalfW = this.cfg.goalWidth * 0.5;
    const minPostDist = PLAYER_RADIUS + POST_RADIUS;
    for (const sx of [-1, 1]) {
      const gx = sx * gHalfLen;
      if (Math.abs(nx - gx) < minPostDist + 0.2) {
        for (const sz of [-1, 1]) {
          const pz = sz * gHalfW;
          const dx = nx - gx;
          const dz = nz - pz;
          const d = Math.hypot(dx, dz);
          if (d < minPostDist) {
            const ux = d > 0.0001 ? dx / d : -sx;
            const uz = d > 0.0001 ? dz / d : sz;
            nx = gx + ux * minPostDist;
            nz = pz + uz * minPostDist;
          }
        }
      }
    }

    p.x = safeNum(nx, 0);
    p.z = safeNum(nz, 0);
  }

  _resolvePlayerCollisions() {
    const minDist = PLAYER_RADIUS * 1.92;
    const minDistSq = minDist * minDist;
    const n = this.players.length;
    const halfLen = this.cfg.length * 0.5 + 1.5;
    const halfWid = this.cfg.width * 0.5 + 1.5;

    // Two relaxation passes eliminate stacked overlaps cleanly!
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < n; i++) {
        const a = this.players[i];
        for (let j = i + 1; j < n; j++) {
          const b = this.players[j];
          let dx = b.x - a.x;
          let dz = b.z - a.z;
          let dSq = dx * dx + dz * dz;
          if (dSq < minDistSq) {
            let nx, nz, d;
            if (dSq < 0.00001) {
              // Deterministic separation for exact zero-distance overlap!
              const ang = ((a.id * 7 + b.id * 13) % 360) * (Math.PI / 180);
              nx = Math.cos(ang);
              nz = Math.sin(ang);
              d = 0;
            } else {
              d = Math.sqrt(dSq);
              nx = dx / d;
              nz = dz / d;
            }
            const overlap = minDist - d;
            // Physical 1v1 strength-weighted shoulder-to-shoulder battle!
            // Stronger carriers (Van Dijk, Haaland, R9) hold their ground when shielding against lighter markers!
            const aShield = this.ball.ownerId === a.id && this.teamControl[a.team]?.input?.finesse ? 1.18 : 1.0;
            const bShield = this.ball.ownerId === b.id && this.teamControl[b.team]?.input?.finesse ? 1.18 : 1.0;
            const strA = Math.pow((a.strength || 78) * aShield, 1.45);
            const strB = Math.pow((b.strength || 78) * bShield, 1.45);
            const aShare = clamp(strB / (strA + strB), 0.28, 0.72);
            const bShare = 1.0 - aShare;
            a.x = clamp(a.x - nx * overlap * aShare, -halfLen, halfLen);
            a.z = clamp(a.z - nz * overlap * aShare, -halfWid, halfWid);
            b.x = clamp(b.x + nx * overlap * bShare, -halfLen, halfLen);
            b.z = clamp(b.z + nz * overlap * bShare, -halfWid, halfWid);

            // Strength-weighted shoulder-to-shoulder momentum exchange on pass 0
            if (pass === 0) {
              const rvx = b.vx - a.vx;
              const rvz = b.vz - a.vz;
              const velAlongNormal = rvx * nx + rvz * nz;
              if (velAlongNormal < 0) {
                const imp = -velAlongNormal * 0.42;
                a.vx -= nx * imp * aShare * 1.4;
                a.vz -= nz * imp * aShare * 1.4;
                b.vx += nx * imp * bShare * 1.4;
                b.vz += nz * imp * bShare * 1.4;
              }
            }
          }
        }
      }
    }
  }

  // === SUBSTEPPED FREE BALL PHYSICS + SWEPT GK SAVES, DEFENDER BLOCKS & FIRST-TOUCH CONTROL ===
  _updateFreeBallSubstepped(dt) {
    const b = this.ball;
    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;
    const gks = this.players.filter((p) => p.role === 'GK');
    let stopped = false;

    const events = stepBallSubstepped(
      b,
      dt,
      this.cfg,
      { checkGoalFrame: true, inGoalNet: false },
      (ball) => {
        if (stopped || this.phase !== 'PLAY') return true;

        // 1. Swept Goalkeeper save check per substep (ZERO tunneling past GK!)
        for (const gk of gks) {
          if (this._checkGoalkeeperSave(gk)) {
            stopped = true;
            return true;
          }
        }

        // 2. Swept Outfield interception / realistic body deflection / cushioned first touch!
        if (this._checkOutfieldBallContact()) {
          stopped = true;
          return true;
        }

        // 3. Whole-ball continuous Goal Line / Endline check (FIFA Law 10!)
        if (Math.abs(ball.x) >= halfLen + BALL_RADIUS) {
          this._handleEndlineCross();
          stopped = true;
          return true;
        }

        // 4. Sideline Throw-In check
        if (Math.abs(ball.z) >= halfWid + BALL_RADIUS) {
          const awardTeam = 1 - ball.lastTouchTeam;
          this._setupSetPiece('THROW_IN', awardTeam, clamp(ball.x, -halfLen + 2, halfLen - 2), Math.sign(ball.z) * halfWid);
          stopped = true;
          return true;
        }

        return false;
      }
    );

    // Process woodwork rebound & turf-bounce events (resets kickCooldown so strikers can smash rebounds!)
    let postEmitted = false;
    let bounceEmitted = false;
    for (const ev of events) {
      if (ev.type === 'post' && !postEmitted) {
        postEmitted = true;
        b.kickCooldown = 0;
        b.targetPlayerId = null;
        b.passAssistTimer = 0;
        this.emitEvent('post', {});
        this.emitEvent('ooh', { intensity: 1.0 });
        this.emitEvent('commentary', {
          text: ev.part === 'crossbar' ? 'CLANG! Rattles the crossbar!' : 'OFF THE POST! So close!',
        });
      } else if (ev.type === 'bounce' && !bounceEmitted) {
        bounceEmitted = true;
        this.emitEvent('bounce', { impact: ev.impact, x: ev.x, z: ev.z });
      }
    }
  }

  _checkOutfieldBallContact() {
    const b = this.ball;
    if (b.ownerId !== null) return false;

    const ballSpeed = hypot2(b.vx, b.vz);
    let bestPlayer = null;
    let bestDist = Infinity;

    for (const p of this.players) {
      if (p.role === 'GK' || p.stunTimer > 0) continue;
      if (b.kickCooldown > 0 && b.lastTouchPlayerId === p.id) continue;
      // FIFA Law 12: Opponents cannot block a goalkeeper releasing/punting the ball from hands!
      if (b.gkPuntProtection > 0 && p.team !== b.lastTouchTeam) continue;
      // Outfield players cannot trap a violently rising sky-rocket above waist height!
      if (b.vy > 8.5 && b.y > 1.2) continue;
      // Don't let an accidental bystander teammate swallow a pass 0.14s after kickoff unless they're the intended target!
      if (b.passGraceTimer > 0 && p.team === b.lastTouchTeam && b.targetPlayerId !== p.id && b.targetPlayerId !== null) {
        continue;
      }
      // Prevent the passer from accidentally re-trapping their own active pass while in flight to a teammate!
      if (b.passOriginId === p.id && b.targetPlayerId !== null && b.targetPlayerId !== p.id && b.passTargetTimer > 0.25) {
        continue;
      }

      const d = hypot2(b.x - p.x, b.z - p.z);
      const maxHeight = 2.15; // allows headers & high chest traps!
      const maxReach = b.y > 1.35 ? 0.92 : 1.04;
      if (d <= maxReach && b.y <= maxHeight) {
        if (d < bestDist) {
          bestDist = d;
          bestPlayer = p;
        }
      }
    }

    if (!bestPlayer) return false;

    // FIFA Law 11 Offside Check when an offside player touches the forward pass!
    if (b.pendingOffsideId !== null && bestPlayer.id === b.pendingOffsideId) {
      b.pendingOffsideId = null;
      this.emitEvent('commentary', { text: `OFFSIDE! ${bestPlayer.name} caught ahead of the last defender!` });
      this._setupSetPiece('FREE_KICK', 1 - bestPlayer.team, b.pendingOffsideX, b.pendingOffsideZ);
      return true;
    }
    b.pendingOffsideId = null;

    const tc = this.teamControl[bestPlayer.team];

    // 1. Buffered first-time volley / header / one-touch pass!
    if (this.humanTeams.has(bestPlayer.team) && tc.activeId === bestPlayer.id && tc.bufferedKick) {
      const buf = tc.bufferedKick;
      tc.bufferedKick = null;
      b.ownerId = bestPlayer.id;
      this._dispatchKick(bestPlayer, buf.action, buf.dirX, buf.dirZ, buf.power, buf.finesse);
      return true;
    }

    // 2. Realistic Body Deflection / Block when a scorching shot/laser pass hits a defender OR close bystander teammate!
    const isBlocker =
      (bestPlayer.team !== b.lastTouchTeam && (b.isShot || ballSpeed > 19.5)) ||
      (bestPlayer.team === b.lastTouchTeam && b.isShot && ballSpeed > 22.0);
    if (isBlocker && bestDist <= 1.04) {
      const nx = (b.x - bestPlayer.x) / (bestDist || 1);
      const nz = (b.z - bestPlayer.z) / (bestDist || 1);
      const vn = b.vx * nx + b.vz * nz;
      if (vn < 0) {
        b.vx = (b.vx - 1.55 * vn * nx) * 0.48 + bestPlayer.vx * 0.3;
        b.vz = (b.vz - 1.55 * vn * nz) * 0.48 + bestPlayer.vz * 0.3;
        b.vy = Math.max(1.8, Math.abs(b.vy) * 0.55 + 1.5);
        b.spinX *= 0.3;
        b.spinY = (Math.random() - 0.5) * 8;
        b.x = bestPlayer.x + nx * 0.92;
        b.z = bestPlayer.z + nz * 0.92;
        b.lastTouchTeam = bestPlayer.team;
        b.lastTouchPlayerId = bestPlayer.id;
        b.kickCooldown = 0.14;
        b.targetPlayerId = null;
        b.passTargetTimer = 0;
        b.passAssistTimer = 0;
        b.passOriginId = null;
        this.emitEvent('tackle', { isSlide: false, x: bestPlayer.x, z: bestPlayer.z });
        return true;
      }
    }

    // 3. Realistic Cushioned First Touch (High bouncing crosses settle gently instead of teleporting!)
    if (b.y > 1.25 && bestPlayer.team === b.lastTouchTeam) {
      if (b.passOriginId !== null && b.passOriginId !== bestPlayer.id) {
        this.stats.passes[bestPlayer.team]++;
        b.passOriginId = null;
      }
      b.vx = bestPlayer.vx * 0.9 + b.vx * 0.22;
      b.vz = bestPlayer.vz * 0.9 + b.vz * 0.22;
      b.vy = -1.2;
      b.y = Math.min(b.y, 1.05);
      b.spinX = 0;
      b.spinY = 0;
      b.kickCooldown = 0.12;
      b.passAssistTimer = 0;
      b.prevTouchPlayerId = b.lastTouchPlayerId !== bestPlayer.id ? b.lastTouchPlayerId : b.prevTouchPlayerId;
      b.lastTouchTeam = bestPlayer.team;
      b.lastTouchPlayerId = bestPlayer.id;
      tc.activeId = bestPlayer.id;
      this.emitEvent('touch', {});
      return true;
    }

    // 4. Clean First-Touch Possession (with realistic touch cushion scaled by pass speed & style!)
    const st = PLAY_STYLES[bestPlayer.style] || PLAY_STYLES.power_athlete;
    const cushion = clamp((ballSpeed / 26) * 0.42 * st.dribbleTightness, 0.0, 0.38);
    if (cushion > 0.26 && bestPlayer.team !== b.lastTouchTeam) {
      const dirX = Math.cos(bestPlayer.facing);
      const dirZ = Math.sin(bestPlayer.facing);
      b.vx = dirX * (5.5 + cushion * 6) + bestPlayer.vx * 0.4;
      b.vz = dirZ * (5.5 + cushion * 6) + bestPlayer.vz * 0.4;
      b.vy = 0;
      b.y = BALL_RADIUS;
      b.spinX = 0;
      b.spinY = 0;
      b.isShot = false;
      b.targetPlayerId = bestPlayer.id;
      b.passTargetTimer = 0.6;
      b.passAssistTimer = 0;
      b.passOriginId = null;
      b.kickCooldown = 0.12;
      b.prevTouchPlayerId = b.lastTouchPlayerId;
      b.lastTouchTeam = bestPlayer.team;
      b.lastTouchPlayerId = bestPlayer.id;
      tc.activeId = bestPlayer.id;
      this.emitEvent('touch', {});
      return true;
    }

    // Silky controlled trap onto player's foot! (Credit true Passes Completed when teammate traps!)
    if (bestPlayer.team === b.lastTouchTeam && b.passOriginId !== null && b.passOriginId !== bestPlayer.id) {
      this.stats.passes[bestPlayer.team]++;
    }
    b.ownerId = bestPlayer.id;
    // Velocity-Sensitive Directional First Touch:
    // Receiving a crisp driven pass while tilting movement stick cushions the ball into your turn direction!
    const recvInp = this.humanTeams.has(bestPlayer.team) && tc.activeId === bestPlayer.id ? tc.input : null;
    const stickM = recvInp ? hypot2(recvInp.mx, recvInp.mz) : 0;
    if (ballSpeed > 13.5 && stickM > 0.35) {
      const dxStick = recvInp.mx / stickM;
      const dzStick = recvInp.mz / stickM;
      const touchKick = clamp((ballSpeed - 12.0) * 0.28 * st.dribbleTightness, 1.4, 4.8);
      b.vx = bestPlayer.vx + dxStick * touchKick;
      b.vz = bestPlayer.vz + dzStick * touchKick;
      bestPlayer.facing = Math.atan2(dzStick, dxStick);
      bestPlayer.dribbleTouchCooldown = 0.22;
    } else {
      b.vx = bestPlayer.vx;
      b.vz = bestPlayer.vz;
      bestPlayer.dribbleTouchCooldown = 0.08;
    }
    b.vy = 0;
    b.y = BALL_RADIUS;
    b.spinX = hypot2(b.vx, b.vz) / BALL_RADIUS;
    b.spinY = 0;
    b.spinZ = 0;
    b.isShot = false;
    b.targetPlayerId = null;
    b.passTargetTimer = 0;
    b.passAssistTimer = 0;
    b.passOriginId = null;
    b.firstTouchTimer = clamp(ballSpeed / 36, 0.06, 0.28) * st.dribbleTightness;
    b.prevTouchPlayerId = b.lastTouchPlayerId !== bestPlayer.id ? b.lastTouchPlayerId : b.prevTouchPlayerId;
    b.lastTouchTeam = bestPlayer.team;
    b.lastTouchPlayerId = bestPlayer.id;
    tc.activeId = bestPlayer.id;
    this.emitEvent('touch', {});
    return true;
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
      b.x = p.x + Math.cos(p.facing) * 0.58;
      b.z = p.z + Math.sin(p.facing) * 0.58;
      b.y = p.gkFootControl ? BALL_RADIUS : 1.12;
      b.vx = p.vx;
      b.vz = p.vz;
      return;
    }

    const st = PLAY_STYLES[p.style] || PLAY_STYLES.power_athlete;
    const isCloseShield = this.humanTeams.has(p.team) && this.teamControl[p.team]?.activeId === p.id && this.teamControl[p.team]?.input?.finesse && speed < 7.2;
    const isSprintingDrib = speed > 7.4 && !isCloseShield;
    const prevPhase = p.dribblePhase;
    p.dribblePhase = (p.dribblePhase + dt * (2.6 + speed * 0.92 * st.strideFreq)) % (Math.PI * 200);
    if (p.dribbleTouchCooldown > 0) p.dribbleTouchCooldown = Math.max(0, p.dribbleTouchCooldown - dt);

    // 1. TRUE UN-GLUED TURF ROLLING BETWEEN BOOT TOUCHES!
    // Between stride contacts, the ball rolls freely under real watered-turf friction instead of being teleport-glued!
    const bSpd = hypot2(b.vx, b.vz);
    if (bSpd > 0.04) {
      const decel = PHYS.GRASS_ROLL_DECEL + PHYS.GRASS_VISCOUS * bSpd;
      const newSpd = Math.max(0, bSpd - decel * dt);
      const scale = newSpd / bSpd;
      b.vx *= scale;
      b.vz *= scale;
    } else {
      b.vx = 0;
      b.vz = 0;
    }
    b.x += b.vx * dt;
    b.z += b.vz * dt;

    // 2. STRIDE-SYNCED BOOT-IMPULSE KNOCK-ON PHYSICS!
    const fwdX = Math.cos(p.facing);
    const fwdZ = Math.sin(p.facing);
    const dxToBall = b.x - p.x;
    const dzToBall = b.z - p.z;
    const distFromPlayer = hypot2(dxToBall, dzToBall);
    const alongFwd = dxToBall * fwdX + dzToBall * fwdZ;
    const maxControlDist = isSprintingDrib ? 1.55 : isCloseShield ? 0.78 : 1.02;

    const strideBeat = Math.floor(prevPhase / (Math.PI * 2)) !== Math.floor(p.dribblePhase / (Math.PI * 2));
    const ballFellBehind = alongFwd < 0.42 || distFromPlayer > maxControlDist || (speed < 0.6 && distFromPlayer > 0.72);
    const needBootTouch = (strideBeat && p.dribbleTouchCooldown <= 0) || (ballFellBehind && p.dribbleTouchCooldown <= 0.04);

    if (needBootTouch) {
      const tight = isCloseShield ? st.dribbleTightness * 0.80 : st.dribbleTightness;
      // Compute realistic boot knock-on touch impulse & subtle foot-side weave!
      const footSide = Math.sin(p.dribblePhase * 0.5) * (speed > 1.2 ? 0.13 * tight : 0);
      const touchCadence = isSprintingDrib ? 0.28 : isCloseShield ? 0.16 : 0.22;
      p.dribbleTouchCooldown = touchCadence;

      if (speed < 0.5) {
        // Calm idle trap: settle neatly at boots
        const tx = p.x + fwdX * 0.58;
        const tz = p.z + fwdZ * 0.58;
        b.vx = (tx - b.x) * 8.5;
        b.vz = (tz - b.z) * 8.5;
      } else {
        // Real velocity impulse: knock ball slightly faster than player's sprint so it genuinely glides ahead!
        const knockBoost = isSprintingDrib
          ? (1.75 + 2.35 * tight)
          : isCloseShield
          ? 0.45 * tight
          : (0.65 + 0.85 * tight);
        const targetAhead = isSprintingDrib ? (0.88 + 0.42 * tight) : isCloseShield ? 0.58 : (0.64 + 0.20 * tight);
        const corrX = (p.x + fwdX * targetAhead - fwdZ * footSide - b.x) * 3.8;
        const corrZ = (p.z + fwdZ * targetAhead + fwdX * footSide - b.z) * 3.8;
        b.vx = clamp(p.vx + fwdX * knockBoost + corrX * 0.45, -17.5, 17.5);
        b.vz = clamp(p.vz + fwdZ * knockBoost + corrZ * 0.45, -17.5, 17.5);
        if (isSprintingDrib) {
          b.vy = 0.65; // authentic micro turf hop on hard sprint boot knock-on!
          this.emitEvent('touch', { soft: true });
        }
      }
    }

    // Smooth vertical micro-hop gravity settle for sprint knock-ons
    if (b.y > BALL_RADIUS || b.vy > 0) {
      b.vy -= PHYS.GRAVITY * dt;
      b.y += b.vy * dt;
      if (b.y <= BALL_RADIUS) {
        b.y = BALL_RADIUS;
        b.vy = 0;
      }
    } else {
      b.y = BALL_RADIUS;
      b.vy = 0;
    }

    // Soft leash guard so rapid direction reversals keep ball smoothly within reach without teleporting through torso!
    const dxP = b.x - p.x;
    const dzP = b.z - p.z;
    const distP = hypot2(dxP, dzP);
    const minFootR = PLAYER_RADIUS + BALL_RADIUS * 0.52;
    const hardLeash = isSprintingDrib ? (1.18 + 0.34 * st.dribbleTightness) : isCloseShield ? 0.82 : (0.86 + 0.14 * st.dribbleTightness);
    if (distP < minFootR && distP > 0.001) {
      b.x = p.x + (dxP / distP) * minFootR;
      b.z = p.z + (dzP / distP) * minFootR;
    } else if (distP > hardLeash) {
      b.x = p.x + (dxP / distP) * hardLeash;
      b.z = p.z + (dzP / distP) * hardLeash;
    }

    b.spinX = hypot2(b.vx, b.vz) / BALL_RADIUS;

    // Dribble-ball solid goalpost collision (cannot walk ball straight through metallic post!)
    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;
    const gHalfW = this.cfg.goalWidth * 0.5;
    const minBallPost = BALL_RADIUS + POST_RADIUS;
    for (const sx of [-1, 1]) {
      const gx = sx * halfLen;
      if (Math.abs(b.x - gx) < minBallPost + 0.15) {
        for (const sz of [-1, 1]) {
          const pz = sz * gHalfW;
          const dx = b.x - gx;
          const dz = b.z - pz;
          const d = Math.hypot(dx, dz);
          if (d < minBallPost) {
            const ux = d > 0.0001 ? dx / d : -sx;
            const uz = d > 0.0001 ? dz / d : sz;
            b.x = gx + ux * (minBallPost + 0.01);
            b.z = pz + uz * (minBallPost + 0.01);
          }
        }
      }
    }

    // Boundary & Goal-Walk-In check
    if (Math.abs(b.z) > halfWid + BALL_RADIUS * 0.6) {
      this._setupSetPiece('THROW_IN', 1 - p.team, clamp(b.x, -halfLen + 2, halfLen - 2), Math.sign(b.z) * halfWid);
    } else if (Math.abs(b.x) >= halfLen + BALL_RADIUS) {
      this._handleEndlineCross();
    }
  }

  _handleEndlineCross() {
    const b = this.ball;
    const halfLen = this.cfg.length * 0.5;
    const halfWid = this.cfg.width * 0.5;
    const goalHalfW = this.cfg.goalWidth * 0.5;
    const goalH = this.cfg.goalHeight;

    if (Math.abs(b.z) < goalHalfW - BALL_RADIUS * 0.15 && b.y < goalH - BALL_RADIUS * 0.1) {
      const goalSideSign = Math.sign(b.x) || 1;
      const defendingTeam = this.ownGoalX(0) * goalSideSign > 0 ? 0 : 1;
      const scoringTeam = 1 - defendingTeam;

      this.score[scoringTeam]++;
      this.phase = 'GOAL';
      this.phaseTimer = 3.6;
      b.ownerId = null;
      b.netRipple = 1.0;
      for (let t = 0; t < 2; t++) {
        this.teamControl[t].chargeAction = null;
        this.teamControl[t].chargeTime = 0;
        this.teamControl[t].bufferedKick = null;
        this.teamControl[t].passPreviewId = null;
      }

      // Smart deflection credit: if a shot on target took a minor deflection off a defender, credit the striker!
      const lastPlayer = this.getPlayer(b.lastTouchPlayerId);
      const prevPlayer = this.getPlayer(b.prevTouchPlayerId);
      const shooter = this.getPlayer(b.lastShooterId);
      let isOwnGoal = lastPlayer && lastPlayer.team !== scoringTeam;
      let scorer = lastPlayer;

      if (isOwnGoal && shooter && shooter.team === scoringTeam && b.isShot) {
        isOwnGoal = false;
        scorer = shooter;
      }
      if (!scorer) {
        scorer = this.getTeamPlayers(scoringTeam)[this.cfg.playersPerTeam - 1];
      }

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
        celebration: isOwnGoal ? 'fist_pump' : scorer.celebration,
        celebrationLabel: isOwnGoal ? 'Own Goal' : (CELEBRATION_LABELS[scorer.celebration] || ''),
        assistName: assist ? assist.name : null,
        isOwnGoal,
        minute: `${this.getDisplayMinutes() + 1}'`,
        speedKmh: clamp(shotSpeedKmh, 38, 148),
      };

      this.emitEvent('goal', this.lastGoalInfo);
      this.emitEvent('commentary', {
        text: isOwnGoal
          ? `OWN GOAL! Unfortunate deflection off ${scorer.name}!`
          : `GOOOAL! ${scorer.name} (#${scorer.number}) fires it home for ${this.teams[scoringTeam].name}!`,
      });
      return;
    }

    const endSign = Math.sign(b.x) || 1;
    const defendingTeam = this.ownGoalX(0) * endSign > 0 ? 0 : 1;
    if (b.isShot && Math.abs(b.z) < goalHalfW + 3.2) {
      this.emitEvent('ooh', { intensity: 0.8 });
    }
    if (b.lastTouchTeam === defendingTeam) {
      const cornerZ = b.z >= 0 ? halfWid - 0.6 : -halfWid + 0.6;
      const cornerX = endSign * (halfLen - 0.6);
      this._setupSetPiece('CORNER', 1 - defendingTeam, cornerX, cornerZ);
    } else {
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
          passPreviewId: this.teamControl[0].passPreviewId,
          chargeAction: this.teamControl[0].chargeAction,
          charge: clamp(this.teamControl[0].chargeTime / 0.82, 0, 1),
          aimX: +(this.teamControl[0].input.mx || 0).toFixed(2),
          aimZ: +(this.teamControl[0].input.mz || 0).toFixed(2),
        },
        {
          activeId: this.teamControl[1].activeId,
          nextSwitchId: this.teamControl[1].nextSwitchId,
          passPreviewId: this.teamControl[1].passPreviewId,
          chargeAction: this.teamControl[1].chargeAction,
          charge: clamp(this.teamControl[1].chargeTime / 0.82, 0, 1),
          aimX: +(this.teamControl[1].input.mx || 0).toFixed(2),
          aimZ: +(this.teamControl[1].input.mz || 0).toFixed(2),
        },
      ],
      ball: {
        x: +this.ball.x.toFixed(3),
        y: +this.ball.y.toFixed(3),
        z: +this.ball.z.toFixed(3),
        vx: +this.ball.vx.toFixed(2),
        vy: +this.ball.vy.toFixed(2),
        vz: +this.ball.vz.toFixed(2),
        spinX: +this.ball.spinX.toFixed(2),
        spinY: +this.ball.spinY.toFixed(2),
        spinZ: +(this.ball.spinZ || 0).toFixed(2),
        ownerId: this.ball.ownerId,
        netRipple: +this.ball.netRipple.toFixed(2),
      },
      players: this.players.map((p) => ({
        id: p.id,
        team: p.team,
        role: p.role,
        name: p.name,
        number: p.number,
        x: +p.x.toFixed(3),
        z: +p.z.toFixed(3),
        vx: +p.vx.toFixed(2),
        vz: +p.vz.toFixed(2),
        facing: +p.facing.toFixed(3),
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
