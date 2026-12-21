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
  DEFAULT_OVERRIDES, matchTrialLines, sortRows, TRIAL_EVENT, TRIAL_KEY, type BuildTraits, type OcrLine, type TrialPayload, type TrialRow, type TrialTier,
} from './trialMods.js';

const AUTO_KEY = 'POE2OVERLAY_TRIAL_AUTO_V1';
const OVERRIDES_KEY = 'POE2OVERLAY_TRIAL_TIERS_V1';

interface Rect { x: number; y: number; width: number; height: number }
interface Scan extends Rect { lines: OcrLine[] }

export const trialWatch = $state({
  enabled: true,
  lastSeen: 0,
  /** Hand-set ratings (name -> tier). */
  overrides: { ...DEFAULT_OVERRIDES } as Record<string, TrialTier>,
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
// in the tooltip while its icon is hovered. So remember each one read while
// the panel is open and list them all, best first.
let seen = new Map<string, TrialRow>();

async function onPanel(open: boolean, scan: Scan | null) {
  if (!trialWatch.enabled) return;
  if (!open || !scan) {
    seen = new Map();
    await invoke('trial_overlay_hide').catch(() => {});
    return;
  }
  const rows = matchTrialLines(scan.lines, buildTraits());
  for (const r of rows) seen.set(r.name, r);
  trialWatch.lastSeen = Date.now();
  await show({ at: Date.now(), rows, seen: sortRows([...seen.values()]) }, scan);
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
