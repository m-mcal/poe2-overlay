// Price-check behaviour modelled on Exiled Exchange 2 (github.com/Kvan7/exiled-exchange-2):
// - poe.ninja values are shown in exalted below ~1 divine, in divine above
//   (EE2's autoCurrency), so cheap uniques no longer read "0 divine";
// - uniques get the poe.ninja estimate AND a live trade search, with their
//   unique mods off by default (EE2 only searches name + base for uniques);
// - rare mods search from 10% below the item's roll, and resistances are
//   folded into "total resistance" pseudo stats, like EE2's default preset;
// - listings from the same seller at the same price are collapsed, so one
//   person listing 10 copies can't fill the table (EE2's groupedResults).
import { coreRates, currencyById, overviews, uniqueVariants, type OverviewPrice } from './overviews.js';
import { mods } from './mods.js';
import type { Item, ItemMod } from './types.js';

export type Cur = 'exalted' | 'divine' | 'chaos';

export interface Money {
  amount: number;
  currency: Cur;
}

/** Exalted per divine (poe.ninja), 0 when not loaded yet. */
export const exPerDiv = () => coreRates.exalted || overviews['Divine Orb']?.prices.exalted || 0;

/**
 * EE2's autoCurrency: a value in divines shown in exalted until it is worth
 * ~0.94 divine, then in divine (snapping 0.94–1.06 to exactly 1).
 */
export function autoCurrency(divines: number): Money {
  const rate = exPerDiv();
  if (!rate) return { amount: divines, currency: 'divine' };
  const ex = divines * rate;
  if (ex > rate * 0.94) {
    return { amount: ex < rate * 1.06 ? 1 : divines, currency: 'divine' };
  }
  return { amount: ex, currency: 'exalted' };
}

/** EE2's displayRounding: one decimal under 10, whole numbers above; never "0" for a real price. */
export function displayAmount(v: number): string {
  const a = Math.abs(v);
  if (a === 0) return '0';
  if (a < 0.1) return Number(v.toPrecision(1)).toString();
  if (a < 10) return Number(v.toFixed(1)).toString();
  if (a >= 10_000) return `${Number((v / 1000).toFixed(1))}k`;
  return Math.round(v).toString();
}

/** Value of `amount` of a trade-site currency id, in divines (undefined if poe.ninja doesn't know it). */
export function toDivines(amount: number, currency: string): number | undefined {
  if (currency === 'divine') return amount;
  const rate = exPerDiv();
  if (currency === 'exalted' && rate) return amount / rate;
  if (currency === 'chaos' && coreRates.chaos) return amount / coreRates.chaos;
  const o = currencyById[currency];
  return o && o.prices.divine ? amount * o.prices.divine : undefined;
}

export interface NinjaEstimate {
  price: Money;
  /** % over the last 7 days */
  change?: number;
  listingCount?: number;
  /** e.g. "Runemastered" copy, when the item matched one */
  variant?: string;
  /** whole stack, for stackable items */
  stack?: Money;
}

/** Pick the poe.ninja line for this item (unique variant aware) and express it like EE2 does. */
export function ninjaEstimate(item: Item): NinjaEstimate | null {
  const name = item.name?.value;
  if (!name) return null;
  const rarity = item.TypeFilters.filters.rarity?.value;
  let o: OverviewPrice | undefined;
  if (rarity === 'Unique') {
    const base = item.type?.value ?? '';
    const corrupted = !!item.MiscFilters.filters.corrupted?.value;
    const all = Object.entries(uniqueVariants)
      .filter(([k]) => k.startsWith(`${name}|`))
      .flatMap(([, v]) => v);
    const exact = all.filter((v) => v.base === base);
    const pool = exact.length ? exact : all.filter((v) => !/^Runemastered /.test(v.base));
    const pick = (list: OverviewPrice[]) =>
      [...list].sort((a, b) => (b.listingCount ?? 0) - (a.listingCount ?? 0))[0];
    o = pick(pool.filter((v) => !!v.corrupted === corrupted)) ?? pick(pool) ?? pick(all);
    if (!o) return null;
    return {
      price: autoCurrency(o.prices.divine),
      change: o.change,
      listingCount: o.listingCount,
      variant: o.base !== base ? o.base : undefined,
    };
  }
  o = overviews[name];
  if (!o || !o.prices.divine) return null;
  const qty = item.quantity ?? 1;
  return {
    price: autoCurrency(o.prices.divine),
    change: o.change,
    stack: qty > 1 ? autoCurrency(o.prices.divine * qty) : undefined,
  };
}

/** Currency-like items (poe.ninja exchange) don't need a trade search; gear does. */
export function isExchangeItem(item: Item): boolean {
  const name = item.name?.value;
  return !!name && item.TypeFilters.filters.rarity?.value !== 'Unique' && !!overviews[name] && !overviews[name].base;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Qutm's parser stores weapon damage as per-hit averages; multiply by attacks
 * per second and add a combined DPS filter (off by default).
 */
export function applyDps(it: Item): Item {
  const ef = it.EquipmentFilters.filters;
  if (!ef.pdps && !ef.edps) return it;
  const aps = ef.aps?.value.min ?? 0;
  if (ef.pdps) ef.pdps.value.min = round2((ef.pdps.value.min ?? 0) * aps);
  if (ef.edps) ef.edps.value.min = round2((ef.edps.value.min ?? 0) * aps);
  const dps = (ef.pdps?.value.min ?? 0) + (ef.edps?.value.min ?? 0);
  ef.dps = { value: { min: round2(dps) }, disabled: true };
  return it;
}

// ---- search defaults (EE2's default preset) ----

const RES_ELEMENTS: Record<string, { ele: number; chaos: boolean }> = {
  '#% to all Elemental Resistances': { ele: 3, chaos: false },
  '#% to All Resistances': { ele: 3, chaos: true },
  '#% to Fire Resistance': { ele: 1, chaos: false },
  '#% to Cold Resistance': { ele: 1, chaos: false },
  '#% to Lightning Resistance': { ele: 1, chaos: false },
  '#% to Fire and Lightning Resistances': { ele: 2, chaos: false },
  '#% to Fire and Cold Resistances': { ele: 2, chaos: false },
  '#% to Cold and Lightning Resistances': { ele: 2, chaos: false },
  '#% to Chaos Resistance': { ele: 0, chaos: true },
  '#% to Fire and Chaos Resistances': { ele: 1, chaos: true },
  '#% to Cold and Chaos Resistances': { ele: 1, chaos: true },
  '#% to Lightning and Chaos Resistances': { ele: 1, chaos: true },
};

const norm = (t: string) => t.replace(/^\+/, '').trim();

const pseudoId = (text: string, fallback: string) => mods['pseudo']?.[text] ?? mods['pseudo']?.[`+${text}`] ?? fallback;

/** Search from this % below the item's own roll (EE2 default searchStatRange = 10). */
export const STAT_RANGE = 10;

function loosen(m: ItemMod) {
  m.value ??= m.min;
  if (m.min !== undefined && m.min > 0) m.min = Math.floor(m.min * (1 - STAT_RANGE / 100));
}

/**
 * Apply EE2-style defaults to a freshly parsed item, in place:
 * uniques search by name/base only; rares search 10% under their rolls with
 * resistances summed into pseudo totals.
 */
export function applySearchDefaults(item: Item): Item {
  const rarity = item.TypeFilters.filters.rarity?.value;
  const eq = item.EquipmentFilters.filters;
  if (rarity === 'Unique') {
    for (const m of [...item.explicit, ...item.implicit]) m.disabled = true;
    // Defences/DPS on a unique follow its rolls and quality; EE2 leaves them
    // off so the search finds every copy. Tick them back on to narrow down.
    for (const f of Object.values(eq)) if (f) f.disabled = true;
    return item;
  }
  if (rarity !== 'Rare' && rarity !== 'Magic') return item;
  for (const k of ['ar', 'ev', 'es', 'ward', 'dps', 'pdps', 'edps', 'spirit'] as const) {
    const f = eq[k];
    if (f?.value.min !== undefined && f.value.min > 0) f.value.min = Math.floor(f.value.min * (1 - STAT_RANGE / 100));
  }

  let ele = 0;
  let chaos = 0;
  let anyRes = false;
  const enabledRes: ItemMod[] = [];
  for (const m of [...item.implicit, ...item.explicit]) {
    const r = RES_ELEMENTS[norm(m.mod)];
    if (r && m.min !== undefined) {
      anyRes = true;
      ele += r.ele * m.min;
      if (r.chaos) chaos += m.min;
      if (!m.disabled) enabledRes.push(m);
    }
  }
  for (const m of [...item.implicit, ...item.explicit]) loosen(m);

  if (anyRes) {
    // Replace the separate resistance mods with totals, so a 40% fire/cold
    // item matches 40% cold/lightning too. Ticking a single resistance back
    // on still works.
    for (const m of enabledRes) m.disabled = true;
    const add: ItemMod[] = [];
    if (ele > 0) {
      add.push({
        id: pseudoId('#% total Elemental Resistance', 'pseudo.pseudo_total_elemental_resistance'),
        mod: '#% total Elemental Resistance',
        value: ele,
        min: Math.floor(ele * (1 - STAT_RANGE / 100)),
        disabled: false,
      });
    }
    if (chaos > 0) {
      add.push({
        id: pseudoId('#% total to Chaos Resistance', 'pseudo.pseudo_total_chaos_resistance'),
        mod: '#% total to Chaos Resistance',
        value: chaos,
        min: Math.floor(chaos * (1 - STAT_RANGE / 100)),
        disabled: false,
      });
    }
    item.pseudo = add;
  }
  return item;
}

// ---- listings ----

export interface Listing {
  amount: number;
  currency: string;
  listed: string;
  account?: string;
  /** listing has an Instant Buyout (securable) */
  instant?: boolean;
  online?: 'online' | 'afk' | 'offline';
  /** price in divines (via poe.ninja), when known */
  divines?: number;
  ilvl?: number;
  corrupted?: boolean;
}

export type GroupedListing = Listing & { times: number };

/** EE2's groupedResults: one row per seller+price, also folding a seller's back-to-back listings. */
export function groupListings(list: Listing[]): GroupedListing[] {
  const out: GroupedListing[] = [];
  for (const r of list) {
    const hit = out.find(
      (a, idx) =>
        a.account && a.account === r.account &&
        ((a.currency === r.currency && a.amount === r.amount) || out.length - idx <= 2),
    );
    if (hit) hit.times += 1;
    else out.push({ ...r, times: 1 });
  }
  return out;
}

/** EE2's "likely price fixed" check: a full page where few listings ask for ex/div/chaos. */
export function likelyPriceFixed(rows: GroupedListing[]): boolean {
  if (rows.length <= 15) return false;
  return rows.filter((r) => /chaos|exalted|divine/i.test(r.currency)).length < 5;
}

/** Rough "what it sells for": the cheapest real-currency rows, skipping the lone bait listing. */
export function suggestedPrice(rows: GroupedListing[]): Money | null {
  const vals = rows.map((r) => r.divines).filter((v): v is number => v !== undefined && v > 0);
  if (!vals.length) return null;
  vals.sort((a, b) => a - b);
  // With 4+ sellers, ignore the cheapest one (often a mistake or bait) and
  // average the next few, like reading the top of EE2's table by eye.
  const slice = vals.length >= 4 ? vals.slice(1, 4) : vals.slice(0, Math.min(3, vals.length));
  return autoCurrency(slice.reduce((s, v) => s + v, 0) / slice.length);
}
