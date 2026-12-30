<script lang="ts">
  // Selling tab: what you have listed, what you're asking, what the market
  // says, and whether to change the price. Listings come from your public
  // stash tabs (same sync as the Wealth tab); checks run every hour on their own.
  import { onMount } from 'svelte';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import {
    askDiv, CHECK_MS, clearGone, entryVerdict, recheck, selling, startSelling, type SellEntry,
  } from '#lib/selling.svelte.js';
  import { nicePrice, type Advice } from '#lib/selling/sellItem.js';
  import { exPerDiv, displayAmount } from '#lib/price/pricing.js';
  import { tradeUrl } from '#lib/price/priceChecker.js';
  import { signInToTrade, startWealthSync, syncNow, wealth } from '#lib/wealth.svelte.js';

  let onlyChanges = $state(false);
  let showGone = $state(false);
  let now = $state(Date.now());

  onMount(() => {
    void startWealthSync().then(() => startSelling(wealth.league));
    const t = setInterval(() => (now = Date.now()), 30 * 1000);
    return () => clearInterval(t);
  });

  const ORDER: Record<Advice, number> = { lower: 0, raise: 1, unsure: 2, pending: 3, ok: 4 };

  const rows = $derived.by(() => {
    void selling.tick;
    void wealth.priceTick;
    return selling.entries
      .map((e) => ({ e, v: entryVerdict(e) }))
      .filter((r) => !onlyChanges || r.v.advice === 'lower' || r.v.advice === 'raise')
      .sort((a, b) => ORDER[a.v.advice] - ORDER[b.v.advice] || (askDiv(b.e) ?? 0) - (askDiv(a.e) ?? 0));
  });
  const toChange = $derived.by(() => {
    void selling.tick;
    void wealth.priceTick;
    return selling.entries.filter((e) => ['lower', 'raise'].includes(entryVerdict(e).advice)).length;
  });
  const listedDiv = $derived.by(() => {
    void selling.tick;
    return selling.entries.reduce((s, e) => s + (askDiv(e) ?? 0) * e.count, 0);
  });

  const CUR: Record<string, string> = { divine: 'div', exalted: 'ex', chaos: 'c' };
  const money = (amount: number, currency: string) => `${displayAmount(amount)} ${CUR[currency] ?? currency}`;
  function divMoney(div: number): string {
    const p = nicePrice(div, exPerDiv());
    return money(p.amount, p.currency);
  }
  function ago(t: number): string {
    const m = Math.round((now - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
  }
  function dur(ms: number): string {
    const h = ms / 3600000;
    return h < 1 ? `${Math.max(1, Math.round(ms / 60000))}m` : h < 48 ? `${Math.round(h)}h` : `${Math.round(h / 24)}d`;
  }
  const label: Record<Advice, string> = {
    lower: 'Lower', raise: 'Raise', ok: 'Fine', unsure: 'Unsure', pending: 'Checking soon',
  };
  function action(e: SellEntry): string {
    const v = entryVerdict(e);
    if ((v.advice === 'lower' || v.advice === 'raise') && v.suggestDiv) return `${label[v.advice]} to ${divMoney(v.suggestDiv)}`;
    if (v.advice === 'unsure' && v.suggestDiv) return `Maybe ${divMoney(v.suggestDiv)}`;
    return label[v.advice];
  }
  const nextCheck = $derived.by(() => {
    void selling.tick;
    const ats = selling.entries.map((e) => e.check?.at ?? 0);
    if (!ats.length) return null;
    return Math.max(0, Math.min(...ats) + CHECK_MS - now);
  });
</script>

<div class="sell">
  {#if !wealth.account}
    <div class="s-setup">
      <p>Set your account name in the <b>Wealth</b> tab first. Everything you list for a real price in a public
        stash tab shows up here, and each price is checked against the market every hour.</p>
    </div>
  {:else}
    <div class="s-head">
      <div class="s-sum">
        {#if toChange}
          <span class="s-alert">{toChange} price{toChange === 1 ? '' : 's'} to change</span>
        {:else if selling.entries.length}
          <span class="s-ok">All prices look right</span>
        {/if}
        <span class="s-dim">
          {selling.entries.length} listed · {listedDiv >= 1 ? `${listedDiv.toFixed(1)} div` : listedDiv > 0 ? divMoney(listedDiv) : '0 ex'} asked
          {#if selling.syncedAt} · tabs read {ago(selling.syncedAt)}{/if}
          {#if selling.checking} · checking…{:else if selling.waitUntil > now} · trade site busy, waiting{:else if nextCheck !== null} · next check {nextCheck < 60000 ? 'now' : `in ${dur(nextCheck)}`}{/if}
        </span>
      </div>
      <div class="s-btns">
        <label class="s-toggle"><input type="checkbox" bind:checked={onlyChanges} /> Only changes</label>
        <button onclick={() => syncNow(true)} disabled={wealth.syncing} title="Read your public tabs again now">
          {wealth.syncing ? 'Reading…' : 'Re-read tabs'}</button>
        <button onclick={() => recheck()} disabled={!!selling.checking} title="Check every price against the market now">Check all</button>
      </div>
    </div>

    {#if wealth.error && (wealth.needsSignIn || !selling.entries.length)}
      <div class="s-setup">
        <p>{wealth.error}</p>
        {#if wealth.needsSignIn}<button onclick={() => void signInToTrade()}>Sign in to the trade site</button>{/if}
      </div>
    {/if}
    {#if wealth.error && !selling.entries.length}
      <!-- the message above says why there is nothing to show -->
    {:else if !selling.entries.length}
      <div class="s-setup">
        <p>Nothing listed for sale yet. Put items in a <b>public</b> stash tab with a price (not a 9999-mirror
          placeholder) and they'll appear here at the next sync, or press Re-read tabs.</p>
      </div>
    {/if}

    <div class="s-list">
      {#each rows as { e, v } (e.id)}
        <div class="s-row {v.advice}" class:busy={selling.checking === e.id}>
          {#if e.icon}<img class="s-icon" src={e.icon} alt="" loading="lazy" />{:else}<span class="s-icon"></span>{/if}
          <div class="s-name">
            <div class="s-title" title={e.base !== e.name ? `${e.name}, ${e.base}` : e.name}>
              {e.name}{#if e.count > 1}<span class="s-dim"> &nbsp;×{e.count}</span>{/if}
            </div>
            <div class="s-why s-dim">
              {v.why}{#if e.check?.nextDiv}{" "}The cheapest looks too low: the next ones ask about {divMoney(e.check.nextDiv)}.{/if}
              {#if e.check} · {e.check.source === 'ninja' ? 'poe.ninja' : `${e.check.others} other listing${e.check.others === 1 ? '' : 's'}`} · checked {ago(e.check.at)}{/if}
              · listed {dur(now - e.firstSeen)}
            </div>
          </div>
          <div class="s-num">
            <div class="s-dim">asking</div>
            <div>{money(e.amount, e.currency)}</div>
          </div>
          <div class="s-num">
            <div class="s-dim">{e.check?.source === 'trade' ? 'cheapest' : 'market'}</div>
            <div>
              {#if e.check?.nextDiv}<span
                class="s-warn"
                title={`Much cheaper than the next listings (about ${divMoney(e.check.nextDiv)}). It may be a mistake or bait; check it on the trade site before matching it.`}
              >⚠</span>{/if}{e.check?.marketDiv ? divMoney(e.check.marketDiv) : '—'}
            </div>
          </div>
          <div class="s-act">{selling.checking === e.id ? 'Checking…' : action(e)}</div>
          <div class="s-tools">
            {#if e.check?.searchId}
              <button title="Open this search on the trade site" onclick={() => openUrl(tradeUrl(e.check!.searchId!))}>↗</button>
            {/if}
            <button title="Check this price again now" disabled={!!selling.checking} onclick={() => recheck(e.id)}>↻</button>
          </div>
        </div>
      {/each}
    </div>

    {#if selling.gone.length}
      <div class="s-gone">
        <button class="s-link" onclick={() => (showGone = !showGone)}>
          {showGone ? '▾' : '▸'} Sold or taken down ({selling.gone.length})
        </button>
        {#if showGone}
          <button class="s-link s-dim" onclick={clearGone}>clear</button>
          {#each selling.gone as g, i (i)}
            <div class="s-gone-row">
              <span>{g.name}{#if g.count > 1} ×{g.count}{/if}</span>
              <span class="s-dim">{money(g.amount, g.currency)} · listed {dur(g.listedFor)} · gone {ago(g.at)}</span>
            </div>
          {/each}
        {/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .sell {
    display: flex;
    flex-direction: column;
    gap: 6px;
    height: 100%;
    min-height: 0;
    color: var(--c-primary);
    font-size: 10px;
    padding-top: 4px;
  }
  .s-setup {
    background: var(--c-mid);
    border-radius: 4px;
    padding: 10px 12px;
    line-height: 1.45;
  }
  .s-setup p { margin: 0; }
  .s-setup button { margin-top: 6px; }
  .s-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .s-sum { display: flex; flex-direction: column; gap: 2px; }
  .s-alert { color: var(--c-accent); font-weight: 600; font-size: 11px; }
  .s-ok { color: #8fbf7f; font-weight: 600; font-size: 11px; }
  .s-dim { color: color-mix(in srgb, var(--c-primary) 55%, transparent); }
  .s-btns { display: flex; gap: 6px; align-items: center; }
  .s-setup button,
  .s-btns button,
  .s-tools button {
    background: var(--c-muted);
    color: var(--c-primary);
    border: none;
    border-radius: 3px;
    padding: 2px 8px;
    font-size: 9px;
    cursor: pointer;
  }
  .s-btns button:disabled,
  .s-tools button:disabled { opacity: 0.5; cursor: default; }
  .s-toggle { display: flex; align-items: center; gap: 3px; font-size: 9px; color: var(--c-accent); }
  .s-list { display: flex; flex-direction: column; gap: 3px; overflow-y: auto; min-height: 0; }
  .s-row {
    display: grid;
    grid-template-columns: 26px 1fr 58px 70px 96px 50px;
    align-items: center;
    gap: 6px;
    background: var(--c-mid);
    border-radius: 4px;
    padding: 4px 6px;
    border-left: 3px solid transparent;
  }
  .s-row.lower { border-left-color: #d0644a; }
  .s-row.raise { border-left-color: #6fae5f; }
  .s-row.unsure { border-left-color: color-mix(in srgb, var(--c-accent) 60%, transparent); }
  .s-row.busy { opacity: 0.7; }
  .s-icon { width: 26px; height: 26px; object-fit: contain; }
  .s-name { min-width: 0; }
  .s-title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
  .s-why { font-size: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .s-num { text-align: right; font-size: 10px; }
  .s-num .s-dim { font-size: 8px; }
  .s-warn { color: #e0b44a; margin-right: 3px; cursor: help; }
  .s-act { font-weight: 600; text-align: right; }
  .lower .s-act { color: #e07a5f; }
  .raise .s-act { color: #8fbf7f; }
  .ok .s-act, .pending .s-act { color: color-mix(in srgb, var(--c-primary) 55%, transparent); font-weight: 400; }
  .s-tools { display: flex; gap: 3px; justify-content: flex-end; }
  .s-gone { display: flex; flex-direction: column; gap: 2px; }
  .s-link {
    background: none;
    border: none;
    color: var(--c-accent);
    font-size: 9px;
    padding: 0;
    cursor: pointer;
    text-align: left;
  }
  .s-gone-row { display: flex; justify-content: space-between; gap: 8px; font-size: 9px; padding: 1px 4px; }
</style>
