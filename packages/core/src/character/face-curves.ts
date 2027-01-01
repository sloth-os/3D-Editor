import { createFCurve } from '../anim/fcurve';
import { bonePath } from '../desk/characters/keys';
import type { ActorMeta } from '../desk/characters/rig';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { FCurve, Keyframe, ObjectData } from '../doc/types';
import { OperatorError } from '../operators/context';
import { boneChannel } from './face-controls';
import type { FaceMeasures } from './face-measures';
import { BREATH, bakeFace, readFaceEvent, type FaceEvent } from './face-track';
import { characterParts } from './parts';

/*
 * The curves of a character's face in a document. Its events are kept on the armature (custom property
 * `film_face`); every change makes the curves of the head's shape keys and of the face's bones from
 * all of them. A curve somebody edited by hand since is left as it is, with a word about it.
 */

/** Custom property of a character: the events of its face and what the curves made of them were. */
export const FILM_FACE_PROP = 'film_face';

/** The most events a face may have. */
export const FACE_EVENT_LIMIT = 4000;

interface StoredFace {
  events: FaceEvent[];
  /** Hash of the keys of each curve as they were made. */
  curves: Record<string, string>;
}

/** The events of a character's face, in the order they were given. */
export function faceEvents(o: Pick<ObjectData, 'custom_props'> | null): FaceEvent[] {
  return storedFace(o).events;
}

/** What a character's face is acted with, as it is stored. */
function storedFace(o: Pick<ObjectData, 'custom_props'> | null): StoredFace {
  const text = o?.custom_props?.[FILM_FACE_PROP];
  if (typeof text !== 'string') return { events: [], curves: {} };
  try {
    const x = JSON.parse(text) as { events?: unknown; curves?: unknown };
    const events = Array.isArray(x.events) ? x.events.map(readFaceEvent).filter((e) => e !== null) : [];
    const curves = Object.fromEntries(
      Object.entries((x.curves ?? {}) as Record<string, unknown>).filter(([, h]) => typeof h === 'string'),
    ) as Record<string, string>;
    return { events, curves };
  } catch {
    return { events: [], curves: {} };
  }
}

/** A short fingerprint of a curve's keys. */
function fingerprint(keys: readonly Keyframe[]): string {
  let h = 2166136261;
  const add = (x: string) => {
    for (let i = 0; i < x.length; i++) h = Math.imul(h ^ x.charCodeAt(i), 16777619);
  };
  for (const k of keys)
    add(
      `${k.frame.toFixed(2)}:${k.value.toFixed(4)}:${k.interpolation}:${k.handle_left ?? ''}:${k.handle_right ?? ''};`,
    );
  return (h >>> 0).toString(36);
}

export type CurveTarget = Pick<FCurve, 'target_type' | 'target_id' | 'path' | 'index'>;

/** Where a channel of the face lives in the document. */
function targetOf(actor: string, headMesh: string | null, id: string): CurveTarget | null {
  if (id.includes(':')) {
    const { bone, prop, index } = boneChannel(id);
    return { target_type: 'object', target_id: actor, path: bonePath(bone, prop), index };
  }
  if (!headMesh) return null;
  return {
    target_type: 'mesh',
    target_id: headMesh,
    path: `shape_keys[${JSON.stringify(id)}].value`,
    index: 0,
  };
}

/** The mesh with the shape keys of a character's face. */
function headMeshOf(doc: SceneDoc, actor: string): string | null {
  const part = characterParts(doc, actor).get('Head');
  return part ? (doc.getObject(part)?.data ?? null) : null;
}

/** Keys (fcurveKey) of the curves that are made from the events of a character's face. */
export function faceCurveKeys(doc: SceneDoc, actor: string): Set<string> {
  const { curves } = storedFace(doc.getObject(actor));
  const ids = Object.keys(curves);
  if (!ids.length) return new Set();
  const headMesh = headMeshOf(doc, actor);
  return new Set(
    ids.flatMap((id) => {
      const target = targetOf(actor, headMesh, id);
      return target ? [fcurveKey(target)] : [];
    }),
  );
}

/** Whose face it is: its armature object, its name, its height in metres. */
export type FaceOwner = Pick<ActorMeta, 'id' | 'name' | 'height'>;

export interface FaceWritten {
  /** Curves the face has now. */
  curves: number;
  keys: number;
  warnings: string[];
}

/** Makes the curves of a character's face from its events. */
export function writeFace(
  doc: SceneDoc,
  meta: FaceOwner,
  face: FaceMeasures,
  events: readonly FaceEvent[],
): FaceWritten {
  if (events.length > FACE_EVENT_LIMIT)
    throw new OperatorError(
      `${meta.name}'s face would have ${events.length} events, more than ${FACE_EVENT_LIMIT}: take some away with character.face_clear`,
      'INVALID_PARAMS',
    );
  const headMesh = headMeshOf(doc, meta.id);
  const baked = bakeFace(face, events);
  const breath = baked.get(BREATH);
  baked.delete(BREATH);
  if (breath) {
    const lift = (k: number) => breath.map((x) => ({ ...x, value: Math.round(x.value * k * 1e6) / 1e6 }));
    baked.set('breath:ty', lift(0.0055 * meta.height));
    baked.set('breath:tz', lift(0.0035 * meta.height));
  }
  if (face.only) for (const id of [...baked.keys()]) if (!face.only.has(id)) baked.delete(id);
  const before = storedFace(doc.getObject(meta.id)).curves;
  const curves: Record<string, string> = {};
  const edited: string[] = [];
  let keys = 0;
  for (const id of new Set([...Object.keys(before), ...baked.keys()])) {
    const target = targetOf(meta.id, headMesh, id);
    if (!target) continue;
    const have = doc.getFCurve(fcurveKey(target));
    if (have && fingerprint(have.keyframes) !== before[id]) {
      if (baked.has(id)) edited.push(id);
      continue;
    }
    const made = baked.get(id);
    if (made) {
      doc.setFCurve({ ...(have ?? createFCurve(target)), keyframes: made });
      curves[id] = fingerprint(made);
      keys += made.length;
    } else if (have) doc.removeFCurve(fcurveKey(target));
  }
  const o = doc.getObject(meta.id)!;
  const { [FILM_FACE_PROP]: _old, ...props } = o.custom_props ?? {};
  doc.updateObject(meta.id, {
    custom_props: events.length ? { ...props, [FILM_FACE_PROP]: JSON.stringify({ events, curves }) } : props,
  });
  const warnings = edited.length
    ? [
        `${edited.length} curve(s) of ${meta.name}'s face have keys that were made or changed by hand (${edited.slice(0, 4).join(', ')}` +
          `${edited.length > 4 ? ', …' : ''}): they stay as they are. Delete their keys to have them follow the face's events again`,
      ]
    : [];
  return { curves: Object.keys(curves).length, keys, warnings };
}

/** Makes the curves anew after the character's face changed its measures. */
export function refreshFace(doc: SceneDoc, meta: FaceOwner, face: FaceMeasures): string[] {
  const events = faceEvents(doc.getObject(meta.id));
  return events.length ? writeFace(doc, meta, face, events).warnings : [];
}

/** The curves of a face, by their channels, that are as its events made them: nobody has changed them by hand. */
export function madeFaceCurves(doc: SceneDoc, actor: string): string[] {
  const { curves } = storedFace(doc.getObject(actor));
  const headMesh = headMeshOf(doc, actor);
  return Object.keys(curves).filter((id) => {
    const target = targetOf(actor, headMesh, id);
    const have = target && doc.getFCurve(fcurveKey(target));
    return !!have && fingerprint(have.keyframes) === curves[id];
  });
}

/**
 * Gives a face its events at other frames, after all curves of the scene were moved: the curves `made`
 * (madeFaceCurves, before that) are made from them again.
 */
export function moveFace(
  doc: SceneDoc,
  meta: FaceOwner,
  face: FaceMeasures,
  events: readonly FaceEvent[],
  made: readonly string[],
): string[] {
  const o = doc.getObject(meta.id)!;
  const headMesh = headMeshOf(doc, meta.id);
  const curves = { ...storedFace(o).curves };
  for (const id of made) {
    const target = targetOf(meta.id, headMesh, id);
    const have = target && doc.getFCurve(fcurveKey(target));
    if (have) curves[id] = fingerprint(have.keyframes);
  }
  doc.updateObject(meta.id, {
    custom_props: { ...o.custom_props, [FILM_FACE_PROP]: JSON.stringify({ events, curves }) },
  });
  return writeFace(doc, meta, face, events).warnings;
}
