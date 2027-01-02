import type { BuildModel } from './own';
import type { Vec3 } from '../math/types';
import { cameraRotation, type Planner } from './planner';
import { buildProp, fitProp } from './props';
import type { SetPiece, SetSpot } from './types';

/*
 * The last look through every camera of a set: a bush or a branch close before the lens that fills
 * the picture goes away. The planners keep the middle of the views free by circles on the ground;
 * this looks at the meshes themselves.
 */

/** Rays over the picture, as shares of its half width and height; the first is its middle. */
const RAYS: readonly (readonly [number, number])[] = [
  [0, 0],
  ...[-0.66, -0.33, 0, 0.33, 0.66].flatMap((x) => [-0.5, 0, 0.5].map((y): [number, number] => [x, y])),
];

/** Corner i of a mesh of a piece, in the set. */
export function placeVertices(p: SetPiece, build: BuildModel = buildProp): Vec3[] {
  const { mesh } = build(p.model, fitProp(p.model, p.params));
  const s = typeof p.scale === 'number' ? [p.scale, p.scale, p.scale] : p.scale;
  const [tx, ty] = p.tilt ?? [0, 0];
  const [sx, cx, sy, cy] = [Math.sin(tx), Math.cos(tx), Math.sin(ty), Math.cos(ty)];
  const [sz, cz] = [Math.sin(p.yaw), Math.cos(p.yaw)];
  const out: Vec3[] = [];
  const P = mesh.positions;
  for (let i = 0; i < P.length; i += 3) {
    const [x, y, z] = [P[i] * s[0], P[i + 1] * s[1], P[i + 2] * s[2]];
    // about X, then Y, then Z
    const y1 = y * cx - z * sx;
    const z1 = y * sx + z * cx;
    const x2 = x * cy + z1 * sy;
    out.push([x2 * cz - y1 * sz + p.at[0], x2 * sz + y1 * cz + p.at[1], z1 * cy - x * sy + p.at[2]]);
  }
  return out;
}

/** Share of the way o → o + d at which a ray meets a triangle, or null. */
export function rayTriangle(o: Vec3, d: Vec3, a: Vec3, b: Vec3, c: Vec3): number | null {
  const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const [px, py, pz] = [d[1] * vz - d[2] * vy, d[2] * vx - d[0] * vz, d[0] * vy - d[1] * vx];
  const det = ux * px + uy * py + uz * pz;
  if (Math.abs(det) < 1e-12) return null;
  const [tx, ty, tz] = [o[0] - a[0], o[1] - a[1], o[2] - a[2]];
  const m = (tx * px + ty * py + tz * pz) / det;
  if (m < 0 || m > 1) return null;
  const [qx, qy, qz] = [ty * uz - tz * uy, tz * ux - tx * uz, tx * uy - ty * ux];
  const n = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
  if (n < 0 || m + n > 1) return null;
  const k = (vx * qx + vy * qy + vz * qz) / det;
  return k > 0 && k <= 1 ? k : null;
}

/** The rays of a camera spot's picture, each as long as `reach`. */
function raysOf(s: SetSpot, reach: number): Vec3[] {
  const [rx, , rz] = cameraRotation(s.at, s.look!);
  const w = 18 / (s.lens ?? 35);
  return RAYS.map(([x, y]) => {
    const v: Vec3 = [x * w, y * w * (9 / 16), -1];
    const y1 = v[1] * Math.cos(rx) - v[2] * Math.sin(rx);
    const z1 = v[1] * Math.sin(rx) + v[2] * Math.cos(rx);
    const d: Vec3 = [v[0] * Math.cos(rz) - y1 * Math.sin(rz), v[0] * Math.sin(rz) + y1 * Math.cos(rz), z1];
    const l = Math.hypot(...d);
    return [(d[0] / l) * reach, (d[1] / l) * reach, (d[2] / l) * reach];
  });
}

/** Whether a piece stands in a camera, before the middle of its picture or before a third of it. */
export function blocksView(s: SetSpot, vs: readonly Vec3[], faces: readonly number[][]): boolean {
  const far = Math.hypot(s.look![0] - s.at[0], s.look![1] - s.at[1], s.look![2] - s.at[2]);
  const reach = Math.min(9, far * 0.45);
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const v of vs)
    for (let k = 0; k < 3; k++) {
      if (v[k] < lo[k]) lo[k] = v[k];
      if (v[k] > hi[k]) hi[k] = v[k];
    }
  if ([0, 1, 2].some((k) => lo[k] > s.at[k] + reach || hi[k] < s.at[k] - reach)) return false;
  // around the lens; what is just behind it does not show
  const near = vs.some((v) => {
    const [x, y, z] = [v[0] - s.at[0], v[1] - s.at[1], v[2] - s.at[2]];
    const ahead = x * (s.look![0] - s.at[0]) + y * (s.look![1] - s.at[1]) + z * (s.look![2] - s.at[2]);
    return ahead > 0 && Math.hypot(x, y, z) < 0.3;
  });
  if (near) return true;
  let hits = 0;
  const rays = raysOf(s, reach);
  for (const [i, d] of rays.entries()) {
    const e = [s.at[0] + d[0], s.at[1] + d[1], s.at[2] + d[2]];
    if ([0, 1, 2].some((k) => Math.max(s.at[k], e[k]) < lo[k] || Math.min(s.at[k], e[k]) > hi[k])) continue;
    const hit = faces.some((f) => {
      for (let k = 1; k + 1 < f.length; k++)
        if (rayTriangle(s.at, d, vs[f[0]], vs[f[k]], vs[f[k + 1]]) !== null) return true;
      return false;
    });
    if (!hit) continue;
    if (i === 0) return true;
    if (++hits >= rays.length / 3) return true;
  }
  return false;
}

/** Takes away the single plants and things that stand before a camera of the set. */
export function clearViews(pl: Planner): void {
  const cameras = pl.spots.filter((s) => s.kind === 'camera' && s.look);
  for (let i = pl.pieces.length - 1; i >= 0; i--) {
    const p = pl.pieces[i];
    if (p.layer !== 'dressing') continue;
    const { mesh, min, max } = buildProp(p.model, p.params);
    const k = typeof p.scale === 'number' ? p.scale : Math.max(...p.scale);
    const r = k * Math.hypot(...[0, 1, 2].map((a) => Math.max(Math.abs(min[a]), Math.abs(max[a]))));
    const near = cameras.filter(
      (s) => Math.hypot(s.at[0] - p.at[0], s.at[1] - p.at[1], s.at[2] - p.at[2]) < r + 9,
    );
    if (!near.length) continue;
    const vs = placeVertices(p);
    if (near.some((s) => blocksView(s, vs, mesh.faces))) pl.pieces.splice(i, 1);
  }
}

/**
 * Names a part of a piece by the colours it has there: the panes of a window, the face of a clock. Of several the one
 * nearest to the middle of its front counts, or the highest.
 */
export function namePart(
  pl: Planner,
  piece: SetPiece,
  label: string,
  tokens: readonly string[],
  pick: 'FRONT' | 'HIGH' = 'FRONT',
): void {
  const { mesh, slots } = buildProp(piece.model, fitProp(piece.model, piece.params));
  const at = placeVertices(piece);
  const seen: { lo: Vec3; hi: Vec3 }[] = [];
  mesh.faces.forEach((f, i) => {
    if (!tokens.includes(slots[mesh.faceMaterials?.[i] ?? 0])) return;
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const v of f)
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], at[v][k]);
        hi[k] = Math.max(hi[k], at[v][k]);
      }
    seen.push({ lo, hi });
  });
  // what lies together is one part
  const gap = 0.22;
  for (let i = 0; i < seen.length; i++)
    for (let j = i + 1; j < seen.length; j++) {
      const [a, b] = [seen[i], seen[j]];
      if (![0, 1, 2].every((k) => a.lo[k] - gap <= b.hi[k] && b.lo[k] - gap <= a.hi[k])) continue;
      for (let k = 0; k < 3; k++) {
        a.lo[k] = Math.min(a.lo[k], b.lo[k]);
        a.hi[k] = Math.max(a.hi[k], b.hi[k]);
      }
      seen.splice(j, 1);
      j = i;
    }
  const front = [Math.sin(piece.yaw), -Math.cos(piece.yaw)];
  let best: { at: Vec3; radius: number; score: number } | null = null;
  for (const { lo, hi } of seen) {
    const mid = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2) as Vec3;
    const [dx, dy] = [mid[0] - piece.at[0], mid[1] - piece.at[1]];
    const ahead = dx * front[0] + dy * front[1];
    const across = Math.abs(dx * front[1] - dy * front[0]);
    const score = pick === 'HIGH' ? mid[2] : ahead * 2 - across - 0.3 * (mid[2] - piece.at[2]);
    if (!best || score > best.score)
      best = { at: mid, radius: Math.hypot(...[0, 1, 2].map((k) => hi[k] - lo[k])) / 2, score };
  }
  if (best)
    pl.part(
      label,
      best.at.map((v) => Math.round(v * 1e3) / 1e3) as Vec3,
      Math.round(best.radius * 100) / 100,
    );
}
