import { docChangeToken } from '../doc/change-token';
import type { SceneDoc } from '../doc/scene-doc';
import type { CorrectionKey, LookSettings, ShotData } from '../doc/types';
import { DeskScene, type CameraView } from '../desk/layout';
import { isActor } from '../desk/characters';
import { getShots } from '../desk/shots';
import { correctionAmount, shapeAt, type PlacedCorrection, type PlacedShape } from '../look/corrections';
import type { Vec3 } from '../math';
import { lookedAt, thingBox } from './stage-shots';

/*
 * Where the corrections of a look lie in the picture of a shot at a frame (look/corrections.ts): the names of the
 * objects they are tied to, and the areas of the picture that go with a face or a thing.
 */

interface Reading {
  token: string | null;
  scenes: Map<number, DeskScene>;
  names: Map<string, readonly string[]>;
}
const readings = new WeakMap<SceneDoc, Reading>();

function readingOf(doc: SceneDoc): Reading {
  const token = docChangeToken(doc);
  let r = readings.get(doc);
  if (!r || token === null || r.token !== token)
    readings.set(doc, (r = { token, scenes: new Map(), names: new Map() }));
  return r;
}

function sceneOf(doc: SceneDoc, aspect: number): DeskScene {
  const { scenes } = readingOf(doc);
  let s = scenes.get(aspect);
  if (!s) scenes.set(aspect, (s = new DeskScene(doc, { aspect })));
  return s;
}

/** Names of the objects a correction means: those with these ids and all that hangs from them, those of collections. */
export function objectNames(doc: SceneDoc, ids: readonly string[]): readonly string[] {
  const { names } = readingOf(doc);
  const key = ids.join(' ');
  let out = names.get(key);
  if (!out) {
    const wanted = new Set(ids);
    const known = new Map<string, boolean>();
    const collections = new Map(doc.listCollections().map((c) => [c.id, c.parent]));
    const inside = (id: string | null | undefined): boolean => {
      const seen = new Set<string>();
      for (let c = id; c && !seen.has(c); c = collections.get(c)) {
        if (wanted.has(c)) return true;
        seen.add(c);
      }
      return false;
    };
    const objects = new Map(doc.listObjects().map((o) => [o.id, o]));
    const mine = (id: string, depth = 0): boolean => {
      let hit = known.get(id);
      if (hit === undefined) {
        const o = objects.get(id);
        hit =
          wanted.has(id) ||
          (!!o && (inside(o.collection) || (!!o.parent && depth < 200 && mine(o.parent, depth + 1))));
        known.set(id, hit);
      }
      return hit;
    };
    out = [...objects.values()]
      .filter((o) => mine(o.id))
      .map((o) => o.name)
      .sort();
    names.set(key, out);
  }
  return out;
}

/** What a shape follows, as the camera of a shot sees it. */
export interface FollowedPlace {
  /** Its middle, in shares of the picture from the left and the top. */
  x: number;
  y: number;
  /** Shares of the picture's height that one metre is there. */
  metre: number;
  /** Metres to the right and up that hold it: a head, a thing. */
  width: number;
  height: number;
}

/**
 * Where a face lies about its eyes, in parts of the way from them to the crown: its middle is under and behind
 * them (an area round it covers the cheek that is turned away from where it looks), and how large it is.
 */
const FACE = { down: 0.12, back: 0.3, width: 1.25, height: 1.5 };

type Shot = Pick<ShotData, 'id' | 'camera'>;

/** Where a figure's face or a thing is in the picture of a shot; null when it is not before the camera. */
export function followedPlace(
  doc: SceneDoc,
  id: string,
  shot: Shot,
  frame: number,
  aspect: number,
): FollowedPlace | null {
  const scene = sceneOf(doc, aspect);
  const view = shot.camera ? scene.camera(shot.camera, frame) : null;
  if (!view || !doc.getObject(id)) return null;
  const own = getShots(doc).find((s) => s.id === shot.id);
  const at = { id: shot.id, frame_start: own?.frame_start ?? frame, frame_end: own?.frame_end ?? frame };
  let middle: Vec3 | null;
  let [width, height] = [0.3, 0.3];
  const body = isActor(doc, id) ? scene.subject(id, frame) : null;
  if (body) {
    const up = [0, 1, 2].map((c) => body.head[c] - body.eyes[c]);
    const size = Math.max(0.02, Math.hypot(up[0], up[1], up[2]));
    const looks = body.face ?? body.facing;
    middle = [0, 1, 2].map((c) => body.eyes[c] - up[c] * FACE.down - looks[c] * size * FACE.back) as Vec3;
    [width, height] = [size * FACE.width, size * FACE.height];
  } else {
    middle = lookedAt(scene, id, frame, at);
    const box = thingBox(scene, id, { ...at, frame_start: frame, frame_end: frame });
    if (box?.min.every(Number.isFinite)) {
      const d = [0, 1, 2].map((c) => box.max[c] - box.min[c]);
      const across = (axis: Readonly<Vec3>) => d.reduce((n, v, c) => n + Math.abs(axis[c]) * v, 0);
      [width, height] = [Math.max(0.02, across(view.right)), Math.max(0.02, across(view.up))];
    }
  }
  return middle && project(view, middle, { width, height });
}

function project(view: CameraView, p: Vec3, size: { width: number; height: number }): FollowedPlace | null {
  const d = [0, 1, 2].map((c) => p[c] - view.position[c]);
  const along = (a: Readonly<Vec3>) => d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
  const depth = along(view.forward);
  if (!view.ortho && !(depth > 0.01)) return null;
  const k = view.ortho ? 1 : 1 / depth;
  return {
    x: 0.5 + (along(view.right) * k) / view.tanH / 2,
    y: 0.5 - (along(view.up) * k) / view.tanV / 2,
    metre: k / (2 * view.tanV),
    ...size,
  };
}

/** A key of a shape that follows something as shares of the picture (sizes of its width and height), and back. */
export const keyInPicture = (k: CorrectionKey, at: FollowedPlace, aspect: number): CorrectionKey => ({
  ...k,
  x: at.x + (k.x * at.metre) / aspect,
  y: at.y + k.y * at.metre,
  width: (k.width * at.metre) / aspect,
  height: k.height * at.metre,
});

export const keyBeside = (k: CorrectionKey, at: FollowedPlace, aspect: number): CorrectionKey => ({
  ...k,
  x: ((k.x - at.x) * aspect) / at.metre,
  y: (k.y - at.y) / at.metre,
  width: (k.width * aspect) / at.metre,
  height: k.height / at.metre,
});

/** The last bits of a turned camera differ between machines. */
const even = (v: number) => Math.round(v * 1e6) / 1e6;

/** The corrections of a look in the picture of a shot at the scene frame that is drawn. */
export function placeCorrections(
  doc: SceneDoc,
  look: Pick<LookSettings, 'corrections'>,
  shot: Shot,
  frame: number,
  aspect: number,
): PlacedCorrection[] {
  return (look.corrections ?? []).map((c) => {
    const { who, depth, shape, colour, not = [] } = c.where;
    const amount = correctionAmount(c, frame);
    let placed: PlacedShape | null | undefined;
    if (shape && amount > 0) {
      let k: CorrectionKey | null = shapeAt(shape, frame);
      if (shape.follow) {
        const at = followedPlace(doc, shape.follow, shot, frame, aspect);
        k = at && keyInPicture(k, at, aspect);
      }
      placed = k && {
        kind: shape.kind,
        ...(shape.points && { points: shape.points }),
        soft: shape.soft,
        x: even(k.x),
        y: even(k.y),
        width: even(k.width * aspect),
        height: even(k.height),
        angle: even(k.angle),
      };
    }
    return {
      name: c.name,
      adjust: c.adjust,
      amount: even(amount),
      ...(who && { who: objectNames(doc, who) }),
      ...(depth && { depth }),
      ...(placed !== undefined && { shape: placed }),
      ...(colour && { colour }),
      not,
    };
  });
}
