// Unified Keyboard + Xbox/PlayStation Gamepad Input Controller with Tap Latching

export class InputController {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.mobileTouch = callbacks.mobileTouch || null;
    this.enabled = false;
    this.keys = new Set();
    this.switchSeq = 0;

    // Latch quick taps so 30Hz network polling never drops a crisp tap!
    this.latched = {
      passBtn: false,
      throughBtn: false,
      shootBtn: false,
      lobBtn: false,
    };

    this.prevPadSwitch = false;
    this.prevPadPause = false;
    this._lastMobileSwitchSeq = 0;
    this.gamepadConnectedName = null;
    // Smooth analog keyboard steering vector (eliminates stiff 8-way 1990s grid snapping!)
    this._smoothKbX = 0;
    this._smoothKbZ = 0;
    this._lastPollTime = performance.now();

    this._onKeyDown = (e) => {
      // Ignore keys when typing inside input fields / team editor!
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const code = e.code;
      if (code === 'Escape' || code === 'KeyP') {
        // Always allow Escape/P to toggle pause AND unpause!
        if (this.callbacks.onPause) {
          e.preventDefault();
          this.callbacks.onPause();
        }
        return;
      }
      if (code === 'KeyV' && this.enabled && this.callbacks.onCamera) {
        e.preventDefault();
        this.callbacks.onCamera();
        return;
      }
      if (code === 'KeyM' && this.enabled && this.callbacks.onMute) {
        e.preventDefault();
        this.callbacks.onMute();
        return;
      }

      if (!this.enabled) return;

      if (
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab'].includes(code)
      ) {
        e.preventDefault();
      }

      const wasDown = this.keys.has(code);
      this.keys.add(code);

      if (!wasDown) {
        if (code === 'Tab' || code === 'KeyC') {
          this.switchSeq++;
        }
        if (code === 'Space' || code === 'KeyK') this.latched.passBtn = true;
        if (code === 'KeyE' || code === 'KeyI') this.latched.throughBtn = true;
        if (code === 'KeyJ' || code === 'Enter') this.latched.shootBtn = true;
        if (code === 'KeyL' || code === 'KeyU') this.latched.lobBtn = true;
      }
    };

    this._onKeyUp = (e) => {
      this.keys.delete(e.code);
    };

    this._onBlur = () => {
      this.keys.clear();
    };

    this._onGamepadConnected = (e) => {
      this.gamepadConnectedName = e.gamepad.id;
      if (this.callbacks.onGamepadChange) this.callbacks.onGamepadChange(this.gamepadConnectedName);
    };

    this._onGamepadDisconnected = () => {
      this.gamepadConnectedName = null;
      if (this.callbacks.onGamepadChange) this.callbacks.onGamepadChange(null);
    };

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
    window.addEventListener('gamepadconnected', this._onGamepadConnected);
    window.addEventListener('gamepaddisconnected', this._onGamepadDisconnected);
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (!this.enabled) {
      this.keys.clear();
      this.latched.passBtn = false;
      this.latched.throughBtn = false;
      this.latched.shootBtn = false;
      this.latched.lobBtn = false;
    }
  }

  poll() {
    if (!this.enabled) {
      this._smoothKbX = 0;
      this._smoothKbZ = 0;
      return {
        mx: 0,
        mz: 0,
        sprint: false,
        finesse: false,
        passBtn: false,
        throughBtn: false,
        shootBtn: false,
        lobBtn: false,
        switchSeq: this.switchSeq,
      };
    }

    const nowMs = performance.now();
    const pollDt = Math.min(0.05, Math.max(0.004, (nowMs - this._lastPollTime) / 1000));
    this._lastPollTime = nowMs;

    let rawX = 0;
    let rawZ = 0;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) rawX -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) rawX += 1;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) rawZ -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) rawZ += 1;

    if (rawX !== 0 && rawZ !== 0) {
      const inv = 1 / Math.SQRT2;
      rawX *= inv;
      rawZ *= inv;
    }

    // Smooth analog keyboard steering ramp (carves fluid 360-deg football curves instead of rigid 45-deg snapping!)
    const kbRate = (rawX === 0 && rawZ === 0) ? 24 : 16;
    const kbBlend = 1 - Math.exp(-kbRate * pollDt);
    this._smoothKbX += (rawX - this._smoothKbX) * kbBlend;
    this._smoothKbZ += (rawZ - this._smoothKbZ) * kbBlend;
    if (Math.hypot(this._smoothKbX, this._smoothKbZ) < 0.03 && rawX === 0 && rawZ === 0) {
      this._smoothKbX = 0;
      this._smoothKbZ = 0;
    }
    let mx = this._smoothKbX;
    let mz = this._smoothKbZ;
    const smMag = Math.hypot(mx, mz);
    if (smMag > 1) {
      mx /= smMag;
      mz /= smMag;
    }

    let sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    let finesse = this.keys.has('KeyQ') || this.keys.has('KeyO');
    let passBtn = this.keys.has('Space') || this.keys.has('KeyK') || this.latched.passBtn;
    let throughBtn = this.keys.has('KeyE') || this.keys.has('KeyI') || this.latched.throughBtn;
    let shootBtn = this.keys.has('KeyJ') || this.keys.has('Enter') || this.latched.shootBtn;
    let lobBtn = this.keys.has('KeyL') || this.keys.has('KeyU') || this.latched.lobBtn;

    // Consume quick-tap latches
    this.latched.passBtn = false;
    this.latched.throughBtn = false;
    this.latched.shootBtn = false;
    this.latched.lobBtn = false;

    // Standard Xbox / PlayStation Gamepad support (scan all slots, not just index 0!)
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = Array.from(pads || []).find((p) => p && p.connected);
    if (pad) {
      const deadzone = 0.18;
      const ax = Math.abs(pad.axes[0] || 0) > deadzone ? pad.axes[0] : 0;
      const az = Math.abs(pad.axes[1] || 0) > deadzone ? pad.axes[1] : 0;
      if (Math.hypot(ax, az) > 0.15) {
        mx = ax;
        mz = az;
      }
      // Standard mapping: 0=A/Cross (Pass), 1=B/Circle (Shoot), 2=X/Square (Lob/Cross), 3=Y/Triangle (Through)
      // 4=LB (Switch), 5=RB (Finesse), 7=RT (Sprint), 9=Start (Pause)
      if (pad.buttons[0]?.pressed) passBtn = true;
      if (pad.buttons[1]?.pressed) shootBtn = true;
      if (pad.buttons[2]?.pressed) lobBtn = true;
      if (pad.buttons[3]?.pressed) throughBtn = true;
      if (pad.buttons[5]?.pressed) finesse = true;
      if (pad.buttons[7]?.pressed || (pad.buttons[7]?.value || 0) > 0.35) sprint = true;

      const padSwitch = Boolean(pad.buttons[4]?.pressed);
      if (padSwitch && !this.prevPadSwitch) this.switchSeq++;
      this.prevPadSwitch = padSwitch;

      const padPause = Boolean(pad.buttons[9]?.pressed);
      if (padPause && !this.prevPadPause && this.callbacks.onPause) this.callbacks.onPause();
      this.prevPadPause = padPause;
    }

    // Merge eFootball Mobile Touch Controls seamlessly with Keyboard & Gamepad!
    let mobileDive = null;
    if (this.mobileTouch) {
      const m = this.mobileTouch.consumePoll();
      if (m) {
        if (Math.hypot(m.mx, m.mz) > 0.08) {
          mx = m.mx;
          mz = m.mz;
        }
        if (m.sprint) sprint = true;
        if (m.finesse) finesse = true;
        if (m.passBtn) passBtn = true;
        if (m.throughBtn) throughBtn = true;
        if (m.shootBtn) shootBtn = true;
        if (m.lobBtn) lobBtn = true;
        if (m.switchSeq && m.switchSeq > this._lastMobileSwitchSeq) {
          this.switchSeq += m.switchSeq - this._lastMobileSwitchSeq;
          this._lastMobileSwitchSeq = m.switchSeq;
        }
        if (m.mobileDive) mobileDive = m.mobileDive;
      }
    }

    return {
      mx: +mx.toFixed(3),
      mz: +mz.toFixed(3),
      sprint,
      finesse,
      passBtn,
      throughBtn,
      shootBtn,
      lobBtn,
      switchSeq: this.switchSeq,
      mobileDive,
    };
  }
}
