import { persistGet, persistSet } from '#lib/persist.js';
import { getJson } from './http.js';

const LEAGUE_KEY = 'POE2OVERLAY_PRICE_LEAGUE_V1';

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

/** Saved league, else the first league the trade site lists (the current
 *  challenge league comes first). */
export async function loadLeague(): Promise<string> {
  const saved = await persistGet(LEAGUE_KEY);
  if (saved) {
    current = saved;
    return current;
  }
  try {
    const leagues = await fetchLeagues();
    current = leagues[0]?.id ?? 'Standard';
  } catch {
    current = 'Standard';
  }
  return current;
}

export async function setLeague(id: string): Promise<void> {
  current = id;
  await persistSet(LEAGUE_KEY, id);
}
