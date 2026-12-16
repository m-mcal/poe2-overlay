// Ported from Qutm (github.com/Vyary/qutm, Apache-2.0). See LICENSES/qutm-Apache-2.0.txt.
import { tradeHttp } from './tradeHttp.js';
import { debug } from './log.js';
import { league } from './league.js';
import { RateLimiter, updateTimes } from './rateLimiter.js';
import type { Item, Prices } from './types.js';
import { checkOverviews, overviews, overviewsAge } from './overviews.js';

interface SearchResult { id: string; result: string[]; total: number }
interface SearchResponse {
  result: { listing: { indexed: string; price?: { amount: number; currency: string } } }[];
}

export interface PriceCheckResult {
  prices: Prices[];
  /** ms to wait before retrying (rate limited) */
  timeout: number;
  /** trade search id, for "open on trade site" */
  searchId?: string;
  total?: number;
}

export function timeAgo(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

const since = (ts: string) => {
  const t = Date.parse(ts);
  return Number.isNaN(t) ? '' : timeAgo(Date.now() - t);
};

/** poe.ninja price for currency/uniques, if known. */
export async function overviewPrice(item: Item): Promise<Prices[]> {
  await checkOverviews();
  const name = item.name?.value;
  if (!name) return [];
  const o = overviews[name];
  if (!o) return [];
  const cur = o.maxVolumeCurrency === 'exalted' ? 'exalted' : o.maxVolumeCurrency === 'chaos' ? 'chaos' : 'divine';
  return [{ amount: o.prices[cur], currency: cur, listed: `poe.ninja, ${timeAgo(overviewsAge())}` }];
}

export function tradeUrl(searchId: string): string {
  return `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league())}/${searchId}`;
}

/** Search the official trade site and fetch the 10 cheapest listings. */
export async function priceCheck(query: string): Promise<PriceCheckResult> {
  const wait = RateLimiter();
  if (wait) return { prices: [], timeout: wait };

  const search = await tradeHttp(
    'trade search',
    'POST',
    `https://www.pathofexile.com/api/trade2/search/poe2/${encodeURIComponent(league())}`,
    query,
  );
  const retryAfter = Number(search.retry_after);
  if (Number.isFinite(retryAfter) && retryAfter > 0) return { prices: [], timeout: retryAfter * 1000 };
  debug(`rate limit state: ${search.rate_limit_ip_state}`);
  updateTimes(search.rate_limit_ip_state ?? '0:10:0,0:60:0,0:300:0,0:21600:0');
  if (search.status !== 200) throw new Error(`trade search HTTP ${search.status}: ${search.body.slice(0, 200)}`);

  const sq: SearchResult = JSON.parse(search.body);
  if (!sq.result?.length) return { prices: [], timeout: 0, searchId: sq.id, total: 0 };

  const fetched = await tradeHttp(
    'trade fetch',
    'GET',
    `https://www.pathofexile.com/api/trade2/fetch/${sq.result.slice(0, 10).join(',')}?query=${sq.id}`,
  );
  if (fetched.status !== 200) throw new Error(`trade fetch HTTP ${fetched.status}`);
  const sr: SearchResponse = JSON.parse(fetched.body);
  const prices = (sr.result ?? [])
    .filter((r) => r?.listing?.price)
    .map((r) => ({ amount: r.listing.price!.amount, currency: r.listing.price!.currency, listed: since(r.listing.indexed) }));
  return { prices, timeout: 0, searchId: sq.id, total: sq.total };
}
