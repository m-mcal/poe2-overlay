// Calls to GGG's trade API that ride out its server errors. Under load (league
// launches especially) the trade site answers some requests with HTTP 500
// "Internal error" or 502/503/504; those are on GGG's side and usually pass
// within seconds, so retry a couple of times before giving up, and when it
// still fails, say so plainly instead of dumping the raw response.
import { priceHttp, type HttpOptions, type HttpResponse } from './http.js';

/** Waits before each retry of a 5xx answer. */
const RETRY_DELAYS_MS = [1500, 4000];
const INTERACTIVE_RETRY_DELAYS_MS = [800];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The trade site answered with a server error (5xx) even after retries. */
export class TradeServerError extends Error {
  constructor(public status: number, what: string) {
    super(`The trade site is having trouble right now (${what}: GGG returned HTTP ${status}${statusText(status)}). This is on GGG's side, not the overlay's.`);
  }
}

function statusText(status: number): string {
  if (status === 500) return ' Internal error';
  if (status === 502) return ' Bad gateway';
  if (status === 503) return ' Unavailable';
  if (status === 504) return ' Timed out';
  return '';
}

export const isServerError = (status: number) => status >= 500 && status <= 599;

/** priceHttp, retried on 5xx. Throws TradeServerError when it keeps failing. */
export async function tradeHttp(
  what: string,
  method: 'GET' | 'POST',
  url: string,
  body?: string,
  opts: HttpOptions = {},
): Promise<HttpResponse> {
  // A price check the player is waiting on retries a 5xx once, quickly;
  // background syncs can afford the longer waits.
  const delays = opts.interactive ? INTERACTIVE_RETRY_DELAYS_MS : RETRY_DELAYS_MS;
  for (let attempt = 0; ; attempt++) {
    let r: HttpResponse;
    try {
      r = await priceHttp(method, url, body, opts);
    } catch (e) {
      // Network error or a stuck connection that timed out: one quick retry.
      if (attempt >= delays.length) throw e;
      await sleep(delays[attempt]);
      continue;
    }
    if (!isServerError(r.status)) return r;
    if (attempt >= delays.length) throw new TradeServerError(r.status, what);
    await sleep(delays[attempt]);
  }
}
