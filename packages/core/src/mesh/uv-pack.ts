/*
 * Packing islands of a UV map into the unit square: the largest first, each at the lowest free place, by a
 * bit mask of its true outline (so that one lies in the bend of another), in up to four turns.
 */

export interface PackOptions {
  /** Room between islands and to the border, as a part of the square. */
  margin: number;
  /** Whether islands may be turned by quarter turns. */
  rotate: boolean;
}

/** Where an island goes: turned by `turn` quarter turns, × scale, then moved. */
export interface PackedIsland {
  turn: 0 | 1 | 2 | 3;
  x: number;
  y: number;
}

interface Mask {
  w: number;
  h: number;
  words: number;
  bits: Uint32Array;
  /** Where the island's own origin lies from the mask's corner, in cells. */
  ox: number;
  oy: number;
}

/** Cells a set of triangles touches (u, v × scale), grown by `grow` cells. */
function maskOf(tris: Float64Array, scale: number, turn: number, grow: number): Mask {
  const at = (i: number): [number, number] => {
    const u = tris[i]! * scale;
    const v = tris[i + 1]! * scale;
    return turn === 0 ? [u, v] : turn === 1 ? [-v, u] : turn === 2 ? [-u, -v] : [v, -u];
  };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < tris.length; i += 2) {
    const [x, y] = at(i);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  // (a little inside the first cell, so that rounding does not take one more)
  const ox = grow + 0.01 - x0;
  const oy = grow + 0.01 - y0;
  const w = Math.max(1, Math.ceil(x1 - x0 + 0.01)) + 2 * grow;
  const h = Math.max(1, Math.ceil(y1 - y0 + 0.01)) + 2 * grow;
  const words = (w + 31) >> 5;
  const plain = new Uint32Array(words * h);
  for (let i = 0; i < tris.length; i += 6) {
    const p = [at(i), at(i + 2), at(i + 4)].map(([x, y]) => [x + ox, y + oy] as const);
    const ya = Math.max(0, Math.floor(Math.min(p[0]![1], p[1]![1], p[2]![1])));
    const yb = Math.min(h - 1, Math.floor(Math.max(p[0]![1], p[1]![1], p[2]![1])));
    for (let y = ya; y <= yb; y++) {
      // the span of the triangle within the row y … y + 1
      let lo = Infinity;
      let hi = -Infinity;
      for (let k = 0; k < 3; k++) {
        const [ax, ay] = p[k]!;
        const [bx, by] = p[(k + 1) % 3]!;
        if (ay >= y && ay <= y + 1) {
          lo = Math.min(lo, ax);
          hi = Math.max(hi, ax);
        }
        for (const edge of [y, y + 1])
          if (ay < edge !== by < edge) {
            const x = ax + ((bx - ax) * (edge - ay)) / (by - ay);
            lo = Math.min(lo, x);
            hi = Math.max(hi, x);
          }
      }
      if (lo > hi) continue;
      const from = Math.max(0, Math.floor(lo));
      const to = Math.min(w - 1, Math.floor(hi));
      for (let x = from; x <= to; x++) plain[y * words + (x >> 5)]! |= 1 << (x & 31);
    }
  }
  if (!grow) return { w, h, words, bits: plain, ox, oy };
  // sideways, then up and down
  const wide = new Uint32Array(plain.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!((plain[y * words + (x >> 5)]! >>> (x & 31)) & 1)) continue;
      for (let q = Math.max(0, x - grow); q <= Math.min(w - 1, x + grow); q++)
        wide[y * words + (q >> 5)]! |= 1 << (q & 31);
    }
  const bits = new Uint32Array(plain.length);
  for (let y = 0; y < h; y++)
    for (let q = Math.max(0, y - grow); q <= Math.min(h - 1, y + grow); q++)
      for (let k = 0; k < words; k++) bits[y * words + k]! |= wide[q * words + k]!;
  return { w, h, words, bits, ox, oy };
}

/** Lays masks on a strip `size` cells wide; returns their places and how high it gets, or null above `size`. */
function layOut(
  masks: Mask[][],
  order: number[],
  size: number,
): { turn: number; x: number; y: number }[] | null {
  const words = (size + 31) >> 5;
  const grid = new Uint32Array((words + 1) * size);
  const stride = words + 1;
  const out: { turn: number; x: number; y: number }[] = new Array(masks.length);
  /** The row below which nothing as small as this found room, by the island's smaller side. */
  const floor = new Map<number, number>();
  const hits = (m: Mask, x: number, y: number) => {
    const s = x & 31;
    const o = x >> 5;
    for (let r = 0; r < m.h; r++) {
      const g = (y + r) * stride + o;
      const b = r * m.words;
      for (let k = 0; k < m.words; k++) {
        const v = m.bits[b + k]!;
        if (!v) continue;
        if (grid[g + k]! & (v << s)) return true;
        if (s && grid[g + k + 1]! & (v >>> (32 - s))) return true;
      }
    }
    return false;
  };
  for (const i of order) {
    let best: { turn: number; x: number; y: number; top: number } | null = null;
    const small = Math.min(masks[i]![0]!.w, masks[i]![0]!.h);
    const key = Math.floor(Math.log2(small) * 4);
    const from = order.length > 60 ? (floor.get(key) ?? 0) : 0;
    masks[i]!.forEach((m, turn) => {
      if (m.w > size) return;
      const step = Math.max(1, small >> 4);
      for (let y = from; y + m.h <= size; y++) {
        if (best && y + m.h >= best.top) break;
        for (let x = 0; x + m.w <= size; x += step)
          if (!hits(m, x, y)) {
            best = { turn, x, y, top: y + m.h };
            break;
          }
      }
    });
    if (!best) return null;
    const { turn, x, y } = best as { turn: number; x: number; y: number };
    if (y > from) floor.set(key, y);
    const m = masks[i]![turn]!;
    const s = x & 31;
    for (let r = 0; r < m.h; r++)
      for (let k = 0; k < m.words; k++) {
        const v = m.bits[r * m.words + k]!;
        if (!v) continue;
        const g = (y + r) * stride + (x >> 5) + k;
        grid[g]! |= v << s;
        if (s) grid[g + 1]! |= v >>> (32 - s);
      }
    out[i] = { turn, x, y };
  }
  return out;
}

/**
 * Packs islands (each the triangles of its outline: u, v per corner, all in one unit) into the unit
 * square, as large as they fit. All keep their size to one another.
 */
export function packIslands(
  islands: Float64Array[],
  opts: PackOptions,
): { scale: number; islands: PackedIsland[] } {
  if (!islands.length) return { scale: 1, islands: [] };
  const cells = islands.length > 300 ? 512 : 256;
  const margin = Math.max(0, Math.min(0.1, opts.margin));
  const grow = Math.ceil((margin * cells) / 2);
  const boxes = islands.map((t) => {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let area = 0;
    for (let i = 0; i < t.length; i += 6) {
      for (let k = 0; k < 6; k += 2) {
        x0 = Math.min(x0, t[i + k]!);
        x1 = Math.max(x1, t[i + k]!);
        y0 = Math.min(y0, t[i + k + 1]!);
        y1 = Math.max(y1, t[i + k + 1]!);
      }
      area +=
        Math.abs(
          (t[i + 2]! - t[i]!) * (t[i + 5]! - t[i + 1]!) - (t[i + 3]! - t[i + 1]!) * (t[i + 4]! - t[i]!),
        ) / 2;
    }
    return { w: x1 - x0, h: y1 - y0, area };
  });
  const total = boxes.reduce((n, b) => n + b.area, 0);
  const longest = Math.max(...boxes.map((b) => Math.max(b.w, b.h)), 1e-12);
  const order = islands
    .map((_, i) => i)
    .sort(
      (a, b) =>
        Math.max(boxes[b]!.w, boxes[b]!.h) * Math.sqrt(boxes[b]!.area) -
          Math.max(boxes[a]!.w, boxes[a]!.h) * Math.sqrt(boxes[a]!.area) || a - b,
    );
  const turns = opts.rotate ? 4 : 1;
  const attempt = (scale: number) => {
    const masks = islands.map((t) =>
      Array.from({ length: turns }, (_, k) => maskOf(t, scale * cells, k, grow)),
    );
    const places = layOut(masks, order, cells);
    return places && { scale, masks, places };
  };
  const room = 1 - (2 * grow + 1) / cells;
  let hi = Math.min(room / longest, total > 0 ? Math.sqrt(0.95 / total) : Infinity);
  let found = attempt(hi);
  if (!found) {
    // the largest scale that fits, between one that does not and one that does
    let s = hi * 0.8;
    for (let i = 0; i < 40 && !found; i++) {
      found = attempt(s);
      if (!found) {
        hi = s;
        s *= 0.8;
      }
    }
    let lo = found?.scale ?? 0;
    for (let i = 0; i < 5 && found; i++) {
      const mid = (lo + hi) / 2;
      const next = attempt(mid);
      if (next) {
        found = next;
        lo = mid;
      } else hi = mid;
    }
  }
  if (!found) return { scale: 0, islands: islands.map(() => ({ turn: 0, x: 0, y: 0 })) };
  const { scale, masks, places } = found;
  return {
    scale,
    islands: places.map((p, i) => {
      const m = masks[i]![p.turn]!;
      return { turn: p.turn as 0, x: (p.x + m.ox) / cells, y: (p.y + m.oy) / cells };
    }),
  };
}

/** A point of an island where `packIslands` put it. */
export function packedPoint(u: number, v: number, scale: number, p: PackedIsland): [number, number] {
  const x = u * scale;
  const y = v * scale;
  if (p.turn === 0) return [x + p.x, y + p.y];
  if (p.turn === 1) return [-y + p.x, x + p.y];
  if (p.turn === 2) return [-x + p.x, -y + p.y];
  return [y + p.x, -x + p.y];
}
