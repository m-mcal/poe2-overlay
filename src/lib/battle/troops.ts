// Conquerors of Wraeclast troops (1.0.0c): stats per unit, tags and bonuses.
// Sources (25 Dec 2026): poe2conquerors.com/troops, conquestcapped.com
// stronghold-troops, and the troop cards on poe2db.tw for elemental weaknesses.

export type Element = 'fire' | 'cold' | 'lightning' | 'unholy';
export type Tag = 'human' | 'beast' | 'undead' | 'gargantuan' | 'lightweight' | 'vampiric';

export interface Troop {
  name: string;
  power: number;
  life: number;
  damage: number;
  ranged: boolean;
  tags: Tag[];
  /** Damage type when it isn't physical. */
  element?: Element;
  weak?: Element[];
  resist?: Element[];
  /** Deals 100% more damage to troops with this tag. */
  versus?: Tag;
  /** 75% less damage taken from ranged troops. */
  shield?: boolean;
  /** Share of physical damage it ignores. */
  physLess?: number;
  hitsTwice?: boolean;
  /** Shoots the enemy's back line first. */
  backline?: boolean;
  /** What it gives adjacent troops: beside it, or directly behind or ahead. */
  beside?: 'endurance' | 'heal' | 'fire' | 'lightning';
  /** What it gives the troop sharing its column. */
  aligned?: 'inspired';
  /** What it gives the troop in front of it. */
  ahead?: 'invigorated' | 'intangible';
  daze?: 'close' | 'distant';
  noDaze?: boolean;
  /** Enemies next to it can't use their shields. */
  noBlock?: boolean;
  /** Twice the life and damage with nobody beside it. */
  loner?: boolean;
}

type Extra = Partial<Omit<Troop, 'name' | 'power' | 'life' | 'damage' | 'ranged' | 'tags'>>;

/** kind: letters h/b/u/g/l/v = tags, R = ranged, M = melee. */
function t(name: string, power: number, life: number, damage: number, kind: string, extra: Extra = {}): Troop {
  const tags: Tag[] = [];
  if (kind.includes('h')) tags.push('human');
  if (kind.includes('b')) tags.push('beast');
  if (kind.includes('u')) tags.push('undead');
  if (kind.includes('g')) tags.push('gargantuan');
  if (kind.includes('l')) tags.push('lightweight');
  if (kind.includes('v')) tags.push('vampiric');
  return { name, power, life, damage, ranged: kind.includes('R'), tags, ...extra };
}

const F: Extra = { weak: ['fire'] };
const L: Extra = { weak: ['lightning'] };

export const TROOPS: Troop[] = [
  // Campaign and neutral
  t('Azak Spearfighter', 7, 611, 57, 'hM', { ...F, versus: 'gargantuan' }),
  t('Azak Throatcutter', 3, 336, 27, 'hM', F),
  t('Azak Mauler', 11, 1360, 95, 'hgM', F),
  t('Azak Shaman', 7, 184, 21, 'hR', { ...F, beside: 'fire' }),
  t('Elephant Tortoise', 32, 3392, 120, 'bgM', { ...L, versus: 'lightweight' }),
  t('Quadrilla', 10, 816, 87, 'bM', { ...L, noBlock: true }),
  t('Lost Men Brute', 6, 789, 38, 'hM', { ...F, shield: true }),
  t('Lost Men Zealot', 7, 184, 14, 'hR', { ...F, element: 'lightning', beside: 'lightning' }),
  t('Drudge Osseodon', 12, 2368, 76, 'bgM', L),
  t('Wardrum Kin', 9, 144, 8, 'lM', { aligned: 'inspired' }),
  t('Shaman Kin', 5, 128, 13, 'lR', { element: 'lightning' }),
  t('Feral Kin', 2, 288, 8, 'lM', { hitsTwice: true }),
  t('Subdued Behemoth', 18, 1216, 37, 'bgM', L),
  t('Gargoyle Demon', 8, 825, 42, 'M', { weak: ['fire', 'cold', 'lightning'], physLess: 0.5, shield: true }),
  t('Spined Necromancer', 6, 672, 54, 'M', { element: 'unholy' }),
  t('Gemling Sniper', 9, 144, 18, 'hR', { ...F, backline: true }),
  t('Gemling Shieldbearer', 11, 2038, 42, 'hM', { ...F, shield: true }),
  t('Faithful Archer', 9, 144, 24, 'hR', { ...F, element: 'fire' }),
  t('Righteous Axewielder', 9, 672, 61, 'hM', { ...F, element: 'fire' }),
  t('Twilight Order Priest', 7, 1168, 17, 'hR', { ...F, beside: 'heal' }),
  t('Twilight Order Officer', 8, 736, 52, 'hM', { ...F, beside: 'endurance' }),
  t('Twilight Order Soldier', 6, 533, 50, 'hM', { ...F, shield: true }),

  // Ezomyte
  t('Ezomyte Soldier', 4, 512, 26, 'hM', { ...F, shield: true }),
  t('Ezomyte Champion', 8, 1024, 52, 'hM', { ...F, shield: true }),
  t('Ezomyte Sharpshooter', 4, 160, 10, 'hR', { ...F, element: 'fire' }),
  t('Hedge Knight', 8, 608, 54, 'hM', { ...F, versus: 'undead' }),
  t('Royal Knight', 12, 912, 73, 'hM', { ...F, versus: 'undead', resist: ['unholy'] }),
  t('Ezomyte Longbowman', 9, 144, 12, 'hR', { ...F, element: 'fire', backline: true }),
  t('Cultist Archer', 7, 64, 19, 'hlR', { ...F, versus: 'beast' }),
  t('Ezomyte Cleaver', 6, 736, 52, 'hM', F),
  t('Adventurer', 9, 1208, 56, 'hM', { ...F, beside: 'endurance' }),
  t('Iron Thaumaturgist', 8, 176, 21, 'hR', { ...F, element: 'fire' }),
  t('Iron Pyromancer', 13, 298, 33, 'hR', { element: 'fire', resist: ['fire'] }),
  t('Seraph of Blind Devotion', 40, 9000, 200, 'M', { beside: 'endurance' }),
  t('Skeleton Spriggan', 6, 192, 23, 'R', { ...F, beside: 'heal' }),
  t('Druidic Spriggans', 9, 192, 35, 'R', { ...F, beside: 'heal' }),
  t('Cultist Witch', 6, 96, 24, 'hR', F),
  t('Cultist Soothsayer', 10, 128, 32, 'hR', { ...F, ahead: 'invigorated' }),

  // Maraketh
  t('Faridun Spearwoman', 5, 464, 32, 'hlM', { ...F, versus: 'beast' }),
  t('Faridun Javelineer', 5, 464, 24, 'hM', F),
  t('Faridun Impaler', 11, 752, 76, 'hM', { ...F, element: 'lightning' }),
  t('Faridun Heavy Infantry', 7, 1163, 33, 'hM', { ...F, shield: true }),
  t('Faridun Swordsman', 6, 352, 32, 'hM', { ...F, hitsTwice: true }),
  t('Faridun Butcher', 13, 400, 100, 'hM', { ...F, versus: 'human' }),
  t('Faridun Corpse Strider', 21, 2448, 62, 'uM', { element: 'lightning' }),
  t('Faridun Tormentor', 7, 80, 10, 'uR', { element: 'unholy', daze: 'distant' }),
  t('Faridun Plaguebringer', 11, 144, 18, 'uR', { element: 'unholy', daze: 'distant' }),
  t('Serpent Clan', 6, 704, 28, 'bM', { ...L, daze: 'close' }),
  t('Bewitching Serpent', 11, 1360, 70, 'bM', { ...L, daze: 'close' }),
  t('Chained Chimera', 31, 4912, 78, 'bgM', { ...L, element: 'fire', hitsTwice: true }),

  // Karui
  t('Tasalio Trawler', 7, 592, 46, 'hM', { ...F, element: 'cold', versus: 'beast' }),
  t('Honoured Warmaster', 13, 1568, 89, 'M', { resist: ['lightning'] }),
  t('Spearfisher', 7, 304, 26, 'hM', { ...F, versus: 'beast' }),
  t('Jade Spearwoman', 15, 587, 80, 'M', { resist: ['lightning'] }),
  t('Karui Warrior', 6, 1376, 32, 'hM', F),
  t('Jade Warrior', 11, 1995, 44, 'M', { resist: ['lightning'] }),
  t('Ancestral Hornbearer', 7, 720, 40, 'hM', { ...F, aligned: 'inspired' }),
  t('Ancestral Warrior', 9, 1760, 45, 'hM', { ...F, noBlock: true }),
  t('Blackbark Demolisher', 16, 2928, 64, 'M', { element: 'fire', noBlock: true }),
  t('Ancestral Channeler', 8, 224, 31, 'R', { weak: ['fire', 'cold', 'lightning'], element: 'cold', physLess: 0.9 }),
  t('Ancestral Guide', 14, 480, 45, 'R', { weak: ['fire', 'cold', 'lightning'], element: 'cold', physLess: 0.9, ahead: 'intangible' }),
  t('Primal Spirit', 10, 1560, 70, 'bM', { ...L, noDaze: true }),
  t('Ngamahu Ravager', 16, 1880, 90, 'bM', { ...L, element: 'fire', noDaze: true }),
  t('Ngamahu Devastator', 26, 1936, 152, 'bM', { ...L, element: 'fire', resist: ['fire'], noDaze: true }),

  // Sanguar
  t('Skulking Ghoul', 1, 144, 8, 'uvM'),
  t('Winged Horror', 4, 64, 16, 'uvR', { element: 'lightning' }),
  t('Blood Horde', 7, 1392, 44, 'uvM'),
  t('Blood Army', 14, 2304, 103, 'uvM'),
  t('Sanguar Chimera', 36, 3600, 125, 'uvM', { loner: true }),
  t('Bloodbound Archer', 13, 160, 40, 'uvR'),
  t('Execratus Poleaxe', 7, 328, 21, 'uvM'),
  t('Bloodbound Axewielder', 13, 1616, 280, 'uvM'),
  t('Bloodbound Priest', 15, 2160, 40, 'uvR'),
  t('Bloodbound Officer', 10, 1664, 48, 'uvM', { beside: 'endurance' }),
  t('Bloodbound Retinue', 15, 2800, 100, 'uvM', { beside: 'endurance' }),
  t('Bloodbound Soldier', 6, 918, 32, 'uvM', { shield: true }),
  t('Wyvern Bat', 25, 2816, 87, 'uvM', { daze: 'close' }),
];

const BY_NAME = new Map(TROOPS.map((x) => [x.name, x]));
export const troopByName = (name: string): Troop | undefined => BY_NAME.get(name);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    prev = cur;
  }
  return prev[b.length];
}

const KEYS = TROOPS.map((x) => ({ key: norm(x.name), troop: x }));

/** Whether a card's Power fits a troop: base, Veteran (+50%) or Elite (+100%).
 *  Gives the strength multiplier, or null when it belongs to another troop. */
export function rankFor(troop: Troop, power: number): number | null {
  return [1, 1.5, 2].find((m) => Math.abs(troop.power * m - power) <= (m === 1 ? 0 : 0.5)) ?? null;
}

/** The troop a tooltip title names. Allows small OCR slips and a short extra
 *  word around the name (a rank such as "Veteran", or a misread icon). */
export function findTroop(text: string): Troop | null {
  const s = norm(text);
  if (s.length < 7 || s.length > 40) return null;
  const inside = KEYS.filter((k) => s.includes(k.key) && s.length - k.key.length <= 9);
  if (inside.length) return inside.sort((a, b) => b.key.length - a.key.length)[0].troop;
  let best: Troop | null = null;
  let bestD = Infinity;
  for (const k of KEYS) {
    if (Math.abs(k.key.length - s.length) > 2) continue;
    const d = editDistance(s, k.key);
    if (d < bestD) {
      bestD = d;
      best = k.troop;
    }
  }
  return best && bestD <= (s.length >= 12 ? 2 : 1) ? best : null;
}
