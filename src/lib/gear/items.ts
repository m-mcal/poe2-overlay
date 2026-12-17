// A piece of gear, from wherever it came from: an in-game copy (hotkey), a PoB
// code of the character, or a trade-site listing.
import { ITEM_CLASSES } from '#lib/price/itemClasses.js';
import type { PobItem } from '#lib/pob.js';
import { cleanLine, parseDefenceProp, statsOf, type Defences, type StatMap } from './stats.js';

export type GearSlot =
  | 'weapon1' | 'offhand' | 'helm' | 'body' | 'gloves' | 'boots' | 'amulet' | 'ring1' | 'ring2' | 'belt';

export const GEAR_SLOTS: GearSlot[] = [
  'weapon1', 'offhand', 'helm', 'body', 'gloves', 'boots', 'amulet', 'ring1', 'ring2', 'belt',
];

export const GEAR_SLOT_LABEL: Record<GearSlot, string> = {
  weapon1: 'Weapon', offhand: 'Off hand', helm: 'Helmet', body: 'Body armour', gloves: 'Gloves',
  boots: 'Boots', amulet: 'Amulet', ring1: 'Ring 1', ring2: 'Ring 2', belt: 'Belt',
};

/** Slots whose base carries armour / evasion / energy shield. */
export const ARMOUR_SLOTS: GearSlot[] = ['helm', 'body', 'gloves', 'boots'];

export interface GearItem {
  slot: GearSlot;
  name: string;
  base: string;
  rarity: 'Normal' | 'Magic' | 'Rare' | 'Unique';
  /** Game item class, e.g. "Helmets", "Staves" (plural, as the game writes it). */
  itemClass?: string;
  defences: Defences;
  /** Mod lines as shown on the item (cleaned). */
  mods: string[];
  stats: StatMap;
  levelReq?: number;
  /** Official item picture (web.poecdn.com), from the account page or trade site. */
  icon?: string;
  source: 'game' | 'pob' | 'trade' | 'manual';
  addedAt: number;
}

const SLOT_BY_CLASS: Record<string, GearSlot> = {
  Helmets: 'helm', 'Body Armours': 'body', Gloves: 'gloves', Boots: 'boots', Amulets: 'amulet',
  Rings: 'ring1', Belts: 'belt', Foci: 'offhand', Bucklers: 'offhand', 'Tower Shields': 'offhand',
  'Crest Shields': 'offhand', Targes: 'offhand', Quivers: 'offhand',
};

const CLASS_BY_SLOT: Partial<Record<GearSlot, string>> = {
  helm: 'Helmets', body: 'Body Armours', gloves: 'Gloves', boots: 'Boots', amulet: 'Amulets',
  ring1: 'Rings', ring2: 'Rings', belt: 'Belts',
};

/** Trade-site category option for a game item class, e.g. "armour.helmet". */
export function tradeCategory(itemClass: string | undefined): string | undefined {
  if (!itemClass) return undefined;
  return ITEM_CLASSES[itemClass]?.id ?? ITEM_CLASSES[itemClass.replace(/s$/, '')]?.id;
}

/** Default slot for an item class (weapons → main hand, rings → ring 1). */
export function slotForClass(itemClass: string): GearSlot | null {
  if (SLOT_BY_CLASS[itemClass]) return SLOT_BY_CLASS[itemClass];
  const type = ITEM_CLASSES[itemClass]?.type;
  if (type === 'weapon' || type === 'caster') return 'weapon1';
  return null;
}

// Base name → item class, filled from static/generated/Generated.Basetypes.Item.min.json
// so PoB items (which don't say their class) can still be searched by category.
let classByBase: Map<string, string> | null = null;
export function setBaseClasses(groups: { name: string; items: string[] }[]) {
  classByBase = new Map();
  for (const g of groups) for (const b of g.items) classByBase.set(b, g.name);
}
export async function loadBaseClasses(): Promise<void> {
  if (classByBase) return;
  try {
    const r = await fetch('/generated/Generated.Basetypes.Item.min.json');
    setBaseClasses(await r.json());
  } catch {
    classByBase = new Map();
  }
}
export function classForBase(base: string): string | undefined {
  return classByBase?.get(base);
}

function finish(it: Omit<GearItem, 'stats'>): GearItem {
  return { ...it, stats: statsOf(it.mods, it.defences) };
}

/** Parse an in-game Ctrl+C / Ctrl+Alt+C copy. Returns null for non-gear. */
export function parseGameItem(text: string, slotOverride?: GearSlot): GearItem | null {
  const sections = text.replace(/\r/g, '').split(/\n-{4,}\n/);
  const head = sections[0].split('\n').map((l) => l.trim()).filter(Boolean);
  const itemClass = head.find((l) => l.startsWith('Item Class:'))?.slice(11).trim();
  const rarityLine = head.find((l) => l.startsWith('Rarity:'))?.slice(7).trim().toLowerCase() ?? 'normal';
  const rarity = (rarityLine[0]?.toUpperCase() + rarityLine.slice(1)) as GearItem['rarity'];
  const names = head.filter((l) => !l.startsWith('Item Class:') && !l.startsWith('Rarity:'));
  if (!itemClass || !names.length) return null;
  const slot = slotOverride ?? slotForClass(itemClass);
  if (!slot) return null;
  const name = names[0];
  const base = names[1] ?? names[0];

  const defences: Defences = {};
  const mods: string[] = [];
  let levelReq: number | undefined;
  for (const sec of sections.slice(1)) {
    for (const raw of sec.split('\n')) {
      const l = raw.trim();
      if (!l || l.startsWith('{')) continue;
      const d = parseDefenceProp(l);
      if (d) { Object.assign(defences, d); continue; }
      // PoE2 writes "Requires: Level 65, 120 Int"; older copies a "Level: 65" line.
      const lv = l.match(/^Requires:?.*?Level (\d+)/i) ?? l.match(/^Level:\s*(\d+)/i);
      if (lv) { levelReq = Number(lv[1]); continue; }
      if (/^(Item Level|Quality|Sockets|Requirements|Requires|Stack Size|Note|Corrupted|Unidentified|Mirrored|Spirit|Physical Damage|Elemental Damage|Critical Hit Chance|Attacks per Second|Reload Time|Block chance|Charm Slots|Grants Skill)/i.test(l)) continue;
      if (/^(Str|Dex|Int|Level):\s*\d+/i.test(l)) continue;
      mods.push(cleanLine(l));
    }
  }
  return finish({ slot, name, base, rarity, itemClass, defences, mods, levelReq, source: 'game', addedAt: Date.now() });
}

/** Convert an item from the overlay's PoB parser. */
export function fromPobItem(p: PobItem): GearItem | null {
  const map: Record<string, GearSlot> = {
    weapon1: 'weapon1', offhand: 'offhand', helm: 'helm', body: 'body', gloves: 'gloves', boots: 'boots',
    amulet: 'amulet', ring1: 'ring1', ring2: 'ring2', belt: 'belt',
  };
  const slot = map[p.slot];
  if (!slot) return null;
  const defences: Defences = {};
  const mods: string[] = [];
  for (const raw of p.mods) {
    const d = parseDefenceProp(raw);
    if (d) { Object.assign(defences, d); continue; }
    if (/^(Charm Slots|Item Level|Quality|LevelReq|Implicits|Spirit|Rune:|Radius|Limited to)\b/i.test(raw)) continue;
    if (/^[A-Za-z]+BasePercentile:/.test(raw)) continue;
    mods.push(cleanLine(raw));
  }
  const itemClass = CLASS_BY_SLOT[slot] ?? classForBase(p.base);
  return finish({
    slot, name: p.name, base: p.base, rarity: p.rarity, itemClass, defences, mods,
    levelReq: p.requirements?.level, source: 'pob', addedAt: Date.now(),
  });
}

/** Shape of an item in a trade2 fetch result (fields we use). */
export type ModLine = string | { description?: string };
const modText = (m: ModLine): string => (typeof m === 'string' ? m : m?.description ?? '');

export interface TradeItem {
  name: string;
  typeLine: string;
  baseType?: string;
  rarity?: string;
  frameType?: number;
  ilvl?: number;
  properties?: { name: string; values: [string, number][] }[];
  requirements?: { name: string; values: [string, number][] }[];
  // Trade site gives plain strings; the account page gives { description }.
  implicitMods?: ModLine[];
  explicitMods?: ModLine[];
  runeMods?: ModLine[];
  enchantMods?: ModLine[];
  craftedMods?: ModLine[];
  desecratedMods?: ModLine[];
  fracturedMods?: ModLine[];
  icon?: string;
}

const FRAME_RARITY: Record<number, GearItem['rarity']> = { 0: 'Normal', 1: 'Magic', 2: 'Rare', 3: 'Unique' };

export function fromTradeItem(it: TradeItem, slot: GearSlot, itemClass?: string): GearItem {
  const defences: Defences = {};
  for (const p of it.properties ?? []) {
    const v = p.values?.[0]?.[0];
    if (v === undefined) continue;
    const d = parseDefenceProp(`${cleanLine(p.name)}: ${v}`);
    if (d) Object.assign(defences, d);
  }
  const levelReq = Number(
    (it.requirements ?? []).find((r) => /level/i.test(cleanLine(r.name)))?.values?.[0]?.[0],
  ) || undefined;
  const mods = [
    ...(it.enchantMods ?? []), ...(it.implicitMods ?? []), ...(it.runeMods ?? []),
    ...(it.fracturedMods ?? []), ...(it.explicitMods ?? []), ...(it.desecratedMods ?? []), ...(it.craftedMods ?? []),
  ].map(modText).filter(Boolean).map(cleanLine);
  const rarity = (it.rarity as GearItem['rarity']) ?? FRAME_RARITY[it.frameType ?? 2] ?? 'Rare';
  return finish({
    slot, name: it.name || it.typeLine, base: it.baseType ?? it.typeLine, rarity, itemClass,
    defences, mods, levelReq, icon: it.icon, source: 'trade', addedAt: Date.now(),
  });
}

/** Which defence types a base has ("es", "evasion", "armour"). */
export function defenceTypes(it: GearItem): ('es' | 'evasion' | 'armour')[] {
  const out: ('es' | 'evasion' | 'armour')[] = [];
  if (it.defences.es) out.push('es');
  if (it.defences.evasion) out.push('evasion');
  if (it.defences.armour) out.push('armour');
  return out;
}
