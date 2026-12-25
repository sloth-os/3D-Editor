import type { Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import { hash01 } from './tile';

/*
 * Texture coordinates in metres for tileable materials, worked out from the shape: no unwrapping, no map
 * that must fit into a square. GRAIN lays every connected part of a mesh (a board, a beam, a table's leg)
 * along its own longest side, each at another place of the picture. LEVEL keeps rows level: across is the
 * horizontal of a face, up its steepest line, so that bricks lie level round a tower and roof tiles run up
 * the slope of a roof.
 */

export type PieceLay = 'GRAIN' | 'LEVEL';

const dot = (a: Readonly<Vec3>, b: Readonly<Vec3>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Readonly<Vec3>): Vec3 | null => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : null;
};
const Z: Vec3 = [0, 0, 1];

interface Frame {
  /** Along the picture's u. */
  axis: Vec3;
  side: Vec3;
  third: Vec3;
  /** Round about `axis`: middle and mean radius; else null. */
  round: { at: Vec3; radius: number } | null;
}

export interface PieceOptions {
  /** The object's own scale: coordinates count metres of the object as it stands. */
  scale: Readonly<Vec3>;
  /** Metres that one repeat of the picture covers: things that are round close without a seam. */
  repeat: number;
  /** How the faces of a material slot are laid; slots left out get the picture from the side they face. */
  lay: (slot: number) => PieceLay | null;
  seed?: number;
}

/** Coordinates per corner for a mesh, in the form of `MeshData.uvs`. */
export function pieceCoordinates(mesh: MeshData, o: PieceOptions): number[][] {
  const P = mesh.positions;
  const s = o.scale;
  const at = (v: number): Vec3 => [P[v * 3]! * s[0], P[v * 3 + 1]! * s[1], P[v * 3 + 2]! * s[2]];
  const lays = mesh.faces.map((_, i) => o.lay(mesh.faceMaterials[i] ?? 0));

  // connected parts, over the faces that are laid alike
  const parent = Int32Array.from({ length: P.length / 3 }, (_, i) => i);
  const find = (v: number) => {
    let r = v;
    while (parent[r] !== r) r = parent[r]!;
    while (parent[v] !== r) {
      const next = parent[v]!;
      parent[v] = r;
      v = next;
    }
    return r;
  };
  mesh.faces.forEach((f, i) => {
    if (!lays[i]) return;
    const r = find(f[0]!);
    for (const v of f) parent[find(v)] = r;
  });
  const parts = new Map<number, number[]>();
  mesh.faces.forEach((f, i) => {
    if (!lays[i]) return;
    const r = find(f[0]!);
    const list = parts.get(r);
    if (list) list.push(i);
    else parts.set(r, [i]);
  });

  // normals times area
  const normals = mesh.faces.map((f): Vec3 => {
    const n: Vec3 = [0, 0, 0];
    const a = at(f[0]!);
    for (let k = 1; k + 1 < f.length; k++) {
      const b = at(f[k]!);
      const c = at(f[k + 1]!);
      const q = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
      n[0] += q[0] / 2;
      n[1] += q[1] / 2;
      n[2] += q[2] / 2;
    }
    return n;
  });

  const uvs: number[][] = mesh.faces.map((f, i) => (lays[i] ? [] : fromSide(f.map(at), normals[i]!)));
  let index = 0;
  for (const faces of parts.values()) {
    const lay = lays[faces[0]!]!;
    const seed = o.seed ?? 0;
    const k = index++;
    const frame =
      lay === 'GRAIN' ? grainFrame(mesh, faces, normals, at) : levelFrame(faces, normals, mesh, at);
    const shift: [number, number] =
      lay === 'GRAIN' ? [hash01(k, 1, seed) * 16 * o.repeat, hash01(k, 2, seed) * 16 * o.repeat] : [0, 0];
    let circle = 0;
    if (frame.round) {
      circle = 2 * Math.PI * frame.round.radius;
      const times = circle / o.repeat;
      if (times > 0.45) circle = Math.max(1, Math.round(times)) * o.repeat;
    }
    for (const i of faces) {
      const pts = mesh.faces[i]!.map(at);
      const n = unit(normals[i]!) ?? Z;
      const uv = frame.round
        ? roundCorner(pts, n, frame, circle, lay)
        : lay === 'GRAIN'
          ? alongSides(pts, n, frame)
          : level(pts, n);
      uvs[i] = uv.map((v, c) => v + shift[c & 1]!);
    }
  }
  return uvs;
}

/** From the side of the object a face looks to, as a BOX projection. */
function fromSide(pts: readonly Vec3[], n: Readonly<Vec3>): number[] {
  const [x, y, z] = [Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])];
  if (z >= x && z >= y) return pts.flatMap((p) => [n[2] < 0 ? -p[0] : p[0], p[1]]);
  if (y >= x) return pts.flatMap((p) => [n[1] > 0 ? -p[0] : p[0], p[2]]);
  return pts.flatMap((p) => [n[0] < 0 ? -p[1] : p[1], p[2]]);
}

function alongSides(pts: readonly Vec3[], n: Readonly<Vec3>, f: Frame): number[] {
  const a = Math.abs(dot(n, f.axis));
  const b = Math.abs(dot(n, f.side));
  const c = Math.abs(dot(n, f.third));
  // the end of a board shows its two short sides
  const [u, v] = a > b && a > c ? [f.side, f.third] : b >= c ? [f.axis, f.third] : [f.axis, f.side];
  const flip = dot(cross(u, v), n) < 0 ? -1 : 1;
  return pts.flatMap((p) => [dot(p, u), flip * dot(p, v)]);
}

function level(pts: readonly Vec3[], n: Readonly<Vec3>): number[] {
  if (Math.abs(n[2]) > 0.94) return pts.flatMap((p) => [n[2] < 0 ? -p[0] : p[0], p[1]]);
  // the horizontal, to the nearest degree: the faces of one roof that sag a little stay together
  const turn = Math.round((Math.atan2(n[1], n[0]) * 180) / Math.PI / 5) * ((5 * Math.PI) / 180);
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  const steep = Math.max(0.2, Math.sqrt(Math.max(0, 1 - n[2] * n[2])));
  const slope = Math.round(steep * 25) / 25;
  return pts.flatMap((p) => [p[1] * c - p[0] * s, p[2] / slope]);
}

/** Round about the frame's axis. The ends are seen flat. */
function roundCorner(
  pts: readonly Vec3[],
  n: Readonly<Vec3>,
  f: Frame,
  circle: number,
  lay: PieceLay,
): number[] {
  const { at } = f.round!;
  const flat = (p: Vec3): [number, number] => [dot(p, f.side), dot(p, f.third)];
  if (Math.abs(dot(n, f.axis)) > 0.85) return pts.flatMap(flat);
  let first: number | null = null;
  return pts.flatMap((p) => {
    const q: Vec3 = [p[0] - at[0], p[1] - at[1], p[2] - at[2]];
    const x = dot(q, f.side);
    const y = dot(q, f.third);
    let a = x * x + y * y > 1e-12 ? Math.atan2(y, x) : (first ?? 0);
    if (first === null) first = a;
    else if (a - first > Math.PI) a -= 2 * Math.PI;
    else if (first - a > Math.PI) a += 2 * Math.PI;
    const round = (a / (2 * Math.PI)) * circle;
    return lay === 'GRAIN' ? [dot(p, f.axis), -round] : [round, dot(p, f.axis)];
  });
}

/** Whether faces go round an axis: their normals point to many sides, none of which has much of the surface. */
function roundness(
  faces: readonly number[],
  normals: readonly Vec3[],
  axis: Readonly<Vec3>,
  side: Readonly<Vec3>,
  third: Readonly<Vec3>,
): boolean {
  const sums = new Float64Array(24);
  let all = 0;
  for (const i of faces) {
    const n = normals[i]!;
    const l = Math.hypot(n[0], n[1], n[2]);
    if (!(l > 0) || Math.abs(dot(n, axis)) > 0.85 * l) continue;
    const a = Math.atan2(dot(n, third), dot(n, side));
    sums[(Math.round((a / (2 * Math.PI)) * 24) + 24) % 24]! += l;
    all += l;
  }
  let sides = 0;
  let most = 0;
  for (const v of sums) {
    if (v > all * 0.015) sides++;
    most = Math.max(most, v);
  }
  return all > 0 && sides >= 6 && most < all * 0.24;
}

function roundAbout(
  mesh: MeshData,
  faces: readonly number[],
  at: (v: number) => Vec3,
  f: Pick<Frame, 'side' | 'third'>,
): { at: Vec3; radius: number } {
  let [a0, a1, b0, b1] = [Infinity, -Infinity, Infinity, -Infinity];
  const seen = new Set(faces.flatMap((i) => mesh.faces[i]!));
  for (const v of seen) {
    const p = at(v);
    const a = dot(p, f.side);
    const b = dot(p, f.third);
    a0 = Math.min(a0, a);
    a1 = Math.max(a1, a);
    b0 = Math.min(b0, b);
    b1 = Math.max(b1, b);
  }
  const a = (a0 + a1) / 2;
  const b = (b0 + b1) / 2;
  let sum = 0;
  for (const v of seen) {
    const p = at(v);
    sum += Math.hypot(dot(p, f.side) - a, dot(p, f.third) - b);
  }
  return {
    at: [f.side[0] * a + f.third[0] * b, f.side[1] * a + f.third[1] * b, f.side[2] * a + f.third[2] * b],
    radius: Math.max(1e-4, sum / Math.max(1, seen.size)),
  };
}

function levelFrame(
  faces: readonly number[],
  normals: readonly Vec3[],
  mesh: MeshData,
  at: (v: number) => Vec3,
): Frame {
  const f: Frame = { axis: Z, side: [1, 0, 0], third: [0, 1, 0], round: null };
  if (roundness(faces, normals, f.axis, f.side, f.third)) f.round = roundAbout(mesh, faces, at, f);
  return f;
}

/** The longest direction of a part, and the way its largest side looks. */
function grainFrame(
  mesh: MeshData,
  faces: readonly number[],
  normals: readonly Vec3[],
  at: (v: number) => Vec3,
): Frame {
  // moments of the surface: every face with its area at its middle and corners
  const m: Vec3 = [0, 0, 0];
  let weight = 0;
  const points: { p: Vec3; w: number }[] = [];
  for (const i of faces) {
    const n = normals[i]!;
    const w = Math.hypot(n[0], n[1], n[2]) / mesh.faces[i]!.length;
    if (!(w > 0)) continue;
    for (const v of mesh.faces[i]!) {
      const p = at(v);
      points.push({ p, w });
      m[0] += p[0] * w;
      m[1] += p[1] * w;
      m[2] += p[2] * w;
      weight += w;
    }
  }
  const fallback: Frame = { axis: [1, 0, 0], side: Z, third: [0, 1, 0], round: null };
  if (!(weight > 0)) return fallback;
  for (let k = 0; k < 3; k++) m[k]! /= weight;
  const c = [0, 0, 0, 0, 0, 0];
  for (const { p, w } of points) {
    const x = p[0] - m[0];
    const y = p[1] - m[1];
    const z = p[2] - m[2];
    c[0]! += w * x * x;
    c[1]! += w * y * y;
    c[2]! += w * z * z;
    c[3]! += w * x * y;
    c[4]! += w * x * z;
    c[5]! += w * y * z;
  }
  // start from the object's own axis of the largest spread: a square board keeps it
  const start = c[0]! >= c[1]! * 0.999 && c[0]! >= c[2]! * 0.999 ? 0 : c[1]! >= c[2]! * 0.999 ? 1 : 2;
  let axis: Vec3 = [start === 0 ? 1 : 0, start === 1 ? 1 : 0, start === 2 ? 1 : 0];
  for (let k = 0; k < 48; k++) {
    const next = unit([
      c[0]! * axis[0] + c[3]! * axis[1] + c[4]! * axis[2],
      c[3]! * axis[0] + c[1]! * axis[1] + c[5]! * axis[2],
      c[4]! * axis[0] + c[5]! * axis[1] + c[2]! * axis[2],
    ]);
    if (!next) break;
    axis = next;
  }
  for (let k = 0; k < 3; k++)
    if (Math.abs(axis[k]!) > 0.999) axis = [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0];

  let largest = 0;
  let side: Vec3 | null = null;
  for (const i of faces) {
    const n = normals[i]!;
    const d = dot(n, axis);
    const flat: Vec3 = [n[0] - axis[0] * d, n[1] - axis[1] * d, n[2] - axis[2] * d];
    const l = Math.hypot(flat[0], flat[1], flat[2]);
    if (l > largest * 1.001) {
      largest = l;
      side = unit(flat);
    }
  }
  if (!side) return { ...fallback, axis };
  const f: Frame = { axis, side, third: cross(axis, side), round: null };
  if (roundness(faces, normals, axis, f.side, f.third)) f.round = roundAbout(mesh, faces, at, f);
  return f;
}
