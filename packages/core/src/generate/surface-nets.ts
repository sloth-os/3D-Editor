import type { Vec3 } from '../math/types';

/*
 * Quad surfaces of signed fields (dual surface nets). Where marching cubes puts triangles inside
 * the cells of a grid, the dual surface puts one vertex into every cell the surface passes (one per
 * sheet, when several pass through a cell) and a quad across every grid edge it crosses: even quads
 * of about the cell's size, which bend well under a skeleton. The vertices are then moved onto the
 * field's own surface and spread evenly along it. The result is closed wherever the field is
 * positive on the grid's border, every edge lies between exactly two quads, and it depends on
 * nothing but the field and the grid.
 */

/** A signed field: negative inside, positive outside, about a distance (m) near its zero surface. */
export type SignedField = (x: number, y: number, z: number) => number;

/** A signed field that can give a cheaper version of itself for a small region. */
export interface LocalField {
  value: SignedField;
  /** The same values within `r` of the point (x, y, z). */
  near?(x: number, y: number, z: number, r: number): SignedField;
}

export interface QuadSurface {
  /** x, y, z of every vertex. */
  positions: number[];
  /** Four vertices per quad, counter-clockwise seen from outside. */
  quads: number[][];
}

export interface SurfaceNetOptions {
  /** The box the surface lies in; the field must be positive on its border for a closed surface. */
  min: Readonly<Vec3>;
  max: Readonly<Vec3>;
  /** Size of the grid's cells, about the size of the quads (m). */
  cell: number;
  /** Rounds of even spreading along the surface (default 4). */
  relax?: number;
  /** The most the field changes per metre (default 2): regions farther than this allows are skipped. */
  slope?: number;
}

/** Cells per side of the blocks that are skipped when the surface cannot reach them. */
const BLOCK = 4;
/** Shifts of the grid (cells) tried in turn when four quads meet in one edge. */
const SHIFTS = [0, 0.37, 0.61, 0.19, 0.83];

// cube corner c = x + 2y + 4z; edges along x (by y + 2z), y (by x + 2z), z (by x + 2y)
const EDGES: readonly (readonly [number, number])[] = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7],
  [0, 2],
  [1, 3],
  [4, 6],
  [5, 7],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];
const EDGE_OF: number[][] = Array.from({ length: 8 }, () => new Array<number>(8).fill(-1));
EDGES.forEach(([a, b], e) => {
  EDGE_OF[a][b] = e;
  EDGE_OF[b][a] = e;
});
/** The cube's faces as corner loops. */
const FACES: readonly (readonly number[])[] = [
  [0, 4, 6, 2],
  [1, 3, 7, 5],
  [0, 1, 5, 4],
  [2, 6, 7, 3],
  [0, 2, 3, 1],
  [4, 5, 7, 6],
];

/** The quad surface where `field` is zero. */
export function surfaceNet(field: LocalField, o: SurfaceNetOptions): QuadSurface {
  let best: QuadSurface | null = null;
  for (const shift of SHIFTS) {
    const s = extract(field, o, shift);
    best ??= s;
    if (isManifold(s)) {
      best = s;
      break;
    }
  }
  const surface = best!;
  settle(field, surface, o.cell, o.relax ?? 4);
  return surface;
}

function extract(field: LocalField, o: SurfaceNetOptions, shift: number): QuadSurface {
  const { cell } = o;
  const lo = o.min.map((v) => v - shift * cell) as Vec3;
  const n = [0, 1, 2].map((k) => Math.max(1, Math.ceil((o.max[k] - lo[k]) / cell)));
  const [nx, ny, nz] = n;
  const sx = nx + 1;
  const sxy = sx * (ny + 1);
  const values = new Float32Array(sxy * (nz + 1)).fill(Number.NaN);
  const slope = o.slope ?? 2;
  // blocks the surface may pass are sampled, the others take the sign of their middle
  const half = (Math.sqrt(3) * BLOCK * cell) / 2;
  const signs: { i: number; j: number; k: number; v: number }[] = [];
  for (let k = 0; k < nz; k += BLOCK)
    for (let j = 0; j < ny; j += BLOCK)
      for (let i = 0; i < nx; i += BLOCK) {
        const x = lo[0] + (i + BLOCK / 2) * cell;
        const y = lo[1] + (j + BLOCK / 2) * cell;
        const z = lo[2] + (k + BLOCK / 2) * cell;
        const mid = field.value(x, y, z);
        if (Math.abs(mid) > slope * half) {
          signs.push({ i, j, k, v: mid < 0 ? -1 : 1 });
          continue;
        }
        const f = field.near ? field.near(x, y, z, half) : field.value;
        for (let c = k; c <= Math.min(nz, k + BLOCK); c++)
          for (let b = j; b <= Math.min(ny, j + BLOCK); b++)
            for (let a = i; a <= Math.min(nx, i + BLOCK); a++) {
              const at = a + sx * b + sxy * c;
              if (Number.isNaN(values[at]))
                values[at] = f(lo[0] + a * cell, lo[1] + b * cell, lo[2] + c * cell);
            }
      }
  for (const { i, j, k, v } of signs)
    for (let c = k; c <= Math.min(nz, k + BLOCK); c++)
      for (let b = j; b <= Math.min(ny, j + BLOCK); b++)
        for (let a = i; a <= Math.min(nx, i + BLOCK); a++) {
          const at = a + sx * b + sxy * c;
          if (Number.isNaN(values[at])) values[at] = v;
        }

  // one vertex per sheet of the surface in a cell: the crossed edges joined across the cell's faces
  const positions: number[] = [];
  const cellOf = new Int32Array(nx * ny * nz).fill(-1);
  /** Per cell the surface passes: the vertex each of its twelve edges belongs to. */
  const edgeVertex: number[] = [];
  const val = new Float64Array(8);
  const sheet = new Int32Array(12);
  const root = (e: number): number => {
    while (sheet[e] !== e) e = sheet[e];
    return e;
  };
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          val[c] = values[i + (c & 1) + sx * (j + ((c >> 1) & 1)) + sxy * (k + (c >> 2))];
          if (val[c] < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        for (let e = 0; e < 12; e++) sheet[e] = e;
        for (const face of FACES) {
          const inside = face.map((c) => (mask >> c) & 1);
          let crossings = 0;
          for (let m = 0; m < 4; m++) if (inside[m] !== inside[(m + 1) & 3]) crossings++;
          if (crossings === 0) continue;
          const edge = (m: number) => EDGE_OF[face[m & 3]][face[(m + 1) & 3]];
          const join = (a: number, b: number) => {
            sheet[root(a)] = root(b);
          };
          if (crossings === 2) {
            const crossed: number[] = [];
            for (let m = 0; m < 4; m++) if (inside[m] !== inside[(m + 1) & 3]) crossed.push(edge(m));
            join(crossed[0], crossed[1]);
          } else {
            // two sheets or one: the face's middle decides, the same for both cells it lies between
            const middle = (val[face[0]] + val[face[1]] + val[face[2]] + val[face[3]]) / 4;
            const alone = middle >= 0 ? 1 : 0;
            for (let m = 0; m < 4; m++) if (inside[m] === alone) join(edge(m + 3), edge(m));
          }
        }
        cellOf[i + nx * (j + ny * k)] = edgeVertex.length / 12;
        const base = edgeVertex.length;
        for (let e = 0; e < 12; e++) edgeVertex.push(-1);
        const at = new Map<number, { x: number; y: number; z: number; n: number; id: number }>();
        for (let e = 0; e < 12; e++) {
          const [a, b] = EDGES[e];
          if (((mask >> a) & 1) === ((mask >> b) & 1)) continue;
          const t = val[a] / (val[a] - val[b]);
          const r = root(e);
          let s = at.get(r);
          if (!s) {
            at.set(r, (s = { x: 0, y: 0, z: 0, n: 0, id: positions.length / 3 }));
            positions.push(0, 0, 0);
          }
          s.x += (a & 1) + t * ((b & 1) - (a & 1));
          s.y += ((a >> 1) & 1) + t * (((b >> 1) & 1) - ((a >> 1) & 1));
          s.z += (a >> 2) + t * ((b >> 2) - (a >> 2));
          s.n++;
          edgeVertex[base + e] = s.id;
        }
        for (const s of at.values()) {
          positions[s.id * 3] = lo[0] + (i + s.x / s.n) * cell;
          positions[s.id * 3 + 1] = lo[1] + (j + s.y / s.n) * cell;
          positions[s.id * 3 + 2] = lo[2] + (k + s.z / s.n) * cell;
        }
      }

  const quads: number[][] = [];
  const vertexAt = (i: number, j: number, k: number, e: number): number => {
    const c = cellOf[i + nx * (j + ny * k)];
    return c < 0 ? -1 : edgeVertex[c * 12 + e];
  };
  const quad = (a: number, b: number, c: number, d: number, inside: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    quads.push(inside ? [a, b, c, d] : [a, d, c, b]);
  };
  for (let k = 0; k <= nz; k++)
    for (let j = 0; j <= ny; j++)
      for (let i = 0; i <= nx; i++) {
        const at = i + sx * j + sxy * k;
        const s = values[at] < 0;
        if (i < nx && j > 0 && j < ny && k > 0 && k < nz && s !== values[at + 1] < 0)
          quad(
            vertexAt(i, j - 1, k - 1, 3),
            vertexAt(i, j, k - 1, 2),
            vertexAt(i, j, k, 0),
            vertexAt(i, j - 1, k, 1),
            s,
          );
        if (j < ny && i > 0 && i < nx && k > 0 && k < nz && s !== values[at + sx] < 0)
          quad(
            vertexAt(i - 1, j, k - 1, 7),
            vertexAt(i - 1, j, k, 5),
            vertexAt(i, j, k, 4),
            vertexAt(i, j, k - 1, 6),
            s,
          );
        if (k < nz && i > 0 && i < nx && j > 0 && j < ny && s !== values[at + sxy] < 0)
          quad(
            vertexAt(i - 1, j - 1, k, 11),
            vertexAt(i, j - 1, k, 10),
            vertexAt(i, j, k, 8),
            vertexAt(i - 1, j, k, 9),
            s,
          );
      }
  return { positions, quads };
}

/** Whether every edge of the quads lies between at most two of them. */
function isManifold(s: QuadSurface): boolean {
  const n = s.positions.length / 3;
  const seen = new Map<number, number>();
  for (const q of s.quads)
    for (let i = 0; i < 4; i++) {
      const a = q[i];
      const b = q[(i + 1) & 3];
      const key = a < b ? a * n + b : b * n + a;
      const c = (seen.get(key) ?? 0) + 1;
      if (c > 2) return false;
      seen.set(key, c);
    }
  return true;
}

/** Vertices joined by an edge to each vertex (CSR): those of v are list[start[v]] … list[start[v + 1] − 1]. */
export interface VertexLinks {
  start: Int32Array;
  list: Int32Array;
}

/** The edge neighbours of the vertices of a polygon surface, each once, ascending. */
export function vertexLinks(count: number, faces: readonly (readonly number[])[]): VertexLinks {
  const sets: number[][] = Array.from({ length: count }, () => []);
  const add = (a: number, b: number) => {
    if (!sets[a].includes(b)) sets[a].push(b);
  };
  for (const f of faces)
    for (let i = 0; i < f.length; i++) {
      const a = f[i];
      const b = f[(i + 1) % f.length];
      add(a, b);
      add(b, a);
    }
  const start = new Int32Array(count + 1);
  for (let v = 0; v < count; v++) start[v + 1] = start[v] + sets[v].length;
  const list = new Int32Array(start[count]);
  sets.forEach((s, v) =>
    list.set(
      s.sort((a, b) => a - b),
      start[v],
    ),
  );
  return { start, list };
}

/** The gradient of a field at a point (central differences over `h`). */
export function fieldGradient(f: SignedField, x: number, y: number, z: number, h: number): Vec3 {
  return [
    (f(x + h, y, z) - f(x - h, y, z)) / (2 * h),
    (f(x, y + h, z) - f(x, y - h, z)) / (2 * h),
    (f(x, y, z + h) - f(x, y, z - h)) / (2 * h),
  ];
}

/** A point moved onto the zero surface of a field (Newton steps, each at most `reach` long). */
export function projectToField(f: SignedField, p: Readonly<Vec3>, h: number, reach: number, steps = 3): Vec3 {
  const q: Vec3 = [p[0], p[1], p[2]];
  for (let s = 0; s < steps; s++) {
    const d = f(q[0], q[1], q[2]);
    const g = fieldGradient(f, q[0], q[1], q[2], h);
    const l2 = g[0] * g[0] + g[1] * g[1] + g[2] * g[2];
    if (!(l2 > 1e-12)) break;
    const k = d / l2;
    const step = Math.abs(k) * Math.sqrt(l2);
    const c = step > reach ? reach / step : 1;
    q[0] -= g[0] * k * c;
    q[1] -= g[1] * k * c;
    q[2] -= g[2] * k * c;
    if (step < 1e-7) break;
  }
  return q;
}

/** Moves the vertices onto the field's surface and spreads them evenly along it. */
function settle(field: LocalField, s: QuadSurface, cell: number, rounds: number): void {
  const p = s.positions;
  const n = p.length / 3;
  const h = 0.02 * cell;
  const reach = 0.75 * cell;
  const links = vertexLinks(n, s.quads);
  // each vertex stays within a cell or two of where it starts: the field near there is enough
  const local: SignedField[] = [];
  for (let v = 0; v < n; v++) {
    const [x, y, z] = [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]];
    local.push(field.near ? field.near(x, y, z, 3 * cell) : field.value);
    const q = projectToField(local[v], [x, y, z], h, reach);
    p[v * 3] = q[0];
    p[v * 3 + 1] = q[1];
    p[v * 3 + 2] = q[2];
  }
  const next = new Float64Array(p.length);
  for (let r = 0; r < rounds; r++) {
    for (let v = 0; v < n; v++) {
      const [x, y, z] = [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]];
      const a = links.start[v];
      const b = links.start[v + 1];
      let mx = 0;
      let my = 0;
      let mz = 0;
      for (let i = a; i < b; i++) {
        const w = links.list[i] * 3;
        mx += p[w];
        my += p[w + 1];
        mz += p[w + 2];
      }
      const c = Math.max(1, b - a);
      const d: Vec3 = [mx / c - x, my / c - y, mz / c - z];
      const g = fieldGradient(local[v], x, y, z, h);
      const l2 = g[0] * g[0] + g[1] * g[1] + g[2] * g[2] || 1;
      const out = (d[0] * g[0] + d[1] * g[1] + d[2] * g[2]) / l2;
      const q = projectToField(
        local[v],
        [x + 0.6 * (d[0] - out * g[0]), y + 0.6 * (d[1] - out * g[1]), z + 0.6 * (d[2] - out * g[2])],
        h,
        reach,
        1,
      );
      next[v * 3] = q[0];
      next[v * 3 + 1] = q[1];
      next[v * 3 + 2] = q[2];
    }
    for (let i = 0; i < p.length; i++) p[i] = next[i];
  }
}
