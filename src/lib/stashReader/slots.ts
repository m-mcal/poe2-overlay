// Finds filled stash slots in a screenshot of the stash panel. A filled slot
// has the dark navy item background; empty slots (and the greyed "ghost"
// icons special tabs draw in them) do not.

export interface Rgba {
  width: number;
  height: number;
  /** RGBA bytes, row-major. */
  data: Uint8Array | Uint8ClampedArray;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function isNavy(r: number, g: number, b: number): boolean {
  return b >= 22 && b <= 90 && b - r >= 14 && b - g >= 10 && r + g + b < 170;
}

/** Bounding boxes of navy regions that look like item slots. `cell` is the
 *  expected size of one stash cell in pixels (scales with window height). */
export function findFilledSlots(img: Rgba, cell: number): Box[] {
  const { width: W, height: H, data } = img;
  // Work on a coarse grid (step px) to keep it cheap.
  const step = Math.max(1, Math.round(cell / 24));
  const gw = Math.floor(W / step);
  const gh = Math.floor(H / step);
  const mask = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const i = (gy * step * W + gx * step) * 4;
      if (isNavy(data[i], data[i + 1], data[i + 2])) mask[gy * gw + gx] = 1;
    }
  }
  const seen = new Uint8Array(gw * gh);
  const boxes: Box[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    let minX = gw, minY = gh, maxX = 0, maxY = 0, count = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % gw;
      const y = (p - x) / gw;
      count++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (const q of [p - 1, p + 1, p - gw, p + gw]) {
        if (q < 0 || q >= mask.length || seen[q] || !mask[q]) continue;
        if ((q === p - 1 && x === 0) || (q === p + 1 && x === gw - 1)) continue;
        seen[q] = 1;
        stack.push(q);
      }
    }
    const w = (maxX - minX + 1) * step;
    const h = (maxY - minY + 1) * step;
    // A slot is at least ~0.7 cell on each side; the fill must be substantial
    // (icons cover the middle, but the navy border ring is always there).
    if (w < cell * 0.7 || h < cell * 0.7) continue;
    if (count * step * step < w * h * 0.12) continue;
    boxes.push({ x: minX * step, y: minY * step, w, h });
  }
  return boxes.sort((a, b) => a.y - b.y || a.x - b.x);
}
