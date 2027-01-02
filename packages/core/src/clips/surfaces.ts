import type { FixKey, ObjectData, PoseFix } from '../doc/types';
import type { Mat4, Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import type { SceneDoc } from '../doc/scene-doc';
import { invert4, multiply4 } from '../math/mat4';
import { transformDirection3, transformPoint3 } from '../math/vec3';
import { nearestBone, SWINGS } from '../armature/limbs';
import {
  findSurface,
  movedMeshes,
  moverOf,
  packSurface,
  readSurface,
  surfaceAt,
  surfaceKeys,
  surfacesAsked,
  type Surface,
} from '../armature/surfaces';
import { SceneEvaluator } from '../eval/evaluate';
import type { FramePreview } from '../eval/frame-state';
import { isModifierEnabled, modifierHistory } from '../modifiers';
import { vertexAdjacency } from '../mesh/sculpt';
import { OperatorError } from '../operators/context';
import { nameList } from '../operators/datablocks';
import { newId } from '../util/id';
import { jsonEqual } from '../util/json';
import { fixesOf, setFixes, tidyFix } from './fixes';

/*
 * The surface of a mesh as its armature moves it at a frame, and the way back from there to its rest, where the
 * surfaces of corrections are kept (armature/surfaces.ts, docs/film-animation.md "Surfaces").
 */

/** Most places one surface moves, and all surfaces of a figure together. */
export const MOST_PLACES = 12_000;
export const MOST_PLACES_KEPT = 120_000;

/** How far a mesh is shifted to find out how its places go along (m). */
const PROBE = 1e-3;

/** The matrix of a vertex's shifts turned round; where it lost a direction that one counts for nothing. */
function wayBack(m: readonly number[], out: Float64Array, at: number): void {
  // (m: columns are where the three axes at rest lead) back = (mᵀm + λ)⁻¹ mᵀ
  const g = [0, 0, 0, 0, 0, 0];
  const dot = (i: number, j: number) =>
    m[3 * i] * m[3 * j] + m[3 * i + 1] * m[3 * j + 1] + m[3 * i + 2] * m[3 * j + 2];
  const bias = 1e-4 * (dot(0, 0) + dot(1, 1) + dot(2, 2)) + 1e-12;
  g[0] = dot(0, 0) + bias;
  g[1] = dot(0, 1);
  g[2] = dot(0, 2);
  g[3] = dot(1, 1) + bias;
  g[4] = dot(1, 2);
  g[5] = dot(2, 2) + bias;
  const a = g[3] * g[5] - g[4] * g[4];
  const b = g[2] * g[4] - g[1] * g[5];
  const c = g[1] * g[4] - g[2] * g[3];
  const det = g[0] * a + g[1] * b + g[2] * c;
  const inv = [
    [a, b, c],
    [b, g[0] * g[5] - g[2] * g[2], g[1] * g[2] - g[0] * g[4]],
    [c, g[1] * g[2] - g[0] * g[4], g[0] * g[3] - g[1] * g[1]],
  ];
  for (let r = 0; r < 3; r++)
    for (let k = 0; k < 3; k++) {
      let v = 0;
      for (let i = 0; i < 3; i++) v += inv[r][i] * m[3 * i + k];
      out[at + 3 * r + k] = v / det;
    }
}

const inWorld = (positions: readonly number[], m: Readonly<Mat4>): number[] => {
  const out = new Array<number>(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]];
    for (let k = 0; k < 3; k++) out[i + k] = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
  }
  return out;
};

export const trianglesOf = (m: MeshData): Uint32Array => {
  const out: number[] = [];
  for (const f of m.faces) for (let i = 1; i + 1 < f.length; i++) out.push(f[0], f[i], f[i + 1]);
  return Uint32Array.from(out);
};

/** How a figure is looked at. */
export interface SeenHow {
  evaluator?: SceneEvaluator;
  preview?: FramePreview | null;
  /** The shot it is seen in: that says what it wears. */
  shot?: string | null;
}

/** A mesh as it is seen at a frame, to be worked on there. */
export class PosedSurface {
  /** Where its vertices are in the world: what works on the surface changes these. */
  readonly mesh: MeshData;
  /** Its stored places, before the armature moves them. */
  readonly rest: readonly number[];
  /** Where they were in the world when it was taken up. */
  readonly was: readonly number[];
  private readonly back: Float64Array;
  private readonly ways: readonly (readonly number[])[];

  constructor(
    readonly doc: SceneDoc,
    readonly object: ObjectData,
    readonly frame: number,
    o: SeenHow = {},
  ) {
    const base = object.type === 'MESH' && object.data ? doc.getMesh(object.data) : null;
    if (!base) throw new OperatorError(`'${object.name}' has no mesh`, 'INVALID_PARAMS');
    const odd = object.modifiers.find(
      (m) => isModifierEnabled(m, { forRender: true, editMode: false }) && modifierHistory(m),
    );
    if (odd)
      throw new OperatorError(
        `'${object.name}' has the modifier '${odd.name}', which goes by the frames before: its surface is not to be corrected frame by frame`,
        'FAILED',
      );
    const evaluator = o.evaluator ?? new SceneEvaluator(doc);
    const only = new Set([object.id]);
    const seen = (shift?: number) => {
      const meshOverrides = new Map<string, MeshData>();
      if (shift !== undefined)
        meshOverrides.set(object.id, {
          ...base,
          positions: base.positions.map((v, i) => (i % 3 === shift ? v + PROBE : v)),
        });
      const scene = evaluator.evaluate(frame, {
        forRender: true,
        only,
        noPhysics: true,
        meshOverrides,
        preview: o.preview ?? null,
        ...(o.shot ? { shot: o.shot } : {}),
      });
      const ev = scene.byId.get(object.id);
      if (!ev?.mesh) throw new OperatorError(`'${object.name}' is not seen at frame ${frame}`, 'FAILED');
      if (ev.mesh.positions.length !== base.positions.length)
        throw new OperatorError(
          `A modifier of '${object.name}' gives it other vertices (${ev.mesh.positions.length / 3} of ${base.positions.length / 3}): apply it, or leave it out, to correct the surface`,
          'FAILED',
        );
      return { mesh: ev.mesh, at: inWorld(ev.mesh.positions, ev.worldMatrix) };
    };
    const plain = seen();
    const ways = [0, 1, 2].map((k) => seen(k).at);
    this.rest = base.positions;
    this.was = plain.at;
    this.ways = ways;
    this.mesh = { ...plain.mesh, positions: plain.at.slice() };
    this.back = new Float64Array(base.positions.length * 3);
    const m = new Array<number>(9);
    for (let v = 0; v < base.positions.length; v += 3) {
      for (let i = 0; i < 3; i++)
        for (let k = 0; k < 3; k++) m[3 * i + k] = (ways[i][v + k] - plain.at[v + k]) / PROBE;
      wayBack(m, this.back, 3 * v);
    }
  }

  /** Where a shift of a vertex at rest takes it in the world. */
  inWorld(vertex: number, by: Readonly<Vec3>): Vec3 {
    const v = 3 * vertex;
    return [0, 1, 2].map((k) =>
      this.ways.reduce((t, way, i) => t + ((way[v + k] - this.was[v + k]) / PROBE) * by[i], 0),
    ) as Vec3;
  }

  /** What a shift of a vertex in the world is at rest. */
  atRest(vertex: number, by: Readonly<Vec3>): Vec3 {
    const b = this.back;
    const at = 9 * vertex;
    return [0, 1, 2].map(
      (r) => b[at + 3 * r] * by[0] + b[at + 3 * r + 1] * by[1] + b[at + 3 * r + 2] * by[2],
    ) as Vec3;
  }

  /** How far what was done to the surface moves each vertex at rest; null: nothing was done. */
  shifts(): Float64Array | null {
    const out = new Float64Array(this.was.length);
    let any = false;
    for (let v = 0; v < this.was.length; v += 3) {
      const by: Vec3 = [0, 1, 2].map((k) => this.mesh.positions[v + k] - this.was[v + k]) as Vec3;
      if (!(Math.hypot(...by) > 1e-6)) continue;
      any = true;
      out.set(this.atRest(v / 3, by), v);
    }
    return any ? out : null;
  }
}

/**
 * What moves each vertex of a mesh, as it is kept: the vertices that move, those next to them, which stay, and those
 * that lie at the very place of one that moves.
 */
export function surfaceOf(mesh: MeshData, shifts: Readonly<Float64Array>): Surface {
  const moves = (v: number) => Math.hypot(shifts[3 * v], shifts[3 * v + 1], shifts[3 * v + 2]) > 1e-5;
  const beside = vertexAdjacency(mesh);
  const of = mesh.positions.length / 3;
  const all = Array.from({ length: of }, (_, v) => v);
  const place = (v: number) => `${Float32Array.from(mesh.positions.slice(3 * v, 3 * v + 3)).join()}`;
  const places = new Set(all.filter(moves).map(place));
  const kept = all.filter((v) => moves(v) || beside[v].some(moves) || places.has(place(v)));
  return {
    at: Float32Array.from(kept.flatMap((v) => mesh.positions.slice(3 * v, 3 * v + 3))),
    by: Float32Array.from(kept.flatMap((v) => (moves(v) ? [...shifts.slice(3 * v, 3 * v + 3)] : [0, 0, 0]))),
    of,
  };
}

/** How far a correction moves each vertex of a mesh at a frame, in full strength. */
export function shiftsOf(mesh: MeshData, o: ObjectData, f: PoseFix, frame: number): Float64Array {
  const out = new Float64Array(mesh.positions.length);
  for (const { id, share } of surfaceAt(surfaceKeys(f, o.surfaces), frame)) {
    const { index, by } = findSurface(readSurface(o.surfaces![id]), mesh.positions);
    for (let i = 0; i < index.length; i++)
      for (let k = 0; k < 3; k++) out[3 * index[i] + k] += share * by[3 * i + k];
  }
  return out;
}

/** Two frames that are the same one. */
const NEAR = 1e-3;
/** With this begin the ids of surfaces that were laid over something: what is not was worked on by hand. */
const LAID = 'laid-';

/** Whether all a correction does to a mesh came from laying it: laid anew, nothing done by hand is lost. */
export function onlyLaid(f: Pick<PoseFix, 'keys'>, o: Pick<ObjectData, 'surfaces'>): boolean {
  const keys = surfaceKeys(f, o.surfaces);
  return keys.length > 0 && keys.every((k) => k.id.startsWith(LAID) || !o.surfaces![k.id]);
}

/** The surfaces of a mesh while one of its armature's corrections is changed. */
export interface SurfaceEdit {
  fix: PoseFix;
  surfaces: Record<string, string>;
}

/**
 * A change of a correction's surface of one mesh. Corrections are kept with their armature, surfaces with their mesh, so
 * that one of the two can come from somebody else, or be taken back without the other: what a change puts in the place
 * of something else is named before that, and both are kept until the next change.
 */
class Setting {
  readonly surfaces: Record<string, string>;
  keys: readonly FixKey[];
  private readonly was: readonly { frame: number; id: string }[];

  /** `was`: the correction as it was, where `fix` has lost some of that already. */
  constructor(
    private readonly mesh: MeshData,
    o: Pick<ObjectData, 'surfaces'>,
    private readonly fix: PoseFix,
    was: PoseFix = fix,
  ) {
    this.surfaces = { ...o.surfaces };
    this.was = surfaceKeys(was, this.surfaces);
    this.keys = fix.keys.map((k) => this.naming(k, [this.of(k) ?? []].flat()));
  }

  of(k: FixKey): string | undefined {
    return k.surfaces?.find((s) => Object.hasOwn(this.surfaces, s));
  }

  /** A frame that names these of the mesh's surfaces and no others. */
  private naming(k: FixKey, ids: readonly string[]): FixKey {
    if (!k.surfaces && !ids.length) return k;
    const { surfaces = [], ...rest } = k;
    const all = [...surfaces.filter((s) => !Object.hasOwn(this.surfaces, s)), ...ids];
    return all.length ? { ...rest, surfaces: all } : rest;
  }

  /** Shifts (null: none) in the place of what a frame had. */
  put(k: FixKey, shifts: Float64Array | null, laid = false): FixKey {
    const id = `${laid ? LAID : ''}${newId(8)}`;
    const text = shifts ? packSurface(surfaceOf(this.mesh, shifts)) : '';
    const now = this.naming(k, []);
    this.surfaces[id] = text;
    return { ...now, surfaces: [...(now.surfaces ?? []), id] };
  }

  at(frame: number, shifts: Float64Array | null, laid = false): void {
    const i = this.keys.findIndex((k) => Math.abs(k.frame - frame) < NEAR);
    this.keys =
      i >= 0
        ? this.keys.map((k, n) => (n === i ? this.put(k, shifts, laid) : k))
        : [...this.keys, this.put({ frame, bones: {} }, shifts, laid)].sort((a, b) => a.frame - b.frame);
  }

  get result(): SurfaceEdit {
    const { was } = this;
    const set = this.keys.filter((k) => this.of(k) !== undefined);
    const now = new Set(set.map((k) => this.of(k)!));
    const gone = was.filter((w) => !now.has(w.id));
    const keys = this.keys.map((k) => {
      const own = this.of(k);
      if (own === undefined) return k;
      const before = was.some((w) => w.id === own) ? undefined : nearestIn(was, k.frame);
      const others = gone.filter((w) => w !== before && nearestIn(set, w.frame) === k);
      return this.naming(k, [own, ...(before ? [before.id] : []), ...others.map((w) => w.id)]);
    });
    return { fix: { ...this.fix, keys }, surfaces: this.surfaces };
  }
}

const nearestIn = <T extends { frame: number }>(list: readonly T[], frame: number): T | undefined =>
  list.length
    ? list.reduce((a, b) => (Math.abs(b.frame - frame) < Math.abs(a.frame - frame) ? b : a))
    : undefined;

/**
 * A correction whose surface of a mesh is set at a frame: as given there from now on, at the other frames it was set
 * at as it was. `throughout`: changed by as much at all of them.
 */
export function setSurface(
  mesh: MeshData,
  o: ObjectData,
  f: PoseFix,
  frame: number,
  shifts: Float64Array,
  throughout = false,
): SurfaceEdit {
  const now = new Setting(mesh, o, f);
  const fresh = !f.keys.some((k) => now.of(k) !== undefined);
  if (throughout && !fresh) {
    const was = shiftsOf(mesh, o, f, frame);
    now.keys = f.keys.map((k) => {
      if (now.of(k) === undefined) return k;
      const there = shiftsOf(mesh, o, { ...f, keys: [k] }, k.frame);
      return now.put(
        k,
        there.map((v, i) => v + shifts[i] - was[i]),
      );
    });
  } else {
    // (a mesh that comes to a correction set at other frames already is as it was there)
    if (fresh) now.keys = f.keys.map((k) => now.put(k, null));
    now.at(frame, shifts);
  }
  return now.result;
}

/** A correction whose surface of a mesh is given at some frames, and by nothing else any more. `was`: as it was. */
export function laySurfaces(
  mesh: MeshData,
  o: ObjectData,
  f: PoseFix,
  shapes: readonly { frame: number; shifts: Float64Array | null }[],
  was: PoseFix = f,
): SurfaceEdit {
  const bare = withoutSurfaces(f, [o]);
  const keys = bare.keys.filter((k) => Object.keys(k.bones).length || k.surfaces?.length);
  const now = new Setting(mesh, o, { ...bare, keys }, was);
  for (const s of shapes) now.at(s.frame, s.shifts, true);
  return now.result;
}

/** A correction whose surface of a mesh is set at a frame too, as it is there. */
export function setSurfaceHere(mesh: MeshData, o: ObjectData, f: PoseFix, frame: number): SurfaceEdit {
  const now = new Setting(mesh, o, f);
  const there = f.keys.find((k) => Math.abs(k.frame - frame) < NEAR);
  if (!there || now.of(there) === undefined) now.at(frame, shiftsOf(mesh, o, f, frame), onlyLaid(f, o));
  return now.result;
}

/** A mesh that becomes part of another one: its vertices begin there at `start`, moved by `to`. */
export interface JoinedSurface {
  object: ObjectData;
  mesh: MeshData;
  start: number;
  to: Mat4 | null;
}

/**
 * Gives an object whose mesh now holds others too what corrections of their armature do to all of them. `parts`: the
 * object as it was and those it took in, which are to be gone afterwards.
 */
export function joinSurfaces(
  doc: SceneDoc,
  id: string,
  mesh: MeshData,
  parts: readonly JoinedSurface[],
): void {
  const arm = doc.getObject(moverOf(parts[0].object) ?? '');
  const moved = parts.filter((p) => p.object.surfaces && moverOf(p.object) === arm?.id);
  if (!arm || !moved.length) return;
  const surfaces: Record<string, string> = {};
  const fixes = fixesOf(arm).map((f) => {
    const frames = new Set(moved.flatMap((p) => surfaceKeys(f, p.object.surfaces).map((k) => k.frame)));
    if (!frames.size) return f;
    const laid = moved.every((p) => !surfaceKeys(f, p.object.surfaces).length || onlyLaid(f, p.object));
    const bare = withoutSurfaces(
      f,
      moved.map((p) => p.object),
    );
    const keys = bare.keys.map((k) => {
      if (!frames.has(k.frame)) return k;
      const shifts = new Float64Array(mesh.positions.length);
      for (const p of moved) {
        const by = shiftsOf(p.mesh, p.object, f, k.frame);
        for (let v = 0; v < by.length; v += 3) {
          const d: Vec3 = [by[v], by[v + 1], by[v + 2]];
          shifts.set(p.to ? transformDirection3(p.to, d) : d, 3 * p.start + v);
        }
      }
      const key = `${laid ? LAID : ''}${newId(8)}`;
      surfaces[key] = shifts.some((v) => v) ? packSurface(surfaceOf(mesh, shifts)) : '';
      return { ...k, surfaces: [...(k.surfaces ?? []), key] };
    });
    return { ...bare, keys };
  });
  setFixes(doc, arm.id, fixes);
  keepSurfaces(doc, id, surfaces, fixes);
}

/** Takes the surface of some meshes out of a correction (all without `objects`), and what was set at a frame. */
export function withoutSurfaces(f: PoseFix, objects: readonly ObjectData[], frame?: number): PoseFix {
  const gone = new Set(objects.flatMap((o) => Object.keys(o.surfaces ?? {})));
  return {
    ...f,
    keys: f.keys.map((k) => {
      if (!k.surfaces || (frame !== undefined && Math.abs(k.frame - frame) >= NEAR)) return k;
      const { surfaces, ...rest } = k;
      const left = surfaces.filter((s) => !gone.has(s));
      return left.length ? { ...rest, surfaces: left } : rest;
    }),
  };
}

/** Keeps the surfaces of a mesh its armature's corrections ask for, and lets go of the others. */
export function keepSurfaces(
  doc: SceneDoc,
  id: string,
  surfaces: Readonly<Record<string, string>> | undefined,
  fixes: readonly PoseFix[],
): void {
  const asked = surfacesAsked(fixes, surfaces);
  const left = Object.fromEntries(Object.entries(surfaces ?? {}).filter(([s]) => asked.has(s)));
  const now = doc.getObject(id)?.surfaces;
  if (!asked.size) {
    if (now) doc.clearFields('objects', id, ['surfaces']);
  } else if (!jsonEqual(left, now)) doc.updateObject(id, { surfaces: left });
}

/**
 * Lets go of surfaces no correction of an armature asks for any more, and of what corrections say of surfaces that are
 * gone or do nothing. The names of the corrections of which nothing was left.
 */
export function sweepSurfaces(doc: SceneDoc, arm: string): string[] {
  const meshes = movedMeshes(doc, arm);
  const all = fixesOf(doc.getObject(arm));
  const gone: string[] = [];
  const fixes = all.flatMap((f) => {
    const kept = new Set(
      meshes.flatMap((o) =>
        surfaceKeys(f, o.surfaces).some(({ id }) => o.surfaces![id])
          ? [...surfacesAsked([f], o.surfaces)]
          : [],
      ),
    );
    if (f.keys.every((k) => k.surfaces?.every((s) => kept.has(s)) ?? true)) return f;
    const left = tidyFix({
      ...f,
      keys: f.keys.map(({ surfaces, ...k }) => {
        const still = surfaces?.filter((s) => kept.has(s));
        return still?.length ? { ...k, surfaces: still } : k;
      }),
    });
    if (!left) gone.push(f.name);
    return left ?? [];
  });
  if (fixes.length !== all.length || fixes.some((f, i) => f !== all[i])) setFixes(doc, arm, fixes);
  for (const o of meshes) if (o.surfaces) keepSurfaces(doc, o.id, o.surfaces, fixes);
  return gone;
}

/** What is said when a figure has got other parts, and corrections were only about the surface of what is gone. */
export function bareNow(doc: SceneDoc, arm: string): string[] {
  const gone = sweepSurfaces(doc, arm);
  if (!gone.length) return [];
  const one = gone.length === 1;
  return [
    `${one ? 'The correction' : 'The corrections'} ${nameList(gone)} ${one ? 'was' : 'were'} about a surface ${doc.getObject(arm)?.name ?? 'the figure'} no longer has, and went with it`,
  ];
}

/** Bones a surface may be noted by, of those of the body nearest to it. */
const NOTED = 4;
/** Of all that is moved, so much lies nearest to each of them. */
const NOTED_SHARE = 0.1;

/** The bones of a body nearest to what of a mesh is moved: how they are turned tells whether it still fits. */
export function bonesUnder(doc: SceneDoc, arm: ObjectData, o: ObjectData, shifts: Float64Array): string[] {
  const body = doc.getArmature(arm.data!)!.bones.filter((b) => !SWINGS.test(b.name));
  const at = doc.getMesh(o.data!)!.positions;
  const to = multiply4(invert4(doc.worldMatrix(arm.id)), doc.worldMatrix(o.id));
  const by = new Map<string, number>();
  let all = 0;
  for (let v = 0; v < shifts.length; v += 3) {
    const far = Math.hypot(shifts[v], shifts[v + 1], shifts[v + 2]);
    if (far < 1e-5) continue;
    const bone = nearestBone(transformPoint3(to, [at[v], at[v + 1], at[v + 2]]), body);
    if (bone) by.set(bone.name, (by.get(bone.name) ?? 0) + far);
    all += far;
  }
  return [...by]
    .filter(([, far]) => far > NOTED_SHARE * all)
    .sort((a, b) => b[1] - a[1])
    .slice(0, NOTED)
    .map(([name]) => name);
}

/** How many places the surfaces of some meshes move. */
export const placesOf = (surfaces: Readonly<Record<string, string>> | undefined): number =>
  Object.values(surfaces ?? {}).reduce((n, s) => n + readSurface(s).at.length / 3, 0);

/** The places of a correction on a mesh, and how far the farthest is moved (m). */
export function surfaceSize(f: PoseFix, o: ObjectData): { places: number; most: number } | null {
  let places = 0;
  let most = 0;
  for (const { id } of surfaceKeys(f, o.surfaces)) {
    const { by } = readSurface(o.surfaces![id]);
    let n = 0;
    for (let i = 0; i < by.length; i += 3) {
      const far = Math.hypot(by[i], by[i + 1], by[i + 2]);
      if (far > 1e-5) n++;
      most = Math.max(most, far);
    }
    places = Math.max(places, n);
  }
  return places ? { places, most } : null;
}
