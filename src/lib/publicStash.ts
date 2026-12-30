// Reads what an account has in its PUBLIC stash tabs from the official trade
// site (GGG's stash API is PoE1-only, so this is the one exact, automatic
// source for PoE2). A tab shows up once it's set to Public with a price note;
// a silly price such as "~price 9999 mirror" keeps it from ever selling.
import { tradeHttp } from '#lib/price/tradeHttp.js';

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
/** Pause between searches (signed in, the site allows 3 per 5 seconds). */
const SEARCH_GAP_MS = 2500;
/** Split searches used when an account has more public listings than two searches return. */
const CATEGORIES = [
  'currency', 'gem', 'jewel', 'map', 'accessory', 'armour', 'weapon', 'flask', 'card', 'sanctum', 'idol',
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class RateLimited extends Error {
  constructor(public waitMs: number) {
    super(`trade site rate limit, retry in ${Math.ceil(waitMs / 1000)}s`);
  }
}

/** The trade site won't search by account for signed-out visitors (since 30 Dec
 *  2026 the account filter alone is "too complex" for them). */
export class SignInNeeded extends Error {
  constructor() {
    super('The trade site now only looks up your listings when you are signed in.');
  }
}

async function search(league: string, account: string, order: 'desc' | 'asc', category?: string): Promise<SearchResult> {
  const filters: Record<string, unknown> = {
    trade_filters: { filters: { account: { input: account } } },
  };
  if (category) filters.type_filters = { filters: { category: { option: category } } };
  const body = JSON.stringify({
    query: { status: { option: 'any' }, stats: [{ type: 'and', filters: [] }], filters },
    sort: { indexed: order },
  });
  const url = `${TRADE}/search/poe2/${encodeURIComponent(league)}`;
  const r = await tradeHttp('stash search', 'POST', url, body, { signedIn: true });
  if (r.status === 429) throw new RateLimited((Number(r.retry_after) || 60) * 1000);
  if (r.status === 401 || (r.status === 400 && /logging in/i.test(r.body))) throw new SignInNeeded();
  if (r.status !== 200) throw new Error(`trade search HTTP ${r.status}: ${r.body.slice(0, 200)}`);
  const res = JSON.parse(r.body) as SearchResult;
  if (res.error) throw new Error(res.error.message);
  return res;
}

/** Listing id -> the search it came from (needed to fetch it). */
type Found = Map<string, string>;

/** One search returns only the first 50 or so ids, so when there are more,
 *  also read the list from the other end. Returns the total the site reports. */
async function searchBothEnds(found: Found, league: string, account: string, category?: string): Promise<number> {
  const add = (res: SearchResult) => {
    for (const id of res.result) if (!found.has(id)) found.set(id, res.id);
  };
  const newest = await search(league, account, 'desc', category);
  add(newest);
  if (newest.total > newest.result.length) {
    await sleep(SEARCH_GAP_MS);
    add(await search(league, account, 'asc', category));
  }
  return newest.total;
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
  const found: Found = new Map();
  const total = await searchBothEnds(found, league, account);
  // Still not all of them: go through the item categories as well.
  if (found.size < total) {
    for (const cat of CATEGORIES) {
      await sleep(SEARCH_GAP_MS);
      await searchBothEnds(found, league, account, cat);
      if (found.size >= total) break;
    }
  }

  const bySearch = new Map<string, string[]>();
  for (const [id, queryId] of found) bySearch.set(queryId, [...(bySearch.get(queryId) ?? []), id]);
  const out: PublicItem[] = [];
  for (const [queryId, ids] of bySearch) {
    if (out.length) await sleep(700);
    out.push(...(await fetchIds(ids, queryId)));
  }
  return out;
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
