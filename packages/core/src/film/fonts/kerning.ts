/*
 * Kerning for faces that bring no table of pairs: letters are moved together until the white between
 * them looks like the white between two straight stems. Worked out from the outlines, once per pair.
 */

/** Height of the bands the white is measured in, and from where to where (shares of the em). */
const BANDS = 24;
const FROM = -0.02;
const TO = 0.72;
/** White deeper than this counts no more (share of the em): the eye does not add it up. */
const DEPTH = 0.2;
/** How much of the difference is taken away, the most a pair moves, and the least white it keeps. */
const STRENGTH = 0.8;
const MOST = 0.13;
const LEAST = 0.045;

interface Profile {
  /** White beside the letter in each band, left and right, in units; capped at DEPTH. */
  left: Float64Array;
  right: Float64Array;
}

export function opticalKerning(o: {
  units: number;
  advance(ch: string): number;
  contours(ch: string): readonly (readonly [number, number])[][];
}): (a: string, b: string) => number {
  const em = o.units;
  const profiles = new Map<string, Profile>();
  const pairs = new Map<string, number>();
  const profile = (ch: string): Profile => {
    const hit = profiles.get(ch);
    if (hit) return hit;
    const adv = o.advance(ch);
    const lo = new Float64Array(BANDS).fill(Infinity);
    const hi = new Float64Array(BANDS).fill(-Infinity);
    const step = ((TO - FROM) * em) / BANDS;
    for (const c of o.contours(ch))
      for (let i = 0; i < c.length; i++) {
        const [ax, ay] = c[i];
        const [bx, by] = c[(i + 1) % c.length];
        const y0 = Math.min(ay, by);
        const y1 = Math.max(ay, by);
        const from = Math.max(0, Math.floor((y0 - FROM * em) / step));
        const to = Math.min(BANDS - 1, Math.floor((y1 - FROM * em) / step));
        for (let b = from; b <= to; b++) {
          // the part of the edge inside the band
          const l = Math.max(y0, FROM * em + b * step);
          const h = Math.min(y1, FROM * em + (b + 1) * step);
          for (const y of [l, h]) {
            const t = by === ay ? 0 : Math.min(1, Math.max(0, (y - ay) / (by - ay)));
            const xs = by === ay ? [ax, bx] : [ax + (bx - ax) * t];
            for (const x of xs) {
              lo[b] = Math.min(lo[b], x);
              hi[b] = Math.max(hi[b], x);
            }
          }
        }
      }
    const cap = DEPTH * em;
    const p = {
      left: lo.map((v) => Math.min(cap, v)),
      right: hi.map((v) => Math.min(cap, adv - v)),
    };
    profiles.set(ch, p);
    return p;
  };
  const isLetter = (ch: string): boolean => /\p{L}|[.,'’"”“‘\-–]/u.test(ch);
  const white = (a: string, b: string): { mean: number; least: number } => {
    const [r, l] = [profile(a).right, profile(b).left];
    let sum = 0;
    let least = Infinity;
    let n = 0;
    for (let i = 0; i < BANDS; i++) {
      // where neither letter reaches there is nothing to compare
      if (r[i] >= DEPTH * em && l[i] >= DEPTH * em) continue;
      const w = r[i] + l[i];
      sum += Math.min(w, DEPTH * em * 1.4);
      n++;
      // the corner of one letter may come near the slope of the other, not only at the same height
      for (const j of [i - 1, i, i + 1])
        if (j >= 0 && j < BANDS) least = Math.min(least, r[i] + l[j]);
    }
    return { mean: n ? sum / n : 0, least };
  };
  let stems = -1;
  return (a, b) => {
    if (!isLetter(a) || !isLetter(b)) return 0;
    const key = a + b;
    const hit = pairs.get(key);
    if (hit !== undefined) return hit;
    if (stems < 0) stems = white('n', 'n').mean;
    const w = white(a, b);
    let k = 0;
    const extra = w.mean - stems * 1.12;
    if (extra > 0) {
      k = -Math.min(extra * STRENGTH, MOST * em, Math.max(0, w.least - LEAST * em));
      k = Math.round(k / 2) * 2;
    }
    pairs.set(key, k);
    return k;
  };
}
