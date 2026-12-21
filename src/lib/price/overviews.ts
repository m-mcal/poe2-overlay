// Ported from Qutm (github.com/Vyary/qutm, Apache-2.0). See LICENSES/qutm-Apache-2.0.txt.
// poe.ninja prices for currency-like items and uniques.
import { getJson } from './http.js';
import { error } from './log.js';
import { league } from './league.js';

interface ItemInfo { id: string; name: string; image: string; category: string }
interface CurrencyResponse {
  core: { rates: Record<string, number>; primary?: string };
  lines: { id: string; primaryValue: number; maxVolumeCurrency: string; sparkline?: { totalChange?: number } }[];
  items: ItemInfo[];
}
interface UniqueResponse {
  core: { rates: Record<string, number> };
  lines: {
    itemId: string; name: string; baseType: string; icon: string; category: string; primaryValue: number;
    listingCount?: number; corrupted?: boolean; sparkLine?: { totalChange?: number };
  }[];
}

export interface OverviewPrice {
  id: string;
  name: string;
  base: string;
  image: string;
  category: string;
  maxVolumeCurrency: string;
  prices: { exalted: number; chaos: number; divine: number };
  /** % change over the last 7 days, when poe.ninja has it. */
  change?: number;
  /** Trade listings poe.ninja saw (uniques only). */
  listingCount?: number;
  corrupted?: boolean;
}

const EXCHANGE_CATEGORIES = [
  'Currency', 'Fragments', 'Abyss', 'UncutGems', 'LineageSupportGems', 'Essences', 'SoulCores',
  'Idols', 'Runes', 'Ritual', 'Expedition', 'Delirium', 'Breach', 'Verisium',
];
const UNIQUE_CATEGORIES = [
  'UniqueWeapons', 'UniqueArmours', 'UniqueAccessories', 'UniqueFlasks', 'UniqueCharms',
  'UniqueJewels', 'UniqueSanctumRelics',
];
const STALE_MS = 2 * 60 * 60 * 1000;

/** Keyed by item name (currency) or by unique name. */
export const overviews: Record<string, OverviewPrice> = {};
/**
 * Every unique variant poe.ninja lists ("name|base"): the same unique can
 * appear more than once (e.g. a Runemastered copy, or a corrupted one) at very
 * different prices, so the price check must not take whichever came last.
 */
export const uniqueVariants: Record<string, OverviewPrice[]> = {};
/** Currency keyed by trade-site id ("exalted", "divine", "annul"...), for listing prices. */
export const currencyById: Record<string, OverviewPrice> = {};
/** Exalted and chaos per divine, from poe.ninja. */
export const coreRates = { exalted: 0, chaos: 0 };

/**
 * Currency (exchange) lists and unique lists load and refresh separately: a
 * currency price check only needs the small exchange lists, and shouldn't
 * wait for the big unique lists to download.
 */
interface Part { fetchedAt: number; league: string; inflight: Promise<void> | null; startedAt?: number }
const exchangePart: Part = { fetchedAt: 0, league: '', inflight: null };
const uniquePart: Part = { fetchedAt: 0, league: '', inflight: null };

async function safe<T>(p: Promise<T>): Promise<T | null> {
  try { return await p; } catch (e) { error(String(e)); return null; }
}

const BASE = 'https://poe.ninja/poe2/api/economy';

async function refreshExchange(lg: string) {
  const q = encodeURIComponent(lg);
  const exchanges = await Promise.all(EXCHANGE_CATEGORIES.map((c) =>
    safe(getJson<CurrencyResponse>(`${BASE}/exchange/current/overview?league=${q}&type=${c}`))));
  if (!exchanges.some((d) => d?.lines?.length)) throw new Error('poe.ninja exchange lists did not load');

  const next: Record<string, OverviewPrice> = {};
  const nextById: Record<string, OverviewPrice> = {};
  let rates = { exalted: 0, chaos: 0 };
  for (const data of exchanges) {
    if (!data?.lines?.length) continue;
    const ex = data.core.rates['exalted'] ?? 0;
    const ch = data.core.rates['chaos'] ?? 0;
    if (data.core.primary === 'divine' && ex) rates = { exalted: ex, chaos: ch };
    const byId = new Map(data.lines.map((l) => [l.id, l]));
    for (const it of data.items) {
      const line = byId.get(it.id);
      const o: OverviewPrice = {
        id: it.id, name: it.name, base: '', image: it.image, category: it.category,
        maxVolumeCurrency: line?.maxVolumeCurrency ?? '',
        prices: line
          ? { exalted: line.primaryValue * ex, chaos: line.primaryValue * ch, divine: line.primaryValue }
          : { exalted: 0, chaos: 0, divine: 0 },
        change: line?.sparkline?.totalChange,
      };
      next[it.name] = o;
      nextById[it.id] = o;
    }
  }
  // Drop the previous exchange entries (uniques stay), then add the new ones.
  for (const o of Object.values(currencyById)) if (overviews[o.name] === o) delete overviews[o.name];
  for (const [name, o] of Object.entries(next)) {
    // A unique with the same name as a currency line is unlikely; currency wins.
    overviews[name] = o;
  }
  for (const k of Object.keys(currencyById)) delete currencyById[k];
  Object.assign(currencyById, nextById);
  if (rates.exalted) Object.assign(coreRates, rates);
}

async function refreshUniques(lg: string) {
  const q = encodeURIComponent(lg);
  const uniques = await Promise.all(UNIQUE_CATEGORIES.map((c) =>
    safe(getJson<UniqueResponse>(`${BASE}/stash/current/item/overview?league=${q}&type=${c}`))));
  if (!uniques.some((d) => d?.lines?.length)) throw new Error('poe.ninja unique lists did not load');

  const next: Record<string, OverviewPrice> = {};
  const nextVariants: Record<string, OverviewPrice[]> = {};
  for (const data of uniques) {
    if (!data?.lines?.length) continue;
    const ex = data.core.rates['exalted'] ?? 0;
    const ch = data.core.rates['chaos'] ?? 0;
    for (const it of data.lines) {
      const o: OverviewPrice = {
        id: it.itemId, name: it.name, base: it.baseType, image: it.icon,
        category: it.category.replace('[', '').replace(']', ''),
        maxVolumeCurrency: 'divine',
        prices: { exalted: it.primaryValue * ex, chaos: it.primaryValue * ch, divine: it.primaryValue },
        change: it.sparkLine?.totalChange,
        listingCount: it.listingCount,
        corrupted: it.corrupted,
      };
      (nextVariants[`${it.name}|${it.baseType}`] ??= []).push(o);
      // Plain name lookups (Wealth, Gear icons) get the most-listed copy,
      // not a rare Runemastered/corrupted one that happened to come last.
      const prev = next[it.name];
      if (!prev || (o.listingCount ?? 0) > (prev.listingCount ?? 0)) next[it.name] = o;
    }
  }
  for (const vs of Object.values(uniqueVariants)) {
    for (const o of vs) if (overviews[o.name] === o) delete overviews[o.name];
  }
  // Currency lines keep their names; uniques fill in the rest.
  for (const [name, o] of Object.entries(next)) if (!overviews[name] || !currencyById[overviews[name].id]) overviews[name] = o;
  for (const k of Object.keys(uniqueVariants)) delete uniqueVariants[k];
  Object.assign(uniqueVariants, nextVariants);
}

function check(part: Part, refresh: (lg: string) => Promise<void>, what: string): Promise<void> {
  const lg = league();
  if (!lg) return Promise.resolve();
  if (lg === part.league && Date.now() - part.fetchedAt < STALE_MS) return Promise.resolve();
  // Stale but same league: refresh in the background and answer from what we
  // have, instead of making a price check wait for the download.
  const haveData = lg === part.league && part.fetchedAt > 0;
  // A load that has been going for 15s+ is stuck (poe.ninja answers in well
  // under a second): start a new one instead of waiting on it.
  if (part.inflight && Date.now() - (part.startedAt ?? 0) > 15_000) part.inflight = null;
  if (!part.inflight) part.startedAt = Date.now();
  const mine = (part.inflight ??= refresh(lg)
    .then(() => { part.fetchedAt = Date.now(); part.league = lg; })
    // A failed load is retried on the next check instead of waiting 2h.
    .catch((e) => error(`${what}: ${e}`))
    .finally(() => { if (part.inflight === mine) part.inflight = null; }));
  return haveData ? Promise.resolve() : mine;
}

/** poe.ninja currency-like prices (and the ex/chaos per divine rates) only. */
export function checkExchange(): Promise<void> {
  return check(exchangePart, refreshExchange, 'poe.ninja exchange');
}

/** poe.ninja unique prices only. */
export function checkUniques(): Promise<void> {
  return check(uniquePart, refreshUniques, 'poe.ninja uniques');
}

/** Refresh poe.ninja data if older than 2h or for another league. */
export async function checkOverviews(): Promise<void> {
  await Promise.all([checkExchange(), checkUniques()]);
}

export function overviewsAge(): number {
  const t = Math.min(exchangePart.fetchedAt || Infinity, uniquePart.fetchedAt || Infinity);
  return Number.isFinite(t) ? Date.now() - t : 0;
}
