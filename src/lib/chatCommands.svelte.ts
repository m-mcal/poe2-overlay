// Chat command buttons: small footer buttons that send one chat command to
// the game per click (GGG allows one action per user input). Starts with
// /hideout; COMMANDS is the place to add more later.

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { persistGet, persistSet } from '#lib/persist.js';

export type ChatCommand = { id: string; label: string; text: string; title: string };

export const COMMANDS: ChatCommand[] = [
  { id: 'hideout', label: 'Hideout', text: '/hideout', title: 'Go to your hideout (/hideout)' },
];

const KEY = 'POE2OVERLAY_CHAT_BUTTONS_V1';

let _enabled = $state(true);
let _busy = $state<string | null>(null);
let _error = $state<string | null>(null);

export const chatButtons = {
  get enabled() {
    return _enabled;
  },
  get busy() {
    return _busy;
  },
  get error() {
    return _error;
  },
};

export async function loadChatButtons() {
  const raw = await persistGet(KEY);
  if (raw === '0') _enabled = false;
  else if (raw === '1') _enabled = true;
}

export function setChatButtonsEnabled(on: boolean) {
  _enabled = on;
  void persistSet(KEY, on ? '1' : '0');
}

let errorTimer: ReturnType<typeof setTimeout> | undefined;
function showError(msg: string) {
  _error = msg;
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => (_error = null), 3500);
}

export async function sendChatCommand(cmd: ChatCommand) {
  if (_busy) return;
  _busy = cmd.id;
  try {
    const focused = await invoke<boolean>('focus_game');
    if (!focused) {
      showError('Game window not found');
      return;
    }
    // Let the game take focus before keys arrive.
    await new Promise((r) => setTimeout(r, 120));
    await invoke('chat_send', { text: cmd.text });
  } catch (e) {
    showError(String(e));
  } finally {
    _busy = null;
  }
}

// ── Hideout button over the game ─────────────────────────────────────────────
// A small button right of the life globe, on top of the menu panel, that sends /hideout. Rust owns the
// window (src-tauri/src/hideout_button.rs); this side only saves whether it's
// on and where the player dragged it (fractions of the game's height, from the
// bottom-left corner).

// V2: the default spot moved (21 Dec), so old saved spots are dropped.
const HIDEOUT_KEY = 'POE2OVERLAY_HIDEOUT_BUTTON_V2';

type HideoutSpot = { fx: number; fy: number };

let _hideoutOn = $state(true);
let _hideoutSpot = $state<HideoutSpot | null>(null);
let hideoutListening = false;

export const hideoutButton = {
  get enabled() {
    return _hideoutOn;
  },
  get moved() {
    return _hideoutSpot !== null;
  },
};

function saveHideout() {
  void persistSet(HIDEOUT_KEY, JSON.stringify({ enabled: _hideoutOn, ...(_hideoutSpot ?? {}) }));
}

async function pushHideout() {
  try {
    await invoke('hideout_button_config', {
      enabled: _hideoutOn,
      fx: _hideoutSpot?.fx ?? null,
      fy: _hideoutSpot?.fy ?? null,
    });
  } catch {
    /* not running under Tauri */
  }
}

export async function loadHideoutButton() {
  try {
    const raw = await persistGet(HIDEOUT_KEY);
    if (raw) {
      const v = JSON.parse(raw) as { enabled?: boolean; fx?: number; fy?: number };
      _hideoutOn = v.enabled !== false;
      _hideoutSpot = typeof v.fx === 'number' && typeof v.fy === 'number' ? { fx: v.fx, fy: v.fy } : null;
    }
  } catch {
    /* keep defaults */
  }
  if (!hideoutListening) {
    hideoutListening = true;
    try {
      await listen<HideoutSpot>('hideout-button-moved', (e) => {
        _hideoutSpot = { fx: e.payload.fx, fy: e.payload.fy };
        saveHideout();
      });
    } catch {
      /* not running under Tauri */
    }
  }
  await pushHideout();
}

export function setHideoutButtonEnabled(on: boolean) {
  _hideoutOn = on;
  saveHideout();
  void pushHideout();
}

export function resetHideoutButtonSpot() {
  _hideoutSpot = null;
  saveHideout();
  void pushHideout();
}
