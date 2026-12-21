<script lang="ts">
  // "Take" / "Avoid" chips beside the Trial of Chaos modifiers on screen. This
  // window covers the game's client area exactly, is click-through and never
  // takes focus; the main window fills it via `trial-picks` / POE2OVERLAY_TRIAL_V1.
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { listen } from '@tauri-apps/api/event';
  import { persistGet } from '#lib/persist.js';
  import { TIER_VERDICT, TRIAL_EVENT, TRIAL_KEY, type TrialPayload, type TrialTier } from '#lib/trial/trialMods.js';

  // The watcher re-sends while the choice is open and hides this window when
  // it closes; this is only a safety net.
  const HIDE_AFTER_MS = 15_000;

  let data = $state<TrialPayload | null>(null);
  let dpr = $state(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const list = $derived(data?.seen ?? data?.rows ?? []);
  const best = $derived(list[0]);

  function apply(p: TrialPayload) {
    data = p;
    dpr = window.devicePixelRatio || 1;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => void invoke('trial_overlay_hide'), p.notice ? 1_500 : HIDE_AFTER_MS);
  }

  onMount(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      const raw = await persistGet(TRIAL_KEY);
      if (!cancelled && !data && raw) {
        try { apply(JSON.parse(raw)); } catch { /* ignore */ }
      }
    })();
    void listen<TrialPayload>(TRIAL_EVENT, (e) => apply(e.payload)).then((h) => {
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
  // Chip to the right of the modifier name (the hovered icon's tooltip), or
  // to its left near the screen edge.
  function chipStyle(r: TrialPayload['rows'][number]) {
    const right = r.x + r.w + 10 * dpr;
    const nearEdge = right > window.innerWidth * dpr - 140 * dpr;
    const pos = nearEdge
      ? `right:${px(window.innerWidth * dpr - r.x + 10 * dpr)}`
      : `left:${px(right)}`;
    return `${pos};top:${px(r.y + r.h / 2)}`;
  }
  const cls = (t: TrialTier) => (t === 'S' || t === 'A' ? 'take' : t === 'B' ? 'ok' : t === 'C' ? 'maybe' : 'avoid');
</script>

<div class="trial app-shell">
  {#if data}
    {#each data.slots ?? [] as sl, i (i)}
      <div
        class="chip slot {sl.tier ? cls(sl.tier) : 'unknown'}"
        class:best={!!sl.name && sl.name === best?.name}
        style="left:{px(sl.x)};top:{px(sl.y + sl.r * 1.4)}"
      >
        {#if sl.tier}<b>{sl.tier}</b><span>{TIER_VERDICT[sl.tier]}</span>{:else}<span>Hover me</span>{/if}
      </div>
    {/each}
    {#each data.rows as r (r.name)}
      <div class="chip {cls(r.tier)}" class:best={r.name === best?.name} style={chipStyle(r)}>
        <b>{r.tier}</b>
        <span>{TIER_VERDICT[r.tier]}</span>
      </div>
    {/each}

    <div class="summary">
      {#if data.notice}
        <div class="notice">{data.notice}</div>
      {:else}
        <div class="title">Trial of Chaos</div>
        {#if !list.length}
          <div class="why first">Hover each modifier icon once. After that the overlay knows its picture and rates it by itself.</div>
        {:else}
          {#each list as r (r.name)}
            <div class="row {cls(r.tier)}-line" class:top={r.name === best?.name}>
              <span><b class="tier {cls(r.tier)}">{r.tier}</b>{TIER_VERDICT[r.tier]}</span>
              <em>{r.name}</em>
            </div>
            <div class="why">{r.why ?? r.note}</div>
          {/each}
          {#if (data.slots ?? []).some((sl) => !sl.name)}<div class="why first">Hover the icons marked "Hover me" to learn them.</div>{/if}
        {/if}
        <div class="hint">ConquestCapped 1.0 tier list · Alt+B turns these on/off</div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .trial {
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
    gap: 5px;
    padding: 2px 8px 2px 3px;
    border-radius: 4px;
    font-size: 12px;
    line-height: 1.2;
    white-space: nowrap;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
    border: 1px solid;
  }
  .chip b {
    display: inline-grid;
    place-items: center;
    width: 16px;
    height: 16px;
    border-radius: 3px;
    background: rgba(0, 0, 0, 0.35);
    font-size: 11px;
  }
  .chip.slot {
    transform: translateX(-50%);
  }
  .unknown {
    background: rgba(12, 10, 8, 0.85);
    border-color: rgba(160, 174, 192, 0.6);
    color: #cbd5e0;
    padding: 2px 8px;
  }
  .take {
    background: rgba(20, 60, 36, 0.92);
    border-color: #5fd18a;
    color: #d8ffe4;
  }
  .take.best {
    box-shadow: 0 0 0 2px rgba(95, 209, 138, 0.45), 0 1px 4px rgba(0, 0, 0, 0.6);
  }
  .ok {
    background: rgba(12, 10, 8, 0.9);
    border-color: rgba(200, 170, 110, 0.6);
  }
  .maybe {
    background: rgba(60, 48, 14, 0.92);
    border-color: #e0b84a;
    color: #ffeebb;
  }
  .avoid {
    background: rgba(70, 18, 16, 0.94);
    border-color: #e0665a;
    color: #ffd9d4;
  }
  .summary {
    position: absolute;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    width: 340px;
    padding: 8px 12px;
    border-radius: 6px;
    background: rgba(12, 10, 8, 0.9);
    border: 1px solid rgba(200, 170, 110, 0.5);
    font-size: 12px;
  }
  .summary:empty {
    display: none;
  }
  .title {
    color: #c8aa6e;
    margin-bottom: 4px;
  }
  .row {
    display: flex;
    gap: 8px;
    align-items: baseline;
    margin-top: 5px;
  }
  .row span {
    width: 62px;
    flex: none;
    font-size: 11px;
    display: flex;
    gap: 4px;
    align-items: center;
  }
  .row em {
    font-style: normal;
    font-weight: 600;
  }
  .row.top em {
    color: #d8ffe4;
  }
  .tier {
    display: inline-grid;
    place-items: center;
    width: 15px;
    height: 15px;
    border-radius: 3px;
    font-size: 10px;
  }
  .take-line span { color: #5fd18a; }
  .maybe-line span { color: #e0b84a; }
  .avoid-line span { color: #e0665a; }
  .why {
    color: #a0aec0;
    font-size: 10px;
    margin-left: 70px;
  }
  .why.first {
    margin: 2px 0 0;
    font-size: 11px;
  }
  .hint {
    color: #a0aec0;
    font-size: 10px;
    margin-top: 6px;
  }
  .notice {
    color: #c8aa6e;
    text-align: center;
    font-size: 14px;
  }
</style>
