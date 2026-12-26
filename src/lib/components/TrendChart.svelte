<script lang="ts" module>
  /** One dot on a TrendChart line. */
  export interface TrendPoint {
    /** Epoch ms. */
    t: number;
    v: number;
    /** Extra lines for the hover box. */
    notes?: string[];
    /** Date to show instead of the exact time. */
    when?: string;
    /** Start a new line here: not comparable with the point before. */
    split?: boolean;
    /** An estimate: shown with a ~. */
    est?: boolean;
  }
  export interface TrendSeries {
    /** Series with the same name share a colour and a line in the legend. */
    name: string;
    /** Which version of it this is, e.g. "in a fight". */
    kind?: string;
    dash?: boolean;
    points: TrendPoint[];
  }
</script>

<script lang="ts">
  // Dashboard card: one or more lines with a dot per save. Saves are evenly
  // spaced (they come in bursts), with the day marked under the first of each.
  let { title, series, caption, zoom = false, onopen }: {
    title: string; series: TrendSeries[]; caption: string; onopen?: () => void;
    /** Fit the axis to the values instead of starting at 0. */
    zoom?: boolean;
  } = $props();

  // Checked for colour-blind separation on the dark panel colours.
  const COLORS = ['#d97757', '#3987e5', '#199e70'];
  const W = 300;
  const H = 70;
  const P = { l: 5, r: 5, t: 6, b: 4 };

  const day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const ago = (t: number) => `from ${new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`;
  const k = (n: number) => (n >= 100_000 ? `${Math.round(n / 1000)}k` : n >= 10_000 ? `${(n / 1000).toFixed(1)}k` : Math.round(n).toLocaleString());

  const chart = $derived.by(() => {
    const times = [...new Set(series.flatMap((s) => s.points.map((p) => p.t)))].sort((a, b) => a - b);
    const newest = times[times.length - 1];
    const max = Math.max(1, ...series.flatMap((s) => s.points.map((p) => p.v)));
    // Zoomed: the axis starts below the lowest value, to show changes in a score that never nears 0.
    const low = zoom ? Math.min(...series.flatMap((s) => s.points.map((p) => p.v))) : 0;
    const floor = zoom ? low - (max - low) * 0.15 : 0;
    const at = new Map(times.map((t, i) => [t, times.length < 2 ? W / 2 : P.l + (i / (times.length - 1)) * (W - P.l - P.r)]));
    const y = (v: number) => P.t + (1 - (v - floor) / (max - floor || 1)) * (H - P.t - P.b);
    const names = [...new Set(series.map((s) => s.name))];
    const lines = series.map((s) => ({
      id: `${s.name}|${s.kind ?? ''}`,
      name: s.name,
      kind: s.kind,
      dash: s.dash,
      color: COLORS[names.indexOf(s.name) % COLORS.length],
      last: s.points[s.points.length - 1],
      old: s.points[s.points.length - 1].t < newest - 60_000,
      d: s.points.map((p, j) => `${j && !p.split ? 'L' : 'M'}${at.get(p.t)!.toFixed(1)},${y(p.v).toFixed(1)}`).join(' '),
      dots: s.points.map((p) => ({ p, x: at.get(p.t)!, y: y(p.v) })),
    }));
    const days: { x: number; label: string }[] = [];
    let seen = '';
    for (const t of times) {
      const label = day(t);
      if (label === seen) continue;
      seen = label;
      const x = at.get(t)!;
      // Leave out a day that would run into the one before it.
      if (!days.length || x - days[days.length - 1].x > W * 0.22) days.push({ x, label });
    }
    return { lines, days, legend: names.map((name) => lines.filter((l) => l.name === name)) };
  });

  let hoverX = $state<number | null>(null);
  /** The save nearest the pointer. */
  const tip = $derived.by(() => {
    if (hoverX === null) return null;
    const px = hoverX;
    const all = chart.lines.flatMap((s) => s.dots.map((d) => ({ ...d, id: s.id, name: s.kind ? `${s.name}, ${s.kind}` : s.name, color: s.color })));
    if (!all.length) return null;
    const near = all.reduce((a, b) => (Math.abs(b.x - px) < Math.abs(a.x - px) ? b : a));
    const rows = all.filter((d) => d.p.t === near.p.t);
    return { x: near.x, p: near.p, rows, notes: [...new Set(rows.flatMap((r) => r.p.notes ?? []))] };
  });
  function move(e: PointerEvent) {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    hoverX = ((e.clientX - box.left) / box.width) * W;
  }
</script>

<div class="card" title={caption}>
  <span class="head">
    <span class="title">{title}</span>
    <span class="legend">
      {#each chart.legend as group (group[0].name)}
        <span class="key">
          {#if chart.lines.length > 1}<i style:background={group[0].color}></i>{group[0].name}{/if}
          {#each group as s (s.id)}
            <span>{#if s.dash}<span class="dim">┄&nbsp;</span>{/if}<b>{s.last.est ? '~' : ''}{k(s.last.v)}</b>{#if s.kind}<span class="dim">{` ${s.kind}`}</span>{/if}</span>
          {/each}
          {#if group.every((s) => s.old)}<span class="dim">({ago(group[0].last.t)})</span>{/if}
        </span>
      {/each}
    </span>
  </span>
  <button class="plot" type="button" aria-label={`${title}: open the Gear tab`} onclick={() => onopen?.()} onpointermove={move} onpointerleave={() => (hoverX = null)}>
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      {#if !zoom}<line x1="0" x2={W} y1={H - P.b} y2={H - P.b} class="base" />{/if}
      {#if tip}<line x1={tip.x} x2={tip.x} y1="0" y2={H} class="cross" />{/if}
      {#each chart.lines as s (s.id)}
        <path d={s.d} class="line" class:dash={s.dash} style:stroke={s.color} />
        {#each s.dots as d, i (i)}
          <line x1={d.x} x2={d.x} y1={d.y} y2={d.y} class="dot" class:small={s.dash || s.dots.length > 40} style:stroke={s.color} />
        {/each}
      {/each}
    </svg>
    {#if tip}
      <span class="tip" class:left={tip.x > W / 2} style:left={`${(tip.x / W) * 100}%`}>
        <span class="dim">{tip.p.when ?? new Date(tip.p.t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
        {#each tip.rows as r (r.id)}
          <span class="key"><i style:background={r.color}></i>{r.name} <b>{r.p.est ? '~' : ''}{Math.round(r.p.v).toLocaleString()}</b></span>
        {/each}
        {#each tip.notes as n (n)}<span class="dim">{n}</span>{/each}
      </span>
    {/if}
  </button>
  <span class="days">
    {#each chart.days as d (d.x)}
      <span style:left={`${(d.x / W) * 100}%`} class:end={d.x > W * 0.88} class:mid={d.x > W * 0.06 && d.x <= W * 0.88}>{d.label}</span>
    {/each}
  </span>
</div>

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: 3px;
    background: var(--c-mid);
    border: 1px solid transparent;
    border-radius: 4px;
    padding: 5px 8px;
    color: inherit;
    font: inherit;
    text-align: left;
    min-width: 0;
  }
  .card:hover { border-color: color-mix(in srgb, var(--c-accent) 50%, transparent); }
  .head { display: flex; justify-content: space-between; align-items: baseline; gap: 2px 6px; flex-wrap: wrap; }
  .title { font-weight: 600; color: var(--c-accent); }
  .legend { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .legend .key { flex-wrap: wrap; row-gap: 0; }
  .key { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
  .key i { width: 7px; height: 7px; border-radius: 50%; flex: none; }
  .key b { font-variant-numeric: tabular-nums; }
  .plot {
    position: relative;
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    width: 100%;
    padding: 0;
    background: none;
    border: 0;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  svg { width: 100%; height: 0; flex: 1 1 48px; min-height: 48px; display: block; }
  .base { stroke: color-mix(in srgb, var(--c-primary) 14%, transparent); stroke-width: 1; vector-effect: non-scaling-stroke; }
  .line.dash { stroke-dasharray: 4 3; }
  .cross { stroke: color-mix(in srgb, var(--c-primary) 35%, transparent); stroke-width: 1; vector-effect: non-scaling-stroke; }
  .line { fill: none; stroke-width: 1.8; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
  /* Zero-length round-capped lines stay round in a stretched chart. */
  .dot { stroke-width: 6; stroke-linecap: round; vector-effect: non-scaling-stroke; }
  .dot.small { stroke-width: 3; }
  .tip {
    position: absolute;
    top: 0;
    z-index: 5;
    display: flex;
    flex-direction: column;
    gap: 1px;
    margin-left: 8px;
    padding: 4px 6px;
    background: var(--c-bg);
    border: 1px solid var(--c-muted);
    border-radius: 3px;
    white-space: nowrap;
    pointer-events: none;
  }
  .tip.left { margin-left: -8px; transform: translateX(-100%); }
  .days { position: relative; display: block; height: 1.3em; }
  .days span { position: absolute; white-space: nowrap; }
  .days .mid { transform: translateX(-50%); }
  .days .end { transform: translateX(-100%); }
  .dim, .days { color: color-mix(in srgb, var(--c-primary) 55%, transparent); }
</style>
