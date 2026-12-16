<script lang="ts">
  // PoE2 zone layout hints: where the exit, boss, waypoint and points of
  // interest usually are for each campaign zone variant.
  // Layout data and icons come from Qutm (github.com/Vyary/qutm, Apache-2.0),
  // see LICENSES/qutm-Apache-2.0.txt.
  import { onMount } from 'svelte';
  import { listen } from '@tauri-apps/api/event';
  import { persistGet, persistSet } from '#lib/persist.js';
  import layoutsJson from '#lib/data/zoneLayouts.poe2.json';
  import ZoneNotes from './ZoneNotes.svelte';

  interface LayoutIcon {
    id: string;
    label?: string;
    x: number;
    y: number;
  }
  interface LayoutLine {
    fromIconId: number;
    toIconId: number;
  }
  interface ZoneLayout {
    name: string;
    image?: string;
    icons: LayoutIcon[];
    lines: LayoutLine[];
  }

  const LAYOUTS = layoutsJson as Record<string, ZoneLayout[]>;
  // Written by the main window's log poll on every PoE2 zone change.
  const CURRENT_ZONE_KEY = 'POE2OVERLAY_ZONE_V1';
  // Remembers which variant you last picked per zone.
  const VARIANT_KEY = 'POE2OVERLAY_ZONE_LAYOUT_VARIANT_V1';

  let areaId = $state<string | null>(null);
  let variantByZone = $state<Record<string, number>>({});

  const variants = $derived(areaId ? (LAYOUTS[areaId] ?? []) : []);
  const index = $derived(
    areaId ? Math.min(variantByZone[areaId] ?? 0, Math.max(variants.length - 1, 0)) : 0,
  );
  const layout = $derived(variants[index] ?? null);

  const pct = (n: number) => `${n * 100}%`;
  const iconUrl = (id: string) => `/zone-layout/icons/${encodeURIComponent(id)}.webp`;

  onMount(() => {
    let cancelled = false;
    let liveZoneReceived = false;
    let unlisten: (() => void) | undefined;

    (async () => {
      const raw = await persistGet(VARIANT_KEY);
      if (cancelled || !raw) return;
      try {
        variantByZone = { ...JSON.parse(raw), ...variantByZone };
      } catch {
        /* corrupt state, start fresh */
      }
    })();

    (async () => {
      const current = await persistGet(CURRENT_ZONE_KEY);
      if (cancelled || liveZoneReceived || !current) return;
      areaId = current;
    })();

    (async () => {
      const handle = await listen<{ areaId: string }>('poe2-zone', (event) => {
        const id = event.payload.areaId;
        // Keep the last campaign layout up while in a hideout.
        if (id.toLowerCase().includes('hideout')) return;
        liveZoneReceived = true;
        areaId = id;
      });
      if (cancelled) handle();
      else unlisten = handle;
    })();

    return () => {
      cancelled = true;
      unlisten?.();
    };
  });

  function step(delta: number) {
    if (!areaId || variants.length < 2) return;
    const next = (index + delta + variants.length) % variants.length;
    variantByZone = { ...variantByZone, [areaId]: next };
    void persistSet(VARIANT_KEY, JSON.stringify(variantByZone));
  }
</script>

<div class="zone-layout">
  {#if !areaId}
    <p class="hint">Waiting for zone… (set your Client.txt in Settings)</p>
  {:else if !layout}
    <p class="hint">No layout for this zone ({areaId}).</p>
  {:else}
    {#if variants.length > 1}
      <div class="toolbar">
        <button onclick={() => step(-1)} title="Previous layout">‹</button>
        <span class="variant-label">{index + 1} / {variants.length}</span>
        <button onclick={() => step(1)} title="Next layout">›</button>
        <span class="zone-id">{areaId}</span>
      </div>
    {/if}
    <div class="map-wrap">
      <div class="map">
        <svg class="lines" aria-hidden="true">
          {#each layout.lines as line, i (i)}
            {@const from = layout.icons[line.fromIconId]}
            {@const to = layout.icons[line.toIconId]}
            {#if from && to}
              <line
                x1={pct(from.x)}
                y1={pct(from.y)}
                x2={pct(to.x)}
                y2={pct(to.y)}
                stroke="rgba(255,235,180,0.8)"
                stroke-width="2"
                stroke-linecap="round"
              />
            {/if}
          {/each}
        </svg>
        {#each layout.icons as icon, i (i)}
          <div class="icon" style={`left: ${pct(icon.x)}; top: ${pct(icon.y)};`}>
            <img src={iconUrl(icon.id)} alt={icon.label ?? icon.id} title={icon.label || icon.id} draggable="false" />
            {#if icon.label}
              <span class="label">{icon.label}</span>
            {/if}
          </div>
        {/each}
      </div>
    </div>
  {/if}
  <ZoneNotes />
</div>

<style>
  .zone-layout {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .zone-layout > :global(.zone-notes) {
    flex: 0 1 auto;
    max-height: 55%;
  }

  .zone-layout > :global(.zone-notes:first-child),
  .zone-layout > .hint + :global(.zone-notes) {
    max-height: none;
    flex: 1;
  }

  .hint {
    padding: 12px;
    color: var(--c-accent);
    font-size: 12px;
  }

  .toolbar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px;
    border-bottom: 1px solid color-mix(in srgb, var(--c-accent) 20%, transparent);
  }

  .toolbar button {
    background: none;
    border: 1px solid color-mix(in srgb, var(--c-accent) 35%, transparent);
    color: var(--c-primary);
    cursor: pointer;
    border-radius: 3px;
    padding: 1px 7px;
    font-size: 13px;
    line-height: 1.4;
  }

  .toolbar button:hover {
    border-color: var(--c-red);
    color: var(--c-red-bright);
  }

  .variant-label {
    font-size: 11px;
    color: var(--c-accent);
    min-width: 36px;
    text-align: center;
  }

  .zone-id {
    margin-left: auto;
    font-size: 10px;
    color: color-mix(in srgb, var(--c-accent) 60%, transparent);
  }

  .map-wrap {
    flex: 1;
    background: rgba(8, 8, 10, 0.55);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 6px;
    min-height: 0;
  }

  .map {
    position: relative;
    width: min(100%, 100vh - 40px);
    aspect-ratio: 1 / 1;
    max-width: 100%;
    max-height: 100%;
  }

  .lines {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }

  .icon {
    position: absolute;
    transform: translate(-50%, -50%);
  }

  .icon img {
    display: block;
    width: 20px;
    height: 20px;
    filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.8));
    user-select: none;
  }

  .label {
    position: absolute;
    left: 50%;
    top: 100%;
    transform: translateX(-50%);
    white-space: nowrap;
    font-size: 11px;
    font-weight: 500;
    color: #fff;
    padding: 0 3px;
    border-radius: 2px;
    background: rgba(8, 8, 10, 0.7);
    text-shadow: 0 1px 2px #000;
    user-select: none;
  }
</style>
