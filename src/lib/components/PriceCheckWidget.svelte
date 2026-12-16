<script lang="ts">
  // Hover price check (PoE2). Item parsing, trade query building and rate
  // limiting are ported from Qutm (github.com/Vyary/qutm, Apache-2.0).
  // The main window copies the hovered item (one Ctrl+C per hotkey press)
  // and hands the text over via `price-item` / POE2OVERLAY_PRICE_ITEM_V1.
  import { onMount } from 'svelte';
  import { listen } from '@tauri-apps/api/event';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { persistGet } from '#lib/persist.js';
  import { parseItem } from '#lib/price/parseItem.js';
  import { createQuery } from '#lib/price/createQuery.js';
  import { loadMods } from '#lib/price/mods.js';
  import { fetchLeagues, league, loadLeague, setLeague, type LeagueInfo } from '#lib/price/league.js';
  import { overviewPrice, priceCheck, tradeUrl } from '#lib/price/priceChecker.js';
  import { TradeServerError } from '#lib/price/tradeHttp.js';
  import type { Item, ItemMod, Prices, Toggleable, MinMax } from '#lib/price/types.js';

  const ITEM_KEY = 'POE2OVERLAY_PRICE_ITEM_V1';

  let item = $state<Item | null>(null);
  let prices = $state<Prices[]>([]);
  let source = $state<'trade' | 'ninja' | null>(null);
  let searchId = $state<string | null>(null);
  let total = $state<number | null>(null);
  let status = $state('Hover an item in game and press the price-check hotkey (Alt+D).');
  let busy = $state(false);
  let waitMs = $state(0);
  let leagues = $state<LeagueInfo[]>([]);
  let currentLeague = $state('');
  let lastText = '';
  let waitTimer: ReturnType<typeof setInterval> | undefined;

  const round2 = (n: number) => Math.round(n * 100) / 100;

  // Qutm's parser stores per-second weapon damage as per-hit averages;
  // multiply by attacks per second and add a combined DPS filter.
  function applyDps(it: Item): Item {
    const ef = it.EquipmentFilters.filters;
    if (!ef.pdps && !ef.edps) return it;
    const aps = ef.aps?.value.min ?? 0;
    if (ef.pdps) ef.pdps.value.min = round2((ef.pdps.value.min ?? 0) * aps);
    if (ef.edps) ef.edps.value.min = round2((ef.edps.value.min ?? 0) * aps);
    const dps = (ef.pdps?.value.min ?? 0) + (ef.edps?.value.min ?? 0);
    ef.dps = { value: { min: round2(dps) }, disabled: true };
    return it;
  }

  async function handleText(text: string) {
    if (!text || text === lastText) return;
    lastText = text;
    try {
      await Promise.all([loadMods(), currentLeague ? Promise.resolve() : initLeague()]);
      const parsed = applyDps(parseItem(text) as Item);
      if (!parsed.TypeFilters.filters.category.value && !parsed.name?.value) {
        status = "Couldn't read that item.";
        item = null;
        return;
      }
      item = parsed;
      await search();
    } catch (e) {
      status = `Couldn't read that item: ${e}`;
    }
  }

  async function initLeague() {
    currentLeague = await loadLeague();
    try {
      leagues = await fetchLeagues();
    } catch {
      leagues = [];
    }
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

  async function search() {
    if (!item || busy) return;
    busy = true;
    prices = [];
    searchId = null;
    total = null;
    status = 'Searching…';
    try {
      const ninja = await overviewPrice($state.snapshot(item) as Item);
      if (ninja.length) {
        prices = ninja;
        source = 'ninja';
        status = '';
        return;
      }
      const query = JSON.stringify(createQuery($state.snapshot(item) as Item));
      const r = await priceCheck(query);
      if (r.timeout) {
        status = 'Trade site rate limit, retrying shortly…';
        startWait(r.timeout);
        return;
      }
      prices = r.prices;
      source = 'trade';
      searchId = r.searchId ?? null;
      total = r.total ?? null;
      status = r.prices.length ? '' : 'No listings match. Untick some mods and search again.';
    } catch (e) {
      status = e instanceof TradeServerError
        ? `${e.message} Try again in a minute.`
        : `Search failed: ${e instanceof Error ? e.message : e}`;
    } finally {
      busy = false;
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

  const title = $derived(item ? [item.name?.value, item.type?.value].filter(Boolean).join(' — ') : '');

  onMount(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void initLeague();
    (async () => {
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
      clearInterval(waitTimer);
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
      <button class="btn" onclick={search} disabled={busy || waitMs > 0}>Search</button>
      {#if searchId}
        <button class="btn" onclick={() => openUrl(tradeUrl(searchId!))}>Trade ↗</button>
      {/if}
    {/if}
  </div>

  {#if item && source !== 'ninja' && (eqFilters.length || modGroups.length)}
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
          <div class="mod" class:off={m.disabled || !m.id} class:unknown={!m.id}>
            <button class="tick" aria-label="Toggle mod" disabled={!m.id} onclick={() => toggleMod(m)}>
              {#if !m.disabled && m.id}✓{/if}
            </button>
            <span class="mod-text">{m.min !== undefined ? m.mod.replace("#", String(m.min)) : m.mod}</span>
            {#if m.min !== undefined}
              <input class="num" type="number" bind:value={m.min} />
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

  {#if prices.length}
    {#if source === 'trade' && total !== null}
      <div class="matched">Matched: <span>{total}</span>{total > 10 ? ' · 10 cheapest' : ''}</div>
    {:else if source === 'ninja'}
      <div class="matched">poe.ninja average</div>
    {/if}
    <table class="listings">
      <thead>
        <tr><th>Price</th><th class="right">Listed</th></tr>
      </thead>
      <tbody>
        {#each prices as p, i (i)}
          <tr>
            <td><span class="amount">{round2(p.amount)}</span> <span class="currency cur-{p.currency}">{p.currency}</span></td>
            <td class="right listed">{p.listed}</td>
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
    font-size: 13px;
  }
  .item-head {
    background: #1a202c;
    padding: 6px 10px 5px;
    text-align: center;
    border-bottom: 1px solid #4a5568;
  }
  .item-name {
    font-family: 'Fontin', var(--font-ui);
    font-size: 15px;
    line-height: 1.2;
  }
  .item-base {
    color: #c8c8c8;
    font-size: 12px;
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
    font-size: 12px;
  }
  .btn {
    background: #4a5568;
    color: #cbd5e0;
    border: none;
    border-radius: 4px;
    padding: 3px 9px;
    line-height: 1.2;
    font-size: 12px;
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
    font-size: 12px;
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
    font-size: 11px;
    line-height: 1;
    padding: 0;
    cursor: pointer;
  }
  .mod-text {
    flex: 1;
    color: #8888ff;
  }
  .mod-kind {
    font-size: 10px;
    color: #718096;
  }
  .num {
    width: 44px;
    background: #1a202c;
    color: #e2e8f0;
    border: 1px solid #4a5568;
    border-radius: 3px;
    font-size: 12px;
    text-align: center;
  }
  .hint {
    margin: 0;
    padding: 4px 10px;
    color: #a0aec0;
    font-size: 12px;
  }
  .matched {
    padding: 2px 10px 4px;
    color: #718096;
    font-size: 12px;
  }
  .matched span {
    color: #e2e8f0;
  }
  .listings {
    width: 100%;
    border-collapse: collapse;
    font-size: 13px;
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
  .cur-divine { color: #f6e05e; }
  .cur-exalted { color: #90cdf4; }
  .cur-chaos { color: #fbd38d; }
  .listed {
    color: #718096;
    font-size: 12px;
  }
</style>
