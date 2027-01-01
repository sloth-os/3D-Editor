import {
  codedDepth,
  isActor,
  placeCorrections,
  shapeAt,
  type CorrectionKey,
  type LookCorrection,
  type PlacedShape,
  type SceneDoc,
} from '@3d-editor/core';
import type { ShotLightPicture, ShotPlace } from './shown-shot';

/* What the Look panel does with corrections of a part of the picture (stage/look/Corrections.tsx). */

/** Where a shape lies in the picture: shares of its width and height. */
export type Area = Pick<CorrectionKey, 'x' | 'y' | 'width' | 'height' | 'angle'>;

/** A correction with some of it changed while a hand moves: what the operator will make of it in the end. */
export function withValues(
  list: readonly LookCorrection[],
  name: string,
  values: Partial<Pick<LookCorrection, 'adjust' | 'amount' | 'where'>>,
): LookCorrection[] {
  return list.map((c) =>
    c.name === name
      ? {
          ...c,
          ...values,
          adjust: { ...c.adjust, ...values.adjust },
          where: { ...c.where, ...values.where },
        }
      : c,
  );
}

/** The same list with the shape of one of them at a place of this picture. */
export function withArea(
  list: readonly LookCorrection[],
  name: string,
  frame: number,
  area: Area,
): LookCorrection[] {
  const shape = list.find((c) => c.name === name)?.where.shape;
  if (!shape) return [...list];
  // (what it follows does not move while the hand does)
  const { follow: _, ...rest } = shape;
  return withValues(list, name, { where: { shape: { ...rest, keys: [{ frame, ...area }] } } });
}

/** The shape of a correction in the picture of a place, null when it has none there. */
export function areaOf(
  doc: SceneDoc,
  c: LookCorrection,
  place: Pick<ShotPlace, 'id' | 'camera' | 'frame'>,
  aspect: number,
): (Area & Pick<PlacedShape, 'kind' | 'points'>) | null {
  if (!c.where.shape) return null;
  // (also while it is switched off)
  const on = { ...c, amount: 1, from: undefined, to: undefined };
  const [{ shape }] = placeCorrections(doc, { corrections: [on] }, place, place.frame, aspect);
  return shape ? { ...shape, width: shape.width / aspect } : null;
}

/** Moves and sizes an area by a drag in shares of the picture; it stays large enough to be taken hold of. */
export function dragged(from: Area, dx: number, dy: number, size: boolean): Area {
  if (!size) return { ...from, x: hold(from.x + dx, -0.5, 1.5), y: hold(from.y + dy, -0.5, 1.5) };
  return {
    ...from,
    width: hold(from.width + 2 * dx, 0.03, 4),
    height: hold(from.height + 2 * dy, 0.03, 4),
  };
}
const hold = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)) * 1e4) / 1e4;

export interface NewCorrection {
  value: string;
  label: string;
  name: string;
  params: Record<string, unknown>;
}

/** What can be added at a place: the faces of the film's figures, everything but them, an area, the far, a colour. */
export function newCorrections(
  doc: SceneDoc,
  selected: string | null,
  picture: ShotLightPicture | null,
): NewCorrection[] {
  const people = doc.listObjects().filter((o) => isActor(doc, o.id));
  const thing = selected ? doc.getObject(selected) : null;
  const out: NewCorrection[] = [
    { value: 'area', label: 'An area of the picture', name: 'Area', params: { shape: {} } },
    ...people.map((o) => ({
      value: `face ${o.id}`,
      label: `The face of ${o.name}`,
      name: `Face of ${o.name}`,
      params: { who: o.id, shape: { follow: o.id }, exposure: 0.5 },
    })),
  ];
  if (people.length)
    out.push({
      value: 'room',
      label: 'Everything but the people',
      name: 'Around them',
      params: { who: people.map((o) => o.id), not: ['who'], exposure: -0.5 },
    });
  if (thing && !people.includes(thing))
    out.push({
      value: 'thing',
      label: `The selected ${thing.name}`,
      name: thing.name.slice(0, 70),
      params: { who: thing.id },
    });
  out.push(
    {
      value: 'far',
      label: 'What is far away',
      name: 'Far',
      params: { depth: { from: middleDepth(picture) }, exposure: -0.5 },
    },
    { value: 'colour', label: 'A colour', name: 'Colour', params: { colour: { hue: 30 } } },
  );
  return out;
}

/** The distance half of a picture is farther away than, in metres. */
export function middleDepth(p: Pick<ShotLightPicture, 'light'> | null): number {
  const d = p?.light.depth;
  if (!d) return 10;
  // (what shows the sky has no distance)
  const near = Uint16Array.from(d.filter((v) => v > 0)).sort();
  const at = near.length ? codedDepth(near[near.length >> 1]) : 10;
  return Math.max(0.1, Math.round(at * 10) / 10);
}

/** A name no other correction has: "Area", "Area 2" … */
export function freeName(list: readonly LookCorrection[], name: string): string {
  const taken = new Set(list.map((c) => c.name));
  for (let i = 1; ; i++) {
    const n = i === 1 ? name : `${name} ${i}`;
    if (!taken.has(n)) return n;
  }
}

/** How many keys the shape of a correction has, and whether one of them is at a frame. */
export function keysAt(c: LookCorrection, frame: number): { count: number; here: boolean } {
  const { shape } = c.where;
  if (!shape) return { count: 0, here: false };
  return {
    count: shape.keys.length,
    here: shapeAt(shape, frame) === shape.keys.find((k) => k.frame === frame),
  };
}
