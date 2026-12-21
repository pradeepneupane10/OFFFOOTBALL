// Realistic Broadcast Stadium Web Audio Engine (Zero external audio files required!)
// Layered leather-on-boot kicks, grass bounces, nylon goal-net swishes, slide turf scrapes,
// dynamic crowd "OOOOH!" gasps, and 70,000-fan stadium goal eruptions!

export class StadiumAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.crowdGain = null;
    this.crowdFilter = null;
    this.noiseBuffer = null;
    this.started = false;
    this.roarUntil = 0; // Prevents per-frame updateCrowdExcitement from stomping active goal roars / gasps!
  }

  unlock() {
    if (this.started) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      this.ctx = new AudioCtx();
      this.started = true;
      this._buildSharedNoiseBuffer();
      this._startCrowdBed();
    } catch {
      this.started = false;
    }
  }

  setMuted(flag) {
    this.muted = Boolean(flag);
    if (this.crowdGain && this.ctx) {
      const t = this.ctx.currentTime;
      this.crowdGain.gain.cancelScheduledValues(t);
      this.crowdGain.gain.setTargetAtTime(this.muted ? 0.0001 : 0.055, t, 0.08);
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  _buildSharedNoiseBuffer() {
    if (!this.ctx) return;
    const sr = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, sr * 2, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;
  }

  _startCrowdBed() {
    if (!this.ctx) return;
    const sampleRate = this.ctx.sampleRate;
    const bufferSize = sampleRate * 4;
    const buffer = this.ctx.createBuffer(1, bufferSize, sampleRate);
    const data = buffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      data[i] = (lastOut + 0.036 * white) / 1.036;
      lastOut = data[i];
      data[i] *= 2.9;
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;

    this.crowdFilter = this.ctx.createBiquadFilter();
    this.crowdFilter.type = 'bandpass';
    this.crowdFilter.frequency.value = 500;
    this.crowdFilter.Q.value = 0.72;

    this.crowdGain = this.ctx.createGain();
    this.crowdGain.gain.value = this.muted ? 0.0001 : 0.055;

    noise.connect(this.crowdFilter);
    this.crowdFilter.connect(this.crowdGain);
    this.crowdGain.connect(this.ctx.destination);
    noise.start();
  }

  updateCrowdExcitement(level) {
    if (!this.ctx || !this.crowdGain || this.muted) return;
    const now = this.ctx.currentTime;
    // Never overwrite an active Goal Roar or Stadium Gasp!
    if (now < this.roarUntil) return;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
    this.crowdGain.gain.setTargetAtTime(0.048 + clamped * 0.095, now, 0.28);
    this.crowdFilter.frequency.setTargetAtTime(460 + clamped * 480, now, 0.28);
  }

  // Authentic layered football leather-on-boot acoustic thump + crisp slap transient!
  playKick(power = 0.5, kind = 'pass') {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const pwr = Math.max(0.1, Math.min(1, Number.isFinite(power) ? power : 0.5));
    const isHard = kind === 'shoot' || kind === 'finesse';

    // Layer 1: Hollow pressurized leather ball low-end thump
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    const baseFreq = isHard ? 132 : kind === 'lob' ? 118 : 108;
    osc.frequency.setValueAtTime(baseFreq + pwr * 48, t);
    osc.frequency.exponentialRampToValueAtTime(36, t + (isHard ? 0.12 : 0.09));

    gain.gain.setValueAtTime(Math.max(0.001, (isHard ? 0.28 : 0.19) + pwr * 0.20), t);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + (isHard ? 0.14 : 0.10));

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.15);

    // Layer 2: Crisp boot-on-leather impact transient (filtered white noise burst!)
    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(isHard ? 1450 : 1050, t);
      bp.Q.value = 1.4;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(Math.max(0.001, (isHard ? 0.22 : 0.12) + pwr * 0.14), t);
      ng.gain.exponentialRampToValueAtTime(0.0008, t + 0.038);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(this.ctx.destination);
      src.start(t, Math.random() * 1.4, 0.045);
    }
  }

  playTouch() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(102, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.055);
    gain.gain.setValueAtTime(0.085, t);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.06);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.065);
  }

  playBounce(impact = 4.0) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const norm = Math.max(0.15, Math.min(1, (impact - 1.5) / 10));
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(88 + norm * 30, t);
    osc.frequency.exponentialRampToValueAtTime(34, t + 0.085);
    gain.gain.setValueAtTime(0.06 + norm * 0.14, t);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.095);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.10);
  }

  playNetSwish(speed = 12) {
    if (!this.ctx || this.muted || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const norm = Math.max(0.2, Math.min(1, speed / 22));
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2200, t);
    bp.frequency.exponentialRampToValueAtTime(620, t + 0.22);
    bp.Q.value = 1.6;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.12 + norm * 0.14, t + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.24);
    src.connect(bp);
    bp.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(t, Math.random() * 1.2, 0.26);
  }

  playWhistle(kind = 'kickoff') {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const bursts =
      kind === 'fulltime'
        ? [[0, 0.18], [0.24, 0.18], [0.48, 0.48]]
        : kind === 'halftime'
        ? [[0, 0.20], [0.28, 0.36]]
        : [[0, 0.28]];

    for (const [offset, dur] of bursts) {
      const osc = this.ctx.createOscillator();
      const lfo = this.ctx.createOscillator();
      const lfoGain = this.ctx.createGain();
      const gain = this.ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(2840, t + offset);

      lfo.frequency.setValueAtTime(44, t + offset);
      lfoGain.gain.setValueAtTime(135, t + offset);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);

      gain.gain.setValueAtTime(0.001, t + offset);
      gain.gain.linearRampToValueAtTime(0.12, t + offset + 0.02);
      gain.gain.setValueAtTime(0.11, t + offset + dur - 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + offset + dur);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t + offset);
      lfo.start(t + offset);
      osc.stop(t + offset + dur + 0.02);
      lfo.stop(t + offset + dur + 0.02);
    }
  }

  playPostClang() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    for (const [idx, freq] of [415, 865, 1380].entries()) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.15 / (idx + 1), t);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.48);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 0.50);
    }
  }

  // Authentic stadium crowd "OOOOOH!" gasp on close misses, woodwork hits & fingertip saves!
  playCrowdOoh(intensity = 0.8) {
    if (!this.ctx || this.muted || !this.crowdGain || !this.crowdFilter) return;
    const t = this.ctx.currentTime;
    if (t < this.roarUntil - 0.5) return; // Don't cut off an active goal roar
    this.roarUntil = Math.max(this.roarUntil, t + 1.35);
    const amp = Math.max(0.12, Math.min(0.24, 0.10 + intensity * 0.13));

    this.crowdGain.gain.cancelScheduledValues(t);
    this.crowdGain.gain.setValueAtTime(Math.max(0.001, this.crowdGain.gain.value), t);
    this.crowdGain.gain.linearRampToValueAtTime(amp, t + 0.16);
    this.crowdGain.gain.exponentialRampToValueAtTime(0.055, t + 1.25);

    this.crowdFilter.frequency.cancelScheduledValues(t);
    this.crowdFilter.frequency.setValueAtTime(480, t);
    this.crowdFilter.frequency.linearRampToValueAtTime(840, t + 0.22);
    this.crowdFilter.frequency.exponentialRampToValueAtTime(420, t + 1.25);
  }

  // Authentic 70,000-fan stadium goal roar eruption (NO cheesy 1991 arcade synth chord!)
  playGoalRoar() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    this.roarUntil = t + 3.4;

    if (this.crowdGain && this.crowdFilter) {
      this.crowdGain.gain.cancelScheduledValues(t);
      this.crowdGain.gain.setValueAtTime(Math.max(0.001, this.crowdGain.gain.value), t);
      this.crowdGain.gain.linearRampToValueAtTime(0.36, t + 0.22);
      this.crowdGain.gain.setValueAtTime(0.32, t + 1.4);
      this.crowdGain.gain.exponentialRampToValueAtTime(0.065, t + 3.35);

      this.crowdFilter.frequency.cancelScheduledValues(t);
      this.crowdFilter.frequency.setValueAtTime(850, t);
      this.crowdFilter.frequency.linearRampToValueAtTime(1650, t + 0.35);
      this.crowdFilter.frequency.exponentialRampToValueAtTime(520, t + 3.35);
    }

    // Layered high-frequency cheering burst simulating massive upper-tier crowd eruption
    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1250, t);
      bp.Q.value = 0.55;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.14, t + 0.18);
      g.gain.exponentialRampToValueAtTime(0.0008, t + 2.8);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.ctx.destination);
      src.start(t);
      src.stop(t + 2.9);
    }
  }

  playSave() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    // Padded goalkeeper latex glove slap + thud
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(175, t);
    osc.frequency.exponentialRampToValueAtTime(58, t + 0.13);
    gain.gain.setValueAtTime(0.24, t);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.15);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.16);
  }

  playTackle(isSlide = false) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(105, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.10);
    gain.gain.setValueAtTime(0.18, t);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.12);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.13);

    // Grass-sliding turf friction scrape on slide tackles!
    if (isSlide && this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1800, t);
      bp.frequency.exponentialRampToValueAtTime(750, t + 0.28);
      bp.Q.value = 1.1;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.001, t);
      ng.gain.linearRampToValueAtTime(0.14, t + 0.03);
      ng.gain.exponentialRampToValueAtTime(0.0008, t + 0.30);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(this.ctx.destination);
      src.start(t, Math.random() * 1.2, 0.32);
    }
  }
}
