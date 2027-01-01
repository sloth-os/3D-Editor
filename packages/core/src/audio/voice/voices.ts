import { z } from 'zod';
import type { VoiceSettings } from '../../doc/film-types';
import { Wave } from '../dsp/wave';
import { defineSound, kind, share, type SoundGenerator } from '../sfx/define';
import { DELIVERIES, FEELINGS } from './feelings';
import { makeNoise, noiseSeconds, VOICE_NOISES } from './noises';
import { planLine, sayLine, type LineOptions } from './speak';
import { SPEECH_LETTERS } from './text';

/*
 * The voices: ready ones to choose from, and the two generators that sound them, voice.speech for what
 * has words and voice.sound for what has none.
 */

const v = (
  pitch: number,
  size: number,
  rate: number,
  breath: number,
  expression: number,
  rough = 0,
  style: VoiceSettings['style'] = 'SPEECH',
): VoiceSettings => ({ style, pitch, size, rate, breath, expression, ...(rough ? { rough } : {}) });

/** Ready voices. */
export const VOICES = {
  GIRL: v(245, 0.83, 158, 0.18, 0.6),
  BOY: v(232, 0.86, 164, 0.14, 0.6, 0.05),
  SMALL_CHILD: v(300, 0.74, 145, 0.2, 0.75),
  WOMAN: v(200, 0.88, 165, 0.15, 0.55),
  WARM_WOMAN: v(182, 0.9, 150, 0.28, 0.5),
  OLD_WOMAN: v(186, 0.92, 135, 0.3, 0.5, 0.4),
  MAN: v(116, 1, 165, 0.12, 0.5, 0.05),
  DEEP_MAN: v(88, 1.06, 150, 0.1, 0.4, 0.1),
  OLD_MAN: v(98, 1.03, 135, 0.26, 0.5, 0.5),
  NARRATOR: v(108, 1.02, 148, 0.16, 0.45),
  GIANT: v(62, 1.3, 125, 0.12, 0.45, 0.45),
  TINY: v(420, 0.6, 190, 0.1, 0.85),
  CREATURE: v(330, 0.68, 170, 0.12, 0.9, 0.1, 'BABBLE'),
} as const satisfies Record<string, VoiceSettings>;
export type VoiceName = keyof typeof VOICES;
export const VOICE_NAMES = Object.keys(VOICES) as [VoiceName, ...VoiceName[]];

/** What a voice is made of, as parameters of the generators and of film.role have it. */
const voiceParams = {
  pitch: z
    .number()
    .min(50)
    .max(600)
    .default(150)
    .describe('Hertz: about 115 a man, 200 a woman, 250 a child'),
  size: z
    .number()
    .min(0.4)
    .max(1.6)
    .default(1)
    .describe('Of the vocal tract: 1 a man, 0.88 a woman, 0.8 a child, 0.6 something tiny'),
  breath: share(0.15, '0 clear … 1 breathy'),
  rough: share(0, '0 smooth … 1 hoarse, an old or worn voice'),
};

const speechParams = {
  text: z
    .string()
    .max(SPEECH_LETTERS)
    .default('Hello there.')
    .describe(
      'What is said, in English. Punctuation makes pauses and melody: ? ! … — *this word* is stressed',
    ),
  style: kind(['SPEECH', 'BABBLE'], 'SPEECH', 'SPEECH says the words, BABBLE a made-up tongue'),
  ...voiceParams,
  rate: z.number().min(60).max(400).default(160).describe('Words a minute'),
  expression: share(0.5, '0 even … 1 lively pitch'),
  feeling: kind(FEELINGS, 'NEUTRAL', 'How it is said'),
  strength: share(0.6, 'How strongly it is felt: 0 not at all … 1 overcome'),
  delivery: kind(
    DELIVERIES,
    'NORMAL',
    'SOFT close and quiet, WHISPER without voice, SHOUT across a distance',
  ),
  tongue: z.number().int().min(1).max(9999).default(1).describe('Which made-up tongue BABBLE speaks'),
};

/** Loudness of a line (LUFS) by how it is given: dialogue is about −20. */
export const SPOKEN_LEVEL = { NORMAL: -18, SOFT: -21, WHISPER: -24, SHOUT: -15 } as const;

/** What a microphone and a mixer do to a voice: evens it out and takes the boom away. */
function booth(x: Float32Array): Wave {
  const w = new Wave(x);
  // loud syllables come down to the others: a level that follows in 5 ms and lets go in 120 ms
  let top = 0;
  for (const s of x) if (Math.abs(s) > top) top = Math.abs(s);
  if (top <= 0) return w;
  const knee = top * 0.22;
  let env = 0;
  const up = 1 - Math.exp(-1 / 240);
  const down = 1 - Math.exp(-1 / 5760);
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]);
    env += (a > env ? up : down) * (a - env);
    if (env > knee) x[i] *= (knee / env) ** 0.36;
  }
  return w.high(70);
}

export const SPEECH_SOUND = defineSound({
  id: 'voice.speech',
  label: 'Speech',
  group: 'Voices',
  about:
    'A spoken line in English, or in a made-up tongue: any voice from a giant to a small creature, with a ' +
    'feeling, whispered or shouted. sound.speak makes it with its subtitle words and lip-sync.',
  words:
    'speak say voice talk dialogue line narrator whisper shout babble gibberish child man woman old creature robot',
  bus: 'DIALOGUE',
  params: speechParams,
  loops: false,
  channels: 1,
  seconds: (p) => planLine(p).seconds,
  level: (p) => SPOKEN_LEVEL[p.delivery],
  make(stage, p, rng) {
    stage.add(booth(sayLine(p satisfies LineOptions, rng)));
    stage.room('small', 0.035);
  },
});

const LOUD: Partial<Record<(typeof VOICE_NOISES)[number], number>> = {
  SIGH: -27,
  GASP: -25,
  HUM: -23,
  HM: -22,
  MHM: -22,
  YAWN: -23,
  SCREAM: -14,
  COUGH: -19,
};

export const VOICE_SOUND = defineSound({
  id: 'voice.sound',
  label: 'Voice Without Words',
  group: 'Voices',
  about:
    'What people say without words: a sigh, a gasp, a laugh, a giggle, humming, crying, a yawn, “hm?”, “mhm”, “ah!”, ' +
    '“oh”, a groan, the effort of lifting, a cough, a scream; in any voice.',
  words:
    'sigh gasp laugh giggle hum cry sob weep yawn hm question agree surprise groan pain grunt effort cough scream breath',
  bus: 'DIALOGUE',
  params: {
    kind: kind(VOICE_NOISES, 'SIGH', 'What is heard'),
    ...voiceParams,
    strength: share(0.5, 'How much of it: longer, higher, more of them'),
  },
  loops: false,
  channels: 1,
  seconds: (p) => noiseSeconds(p.kind, p.strength),
  level: (p) => (LOUD[p.kind] ?? -20) + 4 * (p.strength - 0.5),
  make(stage, p, rng) {
    stage.add(booth(makeNoise(p.kind, p.strength, p, rng)));
    stage.room('small', 0.035);
  },
});

export const VOICE_SOUNDS: readonly SoundGenerator[] = [SPEECH_SOUND, VOICE_SOUND];
