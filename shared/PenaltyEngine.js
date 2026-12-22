import { sanitizeTeam, PLAY_STYLES, CELEBRATION_LABELS } from './presets.js';
import { resolveKitClash } from './FootballEngine.js';
import {
  PHYS,
  clamp,
  safeNum,
  sanitizeBallState,
  stepBallSubstepped,
  solveBallisticShotToPlane,
} from './BallPhysics.js';

const BALL_RADIUS = PHYS.BALL_RADIUS;

const PITCH_CFG = {
  length: 104,
  width: 66,
  goalWidth: 7.5,
  goalHeight: 2.65,
  goalDepth: 2.8,
  penaltyDepth: 16.5,
  penaltyWidth: 38,
  centerRadius: 9.15,
};

const GOAL_X = PITCH_CFG.length * 0.5;       // +52m
const SPOT_X = GOAL_X - 11.2;                // +40.8m (official 11m penalty spot)
const GK_LINE_X = GOAL_X - 0.55;             // +51.45m

const DIFF_AI = {
  easy:   { gkReadChance: 0.24, gkDiveSpeed: 7.2, kickAcc: 0.72 },
  medium: { gkReadChance: 0.42, gkDiveSpeed: 8.6, kickAcc: 0.85 },
  pro:    { gkReadChance: 0.58, gkDiveSpeed: 9.8, kickAcc: 0.94 },
};

function buildKickerOrder(team) {
  const orderWeight = { FWD: 0, MID: 1, DEF: 2, GK: 3 };
  return team.roster
    .map((p, idx) => ({ ...p, rosterIdx: idx }))
    .sort((a, b) => (orderWeight[a.role] ?? 2) - (orderWeight[b.role] ?? 2));
}

export class PenaltyEngine {
  constructor(options = {}) {
    this.mode = 'penalty';
    this.format = 'penalty';
    this.difficulty = DIFF_AI[options.difficulty] ? options.difficulty : 'medium';
    this.diff = DIFF_AI[this.difficulty];
    this.humanTeams = new Set(options.humanTeams || [0]);

    const t0 = sanitizeTeam(options.homeTeam, 0);
    const t1 = resolveKitClash(t0, sanitizeTeam(options.awayTeam, 1));
    this.teams = [t0, t1];

    this.kickerOrders = [
      buildKickerOrder(this.teams[0]),
      buildKickerOrder(this.teams[1]),
    ];

    this.score = [0, 0];
    this.kicksTaken = [0, 0];
    this.history = [[], []];
    this.round = 1;
    this.kickingTeam = 0;
    this.suddenDeath = false;
    this.winner = null;

    this.phase = 'AIMING';
    this.phaseTimer = 10.0;
    this.paused = false;
    this.simTime = 0;

    this.aimZ = 0;
    this.aimY = 1.15;
    this.chargeActive = false;
    this.chargeTime = 0;
    this.chosenPower = 0.65;
    this.chosenFinesse = false;
    this.isPanenka = false;

    this.gkAimSide = 0;
    this.gkAimHigh = 0;
    this.gkLocked = false;
    this.gkDiveActive = false;

    this.aiKickDelay = 1.8;
    this.aiDecidedGk = false;

    this.lastOutcome = null;
    this.lastGoalInfo = null;
    this.events = [];
    this.eventSeq = 1;

    this.stats = {
      possessionTicks: [1, 1],
      shots: [0, 0],
      shotsOnTarget: [0, 0],
      passes: [0, 0],
      tackles: [0, 0],
      saves: [0, 0],
      misses: [0, 0],
    };

    this.inputs = [this._emptyInput(), this._emptyInput()];

    this.ball = {
      x: SPOT_X,
      y: BALL_RADIUS,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      spinX: 0,
      spinY: 0,
      spinZ: 0,
      ownerId: null,
      netRipple: 0,
      resolved: false,
      hitPost: false,
      postPart: null,
    };

    this.players = [];
    this.kickerPlayer = null;
    this.gkPlayer = null;

    this._setupTurn();
  }

  _emptyInput() {
    return {
      mx: 0,
      mz: 0,
      sprint: false,
      finesse: false,
      passBtn: false,
      throughBtn: false,
      shootBtn: false,
      lobBtn: false,
      switchSeq: 0,
    };
  }

  setPaused(flag) {
    this.paused = Boolean(flag);
  }

  setTeamInput(teamId, input) {
    if (!input || (teamId !== 0 && teamId !== 1)) return;
    const dst = this.inputs[teamId];
    dst.mx = clamp(safeNum(Number(input.mx), 0), -1, 1);
    dst.mz = clamp(safeNum(Number(input.mz), 0), -1, 1);
    dst.sprint = Boolean(input.sprint);
    dst.finesse = Boolean(input.finesse);
    dst.passBtn = Boolean(input.passBtn);
    dst.throughBtn = Boolean(input.throughBtn);
    dst.shootBtn = Boolean(input.shootBtn);
    dst.lobBtn = Boolean(input.lobBtn);
    // Optional direct mobile touch penalty dive zone (eFootball mobile tap-to-dive!)
    if (input.mobileDive && typeof input.mobileDive === 'object') {
      dst.mobileDive = {
        side: clamp(Number(input.mobileDive.side) || 0, -1, 1),
        high: input.mobileDive.high ? 1 : 0,
        lock: Boolean(input.mobileDive.lock),
      };
    } else {
      dst.mobileDive = null;
    }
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

  _setupTurn() {
    const kTeam = this.kickingTeam;
    const gTeam = 1 - kTeam;
    const kickIndex = this.kicksTaken[kTeam];
    const kOrder = this.kickerOrders[kTeam];
    const kickerInfo = kOrder[kickIndex % kOrder.length];
    const gkInfo = this.teams[gTeam].roster[0];

    this.phase = 'AIMING';
    this.phaseTimer = 10.0;
    this.aimZ = 0;
    this.aimY = 1.15;
    this.chargeActive = false;
    this.chargeTime = 0;
    this.chosenPower = 0.65;
    this.chosenFinesse = false;
    this.isPanenka = false;

    this.gkAimSide = 0;
    this.gkAimHigh = 0;
    this.gkLocked = false;
    this.gkDiveActive = false;
    this.aiDecidedGk = false;
    this.aiKickDelay = 1.35 + Math.random() * 1.1;

    this.ball.x = SPOT_X;
    this.ball.y = BALL_RADIUS;
    this.ball.z = 0;
    this.ball.vx = 0;
    this.ball.vy = 0;
    this.ball.vz = 0;
    this.ball.spinX = 0;
    this.ball.spinY = 0;
    this.ball.spinZ = 0;
    this.ball.ownerId = null;
    this.ball.netRipple = 0;
    this.ball.resolved = false;
    this.ball.hitPost = false;
    this.ball.postPart = null;

    this.players = [];

    // Authentic left-footed vs right-footed penalty approach!
    const LEFT_FOOTED = new Set(['Messi', 'Marcelo', 'Roberto Carlos', 'Salah', 'Haaland', 'Theo', 'Ashley Cole']);
    const isLeftFoot = LEFT_FOOTED.has(kickerInfo.name);
    this.kickerIsLeftFoot = isLeftFoot;
    this.kickerPlayer = {
      id: kTeam * 16 + kickerInfo.rosterIdx,
      team: kTeam,
      role: kickerInfo.role,
      name: kickerInfo.name,
      number: kickerInfo.number,
      pace: kickerInfo.pace,
      shoot: kickerInfo.shoot,
      pass: kickerInfo.pass,
      style: kickerInfo.style || 'power_athlete',
      celebration: kickerInfo.celebration || 'knee_slide',
      height: kickerInfo.height || 1.0,
      build: kickerInfo.build || 1.0,
      skin: kickerInfo.skin || '#e0ac69',
      hair: kickerInfo.hair || 'short',
      hairColor: kickerInfo.hairColor || '#1b1714',
      beard: Boolean(kickerInfo.beard),
      bootColor: kickerInfo.bootColor || '#00f5a0',
      x: SPOT_X - 4.2,
      z: isLeftFoot ? 0.92 : -0.92,
      vx: 0,
      vz: 0,
      facing: isLeftFoot ? -0.2 : 0.2,
      stamina: 1.0,
      animState: 'idle',
      animTimer: 0,
      diveDirZ: 0,
      diveDirY: 0,
      appearanceSeed: (kTeam * 31 + kickerInfo.rosterIdx * 17 + kickerInfo.name.length * 7) % 1000,
    };
    this.players.push(this.kickerPlayer);

    this.gkPlayer = {
      id: gTeam * 16 + 0,
      team: gTeam,
      role: 'GK',
      name: gkInfo.name,
      number: gkInfo.number,
      pace: gkInfo.pace,
      shoot: gkInfo.shoot,
      pass: gkInfo.pass,
      style: gkInfo.style || 'sweeper_keeper',
      celebration: gkInfo.celebration || 'fist_pump',
      height: gkInfo.height || 1.05,
      build: gkInfo.build || 1.03,
      skin: gkInfo.skin || '#efc5a1',
      hair: gkInfo.hair || 'short',
      hairColor: gkInfo.hairColor || '#241c18',
      beard: Boolean(gkInfo.beard),
      bootColor: gkInfo.bootColor || '#f59e0b',
      x: GK_LINE_X,
      z: 0,
      vx: 0,
      vz: 0,
      facing: Math.PI,
      stamina: 1.0,
      animState: 'idle',
      animTimer: 0,
      diveDirZ: 0,
      diveDirY: 0,
      appearanceSeed: (gTeam * 31 + gkInfo.name.length * 7) % 1000,
    };
    this.players.push(this.gkPlayer);

    for (let t = 0; t < 2; t++) {
      let placed = 0;
      for (let i = 0; i < this.teams[t].roster.length && placed < 4; i++) {
        const info = this.teams[t].roster[i];
        const pid = t * 16 + i;
        if (pid === this.kickerPlayer.id || pid === this.gkPlayer.id) continue;
        this.players.push({
          id: pid,
          team: t,
          role: info.role,
          name: info.name,
          number: info.number,
          style: info.style || 'power_athlete',
          celebration: info.celebration || 'knee_slide',
          height: info.height || 1.0,
          build: info.build || 1.0,
          skin: info.skin || '#e0ac69',
          hair: info.hair || 'short',
          hairColor: info.hairColor || '#1b1714',
          beard: Boolean(info.beard),
          bootColor: info.bootColor || '#00f5a0',
          x: 6 + (t === 0 ? -1.5 : 1.5),
          z: (t === 0 ? -1 : 1) * (3.5 + placed * 2.1),
          vx: 0,
          vz: 0,
          facing: 0,
          stamina: 1,
          animState: 'idle',
          animTimer: placed * 0.7,
          diveDirZ: 0,
          diveDirY: 0,
          appearanceSeed: (t * 31 + i * 17 + info.name.length * 7) % 1000,
        });
        placed++;
      }
    }

    this.emitEvent('whistle', { kind: 'setpiece' });
    this.emitEvent('commentary', {
      text: `${this.suddenDeath ? 'SUDDEN DEATH! ' : `Round ${this.round}: `}${this.kickerPlayer.name} (#${this.kickerPlayer.number}) steps up against ${this.gkPlayer.name}!`,
    });
  }

  step(dt) {
    if (this.paused || this.phase === 'FULLTIME') return;
    dt = clamp(safeNum(dt, 1 / 60), 0.0001, 0.05);
    this.simTime += dt;

    const kTeam = this.kickingTeam;
    const gTeam = 1 - kTeam;
    const kInp = this.inputs[kTeam];
    const gInp = this.inputs[gTeam];

    if (this.ball.netRipple > 0) {
      this.ball.netRipple = Math.max(0, this.ball.netRipple - dt * 1.4);
    }

    if (this.phase === 'AIMING') {
      this.phaseTimer -= dt;

      if (this.humanTeams.has(kTeam)) {
        const aimSpeedZ = 5.4;
        const aimSpeedY = 2.6;
        const maxZ = PITCH_CFG.goalWidth * 0.5 * 1.12;
        const maxY = PITCH_CFG.goalHeight * 1.10;
        const scale = this.chargeActive ? 0.45 : 1.0;

        this.aimZ = clamp(this.aimZ + kInp.mx * aimSpeedZ * scale * dt, -maxZ, maxZ);
        this.aimY = clamp(this.aimY - kInp.mz * aimSpeedY * scale * dt, 0.25, maxY);

        const shootHeld = kInp.shootBtn || kInp.passBtn;
        if (shootHeld) {
          this.chargeActive = true;
          this.chargeTime = Math.min(1.0, this.chargeTime + dt * 1.18);
          // Latch finesse during charge so releasing Q 1 frame early doesn't lose curve!
          if (kInp.finesse) this.chosenFinesse = true;
        } else if (this.chargeActive) {
          this._beginRunup(clamp(this.chargeTime, 0.14, 1.0), this.chosenFinesse);
        }

        if (this.phase === 'AIMING' && this.phaseTimer <= 0) {
          const timeoutPower = this.chargeActive ? clamp(this.chargeTime, 0.25, 0.92) : 0.62;
          this._beginRunup(timeoutPower, this.chosenFinesse);
        }
      } else {
        this.aiKickDelay -= dt;
        if (this.aiKickDelay <= 0) {
          const halfW = PITCH_CFG.goalWidth * 0.5;
          const sidePick = Math.random();
          this.aimZ =
            sidePick < 0.42
              ? -(halfW * (0.45 + Math.random() * 0.46))
              : sidePick < 0.84
              ? halfW * (0.45 + Math.random() * 0.46)
              : (Math.random() - 0.5) * 1.1;
          this.aimY = Math.random() < 0.52 ? 0.45 + Math.random() * 0.65 : 1.45 + Math.random() * 0.85;
          const aiPower = 0.52 + Math.random() * 0.34;
          this._beginRunup(aiPower, Math.random() < 0.3);
        }
      }

      this._updateGkSelection(gTeam, gInp, dt);
      return;
    }

    if (this.phase === 'RUNUP') {
      this.phaseTimer -= dt;
      this._updateGkSelection(gTeam, gInp, dt);

      const kp = this.kickerPlayer;
      const targetX = SPOT_X - 0.62;
      const targetZ = this.kickerIsLeftFoot ? 0.16 : -0.16;
      const dx = targetX - kp.x;
      const dz = targetZ - kp.z;
      const d = Math.hypot(dx, dz) || 1;
      const spd = 7.4;
      const stepDist = Math.min(d, Math.min(spd, d * 8) * dt);
      kp.vx = (dx / d) * (stepDist / dt);
      kp.vz = (dz / d) * (stepDist / dt);
      kp.x = Math.min(targetX, kp.x + (dx / d) * stepDist);
      kp.z += (dz / d) * stepDist;
      if (d > 0.08) {
        kp.facing = Math.atan2(targetZ - kp.z, targetX - kp.x);
      }
      kp.animState = 'jog';
      kp.animTimer += dt * 10;

      this.gkPlayer.animTimer += dt * 4;

      if (this.phaseTimer <= 0 || d < 0.32) {
        this._strikePenalty();
      }
      return;
    }

    if (this.phase === 'FLIGHT') {
      this.phaseTimer -= dt;
      const kDamp = Math.exp(-9 * dt);
      this.kickerPlayer.vx *= kDamp;
      this.kickerPlayer.vz *= kDamp;
      if (this.phaseTimer < 1.55) {
        this.kickerPlayer.animState = 'idle';
      }

      if (!this.gkDiveActive) {
        this._launchGkDive();
      }

      const gk = this.gkPlayer;
      if (gk.animState === 'dive') {
        const maxZ = PITCH_CFG.goalWidth * 0.5 - 0.25;
        gk.z = clamp(gk.z + gk.vz * dt, -maxZ, maxZ);
        gk.vz *= Math.exp(-2.8 * dt);
      }

      this._stepPenaltyBallSubstepped(dt, false);

      if (!this.ball.resolved && this.phaseTimer <= 0) {
        this._resolveOutcome('miss', this.ball.hitPost ? (this.ball.postPart === 'crossbar' ? 'OFF THE CROSSBAR!' : 'OFF THE POST!') : 'WIDE OF THE TARGET!');
      }
      return;
    }

    if (this.phase === 'RESULT') {
      this.phaseTimer -= dt;
      this._stepPenaltyBallSubstepped(dt, true);

      // Smoothly land & damp goalkeeper dive instead of freezing mid-air!
      const gk = this.gkPlayer;
      if (gk.animState === 'dive') {
        const maxZ = PITCH_CFG.goalWidth * 0.5 - 0.25;
        gk.z = clamp(gk.z + gk.vz * dt, -maxZ, maxZ);
        gk.vz *= Math.exp(-5.0 * dt);
        if (this.phaseTimer < 1.35) gk.animState = 'idle';
      }

      if (this.lastOutcome === 'goal') {
        if (this.kickerPlayer.animState !== 'celebrate') {
          this.kickerPlayer.animState = 'celebrate';
          this.kickerPlayer.animTimer = 0;
        }
        this.kickerPlayer.animTimer += dt;
        // Face slightly toward the broadcast celebration camera so face, crest & pose shine!
        this.kickerPlayer.facing = Math.PI * 0.80;
        for (const pl of this.players) {
          if (pl.id !== this.kickerPlayer.id && pl.id !== this.gkPlayer.id) {
            pl.animState = pl.team === this.kickingTeam ? 'celebrate_mate' : 'dejected';
            pl.animTimer += dt;
          }
        }
      } else {
        this.kickerPlayer.animState = 'dejected';
        this.kickerPlayer.animTimer += dt;
        for (const pl of this.players) {
          if (pl.id !== this.kickerPlayer.id && pl.id !== this.gkPlayer.id) {
            pl.animState = pl.team !== this.kickingTeam ? 'celebrate_mate' : 'dejected';
            pl.animTimer += dt;
          }
        }
      }

      if (this.phaseTimer <= 0) {
        this._advanceShootout();
      }
    }
  }

  _updateGkSelection(gTeam, gInp, dt) {
    const gk = this.gkPlayer;
    if (this.humanTeams.has(gTeam)) {
      const canEditMobile = this.phase === 'AIMING' || !this.gkLocked;
      if (gInp.mobileDive && canEditMobile) {
        this.gkAimSide = gInp.mobileDive.side;
        this.gkAimHigh = gInp.mobileDive.high;
        if (gInp.mobileDive.lock) this.gkLocked = true;
      } else if (!this.gkLocked) {
        if (gInp.mx < -0.25) this.gkAimSide = -1;
        else if (gInp.mx > 0.25) this.gkAimSide = 1;
        else this.gkAimSide = 0;

        if (gInp.mz < -0.25) this.gkAimHigh = 1;
        else if (gInp.mz > 0.25) this.gkAimHigh = 0;

        if (gInp.shootBtn || gInp.passBtn) {
          this.gkLocked = true;
        }
      }
      const previewZ = this.gkAimSide * 0.42;
      gk.z += (previewZ - gk.z) * (1 - Math.exp(-6 * dt));
    } else if (!this.aiDecidedGk && this.phase === 'RUNUP') {
      this.aiDecidedGk = true;
      const gkStyleBonus = gk.style === 'sweeper_keeper' ? 0.05 : 0;
      if (Math.random() < this.diff.gkReadChance + gkStyleBonus) {
        this.gkAimSide = this.aimZ < -0.8 ? -1 : this.aimZ > 0.8 ? 1 : 0;
        this.gkAimHigh = this.aimY > 1.35 ? 1 : 0;
      } else {
        const r = Math.random();
        this.gkAimSide = r < 0.44 ? -1 : r < 0.88 ? 1 : 0;
        this.gkAimHigh = Math.random() < 0.45 ? 1 : 0;
      }
      this.gkLocked = true;
    }
  }

  _beginRunup(power, finesse) {
    this.phase = 'RUNUP';
    this.phaseTimer = 0.52;
    this.chosenPower = power;
    this.chosenFinesse = finesse;
    this.isPanenka = power < 0.24;
    this.chargeActive = false;
  }

  _strikePenalty() {
    this.phase = 'FLIGHT';
    this.phaseTimer = 2.0;

    const kp = this.kickerPlayer;
    const power = this.chosenPower;
    const finesse = this.chosenFinesse;
    const isPanenka = this.isPanenka;

    // Slight authentic accuracy variance; overcharging past 91% risks hitting crossbar or going over!
    const errScale = (1 - kp.shoot / 108) * (0.4 + power * 0.85);
    const jitterZ = (Math.random() - 0.5) * errScale * 1.25;
    let targetZ = this.aimZ + jitterZ;
    let targetY = clamp(this.aimY + (Math.random() - 0.5) * errScale * 0.45, BALL_RADIUS + 0.05, PITCH_CFG.goalHeight * 1.35);
    if (power > 0.91) {
      targetY += (power - 0.91) * 7.2;
    }

    const st = PLAY_STYLES[kp.style] || PLAY_STYLES.power_athlete;
    let spinY = 0;
    let spinX = 0;
    if (isPanenka) {
      spinX = -14.0; // authentic backspin float!
      targetY = clamp(targetY, 1.05, PITCH_CFG.goalHeight - 0.35);
    } else if (finesse) {
      const cornerSign = targetZ >= 0 ? 1 : -1;
      spinY = cornerSign * (15.5 + power * 8.0) * st.curveMult;
      spinX = 6.5 * power;
    } else {
      spinX = 10.5 * power; // crisp dipping topspin
    }

    const speed = isPanenka ? 11.2 : clamp((19.0 + power * 15.8) * st.shotPowerMult, 18.0, 39.0);

    // Exact iterative aerodynamic ballistic solver (drag + gravity + 3D Magnus!) so Sweet-Spot hits Aim Reticle!
    const solved = solveBallisticShotToPlane(
      this.ball.x, this.ball.y, this.ball.z,
      GOAL_X, targetY, targetZ,
      speed, spinX, spinY
    );

    this.ball.vx = solved.vx;
    this.ball.vy = solved.vy;
    this.ball.vz = solved.vz;
    this.ball.spinX = spinX;
    this.ball.spinY = spinY;
    this.ball.spinZ = 0;
    sanitizeBallState(this.ball);

    kp.animState = 'kick';
    kp.facing = Math.atan2(solved.vz, solved.vx);

    this.stats.shots[this.kickingTeam]++;
    if (Math.abs(targetZ) < PITCH_CFG.goalWidth * 0.5 - BALL_RADIUS && targetY < PITCH_CFG.goalHeight - BALL_RADIUS) {
      this.stats.shotsOnTarget[this.kickingTeam]++;
    }

    this.emitEvent('kick', { kind: isPanenka ? 'lob' : finesse ? 'finesse' : 'shoot', power, x: this.ball.x, z: this.ball.z });
    this._launchGkDive();
  }

  _launchGkDive() {
    this.gkDiveActive = true;
    const gk = this.gkPlayer;

    if (this.gkAimSide === 0) {
      gk.animState = 'idle';
      gk.vz = 0;
      gk.diveDirZ = 0;
      gk.diveDirY = this.gkAimHigh ? 0.9 : 0.2;
    } else {
      gk.animState = 'dive';
      gk.diveDirZ = this.gkAimSide;
      gk.diveDirY = this.gkAimHigh ? 0.85 : 0.18;
      const diveSpd = this.humanTeams.has(gk.team) ? 9.5 : this.diff.gkDiveSpeed;
      gk.vz = this.gkAimSide * diveSpd;
    }
  }

  _stepPenaltyBallSubstepped(dt, postResolved = false) {
    const b = this.ball;
    const goalHalfW = PITCH_CFG.goalWidth * 0.5;
    const goalH = PITCH_CFG.goalHeight;
    let postEventThisStep = null;

    const events = stepBallSubstepped(
      b,
      dt,
      PITCH_CFG,
      { checkGoalFrame: true, inGoalNet: postResolved && this.lastOutcome === 'goal', singleGoalPosX: true },
      (ball) => {
        if (postResolved || ball.resolved) return false;

        // 1. Substepped Goalkeeper Save Check (aligned toward outstretched gloves along gkAimSide!)
        if (ball.x >= GK_LINE_X - 0.72 && ball.x <= GOAL_X + 0.12 && ball.vx > 0) {
          const gk = this.gkPlayer;
          const gloveCenterZ = gk.z + this.gkAimSide * 0.42;
          const dz = Math.abs(ball.z - gloveCenterZ);
          const reachZ = this.gkAimSide === 0 ? 1.12 : 1.38;
          let inHeight = false;
          if (this.gkAimSide === 0) {
            inHeight = ball.y <= (this.gkAimHigh ? 2.45 : 2.15);
          } else if (this.gkAimHigh === 1) {
            inHeight = ball.y >= 0.72 && ball.y <= 2.64;
          } else {
            inHeight = ball.y <= 1.65;
          }

          if (dz <= reachZ && inHeight) {
            ball.vx = -Math.max(5.5, ball.vx * 0.34);
            ball.vy = Math.max(2.6, Math.abs(ball.vy) * 0.45);
            ball.vz = (ball.z >= gk.z ? 1 : -1) * 7.8;
            ball.spinX = 0;
            ball.spinY = 0;
            this.stats.saves[1 - this.kickingTeam]++;
            this.emitEvent('save', { kind: 'parry', gkName: gk.name });
            this.emitEvent('ooh', { intensity: 0.9 });
            this._resolveOutcome('save', `SAVED BY ${gk.name.toUpperCase()}!`);
            return true;
          }
        }

        // 2. Whole-ball crossed Goal Line (supports authentic Post-and-In & Bar-and-In goals!)
        if (ball.x >= GOAL_X + BALL_RADIUS) {
          if (Math.abs(ball.z) < goalHalfW - 0.04 && ball.y < goalH - 0.04) {
            ball.netRipple = 1.0;
            const speedKmh = clamp(Math.round(Math.hypot(ball.vx, ball.vz) * 3.6), 42, 145);
            this.score[this.kickingTeam]++;
            const goalInfo = {
              team: this.kickingTeam,
              teamName: this.teams[this.kickingTeam].name,
              shortName: this.teams[this.kickingTeam].shortName,
              scorerId: this.kickerPlayer.id,
              scorerName: this.kickerPlayer.name,
              scorerNumber: this.kickerPlayer.number,
              celebration: this.kickerPlayer.celebration,
              celebrationLabel: CELEBRATION_LABELS[this.kickerPlayer.celebration] || '',
              assistName: ball.hitPost
                ? 'In Off the Woodwork!'
                : this.isPanenka
                ? 'Panenka Chip!'
                : this.chosenFinesse
                ? 'Finesse Curl!'
                : null,
              isOwnGoal: false,
              minute: this.suddenDeath ? `SD ${this.round}` : `RD ${this.round}`,
              speedKmh,
            };
            this.lastGoalInfo = goalInfo;
            this.emitEvent('goal', goalInfo);
            this._resolveOutcome(
              'goal',
              ball.hitPost
                ? `IN OFF THE ${ball.postPart === 'crossbar' ? 'CROSSBAR' : 'POST'}! ${this.kickerPlayer.name} scores!`
                : this.isPanenka
                ? `CHEEKY PANENKA BY ${this.kickerPlayer.name.toUpperCase()}!`
                : `GOAL! ${this.kickerPlayer.name} buries it!`
            );
            return true;
          } else {
            this.stats.misses[this.kickingTeam]++;
            this._resolveOutcome('miss', ball.y >= goalH ? 'OVER THE BAR!' : 'WIDE OF THE POST!');
            return true;
          }
        }

        // 3. Rebounded cleanly AWAY from goal or stalled sideways after hitting woodwork -> resolve miss!
        if (ball.hitPost && ((ball.vx < -0.5 && ball.x < GOAL_X - 1.2) || (Math.abs(ball.vx) < 1.0 && Math.abs(ball.z) > goalHalfW + 0.5))) {
          this.stats.misses[this.kickingTeam]++;
          this._resolveOutcome('miss', ball.postPart === 'crossbar' ? 'OFF THE CROSSBAR!' : 'OFF THE POST!');
          return true;
        }

        return false;
      }
    );

    for (const ev of events) {
      if (ev.type === 'post' && !b.hitPost) {
        b.hitPost = true;
        b.postPart = ev.part;
        postEventThisStep = ev;
      } else if (ev.type === 'bounce') {
        this.emitEvent('bounce', { impact: ev.impact, x: ev.x, z: ev.z });
      } else if (ev.type === 'net') {
        this.emitEvent('net', { speed: ev.speed });
      }
    }
    if (postEventThisStep) {
      this.emitEvent('post', {});
      this.emitEvent('ooh', { intensity: 1.0 });
    }
  }

  _resolveOutcome(result, headline) {
    this.ball.resolved = true;
    this.lastOutcome = result;
    this.phase = 'RESULT';
    this.phaseTimer = result === 'goal' ? 2.85 : 2.2;

    const kTeam = this.kickingTeam;
    this.kicksTaken[kTeam]++;
    this.history[kTeam].push({
      result,
      scorerName: this.kickerPlayer.name,
      number: this.kickerPlayer.number,
    });

    this.emitEvent('commentary', { text: headline });
    if (result !== 'goal') {
      if (result === 'miss') this.emitEvent('ooh', { intensity: 0.75 });
      this.emitEvent('setpiece', { kind: result, team: kTeam, label: headline });
    }
  }

  _checkShootoutWinner() {
    const t0 = this.kicksTaken[0];
    const t1 = this.kicksTaken[1];
    const s0 = this.score[0];
    const s1 = this.score[1];

    if (t0 <= 5 && t1 <= 5) {
      const rem0 = 5 - t0;
      const rem1 = 5 - t1;
      if (s0 > s1 + rem1) return 0;
      if (s1 > s0 + rem0) return 1;
      if (t0 === 5 && t1 === 5 && s0 === s1) {
        this.suddenDeath = true;
      }
      return null;
    }

    if (t0 === t1 && s0 !== s1) {
      return s0 > s1 ? 0 : 1;
    }
    return null;
  }

  _advanceShootout() {
    const win = this._checkShootoutWinner();
    if (win !== null) {
      this.winner = win;
      this.phase = 'FULLTIME';
      this.emitEvent('whistle', { kind: 'fulltime' });
      this.emitEvent('commentary', {
        text: `${this.teams[win].name} WINS THE PENALTY SHOOTOUT ${this.score[0]} - ${this.score[1]}!`,
      });
      return;
    }

    if (this.kickingTeam === 1) {
      this.round++;
    }
    this.kickingTeam = 1 - this.kickingTeam;
    this._setupTurn();
  }

  getSnapshot(includeEvents = true, viewerTeam = null) {
    const canSeeAim = viewerTeam === null ? this.humanTeams.has(this.kickingTeam) : viewerTeam === this.kickingTeam;
    const canSeeGkDive =
      this.phase === 'FLIGHT' ||
      this.phase === 'RESULT' ||
      (viewerTeam === null ? this.humanTeams.has(1 - this.kickingTeam) : viewerTeam === 1 - this.kickingTeam);

    const activeKickerId = this.kickerPlayer ? this.kickerPlayer.id : 0;
    const activeGkId = this.gkPlayer ? this.gkPlayer.id : 0;
    const charge = this.chargeActive ? clamp(this.chargeTime, 0, 1) : 0;

    return {
      mode: 'penalty',
      format: 'penalty',
      pitch: PITCH_CFG,
      phase: this.phase,
      paused: this.paused,
      half: this.suddenDeath ? 2 : 1,
      clock: this.suddenDeath ? `SD ${this.round}` : `RD ${this.round}/5`,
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
          activeId: this.kickingTeam === 0 ? activeKickerId : activeGkId,
          nextSwitchId: null,
          chargeAction: this.kickingTeam === 0 && this.chargeActive ? (this.chosenFinesse ? 'curve' : 'shoot') : null,
          charge: this.kickingTeam === 0 ? charge : 0,
        },
        {
          activeId: this.kickingTeam === 1 ? activeKickerId : activeGkId,
          nextSwitchId: null,
          chargeAction: this.kickingTeam === 1 && this.chargeActive ? (this.chosenFinesse ? 'curve' : 'shoot') : null,
          charge: this.kickingTeam === 1 ? charge : 0,
        },
      ],
      penalty: {
        kickingTeam: this.kickingTeam,
        gkTeam: 1 - this.kickingTeam,
        round: this.round,
        suddenDeath: this.suddenDeath,
        timer: Math.max(0, +this.phaseTimer.toFixed(1)),
        history: this.history,
        winner: this.winner,
        lastOutcome: this.lastOutcome,
        kickerName: this.kickerPlayer?.name || '',
        kickerNumber: this.kickerPlayer?.number || 10,
        gkName: this.gkPlayer?.name || '',
        gkNumber: this.gkPlayer?.number || 1,
        goalX: GOAL_X,
        spotX: SPOT_X,
        aim: canSeeAim
          ? {
              z: +this.aimZ.toFixed(2),
              y: +this.aimY.toFixed(2),
              charge: +charge.toFixed(2),
              finesse: this.chosenFinesse,
            }
          : null,
        gkDive: canSeeGkDive
          ? {
              side: this.gkAimSide,
              high: this.gkAimHigh,
              locked: this.gkLocked,
            }
          : null,
      },
      ball: {
        x: +this.ball.x.toFixed(3),
        y: +this.ball.y.toFixed(3),
        z: +this.ball.z.toFixed(3),
        vx: +this.ball.vx.toFixed(2),
        vy: +this.ball.vy.toFixed(2),
        vz: +this.ball.vz.toFixed(2),
        spinX: +this.ball.spinX.toFixed(2),
        spinY: +this.ball.spinY.toFixed(2),
        ownerId: null,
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
        stamina: 1,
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
        possession: [50, 50],
        shots: this.stats.shots,
        shotsOnTarget: this.stats.shotsOnTarget,
        passes: this.stats.saves,
        tackles: this.stats.misses,
      },
      events: includeEvents ? this.consumeEvents() : [],
    };
  }
}
