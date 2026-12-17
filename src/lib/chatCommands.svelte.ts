// Chat command buttons: small footer buttons that send one chat command to
// the game per click (GGG allows one action per user input). Starts with
// /hideout; COMMANDS is the place to add more later.

import { invoke } from '@tauri-apps/api/core';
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
