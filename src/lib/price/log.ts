// Console shim for the plugin-log calls in the Qutm-derived price code.
const DEBUG = false;
export const info = (msg: string) => DEBUG && console.info(`[price] ${msg}`);
export const debug = (msg: string) => DEBUG && console.debug(`[price] ${msg}`);
export const warn = (msg: string) => console.warn(`[price] ${msg}`);
export const error = (msg: string) => console.error(`[price] ${msg}`);
