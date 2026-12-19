// Build guides shown in the Guide tab. Each guide is a markdown file in
// guides/builds/, listed in guides/builds/index.json. Both the list and the
// guides are fetched from GitHub, so adding a guide is a push to main with no
// new app version. The copies in this repo are bundled as the offline fallback.
import { persistGet, persistSet } from '#lib/persist.js';
import bundledIndex from '../../guides/builds/index.json';

export interface GuideInfo {
  id: string;
  title: string;
  file: string;
}

const RAW_BASE = 'https://raw.githubusercontent.com/m-mcal/poe2-overlay/main/guides/builds/';
const INDEX_CACHE_KEY = 'POE2OVERLAY_GUIDE_INDEX_V1';
export const SELECTED_GUIDE_KEY = 'POE2OVERLAY_GUIDE_SELECTED_V1';
export const DEFAULT_GUIDE_ID = 'plant-oracle';

const bundledFiles = import.meta.glob('../../guides/builds/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export function bundledGuide(file: string): string | null {
  return bundledFiles[`../../guides/builds/${file}`] ?? null;
}

function validIndex(v: unknown): v is GuideInfo[] {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.every((g) => g && typeof g.id === 'string' && typeof g.title === 'string' && typeof g.file === 'string')
  );
}

// Plant Oracle keeps its original cache keys so existing caches and scroll
// positions carry over.
function keyPart(id: string): string {
  return id.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}
export function cacheKey(id: string): string {
  return `POE2OVERLAY_GUIDE_${keyPart(id)}_V1`;
}
export function cacheTsKey(id: string): string {
  return `POE2OVERLAY_GUIDE_${keyPart(id)}_TS_V1`;
}
export function scrollKey(id: string): string {
  return `POE2OVERLAY_GUIDE_${keyPart(id)}_SCROLL_V1`;
}

export const BUNDLED_INDEX: GuideInfo[] = bundledIndex as GuideInfo[];

export async function cachedIndex(): Promise<GuideInfo[]> {
  try {
    const raw = await persistGet(INDEX_CACHE_KEY);
    const v = raw ? JSON.parse(raw) : null;
    if (validIndex(v)) return v;
  } catch {
    /* ignore corrupt cache */
  }
  return BUNDLED_INDEX;
}

export async function fetchIndex(): Promise<GuideInfo[] | null> {
  try {
    const res = await fetch(`${RAW_BASE}index.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const v = await res.json();
    if (!validIndex(v)) return null;
    await persistSet(INDEX_CACHE_KEY, JSON.stringify(v));
    return v;
  } catch {
    return null;
  }
}

export async function fetchGuide(g: GuideInfo): Promise<string> {
  const res = await fetch(`${RAW_BASE}${encodeURIComponent(g.file)}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (!text.startsWith('#')) throw new Error('unexpected content');
  await persistSet(cacheKey(g.id), text);
  await persistSet(cacheTsKey(g.id), String(Date.now()));
  return text;
}

export async function selectedGuideId(): Promise<string> {
  return (await persistGet(SELECTED_GUIDE_KEY)) || DEFAULT_GUIDE_ID;
}

// The selected guide's markdown from cache or bundle, for other windows
// (zone notes) that don't fetch themselves.
export async function selectedGuideText(): Promise<string | null> {
  const id = await selectedGuideId();
  const cached = await persistGet(cacheKey(id));
  if (cached && cached.startsWith('#')) return cached;
  const info = (await cachedIndex()).find((g) => g.id === id);
  return info ? bundledGuide(info.file) : null;
}
