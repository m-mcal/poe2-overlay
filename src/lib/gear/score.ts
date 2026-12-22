// Scores gear against a build profile: per item, per slot rating, and the whole
// set with resistances capped. Everything is heuristic (stat weights), not a
// PoB damage calculation, so numbers are for comparing items with each other.
import { ARMOUR_SLOTS, GEAR_SLOTS, type GearItem, type GearSlot } from './items.js';
import { SLOT_CAPS, styleDefences, type BuildProfile } from './profiles.js';
import { ALL_RES_KEYS, RES_KEYS, STAT_BY_KEY, sumStats, type StatKey, type StatMap } from './stats.js';

/** What the character has from outside gear (tree, ascendancy, campaign
 *  penalties, buffs PoB counts). */
export interface CharacterBase {
  level: number;
  /** Resistances from everything except the tracked gear (can be negative). */
  res: { fireRes: number; coldRes: number; lightRes: number; chaosRes: number };
  /** Total Life and ES, used to value "% increased maximum Life/ES". */
  lifePool: number;
  esPool: number;
}

export const DEFAULT_BASE: CharacterBase = {
  level: 1,
  res: { fireRes: 0, coldRes: 0, lightRes: 0, chaosRes: 0 },
  lifePool: 1000,
  esPool: 1000,
};

/** Points a stat is worth per unit, with % Life/ES turned into flat amounts. */
export function unitWeight(k: StatKey, p: BuildProfile, base: CharacterBase): number {
  const w = p.weights[k] ?? 0;
  if (k === 'lifePct') return w * (p.weights.life ?? 0) * base.lifePool / 100;
  if (k === 'esPct') return w * (p.weights.es ?? 0) * base.esPool / 100;
  return w;
}

/** Raw score of one item: every stat × weight, resistances uncapped. */
export function itemValue(it: GearItem | StatMap, p: BuildProfile, base: CharacterBase): number {
  const stats = 'stats' in it ? (it as GearItem).stats : (it as StatMap);
  let v = 0;
  for (const [k, n] of Object.entries(stats)) v += unitWeight(k as StatKey, p, base) * (n as number);
  return v;
}

export interface SetEval {
  value: number;
  /** Gear stats summed. */
  gear: StatMap;
  /** Total resistances (base + gear), before capping. */
  res: Record<'fireRes' | 'coldRes' | 'lightRes' | 'chaosRes', number>;
  parts: { defence: number; resist: number; offence: number; utility: number };
}

export function evalStats(gear: StatMap, p: BuildProfile, base: CharacterBase): SetEval {
  const parts = { defence: 0, resist: 0, offence: 0, utility: 0 };
  for (const [k, n] of Object.entries(gear)) {
    const def = STAT_BY_KEY[k as StatKey];
    if (!def || def.group === 'resist') continue;
    parts[def.group] += unitWeight(k as StatKey, p, base) * (n as number);
  }
  const res = {
    fireRes: base.res.fireRes + (gear.fireRes ?? 0),
    coldRes: base.res.coldRes + (gear.coldRes ?? 0),
    lightRes: base.res.lightRes + (gear.lightRes ?? 0),
    chaosRes: base.res.chaosRes + (gear.chaosRes ?? 0),
  };
  for (const k of RES_KEYS) parts.resist += (p.weights[k] ?? 0) * Math.min(res[k as keyof typeof res], p.resCap);
  const wc = p.weights.chaosRes ?? 0;
  const c = res.chaosRes;
  parts.resist += wc * Math.min(c, p.chaosTarget) + 0.3 * wc * Math.max(0, Math.min(c, 75) - p.chaosTarget);
  return { value: parts.defence + parts.resist + parts.offence + parts.utility, gear, res, parts };
}

export function evalSet(items: (GearItem | undefined)[], p: BuildProfile, base: CharacterBase): SetEval {
  return evalStats(sumStats(items.filter((x): x is GearItem => !!x).map((x) => x.stats)), p, base);
}

/** How much of an endgame item's stats is reasonable at this level: about
 *  a third at level 1, all of it from level 80. */
export function levelFactor(level: number): number {
  return Math.max(0.35, Math.min(1, 0.35 + (0.65 * (level - 1)) / 79));
}

/** "Staves" → "a staff", "Foci" → "a focus", "Wands" → "a wand". */
function classNoun(cls: string): string {
  const one: Record<string, string> = { Staves: 'staff', Quarterstaves: 'quarterstaff', Foci: 'focus' };
  const n = one[cls] ?? cls.replace(/s$/, '').toLowerCase();
  return `${/^[aeiou]/.test(n) ? 'an' : 'a'} ${n}`;
}

const TWO_HANDED = /^(Staves|Quarterstaves|Bows|Crossbows|Two Hand|Talismans)/;

/** True when the main hand holds a two-handed weapon (nothing to put in the off hand). */
export function holdsTwoHander(set: Partial<Record<GearSlot, GearItem>>): boolean {
  return TWO_HANDED.test(set.weapon1?.itemClass ?? '') && !set.offhand;
}

/** Gear slots that matter for this set: no off hand while a two-hander is
 *  equipped, even if the build plans a one-hander + off hand for later. */
export function activeSlots(set: Partial<Record<GearSlot, GearItem>>, p?: BuildProfile): GearSlot[] {
  if (holdsTwoHander(set)) return GEAR_SLOTS.filter((s) => s !== 'offhand');
  if (p?.weaponPlan?.offhand) return GEAR_SLOTS;
  return GEAR_SLOTS;
}

/** Score a well-rolled rare in this slot would get, scaled to the character's level.
 *  `others` = resistances from everything but this slot: only what is still
 *  missing to the cap counts, since resistance above it does nothing. */
export function slotBenchmark(slot: GearSlot, p: BuildProfile, base: CharacterBase, others?: SetEval['res']): number {
  const caps = SLOT_CAPS[slot];
  let defence = 0;
  if (ARMOUR_SLOTS.includes(slot) || slot === 'offhand') {
    const want = styleDefences(p.defence);
    const share = want.length > 1 ? 0.55 : 1;
    for (const d of want) defence += share * (caps[d] ?? 0) * unitWeight(d, p, base);
  }
  const res: number[] = [];
  const other: number[] = [];
  for (const [k, cap] of Object.entries(caps)) {
    if (k === 'es' || k === 'evasion' || k === 'armour') {
      if (ARMOUR_SLOTS.includes(slot) || slot === 'offhand') continue;
    }
    let most = cap as number;
    if (others && ALL_RES_KEYS.includes(k as StatKey)) {
      const goal = k === 'chaosRes' ? p.chaosTarget : p.resCap;
      most = Math.min(most, Math.max(0, goal - others[k as 'fireRes']));
    }
    const v = unitWeight(k as StatKey, p, base) * most;
    if (v <= 0) continue;
    (ALL_RES_KEYS.includes(k as StatKey) ? res : other).push(v);
  }
  res.sort((a, b) => b - a);
  const pool = [...other, ...res.slice(0, 3)].sort((a, b) => b - a);
  return levelFactor(base.level) * (defence + pool.slice(0, 6).reduce((s, v) => s + v, 0));
}

export interface SlotRating {
  slot: GearSlot;
  item?: GearItem;
  value: number;
  /** 0..1.5, share of a good item for this slot at the character's level. */
  rating: number;
  /** How much the whole set loses without this item (capped resists). */
  marginal: number;
  issues: string[];
}

export function rateSlots(
  set: Partial<Record<GearSlot, GearItem>>,
  p: BuildProfile,
  base: CharacterBase,
  slots: GearSlot[] = activeSlots(set, p),
): SlotRating[] {
  const all = slots.map((s) => set[s]);
  const full = evalSet(all, p, base);
  const want = styleDefences(p.defence);
  return slots.map((slot) => {
    const item = set[slot];
    const value = item ? itemValue(item, p, base) : 0;
    const without = evalSet(all.filter((x) => x !== item), p, base);
    const bench = slotBenchmark(slot, p, base, without.res) || 1;
    const marginal = full.value - without.value;
    const issues: string[] = [];
    if (!item) {
      issues.push(slot === 'offhand' && p.weaponPlan?.offhand ? `Empty: the build wants a ${p.weaponPlan.offhand === 'Foci' ? 'focus' : p.weaponPlan.offhand} here` : 'Empty slot');
    } else {
      if (ARMOUR_SLOTS.includes(slot) && !want.some((d) => (item.defences[d] ?? 0) > 0)) {
        issues.push(`Base has no ${want.map((d) => (d === 'es' ? 'Energy Shield' : d === 'evasion' ? 'Evasion' : 'Armour')).join(' or ')}`);
      }
      const underCap = RES_KEYS.some((k) => full.res[k as 'fireRes'] < p.resCap);
      const itemRes = RES_KEYS.reduce((s, k) => s + (item.stats[k] ?? 0), 0);
      if (underCap && itemRes <= 0 && slot !== 'weapon1') issues.push('No elemental resistances while you are under cap');
      if (item.levelReq && base.level - item.levelReq >= 25) issues.push(`Level ${item.levelReq} item on a level ${base.level} character`);
      const planned = p.weaponPlan?.[slot as 'weapon1' | 'offhand'];
      if (planned && item.itemClass && item.itemClass !== planned) {
        issues.push(`Endgame plan is ${classNoun(planned)}, not ${classNoun(item.itemClass)}`);
      }
      if (slot === 'boots' && (p.weights.ms ?? 0) > 0 && !(item.stats.ms ?? 0)) issues.push('No movement speed');
    }
    return { slot, item, value, rating: Math.max(0, Math.min(1.5, marginal / bench)), marginal, issues };
  });
}

/** Changes worth showing between two stat maps (after − before). */
export function statDiff(before: SetEval, after: SetEval): { key: StatKey; label: string; delta: number }[] {
  const keys = new Set([...Object.keys(before.gear), ...Object.keys(after.gear)]) as Set<StatKey>;
  const out: { key: StatKey; label: string; delta: number }[] = [];
  for (const k of keys) {
    const d = (after.gear[k] ?? 0) - (before.gear[k] ?? 0);
    // Flask charges per second are fractions: a whole one is a lot.
    const step = k === 'flaskCharges' ? 0.01 : 1;
    if (Math.abs(d) < step / 2) continue;
    out.push({ key: k, label: STAT_BY_KEY[k]?.label ?? k, delta: step === 1 ? Math.round(d) : Number(d.toFixed(2)) });
  }
  const order = (k: StatKey) => ['defence', 'resist', 'offence', 'utility'].indexOf(STAT_BY_KEY[k]?.group ?? 'utility');
  return out.sort((a, b) => order(a.key) - order(b.key) || Math.abs(b.delta) - Math.abs(a.delta));
}

export interface ItemComparison {
  /** Where each candidate would go, and what it replaces. */
  placed: { item: GearItem; slot: GearSlot; replaces?: GearItem }[];
  /** Items taken off without a candidate in their slot (e.g. a focus when trying a staff). */
  removed: GearItem[];
  before: SetEval;
  after: SetEval;
  /** after.value − before.value, in score points. */
  delta: number;
  /** Change as a share of the current set's score. */
  deltaPct: number;
  diff: { key: StatKey; label: string; delta: number }[];
  notes: string[];
}

/** Score what happens if the candidates replace what is worn now. Rings go in
 *  whichever ring slot gains more; a two-hander takes the off hand off. */
export function compareItems(
  set: Partial<Record<GearSlot, GearItem>>,
  candidates: GearItem[],
  p: BuildProfile,
  base: CharacterBase,
): ItemComparison {
  const evalOf = (s: Partial<Record<GearSlot, GearItem>>) => evalSet(activeSlots(s, p).map((k) => s[k]), p, base);
  const next: Partial<Record<GearSlot, GearItem>> = { ...set };
  const placed: ItemComparison['placed'] = [];
  const used = new Set<GearSlot>();
  for (const item of candidates) {
    let slot = item.slot;
    if (slot === 'ring1' || slot === 'ring2') {
      const free = (['ring1', 'ring2'] as GearSlot[]).filter((r) => !used.has(r));
      slot = free.length > 1
        ? (evalOf({ ...next, ring1: { ...item, slot: 'ring1' } }).value >= evalOf({ ...next, ring2: { ...item, slot: 'ring2' } }).value ? 'ring1' : 'ring2')
        : (free[0] ?? 'ring1');
    }
    used.add(slot);
    placed.push({ item: { ...item, slot }, slot, replaces: set[slot] });
    next[slot] = { ...item, slot };
  }
  const removed: GearItem[] = [];
  const notes: string[] = [];
  const newWeapon = placed.find((x) => x.slot === 'weapon1')?.item;
  if (newWeapon && TWO_HANDED.test(newWeapon.itemClass ?? '') && !used.has('offhand') && next.offhand) {
    removed.push(next.offhand);
    delete next.offhand;
  }
  const oldTwoHander = TWO_HANDED.test(set.weapon1?.itemClass ?? '');
  if (newWeapon && oldTwoHander && !TWO_HANDED.test(newWeapon.itemClass ?? '') && !used.has('offhand') && !next.offhand) {
    notes.push('Your off hand is empty with this weapon. Paste a focus too to see the full wand + focus swap.');
  }
  if (used.has('offhand') && !used.has('weapon1') && oldTwoHander) {
    notes.push(`You can't hold this with your two-handed ${set.weapon1?.name ?? 'weapon'}. Paste a one-handed weapon too.`);
  }
  const before = evalOf(set);
  const after = evalOf(next);
  for (const k of RES_KEYS) {
    const b = before.res[k as 'fireRes'];
    const a = after.res[k as 'fireRes'];
    if (a < p.resCap && a < b) notes.push(`${k === 'fireRes' ? 'Fire' : k === 'coldRes' ? 'Cold' : 'Lightning'} resistance drops to ${Math.round(a)}% (cap ${p.resCap}%).`);
  }
  const delta = after.value - before.value;
  return { placed, removed, before, after, delta, deltaPct: before.value > 0 ? delta / before.value : 0, diff: statDiff(before, after), notes };
}
