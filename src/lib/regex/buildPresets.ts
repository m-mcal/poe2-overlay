// Ready-made stash/vendor searches for Mark's Plant Oracle (Energy Shield,
// endgame wand + focus). Shown on the Stash tab's "Quick" view as one-click
// copy buttons. Roll thresholds follow the 1.0 guides (ConquestCapped, Ninth
// Sky); they haven't been checked against every in-game roll range.

export interface RegexPreset {
  id: string;
  name: string;
  hint: string;
  regex: string;
}

/** Prepended (with a space, so both must match) when "Item level 75+" is on. */
export const ENDGAME_ILVL = '"item level: (7[5-9]|8\\d)"';

export const PLANT_ORACLE_PRESETS: RegexPreset[] = [
  {
    id: 'wand',
    name: 'Wand upgrade',
    hint: '+2/+3 spell levels, 50%+ spell damage, 20%+ cast speed, extra lightning, spell crit',
    regex: '"\\+[23] to level of all (ph.* )?spell|([5-9]\\d|1\\d\\d)% increased spell d|[2-4]\\d% increased cast|as extra|crit.*spell"',
  },
  {
    id: 'focus',
    name: 'Focus upgrade',
    hint: 'Spell levels, 40%+ spell damage, Energy Shield, spell crit',
    regex: '"to level of all (ph.* )?spell|([4-9]\\d|1\\d\\d)% increased spell d|y sh|crit.*spell"',
  },
  {
    id: 'armour',
    name: 'ES armour, rings, belt',
    hint: 'Energy Shield, 70+ life, 30%+ resistances, Spirit',
    regex: '"y sh|([7-9]\\d|1\\d\\d) to maximum life|[3-5]\\d%.*resis|o spi"',
  },
  {
    id: 'res',
    name: 'Resistances',
    hint: 'Any resistance, for patching a gap',
    regex: '"resis"',
  },
  {
    id: 'boots',
    name: 'Boots: movement speed',
    hint: '20%+ movement speed',
    regex: '"[2-3]\\d% increased move"',
  },
  {
    id: 'jewels',
    name: 'Jewels',
    hint: 'Spell damage, plant skills, cast speed, spell crit',
    regex: '"spell d|plant|cast sp|crit.*spell"',
  },
  {
    id: 'bases',
    name: 'Crafting bases',
    hint: 'White or magic items, item level 80+',
    regex: '"rarity: (normal|magic)" "item level: 8\\d"',
  },
];

/** The text to paste: the preset, with the item level filter in front if asked. */
export function presetText(p: RegexPreset, endgameOnly: boolean): string {
  // Crafting bases already filter on item level.
  if (!endgameOnly || p.id === 'bases') return p.regex;
  return `${ENDGAME_ILVL} ${p.regex}`;
}
