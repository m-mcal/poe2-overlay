// Damage over time, as Path of Building calculates it. Every PoB save holds the
// DPS of the skill selected in PoB (its "main skill"), so each save of your
// character adds one point to that skill's line on the dashboard.
import { mainSkillName } from './skills.js';

export interface DpsPoint {
  /** Epoch ms the build was saved. */
  t: number;
  skill: string;
  dps: number;
  level: number;
  /** PoB Configuration ticks (enemy pinned, arcane surge…) this was worked out
   *  with; missing = none. Points with different ticks aren't comparable. */
  cfg?: string;
  /** PoB's own figure, when it also counted Sigil of Power stages (left out of `dps`). */
  withSigil?: number;
  /** Worked out before the overlay tracked DPS; time and value are approximate. */
  rough?: boolean;
}

const KEEP = 600;

const SIGIL_STAGES = 'sigilOfPowerStages';

/** How much Sigil of Power raises the figures in a save (1 = not at all). PoB
 *  counts one stage as soon as you own the skill, but in game the stages come
 *  and go, so the chart leaves them out: otherwise picking up the staff looks
 *  like a permanent damage gain. */
function sigilBoost(xml: string): number {
  if (!/<Buffs\b[^>]*buffList="[^"]*Sigil of Power/.test(xml)) return 1;
  const count = (tag: string) => xml.match(new RegExp(`<${tag}\\b[^>]*name="${SIGIL_STAGES}"[^>]*>`))?.[0].match(/number="(\d+)"/)?.[1];
  const stages = Math.min(4, Number(count('Input') ?? count('Placeholder') ?? 1));
  const gem = xml.match(/<Gem\b[^>]*nameSpec="Sigil of Power"[^>]*>/)?.[0];
  // The save has the gem's own level; + spell levels on gear add about 3.
  const level = (Number(gem?.match(/\blevel="(\d+)"/)?.[1]) || 1) + 3;
  return 1 + (stages * (10 + Math.floor((level - 1) / 4))) / 100;
}

/** The Configuration options ticked in the build, as one comparable string.
 *  Quest rewards are part of the character, not a fight setting. */
export function configKey(xml: string): string {
  const body = xml.match(/<Config\b[^>]*>([\s\S]*?)<\/Config>/)?.[1] ?? '';
  const active = xml.match(/<Config\b[^>]*activeConfigSet="([^"]+)"/)?.[1];
  const sets = [...body.matchAll(/<ConfigSet\b([^>]*)>([\s\S]*?)<\/ConfigSet>/g)];
  const set = sets.find((s) => /\bid="([^"]*)"/.exec(s[1])?.[1] === active) ?? sets[0];
  const out: string[] = [];
  for (const m of (set?.[2] ?? body).matchAll(/<Input\b([^>]*?)\/?>/g)) {
    const attr = Object.fromEntries([...m[1].matchAll(/(\w+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
    if (!attr.name || attr.name.startsWith('quest') || attr.name === SIGIL_STAGES || attr.boolean === 'false') continue;
    out.push(`${attr.name}=${attr.boolean ?? attr.number ?? attr.string ?? ''}`);
  }
  return out.sort().join(';');
}

/** The DPS figures in a saved build: the skill selected in PoB, plus every
 *  other skill ticked "Include in Full DPS" there. Empty if it has none. */
export function dpsFromBuild(xml: string, savedAt: number): DpsPoint[] {
  const stat = (k: string) => Number(xml.match(new RegExp(`<PlayerStat stat="${k}" value="([^"]+)"`))?.[1]);
  const level = Number(xml.match(/<Build [^>]*\blevel="(\d+)"/)?.[1]) || 0;
  const cfg = configKey(xml);
  const boost = sigilBoost(xml);
  const found = new Map<string, number>();
  const main = mainSkillName(xml);
  if (main) found.set(main, stat('CombinedDPS') || stat('TotalDPS'));
  for (const m of xml.matchAll(/<FullDPSSkill\b([^>]*)>/g)) {
    const a = Object.fromEntries([...m[1].matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
    // With a source it's a share of another skill (its ignite, a trigger), not a skill of its own.
    if (a.stat && !a.source && !found.has(a.stat)) found.set(a.stat, Number(a.value));
  }
  return [...found]
    .filter(([, dps]) => Number.isFinite(dps) && dps >= 1)
    .map(([skill, dps]) => ({ t: savedAt, skill, dps: Math.round(dps / boost), level, ...(cfg && { cfg }), ...(boost > 1 && { withSigil: Math.round(dps) }) }));
}

/** Two points on the same line: same skill, both with or both without fight bonuses. */
const sameLine = (a: DpsPoint, b: DpsPoint) => a.skill === b.skill && !a.cfg === !b.cfg;

/** `list` with `p` added, or `list` itself when it says nothing new: the same
 *  save read again, or a re-save that didn't change the damage. */
export function addDpsPoint(list: DpsPoint[], p: DpsPoint): DpsPoint[] {
  const last = list.filter((x) => sameLine(x, p)).at(-1);
  // The same damage, stored before Sigil of Power was left out: correct it in place.
  if (last && p.withSigil && !last.withSigil && p.t >= last.t && Math.abs(last.dps - p.withSigil) <= 2) {
    return list.map((x) => (x === last ? { ...p, t: x.t } : x));
  }
  if (last && (p.t <= last.t || (Math.abs(p.dps - last.dps) <= 2 && p.level === last.level && p.cfg === last.cfg))) return list;
  return [...list, p].sort((a, b) => a.t - b.t).slice(-KEEP);
}

/** `list` with worked-out points filled in where the overlay has none of its own. */
export function mergeEarlier(list: DpsPoint[], earlier: DpsPoint[]): DpsPoint[] {
  const missing = earlier.filter((e) => !list.some((x) =>
    sameLine(x, e) && (x.t === e.t || (Math.abs(x.t - e.t) < 30 * 60_000 && Math.abs(x.dps - e.dps) <= 2))));
  // Written down to the minute: use the save's exact time where it was seen, so they line up.
  const exact = (t: number) => list.find((x) => x.t >= t && x.t < t + 60_000)?.t ?? t;
  return missing.length ? [...list, ...missing.map((e) => ({ ...e, t: exact(e.t) }))].sort((a, b) => a.t - b.t) : list;
}

export interface DpsBoth extends DpsPoint {
  /** Not in the save: scaled from the other figure. */
  est?: boolean;
}

/** One skill's DPS with fight bonuses, and without. A PoB save only holds one
 *  of the two, so the other is estimated from how far apart they were the last
 *  time both were known for the same save. */
export function dpsBothWays(points: DpsPoint[], skill: string): { fight: DpsBoth[]; plain: DpsBoth[] } {
  const own = points.filter((p) => p.skill === skill).sort((a, b) => a.t - b.t);
  const fight: DpsBoth[] = [];
  const plain: DpsBoth[] = [];
  let ratio = 0;
  for (const t of new Set(own.map((p) => p.t))) {
    const f = own.find((p) => p.t === t && p.cfg);
    const n = own.find((p) => p.t === t && !p.cfg);
    if (f && n) ratio = f.dps / n.dps;
    if (f) fight.push(f);
    else if (n && ratio) fight.push({ ...n, dps: Math.round(n.dps * ratio), est: true });
    if (n) plain.push(n);
    else if (f && ratio) plain.push({ ...f, dps: Math.round(f.dps / ratio), cfg: undefined, withSigil: undefined, est: true });
  }
  return { fight, plain };
}

// Figures worked out in Path of Building from copies of earlier saves, by
// SHA-1 of the character name (what PoB writes in the build too).
const sgt = (day: number, time: string) => Date.parse(`2026-12-${day}T${time}:00+08:00`);
const FIGHT = ['buffArcaneSurge', 'conditionCritRecently', 'conditionEnemyArmourBroken', 'conditionEnemyHindered', 'conditionEnemyPinned', 'conditionTriggeredSkillRecently']
  .map((k) => `${k}=true`).join(';');
/** One save: [Entangle, Thrashing Vines] without, then with, fight bonuses. */
const save = (t: number, level: number, plain: [number, number], full: [number, number]): DpsPoint[] =>
  (['Entangle', 'Thrashing Vines'] as const).flatMap((skill, i) => [
    { t, skill, dps: plain[i], level },
    { t, skill, dps: full[i], level, cfg: FIGHT },
  ]);
interface EarlierScore { t: number; level: number; score: number; life: number; es: number; res: [number, number, number, number] }
const EARLIER: Record<string, { dps: DpsPoint[]; score: EarlierScore[] }> = {
  '441e4d169ae253a2cf9d03b0123051d245afaaf4': {
    dps: [
      { t: sgt(18, '12:00'), skill: 'Entangle', dps: 1014, level: 60, rough: true },
      { t: sgt(18, '20:00'), skill: 'Entangle', dps: 1976, level: 63, rough: true },
      { t: sgt(20, '18:00'), skill: 'Entangle', dps: 3109, level: 68, rough: true },
      { t: sgt(20, '18:00'), skill: 'Thrashing Vines', dps: 6553, level: 68, rough: true },
      { t: sgt(22, '16:20'), skill: 'Entangle', dps: 3527, level: 80, rough: true },
      { t: sgt(22, '16:20'), skill: 'Thrashing Vines', dps: 7435, level: 80, rough: true },
      ...save(sgt(22, '17:13'), 81, [14776, 28863], [31770, 61385]),
      ...save(sgt(22, '17:43'), 82, [29640, 39647], [64652, 86479]),
      ...save(sgt(22, '21:07'), 85, [39203, 46179], [96418, 113573]),
      ...save(sgt(22, '21:29'), 85, [44546, 58729], [109555, 144429]),
      ...save(sgt(22, '21:31'), 85, [48644, 63862], [125714, 165047]),
      ...save(sgt(23, '03:15'), 86, [60332, 79209], [153090, 200990]),
    ],
    // Gear in those saves, scored with the current weights (SCORE_REV 3).
    score: [
      { t: sgt(20, '18:00'), level: 68, score: 6448, life: 367, es: 493, res: [87, 79, 116, 0] },
      { t: sgt(22, '17:13'), level: 81, score: 8749, life: 439, es: 1473, res: [78, 166, 78, 85] },
      { t: sgt(22, '17:43'), level: 82, score: 9137, life: 668, es: 1473, res: [77, 103, 76, 85] },
      { t: sgt(22, '21:29'), level: 85, score: 9451, life: 633, es: 1513, res: [77, 103, 76, 63] },
      { t: sgt(22, '21:31'), level: 85, score: 9693, life: 633, es: 1513, res: [77, 103, 76, 63] },
      { t: sgt(23, '03:15'), level: 86, score: 9952, life: 431, es: 1442, res: [78, 82, 73, 68] },
    ],
  },
};

/** DPS points known from before tracking started, for a character's name hash. */
export function earlierDps(hash: string | undefined): DpsPoint[] {
  return EARLIER[hash ?? '']?.dps ?? [];
}

/** Gear scores of earlier saves under the current scoring, for a character's name hash. */
export function earlierScores(hash: string | undefined) {
  return EARLIER[hash ?? '']?.score ?? [];
}
