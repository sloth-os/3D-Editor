import { defaultWorldSettings } from '../doc/defaults';
import type { SceneDoc } from '../doc/scene-doc';
import type { WorldSettings } from '../doc/types';
import { SceneEvaluator, type EvaluatedScene } from '../eval/evaluate';
import { renderItems } from '../eval/renderables';
import { setCameraSpots } from '../film/stage-shots';
import type { ViewSpecInput } from '../export/protocol';
import { evaluatedBounds } from '../io/common';
import type { SpriteBatch } from '../fx/types';
import type { Vec3 } from '../math/types';
import { createUVSphere } from '../mesh/primitives';
import { renderSceneSoftware } from '../render';
import { encodePNG } from '../render/png';
import { listSets, skyOfSet } from '../sets/write';
import { threeQuarterView } from '../store/thumbnail';
import type { Thing, ThingKind } from './kinds';
import { Holdings } from './things';

/*
 * The picture of a thing for the cards of the library: a place from the first of its cameras under its own sky, a
 * surface on a ball, people as one meets them, everything else from in front and a little above, in the light of a
 * studio.
 */

/** How many pixels high a picture is; places are 16:9, the rest square. */
export const THING_PICTURE_SIZE = 256;

/** Kinds without anything to see. */
const UNSEEN: readonly ThingKind[] = ['CLIP', 'SOUND', 'LOOK'];

/** A short telephoto for single things: little distortion. */
const FOV_Y = (28 * Math.PI) / 180;
/** People are seen from nearer the front and from the height of their chest, as somebody would meet them. */
const PERSON = { azimuth: (22 * Math.PI) / 180, elevation: (6 * Math.PI) / 180 };
/** The ball that shows a surface, and a box whose corners lie on it: seen by that, it fills its picture. */
const BALL = 0.5;
const ON_BALL = BALL / Math.sqrt(3);
/** An effect is shown when it has been going on for a while, and so that this much of it is in the picture. */
const EFFECT_FRAMES = 40;
const SEEN = 0.95;

interface Box {
  min: Vec3;
  max: Vec3;
}

/**
 * Where most of the light and the colour of flames, drops and sparks is: thin smoke and a few sparks that fly far
 * may leave the picture.
 */
function bulkOf(batches: readonly SpriteBatch[]): Box | null {
  const all: { at: number[]; size: number; weight: number }[] = [];
  for (const s of batches)
    for (let i = 0; i < s.count; i++) {
      const [r, g, b, alpha] = s.colors.subarray(i * 4, i * 4 + 4);
      const size = s.sizes[i];
      const weight = alpha * size * size * (0.02 + Math.max(r, g, b));
      if (weight > 0) all.push({ at: [...s.positions.subarray(i * 3, i * 3 + 3)], size, weight });
    }
  const total = all.reduce((sum, q) => sum + q.weight, 0);
  if (!total) return null;
  /** The value that `share` of it lies below. */
  const below = (values: readonly { v: number; weight: number }[], share: number): number => {
    let sum = 0;
    for (const q of values) if ((sum += q.weight) >= share * total) return q.v;
    return values[values.length - 1].v;
  };
  const edge = (sign: 1 | -1) =>
    [0, 1, 2].map((k) => {
      const values = all.map((q) => ({ v: sign * q.at[k] + q.size, weight: q.weight }));
      return (
        sign *
        below(
          values.sort((x, y) => x.v - y.v),
          SEEN,
        )
      );
    }) as Vec3;
  return { min: edge(-1), max: edge(1) };
}

/** What there is to see of a scene, with the flames and sparks that are no meshes. */
function seen(scene: EvaluatedScene): Box | null {
  const solid = evaluatedBounds(
    renderItems(scene, { forRender: true }).filter((o) => o.mesh.faces.length > 0),
  );
  const both = [solid, bulkOf(scene.sprites)].filter((b) => !!b) as Box[];
  if (!both.length) return null;
  const reach = (pick: (...v: number[]) => number, side: 'min' | 'max') =>
    [0, 1, 2].map((k) => pick(...both.map((b) => b[side][k]))) as Vec3;
  return { min: reach(Math.min, 'min'), max: reach(Math.max, 'max') };
}

/** The light single things are shown in: a studio, and a warm lamp from the left in front. */
function studio(doc: SceneDoc): void {
  doc.updateWorld({ ...defaultWorldSettings(), environment_strength: 0.9 });
  doc.updateRender({ film_transparent: true, view_transform: 'AGX', exposure: 0, use_shadows: true });
  const key = doc.addLight({ name: 'Key', type: 'SUN', energy: 2.6, color: [1, 0.93, 0.84] });
  // it shines down, from the left, onto what looks at the camera
  doc.addObject({ type: 'LIGHT', name: 'Key', data: key, rotation_euler: [0.75, 0, -0.7] });
}

/**
 * The picture of a thing that stands alone in a small project (as take.ts makes them): the bytes of a PNG, or null
 * when there is nothing to see of it. The project is changed for it: give one that nobody needs any more.
 */
export function thingPicture(
  doc: SceneDoc,
  thing: Pick<Thing, 'kind' | 'id'>,
  size = THING_PICTURE_SIZE,
): Uint8Array | null {
  if (UNSEEN.includes(thing.kind)) return null;
  const frame = doc.getScene().frame_start + (thing.kind === 'EFFECT' ? EFFECT_FRAMES : 0);
  const evaluator = new SceneEvaluator(doc);
  let width = size;
  let view: ViewSpecInput | null = null;
  const set = thing.kind === 'SET' ? listSets(doc).find((s) => s.collection === thing.id) : undefined;
  if (set) {
    const spots = setCameraSpots(doc, thing.id);
    const spot = spots.find((s) => s.shot === 'WIDE') ?? spots[0];
    const sky = skyOfSet(doc, set);
    if (sky) doc.updateWorld(sky as Partial<WorldSettings>);
    if (spot) {
      width = Math.round((size * 16) / 9);
      const { position, target, lens } = spot.pose;
      view = { position, target, up: [0, 0, 1], fovY: 2 * Math.atan((18 / lens) * (9 / 16)) };
    }
  } else {
    if (thing.kind === 'MATERIAL') {
      const ball = createUVSphere({ segments: 64, ring_count: 32, radius: BALL });
      ball.faceSmooth = ball.faces.map(() => true);
      const data = doc.addMesh('Ball', ball);
      doc.addObject({ type: 'MESH', name: 'Ball', data, material_slots: [thing.id] });
    }
    // (the block that cut a hole into it is no part of it)
    if (thing.kind === 'OBJECT') {
      const own = new Set(new Holdings(doc).family(thing.id).map((o) => o.id));
      for (const o of doc.listObjects()) if (!own.has(o.id)) doc.updateObject(o.id, { hide_render: true });
    }
    studio(doc);
  }
  if (!view) {
    const box: Box | null =
      thing.kind === 'MATERIAL'
        ? { min: [-ON_BALL, -ON_BALL, -ON_BALL], max: [ON_BALL, ON_BALL, ON_BALL] }
        : seen(evaluator.evaluate(frame, { forRender: true }));
    if (!box) return null;
    const from = thing.kind === 'CHARACTER' ? PERSON : undefined;
    view = threeQuarterView(box, 1, FOV_Y, from?.azimuth, from?.elevation);
  }
  const p = renderSceneSoftware(doc, {
    ...{ width, height: size, frame, view, evaluator },
    ...{ engine: 'RASTER', samples: 3, shadows: 'scene', msaa: true, ao: true },
    ...{ materialMaps: true, filmLight: 'standard' },
  });
  return encodePNG({ width: p.width, height: p.height, data: Uint8ClampedArray.from(p.data) });
}
