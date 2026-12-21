import { sanitizeTeam, PLAY_STYLES, CELEBRATION_LABELS } from './presets.js';

const GRAVITY = 19.5;
const AIR_DRAG = 0.22;
const MAGNUS_COEFF = 0.36;
const BALL_RADIUS = 0.24;
const POST_RADIUS = 0.13;

// Standard full-size stadium pitch & goal dimensions for cinematic penalties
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

const GOAL_X = PITCH_CFG.length * 0.5;       // +52m (right goal)
const SPOT_X = GOAL_X - 11.2;                // Official 11m penalty spot (+40.8m)
const GK_LINE_X = GOAL_X - 0.55;             // GK starts right on goal line (+51.45m)

const DIFF_AI = {
  easy:   { gkReadChance: 0.24, gkDiveSpeed: 7.2, kickAcc: 0.72 },
  medium: { gkReadChance: 0.42, gkDiveSpeed: 8.6, kickAcc: 0.85 },
  pro:    { gkReadChance: 0.58, gkDiveSpeed: 9.8, kickAcc: 0.94 },
};

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function buildKickerOrder(team) {
  // Put FWDs first, then MIDs, then DEFs, then GK last — just like real shootouts!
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

    this.teams = [
      sanitizeTeam(options.homeTeam, 0),
      sanitizeTeam(options.awayTeam, 1),
    ];

    this.kickerOrders = [
      buildKickerOrder(this.teams[0]),
      buildKickerOrder(this.teams[1]),
    ];

    // Shootout match tracking
    this.score = [0, 0];
    this.kicksTaken = [0, 0];
    this.history = [[], []]; // each item: { result: 'goal'|'save'|'miss', scorerName, number }
    this.round = 1;
    this.kickingTeam = 0;    // alternates 0 -> 1 -> 0 -> 1 ...
    this.suddenDeath = false;
    this.winner = null;      // null | 0 | 1

    // Turn state machine: 'AIMING' -> 'RUNUP' -> 'FLIGHT' -> 'RESULT' -> next kick or 'FULLTIME'
    this.phase = 'AIMING';
    this.phaseTimer = 9.0;   // 9s aim clock so friends keep pace lively
    this.paused = false;
    this.simTime = 0;

    // Secret Kicker Aim & Power (sanitized per player in getSnapshotForTeam!)
    this.aimZ = 0;           // -goalHalfW*1.12 .. +goalHalfW*1.12 (Note: in behind-kicker camera looking +X, Left is -Z and Right is +Z!)
    this.aimY = 1.15;        // 0.28 .. goalHeight*1.12
    this.chargeActive = false;
    this.chargeTime = 0;
    this.chosenPower = 0.65;
    this.chosenFinesse = false;
    this.isPanenka = false;

    // Secret Goalkeeper Dive Choice (-1 left/-Z, 0 center, +1 right/+Z; height 0 low, 1 high)
    this.gkAimSide = 0;      // -1 | 0 | 1
    this.gkAimHigh = 0;      // 0 | 1
    this.gkLocked = false;
    this.gkDiveActive = false;

    // AI timers
    this.aiKickDelay = 1.8;
    this.aiDecidedGk = false;

    // Result banner info
    this.lastOutcome = null;
    this.lastGoalInfo = null;
    this.events = [];
    this.eventSeq = 1;

    // Stats (keeps compatibility with full-time modal!)
    this.stats = {
      possessionTicks: [1, 1],
      shots: [0, 0],
      shotsOnTarget: [0, 0],
      passes: [0, 0],
      tackles: [0, 0], // we'll store GK Saves in tackles slot or dedicated penalty stats
      saves: [0, 0],
      misses: [0, 0],
    };

    // Per-team inputs
    this.inputs = [this._emptyInput(), this._emptyInput()];
    this.prevBtns = [
      { shoot: false, pass: false },
      { shoot: false, pass: false },
    ];

    // Ball
    this.ball = {
      x: SPOT_X,
      y: BALL_RADIUS,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      spinX: 0,
      spinY: 0,
      ownerId: null,
      netRipple: 0,
      resolved: false,
      hitPost: false,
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
    dst.mx = clamp(Number(input.mx) || 0, -1, 1);
    dst.mz = clamp(Number(input.mz) || 0, -1, 1);
    dst.sprint = Boolean(input.sprint);
    dst.finesse = Boolean(input.finesse);
    dst.passBtn = Boolean(input.passBtn);
    dst.throughBtn = Boolean(input.throughBtn);
    dst.shootBtn = Boolean(input.shootBtn);
    dst.lobBtn = Boolean(input.lobBtn);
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

    // Reset ball cleanly on the penalty spot
    this.ball.x = SPOT_X;
    this.ball.y = BALL_RADIUS;
    this.ball.z = 0;
    this.ball.vx = 0;
    this.ball.vy = 0;
    this.ball.vz = 0;
    this.ball.spinX = 0;
    this.ball.spinY = 0;
    this.ball.ownerId = null;
    this.ball.netRipple = 0;
    this.ball.resolved = false;
    this.ball.hitPost = false;

    // Build active Kicker, active Goalkeeper, and teammates watching dramatically from the center circle!
    this.players = [];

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
      z: -0.9,
      vx: 0,
      vz: 0,
      facing: 0.2,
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
      facing: Math.PI, // facing the penalty spot (-X)
      stamina: 1.0,
      animState: 'idle',
      animTimer: 0,
      diveDirZ: 0,
      diveDirY: 0,
      appearanceSeed: (gTeam * 31 + gkInfo.name.length * 7) % 1000,
    };
    this.players.push(this.gkPlayer);

    // Add 4 teammates per side standing watching near the halfway line for authentic stadium atmosphere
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
    dt = Math.min(dt, 0.05);
    this.simTime += dt;

    const kTeam = this.kickingTeam;
    const gTeam = 1 - kTeam;
    const kInp = this.inputs[kTeam];
    const gInp = this.inputs[gTeam];

    if (this.ball.netRipple > 0) {
      this.ball.netRipple = Math.max(0, this.ball.netRipple - dt * 1.4);
    }

    // === 1. AIMING PHASE ===
    if (this.phase === 'AIMING') {
      this.phaseTimer -= dt;

      // Update Kicker controls (Human or AI)
      if (this.humanTeams.has(kTeam)) {
        // Behind-the-kicker camera looking toward +X:
        // Left key (mx < 0) -> aim LEFT on screen (-Z)
        // Right key (mx > 0) -> aim RIGHT on screen (+Z)
        // Up key (mz < 0) -> aim HIGHER (+Y)
        // Down key (mz > 0) -> aim LOWER (-Y)
        const aimSpeedZ = 5.4;
        const aimSpeedY = 2.6;
        const maxZ = PITCH_CFG.goalWidth * 0.5 * 1.14;
        const maxY = PITCH_CFG.goalHeight * 1.12;

        if (!this.chargeActive) {
          this.aimZ = clamp(this.aimZ + kInp.mx * aimSpeedZ * dt, -maxZ, maxZ);
          this.aimY = clamp(this.aimY - kInp.mz * aimSpeedY * dt, 0.25, maxY);
        } else {
          // Allow subtle fine-tuning while charging!
          this.aimZ = clamp(this.aimZ + kInp.mx * aimSpeedZ * 0.45 * dt, -maxZ, maxZ);
          this.aimY = clamp(this.aimY - kInp.mz * aimSpeedY * 0.45 * dt, 0.25, maxY);
        }

        const shootHeld = kInp.shootBtn || kInp.passBtn;
        if (shootHeld) {
          this.chargeActive = true;
          this.chargeTime = Math.min(1.0, this.chargeTime + dt * 1.18);
          this.chosenFinesse = kInp.finesse;
        } else if (this.chargeActive) {
          this._beginRunup(clamp(this.chargeTime, 0.14, 1.0), this.chosenFinesse);
        }

        // Auto-kick if aim clock hits 0
        if (this.phase === 'AIMING' && this.phaseTimer <= 0) {
          this._beginRunup(0.62, false);
        }
      } else {
        // AI Kicker waits naturally, picks a smart corner, then runs up!
        this.aiKickDelay -= dt;
        if (this.aiKickDelay <= 0) {
          const halfW = PITCH_CFG.goalWidth * 0.5;
          const sidePick = Math.random();
          this.aimZ =
            sidePick < 0.42
              ? -(halfW * (0.45 + Math.random() * 0.48))
              : sidePick < 0.84
              ? halfW * (0.45 + Math.random() * 0.48)
              : (Math.random() - 0.5) * 1.2;
          this.aimY = Math.random() < 0.52 ? 0.45 + Math.random() * 0.65 : 1.45 + Math.random() * 0.9;
          const aiPower = 0.52 + Math.random() * 0.36;
          this._beginRunup(aiPower, Math.random() < 0.3);
        }
      }

      // Update Goalkeeper dive selection (Human can adjust during AIMING & RUNUP!)
      this._updateGkSelection(gTeam, gInp, dt);
      return;
    }

    // === 2. RUNUP PHASE (0.52s dramatic approach to the spot!) ===
    if (this.phase === 'RUNUP') {
      this.phaseTimer -= dt;
      this._updateGkSelection(gTeam, gInp, dt);

      const kp = this.kickerPlayer;
      const targetX = SPOT_X - 0.58;
      const targetZ = -0.15;
      const dx = targetX - kp.x;
      const dz = targetZ - kp.z;
      const d = Math.hypot(dx, dz) || 1;
      const spd = 7.4;
      kp.vx = (dx / d) * Math.min(spd, d * 8);
      kp.vz = (dz / d) * Math.min(spd, d * 8);
      kp.x += kp.vx * dt;
      kp.z += kp.vz * dt;
      kp.facing = Math.atan2(targetZ - kp.z, targetX - kp.x);
      kp.animState = 'jog';
      kp.animTimer += dt * 10;

      // Subtle GK anticipation sway on the line
      this.gkPlayer.animTimer += dt * 4;

      if (this.phaseTimer <= 0 || d < 0.35) {
        this._strikePenalty();
      }
      return;
    }

    // === 3. FLIGHT PHASE (Ball rockets toward goal & GK dives!) ===
    if (this.phase === 'FLIGHT') {
      this.phaseTimer -= dt;
      this.kickerPlayer.vx *= 0.86;
      this.kickerPlayer.vz *= 0.86;
      if (this.phaseTimer < 1.55) {
        this.kickerPlayer.animState = 'idle';
      }

      // Allow last-millisecond human GK dive trigger if they didn't lock early!
      if (!this.gkDiveActive) {
        this._launchGkDive();
      }

      // Move diving GK along the goal line
      const gk = this.gkPlayer;
      if (gk.animState === 'dive') {
        gk.z = clamp(gk.z + gk.vz * dt, -(PITCH_CFG.goalWidth * 0.5 + 0.6), PITCH_CFG.goalWidth * 0.5 + 0.6);
        gk.vz *= Math.pow(0.28, dt);
      }

      // Integrate 3D ball physics + Magnus curve
      this._stepPenaltyBall(dt);

      // Safety resolution if ball slowed down in box after save/post
      if (!this.ball.resolved && this.phaseTimer <= 0) {
        this._resolveOutcome('miss', 'Wide of the target!');
      }
      return;
    }

    // === 4. RESULT PHASE (Celebration / Save reaction before next kick!) ===
    if (this.phase === 'RESULT') {
      this.phaseTimer -= dt;
      this._stepPenaltyBall(dt, true);

      if (this.lastOutcome === 'goal') {
        if (this.kickerPlayer.animState !== 'celebrate') {
          this.kickerPlayer.animState = 'celebrate';
          this.kickerPlayer.animTimer = 0;
        }
        this.kickerPlayer.animTimer += dt;
        // Turn toward camera slightly for iconic celebration showcase!
        this.kickerPlayer.facing = Math.PI * 0.85;
      } else {
        this.kickerPlayer.animState = 'idle';
      }

      if (this.phaseTimer <= 0) {
        this._advanceShootout();
      }
    }
  }

  _updateGkSelection(gTeam, gInp, dt) {
    const gk = this.gkPlayer;
    if (this.humanTeams.has(gTeam)) {
      if (gInp.mx < -0.25) this.gkAimSide = -1;
      else if (gInp.mx > 0.25) this.gkAimSide = 1;
      else if (Math.abs(gInp.mx) <= 0.15 && (gInp.passBtn || gInp.shootBtn)) {
        // Keep current side if pressing action button with neutral stick
      } else if (!this.gkLocked && Math.abs(gInp.mx) < 0.1) {
        // Gentle return to center only if not locked yet? Better: sticky left/center/right using explicit keys!
        // Let's keep sticky selection unless pressing opposite or Up/Down neutral!
      }

      // Make keyboard GK selection super intuitive:
      // Hold Left/A = Left, Hold Right/D = Right, Release both (unless locked with Space/J) = Center!
      if (!this.gkLocked) {
        if (gInp.mx < -0.25) this.gkAimSide = -1;
        else if (gInp.mx > 0.25) this.gkAimSide = 1;
        else this.gkAimSide = 0;

        if (gInp.mz < -0.25) this.gkAimHigh = 1;
        else if (gInp.mz > 0.25) this.gkAimHigh = 0;

        if (gInp.shootBtn || gInp.passBtn) {
          this.gkLocked = true;
        }
      }

      // Subtle authentic GK step on the line (capped small so kicker doesn't get a huge giveaway!)
      const previewZ = this.gkAimSide * 0.42;
      gk.z += (previewZ - gk.z) * Math.min(1, 6 * dt);
    } else if (!this.aiDecidedGk && this.phase === 'RUNUP') {
      // Fair AI GK guess: sometimes reads the kick, otherwise guesses left/right/center naturally
      this.aiDecidedGk = true;
      if (Math.random() < this.diff.gkReadChance) {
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
    this.phaseTimer = 1.85;

    const kp = this.kickerPlayer;
    const power = this.chosenPower;
    const finesse = this.chosenFinesse;
    const isPanenka = this.isPanenka;

    // Slight realism variance (higher shoot rating = tighter precision; overcharge > 0.91 adds height risk!)
    const errScale = (1 - kp.shoot / 108) * (0.45 + power * 0.9);
    const jitterZ = (Math.random() - 0.5) * errScale * 1.4;
    let targetZ = this.aimZ + jitterZ;
    let targetY = this.aimY + (Math.random() - 0.5) * errScale * 0.55;
    if (power > 0.91) {
      targetY += (power - 0.91) * 7.8; // overcharged shots can rocket over the bar!
    }

    // Finesse spin bends the ball into the corner (boosted by flair/low_gravity play style!)
    const st = PLAY_STYLES[kp.style] || PLAY_STYLES.power_athlete;
    let spinY = 0;
    if (finesse && !isPanenka) {
      const curveSign = targetZ >= 0 ? -1 : 1;
      spinY = curveSign * (11.0 + power * 6.5) * st.curveMult;
      targetZ -= curveSign * (1.15 * st.curveMult);
    }

    const dx = GOAL_X - this.ball.x;
    const dz = targetZ - this.ball.z;
    const horizDist = Math.hypot(dx, dz) || 1;

    const speed = isPanenka ? 12.2 : (18.5 + power * 15.8) * st.shotPowerMult;
    const flightTime = horizDist / speed;

    // Solve exact initial vy so ball arrives at targetY at the goal line (accounting for gravity!)
    const dy = targetY - this.ball.y;
    const vy = isPanenka
      ? (dy + 0.5 * GRAVITY * flightTime * flightTime) / flightTime + 1.4
      : (dy + 0.5 * GRAVITY * flightTime * flightTime) / flightTime;

    this.ball.vx = (dx / horizDist) * speed;
    this.ball.vz = (dz / horizDist) * speed;
    this.ball.vy = clamp(vy, 0.5, 13.5);
    this.ball.spinY = spinY;
    this.ball.spinX = isPanenka ? 8 : -5 * power;

    kp.animState = 'kick';
    kp.facing = Math.atan2(dz, dx);

    this.stats.shots[this.kickingTeam]++;
    if (Math.abs(targetZ) < PITCH_CFG.goalWidth * 0.5 && targetY < PITCH_CFG.goalHeight) {
      this.stats.shotsOnTarget[this.kickingTeam]++;
    }

    this.emitEvent('kick', { kind: isPanenka ? 'lob' : finesse ? 'finesse' : 'shoot', power });
    this._launchGkDive();
  }

  _launchGkDive() {
    this.gkDiveActive = true;
    const gk = this.gkPlayer;

    if (this.gkAimSide === 0) {
      // Stay standing center (blocks Panenkas & down-the-middle blasts!)
      gk.animState = 'idle';
      gk.vz = 0;
      gk.diveDirZ = 0;
      gk.diveDirY = this.gkAimHigh ? 0.9 : 0.2;
    } else {
      gk.animState = 'dive';
      gk.diveDirZ = this.gkAimSide;
      gk.diveDirY = this.gkAimHigh ? 0.85 : 0.18;
      // Compute crisp dive speed toward the chosen corner!
      const diveSpd = this.humanTeams.has(gk.team) ? 9.4 : this.diff.gkDiveSpeed;
      gk.vz = this.gkAimSide * diveSpd;
    }
  }

  _stepPenaltyBall(dt, postResolved = false) {
    const b = this.ball;
    const drag = Math.exp(-AIR_DRAG * dt);
    const magAx = b.spinY * b.vz * MAGNUS_COEFF;
    const magAz = -b.spinY * b.vx * MAGNUS_COEFF;
    b.vx = (b.vx + magAx * dt) * drag;
    b.vz = (b.vz + magAz * dt) * drag;
    b.vy -= GRAVITY * dt;
    b.spinY *= Math.exp(-0.7 * dt);

    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.z += b.vz * dt;

    if (b.y < BALL_RADIUS) {
      b.y = BALL_RADIUS;
      if (Math.abs(b.vy) > 1.2) {
        b.vy = -b.vy * 0.52;
        b.vx *= 0.88;
        b.vz *= 0.88;
      } else {
        b.vy = 0;
        b.vx *= Math.pow(0.25, dt);
        b.vz *= Math.pow(0.25, dt);
      }
    }

    const goalHalfW = PITCH_CFG.goalWidth * 0.5;
    const goalH = PITCH_CFG.goalHeight;
    const backNetX = GOAL_X + PITCH_CFG.goalDepth - BALL_RADIUS;

    // Inside goal net damping once scored!
    if (postResolved) {
      if (b.x > backNetX) {
        b.x = backNetX;
        b.vx = -Math.abs(b.vx) * 0.2;
        b.netRipple = 1.0;
      }
      if (b.x > GOAL_X && Math.abs(b.z) > goalHalfW - BALL_RADIUS) {
        b.z = Math.sign(b.z) * (goalHalfW - BALL_RADIUS);
        b.vz = -b.vz * 0.25;
        b.netRipple = 1.0;
      }
      if (b.x > GOAL_X && b.y > goalH - BALL_RADIUS) {
        b.y = goalH - BALL_RADIUS;
        b.vy = -Math.abs(b.vy) * 0.2;
      }
      return;
    }

    // 1. Check Goalkeeper Save right around the goal line!
    if (!b.resolved && b.x >= GK_LINE_X - 0.85 && b.x <= GOAL_X + 0.25 && b.vx > 0) {
      const gk = this.gkPlayer;
      const dz = Math.abs(b.z - gk.z);
      const reachZ = this.gkAimSide === 0 ? 1.15 : 1.52;
      // Height reach: low dive covers 0..1.55m, high dive covers 0.85..2.58m, standing center covers 0..2.35m!
      let inHeight = false;
      if (this.gkAimSide === 0) {
        inHeight = b.y <= 2.38;
      } else if (this.gkAimHigh === 1) {
        inHeight = b.y >= 0.72 && b.y <= 2.62;
      } else {
        inHeight = b.y <= 1.62;
      }

      if (dz <= reachZ && inHeight) {
        // SAVED!! Deflect dramatically wide/out!
        b.vx = -Math.max(5.5, b.vx * 0.32);
        b.vy = Math.max(2.6, Math.abs(b.vy) * 0.5);
        b.vz = (b.z >= gk.z ? 1 : -1) * 7.8;
        this.stats.saves[1 - this.kickingTeam]++;
        this.emitEvent('save', { kind: 'parry', gkName: gk.name });
        this._resolveOutcome('save', `SAVED BY ${gk.name.toUpperCase()}!`);
        return;
      }
    }

    // 2. Check Goalpost & Crossbar collisions!
    if (!b.resolved && b.x >= GOAL_X - BALL_RADIUS - POST_RADIUS && b.x <= GOAL_X + BALL_RADIUS + POST_RADIUS) {
      const nearPost = Math.abs(Math.abs(b.z) - goalHalfW) <= POST_RADIUS + BALL_RADIUS && b.y <= goalH + POST_RADIUS;
      const nearBar = Math.abs(b.z) <= goalHalfW + POST_RADIUS && Math.abs(b.y - goalH) <= POST_RADIUS + BALL_RADIUS;
      if (nearPost || nearBar) {
        b.hitPost = true;
        b.vx = -b.vx * 0.58;
        b.vy = Math.abs(b.vy) * 0.5 + 2.2;
        b.vz += (b.z >= 0 ? 1 : -1) * 2.5;
        b.x = GOAL_X - BALL_RADIUS - POST_RADIUS - 0.04;
        this.emitEvent('post', {});
        this._resolveOutcome('miss', nearBar ? 'OFF THE CROSSBAR!' : 'OFF THE POST!');
        return;
      }
    }

    // 3. Ball crossed goal line!
    if (!b.resolved && b.x > GOAL_X + BALL_RADIUS * 0.35) {
      if (Math.abs(b.z) < goalHalfW - 0.06 && b.y < goalH - 0.06) {
        // GOOOAL!!
        b.netRipple = 1.0;
        const speedKmh = clamp(Math.round(Math.hypot(b.vx, b.vz) * 3.6), 44, 138);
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
          assistName: this.isPanenka ? 'Panenka Chip!' : this.chosenFinesse ? 'Finesse Curl!' : null,
          isOwnGoal: false,
          minute: this.suddenDeath ? `SD ${this.round}` : `RD ${this.round}`,
          speedKmh,
        };
        this.lastGoalInfo = goalInfo;
        this.emitEvent('goal', goalInfo);
        this._resolveOutcome('goal', this.isPanenka ? `CHEEKY PANENKA BY ${this.kickerPlayer.name.toUpperCase()}!` : `GOAL! ${this.kickerPlayer.name} buries it!`);
      } else {
        this.stats.misses[this.kickingTeam]++;
        this._resolveOutcome('miss', b.y >= goalH ? 'OVER THE BAR!' : 'WIDE OF THE POST!');
      }
    }
  }

  _resolveOutcome(result, headline) {
    this.ball.resolved = true;
    this.lastOutcome = result;
    this.phase = 'RESULT';
    this.phaseTimer = result === 'goal' ? 2.65 : 2.25;

    const kTeam = this.kickingTeam;
    this.kicksTaken[kTeam]++;
    this.history[kTeam].push({
      result, // 'goal' | 'save' | 'miss'
      scorerName: this.kickerPlayer.name,
      number: this.kickerPlayer.number,
    });

    this.emitEvent('commentary', { text: headline });
    if (result !== 'goal') {
      this.emitEvent('setpiece', { kind: result, team: kTeam, label: headline });
    }
  }

  _checkShootoutWinner() {
    const t0 = this.kicksTaken[0];
    const t1 = this.kicksTaken[1];
    const s0 = this.score[0];
    const s1 = this.score[1];

    // Standard 5-round early clinch check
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

    // Sudden Death: only evaluate once BOTH teams have taken the same number of kicks in the round!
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

    // Switch kicking team & increment round when Away finishes
    if (this.kickingTeam === 1) {
      this.round++;
    }
    this.kickingTeam = 1 - this.kickingTeam;
    this._setupTurn();
  }

  getSnapshot(includeEvents = true, viewerTeam = null) {
    // viewerTeam = 0 | 1 (for secure per-player hidden aim/dive in multiplayer!), or null for solo (defaults to team 0)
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
        // Privacy-protected aim reticle (ONLY sent to the kicker!)
        aim: canSeeAim
          ? {
              z: +this.aimZ.toFixed(2),
              y: +this.aimY.toFixed(2),
              charge: +charge.toFixed(2),
              finesse: this.chosenFinesse,
            }
          : null,
        // Privacy-protected GK dive choice (ONLY sent to the keeper until ball is kicked!)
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
        x: +p.x.toFixed(2),
        z: +p.z.toFixed(2),
        vx: +p.vx.toFixed(2),
        vz: +p.vz.toFixed(2),
        facing: +p.facing.toFixed(2),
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
