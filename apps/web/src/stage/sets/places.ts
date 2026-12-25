import { signal, type Signal } from '@preact/signals';
import { listSets, type SceneDoc, type SetRecord, type SetSpot, type Vec3 } from '@3d-editor/core';
import { shownFrame } from '../../editor/shown-frame';
import type { ProjectSession } from '../../project/session';
import { actorsIn } from '../creator/draft';
import { placeNow } from '../look/shown-shot';

/* Where people, things and effects can be put: the marks of the sets, and the 3D cursor. */

export interface Place {
  id: string;
  label: string;
  at: Vec3;
  /** 0 faces the front (−Y), 90 faces +X. */
  facing_deg: number;
  set?: SetRecord;
  spot?: SetSpot;
}

/** The script scene somebody works on ('' = none): that of the shot at the current frame. */
export const sceneNow = (s: ProjectSession): string => placeNow(s, shownFrame(s))?.scene ?? '';

/** The set the shot at the current frame plays in, else the first one. */
export function setNow(s: ProjectSession): SetRecord | null {
  const sets = listSets(s.doc);
  const own = s.doc.getFilm().scenes[sceneNow(s)]?.set;
  return sets.find((x) => x.collection === own) ?? sets[0] ?? null;
}

const degrees = (yaw: number): number => Math.round((yaw * 1800) / Math.PI) / 10;
const near = (a: Readonly<Vec3>, b: Readonly<Vec3>, d: number): boolean =>
  Math.hypot(a[0] - b[0], a[1] - b[1]) < d && Math.abs(a[2] - b[2]) < 1.5;

/** Marks of a set that nobody stands on, by where the actors are stored. */
function freeMarks(doc: SceneDoc, set: SetRecord): SetSpot[] {
  const stand = actorsIn(doc).map((a) => doc.getObject(a.id)!.location);
  return set.spots.filter((x) => x.kind === 'mark' && !stand.some((p) => near(p, x.at, 0.4)));
}

/** Places for somebody new, the best first: free marks of the set in use, then the cursor. */
export function placesFor(s: ProjectSession): Place[] {
  const set = setNow(s);
  const marks: Place[] = set
    ? freeMarks(s.doc, set).map((spot) => ({
        id: `${set.root} ${spot.name}`,
        label: `${set.name}: ${spot.name.replaceAll('_', ' ')}`,
        at: spot.at,
        facing_deg: degrees(spot.yaw),
        set,
        spot,
      }))
    : [];
  const cursor: Place = {
    id: 'cursor',
    label: '3D cursor',
    at: [...s.state.$cursorLocation.value] as Vec3,
    facing_deg: 0,
  };
  return [...marks, cursor];
}

/** The spots shown over the viewport while a panel offers them; `hover`: the one under the pointer there. */
export interface ShownSpots {
  set: string;
  hover: string;
}

const shown = new WeakMap<object, Signal<ShownSpots | null>>();
export function spotsShown(view: object): Signal<ShownSpots | null> {
  let v = shown.get(view);
  if (!v) shown.set(view, (v = signal<ShownSpots | null>(null)));
  return v;
}
