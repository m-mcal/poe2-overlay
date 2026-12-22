import { persistGet, persistSet } from '#lib/persist.js';
import { getJson } from './http.js';
import { error } from './log.js';

const LEAGUE_KEY = 'POE2OVERLAY_PRICE_LEAGUE_V1';
/** The league the trade site last gave us, for when it won't answer. */
const LAST_KEY = 'POE2OVERLAY_LAST_LEAGUE_V1';

let current = '';

export function league(): string {
  return current;
}

export interface LeagueInfo {
  id: string;
  text: string;
  realm: string;
}

/** Leagues the PoE2 trade site knows about (pc realm). */
export async function fetchLeagues(): Promise<LeagueInfo[]> {
  const data = await getJson<{ result: LeagueInfo[] }>('https://www.pathofexile.com/api/trade2/data/leagues');
  return data.result.filter((l) => l.realm === 'poe2');
}

/** poe.ninja's current trade leagues, challenge league first (no Standard,
 *  hardcore or SSF). Used when the trade site won't give its own list. */
async function ninjaLeagues(): Promise<string[]> {
  const s = await getJson<{ economyLeagues?: { name: string; hardcore?: boolean }[] }>(
    'https://poe.ninja/poe2/api/data/index-state',
  );
  return (s.economyLeagues ?? [])
    .filter((l) => !l.hardcore && !/ssf|standard|hardcore|early access/i.test(l.name))
    .map((l) => l.name);
}

/** The current league, or '' when neither site answers and none is remembered. */
async function detectLeague(): Promise<string> {
  try {
    const id = (await fetchLeagues())[0]?.id;
    if (id) {
      await persistSet(LAST_KEY, id);
      return id;
    }
  } catch (e) {
    error(`league list: ${e}`);
  }
  // The trade site refuses this when it's rate limiting us. Never guess
  // Standard: that points every tab at the wrong league until a restart.
  const last = (await persistGet(LAST_KEY)) ?? '';
  try {
    const current = await ninjaLeagues();
    // The remembered league may have ended since; then take the new one.
    if (current.length) return current.includes(last) ? last : current[0];
  } catch (e) {
    error(`poe.ninja league list: ${e}`);
  }
  return last;
}

let loading: Promise<string> | null = null;

/** League picked by hand, else the first league the trade site lists (the
 *  current challenge league comes first), else poe.ninja's current league or
 *  the last one that worked. Keeps trying until one is known. */
export function loadLeague(): Promise<string> {
  loading ??= (async () => {
    for (let wait = 5_000; ; wait = Math.min(wait * 2, 60_000)) {
      const found = (await persistGet(LEAGUE_KEY)) || current || (await detectLeague());
      if (found) {
        current = found;
        return current;
      }
      await new Promise((r) => setTimeout(r, wait));
    }
  })().finally(() => { loading = null; });
  return loading;
}

export async function setLeague(id: string): Promise<void> {
  current = id;
  await persistSet(LEAGUE_KEY, id);
}
