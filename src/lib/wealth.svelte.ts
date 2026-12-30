// Account worth tracker. What you hold comes from your public stash tabs on
// the trade site (see publicStash.ts), priced from poe.ninja, and a per-league
// log of dated snapshots of the total is kept on disk.
//
// The sync runs in the background from app start (not only while the Wealth
// tab is open): every SYNC_MS it re-reads the public tabs, and once a day it
// adds an automatic snapshot to the log.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { persistGet, persistSet } from '#lib/persist.js';
import { checkOverviews, overviews } from '#lib/price/overviews.js';
import { league, loadLeague } from '#lib/price/league.js';
import { countByName, countByTab, fetchPublicItems, RateLimited, SignInNeeded, type PublicItem } from '#lib/publicStash.js';
import { TradeServerError } from '#lib/price/tradeHttp.js';
import { updateListings } from '#lib/selling.svelte.js';

export interface Holdings {
  /** Item name (as poe.ninja names it) → count, from the last sync. */
  items: Record<string, number>;
  /** Stash tab name → item name → count, from the last sync (missing before
   *  the per-tab split existed). `items` is the sum over all tabs. */
  tabs?: Record<string, Record<string, number>>;
  /** Hand-valued extras (gear, rares, anything not in a public tab), in divines. */
  extraDiv: number;
  /** Epoch ms of the last successful sync, 0 = never. */
  syncedAt: number;
  /** Listings with a real asking price (not a 9999-mirror placeholder),
   *  used to value items poe.ninja has no price for, e.g. rares for sale. */
  listings?: Listing[];
  /** Pieces of gear listed for a real price, left out of everything above:
   *  an asking price can change, so it isn't wealth until it sells. Missing
   *  on a sync saved before gear for sale was left out. */
  gearForSale?: number;
}

export interface Listing {
  name: string;
  count: number;
  /** Asking price per item. */
  amount: number;
  /** Trade-site currency id, e.g. "divine", "exalted". */
  currency: string;
  /** Stash tab it's listed in. */
  tab?: string;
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
  /** Worth of each stash tab in divines at the time. */
  tabs?: Record<string, number>;
}

const SYNC_MS = 15 * 60 * 1000;
const AUTO_SNAPSHOT_MS = 20 * 60 * 60 * 1000;
const ACCOUNT_KEY = 'POE2OVERLAY_WEALTH_ACCOUNT_V1';
const holdingsKey = (lg: string) => `POE2OVERLAY_WEALTH_HOLDINGS_V2:${lg}`;
const logKey = (lg: string) => `POE2OVERLAY_WEALTH_LOG_V1:${lg}`;
const seriesKey = (lg: string) => `POE2OVERLAY_WEALTH_SERIES_V1:${lg}`;
const eventsKey = (lg: string) => `POE2OVERLAY_WEALTH_EVENTS_V1:${lg}`;
/** Keep at most this many events per league. */
const MAX_EVENTS = 600;

/** Something that happened to your account, marked on the chart: new gear
 *  put on, or items/currency that came into or left your public tabs. */
export interface WealthEvent {
  t: number;
  kind: 'gear' | 'stash';
  title: string;
  /** Detail lines, biggest value first. `div` = value of that change. */
  lines: { text: string; div?: number }[];
  /** Net value change in divines (stash), or the item's market price (gear, uniques only). */
  div?: number;
}

/** One line per item whose count changed between two syncs. */
export interface HoldingChange {
  name: string;
  /** Count change (negative = left the tabs). */
  dq: number;
  /** Value of that change in divines at today's price (0 when unpriced). */
  div: number;
  /** It had a real asking price before it left: likely sold (or moved). */
  wasListed: boolean;
}

/** One chart point: [epoch ms, total divines, exalted per divine, divines
 *  per stash tab (points saved before the per-tab split have none)]. */
export type Point = [number, number, number] | [number, number, number, Record<string, number>];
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
  /** Gear changes and stash in/outflows, for the chart markers. */
  events: [] as WealthEvent[],
  syncing: false,
  error: '',
  /** The last sync failed because the trade site wants you signed in. */
  needsSignIn: false,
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

/** Value every held item: poe.ninja first, else the average asking price of its listings.
 *  With `tab`, only what sits in that stash tab. */
export function valueItems(h: Holdings, tab?: string): ItemValue[] {
  const items = tab ? (h.tabs?.[tab] ?? {}) : h.items;
  return Object.entries(items).map(([name, count]) => {
    const ninja = priceDiv(name);
    if (ninja !== null) return { name, count, each: ninja, source: 'ninja' as const };
    let div = 0;
    let n = 0;
    for (const l of h.listings ?? []) {
      if (l.name !== name) continue;
      if (tab && l.tab && l.tab !== tab) continue;
      const v = currencyDiv(l.amount, l.currency);
      if (v === null) continue;
      div += v * l.count;
      n += l.count;
    }
    return n ? { name, count, each: div / n, source: 'asking' as const } : { name, count, each: null, source: null };
  });
}

/** Total worth in divines. With `tab`, only that stash tab (no "Gear & other"). */
export function totalDiv(h: Holdings, tab?: string): number {
  let sum = tab ? 0 : h.extraDiv || 0;
  for (const v of valueItems(h, tab)) {
    if (v.count > 0 && v.each) sum += v.count * v.each;
  }
  return sum;
}

/** Worth of every stash tab in divines, biggest first. Empty before the first
 *  sync that recorded tabs. */
export function tabWorths(h: Holdings): { tab: string; div: number; items: number }[] {
  return Object.keys(h.tabs ?? {})
    .map((tab) => ({ tab, div: totalDiv(h, tab), items: Object.keys(h.tabs![tab]).length }))
    .sort((a, b) => b.div - a.div || a.tab.localeCompare(b.tab));
}

function tabMap(h: Holdings): Record<string, number> | undefined {
  const w = tabWorths(h);
  return w.length ? Object.fromEntries(w.map((x) => [x.tab, Number(x.div.toFixed(4))])) : undefined;
}

export function makeSnapshot(h: Holdings, auto = false): Snapshot {
  const items: Record<string, [number, number]> = {};
  for (const v of valueItems(h)) {
    if (v.count > 0) items[v.name] = [v.count, v.each ?? 0];
  }
  return { t: Date.now(), div: totalDiv(h), divEx: divineInEx(), auto: auto || undefined, items, extraDiv: h.extraDiv || 0, tabs: tabMap(h) };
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

/** What changed in count between two syncs, valued at today's prices. */
export function diffHoldings(prev: Holdings, next: Holdings): HoldingChange[] {
  const before = new Map(valueItems(prev).map((v) => [v.name, v]));
  const after = new Map(valueItems(next).map((v) => [v.name, v]));
  const out: HoldingChange[] = [];
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(name);
    const b = after.get(name);
    const dq = (b?.count ?? 0) - (a?.count ?? 0);
    if (!dq) continue;
    const each = b?.each ?? a?.each ?? 0;
    const wasListed = dq < 0 && (prev.listings ?? []).some((l) => l.name === name);
    out.push({ name, dq, div: dq * each, wasListed });
  }
  return out.sort((x, y) => Math.abs(y.div) - Math.abs(x.div) || x.name.localeCompare(y.name));
}

/** Turn a sync's changes into a chart event, or null when they're too small
 *  to matter (a few orbs picked up). `minDiv` = smallest total move kept. */
export function stashEvent(changes: HoldingChange[], minDiv: number, t = Date.now()): WealthEvent | null {
  const moved = changes.reduce((s, c) => s + Math.abs(c.div), 0);
  if (!changes.length || moved < minDiv) return null;
  const net = changes.reduce((s, c) => s + c.div, 0);
  const sold = changes.filter((c) => c.wasListed);
  const spent = changes.filter((c) => c.dq < 0 && !c.wasListed);
  const title = net < 0
    ? sold.length && Math.abs(sold.reduce((s, c) => s + c.div, 0)) >= Math.abs(net) / 2
      ? 'Listed items left your tabs (sold or moved)'
      : spent.length ? 'Spent or moved out of your tabs' : 'Left your tabs'
    : 'Came into your tabs';
  const lines = changes.slice(0, 8).map((c) => ({
    text: `${c.dq > 0 ? '+' : '−'}${Math.abs(c.dq).toLocaleString()} ${c.name}${c.wasListed ? ' (was listed: sold or moved)' : ''}`,
    div: c.div || undefined,
  }));
  if (changes.length > 8) lines.push({ text: `…and ${changes.length - 8} more`, div: undefined });
  return { t, kind: 'stash', title, lines, div: net };
}

async function loadEvents(lg: string): Promise<WealthEvent[]> {
  const raw = await persistGet(eventsKey(lg));
  if (!raw) return [];
  try {
    const ev = JSON.parse(raw) as WealthEvent[];
    return Array.isArray(ev) ? ev.filter((e) => e && typeof e.t === 'number').sort((a, b) => a.t - b.t) : [];
  } catch {
    return [];
  }
}

let eventsLoaded: Promise<void> | null = null;
function ensureEvents(): Promise<void> {
  eventsLoaded ??= (async () => {
    if (!wealth.league) wealth.league = league() || (await loadLeague());
    const saved = await loadEvents(wealth.league);
    // Keep anything added while loading.
    wealth.events = [...saved, ...wealth.events].sort((a, b) => a.t - b.t);
  })();
  return eventsLoaded;
}

/** Load this league's saved chart events (also used by the Maps tab's gear markers). */
export function loadWealthEvents(): Promise<void> {
  return ensureEvents();
}

/** Add an event to the chart (and save it). */
export async function addWealthEvent(ev: WealthEvent): Promise<void> {
  await ensureEvents();
  wealth.events = [...wealth.events, ev].sort((a, b) => a.t - b.t).slice(-MAX_EVENTS);
  await persistSet(eventsKey(wealth.league), JSON.stringify($state.snapshot(wealth.events)));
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
        tabs: h.tabs && typeof h.tabs === 'object' ? h.tabs : undefined,
        gearForSale: h.gearForSale,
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
    return Array.isArray(pts) ? pts.filter((p) => Array.isArray(p) && p.length >= 3).sort((a, b) => a[0] - b[0]) : [];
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

/** Gear listed for a real price, e.g. in a merchant tab. Gear in a tab with a
 *  9999-mirror style placeholder isn't for sale and still counts. */
export function isGearForSale(it: PublicItem): boolean {
  return it.gear && !!it.price && !isPlaceholderPrice(it.price.amount, it.price.currency);
}

/** Tabs that hold nothing but gear for sale. */
export function saleOnlyTabs(items: PublicItem[]): string[] {
  const kept = new Set(items.filter((it) => !isGearForSale(it)).map((it) => it.tab));
  return [...new Set(items.map((it) => it.tab))].filter((t): t is string => !!t && !kept.has(t));
}

/** Take the given tabs' worth out of a saved total. */
function withoutTabs(div: number, tabs: Record<string, number>, drop: string[]): [number, Record<string, number>] {
  const kept = Object.fromEntries(Object.entries(tabs).filter(([t]) => !drop.includes(t)));
  const gone = drop.reduce((s, t) => s + (tabs[t] ?? 0), 0);
  return [Number(Math.max(0, div - gone).toFixed(4)), kept];
}

export function pointWithoutTabs(p: Point, drop: string[]): Point {
  if (!p[3]) return p;
  const [div, tabs] = withoutTabs(p[1], p[3], drop);
  return [p[0], div, p[2], tabs];
}

export function snapshotWithoutTabs(s: Snapshot, drop: string[]): Snapshot {
  if (!s.tabs) return s;
  const [div, tabs] = withoutTabs(s.div, s.tabs, drop);
  return { ...s, div, tabs };
}

/** Once, when gear for sale stops counting: take the sale tabs out of the
 *  saved history too, so the chart doesn't show a drop that never happened.
 *  The history as it was is kept under a "_WITH_SALE_GEAR" key. */
async function dropSaleGearFromHistory(drop: string[]): Promise<void> {
  if (!drop.length) return;
  const lg = wealth.league;
  await persistSet(`${seriesKey(lg)}_WITH_SALE_GEAR`, JSON.stringify($state.snapshot(wealth.series)));
  await persistSet(`${logKey(lg)}_WITH_SALE_GEAR`, JSON.stringify($state.snapshot(wealth.log)));
  wealth.series = ($state.snapshot(wealth.series) as Point[]).map((p) => pointWithoutTabs(p, drop));
  wealth.log = ($state.snapshot(wealth.log) as Snapshot[]).map((s) => snapshotWithoutTabs(s, drop));
  await persistSet(seriesKey(lg), JSON.stringify($state.snapshot(wealth.series)));
  await saveLog();
}

async function recordPoint(): Promise<void> {
  const divEx = divineInEx();
  if (!divEx) return;
  const h = $state.snapshot(wealth.holdings) as Holdings;
  const tabs = tabMap(h);
  const base: [number, number, number] = [Date.now(), Number(totalDiv(h).toFixed(4)), Number(divEx.toFixed(2))];
  const pt: Point = tabs ? [...base, tabs] : base;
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
    const prev = $state.snapshot(wealth.holdings) as Holdings;
    // The last sync still counted gear for sale (saved by an older version).
    const oldCount = prev.syncedAt > 0 && prev.gearForSale === undefined;
    failures = 0;
    retryAt = 0;
    rateLimited = false;
    wealth.needsSignIn = false;
    // Currency prices first: they tell a real asking price from a placeholder.
    await refreshPrices();
    const owned = items.filter((it) => !isGearForSale(it));
    if (oldCount) await dropSaleGearFromHistory(saleOnlyTabs(items));
    wealth.holdings.items = countByName(owned);
    wealth.holdings.tabs = countByTab(owned);
    wealth.holdings.gearForSale = items.length - owned.length;
    wealth.holdings.listings = owned
      .filter((it) => it.price && !isPlaceholderPrice(it.price.amount, it.price.currency))
      .map((it) => ({ name: it.name, count: it.count, amount: it.price!.amount, currency: it.price!.currency, tab: it.tab }));
    wealth.holdings.syncedAt = Date.now();
    // Selling tab: the same listings, each checked against the market.
    void updateListings(
      wealth.league,
      wealth.account,
      items.filter((it) => it.price && !isPlaceholderPrice(it.price.amount, it.price.currency)),
    );
    wealth.error = items.length ? '' : 'No public listings found for this account in this league yet.';
    await saveHoldings();
    // What came in or went out since the last sync, as a chart marker.
    if (items.length && !oldCount && prev.syncedAt && Object.keys(prev.items).length) {
      const minDiv = Math.max(totalDiv(prev) * 0.01, 2 / (divineInEx() || 1e9));
      const ev = stashEvent(diffHoldings(prev, $state.snapshot(wealth.holdings) as Holdings), minDiv);
      if (ev) await addWealthEvent(ev);
    }
    if (items.length) await recordPoint();
    if (items.length && autoSnapshotDue(wealth.log)) await logNow(true);
  } catch (e) {
    if (e instanceof RateLimited) {
      rateLimited = true;
      retryAt = Date.now() + e.waitMs;
      wealth.error = e.message;
    } else if (e instanceof SignInNeeded) {
      rateLimited = false;
      retryAt = Date.now() + SYNC_MS;
      wealth.needsSignIn = true;
      const kept = wealth.holdings.syncedAt ? ' Showing your last synced numbers until then.' : '';
      wealth.error = `${e.message} Sign in once and syncing carries on by itself.${kept}`;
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

/** Open the trade site's sign-in page; the sync runs again when it closes. */
export async function signInToTrade(): Promise<void> {
  try {
    await invoke('trade_login_open');
  } catch (e) {
    wealth.error = `Couldn't open the sign-in window: ${e}`;
  }
}

let started = false;

/** Load saved state and start the background sync. Safe to call twice. */
export async function startWealthSync(): Promise<void> {
  if (started) return;
  started = true;
  void listen('trade-login-closed', () => void syncNow(true)).catch(() => {});
  wealth.league = league() || (await loadLeague());
  wealth.account = (await persistGet(ACCOUNT_KEY)) ?? '';
  [wealth.holdings, wealth.log, wealth.series] = await Promise.all([
    loadHoldings(wealth.league),
    loadLog(wealth.league),
    loadSeries(wealth.league),
    ensureEvents(),
  ]);
  void refreshPrices();
  const tick = () => {
    // A sync saved by an older version still counts gear for sale: redo it now.
    const outdated = wealth.holdings.gearForSale === undefined;
    if (outdated || Date.now() - wealth.holdings.syncedAt >= SYNC_MS - 5000) void syncNow();
  };
  tick();
  setInterval(tick, 60 * 1000);
}
