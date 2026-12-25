// The Battlefield placement screen: where each line stands, and which enemy
// badge belongs to which place. Measured on Mark's 3440x1440 screenshots.

/** Badge centres of the enemy's eight places at 1440 px height; x is measured
 *  from the middle of the screen. 0-3 = front line, 4-7 = back line. The first
 *  back place was empty in the screenshots and follows from its neighbours. */
const ENEMY: [number, number][] = [
  [-358, 176], [-38, 423], [283, 657], [604, 893],
  [-211, 66], [110, 306], [431, 540], [751, 787],
];

/** Middle of your own eight outlined areas, same units. Place 0 faces enemy place 0.
 *  The last one is nudged right of its area's middle, clear of the power bar. */
const OWN: [number, number][] = [
  [-602, 451], [-284, 693], [41, 929], [359, 1171],
  [-750, 564], [-430, 803], [-108, 1046], [345, 1300],
];

const NEAR = 48;

export interface Fit {
  /** Enemy place (0-7) for each badge, or -1. */
  places: number[];
  /** Your eight areas in client pixels. */
  own: { x: number; y: number }[];
}

/** Lines the enemy badges up with the known places. The view may have been
 *  moved, so any shift that explains the badges is accepted; the unmoved view
 *  wins ties. Null when the badges don't stand in two lines (e.g. mid-battle). */
export function fitPlaces(badges: { x: number; y: number }[], width: number, height: number): Fit | null {
  if (!badges.length) return null;
  const s = height / 1440;
  const pts = badges.map((b) => [(b.x - width / 2) / s, b.y / s]);
  const attempt = (dx: number, dy: number) => {
    const taken = new Set<number>();
    let off = 0;
    const places = pts.map(([x, y]) => {
      let best = -1;
      let bestD = NEAR;
      ENEMY.forEach(([ex, ey], i) => {
        const d = Math.hypot(x - ex - dx, y - ey - dy);
        if (d < bestD && !taken.has(i)) {
          bestD = d;
          best = i;
        }
      });
      if (best >= 0) {
        taken.add(best);
        off += bestD;
      }
      return best;
    });
    return { places, hits: taken.size, off, dx, dy };
  };
  let best = attempt(0, 0);
  if (best.hits < pts.length && pts.length >= 3) {
    for (const [x, y] of pts) {
      for (const [ex, ey] of ENEMY) {
        const a = attempt(x - ex, y - ey);
        if (a.hits > best.hits || (a.hits === best.hits && best.dx !== 0 && a.off < best.off)) best = a;
      }
    }
  }
  // One stray badge is tolerated, no more.
  if (best.hits < Math.max(1, pts.length - 1)) return null;
  return {
    places: best.places,
    own: OWN.map(([x, y]) => ({ x: (x + best.dx) * s + width / 2, y: (y + best.dy) * s })),
  };
}
