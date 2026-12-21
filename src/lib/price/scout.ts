// poe2scout.com prices, shown beside poe.ninja's in the price check so the
// two can be compared. One request (/Items) returns every currency-like item
// and unique for the league, priced in exalted orbs.
import { getJson } from './http.js';
import { error } from './log.js';
import { league } from './league.js';
import { autoCurrency, type Money } from './pricing.js';
import type { Item } from './types.js';

interface ScoutItem {
  ItemId: number;
  CategoryApiId: string;
  /** "Divine Orb", or "Headhunter Heavy Belt" for uniques */
  Text: string;
  /** unique name, null for currency */
  Name: string | null;
  /** unique base type, null for currency */
  Type: string | null;
  ApiId: string | null;
  /** in exalted orbs */
  CurrentPrice: number | null;
}

export interface ScoutEstimate {
  price: Money;
  /** whole stack, for stackable items */
  stack?: Money;
  /** poe2scout listed this unique on another base */
  variant?: string;
}

const STALE_MS = 2 * 60 * 60 * 1000;

/** Exalted price by item name (currency-like items). */
const byText = new Map<string, number>();
/** Exalted price by "unique name|base". */
const uniques = new Map<string, number>();
/** Unique name -> [base, exalted price][] (for a base poe2scout doesn't list). */
const uniqueByName = new Map<string, [string, number][]>();
/** Exalted per divine, from poe2scout's own Divine Orb price. */
let divineEx = 0;
let fetchedAt = 0;
let fetchedLeague = '';
let inflight: Promise<void> | null = null;

async function refresh(lg: string) {
  const url = `https://api.poe2scout.com/poe2/Leagues/${encodeURIComponent(lg)}/Items`;
  const items = await getJson<ScoutItem[]>(url);
  byText.clear();
  uniques.clear();
  uniqueByName.clear();
  for (const it of items) {
    const ex = it.CurrentPrice;
    if (!ex || ex <= 0) continue;
    if (it.Name && it.Type) {
      uniques.set(`${it.Name}|${it.Type}`, ex);
      const list = uniqueByName.get(it.Name) ?? [];
      list.push([it.Type, ex]);
      uniqueByName.set(it.Name, list);
    } else {
      byText.set(it.Text, ex);
    }
  }
  divineEx = byText.get('Divine Orb') ?? 0;
  fetchedAt = Date.now();
  fetchedLeague = lg;
}

/** Refresh poe2scout data if older than 2h or for another league. Never throws. */
export async function checkScout(): Promise<void> {
  const lg = league();
  if (!lg) return;
  if (lg === fetchedLeague && Date.now() - fetchedAt < STALE_MS) return;
  inflight ??= refresh(lg).catch((e) => error(`poe2scout: ${e}`)).finally(() => { inflight = null; });
  await inflight;
}

/** Show an exalted amount the same way as poe.ninja's (ex under ~1 div, else div), using poe2scout's own rate. */
function money(ex: number): Money {
  return divineEx ? autoCurrency(ex / divineEx, divineEx) : { amount: ex, currency: 'exalted' };
}

/** poe2scout's price for this item, or null if it doesn't list it. */
export function scoutEstimate(item: Item): ScoutEstimate | null {
  const name = item.name?.value;
  if (!name) return null;
  if (item.TypeFilters.filters.rarity?.value === 'Unique') {
    const base = item.type?.value ?? '';
    const exact = uniques.get(`${name}|${base}`);
    if (exact) return { price: money(exact) };
    const other = uniqueByName.get(name)?.[0];
    return other ? { price: money(other[1]), variant: other[0] } : null;
  }
  const ex = byText.get(name);
  if (!ex) return null;
  const qty = item.quantity ?? 1;
  return { price: money(ex), stack: qty > 1 ? money(ex * qty) : undefined };
}
