// Identifies the item in a stash slot by comparing it to poe.ninja's icons.
// Both sides are shrunk to a small square "signature" with the slot's navy
// background behind the icon, then compared pixel by pixel, skipping the
// top-left corner where the stack count is drawn.
import type { Box, Rgba } from './slots.js';

export const SIG = 24;
const NAVY = [7, 12, 35];

/** Area-average resize of a region of `img` to SIG×SIG RGB. */
export function regionSignature(img: Rgba, box: Box): Float32Array {
  const out = new Float32Array(SIG * SIG * 3);
  const sx = box.w / SIG;
  const sy = box.h / SIG;
  for (let y = 0; y < SIG; y++) {
    for (let x = 0; x < SIG; x++) {
      let r = 0, g = 0, b = 0, n = 0;
      const x0 = Math.floor(box.x + x * sx), x1 = Math.max(x0 + 1, Math.floor(box.x + (x + 1) * sx));
      const y0 = Math.floor(box.y + y * sy), y1 = Math.max(y0 + 1, Math.floor(box.y + (y + 1) * sy));
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * img.width + xx) * 4;
          r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; n++;
        }
      }
      const o = (y * SIG + x) * 3;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
    }
  }
  return out;
}

/** Signature of an icon (RGBA, any size) drawn over the navy slot background.
 *  `fill` is how much of the slot the icon covers (icons sit with a margin). */
export function iconSignature(icon: Rgba, fill = 1): Float32Array {
  // Composite onto navy first, then resize.
  const W = icon.width, H = icon.height;
  const comp = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H * 4; i += 4) {
    const a = icon.data[i + 3] / 255;
    comp[i] = icon.data[i] * a + NAVY[0] * (1 - a);
    comp[i + 1] = icon.data[i + 1] * a + NAVY[1] * (1 - a);
    comp[i + 2] = icon.data[i + 2] * a + NAVY[2] * (1 - a);
    comp[i + 3] = 255;
  }
  const sig = regionSignature({ width: W, height: H, data: comp }, { x: 0, y: 0, w: W, h: H });
  if (fill >= 1) return sig;
  // Shrink into the middle of a navy square.
  const out = new Float32Array(SIG * SIG * 3);
  for (let y = 0; y < SIG; y++) {
    for (let x = 0; x < SIG; x++) {
      const o = (y * SIG + x) * 3;
      const u = (x + 0.5 - SIG / 2) / fill + SIG / 2;
      const v = (y + 0.5 - SIG / 2) / fill + SIG / 2;
      if (u < 0 || v < 0 || u >= SIG || v >= SIG) {
        out.set(NAVY, o);
      } else {
        out.set(sig.subarray((Math.floor(v) * SIG + Math.floor(u)) * 3, (Math.floor(v) * SIG + Math.floor(u)) * 3 + 3), o);
      }
    }
  }
  return out;
}

/** Signature pixels to compare: everything except the stack-count corner. */
const COMPARE = (() => {
  const keep: number[] = [];
  for (let y = 0; y < SIG; y++) {
    for (let x = 0; x < SIG; x++) {
      if (y < SIG * 0.36 && x < SIG * 0.5) continue;
      keep.push((y * SIG + x) * 3);
    }
  }
  return keep;
})();

/** Mean absolute colour difference over the compared pixels (0 = identical). */
export function distance(a: Float32Array, b: Float32Array): number {
  let d = 0;
  for (const o of COMPARE) {
    d += Math.abs(a[o] - b[o]) + Math.abs(a[o + 1] - b[o + 1]) + Math.abs(a[o + 2] - b[o + 2]);
  }
  return d / (COMPARE.length * 3);
}

export interface IconRef {
  name: string;
  sig: Float32Array;
}

export function bestMatch(slot: Float32Array, icons: IconRef[]): { name: string; d: number; second: number } | null {
  let best: IconRef | null = null, bd = Infinity, sd = Infinity;
  for (const ic of icons) {
    const d = distance(slot, ic.sig);
    if (d < bd) { sd = bd; bd = d; best = ic; } else if (d < sd) sd = d;
  }
  return best ? { name: best.name, d: bd, second: sd } : null;
}
