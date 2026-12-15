// Ported from Qutm (github.com/Vyary/qutm, Apache-2.0). See LICENSES/qutm-Apache-2.0.txt.
// poe.ninja prices for currency-like items and uniques.
import { getJson } from './http.js';
import { error } from './log.js';
import { league } from './league.js';

interface ItemInfo { id: string; name: string; image: string; category: string }
interface CurrencyResponse {
  core: { rates: Record<string, number> };
  lines: { id: string; primaryValue: number; maxVolumeCurrency: string }[];
  items: ItemInfo[];
}
interface UniqueResponse {
  core: { rates: Record<string, number> };
  lines: { itemId: string; name: string; baseType: string; icon: string; category: string; primaryValue: number }[];
}

export interface OverviewPrice {
  id: string;
  name: string;
  base: string;
  image: string;
  category: string;
  maxVolumeCurrency: string;
  prices: { exalted: number; chaos: number; divine: number };
}

const EXCHANGE_CATEGORIES = [
  'Currency', 'Fragments', 'Abyss', 'UncutGems', 'LineageSupportGems', 'Essences', 'SoulCores',
  'Idols', 'Runes', 'Ritual', 'Expedition', 'Delirium', 'Breach', 'Verisium',
];
const UNIQUE_CATEGORIES = [
  'UniqueWeapons', 'UniqueArmours', 'UniqueAccessories', 'UniqueFlasks', 'UniqueCharms',
  'UniqueJewels', 'UniqueSanctumRelics',
];
const STALE_MS = 2 * 60 * 60 * 1000;

/** Keyed by item name (currency) or by unique name. */
export const overviews: Record<string, OverviewPrice> = {};
let fetchedAt = 0;
let fetchedLeague = '';
let inflight: Promise<void> | null = null;

async function safe<T>(p: Promise<T>): Promise<T | null> {
  try { return await p; } catch (e) { error(String(e)); return null; }
}

async function refresh(lg: string) {
  const base = 'https://poe.ninja/poe2/api/economy';
  const q = encodeURIComponent(lg);
  const [exchanges, uniques] = await Promise.all([
    Promise.all(EXCHANGE_CATEGORIES.map((c) =>
      safe(getJson<CurrencyResponse>(`${base}/exchange/current/overview?league=${q}&type=${c}`)))),
    Promise.all(UNIQUE_CATEGORIES.map((c) =>
      safe(getJson<UniqueResponse>(`${base}/stash/current/item/overview?league=${q}&type=${c}`)))),
  ]);

  const next: Record<string, OverviewPrice> = {};
  for (const data of exchanges) {
    if (!data?.lines?.length) continue;
    const ex = data.core.rates['exalted'] ?? 0;
    const ch = data.core.rates['chaos'] ?? 0;
    const byId = new Map(data.lines.map((l) => [l.id, l]));
    for (const it of data.items) {
      const line = byId.get(it.id);
      next[it.name] = {
        id: it.id, name: it.name, base: '', image: it.image, category: it.category,
        maxVolumeCurrency: line?.maxVolumeCurrency ?? '',
        prices: line
          ? { exalted: line.primaryValue * ex, chaos: line.primaryValue * ch, divine: line.primaryValue }
          : { exalted: 0, chaos: 0, divine: 0 },
      };
    }
  }
  for (const data of uniques) {
    if (!data?.lines?.length) continue;
    const ex = data.core.rates['exalted'] ?? 0;
    const ch = data.core.rates['chaos'] ?? 0;
    for (const it of data.lines) {
      next[it.name] = {
        id: it.itemId, name: it.name, base: it.baseType, image: it.icon,
        category: it.category.replace('[', '').replace(']', ''),
        maxVolumeCurrency: 'divine',
        prices: { exalted: it.primaryValue * ex, chaos: it.primaryValue * ch, divine: it.primaryValue },
      };
    }
  }
  for (const k of Object.keys(overviews)) delete overviews[k];
  Object.assign(overviews, next);
  fetchedAt = Date.now();
  fetchedLeague = lg;
}

/** Refresh poe.ninja data if older than 2h or for another league. */
export async function checkOverviews(): Promise<void> {
  const lg = league();
  if (!lg) return;
  if (lg === fetchedLeague && Date.now() - fetchedAt < STALE_MS) return;
  inflight ??= refresh(lg).catch((e) => error(`overviews: ${e}`)).finally(() => { inflight = null; });
  await inflight;
}

export function overviewsAge(): number {
  return fetchedAt ? Date.now() - fetchedAt : 0;
}
