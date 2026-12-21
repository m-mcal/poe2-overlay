<script lang="ts">
  import type { Snippet } from 'svelte';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { listen } from '@tauri-apps/api/event';
  import { persistGet, persistSet } from '#lib/persist.js';
  import { applyTheme, type ThemeId } from '#lib/theme.svelte.js';

  let { children }: { children?: Snippet } = $props();

  const THEME_KEY = 'EXILECOMPASS_THEME_V1';

  // Widget windows are a separate document from the main window and never run
  // its startup loadTheme() — apply whatever theme is currently saved (via
  // theme.svelte.ts's persist.ts mirror) on open, then follow live changes.
  $effect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    let liveSet = false;
    (async () => {
      const saved = await persistGet(THEME_KEY);
      if (!cancelled && !liveSet && saved) applyTheme(saved as ThemeId);
    })();

    (async () => {
      const handle = await listen<{ theme: ThemeId }>('ec-theme-changed', (event) => {
        liveSet = true;
        applyTheme(event.payload.theme);
      });
      if (cancelled) handle();
      else unlisten = handle;
    })();

    return () => {
      cancelled = true;
      unlisten?.();
    };
  });

  // The window's own label is the natural per-widget persistence key — no
  // need to thread it through as a prop from the /widget route.
  const label = getCurrentWindow().label;
  const OPACITY_KEY = `EXILECOMPASS_WIDGET_OPACITY_V1_${label}`;
  const POS_KEY = `EXILECOMPASS_WIDGET_POS_V1_${label}`;
  const SIZE_KEY = `EXILECOMPASS_WIDGET_SIZE_V1_${label}`;

  // Opacity is controlled from Settings (main window), not a slider here —
  // this widget only reads its last-set value on mount and listens for live
  // changes (see widgets.ts's getWidgetOpacity/setWidgetOpacity).
  let opacity = $state(1);

  $effect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    let liveSet = false;
    (async () => {
      const saved = await persistGet(OPACITY_KEY);
      const parsed = saved ? parseFloat(saved) : NaN;
      if (!cancelled && !liveSet && !Number.isNaN(parsed)) opacity = parsed;
    })();

    (async () => {
      const handle = await listen<{ label: string; opacity: number }>('ec-widget-opacity', (event) => {
        if (event.payload.label === label) {
          liveSet = true;
          opacity = event.payload.opacity;
        }
      });
      if (cancelled) handle();
      else unlisten = handle;
    })();

    return () => {
      cancelled = true;
      unlisten?.();
    };
  });

  async function close() {
    const win = getCurrentWindow();
    // The price check stays loaded (hidden) so the next Alt+D is instant.
    if (win.label === 'widget-price-check') await win.hide();
    else await win.close();
  }

  // Debounced position save so a drag doesn't spam disk writes.
  $effect(() => {
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    (async () => {
      const win = getCurrentWindow();
      const handle = await win.onMoved(() => {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(async () => {
          try {
            const pos = await win.outerPosition();
            await persistSet(POS_KEY, JSON.stringify({ x: pos.x, y: pos.y }));
          } catch { /* best effort */ }
        }, 400);
      });
      if (cancelled) handle();
      else unlisten = handle;
    })();

    return () => {
      cancelled = true;
      if (saveTimer) clearTimeout(saveTimer);
      unlisten?.();
    };
  });

  // Remember the size the widget was dragged to, in logical pixels (the unit
  // the Rust window builder takes), so it reopens at that size next time.
  $effect(() => {
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    (async () => {
      const win = getCurrentWindow();
      const handle = await win.onResized(() => {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(async () => {
          try {
            const scale = await win.scaleFactor();
            const size = (await win.innerSize()).toLogical(scale);
            await persistSet(SIZE_KEY, JSON.stringify({ width: Math.round(size.width), height: Math.round(size.height) }));
          } catch { /* best effort */ }
        }, 400);
      });
      if (cancelled) handle();
      else unlisten = handle;
    })();

    return () => {
      cancelled = true;
      if (saveTimer) clearTimeout(saveTimer);
      unlisten?.();
    };
  });
</script>

<!-- `app-shell` here is a marker only, not styling: app.html's bootstrap
     watchdog does a plain `document.querySelector('.app-shell')` 5s after
     load and shows a "failed to render" overlay if nothing matches. It's not
     Svelte-scoped, so this doesn't pull in +page.svelte's `.app-shell` rule
     (100vw/100vh opaque panel) — only `.widget-shell` below applies here. -->
<div class="widget-shell app-shell" style={`opacity:${opacity}`}>
  <div class="widget-header" data-tauri-drag-region>
    <button class="widget-close" onclick={close} title="Close">×</button>
  </div>
  <div class="widget-body">
    {@render children?.()}
  </div>
</div>

<style>
  :global(html, body) {
    margin: 0;
    padding: 0;
    background: transparent;
    overflow: hidden;
  }

  .widget-shell {
    display: flex;
    flex-direction: column;
    height: 100vh;
    width: 100vw;
    color: var(--c-primary);
    font-family: var(--font-ui);
    font-size: 10px;
  }

  .widget-header {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    min-height: 20px;
    padding: 4px 6px;
    background: color-mix(in srgb, var(--c-mid) 85%, transparent);
    border-bottom: 1px solid color-mix(in srgb, var(--c-accent) 25%, transparent);
    cursor: move;
  }

  .widget-close {
    background: none;
    border: none;
    color: var(--c-accent);
    cursor: pointer;
    font-size: 13px;
    line-height: 1;
    padding: 0 4px;
  }

  .widget-close:hover {
    color: var(--c-red-bright);
  }

  .widget-body {
    flex: 1;
    overflow: auto;
  }
</style>
