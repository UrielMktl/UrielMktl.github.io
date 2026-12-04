import { clamp, lerp, median } from './util.js';

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.analyser = null;
    this.freq = null;
    this.time = null;
    this.stream = null;
    this.source = null;
    this.mode = null;

    this.level = 0;
    this.bass = 0;
    this.mid = 0;
    this.treble = 0;
    this.beat = 0;
    this.bpm = 0;

    this._hist = [];
    this._lastBeat = 0;
    this._intervals = [];
    this._spectrum = new Float32Array(64);
    this._resumeTried = false;
  }

  get running() {
    return !!this.analyser;
  }

  async start(kind) {
    this.stop();
    if (!navigator.mediaDevices) throw new Error('Tu navegador no permite capturar audio.');

    let stream;
    if (kind === 'mic') {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
        video: false,
      });
    } else {
      if (!navigator.mediaDevices.getDisplayMedia) throw new Error('Tu navegador no permite compartir audio del sistema. Usa Chrome o Edge en escritorio.');
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { width: 320, height: 180, frameRate: 1 },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      if (!stream.getAudioTracks().length) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error('No compartiste audio. Vuelve a intentarlo y marca «Compartir audio del sistema» o «audio de la pestaña».');
      }
      stream.getVideoTracks().forEach((t) => t.stop());
    }

    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('Tu navegador no soporta Web Audio.');
    const ctx = new AC();
    await ctx.resume().catch(() => {});

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.78;
    source.connect(analyser);

    this.ctx = ctx;
    this.stream = stream;
    this.source = source;
    this.analyser = analyser;
    this.mode = kind;
    this.freq = new Uint8Array(analyser.frequencyBinCount);
    this.time = new Uint8Array(analyser.fftSize);
    this._hist = [];
    this._intervals = [];
    this._lastBeat = 0;
    this._resumeTried = false;
    this.level = this.bass = this.mid = this.treble = this.beat = 0;
  }

  stop() {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* ignore */ } });
    }
    if (this.ctx) this.ctx.close().catch(() => {});
    this.stream = null;
    this.ctx = null;
    this.source = null;
    this.analyser = null;
    this.freq = null;
    this.time = null;
    this.mode = null;
    this.level = this.bass = this.mid = this.treble = this.beat = 0;
    this.bpm = 0;
  }

  _band(f1, f2) {
    if (!this.analyser || !this.freq) return 0;
    const bin = this.ctx.sampleRate / this.analyser.fftSize;
    const a = Math.max(0, Math.floor(f1 / bin));
    const b = Math.min(this.freq.length - 1, Math.ceil(f2 / bin));
    if (b < a) return 0;
    let sum = 0;
    for (let i = a; i <= b; i++) sum += this.freq[i];
    return sum / ((b - a + 1) * 255);
  }

  update(dt, now) {
    if (!this.analyser) return;
    if (this.ctx.state === 'suspended' && !this._resumeTried) {
      this._resumeTried = true;
      this.ctx.resume().catch(() => {});
    }

    this.analyser.getByteFrequencyData(this.freq);
    this.analyser.getByteTimeDomainData(this.time);

    let sum = 0;
    for (let i = 0; i < this.time.length; i += 2) {
      const v = (this.time[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / (this.time.length / 2));
    this.level = lerp(this.level, clamp(rms * 3.2), 1 - Math.exp(-dt * 12));

    const bass = this._band(30, 250);
    const mid = this._band(250, 2200);
    const treble = this._band(2200, 11000);
    this.bass = lerp(this.bass, clamp(bass * 1.3), 1 - Math.exp(-dt * 16));
    this.mid = lerp(this.mid, clamp(mid * 1.35), 1 - Math.exp(-dt * 14));
    this.treble = lerp(this.treble, clamp(treble * 1.7), 1 - Math.exp(-dt * 18));

    const b = this.bass;
    this._hist.push(b);
    if (this._hist.length > 48) this._hist.shift();
    const avg = this._hist.reduce((a, v) => a + v, 0) / this._hist.length;
    const threshold = avg * 1.32 + 0.03;
    const since = now - this._lastBeat;

    if (b > threshold && b > 0.16 && since > 0.24) {
      this._lastBeat = now;
      this.beat = 1;
      if (since < 2.2 && since > 0.24) {
        this._intervals.push(since);
        if (this._intervals.length > 12) this._intervals.shift();
      }
      if (this._intervals.length >= 5) {
        const med = median(this._intervals);
        if (med > 0.25 && med < 1.5) {
          let bpm = Math.round(60 / med);
          if (bpm < 60) bpm *= 2;
          if (bpm > 200) bpm = Math.round(bpm / 2);
          this.bpm = Math.round(lerp(this.bpm || bpm, bpm, 0.35));
        }
      }
    }
    this.beat = Math.max(0, this.beat - dt * 4.2);
  }

  spectrum(n) {
    const out = this._spectrum.length === n ? this._spectrum : new Float32Array(n);
    if (!this.analyser) return out;
    const bins = this.freq.length;
    for (let i = 0; i < n; i++) {
      const f0 = Math.pow(i / n, 1.7);
      const f1 = Math.pow((i + 1) / n, 1.7);
      let a = Math.floor(f0 * bins * 0.72);
      let b = Math.max(a + 1, Math.floor(f1 * bins * 0.72));
      b = Math.min(b, bins);
      let max = 0;
      for (let j = a; j < b; j++) if (this.freq[j] > max) max = this.freq[j];
      out[i] = Math.pow(max / 255, 1.15);
    }
    return out;
  }
}

export class DemoEngine {
  constructor() {
    this.bpm = 118;
    this.t0 = performance.now() / 1000;
    this.level = 0;
    this.bass = 0;
    this.mid = 0;
    this.treble = 0;
    this.beat = 0;
    this._spectrum = new Float32Array(64);
  }

  update(dt, now) {
    const elapsed = now - this.t0;
    const beatLen = 60 / this.bpm;
    const phase = (elapsed / beatLen) % 1;
    const kick = Math.exp(-phase * 6);
    const bar = Math.floor(elapsed / (beatLen * 4)) % 4;
    const fill = bar === 3 && phase > 0.5 ? 0.22 : 0;

    this.beat = kick;
    this.level = lerp(this.level, clamp(0.42 + 0.28 * kick + 0.12 * Math.sin(elapsed * 0.9) + fill), 1 - Math.exp(-dt * 10));
    this.bass = clamp(0.35 + 0.55 * kick + fill);
    this.mid = clamp(0.35 + 0.25 * Math.sin(elapsed * 1.7 + 1) + 0.15 * kick);
    this.treble = clamp(0.3 + 0.3 * Math.sin(elapsed * 3.1 + 2) + 0.1 * kick);
  }

  spectrum(n) {
    const out = this._spectrum.length === n ? this._spectrum : new Float32Array(n);
    const t = performance.now() / 1000;
    for (let i = 0; i < n; i++) {
      const x = i / n;
      const shape = Math.exp(-x * 3.2);
      const wobble = 0.5 + 0.5 * Math.sin(t * 2.2 + i * 0.5);
      out[i] = clamp(shape * (0.35 + 0.45 * wobble) + this.beat * Math.exp(-x * 5) * 0.5);
    }
    return out;
  }
}

export class SpotifyRhythm {
  constructor() {
    this.level = 0;
    this.bass = 0;
    this.mid = 0;
    this.treble = 0;
    this.beat = 0;
    this.bpm = 0;
    this._spectrum = new Float32Array(64);
  }

  update(dt, now, sp, bpm) {
    const playing = !!sp.playing;
    const bpmUse = bpm || sp.bpm || 120;
    this.bpm = bpmUse;

    let progress = sp.progressMs || 0;
    if (playing) progress += performance.now() - sp.syncedAt;

    const phase = playing ? ((progress / 1000) * (bpmUse / 60)) % 1 : 0;
    const target = playing ? Math.exp(-phase * 5.2) : 0;
    this.beat = lerp(this.beat, target, 1 - Math.exp(-dt * 20));

    const targetLevel = playing ? clamp(0.5 + 0.2 * Math.sin(now * 0.8) + 0.3 * this.beat) : 0.1;
    this.level = lerp(this.level, targetLevel, 1 - Math.exp(-dt * 8));
    this.bass = clamp(0.3 + 0.6 * this.beat);
    this.mid = clamp(0.35 + 0.25 * Math.sin(now * 1.5) + 0.2 * this.beat);
    this.treble = clamp(0.3 + 0.2 * Math.sin(now * 2.7 + 1));
  }

  spectrum(n) {
    const out = this._spectrum.length === n ? this._spectrum : new Float32Array(n);
    const t = performance.now() / 1000;
    for (let i = 0; i < n; i++) {
      const x = i / n;
      out[i] = clamp(Math.exp(-x * 3.5) * (0.28 + 0.3 * (0.5 + 0.5 * Math.sin(t * 2 + i * 0.6))) + this.beat * Math.exp(-x * 6) * 0.55);
    }
    return out;
  }
}
