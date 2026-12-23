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
 * (village: 296,817 faces; forest 92,628; mountains 68,593; meadow 57,879; rooms 40,677). Tests check
 * that sets stay below.
 */
export const SET_MOST: Readonly<Record<string, { faces: number; objects: number; instances: number }>> = {
  FOREST: { faces: 130_000, objects: 400, instances: 12_000 },
  VILLAGE_STREET: { faces: 330_000, objects: 300, instances: 6_000 },
  INTERIOR: { faces: 60_000, objects: 320, instances: 0 },
  MEADOW: { faces: 90_000, objects: 360, instances: 16_000 },
  MOUNTAIN_VALLEY: { faces: 100_000, objects: 330, instances: 17_000 },
  CITY_STREET: { faces: 250_000, objects: 400, instances: 2_000 },
  CASTLE: { faces: 250_000, objects: 400, instances: 14_000 },
  SNOWFIELD: { faces: 250_000, objects: 400, instances: 4_000 },
  DESERT: { faces: 250_000, objects: 400, instances: 6_000 },
  CAVE: { faces: 250_000, objects: 400, instances: 2_000 },
  UNDERWATER: { faces: 250_000, objects: 500, instances: 6_000 },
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

const createEstimate: Estimator = (_ctx, p) => {
  const most = SET_MOST[String(p.kind)];
  if (!most) return null;
  const stored = decodedFaces(most.faces) + decodedFaces(most.instances, 0);
  return withObjects(
    {
      bytes: OPERATOR_FIXED_BYTES + SET_BYTES_PER_FACE * most.faces + stored,
      faces: most.faces,
      addedStoredBytes: stored,
      lower: 'size or density, or choose another kind',
    },
    { objects: most.objects, datablocks: { meshes: most.objects, materials: 80, cameras: 8, lights: 24 } },
  );
};

/** Faces a layer of dressing adds at most: its models, and its copies as stored points. */
const LAYER_FACES = 60_000;

/** What a set of the largest kind takes when it is planned and written over: the old one goes. */
const changeEstimate: Estimator = (_ctx, p) => {
  const faces = Math.max(...Object.values(SET_MOST).map((m) => m.faces)) + LAYER_FACES;
  const objects = Math.max(...Object.values(SET_MOST).map((m) => m.objects)) + 400;
  const stored = decodedFaces(faces) + decodedFaces(24_000, 0);
  return withObjects(
    {
      bytes: OPERATOR_FIXED_BYTES + SET_BYTES_PER_FACE * faces + stored,
      faces,
      addedStoredBytes: stored,
      lower: p.theme || p.model ? 'density or radius' : 'size or density',
    },
    { objects, datablocks: { meshes: objects, materials: 80, cameras: 8, lights: 24 } },
  );
};

const propEstimate: Estimator = () => {
  const stored = decodedFaces(PROP_MOST_FACES);
  return withObjects(
    {
      bytes: OPERATOR_FIXED_BYTES + SET_BYTES_PER_FACE * PROP_MOST_FACES + stored,
      faces: PROP_MOST_FACES,
      addedStoredBytes: stored,
      lower: "the prop's own size",
    },
    { objects: 1, datablocks: { meshes: 1, materials: 12 } },
  );
};

/** What the operators of sets and light cost (operators/memory-base.ts OperatorCosts). */
export const SET_COSTS: OperatorCosts = {
  estimates: {
    'set.create': createEstimate,
    'set.prop': propEstimate,
    'set.update': changeEstimate,
    'set.dress': changeEstimate,
    'set.ground': changeEstimate,
    'set.sky': changeEstimate,
  },
  unestimated: [
    { match: 'set.describe', reason: 'reads the document and returns a list' },
    { match: 'set.catalog', reason: 'returns the catalogue, which does not depend on the document' },
  ],
  boundedGrowth: {},
};
