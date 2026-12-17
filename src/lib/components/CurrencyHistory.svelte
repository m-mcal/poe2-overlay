<script lang="ts">
  // Currency rates over the league: Divine in Exalted, Divine in Chaos and
  // Chaos in Exalted, one point per day from poe.ninja.
  import { onMount } from 'svelte';
  import { league, loadLeague } from '#lib/price/league.js';
  import {
    currencyHistory, loadCachedHistory, seriesStats, type CurrencyHistory, type RateSeries,
  } from '#lib/price/currencyHistory.js';

  let data = $state<CurrencyHistory | null>(null);
  let loading = $state(false);
  let error = $state('');
  let hover = $state<{ id: string; i: number } | null>(null);

  const W = 400;
  const H = 90;
  const PAD = { l: 4, r: 4, t: 8, b: 6 };

  async function load(force = false) {
    if (loading) return;
    loading = true;
    error = '';
    try {
      const lg = league() || (await loadLeague());
      if (!data) data = await loadCachedHistory(lg);
      data = await currencyHistory(lg, force);
      if (!data.series.some((s) => s.points.length)) error = `poe.ninja has no rate history for ${lg} yet.`;
    } catch (e) {
      error = `Couldn't reach poe.ninja (${e instanceof Error ? e.message : String(e)}).${data ? ' Showing the last saved rates.' : ''}`;
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
    const id = setInterval(() => void load(), 60 * 60 * 1000);
    return () => clearInterval(id);
  });

  function fmtRate(v: number): string {
    return v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
  }
  const unit = (s: RateSeries) => (s.in === 'Exalted' ? 'ex' : 'c');
  const pct = (p: number) => `${p >= 0 ? '+' : '−'}${Math.abs(p) >= 100 ? Math.abs(p).toFixed(0) : Math.abs(p).toFixed(1)}%`;
  const day = (t: number) =>
    new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  function ago(t: number): string {
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
  }

  function geometry(s: RateSeries) {
    const pts = s.points;
    if (!pts.length) return null;
    const t0 = pts[0][0];
    const t1 = Math.max(pts[pts.length - 1][0], t0 + 1);
    let lo = Math.min(...pts.map((p) => p[1]));
    let hi = Math.max(...pts.map((p) => p[1]));
    const room = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1;
    lo -= room;
    hi += room;
    const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0)) * (W - PAD.l - PAD.r);
    const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
    const xy = pts.map((p) => ({ x: x(p[0]), y: y(p[1]), t: p[0], v: p[1] }));
    const line = xy.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const area = `${xy[0].x.toFixed(1)},${H} ${line} ${xy[xy.length - 1].x.toFixed(1)},${H}`;
    return { xy, line, area, t0, t1 };
  }

  const charts = $derived(
    (data?.series ?? []).map((s) => ({ s, g: geometry(s), stats: seriesStats(s.points) })),
  );

  function onMove(e: MouseEvent, id: string, n: number) {
    const r = (e.currentTarget as Element).getBoundingClientRect();
    const frac = (e.clientX - r.left) / r.width;
    const c = charts.find((c) => c.s.id === id);
    if (!c?.g) return;
    const mx = frac * W;
    let best = 0;
    for (let i = 1; i < n; i++) {
      if (Math.abs(c.g.xy[i].x - mx) < Math.abs(c.g.xy[best].x - mx)) best = i;
    }
    hover = { id, i: best };
  }
</script>

<div class="ch">
  <div class="ch-head">
    <span class="ch-dim">
      {data?.league ?? league()} · daily rates from poe.ninja{#if data?.fetchedAt}{" · "}updated {ago(data.fetchedAt)}{/if}
    </span>
    <button class="ch-btn" onclick={() => void load(true)} disabled={loading} title="Reload the rates from poe.ninja">{loading ? '…' : '↻'}</button>
  </div>
  {#if error}<div class="ch-warn">{error}</div>{/if}

  {#each charts as { s, g, stats } (s.id)}
    {@const h = hover && hover.id === s.id && g ? g.xy[Math.min(hover.i, g.xy.length - 1)] : null}
    <div class="ch-card">
      <div class="ch-title">
        <span class="ch-name">1 {s.of} in {s.in}</span>
        {#if stats}
          <span class="ch-now">{fmtRate(stats.now)} {unit(s)}</span>
          {#if stats.dayPct !== null}
            <span class="ch-delta" class:up={stats.dayPct >= 0} class:down={stats.dayPct < 0} title="Change since the day before">{pct(stats.dayPct)} 24h</span>
          {/if}
          <span class="ch-delta" class:up={stats.leaguePct >= 0} class:down={stats.leaguePct < 0} title="Change since the first trading day of the league">{pct(stats.leaguePct)} league</span>
        {/if}
      </div>
      <div class="ch-chart-box">
        {#if g && g.xy.length > 1}
          {@const last = g.xy[g.xy.length - 1]}
          <div class="ch-plot">
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <svg
            class="ch-chart"
            viewBox="0 0 {W} {H}"
            preserveAspectRatio="none"
            onmousemove={(e) => onMove(e, s.id, g.xy.length)}
            onmouseleave={() => (hover = null)}
            role="img"
            aria-label="{s.of} price in {s.in} over the league"
          >
            <polygon class="ch-area" points={g.area} />
            <polyline class="ch-line" points={g.line} vector-effect="non-scaling-stroke" />
            {#if h}
              <line class="ch-guide" x1={h.x} x2={h.x} y1={0} y2={H} vector-effect="non-scaling-stroke" />
            {/if}
          </svg>
          <span class="ch-dot" style="left: {(last.x / W) * 100}%; top: {(last.y / H) * 100}%"></span>
          {#if h}
            <span class="ch-dot" style="left: {(h.x / W) * 100}%; top: {(h.y / H) * 100}%"></span>
            <span class="ch-tip" style="left: {Math.min(Math.max((h.x / W) * 100, 14), 86)}%">
              <b>{fmtRate(h.v)} {unit(s)}</b> · {day(h.t)}
            </span>
          {/if}
          </div>
          {#if stats}
            <div class="ch-axis">
              <span>{day(g.t0)}</span>
              <span>high {fmtRate(stats.hi[1])} · low {fmtRate(stats.lo[1])}</span>
              <span>{day(g.t1)}</span>
            </div>
          {/if}
        {:else}
          <div class="ch-empty">{loading ? 'Loading…' : 'Not enough days of trading yet.'}</div>
        {/if}
      </div>
    </div>
  {:else}
    <div class="ch-card ch-empty-card">{loading ? 'Loading rates from poe.ninja…' : 'No rates yet.'}</div>
  {/each}
</div>

<style>
  .ch {
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding-bottom: 12px;
  }
  .ch-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .ch-dim {
    color: var(--c-accent);
    font-size: 11px;
  }
  .ch-warn {
    color: var(--c-warning);
    font-size: 11px;
  }
  .ch-btn {
    background: var(--c-muted);
    color: var(--c-primary);
    border: none;
    border-radius: 4px;
    min-width: 26px;
    height: 24px;
    padding: 0 8px;
    cursor: pointer;
    font-size: 12px;
  }
  .ch-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .ch-card {
    background: var(--c-mid);
    border-radius: 4px;
    padding: 6px 8px 4px;
    flex-shrink: 0;
  }
  .ch-empty-card {
    color: var(--c-accent);
    text-align: center;
    padding: 20px;
  }
  .ch-title {
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
  }
  .ch-name {
    color: var(--c-accent);
  }
  .ch-now {
    font-family: 'Fontin', var(--font-ui);
    font-size: 16px;
    color: var(--c-red-bright);
  }
  .ch-delta {
    font-size: 11px;
  }
  .up {
    color: var(--c-success);
  }
  .down {
    color: var(--c-red-bright);
  }
  .ch-chart-box {
    margin-top: 2px;
  }
  .ch-plot {
    position: relative;
    height: 88px;
  }
  .ch-chart {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .ch-area {
    fill: color-mix(in srgb, var(--c-red-bright) 14%, transparent);
  }
  .ch-line {
    fill: none;
    stroke: var(--c-red-bright);
    stroke-width: 2;
  }
  .ch-guide {
    stroke: var(--c-accent);
    stroke-width: 1;
  }
  .ch-dot {
    position: absolute;
    width: 7px;
    height: 7px;
    margin: -3.5px 0 0 -3.5px;
    border-radius: 50%;
    background: var(--c-red-bright);
    box-shadow: 0 0 0 2px var(--c-mid);
    pointer-events: none;
  }
  .ch-axis {
    display: flex;
    justify-content: space-between;
    color: var(--c-accent);
    font-size: 10px;
    padding-top: 2px;
  }
  .ch-tip {
    position: absolute;
    top: 0;
    transform: translateX(-50%);
    background: var(--c-bg);
    color: var(--c-primary);
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 3px;
    white-space: nowrap;
    pointer-events: none;
  }
  .ch-empty {
    color: var(--c-accent);
    text-align: center;
    padding: 36px 0;
    font-size: 11px;
  }
</style>
