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
import { TradeServerError } from '#lib/price/tradeHttp.js';
import { updateListings } from '#lib/selling.svelte.js';

export interface Holdings {
  /** Item name (as poe.ninja names it) → count, from the last sync. */
  items: Record<string, number>;
  /** Hand-valued extras (gear, rares, anything not in a public tab), in divines. */
  extraDiv: number;
  /** Epoch ms of the last successful sync, 0 = never. */
  syncedAt: number;
  /** Listings with a real asking price (not a 9999-mirror placeholder),
   *  used to value items poe.ninja has no price for, e.g. rares for sale. */
  listings?: Listing[];
}

export interface Listing {
  name: string;
  count: number;
  /** Asking price per item. */
  amount: number;
  /** Trade-site currency id, e.g. "divine", "exalted". */
  currency: string;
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
const seriesKey = (lg: string) => `POE2OVERLAY_WEALTH_SERIES_V1:${lg}`;

/** One chart point: [epoch ms, total divines, exalted per divine]. */
export type Point = [number, number, number];
/** Points newer than this keep full (per-sync) resolution; older ones are
 *  thinned to one per THIN_MS so a whole league stays small on disk. */
const FULL_RES_MS = 7 * 24 * 60 * 60 * 1000;
const THIN_MS = 3 * 60 * 60 * 1000;

// ── shared reactive state (read by the Wealth tab) ─────────────────────────

export const wealth = $state({
  league: '',
  account: '',
  holdings: { items: {}, extraDiv: 0, syncedAt: 0 } as Holdings,
  log: [] as Snapshot[],
  /** Worth recorded at every sync, for the chart. */
  series: [] as Point[],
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

/** Divines for `amount` of a trade-site currency id, or null if unknown. */
export function currencyDiv(amount: number, currency: string): number | null {
  if (currency === 'divine') return amount;
  const o = Object.values(overviews).find((x) => x.id === currency);
  return o && o.prices.divine > 0 ? amount * o.prices.divine : null;
}

/** A trade price that's only there to make a tab public, not a real ask. */
export function isPlaceholderPrice(amount: number, currency: string): boolean {
  return currency === 'mirror' ? amount >= 100 : (currencyDiv(amount, currency) ?? 0) >= 100_000;
}

export interface ItemValue {
  name: string;
  count: number;
  /** Divines each, or null when neither poe.ninja nor an asking price gives one. */
  each: number | null;
  source: 'ninja' | 'asking' | null;
}

/** Value every held item: poe.ninja first, else the average asking price of its listings. */
export function valueItems(h: Holdings): ItemValue[] {
  return Object.entries(h.items).map(([name, count]) => {
    const ninja = priceDiv(name);
    if (ninja !== null) return { name, count, each: ninja, source: 'ninja' as const };
    let div = 0;
    let n = 0;
    for (const l of h.listings ?? []) {
      if (l.name !== name) continue;
      const v = currencyDiv(l.amount, l.currency);
      if (v === null) continue;
      div += v * l.count;
      n += l.count;
    }
    return n ? { name, count, each: div / n, source: 'asking' as const } : { name, count, each: null, source: null };
  });
}

export function totalDiv(h: Holdings): number {
  let sum = h.extraDiv || 0;
  for (const v of valueItems(h)) {
    if (v.count > 0 && v.each) sum += v.count * v.each;
  }
  return sum;
}

export function makeSnapshot(h: Holdings, auto = false): Snapshot {
  const items: Record<string, [number, number]> = {};
  for (const v of valueItems(h)) {
    if (v.count > 0) items[v.name] = [v.count, v.each ?? 0];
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
      return {
        items: h.items ?? {},
        extraDiv: Number(h.extraDiv) || 0,
        syncedAt: Number(h.syncedAt) || 0,
        listings: Array.isArray(h.listings) ? h.listings : [],
      };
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

async function loadSeries(lg: string): Promise<Point[]> {
  const raw = await persistGet(seriesKey(lg));
  if (!raw) return [];
  try {
    const pts = JSON.parse(raw) as Point[];
    return Array.isArray(pts) ? pts.filter((p) => Array.isArray(p) && p.length === 3).sort((a, b) => a[0] - b[0]) : [];
  } catch {
    return [];
  }
}

/** Keep recent points as they are; keep the last point of each THIN_MS window before that. */
export function thinSeries(pts: Point[], now = Date.now()): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const next = pts[i + 1];
    if (now - p[0] < FULL_RES_MS || !next || Math.floor(next[0] / THIN_MS) !== Math.floor(p[0] / THIN_MS)) out.push(p);
  }
  return out;
}

async function recordPoint(): Promise<void> {
  const divEx = divineInEx();
  if (!divEx) return;
  const pt: Point = [Date.now(), Number(totalDiv($state.snapshot(wealth.holdings)).toFixed(4)), Number(divEx.toFixed(2))];
  wealth.series = thinSeries([...wealth.series, pt]);
  await persistSet(seriesKey(wealth.league), JSON.stringify($state.snapshot(wealth.series)));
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
  await recordPoint();
}

export async function setAccount(name: string): Promise<void> {
  wealth.account = name.trim();
  await persistSet(ACCOUNT_KEY, wealth.account);
  if (wealth.account) await syncNow(true);
}

/** Don't call the trade site before this (rate limit or error backoff). */
let retryAt = 0;
/** True while retryAt comes from a trade-site rate limit. */
let rateLimited = false;
/** Failed syncs in a row, for the error backoff. */
let failures = 0;
/** Wait after the first failed sync; doubles each time, up to SYNC_MS. */
const ERROR_BACKOFF_MS = 2 * 60 * 1000;

function minutes(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60000));
  return m === 1 ? '1 minute' : `${m} minutes`;
}

/** Re-read the public tabs now (unless the trade site asked us to wait).
 *  `manual` (the ↻ button) skips the error backoff but not a rate limit. */
export async function syncNow(manual = false): Promise<void> {
  if (!wealth.account || !wealth.league || wealth.syncing) return;
  if (Date.now() < retryAt && !(manual && !rateLimited)) return;
  wealth.syncing = true;
  try {
    const items = await fetchPublicItems(wealth.league, wealth.account);
    failures = 0;
    retryAt = 0;
    rateLimited = false;
    wealth.holdings.items = countByName(items);
    wealth.holdings.listings = items
      .filter((it) => it.price && !isPlaceholderPrice(it.price.amount, it.price.currency))
      .map((it) => ({ name: it.name, count: it.count, amount: it.price!.amount, currency: it.price!.currency }));
    wealth.holdings.syncedAt = Date.now();
    // Selling tab: the same listings, each checked against the market.
    void updateListings(
      wealth.league,
      wealth.account,
      items.filter((it) => it.price && !isPlaceholderPrice(it.price.amount, it.price.currency)),
    );
    wealth.error = items.length ? '' : 'No public listings found for this account in this league yet.';
    await saveHoldings();
    await refreshPrices();
    if (items.length) await recordPoint();
    if (items.length && autoSnapshotDue(wealth.log)) await logNow(true);
  } catch (e) {
    if (e instanceof RateLimited) {
      rateLimited = true;
      retryAt = Date.now() + e.waitMs;
      wealth.error = e.message;
    } else {
      // Back off instead of retrying every minute while the trade site is down.
      failures++;
      const wait = Math.min(ERROR_BACKOFF_MS * 2 ** (failures - 1), SYNC_MS);
      retryAt = Date.now() + wait;
      const msg = e instanceof Error ? e.message : String(e);
      const kept = wealth.holdings.syncedAt ? ' Showing your last synced numbers.' : '';
      wealth.error = e instanceof TradeServerError
        ? `${msg}${kept} Next try in ${minutes(wait)}.`
        : `Sync failed: ${msg}${kept} Next try in ${minutes(wait)}.`;
    }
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
  [wealth.holdings, wealth.log, wealth.series] = await Promise.all([
    loadHoldings(wealth.league),
    loadLog(wealth.league),
    loadSeries(wealth.league),
  ]);
  void refreshPrices();
  const tick = () => {
    if (Date.now() - wealth.holdings.syncedAt >= SYNC_MS - 5000) void syncNow();
  };
  tick();
  setInterval(tick, 60 * 1000);
}
