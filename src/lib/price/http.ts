import { invoke } from '@tauri-apps/api/core';

export interface HttpResponse {
  status: number;
  retry_after: string | null;
  rate_limit_ip_state: string | null;
  body: string;
}

/** GET/POST through the Rust backend (trade API + poe.ninja only). */
export function priceHttp(method: 'GET' | 'POST', url: string, body?: string): Promise<HttpResponse> {
  return invoke<HttpResponse>('price_http', { method, url, body: body ?? null });
}

export async function getJson<T>(url: string): Promise<T> {
  const r = await priceHttp('GET', url);
  if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status} for ${url}`);
  return JSON.parse(r.body) as T;
}
