// Which of your troops should stand where: a small round-by-round battle
// estimate, and a search over placements for the one that loses the least.
//
// Known from the game's troop cards: life, damage, tag and element bonuses,
// shields, daze. NOT published anywhere: the strength of Endurance, Inspired,
// Invigorated, Intangible and healing, attack speed and exact targeting. Those
// use the modest guesses in GUESS, so results compare placements with each
// other; they don't promise a casualty count.
import type { Tag, Troop } from './troops.js';

/** Eight places: 0-3 = front line, 4-7 = back line, columns left to right. */
export const PLACES = 8;
export const isFront = (place: number) => place < 4;
export const column = (place: number) => place % 4;

export interface Stack {
  troop: Troop;
  count: number;
  /** Strength per unit against the base troop (Veteran 1.5, Elite 2). */
  mult?: number;
}
export type Line = (Stack | null)[];

export interface Outcome {
  win: boolean;
  /** Share of each side's Power lost, 0..1. */
  lostShare: number;
  killedShare: number;
  /** Your units lost, rounded per stack. */
  lostUnits: number;
  units: number;
  rounds: number;
  /** Damage each enemy place dealt to you, in Power lost. */
  threat: number[];
  /** Share of the siege weapon's life lost, and of the troop guarding it. */
  siegeHurt: number;
  guardHurt: number;
}

/** Battles against a gate: one area is kept for the siege weapon, which barely
 *  fights but must survive. Its life isn't published, so prepare() sizes it to
 *  the army around it. */
export const SIEGE: Troop = { name: 'Siege weapon', power: 0, life: 1, damage: 0, ranged: false, tags: [] };
const isSiege = (s: Stack | null | undefined) => s?.troop === SIEGE;

const GUESS = {
  enduranceTaken: 0.8,
  healPerRound: 0.04,
  inspiredDamage: 1.2,
  invigoratedDamage: 1.2,
  intangibleTaken: 0.75,
  addedElement: 0.2,
  dazedDamage: 0.7,
};
const MAX_ROUNDS = 60;
/** Damage spreads over enemies by how many columns away they stand. */
const SPREAD = [1, 0.5, 0.25, 0.1];
const RANGED_BACK = 0.5;

interface Unit {
  troop: Troop;
  place: number;
  life: number;
  hp: number;
  hit: number;
  taken: number;
  heal: boolean;
  added: ('fire' | 'lightning')[];
  power: number;
  count: number;
}

/** Adjacent stacks: left, right, and the one sharing the column. Guides say
 *  buffers work "directly behind or beside" the troops they support. */
const adjacent = (line: Line, place: number): Stack[] => {
  const c = column(place);
  const base = place - c;
  return [c > 0 ? line[base + c - 1] : null, c < 3 ? line[base + c + 1] : null, line[isFront(place) ? place + 4 : place - 4]]
    .filter((s): s is Stack => !!s);
};

function prepare(line: Line): (Unit | null)[] {
  const vampires = line.filter((s) => s?.troop.tags.includes('vampiric')).length;
  const fighters = line.filter((s): s is Stack => !!s && !isSiege(s));
  const typical = fighters.reduce((n, s) => n + s.troop.life * s.count, 0) / Math.max(1, fighters.length);
  return line.map((s, place) => {
    if (!s || s.count <= 0) return null;
    const { troop } = s;
    const near = adjacent(line, place);
    const partner = line[isFront(place) ? place + 4 : place - 4];
    const mult = s.mult ?? 1;
    let life = isSiege(s) ? typical / 2 : troop.life * mult;
    let hit = troop.damage * mult * (troop.hitsTwice ? 2 : 1);
    if (troop.tags.includes('vampiric')) {
      life *= 1 + 0.2 * (vampires - 1);
      hit *= 1 + 0.2 * (vampires - 1);
    }
    if (troop.loner && !near.length) {
      life *= 2;
      hit *= 2;
    }
    let taken = 1;
    if (near.some((n) => n.troop.beside === 'endurance')) taken *= GUESS.enduranceTaken;
    if (partner?.troop.aligned === 'inspired') hit *= GUESS.inspiredDamage;
    if (isFront(place) && partner?.troop.ahead === 'invigorated') hit *= GUESS.invigoratedDamage;
    if (isFront(place) && partner?.troop.ahead === 'intangible') taken *= GUESS.intangibleTaken;
    const added = troop.ranged ? [] : near.flatMap((n) => (n.troop.beside === 'fire' || n.troop.beside === 'lightning' ? [n.troop.beside] : []));
    return {
      troop, place, life, hp: life * s.count, hit, taken, added,
      heal: near.some((n) => n.troop.beside === 'heal'),
      power: troop.power * mult, count: s.count,
    };
  });
}

/** Damage multiplier of one troop hitting another. */
export function matchup(a: Troop, b: Troop, shieldsDown = false): number {
  let m = 1;
  if (a.versus && b.tags.includes(a.versus)) m *= 2;
  if (a.element) {
    if (b.weak?.includes(a.element)) m *= 2;
    if (b.resist?.includes(a.element)) m *= a.element === 'unholy' ? 0 : 0.5;
  } else if (b.physLess) m *= 1 - b.physLess;
  if (a.ranged && b.shield && !shieldsDown) m *= 0.25;
  return m;
}

const alive = (u: Unit | null): u is Unit => !!u && u.hp > 0;
const standing = (u: Unit) => Math.ceil(u.hp / u.life - 1e-9);

function targets(a: Unit, own: (Unit | null)[], foe: (Unit | null)[]): { u: Unit; w: number }[] {
  const front = foe.slice(0, 4).filter(alive);
  const back = foe.slice(4).filter(alive);
  const spread = (list: Unit[], k = 1) => list.map((u) => ({ u, w: k * SPREAD[Math.abs(column(u.place) - column(a.place))] }));
  if (a.troop.backline && back.length) return spread(back);
  if (a.troop.ranged) return [...spread(front), ...spread(back, front.length ? RANGED_BACK : 1)];
  // Melee behind a living front stack waits for its turn.
  if (!isFront(a.place) && alive(own[a.place - 4])) return [];
  return front.length ? spread(front) : spread(back);
}

function strike(own: (Unit | null)[], foe: (Unit | null)[], dazed: Set<Unit>, out: Map<Unit, { d: number; from: Map<number, number> }>) {
  for (const a of own) {
    if (!alive(a)) continue;
    const list = targets(a, own, foe);
    const sum = list.reduce((s, x) => s + x.w, 0);
    if (!sum) continue;
    const force = standing(a) * a.hit * (dazed.has(a) ? GUESS.dazedDamage : 1);
    for (const { u, w } of list) {
      // Whoever faces a can't-block troop loses the shield.
      const down = own.some((o) => alive(o) && o.troop.noBlock && Math.abs(column(o.place) - column(u.place)) <= 1);
      let m = matchup(a.troop, u.troop, down);
      for (const el of a.added) m += GUESS.addedElement * (u.troop.weak?.includes(el) ? 2 : u.troop.resist?.includes(el) ? 0.5 : 1);
      const d = force * (w / sum) * m * u.taken;
      const e = out.get(u) ?? { d: 0, from: new Map() };
      e.d += d;
      e.from.set(a.place, (e.from.get(a.place) ?? 0) + d);
      out.set(u, e);
    }
  }
}

function dazedBy(side: (Unit | null)[], foe: (Unit | null)[], into: Set<Unit>) {
  for (const a of side) {
    if (!alive(a) || !a.troop.daze) continue;
    const list = a.troop.daze === 'distant' ? foe.slice(4).filter(alive) : targets(a, side, foe).map((x) => x.u);
    const near = list.filter((u) => !u.troop.noDaze).sort((p, q) => Math.abs(column(p.place) - column(a.place)) - Math.abs(column(q.place) - column(a.place)))[0];
    if (near) into.add(near);
  }
}

export function simulate(mine: Line, theirs: Line): Outcome {
  const me = prepare(mine);
  const foe = prepare(theirs);
  const threat = new Array<number>(PLACES).fill(0);
  let rounds = 0;
  while (rounds < MAX_ROUNDS && me.some((u) => alive(u) && u.hit > 0) && foe.some(alive)) {
    rounds++;
    const dazed = new Set<Unit>();
    dazedBy(me, foe, dazed);
    dazedBy(foe, me, dazed);
    const hits = new Map<Unit, { d: number; from: Map<number, number> }>();
    strike(me, foe, dazed, hits);
    strike(foe, me, dazed, hits);
    for (const [u, { d, from }] of hits) {
      const real = Math.min(d, u.hp);
      if (me[u.place] === u) for (const [p, x] of from) threat[p] += ((x / d) * real * u.power) / u.life;
      u.hp -= d;
      if (u.hp < 1e-6) u.hp = 0;
    }
    for (const u of [...me, ...foe]) {
      if (alive(u) && u.heal) u.hp = Math.min(standing(u) * u.life, u.hp + standing(u) * u.life * GUESS.healPerRound);
    }
  }
  // Part-hurt stacks count in proportion, so near-equal placements still rank.
  const tally = (side: (Unit | null)[]) => {
    let total = 0, lost = 0, units = 0, gone = 0;
    for (const u of side) {
      if (!u || u.troop === SIEGE) continue;
      total += u.power * u.count;
      lost += u.power * (u.count - u.hp / u.life);
      units += u.count;
      gone += u.count - standing(u);
    }
    return { total, lost, units, gone };
  };
  const a = tally(me);
  const b = tally(foe);
  const hurt = (u: Unit | null | undefined) => (u ? 1 - u.hp / (u.life * u.count) : 1);
  const at = mine.findIndex(isSiege);
  const siegeHurt = at < 0 ? 0 : hurt(me[at]);
  return {
    win: !foe.some(alive) && siegeHurt < 1,
    lostShare: a.total ? a.lost / a.total : 0,
    killedShare: b.total ? b.lost / b.total : 0,
    lostUnits: a.gone,
    units: a.units,
    rounds,
    threat,
    siegeHurt,
    guardHurt: at < 0 || isFront(at) ? 0 : hurt(me[at - 4]),
  };
}

/** Every guide keeps ranged troops out of the front line, so a front place only
 *  goes to one once no melee stack is left waiting behind. A siege weapon in the
 *  back line must have someone in front of it. */
function exposed(line: Line): number {
  const melee = line.slice(4).filter((s) => s && !isSiege(s) && !s.troop.ranged).length;
  const at = line.findIndex(isSiege);
  const unguarded = at >= 4 && !line[at - 4] ? 1 : 0;
  return unguarded + Math.min(melee, line.slice(0, 4).filter((s) => s?.troop.ranged).length);
}

/** Lower is better. */
const cost = (o: Outcome, line: Line) =>
  (o.win ? o.lostShare : 2 - o.killedShare + o.lostShare) + o.rounds * 1e-4 + exposed(line) * 5
  + o.siegeHurt + o.guardHurt * 0.3;

/** A sensible first guess: melee in front, toughest first, the rest behind. */
function opening(stacks: Stack[], siege: number | null): Line {
  const line: Line = new Array(PLACES).fill(null);
  if (siege !== null) line[siege] = { troop: SIEGE, count: 1 };
  const order = [...stacks].sort((a, b) =>
    Number(a.troop.ranged) - Number(b.troop.ranged) || b.troop.life * b.count - a.troop.life * a.count);
  const fill = [1, 2, 0, 3, 5, 6, 4, 7];
  // Ranged troops start at the back even when the front has room.
  const back = [5, 6, 4, 7, 1, 2, 0, 3];
  for (const s of order) {
    const p = (s.troop.ranged ? back : fill).find((i) => !line[i]);
    // No area left: it waits on the bench, past the eight places.
    if (p !== undefined) line[p] = s;
    else line.push(s);
  }
  return line;
}

export interface Plan {
  line: Line;
  outcome: Outcome;
  /** Stacks there's no room for. */
  bench: Stack[];
}

/** Best placement found: repeated best-swap from several fixed starts, so the
 *  same armies always give the same answer. `siege` is the place kept for the
 *  siege weapon, if this battle has one. */
export function bestPlacement(stacks: Stack[], theirs: Line, siege: number | null = null): Plan {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const seen = new Map<string, Outcome>();
  const run = (full: Line) => {
    const line = full.slice(0, PLACES);
    const key = line.map((s) => (s ? stacks.indexOf(s) : '-')).join();
    let o = seen.get(key);
    if (!o) seen.set(key, (o = simulate(line, theirs)));
    return o;
  };
  let best: { line: Line; outcome: Outcome } | null = null;
  for (let start = 0; start < 5; start++) {
    let line = opening(stacks, siege);
    if (start) {
      for (let i = line.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        if (i === siege || j === siege) continue;
        [line[i], line[j]] = [line[j], line[i]];
      }
    }
    let now = run(line);
    for (;;) {
      let next: Line | null = null;
      let nextOut = now;
      for (let i = 0; i < PLACES; i++) {
        for (let j = i + 1; j < line.length; j++) {
          if (line[i] === line[j] || i === siege || j === siege) continue;
          const tryLine = [...line];
          [tryLine[i], tryLine[j]] = [tryLine[j], tryLine[i]];
          const o = run(tryLine);
          if (cost(o, tryLine) < cost(nextOut, next ?? line) - 1e-9) {
            next = tryLine;
            nextOut = o;
          }
        }
      }
      if (!next) break;
      line = next;
      now = nextOut;
    }
    if (!best || cost(now, line) < cost(best.outcome, best.line) - 1e-9) best = { line, outcome: now };
  }
  const { line, outcome } = best!;
  return { line: line.slice(0, PLACES), outcome, bench: line.slice(PLACES).filter((s): s is Stack => !!s) };
}

const TAG_WORD: Record<Tag, string> = {
  human: 'Humans', beast: 'Beasts', undead: 'Undead', gargantuan: 'Gargantuans', lightweight: 'Lightweights', vampiric: 'Vampiric troops',
};

/** One short line on why a stack stands where it does. */
export function reasonFor(place: number, mine: Line, theirs: Line): string {
  const s = mine[place];
  if (!s) return '';
  if (isSiege(s)) return "Place this first. Troops can't use this area";
  const { troop } = s;
  const partner = mine[isFront(place) ? place + 4 : place - 4]?.troop;
  if (isFront(place) && partner === SIEGE) return 'Guards the siege weapon behind it';
  const boost = troop.beside === 'fire' || troop.beside === 'lightning';
  const near = adjacent(mine, place).filter((n) => !isSiege(n)).filter((n) => !boost || !n.troop.ranged).map((n) => n.troop.name);
  const all = [...new Set(near)];
  const names = all.length > 2 ? `the ${all.length} troops around it` : all.join(' and ');
  if (troop.beside && near.length) {
    const gives = { endurance: 'Gives Endurance to', heal: 'Heals', fire: 'Adds fire damage to', lightning: 'Adds lightning damage to' }[troop.beside];
    return `${gives} ${names}`;
  }
  if (troop.aligned && partner && partner !== SIEGE) return `Inspires ${partner.name} in its column`;
  if (troop.ahead && !isFront(place) && partner) return `Boosts ${partner.name} in front of it`;
  const c = column(place);
  const facing = [c, c - 1, c + 1]
    .filter((x) => x >= 0 && x < 4)
    .flatMap((x) => [theirs[x]?.troop, ...(troop.ranged ? [theirs[x + 4]?.troop] : [])])
    .filter((x): x is Troop => !!x);
  if (isFront(place) || troop.ranged) {
    const prey = facing.find((f) => matchup(troop, f, true) >= 2);
    if (prey) {
      const why = troop.versus && prey.tags.includes(troop.versus) ? TAG_WORD[troop.versus] : `${troop.element} weakness`;
      return `Double damage to ${prey.name} (${why})`;
    }
  }
  if (isFront(place)) {
    if (troop.shield && theirs.some((x) => x?.troop.ranged)) return 'Shields against their ranged troops';
    if (troop.ranged) return 'Fills a gap in the front line';
    return troop.life >= 1200 ? 'Tough: holds the front' : 'Fights in the front line';
  }
  if (troop.ranged) return 'Shoots from behind the front line';
  return partner && partner !== SIEGE ? `Reserve: steps up if ${partner.name} falls` : 'Kept out of the first clash';
}
