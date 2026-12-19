<script lang="ts">
  // Market view: every currency-exchange item's price trend in divines, with
  // buy-and-hold / sell ideas based on how each item moved from this point of
  // the league in the previous league. Data from poe.ninja.
  import { onMount } from 'svelte';
  import { league, loadLeague } from '#lib/price/league.js';
  import { currencyHistory } from '#lib/price/currencyHistory.js';
  import {
    MARKET_TYPES, TYPE_LABEL, fillPast, isLiquid, itemHistory, leagueDay, loadCachedSnapshot, loadPast,
    loadWatch, marketCsv, marketSnapshot, pastPath, previousLeague, saveWatch, signals,
    type MarketItem, type MarketSnapshot, type MarketType, type PastLeague, type Signal, type SignalKind,
    type WatchEntry,
  } from '#lib/price/market.js';

  let snap = $state<MarketSnapshot | null>(null);
  // Raw: fillPast() fills it in place; pastTick tells the view to re-read it.
  let past = $state.raw<PastLeague | null>(null);
  /** Divine price in exalted each day this league, oldest first. */
  let divEx = $state<number[]>([]);
  let watch = $state<WatchEntry[]>([]);
  let loading = $state(false);
  let error = $state('');
  let pastProgress = $state<{ done: number; total: number } | null>(null);
  let pastTick = $state(0);

  let view = $state<'ideas' | 'all'>('ideas');
  let unit = $state<'ex' | 'div'>('ex');
  let typeFilter = $state<MarketType | 'all'>('all');
  let search = $state('');
  let sortBy = $state<'d7' | 'd3' | 'vol' | 'price'>('d7');
  let liquidOnly = $state(true);
  let open = $state<string | null>(null);
  let history = $state<Record<string, number[] | 'loading'>>({});
  let showAll = $state<Record<SignalKind, boolean>>({ rose: false, fell: false, momentum: false });
  let copied = $state(false);

  const day = $derived(leagueDay(divEx.length));
  const ex = $derived(snap?.exPerDiv ?? 0);

  async function load(force = false) {
    if (loading) return;
    loading = true;
    error = '';
    try {
      const lg = league() || (await loadLeague());
      if (!snap) snap = await loadCachedSnapshot(lg);
      watch = await loadWatch(lg);
      snap = await marketSnapshot(lg, force);
      try {
        const h = await currencyHistory(lg, force);
        divEx = h.series.find((s) => s.id === 'div-ex')?.points.map((p) => p[1]) ?? [];
      } catch { /* league day unknown: ideas from last league stay hidden */ }
    } catch (e) {
      error = `Couldn't reach poe.ninja (${e instanceof Error ? e.message : String(e)}).${snap ? ' Showing the last saved prices.' : ''}`;
    } finally {
      loading = false;
    }
    void loadPastLeague();
  }

  let pastBusy = false;
  async function loadPastLeague() {
    if (pastBusy || !snap) return;
    pastBusy = true;
    try {
      const prev = past?.league ?? (await previousLeague());
      if (!prev) return;
      const p = past ?? (await loadPast(prev));
      past = p;
      const liquid = snap.items.filter((i) => isLiquid(i, snap!.exPerDiv));
      await fillPast(p, liquid, (done, total) => {
        pastProgress = { done, total };
        if (done % 10 === 0) pastTick++;
      });
      pastTick++;
    } finally {
      pastProgress = null;
      pastBusy = false;
    }
  }

  onMount(() => {
    void load();
    const id = setInterval(() => void load(), 60 * 60 * 1000);
    return () => clearInterval(id);
  });

  const ideas = $derived.by(() => {
    void pastTick;
    return snap ? signals(snap, past, day) : [];
  });
  const groups = $derived.by(() => {
    const by = (k: SignalKind) => ideas.filter((s) => s.kind === k);
    return [
      { kind: 'rose' as const, title: 'Rose from here last league', hint: 'Bought on this league day and held, these gained the most in divines last league. Buy and hold candidates.', list: by('rose') },
      { kind: 'momentum' as const, title: 'Climbing now', hint: 'Up 30%+ in divines over 3 days and still rising today. Riskier: you may be buying near the top.', list: by('momentum') },
      { kind: 'fell' as const, title: 'Fell from here last league', hint: 'These lost value from this league day on last league. Sell spares now rather than hold them.', list: by('fell') },
    ];
  });

  /** Divine vs Exalted: today and the same days last league. */
  const macro = $derived.by(() => {
    void pastTick;
    if (!snap || !past?.divEx.length || divEx.length < 2) return null;
    const p = past.divEx;
    if (p.length < day + 8) return null;
    const at = (d: number) => p[Math.min(d, p.length - 1)];
    const exalted = snap.items.find((i) => i.id === 'exalted-orb');
    return {
      now: ex,
      pastNow: at(day),
      pastW3: at(day + 21),
      pastPeak: Math.max(...p),
      w3: (at(day + 21) / at(day) - 1) * 100,
      exD7: exalted?.d7 ?? null,
    };
  });

  const rows = $derived.by(() => {
    if (!snap) return [];
    const q = search.trim().toLowerCase();
    const list = snap.items.filter((i) =>
      (typeFilter === 'all' || i.type === typeFilter) &&
      (!q || i.name.toLowerCase().includes(q)) &&
      (!liquidOnly || isLiquid(i, snap!.exPerDiv)),
    );
    const key = (i: MarketItem) =>
      sortBy === 'vol' ? i.vol : sortBy === 'price' ? i.div : (sortBy === 'd3' ? i.d3 : i.d7) ?? -Infinity;
    return list.sort((a, b) => key(b) - key(a));
  });

  const watched = $derived.by(() => {
    if (!snap) return [];
    return watch.flatMap((w) => {
      const it = snap!.items.find((i) => i.id === w.id);
      return it ? [{ w, it, pl: (it.div / w.div - 1) * 100 }] : [];
    });
  });
  const isWatched = (id: string) => watch.some((w) => w.id === id);

  async function toggleWatch(it: MarketItem) {
    watch = isWatched(it.id) ? watch.filter((w) => w.id !== it.id) : [...watch, { id: it.id, div: it.div, at: Date.now() }];
    await saveWatch(snap?.league ?? league(), $state.snapshot(watch));
  }

  async function toggleOpen(it: MarketItem) {
    open = open === it.id ? null : it.id;
    if (open && !history[it.id]) {
      history[it.id] = 'loading';
      try {
        history[it.id] = await itemHistory(snap?.league ?? league(), it);
      } catch {
        history[it.id] = [];
      }
    }
  }

  async function copyCsv() {
    if (!snap) return;
    await navigator.clipboard.writeText(marketCsv(snap, past, day));
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }

  function price(div: number, u = unit): string {
    if (u === 'div') return `${div >= 100 ? div.toFixed(0) : div >= 1 ? div.toFixed(2) : div.toFixed(3)} div`;
    const e = div * ex;
    return `${e >= 1000 ? Math.round(e).toLocaleString() : e >= 10 ? e.toFixed(0) : e.toFixed(1)} ex`;
  }
  const pct = (p: number | null | undefined) =>
    p == null ? '–' : `${p >= 0 ? '+' : '−'}${Math.abs(p) >= 100 ? Math.abs(p).toFixed(0) : Math.abs(p).toFixed(0)}%`;
  const vol = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v >= 10 ? v.toFixed(0) : v.toFixed(1));
  function ago(t: number): string {
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
  }

  function spark(points: number[]) {
    const W = 300, H = 56;
    if (points.length < 2) return null;
    const lo = Math.min(...points), hi = Math.max(...points);
    const span = hi - lo || hi * 0.1 || 1;
    const xy = points.map((v, i) => [(i / (points.length - 1)) * W, 4 + (1 - (v - lo) / span) * (H - 8)]);
    return { W, H, line: xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' '), lo, hi };
  }
  function pastLine(id: string) {
    void pastTick;
    const s = past?.series[id];
    if (!s?.length || s.length < day + 2) return null;
    return spark(s);
  }
  const pastOf = (id: string) => {
    void pastTick;
    return past ? pastPath(past.series[id], day) : null;
  };
</script>

{#snippet itemRow(it: MarketItem, sig: Signal | null)}
  {@const p = sig?.past ?? pastOf(it.id)}
  <div class="m-row" class:open={open === it.id}>
    <button class="m-main" onclick={() => void toggleOpen(it)} title="Show the daily price over the league">
      {#if it.image}<img src={it.image} alt="" loading="lazy" />{:else}<span class="m-img"></span>{/if}
      <span class="m-name">{it.name}</span>
      <span class="m-price">{price(it.div)}</span>
      <span class="m-chg" class:up={(it.d3 ?? 0) > 0} class:down={(it.d3 ?? 0) < 0} title="Change in divines over 3 days">{pct(it.d3)}</span>
      <span class="m-chg" class:up={(it.d7 ?? 0) > 0} class:down={(it.d7 ?? 0) < 0} title="Change in divines over 7 days">{pct(it.d7)}</span>
      <span class="m-vol" title="Traded per day, in divines">{vol(it.vol)}</span>
    </button>
    <button class="m-star" class:on={isWatched(it.id)} onclick={() => void toggleWatch(it)} title={isWatched(it.id) ? 'Stop watching' : 'Watch this item: track its price from now on'}>★</button>
  </div>
  {#if p && (sig?.kind === 'rose' || sig?.kind === 'fell' || open === it.id)}
    <div class="m-past">
      Last league from day {day}: <b class:up={p.w1 >= 0} class:down={p.w1 < 0}>{pct(p.w1)}</b> after 1 week,
      <b class:up={p.w3 >= 0} class:down={p.w3 < 0}>{pct(p.w3)}</b> after 3 weeks,
      <b class:up={p.end >= 0} class:down={p.end < 0}>{pct(p.end)}</b> by league end ({p.days} days)
    </div>
  {/if}
  {#if open === it.id}
    {@const h = history[it.id]}
    <div class="m-detail">
      {#if h === 'loading'}
        <span class="m-dim">Loading…</span>
      {:else if h && h.length > 1}
        {@const g = spark(h)}
        {#if g}
          <div class="m-chart-label"><span>This league, price in divines</span><span>low {g.lo.toPrecision(3)} · high {g.hi.toPrecision(3)}</span></div>
          <svg viewBox="0 0 {g.W} {g.H}" preserveAspectRatio="none" class="m-chart"><polyline points={g.line} vector-effect="non-scaling-stroke" /></svg>
        {/if}
      {:else}
        <span class="m-dim">Not enough days of trading yet.</span>
      {/if}
      {#if pastLine(it.id)}
        {@const g = pastLine(it.id)!}
        {@const s = past!.series[it.id]}
        <div class="m-chart-label"><span>{past!.league} (last league)</span><span>today's league day marked</span></div>
        <svg viewBox="0 0 {g.W} {g.H}" preserveAspectRatio="none" class="m-chart past">
          <line x1={(day / (s.length - 1)) * g.W} x2={(day / (s.length - 1)) * g.W} y1="0" y2={g.H} vector-effect="non-scaling-stroke" />
          <polyline points={g.line} vector-effect="non-scaling-stroke" />
        </svg>
      {/if}
    </div>
  {/if}
{/snippet}

<div class="m">
  <div class="m-head">
    <span class="m-dim">
      {snap?.league ?? league()}{#if divEx.length} · league day {day}{/if} · poe.ninja{#if snap?.fetchedAt}{" · "}updated {ago(snap.fetchedAt)}{/if}
    </span>
    <span class="m-actions">
      <button class="m-btn" onclick={() => (unit = unit === 'ex' ? 'div' : 'ex')} title="Show prices in exalted or divines">{unit}</button>
      <button class="m-btn" onclick={() => void copyCsv()} disabled={!snap} title="Copy every price and signal as a spreadsheet (CSV)">{copied ? 'Copied' : 'CSV'}</button>
      <button class="m-btn" onclick={() => void load(true)} disabled={loading} title="Reload prices from poe.ninja">{loading ? '…' : '↻'}</button>
    </span>
  </div>
  {#if error}<div class="m-warn">{error}</div>{/if}
  {#if pastProgress}
    <div class="m-dim">Comparing with {past?.league ?? 'last league'}: {pastProgress.done}/{pastProgress.total} items (one time only)</div>
  {/if}

  {#if macro}
    <div class="m-card m-macro">
      <div>
        <b>1 div = {Math.round(macro.now)} ex</b>{#if macro.exD7 !== null}<span class="m-dim"> · Exalted {pct(macro.exD7)} vs divine this week</span>{/if}
      </div>
      <div class="m-dim">
        Last league on day {day}: {Math.round(macro.pastNow)} ex → {Math.round(macro.pastW3)} ex three weeks later ({pct(macro.w3)}), peak {Math.round(macro.pastPeak)} ex.
      </div>
      {#if macro.w3 > 20}
        <div class="m-tip">Exalts kept losing value against divines from here last league. Keep savings in divines, not exalts.</div>
      {/if}
    </div>
  {/if}

  {#if watched.length}
    <div class="m-card">
      <div class="m-title">Watching</div>
      {#each watched as { w, it, pl } (w.id)}
        <div class="m-watch">
          <button class="m-link" onclick={() => { view = 'all'; search = it.name; typeFilter = 'all'; liquidOnly = false; open = null; void toggleOpen(it); }}>{it.name}</button>
          <span class="m-dim">{price(w.div)} → {price(it.div)}</span>
          <b class:up={pl >= 0} class:down={pl < 0} title="Change in divines since you starred it">{pct(pl)}</b>
          <button class="m-star on" onclick={() => void toggleWatch(it)} title="Stop watching">★</button>
        </div>
      {/each}
    </div>
  {/if}

  <div class="m-views">
    <button class="m-view" class:active={view === 'ideas'} onclick={() => (view = 'ideas')}>Ideas</button>
    <button class="m-view" class:active={view === 'all'} onclick={() => (view = 'all')}>All prices</button>
    <span class="m-cols m-dim"><span>price</span><span>3d</span><span>7d</span><span>vol/day</span></span>
  </div>

  {#if !snap}
    <div class="m-card m-empty">{loading ? 'Loading prices from poe.ninja…' : 'No prices yet.'}</div>
  {:else if view === 'ideas'}
    {#each groups as g (g.kind)}
      <div class="m-card">
        <div class="m-title" title={g.hint}>{g.title} <span class="m-dim">({g.list.length})</span></div>
        <div class="m-hint">{g.hint}</div>
        {#if !g.list.length}
          <div class="m-dim">{g.kind !== 'momentum' && (!past || pastProgress) ? 'Waiting for last league prices…' : 'Nothing right now.'}</div>
        {/if}
        {#each showAll[g.kind] ? g.list : g.list.slice(0, 8) as s (s.item.id)}
          {@render itemRow(s.item, s)}
        {/each}
        {#if g.list.length > 8}
          <button class="m-link m-more" onclick={() => (showAll[g.kind] = !showAll[g.kind])}>{showAll[g.kind] ? 'Show fewer' : `Show all ${g.list.length}`}</button>
        {/if}
      </div>
    {/each}
    <div class="m-dim m-foot">
      Ideas only include items trading at least 20 div a day. Past leagues are a guide, not a promise: 1.0 changed drops and crafting.
    </div>
  {:else}
    <div class="m-filters">
      <select bind:value={typeFilter}>
        <option value="all">All categories</option>
        {#each MARKET_TYPES as t (t)}<option value={t}>{TYPE_LABEL[t]}</option>{/each}
      </select>
      <input placeholder="Search" bind:value={search} />
      <select bind:value={sortBy} title="Sort by">
        <option value="d7">7 day change</option>
        <option value="d3">3 day change</option>
        <option value="vol">Volume</option>
        <option value="price">Price</option>
      </select>
      <label title="Hide items that trade less than 20 div a day"><input type="checkbox" bind:checked={liquidOnly} /> Liquid</label>
    </div>
    <div class="m-card">
      {#each rows.slice(0, 200) as it (it.id)}
        {@render itemRow(it, null)}
      {:else}
        <div class="m-dim">No items match.</div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .m {
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding-bottom: 12px;
  }
  .m-head, .m-views, .m-filters {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .m-actions {
    display: flex;
    gap: 4px;
  }
  .m-dim {
    color: var(--c-accent);
    font-size: 9px;
  }
  .m-warn {
    color: var(--c-warning);
    font-size: 9px;
  }
  .m-btn {
    background: var(--c-muted);
    color: var(--c-primary);
    border: none;
    border-radius: 4px;
    min-width: 26px;
    height: 24px;
    padding: 0 8px;
    cursor: pointer;
    font-size: 10px;
  }
  .m-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .m-card {
    background: var(--c-mid);
    border-radius: 4px;
    padding: 6px 8px;
    flex-shrink: 0;
  }
  .m-empty {
    color: var(--c-accent);
    text-align: center;
    padding: 20px;
  }
  .m-macro {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .m-tip {
    color: var(--c-success);
    font-size: 10px;
  }
  .m-title {
    color: var(--c-primary);
    font-size: 11px;
    margin-bottom: 2px;
  }
  .m-hint {
    color: var(--c-accent);
    font-size: 9px;
    margin-bottom: 4px;
  }
  .m-views {
    justify-content: flex-start;
  }
  .m-view {
    background: none;
    border: none;
    color: var(--c-accent);
    cursor: pointer;
    padding: 2px 6px;
    border-bottom: 2px solid transparent;
  }
  .m-view.active {
    color: var(--c-primary);
    border-bottom-color: var(--c-red-bright);
  }
  .m-cols {
    margin-left: auto;
    display: grid;
    grid-template-columns: 62px 38px 38px 40px 18px;
    gap: 4px;
    text-align: right;
  }
  .m-cols::after {
    content: '';
  }
  .m-row {
    display: flex;
    align-items: center;
    border-radius: 3px;
  }
  .m-row:hover, .m-row.open {
    background: color-mix(in srgb, var(--c-primary) 6%, transparent);
  }
  .m-main {
    flex: 1;
    min-width: 0;
    display: grid;
    grid-template-columns: 18px 1fr 62px 38px 38px 40px;
    align-items: center;
    gap: 4px;
    background: none;
    border: none;
    color: var(--c-primary);
    text-align: left;
    padding: 2px 0;
    cursor: pointer;
    font-size: 10px;
  }
  .m-main img, .m-img {
    width: 18px;
    height: 18px;
    object-fit: contain;
  }
  .m-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .m-price, .m-chg, .m-vol {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  .m-vol {
    color: var(--c-accent);
  }
  .m-star {
    background: none;
    border: none;
    color: var(--c-muted);
    cursor: pointer;
    width: 18px;
    font-size: 11px;
    padding: 0;
  }
  .m-star.on {
    color: var(--c-warning);
  }
  .m-past {
    font-size: 9px;
    color: var(--c-accent);
    padding: 0 0 3px 22px;
  }
  .m-detail {
    padding: 2px 4px 6px 22px;
  }
  .m-chart-label {
    display: flex;
    justify-content: space-between;
    font-size: 8px;
    color: var(--c-accent);
    margin-top: 3px;
  }
  .m-chart {
    width: 100%;
    height: 48px;
    display: block;
  }
  .m-chart polyline {
    fill: none;
    stroke: var(--c-red-bright);
    stroke-width: 2;
  }
  .m-chart.past polyline {
    stroke: var(--c-accent);
    stroke-width: 1.5;
  }
  .m-chart.past line {
    stroke: var(--c-warning);
    stroke-width: 1;
    stroke-dasharray: 3 2;
  }
  .m-watch {
    display: grid;
    grid-template-columns: 1fr auto 44px 18px;
    gap: 6px;
    align-items: center;
    font-size: 10px;
  }
  .m-watch b {
    text-align: right;
  }
  .m-link {
    background: none;
    border: none;
    color: var(--c-primary);
    cursor: pointer;
    padding: 0;
    text-align: left;
    font-size: 10px;
  }
  .m-more {
    color: var(--c-accent);
    margin-top: 2px;
    font-size: 9px;
  }
  .m-filters select, .m-filters input:not([type]) {
    background: var(--c-muted);
    color: var(--c-primary);
    border: none;
    border-radius: 4px;
    height: 24px;
    padding: 0 6px;
    font-size: 10px;
    min-width: 0;
  }
  .m-filters input:not([type]) {
    flex: 1;
  }
  .m-filters label {
    color: var(--c-accent);
    font-size: 9px;
    white-space: nowrap;
  }
  .m-foot {
    padding: 0 2px;
  }
  .up {
    color: var(--c-success);
  }
  .down {
    color: var(--c-red-bright);
  }
</style>
