<script lang="ts">
  // Price chips over a Verisium Remnant's reward list. This window covers the
  // game's client area exactly, is click-through and never takes focus; the
  // main window fills it via `remnant-prices` / POE2OVERLAY_REMNANT_V1.
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { listen } from '@tauri-apps/api/event';
  import { persistGet } from '#lib/persist.js';
  import { formatPrice } from '#lib/price/remnant.js';
  import { REMNANT_EVENT, REMNANT_KEY, type RemnantPayload } from '#lib/price/remnantScan.js';

  // The watcher re-sends prices every few seconds while the reward list is
  // open and hides this window when it closes; this is only a safety net.
  const HIDE_AFTER_MS = 15_000;

  let data = $state<RemnantPayload | null>(null);
  let dpr = $state(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const best = $derived(data?.rows[0]);
  const top = $derived(data?.rows.slice(0, 5) ?? []);

  function apply(p: RemnantPayload) {
    data = p;
    dpr = window.devicePixelRatio || 1;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => void invoke('remnant_overlay_hide'), p.notice ? 1_500 : p.rows.length ? HIDE_AFTER_MS : 6_000);
  }

  onMount(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      const raw = await persistGet(REMNANT_KEY);
      if (!cancelled && !data && raw) {
        try { apply(JSON.parse(raw)); } catch { /* ignore */ }
      }
    })();
    void listen<RemnantPayload>(REMNANT_EVENT, (e) => apply(e.payload)).then((h) => {
      if (cancelled) h();
      else unlisten = h;
    });
    return () => {
      cancelled = true;
      clearTimeout(hideTimer);
      unlisten?.();
    };
  });

  const px = (v: number) => `${v / dpr}px`;
  // Chip to the right of the reward text, or to its left near the screen edge.
  function chipStyle(r: RemnantPayload['rows'][number]) {
    const right = r.x + r.w + 10 * dpr;
    const nearEdge = right > window.innerWidth * dpr - 140 * dpr;
    const pos = nearEdge
      ? `right:${px(window.innerWidth * dpr - r.x + 10 * dpr)}`
      : `left:${px(right)}`;
    return `${pos};top:${px(r.y + r.h / 2)}`;
  }
</script>

<div class="remnant app-shell">
  {#if data}
    {#each data.rows as r, i (i)}
      <div class="chip" class:best={r === best} style={chipStyle(r)}>
        {#if r.image?.startsWith('https://')}<img src={r.image} alt="" />{/if}
        <span>{formatPrice(r.exalted, r.divine)}</span>
        {#if r.qty > 1}<small>({r.qty}×)</small>{/if}
      </div>
    {/each}

    <div class="summary">
      {#if data.notice}
        <div class="notice">{data.notice}</div>
      {:else if data.error}
        <div class="msg">{data.error}</div>
      {:else if !data.rows.length}
        <div class="msg">
          No priced rewards found. Open the Remnant's reward list so the names are on screen, then press
          the hotkey again.
        </div>
      {:else}
        <div class="title">Remnant rewards <small>{data.league}</small></div>
        {#each top as r, i (i)}
          <div class="row" class:best={r === best}>
            <span class="name">{r.qty > 1 ? `${r.qty}× ` : ''}{r.name}</span>
            <span class="val">{formatPrice(r.exalted, r.divine)}</span>
          </div>
        {/each}
        <div class="hint">poe.ninja prices · Alt+V turns these on/off</div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .remnant {
    position: fixed;
    inset: 0;
    pointer-events: none;
    background: transparent;
    font-family: 'FontinSmallCaps', var(--font-ui, sans-serif);
    color: #f3ead7;
    overflow: hidden;
  }
  .chip {
    position: absolute;
    transform: translateY(-50%);
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px 2px 4px;
    border-radius: 4px;
    background: rgba(12, 10, 8, 0.88);
    border: 1px solid rgba(200, 170, 110, 0.55);
    font-size: 14px;
    line-height: 1.2;
    white-space: nowrap;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
  }
  .chip img {
    width: 18px;
    height: 18px;
    object-fit: contain;
  }
  .chip small {
    opacity: 0.7;
    font-size: 11px;
  }
  .chip.best {
    border-color: #5fd18a;
    background: rgba(20, 60, 36, 0.92);
    color: #d8ffe4;
  }
  .summary {
    position: absolute;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    min-width: 260px;
    max-width: 420px;
    padding: 8px 12px;
    border-radius: 6px;
    background: rgba(12, 10, 8, 0.9);
    border: 1px solid rgba(200, 170, 110, 0.5);
    font-size: 14px;
  }
  .title {
    color: #c8aa6e;
    margin-bottom: 4px;
  }
  .title small {
    color: #a0aec0;
    font-size: 11px;
    margin-left: 6px;
  }
  .row {
    display: flex;
    justify-content: space-between;
    gap: 16px;
  }
  .row.best {
    color: #5fd18a;
  }
  .hint,
  .msg {
    color: #a0aec0;
    font-size: 12px;
    margin-top: 4px;
  }
  .notice {
    color: #c8aa6e;
    text-align: center;
    font-size: 16px;
  }
  .msg {
    color: #f3ead7;
    font-size: 13px;
  }
</style>
