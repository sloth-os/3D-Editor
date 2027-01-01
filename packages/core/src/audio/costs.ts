import { OPERATOR_FIXED_BYTES, type Estimator, type OperatorCosts } from '../operators/memory-base';
import { filmTimeline } from '../film/timeline';
import { findSoundGenerator, readSoundParams } from './generators';
import { LONGEST_SCORE } from './music/score';
import { SOUND_RATE } from './pcm';
import { LONGEST_ALIGNED } from './voice/align';
import { MAX_SPOKEN_LINES } from './voice/operators';
import { TAKE_SPARE } from './voice/takes';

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

/** Bytes of a spoken line in the document: its text, a mouth shape and a word for every few letters. */
const lineBytes = (letters: number): number => STRIP_BYTES + letters * 90;

const speak: Estimator = (_ctx, p) => {
  const letters = typeof p.text === 'string' ? p.text.length : 0;
  const stored = lineBytes(letters);
  // letters are spoken at 6 a second at the slowest usual pace; a slow voice takes three times as long
  return {
    bytes: OPERATOR_FIXED_BYTES + stored + (letters / 4) * BYTES_PER_SECOND,
    faces: 0,
    addedStoredBytes: stored,
    addedSaveBytes: stored,
    lower: 'the length of the text',
  };
};

/** Bytes the reading of the picture keeps for a frame of a figure: its evaluated skeleton. */
const POSE_BYTES = 40_000;
/** Strips the sound of the picture has for a shot, by and large, and for a figure in it. */
const SHOT_STRIPS = 6;

const picture: Estimator = (ctx, p) => {
  const film = filmTimeline(ctx.doc);
  const figures = ctx.doc.listObjects().filter((o) => o.type === 'ARMATURE').length;
  const frames = film.shots.reduce((n, s) => n + s.shot.frame_end - s.shot.frame_start + 1, 0);
  const strips = film.shots.length * (SHOT_STRIPS + 2 * figures);
  const stored = strips * STRIP_BYTES;
  return {
    bytes: OPERATOR_FIXED_BYTES + stored + Math.min(frames, 20_000) * (figures + 1) * POSE_BYTES,
    faces: 0,
    addedStoredBytes: stored,
    addedSaveBytes: stored,
    lower: p.scene === undefined ? 'the scenes: make the sound scene by scene' : 'the scenes',
  };
};

const speakScript: Estimator = (ctx, p) => {
  const letters = ctx.doc.getScript().length;
  // no more lines than a call takes, none shorter than a cue and a word
  const lines = Math.min(MAX_SPOKEN_LINES, Math.ceil(letters / 6));
  const stored = lines * STRIP_BYTES + letters * 90;
  return {
    bytes: OPERATOR_FIXED_BYTES + stored * 3,
    faces: 0,
    addedStoredBytes: stored,
    addedSaveBytes: stored,
    lower: p.scene ? 'the length of the script' : 'the lines: do it scene by scene',
  };
};

/** Notes of the densest score in a second, and the bytes of one. */
const NOTES_PER_SECOND = 40;
const NOTE_BYTES = 200;

const score: Estimator = () => ({
  // it is composed at once; its samples are made when the film is played
  bytes: OPERATOR_FIXED_BYTES + STRIP_BYTES + LONGEST_SCORE * NOTES_PER_SECOND * NOTE_BYTES,
  faces: 0,
  addedStoredBytes: STRIP_BYTES,
  addedSaveBytes: STRIP_BYTES,
  lower: 'the stretch between from_shot and to_shot',
});

const align: Estimator = (ctx, p) => {
  const ref = typeof p.sound === 'string' ? p.sound : '';
  const sound = ctx.doc.getSound(ref) ?? ctx.doc.listSounds().find((s) => s.name === ref);
  const letters = typeof p.text === 'string' ? p.text.length : 0;
  const seconds = Math.min(LONGEST_ALIGNED, sound?.duration ?? 0);
  const stored = letters * 90;
  return {
    // the samples, mixed and filtered twice; and for every sound of the text a table of the recording's steps
    bytes:
      OPERATOR_FIXED_BYTES +
      seconds * (sound?.sample_rate ?? SOUND_RATE) * 4 * ((sound?.channels ?? 1) + 3) +
      letters * 1.5 * seconds * 100 * 4 +
      stored,
    faces: 0,
    addedStoredBytes: stored,
    addedSaveBytes: stored,
    lower: 'the length of the recording',
  };
};

const take: Estimator = (ctx, p) => {
  const ref = typeof p.sound === 'string' ? p.sound : '';
  const sound = ref ? (ctx.doc.getSound(ref) ?? ctx.doc.listSounds().find((s) => s.name === ref)) : null;
  const file =
    typeof p.data_base64 === 'string'
      ? p.data_base64.length * 0.75
      : sound
        ? (ctx.doc.getSoundBytes(sound.id)?.length ?? 0)
        : 0;
  // a take has at most a minute and what is kept beside it, 16 bit in one channel
  const stored = Math.min(file * 3, (LONGEST_ALIGNED + 2 * TAKE_SPARE) * SOUND_RATE * 2) + STRIP_BYTES;
  return {
    // the bytes decoded, as samples, as one channel at the film's rate, and filtered; and the fitting of the words
    bytes: OPERATOR_FIXED_BYTES + file * 14 + stored * 8,
    faces: 0,
    addedStoredBytes: stored,
    addedSaveBytes: stored * 2,
    lower: 'the length of the recording',
  };
};

export const SOUND_COSTS: OperatorCosts = {
  estimates: {
    'sound.design': picture,
    'sound.foley': picture,
    'sound.ambience': picture,
    'sound.generate': generate,
    'sound.place': generate,
    'sound.speak': speak,
    'sound.speak_script': speakScript,
    'sound.score': score,
    'sound.align': align,
    'sound.take': take,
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
    { match: 'sound.lines', reason: 'reads the script and the strips, changes nothing' },
    { match: 'sound.take_set', reason: 'writes a few values, or a line of text spoken again' },
    { match: 'sound.space', reason: 'writes a few values and at most 400 levels into strips that are there' },
    { match: 'sound.mix_settings', reason: 'writes a few values' },
  ],
  boundedGrowth: {},
};
