// Maps tab state: every map instance in Client.txt, kept on disk, plus the
// start dates of this league and the last one (from poe.ninja) so runs can be
// counted per league. The first scan reads the whole log once; after that only
// what the game appended since.
import { invoke } from '@tauri-apps/api/core';
import { persistGet, persistSet } from '#lib/persist.js';
import { getJson } from '#lib/price/http.js';
import { league, loadLeague } from '#lib/price/league.js';
import { previousLeague } from '#lib/price/market.js';
import { addRuns, parseLogTs, type LeagueWindow, type MapRun, type OpenArea } from '#lib/maps/mapRuns.js';

// V2 added time per map; the old V1 data is dropped and the log re-read once.
const RUNS_KEY = 'POE2OVERLAY_MAP_RUNS_V2';
const STARTS_KEY = 'POE2OVERLAY_LEAGUE_STARTS_V1';
const NEEDLE = 'Generating level';

interface Saved {
  path: string;
  offset: number;
  runs: MapRun[];
  open: OpenArea | null;
  lastT: number | null;
}

export const maps = $state({
  loaded: false,
  scanning: false,
  error: '',
  path: '',
  runs: [] as MapRun[],
  /** The area the player is in (last area load), for the time of a map still going. */
  open: null as OpenArea | null,
  /** Time of the log's last line. */
  lastT: null as number | null,
  current: null as LeagueWindow | null,
  previous: null as LeagueWindow | null,
});

let offset = 0;
let loadPromise: Promise<void> | null = null;
let scanInFlight: Promise<void> | null = null;
let rescanQueued = false;

async function load(): Promise<void> {
  try {
    const s = JSON.parse((await persistGet(RUNS_KEY)) ?? 'null') as Saved | null;
    if (s && Array.isArray(s.runs)) {
      maps.path = s.path ?? '';
      maps.runs = s.runs;
      maps.open = s.open ?? null;
      maps.lastT = s.lastT ?? null;
      offset = s.offset ?? 0;
    }
  } catch { /* start fresh */ }
  maps.loaded = true;
}

export function loadMaps(): Promise<void> {
  loadPromise ??= load();
  return loadPromise;
}

/** Read what Client.txt gained since the last scan (the whole file the first
 *  time, or when the log file changed). Safe to call often. */
export async function scanMaps(path: string): Promise<void> {
  if (!path) return;
  if (scanInFlight) {
    rescanQueued = true;
    return scanInFlight;
  }
  scanInFlight = (async () => {
    await loadMaps();
    if (maps.path !== path) {
      maps.path = path;
      maps.runs = [];
      maps.open = null;
      maps.lastT = null;
      offset = 0;
    }
    maps.scanning = offset === 0;
    try {
      const r = await invoke<{ lines: string[]; next_offset: number; last_ts: string | null }>('grep_log', {
        path,
        fromByte: offset,
        needle: NEEDLE,
      });
      // The file was replaced and read from the top again.
      if (r.next_offset < offset) {
        maps.runs = [];
        maps.open = null;
      }
      const runs = $state.snapshot(maps.runs) as MapRun[];
      const res = addRuns(runs, r.lines, $state.snapshot(maps.open) as OpenArea | null);
      const moved = r.next_offset !== offset;
      offset = r.next_offset;
      maps.lastT = parseLogTs(r.last_ts) ?? maps.lastT;
      if (r.lines.length) {
        maps.runs = runs;
        maps.open = res.open;
      }
      if (moved) {
        await persistSet(
          RUNS_KEY,
          JSON.stringify({ path, offset, runs, open: res.open, lastT: maps.lastT } satisfies Saved),
        );
      }
      maps.error = '';
    } catch (e) {
      maps.error = String(e);
    } finally {
      maps.scanning = false;
    }
  })();
  try {
    await scanInFlight;
  } finally {
    scanInFlight = null;
  }
  if (rescanQueued) {
    rescanQueued = false;
    await scanMaps(path);
  }
}

// --- league dates ---------------------------------------------------------------

interface Details {
  pairs?: { history?: { timestamp: string }[] }[];
}

/** First day poe.ninja has Divine Orb prices for = the league's launch day. */
async function fetchStart(lg: string): Promise<number | null> {
  try {
    const d = await getJson<Details>(
      `https://poe.ninja/poe2/api/economy/exchange/current/details?league=${encodeURIComponent(lg)}&type=Currency&id=divine-orb`,
    );
    const ts = (d.pairs ?? []).flatMap((p) => (p.history ?? []).map((h) => Date.parse(h.timestamp)));
    const first = Math.min(...ts.filter(Number.isFinite));
    if (!Number.isFinite(first)) return null;
    // poe.ninja days are UTC dates; count from local midnight of that date.
    const u = new Date(first);
    return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate()).getTime();
  } catch {
    return null;
  }
}

async function leagueStart(lg: string, starts: Record<string, number>): Promise<number | null> {
  if (starts[lg]) return starts[lg];
  const s = await fetchStart(lg);
  if (s) starts[lg] = s;
  return s;
}

let windowsPromise: Promise<void> | null = null;

/** Work out this league's and last league's date ranges (cached on disk; a
 *  league's start never moves). */
export function loadLeagueWindows(): Promise<void> {
  windowsPromise ??= (async () => {
    if (!league()) await loadLeague();
    const cur = league();
    let starts: Record<string, number> = {};
    try {
      starts = JSON.parse((await persistGet(STARTS_KEY)) ?? '{}') ?? {};
    } catch { /* refetch */ }
    const before = JSON.stringify(starts);
    const prevName = await previousLeague();
    const [curStart, prevStart] = await Promise.all([
      cur && !/^standard$/i.test(cur) ? leagueStart(cur, starts) : Promise.resolve(null),
      prevName ? leagueStart(prevName, starts) : Promise.resolve(null),
    ]);
    if (JSON.stringify(starts) !== before) await persistSet(STARTS_KEY, JSON.stringify(starts));
    maps.current = curStart ? { name: cur, start: curStart, end: null } : null;
    maps.previous =
      prevName && prevStart && curStart && prevStart < curStart
        ? { name: prevName, start: prevStart, end: curStart }
        : null;
    // poe.ninja unreachable: try again next time.
    if (!curStart) windowsPromise = null;
  })().catch(() => {
    windowsPromise = null;
  });
  return windowsPromise;
}
