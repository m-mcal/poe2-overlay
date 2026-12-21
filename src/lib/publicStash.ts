// Reads what an account has in its PUBLIC stash tabs from the official trade
// site (GGG's stash API is PoE1-only, so this is the one exact, automatic
// source for PoE2). A tab shows up once it's set to Public with a price note;
// a silly price such as "~price 9999 mirror" keeps it from ever selling.
import { tradeHttp } from '#lib/price/tradeHttp.js';
import { RateLimiter, updateTimes } from '#lib/price/rateLimiter.js';

export interface PublicItem {
  id: string;
  /** poe.ninja-style name: unique name for uniques, else the item's base/type line. */
  name: string;
  count: number;
  /** Asking price, or null when the listing has none. */
  price: { amount: number; currency: string } | null;
  /** True for rarity normal/magic/rare/unique gear rather than stackables. */
  gear: boolean;
  /** The trade site's item JSON, kept so the Selling tab can price the exact item. */
  item?: RawTradeItem;
  /** When the listing was (re)indexed, ISO time. */
  indexed?: string;
  /** Name of the stash tab the item sits in. */
  tab?: string;
}

/** The parts of a trade2 fetch item that we read. */
export interface RawTradeItem {
  name: string;
  typeLine: string;
  baseType?: string;
  stackSize?: number;
  frameType: number;
  ilvl?: number;
  icon?: string;
  identified?: boolean;
  corrupted?: boolean;
  properties?: { name: string; values: [string, number][] }[];
  implicitMods?: string[];
  explicitMods?: string[];
  fracturedMods?: string[];
  desecratedMods?: string[];
  runeMods?: string[];
  enchantMods?: string[];
}

interface SearchResult { id: string; result: string[]; total: number; error?: { message: string } }
interface FetchResult {
  result: ({
    id: string;
    listing: { price?: { amount: number; currency: string }; indexed?: string; stash?: { name?: string } };
    item: RawTradeItem;
  } | null)[];
}

const TRADE = 'https://www.pathofexile.com/api/trade2';
/** The trade search returns at most this many ids per query. */
const PAGE = 100;
/** Split searches used when one account has more than PAGE public listings. */
const CATEGORIES = [
  'currency', 'gem', 'jewel', 'map', 'accessory', 'armour', 'weapon', 'flask', 'card', 'sanctum', 'idol',
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class RateLimited extends Error {
  constructor(public waitMs: number) {
    super(`trade site rate limit, retry in ${Math.ceil(waitMs / 1000)}s`);
  }
}

async function search(league: string, account: string, category?: string): Promise<SearchResult> {
  const wait = RateLimiter();
  if (wait > 0) throw new RateLimited(wait);
  const filters: Record<string, unknown> = {
    trade_filters: { filters: { account: { input: account } } },
  };
  if (category) filters.type_filters = { filters: { category: { option: category } } };
  const body = JSON.stringify({
    query: { status: { option: 'any' }, stats: [{ type: 'and', filters: [] }], filters },
    sort: { indexed: 'desc' },
  });
  const r = await tradeHttp('stash search', 'POST', `${TRADE}/search/poe2/${encodeURIComponent(league)}`, body);
  if (r.rate_limit_ip_state) updateTimes(r.rate_limit_ip_state);
  if (r.status === 429) throw new RateLimited((Number(r.retry_after) || 60) * 1000);
  if (r.status !== 200) throw new Error(`trade search HTTP ${r.status}: ${r.body.slice(0, 200)}`);
  const res = JSON.parse(r.body) as SearchResult;
  if (res.error) throw new Error(res.error.message);
  return res;
}

async function fetchIds(ids: string[], queryId: string): Promise<PublicItem[]> {
  const out: PublicItem[] = [];
  for (let i = 0; i < ids.length; i += 10) {
    if (i) await sleep(700);
    const url = `${TRADE}/fetch/${ids.slice(i, i + 10).join(',')}?query=${queryId}&realm=poe2`;
    const r = await tradeHttp('stash fetch', 'GET', url);
    if (r.status === 429) throw new RateLimited((Number(r.retry_after) || 60) * 1000);
    if (r.status !== 200) throw new Error(`trade fetch HTTP ${r.status}`);
    for (const x of (JSON.parse(r.body) as FetchResult).result) {
      if (!x) continue;
      const it = x.item;
      // frameType: 0 normal, 1 magic, 2 rare, 3 unique, 5 currency, 4 gem, …
      const unique = it.frameType === 3;
      const gear = it.frameType <= 3;
      out.push({
        id: x.id,
        name: unique && it.name ? it.name : it.typeLine,
        count: it.stackSize ?? 1,
        price: x.listing.price ?? null,
        gear,
        item: it,
        indexed: x.listing.indexed,
        tab: x.listing.stash?.name || undefined,
      });
    }
  }
  return out;
}

/** Every item the account has listed in public stash tabs in `league`. */
export async function fetchPublicItems(league: string, account: string): Promise<PublicItem[]> {
  const first = await search(league, account);
  if (first.total <= PAGE) return fetchIds(first.result, first.id);

  // Over 100 listings: split by item category and merge.
  const seen = new Map<string, PublicItem>();
  for (const cat of CATEGORIES) {
    await sleep(2500);
    const res = await search(league, account, cat);
    for (const it of await fetchIds(res.result, res.id)) seen.set(it.id, it);
  }
  return [...seen.values()];
}

/** Sum stack sizes per item name, split by stash tab. Items without a tab
 *  name (shouldn't happen) go under "Other". */
export function countByTab(items: PublicItem[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const it of items) {
    const t = (out[it.tab || 'Other'] ??= {});
    t[it.name] = (t[it.name] ?? 0) + it.count;
  }
  return out;
}

/** Sum stack sizes per item name. */
export function countByName(items: PublicItem[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const it of items) out[it.name] = (out[it.name] ?? 0) + it.count;
  return out;
}
