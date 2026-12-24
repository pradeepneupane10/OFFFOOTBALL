// Authentic eFootball Mobile Classic Touch Controls
// - Floating left-side 360° analog joystick (multi-touch pointerId isolated!)
// - Context-sensitive right-side Diamond Pad (dynamically morphs Attack <-> Defense!)
// - eFootball "Controlled Shot" swipe-down gesture on SHOOT for Finesse Curve!
// - Dedicated Penalty Shootout Touch Pad (Kicker: Shoot/Curve/Panenka, GK: 5-Zone Dive Pad!)

export class MobileTouchController {
  constructor() {
    this.root = document.getElementById('mobile-controls');
    this.joyZone = document.getElementById('mobile-joy-zone');
    this.joyBase = document.getElementById('mobile-joy-base');
    this.joyKnob = document.getElementById('mobile-joy-knob');

    this.matchPad = document.getElementById('mobile-match-pad');
    this.penKickPad = document.getElementById('mobile-pen-kick-pad');
    this.penGkPad = document.getElementById('mobile-pen-gk-pad');

    this.btnPass = document.getElementById('mbtn-pass');
    this.btnThrough = document.getElementById('mbtn-through');
    this.btnShoot = document.getElementById('mbtn-shoot');
    this.btnLob = document.getElementById('mbtn-lob');
    this.btnDash = document.getElementById('mbtn-dash');
    this.btnCurve = document.getElementById('mbtn-curve');

    // Auto-detect mobile/tablet touch devices
    const isCoarse = window.matchMedia?.('(pointer: coarse)')?.matches;
    const isSmallTouch = ('ontouchstart' in window || navigator.maxTouchPoints > 0) && window.innerWidth <= 1080;
    this.enabled = Boolean(isCoarse || isSmallTouch);
    this.visibleInMatch = false;

    // Live analog & button state consumed cleanly by InputController
    this.state = {
      mx: 0,
      mz: 0,
      sprint: false,
      finesse: false,
      passBtn: false,
      throughBtn: false,
      shootBtn: false,
      lobBtn: false,
      switchSeq: 0,
      mobileDive: null,
    };

    // Quick-tap latches so 30Hz multiplayer polling never drops a tap
    this.latched = {
      passBtn: false,
      throughBtn: false,
      shootBtn: false,
      lobBtn: false,
    };

    this._joyPointerId = null;
    this._joyOrigin = { x: 0, y: 0 };
    this._joyMaxR = 52;
    this._shootPointerId = null;
    this._shootStartY = 0;
    this._panenkaTimer = null;
    this._finesseReleaseTimer = null;

    this._bindJoystick();
    this._bindActionButtons();
    this._syncVisibility();
  }

  isEnabled() {
    return this.enabled;
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    this._resetState();
    this._syncVisibility();
    return this.enabled;
  }

  toggle() {
    return this.setEnabled(!this.enabled);
  }

  setMatchActive(flag) {
    this.visibleInMatch = Boolean(flag);
    if (!this.visibleInMatch) this._resetState();
    this._syncVisibility();
  }

  _syncVisibility() {
    if (!this.root) return;
    this.root.classList.toggle('hidden', !(this.enabled && this.visibleInMatch));
  }

  _resetState() {
    this._joyPointerId = null;
    this._shootPointerId = null;
    clearTimeout(this._panenkaTimer);
    clearTimeout(this._finesseReleaseTimer);
    this.state.mx = 0;
    this.state.mz = 0;
    this.state.sprint = false;
    this.state.finesse = false;
    this.state.passBtn = false;
    this.state.throughBtn = false;
    this.state.shootBtn = false;
    this.state.lobBtn = false;
    this.state.mobileDive = null;
    if (this.joyBase) this.joyBase.classList.remove('active');
    if (this.joyKnob) this.joyKnob.style.transform = 'translate(-50%, -50%)';
    document.querySelectorAll('.mbtn.pressed').forEach((el) => el.classList.remove('pressed'));
  }

  // Dynamically switch eFootball labels between Attack, Defense, Penalty Kicker, and Penalty GK!
  updateContext(snapshot, myTeamIndex) {
    if (!this.enabled || !this.visibleInMatch || !snapshot) return;

    const isPen = snapshot.mode === 'penalty' && Boolean(snapshot.penalty);
    if (isPen) {
      const amKicker = snapshot.penalty.kickingTeam === myTeamIndex;
      this.matchPad.classList.add('hidden');
      this.penKickPad.classList.toggle('hidden', !amKicker);
      this.penGkPad.classList.toggle('hidden', amKicker);
      this.joyZone.classList.toggle('hidden', !amKicker);

      // Clear stale mobileDive on new turn or when switching to kicker
      if (amKicker || snapshot.phase === 'RESULT') {
        this.state.mobileDive = null;
        document.querySelectorAll('.mpgk-btn.selected').forEach((el) => el.classList.remove('selected'));
      }
      return;
    }

    // Standard Football Match: Attack vs Defense eFootball Classic Pad!
    this.matchPad.classList.remove('hidden');
    this.penKickPad.classList.add('hidden');
    this.penGkPad.classList.add('hidden');
    this.joyZone.classList.remove('hidden');
    this.state.mobileDive = null;

    const owner = snapshot.ball.ownerId !== null
      ? snapshot.players.find((p) => p.id === snapshot.ball.ownerId)
      : null;
    const isAttack = Boolean(
      (owner && owner.team === myTeamIndex) ||
      (!owner && snapshot.phase === 'PLAY' && snapshot.control[myTeamIndex]?.chargeAction)
    );

    this.matchPad.classList.toggle('mode-defense', !isAttack);
    this.btnPass.querySelector('.mbtn-lbl').textContent = isAttack ? 'PASS' : 'SWITCH';
    this.btnThrough.querySelector('.mbtn-lbl').textContent = isAttack ? 'THROUGH' : 'GK RUSH';
    this.btnShoot.querySelector('.mbtn-lbl').textContent = isAttack ? 'SHOOT' : 'TACKLE';
    this.btnLob.querySelector('.mbtn-lbl').textContent = isAttack ? 'CROSS' : 'SLIDE';
    this.btnDash.querySelector('.mbtn-lbl').textContent = isAttack ? 'DASH' : 'PRESS';
    if (this.btnCurve) this.btnCurve.classList.toggle('hidden', !isAttack);
  }

  _bindJoystick() {
    if (!this.joyZone) return;

    const updateStick = (clientX, clientY) => {
      const dx = clientX - this._joyOrigin.x;
      const dy = clientY - this._joyOrigin.y;
      const dist = Math.hypot(dx, dy);
      const clamped = Math.min(dist, this._joyMaxR);
      // Smooth progressive analog curve (micro-dribble accuracy near center, full sprint at rim!)
      const dead = 5;
      const lin = dist > dead ? Math.min(1, (clamped - dead) / (this._joyMaxR - dead)) : 0;
      const curved = Math.pow(lin, 1.15);
      const nx = dist > dead ? (dx / dist) * curved : 0;
      const ny = dist > dead ? (dy / dist) * curved : 0;
      this.state.mx = nx;
      this.state.mz = ny;

      const knobX = dist > 0.1 ? (dx / dist) * clamped : 0;
      const knobY = dist > 0.1 ? (dy / dist) * clamped : 0;
      this.joyKnob.style.transform = `translate(calc(-50% + ${knobX.toFixed(1)}px), calc(-50% + ${knobY.toFixed(1)}px))`;
    };

    this.joyZone.addEventListener('pointerdown', (e) => {
      if (this._joyPointerId !== null) return;
      e.preventDefault();
      this._joyPointerId = e.pointerId;
      this.joyZone.setPointerCapture?.(e.pointerId);
      const rect = this.joyZone.getBoundingClientRect();
      this._joyOrigin.x = e.clientX;
      this._joyOrigin.y = e.clientY;
      this.joyBase.style.left = `${e.clientX - rect.left}px`;
      this.joyBase.style.top = `${e.clientY - rect.top}px`;
      this.joyBase.classList.add('active');
      updateStick(e.clientX, e.clientY);
    });

    this.joyZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this._joyPointerId) return;
      e.preventDefault();
      updateStick(e.clientX, e.clientY);
    });

    const endStick = (e) => {
      if (e.pointerId !== this._joyPointerId) return;
      this._joyPointerId = null;
      this.state.mx = 0;
      this.state.mz = 0;
      this.joyBase.classList.remove('active');
      this.joyKnob.style.transform = 'translate(-50%, -50%)';
    };
    this.joyZone.addEventListener('pointerup', endStick);
    this.joyZone.addEventListener('pointercancel', endStick);
    this.joyZone.addEventListener('lostpointercapture', endStick);
  }

  _bindHoldButton(el, prop, latchProp = null, extraDown = null, extraUp = null) {
    if (!el) return;
    let activePid = null;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      activePid = e.pointerId;
      el.setPointerCapture?.(e.pointerId);
      el.classList.add('pressed');
      if (navigator.vibrate) navigator.vibrate(10);
      if (prop) this.state[prop] = true;
      if (latchProp) this.latched[latchProp] = true;
      if (extraDown) extraDown(e);
    });
    const release = (e) => {
      if (activePid !== null && e.pointerId !== activePid) return;
      activePid = null;
      el.classList.remove('pressed');
      if (prop) this.state[prop] = false;
      if (extraUp) extraUp(e);
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', release);
  }

  _bindActionButtons() {
    // Standard eFootball Match Pad
    this._bindHoldButton(this.btnDash, 'sprint');
    this._bindHoldButton(this.btnPass, 'passBtn', 'passBtn');
    this._bindHoldButton(this.btnThrough, 'throughBtn', 'throughBtn');
    this._bindHoldButton(this.btnLob, 'lobBtn', 'lobBtn');
    this._bindHoldButton(this.btnCurve, 'finesse');

    // SHOOT button with authentic eFootball "Controlled Shot" swipe-down finesse gesture!
    if (this.btnShoot) {
      this.btnShoot.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this._shootPointerId = e.pointerId;
        this._shootStartY = e.clientY;
        this.btnShoot.setPointerCapture?.(e.pointerId);
        this.btnShoot.classList.add('pressed');
        this.state.shootBtn = true;
        this.latched.shootBtn = true;
      });
      this.btnShoot.addEventListener('pointermove', (e) => {
        if (e.pointerId !== this._shootPointerId) return;
        // Swipe down > 22px on SHOOT triggers eFootball Controlled Finesse Shot!
        if (e.clientY - this._shootStartY > 22) {
          this.state.finesse = true;
          this.btnShoot.classList.add('is-finesse');
        }
      });
      const endShoot = (e) => {
        if (e.pointerId !== this._shootPointerId) return;
        this._shootPointerId = null;
        this.btnShoot.classList.remove('pressed', 'is-finesse');
        this.state.shootBtn = false;
        clearTimeout(this._finesseReleaseTimer);
        this._finesseReleaseTimer = setTimeout(() => {
          if (!this.btnCurve?.classList.contains('pressed')) this.state.finesse = false;
        }, 40);
      };
      this.btnShoot.addEventListener('pointerup', endShoot);
      this.btnShoot.addEventListener('pointercancel', endShoot);
      this.btnShoot.addEventListener('lostpointercapture', endShoot);
    }

    // Dedicated Penalty Shootout Kicker Pad (SHOOT, CURVE SHOT, 1-TAP PANENKA)
    this._bindHoldButton(document.getElementById('mbtn-pen-shoot'), 'shootBtn', 'shootBtn');
    this._bindHoldButton(
      document.getElementById('mbtn-pen-curve'),
      'shootBtn',
      'shootBtn',
      () => { this.state.finesse = true; },
      () => {
        clearTimeout(this._finesseReleaseTimer);
        this._finesseReleaseTimer = setTimeout(() => { this.state.finesse = false; }, 50);
      }
    );
    const btnPanenka = document.getElementById('mbtn-pen-panenka');
    if (btnPanenka) {
      btnPanenka.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        clearTimeout(this._panenkaTimer);
        btnPanenka.classList.add('pressed');
        // Quick pulse triggers light-power Panenka chip!
        this.state.finesse = false;
        this.state.shootBtn = true;
        this.latched.shootBtn = true;
        this._panenkaTimer = setTimeout(() => {
          this.state.shootBtn = false;
          btnPanenka.classList.remove('pressed');
        }, 70);
      });
    }

    // Dedicated Penalty Shootout 5-Zone Goalkeeper Dive Pad (re-pickable anytime during AIMING!)
    document.querySelectorAll('.mpgk-btn').forEach((btn) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        document.querySelectorAll('.mpgk-btn.selected').forEach((el) => el.classList.remove('selected'));
        btn.classList.add('selected');
        this.state.mobileDive = {
          side: Number(btn.dataset.side) || 0,
          high: Number(btn.dataset.high) || 0,
          lock: false,
        };
      });
    });
  }

  consumePoll() {
    if (!this.enabled || !this.visibleInMatch) return null;
    const out = {
      mx: this.state.mx,
      mz: this.state.mz,
      sprint: this.state.sprint,
      finesse: this.state.finesse,
      passBtn: this.state.passBtn || this.latched.passBtn,
      throughBtn: this.state.throughBtn || this.latched.throughBtn,
      shootBtn: this.state.shootBtn || this.latched.shootBtn,
      lobBtn: this.state.lobBtn || this.latched.lobBtn,
      switchSeq: this.state.switchSeq,
      mobileDive: this.state.mobileDive,
    };
    this.latched.passBtn = false;
    this.latched.throughBtn = false;
    this.latched.shootBtn = false;
    this.latched.lobBtn = false;
    return out;
  }
}
