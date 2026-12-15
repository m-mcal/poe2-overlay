<script lang="ts">
  // In-app build guide (Plant Oracle). The guide lives in this repo at
  // guides/builds/plant-oracle.md and is fetched from GitHub on open, so a
  // guide edit is just a push to main, no new app version needed. A copy is
  // bundled as the offline fallback and the last good fetch is cached.
  import { onMount } from 'svelte';
  import { marked } from 'marked';
  import DOMPurify from 'dompurify';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { persistGet, persistSet } from '#lib/persist.js';
  import bundled from '../../../guides/builds/plant-oracle.md?raw';

  const REMOTE_URL = 'https://raw.githubusercontent.com/m-mcal/poe2-overlay/main/guides/builds/plant-oracle.md';
  const CACHE_KEY = 'POE2OVERLAY_GUIDE_PLANT_ORACLE_V1';
  const CACHE_TS_KEY = 'POE2OVERLAY_GUIDE_PLANT_ORACLE_TS_V1';
  const SCROLL_KEY = 'POE2OVERLAY_GUIDE_PLANT_ORACLE_SCROLL_V1';

  let source = $state<string>(bundled);
  let fetchedAt = $state<number | null>(null);
  let status = $state<'idle' | 'loading' | 'error'>('idle');
  let body: HTMLDivElement | undefined = $state();

  const html = $derived(DOMPurify.sanitize(marked.parse(source, { async: false, gfm: true }) as string));

  const sections = $derived(
    Array.from(source.matchAll(/^## (.+)$/gm)).map((mm, i) => ({ i, title: mm[1].replace(/\\(.)/g, '$1') })),
  );

  async function refresh() {
    status = 'loading';
    try {
      const res = await fetch(`${REMOTE_URL}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (!text.startsWith('#')) throw new Error('unexpected content');
      source = text;
      fetchedAt = Date.now();
      status = 'idle';
      await persistSet(CACHE_KEY, text);
      await persistSet(CACHE_TS_KEY, String(fetchedAt));
    } catch {
      status = 'error';
    }
  }

  function jump(i: number) {
    const h = body?.querySelectorAll('h2')[i];
    h?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // Open guide links in the system browser instead of inside the overlay.
  function onClick(e: MouseEvent) {
    const a = (e.target as HTMLElement).closest('a');
    if (a?.href?.startsWith('http')) {
      e.preventDefault();
      void openUrl(a.href);
    }
  }

  function ago(ts: number): string {
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
  }

  onMount(() => {
    (async () => {
      const [cached, ts] = await Promise.all([persistGet(CACHE_KEY), persistGet(CACHE_TS_KEY)]);
      if (cached) {
        source = cached;
        fetchedAt = ts ? Number(ts) : null;
      }
      const scroll = await persistGet(SCROLL_KEY);
      requestAnimationFrame(() => {
        if (body && scroll) body.scrollTop = Number(scroll);
      });
      await refresh();
    })();
  });

  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  function onScroll() {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      if (body) void persistSet(SCROLL_KEY, String(Math.round(body.scrollTop)));
    }, 400);
  }
</script>

<div class="build-guide">
  <div class="bg-toolbar">
    <select onchange={(e) => jump(Number((e.target as HTMLSelectElement).value))}>
      <option value="" disabled selected>Jump to section…</option>
      {#each sections as s (s.i)}
        <option value={s.i}>{s.title}</option>
      {/each}
    </select>
    <span class="bg-status">
      {#if status === 'loading'}Updating…{:else if status === 'error'}Offline copy{:else if fetchedAt}Updated {ago(fetchedAt)}{/if}
    </span>
    <button class="bg-btn" onclick={refresh} disabled={status === 'loading'} title="Fetch the latest guide">↻</button>
  </div>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="bg-body" bind:this={body} onscroll={onScroll} onclick={onClick}>
    {@html html}
  </div>
</div>

<style>
  .build-guide {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .bg-toolbar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 0 6px;
    flex-shrink: 0;
  }
  .bg-toolbar select {
    flex: 1;
    min-width: 0;
    max-width: 320px;
    background: var(--c-bg);
    color: var(--c-primary);
    border: 1px solid color-mix(in srgb, var(--c-accent) 25%, transparent);
    border-radius: 4px;
    padding: 3px 6px;
    font-size: 12px;
  }
  .bg-status {
    margin-left: auto;
    font-size: 11px;
    color: var(--c-accent);
  }
  .bg-btn {
    background: var(--c-muted);
    color: var(--c-primary);
    border: none;
    border-radius: 4px;
    width: 26px;
    height: 24px;
    cursor: pointer;
  }
  .bg-btn:disabled {
    opacity: 0.5;
  }
  .bg-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 4px 12px 24px;
    background: var(--c-mid);
    border-radius: 4px;
    color: var(--c-primary);
    font-family: 'Fontin', var(--font-ui);
    font-size: 14px;
    line-height: 1.5;
  }
  .bg-body :global(h1) {
    font-size: 18px;
    color: var(--c-red-bright);
    margin: 10px 0 4px;
  }
  .bg-body :global(h2) {
    font-size: 15px;
    color: var(--c-red-bright);
    margin: 18px 0 6px;
    padding-bottom: 3px;
    border-bottom: 1px solid color-mix(in srgb, var(--c-accent) 25%, transparent);
  }
  .bg-body :global(h3) {
    font-size: 14px;
    margin: 12px 0 4px;
  }
  .bg-body :global(p) {
    margin: 4px 0 8px;
  }
  .bg-body :global(ul),
  .bg-body :global(ol) {
    margin: 4px 0 8px;
    padding-left: 20px;
  }
  .bg-body :global(strong) {
    color: #fff;
  }
  .bg-body :global(a) {
    color: #90cdf4;
  }
  .bg-body :global(code) {
    font-family: 'Fira Mono', ui-monospace, monospace;
    font-size: 11px;
    background: var(--c-bg);
    padding: 1px 4px;
    border-radius: 3px;
    word-break: break-all;
  }
  .bg-body :global(table) {
    width: 100%;
    border-collapse: collapse;
    margin: 6px 0 12px;
    font-size: 12px;
  }
  .bg-body :global(th) {
    text-align: left;
    color: var(--c-accent);
    font-weight: normal;
    padding: 3px 6px;
    border-bottom: 1px solid var(--c-muted);
  }
  .bg-body :global(td) {
    padding: 3px 6px;
    vertical-align: top;
  }
  .bg-body :global(tbody tr:nth-child(odd)) {
    background: color-mix(in srgb, var(--c-bg) 35%, var(--c-mid));
  }
</style>
