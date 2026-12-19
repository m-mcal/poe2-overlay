// Map runs from Client.txt. The game logs
//   2026/12/19 21:04:11 123 abc [DEBUG Client 42] Generating level 79 area "MapCrypt" with seed 2981723
// every time it loads an area. A new seed means a new instance, so one map run
// = one (area id, seed) pair; walking back in through a portal reloads the same
// instance with the same seed and is not counted twice.

export interface MapRun {
  /** Epoch ms, from the log's local timestamp. */
  t: number;
  area: string;
  level: number;
  seed: string;
}

const LINE_RE =
  /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2}).*Generating level (\d+) area "([^"]+)" with seed (\d+)/;

/** Endgame map area ids start with "Map"; these "Map…" ids are not maps you run. */
const NOT_MAP_PREFIXES = [
  'mapsidearea', // Vaal side areas inside a map
  'mapatlasencounter',
  'mapuberboss', // pinnacle boss arenas
  'mapleagueportal',
];

export function isMapArea(id: string): boolean {
  const s = id.toLowerCase();
  if (!s.startsWith('map')) return false;
  if (s.includes('town')) return false;
  return !NOT_MAP_PREFIXES.some((p) => s.startsWith(p));
}

/** "MapHiddenGrotto" → "Hidden Grotto", "MapHideoutFelled_Claimable" → "Hideout Felled". */
export function mapName(id: string): string {
  const core = id
    .replace(/^Map/i, '')
    .replace(/_?(Claimable|NoBoss|Uber)$/i, '')
    .replace(/_/g, ' ');
  return core.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Za-z])(\d)/g, '$1 $2').trim() || id;
}

export function parseRunLine(line: string): MapRun | null {
  const m = line.match(LINE_RE);
  if (!m || !isMapArea(m[8])) return null;
  const t = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`).getTime();
  if (!Number.isFinite(t)) return null;
  return { t, area: m[8], level: parseInt(m[7], 10), seed: m[9] };
}

export const runKey = (r: Pick<MapRun, 'area' | 'seed'>) => `${r.area}|${r.seed}`;

/** Add the new map runs found in `lines` to `runs` (oldest first), skipping instances already counted. */
export function addRuns(runs: MapRun[], lines: string[]): number {
  const seen = new Set(runs.map(runKey));
  let added = 0;
  for (const line of lines) {
    const r = parseRunLine(line);
    if (!r || seen.has(runKey(r))) continue;
    seen.add(runKey(r));
    runs.push(r);
    added++;
  }
  return added;
}

/** Local calendar day key, e.g. "2026-12-19". */
export function dayKey(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface LeagueWindow {
  name: string;
  start: number;
  /** Exclusive; null = still running. */
  end: number | null;
}

export const inWindow = (r: MapRun, w: LeagueWindow) => r.t >= w.start && (w.end === null || r.t < w.end);

export interface MapStats {
  total: number;
  /** One entry per day from the window's start to today (or its end), oldest first. */
  days: { day: string; count: number }[];
  /** Most-run maps, most first. */
  top: { area: string; count: number }[];
}

export function windowStats(runs: MapRun[], w: LeagueWindow, now = Date.now()): MapStats {
  const mine = runs.filter((r) => inWindow(r, w));
  const perDay = new Map<string, number>();
  const perArea = new Map<string, number>();
  for (const r of mine) {
    perDay.set(dayKey(r.t), (perDay.get(dayKey(r.t)) ?? 0) + 1);
    perArea.set(r.area, (perArea.get(r.area) ?? 0) + 1);
  }
  const days: MapStats['days'] = [];
  const last = Math.min(now, w.end ?? now);
  const d = new Date(w.start);
  d.setHours(12, 0, 0, 0);
  for (let i = 0; i < 400 && d.getTime() <= last + 12 * 3600 * 1000; i++) {
    const k = dayKey(d.getTime());
    if (!days.length || days[days.length - 1].day !== k) days.push({ day: k, count: perDay.get(k) ?? 0 });
    d.setDate(d.getDate() + 1);
  }
  const top = [...perArea.entries()].map(([area, count]) => ({ area, count })).sort((a, b) => b.count - a.count);
  return { total: mine.length, days, top };
}
