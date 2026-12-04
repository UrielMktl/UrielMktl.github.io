import { clamp, hexToRgb, rgbToHex, hslToRgb, rgbToHsl, hashString } from './util.js';

export const PRESETS = [
  { id: 'neon', name: 'Neón', colors: ['#00e5ff', '#8b5cf6', '#ff2d95'] },
  { id: 'fuego', name: 'Fuego', colors: ['#ff8a00', '#ff2d55', '#ffd166'] },
  { id: 'oceano', name: 'Océano', colors: ['#00d4ff', '#0066ff', '#7cffcb'] },
  { id: 'bosque', name: 'Bosque', colors: ['#9dff5e', '#22c55e', '#0ea5a4'] },
  { id: 'atardecer', name: 'Atardecer', colors: ['#ff9a5a', '#ff4d8d', '#a855f7'] },
  { id: 'hielo', name: 'Hielo', colors: ['#a5f3fc', '#60a5fa', '#e879f9'] },
];

export const paletteRgb = (colors) => colors.map(hexToRgb);

/**
 * Extrae 3 colores vibrantes de una portada.
 * Devuelve null si el canvas está contaminado o la imagen no tiene color suficiente.
 */
export function extractPalette(img) {
  try {
    const size = 48;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, size, size);
    const data = ctx.getImageData(0, 0, size, size).data;

    const bins = new Map();
    for (let i = 0; i < data.length; i += 8) {
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
      if (a < 200) continue;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const l = (max + min) / 510;
      if (l < 0.08 || l > 0.94) continue;
      const d = max - min;
      if (d < 16) continue; // gris
      const s = d / (255 - Math.abs(max + min - 255) || 1);
      let h;
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h = (h * 60 + 360) % 360;

      const key = Math.round(h / 15) % 24;
      const weight = 0.12 + s * (1 - Math.abs(l - 0.55) * 1.15);
      const cur = bins.get(key) || { w: 0, r: 0, g: 0, b: 0, h: key * 15 };
      cur.w += weight;
      cur.r += r * weight;
      cur.g += g * weight;
      cur.b += b * weight;
      bins.set(key, cur);
    }

    const sorted = [...bins.values()].sort((a, b) => b.w - a.w);
    const picked = [];
    for (const bin of sorted) {
      const dist = picked.reduce((min, p) => {
        const dh = Math.abs(p.h - bin.h);
        return Math.min(min, Math.min(dh, 360 - dh));
      }, 360);
      if (picked.length && dist < 30) continue;

      const r = bin.r / bin.w;
      const g = bin.g / bin.w;
      const b = bin.b / bin.w;
      const [h, s, l] = rgbToHsl(r, g, b);
      const rgb = hslToRgb(h, clamp(s * 1.35 + 0.2, 0.68, 1), clamp(l, 0.48, 0.62));
      picked.push({ rgb, h: bin.h });
      if (picked.length === 3) break;
    }

    if (picked.length < 2) return null;
    while (picked.length < 3) picked.push(picked[picked.length - 1]);
    return picked.map((p) => rgbToHex(p.rgb));
  } catch {
    return null;
  }
}

export function paletteFromSeed(seed) {
  const h = hashString(seed || 'luces') % 360;
  return [0, 62, 212].map((offset, i) =>
    rgbToHex(hslToRgb(((h + offset) % 360) / 360, 0.95, i === 0 ? 0.55 : 0.58))
  );
}
