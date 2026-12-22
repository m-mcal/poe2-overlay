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
  }
  export interface TrendSeries { name: string; points: TrendPoint[] }
</script>

<script lang="ts">
  // Dashboard card: one or more lines with a dot per save. Saves are evenly
  // spaced (they come in bursts), with the day marked under the first of each.
  let { title, series, caption, onopen }: {
    title: string; series: TrendSeries[]; caption: string; onopen?: () => void;
  } = $props();

  // Checked for colour-blind separation on the dark panel colours.
  const COLORS = ['#d97757', '#3987e5', '#199e70'];
  const W = 300;
  const H = 70;
  const P = { l: 5, r: 5, t: 6, b: 4 };

  const day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const k = (n: number) => (n >= 100_000 ? `${Math.round(n / 1000)}k` : n >= 10_000 ? `${(n / 1000).toFixed(1)}k` : Math.round(n).toLocaleString());

  const chart = $derived.by(() => {
    const times = [...new Set(series.flatMap((s) => s.points.map((p) => p.t)))].sort((a, b) => a - b);
    const max = Math.max(1, ...series.flatMap((s) => s.points.map((p) => p.v)));
    const at = new Map(times.map((t, i) => [t, times.length < 2 ? W / 2 : P.l + (i / (times.length - 1)) * (W - P.l - P.r)]));
    const y = (v: number) => P.t + (1 - Math.max(0, v) / max) * (H - P.t - P.b);
    const lines = series.map((s, i) => ({
      name: s.name,
      color: COLORS[i % COLORS.length],
      last: s.points[s.points.length - 1],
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
      if (!days.length || x - days[days.length - 1].x > W * 0.12) days.push({ x, label });
    }
    return { lines, days };
  });

  let hoverX = $state<number | null>(null);
  /** The save nearest the pointer. */
  const tip = $derived.by(() => {
    if (hoverX === null) return null;
    const px = hoverX;
    const all = chart.lines.flatMap((s) => s.dots.map((d) => ({ ...d, name: s.name, color: s.color })));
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

<button class="card" type="button" onclick={() => onopen?.()}>
  <span class="head">
    <span class="title">{title}</span>
    <span class="legend">
      {#each chart.lines as s (s.name)}
        <span class="key">{#if chart.lines.length > 1}<i style:background={s.color}></i>{s.name}{/if} <b>{k(s.last.v)}</b></span>
      {/each}
    </span>
  </span>
  <span class="plot" role="presentation" onpointermove={move} onpointerleave={() => (hoverX = null)}>
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <line x1="0" x2={W} y1={H - P.b} y2={H - P.b} class="base" />
      {#if tip}<line x1={tip.x} x2={tip.x} y1="0" y2={H} class="cross" />{/if}
      {#each chart.lines as s (s.name)}
        <path d={s.d} class="line" style:stroke={s.color} />
        {#each s.dots as d (d.p.t)}
          <line x1={d.x} x2={d.x} y1={d.y} y2={d.y} class="dot" class:small={s.dots.length > 40} style:stroke={s.color} />
        {/each}
      {/each}
    </svg>
    {#if tip}
      <span class="tip" class:left={tip.x > W / 2} style:left={`${(tip.x / W) * 100}%`}>
        <span class="dim">{tip.p.when ?? new Date(tip.p.t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
        {#each tip.rows as r (r.name)}
          <span class="key"><i style:background={r.color}></i>{r.name} <b>{Math.round(r.p.v).toLocaleString()}</b></span>
        {/each}
        {#each tip.notes as n (n)}<span class="dim">{n}</span>{/each}
      </span>
    {/if}
  </span>
  <span class="days">
    {#each chart.days as d (d.x)}
      <span style:left={`${(d.x / W) * 100}%`} class:end={d.x > W * 0.88} class:mid={d.x > W * 0.06 && d.x <= W * 0.88}>{d.label}</span>
    {/each}
  </span>
  <span class="dim">{caption}</span>
</button>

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
    cursor: pointer;
    min-width: 0;
  }
  .card:hover { border-color: color-mix(in srgb, var(--c-accent) 50%, transparent); }
  .head { display: flex; justify-content: space-between; align-items: baseline; gap: 2px 6px; flex-wrap: wrap; }
  .title { font-weight: 600; color: var(--c-accent); }
  .legend { display: flex; flex-wrap: wrap; gap: 0 8px; }
  .key { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
  .key i { width: 7px; height: 7px; border-radius: 50%; flex: none; }
  .key b { font-variant-numeric: tabular-nums; }
  .plot { position: relative; display: block; }
  svg { width: 100%; height: 56px; display: block; }
  .base { stroke: color-mix(in srgb, var(--c-primary) 14%, transparent); stroke-width: 1; vector-effect: non-scaling-stroke; }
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
