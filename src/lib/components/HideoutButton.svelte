<script lang="ts">
  // The Hideout button over the game (above the life globe). This tiny window
  // never takes focus; Rust keeps it on the game and hides it while another
  // app is in front. Click = one /hideout. Drag = move it; the new spot is
  // saved by the main window. `app-shell` is the marker app.html's startup
  // watchdog looks for; without it a "UI did not initialize" box covers us.
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { getCurrentWindow } from '@tauri-apps/api/window';

  const DRAG_PX = 4;

  let busy = $state(false);
  let failed = $state(false);
  let down: { x: number; y: number } | null = null;
  let dragging = false;

  onMount(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    document.body.style.overflow = 'hidden';
  });

  function onDown(e: PointerEvent) {
    if (e.button !== 0) return;
    down = { x: e.screenX, y: e.screenY };
    dragging = false;
  }

  async function onMove(e: PointerEvent) {
    if (!down || dragging) return;
    if (Math.abs(e.screenX - down.x) + Math.abs(e.screenY - down.y) < DRAG_PX) return;
    dragging = true;
    down = null;
    await invoke('hideout_button_drag_start');
    await getCurrentWindow().startDragging();
  }

  async function onUp(e: PointerEvent) {
    if (e.button !== 0 || !down || dragging) return;
    down = null;
    if (busy) return;
    busy = true;
    try {
      await invoke('hideout_button_press');
    } catch {
      failed = true;
      setTimeout(() => (failed = false), 1500);
    } finally {
      busy = false;
    }
  }
</script>

<button
  type="button"
  class="hideout app-shell"
  class:busy
  class:failed
  title="Go to hideout (/hideout). Drag to move."
  aria-label="Go to hideout"
  onpointerdown={onDown}
  onpointermove={onMove}
  onpointerup={onUp}
  onpointerleave={() => (down = null)}
>
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M3 11 12 4l9 7" /><path d="M5 10v10h14V10" /><path d="M10 20v-6h4v6" />
  </svg>
</button>

<style>
  :global(html),
  :global(body) {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: transparent;
    overflow: hidden;
  }
  .hideout {
    box-sizing: border-box;
    display: grid;
    place-items: center;
    /* A square at the top-left even if Windows makes the window wider. */
    width: min(100vw, 100vh);
    height: min(100vw, 100vh);
    padding: 18%;
    margin: 0;
    border: 2px solid #8a6d3b;
    border-radius: 6px;
    background: linear-gradient(180deg, #2b241b 0%, #15110c 100%);
    color: #d9b878;
    cursor: pointer;
    opacity: 0.85;
    transition: opacity 0.1s ease, border-color 0.1s ease, color 0.1s ease;
    user-select: none;
    -webkit-user-select: none;
    touch-action: none;
  }
  .hideout svg {
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
  .hideout:hover {
    opacity: 1;
    border-color: #c9a25a;
    color: #f3d79c;
  }
  .hideout:active,
  .hideout.busy {
    background: linear-gradient(180deg, #15110c 0%, #2b241b 100%);
  }
  .hideout.failed {
    border-color: #b33a2e;
    color: #e0675b;
  }
</style>
