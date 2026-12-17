// Verisium Remnant reward prices: turn OCR text lines from the game window
// into priced rewards. Pure functions, no Tauri calls (see remnantScan.ts).
import type { OverviewPrice } from './overviews.js';

export interface OcrLine {
  text: string;
  /** Physical pixels relative to the game's client area. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RewardRow {
  text: string;
  name: string;
  qty: number;
  category: string;
  image: string;
  /** Price of the whole stack. */
  exalted: number;
  divine: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    // Common OCR slips on the game's font.
    .replace(/0/g, 'o')
    .replace(/[1|]/g, 'l')
    .replace(/5/g, 's')
    .replace(/[^a-z]/g, '');

interface Entry { key: string; price: OverviewPrice }
export interface NameIndex {
  exact: Map<string, OverviewPrice>;
  /** Longest names first, for "line contains name" matches. */
  byLength: Entry[];
}

/** Build a lookup of every priced item name. */
export function buildIndex(prices: OverviewPrice[]): NameIndex {
  const exact = new Map<string, OverviewPrice>();
  for (const p of prices) {
    if (!p.name || !(p.prices.exalted > 0)) continue;
    const key = norm(p.name);
    if (key.length < 4) continue;
    const prev = exact.get(key);
    // Same name twice (a unique and its Runemastered copy): keep the cheaper.
    if (!prev || p.prices.exalted < prev.prices.exalted) exact.set(key, p);
  }
  const byLength = [...exact].map(([key, price]) => ({ key, price }));
  byLength.sort((a, b) => b.key.length - a.key.length);
  return { exact, byLength };
}

function levenshtein(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** "3x Exalted Orb", "Exalted Orb x3", "3 Exalted Orbs" → quantity + name. */
export function splitQuantity(text: string): { qty: number; name: string } {
  const t = text.trim().replace(/\s+/g, ' ');
  let m = /^(\d{1,3})\s?[x×X*]\s?(.+)$/.exec(t);
  if (m) return { qty: parseInt(m[1], 10), name: m[2] };
  m = /^(.+?)\s?[x×X*]\s?(\d{1,3})$/.exec(t);
  if (m) return { qty: parseInt(m[2], 10), name: m[1] };
  m = /^(\d{1,3}) ([A-Za-z].+)$/.exec(t);
  if (m) return { qty: parseInt(m[1], 10), name: m[2] };
  return { qty: 1, name: t };
}

/** Find the item a text line names, if any. */
export function matchName(name: string, index: NameIndex): OverviewPrice | null {
  const key = norm(name);
  if (key.length < 4) return null;
  const hit = index.exact.get(key) ?? (key.endsWith('s') ? index.exact.get(key.slice(0, -1)) : undefined);
  if (hit) return hit;

  // The line holds the name plus a little extra (rune icons read as letters).
  if (key.length <= 48) {
    for (const e of index.byLength) {
      if (e.key.length < 8) break;
      if (e.key.length <= key.length && key.length - e.key.length <= 12 && key.includes(e.key)) return e.price;
    }
  }

  // Small OCR misreads.
  if (key.length < 7 || key.length > 40) return null;
  const max = Math.max(1, Math.floor(key.length * 0.12));
  let best: OverviewPrice | null = null;
  let bestD = max + 1;
  for (const e of index.byLength) {
    if (Math.abs(e.key.length - key.length) > max) continue;
    const d = levenshtein(key, e.key, max);
    if (d < bestD) {
      bestD = d;
      best = e.price;
      if (d === 0) break;
    }
  }
  return best;
}

/** Price every OCR line that names an item; most valuable first. */
export function matchRewards(lines: OcrLine[], index: NameIndex): RewardRow[] {
  const rows: RewardRow[] = [];
  for (const line of lines) {
    if (line.text.length > 60) continue; // descriptions, chat
    const { qty, name } = splitQuantity(line.text);
    const p = matchName(name, index);
    if (!p) continue;
    const n = Math.min(Math.max(qty, 1), 999);
    rows.push({
      text: line.text,
      name: p.name,
      qty: n,
      category: p.category,
      image: p.image,
      exalted: p.prices.exalted * n,
      divine: p.prices.divine * n,
      x: line.x,
      y: line.y,
      w: line.w,
      h: line.h,
    });
  }
  rows.sort((a, b) => b.exalted - a.exalted);
  return rows;
}

/** "1.4 div" from 1 divine up, else "35 ex" (or "0.4 ex"). */
export function formatPrice(exalted: number, divine: number): string {
  if (divine >= 1) return `${divine >= 10 ? Math.round(divine) : Math.round(divine * 10) / 10} div`;
  if (exalted >= 10) return `${Math.round(exalted)} ex`;
  return `${Math.round(exalted * 10) / 10} ex`;
}
