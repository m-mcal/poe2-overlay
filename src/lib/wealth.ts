// Account worth tracker: what you hold (entered by hand; GGG's stash API is
// PoE1-only, so nothing can read a PoE2 stash officially), priced from
// poe.ninja, plus a per-league log of dated snapshots of the total.
import { persistGet, persistSet } from '#lib/persist.js';
import { overviews } from '#lib/price/overviews.js';

export interface Holdings {
  /** Item name (as poe.ninja names it) → count. */
  items: Record<string, number>;
  /** Hand-priced extras (gear, rares, uniques poe.ninja can't price), in divines. */
  extraDiv: number;
}

export interface Snapshot {
  /** Epoch ms. */
  t: number;
  /** Total worth in divines. */
  div: number;
  /** Divine Orb price in exalted at the time. */
  divEx: number;
  /** True when logged by the once-a-day automatic snapshot. */
  auto?: boolean;
  /** Item → [count, divines each] at the time, plus extraDiv. */
  items: Record<string, [number, number]>;
  extraDiv: number;
}

export const STARTER_ITEMS = [
  'Divine Orb',
  'Exalted Orb',
  'Chaos Orb',
  'Orb of Annulment',
  'Perfect Exalted Orb',
  'Greater Exalted Orb',
  'Vaal Orb',
  'Gemcutter\'s Prism',
];

const AUTO_SNAPSHOT_MS = 20 * 60 * 60 * 1000;
const holdingsKey = (league: string) => `POE2OVERLAY_WEALTH_HOLDINGS_V1:${league}`;
const logKey = (league: string) => `POE2OVERLAY_WEALTH_LOG_V1:${league}`;

export async function loadHoldings(league: string): Promise<Holdings> {
  const raw = await persistGet(holdingsKey(league));
  if (raw) {
    try {
      const h = JSON.parse(raw) as Holdings;
      return { items: h.items ?? {}, extraDiv: Number(h.extraDiv) || 0 };
    } catch { /* fall through to a fresh sheet */ }
  }
  return { items: Object.fromEntries(STARTER_ITEMS.map((n) => [n, 0])), extraDiv: 0 };
}

export function saveHoldings(league: string, h: Holdings): Promise<void> {
  return persistSet(holdingsKey(league), JSON.stringify(h));
}

export async function loadLog(league: string): Promise<Snapshot[]> {
  const raw = await persistGet(logKey(league));
  if (!raw) return [];
  try {
    const log = JSON.parse(raw) as Snapshot[];
    return Array.isArray(log) ? log.sort((a, b) => a.t - b.t) : [];
  } catch {
    return [];
  }
}

export function saveLog(league: string, log: Snapshot[]): Promise<void> {
  return persistSet(logKey(league), JSON.stringify(log));
}

/** Divines each for an item, or null when poe.ninja has no price for it. */
export function priceDiv(name: string): number | null {
  const p = overviews[name];
  return p && p.prices.divine > 0 ? p.prices.divine : null;
}

/** Exalted per divine, or 0 before prices load. */
export function divineInEx(): number {
  return overviews['Divine Orb']?.prices.exalted ?? 0;
}

export function totalDiv(h: Holdings): number {
  let sum = h.extraDiv || 0;
  for (const [name, count] of Object.entries(h.items)) {
    if (count > 0) sum += count * (priceDiv(name) ?? 0);
  }
  return sum;
}

export function makeSnapshot(h: Holdings, auto = false): Snapshot {
  const items: Record<string, [number, number]> = {};
  for (const [name, count] of Object.entries(h.items)) {
    if (count > 0) items[name] = [count, priceDiv(name) ?? 0];
  }
  return { t: Date.now(), div: totalDiv(h), divEx: divineInEx(), auto: auto || undefined, items, extraDiv: h.extraDiv || 0 };
}

/** True when the newest snapshot is old enough for the daily automatic one. */
export function autoSnapshotDue(log: Snapshot[], now = Date.now()): boolean {
  const last = log[log.length - 1];
  return !last || now - last.t >= AUTO_SNAPSHOT_MS;
}

/** The log as CSV: one row per snapshot, then one column per item ever held. */
export function logToCsv(league: string, log: Snapshot[]): string {
  const names = Array.from(new Set(log.flatMap((s) => Object.keys(s.items)))).sort();
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const header = ['time', 'league', 'total_div', 'total_ex', 'divine_in_ex', 'auto', 'other_div', ...names.map((n) => `${n} (count)`)];
  const rows = log.map((s) => [
    new Date(s.t).toISOString(),
    league,
    s.div.toFixed(3),
    (s.div * s.divEx).toFixed(0),
    s.divEx.toFixed(1),
    s.auto ? 'yes' : 'no',
    String(s.extraDiv || 0),
    ...names.map((n) => String(s.items[n]?.[0] ?? 0)),
  ]);
  return [header, ...rows].map((r) => r.map(esc).join(',')).join('\n');
}
