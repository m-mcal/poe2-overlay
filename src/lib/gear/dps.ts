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
  /** Worked out before the overlay tracked DPS; time and value are approximate. */
  rough?: boolean;
}

const KEEP = 600;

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
    if (!attr.name || attr.name.startsWith('quest') || attr.boolean === 'false') continue;
    out.push(`${attr.name}=${attr.boolean ?? attr.number ?? attr.string ?? ''}`);
  }
  return out.sort().join(';');
}

/** The DPS in a saved build, or null if PoB had no damage skill selected. */
export function dpsFromBuild(xml: string, savedAt: number): DpsPoint | null {
  const stat = (k: string) => Number(xml.match(new RegExp(`<PlayerStat stat="${k}" value="([^"]+)"`))?.[1]);
  const dps = stat('CombinedDPS') || stat('TotalDPS');
  const skill = mainSkillName(xml);
  if (!skill || !Number.isFinite(dps) || dps < 1) return null;
  const level = Number(xml.match(/<Build [^>]*\blevel="(\d+)"/)?.[1]) || 0;
  const cfg = configKey(xml);
  return { t: savedAt, skill, dps: Math.round(dps), level, ...(cfg && { cfg }) };
}

/** `list` with `p` added, or `list` itself when it says nothing new: the same
 *  save read again, or a re-save that didn't change the damage. */
export function addDpsPoint(list: DpsPoint[], p: DpsPoint): DpsPoint[] {
  const last = list.filter((x) => x.skill === p.skill).at(-1);
  if (last && (p.t <= last.t || (Math.abs(p.dps - last.dps) <= 1 && p.level === last.level && p.cfg === last.cfg))) return list;
  return [...list, p].sort((a, b) => a.t - b.t).slice(-KEEP);
}

// Figures worked out from builds saved before the overlay tracked DPS, by
// SHA-1 of the character name (what PoB writes in the build too).
const sgt = (day: number, time: string) => Date.parse(`2026-12-${day}T${time}:00+08:00`);
const EARLIER: Record<string, DpsPoint[]> = {
  '441e4d169ae253a2cf9d03b0123051d245afaaf4': [
    { t: sgt(18, '12:00'), skill: 'Entangle', dps: 1014, level: 60, rough: true },
    { t: sgt(18, '20:00'), skill: 'Entangle', dps: 1976, level: 63, rough: true },
    { t: sgt(20, '18:00'), skill: 'Entangle', dps: 3109, level: 68, rough: true },
    { t: sgt(20, '18:00'), skill: 'Thrashing Vines', dps: 6553, level: 68, rough: true },
    { t: sgt(22, '16:20'), skill: 'Entangle', dps: 3527, level: 80, rough: true },
    { t: sgt(22, '16:20'), skill: 'Thrashing Vines', dps: 7435, level: 80, rough: true },
    { t: sgt(22, '17:13'), skill: 'Entangle', dps: 14776, level: 81 },
    { t: sgt(22, '17:13'), skill: 'Thrashing Vines', dps: 28863, level: 81 },
    { t: sgt(22, '17:43'), skill: 'Entangle', dps: 29640, level: 82 },
    { t: sgt(22, '17:43'), skill: 'Thrashing Vines', dps: 39647, level: 82 },
    { t: sgt(22, '21:07'), skill: 'Entangle', dps: 39203, level: 85 },
    { t: sgt(22, '21:07'), skill: 'Thrashing Vines', dps: 46179, level: 85 },
  ],
};

/** Points known from before tracking started, for a character's name hash. */
export function earlierDps(hash: string | undefined): DpsPoint[] {
  return (hash && EARLIER[hash]) || [];
}
