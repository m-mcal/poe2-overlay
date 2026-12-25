<script lang="ts">
  import WidgetShell from '#lib/components/WidgetShell.svelte';
  import ActDecoderWidget from '#lib/components/ActDecoderWidget.svelte';
  import ZoneLayoutWidget from '#lib/components/ZoneLayoutWidget.svelte';
  import PriceCheckWidget from '#lib/components/PriceCheckWidget.svelte';
  import RemnantPrices from '#lib/components/RemnantPrices.svelte';
  import TrialPicks from '#lib/components/TrialPicks.svelte';
  import BattleAdvice from '#lib/components/BattleAdvice.svelte';
  import HideoutButton from '#lib/components/HideoutButton.svelte';

  // Not using SvelteKit's $app/state page store (unused elsewhere in this
  // app, which treats SvelteKit purely as a static-SPA build tool) — read the
  // query string directly, same style as the rest of the codebase.
  let widget = $state('');
  if (typeof window !== 'undefined') {
    widget = new URLSearchParams(window.location.search).get('widget') ?? '';
  }
</script>

{#if widget === 'remnant-prices'}
  <!-- Full-game-size, click-through price layer: no widget chrome. -->
  <RemnantPrices />
{:else if widget === 'trial-picks'}
  <TrialPicks />
{:else if widget === 'battle-advice'}
  <BattleAdvice />
{:else if widget === 'hideout-button'}
  <!-- Small clickable button over the game, above the life globe. -->
  <HideoutButton />
{:else}
<WidgetShell>
  <!-- Widget content is picked by `widget` id here as each one is built:
       Act-Decoder, PoB tree HUD, macro wheel, Labyrinth tracker, ... -->
  {#if widget === 'act-decoder'}
    <ActDecoderWidget />
  {:else if widget === 'zone-layout'}
    <ZoneLayoutWidget />
  {:else if widget === 'price-check'}
    <PriceCheckWidget />
  {/if}
</WidgetShell>
{/if}
