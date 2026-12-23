import { OPERATOR_FIXED_BYTES, type Estimator, type OperatorCosts } from '../operators/memory-base';
import { findSoundGenerator, readSoundParams } from './generators';
import { SOUND_RATE } from './pcm';

/*
 * What the operators of sound cost (operators/memory-base.ts OperatorCosts). Samples lie outside the
 * JavaScript heap, but in the memory of the same process: they are counted with it.
 */

/** Bytes a second of one channel takes while its layers are put together (a sample is 4 bytes). */
const LAYERS = 16;
const BYTES_PER_SECOND = SOUND_RATE * 4 * LAYERS;
/** What a strip and the sound it plays keep in the document. */
const STRIP_BYTES = 6000;

/** Seconds of sound a recipe makes, over its channels. */
function recipeSeconds(p: Record<string, unknown>): number {
  const g = typeof p.generator === 'string' ? findSoundGenerator(p.generator) : null;
  if (!g) return 0;
  const params = readSoundParams(g, p.params);
  return g.seconds(params) * g.channels(params);
}

const generate: Estimator = (_ctx, p) => {
  const places = Array.isArray(p.frames) ? p.frames.length : 1;
  const stored = places * STRIP_BYTES;
  return {
    bytes: OPERATOR_FIXED_BYTES + recipeSeconds(p) * BYTES_PER_SECOND + stored,
    faces: 0,
    addedStoredBytes: stored,
    addedSaveBytes: stored,
    lower: places > 20 ? 'frames' : "the generator's seconds",
  };
};

export const SOUND_COSTS: OperatorCosts = {
  estimates: {
    'sound.generate': generate,
    'sound.place': generate,
    'sound.import': (_ctx, p) => {
      const text = typeof p.data_base64 === 'string' ? p.data_base64.length : 0;
      const file = text * 0.75;
      return {
        // the bytes twice (decoded, stored), a WAV file as samples: 4 bytes for as little as one
        bytes: OPERATOR_FIXED_BYTES + file * 6,
        faces: 0,
        addedStoredBytes: file,
        addedSaveBytes: file * 2,
        lower: 'the size of the file',
      };
    },
  },
  unestimated: [
    { match: 'sound.library', reason: 'reads the list of generators, changes nothing' },
    { match: 'sound.remove_unused', reason: 'only removes sounds' },
  ],
  boundedGrowth: {},
};
