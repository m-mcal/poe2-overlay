// Skills from your Path of Building build, and what they mean for gear.
//
// Gem tags come from static/generated/Generated.Gems.min.json, generated from
// Path of Building (PoE2)'s src/Data/Gems.lua (MIT, PathOfBuildingCommunity):
// { "<gem name>": { t: [tags], s: 1 if support } }.

import type { PobBuild } from '#lib/pob.js';
import type { BuildProfile } from './profiles.js';
import type { StatKey } from './stats.js';

export interface TrackedGem {
  name: string;
  level?: number;
  quality?: number;
}

export interface TrackedSkill extends TrackedGem {
  kind: 'skill' | 'spirit';
  supports: TrackedGem[];
  tags: string[];
  /** PoB's main skill (the one its DPS numbers are for). */
  main: boolean;
}

type GemData = Record<string, { t: string[]; s: number }>;
let gemData: GemData | null = null;

export async function loadGemData(): Promise<void> {
  if (gemData) return;
  try {
    const r = await fetch('/generated/Generated.Gems.min.json');
    gemData = (await r.json()) as GemData;
  } catch {
    gemData = {};
  }
}

export function setGemData(d: GemData) {
  gemData = d;
}

export function gemTags(name: string): string[] {
  return gemData?.[name]?.t ?? [];
}

/** Name of PoB's main skill: <Build mainSocketGroup="N"> is the Nth <Skill>
 *  of the active skill set, and its first gem is the skill. */
export function mainSkillName(xml: string): string | undefined {
  const n = Number(xml.match(/<Build [^>]*mainSocketGroup="(\d+)"/)?.[1]);
  if (!n) return undefined;
  const active = xml.match(/<Skills [^>]*activeSkillSet="(\d+)"/)?.[1] ?? '1';
  const setBody =
    xml.match(new RegExp(`<SkillSet [^>]*id="${active}"[^>]*>([\\s\\S]*?)</SkillSet>`))?.[1] ??
    xml.match(/<Skills[^>]*>([\s\S]*?)<\/Skills>/)?.[1] ??
    '';
  const skills = [...setBody.matchAll(/<Skill [^>]*>([\s\S]*?)<\/Skill>/g)];
  const body = skills[n - 1]?.[1];
  return body?.match(/<Gem [^>]*nameSpec="([^"]+)"/)?.[1];
}

/** Skills of the build's active skill set, main skill first. */
export function skillsFromBuild(build: PobBuild, xml: string): TrackedSkill[] {
  const set = build.skillSets[build.activeSkillSet] ?? build.skillSets[0];
  const main = mainSkillName(xml);
  const out: TrackedSkill[] = (set?.skillGroups ?? [])
    .filter((g) => g.mainType !== 'support')
    .map((g) => ({
      name: g.mainSkill,
      kind: g.mainType === 'spirit' ? 'spirit' : 'skill',
      level: g.mainLevel,
      quality: g.mainQuality,
      supports: g.supports.map((s) => ({ name: s.name, level: s.level, quality: s.quality })),
      tags: gemTags(g.mainSkill),
      main: g.mainSkill === main,
    }));
  return out.sort((a, b) => Number(b.main) - Number(a.main));
}

const SPELL_STATS: StatKey[] = ['spellLevels', 'spellDmg', 'moreSpellDmg', 'castSpeed', 'spellCrit', 'spellCritBonus'];
const MINION_STATS: StatKey[] = ['minionLevels', 'minionDmg', 'minionSpeed'];

/** The build profile with weights adjusted to the skills you actually use:
 *  a fire spell doesn't want "+levels of physical spells", a build with no
 *  minions doesn't want minion damage, an attack doesn't want cast speed.
 *  Unchanged when no main skill is known. */
export function profileForSkills(p: BuildProfile, skills: TrackedSkill[] | undefined): BuildProfile {
  const main = skills?.find((s) => s.main) ?? skills?.find((s) => s.kind === 'skill' && s.tags.length);
  if (!main || !main.tags.length) return p;
  const w = { ...p.weights };
  const t = new Set(main.tags);
  const anyMinion = skills!.some((s) => s.tags.includes('minion'));
  const levelW = Math.max(w.spellLevels ?? 0, w.physSpellLevels ?? 0, w.minionLevels ?? 0);
  if (t.has('spell')) {
    // +levels of physical spells only help a physical spell.
    w.physSpellLevels = t.has('physical') ? Math.max(w.physSpellLevels ?? 0, w.spellLevels ?? levelW) : 0;
  } else {
    for (const k of [...SPELL_STATS, 'physSpellLevels' as StatKey]) w[k] = 0;
  }
  if (t.has('minion')) {
    w.minionLevels = Math.max(w.minionLevels ?? 0, levelW);
    w.minionDmg = Math.max(w.minionDmg ?? 0, 2);
  } else if (!anyMinion) {
    for (const k of MINION_STATS) w[k] = 0;
  }
  if (t.has('attack')) {
    w.attackSpeed = Math.max(w.attackSpeed ?? 0, 5);
    w.critChance = Math.max(w.critChance ?? 0, 1.5);
  } else {
    w.attackSpeed = 0;
  }
  return { ...p, weights: w };
}
