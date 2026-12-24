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

export const FX_COSTS: OperatorCosts = {
  estimates: {
    'fx.add': effectObjects,
    'fx.update': effectObjects,
    'fx.ocean_add': effectObjects,
    'fx.describe': lookAtFrame,
    'fx.emitter': lookAtFrame,
  },
  unestimated: [
    { match: 'fx.remove', reason: 'removes objects' },
    { match: 'fx.ocean_update', reason: 'changes numbers of a water, whose grid has a fixed most' },
    { match: 'fx.wind', reason: 'one empty with a few numbers' },
    { match: 'fx.float', reason: 'a few numbers on at most twelve objects' },
  ],
  boundedGrowth: {},
};
