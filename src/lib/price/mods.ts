// Ported from Qutm (github.com/Vyary/qutm, Apache-2.0). See LICENSES/qutm-Apache-2.0.txt.
// Trade stat ids, keyed by stat category then by stat text.
import { persistGet, persistSet } from '#lib/persist.js';
import { getJson } from './http.js';
import { error } from './log.js';

interface StatEntry { id: string; text: string; type: string }
interface StatCategory { id: string; label: string; entries: StatEntry[] }

export type Mods = Record<string, Record<string, string>>;

/** Live table read by findModId; mutated in place on refresh. */
export const mods: Mods = {};

const MODS_KEY = 'POE2OVERLAY_PRICE_MODS_V1';
const MODS_TS_KEY = 'POE2OVERLAY_PRICE_MODS_TS_V1';
const DAY = 24 * 60 * 60 * 1000;

function replace(next: Mods) {
  for (const k of Object.keys(mods)) delete mods[k];
  Object.assign(mods, next);
}

async function refresh() {
  try {
    const data = await getJson<{ result: StatCategory[] }>('https://www.pathofexile.com/api/trade2/data/stats');
    const next: Mods = {};
    for (const c of data.result) next[c.id] = Object.fromEntries(c.entries.map((e) => [e.text, e.id]));
    replace(next);
    await persistSet(MODS_KEY, JSON.stringify(next));
    await persistSet(MODS_TS_KEY, String(Date.now()));
  } catch (e) {
    error(`fetching mods: ${e}`);
  }
}

let loaded: Promise<void> | null = null;

/** Load cached stat ids, refreshing once a day. */
export function loadMods(): Promise<void> {
  loaded ??= (async () => {
    const [raw, ts] = await Promise.all([persistGet(MODS_KEY), persistGet(MODS_TS_KEY)]);
    if (raw) {
      try { replace(JSON.parse(raw)); } catch { /* refetch below */ }
    }
    if (!raw || !ts || Date.now() - Number(ts) > DAY) await refresh();
  })();
  return loaded;
}
