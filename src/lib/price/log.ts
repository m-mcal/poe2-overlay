// Console shim for the plugin-log calls in the Qutm-derived price code.
const DEBUG = false;
export const info = (msg: string) => DEBUG && console.info(`[price] ${msg}`);
export const debug = (msg: string) => DEBUG && console.debug(`[price] ${msg}`);
export const warn = (msg: string) => console.warn(`[price] ${msg}`);
export const error = (msg: string) => console.error(`[price] ${msg}`);

import { invoke } from '@tauri-apps/api/core';

/** One line in price-check.log (next to settings.json) on the player's PC. */
export function plog(msg: string): void {
  void invoke('price_log', { line: msg }).catch(() => {});
}
