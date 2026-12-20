// Ported from Qutm (github.com/Vyary/qutm, Apache-2.0). See LICENSES/qutm-Apache-2.0.txt.
import { tradeHttp } from './tradeHttp.js';
import { debug } from './log.js';
import { league } from './league.js';
import { RateLimiter, updateTimes } from './rateLimiter.js';
import { toDivines, type Listing } from './pricing.js';

interface SearchResult { id: string; result: string[]; total: number; inexact?: boolean }
interface FetchedListing {
  listing: {
    indexed: string;
    price?: { amount: number; currency: string };
    fee?: number;
    account?: { name?: string; online?: { status?: string } | null };
  };
  item?: { ilvl?: number; corrupted?: boolean };
}
interface SearchResponse {
  result: (FetchedListing | null)[];
}

/** Listings to show: EE2 fetches 20 up front (two calls of 10). */
const FETCH_FIRST = 20;

export interface PriceCheckResult {
  prices: Listing[];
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

  // poe.ninja rates (for "≈ x div" and the suggested price) are not waited
  // on here, so a slow poe.ninja download never holds up the listings. The
  // widget fills them in with withDivines() once poe.ninja has loaded.
  const prices: Listing[] = [];
  const ids = sq.result.slice(0, FETCH_FIRST);
  for (let i = 0; i < ids.length; i += 10) {
    const fetched = await tradeHttp(
      'trade fetch',
      'GET',
      `https://www.pathofexile.com/api/trade2/fetch/${ids.slice(i, i + 10).join(',')}?query=${sq.id}`,
    );
    if (fetched.status !== 200) {
      // The first page is enough to price; don't throw away what we have.
      if (prices.length) break;
      throw new Error(`trade fetch HTTP ${fetched.status}`);
    }
    const sr: SearchResponse = JSON.parse(fetched.body);
    for (const r of sr.result ?? []) {
      if (!r?.listing?.price) continue;
      const { amount, currency } = r.listing.price;
      const status = r.listing.account?.online;
      prices.push({
        amount,
        currency,
        listed: since(r.listing.indexed),
        account: r.listing.account?.name,
        instant: r.listing.fee != null,
        online: status ? (status.status === 'afk' ? 'afk' : 'online') : 'offline',
        divines: toDivines(amount, currency),
        ilvl: r.item?.ilvl,
        corrupted: r.item?.corrupted,
      });
    }
  }
  return { prices, timeout: 0, searchId: sq.id, total: sq.total };
}

/** Recompute each listing's divine value with the current poe.ninja rates. */
export function withDivines(prices: Listing[]): Listing[] {
  return prices.map((p) => ({ ...p, divines: toDivines(p.amount, p.currency) }));
}
