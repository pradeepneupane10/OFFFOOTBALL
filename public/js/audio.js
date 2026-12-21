// Synthesized Web Audio Stadium Sound Engine (Zero external audio files required!)

export class StadiumAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.crowdGain = null;
    this.crowdFilter = null;
    this.started = false;
  }

  unlock() {
    if (this.started) {
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    this.ctx = new AudioCtx();
    this.started = true;
    this._startCrowdBed();
  }

  setMuted(flag) {
    this.muted = Boolean(flag);
    if (this.crowdGain && this.ctx) {
      this.crowdGain.gain.setTargetAtTime(this.muted ? 0 : 0.055, this.ctx.currentTime, 0.1);
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  _startCrowdBed() {
    if (!this.ctx) return;
    // Continuous filtered stadium crowd murmur
    const sampleRate = this.ctx.sampleRate;
    const bufferSize = sampleRate * 3;
    const buffer = this.ctx.createBuffer(1, bufferSize, sampleRate);
    const data = buffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      data[i] = (lastOut + 0.04 * white) / 1.04;
      lastOut = data[i];
      data[i] *= 2.8;
    }

    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;

    this.crowdFilter = this.ctx.createBiquadFilter();
    this.crowdFilter.type = 'bandpass';
    this.crowdFilter.frequency.value = 520;
    this.crowdFilter.Q.value = 0.85;

    this.crowdGain = this.ctx.createGain();
    this.crowdGain.gain.value = this.muted ? 0 : 0.055;

    noise.connect(this.crowdFilter);
    this.crowdFilter.connect(this.crowdGain);
    this.crowdGain.connect(this.ctx.destination);
    noise.start();
  }

  updateCrowdExcitement(level) {
    if (!this.ctx || !this.crowdGain || this.muted) return;
    const clamped = Math.max(0, Math.min(1, level));
    this.crowdGain.gain.setTargetAtTime(0.045 + clamped * 0.11, this.ctx.currentTime, 0.25);
    this.crowdFilter.frequency.setTargetAtTime(480 + clamped * 520, this.ctx.currentTime, 0.25);
  }

  playKick(power = 0.5, kind = 'pass') {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    const baseFreq = kind === 'shoot' || kind === 'finesse' ? 145 : 120;
    osc.frequency.setValueAtTime(baseFreq + power * 55, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.11);

    gain.gain.setValueAtTime(0.24 + power * 0.22, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.13);

    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.14);
  }

  playWhistle(kind = 'kickoff') {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const bursts = kind === 'fulltime' ? [[0, 0.18], [0.24, 0.18], [0.48, 0.45]] : kind === 'halftime' ? [[0, 0.2], [0.28, 0.35]] : [[0, 0.28]];

    for (const [offset, dur] of bursts) {
      const osc = this.ctx.createOscillator();
      const lfo = this.ctx.createOscillator();
      const lfoGain = this.ctx.createGain();
      const gain = this.ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(2860, t + offset);

      // Referee pea-whistle trill modulation
      lfo.frequency.setValueAtTime(42, t + offset);
      lfoGain.gain.setValueAtTime(140, t + offset);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);

      gain.gain.setValueAtTime(0.001, t + offset);
      gain.gain.linearRampToValueAtTime(0.14, t + offset + 0.02);
      gain.gain.setValueAtTime(0.13, t + offset + dur - 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, t + offset + dur);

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
    for (const freq of [460, 935, 1410]) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.14, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.42);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 0.45);
    }
  }

  playGoalRoar() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    // Surge crowd bed dramatically
    if (this.crowdGain && this.crowdFilter) {
      this.crowdGain.gain.cancelScheduledValues(t);
      this.crowdGain.gain.setValueAtTime(this.crowdGain.gain.value, t);
      this.crowdGain.gain.linearRampToValueAtTime(0.32, t + 0.25);
      this.crowdGain.gain.exponentialRampToValueAtTime(0.07, t + 3.0);

      this.crowdFilter.frequency.cancelScheduledValues(t);
      this.crowdFilter.frequency.setValueAtTime(950, t);
      this.crowdFilter.frequency.linearRampToValueAtTime(1400, t + 0.4);
      this.crowdFilter.frequency.exponentialRampToValueAtTime(550, t + 3.0);
    }

    // Broadcast stadium goal fanfare chord
    for (const [idx, freq] of [261.6, 329.6, 392.0, 523.2].entries()) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, t + idx * 0.04);

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1400, t);

      gain.gain.setValueAtTime(0.001, t + idx * 0.04);
      gain.gain.linearRampToValueAtTime(0.06, t + idx * 0.04 + 0.06);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 1.15);

      osc.connect(lp);
      lp.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t + idx * 0.04);
      osc.stop(t + 1.2);
    }
  }

  playSave() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(190, t);
    osc.frequency.exponentialRampToValueAtTime(65, t + 0.14);
    gain.gain.setValueAtTime(0.24, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.17);
  }

  playTackle() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(110, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.1);
    gain.gain.setValueAtTime(0.2, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.13);
  }
}
