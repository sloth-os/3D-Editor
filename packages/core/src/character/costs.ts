import { OPERATOR_FIXED_BYTES, type Estimator, type OperatorCosts } from '../operators/memory-base';

/*
 * What the operators of film characters cost (operators/memory-base.ts OperatorCosts): the largest
 * characters of each detail, measured.
 */

/** Frames a character can be keyed at. */
export const CHARACTER_FRAME_LIMIT = 10_000_000;

const FACES = [16_000, 34_000, 68_000] as const;
/** Heap the meshes, their weights and the document's copy of them take, per face (measured: 140 to 500). */
const STORED_PER_FACE = 600;
/** What they take in a saved file, per face (measured: 170). */
const SAVED_PER_FACE = 200;
/** Garbage of the fields and surfaces they are cut from, per face (measured: 2,100 to 3,200). */
const WORK_PER_FACE = 3500;

const build: Estimator = (_ctx, p) => {
  const detail = typeof p.detail === 'number' ? Math.min(2, Math.max(0, Math.round(p.detail))) : 1;
  const faces = FACES[detail];
  return {
    bytes: OPERATOR_FIXED_BYTES + faces * (WORK_PER_FACE + STORED_PER_FACE),
    faces,
    objects: 9,
    addedStoredBytes: faces * STORED_PER_FACE,
    addedSaveBytes: faces * SAVED_PER_FACE,
    lower: 'detail',
  };
};

export const CHARACTER_COSTS: OperatorCosts = {
  estimates: { 'character.create': build, 'character.dress': build, 'character.update': build },
  unestimated: [
    { match: 'character.describe', reason: 'reads what a character is made from, changes nothing' },
    {
      match: 'character.hands',
      reason: 'at most four keys on the bones of the fingers, 30 bones a character',
    },
  ],
  boundedGrowth: {
    'character.hands.frame': 'one frame, not a count',
    'character.hands.blend_frames': 'a distance between two keys, not a count of keys',
    'character.hands.hold_frames': 'a distance between two keys, not a count of keys',
  },
};
