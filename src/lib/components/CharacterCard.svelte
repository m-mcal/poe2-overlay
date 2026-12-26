<script lang="ts">
  // The character on the Home tab: what it wears, its main numbers, and
  // roughly what it has cost so far.
  import { onMount } from 'svelte';
  import { activeCharacter } from '#lib/activeCharacter.svelte.js';
  import { effectiveProfile, iconFor, leaveOutSpend, loadUniqueIcons, restoreSpend, spending, viewChar } from '#lib/gear/gear.svelte.js';
  import { evalSet, holdsTwoHander } from '#lib/gear/score.js';
  import { dpsBothWays } from '#lib/gear/dps.js';
  import { GEAR_SLOT_LABEL, GEAR_SLOTS, type GearSlot } from '#lib/gear/items.js';
  import { RARITY_COLOR } from '#lib/pob.js';

  let { name, level, onopen }: { name: string; level: number; onopen?: () => void } = $props();

  onMount(() => void loadUniqueIcons());

  const AREA: Record<GearSlot, string> = {
    weapon1: 'weap', offhand: 'off', helm: 'helm', body: 'body', gloves: 'glove', boots: 'boots',
    amulet: 'amu', ring1: 'ring1', ring2: 'ring2', belt: 'belt',
  };

  const ch = $derived(viewChar());
  const prof = $derived(effectiveProfile());
  const slots = $derived(GEAR_SLOTS.filter((s) => s !== 'offhand' || !holdsTwoHander(ch.set)));
  const res = $derived.by(() => {
    const r = evalSet(GEAR_SLOTS.map((s) => ch.set[s]), prof, ch.base).res;
    return [
      { label: 'Fire', cls: 'fire', v: r.fireRes }, { label: 'Cold', cls: 'cold', v: r.coldRes },
      { label: 'Lightning', cls: 'light', v: r.lightRes }, { label: 'Chaos', cls: 'chaos', v: r.chaosRes },
    ];
  });
  /** Newest "in a fight" DPS of the two skills saved last. */
  const dps = $derived.by(() => {
    const pts = ch.dps ?? [];
    return [...new Set([...pts].reverse().map((p) => p.skill))].slice(0, 2).flatMap((skill) => {
      const p = dpsBothWays(pts, skill).fight.at(-1);
      return p ? [{ skill, text: `${p.est ? '~' : ''}${p.dps >= 10_000 ? `${Math.round(p.dps / 1000)}k` : p.dps.toLocaleString()}` }] : [];
    });
  });

  const FEW = 5;
  let all = $state(false);
  const spent = $derived(spending());
  /** Biggest first while short, newest first when opened. */
  const shown = $derived(all ? spent.list : [...spent.list].sort((a, b) => b.div - a.div).slice(0, FEW));
  const div = (n: number) => (n >= 10 ? n.toFixed(0) : n >= 0.95 ? n.toFixed(1) : n.toFixed(2));
  const day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
</script>

<div class="cc">
  <button class="cc-doll" type="button" onclick={() => onopen?.()} title="Open the Gear tab">
    {#each slots as s (s)}
      {@const it = ch.set[s]}
      {@const icon = iconFor(it)}
      <span class="cc-cell" class:empty={!it} style:grid-area={AREA[s]} style:border-color={it ? `color-mix(in srgb, ${RARITY_COLOR[it.rarity]} 45%, transparent)` : undefined}
        title={it ? [`${GEAR_SLOT_LABEL[s]}: ${it.name}`, it.base !== it.name ? it.base : '', ...it.mods].filter(Boolean).join('\n') : `${GEAR_SLOT_LABEL[s]}: empty`}>
        {#if icon}<img src={icon} alt={it?.name} loading="lazy" />{:else if it}<span class="cc-name" style:color={RARITY_COLOR[it.rarity]}>{it.name}</span>{/if}
      </span>
    {/each}
  </button>

  <div class="cc-info">
    <div class="cc-title">{name || 'Your character'}</div>
    <div class="cc-dim">Level {level || '–'}{activeCharacter.current?.cls ? ` ${activeCharacter.current.cls}` : ''}</div>
    <dl>
      {#each dps as d (d.skill)}<dt>{d.skill}</dt><dd title="DPS in a fight, from your last Path of Building save">{d.text} DPS</dd>{/each}
      {#if ch.pob}
        <dt>Energy shield</dt><dd>{Math.round(ch.base.esPool).toLocaleString()}</dd>
        <dt>Life</dt><dd>{Math.round(ch.base.lifePool).toLocaleString()}</dd>
      {/if}
    </dl>
    <div class="cc-res">
      {#each res as r (r.cls)}
        <span class={r.cls} class:under={r.cls !== 'chaos' && r.v < prof.resCap} title={`${r.label} resistance: ${Math.round(r.v)}% before the cap`}>{Math.min(prof.resCap, Math.round(r.v))}%</span>
      {/each}
    </div>
  </div>

  <div class="cc-spend">
    <div class="cc-dim">Spent on this character</div>
    {#if spent.list.length}
      <div class="cc-total">≈ {div(spent.total)}<small>div</small></div>
      <div class="cc-list" class:all>
        {#each shown as s (`${s.t}|${s.what}`)}
          <div class="cc-row" title={`${day(s.t)}: ${s.what}${s.auto ? '\nEstimated from the currency that left your stash around then' : ''}`}>
            {#if all}<span class="cc-dim cc-day">{day(s.t)}</span>{/if}
            <span class="cc-what">{s.what}</span>
            <span class="cc-div">{s.auto ? '~' : ''}{div(s.div)}</span>
            {#if all}<button type="button" class="cc-x" title="Leave this out of the total" onclick={() => leaveOutSpend(s)}>×</button>{/if}
          </div>
        {/each}
      </div>
    {:else}
      <p class="cc-dim">Nothing counted yet. New gear is matched to the currency that leaves your public stash tabs.</p>
    {/if}
    <div class="cc-foot">
      {#if spent.list.length > FEW}
        <button type="button" class="cc-link" onclick={() => (all = !all)}>{all ? 'Show biggest only' : `All ${spent.list.length} purchases`}</button>
      {/if}
      {#if spent.off}<button type="button" class="cc-link" onclick={restoreSpend}>Put back {spent.off} left out</button>{/if}
    </div>
    {#if all}<p class="cc-dim">In divines at the price on the day. Gear you sold isn't taken off. ~ = estimated from your stash.</p>{/if}
  </div>
</div>

<style>
  .cc {
    display: grid;
    grid-template-columns: 170px minmax(120px, 0.8fr) minmax(170px, 1.2fr);
    gap: 12px;
    background: var(--c-mid);
    border-radius: 4px;
    padding: 7px 8px;
    align-items: start;
  }
  @media (max-width: 520px) {
    .cc { grid-template-columns: 150px minmax(0, 1fr); }
    .cc-spend { grid-column: 1 / -1; }
  }
  .cc-doll {
    display: grid;
    grid-template-columns: 1.3fr 0.8fr 1.3fr 0.8fr 1.3fr;
    grid-auto-rows: 30px;
    grid-template-areas:
      'weap .     helm  amu   off'
      'weap ring1 body  ring2 off'
      'weap .     body  .     off'
      'glove glove belt boots boots';
    gap: 3px;
    padding: 0;
    background: none;
    border: 0;
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .cc-cell {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: var(--c-bg);
    border: 1px solid transparent;
    border-radius: 3px;
  }
  .cc-cell.empty { border: 1px dashed color-mix(in srgb, var(--c-primary) 20%, transparent); }
  .cc-cell img { width: 100%; height: 100%; object-fit: contain; padding: 2px; box-sizing: border-box; }
  .cc-name { font-size: 7px; line-height: 1.1; text-align: center; overflow-wrap: anywhere; }
  .cc-info, .cc-spend { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .cc-title { font-size: 13px; font-weight: 700; line-height: 1.2; overflow-wrap: anywhere; }
  .cc-dim { margin: 0; color: color-mix(in srgb, var(--c-primary) 55%, transparent); line-height: 1.4; }
  dl { display: grid; grid-template-columns: auto auto; justify-content: start; gap: 1px 10px; margin: 2px 0; }
  dt { color: color-mix(in srgb, var(--c-primary) 65%, transparent); }
  dd { margin: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
  .cc-res { display: flex; flex-wrap: wrap; gap: 8px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .fire { color: #f08a6a; }
  .cold { color: #7db4ee; }
  .light { color: #e5d05a; }
  .chaos { color: #cf86dd; }
  .under { text-decoration: underline wavy #fbbf24; text-underline-offset: 3px; }
  .cc-total { font-size: 20px; font-weight: 700; line-height: 1.1; color: var(--c-accent); font-variant-numeric: tabular-nums; }
  .cc-total small { margin-left: 3px; font-size: 10px; font-weight: 600; }
  .cc-list { display: flex; flex-direction: column; gap: 1px; }
  .cc-list.all { max-height: 110px; overflow-y: auto; padding-right: 4px; }
  .cc-row { display: flex; gap: 6px; align-items: baseline; flex: none; }
  .cc-day { flex: 0 0 38px; }
  .cc-what { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .cc-div { font-variant-numeric: tabular-nums; }
  .cc-foot { display: flex; flex-wrap: wrap; gap: 8px; }
  .cc-link, .cc-x { background: none; border: 0; padding: 0; color: var(--c-accent); font: inherit; cursor: pointer; }
  .cc-link { text-decoration: underline; }
  .cc-x { padding: 0 3px; }
</style>
