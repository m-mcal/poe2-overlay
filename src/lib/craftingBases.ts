// White bases the loot filter highlights: Mark's own crafting bases and other
// bases selling for more than 2 chaos. data/crafting-bases.json is written from
// the filter and the day's trade prices by the daily price run and fetched from
// GitHub, so a price update needs no new app version. The bundled copy is the
// offline fallback.
import { persistGet, persistSet } from '#lib/persist.js';
import bundled from '../../data/crafting-bases.json';

export type Rgb = number[];
export interface LabelStyle {
  text: Rgb;
  border: Rgb;
  bg: Rgb;
}
export interface CraftBase {
  name: string;
  /** Item level the price is for, and from which the filter shows it in full. */
  ilvl: number;
  /** Lower item level the filter still shows with a smaller label. */
  budgetIlvl?: number | null;
  /** Median of the ten cheapest listings, in exalted; null = too few listed. */
  ex: number | null;
}
export interface CraftBases {
  /** ISO time of the price pull, or only its date. */
  updated: string;
  divEx: number;
  chaosEx: number;
  minChaos: number;
  styles: { own: LabelStyle | null; sells: LabelStyle | null };
  own: CraftBase[];
  sells: CraftBase[];
}

const URL = 'https://raw.githubusercontent.com/m-mcal/poe2-overlay/main/data/crafting-bases.json';
const CACHE_KEY = 'POE2OVERLAY_CRAFTING_BASES_V1';

const isBase = (b: CraftBase) =>
  !!b && typeof b.name === 'string' && typeof b.ilvl === 'number' && (b.ex === null || typeof b.ex === 'number');

function valid(v: CraftBases | null): v is CraftBases {
  return (
    !!v &&
    !Number.isNaN(Date.parse(v.updated)) &&
    v.chaosEx > 0 &&
    typeof v.minChaos === 'number' &&
    !!v.styles &&
    Array.isArray(v.own) &&
    Array.isArray(v.sells) &&
    [...v.own, ...v.sells].every(isBase)
  );
}

const newer = (a: CraftBases, b: CraftBases) => (Date.parse(a.updated) > Date.parse(b.updated) ? a : b);

export const BUNDLED_BASES = bundled as CraftBases;

/** The last fetched list, or the bundled one if that's newer (fresh install or app update). */
export async function cachedBases(): Promise<CraftBases> {
  try {
    const v = JSON.parse((await persistGet(CACHE_KEY)) ?? 'null') as CraftBases | null;
    if (valid(v)) return newer(v, BUNDLED_BASES);
  } catch {
    /* ignore corrupt cache */
  }
  return BUNDLED_BASES;
}

/** The current list from GitHub, or null when it can't be reached. */
export async function fetchBases(): Promise<CraftBases | null> {
  try {
    const res = await fetch(`${URL}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const v = (await res.json()) as CraftBases;
    if (!valid(v)) return null;
    await persistSet(CACHE_KEY, JSON.stringify(v));
    return v;
  } catch {
    return null;
  }
}
