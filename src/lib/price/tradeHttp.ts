// Calls to GGG's trade API that ride out its server errors. Under load (league
// launches especially) the trade site answers some requests with HTTP 500
// "Internal error" or 502/503/504; those are on GGG's side and usually pass
// within seconds, so retry a couple of times before giving up, and when it
// still fails, say so plainly instead of dumping the raw response.
import { priceHttp, type HttpResponse } from './http.js';

/** Waits before each retry of a 5xx answer. */
const RETRY_DELAYS_MS = [1500, 4000];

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
): Promise<HttpResponse> {
  for (let attempt = 0; ; attempt++) {
    const r = await priceHttp(method, url, body);
    if (!isServerError(r.status)) return r;
    if (attempt >= RETRY_DELAYS_MS.length) throw new TradeServerError(r.status, what);
    await sleep(RETRY_DELAYS_MS[attempt]);
  }
}
