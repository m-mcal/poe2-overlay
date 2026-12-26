// Roughly what a character has cost: purchases known from before the overlay
// kept count, plus currency that left your public tabs around the time new
// gear or a new bought gem turned up on the character.
import type { WealthEvent } from '#lib/wealth.svelte.js';

export interface Spend {
  t: number;
  what: string;
  /** Divines, at the rate of the day it was bought. */
  div: number;
  /** Worked out from currency leaving the stash, not from a known price. */
  auto?: boolean;
}

/** Something new seen on the character. */
export interface Arrival { t: number; what: string }

const HOUR = 3600_000;
/** Currency leaves the stash up to this long before the item is seen on the character… */
const BEFORE = 2 * HOUR;
/** …or shows as gone up to this long after, because the stash syncs every 15 min. */
const AFTER = 35 * 60_000;

/** Divines paid out in one stash change: orbs that left, minus orbs that came
 *  back in the same sync (so swapping divines for exalted isn't spending). */
export function currencyOut(ev: WealthEvent): number {
  if (ev.kind !== 'stash') return 0;
  const net = ev.lines
    .filter((l) => /^[+−][\d,.\s]+ (Divine|Exalted|Chaos) Orb\b/.test(l.text))
    .reduce((s, l) => s + (l.div ?? 0), 0);
  return Math.max(0, -net);
}

/** Payments among `events` that line up with something new on the character
 *  and aren't in `known` yet. */
export function newSpending(events: WealthEvent[], arrivals: Arrival[], known: Spend[], since: number): Spend[] {
  const had = new Set(known.map((s) => s.t));
  const out: Spend[] = [];
  for (const ev of events) {
    if (ev.t <= since || had.has(ev.t)) continue;
    const near = arrivals.filter((a) => a.t >= ev.t - AFTER && a.t <= ev.t + BEFORE);
    const div = near.length ? currencyOut(ev) : 0;
    if (div <= 0) continue;
    out.push({ t: ev.t, div: Number(div.toFixed(3)), what: [...new Set(near.map((a) => a.what))].slice(0, 4).join(', '), auto: true });
  }
  return out;
}

/** Items and bought gems in a PoB save, as [key, name]. Gems you cut yourself
 *  have no quality, so only gems with quality count as bought. */
export function ownedInBuild(xml: string): [string, string][] {
  const text = (s: string) => s.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const out: [string, string][] = [];
  for (const m of xml.matchAll(/<Item\b[^>]*>([\s\S]*?)<\/Item>/g)) {
    const id = m[1].match(/Unique ID: ([0-9a-f]{12})/)?.[1];
    const name = m[1].match(/Rarity: .*\r?\n(.+)/)?.[1]?.trim();
    if (id && name) out.push([id, text(name)]);
  }
  for (const m of xml.matchAll(/<Gem\b([^>]*)>/g)) {
    const a = Object.fromEntries([...m[1].matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
    if (a.nameSpec && Number(a.quality) > 0) out.push([`gem:${a.nameSpec} ${a.level}/${a.quality}`, `${text(a.nameSpec)} gem`]);
  }
  return out;
}

export const nameKey = (name: string) => `name:${name}`;
export const spendKey = (s: Spend) => `${s.t}|${s.what}`;

// ── purchases from before the overlay kept count ────────────────────────────

const at = (day: number, time: string) => Date.parse(`2026-12-${day}T${time}:00+08:00`);
/** Exalted and chaos per divine on the days things were bought (poe.ninja). */
const RATE: Record<number, [ex: number, chaos: number]> = { 18: [256, 20.1], 20: [290, 23], 22: [300, 27.5], 23: [300, 25.9], 26: [342, 24.5] };
/** One purchase: price in divines, exalted and chaos. */
const buy = (day: number, time: string, what: string, p: { div?: number; ex?: number; c?: number }): Spend => ({
  t: at(day, time), what, div: Number(((p.div ?? 0) + (p.ex ?? 0) / RATE[day][0] + (p.c ?? 0) / RATE[day][1]).toFixed(3)),
});

interface Earlier {
  /** The list below is complete up to here. */
  until: number;
  bought: Spend[];
  /** What the character already had then (keys as in ownedInBuild). */
  had: string[];
}

/** By SHA-1 of the character name, as in dps.ts. Only purchases seen on the
 *  character afterwards; small things without a known price are left out. */
const EARLIER: Record<string, Earlier> = {
  '441e4d169ae253a2cf9d03b0123051d245afaaf4': {
    until: at(27, '01:34'),
    bought: [
      buy(18, '04:55', 'Screamcatcher', { ex: 4 }),
      buy(18, '23:04', 'Cataclysm Gorget', { ex: 7 }),
      buy(18, '23:20', 'Cataclysm Nail, Foe Shackle', { ex: 2 }),
      buy(20, '23:19', 'Energy shield set (5 pieces)', { ex: 5 }),
      buy(20, '23:28', 'Chimeric Gyre, Brimstone Track', { ex: 5, c: 1 }),
      buy(22, '16:45', 'Horror Chant', { div: 2 }),
      buy(22, '16:46', 'Vortex Weaver', { c: 20 }),
      buy(22, '16:47', 'Armageddon Veil', { div: 3 }),
      buy(22, '16:48', 'Morbid Visage', { c: 3 }),
      buy(22, '16:49', 'Entropy Pendant', { div: 2 }),
      buy(22, '16:50', 'Apocalypse Vise', { c: 20 }),
      buy(22, '16:51', 'Corpse League', { c: 19 }),
      buy(22, '17:19', 'Entangle 18 and Thrashing Vines 18 (5 sockets)', { c: 8 }),
      buy(22, '17:22', 'Chimeric Circle, Invasion Lash, life flask', { ex: 51, c: 2 }),
      buy(22, '19:55', 'Thawing Charm', { c: 2 }),
      buy(22, '20:59', 'Rubies: Loath Splinter, Armageddon Joy, Fulgent Shine', { ex: 35, c: 1 }),
      buy(22, '21:05', 'Anoint: Sudden Escalation', { div: 0.8 }),
      buy(22, '21:10', 'Entangle 19 and Thrashing Vines 19 (5 sockets)', { c: 7 }),
      buy(22, '21:22', 'Brimstone Charm', { div: 6 }),
      buy(22, '21:27', 'Anoint: Sudden Escalation (new amulet)', { div: 0.8 }),
      buy(22, '21:28', 'Foe Branch, Assandra rune', { div: 2, ex: 27 }),
      buy(23, '02:51', 'Rune Turn', { div: 1 }),
      buy(23, '02:53', 'Morbid Crown', { div: 1 }),
      buy(23, '02:57', 'Idol of Eeshta, Fenumus rune, catalysts', { div: 0.59, ex: 7 }),
      buy(23, '04:55', 'Entropy Sliver', { ex: 3 }),
      buy(23, '05:05', 'Sire of Shards, Swarm 18, Thunderstorm 18', { ex: 8, c: 2 }),
      buy(26, '23:01', 'Entangle 21 (5 sockets)', { div: 7 }),
      buy(26, '23:36', 'Spirit Scarab', { div: 15 }),
      buy(26, '23:44', 'Anoint: Sudden Escalation (new amulet)', { div: 0.7 }),
      { t: at(27, '00:37'), what: 'Hate Band, catalysts to 40%', div: 2.9 },
      { t: at(27, '00:43'), what: 'Phoenix Spell, Assandra rune', div: 5.1 },
    ],
    had: [
      ...'081c42fc8b0c 17082144aee5 18760ae2d36d 1aaba852b49d 25102679d7f6 29e36c038eba 2ee63c7ed269 2f04d36b9cdd 32f8badc46b2 3ef476d5e820 642f555688eb 648b446c8cf5 729c653ff6b4 781a6cae8808 831346a0229b 8c4105f45f3f cdfa0d588859 db2532a67dd7 dbf359bc3ebf e59eb8daa083 '.trim().split(' '),
      'gem:Entangle 20/20', 'gem:Thrashing Vines 19/20',
      ...['Hate Band', 'Morbid Crown', 'Apocalypse Vise', 'Spirit Scarab', 'Rune Turn', 'Corpse League', 'Armageddon Veil', 'Vortex Weaver', 'Phoenix Spell', 'Invasion Lash', 'Sire of Shards', 'Foe Branch', 'Chimeric Circle', 'Brimstone Charm'].map(nameKey),
    ],
  },
};

export const earlierSpend = (hash: string | undefined): Earlier | undefined => EARLIER[hash ?? ''];
