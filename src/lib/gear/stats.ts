// What a piece of gear gives, as numbers the rest of the Gear tab can add up.
// Mod lines (from an in-game copy, a PoB code or a trade listing) are matched
// against the patterns below; anything that doesn't match is kept on the item
// for display but adds nothing to its score.

export type StatKey =
  | 'life' | 'lifePct' | 'mana' | 'es' | 'esPct' | 'evasion' | 'armour'
  | 'fireRes' | 'coldRes' | 'lightRes' | 'chaosRes'
  | 'str' | 'dex' | 'int' | 'spirit' | 'ms'
  | 'spellLevels' | 'physSpellLevels' | 'elemSpellLevels' | 'minionLevels' | 'attackLevels'
  | 'spellDmg' | 'moreSpellDmg' | 'castSpeed' | 'spellCrit' | 'critChance' | 'critBonus' | 'spellCritBonus'
  | 'extraLightning' | 'extraPhys' | 'extraDmg' | 'elemDmg' | 'minionDmg' | 'minionSpeed' | 'attackSpeed'
  | 'rarity' | 'esRecharge' | 'esRechargeStart' | 'manaRegen' | 'manaEff'
  | 'flaskCharges' | 'flaskGain' | 'flaskUse' | 'flaskMana';

export type StatMap = Partial<Record<StatKey, number>>;

export type StatGroup = 'defence' | 'resist' | 'offence' | 'utility';

export interface StatDef {
  key: StatKey;
  label: string;
  group: StatGroup;
  /** Trade stat id used for weighted searches. Pseudo ids sum every source on
   *  the item (implicit, explicit, runes); explicit ids only that mod. */
  tradeId?: string;
  /** The same stat's implicit id, for bases that come with it. */
  implicitId?: string;
}

export const STATS: StatDef[] = [
  { key: 'life', label: 'Life', group: 'defence', tradeId: 'pseudo.pseudo_total_life' },
  { key: 'lifePct', label: '% Life', group: 'defence', tradeId: 'explicit.stat_983749596' },
  { key: 'es', label: 'Energy Shield', group: 'defence', tradeId: 'pseudo.pseudo_total_energy_shield' },
  { key: 'esPct', label: '% Energy Shield', group: 'defence', tradeId: 'explicit.stat_2482852589' },
  { key: 'evasion', label: 'Evasion', group: 'defence', tradeId: 'explicit.stat_2144192055' },
  { key: 'armour', label: 'Armour', group: 'defence', tradeId: 'explicit.stat_809229260' },
  { key: 'mana', label: 'Mana', group: 'utility', tradeId: 'pseudo.pseudo_total_mana' },
  { key: 'fireRes', label: 'Fire res', group: 'resist', tradeId: 'pseudo.pseudo_total_fire_resistance' },
  { key: 'coldRes', label: 'Cold res', group: 'resist', tradeId: 'pseudo.pseudo_total_cold_resistance' },
  { key: 'lightRes', label: 'Lightning res', group: 'resist', tradeId: 'pseudo.pseudo_total_lightning_resistance' },
  { key: 'chaosRes', label: 'Chaos res', group: 'resist', tradeId: 'pseudo.pseudo_total_chaos_resistance' },
  { key: 'str', label: 'Strength', group: 'utility', tradeId: 'pseudo.pseudo_total_strength' },
  { key: 'dex', label: 'Dexterity', group: 'utility', tradeId: 'pseudo.pseudo_total_dexterity' },
  { key: 'int', label: 'Intelligence', group: 'utility', tradeId: 'pseudo.pseudo_total_intelligence' },
  { key: 'spirit', label: 'Spirit', group: 'utility', tradeId: 'explicit.stat_3981240776' },
  { key: 'ms', label: 'Movement speed', group: 'utility', tradeId: 'explicit.stat_2250533757' },
  { key: 'spellLevels', label: '+ Spell levels', group: 'offence', tradeId: 'explicit.stat_124131830' },
  { key: 'physSpellLevels', label: '+ Physical spell levels', group: 'offence', tradeId: 'explicit.stat_1600707273' },
  { key: 'elemSpellLevels', label: '+ Elemental spell levels', group: 'offence' },
  { key: 'minionLevels', label: '+ Minion levels', group: 'offence', tradeId: 'explicit.stat_2162097452' },
  { key: 'attackLevels', label: '+ Attack skill levels', group: 'offence' },
  { key: 'spellDmg', label: 'Spell damage', group: 'offence', tradeId: 'explicit.stat_2974417149' },
  { key: 'moreSpellDmg', label: '% more spell damage', group: 'offence' },
  { key: 'castSpeed', label: 'Cast speed', group: 'offence', tradeId: 'explicit.stat_2891184298' },
  { key: 'spellCrit', label: 'Spell crit chance', group: 'offence', tradeId: 'explicit.stat_737908626' },
  { key: 'critChance', label: 'Crit chance', group: 'offence', tradeId: 'explicit.stat_587431675' },
  { key: 'critBonus', label: 'Crit damage bonus', group: 'offence', tradeId: 'explicit.stat_3556824919' },
  { key: 'spellCritBonus', label: 'Spell crit damage bonus', group: 'offence', tradeId: 'explicit.stat_274716455' },
  { key: 'extraLightning', label: 'Damage as extra lightning', group: 'offence', tradeId: 'explicit.stat_3278136794' },
  { key: 'extraPhys', label: 'Damage as extra physical', group: 'offence' },
  { key: 'extraDmg', label: 'Damage as extra (other)', group: 'offence' },
  { key: 'elemDmg', label: 'Elemental damage', group: 'offence', tradeId: 'explicit.stat_3141070085' },
  { key: 'minionDmg', label: 'Minion damage', group: 'offence', tradeId: 'explicit.stat_1589917703' },
  { key: 'minionSpeed', label: 'Minion attack/cast speed', group: 'offence', tradeId: 'explicit.stat_3091578504' },
  { key: 'attackSpeed', label: 'Attack speed', group: 'offence', tradeId: 'explicit.stat_681332047' },
  { key: 'rarity', label: 'Item rarity', group: 'utility', tradeId: 'explicit.stat_3917489142' },
  { key: 'esRecharge', label: 'ES recharge rate', group: 'defence', tradeId: 'explicit.stat_2339757871' },
  { key: 'esRechargeStart', label: 'Faster ES recharge', group: 'defence', tradeId: 'explicit.stat_1782086450' },
  { key: 'manaRegen', label: 'Mana regen', group: 'utility', tradeId: 'explicit.stat_789117908' },
  { key: 'manaEff', label: 'Mana cost efficiency', group: 'utility' },
  { key: 'flaskCharges', label: 'Flask charges per second', group: 'utility', tradeId: 'explicit.stat_731781020', implicitId: 'implicit.stat_731781020' },
  { key: 'flaskGain', label: '% Flask charges gained', group: 'utility', tradeId: 'explicit.stat_1836676211' },
  { key: 'flaskUse', label: '% fewer flask charges used', group: 'utility', tradeId: 'explicit.stat_644456512' },
  { key: 'flaskMana', label: '% Mana from flasks', group: 'utility' },
];

export const STAT_BY_KEY = Object.fromEntries(STATS.map((s) => [s.key, s])) as Record<StatKey, StatDef>;
export const RES_KEYS: StatKey[] = ['fireRes', 'coldRes', 'lightRes'];
export const ALL_RES_KEYS: StatKey[] = ['fireRes', 'coldRes', 'lightRes', 'chaosRes'];

/** A mod line that hits several stats at once (e.g. "to all Elemental Resistances"). */
type Rule = { re: RegExp; to: StatKey[]; scale?: number };

const ELEM: Record<string, StatKey> = { fire: 'fireRes', cold: 'coldRes', lightning: 'lightRes', chaos: 'chaosRes' };

// Rules are tried in order; the first match wins for a line. Patterns run on
// lines with ranges, tags and "(implicit)"-style suffixes already removed.
const RULES: Rule[] = [
  { re: /^\+?(-?\d+)% to all Elemental Resistances$/i, to: ['fireRes', 'coldRes', 'lightRes'] },
  { re: /^\+?(-?\d+)% to all Resistances$/i, to: ['fireRes', 'coldRes', 'lightRes', 'chaosRes'] },
  { re: /^\+?(\d+) to all Attributes$/i, to: ['str', 'dex', 'int'] },
  { re: /^\+?(\d+) to maximum Life$/i, to: ['life'] },
  { re: /^(\d+)% increased maximum Life$/i, to: ['lifePct'] },
  { re: /^\+?(\d+) to maximum Mana$/i, to: ['mana'] },
  { re: /^\+?(\d+) to maximum Energy Shield$/i, to: ['es'] },
  { re: /^(\d+)% increased maximum Energy Shield$/i, to: ['esPct'] },
  { re: /^\+?(\d+) to Evasion Rating$/i, to: ['evasion'] },
  { re: /^\+?(\d+) to Armour$/i, to: ['armour'] },
  { re: /^\+?(\d+) to Spirit$/i, to: ['spirit'] },
  { re: /^\+?(\d+) to Strength$/i, to: ['str'] },
  { re: /^\+?(\d+) to Dexterity$/i, to: ['dex'] },
  { re: /^\+?(\d+) to Intelligence$/i, to: ['int'] },
  { re: /^\+?(\d+) to Strength and Dexterity$/i, to: ['str', 'dex'] },
  { re: /^\+?(\d+) to Strength and Intelligence$/i, to: ['str', 'int'] },
  { re: /^\+?(\d+) to Dexterity and Intelligence$/i, to: ['dex', 'int'] },
  { re: /^(\d+)% increased Movement Speed$/i, to: ['ms'] },
  { re: /^\+?(\d+) to Level of all Spell Skills$/i, to: ['spellLevels'] },
  { re: /^\+?(\d+) to Level of all Physical Spell Skills$/i, to: ['physSpellLevels'] },
  { re: /^\+?(\d+) to Level of all (?:Fire|Cold|Lightning) Spell Skills$/i, to: ['elemSpellLevels'] },
  { re: /^\+?(\d+) to Level of all Minion Skills$/i, to: ['minionLevels'] },
  { re: /^\+?(\d+) to Level of all (?:Melee|Projectile|Attack) Skills$/i, to: ['attackLevels'] },
  { re: /^(\d+)% increased Spell Damage$/i, to: ['spellDmg'] },
  { re: /^(\d+)% more Spell Damage$/i, to: ['moreSpellDmg'] },
  { re: /^(\d+)% increased Cast Speed$/i, to: ['castSpeed'] },
  { re: /^(\d+)% increased Critical Hit Chance for Spells$/i, to: ['spellCrit'] },
  { re: /^(\d+)% increased Critical Hit Chance$/i, to: ['critChance'] },
  { re: /^(\d+)% increased Critical Damage Bonus$/i, to: ['critBonus'] },
  { re: /^(\d+)% increased Critical Spell Damage Bonus$/i, to: ['spellCritBonus'] },
  { re: /^\+?(\d+)% to Critical Damage Bonus$/i, to: ['critBonus'] },
  { re: /^Gain (\d+)% of Damage as Extra Lightning Damage(?: with Spells)?$/i, to: ['extraLightning'] },
  { re: /^Gain (\d+)% of Damage as Extra Physical Damage(?: with Spells)?$/i, to: ['extraPhys'] },
  { re: /^Gain (\d+)% of Damage as Extra (?:Fire|Cold|Chaos) Damage(?: with Spells)?$/i, to: ['extraDmg'] },
  { re: /^(\d+)% increased Elemental Damage$/i, to: ['elemDmg'] },
  { re: /^Minions deal (\d+)% increased Damage$/i, to: ['minionDmg'] },
  { re: /^Minions have (\d+)% increased Attack and Cast Speed$/i, to: ['minionSpeed'] },
  { re: /^(\d+)% increased Attack Speed$/i, to: ['attackSpeed'] },
  { re: /^(\d+)% increased Rarity of Items found$/i, to: ['rarity'] },
  { re: /^(\d+)% increased Energy Shield Recharge Rate$/i, to: ['esRecharge'] },
  { re: /^(\d+)% faster start of Energy Shield Recharge$/i, to: ['esRechargeStart'] },
  { re: /^(\d+)% increased Mana Regeneration Rate$/i, to: ['manaRegen'] },
  { re: /^(\d+)% increased (?:Mana )?Cost Efficiency(?: of Spells)?$/i, to: ['manaEff'] },
  { re: /^(?:Mana )?Flasks gain (\d+(?:\.\d+)?) charges per Second$/i, to: ['flaskCharges'] },
  { re: /^(\d+)% increased (?:Mana )?Flask Charges gained$/i, to: ['flaskGain'] },
  { re: /^(\d+)% reduced Flask Charges used$/i, to: ['flaskUse'] },
  { re: /^(\d+)% increased Mana Recovery from Flasks$/i, to: ['flaskMana'] },
];

const RES_ONE = /^\+?(-?\d+)% to (Fire|Cold|Lightning|Chaos) Resistance$/i;
const RES_TWO = /^\+?(-?\d+)% to (Fire|Cold|Lightning|Chaos) and (Fire|Cold|Lightning|Chaos) Resistances$/i;

/** Local defence mods that are already included in the item's own
 *  "Energy Shield: N" (etc.) line, so must not be added again. */
const LOCAL_DEFENCE = [
  /to maximum Energy Shield$/i, /increased Energy Shield$/i, /to Evasion Rating$/i, /increased Evasion Rating$/i,
  /to Armour$/i, /increased Armour$/i, /increased Armour and Evasion$/i, /increased Armour and Energy Shield$/i,
  /increased Evasion and Energy Shield$/i, /increased Armour, Evasion and Energy Shield$/i,
  /to Armour and Evasion Rating$/i, /to Evasion Rating and maximum Energy Shield$/i,
  /to Armour and maximum Energy Shield$/i,
];

/** Turns PoE2 markup like "[Resistances|Fire Resistance]" into plain text,
 *  and drops roll ranges and "(implicit)"-style suffixes. */
export function cleanLine(line: string): string {
  return line
    .replace(/\[([^|\]]+)\|([^\]]+)\]/g, '$2')
    .replace(/\[([^\]]+)\]/g, '$1')
    .replace(/\(-?\d+(?:\.\d+)?[-–]-?\d+(?:\.\d+)?\)/g, '')
    .replace(/\s+\((?:implicit|rune|enchant|crafted|desecrated|fractured|augmented|unmet|scourge|veiled)\)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function addStat(into: StatMap, key: StatKey, v: number) {
  into[key] = (into[key] ?? 0) + v;
}

/** Stats from one mod line, or null when nothing matched. */
export function parseLine(raw: string): StatMap | null {
  const line = cleanLine(raw);
  let m = line.match(RES_TWO);
  if (m) {
    const v = Number(m[1]);
    return { [ELEM[m[2].toLowerCase()]]: v, [ELEM[m[3].toLowerCase()]]: v } as StatMap;
  }
  m = line.match(RES_ONE);
  if (m) return { [ELEM[m[2].toLowerCase()]]: Number(m[1]) } as StatMap;
  for (const r of RULES) {
    m = line.match(r.re);
    if (!m) continue;
    const v = Number(m[1]) * (r.scale ?? 1);
    const out: StatMap = {};
    for (const k of r.to) out[k] = v;
    return out;
  }
  return null;
}

export interface Defences {
  es?: number;
  evasion?: number;
  armour?: number;
}

/** Defence lines an item states itself ("Energy Shield: 123"). Both PoB and
 *  the game write the final value, local mods and quality included. */
export function parseDefenceProp(raw: string): Defences | null {
  const line = cleanLine(raw);
  const m = line.match(/^(Energy Shield|Evasion Rating|Evasion|Armour):\s*(\d+)/i);
  if (!m) return null;
  const v = Number(m[2]);
  const k = m[1].toLowerCase();
  return k.startsWith('energy') ? { es: v } : k.startsWith('evasion') ? { evasion: v } : { armour: v };
}

/** Sum the stats of an item's mod lines. When the item states its own
 *  defences, local defence mods are skipped (they're inside that number). */
export function statsOf(lines: string[], defences: Defences): StatMap {
  const out: StatMap = {};
  const hasLocal = defences.es !== undefined || defences.evasion !== undefined || defences.armour !== undefined;
  if (defences.es) addStat(out, 'es', defences.es);
  if (defences.evasion) addStat(out, 'evasion', defences.evasion);
  if (defences.armour) addStat(out, 'armour', defences.armour);
  for (const raw of lines) {
    const line = cleanLine(raw);
    if (hasLocal && LOCAL_DEFENCE.some((re) => re.test(line))) continue;
    const s = parseLine(line);
    if (!s) continue;
    for (const [k, v] of Object.entries(s)) addStat(out, k as StatKey, v as number);
  }
  return out;
}

export function sumStats(maps: StatMap[]): StatMap {
  const out: StatMap = {};
  for (const m of maps) for (const [k, v] of Object.entries(m)) addStat(out, k as StatKey, v as number);
  return out;
}
