import { compose4 } from '../math/mat4';
import { transformPoint3 } from '../math/vec3';
import type { Mat4, Vec2, Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import type { BuildModel } from './own';
import { SKY_KEYS, type SetPiece, type SetPlan } from './types';

/*
 * Where there is something in a planned set, by the triangles of its pieces: whether a thing has floor or wood
 * under all of it, and nothing in its room.
 */

/** The matrix of a piece: about X, then Y, then Z, as its object is turned. */
export const pieceMatrix = (p: Pick<SetPiece, 'at' | 'yaw' | 'tilt' | 'scale'>): Mat4 =>
  compose4(
    [...p.at],
    [p.tilt?.[0] ?? 0, p.tilt?.[1] ?? 0, p.yaw],
    typeof p.scale === 'number' ? [p.scale, p.scale, p.scale] : p.scale,
  );

const CELL = 0.16;

/** The part of a polygon on one side of a height. */
function cut(poly: readonly Vec3[], z: number, above: boolean): Vec3[] {
  const out: Vec3[] = [];
  const inside = (p: Vec3): boolean => (above ? p[2] >= z : p[2] <= z);
  for (let i = 0; i < poly.length; i++) {
    const [a, b] = [poly[i], poly[(i + 1) % poly.length]];
    if (inside(a)) out.push(a);
    if (inside(a) !== inside(b)) {
      const t = (z - a[2]) / (b[2] - a[2]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, z]);
    }
  }
  return out;
}

/** Distance from a point to a polygon seen from above; 0 within it. */
function away(poly: readonly Vec3[], x: number, y: number): number {
  let best = Infinity;
  let [left, right] = [false, false];
  for (let i = 0; i < poly.length; i++) {
    const [a, b] = [poly[i], poly[(i + 1) % poly.length]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const side = dx * (y - a[1]) - dy * (x - a[0]);
    if (side > 0) left = true;
    else if (side < 0) right = true;
    const l = dx * dx + dy * dy;
    const t = l > 0 ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / l)) : 0;
    best = Math.min(best, Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y));
  }
  return poly.length > 2 && left !== right ? 0 : best;
}

export class PlanTouch {
  /** Nine numbers a triangle. */
  private readonly tris: number[] = [];
  private readonly owner: (string | null)[] = [];
  private readonly cells = new Map<number, number[]>();

  /** What lies within `half` of `at`, without the backdrop and the sky. */
  constructor(
    plan: Pick<SetPlan, 'surfaces' | 'pieces'>,
    build: BuildModel,
    private readonly at: Vec2,
    private readonly half: Vec2,
  ) {
    for (const s of plan.surfaces) {
      if (s.layer === 'backdrop' || SKY_KEYS.test(s.key) || /sea|water|lake|pond|foam/.test(s.key)) continue;
      this.put(s, null, null);
    }
    for (const p of plan.pieces) if (p.layer !== 'backdrop') this.add(p, build);
  }

  add(p: SetPiece, build: BuildModel): void {
    const b = build(p.model, p.params);
    const s = typeof p.scale === 'number' ? p.scale : Math.max(...p.scale);
    const r = s * Math.hypot(...[0, 1, 2].map((k) => Math.max(Math.abs(b.min[k]), Math.abs(b.max[k]))));
    if (
      Math.abs(p.at[0] - this.at[0]) > this.half[0] + r ||
      Math.abs(p.at[1] - this.at[1]) > this.half[1] + r
    )
      return;
    this.put(b.mesh, p.key, pieceMatrix(p));
  }

  /** Takes a piece out again. */
  remove(key: string): void {
    for (let i = 0; i < this.owner.length; i++) if (this.owner[i] === key) this.owner[i] = '';
  }

  private put(mesh: Pick<MeshData, 'positions' | 'faces'>, key: string | null, m: Mat4 | null): void {
    const P: Vec3[] = [];
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const q: Vec3 = [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]];
      P.push(m ? transformPoint3(m, q) : q);
    }
    const [x0, x1] = [this.at[0] - this.half[0], this.at[0] + this.half[0]];
    const [y0, y1] = [this.at[1] - this.half[1], this.at[1] + this.half[1]];
    for (const f of mesh.faces)
      for (let k = 1; k + 1 < f.length; k++) {
        const t = [P[f[0]], P[f[k]], P[f[k + 1]]];
        const lo = [0, 1].map((a) => Math.min(t[0][a], t[1][a], t[2][a]));
        const hi = [0, 1].map((a) => Math.max(t[0][a], t[1][a], t[2][a]));
        if (lo[0] > x1 || hi[0] < x0 || lo[1] > y1 || hi[1] < y0) continue;
        const id = this.owner.length;
        this.owner.push(key);
        this.tris.push(...t[0], ...t[1], ...t[2]);
        const cell = (v: number, from: number, n: number): number =>
          Math.min(n, Math.max(0, Math.floor((v - from) / CELL)));
        const [nx, ny] = [Math.ceil((x1 - x0) / CELL), Math.ceil((y1 - y0) / CELL)];
        for (let a = cell(lo[0], x0, nx); a <= cell(hi[0], x0, nx); a++)
          for (let b = cell(lo[1], y0, ny); b <= cell(hi[1], y0, ny); b++) {
            const c = this.cells.get(a * 8192 + b);
            if (c) c.push(id);
            else this.cells.set(a * 8192 + b, [id]);
          }
      }
  }

  private near(x: number, y: number, r: number): Set<number> {
    const out = new Set<number>();
    const cell = (v: number, k: 0 | 1): number => Math.floor((v - this.at[k] + this.half[k]) / CELL);
    for (let a = cell(x - r, 0); a <= cell(x + r, 0); a++)
      for (let b = cell(y - r, 1); b <= cell(y + r, 1); b++)
        for (const i of this.cells.get(a * 8192 + b) ?? []) out.add(i);
    return out;
  }

  /** The highest thing under a place, no higher than `z`; null: nothing. */
  under(x: number, y: number, z: number, but: ReadonlySet<string> = NONE): number | null {
    let best: number | null = null;
    const T = this.tris;
    for (const i of this.near(x, y, 0)) {
      if (this.without(i, but)) continue;
      const a = i * 9;
      const [ux, uy, vx, vy] = [T[a + 3] - T[a], T[a + 4] - T[a + 1], T[a + 6] - T[a], T[a + 7] - T[a + 1]];
      const det = ux * vy - uy * vx;
      if (Math.abs(det) < 1e-12) continue;
      const [dx, dy] = [x - T[a], y - T[a + 1]];
      const u = (dx * vy - dy * vx) / det;
      const v = (ux * dy - uy * dx) / det;
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
      const q = T[a + 2] + u * (T[a + 5] - T[a + 2]) + v * (T[a + 8] - T[a + 2]);
      if (q <= z && (best === null || q > best)) best = q;
    }
    return best;
  }

  /** Whether nothing reaches into an upright cylinder; `but`: keys of pieces that do not count. */
  free(x: number, y: number, r: number, z0: number, z1: number, but: ReadonlySet<string> = NONE): boolean {
    const T = this.tris;
    for (const i of this.near(x, y, r)) {
      if (this.without(i, but)) continue;
      const a = i * 9;
      if (Math.max(T[a + 2], T[a + 5], T[a + 8]) < z0 || Math.min(T[a + 2], T[a + 5], T[a + 8]) > z1)
        continue;
      const poly = cut(
        cut(
          [
            [T[a], T[a + 1], T[a + 2]],
            [T[a + 3], T[a + 4], T[a + 5]],
            [T[a + 6], T[a + 7], T[a + 8]],
          ],
          z0,
          true,
        ),
        z1,
        false,
      );
      if (poly.length && away(poly, x, y) < r) return false;
    }
    return true;
  }

  private without(i: number, but: ReadonlySet<string>): boolean {
    const key = this.owner[i];
    return key === '' || (key !== null && but.has(key));
  }

  /**
   * The height a round thing of radius `r` stands at when its middle is at (x, y): what is under all of it is level
   * to `give` metres. Null where it would stand over an edge, on a slope or on nothing.
   */
  stands(x: number, y: number, r: number, below: number, give = 0.004): number | null {
    const mid = this.under(x, y, below);
    if (mid === null) return null;
    let low = mid;
    for (const f of [0.5, 1])
      for (let k = 0; k < 8; k++) {
        const a = (Math.PI * (k + f)) / 4;
        const z = this.under(x + Math.cos(a) * r * f, y + Math.sin(a) * r * f, below);
        if (z === null || Math.abs(z - mid) > give) return null;
        low = Math.min(low, z);
      }
    return give > 0.01 ? low : mid;
  }
}

const NONE: ReadonlySet<string> = new Set();

/** How far a turned model goes down below its origin (m). */
export function lowest(
  mesh: Pick<MeshData, 'positions'>,
  p: Pick<SetPiece, 'yaw' | 'tilt' | 'scale'>,
): number {
  const m = pieceMatrix({ ...p, at: [0, 0, 0] });
  let low = Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3)
    low = Math.min(
      low,
      transformPoint3(m, [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]])[2],
    );
  return low;
}

/**
 * The lean about X of a chair that fell on its back: the two ends it lies on, its top and its legs, touch the floor
 * both.
 */
export function onItsBack(mesh: Pick<MeshData, 'positions'>): number {
  const P = mesh.positions;
  let high = 0;
  for (let i = 2; i < P.length; i += 3) high = Math.max(high, P[i]);
  let a = -Math.PI / 2;
  for (let n = 0; n < 6; n++) {
    // after the turn: along = height of the thing, down = what was behind it
    const ends = [
      { z: Infinity, y: 0 },
      { z: Infinity, y: 0 },
    ];
    for (let i = 0; i < P.length; i += 3) {
      const [y, z] = [P[i + 1], P[i + 2]];
      const at = { z: y * Math.sin(a) + z * Math.cos(a), y: y * Math.cos(a) - z * Math.sin(a) };
      const e = z > high * 0.55 ? 1 : 0;
      if (at.z < ends[e].z) ends[e] = at;
    }
    const d = Math.atan2(ends[1].z - ends[0].z, ends[1].y - ends[0].y);
    if (Math.abs(d) < 1e-4) break;
    a -= d;
  }
  return a;
}
