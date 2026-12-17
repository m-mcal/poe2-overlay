// Daily exchange rates between Divine, Chaos and Exalted Orbs over the whole
// league, from poe.ninja's currency details endpoint for Divine Orb (the
// same data behind the chart on poe.ninja's item pages). Cached on disk so the charts show
// right away and survive poe.ninja being unreachable.
import { persistGet, persistSet } from '#lib/persist.js';
import { getJson } from './http.js';

interface DetailsResponse {
  pairs: { id: string; rate: number; history: { timestamp: string; rate: number; volumePrimaryValue: number }[] }[];
}

/** One day: [epoch ms, rate]. */
export type RatePoint = [number, number];

export interface RateSeries {
  id: 'div-ex' | 'div-chaos' | 'chaos-ex';
  /** What one unit of `of` costs in `in`. */
  of: string;
  in: string;
  /** Oldest first. */
  points: RatePoint[];
}

export interface CurrencyHistory {
  league: string;
  fetchedAt: number;
  series: RateSeries[];
}

const CACHE_KEY = (lg: string) => `POE2OVERLAY_CURRENCY_HISTORY_V1:${lg}`;
const STALE_MS = 60 * 60 * 1000;
const BASE = 'https://poe.ninja/poe2/api/economy/exchange/current/details';

/** Daily points for one pair, oldest first, skipping days with no trades. */
export function pairPoints(data: DetailsResponse | null, pair: string): RatePoint[] {
  const p = data?.pairs?.find((x) => x.id === pair);
  if (!p) return [];
  const byDay = new Map<number, number>();
  for (const h of p.history ?? []) {
    const t = Date.parse(h.timestamp);
    // poe.ninja lists league day 0 with no volume and a placeholder rate.
    if (!Number.isFinite(t) || !(h.rate > 0) || !(h.volumePrimaryValue > 1)) continue;
    byDay.set(t, h.rate);
  }
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]);
}

/** Chaos in Exalted from the two Divine pairs, on days both have a rate.
 *  The Divine pairs trade far more than Chaos↔Exalted directly, so this
 *  matches the other two charts better than poe.ninja's thin direct pair. */
export function crossPoints(divEx: RatePoint[], divChaos: RatePoint[]): RatePoint[] {
  const chaos = new Map(divChaos);
  return divEx.flatMap(([t, ex]) => {
    const c = chaos.get(t);
    return c ? [[t, ex / c] as RatePoint] : [];
  });
}

async function fetchHistory(lg: string): Promise<CurrencyHistory> {
  const q = encodeURIComponent(lg);
  const divine = await getJson<DetailsResponse>(`${BASE}?league=${q}&type=Currency&id=divine-orb`);
  const divEx = pairPoints(divine, 'exalted');
  const divChaos = pairPoints(divine, 'chaos');
  return {
    league: lg,
    fetchedAt: Date.now(),
    series: [
      { id: 'div-ex', of: 'Divine', in: 'Exalted', points: divEx },
      { id: 'div-chaos', of: 'Divine', in: 'Chaos', points: divChaos },
      { id: 'chaos-ex', of: 'Chaos', in: 'Exalted', points: crossPoints(divEx, divChaos) },
    ],
  };
}

export async function loadCachedHistory(lg: string): Promise<CurrencyHistory | null> {
  const raw = await persistGet(CACHE_KEY(lg));
  if (!raw) return null;
  try {
    const h = JSON.parse(raw) as CurrencyHistory;
    return Array.isArray(h?.series) ? h : null;
  } catch {
    return null;
  }
}

/** Cached history, refreshed from poe.ninja when older than an hour (or `force`). */
export async function currencyHistory(lg: string, force = false): Promise<CurrencyHistory> {
  const cached = await loadCachedHistory(lg);
  if (cached && !force && Date.now() - cached.fetchedAt < STALE_MS) return cached;
  const fresh = await fetchHistory(lg);
  if (fresh.series.some((s) => s.points.length)) await persistSet(CACHE_KEY(lg), JSON.stringify(fresh));
  return fresh;
}

/** Summary numbers for a series. */
export function seriesStats(points: RatePoint[]) {
  if (!points.length) return null;
  const now = points[points.length - 1][1];
  const start = points[0][1];
  const prev = points.length > 1 ? points[points.length - 2][1] : null;
  let hi = points[0];
  let lo = points[0];
  for (const p of points) {
    if (p[1] > hi[1]) hi = p;
    if (p[1] < lo[1]) lo = p;
  }
  return {
    now,
    start,
    leaguePct: start ? ((now - start) / start) * 100 : 0,
    dayPct: prev ? ((now - prev) / prev) * 100 : null,
    hi,
    lo,
  };
}
