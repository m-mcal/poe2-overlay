// Verisium Remnant prices (main window side).
// A watcher in the backend reads the game screen about once a second while
// PoE2 is in front. When a Remnant's reward list opens it sends the text lines
// here; we price them and lay the prices over the game, and hide them again
// when the list closes. The hotkey (Alt+V) turns the watcher on and off; it
// starts on.
import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { persistGet, persistSet } from '#lib/persist.js';
import { checkOverviews, overviews } from './overviews.js';
import { league, loadLeague } from './league.js';
import { buildIndex, matchRewards, type NameIndex, type OcrLine, type RewardRow } from './remnant.js';

export const REMNANT_KEY = 'POE2OVERLAY_REMNANT_V1';
export const REMNANT_EVENT = 'remnant-prices';
const AUTO_KEY = 'POE2OVERLAY_REMNANT_AUTO_V1';

interface Rect { x: number; y: number; width: number; height: number }
interface RemnantScan extends Rect {
  lines: OcrLine[];
  capture: string;
  ms: number;
}

export interface RemnantPayload {
  at: number;
  rows: RewardRow[];
  lineCount: number;
  league: string;
  error?: string;
  /** Short message such as "Remnant prices: on". */
  notice?: string;
}

let started = false;
let enabled = true;
let index: NameIndex | null = null;
let indexBuiltAt = 0;

async function show(payload: RemnantPayload, rect: Rect) {
  await persistSet(REMNANT_KEY, JSON.stringify(payload));
  await invoke('remnant_overlay_show', {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.max(1, Math.round(rect.width)),
    height: Math.max(1, Math.round(rect.height)),
  });
  await emit(REMNANT_EVENT, payload);
}

async function priceIndex(): Promise<NameIndex> {
  if (!league()) await loadLeague();
  await checkOverviews();
  // Rebuild after poe.ninja refreshes (at most every few minutes).
  if (!index || Date.now() - indexBuiltAt > 5 * 60_000) {
    index = buildIndex(Object.values(overviews));
    indexBuiltAt = Date.now();
  }
  return index;
}

async function onPanel(open: boolean, scan: RemnantScan | null) {
  if (!enabled) return;
  if (!open || !scan) {
    await invoke('remnant_overlay_hide').catch(() => {});
    return;
  }
  const idx = await priceIndex();
  const rows: RewardRow[] = matchRewards(scan.lines, idx);
  if (!rows.length) {
    if (!idx.exact.size) {
      await show({ at: Date.now(), rows, lineCount: scan.lines.length, league: league(),
        error: "Couldn't load poe.ninja prices yet." }, scan);
    }
    return;
  }
  await show({ at: Date.now(), rows, lineCount: scan.lines.length, league: league() }, scan);
}

/** Start the watcher (once), honouring the saved on/off choice. */
export async function startRemnantWatch(): Promise<void> {
  if (started) return;
  started = true;
  enabled = (await persistGet(AUTO_KEY)) !== '0';
  await listen<{ open: boolean; scan: RemnantScan | null }>('remnant-panel', (e) => {
    void onPanel(e.payload.open, e.payload.scan).catch((err) => console.warn('remnant prices failed', err));
  });
  await invoke('remnant_watch_set', { enabled }).catch(() => {});
  if (enabled) void priceIndex().catch(() => {});
}

/** Hotkey: turn automatic Remnant prices on/off and say so briefly. */
export async function toggleRemnantPrices(): Promise<void> {
  if (!started) await startRemnantWatch();
  enabled = !enabled;
  await persistSet(AUTO_KEY, enabled ? '1' : '0');
  await invoke('remnant_watch_set', { enabled }).catch(() => {});
  if (!enabled) await invoke('remnant_overlay_hide').catch(() => {});
  const win = await invoke<{ rect: Rect } | null>('find_game_window').catch(() => null);
  if (win) {
    await show(
      { at: Date.now(), rows: [], lineCount: 0, league: league(),
        notice: `Remnant prices ${enabled ? 'on' : 'off'}` },
      win.rect,
    );
  }
}
