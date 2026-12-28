<script lang="ts">
  // Suggested troop positions over the Battlefield screen. This window covers
  // the game's client area exactly, is click-through and never takes focus;
  // the main window fills it via `battle-advice` / POE2OVERLAY_BATTLE_V1.
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { listen } from '@tauri-apps/api/event';
  import { persistGet } from '#lib/persist.js';
  import { BATTLE_EVENT, BATTLE_KEY, type BattlePayload } from '#lib/battle/battleScan.svelte.js';

  // The watcher re-sends while the screen is open and hides this window when
  // it closes; this is only a safety net.
  const HIDE_AFTER_MS = 15_000;

  let data = $state<BattlePayload | null>(null);
  let dpr = $state(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  function apply(p: BattlePayload) {
    data = p;
    dpr = window.devicePixelRatio || 1;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => void invoke('battle_overlay_hide'), p.notice ? 1_500 : HIDE_AFTER_MS);
  }

  onMount(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      const raw = await persistGet(BATTLE_KEY);
      if (!cancelled && !data && raw) {
        try { apply(JSON.parse(raw)); } catch { /* ignore */ }
      }
    })();
    void listen<BattlePayload>(BATTLE_EVENT, (e) => apply(e.payload)).then((h) => {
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
</script>

<div class="battle app-shell">
  {#if data}
    {#each data.army as a, i (i)}
      {#if a.place !== undefined}
        <div class="num onarmy" class:back={a.place > 3} style="left:{px(a.x + 4)};top:{px(a.y + 4)}">{a.place + 1}</div>
      {:else if a.bench}
        <div class="ask" style="left:{px(a.x + a.w / 2)};top:{px(a.y + a.h * 0.35)}">Leave out</div>
      {:else if a.unread}
        <div class="ask" style="left:{px(a.x + a.w / 2)};top:{px(a.y + a.h * 0.35)}">Name not read</div>
      {:else if !a.name}
        <div class="ask" style="left:{px(a.x + a.w / 2)};top:{px(a.y + a.h * 0.35)}">Hover me</div>
      {/if}
    {/each}

    {#each data.enemies as e, i (i)}
      <div class={e.name ? 'foe' : 'ask'} style="left:{px(e.x)};top:{px(e.y - e.r * 1.75 < 80 * dpr ? e.y + e.r * 2.6 : e.y - e.r * 1.75)}">{e.name ?? (e.unread ? 'Name not read' : 'Hover me')}</div>
    {/each}

    {#each data.enemies.filter((e) => e.target) as e (e.x)}
      <svg class="target" viewBox="-50 -50 100 100" style="left:{px(e.x)};top:{px(e.y)};width:{px(e.r * 3.1)};height:{px(e.r * 3.1)}" aria-hidden="true">
        <g class="edge"><circle r="38" /><path d="M0-49V-29M0 38V29M-49 0H-29M49 0H29" /></g>
        <g><circle r="38" /><path d="M0-49V-29M0 38V29M-49 0H-29M49 0H29" /></g>
      </svg>
      <div class="killfirst" style="left:{px(e.x + e.r * 1.65)};top:{px(e.y)}">Kill first</div>
    {/each}

    {#each data.spots as s (s.place)}
      <div class="spot" class:back={s.place > 3} style="left:{px(s.x)};top:{px(s.y)}">
        <span class="num">{s.place + 1}</span>
        <span class="who"><b>{s.name}</b><em>{s.why}</em></span>
      </div>
    {/each}

    <div class="summary">
      {#if data.notice}
        <div class="notice">{data.notice}</div>
      {:else}
        <div class="title">Troop positions</div>
        {#if data.siegeAuto !== undefined}
          <p class="siege">This battle needs a siege weapon. The plan keeps area {data.siegeAuto + 1} for it. If its slot is somewhere else, pick the right number in Maps &gt; Army battles.</p>
        {/if}
        {#if data.mismatch}
          <p class="siege">These enemies don't add up to the game's {data.mismatch.toLocaleString('en')} Power, so a name may be wrong. Hover each enemy again to check.</p>
        {/if}
        {#if data.todoArmy}
          <p>Hover the {data.todoArmy === 1 ? 'portrait' : `${data.todoArmy} portraits`} marked "Hover me" in your army once each. After that the overlay knows them.</p>
        {:else if data.summary}
          <div class="headline">{data.summary.headline}</div>
          <p>{data.summary.detail}</p>
          {#if data.summary.target}<p>Kill first with your character: <b>{data.summary.target}</b>, the group with the red target</p>{/if}
          <p>Put each troop on the area with its number. 1-4 is the front line, 5-8 the back.</p>
        {/if}
        {#if data.todoEnemy}<p>{data.todoArmy ? 'Then hover' : 'Hover'} the enemies marked "Hover me" for better advice.</p>{/if}
        <div class="hint">An estimate from troop stats and counters · Alt+N turns this on/off</div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .target {
    position: absolute;
    transform: translate(-50%, -50%);
    fill: none;
    stroke: #ff3b30;
    stroke-width: 5;
    stroke-linecap: round;
  }
  .target .edge {
    stroke: rgba(0, 0, 0, 0.75);
    stroke-width: 9;
  }
  .killfirst {
    position: absolute;
    transform: translateY(-50%);
    padding: 2px 7px;
    border-radius: 3px;
    background: #b3201a;
    color: #fff;
    font-size: 18px;
    white-space: nowrap;
  }
  .battle {
    position: fixed;
    inset: 0;
    pointer-events: none;
    background: transparent;
    font-family: 'FontinSmallCaps', var(--font-ui, sans-serif);
    color: #f3ead7;
    overflow: hidden;
  }
  .num {
    display: inline-grid;
    place-items: center;
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: #1f6b3d;
    border: 1px solid #5fd18a;
    color: #fff;
    font-size: 18px;
    font-weight: 700;
    line-height: 1;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.7);
  }
  .num.back,
  .back .num {
    background: #24508a;
    border-color: #7fb2ee;
  }
  .onarmy {
    position: absolute;
  }
  .spot {
    position: absolute;
    transform: translate(-50%, -50%);
    display: flex;
    align-items: center;
    gap: 7px;
    width: max-content;
    max-width: 270px;
    padding: 4px 9px 4px 5px;
    border-radius: 5px;
    background: rgba(12, 10, 8, 0.88);
    border: 1px solid rgba(95, 209, 138, 0.7);
    line-height: 1.2;
  }
  .spot.back {
    border-color: rgba(127, 178, 238, 0.7);
  }
  .who b {
    display: block;
    font-size: 17px;
  }
  .who em {
    display: block;
    font-style: normal;
    font-size: 14px;
    color: #c3cad3;
  }
  .foe,
  .ask {
    position: absolute;
    transform: translate(-50%, -50%);
    padding: 1px 7px;
    border-radius: 4px;
    font-size: 15px;
    white-space: nowrap;
    background: rgba(12, 10, 8, 0.85);
    border: 1px solid rgba(224, 102, 90, 0.7);
    color: #ffd9d4;
  }
  .ask {
    background: rgba(60, 48, 14, 0.94);
    border-color: #e0b84a;
    color: #ffeebb;
  }
  .summary {
    position: absolute;
    top: 8%;
    left: 16px;
    width: 360px;
    padding: 9px 13px;
    border-radius: 6px;
    background: rgba(12, 10, 8, 0.9);
    border: 1px solid rgba(200, 170, 110, 0.5);
    font-size: 17px;
  }
  .summary p {
    margin: 4px 0 0;
    line-height: 1.3;
  }
  .summary .siege {
    color: #ffeebb;
  }
  .title {
    color: #c8aa6e;
  }
  .headline {
    margin-top: 4px;
    font-size: 21px;
    color: #d8ffe4;
  }
  .hint {
    color: #a0aec0;
    font-size: 14px;
    margin-top: 7px;
  }
  .notice {
    color: #c8aa6e;
    text-align: center;
    font-size: 14px;
  }
</style>
