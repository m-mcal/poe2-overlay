<script lang="ts">
  // In-app build guides. Each guide lives in this repo under guides/builds/
  // (listed in guides/builds/index.json) and is fetched from GitHub on open,
  // so a guide edit or a new guide is just a push to main, no new app version
  // needed. Copies are bundled as the offline fallback and the last good fetch
  // of each guide is cached. The picker remembers which guide you chose.
  import { onMount } from 'svelte';
  import { marked } from 'marked';
  import DOMPurify from 'dompurify';
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { persistGet, persistSet } from '#lib/persist.js';
  import {
    BUNDLED_INDEX,
    DEFAULT_GUIDE_ID,
    SELECTED_GUIDE_KEY,
    bundledGuide,
    cacheKey,
    cacheTsKey,
    cachedIndex,
    fetchGuide,
    fetchIndex,
    scrollKey,
    type GuideInfo,
  } from '#lib/buildGuides.js';

  let guides = $state<GuideInfo[]>(BUNDLED_INDEX);
  let selectedId = $state<string>(DEFAULT_GUIDE_ID);
  let source = $state<string>(bundledGuide(BUNDLED_INDEX[0]?.file ?? '') ?? '');
  let fetchedAt = $state<number | null>(null);
  let status = $state<'idle' | 'loading' | 'error'>('idle');
  let body: HTMLDivElement | undefined = $state();
  let jumpSel: HTMLSelectElement | undefined = $state();
  let loadSeq = 0;

  const current = $derived(guides.find((g) => g.id === selectedId) ?? guides[0]);

  const html = $derived(DOMPurify.sanitize(marked.parse(source, { async: false, gfm: true }) as string));

  const sections = $derived(
    Array.from(source.matchAll(/^## (.+)$/gm)).map((mm, i) => ({ i, title: mm[1].replace(/\\(.)/g, '$1') })),
  );

  async function refresh() {
    const g = current;
    if (!g) return;
    const seq = loadSeq;
    status = 'loading';
    try {
      const text = await fetchGuide(g);
      if (seq !== loadSeq) return;
      source = text;
      fetchedAt = Date.now();
      status = 'idle';
    } catch {
      if (seq === loadSeq) status = 'error';
    }
  }

  // Show a guide from cache (or the bundled copy) straight away, restore where
  // you were in it, then fetch the latest.
  async function load(id: string) {
    const seq = ++loadSeq;
    const g = guides.find((x) => x.id === id) ?? guides[0];
    if (!g) return;
    selectedId = g.id;
    const [cached, ts, scroll] = await Promise.all([
      persistGet(cacheKey(g.id)),
      persistGet(cacheTsKey(g.id)),
      persistGet(scrollKey(g.id)),
    ]);
    if (seq !== loadSeq) return;
    if (cached && cached.startsWith('#')) {
      source = cached;
      fetchedAt = ts ? Number(ts) : null;
    } else {
      source = bundledGuide(g.file) ?? `# ${g.title}\n\nLoading…`;
      fetchedAt = null;
    }
    if (jumpSel) jumpSel.selectedIndex = 0;
    requestAnimationFrame(() => {
      if (body) body.scrollTop = scroll ? Number(scroll) : 0;
    });
    await refresh();
  }

  async function pick(id: string) {
    if (id === selectedId) return;
    await persistSet(SELECTED_GUIDE_KEY, id);
    await load(id);
  }

  function jump(i: number) {
    const h = body?.querySelectorAll('h2')[i];
    h?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // Tree maps and other guide pictures open full size on click.
  let zoomSrc = $state<string | null>(null);
  let zoomAlt = $state('');

  // Open guide links in the system browser instead of inside the overlay.
  function onClick(e: MouseEvent) {
    const img = (e.target as HTMLElement).closest('img');
    if (img) {
      zoomSrc = img.src;
      zoomAlt = img.alt;
      return;
    }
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
      guides = await cachedIndex();
      const saved = (await persistGet(SELECTED_GUIDE_KEY)) || DEFAULT_GUIDE_ID;
      const loading = load(saved);
      // Pick up guides added since the last open.
      const fresh = await fetchIndex();
      if (fresh) guides = fresh;
      await loading;
    })();
  });

  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  function onScroll() {
    clearTimeout(scrollTimer);
    const id = selectedId;
    scrollTimer = setTimeout(() => {
      if (body) void persistSet(scrollKey(id), String(Math.round(body.scrollTop)));
    }, 400);
  }
</script>

<div class="build-guide">
  <div class="bg-toolbar">
    <select
      class="bg-guide"
      title="Choose a guide"
      value={selectedId}
      onchange={(e) => void pick((e.target as HTMLSelectElement).value)}
    >
      {#each guides as g (g.id)}
        <option value={g.id}>{g.title}</option>
      {/each}
    </select>
    <select bind:this={jumpSel} onchange={(e) => jump(Number((e.target as HTMLSelectElement).value))}>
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
  {#if zoomSrc}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="bg-zoom" onclick={() => (zoomSrc = null)} title="Click to close">
      <img src={zoomSrc} alt={zoomAlt} />
    </div>
  {/if}
</div>
<svelte:window onkeydown={(e) => e.key === 'Escape' && (zoomSrc = null)} />

<style>
  .build-guide {
    position: relative;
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
    font-size: 10px;
  }
  .bg-toolbar select.bg-guide {
    flex: 0 1 auto;
    max-width: 220px;
    font-weight: 600;
    border-color: color-mix(in srgb, var(--c-accent) 55%, transparent);
  }
  .bg-status {
    margin-left: auto;
    font-size: 9px;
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
    font-size: 12px;
    line-height: 1.5;
  }
  .bg-body :global(h1) {
    font-size: 16px;
    color: var(--c-red-bright);
    margin: 10px 0 4px;
  }
  .bg-body :global(h2) {
    font-size: 13px;
    color: var(--c-red-bright);
    margin: 18px 0 6px;
    padding-bottom: 3px;
    border-bottom: 1px solid color-mix(in srgb, var(--c-accent) 25%, transparent);
  }
  .bg-body :global(h3) {
    font-size: 12px;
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
    font-size: 9px;
    background: var(--c-bg);
    padding: 1px 4px;
    border-radius: 3px;
    word-break: break-all;
  }
  .bg-body :global(table) {
    width: 100%;
    border-collapse: collapse;
    margin: 6px 0 12px;
    font-size: 10px;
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
  .bg-body :global(img) {
    display: block;
    max-width: 100%;
    height: auto;
    margin: 6px 0 10px;
    border-radius: 6px;
    border: 1px solid var(--c-muted);
    cursor: zoom-in;
  }
  .bg-zoom {
    position: absolute;
    inset: 0;
    z-index: 20;
    overflow: auto;
    background: rgba(0, 0, 0, 0.85);
    cursor: zoom-out;
  }
  .bg-zoom img {
    display: block;
    margin: 0 auto;
    max-width: none;
  }
</style>
