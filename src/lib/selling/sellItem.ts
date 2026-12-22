// Pure helpers for the Selling tab: turn a listed item's trade-site JSON back
// into the text the in-game copy would give (so the Alt+D price-check parser
// can build the same search), and decide whether an asking price should move.
import type { RawTradeItem } from '#lib/publicStash.js';
import { cleanLine } from '#lib/gear/stats.js';

export type SellKind = 'stack' | 'unique' | 'rare' | 'magic' | 'other';

const RARITY: Record<number, string> = { 0: 'Normal', 1: 'Magic', 2: 'Rare', 3: 'Unique' };

/** What kind of pricing an item needs: poe.ninja for stackables, trade search for gear. */
export function sellKind(it: RawTradeItem): SellKind {
  switch (it.frameType) {
    case 3: return 'unique';
    case 2: return 'rare';
    case 1: return 'magic';
    case 0: return 'other';
    default: return 'stack';
  }
}

const SEP = '--------';

/**
 * Item text in the in-game Ctrl+Alt+C shape that parseItem() reads:
 * class/rarity/name/base, properties, item level, then mods under
 * "{ Implicit Modifier }" / "{ Prefix Modifier }" / "{ Unique Modifier }" headers.
 * Returns null when the item class isn't known (the search needs it).
 */
export function tradeItemToText(it: RawTradeItem, itemClass: string | undefined): string | null {
  if (!itemClass) return null;
  const rarity = RARITY[it.frameType];
  if (!rarity) return null;
  const base = it.baseType ?? it.typeLine;
  const out: string[] = [`Item Class: ${itemClass}`, `Rarity: ${rarity}`];
  if ((rarity === 'Rare' || rarity === 'Unique') && it.name) out.push(it.name, base);
  else out.push(it.typeLine);
  out.push(SEP);

  const props: string[] = [];
  for (const p of it.properties ?? []) {
    const name = cleanLine(p.name);
    const v = p.values?.[0]?.[0];
    if (!name || v === undefined) continue;
    // Elemental damage lists every element: "Elemental Damage: 5-10, 3-40".
    const val = name === 'Elemental Damage' ? p.values.map((x) => x[0]).join(', ') : v;
    props.push(`${name}: ${val}`);
  }
  if (props.length) out.push(...props, SEP);
  if (it.ilvl) out.push(`Item Level: ${it.ilvl}`, SEP);

  const mods = (list: string[] | undefined) => (list ?? []).map(cleanLine).filter(Boolean);
  const implicit = mods(it.implicitMods);
  if (implicit.length) {
    for (const m of implicit) out.push('{ Implicit Modifier }', m);
    out.push(SEP);
  }
  const header = rarity === 'Unique' ? '{ Unique Modifier }' : '{ Prefix Modifier }';
  const blocks: string[] = [];
  for (const m of mods(it.fracturedMods)) blocks.push('{ Fractured Prefix Modifier }', m);
  for (const m of [...mods(it.explicitMods), ...mods(it.desecratedMods)]) blocks.push(header, m);
  if (blocks.length) out.push(...blocks, SEP);
  if (it.identified === false) out.push('Unidentified', SEP);
  if (it.corrupted) out.push('Corrupted', SEP);
  return out.join('\n');
}

/** Same account? Trade shows "Name#1234"; people often type it without the number or in other case. */
export function sameAccount(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const norm = (s: string) => s.trim().toLowerCase();
  const tagged = (s: string) => /#\d+$/.test(s.trim());
  if (tagged(a) && tagged(b)) return norm(a) === norm(b);
  const strip = (s: string) => norm(s).replace(/#\d+$/, '');
  return strip(a) === strip(b);
}

export interface MarketCheck {
  /** Epoch ms of the check. */
  at: number;
  /** What the item sells for, in divines (null when nothing comparable was found). */
  marketDiv: number | null;
  /** Cheapest competing listing, in divines. */
  cheapestDiv?: number;
  /** The next few listings' average, when the cheapest is far below them (a mistake or bait). */
  nextDiv?: number;
  /** How many other sellers' listings the estimate came from (0 for poe.ninja). */
  others: number;
  source: 'ninja' | 'trade';
  /** Trade search id, for "open on trade site". */
  searchId?: string;
  error?: string;
}

export type Advice = 'lower' | 'raise' | 'ok' | 'unsure' | 'pending';

export interface Verdict {
  advice: Advice;
  /** Suggested new price per item, in divines, for lower/raise. */
  suggestDiv?: number;
  /** One short reason, shown under the row. */
  why: string;
}

/** Asking more than this × market: it probably won't sell. */
export const TOO_HIGH = 1.2;
/** Asking less than this × market: money left on the table. */
export const TOO_LOW = 0.8;
/**
 * Gear is priced like Exiled Exchange 2 (the item's own stats, rolls from 10%
 * under) and the answer is the cheapest matching listing from someone else.
 * Asking more than this × that listing means you're not the cheapest.
 */
export const OVER_CHEAPEST = 1.05;

/**
 * Should this asking price move? Gear compares with the cheapest matching
 * listing from another seller; stackables with poe.ninja's price.
 */
export function verdict(askDiv: number | null, check: MarketCheck | undefined): Verdict {
  if (!check) return { advice: 'pending', why: 'Not checked yet.' };
  if (check.error) return { advice: 'unsure', why: check.error };
  if (askDiv === null) return { advice: 'unsure', why: "Can't convert your asking currency to divines." };
  const m = check.marketDiv;
  if (m === null || m <= 0) {
    return { advice: 'unsure', why: 'Nobody else is listing one like it. Price it by feel, or loosen the search on the trade site.' };
  }
  const trade = check.source === 'trade';
  const what = trade ? 'the cheapest matching listing' : "poe.ninja's price";
  const ratio = askDiv / m;
  if (ratio > (trade ? OVER_CHEAPEST : TOO_HIGH)) {
    return { advice: 'lower', suggestDiv: m, why: `${Math.round((ratio - 1) * 100)}% above ${what}.` };
  }
  if (ratio < TOO_LOW) {
    return { advice: 'raise', suggestDiv: m, why: `${Math.round((1 - ratio) * 100)}% below ${what}.` };
  }
  return { advice: 'ok', why: trade ? 'At or near the cheapest matching listing.' : "In line with poe.ninja's price." };
}

/**
 * A price someone would type: exalted below ~1 divine, else divine.
 * Exalted rounds to 2 significant figures, divine to 0.5 under 10, whole above.
 */
/** The cheapest is this far under the next ones: worth a warning. */
export const LOW_OUTLIER = 0.7;

/** Average of the 2nd-3rd cheapest when the cheapest sits well below them, else undefined. */
export function outlierNext(sortedDiv: number[]): number | undefined {
  if (sortedDiv.length < 2) return undefined;
  const next = sortedDiv.slice(1, 3);
  const avg = next.reduce((s, v) => s + v, 0) / next.length;
  return sortedDiv[0] < avg * LOW_OUTLIER ? avg : undefined;
}

export function nicePrice(div: number, exPerDiv: number): { amount: number; currency: 'exalted' | 'divine' } {
  if (exPerDiv > 0 && div * exPerDiv < exPerDiv * 0.95) {
    const ex = div * exPerDiv;
    const p = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(ex, 1))) - 1);
    return { amount: Math.max(1, Math.round(ex / p) * p), currency: 'exalted' };
  }
  if (div < 10) return { amount: Math.max(1, Math.round(div * 2) / 2), currency: 'divine' };
  return { amount: Math.round(div), currency: 'divine' };
}
