import { takeThings, type ObjectData, type SceneDoc, type Thing } from '@3d-editor/core';
import type { PersonLook } from './protocol';

/*
 * Figures from other programs for the studio: no spec describes them, so each is taken out of the project
 * (core library/take.ts) into a small one of its own, which the worker opens. It is taken when its picture
 * is asked for, and goes by a key that is another one when its meshes or surfaces have changed.
 */

/** Small projects kept: some are of several megabytes. */
const KEPT = 3;
const figures = new Map<string, () => Uint8Array>();

/** The meshes that go by the bones of an armature, those included that do not hang under it. */
function partsOf(doc: SceneDoc, armature: string): ObjectData[] {
  return doc
    .listObjects()
    .filter(
      (o) =>
        o.type === 'MESH' &&
        (o.parent === armature ||
          o.modifiers.some((m) => m.type === 'ARMATURE' && m.params.object === armature)),
    );
}

/** FNV-1a. */
function print(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/** A figure with a skeleton as the studio draws it, whether it is an actor already or not. */
export function figureLook(doc: SceneDoc, armature: string): PersonLook {
  const o = doc.getObject(armature);
  const parts = partsOf(doc, armature);
  const surfaces = new Set(parts.flatMap((p) => p.material_slots));
  const figure = `${armature} ${print(
    JSON.stringify([
      o?.data,
      o?.scale,
      o?.custom_props?.film_character,
      parts.map((p) => [
        p.id,
        p.data,
        p.data && [doc.meshVersion(p.data), doc.meshAttrVersion(p.data, 'shape_keys')],
        p.material_slots,
      ]),
      [...surfaces].map((m) => m && doc.getMaterial(m)),
    ]),
  )}`;
  if (!figures.has(figure)) {
    let made: Uint8Array | null = null;
    figures.set(figure, () => {
      // nothing is kept of one that is gone: an undo may bring it back under the same key
      if (!made && !doc.getObject(armature)) throw new Error('This figure is gone');
      const one = (x: ObjectData): Thing => ({
        kind: x.id === armature && x.custom_props?.desk_role === 'actor' ? 'CHARACTER' : 'OBJECT',
        id: x.id,
        name: x.name,
        about: '',
        objects: 1,
      });
      return (made ??= takeThings(
        doc,
        [o!, ...parts.filter((p) => p.parent !== armature)].map(one),
      ).doc.encodeState());
    });
    for (const k of figures.keys()) {
      if (figures.size <= KEPT) break;
      if (k !== figure) figures.delete(k);
    }
  }
  return { figure };
}

/** The small project of a figure somebody has asked a picture of. */
export function figureProject(figure: string): Uint8Array {
  const make = figures.get(figure);
  if (!make) throw new Error('This figure has changed: its picture is asked for again');
  return make();
}
