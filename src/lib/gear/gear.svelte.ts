// Gear tab state: what each character is wearing, the build profile it's
// judged against, a progress log, and the last upgrade scan. Saved to disk
// through persist.ts so it survives restarts.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { persistGet, persistSet } from '#lib/persist.js';
import { CAMPAIGN_DATA } from '#lib/campaign.js';
import { campaignProgress } from '#lib/campaignProgress.svelte.js';
import { permanentRewards } from '#lib/permanentRewards.svelte.js';
import REWARDS_DATA from '#lib/data/rewards.json';
import { importBuild, resolveCode, zlibInflate } from '#lib/pob.js';
import { league, loadLeague } from '#lib/price/league.js';
import { checkOverviews, overviews } from '#lib/price/overviews.js';
import { addWealthEvent, currencyDiv, divineInEx, loadWealthEvents, priceDiv, totalDiv, wealth } from '#lib/wealth.svelte.js';
import {
  classForBase, fromPobItem, fromTradeItem, GEAR_SLOT_LABEL, GEAR_SLOTS, loadBaseClasses, parseGameItem,
  type GearItem, type GearSlot, type TradeItem,
} from './items.js';
import { presetById, SCORE_REV, upgradeProfile, type BuildProfile } from './profiles.js';
import { DEFAULT_BASE, evalSet, holdsTwoHander, rateSlots, type CharacterBase } from './score.js';
import { planUpgrades, searchSlot, type Candidate, type Swap, type UpgradePlan } from './upgrades.js';
import { sumStats, statsOf } from './stats.js';
import { addDpsPoint, dpsFromBuild, earlierDps, earlierScores, mergeEarlier, type DpsPoint } from './dps.js';
import { earlierSpend, nameKey, newSpending, ownedInBuild, spendKey, type Arrival, type Spend } from './spend.js';
import { loadGemData, profileForSkills, skillsFromBuild, type TrackedSkill } from './skills.js';

const KEY = 'POE2OVERLAY_GEAR_V1';
const SCAN_KEY = 'POE2OVERLAY_GEAR_SCAN_V1';

export interface SlotReport {
  total: number;
  fetched: number;
  priced: number;
  inBudget: number;
  better: number;
  blocked: number;
  error?: string;
}

export interface ProgressPoint {
  t: number;
  level: number;
  score: number;
  life: number;
  es: number;
  res: [number, number, number, number];
  /** SCORE_REV the score was worked out with; missing = 1. */
  rev?: number;
}

export interface CharacterGear {
  name: string;
  set: Partial<Record<GearSlot, GearItem>>;
  base: CharacterBase;
  /** Where base.res came from. 'campaign' = resist penalty from acts done. */
  baseSource: 'default' | 'pob' | 'sheet' | 'campaign';
  /** pathofexile2.com character id, once synced from the account page. */
  accountId?: string;
  /** Epoch ms of the last account sync. */
  syncedAt?: number;
  history: ProgressPoint[];
  /** Skills from the Path of Building build (active skill set, main first). */
  skills?: TrackedSkill[];
  /** The PoB build last read for this character, to tell when it's out of date. */
  pob?: { file: string; savedAt: number; level: number; gear: Partial<Record<GearSlot, string>> };
  /** DPS from each PoB save of this character, oldest first. */
  dps?: DpsPoint[];
  /** SHA-1 of the character name, as PoB saves it. */
  nameHash?: string;
  /** Items and bought gems seen on this character (keys from spend.ts). */
  seen?: string[];
  /** New ones, with when they turned up. */
  arrivals?: Arrival[];
  /** Payments matched to them. */
  spend?: Spend[];
  /** Payments you left out of the total (spendKey). */
  spendOff?: string[];
}

export interface BudgetSettings {
  mode: 'share' | 'fixed';
  /** Share of account worth (Wealth tab) to spend, 0..1. */
  share: number;
  fixedDiv: number;
  wearableNow: boolean;
  status: 'securable' | 'online';
}

interface PobWatch {
  /** Builds folder override; empty = PoB's default (found automatically). */
  folder: string;
  /** Last build file imported, and its modified time. */
  lastPath: string;
  lastModified: number;
}

interface Saved {
  pob?: PobWatch;
  linked?: boolean;
  active: string;
  characters: Record<string, CharacterGear>;
  profile: BuildProfile;
  budget: BudgetSettings;
  icons?: Record<string, string>;
  source?: GearSource;
}

/** Where the Gear tab takes your gear from. */
export type GearSource = 'pob' | 'account';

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
    /** Per-slot counts from the last scan, shown when nothing turns up. */
    report: {} as Partial<Record<GearSlot, SlotReport>>,
  },
  message: '',
  /** Path of Building watcher: picks up your character when PoB saves it. */
  pob: { folder: '', lastPath: '', lastModified: 0 } as PobWatch,
  /** Item pictures seen before, by unique name and by base type, so gear from PoB gets them too. */
  icons: {} as Record<string, string>,
  source: 'pob' as GearSource,
  iconTick: 0,
  pobStatus: { found: '' as string, checkedAt: 0, error: '' },
  /** Account sync status for the Gear tab. */
  sync: {
    running: false,
    /** True after a sync has worked once (you're signed in in the overlay). */
    linked: false,
    needsSignIn: false,
    status: '',
    error: '',
  },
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
    pob: $state.snapshot(gear.pob) as PobWatch,
    icons: $state.snapshot(gear.icons),
    source: gear.source,
    linked: gear.sync.linked,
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
      // Read the mods again: an update may understand lines an older version skipped.
      for (const c of Object.values(gear.characters)) {
        for (const it of Object.values(c.set ?? {})) if (it?.mods?.length) it.stats = statsOf(it.mods, it.defences ?? {});
      }
      if (d.profile) gear.profile = d.profile;
      // Profiles saved before the wand + focus plan (17 Dec) pick it up.
      if (gear.profile.id === 'plant-oracle' && !gear.profile.weaponPlan) gear.profile = presetById('plant-oracle');
      gear.profile = upgradeProfile(gear.profile);
      if (d.budget) gear.budget = { ...gear.budget, ...d.budget };
      gear.sync.linked = !!d.linked;
      if (d.pob) gear.pob = { ...gear.pob, ...d.pob };
      if (d.icons) gear.icons = d.icons;
      if (d.source) gear.source = d.source;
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
  if (changed) {
    await save();
    // New level or a different character: pick up its gear in the background.
    void autoSync(5 * 60_000);
  }
}

export function setActive(name: string) {
  gear.active = name.trim() || 'Main';
  activeChar();
  void save();
}

// ── recording gear ──────────────────────────────────────────────────────────

/** Remember pictures of these items for later (keyed by unique name and base type). */
export function rememberIcons(items: (GearItem | undefined)[]) {
  let added = false;
  for (const it of items) {
    if (!it?.icon) continue;
    const keys = [`base:${it.base}`, ...(it.rarity === 'Unique' ? [`name:${it.name}`] : [])];
    for (const k of keys) {
      if (gear.icons[k] !== it.icon) {
        gear.icons[k] = it.icon;
        added = true;
      }
    }
  }
  if (added) void save();
}

/** Best picture for an item: its own, else one seen for the same unique or
 *  base, else poe.ninja's picture of that unique (so PoB gear has pictures
 *  without an account sync). */
export function iconFor(it: GearItem | undefined): string | undefined {
  if (!it) return undefined;
  void gear.iconTick;
  const ninja = it.rarity === 'Unique' ? overviews[it.name]?.image : undefined;
  return it.icon
    ?? (it.rarity === 'Unique' ? gear.icons[`name:${it.name}`] : undefined)
    ?? (ninja ? (ninja.startsWith('/') ? `https://web.poecdn.com${ninja}` : ninja) : undefined)
    ?? gear.icons[`base:${it.base}`];
}

/** Load poe.ninja's unique list (for pictures) and redraw when it arrives. */
export async function loadUniqueIcons(): Promise<void> {
  try {
    if (!league()) await loadLeague();
    await checkOverviews();
  } catch { /* pictures are optional */ }
  gear.iconTick++;
}

/** Same item, wherever it sits (a ring moved to the other hand isn't new).
 *  Name + base only: PoB and the account page word mods differently. */
const itemKey = (it: GearItem) => `${it.name}|${it.base}`;

/** Items in `next` that weren't anywhere in `prev`. None when `prev` is empty
 *  (first read of a character), so a fresh sync doesn't flood the chart. */
export function newlyEquipped(
  prev: Partial<Record<GearSlot, GearItem>>,
  next: Partial<Record<GearSlot, GearItem>>,
): GearItem[] {
  const old = Object.values(prev).filter(Boolean) as GearItem[];
  if (!old.length) return [];
  const had = new Set(old.map(itemKey));
  return GEAR_SLOTS.map((s) => next[s]).filter((it): it is GearItem => !!it && !had.has(itemKey(it)));
}

/** Mark new gear on the Wealth chart, so a dip next to it can be read as a purchase. */
function noteNewGear(prev: Partial<Record<GearSlot, GearItem>>, next: Partial<Record<GearSlot, GearItem>>) {
  const fresh = newlyEquipped(prev, next);
  if (!fresh.length) return;
  const c = activeChar();
  c.seen ??= (Object.values(prev) as GearItem[]).map((it) => nameKey(it.name));
  noteArrivals(c, fresh.map((it) => [nameKey(it.name), it.name]), Date.now());
  const lines = fresh.map((it) => {
    const replaced = prev[it.slot];
    const price = it.rarity === 'Unique' ? priceDiv(it.name) ?? undefined : undefined;
    return {
      text: `${GEAR_SLOT_LABEL[it.slot]}: ${it.name}${it.name !== it.base ? ` (${it.base})` : ''}${replaced ? `, replaced ${replaced.name}` : ''}`,
      div: price,
    };
  });
  const priced = lines.filter((l) => l.div !== undefined);
  void addWealthEvent({
    t: Date.now(),
    kind: 'gear',
    title: fresh.length === 1 ? `New gear: ${fresh[0].name}` : `New gear: ${fresh.length} pieces`,
    lines,
    div: priced.length ? priced.reduce((s, l) => s + (l.div ?? 0), 0) : undefined,
  });
}

// ── what the character cost ─────────────────────────────────────────────────

/** Remember what's new on the character, so payments can be matched to it. */
function noteArrivals(c: CharacterGear, owned: [key: string, name: string][], t: number) {
  const seen = new Set(c.seen ?? []);
  const fresh = owned.filter(([k]) => !seen.has(k));
  if (!fresh.length) return;
  // The account page may have shown the same item first: don't count it as new twice.
  const news = fresh.filter(([k, name]) => k.startsWith('gem:') || !seen.has(nameKey(name)));
  c.seen = [...seen, ...fresh.flatMap(([k, name]) => (k.startsWith('gem:') || k === nameKey(name) ? [k] : [k, nameKey(name)]))].slice(-1500);
  if (news.length) c.arrivals = [...(c.arrivals ?? []), ...news.map(([, what]) => ({ t, what }))].slice(-60);
}

/** The same from a PoB save. The first save of a character only takes stock. */
function noteBuild(c: CharacterGear, xml: string, savedAt: number) {
  const owned = ownedInBuild(xml);
  if (!c.seen?.some((k) => /^[0-9a-f]{12}$/.test(k))) {
    const had = earlierSpend(c.nameHash)?.had ?? owned.flatMap(([k, name]) => (k.startsWith('gem:') ? [k] : [k, nameKey(name)]));
    c.seen = [...new Set([...(c.seen ?? []), ...had])];
  }
  noteArrivals(c, owned, savedAt);
}

/** Match currency that left the stash to new things on the character. */
async function settleSpending() {
  const c = gear.characters[gear.active];
  if (!c?.arrivals?.length) return;
  await loadWealthEvents();
  const add = newSpending(wealth.events, c.arrivals, c.spend ?? [], earlierSpend(c.nameHash)?.until ?? 0);
  if (!add.length) return;
  c.spend = [...(c.spend ?? []), ...add].sort((a, b) => a.t - b.t);
  await save();
}

/** Everything known to be spent on the active character, newest first. */
export function spending(): { list: Spend[]; off: number; total: number } {
  const c = viewChar();
  const off = new Set(c.spendOff ?? []);
  const all = [...(earlierSpend(c.nameHash)?.bought ?? []), ...(c.spend ?? [])];
  const list = all.filter((s) => !off.has(spendKey(s))).sort((a, b) => b.t - a.t);
  return { list, off: all.length - list.length, total: list.reduce((n, s) => n + s.div, 0) };
}

export function leaveOutSpend(s: Spend) {
  const c = activeChar();
  c.spendOff = [...(c.spendOff ?? []), spendKey(s)];
  void save();
}

export function restoreSpend() {
  activeChar().spendOff = [];
  void save();
}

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
  noteNewGear({ ...c.set }, { ...c.set, [it.slot]: it });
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
export async function importPob(input: string, opts: { gear?: boolean; file?: string; savedAt?: number } = {}): Promise<void> {
  const trimmed = input.trim();
  const xml = trimmed.startsWith('<') ? trimmed : await zlibInflate(await resolveCode(trimmed));
  const build = await importBuild(xml);
  await Promise.all([loadBaseClasses(), loadGemData()]);
  const set = build.itemSets[build.activeItemSet] ?? build.itemSets[0];
  const c = activeChar();
  const items: Partial<Record<GearSlot, GearItem>> = {};
  for (const p of set?.items ?? []) {
    const it = fromPobItem(p);
    if (it) items[it.slot] = it;
  }
  // Skills (and what the build looked like) are kept whatever the gear source.
  c.skills = skillsFromBuild(build, xml);
  c.pob = {
    file: opts.file ?? 'PoB code',
    savedAt: opts.savedAt ?? Date.now(),
    level: build.level || 0,
    gear: Object.fromEntries(Object.entries(items).map(([k, v]) => [k, v!.name])),
  };
  // Resistances not coming from gear (passives, quest rewards, the act
  // penalty) = PoB's totals minus PoB's own gear. Kept in both gear modes,
  // unless you typed your character sheet's numbers in.
  const ps = playerStats(xml);
  const gearSum = sumStats(Object.values(items).map((x) => x!.stats));
  const total = (k: string) => (ps[`${k}Resist`] ?? 0) + (ps[`${k}ResistOverCap`] ?? 0);
  const useBase = opts.gear !== false || c.baseSource !== 'sheet';
  if ('FireResist' in ps && useBase) {
    // The campaign's resist rewards are nodes of their own in PoB's tree. A save
    // without them leaves them out of its totals: add the ones you've earned.
    const q = hasQuestRes(xml) ? { fireRes: 0, coldRes: 0, lightRes: 0 } : questRes(build.level || c.base.level);
    c.base.res = {
      fireRes: total('Fire') - (gearSum.fireRes ?? 0) + q.fireRes,
      coldRes: total('Cold') - (gearSum.coldRes ?? 0) + q.coldRes,
      lightRes: total('Lightning') - (gearSum.lightRes ?? 0) + q.lightRes,
      chaosRes: total('Chaos') - (gearSum.chaosRes ?? 0),
    };
    c.baseSource = 'pob';
  }
  if (ps.Life) c.base.lifePool = ps.Life;
  if (ps.EnergyShield) c.base.esPool = Math.max(ps.EnergyShield, 1);
  if (opts.gear === false) {
    onGearChanged();
    return;
  }
  if (!Object.keys(items).length) throw new Error('No equipped items found in that PoB code');
  noteNewGear($state.snapshot(c.set) as Partial<Record<GearSlot, GearItem>>, items);
  c.set = items;
  c.base.level = build.level || c.base.level;
  gear.message = `Imported ${Object.keys(items).length} items from PoB (level ${build.level}).`;
  onGearChanged();
}

/** PoB tree nodes that stand for the campaign's resistance rewards. */
const QUEST_RES_NODES = ['34570', '49123', '49308', '44745'];
function hasQuestRes(xml: string): boolean {
  const specs = [...xml.matchAll(/<Spec\b[^>]*\bnodes="([^"]*)"/g)];
  const active = Number(xml.match(/<Tree\b[^>]*activeSpec="(\d+)"/)?.[1]) || 1;
  const nodes = new Set((specs[active - 1] ?? specs[0])?.[1].split(',') ?? []);
  return QUEST_RES_NODES.some((n) => nodes.has(n));
}

/** The build profile, tuned to the skills in your PoB build (see skills.ts). */
export function effectiveProfile(): BuildProfile {
  return profileForSkills(gear.profile, gear.characters[gear.active]?.skills);
}

/** Why the PoB build looks out of date for the active character; empty when it's fine. */
export function pobStaleReasons(): string[] {
  const c = gear.characters[gear.active];
  if (!c) return [];
  if (!c.pob) return ['no Path of Building build found for this character yet'];
  const out: string[] = [];
  if (c.base.level - c.pob.level >= 2) out.push(`you're ${c.base.level - c.pob.level} levels past it`);
  if (gear.source === 'account') {
    const changed = (Object.keys(c.set) as GearSlot[]).filter((s) => c.pob!.gear[s] && c.set[s]!.name !== c.pob!.gear[s]);
    const added = (Object.keys(c.set) as GearSlot[]).filter((s) => !c.pob!.gear[s]);
    const n = changed.length + added.length;
    if (n) out.push(`${n} piece${n > 1 ? 's' : ''} of gear changed since`);
  }
  const days = (Date.now() - c.pob.savedAt) / 86_400_000;
  if (days >= 1 && !out.length) out.push(`it was saved ${Math.floor(days)} day${days >= 2 ? 's' : ''} ago`);
  return out;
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
  const ev = evalSet(GEAR_SLOTS.map((s) => c.set[s]), effectiveProfile(), c.base);
  const pt: ProgressPoint = {
    t: Date.now(),
    level: c.base.level,
    score: Math.round(ev.value),
    life: Math.round(ev.gear.life ?? 0),
    es: Math.round(ev.gear.es ?? 0),
    res: [ev.res.fireRes, ev.res.coldRes, ev.res.lightRes, ev.res.chaosRes],
    rev: SCORE_REV,
  };
  const last = c.history[c.history.length - 1];
  // Collapse edits made within 10 minutes at the same level into one point.
  if (last && last.rev === pt.rev && last.level === pt.level && pt.t - last.t < 10 * 60 * 1000) c.history[c.history.length - 1] = pt;
  else if (!last || last.score !== pt.score || last.rev !== pt.rev || last.level !== pt.level) c.history.push(pt);
  if (c.history.length > 400) c.history.splice(0, c.history.length - 400);
}

// ── upgrade scan ────────────────────────────────────────────────────────────

export function budgetDiv(): number {
  const b = gear.budget;
  if (b.mode === 'fixed') return Math.max(0, b.fixedDiv);
  return Math.max(0, totalDiv(wealth.holdings) * b.share);
}

/** What a scan suggested, small enough to keep on disk: the items, prices and
 *  score gains, without pictures and whispers. */
function savedPicks(plan: UpgradePlan) {
  const swap = (sw: Swap & { problems?: string[] }) => ({
    gain: Math.round(sw.gain), cost: Number(sw.cost.toFixed(2)), problems: sw.problems,
    items: sw.picks.map((x) => ({
      slot: x.slot, name: x.item.name, base: x.item.base, mods: [...x.item.mods],
      price: `${x.price.amount} ${x.price.currency}`, seller: x.seller, id: x.id, searchId: x.searchId,
    })),
  });
  return { singles: plan.singles.map(swap), combos: plan.combos.map(swap), blocked: plan.blocked.map(swap) };
}

/** Search the trade site for upgrades to `slots` (default: every gear slot)
 *  and plan the best single and multi-piece swaps. */
export async function runUpgradeScan(slots?: GearSlot[]): Promise<void> {
  if (gear.scan.running) return;
  const c = activeChar();
  const s = gear.scan;
  const prof = effectiveProfile();
  s.running = true;
  s.error = '';
  s.plan = null;
  s.candidates = [];
  s.searches = {};
  s.report = {};
  try {
    s.progress = 'Loading prices…';
    // League first: checkOverviews() does nothing without one, and then no
    // trade price (chaos, exalted…) can be turned into divines.
    const lg = league() || (await loadLeague());
    await checkOverviews();
    const divEx = divineInEx();
    if (!divEx) throw new Error('Couldn\'t load currency prices from poe.ninja, so the budget can\'t be set. Try again in a minute.');
    const budget = budgetDiv();
    if (budget <= 0) {
      throw new Error(gear.budget.mode === 'share'
        ? 'Your account worth is 0 on the Wealth tab. Sync it there, or set a fixed budget.'
        : 'Set a budget above 0.');
    }
    s.budgetDiv = budget;

    const ratings = rateSlots(c.set, prof, c.base);
    const plan = prof.weaponPlan ?? {};
    const twoHander = holdsTwoHander(c.set);
    const order = (slots ?? GEAR_SLOTS).filter((sl) => (sl === 'offhand' && twoHander ? false : c.set[sl] || (sl === 'offhand' && plan.offhand)));
    if (!order.length) throw new Error('Record or import your gear first.');
    // The 4 weakest slots also get a cheapest-first search.
    const weakest = new Set(
      [...ratings].filter((r) => r.item && order.includes(r.slot)).sort((a, b) => a.rating - b.rating).slice(0, 4).map((r) => r.slot),
    );
    const setRes = evalSet(GEAR_SLOTS.map((sl) => c.set[sl]), prof, c.base).res;
    const all: Candidate[] = [];
    let i = 0;
    for (const slot of order) {
      i++;
      s.progress = `Searching ${slot} (${i}/${order.length})…`;
      try {
        const res = await searchSlot(
          { slot, current: c.set[slot], itemClass: plan[slot as 'weapon1' | 'offhand'], cheap: weakest.has(slot) || !c.set[slot] },
          prof, c.base, setRes,
          { budgetDiv: budget, divEx, wearableNow: gear.budget.wearableNow, status: gear.budget.status },
          lg, currencyDiv,
          (ms) => { s.progress = `Trade site rate limit, waiting ${Math.ceil(ms / 1000)}s (${slot}, ${i}/${order.length})…`; },
        );
        all.push(...res.candidates);
        s.report[slot] = { total: res.total, fetched: res.fetched, priced: res.priced, inBudget: res.inBudget, better: 0, blocked: 0 };
        if (res.searchIds[0]) s.searches[slot] = res.searchIds[0];
      } catch (e) {
        // One slot failing (odd item class, query too complex) shouldn't sink the scan.
        console.warn(`gear search ${slot} failed`, e);
        const msg = e instanceof Error ? e.message : String(e);
        s.error = `${slot}: ${msg}`;
        s.report[slot] = { total: 0, fetched: 0, priced: 0, inBudget: 0, better: 0, blocked: 0, error: msg };
      }
      s.candidates = [...all];
    }
    s.progress = 'Comparing sets…';
    await new Promise((r) => setTimeout(r, 0));
    s.plan = planUpgrades(c.set, all, budget, prof, c.base);
    for (const sw of s.plan.singles) { const r = s.report[sw.picks[0].slot]; if (r) r.better++; }
    for (const sw of s.plan.blocked) { const r = s.report[sw.picks[0].slot]; if (r) r.blocked++; }
    // Kept on disk so a failed scan, or an odd suggestion, can be looked into afterwards.
    void persistSet(SCAN_KEY, JSON.stringify({
      at: Date.now(), budget, divEx, error: s.error, report: $state.snapshot(s.report), rev: SCORE_REV, picks: savedPicks(s.plan),
    }));
    rememberIcons(all.map((x) => x.item));
    s.at = Date.now();
    s.progress = '';
  } catch (e) {
    s.error = e instanceof Error ? e.message : String(e);
    s.progress = '';
  } finally {
    s.running = false;
  }
}

// ── sync from your pathofexile2.com account ─────────────────────────────────
// The overlay opens your account page in its own window (hidden once you're
// signed in); a script there passes along the character data the page loads.
// See src-tauri/src/poe_account.rs.

interface AccountCharacter {
  id: string;
  name: string;
  realm?: string;
  class?: string;
  league?: string;
  level?: number;
  lastLoginTime?: number;
  expired?: boolean;
}
interface PagePayload { path: string; signedIn: boolean; characters: AccountCharacter[] | null }
interface CharacterPayload {
  id: string;
  data: { character?: Record<string, unknown> } & Record<string, unknown>;
}

// GGG inventory ids → Gear tab slots. Both PoE2 spellings seen in exports.
const INVENTORY_SLOT: Record<string, GearSlot> = {
  Weapon: 'weapon1', Weapon1: 'weapon1', Offhand: 'offhand', Offhand1: 'offhand',
  Helm: 'helm', BodyArmour: 'body', Gloves: 'gloves', Boots: 'boots',
  Amulet: 'amulet', Ring: 'ring1', Ring1: 'ring1', Ring2: 'ring2', Belt: 'belt',
};
const SLOT_CLASS: Partial<Record<GearSlot, string>> = {
  helm: 'Helmets', body: 'Body Armours', gloves: 'Gloves', boots: 'Boots', amulet: 'Amulets',
  ring1: 'Rings', ring2: 'Rings', belt: 'Belts',
};

/** Resistances from campaign rewards (Beira +10% cold, Sisters of Garukhan
 *  +10% lightning, Blackjaw +10% fire, Sulphite Potion +10% lightning).
 *  A character past the campaign is assumed to have them all; before that,
 *  the ones ticked on the Rewards list count. */
export function questRes(level: number): { fireRes: number; coldRes: number; lightRes: number } {
  permanentRewards.load();
  const all = level >= 65 || campaignPenalty(level) <= -60;
  const out = { fireRes: 0, coldRes: 0, lightRes: 0 };
  const res = REWARDS_DATA.groups.find((g) => g.id === 'resistances');
  for (const r of res?.rewards ?? []) {
    if (!all && !permanentRewards.collected.has(r.id)) continue;
    const el = 'element' in r ? (r.element as string) : '';
    if (el === 'fire') out.fireRes += r.value;
    else if (el === 'cold') out.coldRes += r.value;
    else if (el === 'lightning') out.lightRes += r.value;
  }
  return out;
}

/** Elemental resist penalty from the acts you've finished in the Campaign tab
 *  (-10% per act, -60% after Act 6). Falls back to character level. */
export function campaignPenalty(level: number): number {
  let done = 0;
  for (const act of CAMPAIGN_DATA) {
    if (act.temporary || act.number < 1 || act.number > 6) continue;
    const req = act.zones.flatMap((z) => z.objectives).filter((o) => !o.optional && !o.league);
    if (req.length && req.every((o) => campaignProgress.completed.has(o.id))) done++;
  }
  if (done === 0 && level >= 65) done = 6;
  return -10 * Math.min(6, done);
}

/** Turn the account page's character JSON into gear. */
export function gearFromAccount(data: CharacterPayload['data']): {
  name?: string; level?: number; items: Partial<Record<GearSlot, GearItem>>;
} {
  // The account API wraps the character as { data: {...}, meta }.
  const inner = (data.data && typeof data.data === 'object' ? data.data : data) as Record<string, unknown>;
  const ch = (inner.character ?? inner) as Record<string, unknown>;
  const list = ((ch.equipment ?? ch.items ?? []) as (TradeItem & { inventoryId?: string })[]);
  const items: Partial<Record<GearSlot, GearItem>> = {};
  for (const raw of list) {
    const slot = INVENTORY_SLOT[raw.inventoryId ?? ''];
    if (!slot) continue;
    const base = raw.baseType ?? raw.typeLine;
    items[slot] = { ...fromTradeItem(raw, slot, SLOT_CLASS[slot] ?? classForBase(base)), source: 'game' };
  }
  return { name: ch.name as string | undefined, level: ch.level as number | undefined, items };
}

let listening: Promise<void> | null = null;
let onPage: ((p: PagePayload) => void) | null = null;
let onCharacter: ((c: CharacterPayload) => void) | null = null;

function ensureListeners(): Promise<void> {
  listening ??= (async () => {
    await listen<PagePayload>('poe-account-page', (e) => onPage?.(e.payload));
    await listen<CharacterPayload>('poe-account-character', (e) => onCharacter?.(e.payload));
  })();
  return listening;
}

function pickCharacter(list: AccountCharacter[], c: CharacterGear): AccountCharacter | undefined {
  const poe2 = list.filter((x) => (x.realm ?? 'poe2') === 'poe2' && !x.expired);
  return (
    poe2.find((x) => x.id === c.accountId) ??
    poe2.find((x) => x.name === c.name) ??
    [...poe2].sort((a, b) => (b.lastLoginTime ?? 0) - (a.lastLoginTime ?? 0))[0]
  );
}

/** Read the active character's equipped gear from your account page.
 *  `interactive`: show the sign-in window if needed (button press); the
 *  automatic refresh stays quiet and just flags that sign-in is needed. */
export async function syncFromAccount(interactive: boolean): Promise<void> {
  await loadGear();
  if (gear.sync.running) return;
  const s = gear.sync;
  s.running = true;
  s.error = '';
  s.status = 'Reading your character from pathofexile2.com…';
  await ensureListeners();
  let shown = false;
  let wanted: string | null = null;
  const show = async () => {
    if (shown || !interactive) return;
    shown = true;
    await invoke('poe_account_show');
  };
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(
        shown ? 'Timed out waiting for the account page. Try Sync again.' : 'The account page didn\'t answer. Press Sync to open it and check you\'re signed in.',
      )), shown ? 5 * 60_000 : 45_000);
      const quietTimer = setTimeout(() => void show(), 20_000);
      onPage = (p) => {
        if (!p.signedIn || p.path.startsWith('/login')) {
          s.needsSignIn = true;
          s.status = interactive
            ? 'Sign in to your Path of Exile account in the window that opened. The overlay remembers it after that.'
            : 'Press Sync and sign in once to let the overlay read your gear.';
          if (!interactive) { clearTimeout(timer); clearTimeout(quietTimer); reject(new Error('')); return; }
          void show();
          return;
        }
        s.needsSignIn = false;
        if (wanted || !p.characters?.length) return;
        const pick = pickCharacter(p.characters, activeChar());
        if (!pick) { clearTimeout(timer); reject(new Error('No PoE2 characters found on your account.')); return; }
        wanted = pick.id;
        s.status = `Reading ${pick.name}…`;
        if (!p.path.endsWith(`/${pick.id}`)) void invoke('poe_account_open', { path: `/my-account/characters/${pick.id}`, show: shown });
      };
      onCharacter = (c) => {
        if (wanted && c.id !== wanted) return;
        const got = gearFromAccount(c.data);
        rememberIcons(Object.values(got.items));
        if (!Object.keys(got.items).length) {
          clearTimeout(timer);
          clearTimeout(quietTimer);
          reject(new Error('Got your character from the account page but found no gear in it.'));
          return;
        }
        clearTimeout(timer);
        clearTimeout(quietTimer);
        applyAccountGear(c.id, got);
        resolve();
      };
      if (interactive) shown = true;
      void invoke('poe_account_open', { path: '/my-account/characters', show: interactive }).catch((e) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      });
    });
    s.linked = true;
    s.status = '';
    await invoke('poe_account_close');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg) s.error = msg;
    if (!s.needsSignIn) s.status = '';
    if (!interactive) await invoke('poe_account_close').catch(() => {});
  } finally {
    onPage = null;
    onCharacter = null;
    s.running = false;
    void save();
  }
}

function applyAccountGear(id: string, got: ReturnType<typeof gearFromAccount>) {
  // Follow the character the account page gave us.
  if (got.name && got.name !== gear.active) {
    if (!gear.characters[got.name] && gear.characters[gear.active] && !Object.keys(gear.characters[gear.active].set).length) {
      delete gear.characters[gear.active];
    }
    gear.active = got.name;
  }
  const c = activeChar();
  c.accountId = id;
  noteNewGear($state.snapshot(c.set) as Partial<Record<GearSlot, GearItem>>, got.items);
  c.set = got.items;
  if (got.level) c.base.level = got.level;
  if (c.baseSource === 'default' || c.baseSource === 'campaign') {
    const pen = campaignPenalty(c.base.level);
    const q = questRes(c.base.level);
    c.base.res = { fireRes: pen + q.fireRes, coldRes: pen + q.coldRes, lightRes: pen + q.lightRes, chaosRes: 0 };
    c.baseSource = 'campaign';
  }
  c.syncedAt = Date.now();
  gear.message = `Synced ${Object.keys(got.items).length} items for ${c.name} (level ${c.base.level}) from your account.`;
  onGearChanged();
}

/** Refresh from the account in the background when it's been a while. */
export async function autoSync(maxAgeMs = 15 * 60_000): Promise<void> {
  await loadGear();
  if (gear.source !== 'account' || !gear.sync.linked || gear.sync.running) return;
  const c = gear.characters[gear.active];
  if (c?.syncedAt && Date.now() - c.syncedAt < maxAgeMs) return;
  // After a failure (site down, 502s) wait a couple of minutes before trying again.
  if (Date.now() - lastAutoAttempt < 2 * 60_000) return;
  lastAutoAttempt = Date.now();
  await syncFromAccount(false);
}

let lastAutoAttempt = 0;
let accountTimer: ReturnType<typeof setInterval> | null = null;
/** How often gear is re-read from the account page while that's the source. */
export const ACCOUNT_SYNC_MS = 5 * 60_000;

/** Keep gear fresh from the account page: every 5 minutes, and soon after
 *  you change area (GGG's character page updates as you play). */
export function startAccountWatch(): void {
  if (accountTimer) return;
  void autoSync(ACCOUNT_SYNC_MS);
  accountTimer = setInterval(() => void autoSync(ACCOUNT_SYNC_MS), 60_000);
}

/** Call on every area change: re-read gear if the last read is over a minute old. */
export function gearOnAreaChange(): void {
  void autoSync(60_000);
}

// ── Path of Building watcher ────────────────────────────────────────────────
// PoB (PoE2) imports your character with GGG's official login. When you save
// that build, the file lands in PoB's Builds folder; the overlay checks it
// every minute and imports the newest build of the character you're playing
// (gear, and resistances / life / ES exactly as PoB calculates them).

interface PobFile { path: string; modified: number; size: number }
let lastListing = '';

async function sha1Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Folder PoB saves builds to, or '' if PoB isn't found. */
export async function pobFolder(): Promise<string> {
  if (gear.pob.folder) return gear.pob.folder;
  return (await invoke<string | null>('pob_builds_folder').catch(() => null)) ?? '';
}

/** Import the newest PoB build of the active character if it changed.
 *  `force` re-imports even if the file is the one imported last time (and
 *  falls back to any character's build); `reimport` only re-reads this
 *  character's build, e.g. to apply newer import rules. */
export async function syncFromPob(force = false, reimport = false): Promise<boolean> {
  await loadGear();
  // The minute-by-minute watcher only applies while PoB is the chosen source.
  // In Account mode the build is still read, for skills only.
  const gearFromPob = gear.source === 'pob';
  const st = gear.pobStatus;
  st.error = '';
  const folder = await pobFolder();
  if (!folder) {
    st.found = '';
    if (force) st.error = 'Path of Building (PoE2) builds folder not found. Set it on the Profile view.';
    return false;
  }
  let files: PobFile[];
  try {
    files = await invoke<PobFile[]>('list_pob_builds', { dir: folder });
  } catch (e) {
    st.error = `Couldn't read ${folder}: ${e instanceof Error ? e.message : String(e)}`;
    return false;
  }
  st.checkedAt = Date.now();
  // Nothing new on disk and same character: skip reading the files again.
  const key = `${gear.active}|${files.slice(0, 25).map((f) => f.path + f.modified).join('|')}`;
  if (!force && !reimport && key === lastListing) return false;
  lastListing = key;
  const wantHash = gear.active && gear.active !== 'Main' ? await sha1Hex(gear.active) : '';
  let fallback: { f: PobFile; xml: string } | null = null;
  let match: { f: PobFile; xml: string } | null = null;
  for (const f of files.slice(0, 25)) {
    if (f.size > 5_000_000) continue;
    let xml: string;
    try {
      xml = await invoke<string>('read_text_file', { path: f.path });
    } catch {
      continue;
    }
    if (!xml.includes('<PathOfBuilding2')) continue;
    const hash = xml.match(/<Import[^>]*lastCharacterHash="([0-9a-f]+)"/)?.[1];
    if (!hash) continue; // not imported from a character
    if (wantHash && hash === wantHash) { match = { f, xml }; break; }
    fallback ??= { f, xml };
  }
  const pick = match ?? (wantHash ? null : fallback) ?? (force ? fallback : null);
  if (!pick) {
    st.found = '';
    if (force) st.error = 'No PoB build imported from a character found. In PoB, import your character and save the build (Ctrl+S).';
    return false;
  }
  st.found = pick.f.path.split(/[\\/]/).pop() ?? pick.f.path;
  const c0 = activeChar();
  // Only this character's own saves count towards its damage chart.
  if (match) {
    const seenBefore = c0.seen;
    c0.nameHash = wantHash;
    noteBuild(c0, match.xml, match.f.modified);
    if (c0.seen !== seenBefore) await save();
    const before = ($state.snapshot(c0.dps) ?? []) as DpsPoint[];
    const after = dpsFromBuild(match.xml, match.f.modified).reduce(addDpsPoint, mergeEarlier(before, earlierDps(wantHash)));
    const scores = earlierScores(wantHash).filter((e) => !c0.history.some((h) => h.t === e.t && h.rev === SCORE_REV));
    if (scores.length) {
      c0.history = [...c0.history, ...scores.map((e) => ({ ...e, rev: SCORE_REV }))].sort((a, b) => a.t - b.t);
    }
    if (after !== before) c0.dps = after;
    if (after !== before || scores.length) await save();
  }
  const fresh = pick.f.path === gear.pob.lastPath && pick.f.modified === gear.pob.lastModified && !!c0.skills;
  if (!force && !reimport && fresh) return false;
  try {
    await importPob(pick.xml, { gear: gearFromPob, file: st.found, savedAt: pick.f.modified });
  } catch (e) {
    st.error = e instanceof Error ? e.message : String(e);
    return false;
  }
  const c = activeChar();
  if (gearFromPob) c.syncedAt = Date.now();
  gear.pob.lastPath = pick.f.path;
  gear.pob.lastModified = pick.f.modified;
  gear.message = gearFromPob ? `Updated from Path of Building: ${st.found}.` : `Skills updated from Path of Building: ${st.found}.`;
  await save();
  return true;
}

/** Switch where gear comes from, and pull from the new source right away. */
export async function setSource(source: GearSource): Promise<void> {
  await loadGear();
  gear.source = source;
  gear.message = '';
  await save();
  if (source === 'pob') {
    gear.sync.error = '';
    gear.sync.status = '';
    await syncFromPob(true);
  } else {
    gear.pobStatus.error = '';
    await syncFromAccount(true);
  }
}

export function setPobFolder(folder: string) {
  gear.pob.folder = folder.trim();
  gear.pob.lastPath = '';
  void save();
}

let pobTimer: ReturnType<typeof setInterval> | null = null;

/** Check PoB's builds folder now and every minute (cheap: one folder listing). */
export function startPobWatch(): void {
  if (pobTimer) return;
  const tick = () => void syncFromPob(false).then(settleSpending);
  tick();
  pobTimer = setInterval(tick, 60_000);
}
