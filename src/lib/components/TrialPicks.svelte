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

  const best = $derived(data?.rows[0]);
  const worst = $derived(data?.rows.filter((r) => r.tier === 'D' || r.tier === 'F') ?? []);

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
  // Chip just above the modifier name, centred on it.
  function chipStyle(r: TrialPayload['rows'][number]) {
    return `left:${px(r.x + r.w / 2)};top:${px(r.y)}`;
  }
  const cls = (t: TrialTier) => (t === 'S' || t === 'A' ? 'take' : t === 'B' ? 'ok' : t === 'C' ? 'maybe' : 'avoid');
</script>

<div class="trial app-shell">
  {#if data}
    {#each data.rows as r (r.name)}
      <div class="chip {cls(r.tier)}" class:best={r === best} style={chipStyle(r)} title={r.note}>
        <b>{r.tier}</b>
        <span>{r === best && (r.tier === 'S' || r.tier === 'A') ? 'Best pick' : TIER_VERDICT[r.tier]}</span>
      </div>
    {/each}

    <div class="summary">
      {#if data.notice}
        <div class="notice">{data.notice}</div>
      {:else if best}
        <div class="title">Trial of Chaos</div>
        <div class="row take-line">
          <span>Take</span><b>{best.name}</b>
        </div>
        <div class="why">{best.note}</div>
        {#if worst.length}
          <div class="row avoid-line">
            <span>Avoid</span><b>{worst.map((w) => w.name).join(', ')}</b>
          </div>
          {#each worst.filter((w) => w.why) as w (w.name)}<div class="why">{w.why}</div>{/each}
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
    transform: translate(-50%, -115%);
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
    min-width: 260px;
    max-width: 460px;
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
  }
  .row span {
    width: 40px;
    flex: none;
    font-size: 11px;
  }
  .take-line span {
    color: #5fd18a;
  }
  .avoid-line {
    margin-top: 4px;
  }
  .avoid-line span {
    color: #e0665a;
  }
  .why {
    color: #a0aec0;
    font-size: 10px;
    margin-left: 48px;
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
