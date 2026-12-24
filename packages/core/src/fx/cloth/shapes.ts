import type { Vec3 } from '../../math/types';
import type { VertexGroupData } from '../../doc/types';
import type { MeshData } from '../../mesh/types';

/*
 * Sheets that become cloth: flags, curtains, sails, washing on a line. Upright ones stand in the plane XZ, their
 * top at z = 0; lying ones in the plane XY.
 */

/** A vertex group of these weights. */
export const groupOf = (name: string, weights: ArrayLike<number>): VertexGroupData => ({
  name,
  weights: new Uint8Array(Float32Array.from(weights).buffer),
});

export interface Sheet {
  mesh: MeshData;
  /** How firmly each point is held (0…1). */
  held: number[];
}

const meshOf = (
  positions: number[],
  faces: number[][],
  uvs: number[][] | null,
  materials: number[],
): MeshData => ({
  positions,
  faces,
  faceMaterials: materials,
  faceSmooth: faces.map(() => true),
  uvs: uvs && faces.map((f) => f.flatMap((i) => uvs[i])),
  colors: null,
  edgeAttrs: {},
  looseEdges: [],
});

/** A sheet of `nx` × `ny` faces: `place` gives a point for u (left to right) and v (top to bottom), 0…1. */
export function sheet(
  nx: number,
  ny: number,
  place: (u: number, v: number) => Vec3,
  held: (u: number, v: number) => number,
): Sheet {
  const positions: number[] = [];
  const uvs: number[][] = [];
  const pins: number[] = [];
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) {
      const [u, v] = [i / nx, j / ny];
      positions.push(...place(u, v));
      uvs.push([u, 1 - v]);
      pins.push(held(u, v));
    }
  const faces: number[][] = [];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      faces.push([a, a + nx + 1, a + nx + 2, a + 1]);
    }
  return {
    mesh: meshOf(
      positions,
      faces,
      uvs,
      faces.map(() => 0),
    ),
    held: pins,
  };
}

/** Several sheets as one mesh; each may have its own material slot. */
export function joined(sheets: readonly { sheet: Sheet; material: number }[]): Sheet {
  const positions: number[] = [];
  const faces: number[][] = [];
  const uvs: number[][] = [];
  const materials: number[] = [];
  const held: number[] = [];
  for (const { sheet: s, material } of sheets) {
    const base = positions.length / 3;
    for (const v of s.mesh.positions) positions.push(v);
    for (const f of s.mesh.faces) faces.push(f.map((i) => i + base));
    for (const v of s.mesh.uvs ?? []) uvs.push(v);
    for (const f of s.mesh.faces) materials.push(f.length ? material : 0);
    held.push(...s.held);
  }
  return { mesh: { ...meshOf(positions, faces, null, materials), uvs }, held };
}

/** Faces along a length, about `size` each, between 2 and `most`. */
export const parts = (length: number, size: number, most = 90): number =>
  Math.max(2, Math.min(most, Math.round(length / size)));

const e = 1e-6;

/** A flag that flies from its left side; `tail`: cut into two points. */
export function flagSheet(w: number, h: number, size: number, tail = false): Sheet {
  return sheet(
    parts(w, size),
    parts(h, size),
    (u, v) => [u * w * (tail ? 1 - 0.28 * u * (1 - Math.abs(2 * v - 1)) : 1), 0, -v * h],
    (u) => (u <= e ? 1 : 0),
  );
}

/** A curtain gathered to `w` metres with `folds` folds, or a plain hanging (0). */
export function curtainSheet(w: number, h: number, size: number, folds: number, fullness: number): Sheet {
  const n = folds > 0 ? Math.min(160, folds * 10) : parts(w, size);
  // depth of a fold that takes up the wanted width of cloth
  const depth = folds > 0 ? (w / folds) * 0.32 * fullness : 0;
  return sheet(
    n,
    parts(h, size),
    (u, v) => [
      u * w - w / 2,
      depth * Math.sin(u * folds * 2 * Math.PI) * (1 + 0.25 * v * Math.sin(u * 13.1)),
      -v * h,
    ],
    (_u, v) => (v <= e ? 1 : 0),
  );
}

/** A square sail on its yard, held by the yard and the two lower corners, or a three-cornered one on its mast. */
export function sailSheet(w: number, h: number, size: number, square: boolean): Sheet {
  const [nx, ny] = [parts(w, size), parts(h, size)];
  if (square)
    return sheet(
      nx,
      ny,
      (u, v) => [u * w - w / 2, 0.12 * h * Math.sin(Math.PI * v) * Math.sin(Math.PI * u), -v * h],
      (u, v) => (v <= e || (v >= 1 - e && (u <= e || u >= 1 - e)) ? 1 : 0),
    );
  return sheet(
    nx,
    ny,
    (u, v) => [u * w * (0.04 + 0.96 * v), 0.07 * w * Math.sin(Math.PI * u) * Math.sin(Math.PI * v), -v * h],
    (u, v) => (u <= e || (v >= 1 - e && u >= 1 - e) ? 1 : 0),
  );
}

/** A flat sheet about the origin: a tablecloth, a blanket; `round`: a disc. */
export function flatSheet(w: number, d: number, size: number, round: boolean): Sheet {
  return sheet(
    parts(w, size),
    parts(d, size),
    (u, v) => {
      const [x, y] = [2 * u - 1, 1 - 2 * v];
      if (!round) return [(x * w) / 2, (y * d) / 2, 0];
      // the square's points on a disc
      const [px, py] = [x * Math.sqrt(1 - (y * y) / 2), y * Math.sqrt(1 - (x * x) / 2)];
      return [(px * w) / 2, (py * d) / 2, 0];
    },
    () => 0,
  );
}

export const WASHING = ['SHEET', 'TOWEL', 'SHIRT', 'TROUSERS'] as const;
export type Washing = (typeof WASHING)[number];
const WASHING_SIZE: Record<Washing, [number, number]> = {
  SHEET: [1.5, 1.3],
  TOWEL: [0.6, 0.95],
  SHIRT: [0.85, 0.7],
  TROUSERS: [0.44, 0.9],
};

/** A piece of washing about x = 0, hung up by its pegs. */
function piece(kind: Washing, size: number): { sheet: Sheet; width: number } {
  const [w, h] = WASHING_SIZE[kind];
  const pegs = kind === 'SHEET' ? [0.02, 0.35, 0.68, 0.98] : kind === 'SHIRT' ? [0.1, 0.9] : [0.06, 0.94];
  const nx = parts(w, size);
  const at = new Set(pegs.map((p) => Math.round(p * nx)));
  const s = sheet(
    nx,
    parts(h, size),
    (u, v) => [u * w - w / 2, 0.02 * Math.sin(u * 9 + v * 3), -v * h],
    (u, v) => (v <= e && at.has(Math.round(u * nx)) ? 1 : 0),
  );
  const m = s.mesh;
  const gone = (x: number, z: number): boolean => {
    const v = -z / h;
    const a = Math.abs(x) / (w / 2);
    // under the sleeves; between the legs
    if (kind === 'SHIRT') return v > 0.42 && a > 0.62;
    if (kind === 'TROUSERS') return v > 0.34 && a < 0.13;
    return false;
  };
  const keep = m.faces.map((f) => {
    const [x, z] = [0, 2].map((k) => f.reduce((n, i) => n + m.positions[i * 3 + k], 0) / f.length);
    return !gone(x, z);
  });
  if (keep.every(Boolean)) return { sheet: s, width: w };
  const used = new Map<number, number>();
  const positions: number[] = [];
  const held: number[] = [];
  const faces: number[][] = [];
  const uvs: number[][] = [];
  m.faces.forEach((f, q) => {
    if (!keep[q]) return;
    faces.push(
      f.map((i) => {
        let k = used.get(i);
        if (k === undefined) {
          used.set(i, (k = held.length));
          positions.push(m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]);
          held.push(s.held[i]);
        }
        return k;
      }),
    );
    uvs.push(m.uvs![q]);
  });
  return {
    sheet: {
      mesh: {
        ...meshOf(
          positions,
          faces,
          null,
          faces.map(() => 0),
        ),
        uvs,
      },
      held,
    },
    width: w,
  };
}

/** How deep a line of `length` metres hangs at a share `t` of it. */
export const lineSag = (length: number, t: number): number => 4 * 0.045 * length * t * (1 - t);

/** Washing on a line along +X from the origin to `length`. */
export function laundrySheet(length: number, pieces: readonly Washing[], size: number): Sheet {
  const made = pieces.map((k) => piece(k, size));
  const wide = made.reduce((n, m) => n + m.width, 0);
  const gap = Math.max(0.04, (length - wide) / (made.length + 1));
  let x = Math.max(0.05, (length - wide - gap * (made.length - 1)) / 2);
  return joined(
    made.map(({ sheet: s, width }, i) => {
      const mid = x + width / 2;
      x += width + gap;
      const p = s.mesh.positions.map((v, k) => (k % 3 === 0 ? v + mid : v));
      // each point as low as the line is over it
      for (let k = 0; k < p.length; k += 3)
        p[k + 2] -= lineSag(length, Math.min(1, Math.max(0, p[k] / length)));
      return { sheet: { mesh: { ...s.mesh, positions: p }, held: s.held }, material: i };
    }),
  );
}
