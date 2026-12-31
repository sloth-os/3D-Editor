import type { Vec3 } from '../math/types';
import { createMesh, type MeshData } from '../mesh/types';

/*
 * A closed skin of quads between the inside and the outside of a grid ("surface nets"): one vertex in
 * every cell the surface passes, one quad for every grid edge it crosses. Remesh and Skin say where the
 * surface crosses the edges.
 */

const CELL = 2097152;

/**
 * For every way the eight corners of a cell can lie inside (bit) or outside: null, or the outer corners of
 * which one has to come inside, because the body touches itself there only in an edge or a corner. A skin
 * around such a place would have edges with four faces.
 */
const TOUCHING: (number[] | null)[] = Array.from({ length: 256 }, (_, mask) => {
  const inside = (c: number): boolean => ((mask >> c) & 1) === 1;
  for (const [a, b] of [
    [1, 2],
    [2, 4],
    [4, 1],
  ])
    for (const c of [0, 7 - a - b]) {
      const [p, q, r, s] = [c, c + a, c + a + b, c + b];
      if (inside(p) && inside(r) && !inside(q) && !inside(s)) return [q, s];
      if (!inside(p) && !inside(r) && inside(q) && inside(s)) return [p, r];
    }
  const outer = [0, 1, 2, 3, 4, 5, 6, 7].filter((c) => !inside(c));
  for (let c = 0; c < 4; c++) {
    const pair = (1 << c) | (1 << (7 - c));
    if (mask === pair || mask === 255 - pair) return outer;
  }
  return null;
});

/** The points of a grid, for `closeTouching`. */
export interface GridBody {
  inside(x: number, y: number, z: number): boolean;
  /** How near an outer point is to the body: the nearest is taken in. */
  distance(x: number, y: number, z: number): number;
  add(x: number, y: number, z: number): void;
}

/**
 * Takes points into the body until it touches itself nowhere only in an edge or a corner: then every edge of
 * its skin has two faces. `cells`: first corners (x, y, z, …) of the cells to look at.
 */
export function closeTouching(body: GridBody, cells: number[]): void {
  while (cells.length) {
    const z = cells.pop()!;
    const y = cells.pop()!;
    const x = cells.pop()!;
    for (;;) {
      let mask = 0;
      for (let c = 0; c < 8; c++)
        if (body.inside(x + (c & 1), y + ((c >> 1) & 1), z + (c >> 2))) mask |= 1 << c;
      const outer = TOUCHING[mask];
      if (!outer) break;
      let best = outer[0];
      let least = Infinity;
      for (const c of outer) {
        const d = body.distance(x + (c & 1), y + ((c >> 1) & 1), z + (c >> 2));
        if (d < least) [best, least] = [c, d];
      }
      const p = [x + (best & 1), y + ((best >> 1) & 1), z + (best >> 2)];
      body.add(p[0], p[1], p[2]);
      for (let c = 0; c < 8; c++) cells.push(p[0] - (c & 1), p[1] - ((c >> 1) & 1), p[2] - (c >> 2));
    }
  }
}

export class SurfaceNet {
  private readonly cells = new Map<number, number>();
  /** Per vertex: sum of the crossings (3), their number, and for corners the normals' equations (9). */
  private sums: number[] = [];
  private qef: number[] = [];
  private quads: number[][] = [];
  private mats: number[] = [];

  constructor(
    private readonly origin: Vec3,
    private readonly step: number,
    /** Put vertices into corners that the normals of the crossings form. */
    private readonly sharp = false,
  ) {}

  private cell(x: number, y: number, z: number, p: Vec3, n: Vec3 | null): number {
    // (cells begin at −1)
    const k = (x + 1) * CELL * 2 ** 10 + (y + 1) * CELL + (z + 1);
    let v = this.cells.get(k);
    if (v === undefined) {
      v = this.sums.length / 7;
      this.cells.set(k, v);
      this.sums.push(0, 0, 0, 0, x, y, z);
      if (this.sharp) this.qef.push(0, 0, 0, 0, 0, 0, 0, 0, 0);
    }
    const s = this.sums;
    s[v * 7] += p[0];
    s[v * 7 + 1] += p[1];
    s[v * 7 + 2] += p[2];
    s[v * 7 + 3]++;
    if (this.sharp && n) {
      const q = this.qef;
      const i = v * 9;
      const d = n[0] * p[0] + n[1] * p[1] + n[2] * p[2];
      q[i] += n[0] * n[0];
      q[i + 1] += n[0] * n[1];
      q[i + 2] += n[0] * n[2];
      q[i + 3] += n[1] * n[1];
      q[i + 4] += n[1] * n[2];
      q[i + 5] += n[2] * n[2];
      q[i + 6] += n[0] * d;
      q[i + 7] += n[1] * d;
      q[i + 8] += n[2] * d;
    }
    return v;
  }

  /**
   * The surface crosses the edge of the grid from point (x, y, z) along `axis` at `p`; `out`: the far end
   * is the outer one.
   */
  cross(
    x: number,
    y: number,
    z: number,
    axis: 0 | 1 | 2,
    p: Vec3,
    out: boolean,
    n: Vec3 | null,
    mat: number,
  ): void {
    const at = [x, y, z];
    const b = (axis + 1) % 3;
    const c = (axis + 2) % 3;
    const v = [
      [-1, -1],
      [0, -1],
      [0, 0],
      [-1, 0],
    ].map(([i, j]) => {
      const q = [at[0], at[1], at[2]];
      q[b] += i;
      q[c] += j;
      return this.cell(q[0], q[1], q[2], p, n);
    });
    this.quads.push(out ? v : v.reverse());
    this.mats.push(mat);
  }

  get faces(): number {
    return this.quads.length;
  }

  build(smoothShade: boolean): MeshData {
    const n = this.sums.length / 7;
    const positions = new Array<number>(n * 3);
    const h = this.step;
    for (let v = 0; v < n; v++) {
      const s = this.sums;
      const count = s[v * 7 + 3];
      const mean: Vec3 = [s[v * 7] / count, s[v * 7 + 1] / count, s[v * 7 + 2] / count];
      const p = this.sharp ? this.corner(v, mean) : mean;
      for (let k = 0; k < 3; k++) {
        const lo = this.origin[k] + s[v * 7 + 4 + k] * h;
        positions[v * 3 + k] = Math.min(lo + h, Math.max(lo, p[k]));
      }
    }
    return createMesh({
      positions,
      faces: this.quads,
      faceMaterials: this.mats,
      faceSmooth: this.quads.map(() => smoothShade),
    });
  }

  /** The point nearest to all planes through the crossings; where they do not say, near their mean. */
  private corner(v: number, mean: Vec3): Vec3 {
    const q = this.qef;
    const i = v * 9;
    const soft = 0.03;
    const a = [q[i] + soft, q[i + 1], q[i + 2], q[i + 3] + soft, q[i + 4], q[i + 5] + soft];
    const r = [q[i + 6] + soft * mean[0], q[i + 7] + soft * mean[1], q[i + 8] + soft * mean[2]];
    const c0 = a[3] * a[5] - a[4] * a[4];
    const c1 = a[2] * a[4] - a[1] * a[5];
    const c2 = a[1] * a[4] - a[2] * a[3];
    const det = a[0] * c0 + a[1] * c1 + a[2] * c2;
    if (!(Math.abs(det) > 1e-12)) return mean;
    const c3 = a[0] * a[5] - a[2] * a[2];
    const c4 = a[1] * a[2] - a[0] * a[4];
    const c5 = a[0] * a[3] - a[1] * a[1];
    return [
      (c0 * r[0] + c1 * r[1] + c2 * r[2]) / det,
      (c1 * r[0] + c3 * r[1] + c4 * r[2]) / det,
      (c2 * r[0] + c4 * r[1] + c5 * r[2]) / det,
    ];
  }
}
