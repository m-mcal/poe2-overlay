// Account worth tracker. What you hold comes from your public stash tabs on
// the trade site (see publicStash.ts), priced from poe.ninja, and a per-league
// log of dated snapshots of the total is kept on disk.
//
// The sync runs in the background from app start (not only while the Wealth
// tab is open): every SYNC_MS it re-reads the public tabs, and once a day it
// adds an automatic snapshot to the log.
import { persistGet, persistSet } from '#lib/persist.js';
import { checkOverviews, overviews } from '#lib/price/overviews.js';
import { league, loadLeague } from '#lib/price/league.js';
import { countByName, fetchPublicItems, RateLimited } from '#lib/publicStash.js';

export interface Holdings {
  /** Item name (as poe.ninja names it) → count, from the last sync. */
  items: Record<string, number>;
  /** Hand-valued extras (gear, rares, anything not in a public tab), in divines. */
  extraDiv: number;
  /** Epoch ms of the last successful sync, 0 = never. */
  syncedAt: number;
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
  /** Item → [count, divines each] at the time. */
  items: Record<string, [number, number]>;
  extraDiv: number;
}

const SYNC_MS = 15 * 60 * 1000;
const AUTO_SNAPSHOT_MS = 20 * 60 * 60 * 1000;
const ACCOUNT_KEY = 'POE2OVERLAY_WEALTH_ACCOUNT_V1';
const holdingsKey = (lg: string) => `POE2OVERLAY_WEALTH_HOLDINGS_V2:${lg}`;
const logKey = (lg: string) => `POE2OVERLAY_WEALTH_LOG_V1:${lg}`;

// ── shared reactive state (read by the Wealth tab) ─────────────────────────

export const wealth = $state({
  league: '',
  account: '',
  holdings: { items: {}, extraDiv: 0, syncedAt: 0 } as Holdings,
  log: [] as Snapshot[],
  syncing: false,
  error: '',
  /** Bumped when poe.ninja prices reload, so price-derived values recompute. */
  priceTick: 0,
});

// ── pricing ─────────────────────────────────────────────────────────────────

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
export function logToCsv(lg: string, log: Snapshot[]): string {
  const names = Array.from(new Set(log.flatMap((s) => Object.keys(s.items)))).sort();
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const header = ['time', 'league', 'total_div', 'total_ex', 'divine_in_ex', 'auto', 'other_div', ...names.map((n) => `${n} (count)`)];
  const rows = log.map((s) => [
    new Date(s.t).toISOString(),
    lg,
    s.div.toFixed(3),
    (s.div * s.divEx).toFixed(0),
    s.divEx.toFixed(1),
    s.auto ? 'yes' : 'no',
    String(s.extraDiv || 0),
    ...names.map((n) => String(s.items[n]?.[0] ?? 0)),
  ]);
  return [header, ...rows].map((r) => r.map(esc).join(',')).join('\n');
}

// ── persistence ─────────────────────────────────────────────────────────────

async function loadHoldings(lg: string): Promise<Holdings> {
  const raw = await persistGet(holdingsKey(lg));
  if (raw) {
    try {
      const h = JSON.parse(raw) as Holdings;
      return { items: h.items ?? {}, extraDiv: Number(h.extraDiv) || 0, syncedAt: Number(h.syncedAt) || 0 };
    } catch { /* fresh sheet */ }
  }
  return { items: {}, extraDiv: 0, syncedAt: 0 };
}

async function loadLog(lg: string): Promise<Snapshot[]> {
  const raw = await persistGet(logKey(lg));
  if (!raw) return [];
  try {
    const log = JSON.parse(raw) as Snapshot[];
    return Array.isArray(log) ? log.sort((a, b) => a.t - b.t) : [];
  } catch {
    return [];
  }
}

const saveHoldings = () => persistSet(holdingsKey(wealth.league), JSON.stringify($state.snapshot(wealth.holdings)));
const saveLog = () => persistSet(logKey(wealth.league), JSON.stringify($state.snapshot(wealth.log)));

// ── actions ─────────────────────────────────────────────────────────────────

export async function refreshPrices(): Promise<void> {
  await checkOverviews();
  wealth.priceTick++;
}

export async function logNow(auto = false): Promise<void> {
  if (!divineInEx()) return;
  wealth.log = [...wealth.log, makeSnapshot($state.snapshot(wealth.holdings), auto)];
  await saveLog();
}

export async function removeSnapshot(t: number): Promise<void> {
  wealth.log = wealth.log.filter((s) => s.t !== t);
  await saveLog();
}

export async function setExtraDiv(v: number): Promise<void> {
  wealth.holdings.extraDiv = Math.max(0, Number.isFinite(v) ? v : 0);
  await saveHoldings();
}

export async function setAccount(name: string): Promise<void> {
  wealth.account = name.trim();
  await persistSet(ACCOUNT_KEY, wealth.account);
  if (wealth.account) await syncNow();
}

let retryAt = 0;

/** Re-read the public tabs now (unless the trade site asked us to wait). */
export async function syncNow(): Promise<void> {
  if (!wealth.account || !wealth.league || wealth.syncing) return;
  if (Date.now() < retryAt) return;
  wealth.syncing = true;
  try {
    const items = await fetchPublicItems(wealth.league, wealth.account);
    wealth.holdings.items = countByName(items);
    wealth.holdings.syncedAt = Date.now();
    wealth.error = items.length ? '' : 'No public listings found for this account in this league yet.';
    await saveHoldings();
    await refreshPrices();
    if (items.length && autoSnapshotDue(wealth.log)) await logNow(true);
  } catch (e) {
    if (e instanceof RateLimited) retryAt = Date.now() + e.waitMs;
    wealth.error = String(e instanceof Error ? e.message : e);
  } finally {
    wealth.syncing = false;
  }
}

let started = false;

/** Load saved state and start the background sync. Safe to call twice. */
export async function startWealthSync(): Promise<void> {
  if (started) return;
  started = true;
  wealth.league = league() || (await loadLeague());
  wealth.account = (await persistGet(ACCOUNT_KEY)) ?? '';
  [wealth.holdings, wealth.log] = await Promise.all([loadHoldings(wealth.league), loadLog(wealth.league)]);
  void refreshPrices();
  const tick = () => {
    if (Date.now() - wealth.holdings.syncedAt >= SYNC_MS - 5000) void syncNow();
  };
  tick();
  setInterval(tick, 60 * 1000);
}
