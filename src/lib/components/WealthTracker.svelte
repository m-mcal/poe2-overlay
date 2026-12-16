<script lang="ts">
  // Wealth tab: enter what you hold, see it priced live from poe.ninja, and
  // keep a per-league log of your account's worth (logged on demand and once
  // a day automatically while the tab is open).
  import { onDestroy, onMount } from 'svelte';
  import { loadLeague, league } from '#lib/price/league.js';
  import { checkOverviews, overviews, overviewsAge } from '#lib/price/overviews.js';
  import {
    autoSnapshotDue, divineInEx, loadHoldings, loadLog, logToCsv, makeSnapshot, priceDiv,
    saveHoldings, saveLog, totalDiv, type Holdings, type Snapshot,
  } from '#lib/wealth.js';

  let lg = $state('');
  let holdings = $state<Holdings>({ items: {}, extraDiv: 0 });
  let log = $state<Snapshot[]>([]);
  let status = $state<'loading' | 'ready' | 'error'>('loading');
  let unit = $state<'div' | 'ex'>('div');
  let addName = $state('');
  let copied = $state(false);
  // Bumped after poe.ninja data loads so price-derived values recompute.
  let priceTick = $state(0);

  const divEx = $derived.by(() => { void priceTick; return divineInEx(); });
  const total = $derived.by(() => { void priceTick; return totalDiv(holdings); });
  const rows = $derived.by(() => {
    void priceTick;
    return Object.entries(holdings.items)
      .map(([name, count]) => ({ name, count, each: priceDiv(name) }))
      .sort((a, b) => b.count * (b.each ?? 0) - a.count * (a.each ?? 0) || a.name.localeCompare(b.name));
  });
  const pickable = $derived.by(() => {
    void priceTick;
    return Object.values(overviews)
      .filter((o) => o.prices.divine > 0 && !(o.name in holdings.items))
      .sort((a, b) => b.prices.divine - a.prices.divine)
      .map((o) => o.name);
  });
  const first = $derived(log[0]);
  const last = $derived(log[log.length - 1]);
  const dayAgo = $derived(
    [...log].reverse().find((s) => Date.now() - s.t >= 24 * 60 * 60 * 1000) ?? null,
  );

  function fmt(div: number, u = unit): string {
    if (u === 'ex') {
      const ex = div * divEx;
      return `${ex >= 1000 ? Math.round(ex).toLocaleString() : ex.toFixed(ex < 10 ? 1 : 0)} ex`;
    }
    return `${div >= 100 ? div.toFixed(0) : div >= 1 ? div.toFixed(2) : div.toFixed(3)} div`;
  }
  function fmtDelta(d: number): string {
    return `${d >= 0 ? '+' : '−'}${fmt(Math.abs(d))}`;
  }
  function when(t: number): string {
    return new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  function persistSoon() {
    clearTimeout(saveTimer);
    const snapshot = $state.snapshot(holdings);
    saveTimer = setTimeout(() => void saveHoldings(lg, snapshot), 300);
  }

  function setCount(name: string, value: number) {
    holdings.items[name] = Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
    persistSoon();
  }
  function bump(name: string, by: number) {
    setCount(name, (holdings.items[name] ?? 0) + by);
  }
  function removeItem(name: string) {
    delete holdings.items[name];
    persistSoon();
  }
  function addItem() {
    const name = addName.trim();
    const match = Object.keys(overviews).find((n) => n.toLowerCase() === name.toLowerCase());
    if (!match) return;
    if (!(match in holdings.items)) holdings.items[match] = 0;
    addName = '';
    persistSoon();
  }
  function setExtra(value: number) {
    holdings.extraDiv = Math.max(0, Number.isFinite(value) ? value : 0);
    persistSoon();
  }

  async function logNow(auto = false) {
    if (!divEx) return;
    log = [...log, makeSnapshot($state.snapshot(holdings), auto)];
    await saveLog(lg, $state.snapshot(log));
  }
  async function removeSnapshot(t: number) {
    log = log.filter((s) => s.t !== t);
    await saveLog(lg, $state.snapshot(log));
  }
  async function copyCsv() {
    await navigator.clipboard.writeText(logToCsv(lg, $state.snapshot(log)));
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }

  async function refreshPrices() {
    status = 'loading';
    await checkOverviews();
    priceTick++;
    status = divineInEx() ? 'ready' : 'error';
    // Once-a-day automatic snapshot, so the log tracks price moves even on
    // days you don't touch the counts.
    if (status === 'ready' && totalDiv(holdings) > 0 && autoSnapshotDue(log)) await logNow(true);
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  onMount(() => {
    (async () => {
      lg = league() || (await loadLeague());
      [holdings, log] = await Promise.all([loadHoldings(lg), loadLog(lg)]);
      await refreshPrices();
    })();
    // Re-check hourly while the tab stays open (poe.ninja data refreshes every 2h).
    timer = setInterval(() => void refreshPrices(), 60 * 60 * 1000);
  });
  onDestroy(() => {
    clearInterval(timer);
    clearTimeout(saveTimer);
    if (lg) void saveHoldings(lg, $state.snapshot(holdings));
  });

  // ── chart ───────────────────────────────────────────────────────────────
  const W = 320;
  const H = 90;
  const chart = $derived.by(() => {
    if (log.length < 2) return null;
    const vals = log.map((s) => (unit === 'ex' ? s.div * s.divEx : s.div));
    const t0 = log[0].t;
    const t1 = log[log.length - 1].t;
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    // A flat line sits mid-chart instead of on the floor.
    const span = hi - lo || Math.abs(hi) || 1;
    const base = hi === lo ? lo - span / 2 : lo;
    const x = (t: number) => 4 + ((t - t0) / (t1 - t0 || 1)) * (W - 8);
    const y = (v: number) => H - 6 - ((v - base) / span) * (H - 12);
    const pts = log.map((s, i) => ({ x: x(s.t), y: y(vals[i]), s }));
    return { pts, line: pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '), lo, hi };
  });
</script>

<div class="wealth">
  <div class="w-head">
    <div class="w-total">
      <span class="w-total-val">{status === 'loading' && !divEx ? '…' : fmt(total)}</span>
      <span class="w-total-alt">{divEx ? fmt(total, unit === 'div' ? 'ex' : 'div') : ''}</span>
    </div>
    <div class="w-meta">
      <span>{lg}</span>
      {#if divEx}<span>1 div = {Math.round(divEx)} ex</span>{/if}
      {#if status === 'error'}<span class="w-warn">poe.ninja unreachable</span>{/if}
    </div>
    <div class="w-actions">
      <button class="w-btn" onclick={() => (unit = unit === 'div' ? 'ex' : 'div')} title="Switch between divines and exalted">{unit === 'div' ? 'div' : 'ex'}</button>
      <button class="w-btn" onclick={() => void refreshPrices()} disabled={status === 'loading'} title="Refresh poe.ninja prices{overviewsAge() ? ` (loaded ${Math.round(overviewsAge() / 60000)}m ago)` : ''}">↻</button>
      <button class="w-btn w-primary" onclick={() => void logNow()} disabled={!divEx} title="Add a dated snapshot of your current worth to the log">Log now</button>
    </div>
  </div>

  {#if last}
    <div class="w-deltas">
      {#if dayAgo}<span>24h: <b class:up={total >= dayAgo.div} class:down={total < dayAgo.div}>{fmtDelta(total - dayAgo.div)}</b></span>{/if}
      {#if first && log.length > 1}<span>League: <b class:up={total >= first.div} class:down={total < first.div}>{fmtDelta(total - first.div)}</b></span>{/if}
      <span class="w-dim">Last log {when(last.t)}</span>
    </div>
  {/if}

  {#if chart}
    <svg class="w-chart" viewBox="0 0 {W} {H}" preserveAspectRatio="none" role="img" aria-label="Worth over time">
      <polyline points={chart.line} fill="none" stroke="var(--c-red-bright)" stroke-width="1.5" vector-effect="non-scaling-stroke" />
      {#each chart.pts as p (p.s.t)}
        <circle cx={p.x} cy={p.y} r="2" fill={p.s.auto ? 'var(--c-accent)' : 'var(--c-red-bright)'}>
          <title>{when(p.s.t)}: {fmt(p.s.div)}</title>
        </circle>
      {/each}
    </svg>
  {/if}

  <div class="w-body">
    <table class="w-table">
      <thead>
        <tr><th>Item</th><th class="num">Count</th><th class="num">Each</th><th class="num">Value</th><th></th></tr>
      </thead>
      <tbody>
        {#each rows as r (r.name)}
          <tr class:zero={r.count === 0}>
            <td class="name" title={r.each === null ? 'No poe.ninja price for this item' : ''}>{r.name}{r.each === null ? ' ?' : ''}</td>
            <td class="num count">
              <button class="w-step" onclick={() => bump(r.name, -1)} title="−1">−</button>
              <input
                type="number"
                min="0"
                value={r.count}
                onchange={(e) => setCount(r.name, Number((e.target as HTMLInputElement).value))}
                onfocus={(e) => (e.target as HTMLInputElement).select()}
              />
              <button class="w-step" onclick={() => bump(r.name, 1)} title="+1">+</button>
            </td>
            <td class="num w-dim">{r.each === null ? '—' : fmt(r.each)}</td>
            <td class="num">{r.count && r.each ? fmt(r.count * r.each) : ''}</td>
            <td><button class="w-x" onclick={() => removeItem(r.name)} title="Remove row">×</button></td>
          </tr>
        {/each}
        <tr>
          <td class="name" title="Gear, rares and anything poe.ninja can't price, valued by you">Gear &amp; other</td>
          <td class="num count">
            <input
              type="number"
              min="0"
              step="0.1"
              value={holdings.extraDiv}
              onchange={(e) => setExtra(Number((e.target as HTMLInputElement).value))}
              onfocus={(e) => (e.target as HTMLInputElement).select()}
            />
            <span class="w-unit">div</span>
          </td>
          <td></td>
          <td class="num">{holdings.extraDiv ? fmt(holdings.extraDiv) : ''}</td>
          <td></td>
        </tr>
      </tbody>
    </table>

    <form class="w-add" onsubmit={(e) => { e.preventDefault(); addItem(); }}>
      <input list="wealth-items" placeholder="Add currency, fragment, rune, unique…" bind:value={addName} />
      <datalist id="wealth-items">
        {#each pickable as n (n)}<option value={n}></option>{/each}
      </datalist>
      <button class="w-btn" type="submit" disabled={!addName.trim()}>Add</button>
    </form>

    {#if log.length}
      <div class="w-log-head">
        <span>Log ({log.length})</span>
        <button class="w-btn" onclick={() => void copyCsv()} title="Copy the whole log as CSV for a spreadsheet">{copied ? 'Copied' : 'Copy CSV'}</button>
      </div>
      <ul class="w-log">
        {#each [...log].reverse() as s (s.t)}
          <li>
            <span class="w-dim">{when(s.t)}{s.auto ? ' · auto' : ''}</span>
            <span class="num">{fmt(s.div)}</span>
            <button class="w-x" onclick={() => void removeSnapshot(s.t)} title="Delete this snapshot">×</button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="w-hint">
        Enter your counts, then press <b>Log now</b>. While this tab is open it also logs once a day on its own,
        so the chart follows price moves too. Each league keeps its own log.
      </p>
    {/if}
  </div>
</div>

<style>
  .wealth {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    gap: 6px;
    color: var(--c-primary);
    font-size: 12px;
  }
  .w-head {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    padding-top: 4px;
  }
  .w-total {
    display: flex;
    flex-direction: column;
  }
  .w-total-val {
    font-family: 'Fontin', var(--font-ui);
    font-size: 22px;
    color: var(--c-red-bright);
    line-height: 1.1;
  }
  .w-total-alt,
  .w-meta,
  .w-dim {
    color: var(--c-accent);
    font-size: 11px;
  }
  .w-meta {
    display: flex;
    flex-direction: column;
  }
  .w-warn {
    color: var(--c-warning);
  }
  .w-actions {
    margin-left: auto;
    display: flex;
    gap: 4px;
  }
  .w-btn {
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
  .w-btn.w-primary {
    background: var(--c-red);
    color: var(--c-on-accent);
  }
  .w-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .w-deltas {
    display: flex;
    gap: 12px;
    flex-wrap: wrap;
  }
  .up {
    color: var(--c-success);
  }
  .down {
    color: var(--c-red-bright);
  }
  .w-chart {
    width: 100%;
    height: 90px;
    background: var(--c-mid);
    border-radius: 4px;
    flex-shrink: 0;
  }
  .w-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    background: var(--c-mid);
    border-radius: 4px;
    padding: 4px 8px 16px;
  }
  .w-table {
    width: 100%;
    border-collapse: collapse;
  }
  .w-table th {
    text-align: left;
    color: var(--c-accent);
    font-weight: normal;
    border-bottom: 1px solid var(--c-muted);
    padding: 3px 4px;
  }
  .w-table td {
    padding: 2px 4px;
  }
  .w-table tr.zero td.name {
    color: var(--c-accent);
  }
  .num {
    text-align: right;
    white-space: nowrap;
  }
  .count {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 2px;
  }
  .count input,
  .w-add input {
    background: var(--c-bg);
    color: var(--c-primary);
    border: 1px solid color-mix(in srgb, var(--c-accent) 25%, transparent);
    border-radius: 4px;
    padding: 2px 4px;
    font-size: 12px;
  }
  .count input {
    width: 58px;
    text-align: right;
  }
  .w-unit {
    width: 18px;
    color: var(--c-accent);
    font-size: 11px;
  }
  .w-step,
  .w-x {
    background: none;
    border: none;
    color: var(--c-accent);
    cursor: pointer;
    width: 18px;
    padding: 0;
    font-size: 13px;
  }
  .w-step:hover,
  .w-x:hover {
    color: var(--c-primary);
  }
  .w-add {
    display: flex;
    gap: 6px;
    margin: 8px 0;
  }
  .w-add input {
    flex: 1;
    min-width: 0;
  }
  .w-log-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--c-accent);
    border-top: 1px solid var(--c-muted);
    padding-top: 6px;
  }
  .w-log {
    list-style: none;
    margin: 4px 0 0;
    padding: 0;
  }
  .w-log li {
    display: grid;
    grid-template-columns: 1fr auto 20px;
    gap: 8px;
    padding: 1px 0;
  }
  .w-hint {
    color: var(--c-accent);
    line-height: 1.4;
  }
  /* hide number spinners; the − / + buttons replace them */
  .count input::-webkit-outer-spin-button,
  .count input::-webkit-inner-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }
</style>
