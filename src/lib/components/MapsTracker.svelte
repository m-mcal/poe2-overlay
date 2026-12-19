<script lang="ts">
  // Maps tab: how many maps you've run this league, per day, which ones, and
  // how that compares with last league. Counted from Client.txt (one new map
  // instance = one run), so it includes everything since the league started.
  import { onMount } from 'svelte';
  import { loadLeagueWindows, loadMaps, maps, scanMaps } from '#lib/maps.svelte.js';
  import { dayKey, inWindow, mapName, windowStats } from '#lib/maps/mapRuns.js';

  let now = $state(Date.now());

  onMount(() => {
    void loadMaps().then(() => {
      if (maps.path) void scanMaps(maps.path);
    });
    void loadLeagueWindows();
    const t = setInterval(() => (now = Date.now()), 60 * 1000);
    return () => clearInterval(t);
  });

  const cur = $derived(maps.current ? windowStats(maps.runs, maps.current, now) : null);
  const prev = $derived(maps.previous ? windowStats(maps.runs, maps.previous, now) : null);
  const today = $derived(maps.runs.filter((r) => dayKey(r.t) === dayKey(now)).length);
  const week = $derived(maps.runs.filter((r) => r.t >= now - 7 * 86400000).length);
  const leagueDays = $derived(cur ? cur.days.length : 0);
  const perDay = $derived(cur && leagueDays ? cur.total / leagueDays : 0);
  /** Last league, up to the same league day as now, for a fair comparison. */
  const prevSoFar = $derived.by(() => {
    if (!maps.previous || !leagueDays) return null;
    const cutoff = maps.previous.start + (now - (maps.current?.start ?? now));
    return maps.runs.filter((r) => inWindow(r, maps.previous!) && r.t < cutoff).length;
  });
  const dayMax = $derived(cur ? Math.max(1, ...cur.days.map((d) => d.count)) : 1);
  const recent = $derived(
    [...(maps.current ? maps.runs.filter((r) => inWindow(r, maps.current!)) : maps.runs)].slice(-12).reverse(),
  );
  const allTime = $derived(maps.runs.length);

  function when(t: number): string {
    const d = new Date(t);
    const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return dayKey(t) === dayKey(now) ? hm : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${hm}`;
  }
  const shortDay = (k: string) => new Date(`${k}T12:00:00`).toLocaleDateString([], { day: 'numeric', month: 'short' });
</script>

<div class="maps">
  {#if !maps.path && maps.loaded && !maps.scanning}
    <div class="m-box">
      <p>Maps are counted from the game's log file. Set your <b>Client.txt</b> in Settings → Log file and they'll show up here, including every map since the league started.</p>
    </div>
  {:else if maps.scanning}
    <div class="m-box"><p>Reading Client.txt for your map runs…</p></div>
  {:else}
    <div class="m-stats">
      <div class="m-stat big">
        <span class="m-num">{cur ? cur.total : allTime}</span>
        <span class="m-lbl">{cur ? `maps this league (${maps.current?.name})` : 'maps in your log'}</span>
      </div>
      <div class="m-stat"><span class="m-num">{today}</span><span class="m-lbl">today</span></div>
      <div class="m-stat"><span class="m-num">{week}</span><span class="m-lbl">last 7 days</span></div>
      {#if cur}
        <div class="m-stat"><span class="m-num">{perDay.toFixed(1)}</span><span class="m-lbl">a day, over {leagueDays} days</span></div>
      {/if}
      {#if prev && maps.previous}
        <div class="m-stat" title={`${maps.previous.name}: ${prev.total} maps over the whole league`}>
          <span class="m-num">{prevSoFar ?? prev.total}</span>
          <span class="m-lbl">last league by day {leagueDays} ({prev.total} total)</span>
        </div>
      {/if}
    </div>

    {#if maps.error}<p class="m-dim">Couldn't read the log: {maps.error}</p>{/if}
    {#if !cur}<p class="m-dim">League start date not loaded yet (needs poe.ninja), so this counts every map in the log.</p>{/if}

    {#if cur && cur.days.length}
      <div class="m-sec">Maps per day</div>
      <div class="m-bars">
        {#each cur.days as d, i (d.day)}
          <div class="m-bar" title={`${shortDay(d.day)} (day ${i + 1}): ${d.count} map${d.count === 1 ? '' : 's'}`}>
            <span class="m-bar-n">{d.count || ''}</span>
            <div class="m-bar-fill" style:height={`calc((100% - 20px) * ${d.count / dayMax})`}></div>
            <span class="m-bar-d">{i + 1}</span>
          </div>
        {/each}
      </div>
    {/if}

    <div class="m-cols">
      <div class="m-col">
        <div class="m-sec">Most run</div>
        {#each (cur?.top ?? []).slice(0, 10) as t (t.area)}
          <div class="m-row"><span>{mapName(t.area)}</span><span class="m-dim">{t.count}</span></div>
        {:else}
          <p class="m-dim">No maps yet this league.</p>
        {/each}
      </div>
      <div class="m-col">
        <div class="m-sec">Recent</div>
        {#each recent as r (r.area + r.seed)}
          <div class="m-row"><span>{mapName(r.area)} <span class="m-dim">lvl {r.level}</span></span><span class="m-dim">{when(r.t)}</span></div>
        {/each}
      </div>
    </div>
  {/if}
</div>

<style>
  .maps {
    display: flex;
    flex-direction: column;
    gap: 8px;
    height: 100%;
    min-height: 0;
    overflow-y: auto;
    color: var(--c-primary);
    font-size: 10px;
    padding-top: 4px;
  }
  .m-box {
    background: var(--c-mid);
    border-radius: 4px;
    padding: 10px 12px;
    line-height: 1.45;
  }
  .m-box p { margin: 0; }
  .m-stats { display: flex; flex-wrap: wrap; gap: 6px; }
  .m-stat {
    display: flex;
    flex-direction: column;
    background: var(--c-mid);
    border-radius: 4px;
    padding: 5px 9px;
    min-width: 60px;
  }
  .m-stat.big .m-num { color: var(--c-accent); font-size: 20px; }
  .m-num { font-size: 15px; font-weight: 700; line-height: 1.1; font-variant-numeric: tabular-nums; }
  .m-lbl, .m-dim { color: color-mix(in srgb, var(--c-primary) 55%, transparent); }
  .m-dim { margin: 0; }
  .m-sec { font-weight: 600; font-size: 10px; color: var(--c-accent); margin-bottom: 2px; }
  .m-bars {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 80px;
    background: var(--c-mid);
    border-radius: 4px;
    padding: 4px 6px;
  }
  .m-bar {
    flex: 1 1 0;
    min-width: 4px;
    max-width: 28px;
    height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    align-items: center;
  }
  .m-bar-fill {
    width: 100%;
    min-height: 1px;
    background: var(--c-accent);
    border-radius: 2px 2px 0 0;
  }
  .m-bar-n, .m-bar-d { font-size: 8px; line-height: 1.2; font-variant-numeric: tabular-nums; }
  .m-bar-d { color: color-mix(in srgb, var(--c-primary) 45%, transparent); }
  .m-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .m-col { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .m-row {
    display: flex;
    justify-content: space-between;
    gap: 6px;
    background: var(--c-mid);
    border-radius: 3px;
    padding: 2px 6px;
    white-space: nowrap;
  }
  .m-row > span:first-child { overflow: hidden; text-overflow: ellipsis; }
</style>
