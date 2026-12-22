// Build profiles: what a build wants from gear. Weights are "points per unit"
// with 1 point ≈ 1 flat Energy Shield (or 1 Life for life builds), so an item's
// score reads as "worth about this much ES/Life". Resist weights only count up
// to the cap; the set evaluation in score.ts handles that.
import type { GearSlot } from './items.js';
import type { StatKey } from './stats.js';

export type DefenceStyle = 'es' | 'evasion' | 'armour' | 'ev_es' | 'ar_es' | 'ar_ev';

export const DEFENCE_LABEL: Record<DefenceStyle, string> = {
  es: 'Energy Shield', evasion: 'Evasion', armour: 'Armour',
  ev_es: 'Evasion + ES', ar_es: 'Armour + ES', ar_ev: 'Armour + Evasion',
};

/** Defence types a style keeps on armour pieces. */
export function styleDefences(style: DefenceStyle): ('es' | 'evasion' | 'armour')[] {
  switch (style) {
    case 'es': return ['es'];
    case 'evasion': return ['evasion'];
    case 'armour': return ['armour'];
    case 'ev_es': return ['evasion', 'es'];
    case 'ar_es': return ['armour', 'es'];
    case 'ar_ev': return ['armour', 'evasion'];
  }
}

export interface BuildProfile {
  id: string;
  name: string;
  /** SCORE_REV the weights belong to. */
  rev?: number;
  defence: DefenceStyle;
  weights: Partial<Record<StatKey, number>>;
  /** Elemental resist cap (75 unless your tree/gear raises max res). */
  resCap: number;
  /** Chaos resistance the build aims for (0 to 75). */
  chaosTarget: number;
  /** What the guide says each slot should be, shown next to your item. */
  targets: Partial<Record<GearSlot, string>>;
  /** Where the targets come from. */
  source?: string;
  /** Item classes the build will end on for weapon and off hand (game's
   *  plural class names, e.g. "Wands", "Foci"). The upgrade search looks for
   *  these even while you still hold something else. */
  weaponPlan?: { weapon1?: string; offhand?: string };
}

/** Bumped when scoring changes enough that older scores can't be compared. */
export const SCORE_REV = 3;

/** Plant Oracle weights before they were measured (SCORE_REV 2), to spot ones you changed yourself. */
const PLANT_ORACLE_V1: Partial<Record<StatKey, number>> = {
  spellLevels: 80, spellDmg: 3, castSpeed: 7, spellCrit: 2, critChance: 1.5, spellCritBonus: 2.5, critBonus: 2,
  elemDmg: 1, extraDmg: 3, es: 1, esPct: 1, life: 1.3, lifePct: 1, mana: 0.3,
  fireRes: 3, coldRes: 3, lightRes: 3, chaosRes: 1.5, physSpellLevels: 70, extraLightning: 5, ms: 10,
  spirit: 2.5, rarity: 0.5, int: 0.4, dex: 0.25, str: 0.25, esRecharge: 0.8, esRechargeStart: 0.8,
  manaRegen: 0.3, evasion: 0.05, armour: 0.05,
};

/** A saved Plant Oracle profile moved to the current weights, keeping any you set by hand. */
export function upgradeProfile(p: BuildProfile): BuildProfile {
  if (p.id !== 'plant-oracle' || p.rev === SCORE_REV) return p;
  const weights = { ...p.weights };
  for (const [k, v] of Object.entries(presetById('plant-oracle').weights)) {
    const key = k as StatKey;
    if (weights[key] === undefined || weights[key] === PLANT_ORACLE_V1[key]) weights[key] = v;
  }
  return { ...p, weights, rev: SCORE_REV };
}

const CASTER: Partial<Record<StatKey, number>> = {
  spellLevels: 80, spellDmg: 3, castSpeed: 7, spellCrit: 2, critChance: 1.5, spellCritBonus: 2.5, critBonus: 2,
  elemDmg: 1, extraDmg: 3, extraPhys: 3, moreSpellDmg: 3,
};

export const PRESETS: BuildProfile[] = [
  {
    id: 'plant-oracle',
    name: 'Plant Oracle, wand + focus',
    rev: SCORE_REV,
    defence: 'es',
    resCap: 75,
    chaosTarget: 40,
    // Measured in Path of Building on Mark's level 86 build (23 Dec 2026, fight
    // bonuses on), with 1% more damage worth as much as 1% more Life + ES.
    // 1% of that pool is about 22 flat ES on gear, so a stat is worth
    // 22 x the % damage one unit of it adds.
    // Flask charges are valued by the mana they bring back, at the same points
    // per mana as manaRegen (1% = 0.48 mana a second). On his level 87 save the
    // belt keeps the mana flask giving about 130 mana a second; one unit of each
    // stat below changes that by about 150, 0.67, 1.6 and 1.3.
    weights: {
      spellLevels: 290, physSpellLevels: 290, moreSpellDmg: 21.5, spellDmg: 2.8, castSpeed: 8.5,
      spellCrit: 3.2, critChance: 3.2, critBonus: 3.2, spellCritBonus: 3.2,
      extraPhys: 14, extraDmg: 3, extraLightning: 1.7, elemDmg: 0,
      es: 1, esPct: 0.15, life: 0.5, lifePct: 0.75, mana: 0.3, manaRegen: 0.6, manaEff: 2.2,
      flaskCharges: 185, flaskGain: 0.8, flaskUse: 2, flaskMana: 1.6,
      fireRes: 6, coldRes: 6, lightRes: 6, chaosRes: 2,
      ms: 10, spirit: 2.5, rarity: 0.5, int: 0.4, dex: 0.25, str: 0.5,
      esRecharge: 0.8, esRechargeStart: 0.8, evasion: 0.05, armour: 0.05,
    },
    targets: {
      weapon1: 'Wand (Bone Wand or similar): +Physical Spell levels, Spell Damage, extra Lightning, Cast Speed, Spell Crit. A Chiming Staff on weapon set 2 still carries Sigil of Power',
      offhand: 'Focus (Tasalian Focus or a rare focus): ES, +Spell levels, Spell Damage, Cast Speed, Spell Crit, resists',
      helm: 'Ancestral Tiara: ES, crit chance, ES recharge, mana, rarity',
      body: 'Sacramental Robe: ES, Spirit, Chaos + Lightning res',
      gloves: 'Sirenscale Gloves: ES, crit chance, crit damage, mana, rarity',
      boots: 'Sekhema Sandals: 35% movement speed, ES, Chaos res, ES recharge',
      amulet: 'Lunar Amulet: +3 Spell levels, Spell Damage, Cast Speed, crit damage, ES',
      ring1: 'Amethyst Ring: Chaos res, life, mana, Cast Speed, rarity',
      ring2: 'Amethyst Ring: all three elemental res, life, mana, rarity',
      belt: 'Fine Belt: flask charges per second (keeps the mana flask going), life, elemental res',
    },
    source: 'Ninth Sky write-up of Raxx\'s 1.0 build (Guide tab), switched to wand + focus for endgame',
    weaponPlan: { weapon1: 'Wands', offhand: 'Foci' },
  },
  {
    id: 'es-caster',
    name: 'Generic ES caster',
    defence: 'es',
    resCap: 75,
    chaosTarget: 30,
    weights: {
      ...CASTER,
      es: 1, esPct: 1, life: 1, lifePct: 1, mana: 0.3, fireRes: 3, coldRes: 3, lightRes: 3, chaosRes: 1.5,
      ms: 10, spirit: 2, int: 0.4, esRecharge: 0.8, esRechargeStart: 0.8, rarity: 0.3,
    },
    targets: {},
  },
  {
    id: 'minion',
    name: 'Minions (life + ES)',
    defence: 'ar_es',
    resCap: 75,
    chaosTarget: 30,
    weights: {
      minionLevels: 80, minionDmg: 3, minionSpeed: 5, spirit: 4,
      life: 1.5, lifePct: 1, es: 0.8, esPct: 1, armour: 0.25, mana: 0.2,
      fireRes: 3, coldRes: 3, lightRes: 3, chaosRes: 1.5, ms: 10, int: 0.3, str: 0.3, rarity: 0.3,
    },
    targets: {},
  },
  {
    id: 'evasion-attack',
    name: 'Evasion attacker',
    defence: 'evasion',
    resCap: 75,
    chaosTarget: 30,
    weights: {
      attackLevels: 60, attackSpeed: 6, critChance: 2, critBonus: 2.5, elemDmg: 1.5,
      life: 1.5, lifePct: 1, evasion: 0.3, es: 0.4, mana: 0.2,
      fireRes: 3, coldRes: 3, lightRes: 3, chaosRes: 1.5, ms: 10, dex: 0.5, str: 0.3, rarity: 0.3,
    },
    targets: {},
  },
  {
    id: 'armour-attack',
    name: 'Armour attacker',
    defence: 'armour',
    resCap: 75,
    chaosTarget: 30,
    weights: {
      attackLevels: 60, attackSpeed: 6, critChance: 1.5, critBonus: 2, elemDmg: 1.5,
      life: 1.5, lifePct: 1, armour: 0.3, mana: 0.2,
      fireRes: 3, coldRes: 3, lightRes: 3, chaosRes: 1.5, ms: 10, str: 0.5, dex: 0.3, rarity: 0.3,
    },
    targets: {},
  },
];

export function presetById(id: string): BuildProfile {
  return structuredClone(PRESETS.find((p) => p.id === id) ?? PRESETS[0]);
}

/** Roughly what a well-rolled endgame rare can carry per slot. Used for the
 *  "% of a good item" rating, not for anything the trade search relies on. */
export const SLOT_CAPS: Record<GearSlot, Partial<Record<StatKey, number>>> = {
  weapon1: {
    spellLevels: 5, physSpellLevels: 5, minionLevels: 5, attackLevels: 4, spellDmg: 110, moreSpellDmg: 45, extraPhys: 25, castSpeed: 40,
    spellCrit: 90, spellCritBonus: 55, extraLightning: 55, elemDmg: 60, attackSpeed: 25, critChance: 35,
    critBonus: 35, minionDmg: 90, mana: 150, int: 40, dex: 40, str: 40,
  },
  offhand: {
    es: 220, evasion: 500, armour: 500, spellLevels: 3, spellDmg: 80, castSpeed: 20, spellCrit: 60,
    life: 120, mana: 120, fireRes: 40, coldRes: 40, lightRes: 40, chaosRes: 27, minionLevels: 3, int: 40,
  },
  helm: {
    es: 380, evasion: 900, armour: 900, life: 150, mana: 150, fireRes: 42, coldRes: 42, lightRes: 42,
    chaosRes: 27, critChance: 35, rarity: 20, esRecharge: 40, int: 40, dex: 40, str: 40, minionLevels: 2,
  },
  body: {
    es: 700, evasion: 1800, armour: 1800, life: 200, mana: 150, fireRes: 42, coldRes: 42, lightRes: 42,
    chaosRes: 27, spirit: 60, esRecharge: 40, int: 40, dex: 40, str: 40,
  },
  gloves: {
    es: 220, evasion: 600, armour: 600, life: 140, mana: 180, fireRes: 42, coldRes: 42, lightRes: 42,
    chaosRes: 27, critChance: 35, critBonus: 35, attackSpeed: 16, rarity: 20, int: 40, dex: 40, str: 40,
  },
  boots: {
    es: 220, evasion: 600, armour: 600, ms: 35, life: 140, mana: 120, fireRes: 42, coldRes: 42, lightRes: 42,
    chaosRes: 27, rarity: 20, esRecharge: 40, int: 40, dex: 40, str: 40,
  },
  amulet: {
    spellLevels: 3, minionLevels: 3, attackLevels: 2, spellDmg: 50, castSpeed: 28, critBonus: 35,
    spellCritBonus: 35, es: 120, esPct: 20, life: 150, lifePct: 8, mana: 150, spirit: 50,
    fireRes: 42, coldRes: 42, lightRes: 42, chaosRes: 27, rarity: 25, int: 40, dex: 40, str: 40,
  },
  ring1: {
    life: 150, mana: 180, fireRes: 42, coldRes: 42, lightRes: 42, chaosRes: 27, castSpeed: 28,
    attackSpeed: 8, rarity: 25, es: 60, evasion: 200, int: 40, dex: 40, str: 40, critChance: 25,
  },
  ring2: {
    life: 150, mana: 180, fireRes: 42, coldRes: 42, lightRes: 42, chaosRes: 27, castSpeed: 28,
    attackSpeed: 8, rarity: 25, es: 60, evasion: 200, int: 40, dex: 40, str: 40, critChance: 25,
  },
  belt: {
    life: 225, mana: 180, armour: 300, fireRes: 42, coldRes: 42, lightRes: 42, chaosRes: 27,
    str: 40, esRecharge: 40, rarity: 20, flaskCharges: 0.9, flaskGain: 40, flaskUse: 25,
  },
};
