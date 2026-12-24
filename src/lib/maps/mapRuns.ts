// Map runs from Client.txt. The game logs
//   2026/12/19 21:04:11 123 abc [DEBUG Client 42] Generating level 79 area "MapCrypt" with seed 2981723
// every time it loads an area. A new seed means a new instance, so one map run
// = one (area id, seed) pair; walking back in through a portal reloads the same
// instance with the same seed and is not counted twice.
//
// Time in a map = from each load of that instance until the next area load
// (or until the game was closed), so time spent in your hideout between
// portals isn't counted.

export interface MapRun {
  /** Epoch ms, from the log's local timestamp. */
  t: number;
  area: string;
  level: number;
  seed: string;
  /** Time spent inside this instance so far, in ms. */
  ms: number;
}

/** Where the player is right now (the last area load), so the time can be
 *  added when they leave. */
export interface OpenArea {
  key: string;
  t: number;
}

/** One stay longer than this is treated as AFK / game left open: only this much counts. */
export const STAY_CAP_MS = 60 * 60 * 1000;

const LINE_RE =
  /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2}).*Generating level (\d+) area "([^"]+)" with seed (\d+)/;

/** Endgame map area ids start with "Map"; these "Map…" ids are not maps you run. */
const NOT_MAP_PREFIXES = [
  'mapsidearea', // Vaal side areas inside a map
  'mapatlasencounter',
  'mapuberboss', // pinnacle boss arenas
  'mapleagueportal',
];

/** Atlas quest and NPC locations with a "Map…" id (Hilda's Campsite, the
 *  merchant campsites, the Gateways): story stops, not waystone runs, so they
 *  would skew counts and timings. */
const QUEST_AREA_PARTS = ['hilda', 'uniquemerchant', 'uniquereactor'];

export function isQuestArea(id: string): boolean {
  const s = id.toLowerCase();
  return QUEST_AREA_PARTS.some((p) => s.includes(p));
}

export function isMapArea(id: string): boolean {
  const s = id.toLowerCase();
  if (isQuestArea(s)) return false;
  if (!s.startsWith('map')) return false;
  if (s.includes('town')) return false;
  return !NOT_MAP_PREFIXES.some((p) => s.startsWith(p));
}

/** Waystone tier from the map's area level: tier N opens at level 64 + N
 *  (T1 = 65, T15 = 79, T16 = 80). Levels past 80 (e.g. an Irradiated
 *  tablet's +1 on a T16) still read as T16; unique and boss maps with a fixed
 *  level get the tier that level matches. */
export function waystoneTier(level: number): number {
  return Math.max(1, Math.min(16, level - 64));
}

/** Runs either side looked at to tell a +1 area level from a higher tier. */
const TIER_WINDOW = 15;

/** Waystone tier of each run (by runKey). Irradiated and map-boss (Overseer)
 *  nodes add +1 area level, so a T15 waystone can open a level 80 map, the
 *  same level as a plain T16. The log only has the level, so look at the
 *  runs around it: a level-L run counts as the lower tier (L - 65) when runs
 *  nearby were at L - 1 (that tier without the bonus) and none at L + 1 (the
 *  higher tier with the bonus). */
export function inferTiers(runs: MapRun[]): Map<string, number> {
  const out = new Map<string, number>();
  runs.forEach((r, i) => {
    const near = runs.slice(Math.max(0, i - TIER_WINDOW), i + TIER_WINDOW + 1);
    const lower = near.some((n) => n.level === r.level - 1) && !near.some((n) => n.level === r.level + 1);
    const tier = lower && r.level > 65 ? waystoneTier(r.level - 1) : waystoneTier(r.level);
    out.set(runKey(r), tier);
  });
  return out;
}

/** "MapHiddenGrotto" → "Hidden Grotto", "MapHideoutFelled_Claimable" → "Hideout Felled". */
export function mapName(id: string): string {
  const core = id
    .replace(/^Map/i, '')
    .replace(/_?(Claimable|NoBoss|Uber)$/i, '')
    .replace(/_/g, ' ');
  return core.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Za-z])(\d)/g, '$1 $2').trim() || id;
}

const SESSION_END_RE = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2}) \[SESSION END\]/;

function localTime(m: RegExpMatchArray): number {
  return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`).getTime();
}

/** A log timestamp "2026/12/19 21:04:11" as epoch ms. */
export function parseLogTs(ts: string | null | undefined): number | null {
  const m = ts?.match(/^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const t = localTime(m);
  return Number.isFinite(t) ? t : null;
}

type LogEvent = { kind: 'area'; t: number; area: string; level: number; seed: string } | { kind: 'end'; t: number };

function parseEvent(line: string): LogEvent | null {
  const m = line.match(LINE_RE);
  if (m) {
    const t = localTime(m);
    return Number.isFinite(t) ? { kind: 'area', t, area: m[8], level: parseInt(m[7], 10), seed: m[9] } : null;
  }
  const e = line.match(SESSION_END_RE);
  if (e) {
    const t = localTime(e);
    return Number.isFinite(t) ? { kind: 'end', t } : null;
  }
  return null;
}

export function parseRunLine(line: string): MapRun | null {
  const e = parseEvent(line);
  if (!e || e.kind !== 'area' || !isMapArea(e.area)) return null;
  return { t: e.t, area: e.area, level: e.level, seed: e.seed, ms: 0 };
}

export const runKey = (r: Pick<MapRun, 'area' | 'seed'>) => `${r.area}|${r.seed}`;

const stay = (from: number, to: number) => Math.min(Math.max(0, to - from), STAY_CAP_MS);

/** Add the new map runs and map time found in `lines` to `runs` (oldest
 *  first). `open` is the area the player was in at the end of the previous
 *  batch; returns the area they're in at the end of this one. */
export function addRuns(runs: MapRun[], lines: string[], open: OpenArea | null = null): { added: number; open: OpenArea | null } {
  const byKey = new Map(runs.map((r) => [runKey(r), r]));
  let added = 0;
  const close = (t: number) => {
    const r = open && byKey.get(open.key);
    if (r && open) r.ms = (r.ms ?? 0) + stay(open.t, t);
  };
  for (const line of lines) {
    const e = parseEvent(line);
    if (!e) continue;
    close(e.t);
    if (e.kind === 'end') {
      open = null;
      continue;
    }
    const key = runKey(e);
    open = { key, t: e.t };
    if (!isMapArea(e.area) || byKey.has(key)) continue;
    const r: MapRun = { t: e.t, area: e.area, level: e.level, seed: e.seed, ms: 0 };
    byKey.set(key, r);
    runs.push(r);
    added++;
  }
  return { added, open };
}

/** A run's time including the stay still going on (up to the log's last line). */
export function runMs(r: MapRun, open: OpenArea | null, lastT: number | null): number {
  const live = open && lastT && open.key === runKey(r) ? stay(open.t, lastT) : 0;
  return (r.ms ?? 0) + live;
}

/** "12m 30s", "1h 05m". */
export function fmtDur(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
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
  /** Time in maps, ms. */
  ms: number;
  /** One entry per day from the window's start to today (or its end), oldest first. */
  days: { day: string; count: number; ms: number }[];
  /** Per map: runs and time, most runs first. */
  top: { area: string; count: number; ms: number }[];
}

export function windowStats(runs: MapRun[], w: LeagueWindow, now = Date.now(), msOf: (r: MapRun) => number = (r) => r.ms ?? 0): MapStats {
  const mine = runs.filter((r) => inWindow(r, w));
  const perDay = new Map<string, { count: number; ms: number }>();
  const perArea = new Map<string, { count: number; ms: number }>();
  let ms = 0;
  for (const r of mine) {
    const t = msOf(r);
    ms += t;
    for (const [m, k] of [[perDay, dayKey(r.t)], [perArea, r.area]] as const) {
      const v = m.get(k) ?? { count: 0, ms: 0 };
      v.count++;
      v.ms += t;
      m.set(k, v);
    }
  }
  const days: MapStats['days'] = [];
  const last = Math.min(now, w.end ?? now);
  const d = new Date(w.start);
  d.setHours(12, 0, 0, 0);
  for (let i = 0; i < 400 && d.getTime() <= last + 12 * 3600 * 1000; i++) {
    const k = dayKey(d.getTime());
    if (!days.length || days[days.length - 1].day !== k) days.push({ day: k, count: perDay.get(k)?.count ?? 0, ms: perDay.get(k)?.ms ?? 0 });
    d.setDate(d.getDate() + 1);
  }
  const top = [...perArea.entries()].map(([area, v]) => ({ area, ...v })).sort((a, b) => b.count - a.count || b.ms - a.ms);
  return { total: mine.length, ms, days, top };
}
