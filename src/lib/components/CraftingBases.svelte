<script lang="ts">
  // White bases worth picking up, matching the loot filter: Mark's own crafting
  // bases first, then other bases selling for more than 2 chaos. Names are drawn
  // in the filter's own label colours so they look like the drops in game.
  import { onMount } from 'svelte';
  import { BUNDLED_BASES, cachedBases, fetchBases, type CraftBase, type LabelStyle } from '#lib/craftingBases.js';

  let data = $state(BUNDLED_BASES);
  let now = $state(Date.now());
  let busy = $state(false);
  let failed = $state(false);
  // What the last press of the button found. Prices change once a day, so the
  // usual answer is "nothing newer", which has to be said or it looks broken.
  let result = $state<{ text: string; bad: boolean } | null>(null);
  const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  // The daily price run starts 18:23 in Singapore and is done by about 19:00 (11:00 UTC).
  const dailyAt = clock(Date.UTC(2026, 0, 1, 11));

  async function refresh(pressed = false) {
    if (busy) return;
    busy = true;
    if (pressed) result = null;
    // A press shows "Checking…" long enough to be seen; the download itself is near instant.
    const [v] = await Promise.all([fetchBases(), pressed ? new Promise((r) => setTimeout(r, 500)) : null]);
    const isNew = !!v && v.updated !== data.updated;
    failed = !v;
    if (v) data = v;
    busy = false;
    now = Date.now();
    if (pressed) {
      result = !v
        ? { text: `Couldn't check at ${clock(now)}. Is the internet working?`, bad: true }
        : isNew
          ? { text: `Checked at ${clock(now)}: new prices loaded.`, bad: false }
          : { text: `Checked at ${clock(now)}: these are the newest prices. New ones come in once a day, around ${dailyAt}.`, bad: false };
    } else if (isNew || failed) {
      result = null;
    }
  }

  onMount(() => {
    void cachedBases().then(async (v) => {
      data = v;
      await refresh();
    });
    const t = setInterval(() => void refresh(), 30 * 60_000);
    return () => clearInterval(t);
  });

  const hasTime = $derived(data.updated.includes('T'));
  const updated = $derived(
    new Date(data.updated).toLocaleString(undefined, {
      weekday: 'short', day: 'numeric', month: 'short', ...(hasTime ? { hour: 'numeric', minute: '2-digit' } : {}),
    }),
  );
  // Prices come once a day; past two days a run was missed.
  const old = $derived(now - Date.parse(data.updated) > 48 * 3600_000);

  const num = (v: number) => (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10).toLocaleString();
  const chaos = (b: CraftBase) => (b.ex === null ? null : b.ex / data.chaosEx);
  const sellsToo = (b: CraftBase) => (chaos(b) ?? 0) > data.minChaos;
  const css = (s: LabelStyle | null) =>
    s ? `color:rgb(${s.text.join()});border-color:rgb(${s.border.join()});background:rgb(${s.bg.join()})` : '';
</script>

{#snippet list(items: CraftBase[], style: LabelStyle | null, own: boolean)}
  <ul>
    {#each items as b, i (i)}
      <li>
        <span class="label" style={css(style)}>{b.name}</span>
        <span class="lvl" title={b.budgetIlvl ? `Best from item level ${b.ilvl}. The filter also shows it from ${b.budgetIlvl}, with a smaller label.` : `Shows from item level ${b.ilvl}`}>
          ilvl {b.ilvl}+{#if b.budgetIlvl}<small>{` (or ${b.budgetIlvl}+)`}</small>{/if}
        </span>
        {#if b.ex === null}
          <span class="price none">too few listed</span>
        {:else}
          <span class="price" class:good={own && sellsToo(b)} title={own && sellsToo(b) ? `Sells for over ${data.minChaos} chaos` : undefined}>
            {#if chaos(b)! >= 0.95}<b>{num(chaos(b)!)} chaos</b> <small>{num(b.ex)} ex</small>{:else}<b>{num(b.ex)} ex</b>{/if}
          </span>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

<div class="bases">
  <div class="head">
    <span class:old>Prices from {updated}{#if old} (out of date){/if}</span>
    {#if failed && !result}<span class="old">Couldn't check for newer prices</span>{/if}
    <button type="button" onclick={() => void refresh(true)} disabled={busy}>{busy ? 'Checking…' : 'Check for new prices'}</button>
  </div>
  <div class="result" class:old={result?.bad} role="status">{result?.text ?? ''}</div>

  <section>
    <h3>Your crafting bases <small>{data.own.length}</small></h3>
    {@render list(data.own, data.styles.own, true)}
  </section>

  <section>
    <h3>Other bases selling for over {data.minChaos} chaos <small>{data.sells.length}</small></h3>
    {#if data.sells.length}
      {@render list(data.sells, data.styles.sells, false)}
    {:else}
      <p>None today.</p>
    {/if}
  </section>

  <p>
    White, uncorrupted bases, the same ones your loot filter shows. Price is the middle of the ten cheapest on trade at
    that item level, updated once a day. A green price is one of your own bases that also sells for over {data.minChaos} chaos.
  </p>
</div>

<style>
  .bases {
    padding: 6px 12px 16px;
    font-size: 12px;
    color: var(--c-primary);
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
    font-size: 11px;
    color: var(--c-accent);
  }
  .head button {
    margin-left: auto;
    background: none;
    border: 1px solid var(--c-muted);
    border-radius: 3px;
    color: inherit;
    font: inherit;
    padding: 2px 8px;
    cursor: pointer;
  }
  .result {
    font-size: 11px;
    color: var(--c-accent);
    margin-top: 4px;
  }
  .result.old,
  .old {
    color: var(--c-warning);
  }
  section {
    margin-top: 10px;
  }
  h3 {
    font-size: 12px;
    margin: 0 0 4px;
  }
  small {
    color: var(--c-accent);
    font-weight: 400;
    font-size: 11px;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto 118px;
    align-items: center;
    gap: 10px;
    padding: 3px 0;
    border-bottom: 1px solid color-mix(in srgb, var(--c-muted) 50%, transparent);
  }
  .label {
    justify-self: start;
    border: 1px solid;
    padding: 1px 8px;
    font-weight: 600;
  }
  .lvl {
    color: var(--c-accent);
    font-size: 11px;
    white-space: nowrap;
  }
  .price {
    text-align: right;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .price.good b {
    color: var(--c-success);
  }
  .price.none {
    color: var(--c-accent);
    font-size: 11px;
  }
  p {
    color: var(--c-accent);
    font-size: 11px;
    margin: 10px 0 0;
  }
</style>
