import { SET_KINDS } from '../src/sets';
import { buildProp } from '../src/sets/props';
import { smoothLine } from '../src/sets/site';
import { blocksView, placeVertices } from '../src/sets/views';
import type { SetPlan } from '../src/sets/types';

/** Every kind with every variant. */
export const ALL_VARIANTS = Object.values(SET_KINDS).flatMap((k) =>
  Object.keys(k.variants).map((variant) => ({ kind: k.id, variant })),
);

/** Height of the plan's ground at a place (null: no ground there), by cells of its faces. */
export function groundOf(plan: SetPlan): (x: number, y: number) => number | null {
  const s = { positions: [] as number[], faces: [] as number[][] };
  for (const q of plan.surfaces)
    if (q.key === 'ground' || q.key === 'floor' || q.key === 'pavement') {
      const from = s.positions.length / 3;
      for (const v of q.positions) s.positions.push(v);
      for (const f of q.faces) s.faces.push(f.map((v) => v + from));
    }
  const P = s.positions;
  const cell = 2;
  const cells = new Map<string, number[][]>();
  for (const f of s.faces)
    for (let k = 1; k + 1 < f.length; k++) {
      const t = [f[0], f[k], f[k + 1]];
      const xs = t.map((i) => P[i * 3]);
      const ys = t.map((i) => P[i * 3 + 1]);
      if (Math.min(...xs) > 130 || Math.max(...xs) < -130 || Math.min(...ys) > 130 || Math.max(...ys) < -130)
        continue;
      for (let i = Math.floor(Math.min(...xs) / cell); i <= Math.floor(Math.max(...xs) / cell); i++)
        for (let j = Math.floor(Math.min(...ys) / cell); j <= Math.floor(Math.max(...ys) / cell); j++) {
          const key = `${i},${j}`;
          const list = cells.get(key);
          if (list) list.push(t);
          else cells.set(key, [t]);
        }
    }
  return (x, y) => {
    let best: number | null = null;
    for (const [a, b, c] of cells.get(`${Math.floor(x / cell)},${Math.floor(y / cell)}`) ?? []) {
      const [ax, ay, az] = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]];
      const [ux, uy, uz] = [P[b * 3] - ax, P[b * 3 + 1] - ay, P[b * 3 + 2] - az];
      const [vx, vy, vz] = [P[c * 3] - ax, P[c * 3 + 1] - ay, P[c * 3 + 2] - az];
      const det = ux * vy - uy * vx;
      if (Math.abs(det) < 1e-12) continue;
      const u = ((x - ax) * vy - (y - ay) * vx) / det;
      const v = (ux * (y - ay) - uy * (x - ax)) / det;
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
      const z = az + u * uz + v * vz;
      if (best === null || z > best) best = z;
    }
    return best;
  };
}

/** Pieces with a corner in the body of somebody who stands on a mark: from the shins to the head. */
export function onMarks(plan: SetPlan): string[] {
  const out: string[] = [];
  const marks = plan.spots.filter((s) => s.kind === 'mark' && (s.radius ?? 0) > 0);
  for (const p of plan.pieces) {
    // light in the air: one walks through it
    if (p.model === 'light_beam' || p.model === 'sun_rays') continue;
    const reach = marks.filter((m) => Math.hypot(p.at[0] - m.at[0], p.at[1] - m.at[1]) < 14);
    if (!reach.length) continue;
    for (const v of placeVertices(p))
      for (const m of reach) {
        const r = Math.min(m.radius!, 0.35);
        if (v[2] < m.at[2] + 0.22 || v[2] > m.at[2] + 1.75) continue;
        if (Math.hypot(v[0] - m.at[0], v[1] - m.at[1]) < r) out.push(`${p.key} on ${m.name}`);
      }
  }
  return [...new Set(out)];
}

/** Pieces in the way of somebody who walks along the middle of a path or a road. */
export function onWays(plan: SetPlan): string[] {
  const out: string[] = [];
  const ground = groundOf(plan);
  const [hx, hy] = [plan.size[0] * 0.6, plan.size[1] * 0.6];
  for (const w of plan.ways) {
    if (w.kind !== 'path' && w.kind !== 'road') continue;
    const line = smoothLine(w.points, 0.4).filter(([x, y]) => Math.abs(x) < hx && Math.abs(y) < hy);
    const r = Math.min(0.35, w.width * 0.35);
    for (const p of plan.pieces) {
      if (p.layer === 'backdrop') continue;
      const near = line.filter(([x, y]) => Math.hypot(x - p.at[0], y - p.at[1]) < 14);
      if (!near.length) continue;
      for (const v of placeVertices(p))
        for (const [x, y] of near) {
          if (Math.hypot(v[0] - x, v[1] - y) >= r) continue;
          const z = ground(x, y);
          if (z !== null && v[2] > z + 0.3 && v[2] < z + 1.7) out.push(`${p.key} on ${w.key}`);
        }
    }
  }
  return [...new Set(out)];
}

/** Things that stand on others, hang, float on water or belong up in the air. */
const NOT_ON_GROUND =
  /^(windmill_sails|hung_flat|truss.*|stage_lamp|light_beam|seats|asteroid|planet|captain_seat|mine_cart|frame|fish_school|jellyfish|bubbles|hanging_stone|sun_rays|throne|banner|torch|pier.*|tower_door|beam|quay|buoy|rowing_boat|bunting|line|laundry|cloud|bridge|landing_stage|boat|.*_light|thing|cup|.*sign.*|creeper)/;

/** Pieces whose foot hangs in the air: how far, in metres. */
export function floating(plan: SetPlan): string[] {
  const ground = groundOf(plan);
  const out: string[] = [];
  for (const p of plan.pieces) {
    if (NOT_ON_GROUND.test(p.key) || p.layer === 'backdrop') continue;
    const vs = placeVertices(p);
    const low = vs.reduce((m, v) => Math.min(m, v[2]), Infinity);
    // the corners it stands on: the lowest four centimetres
    let gap = Infinity;
    let worst = -Infinity;
    for (const v of vs) {
      if (v[2] > low + 0.04) continue;
      const z = ground(v[0], v[1]);
      if (z === null) continue;
      gap = Math.min(gap, v[2] - z);
      worst = Math.max(worst, v[2] - z);
    }
    if (gap > 0.03 && gap < Infinity) out.push(`${p.key} ${gap.toFixed(2)}`);
    else if (worst > 0.12) out.push(`${p.key} partly ${worst.toFixed(2)}`);
  }
  return out;
}

/** Pieces a camera spot stands in, or that hide much of its picture from close by. */
export function inViews(plan: SetPlan): string[] {
  const out: string[] = [];
  const cameras = plan.spots.filter((s) => s.kind === 'camera' && s.look);
  for (const p of plan.pieces) {
    if (p.layer === 'backdrop') continue;
    const vs = placeVertices(p);
    const { mesh } = buildProp(p.model, p.params);
    for (const s of cameras) if (blocksView(s, vs, mesh.faces)) out.push(`${p.key} before ${s.name}`);
  }
  return out;
}

/**
 * Pieces of a room that hang in the air: they reach neither the floor, nor the top of another piece, nor
 * a wall or the roof.
 */
export function unsupported(plan: SetPlan): string[] {
  const near = 0.035;
  type Box = { lo: number[]; hi: number[] };
  const things = plan.pieces
    .filter((p) => p.layer !== 'backdrop')
    .map((p) => {
      const vs = placeVertices(p);
      const box: Box = { lo: [0, 1, 2].map(() => Infinity), hi: [0, 1, 2].map(() => -Infinity) };
      for (const v of vs)
        for (let k = 0; k < 3; k++) {
          box.lo[k] = Math.min(box.lo[k], v[k]);
          box.hi[k] = Math.max(box.hi[k], v[k]);
        }
      return { p, vs, faces: buildProp(p.model, p.params).mesh.faces, ...box };
    });
  // walls, roofs, stairs and shelves that belong to the room
  const solid: { vs: number[][]; faces: readonly number[][] }[] = plan.surfaces.map((s) => ({
    vs: Array.from({ length: s.positions.length / 3 }, (_, i) =>
      [0, 1, 2].map((k) => s.positions[i * 3 + k]),
    ),
    faces: s.faces,
  }));
  const touches = (v: readonly number[], vs: readonly (readonly number[])[], faces: readonly number[][]) =>
    faces.some((f) => {
      const c = f.map((i) => vs[i]);
      return [0, 1, 2].every((k) => {
        let lo = Infinity;
        let hi = -Infinity;
        for (const q of c) {
          lo = Math.min(lo, q[k]);
          hi = Math.max(hi, q[k]);
        }
        return v[k] > lo - near && v[k] < hi + near;
      });
    });
  const out: string[] = [];
  for (const t of things) {
    if (t.lo[2] < near) continue;
    const others = [
      ...solid,
      ...things.filter(
        (q) => q !== t && [0, 1, 2].every((k) => q.lo[k] < t.hi[k] + near && q.hi[k] > t.lo[k] - near),
      ),
    ];
    // its corners at the edges of its box are enough to ask about
    const edge = t.vs.filter((v) => [0, 1, 2].some((k) => v[k] < t.lo[k] + 0.02 || v[k] > t.hi[k] - 0.02));
    if (!edge.some((v) => others.some((q) => touches(v, q.vs, q.faces))))
      out.push(`${t.p.key} at ${t.lo[2].toFixed(2)}`);
  }
  return out;
}
