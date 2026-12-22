<script lang="ts">
  // Hover price check (PoE2). Item parsing, trade query building and rate
  // limiting are ported from Qutm (github.com/Vyary/qutm, Apache-2.0).
  // The main window copies the hovered item (one Ctrl+C per hotkey press)
  // and hands the text over via `price-item` / POE2OVERLAY_PRICE_ITEM_V1.
  import { onMount } from 'svelte';
  import { listen } from '@tauri-apps/api/event';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { persistGet } from '#lib/persist.js';
  import { parseItem } from '#lib/price/parseItem.js';
  import { createQuery } from '#lib/price/createQuery.js';
  import { loadMods } from '#lib/price/mods.js';
  import { fetchLeagues, league, loadLeague, setLeague, type LeagueInfo } from '#lib/price/league.js';
  import { priceCheck, tradeUrl, withDivines, type PriceCheckResult } from '#lib/price/priceChecker.js';
  import { checkExchange, checkOverviews } from '#lib/price/overviews.js';
  import { checkScout, scoutEstimate, type ScoutEstimate } from '#lib/price/scout.js';
  import {
    applySearchDefaults, displayAmount, groupListings, isExchangeItem, likelyPriceFixed, ninjaEstimate,
    suggestedPrice, autoCurrency, applyDps, type GroupedListing, type Listing, type NinjaEstimate,
  } from '#lib/price/pricing.js';
  import { TradeServerError } from '#lib/price/tradeHttp.js';
  import { plog } from '#lib/price/log.js';
  import type { Item, ItemMod, Toggleable, MinMax } from '#lib/price/types.js';

  const ITEM_KEY = 'POE2OVERLAY_PRICE_ITEM_V1';

  let item = $state<Item | null>(null);
  let prices = $state<Listing[]>([]);
  let ninja = $state<NinjaEstimate | null>(null);
  let scout = $state<ScoutEstimate | null>(null);
  let searched = $state(false);
  let searchId = $state<string | null>(null);
  let total = $state<number | null>(null);
  let status = $state('Hover an item in game and press the price-check hotkey (Alt+D).');
  let busy = $state(false);
  let waitMs = $state(0);
  let leagues = $state<LeagueInfo[]>([]);
  let currentLeague = $state('');
  let lastText = '';
  let waitTimer: ReturnType<typeof setInterval> | undefined;

  /** Wait for `p`, but at most `ms`: a slow price list must not hold the check up. */
  const atMost = (p: Promise<unknown>, ms: number) =>
    Promise.race([p.then(() => true, () => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);

  /**
   * Bumped for every item. Code that awaited something checks it to see
   * whether a newer item came in meanwhile. (Comparing `item !== parsed`
   * doesn't work: `item` is $state, so it holds a proxy of `parsed`, never
   * `parsed` itself. That made every check stop after its first await:
   * currency stuck on "Loading poe.ninja prices…", uniques without a
   * poe.ninja price.)
   */
  let itemSeq = 0;

  async function handleText(text: string) {
    if (!text || text === lastText) return;
    lastText = text;
    const mySeq = ++itemSeq;
    const stale = () => mySeq !== itemSeq;
    const t0 = Date.now();
    const step = (what: string) => plog(`${what} +${Date.now() - t0}ms`);
    // A rate-limit countdown from the previous item doesn't apply to this one.
    clearInterval(waitTimer);
    waitMs = 0;
    try {
      step(`item: ${text.split('\n').slice(0, 3).join(' / ').slice(0, 120)}`);
      await Promise.all([loadMods(), currentLeague ? Promise.resolve() : initLeague()]);
      step(`mods + league ready (${currentLeague})`);
      const parsed = applySearchDefaults(applyDps(parseItem(text) as Item));
      if (!parsed.TypeFilters.filters.category.value && !parsed.name?.value) {
        status = "Couldn't read that item.";
        item = null;
        ninja = null;
        scout = null;
        prices = [];
        return;
      }
      item = parsed;
      ninja = null;
      scout = null;
      // poe2scout is shown beside poe.ninja; it loads on its own and never
      // holds up the poe.ninja price or the trade search.
      void checkScout().then(() => { if (!stale()) scout = scoutEstimate(parsed); });
      // Uniques and rares always get a live trade search, so start it right
      // away instead of waiting for all of poe.ninja's price lists to download
      // first (the unique lists are big and used to hold the search up).
      const rarity = parsed.TypeFilters.filters.rarity?.value;
      if (rarity === 'Unique' || rarity === 'Rare') {
        // poe.ninja's price shows as soon as it's there, also while the
        // trade search is still running or waiting out a rate limit.
        const searching = search({ cached: true }).then(() => step(`trade done: ${status || `${prices.length} listings`}`));
        await atMost(checkOverviews(), 15000);
        if (stale()) return;
        ninja = ninjaEstimate(parsed);
        step(`poe.ninja: ${ninja ? `${ninja.price.amount} ${ninja.price.currency}` : 'no price'}`);
        await searching;
        if (stale()) return;
        if (prices.length) prices = withDivines(prices);
        return;
      }
      // Everything else only needs poe.ninja's small currency/exchange lists
      // (not the big unique lists) to know whether it is a currency-like item.
      status = 'Loading poe.ninja prices…';
      const ninjaOk = await atMost(checkExchange(), 6000);
      if (stale()) return;
      ninja = ninjaEstimate(parsed);
      step(`poe.ninja ${ninjaOk ? 'ready' : 'still loading, gave up waiting'}: ${ninja ? `${ninja.price.amount} ${ninja.price.currency}` : 'no price'}`);
      const currencyLike = rarity === 'Currency' || isExchangeItem(parsed);
      if (currencyLike && !ninja) {
        status = 'Loading poe2scout prices…';
        const scoutOk = await atMost(checkScout(), 6000);
        if (stale()) return;
        scout = scoutEstimate(parsed);
        step(`poe2scout ${scoutOk ? 'ready' : 'still loading, gave up waiting'}: ${scout ? `${scout.price.amount} ${scout.price.currency}` : 'no price'}`);
      }
      if (currencyLike && (ninja || scout)) {
        prices = [];
        searchId = null;
        total = null;
        searched = false;
        status = '';
        step('done (price site)');
        return;
      }
      step('trade search');
      await search({ cached: true });
      step(`done: ${status || `${prices.length} listings`}`);
    } catch (e) {
      step(`error: ${e}`);
      status = `Couldn't read that item: ${e}`;
    }
  }

  async function initLeague() {
    currentLeague = await loadLeague();
    // The league picker list isn't needed to search, so don't wait for it.
    fetchLeagues().then((l) => { leagues = l; }, () => { leagues = []; });
  }

  async function changeLeague(id: string) {
    await setLeague(id);
    currentLeague = id;
    if (item) await search();
  }

  function startWait(ms: number) {
    clearInterval(waitTimer);
    const deadline = Date.now() + ms;
    waitMs = ms;
    waitTimer = setInterval(() => {
      waitMs = Math.max(0, deadline - Date.now());
      if (waitMs === 0) {
        clearInterval(waitTimer);
        void search();
      }
    }, 250);
  }

  /**
   * Recent searches by query, like EE2's trade cache: pressing Alt+D on the
   * same item again (or on an identical copy) shows the listings at once
   * without spending the trade site's rate limit. The Search button always
   * searches fresh.
   */
  const CACHE_MS = 90 * 1000;
  const cache = new Map<string, { at: number; result: PriceCheckResult }>();
  /** Bumped by every search; an older search's answer is dropped. */
  let searchSeq = 0;

  function showResult(r: PriceCheckResult) {
    prices = r.prices;
    searched = true;
    searchId = r.searchId ?? null;
    total = r.total ?? null;
    status = r.prices.length ? '' : 'No listings match. Untick some mods and search again.';
  }

  async function search(opts: { cached?: boolean } = {}) {
    if (!item) return;
    // A new item (or a retry) replaces whatever search was still running,
    // instead of being ignored while the old one finishes.
    const seq = ++searchSeq;
    const current = () => seq === searchSeq;
    clearInterval(waitTimer);
    waitMs = 0;
    busy = true;
    prices = [];
    searchId = null;
    total = null;
    searched = false;
    status = 'Searching…';
    try {
      const query = JSON.stringify(createQuery($state.snapshot(item) as Item));
      const key = `${currentLeague}\n${query}`;
      const hit = cache.get(key);
      if (opts.cached && hit && Date.now() - hit.at < CACHE_MS) {
        showResult({ ...hit.result, prices: withDivines(hit.result.prices) });
        return;
      }
      const r = await priceCheck(query, {
        interactive: true,
        onFirstPage: (first) => { if (current()) showResult(first); },
      });
      if (!current()) return;
      if (r.timeout) {
        plog(`trade rate limit: retry in ${Math.round(r.timeout / 1000)}s`);
        if (prices.length) return;
        status = 'Trade site rate limit, retrying shortly…';
        startWait(r.timeout);
        return;
      }
      cache.set(key, { at: Date.now(), result: r });
      for (const [k, v] of cache) if (Date.now() - v.at >= CACHE_MS) cache.delete(k);
      showResult(r);
    } catch (e) {
      plog(`search failed: ${e}`);
      if (!current()) return;
      // Keep the first page if only the second one failed.
      if (prices.length) return;
      status = e instanceof TradeServerError
        ? `${e.message} Try again in a minute.`
        : `Search failed: ${e instanceof Error ? e.message : e}`;
    } finally {
      if (current()) busy = false;
    }
  }

  function toggleMod(m: ItemMod) {
    m.disabled = !m.disabled;
  }

  function toggleFilter(f: Toggleable<MinMax> | undefined) {
    if (f) f.disabled = !f.disabled;
  }

  const modGroups = $derived(
    item
      ? ([
          ['Total', item.pseudo ?? []],
          ['Enchant', item.enhancement],
          ['Implicit', item.implicit],
          ['Explicit', item.explicit],
          ['Skill', item.skill],
        ] as [string, ItemMod[]][]).filter(([, list]) => list.length > 0)
      : [],
  );

  const eqFilters = $derived.by(() => {
    if (!item) return [] as [string, Toggleable<MinMax>][];
    const f = item.EquipmentFilters.filters;
    const out: [string, Toggleable<MinMax> | undefined][] = [
      ['DPS', f.dps], ['Phys DPS', f.pdps], ['Ele DPS', f.edps], ['Armour', f.ar],
      ['Evasion', f.ev], ['Energy Shield', f.es], ['Spirit', f.spirit], ['Block', f.block],
      ['Item level', item.TypeFilters.filters.ilvl],
    ];
    return out.filter((e): e is [string, Toggleable<MinMax>] => !!e[1]);
  });

  const rows = $derived<GroupedListing[]>(groupListings(prices));
  const suggested = $derived(suggestedPrice(rows));
  const priceFixed = $derived(likelyPriceFixed(rows));
  const fmt = (m: { amount: number; currency: string }) => `${displayAmount(m.amount)} ${curLabel(m.currency)}`;
  const curLabel = (c: string) => (c === 'exalted' ? 'ex' : c === 'divine' ? 'div' : c);
  const listingNorm = (r: Listing) => {
    if (r.divines === undefined || r.currency === 'exalted' || r.currency === 'divine') return '';
    return `≈ ${fmt(autoCurrency(r.divines))}`;
  };

  const title = $derived(item ? [item.name?.value, item.type?.value].filter(Boolean).join(' — ') : '');

  onMount(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    let unlistenFocus: (() => void) | undefined;
    // Download poe.ninja prices as soon as the widget opens, so they are
    // usually ready before the first search comes back.
    void initLeague().then(() => Promise.all([checkOverviews(), checkScout()]));
    // The window stays loaded (hidden) between checks, so keep the price
    // lists fresh in the background instead of downloading on a check.
    const refreshTimer = setInterval(() => void Promise.all([checkOverviews(), checkScout()]), 20 * 60 * 1000);
    // Hide when focus leaves the widget (e.g. clicking back into the game).
    // Hidden, not closed, so the next Alt+D shows it again straight away.
    (async () => {
      const win = getCurrentWindow();
      const handle = await win.onFocusChanged(({ payload: focused }) => {
        if (!focused) void win.hide();
      });
      if (cancelled) handle();
      else unlistenFocus = handle;
    })();
    (async () => {
      // The main window opens this widget hidden at startup so Alt+D shows
      // it instantly; don't re-run the last item's search while it's hidden.
      if (!(await getCurrentWindow().isVisible())) return;
      const saved = await persistGet(ITEM_KEY);
      if (!cancelled && saved && !lastText) await handleText(saved);
    })();
    (async () => {
      const handle = await listen<{ text: string }>('price-item', (e) => {
        lastText = '';
        void handleText(e.payload.text);
      });
      if (cancelled) handle();
      else unlisten = handle;
    })();
    return () => {
      cancelled = true;
      unlisten?.();
      unlistenFocus?.();
      clearInterval(waitTimer);
      clearInterval(refreshTimer);
    };
  });
</script>

<div class="price">
  {#if item}
    <header class="item-head">
      <div class="item-name rarity-{(item.TypeFilters.filters.rarity?.value ?? 'normal').toLowerCase()}">
        {item.name?.value ?? item.type?.value}
      </div>
      {#if item.name?.value && item.type?.value}
        <div class="item-base">{item.type.value}</div>
      {/if}
    </header>
  {/if}

  <div class="toolbar">
    <select value={currentLeague} onchange={(e) => changeLeague((e.target as HTMLSelectElement).value)}>
      {#if currentLeague && !leagues.some((l) => l.id === currentLeague)}
        <option value={currentLeague}>{currentLeague}</option>
      {/if}
      {#each leagues as l (l.id)}
        <option value={l.id}>{l.text}</option>
      {/each}
    </select>
    {#if item}
      <button class="btn" onclick={() => search()} disabled={busy || waitMs > 0}>Search</button>
      {#if searchId}
        <button class="btn" onclick={() => openUrl(tradeUrl(searchId!))}>Trade ↗</button>
      {/if}
    {/if}
  </div>

  {#if ninja}
    <div class="estimate" title="poe.ninja average{ninja.listingCount ? ` from ${ninja.listingCount} listings` : ''}">
      <span class="est-label">poe.ninja</span>
      <span class="est-price"><span class="amount">{displayAmount(ninja.price.amount)}</span> <span class="currency cur-{ninja.price.currency}">{curLabel(ninja.price.currency)}</span></span>
      {#if ninja.change !== undefined && ninja.change !== null}
        <span class="trend" class:up={ninja.change > 2} class:down={ninja.change < -2}>
          {ninja.change > 2 ? '▲' : ninja.change < -2 ? '▼' : '±'}{Math.abs(Math.round(ninja.change))}% <span class="dim">7d</span>
        </span>
      {/if}
      {#if ninja.stack}
        <span class="dim">stack {fmt(ninja.stack)}</span>
      {/if}
      {#if ninja.variant}
        <span class="dim" title="poe.ninja has no line for this exact base">({ninja.variant})</span>
      {/if}
    </div>
  {/if}

  {#if scout}
    <div class="estimate" title="poe2scout.com price">
      <span class="est-label">poe2scout</span>
      <span class="est-price"><span class="amount">{displayAmount(scout.price.amount)}</span> <span class="currency cur-{scout.price.currency}">{curLabel(scout.price.currency)}</span></span>
      {#if scout.stack}
        <span class="dim">stack {fmt(scout.stack)}</span>
      {/if}
      {#if scout.variant}
        <span class="dim" title="poe2scout has no line for this exact base">({scout.variant})</span>
      {/if}
    </div>
  {/if}

  {#if item && !(isExchangeItem(item) && (ninja || scout)) && (eqFilters.length || modGroups.length)}
    <div class="filters">
      {#if eqFilters.length}
        <div class="chips">
          {#each eqFilters as [label, f] (label)}
            <button class="chip" class:active={!f.disabled} onclick={() => toggleFilter(f)}>
              {label} <span class="chip-val">{f.value.min ?? ''}{f.value.max !== undefined ? `–${f.value.max}` : ''}</span>
            </button>
          {/each}
        </div>
      {/if}
      {#each modGroups as [label, list] (label)}
        {#each list as m, i (i)}
          <div class="mod" class:off={m.disabled || !m.id} class:unknown={!m.id} class:pseudo={label === 'Total'}>
            <button class="tick" aria-label="Toggle mod" disabled={!m.id} onclick={() => toggleMod(m)}>
              {#if !m.disabled && m.id}✓{/if}
            </button>
            <span class="mod-text">{(m.value ?? m.min) !== undefined ? m.mod.replace("#", String(m.value ?? m.min)) : m.mod}</span>
            {#if m.min !== undefined}
              <input class="num" type="number" title="Search from this value" bind:value={m.min} />
            {/if}
            <span class="mod-kind">{label}</span>
          </div>
        {/each}
      {/each}
    </div>
  {/if}

  {#if status}
    <p class="hint">{status}{waitMs > 0 ? ` (${Math.ceil(waitMs / 1000)}s)` : ''}</p>
  {/if}

  {#if searched && rows.length}
    <div class="matched">
      Matched: <span>{total}</span>
      {#if suggested}
        · sells for about <span class="amount">{displayAmount(suggested.amount)}</span> <span class="currency cur-{suggested.currency}">{curLabel(suggested.currency)}</span>
      {/if}
    </div>
    {#if priceFixed}
      <p class="warn">Most of these are priced in odd currencies, likely price fixing. Check the trade site.</p>
    {/if}
    <table class="listings">
      <thead>
        <tr><th>Price</th><th></th><th class="right">Listed</th></tr>
      </thead>
      <tbody>
        {#each rows as r, i (i)}
          <tr>
            <td>
              <span class="status st-{r.online}" class:instant={r.instant} title={r.instant ? 'Instant buyout' : r.online}></span>
              <span class="amount">{displayAmount(r.amount)}</span> <span class="currency cur-{r.currency}">{curLabel(r.currency)}</span>
              {#if r.times > 1}<span class="times" title="Same seller listed this {r.times} times">×{r.times}</span>{/if}
            </td>
            <td class="dim">{listingNorm(r)}</td>
            <td class="right listed">{r.listed}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</div>

<style>
  /* Layout and colours follow Exiled Exchange 2's price check window:
     gray-800 body, gray-900 header, rarity-coloured item name, filter chips,
     striped listing table. */
  .price {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow-y: auto;
    background: #2d3748;
    color: #e2e8f0;
    font-size: 11px;
  }
  .item-head {
    background: #1a202c;
    padding: 6px 10px 5px;
    text-align: center;
    border-bottom: 1px solid #4a5568;
  }
  .item-name {
    font-family: 'Fontin', var(--font-ui);
    font-size: 13px;
    line-height: 1.2;
  }
  .item-base {
    color: #c8c8c8;
    font-size: 10px;
  }
  .rarity-normal { color: #c8c8c8; }
  .rarity-magic { color: #8888ff; }
  .rarity-rare { color: #ffff77; }
  .rarity-unique { color: #af6025; }
  .rarity-gem, .rarity-currency { color: #aa9e82; }

  .toolbar {
    display: flex;
    gap: 6px;
    align-items: center;
    padding: 6px 8px;
  }
  .toolbar select {
    flex: 1;
    min-width: 0;
    background: #1a202c;
    color: #cbd5e0;
    border: 1px solid transparent;
    border-radius: 4px;
    padding: 2px 4px;
    font-size: 10px;
  }
  .btn {
    background: #4a5568;
    color: #cbd5e0;
    border: none;
    border-radius: 4px;
    padding: 3px 9px;
    line-height: 1.2;
    font-size: 10px;
    cursor: pointer;
  }
  .btn:hover:not(:disabled) {
    background: #718096;
    color: #fff;
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .filters {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 0 8px 6px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-bottom: 4px;
  }
  .chip {
    background: #1a202c;
    color: #718096;
    border: 1px solid transparent;
    border-radius: 4px;
    padding: 1px 7px;
    font-size: 10px;
    cursor: pointer;
  }
  .chip.active {
    color: #e2e8f0;
    border-color: #a0aec0;
  }
  .chip-val {
    color: #ffff77;
  }
  .mod {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 4px;
    border-radius: 3px;
  }
  .mod:nth-child(odd) {
    background: #353f52;
  }
  .mod.off .mod-text {
    color: #718096;
  }
  .mod.unknown {
    opacity: 0.55;
  }
  .tick {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    display: grid;
    place-items: center;
    background: #1a202c;
    border: 1px solid #4a5568;
    border-radius: 3px;
    color: #68d391;
    font-size: 9px;
    line-height: 1;
    padding: 0;
    cursor: pointer;
  }
  .mod-text {
    flex: 1;
    color: #8888ff;
  }
  .mod-kind {
    font-size: 8px;
    color: #718096;
  }
  .num {
    width: 44px;
    background: #1a202c;
    color: #e2e8f0;
    border: 1px solid #4a5568;
    border-radius: 3px;
    font-size: 10px;
    text-align: center;
  }
  .hint {
    margin: 0;
    padding: 4px 10px;
    color: #a0aec0;
    font-size: 10px;
  }
  .matched {
    padding: 2px 10px 4px;
    color: #718096;
    font-size: 10px;
  }
  .matched span {
    color: #e2e8f0;
  }
  .listings {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
  }
  .listings th {
    position: sticky;
    top: 0;
    background: #2d3748;
    color: #718096;
    font-weight: normal;
    text-align: left;
    padding: 2px 10px;
  }
  .listings td {
    padding: 2px 10px;
  }
  .listings tbody tr:nth-child(odd) {
    background: #353f52;
  }
  .right {
    text-align: right !important;
  }
  .amount {
    color: #fff;
  }
  .currency {
    color: #a0aec0;
  }
  .estimate {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding: 2px 10px 6px;
    flex-wrap: wrap;
  }
  .est-label, .dim {
    color: #718096;
    font-size: 10px;
  }
  .est-label {
    min-width: 50px;
  }
  .estimate + .estimate {
    margin-top: -4px;
  }
  .est-price {
    font-size: 14px;
  }
  .trend {
    font-size: 10px;
    color: #a0aec0;
  }
  .trend.up { color: #68d391; }
  .trend.down { color: #fc8181; }
  .warn {
    margin: 0 10px 4px;
    padding: 4px 6px;
    border: 1px solid #4a5568;
    border-radius: 4px;
    color: #a0aec0;
    font-size: 10px;
  }
  .mod.pseudo .mod-text {
    color: #e2e8f0;
  }
  .status {
    display: inline-block;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    margin-right: 4px;
    vertical-align: middle;
    background: #e53e3e;
  }
  .status.st-online { background: #f687b3; }
  .status.st-afk { background: #ed8936; }
  .status.instant { background: #68d391; }
  .times {
    margin-left: 4px;
    color: #a0aec0;
    font-size: 10px;
  }
  .cur-divine { color: #f6e05e; }
  .cur-exalted { color: #90cdf4; }
  .cur-chaos { color: #fbd38d; }
  .listed {
    color: #718096;
    font-size: 10px;
  }
</style>
