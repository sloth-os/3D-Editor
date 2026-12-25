import type { Vec3 } from '../../math/types';
import { hash01, streamKey } from '../../instancing/random';
import { createMesh, type MeshData } from '../../mesh/types';
import { SEAT } from './body';

/*
 * Where the members of a crowd stand: scattered over a place, in small groups that talk, in rows (a choir, a
 * parade, a grandstand) or in a ring round something. All in the plane; whoever calls knows the ground.
 */

export const ARRANGEMENTS = ['SCATTER', 'GROUPS', 'ROWS', 'RING'] as const;
export type Arrangement = (typeof ARRANGEMENTS)[number];

/** A place beside the middle of the crowd, and where somebody there looks (radians, 0: along -Y; null: at will). */
export interface Spot {
  x: number;
  y: number;
  /** Height over the ground, on a stand. */
  z: number;
  heading: number | null;
}

export interface ArrangeOptions {
  count: number;
  /** Width and depth (m). */
  size: [number, number];
  /** Least distance between two of them. */
  gap: number;
  seed: number;
  /** ROWS: how many of them, and how much higher each stands than the one before it. */
  rows: number;
  rise: number;
  depth: number;
  /** Whether somebody can stand there. */
  free: (x: number, y: number) => boolean;
}

/** Heading of who looks from one place to another. */
export const headingTo = (dx: number, dy: number): number => Math.atan2(dx, -dy);

/** Keeps the places apart, over a grid of the distance. */
class Apart {
  private readonly cells = new Map<string, [number, number][]>();
  constructor(private readonly gap: number) {}

  private key(x: number, y: number) {
    return [Math.floor(x / this.gap), Math.floor(y / this.gap)];
  }

  room(x: number, y: number, gap = this.gap): boolean {
    const [i, j] = this.key(x, y);
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (const p of this.cells.get(`${i + a},${j + b}`) ?? [])
          if (Math.hypot(p[0] - x, p[1] - y) < gap) return false;
    return true;
  }

  add(x: number, y: number): void {
    const k = this.key(x, y).join();
    const list = this.cells.get(k);
    if (list) list.push([x, y]);
    else this.cells.set(k, [[x, y]]);
  }
}

function scatter(o: ArrangeOptions, key: number): Spot[] {
  const out: Spot[] = [];
  const taken = new Apart(o.gap);
  // the best of a few tries: evenly spread, and none of it a grid
  for (let i = 0, tries = 0; out.length < o.count && tries < o.count * 40; i++, tries++) {
    const x = (hash01(key, i, 1) - 0.5) * o.size[0];
    const y = (hash01(key, i, 2) - 0.5) * o.size[1];
    if (!taken.room(x, y) || !o.free(x, y)) continue;
    taken.add(x, y);
    out.push({ x, y, z: 0, heading: null });
  }
  return out;
}

function groups(o: ArrangeOptions, key: number): Spot[] {
  const out: Spot[] = [];
  const middles = new Apart(Math.max(2.6, o.gap * 3));
  for (let i = 0; out.length < o.count && i < o.count * 30; i++) {
    const x = (hash01(key, i, 1) - 0.5) * o.size[0];
    const y = (hash01(key, i, 2) - 0.5) * o.size[1];
    if (!middles.room(x, y)) continue;
    const u = hash01(key, i, 3);
    const n = Math.min(o.count - out.length, u < 0.12 ? 1 : u < 0.5 ? 2 : u < 0.82 ? 3 : 4);
    const r = n < 2 ? 0 : Math.max(0.42, (0.36 * n) / 2);
    const turn = hash01(key, i, 4) * 2 * Math.PI;
    const circle = Array.from({ length: n }, (_, k): Spot => {
      const a = turn + ((k + (hash01(key, i, 10 + k) - 0.5) * 0.35) / n) * 2 * Math.PI;
      const [dx, dy] = [Math.cos(a) * r, Math.sin(a) * r];
      return {
        x: x + dx,
        y: y + dy,
        z: 0,
        heading: n < 2 ? null : headingTo(-dx, -dy) + (hash01(key, i, 20 + k) - 0.5) * 0.4,
      };
    });
    if (!circle.every((s) => o.free(s.x, s.y))) continue;
    middles.add(x, y);
    out.push(...circle);
  }
  return out;
}

/** Everybody looks along -Y; the first row is in front. */
function rows(o: ArrangeOptions, key: number): Spot[] {
  const out: Spot[] = [];
  const across = Math.max(1, Math.ceil(o.count / o.rows));
  const step = across > 1 ? Math.min(o.size[0] / (across - 1), Math.max(o.gap, o.size[0] / across)) : 0;
  for (let r = 0; r < o.rows; r++)
    for (let c = 0; c < across && out.length < o.count; c++) {
      // each row stands in the gaps of the one before it
      const x = (c - (across - 1) / 2 + (o.rise > 0 && r % 2 ? 0.25 : 0)) * step;
      const y = r * o.depth;
      if (!o.free(x, y)) continue;
      const k = r * 4096 + c;
      out.push({
        x: x + (hash01(key, k, 1) - 0.5) * 0.12 * step,
        y: y + (hash01(key, k, 2) - 0.5) * 0.08,
        z: r * o.rise,
        heading: (hash01(key, k, 3) - 0.5) * 0.3,
      });
    }
  return out;
}

function ring(o: ArrangeOptions, key: number): Spot[] {
  const out: Spot[] = [];
  const inside = Math.min(...o.size) / 2;
  let i = 0;
  for (let line = 0; out.length < o.count && line < 40; line++) {
    const r = inside + line * 0.85;
    const n = Math.max(1, Math.floor((2 * Math.PI * r) / Math.max(o.gap, 0.62)));
    const turn = hash01(key, line, 7) * 2 * Math.PI;
    // the last line has gaps where nobody is, not a hole in one piece
    const left = o.count - out.length;
    for (let k = 0; k < n && out.length < o.count; k++, i++) {
      if (left < n && hash01(key, i, 8) > left / n && n - k > o.count - out.length) continue;
      const a = turn + ((k + (hash01(key, i, 1) - 0.5) * 0.4) / n) * 2 * Math.PI;
      const q = r + (hash01(key, i, 2) - 0.3) * 0.4;
      const [x, y] = [Math.cos(a) * q, Math.sin(a) * q];
      if (!o.free(x, y)) continue;
      out.push({ x, y, z: 0, heading: headingTo(-x, -y) + (hash01(key, i, 3) - 0.5) * 0.3 });
    }
  }
  return out;
}

export function arrange(how: Arrangement, o: ArrangeOptions): Spot[] {
  const key = streamKey(o.seed, 0xa44);
  return (how === 'SCATTER' ? scatter : how === 'GROUPS' ? groups : how === 'ROWS' ? rows : ring)(o, key);
}

/** The steps of a stand under rows of people, with a bench on each when they sit: the first row at the origin. */
export function standMesh(
  width: number,
  o: { rows: number; rise: number; depth: number; seated: boolean },
): MeshData {
  const positions: number[] = [];
  const faces: number[][] = [];
  const faceMaterials: number[] = [];
  const box = (lo: Vec3, hi: Vec3, slot: number) => {
    const n = positions.length / 3;
    for (let c = 0; c < 8; c++)
      positions.push(c & 1 ? hi[0] : lo[0], c & 2 ? hi[1] : lo[1], c & 4 ? hi[2] : lo[2]);
    for (const f of [
      [0, 2, 3, 1],
      [4, 5, 7, 6],
      [0, 1, 5, 4],
      [2, 6, 7, 3],
      [0, 4, 6, 2],
      [1, 3, 7, 5],
    ]) {
      faces.push(f.map((v) => v + n));
      faceMaterials.push(slot);
    }
  };
  const w = width / 2 + 0.45;
  for (let r = 0; r < o.rows; r++) {
    const front = r * o.depth - o.depth * 0.62;
    const back = r === o.rows - 1 ? front + o.depth : (o.rows - 1) * o.depth + o.depth * 0.38;
    if (r * o.rise > 0) box([-w, front, 0], [w, back, r * o.rise], 0);
    const top = r * o.rise + SEAT;
    if (o.seated) {
      box([-w, r * o.depth - 0.16, top - 0.05], [w, r * o.depth + 0.2, top], 1);
      for (let x = -w + 0.2; x <= w; x += Math.max(1.2, (2 * w - 0.4) / Math.ceil((2 * w - 0.4) / 2)))
        box([x - 0.03, r * o.depth - 0.1, r * o.rise], [x + 0.03, r * o.depth + 0.16, top - 0.05], 1);
    }
  }
  return createMesh({ positions, faces, faceMaterials, faceSmooth: faces.map(() => false) });
}
