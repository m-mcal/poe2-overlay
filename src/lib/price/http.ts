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
}

/**
 * GET/POST through the Rust backend (trade API, poe.ninja, poe2scout only).
 * Trade calls wait there for the shared rate limit; when the wait would be
 * long the answer is a 429 with retry_after, without a request being spent.
 */
export function priceHttp(method: 'GET' | 'POST', url: string, body?: string, opts: HttpOptions = {}): Promise<HttpResponse> {
  return invoke<HttpResponse>('price_http', { method, url, body: body ?? null, interactive: !!opts.interactive });
}

export async function getJson<T>(url: string): Promise<T> {
  const r = await priceHttp('GET', url);
  if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status} for ${url}`);
  return JSON.parse(r.body) as T;
}
