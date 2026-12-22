// Upgrade finder. For each slot it asks the official trade site for items
// that score higher on the build's weights (a "weighted sum" search), within
// budget, wearable at your level and on a base with your defence type. Then
// it scores every listing against your whole set with resistances capped, and
// tries swapping 1, 2 or 3 pieces together so a resist gap can be spread over
// several cheaper items instead of one expensive one.
import { tradeHttp } from '#lib/price/tradeHttp.js';
import { ARMOUR_SLOTS, fromTradeItem, tradeCategory, type GearItem, type GearSlot, type TradeItem } from './items.js';
import { SLOT_CAPS, styleDefences, type BuildProfile } from './profiles.js';
import { evalStats, statDiff, unitWeight, type CharacterBase, type SetEval } from './score.js';
import { RES_KEYS, STATS, addStat, sumStats, type StatKey, type StatMap } from './stats.js';

const TRADE = 'https://www.pathofexile.com/api/trade2';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Candidate {
  /** Trade listing id. */
  id: string;
  slot: GearSlot;
  item: GearItem;
  price: { amount: number; currency: string };
  priceDiv: number;
  seller?: string;
  whisper?: string;
  searchId: string;
}

export interface Swap {
  picks: Candidate[];
  cost: number;
  before: SetEval;
  after: SetEval;
  gain: number;
  /** Gain as a share of the current set's score. */
  gainPct: number;
  diff: ReturnType<typeof statDiff>;
}

export interface UpgradeOptions {
  budgetDiv: number;
  /** Exalted per divine, to state the trade price filter in exalted. */
  divEx: number;
  /** Only items you can equip at your current level. */
  wearableNow: boolean;
  /** "securable" = instant buyout only; "online" = sellers online. */
  status: 'securable' | 'online';
}

// ── query ───────────────────────────────────────────────────────────────────

/** Max stat filters in one weighted group; the trade site rejects big queries
 *  ("Query is too complex"). searchSlot retries with fewer when that happens. */
const MAX_WEIGHTS = 10;
/** Fallback sizes tried, in order, after a "too complex" error. */
const TRIM_STEPS = [7, 5, 3];

export interface WeightFilter { key: StatKey; id: string; implicitId?: string; weight: number }

/** The weighted-sum filters for a slot: stats the slot can roll that the
 *  build values, most valuable first. Resists you're well over cap on count less. */
export function slotWeights(slot: GearSlot, p: BuildProfile, base: CharacterBase, setRes: SetEval['res']): WeightFilter[] {
  const caps = SLOT_CAPS[slot];
  const out: (WeightFilter & { rank: number })[] = [];
  for (const s of STATS) {
    if (!s.tradeId) continue;
    if (caps[s.key] === undefined) continue;
    // Item defences are matched with the base filter, not the weighted sum.
    if ((ARMOUR_SLOTS.includes(slot) || slot === 'offhand') && (s.key === 'evasion' || s.key === 'armour')) continue;
    let w = unitWeight(s.key, p, base);
    if (RES_KEYS.includes(s.key) && setRes[s.key as 'fireRes'] >= p.resCap + 15) w *= 0.2;
    if (s.key === 'chaosRes' && setRes.chaosRes >= p.chaosTarget + 15) w *= 0.3;
    if (w < 0.05) continue;
    out.push({ key: s.key, id: s.tradeId, implicitId: s.implicitId, weight: Math.round(w * 100) / 100, rank: w * (caps[s.key] ?? 0) });
  }
  return out.sort((a, b) => b.rank - a.rank).slice(0, MAX_WEIGHTS).map(({ rank: _r, ...f }) => f);
}

/** The item's score using only the weighted filters (what the trade site sees). */
export function tradeScore(stats: StatMap, weights: WeightFilter[]): number {
  return weights.reduce((s, f) => s + f.weight * (stats[f.key] ?? 0), 0);
}

/** Signed out, the trade site refuses every weighted search. This asks for items
 *  at least as good as yours on the slot's most valuable stats instead
 *  (`ease` below 1 asks for a little less). */
function minimumStats(slot: GearSlot, current: GearItem | undefined, weights: WeightFilter[], count: number, ease: number) {
  const caps = SLOT_CAPS[slot];
  // An item's own Energy Shield isn't in the trade site's stat total; the query's base filter covers it.
  const ownDefence = ARMOUR_SLOTS.includes(slot) || slot === 'offhand';
  return weights
    .filter((w) => !(ownDefence && w.key === 'es'))
    .map((w) => {
      const own = current?.stats[w.key] ?? 0;
      return { w, min: own > 0 ? own * ease : current ? 0 : (caps[w.key] ?? 0) * 0.5 * ease };
    })
    .filter((x) => x.min > 0)
    .sort((a, b) => b.min * b.w.weight - a.min * a.w.weight)
    .slice(0, count)
    .map(({ w, min }) => {
      // The filter only sees the rolled part of a stat its base can also have.
      const m = w.implicitId ? min * 0.6 : min;
      return { id: w.id, value: { min: m < 5 ? Number(m.toFixed(2)) : Math.floor(m) } };
    });
}

export function buildUpgradeQuery(args: {
  slot: GearSlot;
  current?: GearItem;
  itemClass?: string;
  weights: WeightFilter[];
  p: BuildProfile;
  base: CharacterBase;
  opts: UpgradeOptions;
  sort: 'value' | 'price';
  /** Ask for minimum stats instead of a weighted sum. */
  minimums?: { count: number; ease: number };
}): Record<string, unknown> {
  const { slot, current, weights, p, base, opts, sort } = args;
  const filters: Record<string, unknown> = {};
  const category = tradeCategory(args.itemClass ?? current?.itemClass);
  if (category) filters.type_filters = { filters: { category: { option: category } } };

  const shieldLike = slot === 'offhand' && /Foci|Shield|Buckler/.test(args.itemClass ?? current?.itemClass ?? '');
  if (ARMOUR_SLOTS.includes(slot) || shieldLike) {
    const eq: Record<string, { min: number }> = {};
    const want = styleDefences(p.defence);
    const keyOf = { es: 'es', evasion: 'ev', armour: 'ar' } as const;
    let any = false;
    for (const d of want) {
      const cur = current?.defences[d] ?? 0;
      if (cur > 0) {
        eq[keyOf[d]] = { min: Math.round(cur * 0.85) };
        any = true;
      }
    }
    if (!any) eq[keyOf[want[0]]] = { min: 1 };
    filters.equipment_filters = { filters: eq };
  }
  if (opts.wearableNow && base.level > 1) filters.req_filters = { filters: { lvl: { max: base.level } } };
  const budgetEx = Math.floor(opts.budgetDiv * opts.divEx);
  if (budgetEx > 0) filters.trade_filters = { filters: { price: { max: budgetEx } } };

  if (args.minimums) {
    const need = minimumStats(slot, current, weights, args.minimums.count, args.minimums.ease);
    return {
      query: { status: { option: opts.status }, stats: [{ type: 'and', filters: need }], filters },
      sort: sort === 'price' || !need.length ? { price: 'asc' } : { [`stat.${need[0].id}`]: 'desc' },
    };
  }

  const cur = current ? tradeScore(current.stats, weights) : 0;
  const min = sort === 'price' ? Math.max(1, Math.round(cur * 1.05)) : Math.max(1, Math.round(cur * 0.9));
  return {
    query: {
      status: { option: opts.status },
      stats: [{ type: 'weight', value: { min }, filters: weights.flatMap((w) => [w.id, w.implicitId].filter((id) => !!id).map((id) => ({ id, value: { weight: w.weight } }))) }],
      filters,
    },
    sort: sort === 'price' ? { price: 'asc' } : { 'statgroup.0': 'desc' },
  };
}

// ── trade calls ─────────────────────────────────────────────────────────────

interface SearchRes { id: string; result: string[]; total: number; error?: { message: string } }
interface FetchRes {
  result: ({
    id: string;
    listing: {
      price?: { amount: number; currency: string };
      whisper?: string;
      account?: { name: string; lastCharacterName?: string };
    };
    item: TradeItem;
  } | null)[];
}

async function tradeSearch(body: unknown, league: string, onWait?: (ms: number) => void): Promise<SearchRes> {
  for (let attempt = 0; ; attempt++) {
    const r = await tradeHttp('gear search', 'POST', `${TRADE}/search/poe2/${encodeURIComponent(league)}`, JSON.stringify(body));
    // 429 = the shared trade limiter (or GGG) says wait; the Alt+D price
    // check has priority, so a scan can be held back for a while.
    if (r.status === 429 && attempt < 6) {
      const ms = (Number(r.retry_after) || 60) * 1000;
      onWait?.(ms);
      await sleep(ms);
      continue;
    }
    if (r.status !== 200) {
      const err = new Error(`trade search HTTP ${r.status}: ${r.body.slice(0, 200)}`);
      if (/too complex/i.test(r.body)) (err as Error & { tooComplex?: boolean }).tooComplex = true;
      throw err;
    }
    const res = JSON.parse(r.body) as SearchRes;
    if (res.error) {
      const err = new Error(res.error.message);
      if (/too complex/i.test(res.error.message)) (err as Error & { tooComplex?: boolean }).tooComplex = true;
      throw err;
    }
    return res;
  }
}

async function tradeFetch(ids: string[], queryId: string): Promise<FetchRes['result']> {
  const out: FetchRes['result'] = [];
  for (let i = 0; i < ids.length; i += 10) {
    if (i) await sleep(800);
    const url = `${TRADE}/fetch/${ids.slice(i, i + 10).join(',')}?query=${queryId}&realm=poe2`;
    const r = await tradeHttp('gear fetch', 'GET', url);
    if (r.status === 429) {
      await sleep((Number(r.retry_after) || 10) * 1000);
      i -= 10;
      continue;
    }
    if (r.status !== 200) throw new Error(`trade fetch HTTP ${r.status}`);
    out.push(...(JSON.parse(r.body) as FetchRes).result);
  }
  return out;
}

/** Set once the trade site has refused a weighted search for being signed out,
 *  so later slots don't spend searches finding that out again. */
let signedOut = false;
/** Minimum-stat searches tried in order until one finds something. */
const MINIMUM_STEPS = [{ count: 3, ease: 1 }, { count: 3, ease: 0.8 }, { count: 2, ease: 0.8 }];

export interface SlotSearch {
  slot: GearSlot;
  current?: GearItem;
  itemClass?: string;
  /** Also run the cheapest-first search (costs one more trade search). */
  cheap: boolean;
}

/** Search one slot. Returns listings converted to gear with prices in divines. */
export async function searchSlot(
  s: SlotSearch,
  p: BuildProfile,
  base: CharacterBase,
  setRes: SetEval['res'],
  opts: UpgradeOptions,
  league: string,
  toDiv: (amount: number, currency: string) => number | null,
  onWait?: (ms: number) => void,
): Promise<{ candidates: Candidate[]; searchIds: string[]; total: number; fetched: number; priced: number; inBudget: number }> {
  let weights = slotWeights(s.slot, p, base, setRes);
  const itemClass = s.itemClass ?? s.current?.itemClass;
  // Switching item type (e.g. staff → wand): the old item's score isn't a fair floor.
  const current = s.itemClass && s.current?.itemClass && s.itemClass !== s.current.itemClass ? undefined : s.current;
  const sorts: ('value' | 'price')[] = s.cheap ? ['value', 'price'] : ['value'];
  const seen = new Map<string, Candidate>();
  const searchIds: string[] = [];
  let total = 0;
  let fetched = 0;
  let priced = 0;
  let inBudget = 0;
  for (const sort of sorts) {
    let res: SearchRes;
    for (let step = 0, easier = 0; ; step++) {
      const minimums = signedOut ? MINIMUM_STEPS[easier] : undefined;
      const body = buildUpgradeQuery({ slot: s.slot, current, itemClass, weights, p, base, opts, sort, minimums });
      try {
        res = await tradeSearch(body, league, onWait);
        if (!minimums || res.total > 0 || easier === MINIMUM_STEPS.length - 1) break;
        easier++;
      } catch (e) {
        if (!signedOut && (e as { tooComplex?: boolean }).tooComplex && /logging in/i.test((e as Error).message)) {
          signedOut = true;
          continue;
        }
        // Too many stat filters: keep the most valuable ones and try again.
        const next = TRIM_STEPS.find((n) => n < weights.length);
        if (!(e as { tooComplex?: boolean }).tooComplex || next === undefined || step > TRIM_STEPS.length) throw e;
        weights = weights.slice(0, next);
      }
    }
    searchIds.push(res.id);
    total = Math.max(total, res.total);
    const rows = await tradeFetch(res.result.slice(0, 10), res.id);
    for (const row of rows) {
      if (!row) continue;
      fetched++;
      if (!row.listing.price) continue;
      const priceDiv = toDiv(row.listing.price.amount, row.listing.price.currency);
      if (priceDiv === null) continue;
      priced++;
      if (priceDiv > opts.budgetDiv) continue;
      inBudget++;
      seen.set(row.id, {
        id: row.id,
        slot: s.slot,
        item: fromTradeItem(row.item, s.slot, itemClass),
        price: row.listing.price,
        priceDiv,
        seller: row.listing.account?.lastCharacterName ?? row.listing.account?.name,
        whisper: row.listing.whisper,
        searchId: res.id,
      });
    }
  }
  return { candidates: [...seen.values()], searchIds, total, fetched, priced, inBudget };
}

// ── choosing swaps ──────────────────────────────────────────────────────────

/** Why a swap would weaken the build's defences, empty when it doesn't. */
export function layerProblems(before: SetEval, after: SetEval, p: BuildProfile): string[] {
  const out: string[] = [];
  const names: Record<string, string> = { fireRes: 'Fire', coldRes: 'Cold', lightRes: 'Lightning' };
  for (const k of RES_KEYS) {
    const kk = k as 'fireRes';
    const need = Math.min(p.resCap, before.res[kk]);
    if (after.res[kk] < need) out.push(`${names[k]} res drops to ${after.res[kk]}%`);
  }
  if (after.res.chaosRes < Math.min(p.chaosTarget, before.res.chaosRes)) out.push(`Chaos res drops to ${after.res.chaosRes}%`);
  for (const d of styleDefences(p.defence)) {
    const b = before.gear[d] ?? 0;
    if (b > 0 && (after.gear[d] ?? 0) < b * 0.95) out.push(`${d === 'es' ? 'Energy Shield' : d === 'evasion' ? 'Evasion' : 'Armour'} drops`);
  }
  if ((p.weights.life ?? 0) >= 0.4) {
    const b = before.gear.life ?? 0;
    if (b > 0 && (after.gear.life ?? 0) < b * 0.9) out.push('Life drops');
  }
  return out;
}

function swapStats(gear: StatMap, set: Partial<Record<GearSlot, GearItem>>, picks: Candidate[]): StatMap {
  const out: StatMap = { ...gear };
  for (const c of picks) {
    const old = set[c.slot];
    if (old) for (const [k, v] of Object.entries(old.stats)) addStat(out, k as StatKey, -(v as number));
    for (const [k, v] of Object.entries(c.item.stats)) addStat(out, k as StatKey, v as number);
  }
  return out;
}

export interface UpgradePlan {
  before: SetEval;
  /** Best single-item swap per slot that keeps resists and defences intact. */
  singles: Swap[];
  /** Best 2–3 item swaps, when they beat the singles or fix what a single can't. */
  combos: Swap[];
  /** Best gain per divine. */
  value: Swap[];
  /** Big single upgrades that would drop a resist or defence on their own. */
  blocked: (Swap & { problems: string[] })[];
}

/** First (best) entry per key, order kept. */
function bestPer<T>(list: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  return list.filter((x) => {
    const k = key(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function planUpgrades(
  set: Partial<Record<GearSlot, GearItem>>,
  candidates: Candidate[],
  budgetDiv: number,
  p: BuildProfile,
  base: CharacterBase,
  maxPieces = 3,
): UpgradePlan {
  const gear = sumStats(Object.values(set).filter((x): x is GearItem => !!x).map((x) => x.stats));
  const before = evalStats(gear, p, base);
  const mk = (picks: Candidate[]): Swap => {
    const after = evalStats(swapStats(gear, set, picks), p, base);
    const gain = after.value - before.value;
    return {
      picks, cost: picks.reduce((s, c) => s + c.priceDiv, 0), before, after, gain,
      gainPct: before.value > 0 ? gain / before.value : 0, diff: [],
    };
  };
  const withDiff = (s: Swap): Swap => ({ ...s, diff: statDiff(before, s.after) });

  const singlesAll = candidates.filter((c) => c.priceDiv <= budgetDiv).map((c) => mk([c]));
  const ok = (s: Swap) => s.gain > 0 && layerProblems(before, s.after, p).length === 0;
  const singles = singlesAll.filter(ok).sort((a, b) => b.gain - a.gain);
  const blocked = singlesAll
    .filter((s) => s.gain > 0 && !ok(s))
    .map((s) => ({ ...s, problems: layerProblems(before, s.after, p) }))
    .sort((a, b) => b.gain - a.gain);

  // Keep a short list per slot: best raw gain, most resist added, cheapest gain.
  const resOf = (c: Candidate) => RES_KEYS.reduce((s, k) => s + (c.item.stats[k] ?? 0), 0) + 0.5 * (c.item.stats.chaosRes ?? 0);
  const bySlot = new Map<GearSlot, Swap[]>();
  for (const s of singlesAll) {
    const list = bySlot.get(s.picks[0].slot) ?? [];
    list.push(s);
    bySlot.set(s.picks[0].slot, list);
  }
  const pool: Candidate[][] = [];
  for (const list of bySlot.values()) {
    const keep = new Set<Swap>();
    [...list].sort((a, b) => b.gain - a.gain).slice(0, 6).forEach((s) => keep.add(s));
    [...list].sort((a, b) => resOf(b.picks[0]) - resOf(a.picks[0])).slice(0, 4).forEach((s) => keep.add(s));
    [...list].filter((s) => s.gain > 0).sort((a, b) => a.cost - b.cost).slice(0, 3).forEach((s) => keep.add(s));
    pool.push([...keep].map((s) => s.picks[0]));
  }

  const combos: Swap[] = [];
  const bestSingle = singles[0]?.gain ?? 0;
  const tryPicks = (picks: Candidate[]) => {
    const ids = new Set(picks.map((c) => c.id));
    if (ids.size !== picks.length) return;
    const cost = picks.reduce((s, c) => s + c.priceDiv, 0);
    if (cost > budgetDiv) return;
    const s = mk(picks);
    if (!ok(s)) return;
    // Every piece must pull its weight: dropping any one must lose value.
    for (let i = 0; i < picks.length; i++) {
      const rest = picks.filter((_, j) => j !== i);
      const r = mk(rest);
      if (ok(r) && r.gain >= s.gain - 1) return;
    }
    combos.push(s);
  };
  const n = pool.length;
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      for (const ca of pool[a]) for (const cb of pool[b]) tryPicks([ca, cb]);
      if (maxPieces < 3) continue;
      for (let c = b + 1; c < n; c++) {
        for (const ca of pool[a]) for (const cb of pool[b]) for (const cc of pool[c]) tryPicks([ca, cb, cc]);
      }
    }
  }
  combos.sort((x, y) => y.gain - x.gain);
  // One combo per set of slots, so the list shows different plans rather than
  // the same plan with a slightly different ring.
  const usefulCombos = bestPer(combos.filter((c) => c.gain > bestSingle * 1.1), (c) => c.picks.map((x) => x.slot).sort().join('+')).slice(0, 5);
  const singlesBySlot = bestPer(singles, (c) => c.picks[0].slot);

  const value = [...singles, ...usefulCombos]
    .filter((s) => s.cost > 0)
    .sort((a, b) => b.gain / b.cost - a.gain / a.cost)
    .slice(0, 5);

  return {
    before,
    singles: singlesBySlot.slice(0, 10).map(withDiff),
    combos: usefulCombos.map(withDiff),
    value: value.map(withDiff),
    blocked: blocked.slice(0, 5).map((b) => ({ ...withDiff(b), problems: b.problems })),
  };
}
