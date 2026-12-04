import { clamp, colorAt, rgba, hslToRgb } from './util.js';

export class Visualizer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.w = 0;
    this.h = 0;
    this.dpr = 1;
    this.particles = [];
    this.mainColor = [0, 229, 255];
    this.mainLevel = 0;
    this.resize();
    addEventListener('resize', () => this.resize(), { passive: true });
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(1, rect.width);
    this.h = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this._buildParticles();
  }

  _buildParticles() {
    const count = Math.round(clamp(this.w / 26, 24, 70));
    this.particles = Array.from({ length: count }, () => ({
      x: Math.random(),
      y: Math.random(),
      z: Math.random() * 0.7 + 0.3,
      vx: (Math.random() - 0.5) * 0.006,
      vy: -(0.01 + Math.random() * 0.02),
      r: 0.6 + Math.random() * 1.8,
      tw: Math.random() * Math.PI * 2,
    }));
  }

  draw(state, now) {
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    const palette = state.paletteRgb;
    const bright = state.brightness;
    const level = state.level;
    const beat = state.beat;
    const speed = state.speed;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#04050a';
    ctx.fillRect(0, 0, w, h);

    this._ambient(palette, now, level, beat, bright);
    this._particles(palette, now, level, beat, bright);

    const count = Math.round(clamp(w / 34, 18, 46));
    const margin = w * 0.09;
    const span = w - margin * 2;
    const baseY = h * (w < 760 ? 0.31 : 0.41);
    const radius = clamp(Math.min((w / count) * 0.32, w * 0.012), 4, 15);
    const spectrum = state.spectrum;
    const intensity = state.intensity;
    const effect = state.effect;

    // Cable tenue entre bombillas
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = rgba(palette[0], 0.09 * bright);
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      const x = margin + span * (i / (count - 1));
      const y = baseY + Math.sin(i * 0.3 + now * 0.6) * h * 0.012;
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.stroke();
    ctx.restore();

    // Halo general detrás de la tira
    const glowColor = colorAt(palette, (now * 0.05) % 1);
    const g = ctx.createRadialGradient(w / 2, baseY, 0, w / 2, baseY, w * 0.44);
    g.addColorStop(0, rgba(glowColor, 0.10 * bright * (0.5 + level)));
    g.addColorStop(0.5, rgba(glowColor, 0.03 * bright));
    g.addColorStop(1, rgba(glowColor, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);

    let best = { col: palette[0], v: 0 };

    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      const x = margin + span * t;
      const y = baseY + Math.sin(i * 0.3 + now * 0.6) * h * 0.012;
      let v = 0.5;
      let size = 1;
      let col;

      if (effect === 'ondas') {
        const wave = 0.5 + 0.5 * Math.sin(i * 0.52 * speed - now * 2.6 + state.bass * 5);
        v = (0.22 + 0.78 * wave) * (0.75 + 0.35 * beat);
        size = 0.75 + 0.45 * wave;
        col = colorAt(palette, t * 0.75 + now * 0.04 * speed);
      } else if (effect === 'pulso') {
        v = (0.3 + 0.9 * beat) * (0.8 + 0.25 * Math.sin(t * Math.PI));
        size = 1 + 0.45 * beat;
        col = colorAt(palette, t);
      } else if (effect === 'espectro') {
        const j = Math.floor((t < 0.5 ? t * 2 : (1 - t) * 2) * (spectrum.length - 1));
        const s = spectrum[j] || 0;
        v = 0.1 + 0.95 * s;
        size = 0.75 + 0.55 * s;
        col = colorAt(palette, 0.08 + s * 0.84);
      } else if (effect === 'arcoiris') {
        col = hslToRgb((t * 0.85 + now * 0.07 * speed) % 1, 0.9, 0.58);
        v = 0.4 + 0.55 * level + 0.25 * beat;
        size = 0.9 + 0.2 * Math.sin(i * 0.7 + now * 3);
      } else {
        const lit = t < level;
        v = lit ? 1 : 0.07;
        size = lit ? 1.05 : 0.8;
        col = colorAt(palette, t);
      }

      v = clamp(v * intensity * bright);
      const rr = radius * size * (0.85 + 0.3 * level);
      this._bulb(ctx, x, y, rr, col, v);

      if (v > best.v) best = { col, v };

      // Reflejo sutil
      const ry = baseY + (baseY - y) * 0.18 + radius * 2.1;
      ctx.fillStyle = rgba(col, 0.05 * v);
      ctx.beginPath();
      ctx.ellipse(x, ry, radius * 1.7, radius * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    this.mainColor = best.col;
    this.mainLevel = best.v;
  }

  _bulb(ctx, x, y, r, col, v) {
    if (v <= 0.01) return;
    const a = clamp(v, 0, 1.2);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 3);
    glow.addColorStop(0, rgba(col, 0.5 * Math.min(a, 1)));
    glow.addColorStop(0.32, rgba(col, 0.2 * Math.min(a, 1)));
    glow.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, r * 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = rgba(col, clamp(0.55 + a * 0.45, 0, 1));
    ctx.beginPath();
    ctx.arc(x, y, r * 0.9, 0, Math.PI * 2);
    ctx.fill();

    if (a > 0.9) {
      ctx.fillStyle = `rgba(255,255,255,${(a - 0.9) * 0.5})`;
      ctx.beginPath();
      ctx.arc(x, y, r * 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _ambient(palette, now, level, beat, bright) {
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    const orbs = [
      { x: 0.2 + 0.08 * Math.sin(now * 0.23), y: 0.3 + 0.05 * Math.cos(now * 0.19), c: palette[0], r: 0.55 },
      { x: 0.78 + 0.07 * Math.cos(now * 0.17), y: 0.24 + 0.06 * Math.sin(now * 0.21), c: palette[1], r: 0.5 },
      { x: 0.5 + 0.1 * Math.sin(now * 0.13 + 2), y: 0.62 + 0.05 * Math.cos(now * 0.15), c: palette[2], r: 0.6 },
    ];

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const o of orbs) {
      const R = Math.max(w, h) * o.r * (0.9 + 0.15 * level);
      const g = ctx.createRadialGradient(w * o.x, h * o.y, 0, w * o.x, h * o.y, R);
      g.addColorStop(0, rgba(o.c, (0.055 + 0.06 * level + 0.04 * beat) * bright));
      g.addColorStop(0.5, rgba(o.c, 0.02 * bright));
      g.addColorStop(1, rgba(o.c, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();
  }

  _particles(palette, now, level, beat, bright) {
    const ctx = this.ctx;
    const w = this.w;
    const h = this.h;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const p of this.particles) {
      p.x += p.vx * (0.4 + level * 1.6);
      p.y += p.vy * (0.35 + level * 1.8);
      if (p.y < -0.05) { p.y = 1.05; p.x = Math.random(); }
      if (p.x < -0.05) p.x = 1.05;
      if (p.x > 1.05) p.x = -0.05;

      const c = colorAt(palette, (p.tw + now * 0.03) % 1);
      const a = (0.06 + 0.22 * level + 0.1 * beat) * p.z * bright;
      ctx.fillStyle = rgba(c, a);
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, p.r * (0.8 + level * 0.8), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}
