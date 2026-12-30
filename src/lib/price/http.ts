import { invoke } from '@tauri-apps/api/core';

export interface HttpResponse {
  status: number;
  retry_after: string | null;
  rate_limit_ip_state: string | null;
  body: string;
}

export interface HttpOptions {
  /**
   * The player is waiting on this (Alt+D price check). Trade calls from every
   * window share one rate limiter in Rust; background work (Wealth, Selling,
   * Gear scans) leaves part of each window free so these go out at once.
   */
  interactive?: boolean;
  /** Send it with your trade site sign-in, if there is one (see trade_login.rs). */
  signedIn?: boolean;
}

/**
 * GET/POST through the Rust backend (trade API, poe.ninja, poe2scout only).
 * Trade calls wait there for the shared rate limit; when the wait would be
 * long the answer is a 429 with retry_after, without a request being spent.
 */
export function priceHttp(method: 'GET' | 'POST', url: string, body?: string, opts: HttpOptions = {}): Promise<HttpResponse> {
  const call = invoke<HttpResponse>('price_http', { method, url, body: body ?? null, interactive: !!opts.interactive, signedIn: !!opts.signedIn });
  // Never wait forever: a call whose answer got lost (seen with the hidden
  // price-check window) used to leave "Loading poe.ninja prices…" up for good.
  // Rust gives up on the request itself after 20s, plus up to 30s queued for
  // the trade rate limit, so 60s only catches answers that never arrive.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer after 60s for ${url.split('?')[0]}`)), 60_000);
  });
  return Promise.race([call, timeout]).finally(() => clearTimeout(timer));
}

export async function getJson<T>(url: string): Promise<T> {
  const r = await priceHttp('GET', url);
  if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status} for ${url}`);
  return JSON.parse(r.body) as T;
}
