import type { Vec3 } from '../math/types';
import { invert4 } from '../math/mat4';
import { transformPoint3 } from '../math/vec3';
import type { Mat4 } from '../math/types';
import { createMesh, type MeshData } from '../mesh/types';
import { pieceCoordinates } from './piece-uv';

/*
 * Decals: thin skins cut out of an object's own surface, on which a picture lies. They need no UV map of the
 * object, follow every bump of it, and when it bends they bend with it, since their corners take over the
 * weights of the surface.
 */

/** What a decal is cut with. */
export type DecalCut =
  | {
      /** A picture thrown on from outside. */
      by: 'PATCH';
      at: Vec3;
      /** Away from the surface. */
      normal: Vec3;
      up: Vec3;
      width: number;
      height: number;
      /** How far before and behind `at` it reaches (metres). */
      depth: number;
    }
  | {
      /** Round an object between two heights; the picture repeats along it. */
      by: 'BAND';
      from: number;
      to: number;
      /** Metres of a repeat. */
      repeat: number;
    }
  | {
      /** On all that looks up; the picture repeats. */
      by: 'TOP';
      repeat: number;
      from: number;
      to: number;
      /** Cosine of the steepest slope that is covered, and of the slope that is covered in full. */
      least: number;
      full: number;
    };

export interface DecalSource {
  mesh: MeshData;
  world: Mat4;
  /** Faces that are left out. */
  skip?: (face: number) => boolean;
  /** Metres the skin stands off. */
  lift: number;
}

export interface DecalMesh {
  mesh: MeshData;
  /** For every corner of the skin the corners of the object it lies between, and their shares. */
  from: { v: [number, number, number]; w: [number, number, number] }[];
  /** Square metres. */
  area: number;
}

/** Most faces a decal may have. */
export const MAX_DECAL_FACES = 120_000;

const dot = (a: Readonly<Vec3>, b: Readonly<Vec3>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const sub = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const unitOf = (a: Readonly<Vec3>): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1];
};
const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** A corner while a triangle is cut: place, picture, shares of the triangle's corners. */
interface Corner {
  p: Vec3;
  /** What it is cut by: across, up, depth. */
  q: Vec3;
  w: [number, number, number];
}

const between = (a: Corner, b: Corner, t: number): Corner => {
  const m = (x: Vec3, y: Vec3): Vec3 => [
    x[0] + (y[0] - x[0]) * t,
    x[1] + (y[1] - x[1]) * t,
    x[2] + (y[2] - x[2]) * t,
  ];
  return { p: m(a.p, b.p), q: m(a.q, b.q), w: m(a.w, b.w) };
};

/** What of a polygon lies on one side of a limit of q[k]. */
function clip(poly: Corner[], k: 0 | 1 | 2, limit: number, sign: 1 | -1): Corner[] {
  const out: Corner[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const da = (a.q[k] - limit) * sign;
    const db = (b.q[k] - limit) * sign;
    if (da >= 0) out.push(a);
    if (da >= 0 !== db >= 0) out.push(between(a, b, da / (da - db)));
  }
  return out;
}

/** Cuts a decal's skin. Null when nothing of the surface lies in it. */
export function cutDecal(s: DecalSource, cut: DecalCut): DecalMesh | null {
  const { mesh } = s;
  const count = mesh.positions.length / 3;
  const world: Vec3[] = [];
  for (let v = 0; v < count; v++)
    world.push(
      transformPoint3(s.world, [
        mesh.positions[v * 3]!,
        mesh.positions[v * 3 + 1]!,
        mesh.positions[v * 3 + 2]!,
      ]),
    );
  const right: Vec3 = cut.by === 'PATCH' ? unitOf(cross(cut.up, cut.normal)) : [1, 0, 0];
  const up: Vec3 = cut.by === 'PATCH' ? unitOf(cross(cut.normal, right)) : [0, 0, 1];

  // normals: of the faces, and smooth ones round the corners (by place, so that split corners agree)
  const faceN: Vec3[] = [];
  const around = new Map<string, Vec3>();
  const keyAt = (p: Vec3) => `${Math.round(p[0] * 2e4)},${Math.round(p[1] * 2e4)},${Math.round(p[2] * 2e4)}`;
  const keys = world.map(keyAt);
  mesh.faces.forEach((f) => {
    const n: Vec3 = [0, 0, 0];
    for (let k = 1; k + 1 < f.length; k++) {
      const c = cross(sub(world[f[k]!]!, world[f[0]!]!), sub(world[f[k + 1]!]!, world[f[0]!]!));
      for (let i = 0; i < 3; i++) n[i]! += c[i]!;
    }
    faceN.push(n);
    for (const v of f) {
      const sum = around.get(keys[v]!) ?? [0, 0, 0];
      for (let i = 0; i < 3; i++) sum[i]! += n[i]!;
      around.set(keys[v]!, sum);
    }
  });
  // a mirrored object has its faces turned inside out in the world
  const m = s.world;
  const det =
    m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!) -
    m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!) +
    m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!);
  const facing = det < 0 ? -1 : 1;

  const bands =
    cut.by === 'BAND'
      ? pieceCoordinates(
          { ...mesh, positions: world.flat() },
          { scale: [1, 1, 1], repeat: cut.repeat, lay: () => 'LEVEL' },
        )
      : null;

  const out = createMesh();
  const uvs: number[][] = [];
  const colors: number[] = [];
  const from: DecalMesh['from'] = [];
  const known = new Map<string, number>();
  const back = invert4(s.world);
  let area = 0;

  mesh.faces.forEach((f, fi) => {
    if (s.skip?.(fi)) return;
    const n = unitOf(faceN[fi]!);
    if (facing < 0) for (let i = 0; i < 3; i++) n[i]! *= -1;
    if (cut.by === 'PATCH' && dot(n, cut.normal) < 0.2) return;
    if (cut.by === 'BAND' && Math.abs(n[2]) > 0.8) return;
    if (cut.by === 'TOP' && n[2] < cut.least) return;
    const isSmooth = !!mesh.faceSmooth[fi];
    for (let k = 1; k + 1 < f.length; k++) {
      const corners = [0, k, k + 1];
      const ids = corners.map((c) => f[c]!) as [number, number, number];
      let poly: Corner[] = corners.map((c, i) => {
        const p = world[f[c]!]!;
        let q: Vec3;
        if (cut.by === 'PATCH') {
          const d = sub(p, cut.at);
          q = [dot(d, right) / cut.width + 0.5, dot(d, up) / cut.height + 0.5, dot(d, cut.normal)];
        } else if (cut.by === 'BAND')
          q = [bands![fi]![c * 2]! / cut.repeat, (p[2] - cut.from) / (cut.to - cut.from), 0];
        else q = [p[0] / cut.repeat, p[1] / cut.repeat, p[2]];
        const w: [number, number, number] = [0, 0, 0];
        w[i] = 1;
        return { p, q, w };
      });
      if (cut.by === 'PATCH') {
        for (const [axis, lo, hi] of [
          [0, 0, 1],
          [1, 0, 1],
          [2, -cut.depth, cut.depth],
        ] as const) {
          poly = clip(poly, axis, lo, 1);
          if (poly.length > 2) poly = clip(poly, axis, hi, -1);
          if (poly.length < 3) break;
        }
      } else if (cut.by === 'BAND') {
        poly = clip(poly, 1, 0, 1);
        if (poly.length > 2) poly = clip(poly, 1, 1, -1);
      } else {
        poly = clip(poly, 2, cut.from, 1);
        if (poly.length > 2) poly = clip(poly, 2, cut.to, -1);
      }
      if (poly.length < 3) continue;
      const face: number[] = [];
      const uv: number[] = [];
      for (const c of poly) {
        const normal: Vec3 = [0, 0, 0];
        for (let i = 0; i < 3; i++) {
          const a = unitOf(around.get(keys[ids[i]!]!)!);
          for (let j = 0; j < 3; j++) normal[j]! += a[j]! * c.w[i]! * facing;
        }
        const bent = unitOf(normal);
        // on a flat face the skin stays level, and meets that of the next face at the edge between them
        const off = s.lift / (isSmooth ? 1 : Math.max(0.35, dot(bent, n)));
        const p: Vec3 = [c.p[0] + bent[0] * off, c.p[1] + bent[1] * off, c.p[2] + bent[2] * off];
        const key = `${keyAt(p)}${isSmooth ? '' : `:${fi}`}`;
        let id = known.get(key);
        if (id === undefined) {
          id = out.positions.length / 3;
          known.set(key, id);
          const local = transformPoint3(back, p);
          out.positions.push(local[0], local[1], local[2]);
          from.push({ v: ids, w: c.w });
          const shade = [1, 1, 1];
          if (mesh.colors)
            for (let j = 0; j < 3; j++)
              shade[j] = ids.reduce((sum, v, i) => sum + mesh.colors![v * 4 + j]! * c.w[i]!, 0);
          const cover =
            cut.by === 'PATCH'
              ? smooth(0.2, 0.45, isSmooth ? dot(bent, cut.normal) : dot(n, cut.normal))
              : cut.by === 'TOP'
                ? smooth(cut.least, cut.full, isSmooth ? bent[2] : n[2])
                : 1;
          colors.push(shade[0]!, shade[1]!, shade[2]!, cover);
        }
        if (face[face.length - 1] === id || face[0] === id) continue;
        face.push(id);
        uv.push(c.q[0], c.q[1]);
      }
      if (face.length < 3) continue;
      if (out.faces.length >= MAX_DECAL_FACES) throw new RangeError('too many faces');
      out.faces.push(face);
      out.faceMaterials.push(0);
      out.faceSmooth.push(isSmooth);
      uvs.push(uv);
      for (let i = 1; i + 1 < poly.length; i++) {
        const a = cross(sub(poly[i]!.p, poly[0]!.p), sub(poly[i + 1]!.p, poly[0]!.p));
        area += Math.hypot(a[0], a[1], a[2]) / 2;
      }
    }
  });
  if (!out.faces.length) return null;
  out.uvs = uvs;
  out.colors = colors;
  return { mesh: out, from, area };
}

/** Where a ray meets a mesh first: distance, place, normal (against the ray). */
export function rayOnMesh(
  mesh: MeshData,
  world: Mat4,
  origin: Readonly<Vec3>,
  direction: Readonly<Vec3>,
): { distance: number; at: Vec3; normal: Vec3 } | null {
  const P = mesh.positions;
  const at = (v: number) => transformPoint3(world, [P[v * 3]!, P[v * 3 + 1]!, P[v * 3 + 2]!]);
  const cache = new Map<number, Vec3>();
  const get = (v: number) => {
    let p = cache.get(v);
    if (!p) cache.set(v, (p = at(v)));
    return p;
  };
  let best = Infinity;
  let normal: Vec3 = [0, 0, 1];
  for (const f of mesh.faces)
    for (let k = 1; k + 1 < f.length; k++) {
      const a = get(f[0]!);
      const e1 = sub(get(f[k]!), a);
      const e2 = sub(get(f[k + 1]!), a);
      const h = cross(direction, e2);
      const d = dot(e1, h);
      if (Math.abs(d) < 1e-14) continue;
      const s = sub(origin, a);
      const u = dot(s, h) / d;
      if (u < -1e-9 || u > 1 + 1e-9) continue;
      const q = cross(s, e1);
      const v = dot(direction, q) / d;
      if (v < -1e-9 || u + v > 1 + 1e-9) continue;
      const t = dot(e2, q) / d;
      if (t > 1e-9 && t < best) {
        best = t;
        normal = unitOf(cross(e1, e2));
      }
    }
  if (best === Infinity) return null;
  if (dot(normal, direction) > 0) normal = [-normal[0], -normal[1], -normal[2]];
  return {
    distance: best,
    at: [origin[0] + direction[0] * best, origin[1] + direction[1] * best, origin[2] + direction[2] * best],
    normal,
  };
}

/** The place of a mesh nearest to a point, with the normal there. */
export function nearestOnMesh(
  mesh: MeshData,
  world: Mat4,
  to: Readonly<Vec3>,
): { distance: number; at: Vec3; normal: Vec3 } | null {
  const P = mesh.positions;
  const at = (v: number) => transformPoint3(world, [P[v * 3]!, P[v * 3 + 1]!, P[v * 3 + 2]!]);
  let best: { distance: number; at: Vec3; normal: Vec3 } | null = null;
  for (const f of mesh.faces)
    for (let k = 1; k + 1 < f.length; k++) {
      const a = at(f[0]!);
      const b = at(f[k]!);
      const c = at(f[k + 1]!);
      const p = nearestOnTriangle(to, a, b, c);
      const d = Math.hypot(p[0] - to[0], p[1] - to[1], p[2] - to[2]);
      if (!best || d < best.distance - 1e-9)
        best = { distance: d, at: p, normal: unitOf(cross(sub(b, a), sub(c, a))) };
    }
  return best;
}

function nearestOnTriangle(p: Readonly<Vec3>, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const mix = (o: Vec3, d: Vec3, t: number): Vec3 => [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return mix(a, ab, d1 / (d1 - d3));
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return mix(a, ac, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return mix(b, sub(c, b), (d4 - d3) / (d4 - d3 + d5 - d6));
  const n = 1 / (va + vb + vc);
  return mix(mix(a, ab, vb * n), ac, vc * n);
}

/** A direction of an object in the world, of length 1. */
export const worldDirection = (m: Mat4, d: Readonly<Vec3>): Vec3 =>
  unitOf([
    m[0]! * d[0] + m[4]! * d[1] + m[8]! * d[2],
    m[1]! * d[0] + m[5]! * d[1] + m[9]! * d[2],
    m[2]! * d[0] + m[6]! * d[1] + m[10]! * d[2],
  ]);
