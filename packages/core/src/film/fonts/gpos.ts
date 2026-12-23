import type { FontTables } from './font-file';

/* Kerning of a font file: pairs of the GPOS table's 'kern' feature, else of the old 'kern' table. */

/** Subtables looked through for a pair: more than any font has, few enough for a damaged one. */
const MAX_SUBTABLES = 400;
const MAX_PAIRS = 200_000;

/** Where a glyph is in a coverage table, −1 when it is not. */
function covered(t: DataView, at: number, glyph: number): number {
  const format = t.getUint16(at);
  let lo = 0;
  let hi = t.getUint16(at + 2) - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (format === 1) {
      const g = t.getUint16(at + 4 + mid * 2);
      if (g === glyph) return mid;
      if (g < glyph) lo = mid + 1;
      else hi = mid - 1;
    } else {
      const r = at + 4 + mid * 6;
      if (glyph < t.getUint16(r)) hi = mid - 1;
      else if (glyph > t.getUint16(r + 2)) lo = mid + 1;
      else return t.getUint16(r + 4) + glyph - t.getUint16(r);
    }
  }
  return -1;
}

function classOf(t: DataView, at: number, glyph: number): number {
  if (t.getUint16(at) === 1) {
    const first = t.getUint16(at + 2);
    return glyph >= first && glyph < first + t.getUint16(at + 4)
      ? t.getUint16(at + 6 + (glyph - first) * 2)
      : 0;
  }
  let lo = 0;
  let hi = t.getUint16(at + 2) - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = at + 4 + mid * 6;
    if (glyph < t.getUint16(r)) hi = mid - 1;
    else if (glyph > t.getUint16(r + 2)) lo = mid + 1;
    else return t.getUint16(r + 4);
  }
  return 0;
}

const bits = (v: number): number => {
  let n = 0;
  for (let i = 0; i < 16; i++) if ((v >> i) & 1) n++;
  return n;
};

/** The lookups of the 'kern' feature: for each, its pair subtables. */
function pairLookups(t: DataView): number[][] {
  const features = t.getUint16(6);
  const lookups = t.getUint16(8);
  const wanted = new Set<number>();
  const n = t.getUint16(features);
  for (let i = 0; i < n; i++) {
    const at = features + 2 + i * 6;
    if (t.getUint32(at) !== 0x6b65726e) continue; // 'kern'
    const f = features + t.getUint16(at + 4);
    const count = t.getUint16(f + 2);
    for (let k = 0; k < count; k++) wanted.add(t.getUint16(f + 4 + k * 2));
  }
  const out: number[][] = [];
  let total = 0;
  const all = t.getUint16(lookups);
  for (const l of [...wanted].sort((a, b) => a - b)) {
    if (l >= all) continue;
    const at = lookups + t.getUint16(lookups + 2 + l * 2);
    const type = t.getUint16(at);
    const subs: number[] = [];
    const count = t.getUint16(at + 4);
    for (let k = 0; k < count && total < MAX_SUBTABLES; k++, total++) {
      let s = at + t.getUint16(at + 6 + k * 2);
      if (type === 9) {
        if (t.getUint16(s + 2) !== 2) continue;
        s += t.getUint32(s + 4);
      } else if (type !== 2) continue;
      subs.push(s);
    }
    if (subs.length) out.push(subs);
  }
  return out;
}

/** What a pair subtable does to the pair (null: nothing; the next subtable is asked). */
function pairIn(t: DataView, s: number, a: number, b: number): number | null {
  const c = covered(t, s + t.getUint16(s + 2), a);
  if (c < 0) return null;
  const v1 = t.getUint16(s + 4);
  const v2 = t.getUint16(s + 6);
  const size = (bits(v1) + bits(v2)) * 2;
  // the advance of the first glyph stands after its shifts
  const advance = v1 & 4 ? bits(v1 & 3) * 2 : -1;
  if (t.getUint16(s) === 1) {
    if (c >= t.getUint16(s + 8)) return null;
    const set = s + t.getUint16(s + 10 + c * 2);
    let lo = 0;
    let hi = t.getUint16(set) - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const at = set + 2 + mid * (2 + size);
      const g = t.getUint16(at);
      if (g === b) return advance < 0 ? 0 : t.getInt16(at + 2 + advance);
      if (g < b) lo = mid + 1;
      else hi = mid - 1;
    }
    return null;
  }
  if (t.getUint16(s) !== 2) return null;
  const ca = classOf(t, s + t.getUint16(s + 8), a);
  const cb = classOf(t, s + t.getUint16(s + 10), b);
  const n1 = t.getUint16(s + 12);
  const n2 = t.getUint16(s + 14);
  if (ca >= n1 || cb >= n2) return null;
  return advance < 0 ? 0 : t.getInt16(s + 16 + (ca * n2 + cb) * size + advance);
}

function oldPairs(t: DataView): Map<number, number> {
  const out = new Map<number, number>();
  let at = 4;
  if (t.getUint16(0) !== 0) return out;
  for (let k = t.getUint16(2); k > 0 && at + 14 <= t.byteLength; k--) {
    const length = t.getUint16(at + 2);
    const coverage = t.getUint16(at + 4);
    // horizontal pairs only
    if (coverage >> 8 === 0 && (coverage & 7) === 1) {
      const n = Math.min(t.getUint16(at + 6), MAX_PAIRS, Math.floor((t.byteLength - at - 14) / 6));
      for (let i = 0; i < n; i++) {
        const p = at + 14 + i * 6;
        out.set(t.getUint32(p), t.getInt16(p + 4));
      }
    }
    if (length < 14) break;
    at += length;
  }
  return out;
}

/** Units added between two glyphs of the font. */
export function pairKerning(tables: FontTables, glyphs: number): (a: number, b: number) => number {
  const cache = new Map<number, number>();
  let find: ((a: number, b: number) => number) | null = null;
  try {
    const gpos = tables.get('GPOS');
    const lookups = gpos ? pairLookups(gpos) : [];
    if (gpos && lookups.length)
      find = (a, b) => {
        let sum = 0;
        for (const subs of lookups)
          for (const s of subs) {
            const v = pairIn(gpos, s, a, b);
            if (v === null) continue;
            sum += v;
            break;
          }
        return sum;
      };
    else if (tables.has('kern')) {
      const pairs = oldPairs(tables.get('kern')!);
      if (pairs.size) find = (a, b) => pairs.get(a * 65536 + b) ?? 0;
    }
  } catch {
    // a damaged table of pairs leaves the letters at their own widths
  }
  if (!find) return () => 0;
  return (a, b) => {
    const key = a * glyphs + b;
    let v = cache.get(key);
    if (v === undefined) {
      try {
        v = find(a, b);
      } catch {
        v = 0;
      }
      if (cache.size > 50_000) cache.clear();
      cache.set(key, v);
    }
    return v;
  };
}
