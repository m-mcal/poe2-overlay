<script lang="ts">
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import type { Snippet } from 'svelte';

  interface Props {
    title?: string;
    extra?: Snippet;
    controlsLeft?: Snippet;
    /** Force-update button: checks for a new release and installs it now. */
    onUpdate?: () => void;
    /** 'idle' | 'busy' | 'ready' (update waiting) | 'latest' (just checked, none) */
    updateState?: 'idle' | 'busy' | 'ready' | 'latest';
    updateTitle?: string;
    /** Green light when the game window is found; grey while it's closed. */
    gameDetected?: boolean;
    gameName?: string;
  }

  let { title = 'PoE2 Overlay', extra, controlsLeft, onUpdate, updateState = 'idle', updateTitle = 'Update now', gameDetected, gameName = 'Path of Exile 2' }: Props = $props();

  // Wordmark: render the "Exile" half bone-white, keep "Compass" red. Falls back
  // to the plain red title for any name that doesn't end in "Compass".
  const wordmark = $derived.by(() => {
    const m = title.replace(/^PoE2Overlay$/, 'PoE2 Overlay').match(/^(.*?)(compass|overlay)$/i);
    return m ? { lead: m[1], rest: m[2] } : { lead: '', rest: title };
  });

  const win = getCurrentWindow();

  async function close() { await win.close(); }
</script>

<header class="titlebar" data-tauri-drag-region>
  <div class="titlebar-left">
    <span class="brand-mark" aria-hidden="true"></span>
    <span class="app-title">{#if wordmark.lead}<span class="title-lead">{wordmark.lead}</span>{/if}{wordmark.rest}</span>
    {#if gameDetected !== undefined}
      <span
        class="game-light"
        class:on={gameDetected}
        title={gameDetected ? `${gameName} is running` : `${gameName} isn't running`}
        aria-label={gameDetected ? `${gameName} is running` : `${gameName} isn't running`}
        role="status"
      >
        <span class="game-dot" aria-hidden="true"></span>
        {#if gameDetected}<span class="game-label">In game</span>{/if}
      </span>
    {/if}
  </div>

  {#if extra}
    <div class="titlebar-center">
      {@render extra()}
    </div>
  {/if}

  <div class="titlebar-controls">
    {#if controlsLeft}
      {@render controlsLeft()}
    {/if}

    {#if onUpdate}
      <button
        class="ctrl-btn ctrl-update"
        class:busy={updateState === 'busy'}
        class:ready={updateState === 'ready'}
        class:latest={updateState === 'latest'}
        onclick={onUpdate}
        disabled={updateState === 'busy'}
        title={updateTitle}
        aria-label={updateTitle}
      >
        {#if updateState === 'latest'}
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="5 12 10 17 19 7" /></svg>
        {:else}
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36" /><polyline points="21 3 21 9 15 9" /></svg>
        {/if}
        {#if updateState === 'ready'}<span class="update-dot" aria-hidden="true"></span>{/if}
      </button>
    {/if}

    <button class="ctrl-btn ctrl-close" onclick={close} title="Close" aria-label="Close">
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <line x1="5" y1="5" x2="19" y2="19" />
        <line x1="19" y1="5" x2="5" y2="19" />
      </svg>
    </button>
  </div>
</header>

<style>
  .titlebar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 48px;
    /* 18px left aligns the wordmark with the content area's padding (the nav
       tabs sit at 18px); 11px right puts the close icon's optical edge at
       ~18px too (28px button, 14px icon → 7px inset inside the button). */
    padding: 0 11px 0 18px;

    /* Must sit above the PoeFrame overlay */
    position: relative;
    z-index: 200;

    background: var(--c-mid);
    border-bottom: 1px solid color-mix(in srgb, var(--c-accent) 20%, transparent);

    user-select: none;
    -webkit-user-select: none;
    flex-shrink: 0;
  }

  .game-light {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    margin-left: 4px;
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.04em;
    color: #4ade80;
  }

  .game-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: color-mix(in srgb, var(--c-accent) 30%, transparent);
  }

  .game-light.on .game-dot {
    background: #4ade80;
    box-shadow: 0 0 6px #4ade80;
  }

  .titlebar-left {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  /* Brand compass — the shared white-on-transparent mark used as a CSS mask
     so it follows the active theme's accent (same asset as the site/app icon). */
  .brand-mark {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    background: var(--c-red-bright);
    -webkit-mask: url('/compass-mark.png') center / contain no-repeat;
    mask: url('/compass-mark.png') center / contain no-repeat;
  }

  .app-title {
    /* Satoshi Black — the heaviest cut of the UI face gives the wordmark its
       display weight without a separate font family. */
    font-family: var(--font-ui);
    font-size: 12px;
    font-weight: 900;
    letter-spacing: 0.1em;
    color: var(--c-red-bright);
    text-transform: uppercase;
  }

  /* "Exile" half of the wordmark in bone; "Compass" keeps the red above */
  .title-lead {
    color: var(--c-primary);
  }

  .titlebar-center {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .titlebar-controls {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .ctrl-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border: none;
    background: transparent;
    color: var(--c-accent);
    cursor: pointer;
    transition: color 0.15s, opacity 0.15s;
    border-radius: var(--radius);
    opacity: 0.7;
  }

  .ctrl-btn:hover { opacity: 1; }

  .ctrl-update {
    position: relative;
  }
  .ctrl-update:hover,
  .ctrl-update.ready {
    color: var(--c-red-bright);
    opacity: 1;
  }
  .ctrl-update.latest {
    color: var(--c-success);
    opacity: 1;
  }
  .ctrl-update.busy svg {
    animation: ctrl-spin 0.9s linear infinite;
  }
  @keyframes ctrl-spin {
    to { transform: rotate(360deg); }
  }
  .update-dot {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--c-red-bright);
  }

  .ctrl-close:hover {
    color: var(--c-red-bright);
  }
</style>
