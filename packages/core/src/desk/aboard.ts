import { createConstraint } from '../constraints/catalogue';
import { axisLengths } from '../constraints/math';
import { childOfInverseMatrix, childOfMatrices } from '../constraints/relation';
import type { SceneDoc } from '../doc/scene-doc';
import type { ConstraintData, FCurve, ObjectData, ShotData } from '../doc/types';
import { frameInput } from '../eval/frame-input';
import { FrameState } from '../eval/frame-state';
import { lyingThings, whileStill, type Lying, type LyingThings } from '../eval/still';
import { identity4, invert4 } from '../math/mat4';
import type { Mat4 } from '../math/types';

/*
 * Who is aboard of something that goes somewhere - a boat, a cart, a lift - is tied to it by a constraint 'Aboard …'.
 * Their own keys tell where they are while the thing lies where it was tied to; what it has done since comes from the
 * constraint. Whoever writes such keys does so while it lies there (eval/still.ts). A camera beside the thing goes along
 * with it level, as from another boat that keeps up with it; one that is on it rocks with it.
 */

const TIE = 'Aboard ';

export const isTie = (c: ConstraintData): boolean => c.type === 'CHILD_OF' && c.name.startsWith(TIE);

/** The path of a constraint's influence on its object. */
export const influencePath = (name: string): string => `constraints[${JSON.stringify(name)}].influence`;

const WHOLE = new Set(['location', 'rotation_euler']);

const varies = (c: FCurve): boolean =>
  !!c.modifiers?.length || c.keyframes.some((k) => Math.abs(k.value - c.keyframes[0].value) > 1e-4);

/** The objects a driver moves as a whole. */
export const drivenWhole = (doc: SceneDoc): Set<string> =>
  new Set(
    doc.listDrivers().flatMap((d) => (d.target_type === 'object' && WHOLE.has(d.path) ? d.target_id : [])),
  );

/** Whether clips may move an object itself: what only has its hair and clothes swing (clips/follow-track.ts) stays put. */
export const clipsMove = (doc: SceneDoc, o: ObjectData): boolean =>
  Array.isArray(o.nla_tracks) &&
  o.nla_tracks.length > 0 &&
  o.nla_tracks.some(
    (t) => !t.strips.length || t.strips.some((s) => !frameInput(doc).action(s.action)?.follow),
  );

/** Whether something goes somewhere by itself, as a whole: by its keys, a clip, a driver, a constraint, the waves. */
export const goesByItself = (doc: SceneDoc, o: ObjectData, driven = drivenWhole(doc)): boolean =>
  !!o.float ||
  driven.has(o.id) ||
  o.constraints.some((c) => !c.mute && c.target && !isTie(c)) ||
  clipsMove(doc, o) ||
  !!frameInput(doc)
    .curves.get(`object:${o.id}`)
    ?.some((c) => WHOLE.has(c.path) && varies(c));

/** Whether something hangs from what goes somewhere by itself. */
export function hangsFromMover(doc: SceneDoc, id: string): boolean {
  const driven = drivenWhole(doc);
  for (let o = doc.getObject(id); o?.parent;) {
    o = doc.getObject(o.parent);
    if (o && goesByItself(doc, o, driven)) return true;
  }
  return false;
}

type TieParams = Parameters<typeof childOfMatrices>[1];
const paramsOf = (c: ConstraintData): TieParams => c.params as unknown as TieParams;

/** What a level tie leaves out: how the thing rolls and pitches, and its size. */
const LEVEL = {
  use_rotation_x: false,
  use_rotation_y: false,
  use_scale_x: false,
  use_scale_y: false,
  use_scale_z: false,
};

/** A tie to a thing that lies at `at` for whoever it holds. */
export function tieTo(doc: SceneDoc, on: string, at: Readonly<Mat4>, level = false): ConstraintData {
  const c = createConstraint('CHILD_OF', {
    name: `${TIE}${doc.getObject(on)?.name ?? on}`,
    target: on,
    show_expanded: false,
    params: { set_inverse_pending: false, ...(level ? LEVEL : {}) },
  });
  return { ...c, params: { ...c.params, inverse_matrix: [...childOfInverseMatrix([...at], paramsOf(c))] } };
}

/** What of a thing's place a tie takes over. */
const takenBy = (c: ConstraintData, at: Mat4): Mat4 => childOfMatrices(at, paramsOf(c)).parent;

/** The place of the thing a tie holds to, as the owner's own keys have it. */
function placeOf(doc: SceneDoc, c: ConstraintData): Mat4 {
  const at = invert4([...(c.params.inverse_matrix as number[])]);
  if (c.params.use_scale_x !== false) return at;
  const size = axisLengths(doc.worldMatrix(c.target!));
  return at.map((v, i) => (i < 12 ? v * size[i >> 2] : v)) as Mat4;
}

const tieOf = (doc: SceneDoc, camera: string | null): (ConstraintData & { target: string }) | null => {
  const c = camera ? doc.getObject(camera)?.constraints.find(isTie) : undefined;
  return c?.target && doc.has('objects', c.target) ? { ...c, target: c.target } : null;
};

/** What a camera goes along with; null for nothing. */
export const carrierOfCamera = (doc: SceneDoc, camera: string | null): string | null =>
  tieOf(doc, camera)?.target ?? null;

/** Has a camera go along with a thing that lies at `at` for its own keys; null: with nothing. */
export function tieCamera(
  doc: SceneDoc,
  camera: string,
  tie: { on: string; at: Readonly<Mat4>; level: boolean } | null,
): void {
  const o = doc.getObject(camera);
  if (!o || (!tie && !o.constraints.some(isTie))) return;
  const rest = o.constraints.filter((c) => !isTie(c));
  doc.updateObject(camera, {
    constraints: tie ? [tieTo(doc, tie.on, tie.at, tie.level), ...rest] : rest,
  });
}

/** Where the thing a camera is tied to is for whoever asks for a move of it, and where it lies for the camera's keys. */
export interface TiedPlace {
  seen(frame: number): Mat4;
  lies: Mat4;
}

/** Runs what writes a camera's keys while the thing it goes along with, if any, lies where these keys have it. */
export function asTied<T>(doc: SceneDoc, camera: string, run: (tie: TiedPlace | null) => T): T {
  const c = tieOf(doc, camera);
  if (!c) return run(null);
  const lying = lyingThings(doc);
  const seen = (frame: number): Mat4 =>
    takenBy(c, new FrameState(doc, Math.round(frame), null, { lying }).world(c.target) ?? identity4());
  const at = placeOf(doc, c);
  return whileStill(doc, new Map([[c.target, [{ at }]]]), () => run({ seen, lies: takenBy(c, at) }));
}

/** What carries cameras of some shots, lying in each of these where it finds it. */
export function lyingInShots(
  doc: SceneDoc,
  shots: readonly ShotData[],
  carrier: (s: ShotData) => string | null = (s) => carrierOfCamera(doc, s.camera),
): LyingThings {
  const out = new Map<string, Lying[]>();
  for (const s of shots) {
    const on = carrier(s);
    if (!on) continue;
    const at = new FrameState(doc, s.frame_start).world(on);
    if (at) out.set(on, [...(out.get(on) ?? []), { at, from: s.frame_start, to: s.frame_end }]);
  }
  return out;
}
