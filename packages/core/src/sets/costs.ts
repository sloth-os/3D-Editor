import { getShots } from '../desk/shots';
import {
  OPERATOR_FIXED_BYTES,
  decodedFaces,
  withObjects,
  type Estimator,
  type OperatorCosts,
} from '../operators/memory-base';

/**
 * Most a set of each kind takes: faces stored, objects, instances. Measured on every variant with all
 * its parameters at their largest and at their smallest, at the largest size, and rounded up
 * (village: 296,817 faces; forest 92,628; mountains 68,593; meadow 63,386; rooms 79,222: a shop with
 * full shelves and no window behind them). Tests check
 * that sets stay below.
 */
export const SET_MOST: Readonly<Record<string, { faces: number; objects: number; instances: number }>> = {
  FOREST: { faces: 130_000, objects: 400, instances: 12_000 },
  VILLAGE_STREET: { faces: 330_000, objects: 300, instances: 6_000 },
  INTERIOR: { faces: 110_000, objects: 320, instances: 0 },
  MEADOW: { faces: 90_000, objects: 360, instances: 16_000 },
  MOUNTAIN_VALLEY: { faces: 100_000, objects: 330, instances: 17_000 },
  CITY_STREET: { faces: 250_000, objects: 400, instances: 2_000 },
  CASTLE: { faces: 250_000, objects: 400, instances: 14_000 },
  SNOWFIELD: { faces: 250_000, objects: 400, instances: 4_000 },
  DESERT: { faces: 250_000, objects: 400, instances: 6_000 },
  CAVE: { faces: 250_000, objects: 400, instances: 2_000 },
  UNDERWATER: { faces: 250_000, objects: 700, instances: 6_000 },
  SPACE: { faces: 300_000, objects: 400, instances: 2_000 },
  STAGE: { faces: 120_000, objects: 300, instances: 0 },
  COAST: { faces: 250_000, objects: 400, instances: 17_000 },
};

/** Largest prop with its numbers at their maxima (stone_wall: 17,660 faces), rounded up. */
export const PROP_MOST_FACES = 30_000;

/**
 * Peak heap per face while a set is planned and written, its stored meshes not included. The largest
 * street (216,741 faces here) ran in a heap of 400 MB of which 70 were in use before: under 1,600
 * bytes a face in all, the decoded meshes and the young generation's garbage among them.
 */
const SET_BYTES_PER_FACE = 1_100;

/** Working memory of the pictures of the leaves of a set, drawn one species after the other, and what is kept. */
const LEAF_WORK_BYTES = 60_000_000;
const LEAF_STORED_BYTES = 4_000_000;
const leafBytes = (p: Record<string, unknown>): { work: number; stored: number } =>
  p.leaves === 'STROKES' ? { work: 0, stored: 0 } : { work: LEAF_WORK_BYTES, stored: LEAF_STORED_BYTES };

/** Faces a layer of dressing adds at most: its models, and its copies as stored points. */
const LAYER_FACES = 60_000;

const createEstimate: Estimator = (_ctx, p) => {
  const most = SET_MOST[String(p.kind)];
  if (!most) return null;
  const leaves = leafBytes(p);
  // a room may be dressed by the words of its scene
  const faces = most.faces + (p.kind === 'INTERIOR' && p.scene && p.words !== false ? LAYER_FACES : 0);
  const stored = decodedFaces(faces) + decodedFaces(most.instances, 0) + leaves.stored;
  return withObjects(
    {
      bytes: OPERATOR_FIXED_BYTES + SET_BYTES_PER_FACE * faces + leaves.work + stored,
      faces,
      addedStoredBytes: stored,
      lower: 'size or density, or choose another kind',
    },
    { objects: most.objects, datablocks: { meshes: most.objects, materials: 80, cameras: 8, lights: 24 } },
  );
};

/** What a set of the largest kind takes when it is planned and written over: the old one goes. */
const changeEstimate: Estimator = (_ctx, p) => {
  const faces = Math.max(...Object.values(SET_MOST).map((m) => m.faces)) + LAYER_FACES;
  const objects = Math.max(...Object.values(SET_MOST).map((m) => m.objects)) + 400;
  const leaves = leafBytes(p);
  const stored = decodedFaces(faces) + decodedFaces(24_000, 0) + leaves.stored;
  return withObjects(
    {
      bytes: OPERATOR_FIXED_BYTES + SET_BYTES_PER_FACE * faces + leaves.work + stored,
      faces,
      addedStoredBytes: stored,
      lower: p.theme || p.model ? 'density or radius' : 'size or density',
    },
    { objects, datablocks: { meshes: objects, materials: 80, cameras: 8, lights: 24 } },
  );
};

const propEstimate: Estimator = (_ctx, p) => {
  const leaves = leafBytes(p);
  const stored = decodedFaces(PROP_MOST_FACES) + leaves.stored;
  return withObjects(
    {
      bytes: OPERATOR_FIXED_BYTES + SET_BYTES_PER_FACE * PROP_MOST_FACES + leaves.work + stored,
      faces: PROP_MOST_FACES,
      addedStoredBytes: stored,
      lower: "the prop's own size",
    },
    { objects: 2, datablocks: { meshes: 1, materials: 12, lights: 1 } },
  );
};

/** Lamps a rig has at most (tests hold the rigs to it). */
export const RIG_MOST_LAMPS = 8;

const rigEstimate: Estimator = () =>
  withObjects(
    { bytes: OPERATOR_FIXED_BYTES, faces: 0, addedStoredBytes: 0, lower: 'the number of rigs' },
    { objects: 1 + RIG_MOST_LAMPS, datablocks: { lights: RIG_MOST_LAMPS } },
  );

/** Working memory of a small picture of a shot: its layers, and the scene as the renderer holds it. */
const PROBE_BYTES = 60_000_000;

/** A rig of four lamps for each person of a shot at most, for the shots of the scenes that are lit. */
const autoEstimate: Estimator = (ctx, p) => {
  const film = ctx.doc.getFilm();
  const asked = p.scene === undefined ? null : new Set([p.scene].flat().map(String));
  const actors = ctx.doc.listObjects().filter((o) => o.type === 'ARMATURE').length;
  const shots = getShots(ctx.doc).filter((s) => {
    const { scene } = ctx.doc.getShotFilm(s.id);
    return s.enabled && s.camera && (asked ? asked.has(scene) : scene !== '' || !!film.scenes[scene]);
  }).length;
  const rigs = shots * Math.min(actors, 12);
  return withObjects(
    {
      bytes: OPERATOR_FIXED_BYTES + PROBE_BYTES,
      faces: 0,
      addedStoredBytes: 0,
      lower: 'the number of scenes at a time',
    },
    { objects: rigs * 5, datablocks: { lights: rigs * 4 } },
  );
};

/** What the operators of sets and light cost (operators/memory-base.ts OperatorCosts). */
export const SET_COSTS: OperatorCosts = {
  estimates: {
    'set.create': createEstimate,
    'set.prop': propEstimate,
    'set.update': changeEstimate,
    'set.dress': changeEstimate,
    'set.strew': changeEstimate,
    'set.swap': changeEstimate,
    'set.ground': changeEstimate,
    'set.sky': changeEstimate,
    'set.time_of_day': changeEstimate,
    'set.weather': changeEstimate,
    'light_rig.add': rigEstimate,
    'light_rig.update': rigEstimate,
    'light_rig.auto': autoEstimate,
  },
  unestimated: [
    { match: 'set.describe', reason: 'reads the document and returns a list' },
    { match: 'set.catalog', reason: 'returns the catalogue, which does not depend on the document' },
    { match: 'world.ground_set', reason: 'writes a few numbers, or two keys, of one world' },
    { match: 'light_rig.remove', reason: 'only removes objects and records' },
    { match: 'light_rig.describe', reason: 'reads the document and returns a list' },
    { match: 'light_rig.shot_light', reason: 'writes a few numbers for lamps that are there' },
    { match: 'light_rig.report', reason: 'returns numbers; its pictures are 200 pixels wide, one at a time' },
  ],
  boundedGrowth: {},
};
