// Selling tab: everything you have listed for a real price in your public
// stash tabs (read by the Wealth sync, see wealth.svelte.ts), each one
// re-priced against the market on a timer so you know which asks to change.
//
// - Stackables (currency, runes, fragments…): poe.ninja's price, free to check.
// - Gear (uniques, rares, magic): the same trade search Alt+D runs, minus your
//   own listings; spaced out so the trade site's rate limit is never hit.
import { persistGet, persistSet } from '#lib/persist.js';
import type { PublicItem, RawTradeItem } from '#lib/publicStash.js';
import { checkOverviews, overviews } from '#lib/price/overviews.js';
import { loadMods } from '#lib/price/mods.js';
import { parseItem } from '#lib/price/parseItem.js';
import { createQuery } from '#lib/price/createQuery.js';
import { priceCheck } from '#lib/price/priceChecker.js';
import { ITEM_CLASSES } from '#lib/price/itemClasses.js';
import {
  applyDps, applySearchDefaults, exPerDiv, groupListings, ninjaEstimate, toDivines,
} from '#lib/price/pricing.js';
import { classForBase, loadBaseClasses } from '#lib/gear/items.js';
import type { Item } from '#lib/price/types.js';
import {
  sameAccount, sellKind, tradeItemToText, verdict, type MarketCheck, type SellKind, type Verdict,
} from '#lib/selling/sellItem.js';

export interface SellEntry {
  /** Trade listing id (stays the same when you re-price the item). */
  id: string;
  name: string;
  base: string;
  kind: SellKind;
  count: number;
  /** Asking price per item. */
  amount: number;
  currency: string;
  icon?: string;
  /** Epoch ms first seen listed, and when the ask last changed. */
  firstSeen: number;
  askChangedAt: number;
  /** The listed item, for the trade search (gear only). */
  item?: RawTradeItem;
  check?: MarketCheck;
}

export interface GoneEntry {
  name: string;
  count: number;
  amount: number;
  currency: string;
  /** Epoch ms it was no longer listed (sold, or taken out of the tab). */
  at: number;
  listedFor: number;
}

/** Re-check each listing this often. */
export const CHECK_MS = 60 * 60 * 1000;
/** Gap between two trade searches, well inside the trade site's limits. */
const SEARCH_GAP_MS = 12 * 1000;
const GONE_KEEP = 30;
const key = (lg: string) => `POE2OVERLAY_SELLING_V1:${lg}`;

export const selling = $state({
  league: '',
  account: '',
  entries: [] as SellEntry[],
  gone: [] as GoneEntry[],
  /** Epoch ms the list was last read from the trade site. */
  syncedAt: 0,
  /** Id being checked right now. */
  checking: '' as string,
  /** Trade site asked us to wait until this time. */
  waitUntil: 0,
  /** Bumped when prices change so verdicts recompute. */
  tick: 0,
});

// ── verdicts ────────────────────────────────────────────────────────────────

export const askDiv = (e: SellEntry) => toDivines(e.amount, e.currency) ?? null;

export function entryVerdict(e: SellEntry): Verdict {
  return verdict(askDiv(e), e.check);
}

// ── persistence ─────────────────────────────────────────────────────────────

async function load(lg: string) {
  const raw = await persistGet(key(lg));
  if (!raw) return;
  try {
    const s = JSON.parse(raw) as { entries?: SellEntry[]; gone?: GoneEntry[]; syncedAt?: number };
    selling.entries = Array.isArray(s.entries) ? s.entries : [];
    selling.gone = Array.isArray(s.gone) ? s.gone : [];
    selling.syncedAt = Number(s.syncedAt) || 0;
  } catch { /* start fresh */ }
}

const save = () =>
  persistSet(key(selling.league), JSON.stringify({
    entries: $state.snapshot(selling.entries),
    gone: $state.snapshot(selling.gone),
    syncedAt: selling.syncedAt,
  }));

// ── listings from the Wealth sync ───────────────────────────────────────────

/**
 * Called after every public-tab sync with everything listed for a real price.
 * New listings are added, re-priced ones keep their market check, and ones
 * that disappeared go to "gone" (sold, or taken down).
 */
export async function updateListings(lg: string, account: string, items: PublicItem[]): Promise<void> {
  await startSelling(lg);
  if (lg !== selling.league) return;
  selling.account = account;
  const now = Date.now();
  const before = new Map(selling.entries.map((e) => [e.id, e]));
  const next: SellEntry[] = [];
  for (const it of items) {
    if (!it.price) continue;
    const raw = it.item;
    const kind = raw ? sellKind(raw) : 'stack';
    const prev = before.get(it.id);
    const changed = !prev || prev.amount !== it.price.amount || prev.currency !== it.price.currency;
    next.push({
      id: it.id,
      // Rares keep their own name ("Storm Veil"), not just the base.
      name: raw?.name || it.name,
      base: raw?.baseType ?? raw?.typeLine ?? it.name,
      kind,
      count: it.count,
      amount: it.price.amount,
      currency: it.price.currency,
      icon: raw?.icon,
      firstSeen: prev?.firstSeen ?? (it.indexed ? Date.parse(it.indexed) || now : now),
      askChangedAt: prev ? (changed ? now : prev.askChangedAt) : now,
      item: kind === 'stack' ? undefined : raw,
      check: prev?.check,
    });
  }
  const ids = new Set(next.map((e) => e.id));
  const gone = selling.entries
    .filter((e) => !ids.has(e.id))
    .map((e) => ({ name: e.name, count: e.count, amount: e.amount, currency: e.currency, at: now, listedFor: now - e.firstSeen }));
  selling.entries = next;
  if (gone.length) selling.gone = [...gone, ...selling.gone].slice(0, GONE_KEEP);
  selling.syncedAt = now;
  await save();
  void runChecks();
}

export async function clearGone(): Promise<void> {
  selling.gone = [];
  await save();
}

// ── market checks ───────────────────────────────────────────────────────────

/** Game item class for a base, spelled the way ITEM_CLASSES (trade categories) spells it. */
function itemClassFor(base: string): string | undefined {
  const c = classForBase(base);
  if (!c) return undefined;
  if (ITEM_CLASSES[c]) return c;
  if (ITEM_CLASSES[`${c}s`]) return `${c}s`;
  if (ITEM_CLASSES[c.replace(/s$/, '')]) return c.replace(/s$/, '');
  return c;
}

function ninjaCheck(name: string): MarketCheck {
  const o = overviews[name];
  return o && o.prices.divine > 0
    ? { at: Date.now(), marketDiv: o.prices.divine, others: 0, source: 'ninja' }
    : { at: Date.now(), marketDiv: null, others: 0, source: 'ninja', error: 'poe.ninja has no price for this.' };
}

/** Result of one trade-site check: a check, or "wait this long" when rate limited. */
type TradeOutcome = { check: MarketCheck } | { waitMs: number };

async function tradeCheck(e: SellEntry): Promise<TradeOutcome> {
  const raw = e.item!;
  const text = tradeItemToText(raw, itemClassFor(raw.baseType ?? raw.typeLine));
  if (!text) {
    return { check: { at: Date.now(), marketDiv: null, others: 0, source: 'trade', error: "Don't know this item's type, can't search for it." } };
  }
  const parsed = applySearchDefaults(applyDps(parseItem(text) as Item));
  const r = await priceCheck(JSON.stringify(createQuery(parsed)));
  if (r.timeout) return { waitMs: r.timeout };
  const others = r.prices.filter((p) => !sameAccount(p.account, selling.account));
  const rows = groupListings(others);
  // Like suggestedPrice: skip the cheapest seller once there are 4+, average the next few.
  const vals = rows.map((x) => x.divines).filter((v): v is number => v !== undefined && v > 0).sort((a, b) => a - b);
  const slice = vals.length >= 4 ? vals.slice(1, 4) : vals.slice(0, 3);
  let marketDiv: number | null = slice.length ? slice.reduce((s, v) => s + v, 0) / slice.length : null;
  let source: MarketCheck['source'] = 'trade';
  // Uniques with almost no other listings: poe.ninja's figure is steadier.
  if (e.kind === 'unique' && vals.length < 3) {
    const n = ninjaEstimate(parsed);
    if (n) {
      marketDiv = n.price.currency === 'divine' ? n.price.amount : n.price.amount / (exPerDiv() || Infinity);
      source = 'ninja';
    }
  }
  return {
    check: {
      at: Date.now(),
      marketDiv: marketDiv && Number.isFinite(marketDiv) ? marketDiv : null,
      cheapestDiv: vals[0],
      others: rows.length,
      source,
      searchId: r.searchId,
    },
  };
}

function setCheck(id: string, check: MarketCheck) {
  const e = selling.entries.find((x) => x.id === id);
  if (e) e.check = check;
  selling.tick++;
}

let running = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const due = (e: SellEntry, now: number) => !e.check || now - e.check.at >= CHECK_MS;

/** Check every listing that's due: stackables at once from poe.ninja, gear one trade search at a time. */
export async function runChecks(): Promise<void> {
  if (running || !selling.entries.length) return;
  running = true;
  try {
    await Promise.all([checkOverviews(), loadMods(), loadBaseClasses()]);
    const now = Date.now();
    for (const e of selling.entries) {
      if (due(e, now) && !e.item) setCheck(e.id, ninjaCheck(e.name));
    }
    await save();
    for (;;) {
      if (Date.now() < selling.waitUntil) break;
      const e = selling.entries.find((x) => x.item && due(x, Date.now()));
      if (!e) break;
      selling.checking = e.id;
      try {
        const out = await tradeCheck(e);
        if ('waitMs' in out) {
          selling.waitUntil = Date.now() + out.waitMs;
          break;
        }
        setCheck(e.id, out.check);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setCheck(e.id, { at: Date.now(), marketDiv: null, others: 0, source: 'trade', error: `Search failed: ${msg}` });
      }
      selling.checking = '';
      await save();
      await sleep(SEARCH_GAP_MS);
    }
  } finally {
    selling.checking = '';
    running = false;
  }
}

/** Re-check one listing (or all, without an id) right away. */
export async function recheck(id?: string): Promise<void> {
  for (const e of selling.entries) if (!id || e.id === id) e.check = undefined;
  selling.tick++;
  await save();
  await runChecks();
}

let started: Promise<void> | null = null;

/** Load the saved list and keep checking on a timer. Safe to call twice. */
export function startSelling(lg: string): Promise<void> {
  started ??= (async () => {
    selling.league = lg;
    await load(lg);
    void runChecks();
    setInterval(() => void runChecks(), 60 * 1000);
  })();
  return started;
}
