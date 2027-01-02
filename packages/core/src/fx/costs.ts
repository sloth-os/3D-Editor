import { OPERATOR_FIXED_BYTES, withObjects, type OperatorCosts } from '../operators/memory-base';
import { estimateRenderMemory } from '../export/memory';
import type { Estimator } from '../operators/memory-base';

/*
 * What the operators of effects cost (operators/memory-base.ts OperatorCosts).
 *
 * Only operators/memory.ts imports this module: export/memory.ts imports operators/memory.ts itself.
 */

/** An empty, a light and three stones of a few dozen faces at most; the emitters are a few settings. */
const effectObjects: Estimator = () =>
  withObjects(null, { objects: 5, datablocks: { lights: 1, meshes: 3, materials: 1 }, extraJson: 16_000 });

/** A cloth: up to 120 × 120 faces, a pole and a line, a colour for each piece of washing. */
const clothObject: Estimator = (_ctx, p) => {
  const fine = typeof p.fineness === 'number' ? p.fineness : 1;
  return withObjects(null, {
    objects: 3,
    datablocks: { meshes: 3, materials: 8 },
    extraJson: Math.round(1_500_000 * Math.max(1, fine * fine)),
  });
};

/** The pieces of a broken thing: its own faces once more, and uneven faces between them. */
const brokenObject: Estimator = (ctx, p) => {
  const pieces = typeof p.pieces === 'number' ? Math.min(400, Math.max(2, p.pieces)) : 120;
  const scene = estimateRenderMemory(ctx.doc);
  const made = withObjects(null, {
    objects: 6,
    datablocks: { meshes: 4, materials: 1 },
    // (a face with three corners and their places, as text)
    extraJson: 60_000 * 60 + pieces * 300 * 90,
  });
  return made && { ...made, bytes: made.bytes + scene.bytes };
};

/** The bodies of a crowd, up to 12 of some thousand faces with their loops, each made in a scene of its own. */
const crowdObjects: Estimator = (_ctx, p) => {
  const characters = Array.isArray(p.characters) ? p.characters.length : 0;
  const most = typeof p.variants === 'number' ? p.variants : 6;
  const bodies = Math.min(12, Math.max(1, characters || most));
  const detail = typeof p.detail === 'number' ? Math.min(4, Math.max(0.4, p.detail)) : 1;
  const made = withObjects(null, {
    objects: bodies + 2,
    datablocks: { meshes: bodies + 1, materials: 5 },
    // a body: its faces and places as text, and up to a dozen loops
    extraJson: Math.round(bodies * (900_000 * detail + 700_000)) + 2000 * 60,
  });
  // the whole character it is made from
  return made && { ...made, bytes: made.bytes + 180_000_000 };
};

/** A slot, a modifier and a few numbers for each part; the scene is looked at once. */
const dissolvedObject: Estimator = (ctx) => {
  const made = withObjects(null, { objects: 1, datablocks: { materials: 1 }, extraJson: 200 * 1500 });
  return made && { ...made, bytes: made.bytes + estimateRenderMemory(ctx.doc).bytes };
};

/** Looks at one frame of the scene: its evaluation, and the particles it may have. */
const PARTICLE_BYTES = 200;
const lookAtFrame: Estimator = (ctx) => {
  const scene = estimateRenderMemory(ctx.doc);
  return {
    bytes: OPERATOR_FIXED_BYTES + scene.bytes + 200_000 * PARTICLE_BYTES,
    faces: 0,
    addedStoredBytes: 0,
    lower: 'the detail of the scene (subdivision levels, copies)',
  };
};

/** Looks at the skeletons of a scene frame by frame, and keeps at most 3,000 steps. */
const walkedScene: Estimator = (ctx) => {
  const made = withObjects(null, { objects: 0, extraJson: 3000 * 60 });
  return made && { ...made, bytes: made.bytes + estimateRenderMemory(ctx.doc).bytes };
};

export const FX_COSTS: OperatorCosts = {
  estimates: {
    'fx.add': effectObjects,
    'fx.update': effectObjects,
    'fx.ocean_add': effectObjects,
    'fx.cloth_add': clothObject,
    'fx.rope_add': clothObject,
    'fx.shatter': brokenObject,
    'fx.crowd': crowdObjects,
    'fx.dissolve': dissolvedObject,
    'fx.footprints': walkedScene,
    'fx.describe': lookAtFrame,
    'fx.emitter': lookAtFrame,
  },
  unestimated: [
    { match: 'fx.remove', reason: 'removes objects' },
    { match: 'fx.ocean_update', reason: 'changes numbers of a water, whose grid has a fixed most' },
    { match: 'fx.cloth_update', reason: 'changes numbers of a cloth' },
    { match: 'fx.soft_add', reason: 'one modifier with a few numbers' },
    { match: 'fx.bolt', reason: 'one modifier and at most two lamps with 1,500 keys each' },
    { match: 'fx.pane_drops', reason: 'a few numbers of one world' },
    { match: 'fx.trail', reason: 'one modifier with a few numbers' },
    { match: 'fx.wind', reason: 'one empty with a few numbers' },
    { match: 'fx.swarm', reason: 'one object that holds its way; at most 5,000 lights' },
    { match: 'fx.float', reason: 'a few numbers on at most twelve objects' },
  ],
  boundedGrowth: {
    'fx.bolt.frame': 'at most two lamps with 1,500 keys each, whatever the frames',
    'fx.bolt.length': 'at most two lamps with 1,500 keys each, whatever the frames',
    'fx.bolt.width': 'width of a line in metres, not a count',
    'fx.trail.frame': 'one number of its modifier',
    'fx.trail.width': 'width of a line in metres, not a count',
    'fx.cloth_update.steps': 'steps of the simulation a frame, at most 60: time, not memory',
    'fx.float.objects': 'at most twelve objects with a few numbers each',
    'fx.float.length': 'length of a hull in metres, not a count',
    'fx.float.width': 'width of a hull in metres, not a count',
    'fx.ocean_update.height': 'height of the waves in metres, not a count',
    'fx.ocean_update.length': 'length of the waves in metres, not a count',
    'fx.swarm.path.frame': 'at most 8 lamps, each keyed at no more than 4,000 frames whatever the length',
    'fx.swarm.path.height': 'height of a form in metres, not a count',
    'fx.swarm.count': 'at most 5,000 lights, worked out when a frame is drawn',
    'fx.swarm.width': 'width of the ribbon in metres, not a count',
    'fx.wind.frame': 'one or two keyframes at a frame',
  },
};
