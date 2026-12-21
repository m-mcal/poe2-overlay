// Trial of Chaos advice (main window side).
// The same screen reader that spots Verisium Remnant reward lists also spots
// the Trial of Chaos round panel ("Round 1/10") and modifier names. We rate
// each modifier read (hovered icon tooltips) and lay a "Take" / "Avoid" chip
// beside it over the game, then hide everything once the panel closes. Alt+B turns this on and off.
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { persistGet, persistSet } from '#lib/persist.js';
import { effectiveProfile } from '#lib/gear/gear.svelte.js';
import { styleDefences } from '#lib/gear/profiles.js';
import {
  DEFAULT_OVERRIDES, matchTrialLines, ratingFor, recogniseIcon, sigDistance, sortRows, TRIAL_MODS, TRIAL_EVENT, TRIAL_KEY, type BuildTraits, type OcrLine, type TrialPayload, type TrialRow, type TrialSlot, type TrialTier,
} from './trialMods.js';

const AUTO_KEY = 'POE2OVERLAY_TRIAL_AUTO_V1';
const OVERRIDES_KEY = 'POE2OVERLAY_TRIAL_TIERS_V1';
/** Learned icon pictures: modifier name -> a few signatures. */
const ICONS_KEY = 'POE2OVERLAY_TRIAL_ICONS_V1';
const SIGS_PER_MOD = 4;

interface Rect { x: number; y: number; width: number; height: number }
interface IconSlot { x: number; y: number; r: number; sig: number[] }
interface Scan extends Rect {
  lines: OcrLine[];
  icons?: IconSlot[];
  cursor?: [number, number] | null;
}

export const trialWatch = $state({
  enabled: true,
  lastSeen: 0,
  /** Hand-set ratings (name -> tier). */
  overrides: { ...DEFAULT_OVERRIDES } as Record<string, TrialTier>,
  /** How many modifier icons have been learned. */
  learned: 0,
});

let started = false;

/** What we know about the build that changes a rating. */
export function buildTraits(): BuildTraits {
  try {
    return { es: styleDefences(effectiveProfile().defence).includes('es'), overrides: trialWatch.overrides };
  } catch {
    return { es: false, overrides: trialWatch.overrides };
  }
}

async function show(payload: TrialPayload, rect: Rect) {
  await persistSet(TRIAL_KEY, JSON.stringify(payload));
  await invoke('trial_overlay_show', {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  });
  await emit(TRIAL_EVENT, payload);
}

// The round panel shows the offered modifiers as icons; a name only appears
// in the tooltip while its icon is hovered. Each hover teaches us that icon's
// picture, so next time it's recognised without hovering. Everything read
// while the panel is open is listed, best first.
let seen = new Map<string, TrialRow>();
let slotNames: (string | null)[] = [];
/** Each slot's picture from the last frame with no tooltip in the way. */
let cleanSigs: (number[] | null)[] = [];
let library: Record<string, number[][]> = {};
let libraryLoaded = false;

async function loadLibrary() {
  if (libraryLoaded) return;
  libraryLoaded = true;
  try { library = JSON.parse((await persistGet(ICONS_KEY)) ?? '{}') ?? {}; } catch { library = {}; }
  trialWatch.learned = Object.keys(library).length;
}

async function learn(name: string, sig: number[]) {
  const sigs = library[name] ?? [];
  if (sigs.some((s) => sigDistance(s, sig) < 8)) return;
  library = { ...library, [name]: [sig, ...sigs].slice(0, SIGS_PER_MOD) };
  // Another modifier that claimed this picture was a mis-read; drop it there.
  for (const [other, list] of Object.entries(library)) {
    if (other !== name && list.some((s) => sigDistance(s, sig) < 10)) {
      library[other] = list.filter((s) => sigDistance(s, sig) >= 10);
      if (!library[other].length) delete library[other];
    }
  }
  trialWatch.learned = Object.keys(library).length;
  await persistSet(ICONS_KEY, JSON.stringify(library));
}

/** Forget every learned icon picture. */
export async function forgetTrialIcons(): Promise<void> {
  library = {};
  trialWatch.learned = 0;
  await persistSet(ICONS_KEY, '{}');
}

function rowFor(name: string, traits: BuildTraits): TrialRow | null {
  const mod = TRIAL_MODS.find((m) => m.name === name);
  if (!mod) return null;
  const r = ratingFor(mod, traits);
  return { name, tier: r.tier, note: mod.note, why: r.why, x: 0, y: 0, w: 0, h: 0 };
}

async function onPanel(open: boolean, scan: Scan | null) {
  if (!trialWatch.enabled) return;
  if (!open || !scan) {
    seen = new Map();
    slotNames = [];
    cleanSigs = [];
    await invoke('trial_overlay_hide').catch(() => {});
    return;
  }
  await loadLibrary();
  const traits = buildTraits();
  const rows = matchTrialLines(scan.lines, traits);
  const icons = scan.icons ?? [];
  if (icons.length) {
    if (slotNames.length !== icons.length) {
      slotNames = icons.map(() => null);
      cleanSigs = icons.map(() => null);
    }
    const [cx, cy] = scan.cursor ?? [-1e9, -1e9];
    const hovered = icons.findIndex((ic) => Math.hypot(cx - ic.x, cy - ic.y) <= ic.r * 1.4);
    if (!rows.length) {
      // No tooltip: the pictures are clean. Recognise every slot.
      icons.forEach((ic, i) => {
        cleanSigs[i] = ic.sig;
        slotNames[i] = recogniseIcon(ic.sig, library) ?? slotNames[i];
      });
    } else if (hovered >= 0) {
      // Tooltip of the hovered icon: its name teaches us that picture.
      const name = [...rows].sort((a, b) => a.y - b.y)[0].name;
      slotNames[hovered] = name;
      await learn(name, cleanSigs[hovered] ?? icons[hovered].sig);
    }
  }
  for (const r of rows) seen.set(r.name, r);
  for (const n of slotNames) {
    if (n && !seen.has(n)) {
      const r = rowFor(n, traits);
      if (r) seen.set(n, r);
    }
  }
  const slots: TrialSlot[] = icons.map((ic, i) => {
    const name = slotNames[i] ?? undefined;
    return { x: ic.x, y: ic.y, r: ic.r, name, tier: name ? seen.get(name)?.tier : undefined };
  });
  trialWatch.lastSeen = Date.now();
  await show({ at: Date.now(), rows, seen: sortRows([...seen.values()]), slots }, scan);
}

/** Start listening (once), honouring the saved on/off choice. */
export async function startTrialWatch(): Promise<void> {
  if (started) return;
  started = true;
  trialWatch.enabled = (await persistGet(AUTO_KEY)) !== '0';
  const saved = await persistGet(OVERRIDES_KEY);
  if (saved) {
    try { trialWatch.overrides = JSON.parse(saved); } catch { /* keep defaults */ }
  }
  await loadLibrary();
  await listen<{ open: boolean; scan: Scan | null }>('trial-panel', (e) => {
    void onPanel(e.payload.open, e.payload.scan).catch((err) => console.warn('trial picks failed', err));
  });
  await invoke('trial_watch_set', { enabled: trialWatch.enabled }).catch(() => {});
}

export async function setTrialAdvice(on: boolean, announce = false): Promise<void> {
  if (!started) await startTrialWatch();
  trialWatch.enabled = on;
  await persistSet(AUTO_KEY, on ? '1' : '0');
  await invoke('trial_watch_set', { enabled: on }).catch(() => {});
  if (!on) await invoke('trial_overlay_hide').catch(() => {});
  if (!announce) return;
  const win = await invoke<{ rect: Rect } | null>('find_game_window').catch(() => null);
  if (win) await show({ at: Date.now(), rows: [], notice: `Trial of Chaos advice ${on ? 'on' : 'off'}` }, win.rect);
}

/** Set your own rating for a modifier; `null` goes back to the list's. */
export async function setTrialTier(name: string, tier: TrialTier | null): Promise<void> {
  const next = { ...trialWatch.overrides };
  if (tier) next[name] = tier;
  else delete next[name];
  trialWatch.overrides = next;
  await persistSet(OVERRIDES_KEY, JSON.stringify(next));
}

/** Hotkey: turn the Trial of Chaos chips on/off and say so briefly. */
export function toggleTrialAdvice(): Promise<void> {
  return setTrialAdvice(!trialWatch.enabled, true);
}
