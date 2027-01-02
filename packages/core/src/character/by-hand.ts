import type { ShapeKeyData, VertexGroupData } from '../doc/types';
import type { Vec3 } from '../math/types';
import { decodeFloat32, encodeFloat32 } from '../mesh/shape-keys';
import { triangulateMesh } from '../mesh/triangulate';
import type { MeshData } from '../mesh/types';
import { Bvh } from '../modifiers/bvh';
import { barycentric } from '../physics/gjk';
import type { CharacterPart } from './build';
import { plainBone } from './wardrobe';

/*
 * What somebody did by hand to the meshes of a figure: a nose that was sculpted, a painted shirt, weights that were
 * smoothed, an expression that was added. The parts of a figure are made anew whenever something about it changes. One
 * that comes out as it did before stays as it is; where one comes out otherwise, the work of the hand goes along: how
 * far a vertex was moved from where it was made, its colour, its weights are laid on the new mesh at the same place.
 */

/** A part as it is made. */
export type MadePart = Pick<CharacterPart, 'mesh' | 'groups' | 'keys'>;

/** A part as it is stored. */
export interface StoredPart {
  mesh: MeshData;
  groups: readonly VertexGroupData[];
  keys: readonly ShapeKeyData[];
}

type Numbers = ArrayLike<number> | null | undefined;
/** Whether two lists of numbers are the same but for what rounding does to them. */
function near(a: Numbers, b: Numbers, by = 0): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return !a && !b;
  for (let i = 0; i < a.length; i++) if (!(Math.abs(a[i] - b[i]) <= by)) return false;
  return true;
}
const nearAll = (a: readonly Numbers[] | null, b: readonly Numbers[] | null, by = 0): boolean =>
  a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => near(x, b[i], by)));

/** Whether two parts are made the same. What the bones are called does not count: an outfit can have another name. */
export function sameMade(a: MadePart, b: MadePart): boolean {
  const [m, n] = [a.mesh, b.mesh];
  const names = (p: MadePart) => [...(p.keys?.keys() ?? [])];
  return (
    (m === n ||
      (near(m.positions, n.positions) &&
        nearAll(m.faces, n.faces) &&
        near(m.faceMaterials, n.faceMaterials) &&
        nearAll(m.uvs, n.uvs) &&
        near(m.colors, n.colors) &&
        near(m.normals, n.normals))) &&
    a.groups.length === b.groups.length &&
    a.groups.every(
      (g, i) => plainBone(g.name) === plainBone(b.groups[i].name) && near(g.weights, b.groups[i].weights),
    ) &&
    names(a).join() === names(b).join() &&
    names(a).every((k) => near(a.keys!.get(k), b.keys!.get(k)))
  );
}

/** The vertex groups of a stored part, by what the bones are called that the part hangs on now; null: as they are. */
export function groupsOn(groups: readonly VertexGroupData[], now: MadePart): VertexGroupData[] | null {
  const own = new Set(now.groups.map((g) => g.name));
  const as = new Map(now.groups.map((g) => [plainBone(g.name), g.name]));
  const called = (name: string): string => (own.has(name) ? name : (as.get(plainBone(name)) ?? name));
  return groups.every((g) => called(g.name) === g.name)
    ? null
    : groups.map((g) => ({ ...g, name: called(g.name) }));
}

/**
 * How far from the surface of before something is still the same place, as a part of the size of it all; twice as far
 * nothing is carried over. (A garment made for a much heavier body lies up to a tenth of its size away, the end of a
 * new braid a third.)
 */
const REACH = 0.125;
/** Closer than this (m) nothing has moved. */
const SAME_M = 1e-5;

/** Where the vertices of one mesh lie on another: on three of its vertices, and how near (1: on it, 0: nowhere). */
interface Places {
  count: number;
  on: Uint32Array;
  share: Float32Array;
  near: Float32Array;
}

const sameFaces = (a: MeshData, b: MeshData): boolean =>
  a.positions.length === b.positions.length && (a.faces === b.faces || nearAll(a.faces, b.faces));

/** The smallest and the largest coordinates of a mesh, for each axis. */
function bounds(m: MeshData): [min: Vec3, max: Vec3] {
  const [min, max]: [Vec3, Vec3] = [
    [Infinity, Infinity, Infinity],
    [-Infinity, -Infinity, -Infinity],
  ];
  m.positions.forEach((x, i) => {
    min[i % 3] = Math.min(min[i % 3], x);
    max[i % 3] = Math.max(max[i % 3], x);
  });
  return [min, max];
}

function placesOn(was: MeshData, now: MeshData): Places {
  const count = now.positions.length / 3;
  const places = (): Places => ({
    count,
    on: new Uint32Array(count * 3),
    share: new Float32Array(count * 3),
    near: new Float32Array(count),
  });
  // the same faces are the same skin, however large it is now
  if (sameFaces(was, now)) {
    const out = places();
    for (let v = 0; v < count; v++) {
      out.on[v * 3] = v;
      out.share[v * 3] = out.near[v] = 1;
    }
    return out;
  }
  const tris = triangulateMesh(was).indices;
  if (!tris.length) return places();
  const tree = new Bvh(was.positions, tris, 3);
  const at = (list: ArrayLike<number>, v: number): Vec3 => [list[v * 3], list[v * 3 + 1], list[v * 3 + 2]];
  const [[a, b], [c, d]] = [bounds(was), bounds(now)];
  const reach = REACH * Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  /** The places with every vertex put elsewhere first, and how far from the surface most of them lie then. */
  const look = (put: (p: Vec3) => Vec3): { out: Places; off: number } => {
    const out = places();
    const off = new Float32Array(count).fill(Infinity);
    for (let v = 0; v < count; v++) {
      const hit = tree.closest(...put(at(now.positions, v)));
      if (!hit) continue;
      off[v] = Math.sqrt(hit.dist2);
      const corners = [0, 1, 2].map((k) => tris[hit.prim * 3 + k]);
      const [p, q, r] = corners.map((k) => at(was.positions, k));
      out.on.set(corners, v * 3);
      out.share.set(barycentric([hit.x, hit.y, hit.z], p, q, r), v * 3);
    }
    for (let v = 0; v < count; v++) out.near[v] = Math.max(0, Math.min(1, 2 - off[v] / reach));
    return { out, off: off.sort()[count >> 1] };
  };
  const as = look((p) => p);
  if (as.off < SAME_M) return as.out;
  // (somebody who has grown: where it lies between its ends)
  const grown = look(
    (p) => p.map((x, k) => a[k] + ((x - c[k]) / Math.max(1e-6, d[k] - c[k])) * (b[k] - a[k])) as Vec3,
  );
  return grown.off < as.off / 2 ? grown.out : as.out;
}

/** Values of the vertices of before (`size` each) at the places of those there are now. */
function carried(values: ArrayLike<number>, size: number, p: Places): Float32Array {
  const out = new Float32Array(p.count * size);
  for (let v = 0; v < p.count; v++) {
    if (!p.near[v]) continue;
    for (let k = 0; k < 3; k++) {
      const share = p.share[v * 3 + k];
      if (share)
        for (let j = 0; j < size; j++) out[v * size + j] += share * values[p.on[v * 3 + k] * size + j];
    }
  }
  return out;
}

/** Differences that are more than rounding, and 1 for each vertex that has one; null: there are none. */
function changes(
  had: ArrayLike<number>,
  made: ArrayLike<number>,
  size: number,
  by: number,
): { by: Float32Array; where: Float32Array } | null {
  const out = { by: new Float32Array(made.length), where: new Float32Array(made.length / size) };
  let any = false;
  for (let i = 0; i < made.length; i++) {
    const d = had[i] - made[i];
    if (Math.abs(d) <= by) continue;
    any = true;
    out.by[i] = d;
    out.where[(i / size) | 0] = 1;
  }
  return any ? out : null;
}

const white = (m: MeshData): ArrayLike<number> => new Float32Array((m.positions.length / 3) * 4).fill(1);

/** A part as it is made now, as it is to be stored. */
export function asMade(p: MadePart, had: readonly ShapeKeyData[] = []): StoredPart {
  const before = new Map(had.map((k) => [k.name, k]));
  const keys = [...(p.keys ?? [])].map(([name, shift]): ShapeKeyData => {
    const was = before.get(name);
    return {
      name,
      value: was?.value ?? 0,
      slider_min: was?.slider_min ?? -0.3,
      slider_max: was?.slider_max ?? 1.3,
      mute: was?.mute ?? false,
      relative_key: was?.relative_key ?? '',
      data: encodeFloat32(shift.map((d, i) => p.mesh.positions[i] + d)),
    };
  });
  return { mesh: p.mesh, groups: p.groups, keys };
}

/**
 * The part that is made now in the place of `was`, with what was done by hand to the one that is stored. `lost`: what of
 * it has no place there.
 */
export function withHandWork(
  had: StoredPart,
  was: MadePart,
  now: MadePart,
): { part: StoredPart; lost: string[] } {
  const made = asMade(now, had.keys);
  const count = was.mesh.positions.length / 3;
  // with other vertices nothing tells what was moved and what was made
  if (had.mesh.positions.length !== was.mesh.positions.length || !sameFaces(had.mesh, was.mesh))
    return { part: made, lost: ['its mesh'] };
  const lost: string[] = [];
  let at: Places | null = null;
  const places = (): Places => (at ??= placesOn(was.mesh, now.mesh));
  const mesh: MeshData = { ...now.mesh };

  const moved = changes(had.mesh.positions, was.mesh.positions, 3, 2e-6);
  if (moved) {
    const by = carried(moved.by, 3, places());
    mesh.positions = mesh.positions.map((x, i) => x + by[i] * places().near[(i / 3) | 0]);
  }

  const [painted, plain] = [had.mesh.colors, was.mesh.colors];
  const tint = (painted || plain) && changes(painted ?? white(was.mesh), plain ?? white(was.mesh), 4, 1e-4);
  if (tint && !painted) mesh.colors = null;
  else if (tint) {
    const p = places();
    const [to, share] = [carried(painted!, 4, p), carried(tint.where, 1, p)];
    mesh.colors = Array.from(now.mesh.colors ?? white(now.mesh), (x, i) => {
      const v = (i / 4) | 0;
      return x + (to[i] - x) * share[v] * p.near[v];
    });
  }

  // what single faces are: as long as they are the same ones
  const faces = {
    faceMaterials: !near(had.mesh.faceMaterials, was.mesh.faceMaterials),
    faceSmooth: had.mesh.faceSmooth.some((x, i) => x !== was.mesh.faceSmooth[i]),
    uvs: !nearAll(had.mesh.uvs, was.mesh.uvs, 1e-5),
    edgeAttrs: Object.keys(had.mesh.edgeAttrs).some((k) => !was.mesh.edgeAttrs[k]),
  };
  const changed = (Object.keys(faces) as (keyof typeof faces)[]).filter((k) => faces[k]);
  if (changed.length && sameFaces(was.mesh, now.mesh))
    Object.assign(mesh, Object.fromEntries(changed.map((k) => [k, had.mesh[k]])));
  else if (changed.length) lost.push('what was set on single faces');

  // (its groups may have their new names already)
  const named = (list: readonly VertexGroupData[]): Map<string, Float32Array> =>
    new Map((groupsOn(list, now) ?? list).map((g) => [g.name, decodeFloat32(g.weights)]));
  const [weights, before] = [named(had.groups), named(was.groups)];
  const none = new Float32Array(count);
  const other = new Float32Array(count);
  const added: VertexGroupData[] = [];
  for (const name of new Set([...weights.keys(), ...before.keys()])) {
    const w = weights.get(name) ?? none;
    if (w.length !== count) continue;
    if (!before.has(name)) {
      const p = places();
      const on = carried(w, 1, p).map((x, v) => x * p.near[v]);
      added.push({ name, weights: encodeFloat32(on) });
      continue;
    }
    changes(w, before.get(name)!, 1, 1e-4)?.where.forEach((x, v) => (other[v] = Math.max(other[v], x)));
  }
  let groups: VertexGroupData[] = [...now.groups];
  if (other.some((x) => x > 0)) {
    const p = places();
    const share = carried(other, 1, p).map((x, v) => x * p.near[v]);
    const mine = new Map(now.groups.map((g) => [g.name, decodeFloat32(g.weights)]));
    const all = [...new Set([...mine.keys(), ...[...weights.keys()].filter((n) => before.has(n))])];
    groups = all.map((name) => {
      const to = carried(weights.get(name) ?? none, 1, p);
      const own = mine.get(name) ?? new Float32Array(p.count);
      return { name, weights: encodeFloat32(own.map((x, v) => x + (to[v] - x) * share[v])) };
    });
  }

  const keys = [...made.keys];
  const base = had.mesh.positions;
  const shifts = new Map(made.keys.map((k) => [k.name, now.keys!.get(k.name)!]));
  for (const k of had.keys) {
    const data = decodeFloat32(k.data);
    if (data.length !== base.length) continue;
    const shift = data.map((x, i) => x - base[i]);
    const own = shifts.get(k.name);
    const by = changes(shift, was.keys?.get(k.name) ?? new Float32Array(shift.length), 3, 5e-6);
    if (own && !by) continue;
    const p = places();
    const on = by ? carried(by.by, 3, p) : new Float32Array(p.count * 3);
    const to = on.map((x, i) => x * p.near[(i / 3) | 0] + (own?.[i] ?? 0));
    if (own) shifts.set(k.name, to);
    else if (!was.keys?.has(k.name)) {
      shifts.set(k.name, to);
      keys.push(k);
    }
  }
  return {
    part: {
      mesh,
      groups: [...groups, ...added],
      keys: keys.map((k) => ({
        ...k,
        data: encodeFloat32(shifts.get(k.name)!.map((d, i) => mesh.positions[i] + d)),
      })),
    },
    lost,
  };
}
