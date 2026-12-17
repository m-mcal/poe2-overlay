// Gear tab state: what each character is wearing, the build profile it's
// judged against, a progress log, and the last upgrade scan. Saved to disk
// through persist.ts so it survives restarts.
import { persistGet, persistSet } from '#lib/persist.js';
import { importBuild, resolveCode, zlibInflate } from '#lib/pob.js';
import { league, loadLeague } from '#lib/price/league.js';
import { checkOverviews } from '#lib/price/overviews.js';
import { currencyDiv, divineInEx, totalDiv, wealth } from '#lib/wealth.svelte.js';
import { fromPobItem, GEAR_SLOTS, loadBaseClasses, parseGameItem, type GearItem, type GearSlot } from './items.js';
import { presetById, type BuildProfile } from './profiles.js';
import { DEFAULT_BASE, evalSet, rateSlots, type CharacterBase } from './score.js';
import { planUpgrades, searchSlot, type Candidate, type UpgradePlan } from './upgrades.js';
import { sumStats } from './stats.js';

const KEY = 'POE2OVERLAY_GEAR_V1';

export interface ProgressPoint {
  t: number;
  level: number;
  score: number;
  life: number;
  es: number;
  res: [number, number, number, number];
}

export interface CharacterGear {
  name: string;
  set: Partial<Record<GearSlot, GearItem>>;
  base: CharacterBase;
  /** Where base.res came from. */
  baseSource: 'default' | 'pob' | 'sheet';
  history: ProgressPoint[];
}

export interface BudgetSettings {
  mode: 'share' | 'fixed';
  /** Share of account worth (Wealth tab) to spend, 0..1. */
  share: number;
  fixedDiv: number;
  wearableNow: boolean;
  status: 'securable' | 'online';
}

interface Saved {
  active: string;
  characters: Record<string, CharacterGear>;
  profile: BuildProfile;
  budget: BudgetSettings;
}

export const gear = $state({
  loaded: false,
  active: 'Main',
  characters: {} as Record<string, CharacterGear>,
  profile: presetById('plant-oracle'),
  budget: { mode: 'share', share: 0.5, fixedDiv: 10, wearableNow: true, status: 'securable' } as BudgetSettings,
  scan: {
    running: false,
    progress: '',
    error: '',
    at: 0,
    budgetDiv: 0,
    plan: null as UpgradePlan | null,
    /** Trade search ids per slot, for "open on trade site". */
    searches: {} as Partial<Record<GearSlot, string>>,
    candidates: [] as Candidate[],
  },
  message: '',
});

function newCharacter(name: string): CharacterGear {
  return { name, set: {}, base: structuredClone(DEFAULT_BASE), baseSource: 'default', history: [] };
}

/** The active character's gear, created on first use. Mutates state, so not
 *  for use inside $derived; read viewChar() there. */
export function activeChar(): CharacterGear {
  return (gear.characters[gear.active] ??= newCharacter(gear.active));
}

const EMPTY = newCharacter('');

/** Read-only view of the active character (safe in $derived). */
export function viewChar(): CharacterGear {
  return gear.characters[gear.active] ?? { ...EMPTY, name: gear.active };
}

async function save() {
  const data: Saved = {
    active: gear.active,
    characters: $state.snapshot(gear.characters) as Record<string, CharacterGear>,
    profile: $state.snapshot(gear.profile) as BuildProfile,
    budget: $state.snapshot(gear.budget) as BudgetSettings,
  };
  await persistSet(KEY, JSON.stringify(data));
}

export async function loadGear(): Promise<void> {
  if (gear.loaded) return;
  void loadBaseClasses();
  try {
    const raw = await persistGet(KEY);
    if (raw) {
      const d = JSON.parse(raw) as Saved;
      gear.active = d.active || 'Main';
      gear.characters = d.characters ?? {};
      if (d.profile) gear.profile = d.profile;
      if (d.budget) gear.budget = { ...gear.budget, ...d.budget };
    }
  } catch { /* start fresh */ }
  gear.loaded = true;
}

/** Follow the character the game log says you're playing. */
export async function followCharacter(name: string | undefined, level: number | undefined) {
  if (!name) return;
  await loadGear();
  let changed = false;
  if (gear.active !== name) {
    // First real character name replaces the placeholder if that's empty.
    const placeholder = gear.characters.Main;
    if (gear.active === 'Main' && placeholder && !gear.characters[name] && Object.keys(placeholder.set).length) {
      gear.characters[name] = { ...placeholder, name };
      delete gear.characters.Main;
    }
    gear.active = name;
    changed = true;
  }
  const c = activeChar();
  if (level && level !== c.base.level) {
    c.base.level = level;
    changed = true;
    logProgress();
  }
  if (changed) await save();
}

export function setActive(name: string) {
  gear.active = name.trim() || 'Main';
  activeChar();
  void save();
}

// ── recording gear ──────────────────────────────────────────────────────────

function onGearChanged() {
  logProgress();
  gear.scan.plan = null;
  void save();
}

/** Add an item from an in-game copy. Rings fill the empty ring slot first. */
export function recordItemText(text: string, slot?: GearSlot): GearItem | null {
  let it = parseGameItem(text, slot);
  if (!it) {
    gear.message = 'That copy isn\'t a piece of equipment the Gear tab tracks.';
    return null;
  }
  const c = activeChar();
  if (!slot && it.slot === 'ring1' && c.set.ring1 && !c.set.ring2) it = { ...it, slot: 'ring2' };
  c.set[it.slot] = it;
  gear.message = `Recorded ${it.name} as ${it.slot}.`;
  onGearChanged();
  return it;
}

export function moveItem(from: GearSlot, to: GearSlot) {
  const c = activeChar();
  const it = c.set[from];
  if (!it) return;
  const other = c.set[to];
  c.set[to] = { ...it, slot: to };
  if (other) c.set[from] = { ...other, slot: from };
  else delete c.set[from];
  onGearChanged();
}

export function removeItem(slot: GearSlot) {
  delete activeChar().set[slot];
  onGearChanged();
}

/** PoB PlayerStat values from the build XML. */
function playerStats(xml: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of xml.matchAll(/<PlayerStat stat="([^"]+)" value="([^"]+)"/g)) out[m[1]] = Number(m[2]);
  return out;
}

/** Import gear (and resists/life/ES) from a PoB code of the character. */
export async function importPob(input: string): Promise<void> {
  const trimmed = input.trim();
  const xml = trimmed.startsWith('<') ? trimmed : await zlibInflate(await resolveCode(trimmed));
  const build = await importBuild(xml);
  await loadBaseClasses();
  const set = build.itemSets[build.activeItemSet] ?? build.itemSets[0];
  const c = activeChar();
  const items: Partial<Record<GearSlot, GearItem>> = {};
  for (const p of set?.items ?? []) {
    const it = fromPobItem(p);
    if (it) items[it.slot] = it;
  }
  if (!Object.keys(items).length) throw new Error('No equipped items found in that PoB code');
  c.set = items;
  c.base.level = build.level || c.base.level;
  const ps = playerStats(xml);
  const gearSum = sumStats(Object.values(items).map((x) => x!.stats));
  const total = (k: string) => (ps[`${k}Resist`] ?? 0) + (ps[`${k}ResistOverCap`] ?? 0);
  if ('FireResist' in ps) {
    c.base.res = {
      fireRes: total('Fire') - (gearSum.fireRes ?? 0),
      coldRes: total('Cold') - (gearSum.coldRes ?? 0),
      lightRes: total('Lightning') - (gearSum.lightRes ?? 0),
      chaosRes: total('Chaos') - (gearSum.chaosRes ?? 0),
    };
    c.baseSource = 'pob';
  }
  if (ps.Life) c.base.lifePool = ps.Life;
  if (ps.EnergyShield) c.base.esPool = Math.max(ps.EnergyShield, 1);
  gear.message = `Imported ${Object.keys(items).length} items from PoB (level ${build.level}).`;
  onGearChanged();
}

/** Set resistances as the in-game character sheet shows them now (uncapped
 *  totals); the part not coming from tracked gear is kept as the base. */
export function setSheetResists(sheet: { fireRes: number; coldRes: number; lightRes: number; chaosRes: number }) {
  const c = activeChar();
  const g = sumStats(Object.values(c.set).filter(Boolean).map((x) => x!.stats));
  c.base.res = {
    fireRes: sheet.fireRes - (g.fireRes ?? 0),
    coldRes: sheet.coldRes - (g.coldRes ?? 0),
    lightRes: sheet.lightRes - (g.lightRes ?? 0),
    chaosRes: sheet.chaosRes - (g.chaosRes ?? 0),
  };
  c.baseSource = 'sheet';
  onGearChanged();
}

export function setPools(lifePool: number, esPool: number) {
  const c = activeChar();
  c.base.lifePool = Math.max(1, lifePool);
  c.base.esPool = Math.max(1, esPool);
  onGearChanged();
}

export function setProfile(p: BuildProfile) {
  gear.profile = p;
  gear.scan.plan = null;
  void save();
}

export function saveBudget() {
  void save();
}

// ── progress ────────────────────────────────────────────────────────────────

function logProgress() {
  const c = activeChar();
  const ev = evalSet(GEAR_SLOTS.map((s) => c.set[s]), gear.profile, c.base);
  const pt: ProgressPoint = {
    t: Date.now(),
    level: c.base.level,
    score: Math.round(ev.value),
    life: Math.round(ev.gear.life ?? 0),
    es: Math.round(ev.gear.es ?? 0),
    res: [ev.res.fireRes, ev.res.coldRes, ev.res.lightRes, ev.res.chaosRes],
  };
  const last = c.history[c.history.length - 1];
  // Collapse edits made within 10 minutes at the same level into one point.
  if (last && last.level === pt.level && pt.t - last.t < 10 * 60 * 1000) c.history[c.history.length - 1] = pt;
  else if (!last || last.score !== pt.score || last.level !== pt.level) c.history.push(pt);
  if (c.history.length > 400) c.history.splice(0, c.history.length - 400);
}

// ── upgrade scan ────────────────────────────────────────────────────────────

export function budgetDiv(): number {
  const b = gear.budget;
  if (b.mode === 'fixed') return Math.max(0, b.fixedDiv);
  return Math.max(0, totalDiv(wealth.holdings) * b.share);
}

/** Search the trade site for upgrades to `slots` (default: every gear slot)
 *  and plan the best single and multi-piece swaps. */
export async function runUpgradeScan(slots?: GearSlot[]): Promise<void> {
  if (gear.scan.running) return;
  const c = activeChar();
  const s = gear.scan;
  s.running = true;
  s.error = '';
  s.plan = null;
  s.candidates = [];
  s.searches = {};
  try {
    s.progress = 'Loading prices…';
    await checkOverviews();
    const lg = league() || (await loadLeague());
    const divEx = divineInEx();
    if (!divEx) throw new Error('Couldn\'t load currency prices from poe.ninja, so the budget can\'t be set. Try again in a minute.');
    const budget = budgetDiv();
    if (budget <= 0) {
      throw new Error(gear.budget.mode === 'share'
        ? 'Your account worth is 0 on the Wealth tab. Sync it there, or set a fixed budget.'
        : 'Set a budget above 0.');
    }
    s.budgetDiv = budget;

    const ratings = rateSlots(c.set, gear.profile, c.base);
    const order = (slots ?? GEAR_SLOTS).filter((sl) => c.set[sl]);
    if (!order.length) throw new Error('Record or import your gear first.');
    // The 4 weakest slots also get a cheapest-first search.
    const weakest = new Set(
      [...ratings].filter((r) => r.item && order.includes(r.slot)).sort((a, b) => a.rating - b.rating).slice(0, 4).map((r) => r.slot),
    );
    const setRes = evalSet(GEAR_SLOTS.map((sl) => c.set[sl]), gear.profile, c.base).res;
    const all: Candidate[] = [];
    let i = 0;
    for (const slot of order) {
      i++;
      s.progress = `Searching ${slot} (${i}/${order.length})…`;
      try {
        const res = await searchSlot(
          { slot, current: c.set[slot], cheap: weakest.has(slot) },
          gear.profile, c.base, setRes,
          { budgetDiv: budget, divEx, wearableNow: gear.budget.wearableNow, status: gear.budget.status },
          lg, currencyDiv,
          (ms) => { s.progress = `Trade site rate limit, waiting ${Math.ceil(ms / 1000)}s (${slot}, ${i}/${order.length})…`; },
        );
        all.push(...res.candidates);
        if (res.searchIds[0]) s.searches[slot] = res.searchIds[0];
      } catch (e) {
        // One slot failing (odd item class, query too complex) shouldn't sink the scan.
        console.warn(`gear search ${slot} failed`, e);
        s.error = `${slot}: ${e instanceof Error ? e.message : String(e)}`;
      }
      s.candidates = [...all];
    }
    s.progress = 'Comparing sets…';
    await new Promise((r) => setTimeout(r, 0));
    s.plan = planUpgrades(c.set, all, budget, gear.profile, c.base);
    s.at = Date.now();
    s.progress = '';
  } catch (e) {
    s.error = e instanceof Error ? e.message : String(e);
    s.progress = '';
  } finally {
    s.running = false;
  }
}
