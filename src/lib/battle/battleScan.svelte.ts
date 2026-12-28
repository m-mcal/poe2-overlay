// Conquerors of Wraeclast: where to put your troops (main window side).
//
// The screen reader finds the Battlefield placement screen and sends every
// portrait's picture and count. A troop's name only shows in its tooltip, so
// each kind is learned the first time it's hovered, like the Trial of Chaos
// icons. Once your army is known we search for the placement that loses the
// least and lay it over the game. Alt+N turns this on and off.
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { persistGet, persistSet } from '#lib/persist.js';
import { sigDistance } from '#lib/trial/trialMods.js';
import { fitPlaces } from './layout.js';
import { bestPlacement, PLACES, reasonFor, SIEGE, type Line, type Plan, type Stack } from './sim.js';
import { findTroop, rankFor, troopByName, type Troop } from './troops.js';

const AUTO_KEY = 'POE2OVERLAY_BATTLE_AUTO_V1';
/** Learned portraits. The army panel and the field use different pictures. */
const ICONS_KEY = 'POE2OVERLAY_BATTLE_ICONS_V2';
/** First version: its enemy pictures could be saved under a neighbour's name. */
const OLD_ICONS_KEY = 'POE2OVERLAY_BATTLE_ICONS_V1';
/** Where the siege weapon's slot was in the one siege battle seen so far
 *  (Serpent Clan Stronghold): back line, third column. */
const USUAL_SIEGE = 6;
/** Text on screen at the last hover that gave no name. */
const CARD_KEY = 'POE2OVERLAY_BATTLE_CARD_V1';
export const BATTLE_KEY = 'POE2OVERLAY_BATTLE_V1';
export const BATTLE_EVENT = 'battle-advice';
const SIGS_PER_TROOP = 4;

interface Rect { x: number; y: number; width: number; height: number }
interface OcrLine { text: string; x: number; y: number; w: number; h: number }
interface ArmySlot { index: number; x: number; y: number; w: number; h: number; count: number | null; sig: number[] }
interface FieldBadge { x: number; y: number; r: number; enemy: boolean; count: number | null; sig: number[]; hidden?: number }
interface Scan extends Rect {
  lines: OcrLine[];
  battle?: { army: ArmySlot[]; field: FieldBadge[]; siege?: boolean } | null;
  cursor?: [number, number] | null;
}

type Kind = 'army' | 'field';
type Library = Record<Kind, Record<string, number[][]>>;

export interface BattlePayload {
  at: number;
  notice?: string;
  /** Tags on your army panel. */
  army: { x: number; y: number; w: number; h: number; name?: string; place?: number; unread?: boolean; bench?: boolean }[];
  /** Tags on enemy badges. */
  enemies: { x: number; y: number; r: number; name?: string; count?: number; unread?: boolean; target?: boolean }[];
  /** Your areas on the field, numbered 1-8 (1-4 front). */
  spots: { x: number; y: number; place: number; name: string; count: number; why: string }[];
  summary?: { headline: string; detail: string; target?: string };
  /** Area kept for the siege weapon without being picked by hand. */
  siegeAuto?: number;
  /** Names and counts don't add up to the enemy Power the game shows. */
  mismatch?: number;
  /** Portraits still to hover. */
  todoArmy: number;
  todoEnemy: number;
}

export const battleWatch = $state({
  enabled: true,
  learned: 0,
  /** Area (0-7) picked by hand for this battle's siege weapon; null = automatic. */
  siege: null as number | null,
});
/** The enemy line-up the siege choice was made for; another battle clears it. */
let siegeFor = '';
let lineup = '';

const readLineup = () => [...enemy.entries()].sort((a, b) => a[0] - b[0]).map(([p, k]) => `${p}:${k.count}`).join();

/** Mark (or clear) the area taken by the siege weapon. */
export function setSiege(place: number | null) {
  battleWatch.siege = place;
  siegeFor = lineup;
}

let started = false;
let library: Library = { army: {}, field: {} };

/** What we know about one portrait position while the screen is open. */
interface Known {
  sig: number[] | null;
  name: string | null;
  mult: number;
  count: number;
  /** Hovered, but the name couldn't be matched to a troop. */
  unread: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
}
let army = new Map<number, Known>();
let enemy = new Map<number, Known>();
let spots: { x: number; y: number }[] = [];
let solved: { key: string; plan: Plan; mine: { slot: number; stack: Stack }[] } | null = null;

const blank = (): Known => ({ sig: null, name: null, mult: 1, count: 0, unread: false, x: 0, y: 0, w: 0, h: 0 });

function reset() {
  army = new Map();
  enemy = new Map();
  spots = [];
  solved = null;
}

// ------------------------------------------------------------- recognising

// Measured on the screenshots: same portrait 0-5 (army) and 0-12 (field),
// different ones 24+ and 37+.
const MATCH: Record<Kind, { max: number; gap: number }> = { army: { max: 14, gap: 7 }, field: { max: 22, gap: 10 } };

/** A placed troop gets a check mark over its army picture's top-right corner,
 *  so that part (of the 12x12 RGB picture) is left out. */
const clearOfCheckMark = (_: number, i: number) => i >= 12 * 3 * 6 || Math.floor(i / 3) % 12 < 6;

/** Three of the twelve rows: enough to tell troops apart. */
const LEAST = 12 * 3 * 3;
/** Marks colours behind the title bar. */
const HIDDEN = -1;

function distance(kind: Kind, a: number[], b: number[]) {
  if (a.length !== b.length) return Infinity;
  const usable = (_: number, i: number) => a[i] !== HIDDEN && b[i] !== HIDDEN && (kind === 'field' || clearOfCheckMark(_, i));
  const seen = a.filter(usable);
  return seen.length < LEAST ? Infinity : sigDistance(seen, b.filter(usable));
}

const isWhole = (sig: number[]) => !sig.includes(HIDDEN);
/** The field picture with the rows behind the title bar marked as hidden. */
const visiblePart = (b: FieldBadge) => b.sig.map((v, i) => (i < (b.hidden ?? 0) * 12 * 3 ? HIDDEN : v));

function recognise(kind: Kind, sig: number[]): string | null {
  const ranked = Object.entries(library[kind])
    .map(([name, sigs]) => ({ name, d: Math.min(...sigs.map((s) => distance(kind, s, sig))) }))
    .sort((a, b) => a.d - b.d);
  const [first, second] = ranked;
  // A partly hidden portrait has less to go by, so it has to fit better.
  if (!first || first.d > (isWhole(sig) ? MATCH[kind].max : 12)) return null;
  return second && second.d - first.d < MATCH[kind].gap ? null : first.name;
}

async function learn(kind: Kind, name: string, sig: number[]) {
  const mine = library[kind][name] ?? [];
  const known = mine.some((s) => distance(kind, s, sig) < (isWhole(sig) ? 4 : 12));
  const shelf: Record<string, number[][]> = { ...library[kind] };
  if (!known) shelf[name] = [sig, ...mine].slice(0, SIGS_PER_TROOP);
  // Another troop holding this same picture was a misread; drop it there, even
  // when this troop already had it: a picture under two names fits neither.
  let dropped = false;
  for (const [other, sigs] of Object.entries(shelf)) {
    if (other === name || !isWhole(sig)) continue;
    const kept = sigs.filter((s) => distance(kind, s, sig) >= MATCH[kind].max / 2);
    if (kept.length === sigs.length) continue;
    dropped = true;
    if (kept.length) shelf[other] = kept;
    else delete shelf[other];
  }
  if (known && !dropped) return;
  library = { ...library, [kind]: shelf };
  countLearned();
  await persistSet(ICONS_KEY, JSON.stringify(library));
}

/** Pictures saved under two troops: the one that has others to go by was the
 *  misread, so it loses the shared picture. */
function repair(shelf: Record<string, number[][]>, kind: Kind) {
  const out: Record<string, number[][]> = {};
  for (const [name, sigs] of Object.entries(shelf)) {
    const kept = sigs.filter((s) => !Object.entries(shelf).some(([other, theirs]) =>
      other !== name && theirs.length < sigs.length && theirs.some((t) => distance(kind, s, t) < MATCH[kind].max / 2)));
    if (kept.length) out[name] = kept;
  }
  return out;
}

function countLearned() {
  battleWatch.learned = new Set([...Object.keys(library.army), ...Object.keys(library.field)]).size;
}

/** The open tooltip: which troop, and its Power line "6 (2,160)". */
function readTooltip(lines: OcrLine[], count: number): Tooltip | null {
  let power: number | undefined;
  let total: number | undefined;
  for (const l of lines) {
    const m = l.text.match(/(\d{1,3})\s*\(\s*([\d,. ]+)\)/);
    if (m) {
      power = Number(m[1]);
      total = Number(m[2].replace(/\D/g, ''));
      break;
    }
  }
  // The title is the topmost name; a description further down may name another
  // troop, so the Power on the card has to fit. A digit is easily misread, so
  // the total divided by the portrait's own count will do as well.
  const named = [...lines].sort((a, b) => a.y - b.y).flatMap((l) => {
    const troop = findTroop(l.text);
    return troop ? [{ troop, text: l.text }] : [];
  });
  const each = total && count && total % count === 0 ? total / count : 0;
  for (const p of [power, each]) {
    const hit = p ? named.find((n) => rankFor(n.troop, p)) : undefined;
    if (hit) return { troop: hit.troop, power: p, total };
  }
  // Neither fits: a line that is nothing but a name is still the title. The
  // numbers can't be trusted then, so it takes a second look to confirm.
  const letters = (t: string) => t.replace(/[^a-z]/gi, '').length;
  const title = power ? named.find((n) => letters(n.text) - letters(n.troop.name) <= 2) : named[0];
  if (title) return { troop: title.troop, card: total };
  return power ? { troop: null, power, total } : null;
}

/** `card`: the total on a card whose numbers don't fit its name. */
interface Tooltip { troop: Troop | null; power?: number; total?: number; card?: number }

/** The last name read without a Power line, to be confirmed by a second read. */
let unsure: { k: Known; name: string } | null = null;

async function applyTooltip(kind: Kind, k: Known, tip: Tooltip) {
  const units = tip.power && tip.total && tip.total % tip.power === 0 ? tip.total / tip.power : null;
  // The card's unit count must be the one under this portrait. Otherwise it's
  // still the card of the troop the mouse just left, or the count was misread:
  // then a second look at the same card settles it. The same goes when another
  // troop has just as many units.
  const others = [...army.values(), ...enemy.values()].filter((o) => o !== k);
  const twin = !!units && others.some((o) => o.count === units);
  // Such a card may also belong to the portrait the mouse just left.
  const { card, troop } = tip;
  if (card && troop && others.some((o) => o.count && card % o.count === 0 && rankFor(troop, card / o.count))) return;
  if (units && (units !== k.count || twin)) {
    if (units !== k.count && twin) return;
    if (tip.troop && (k.count || others.some((o) => !o.count)) && k.name !== tip.troop.name && !(unsure?.k === k && unsure.name === tip.troop.name)) {
      unsure = { k, name: tip.troop.name };
      return;
    }
  }
  if (!tip.troop) {
    if (!k.name) k.unread = true;
    return;
  }
  const { name } = tip.troop;
  if (!units && !(unsure?.k === k && unsure.name === name)) {
    unsure = { k, name };
    return;
  }
  unsure = null;
  k.name = name;
  k.unread = false;
  // Veteran and Elite troops show a higher Power than the base troop.
  k.mult = (tip.power && rankFor(tip.troop, tip.power)) || 1;
  if (units) k.count = units;
  if (k.sig?.length) await learn(kind, tip.troop.name, k.sig);
}

// ------------------------------------------------------------------ advice

function stackOf(k: Known): Stack | null {
  const troop = k.name ? troopByName(k.name) : undefined;
  return troop && k.count > 0 ? { troop, count: k.count, mult: k.mult } : null;
}

/** Stand-in for an enemy not hovered yet. */
const UNKNOWN: Troop = { name: 'Unknown troop', power: 7, life: 700, damage: 40, ranged: false, tags: [] };

function solve(siege: number | null) {
  const mine = [...army.entries()].flatMap(([slot, k]) => {
    const stack = stackOf(k);
    return stack ? [{ slot, stack }] : [];
  });
  const theirs: Line = new Array(PLACES).fill(null);
  for (const [place, k] of enemy) theirs[place] = stackOf(k) ?? { troop: UNKNOWN, count: Math.max(1, k.count) };
  if (!mine.length || !enemy.size) return null;
  const tag = (s: Stack | null) => (s ? `${s.troop.name}*${s.count}*${s.mult ?? 1}` : '-');
  const key = `${siege}|${mine.map((m) => `${m.slot}:${tag(m.stack)}`).join()}|${theirs.map(tag).join()}`;
  if (solved?.key !== key) solved = { key, plan: bestPlacement(mine.map((m) => m.stack), theirs, siege), mine };
  return { ...solved, theirs };
}

const powerOf = (line: Line) => line.reduce((n, s) => n + (s ? s.count * s.troop.power * (s.mult ?? 1) : 0), 0);

/** Enemy Power as the game shows it, right of the middle of the power bar. */
function shownEnemyPower(lines: OcrLine[], width: number, height: number): number | null {
  const s = height / 1440;
  const hit = lines.find((l) => {
    const dx = (l.x + l.w / 2 - width / 2) / s;
    const y = (l.y + l.h / 2) / s;
    return dx > 70 && dx < 180 && y > 1225 && y < 1275 && /^[\d,. ]+$/.test(l.text);
  });
  const n = Number(hit?.text.replace(/\D/g, ''));
  return n > 0 ? n : null;
}

function buildPayload(siegeBattle: boolean, enemyPower: number | null): BattlePayload {
  const armyList = [...army.entries()].sort((a, b) => a[0] - b[0]);
  const todoArmy = armyList.filter(([, k]) => (!k.name || !k.count) && !k.unread).length;
  const todoEnemy = [...enemy.values()].filter((k) => !k.name || !k.count).length;
  const answer = todoArmy ? null : solve(battleWatch.siege ?? (siegeBattle ? USUAL_SIEGE : null));
  const placeOf = new Map<number, number>();
  const benched = new Set<number>();
  let killFirst = -1;
  const payload: BattlePayload = {
    at: Date.now(), army: [], enemies: [], spots: [], todoArmy, todoEnemy,
    siegeAuto: siegeBattle && battleWatch.siege === null ? USUAL_SIEGE : undefined,
  };
  if (answer) {
    const { plan, mine, theirs } = answer;
    plan.line.forEach((s, place) => {
      const from = mine.find((m) => m.stack === s);
      if (!s || (!from && s.troop !== SIEGE)) return;
      if (from) placeOf.set(from.slot, place);
      payload.spots.push({ ...spots[place], place, name: s.troop.name, count: s.count, why: reasonFor(place, plan.line, theirs) });
    });
    for (const m of mine) if (plan.bench.includes(m.stack)) benched.add(m.slot);
    if (!todoEnemy && enemyPower && Math.abs(powerOf(theirs) - enemyPower) > 1) payload.mismatch = enemyPower;
    const o = plan.outcome;
    const edge = powerOf(plan.line) / Math.max(1, powerOf(theirs));
    const worst = o.threat.indexOf(Math.max(...o.threat));
    const target = !todoEnemy && o.lostUnits > 0 ? theirs[worst]?.troop.name : undefined;
    if (target) killFirst = worst;
    const siegeRisk = o.siegeHurt >= 0.3;
    payload.summary = {
      headline: siegeRisk ? 'Siege weapon at risk' : !o.win ? 'Your troops alone may lose this' : edge >= 5 ? 'Easy win' : o.lostShare < 0.25 ? 'Your troops should win' : 'Close fight',
      detail: siegeRisk
        ? 'Protect it with your own character. If it falls before the gate does, you lose the battle.'
        : !o.win
        ? 'This layout does the most damage before they fall. Help out with your own character.'
        : o.lostUnits
          ? `Estimated losses: about ${o.lostUnits} of ${o.units} troops.`
          : 'Estimated losses: next to none.',
      target,
    };
  }
  payload.army = armyList.map(([slot, k]) => ({
    x: k.x, y: k.y, w: k.w, h: k.h, name: (k.count && k.name) || undefined, place: placeOf.get(slot), unread: k.unread || undefined, bench: benched.has(slot) || undefined,
  }));
  payload.enemies = [...enemy.entries()].map(([place, k]) => ({ x: k.x, y: k.y, r: k.w, name: (k.count && k.name) || undefined, count: k.count, unread: k.unread || undefined, target: place === killFirst || undefined }));
  return payload;
}

// ------------------------------------------------------------------ screen

async function show(payload: BattlePayload, rect: Rect) {
  await persistSet(BATTLE_KEY, JSON.stringify(payload));
  await invoke('battle_overlay_show', {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  });
  await emit(BATTLE_EVENT, payload);
}

const hide = () => invoke('battle_overlay_hide').catch(() => {});

async function onPanel(open: boolean, scan: Scan | null) {
  if (!battleWatch.enabled) return;
  if (!open || !scan?.battle) {
    reset();
    await hide();
    return;
  }
  const badges = scan.battle.field.filter((b) => b.enemy);
  const fit = fitPlaces(badges, scan.width, scan.height);
  if (!fit) {
    // Troops have left their places: the battle is on.
    await hide();
    return;
  }
  spots = fit.own;

  for (const s of scan.battle.army) {
    const k = army.get(s.index) ?? blank();
    const now = recognise('army', s.sig);
    // A different troop has been moved into this slot. An unfamiliar picture
    // alone doesn't count: the game may dim a portrait once it's placed.
    if (now && k.name && now !== k.name) Object.assign(k, blank());
    k.sig = s.sig;
    k.count = s.count ?? k.count;
    k.name ??= now;
    Object.assign(k, { x: s.x, y: s.y, w: s.w, h: s.h });
    army.set(s.index, k);
  }
  badges.forEach((b, i) => {
    const place = fit.places[i];
    if (place < 0) return;
    const k = enemy.get(place) ?? blank();
    const sig = visiblePart(b);
    const now = recognise('field', sig);
    if (now && k.name && now !== k.name) Object.assign(k, blank());
    k.sig = sig;
    k.count = b.count ?? k.count;
    k.name ??= now;
    Object.assign(k, { x: b.x, y: b.y, w: b.r, h: b.r });
    enemy.set(place, k);
  });

  // Some badges can be hidden by a tooltip or the mouse, so only compare full reads.
  if (badges.length >= enemy.size && badges.every((b) => b.count)) {
    lineup = readLineup();
    if (battleWatch.siege !== null && siegeFor !== lineup) battleWatch.siege = null;
  }

  if (scan.cursor) {
    const [cx, cy] = scan.cursor;
    const mine = [...army.values()].find((k) => cx >= k.x && cx <= k.x + k.w && cy >= k.y && cy <= k.y + k.h);
    const theirs = [...enemy.values()].find((k) => Math.abs(cx - k.x) <= k.w * 1.3 && cy >= k.y - k.w * 1.3 && cy <= k.y + k.w * 2.1);
    const over = mine ?? theirs;
    const tip = over && readTooltip(scan.lines, over.count);
    if (over && tip) await applyTooltip(mine ? 'army' : 'field', over, tip);
    // Kept on this PC only, to find out why a card couldn't be read.
    if (over && !over.name) {
      const lines = scan.lines.map((l) => [l.text, Math.round(l.x), Math.round(l.y)]);
      await persistSet(CARD_KEY, JSON.stringify({ at: Date.now(), count: over.count, cursor: scan.cursor, tip, lines }));
    }
  }
  // Same portrait elsewhere on the field: name those straight away too.
  for (const k of army.values()) if (!k.name && k.sig) k.name = recognise('army', k.sig);
  for (const k of enemy.values()) if (!k.name && k.sig) k.name = recognise('field', k.sig);

  await show(buildPayload(!!scan.battle.siege, shownEnemyPower(scan.lines, scan.width, scan.height)), scan);
}

/** Start listening (once), honouring the saved on/off choice. */
export async function startBattleWatch(): Promise<void> {
  if (started) return;
  started = true;
  battleWatch.enabled = (await persistGet(AUTO_KEY)) !== '0';
  try {
    const saved = JSON.parse((await persistGet(ICONS_KEY)) ?? 'null');
    if (saved) library = { army: repair(saved.army ?? {}, 'army'), field: repair(saved.field ?? {}, 'field') };
    else library.army = repair(JSON.parse((await persistGet(OLD_ICONS_KEY)) ?? '{}').army ?? {}, 'army');
  } catch { /* start empty */ }
  countLearned();
  // One scan at a time, so a slow one can't overwrite a newer one.
  let queue = Promise.resolve();
  await listen<{ open: boolean; scan: Scan | null }>('battle-panel', (e) => {
    queue = queue
      .then(() => onPanel(e.payload.open, e.payload.scan))
      .catch((err) => console.warn('battle advice failed', err));
  });
  await invoke('battle_watch_set', { enabled: battleWatch.enabled }).catch(() => {});
}

export async function setBattleAdvice(on: boolean, announce = false): Promise<void> {
  if (!started) await startBattleWatch();
  battleWatch.enabled = on;
  await persistSet(AUTO_KEY, on ? '1' : '0');
  await invoke('battle_watch_set', { enabled: on }).catch(() => {});
  if (!on) {
    reset();
    await hide();
  }
  if (!announce) return;
  const win = await invoke<{ rect: Rect } | null>('find_game_window').catch(() => null);
  if (win) {
    await show({ at: Date.now(), army: [], enemies: [], spots: [], todoArmy: 0, todoEnemy: 0, notice: `Troop position advice ${on ? 'on' : 'off'}` }, win.rect);
  }
}

/** Hotkey: turn the troop advice on/off and say so briefly. */
export function toggleBattleAdvice(): Promise<void> {
  return setBattleAdvice(!battleWatch.enabled, true);
}

/** Forget every learned troop picture. */
export async function forgetTroops(): Promise<void> {
  library = { army: {}, field: {} };
  countLearned();
  reset();
  await persistSet(ICONS_KEY, JSON.stringify(library));
}
