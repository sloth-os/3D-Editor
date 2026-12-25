import { estimateRenderMemory } from '../export/memory';
import { OPERATOR_FIXED_BYTES, type Estimator, type OperatorCosts } from '../operators/memory-base';
import { estimateRenderBufferBytes } from '../render';
import { MAX_LUT_SIZE } from './lut';

/*
 * What the operators of the look of the picture cost (operators/memory-base.ts OperatorCosts).
 *
 * Only operators/memory.ts imports this module: export/memory.ts, which it takes the size of a render
 * from, imports operators/memory.ts itself.
 */

/**
 * Heap a .cube text takes per character while it is read: 26 bytes measured for a table of 125 steps in
 * the shortest rows ("0 0 0"), 9 for one of 64 steps with six decimals; rounded up.
 */
const CUBE_BYTES_PER_CHAR = 28;

/** Heap an exported table takes per entry, its .cube text included: 160 bytes measured at 64 steps, rounded up. */
const CUBE_BYTES_PER_ENTRY = 200;

/** The pictures that are only measured (match.ts), as high as the tallest film makes them. */
const MEASURED_PICTURE = { width: 160, height: 640, engine: 'RASTER', samples: 1, linear: true } as const;

/** A stored table: a PNG of n³ pixels, noisy enough that it hardly packs. */
const stripBytes = (size: number) => size ** 3 * 4;

/** Rendering shots small, one after the other: the scene, the renderer's buffers. */
const smallRenders: Estimator = (ctx) => {
  const scene = estimateRenderMemory(ctx.doc);
  return {
    bytes: OPERATOR_FIXED_BYTES + scene.bytes + estimateRenderBufferBytes(MEASURED_PICTURE, ctx.doc),
    faces: 0,
    addedStoredBytes: 0,
    lower: 'the detail of the scene (subdivision levels, copies)',
  };
};

export const LOOK_COSTS: OperatorCosts = {
  estimates: {
    'look.match': smallRenders,
    'look.exposure_check': smallRenders,
    'look.lut_import': (_ctx, p) => {
      const text = typeof p.cube === 'string' ? p.cube.length : 0;
      const size = typeof p.size === 'number' ? p.size : MAX_LUT_SIZE;
      const stored = stripBytes(size);
      return {
        bytes: OPERATOR_FIXED_BYTES + text * CUBE_BYTES_PER_CHAR + size ** 3 * 12 + stored * 2,
        faces: 0,
        addedStoredBytes: stored,
        addedSaveBytes: stored,
        lower: 'size, or the steps of the .cube file',
      };
    },
    'look.lut_export': (_ctx, p) => ({
      bytes: OPERATOR_FIXED_BYTES + Number(p.size ?? 0) ** 3 * CUBE_BYTES_PER_ENTRY,
      faces: 0,
      addedStoredBytes: 0,
      lower: 'size',
    }),
  },
  unestimated: [
    { match: 'look.apply_preset', reason: 'writes the numbers of one look' },
    { match: 'look.set', reason: 'writes the numbers of one look' },
    { match: 'look.describe', reason: 'reads the document, changes nothing' },
  ],
  boundedGrowth: {
    'world.mist_set.height': 'metres in which the mist thins out: one number of the world',
  },
};
