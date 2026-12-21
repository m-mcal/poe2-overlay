import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { invoke } from '@tauri-apps/api/core';
import { Image } from '@tauri-apps/api/image';
import { getCurrentWindow } from '@tauri-apps/api/window';

/** GitHub releases page — where non-AppImage Linux users get the new build. */
export const RELEASES_URL = 'https://github.com/m-mcal/poe2-overlay/releases/latest';

/** Whether the in-app updater can self-update this install. False for Linux
 *  `.deb` / AUR installs (Tauri's updater only replaces AppImages), so the UI
 *  should point those users to a manual update instead of failing. */
export async function isUpdateSupported(): Promise<boolean> {
  try {
    return await invoke<boolean>('update_supported');
  } catch {
    return true; // assume supported if the check itself fails
  }
}

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'uptodate' | 'error';
  version?: string;
  notes?: string;
  progress?: number; // 0–100
  error?: string;
}

/** Check GitHub releases for a newer signed build. Returns the Update handle
 *  (or null if up to date). Errors are thrown for the caller to surface. */
export async function checkForUpdate(): Promise<Update | null> {
  return check();
}

/** Download + install an update, reporting progress, then relaunch. */
export async function installUpdate(
  update: Update,
  onProgress?: (pct: number) => void,
): Promise<void> {
  let downloaded = 0;
  let total = 0;

  await update.downloadAndInstall((event) => {
    switch (event.event) {
      case 'Started':
        total = event.data.contentLength ?? 0;
        break;
      case 'Progress':
        downloaded += event.data.chunkLength;
        if (total > 0) onProgress?.(Math.round((downloaded / total) * 100));
        break;
      case 'Finished':
        onProgress?.(100);
        break;
    }
  });

  await relaunch();
}

/** How often the open app looks for a new release. The main window is often
 *  left open for days, so a check only at startup would never show updates. */
export const UPDATE_CHECK_INTERVAL_MS = 10 * 60 * 1000;

let badgeImage: Image | null = null;

/** A small orange dot with a dark ring, drawn as raw RGBA (no PNG decoder needed). */
async function dotImage(): Promise<Image> {
  if (badgeImage) return badgeImage;
  const size = 16;
  const rgba = new Uint8Array(size * size * 4);
  const c = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c);
      const i = (y * size + x) * 4;
      if (d <= 5.6) { rgba[i] = 0xf9; rgba[i + 1] = 0x73; rgba[i + 2] = 0x16; rgba[i + 3] = 255; }
      else if (d <= 7.4) { rgba[i] = 0x1a; rgba[i + 1] = 0x18; rgba[i + 2] = 0x16; rgba[i + 3] = 255; }
    }
  }
  badgeImage = await Image.new(rgba, size, size);
  return badgeImage;
}

/** Show (or clear) a dot on the app's taskbar icon so a waiting update is
 *  visible even when the window is behind the game. Windows only; a no-op
 *  elsewhere or if the call is refused. */
export async function setTaskbarUpdateBadge(on: boolean): Promise<void> {
  try {
    const win = getCurrentWindow();
    await win.setOverlayIcon(on ? await dotImage() : undefined);
  } catch {
    /* not supported on this platform */
  }
}
