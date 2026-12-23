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
/** What they take in a saved file, per face with the shape keys of the head (measured: 196 to 228). */
const SAVED_PER_FACE = 250;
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

/** Heap a keyframe takes in the document and while curves are made anew, and in a saved file (bytes). */
const KEY_STORED = 150;
const KEY_WORK = 500;
const KEY_SAVED = 70;

const keys = (count: number, lower: string) => ({
  bytes: OPERATOR_FIXED_BYTES + count * (KEY_WORK + KEY_STORED),
  faces: 0,
  addedStoredBytes: count * KEY_STORED,
  addedSaveBytes: count * KEY_SAVED,
  lower,
});

/** Blinks (five keys on ten curves), darts of the eyes (two keys on eight) and breaths (three on two). */
const idle: Estimator = (ctx, p) => {
  const scene = ctx.doc.getScene();
  const end = (v: unknown, otherwise: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : otherwise;
  const seconds = Math.max(0, end(p.to, scene.frame_end) - end(p.from, scene.frame_start)) / scene.fps;
  const blinks = typeof p.blinks === 'number' ? Math.min(60, Math.max(0, p.blinks)) : 15;
  return keys(seconds * ((blinks / 60) * 58 + 14 + 2), 'to');
};

/** Keys a mouth shape comes to: two on each curve of the mouth that speech moves. */
const KEYS_PER_SHAPE = 36;

const lipsync: Estimator = (ctx, p) => {
  const { doc } = ctx;
  const strip = typeof p.strip === 'string' ? p.strip : null;
  const inFilm = strip ? (doc.getStrip(strip) ?? doc.listStrips().find((s) => s.name === strip)) : null;
  const ref = strip ? inFilm?.sound : typeof p.sound === 'string' ? p.sound : null;
  const sound = ref ? (doc.getSound(ref) ?? doc.listSounds().find((s) => s.name === ref)) : null;
  const shapes = typeof p.text === 'string' ? p.text.length : (sound?.speech?.cues.length ?? 0);
  return keys(shapes * KEYS_PER_SHAPE, typeof p.text === 'string' ? 'text' : '');
};

export const CHARACTER_COSTS: OperatorCosts = {
  estimates: {
    'character.create': build,
    'character.dress': build,
    'character.update': build,
    'character.idle': idle,
    'character.lipsync': lipsync,
  },
  unestimated: [
    {
      match: 'character.expression',
      reason: 'a few keys on the 70 curves of a face; a face has at most 4000 events',
    },
    { match: 'character.face_key', reason: 'one key on each of at most 60 controls of a face' },
    { match: 'character.blink', reason: 'five keys a blink on ten curves, at most 200 blinks a call' },
    { match: 'character.look_at', reason: 'two constraints and four keys on two eyes, neck and head' },
    { match: 'character.face_clear', reason: 'takes keys away' },
    { match: 'character.describe', reason: 'reads what a character is made from, changes nothing' },
    {
      match: 'character.hands',
      reason: 'at most four keys on the bones of the fingers, 30 bones a character',
    },
  ],
  boundedGrowth: {
    'character.expression.frame': 'one frame, not a count',
    'character.expression.in': 'a distance between two keys, not a count of keys',
    'character.expression.hold': 'a distance between two keys, not a count of keys',
    'character.expression.out': 'a distance between two keys, not a count of keys',
    'character.face_key.frame': 'one frame, not a count',
    'character.face_key.blend_frames': 'a distance between two keys, not a count of keys',
    'character.blink.frame': 'one frame, not a count',
    'character.blink.frames': 'at most 200 blinks of five keys on ten curves',
    'character.blink.shut': 'a distance between two keys, not a count of keys',

    'character.hands.frame': 'one frame, not a count',
    'character.hands.blend_frames': 'a distance between two keys, not a count of keys',
    'character.hands.hold_frames': 'a distance between two keys, not a count of keys',
  },
};
