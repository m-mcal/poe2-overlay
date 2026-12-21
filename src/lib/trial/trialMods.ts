// Trial of Chaos modifiers and how safe each one is to take.
// Ratings from ConquestCapped's 1.0 tier list (12 Dec 2026):
// https://conquestcapped.com/guides/path-of-exile-2/trial-of-chaos-tier-list/
// Notes are our own short summaries.

export type TrialTier = 'S' | 'A' | 'B' | 'C' | 'D' | 'F';

export interface TrialMod {
  name: string;
  tier: TrialTier;
  note: string;
  /** Other spellings the game or OCR may show. */
  aliases?: string[];
}

export const TIER_LABEL: Record<TrialTier, string> = {
  S: 'Always take',
  A: 'Safe pick',
  B: 'Fine for most builds',
  C: 'Depends on build',
  D: 'Avoid unless you counter it',
  F: 'Never take',
};

/** Short word for the chip over the game. */
export const TIER_VERDICT: Record<TrialTier, string> = {
  S: 'Take',
  A: 'Take',
  B: 'OK',
  C: 'Maybe',
  D: 'Avoid',
  F: 'Avoid',
};

export const TIER_ORDER: TrialTier[] = ['S', 'A', 'B', 'C', 'D', 'F'];

export const TRIAL_MODS: TrialMod[] = [
  { name: 'Lethal Rare Monsters', tier: 'S', note: 'More loot, and boss rooms have no rares.' },

  { name: 'Shielding Monsters', tier: 'A', note: 'A little extra Energy Shield on monsters.' },
  { name: 'Prismatic Monsters', tier: 'A', note: 'Random elemental damage; barely matters with capped resists.' },
  { name: 'Unstoppable Monsters', tier: 'A', note: 'Less slow effect and 30-75% more stun threshold on monsters. Pin builds up against the same threshold.' },
  { name: 'Blood Globules', tier: 'A', note: 'Easy to dodge and rarely deadly.' },
  { name: 'Pyramid Beams', tier: 'A', note: 'Dodge through the lasers.' },
  { name: 'Temple Traps', tier: 'A', note: 'Minor if you watch where you walk.' },

  { name: 'Resistant Monsters', tier: 'B', note: 'Hurts elemental and chaos damage without penetration.' },
  { name: 'Lessened Reach', tier: 'B', note: 'Slower clear for area and projectile skills.' },
  { name: 'Drought', tier: 'B', note: 'Fewer flask and charm charges; the Well before bosses refills them.' },
  { name: 'Burning Turrets', tier: 'B', note: 'Fine with high fire resistance.' },
  { name: 'Shocking Turrets', tier: 'B', note: 'Fine with high lightning resistance.' },
  { name: 'Stormcaller Runes', tier: 'B', note: "Manageable if you don't stand on them." },
  { name: 'Heart Tethers', tier: 'B', note: 'Mostly annoying; charms help.' },
  { name: 'Entangling Monsters', tier: 'B', note: 'Slowing vines, worst for melee.' },

  { name: 'Chaotic Monsters', tier: 'C', note: 'Free with Chaos Inoculation, otherwise needs chaos resistance.' },
  { name: 'Toxic Monsters', tier: 'C', note: 'Free with Chaos Inoculation, otherwise bring antidote/staunching charms.' },
  { name: 'Random Projectiles', tier: 'C', note: 'Fine for melee and minions, deadly for projectile builds.' },
  { name: 'Deadly Monsters', tier: 'C', note: 'Risky for low-life builds.' },
  { name: 'Time Paradox', tier: 'C', note: 'Longer debuffs; harmless if you don\'t rely on buffs.' },
  { name: 'Monster Speed', tier: 'C', note: 'OK alone, dangerous with other boss buffs.' },
  { name: 'Stalking Shade', tier: 'C', note: 'Outrunnable early, but Ruin lasts the whole run.' },
  { name: 'Vaal Omnitect', tier: 'C', note: 'Easy in normal rooms; skip it before a boss.' },

  { name: 'Damaged Defences', tier: 'D', note: 'Devastating for Energy Shield builds.' },
  { name: 'Reduced Resistances', tier: 'D', note: 'Only safe with heavily overcapped resistances.' },
  { name: 'Escalating Damage Taken', tier: 'D', note: 'OK for fast clears, dangerous for slow ones.' },
  { name: 'Enraged Bosses', tier: 'D', note: 'Only if you kill bosses fast.' },
  { name: 'Impending Doom', tier: 'D', note: 'Stacks badly with boss mechanics.' },

  { name: 'Reduced Recovery', tier: 'F', note: 'Weaker defences, flasks and leech.' },
  { name: 'Volatile Fiends', tier: 'F', note: 'Pack deaths are common.' },
  { name: 'Petrification Statues', tier: 'F', note: 'Being petrified among monsters is usually fatal.' },
  { name: 'Occasional Impotence', tier: 'F', note: 'You periodically lose your damage, worst in boss rooms.' },
  { name: 'Wager of Mystery', tier: 'F', note: 'Never take (your call, 21 Dec).' },
  { name: 'Blood Mist', tier: 'F', note: 'Monsters are immune inside it; every room gets slow.' },
];

export interface BuildTraits {
  /** The build relies on Energy Shield. */
  es: boolean;
  /** Ratings set by hand on the Trial of Chaos list (name -> tier). */
  overrides?: Record<string, TrialTier>;
}

/** Starting hand-set ratings, used until the list is edited.
 *  Mark's build does much of its damage through pinning (21 Dec). */
export const DEFAULT_OVERRIDES: Record<string, TrialTier> = { 'Unstoppable Monsters': 'D' };

/** The rating for this build, with a reason when it differs from the list. */
export function ratingFor(mod: TrialMod, traits: BuildTraits): { tier: TrialTier; why?: string } {
  const own = traits.overrides?.[mod.name];
  if (own && own !== mod.tier) {
    return { tier: own, why: DEFAULT_OVERRIDES[mod.name] === own && mod.name === 'Unstoppable Monsters'
      ? 'Your build pins a lot, and this makes monsters much harder to pin.'
      : `You set this (list says ${mod.tier}).` };
  }
  if (traits.es && mod.name === 'Damaged Defences') {
    return { tier: 'F', why: 'Your build runs on Energy Shield.' };
  }
  return { tier: mod.tier };
}

// ---------------------------------------------------------------- matching

const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

const KEYS = TRIAL_MODS.flatMap((m) => [m.name, ...(m.aliases ?? [])].map((k) => ({ key: norm(k), mod: m })));

/** The modifier a line of on-screen text names, if any. Tolerates small OCR
 *  slips and extra words around the name (e.g. a tier suffix). */
export function findMod(text: string): TrialMod | null {
  const t = norm(text);
  if (t.length < 5) return null;
  for (const k of KEYS) if (t.includes(k.key)) return k.mod;
  let best: TrialMod | null = null;
  let bestD = Infinity;
  for (const k of KEYS) {
    const max = k.key.length >= 14 ? 2 : 1;
    // Compare against the start of the line too, for "Name II" style lines.
    for (const cand of [t, t.slice(0, k.key.length)]) {
      const d = editDistance(cand, k.key, max);
      if (d <= max && d < bestD) {
        bestD = d;
        best = k.mod;
      }
    }
  }
  return best;
}

export interface OcrLine { text: string; x: number; y: number; w: number; h: number }

export interface TrialRow {
  name: string;
  tier: TrialTier;
  note: string;
  why?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Modifiers on screen, each once (the first place it shows), best first. */
export function matchTrialLines(lines: OcrLine[], traits: BuildTraits): TrialRow[] {
  const seen = new Set<string>();
  const rows: TrialRow[] = [];
  for (const l of lines) {
    const mod = findMod(l.text);
    if (!mod || seen.has(mod.name)) continue;
    seen.add(mod.name);
    const r = ratingFor(mod, traits);
    rows.push({ name: mod.name, tier: r.tier, note: mod.note, why: r.why, x: l.x, y: l.y, w: l.w, h: l.h });
  }
  return sortRows(rows);
}

export function sortRows(rows: TrialRow[]): TrialRow[] {
  return rows.sort((a, b) => TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier));
}

/** Shared with the click-through layer over the game (TrialPicks.svelte). */
export const TRIAL_KEY = 'POE2OVERLAY_TRIAL_V1';
export const TRIAL_EVENT = 'trial-picks';

export interface TrialPayload {
  at: number;
  /** Modifier names on screen right now (e.g. the hovered icon's tooltip). */
  rows: TrialRow[];
  /** Every modifier read since the round panel opened, best first. */
  seen?: TrialRow[];
  /** The offered icons on the round panel, with what each was recognised as. */
  slots?: TrialSlot[];
  notice?: string;
}

export interface TrialSlot {
  x: number;
  y: number;
  r: number;
  /** Set once the icon is recognised (learned from an earlier hover). */
  name?: string;
  tier?: TrialTier;
}

// ---------------------------------------------------------------- icon pictures

/** Difference between two icon signatures (12x12 RGB averages), ignoring
 *  overall brightness. Same icon ~5-22, different icons ~45+. */
export function sigDistance(a: number[], b: number[]): number {
  if (a.length !== b.length || !a.length) return Infinity;
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let d = 0;
  for (let i = 0; i < n; i++) d += Math.abs(a[i] - ma - (b[i] - mb));
  return d / n;
}

const MATCH_MAX = 32;
const MATCH_GAP = 12;

/** Which learned modifier an icon picture is, if it's a clear match. */
export function recogniseIcon(sig: number[], library: Record<string, number[][]>): string | null {
  let best: string | null = null;
  let bestD = Infinity;
  let second = Infinity;
  for (const [name, sigs] of Object.entries(library)) {
    const d = Math.min(...sigs.map((s) => sigDistance(sig, s)));
    if (d < bestD) {
      second = bestD;
      bestD = d;
      best = name;
    } else if (d < second) second = d;
  }
  return best && bestD <= MATCH_MAX && second - bestD >= MATCH_GAP ? best : null;
}
