import { yawOf } from '../desk/characters/locomotion';
import type { SceneDoc } from '../doc/scene-doc';
import { liesAlways, lyingThings, type LyingThings } from '../eval/still';
import { collectionMembers } from '../instancing/collections';
import { invert4, multiply4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { transformDirection3, transformPoint3 } from '../math/vec3';
import { pieceOf, readSet } from '../sets/write';
import type { StageMark } from './stage-marks';

/** The objects that carry places of a set, by the keys the set has for them. */
export function spotCarriers(doc: SceneDoc, root: string): (key: string | undefined) => string | undefined {
  const known = new Map<string, string | undefined>();
  return (key) => {
    if (key === undefined) return undefined;
    if (!known.has(key)) known.set(key, pieceOf(doc, root, key)?.id);
    return known.get(key);
  };
}

/** How far a thing is from where it was built, as a matrix, when it lies at `at`. */
export const movedTo = (doc: SceneDoc, id: string, at: Readonly<Mat4>): Mat4 =>
  multiply4(at, invert4(doc.worldMatrix(id)));

/**
 * The same as somebody sees it who does not rock with it: where it has gone on the floor and how it has turned there.
 */
export function levelled(doc: SceneDoc, id: string, by: Readonly<Mat4>): Mat4 {
  const built = doc.worldMatrix(id);
  const from: Vec3 = [built[12], built[13], built[14]];
  const to = transformPoint3(by, from);
  const turn = turnedBy(by, 0);
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const at = [to[0] - c * from[0] + s * from[1], to[1] - s * from[0] - c * from[1]];
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, at[0], at[1], 0, 1];
}

/** A way on the floor, carried along. */
export const turnedBy = (by: Readonly<Mat4>, yaw: number): number =>
  yawOf(transformDirection3(by, [Math.sin(yaw), -Math.cos(yaw), 0]));

/**
 * The marks of a set: those set.create gave it, and empties of its collection called 'Mark …'. Those on something that
 * goes somewhere are where it lies now, if something is worked out on it (eval/still.ts), else where it was built.
 */
export function stageMarks(doc: SceneDoc, set: string | null): StageMark[] {
  if (!set || !doc.getCollection(set)) return [];
  const still = lyingThings(doc);
  return marksAsBuilt(doc, set).map((m) => {
    const by = lyingOff(doc, m.on, still);
    return by ? { ...m, at: transformPoint3(by, m.at), yaw: turnedBy(by, m.yaw) } : m;
  });
}

/** How far what a place belongs to is from where it was built, as it lies now (eval/still.ts); null: it is there. */
export function lyingOff(
  doc: SceneDoc,
  on: string | undefined,
  still: LyingThings | null = lyingThings(doc),
): Mat4 | null {
  if (!still) return null;
  for (let o = on ? doc.getObject(on) : null; o; o = o.parent ? doc.getObject(o.parent) : null) {
    const at = liesAlways(still, o.id);
    if (at) return movedTo(doc, o.id, at);
  }
  return null;
}

function marksAsBuilt(doc: SceneDoc, set: string): StageMark[] {
  const record = readSet(doc, set);
  const on = record ? spotCarriers(doc, record.root) : () => undefined;
  const own = (record?.spots ?? [])
    .filter((s) => s.kind === 'mark')
    .map((s): StageMark => {
      const carrier = on(s.on);
      return {
        name: s.name,
        at: s.at,
        yaw: s.yaw,
        radius: s.radius ?? 0.5,
        note: s.note,
        ...(carrier ? { on: carrier } : {}),
      };
    });
  const byHand: StageMark[] = [];
  for (const o of collectionMembers(doc, set)) {
    const name = o.type === 'EMPTY' ? /^mark\b[\s:._-]*(.+)$/i.exec(o.name)?.[1] : undefined;
    if (!name) continue;
    const m = doc.worldMatrix(o.id);
    byHand.push({
      name,
      at: [m[12], m[13], m[14]],
      yaw: yawOf([-m[4], -m[5], 0]),
      radius: /\bseat\b/i.test(name) ? 0 : 1,
      note: '',
      ...(o.parent ? { on: o.parent } : {}),
    });
  }
  // by name: the order of a document's objects tells nothing
  return [...own, ...byHand.sort((a, b) => (a.name < b.name ? -1 : 1))];
}
