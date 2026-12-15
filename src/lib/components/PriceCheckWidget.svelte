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
      status = `Search failed: ${e}`;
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
      <button onclick={search} disabled={busy || waitMs > 0}>Search</button>
      {#if searchId}
        <button onclick={() => openUrl(tradeUrl(searchId!))}>Trade site</button>
      {/if}
    {/if}
  </div>

  {#if item}
    <div class="title">{title}</div>
  {/if}

  {#if status}
    <p class="hint">{status}{waitMs > 0 ? ` (${Math.ceil(waitMs / 1000)}s)` : ''}</p>
  {/if}

  {#if prices.length}
    <ul class="prices">
      {#each prices as p, i (i)}
        <li>
          <span class="amount">{round2(p.amount)} {p.currency}</span>
          <span class="listed">{p.listed}</span>
        </li>
      {/each}
    </ul>
    {#if source === 'trade' && total !== null}
      <p class="meta">{total} listed{total > 10 ? ', 10 cheapest shown' : ''}</p>
    {/if}
  {/if}

  {#if item && source !== 'ninja'}
    {#if eqFilters.length}
      <div class="group">
        {#each eqFilters as [label, f] (label)}
          <label class="row">
            <input type="checkbox" checked={!f.disabled} onchange={() => toggleFilter(f)} />
            <span>{label}: {f.value.min ?? ''}{f.value.max !== undefined ? `–${f.value.max}` : ''}</span>
          </label>
        {/each}
      </div>
    {/if}
    {#each modGroups as [label, list] (label)}
      <div class="group">
        <div class="group-label">{label}</div>
        {#each list as m, i (i)}
          <label class="row" class:unknown={!m.id}>
            <input type="checkbox" checked={!m.disabled && !!m.id} disabled={!m.id} onchange={() => toggleMod(m)} />
            <span>{m.mod}</span>
            {#if m.min !== undefined}
              <input class="num" type="number" bind:value={m.min} />
            {/if}
          </label>
        {/each}
      </div>
    {/each}
  {/if}
</div>

<style>
  .price {
    display: flex;
    flex-direction: column;
    gap: 4px;
    height: 100%;
    overflow-y: auto;
    padding: 4px 6px 8px;
    font-size: 12px;
    color: var(--c-primary);
  }
  .toolbar {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .toolbar select {
    flex: 1;
    min-width: 0;
    background: transparent;
    color: var(--c-primary);
    border: 1px solid color-mix(in srgb, var(--c-accent) 35%, transparent);
    border-radius: 3px;
    font-size: 11px;
  }
  .toolbar select option {
    background: #1a1a1a;
  }
  .toolbar button {
    background: none;
    border: 1px solid color-mix(in srgb, var(--c-accent) 35%, transparent);
    color: var(--c-primary);
    cursor: pointer;
    border-radius: 3px;
    padding: 1px 8px;
    font-size: 11px;
  }
  .toolbar button:hover:not(:disabled) {
    border-color: var(--c-red);
    color: var(--c-red-bright);
  }
  .toolbar button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .title {
    font-weight: 600;
    color: var(--c-accent);
  }
  .hint,
  .meta {
    margin: 0;
    color: var(--c-accent);
    font-size: 11px;
  }
  .prices {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .prices li {
    display: flex;
    justify-content: space-between;
    padding: 1px 0;
    border-bottom: 1px solid color-mix(in srgb, var(--c-accent) 12%, transparent);
  }
  .amount {
    font-weight: 600;
  }
  .listed {
    color: color-mix(in srgb, var(--c-accent) 70%, transparent);
    font-size: 11px;
  }
  .group {
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding-top: 4px;
    border-top: 1px solid color-mix(in srgb, var(--c-accent) 20%, transparent);
  }
  .group-label {
    font-size: 10px;
    text-transform: uppercase;
    color: color-mix(in srgb, var(--c-accent) 70%, transparent);
  }
  .row {
    display: flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
  }
  .row.unknown {
    opacity: 0.5;
  }
  .row span {
    flex: 1;
  }
  .num {
    width: 52px;
    background: transparent;
    color: var(--c-primary);
    border: 1px solid color-mix(in srgb, var(--c-accent) 30%, transparent);
    border-radius: 3px;
    font-size: 11px;
  }
</style>
