<script lang="ts">
  import TitleBar from '#lib/components/TitleBar.svelte';
  import type { ErrorProps } from './$types.js';

  // Shown in place of the whole page when any part of it fails to draw. It
  // keeps the title bar, so the window can still be moved, reloaded and closed.
  let { error }: ErrorProps = $props();

  const widget = new URLSearchParams(window.location.search).get('widget');
</script>

{#if widget && widget !== 'price-check'}
  <!-- See-through layers over the game: draw nothing rather than cover it. -->
  <div class="app-shell"></div>
{:else}
  <div class="app-shell crash">
    {#if !widget}<TitleBar />{/if}
    <main>
      <h1>This screen ran into a problem</h1>
      <p>Your saved data is safe. Reload to carry on.</p>
      <button type="button" onclick={() => window.location.reload()}>Reload</button>
      <p class="detail">{error.message}</p>
    </main>
  </div>
{/if}

<style>
  .crash {
    display: flex;
    flex-direction: column;
    height: 100vh;
    background: var(--c-bg);
    color: var(--c-primary);
    font-family: var(--font-ui);
  }
  main {
    padding: var(--sp-5);
  }
  h1 {
    margin: 0 0 var(--sp-2);
    font-size: 16px;
  }
  p {
    margin: 0 0 var(--sp-4);
    font-size: 13px;
  }
  button {
    margin-bottom: var(--sp-5);
    padding: 6px 14px;
    border: 1px solid var(--c-accent);
    border-radius: var(--radius);
    background: var(--c-mid);
    color: inherit;
    font: inherit;
    cursor: pointer;
  }
  .detail {
    color: var(--c-accent);
    overflow-wrap: anywhere;
    user-select: text;
  }
</style>
