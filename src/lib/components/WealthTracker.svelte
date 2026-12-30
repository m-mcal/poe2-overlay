<script lang="ts">
  // Wealth tab: your account's worth over the league. Holdings come from your
  // public stash tabs on the trade site (synced in the background, see
  // wealth.svelte.ts), priced live from poe.ninja.
  import { onMount } from 'svelte';
  import CurrencyHistory from './CurrencyHistory.svelte';
  import MarketWatch from './MarketWatch.svelte';
  import {
    divineInEx, logNow, logToCsv, refreshPrices, valueItems, removeSnapshot, setAccount, setExtraDiv,
    signInToTrade, startWealthSync, syncNow, tabWorths, totalDiv, wealth, type Snapshot, type WealthEvent,
  } from '#lib/wealth.svelte.js';

  let unit = $state<'div' | 'ex'>('div');
  /** Your worth, Divine/Chaos/Exalted rates over the league, or the whole market. */
  let view = $state<'worth' | 'rates' | 'market'>('worth');
  let copied = $state(false);
  let accountInput = $state('');
  let editingAccount = $state(false);

  /** Stash tab to show on its own; '' = all tabs together. */
  let tab = $state('');
  const divEx = $derived.by(() => { void wealth.priceTick; return divineInEx(); });
  const tabs = $derived.by(() => { void wealth.priceTick; return tabWorths(wealth.holdings); });
  // A tab that's gone (made private, renamed) drops back to all tabs.
  $effect(() => { if (tab && wealth.holdings.tabs && !wealth.holdings.tabs[tab]) tab = ''; });
  const total = $derived.by(() => { void wealth.priceTick; return totalDiv(wealth.holdings, tab || undefined); });
  const rows = $derived.by(() => {
    void wealth.priceTick;
    return valueItems(wealth.holdings, tab || undefined)
      .sort((a, b) => b.count * (b.each ?? 0) - a.count * (a.each ?? 0) || a.name.localeCompare(b.name));
  });
  const unpriced = $derived(rows.filter((r) => r.each === null).length);
  const askingTotal = $derived(
    rows.filter((r) => r.source === 'asking').reduce((sum, r) => sum + r.count * (r.each ?? 0), 0),
  );
  const log = $derived(wealth.log);
  /** A snapshot's worth for the tab shown (undefined when it predates per-tab records). */
  const snapDiv = (s: Snapshot): number | undefined => (tab ? s.tabs?.[tab] : s.div);
  const tabLog = $derived(log.filter((s) => snapDiv(s) !== undefined));
  const first = $derived(tabLog[0]);
  const last = $derived(log[log.length - 1]);
  const dayAgo = $derived([...tabLog].reverse().find((s) => Date.now() - s.t >= 24 * 60 * 60 * 1000) ?? null);

  function fmt(div: number, u = unit): string {
    if (u === 'ex') {
      const ex = div * divEx;
      return `${ex >= 1000 ? Math.round(ex).toLocaleString() : ex.toFixed(ex < 10 ? 1 : 0)} ex`;
    }
    return `${div >= 100 ? div.toFixed(0) : div >= 1 ? div.toFixed(2) : div.toFixed(3)} div`;
  }
  const fmtDelta = (d: number) => `${d >= 0 ? '+' : '−'}${fmt(Math.abs(d))}`;
  const when = (t: number) =>
    new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  function ago(t: number): string {
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
  }

  async function copyCsv() {
    await navigator.clipboard.writeText(logToCsv(wealth.league, $state.snapshot(wealth.log)));
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }
  async function saveAccount() {
    editingAccount = false;
    await setAccount(accountInput);
  }

  onMount(() => {
    void (async () => {
      await startWealthSync();
      accountInput = wealth.account;
      await refreshPrices();
      // Opening the tab picks up recent changes sooner than the 15-minute timer.
      if (Date.now() - wealth.holdings.syncedAt > 5 * 60 * 1000) await syncNow();
    })();
  });

  // ── chart ───────────────────────────────────────────────────────────────
  // Points come from every background sync (wealth.series), the logged
  // snapshots, and the live total as the last point.
  type Range = '24h' | '7d' | '30d' | 'all';
  const RANGES: { id: Range; ms: number }[] = [
    { id: '24h', ms: 24 * 3600e3 },
    { id: '7d', ms: 7 * 24 * 3600e3 },
    { id: '30d', ms: 30 * 24 * 3600e3 },
    { id: 'all', ms: Infinity },
  ];
  let range = $state<Range>('7d');
  let hover = $state<number | null>(null);
  let svgEl: SVGSVGElement | undefined = $state();

  const W = 400;
  const H = 150;
  const PAD = { l: 4, r: 4, t: 18, b: 16 };

  const points = $derived.by(() => {
    void wealth.priceTick;
    const byT = new Map<number, { t: number; div: number; divEx: number }>();
    for (const p of wealth.series) {
      const div = tab ? p[3]?.[tab] : p[1];
      if (div !== undefined) byT.set(p[0], { t: p[0], div, divEx: p[2] });
    }
    for (const s of wealth.log) {
      const div = snapDiv(s);
      if (div !== undefined) byT.set(s.t, { t: s.t, div, divEx: s.divEx });
    }
    const pts = [...byT.values()].sort((x, y) => x.t - y.t);
    if (divEx && wealth.holdings.syncedAt) pts.push({ t: Date.now(), div: total, divEx });
    const ms = RANGES.find((r) => r.id === range)!.ms;
    const from = Date.now() - ms;
    return pts.filter((p) => p.t >= from);
  });

  const chart = $derived.by(() => {
    if (!points.length) return null;
    const vals = points.map((p) => (unit === 'ex' ? p.div * p.divEx : p.div));
    const t0 = points[0].t;
    const t1 = Math.max(points[points.length - 1].t, t0 + 60e3);
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    if (hi - lo < Math.abs(hi) * 0.02 || hi === lo) {
      // Flat (or nearly): give it some room so it sits mid-chart.
      const pad = Math.abs(hi) * 0.05 || 1;
      lo -= pad;
      hi += pad;
    }
    const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0)) * (W - PAD.l - PAD.r);
    const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
    const pts = points.map((p, i) => ({ x: x(p.t), y: y(vals[i]), v: vals[i], t: p.t, div: p.div }));
    const line = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const area = `${pts[0].x.toFixed(1)},${H - PAD.b} ${line} ${pts[pts.length - 1].x.toFixed(1)},${H - PAD.b}`;
    // Gear put on and stash in/outflows, as markers along the time axis.
    const marks = wealth.events
      .filter((e) => e.t >= t0 && e.t <= t1 + 60e3)
      .map((e) => ({ x: x(Math.min(e.t, t1)), e }));
    return { pts, line, area, lo, hi, t0, t1, marks };
  });

  /** Worth change over the 2 hours up to an event, from the chart points. */
  function dipBefore(t: number): number | null {
    const all = [...wealth.series.map(([pt, div]) => ({ t: pt, div })), ...wealth.log.map((s) => ({ t: s.t, div: s.div }))]
      .sort((a, b) => a.t - b.t);
    const before = [...all].reverse().find((p) => p.t <= t - 2 * 3600e3) ?? all.find((p) => p.t <= t);
    const after = [...all].reverse().find((p) => p.t <= t + 15 * 60e3);
    return before && after && after.t > before.t ? after.div - before.div : null;
  }
  const markClass = (e: WealthEvent) => (e.kind === 'gear' ? 'gear' : (e.div ?? 0) < 0 ? 'out' : 'in');
  let hoverMarks = $state<WealthEvent[]>([]);

  function onMove(e: MouseEvent) {
    if (!chart || !svgEl) return;
    const r = svgEl.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    for (let i = 1; i < chart.pts.length; i++) {
      if (Math.abs(chart.pts[i].x - mx) < Math.abs(chart.pts[best].x - mx)) best = i;
    }
    hover = best;
    // Markers under the mouse win over the line point; ones that sit close
    // together (a buy and the gear put on minutes later) show together.
    hoverMarks = chart.marks.filter((m) => Math.abs(m.x - mx) <= 6).map((m) => m.e);
  }
  const hovered = $derived(chart && hover !== null ? chart.pts[Math.min(hover, chart.pts.length - 1)] : null);
  const axisVal = (v: number) => (unit === 'ex' ? fmt(v / (divEx || 1)) : fmt(v));
  function axisTime(t: number): string {
    const span = chart ? chart.t1 - chart.t0 : 0;
    return span < 36 * 3600e3
      ? new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      : new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
</script>

<div class="wealth">
  <div class="w-views">
    <button class="w-view" class:active={view === 'worth'} onclick={() => (view = 'worth')}>My worth</button>
    <button class="w-view" class:active={view === 'rates'} onclick={() => (view = 'rates')} title="Divine, Chaos and Exalted prices over the league">Currency rates</button>
    <button class="w-view" class:active={view === 'market'} onclick={() => (view = 'market')} title="Every currency, omen, rune, fragment and gem price, with buy and sell ideas">Market</button>
  </div>
  {#if view === 'rates'}
    <CurrencyHistory />
  {:else if view === 'market'}
    <MarketWatch />
  {:else if !wealth.account || editingAccount}
    <form class="w-setup" onsubmit={(e) => { e.preventDefault(); void saveAccount(); }}>
      <p>
        Set the stash tabs you want counted to <b>Public</b> with a price note nobody will pay
        (e.g. <code>~price 9999 mirror</code>). The trade site then lists them, and this tab reads them
        every 15 minutes.
      </p>
      <label for="w-account">Your account name, as the trade site shows it</label>
      <div class="w-row">
        <input id="w-account" placeholder="Name#1234" bind:value={accountInput} />
        <button class="w-btn w-primary" type="submit" disabled={!accountInput.trim()}>Save</button>
        {#if wealth.account}<button class="w-btn" type="button" onclick={() => (editingAccount = false)}>Cancel</button>{/if}
      </div>
    </form>
  {:else}
    <div class="w-head">
      <div class="w-total">
        <span class="w-total-val">{divEx ? fmt(total) : '…'}</span>
        <span class="w-total-alt">{divEx ? fmt(total, unit === 'div' ? 'ex' : 'div') : ''}</span>
      </div>
      <div class="w-meta">
        <span>{wealth.league}</span>
        {#if divEx}<span>1 div = {Math.round(divEx)} ex</span>{/if}
        <span>
          <button class="w-link" onclick={() => { accountInput = wealth.account; editingAccount = true; }} title="Change account">{wealth.account}</button>
          · {wealth.syncing ? 'syncing…' : wealth.holdings.syncedAt ? `synced ${ago(wealth.holdings.syncedAt)}` : 'not synced yet'}
        </span>
      </div>
      <div class="w-actions">
        <button class="w-btn" onclick={() => (unit = unit === 'div' ? 'ex' : 'div')} title="Switch between divines and exalted">{unit}</button>
        <button class="w-btn" onclick={() => void syncNow(true)} disabled={wealth.syncing} title="Re-read your public tabs and prices now">↻</button>
        <button class="w-btn w-primary" onclick={() => void logNow()} disabled={!divEx} title="Add a dated snapshot of your current worth to the log">Log now</button>
      </div>
    </div>
    {#if wealth.error}<div class="w-warn">
      {wealth.error}
      {#if wealth.needsSignIn}<button class="w-btn w-primary" onclick={() => void signInToTrade()}>Sign in to the trade site</button>{/if}
    </div>{/if}

    {#if last}
      <div class="w-deltas">
        {#if dayAgo}{@const d = total - (snapDiv(dayAgo) ?? 0)}<span>24h: <b class:up={d >= 0} class:down={d < 0}>{fmtDelta(d)}</b></span>{/if}
        {#if first && tabLog.length > 1}{@const d = total - (snapDiv(first) ?? 0)}<span>{tab ? 'Since tracked' : 'League'}: <b class:up={d >= 0} class:down={d < 0}>{fmtDelta(d)}</b></span>{/if}
        <span class="w-dim">Last log {when(last.t)}</span>
      </div>
    {/if}

    {#if tabs.length}
      <div class="w-tabs" role="group" aria-label="Filter by stash tab">
        <button class="w-tabchip" class:active={!tab} onclick={() => (tab = '')} title="All public tabs plus Gear &amp; other">
          All tabs
        </button>
        {#each tabs as t (t.tab)}
          <button
            class="w-tabchip"
            class:active={tab === t.tab}
            onclick={() => (tab = tab === t.tab ? '' : t.tab)}
            title="{t.tab}: {t.items} different item{t.items === 1 ? '' : 's'}{divEx && !tab ? ` · ${Math.round((t.div / (totalDiv(wealth.holdings) || 1)) * 100)}% of your worth` : ''}"
          >
            <span class="w-tabname">{t.tab}</span>
            <span class="num">{divEx ? fmt(t.div) : '…'}</span>
          </button>
        {/each}
      </div>
    {:else if wealth.holdings.syncedAt}
      <div class="w-dim">Per-tab worth shows after the next sync.</div>
    {/if}

    <div class="w-chart-box">
      <div class="w-ranges">
        {#each RANGES as r (r.id)}
          <button class="w-range" class:active={range === r.id} onclick={() => (range = r.id)}>{r.id === 'all' ? 'League' : r.id}</button>
        {/each}
      </div>
      {#if chart}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <svg
          class="w-chart"
          viewBox="0 0 {W} {H}"
          preserveAspectRatio="none"
          bind:this={svgEl}
          onmousemove={onMove}
          onmouseleave={() => { hover = null; hoverMarks = []; }}
          role="img"
          aria-label="Account worth over time"
        >
          <line class="w-grid" x1={PAD.l} x2={W - PAD.r} y1={PAD.t} y2={PAD.t} />
          <line class="w-grid" x1={PAD.l} x2={W - PAD.r} y1={H - PAD.b} y2={H - PAD.b} />
          {#if chart.pts.length > 1}
            <polygon class="w-area" points={chart.area} />
            <polyline class="w-line" points={chart.line} vector-effect="non-scaling-stroke" />
          {/if}
          {#if hovered}
            <line class="w-guide" x1={hovered.x} x2={hovered.x} y1={PAD.t} y2={H - PAD.b} vector-effect="non-scaling-stroke" />
          {/if}
        </svg>
        <!-- Dots and labels as HTML so they don't stretch with the SVG. -->
        {#each chart.pts as p, i (p.t)}
          {#if chart.pts.length === 1 || i === chart.pts.length - 1 || (hovered && hovered.t === p.t)}
            <span class="w-dot" style="left: {(p.x / W) * 100}%; top: {(p.y / H) * 100}%"></span>
          {/if}
        {/each}
        <span class="w-ax w-ax-top">{axisVal(chart.hi)}</span>
        <span class="w-ax w-ax-bottom">{axisVal(chart.lo)}</span>
        <span class="w-ax w-ax-left">{axisTime(chart.t0)}</span>
        <span class="w-ax w-ax-right">{axisTime(chart.t1)}</span>
        {#each chart.marks as m, i (i)}
          <span class="w-mark {markClass(m.e)}" class:hot={hoverMarks.includes(m.e)} style="left: {(m.x / W) * 100}%">
            <span class="w-mark-glyph">{m.e.kind === 'gear' ? '◆' : (m.e.div ?? 0) < 0 ? '▼' : '▲'}</span>
          </span>
        {/each}
        {#if hoverMarks.length}
          {@const mx = chart.marks.find((m) => m.e === hoverMarks[0])?.x ?? W / 2}
          <div class="w-tip w-tip-event" style="left: {Math.min(Math.max((mx / W) * 100, 25), 75)}%">
            {#each hoverMarks as ev, k (k)}
              <div class:w-tip-sep={k > 0}><b>{ev.title}</b> · {when(ev.t)}</div>
              {#each ev.lines.slice(0, 5) as l, i (i)}
                <div class="w-tip-line"><span>{l.text}</span>{#if l.div}<span class="num">{ev.kind === 'stash' ? fmtDelta(l.div) : `~${fmt(l.div)}`}</span>{/if}</div>
              {/each}
              {#if ev.kind === 'gear'}
                {@const d = dipBefore(ev.t)}
                {#if d !== null}<div class="w-tip-line w-dim">Worth in the 2h before: <b class:up={d >= 0} class:down={d < 0}>{fmtDelta(d)}</b></div>{/if}
              {/if}
            {/each}
          </div>
        {:else if hovered}
          <span class="w-tip" style="left: {Math.min(Math.max((hovered.x / W) * 100, 12), 88)}%">
            <b>{fmt(hovered.div)}</b> · {when(hovered.t)}
          </span>
        {/if}
        {#if chart.pts.length < 3}
          <span class="w-chart-note">The line fills in as the overlay re-reads your tabs every 15 minutes.</span>
        {/if}
      {:else}
        <div class="w-chart-empty">No data in this range yet.</div>
      {/if}
    </div>

    <div class="w-body">
      <table class="w-table">
        <thead>
          <tr><th>{tab ? `Item in ${tab}` : 'Item'}</th><th class="num">Count</th><th class="num">Each</th><th class="num">Value</th></tr>
        </thead>
        <tbody>
          {#each rows as r (r.name)}
            <tr class:unpriced={r.each === null}>
              <td class="name" title={r.source === 'asking' ? 'Valued at your asking price (no poe.ninja price)' : r.each === null ? 'No poe.ninja price and no asking price' : ''}>
                {r.name}{#if r.source === 'asking'}<span class="w-tag">for sale</span>{/if}
              </td>
              <td class="num">{r.count.toLocaleString()}</td>
              <td class="num w-dim">{r.each === null ? '—' : fmt(r.each)}</td>
              <td class="num">{r.each ? fmt(r.count * r.each) : ''}</td>
            </tr>
          {:else}
            <tr><td colspan="4" class="w-dim">{wealth.syncing ? 'Reading your public tabs…' : 'Nothing found in your public tabs yet.'}</td></tr>
          {/each}
          {#if !tab}
          <tr class="w-extra">
            <td class="name" title="Gear and anything not in a public tab, valued by you">Gear &amp; other</td>
            <td class="num" colspan="2">
              <input
                type="number"
                min="0"
                step="0.1"
                value={wealth.holdings.extraDiv}
                onchange={(e) => void setExtraDiv(Number((e.target as HTMLInputElement).value))}
                onfocus={(e) => (e.target as HTMLInputElement).select()}
              />
              <span class="w-dim">div</span>
            </td>
            <td class="num">{wealth.holdings.extraDiv ? fmt(wealth.holdings.extraDiv) : ''}</td>
          </tr>
          {/if}
        </tbody>
      </table>
      {#if !tab && wealth.holdings.gearForSale}<p class="w-dim w-note">{wealth.holdings.gearForSale} piece{wealth.holdings.gearForSale === 1 ? '' : 's'} of gear for sale {wealth.holdings.gearForSale === 1 ? 'is' : 'are'} not counted (see the Selling tab).</p>{/if}
      {#if askingTotal}<p class="w-dim w-note">Includes {fmt(askingTotal)} of items for sale, valued at your asking prices.</p>{/if}
      {#if unpriced}<p class="w-dim w-note">{unpriced} item{unpriced === 1 ? '' : 's'} without a poe.ninja price {unpriced === 1 ? 'is' : 'are'} not counted.</p>{/if}

      {#if wealth.events.length}
        <div class="w-log-head">
          <span>What changed ({wealth.events.length})</span>
          <span class="w-dim"><span class="w-key gear">◆</span> new gear <span class="w-key out">▼</span> out <span class="w-key in">▲</span> in</span>
        </div>
        <ul class="w-events">
          {#each [...wealth.events].reverse().slice(0, 30) as e, i (i)}
            {@const d = e.kind === 'gear' ? dipBefore(e.t) : null}
            <li>
              <div class="w-ev-head">
                <span class="w-key {markClass(e)}">{e.kind === 'gear' ? '◆' : (e.div ?? 0) < 0 ? '▼' : '▲'}</span>
                <span class="w-ev-title">{e.title}</span>
                <span class="w-dim">{when(e.t)}</span>
                {#if e.kind === 'stash' && e.div}<b class="num" class:up={e.div >= 0} class:down={e.div < 0}>{fmtDelta(e.div)}</b>{/if}
              </div>
              {#each e.lines.slice(0, 4) as l, j (j)}
                <div class="w-ev-line w-dim">{l.text}{#if l.div && e.kind === 'gear'}&nbsp;· ~{fmt(l.div)}{/if}</div>
              {/each}
              {#if d !== null && d < 0}<div class="w-ev-line w-dim">Worth dropped {fmt(-d)} in the 2h before: likely the price paid.</div>{/if}
            </li>
          {/each}
        </ul>
      {/if}

      {#if log.length}
        <div class="w-log-head">
          <span>Log ({log.length})</span>
          <button class="w-btn" onclick={() => void copyCsv()} title="Copy the whole log as CSV for a spreadsheet">{copied ? 'Copied' : 'Copy CSV'}</button>
        </div>
        <ul class="w-log">
          {#each [...log].reverse() as s (s.t)}
            <li>
              <span class="w-dim">{when(s.t)}{s.auto ? ' · auto' : ''}</span>
              <span class="num">{snapDiv(s) === undefined ? '—' : fmt(snapDiv(s)!)}</span>
              <button class="w-x" onclick={() => void removeSnapshot(s.t)} title="Delete this snapshot">×</button>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="w-hint">A snapshot is logged automatically once a day, even while this tab is closed. Press <b>Log now</b> for an extra one.</p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .wealth {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    gap: 6px;
    color: var(--c-primary);
    font-size: 10px;
  }
  .w-views {
    display: flex;
    gap: 2px;
    padding-top: 4px;
  }
  .w-view {
    background: none;
    border: none;
    color: var(--c-accent);
    font-size: 9px;
    padding: 2px 8px;
    border-radius: 3px;
    cursor: pointer;
  }
  .w-view.active {
    background: var(--c-muted);
    color: var(--c-primary);
  }
  .w-setup {
    background: var(--c-mid);
    border-radius: 4px;
    padding: 10px 12px;
    line-height: 1.45;
    margin-top: 4px;
  }
  .w-setup p {
    margin: 0 0 10px;
  }
  .w-setup label {
    color: var(--c-accent);
    font-size: 9px;
  }
  .w-setup code {
    background: var(--c-bg);
    padding: 0 4px;
    border-radius: 3px;
  }
  .w-row {
    display: flex;
    gap: 6px;
    margin-top: 4px;
  }
  .w-row input,
  .w-extra input {
    background: var(--c-bg);
    color: var(--c-primary);
    border: 1px solid color-mix(in srgb, var(--c-accent) 25%, transparent);
    border-radius: 4px;
    padding: 3px 6px;
    font-size: 10px;
  }
  .w-row input {
    flex: 1;
    min-width: 0;
  }
  .w-extra input {
    width: 64px;
    text-align: right;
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
    font-size: 20px;
    color: var(--c-red-bright);
    line-height: 1.1;
  }
  .w-total-alt,
  .w-meta,
  .w-dim {
    color: var(--c-accent);
    font-size: 9px;
  }
  .w-meta {
    display: flex;
    flex-direction: column;
  }
  .w-link {
    background: none;
    border: none;
    padding: 0;
    color: inherit;
    font: inherit;
    text-decoration: underline dotted;
    cursor: pointer;
  }
  .w-warn {
    color: var(--c-warning);
    font-size: 9px;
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
    font-size: 10px;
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
  .w-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .w-tabchip {
    display: inline-flex;
    gap: 6px;
    align-items: baseline;
    background: var(--c-mid);
    color: var(--c-primary);
    border: 1px solid transparent;
    border-radius: 4px;
    padding: 2px 7px;
    font-size: 9px;
    cursor: pointer;
    max-width: 100%;
  }
  .w-tabchip .num {
    color: var(--c-accent);
  }
  .w-tabchip.active {
    border-color: var(--c-red);
    background: var(--c-muted);
  }
  .w-tabchip.active .num {
    color: var(--c-red-bright);
  }
  .w-tabname {
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .w-chart-box {
    position: relative;
    height: 160px;
    flex-shrink: 0;
    background: var(--c-mid);
    border-radius: 4px;
  }
  .w-chart {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .w-grid {
    stroke: var(--c-muted);
    stroke-width: 0.5;
    stroke-dasharray: 2 3;
  }
  .w-area {
    fill: color-mix(in srgb, var(--c-red-bright) 14%, transparent);
  }
  .w-line {
    fill: none;
    stroke: var(--c-red-bright);
    stroke-width: 2;
  }
  .w-guide {
    stroke: var(--c-accent);
    stroke-width: 1;
  }
  .w-dot {
    position: absolute;
    width: 7px;
    height: 7px;
    margin: -3.5px 0 0 -3.5px;
    border-radius: 50%;
    background: var(--c-red-bright);
    box-shadow: 0 0 0 2px var(--c-mid);
    pointer-events: none;
  }
  .w-ax {
    position: absolute;
    font-size: 8px;
    color: var(--c-accent);
    pointer-events: none;
  }
  .w-ax-top {
    top: 3px;
    right: 6px;
  }
  .w-ax-bottom {
    bottom: 17px;
    right: 6px;
  }
  .w-ax-left {
    bottom: 2px;
    left: 6px;
  }
  .w-ax-right {
    bottom: 2px;
    right: 6px;
  }
  .w-ranges {
    position: absolute;
    top: 3px;
    left: 4px;
    display: flex;
    gap: 2px;
    z-index: 1;
  }
  .w-range {
    background: none;
    border: none;
    color: var(--c-accent);
    font-size: 8px;
    padding: 1px 5px;
    border-radius: 3px;
    cursor: pointer;
  }
  .w-range.active {
    background: var(--c-muted);
    color: var(--c-primary);
  }
  .w-tip {
    position: absolute;
    top: 20px;
    transform: translateX(-50%);
    background: var(--c-bg);
    color: var(--c-primary);
    font-size: 9px;
    padding: 2px 6px;
    border-radius: 3px;
    white-space: nowrap;
    pointer-events: none;
  }
  .w-chart-note,
  .w-chart-empty {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 40%;
    text-align: center;
    font-size: 9px;
    color: var(--c-accent);
    pointer-events: none;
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
  .w-table tr.unpriced td.name {
    color: var(--c-accent);
  }
  .w-extra td {
    border-top: 1px solid var(--c-muted);
    padding-top: 4px;
  }
  .num {
    text-align: right;
    white-space: nowrap;
  }
  .w-tag {
    margin-left: 6px;
    font-size: 8px;
    color: var(--c-info);
  }
  .w-note {
    margin: 6px 4px 0;
  }
  .w-x {
    background: none;
    border: none;
    color: var(--c-accent);
    cursor: pointer;
    width: 18px;
    padding: 0;
    font-size: 11px;
  }
  .w-x:hover {
    color: var(--c-primary);
  }
  .w-log-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: var(--c-accent);
    border-top: 1px solid var(--c-muted);
    padding-top: 6px;
    margin-top: 8px;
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
  .w-mark {
    position: absolute;
    top: 18px;
    bottom: 16px;
    width: 0;
    border-left: 1px dashed color-mix(in srgb, var(--mk) 45%, transparent);
    pointer-events: none;
  }
  .w-mark.hot {
    border-left-style: solid;
    border-left-color: var(--mk);
  }
  .w-mark-glyph {
    position: absolute;
    bottom: -3px;
    left: -4px;
    width: 8px;
    text-align: center;
    font-size: 8px;
    line-height: 1;
    color: var(--mk);
  }
  .w-mark.gear,
  .w-key.gear {
    --mk: var(--c-info);
    color: var(--c-info);
  }
  .w-mark.out,
  .w-key.out {
    --mk: var(--c-red-bright);
    color: var(--c-red-bright);
  }
  .w-mark.in,
  .w-key.in {
    --mk: var(--c-success);
    color: var(--c-success);
  }
  .w-mark-glyph {
    color: inherit;
  }
  /* New gear sits on top, stash moves at the bottom, so both show when close. */
  .w-mark.gear .w-mark-glyph {
    bottom: auto;
    top: -5px;
  }
  .w-tip-sep {
    margin-top: 4px;
    padding-top: 3px;
    border-top: 1px solid var(--c-muted);
  }
  .w-tip-event {
    white-space: normal;
    width: max-content;
    max-width: 260px;
    z-index: 2;
    line-height: 1.4;
  }
  .w-tip-line {
    display: flex;
    justify-content: space-between;
    gap: 8px;
  }
  .w-events {
    list-style: none;
    margin: 4px 0 0;
    padding: 0;
  }
  .w-events li {
    padding: 3px 0;
    border-bottom: 1px solid color-mix(in srgb, var(--c-muted) 60%, transparent);
  }
  .w-ev-head {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .w-ev-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .w-ev-line {
    padding-left: 14px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .w-key {
    font-size: 8px;
  }
  .w-hint {
    color: var(--c-accent);
    line-height: 1.4;
    margin-top: 10px;
  }
</style>
