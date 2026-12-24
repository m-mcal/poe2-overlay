<script lang="ts">
  // Maps tab: how many maps you've run this league, per day, which ones, and
  // how that compares with last league. Counted from Client.txt (one new map
  // instance = one run), so it includes everything since the league started.
  // Time in a map counts only while you're inside it, not hideout trips.
  import { onMount } from 'svelte';
  import { loadWealthEvents, wealth, type WealthEvent } from '#lib/wealth.svelte.js';
  import { hiddenRun, loadLeagueWindows, loadMaps, maps, scanMaps, setMapHidden, setRunHidden } from '#lib/maps.svelte.js';
  import { dayKey, fmtDur, inWindow, mapName, inferTiers, runKey, runMs, windowStats, type MapRun } from '#lib/maps/mapRuns.js';

  let now = $state(Date.now());

  onMount(() => {
    void loadMaps().then(() => {
      if (maps.path) void scanMaps(maps.path);
    });
    void loadLeagueWindows();
    void loadWealthEvents();
    const t = setInterval(() => (now = Date.now()), 60 * 1000);
    return () => clearInterval(t);
  });

  type Chart = 'count' | 'time' | 'avg';
  type Sort = 'count' | 'ms' | 'avg';
  let chart = $state<Chart>('count');
  let sort = $state<Sort>('count');
  let group = $state<'map' | 'tier'>('map');

  const msOf = (r: MapRun) => runMs(r, maps.open, maps.lastT);
  const cur = $derived(maps.current ? windowStats(maps.runs, maps.current, now, msOf) : null);
  const prev = $derived(maps.previous ? windowStats(maps.runs, maps.previous, now, msOf) : null);
  const avgMs = $derived(cur && cur.total ? cur.ms / cur.total : 0);
  const tiers = $derived(inferTiers(maps.runs));
  const tierOf = (r: MapRun) => tiers.get(runKey(r)) ?? 1;
  const tierLabel = (r: MapRun) => `T${tierOf(r)}`;
  /** Per map, or per waystone tier (with each map's highest tier shown). */
  const perMap = $derived.by(() => {
    const leagueRuns = maps.current ? maps.runs.filter((r) => inWindow(r, maps.current!)) : [];
    const acc = new Map<string, { key: string; label: string; count: number; ms: number; tiers: Set<number> }>();
    for (const r of leagueRuns) {
      const tier = tierOf(r);
      const key = group === 'map' ? r.area : String(tier);
      const v = acc.get(key) ?? { key, label: group === 'map' ? mapName(r.area) : `Tier ${tier}`, count: 0, ms: 0, tiers: new Set<number>() };
      v.count++;
      v.ms += msOf(r);
      v.tiers.add(tier);
      acc.set(key, v);
    }
    const rows = [...acc.values()].map((t) => {
      const ts = [...t.tiers].sort((a, b) => a - b);
      const range = ts.length > 1 ? `T${ts[0]}-${ts[ts.length - 1]}` : `T${ts[0]}`;
      return { ...t, range, avg: t.count ? t.ms / t.count : 0 };
    });
    return rows.sort((a, b) => (sort === 'count' ? b.count - a.count || b.ms - a.ms : sort === 'ms' ? b.ms - a.ms : b.avg - a.avg));
  });
  const dayVal = (d: { count: number; ms: number }) => (chart === 'count' ? d.count : chart === 'time' ? d.ms : d.count ? d.ms / d.count : 0);
  const dayLabel = (d: { count: number; ms: number }) =>
    chart === 'count' ? (d.count ? String(d.count) : '') : dayVal(d) ? shortDur(dayVal(d)) : '';
  /** Compact for the bar labels: "2.5h", "14m". */
  function shortDur(ms: number): string {
    const m = ms / 60000;
    return m >= 90 ? `${(m / 60).toFixed(1)}h` : `${Math.round(m)}m`;
  }
  const isOpen = (r: MapRun) => maps.open?.key === runKey(r);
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
  const dayMax = $derived(cur ? Math.max(1, ...cur.days.map(dayVal)) : 1);
  const recent = $derived(
    [...(maps.current ? maps.runs.filter((r) => inWindow(r, maps.current!)) : maps.runs)].slice(-100).reverse(),
  );
  const allTime = $derived(maps.runs.length);

  function when(t: number): string {
    const d = new Date(t);
    const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return dayKey(t) === dayKey(now) ? hm : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${hm}`;
  }
  const shortDay = (k: string) => new Date(`${k}T12:00:00`).toLocaleDateString([], { day: 'numeric', month: 'short' });

  // --- map time over time: one dot per run, in order, with a rolling average ---
  /** Runs shorter than this were a quick load in and out, not a real clear. */
  const MIN_RUN_MS = 20_000;
  const AVG_OF = 10;
  const W = 600;
  const H = 130;
  const PAD = { l: 34, r: 24, t: 6, b: 16 };
  /** Gear put on within this long of the previous piece shares one marker. */
  const GEAR_GROUP_MS = 60 * 60 * 1000;
  type GearGroup = { t: number; end: number; events: WealthEvent[] };
  /** This league's gear changes (recorded since the Wealth tab's gear markers, 19 Dec), grouped. */
  const gearGroups = $derived.by(() => {
    const w = maps.current;
    if (!w) return [] as GearGroup[];
    const out: GearGroup[] = [];
    for (const e of wealth.events) {
      if (e.kind !== 'gear' || e.t < w.start) continue;
      const g = out[out.length - 1];
      if (g && e.t - g.end <= GEAR_GROUP_MS) {
        g.events.push(e);
        g.end = e.t;
      } else out.push({ t: e.t, end: e.t, events: [e] });
    }
    return out;
  });
  let openGear = $state<number | null>(null);
  const gearLines = (g: GearGroup) => g.events.flatMap((e) => e.lines.map((l) => l.text));
  function gearTitle(g: GearGroup): string {
    const n = gearLines(g).length;
    const span = g.end > g.t ? `${when(g.t)} to ${new Date(g.end).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : when(g.t);
    return `${n} gear change${n === 1 ? '' : 's'}, ${span}`;
  }

  const trend = $derived.by(() => {
    if (!maps.current) return null;
    const pts = maps.runs
      .filter((r) => inWindow(r, maps.current!))
      .map((r) => ({ r, ms: msOf(r) }))
      .filter((p) => p.ms >= MIN_RUN_MS);
    if (pts.length < 2) return null;
    // Scale to the 95th percentile so one AFK hour doesn't flatten the rest.
    const sorted = pts.map((p) => p.ms).sort((a, b) => a - b);
    const top = Math.max(60_000, sorted[Math.floor((sorted.length - 1) * 0.95)]);
    const yMax = Math.ceil(top / 300_000) * 300_000; // whole 5 minutes
    const yTier = (t: number) => PAD.t + (1 - (t - 1) / 15) * (H - PAD.t - PAD.b);
    const x = (i: number) => PAD.l + (i / (pts.length - 1)) * (W - PAD.l - PAD.r);
    const y = (ms: number) => PAD.t + (1 - Math.min(ms, yMax) / yMax) * (H - PAD.t - PAD.b);
    const avg = pts.map((_, i) => {
      const win = pts.slice(Math.max(0, i - AVG_OF + 1), i + 1);
      return win.reduce((a, p) => a + p.ms, 0) / win.length;
    });
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ y: y(yMax * f), label: shortDur(yMax * f) }));
    // A label under the first run of each league day (thinned to fit).
    const days: { x: number; label: string }[] = [];
    let lastDay = '';
    pts.forEach((p, i) => {
      const k = dayKey(p.r.t);
      if (k === lastDay) return;
      lastDay = k;
      const dx = x(i);
      if (!days.length || dx - days[days.length - 1].x > 38) days.push({ x: dx, label: shortDay(k) });
    });
    // Gear markers sit between the last run before the change and the first after it.
    const gear = gearGroups.map((g, gi) => {
      const idx = pts.findIndex((p) => p.r.t >= g.t);
      const gx = idx === -1 ? x(pts.length - 1) + 4 : idx === 0 ? x(0) - 4 : (x(idx - 1) + x(idx)) / 2;
      return { i: gi, x: gx, title: `${gearTitle(g)}:\n${gearLines(g).join('\n')}\n(click to pin this note)` };
    });
    return {
      gear,
      dots: pts.map((p, i) => ({ x: x(i), y: y(p.ms), over: p.ms > yMax, key: runKey(p.r), title: `${mapName(p.r.area)} ${tierLabel(p.r)}, ${when(p.r.t)}: ${fmtDur(p.ms)} (click to leave this run out)` })),
      line: avg.map((a, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(a).toFixed(1)}`).join(' '),
      // Waystone tier of each run as a step line on its own scale (right axis, T1-T16).
      tierLine: pts
        .map((p, i) => {
          const ty = yTier(tierOf(p.r)).toFixed(1);
          return i ? `H${x(i).toFixed(1)} V${ty}` : `M${x(i).toFixed(1)},${ty}`;
        })
        .join(' '),
      tierTicks: [1, 4, 8, 12, 16].map((t) => ({ y: yTier(t), label: `T${t}` })),
      lastTier: tierOf(pts[pts.length - 1].r),
      ticks,
      days,
      count: pts.length,
      lastAvg: avg[avg.length - 1],
    };
  });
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
        <div class="m-stat" title="Time inside maps this league (hideout and town time not counted)">
          <span class="m-num">{fmtDur(cur.ms)}</span><span class="m-lbl">in maps this league</span>
        </div>
        <div class="m-stat"><span class="m-num">{fmtDur(avgMs)}</span><span class="m-lbl">average per map</span></div>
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
      <div class="m-sec-row">
        <div class="m-sec">Per day</div>
        <div class="m-switch">
          <button class:active={chart === 'count'} onclick={() => (chart = 'count')}>Maps</button>
          <button class:active={chart === 'time'} onclick={() => (chart = 'time')}>Time in maps</button>
          <button class:active={chart === 'avg'} onclick={() => (chart = 'avg')}>Average map time</button>
        </div>
      </div>
      <div class="m-bars">
        {#each cur.days as d, i (d.day)}
          <div
            class="m-bar"
            title={`${shortDay(d.day)} (day ${i + 1}): ${d.count} map${d.count === 1 ? '' : 's'}, ${fmtDur(d.ms)} in maps${d.count ? `, ${fmtDur(d.ms / d.count)} each on average` : ''}`}
          >
            <span class="m-bar-n">{dayLabel(d)}</span>
            <div class="m-bar-fill" style:height={`calc((100% - 20px) * ${dayVal(d) / dayMax})`}></div>
            <span class="m-bar-d">{i + 1}</span>
          </div>
        {/each}
      </div>
    {/if}

    {#if trend}
      <div class="m-sec-row">
        <div class="m-sec">Map time over the league</div>
        <span class="m-dim">
          dots = each map ·
          <span class="m-key-avg">average of last {AVG_OF}</span> (now {fmtDur(trend.lastAvg)}) ·
          <span class="m-key-tier">waystone tier</span> (now T{trend.lastTier})
        </span>
      </div>
      <svg class="m-trend" viewBox={`0 0 ${W} ${H}`}>
        {#each trend.ticks as t (t.y)}
          <line x1={PAD.l} x2={W - PAD.r} y1={t.y} y2={t.y} class="m-grid" />
          <text x={PAD.l - 4} y={t.y + 3} class="m-axis" text-anchor="end">{t.label}</text>
        {/each}
        {#each trend.days as d (d.x)}
          <text x={d.x} y={H - 4} class="m-axis">{d.label}</text>
        {/each}
        {#each trend.dots as d, i (i)}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <circle cx={d.x} cy={d.y} r={d.over ? 2.5 : 2} class="m-dot" class:over={d.over} onclick={() => setRunHidden(d.key, true)}><title>{d.title}</title></circle>
        {/each}
        {#each trend.tierTicks as t (t.label)}
          <text x={W - PAD.r + 3} y={t.y + 3} class="m-axis m-axis-tier">{t.label}</text>
        {/each}
        <path d={trend.tierLine} class="m-tierline" />
        <path d={trend.line} class="m-avg" />
        {#each trend.gear as g (g.i)}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <g class="m-gear" class:open={openGear === g.i} onclick={() => (openGear = openGear === g.i ? null : g.i)}>
            <title>{g.title}</title>
            <line x1={g.x} x2={g.x} y1={PAD.t + 8} y2={H - PAD.b} class="m-gear-line" />
            <rect x={g.x - 7} y={PAD.t - 6} width="14" height="14" fill="transparent" />
            <text x={g.x} y={PAD.t + 6} class="m-gear-mark" text-anchor="middle">◆</text>
          </g>
        {/each}
      </svg>
      {#if openGear !== null && gearGroups[openGear]}
        {@const g = gearGroups[openGear]}
        <div class="m-gear-note">
          <div class="m-sec-row">
            <b>◆ {gearTitle(g)}</b>
            <button class="m-hide" title="Close" onclick={() => (openGear = null)}>×</button>
          </div>
          {#each gearLines(g) as l, i (i)}<div>{l}</div>{/each}
        </div>
      {/if}
      {#if gearGroups.length}
        <p class="m-dim m-gear-key"><span class="m-gear-mark-txt">◆</span> = gear upgrade (pieces within an hour grouped); hover or click one for what changed</p>
      {/if}
    {/if}

    <div class="m-cols">
      <div class="m-col">
        <div class="m-sec-row">
          <div class="m-sec">This league by</div>
          <div class="m-switch">
            <button class:active={group === 'map'} onclick={() => (group = 'map')}>Map</button>
            <button class:active={group === 'tier'} onclick={() => (group = 'tier')}>Waystone tier</button>
          </div>
        </div>
        <div class="m-trow m-thead">
          <span>{group === 'map' ? 'Map' : 'Tier'}</span>
          <span>{group === 'map' ? 'Tier' : ''}</span>
          <button class:active={sort === 'count'} onclick={() => (sort = 'count')}>Runs</button>
          <button class:active={sort === 'ms'} onclick={() => (sort = 'ms')}>Total</button>
          <button class:active={sort === 'avg'} onclick={() => (sort = 'avg')}>Avg</button>
        </div>
        <div class="m-list">
        {#each perMap as t (t.key)}
          <div class="m-trow">
            <span class="m-ell">{t.label}</span>
            <span class="m-dim">{group === 'map' ? t.range : ''}</span>
            <span class="m-dim">{t.count}</span>
            <span class="m-dim">{fmtDur(t.ms)}</span>
            <span>{fmtDur(t.avg)}</span>
            {#if group === 'map'}
              <button class="m-hide" title="Leave this map out of all counts, times and charts" onclick={() => setMapHidden(t.key, true)}>×</button>
            {:else}<span></span>{/if}
          </div>
        {:else}
          <p class="m-dim">No maps yet this league.</p>
        {/each}
        {#if maps.hidden.length}
          <p class="m-dim m-hidden">
            Left out:
            {#each maps.hidden as a (a)}
              <button class="m-unhide" title="Count this map again" onclick={() => setMapHidden(a, false)}>{mapName(a)} ↺</button>
            {/each}
          </p>
        {/if}
        {#if maps.hiddenRuns.length}
          <p class="m-dim m-hidden">
            Runs left out:
            {#each maps.hiddenRuns as k (k)}
              {@const r = hiddenRun(k)}
              <button class="m-unhide" title="Count this run again" onclick={() => setRunHidden(k, false)}>
                {r ? `${mapName(r.area)} ${when(r.t)} (${fmtDur(r.ms ?? 0)})` : mapName(k.split('|')[0])} ↺
              </button>
            {/each}
          </p>
        {/if}
        </div>
      </div>
      <div class="m-col">
        <div class="m-sec">Recent</div>
        <div class="m-list">
        {#each recent as r (r.area + r.seed)}
          <div class="m-row">
            <span>{mapName(r.area)} <b class="m-tier" title={`Area level ${r.level}${r.level - 64 !== tierOf(r) ? ' (+1 from an irradiated or map boss node)' : ''}`}>{tierLabel(r)}</b> <span class="m-dim">{when(r.t)}</span></span>
            <span class="m-run-end">
              <span title={isOpen(r) ? 'You are in this map (time so far)' : 'Time spent inside this map'}>{fmtDur(msOf(r))}{isOpen(r) ? ' …' : ''}</span>
              <button class="m-hide" title="Leave just this run out (e.g. you were AFK) of all counts, times and charts" onclick={() => setRunHidden(runKey(r), true)}>×</button>
            </span>
          </div>
        {/each}
        </div>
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
  /* Charts and stats keep their size; the lists below fill what's left and scroll. */
  .maps > :global(*) { flex-shrink: 0; }
  .maps > .m-cols { flex: 1 1 0; min-height: 160px; }
  .m-cols { display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: minmax(0, 1fr); gap: 8px; }
  .m-col > :not(.m-list) { flex-shrink: 0; }
  .m-list { display: flex; flex-direction: column; gap: 2px; overflow-y: auto; min-height: 0; flex: 1 1 0; }
  .m-hide, .m-unhide {
    background: none;
    border: none;
    color: color-mix(in srgb, var(--c-primary) 45%, transparent);
    cursor: pointer;
    font-size: 10px;
    padding: 0;
  }
  .m-run-end { display: inline-flex; gap: 6px; align-items: center; flex-shrink: 0; }
  .m-hide:hover, .m-unhide:hover { color: var(--c-accent); }
  .m-unhide { margin-left: 6px; font-size: 9px; }
  .m-hidden { margin-top: 4px; flex-shrink: 0; }
  .m-tier { color: var(--c-accent); font-weight: 600; }
  .m-sec-row { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
  .m-switch { display: flex; gap: 3px; }
  .m-switch button,
  .m-thead button {
    background: var(--c-muted);
    color: var(--c-primary);
    border: none;
    border-radius: 3px;
    padding: 1px 6px;
    font-size: 9px;
    cursor: pointer;
  }
  .m-switch button.active,
  .m-thead button.active { background: var(--c-accent); color: var(--c-bg, #1a1a1a); }
  .m-trow {
    display: grid;
    grid-template-columns: 1fr 44px 30px 52px 52px 14px;
    gap: 4px;
    align-items: center;
    background: var(--c-mid);
    border-radius: 3px;
    padding: 2px 6px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .m-trow > span:not(:first-child) { text-align: right; }
  .m-thead { background: none; padding-top: 0; padding-bottom: 0; }
  .m-thead button { padding: 1px 3px; }
  .m-ell { overflow: hidden; text-overflow: ellipsis; }
  .m-col { display: flex; flex-direction: column; gap: 2px; min-width: 0; min-height: 0; }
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
  .m-trend { width: 100%; height: auto; display: block; background: var(--c-mid); border-radius: 4px; }
  .m-grid { stroke: color-mix(in srgb, var(--c-primary) 12%, transparent); stroke-width: 1; vector-effect: non-scaling-stroke; }
  .m-axis { fill: color-mix(in srgb, var(--c-primary) 50%, transparent); font-size: 8px; }
  .m-dot { fill: color-mix(in srgb, var(--c-primary) 45%, transparent); }
  .m-dot { cursor: pointer; }
  .m-gear { cursor: pointer; }
  .m-gear-line { stroke: #8fbf7f; stroke-width: 1; stroke-dasharray: 3 3; opacity: 0.7; vector-effect: non-scaling-stroke; }
  .m-gear-mark { fill: #8fbf7f; font-size: 11px; }
  .m-gear:hover .m-gear-line, .m-gear.open .m-gear-line { opacity: 1; stroke-dasharray: none; }
  .m-gear-mark-txt { color: #8fbf7f; }
  .m-gear-key { margin-top: -4px; }
  .m-gear-note {
    background: var(--c-mid);
    border-left: 3px solid #8fbf7f;
    border-radius: 4px;
    padding: 4px 8px;
    line-height: 1.4;
  }
  .m-dot:hover { fill: var(--c-accent); }
  .m-dot.over { fill: #d0644a; }
  .m-tierline { fill: none; stroke: #6fa8dc; stroke-width: 1.5; stroke-opacity: 0.85; vector-effect: non-scaling-stroke; }
  .m-axis-tier { fill: #6fa8dc; }
  .m-key-avg { color: var(--c-accent); }
  .m-key-tier { color: #6fa8dc; }
  .m-avg { fill: none; stroke: var(--c-accent); stroke-width: 2; vector-effect: non-scaling-stroke; }
</style>
