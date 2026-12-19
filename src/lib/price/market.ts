// League market watch: every currency-exchange item on poe.ninja (currency,
// fragments, omens, runes, lineage gems, ...) with its price trend in divines,
// compared with how the same item moved from this point of the league in the
// previous league. Used by the Wealth tab's "Market" view to flag items worth
// buying early and holding, and items that usually lose value.
//
// poe.ninja keeps daily history for every exchange item over the whole league
// (the details endpoint), so the price record already exists; this module
// reads it rather than logging prices itself.
import { persistGet, persistSet } from '#lib/persist.js';
import { getJson } from './http.js';

const API = 'https://poe.ninja/poe2/api';

export const MARKET_TYPES = [
  'Currency', 'Fragments', 'Abyss', 'UncutGems', 'LineageSupportGems', 'Essences', 'SoulCores',
  'Idols', 'Runes', 'Ritual', 'Expedition', 'Delirium', 'Breach', 'Verisium',
] as const;
export type MarketType = (typeof MARKET_TYPES)[number];

export const TYPE_LABEL: Record<MarketType, string> = {
  Currency: 'Currency', Fragments: 'Fragments', Abyss: 'Abyss', UncutGems: 'Uncut gems',
  LineageSupportGems: 'Lineage gems', Essences: 'Essences', SoulCores: 'Soul cores', Idols: 'Idols',
  Runes: 'Runes', Ritual: 'Omens', Expedition: 'Expedition', Delirium: 'Delirium', Breach: 'Breach',
  Verisium: 'Verisium',
};

interface OverviewResponse {
  core: { rates: { exalted?: number; chaos?: number } };
  lines: {
    id: string;
    primaryValue: number;
    volumePrimaryValue?: number;
    maxVolumeCurrency?: string;
    sparkline?: { totalChange?: number; data?: (number | null)[] };
  }[];
  items: { id: string; name: string; image?: string; detailsId: string }[];
}

interface DetailsResponse {
  pairs?: { id: string; history?: { timestamp: string; rate: number; volumePrimaryValue: number }[] }[];
}

export interface MarketItem {
  /** poe.ninja detailsId, unique across types. */
  id: string;
  type: MarketType;
  name: string;
  image: string;
  /** Price in divines. */
  div: number;
  /** Traded per day, in divines. */
  vol: number;
  /** Price change in divines over 1, 3 and 7 days. */
  d1: number | null;
  d3: number | null;
  d7: number | null;
}

export interface MarketSnapshot {
  league: string;
  fetchedAt: number;
  /** Exalted per divine. */
  exPerDiv: number;
  items: MarketItem[];
}

/** Daily divine prices of one item over a past league, oldest first. */
export type PastSeries = number[];

export interface PastLeague {
  league: string;
  /** detailsId → daily divine prices ([] when it didn't trade then). */
  series: Record<string, PastSeries>;
  /** Exalted per divine each day of that league. */
  divEx: number[];
}

const SNAP_KEY = (lg: string) => `POE2OVERLAY_MARKET_V1:${lg}`;
const PAST_KEY = (lg: string) => `POE2OVERLAY_MARKET_PAST_V2:${lg}`;
const WATCH_KEY = (lg: string) => `POE2OVERLAY_MARKET_WATCH_V1:${lg}`;
const STALE_MS = 60 * 60 * 1000;

/** Liquid enough to buy and sell without waiting days: traded divines a day. */
export const MIN_VOLUME_DIV = 20;
/** Ignore dust that can't hold meaningful value. */
export const MIN_PRICE_EX = 2;

// --- poe.ninja sparkline → change in divines --------------------------------

/** poe.ninja's 7 sparkline points are each day's % change vs the price 7 days
 *  ago, measured in the currency the item trades against most
 *  (`maxVolumeCurrency`: divine, chaos or exalted). `toDiv` is that currency's
 *  own sparkline in divines (Chaos' and Exalted's lines are in divines), or
 *  undefined when the item already trades against divines. Returns the points
 *  as % change in divines. */
export function sparkInDiv(points: (number | null)[] | undefined, toDiv?: (number | null)[]): (number | null)[] {
  if (!points?.length) return [];
  if (!toDiv) return points;
  const off = toDiv.length - points.length;
  return points.map((v, i) => {
    const f = toDiv[i + off];
    return v == null || f == null ? null : ((1 + v / 100) * (1 + f / 100) - 1) * 100;
  });
}

/** % change between the point `from` days back and the last point. */
export function sparkChange(points: (number | null)[] | undefined, from: number): number | null {
  if (!points?.length) return null;
  const n = points.length;
  const i = n - 1 - from;
  if (i < 0) return null;
  const a0 = points[i], a1 = points[n - 1];
  if (a0 == null || a1 == null) return null;
  const ratio = (1 + a1 / 100) / (1 + a0 / 100);
  return ratio > 0 && Number.isFinite(ratio) ? (ratio - 1) * 100 : null;
}

// --- fetching ----------------------------------------------------------------

async function overview(lg: string, type: MarketType): Promise<OverviewResponse | null> {
  try {
    return await getJson<OverviewResponse>(`${API}/economy/exchange/current/overview?league=${encodeURIComponent(lg)}&type=${type}`);
  } catch {
    return null;
  }
}

async function fetchSnapshot(lg: string): Promise<MarketSnapshot> {
  const pages = await Promise.all(MARKET_TYPES.map(async (t) => [t, await overview(lg, t)] as const));
  const currency = pages.find(([t]) => t === 'Currency')?.[1];
  if (!currency) throw new Error('poe.ninja did not answer');
  const exPerDiv = currency.core.rates.exalted ?? 0;
  // Chaos' and Exalted's own sparklines are in divines: used to convert items
  // that mostly trade against them.
  const convert: Record<string, (number | null)[] | undefined> = {
    chaos: currency.lines.find((l) => l.id === 'chaos')?.sparkline?.data,
    exalted: currency.lines.find((l) => l.id === 'exalted')?.sparkline?.data,
  };
  const items: MarketItem[] = [];
  for (const [type, page] of pages) {
    if (!page) continue;
    const meta = new Map(page.items.map((i) => [i.id, i]));
    for (const l of page.lines) {
      const m = meta.get(l.id);
      if (!m || l.id === 'divine' || !(l.primaryValue > 0)) continue;
      const cur = l.maxVolumeCurrency ?? 'divine';
      const spark = cur === 'divine' ? (l.sparkline?.data ?? [])
        : convert[cur] ? sparkInDiv(l.sparkline?.data, convert[cur]) : [];
      items.push({
        id: m.detailsId,
        type,
        name: m.name,
        image: m.image ?? '',
        div: l.primaryValue,
        vol: l.volumePrimaryValue ?? 0,
        d1: sparkChange(spark, 1),
        d3: sparkChange(spark, 3),
        // Each point is already a change vs 7 days ago.
        d7: spark.length ? spark[spark.length - 1] : null,
      });
    }
  }
  return { league: lg, fetchedAt: Date.now(), exPerDiv, items };
}

export async function loadCachedSnapshot(lg: string): Promise<MarketSnapshot | null> {
  const raw = await persistGet(SNAP_KEY(lg));
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as MarketSnapshot;
    return Array.isArray(s?.items) ? s : null;
  } catch {
    return null;
  }
}

/** All exchange prices, refreshed from poe.ninja when older than an hour. */
export async function marketSnapshot(lg: string, force = false): Promise<MarketSnapshot> {
  const cached = await loadCachedSnapshot(lg);
  if (cached && !force && Date.now() - cached.fetchedAt < STALE_MS) return cached;
  const fresh = await fetchSnapshot(lg);
  if (fresh.items.length) await persistSet(SNAP_KEY(lg), JSON.stringify(fresh));
  return fresh;
}

/** One pair's history by day (ISO date), oldest first, days with trades only. */
function byDay(data: DetailsResponse | null, pair: string): Map<string, { rate: number; vol: number }> {
  const p = data?.pairs?.find((x) => x.id === pair);
  const out = new Map<string, { rate: number; vol: number }>();
  if (!p?.history) return out;
  const rows = p.history
    .filter((h) => h.rate > 0 && h.volumePrimaryValue > 1 && Number.isFinite(Date.parse(h.timestamp)))
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  for (const h of rows) out.set(h.timestamp.slice(0, 10), { rate: h.rate, vol: h.volumePrimaryValue });
  return out;
}

/** Divine's price in chaos and exalted per day, to convert other pairs. */
export interface DivineDays {
  chaos: Map<string, number>;
  exalted: Map<string, number>;
}

async function divineDays(lg: string): Promise<DivineDays> {
  const d = await details(lg, 'Currency', 'divine-orb');
  const rates = (pair: string) => new Map([...byDay(d, pair)].map(([k, v]) => [k, v.rate]));
  return { chaos: rates('chaos'), exalted: rates('exalted') };
}

/** An item's daily price in divines, oldest first. poe.ninja lists one history
 *  per currency it trades against; the one with the most volume is the most
 *  reliable, converted to divines with that day's Divine rate. */
export function divineSeries(data: DetailsResponse | null, div: DivineDays): number[] {
  const pairs = (['divine', 'chaos', 'exalted'] as const).map((id) => ({ id, days: byDay(data, id) }));
  const total = (m: Map<string, { vol: number }>) => [...m.values()].reduce((s, d) => s + d.vol, 0);
  const best = pairs.filter((p) => p.days.size).sort((a, b) => total(b.days) - total(a.days))[0];
  if (!best) return [];
  if (best.id === 'divine') return [...best.days.values()].map((d) => d.rate);
  const per = div[best.id];
  return [...best.days].flatMap(([day, d]) => {
    const r = per.get(day);
    return r ? [d.rate / r] : [];
  });
}

async function details(lg: string, type: MarketType, id: string): Promise<DetailsResponse | null> {
  try {
    return await getJson<DetailsResponse>(
      `${API}/economy/exchange/current/details?league=${encodeURIComponent(lg)}&type=${type}&id=${encodeURIComponent(id)}`,
    );
  } catch {
    return null;
  }
}

let currentDivine: { league: string; at: number; days: DivineDays } | null = null;

/** One item's daily price in divines this league, oldest first. */
export async function itemHistory(lg: string, item: Pick<MarketItem, 'id' | 'type'>): Promise<number[]> {
  if (!currentDivine || currentDivine.league !== lg || Date.now() - currentDivine.at > STALE_MS) {
    currentDivine = { league: lg, at: Date.now(), days: await divineDays(lg) };
  }
  return divineSeries(await details(lg, item.type, item.id), currentDivine.days);
}

/** The most recent finished softcore league poe.ninja still has prices for. */
export async function previousLeague(): Promise<string | null> {
  try {
    const s = await getJson<{ oldEconomyLeagues?: { name: string; hardcore: boolean }[] }>(`${API}/data/index-state`);
    return s.oldEconomyLeagues?.find((l) => !l.hardcore && !/ssf/i.test(l.name))?.name ?? null;
  } catch {
    return null;
  }
}

export async function loadPast(prev: string): Promise<PastLeague> {
  const raw = await persistGet(PAST_KEY(prev));
  if (raw) {
    try {
      const p = JSON.parse(raw) as PastLeague;
      if (p?.series) return p;
    } catch { /* refetch */ }
  }
  return { league: prev, series: {}, divEx: [] };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fill in last league's daily prices for `items` that aren't cached yet. A
 *  finished league never changes, so each item is fetched once, ever. Gentle
 *  on poe.ninja: one request at a time. */
export async function fillPast(
  past: PastLeague,
  items: MarketItem[],
  onProgress?: (done: number, total: number) => void,
): Promise<PastLeague> {
  const todo = items.filter((i) => !(i.id in past.series));
  if (!todo.length && past.divEx.length) return past;
  const div = await divineDays(past.league);
  // Without Divine's rates every chaos/exalted-traded item would be saved as
  // "never traded"; try again next time instead.
  if (!div.chaos.size || !div.exalted.size) return past;
  past.divEx = [...div.exalted.values()];
  let done = 0;
  for (const it of todo) {
    past.series[it.id] = divineSeries(await details(past.league, it.type, it.id), div);
    done++;
    onProgress?.(done, todo.length);
    if (done % 20 === 0) await persistSet(PAST_KEY(past.league), JSON.stringify(past));
    await sleep(250);
  }
  await persistSet(PAST_KEY(past.league), JSON.stringify(past));
  return past;
}

// --- signals -----------------------------------------------------------------

export interface PastPath {
  /** % change in divines from this league day to 1 week / 3 weeks later, and to the end. */
  w1: number;
  w3: number;
  end: number;
  /** How many days that league ran. */
  days: number;
}

/** Median of the prices around `day`, so one odd day doesn't set the base. */
function around(s: number[], day: number): number {
  const w = s.slice(Math.max(0, day - 1), Math.min(s.length, day + 2)).sort((a, b) => a - b);
  return w[Math.floor(w.length / 2)];
}

/** How an item moved in the last league from the same league day on. */
export function pastPath(s: PastSeries | undefined, day: number): PastPath | null {
  if (!s || s.length < day + 8) return null;
  const base = around(s, day);
  if (!(base > 0)) return null;
  const at = (d: number) => around(s, Math.min(d, s.length - 1));
  const pct = (v: number) => (v / base - 1) * 100;
  return { w1: pct(at(day + 7)), w3: pct(at(day + 21)), end: pct(s[s.length - 1]), days: s.length };
}

export type SignalKind = 'rose' | 'fell' | 'momentum';

export interface Signal {
  item: MarketItem;
  kind: SignalKind;
  past: PastPath | null;
  /** Sort key within its kind, higher = stronger. */
  score: number;
}

export const isLiquid = (i: MarketItem, exPerDiv: number) =>
  i.vol >= MIN_VOLUME_DIV && i.div * exPerDiv >= MIN_PRICE_EX;

/** Buy-and-hold ideas (rose last league from this point), sell/avoid ideas
 *  (fell last league from this point) and items climbing right now. */
export function signals(snap: MarketSnapshot, past: PastLeague | null, day: number): Signal[] {
  const out: Signal[] = [];
  for (const it of snap.items) {
    if (!isLiquid(it, snap.exPerDiv)) continue;
    const p = past ? pastPath(past.series[it.id], day) : null;
    if (p && p.w3 >= 50 && p.end >= 30) {
      // Prefer steady climbers (no deep dip in week one) that trade a lot.
      const steady = Math.min(p.w3, p.end) + Math.min(p.w1, 0) * 2;
      out.push({ item: it, kind: 'rose', past: p, score: steady * Math.log10(it.vol) });
    } else if (p && p.w3 <= -30 && p.end <= 0) {
      out.push({ item: it, kind: 'fell', past: p, score: -p.w3 * Math.log10(it.vol) });
    } else if (it.d3 !== null && it.d3 >= 30 && (it.d1 ?? 0) > 0) {
      out.push({ item: it, kind: 'momentum', past: p, score: it.d3 });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

/** League day (0 = first trading day) from the number of Divine price days. */
export function leagueDay(divExDays: number): number {
  return Math.max(0, divExDays - 1);
}

// --- watchlist -----------------------------------------------------------------

export interface WatchEntry {
  id: string;
  /** Price in divines when you starred it. */
  div: number;
  at: number;
}

export async function loadWatch(lg: string): Promise<WatchEntry[]> {
  try {
    const w = JSON.parse((await persistGet(WATCH_KEY(lg))) ?? '[]') as WatchEntry[];
    return Array.isArray(w) ? w : [];
  } catch {
    return [];
  }
}

export async function saveWatch(lg: string, w: WatchEntry[]): Promise<void> {
  await persistSet(WATCH_KEY(lg), JSON.stringify(w));
}

export function marketCsv(snap: MarketSnapshot, past: PastLeague | null, day: number): string {
  const head = 'category,item,price_ex,price_div,volume_div_day,chg_1d_pct,chg_3d_pct,chg_7d_pct,last_league_next_week_pct,last_league_next_3_weeks_pct,last_league_to_end_pct';
  const f = (v: number | null | undefined) => (v == null ? '' : v.toFixed(1));
  const rows = snap.items.map((i) => {
    const p = past ? pastPath(past.series[i.id], day) : null;
    return [
      TYPE_LABEL[i.type], `"${i.name.replace(/"/g, '""')}"`, (i.div * snap.exPerDiv).toFixed(2), i.div.toFixed(4),
      i.vol.toFixed(1), f(i.d1), f(i.d3), f(i.d7), f(p?.w1), f(p?.w3), f(p?.end),
    ].join(',');
  });
  return [head, ...rows].join('\n');
}
