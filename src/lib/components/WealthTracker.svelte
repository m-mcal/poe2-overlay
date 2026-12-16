<script lang="ts">
  // Wealth tab: your account's worth over the league. Holdings come from your
  // public stash tabs on the trade site (synced in the background, see
  // wealth.svelte.ts), priced live from poe.ninja.
  import { onMount } from 'svelte';
  import {
    divineInEx, logNow, logToCsv, priceDiv, refreshPrices, removeSnapshot, setAccount, setExtraDiv,
    startWealthSync, syncNow, totalDiv, wealth,
  } from '#lib/wealth.svelte.js';

  let unit = $state<'div' | 'ex'>('div');
  let copied = $state(false);
  let accountInput = $state('');
  let editingAccount = $state(false);

  const divEx = $derived.by(() => { void wealth.priceTick; return divineInEx(); });
  const total = $derived.by(() => { void wealth.priceTick; return totalDiv(wealth.holdings); });
  const rows = $derived.by(() => {
    void wealth.priceTick;
    return Object.entries(wealth.holdings.items)
      .map(([name, count]) => ({ name, count, each: priceDiv(name) }))
      .sort((a, b) => b.count * (b.each ?? 0) - a.count * (a.each ?? 0) || a.name.localeCompare(b.name));
  });
  const unpriced = $derived(rows.filter((r) => r.each === null).length);
  const log = $derived(wealth.log);
  const first = $derived(log[0]);
  const last = $derived(log[log.length - 1]);
  const dayAgo = $derived([...log].reverse().find((s) => Date.now() - s.t >= 24 * 60 * 60 * 1000) ?? null);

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
    return { pts, line: pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ') };
  });
</script>

<div class="wealth">
  {#if !wealth.account || editingAccount}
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
        <button class="w-btn" onclick={() => void syncNow()} disabled={wealth.syncing} title="Re-read your public tabs and prices now">↻</button>
        <button class="w-btn w-primary" onclick={() => void logNow()} disabled={!divEx} title="Add a dated snapshot of your current worth to the log">Log now</button>
      </div>
    </div>
    {#if wealth.error}<div class="w-warn">{wealth.error}</div>{/if}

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
          <tr><th>Item</th><th class="num">Count</th><th class="num">Each</th><th class="num">Value</th></tr>
        </thead>
        <tbody>
          {#each rows as r (r.name)}
            <tr class:unpriced={r.each === null}>
              <td class="name" title={r.each === null ? 'poe.ninja has no price for this item' : ''}>{r.name}</td>
              <td class="num">{r.count.toLocaleString()}</td>
              <td class="num w-dim">{r.each === null ? '—' : fmt(r.each)}</td>
              <td class="num">{r.each ? fmt(r.count * r.each) : ''}</td>
            </tr>
          {:else}
            <tr><td colspan="4" class="w-dim">{wealth.syncing ? 'Reading your public tabs…' : 'Nothing found in your public tabs yet.'}</td></tr>
          {/each}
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
        </tbody>
      </table>
      {#if unpriced}<p class="w-dim w-note">{unpriced} item{unpriced === 1 ? '' : 's'} without a poe.ninja price {unpriced === 1 ? 'is' : 'are'} not counted.</p>{/if}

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
    font-size: 12px;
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
    font-size: 11px;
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
    font-size: 12px;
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
    font-size: 11px;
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
    font-size: 13px;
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
  .w-hint {
    color: var(--c-accent);
    line-height: 1.4;
    margin-top: 10px;
  }
</style>
