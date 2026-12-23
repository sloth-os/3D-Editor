import { z } from 'zod';
import type { Rng } from '../../generate/random';
import { count, defineSound, kind, seconds, share, type SoundGenerator } from '../sfx/define';
import { compose, PLAYERS, SCORE_ENDINGS, type Score, type ScoreOptions } from './compose';
import { LEADS } from './instruments';
import { MOOD_DATA, MOODS } from './moods';
import { perform } from './perform';
import { STING_ABOUT, stingNotes, STINGS, stingTimes } from './stings';
import { NOTE_NAMES } from './theory';

/*
 * The generator of film music: parameters → score (compose.ts) → sound (perform.ts).
 */

/** The longest piece (seconds), and the most sections and accents it can have. */
export const LONGEST_SCORE = 300;
export const MOST_SECTIONS = 40;
export const MOST_HITS = 60;

export const SECTION_MOODS = [...MOODS, 'SILENCE'] as const;

const section = z.strictObject({
  at: z.number().min(0).max(LONGEST_SCORE).describe('Seconds from the start of the piece'),
  mood: z.enum(SECTION_MOODS).describe('Its mood; SILENCE: the music stops until the next section'),
  energy: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('0 hardly there … 1 everybody; default the mood’s own'),
  lead: z.enum(LEADS).optional().describe('Who has the melody in it'),
  key: z.enum(NOTE_NAMES).optional().describe('A new key from here on'),
});

const params = {
  mood: kind(MOODS, 'TENDER', 'What it feels like'),
  seconds: seconds(30, 3, LONGEST_SCORE, 'Length in seconds; the last chord dies away exactly at its end'),
  energy: z
    .number()
    .min(-1)
    .max(1)
    .default(-1)
    .describe('How strongly it plays: 0 hardly there … 1 everybody; −1 as the mood does'),
  tempo: z
    .number()
    .min(0)
    .max(220)
    .default(0)
    .describe('Beats a minute, met within a tenth; 0: the mood’s own'),
  key: kind(['AUTO', ...NOTE_NAMES], 'AUTO', 'Its tonic; AUTO: by the theme'),
  density: share(0.5, 'How much goes on: 0 few notes … 1 many'),
  players: kind(
    PLAYERS,
    'MOOD',
    'Who plays: as the mood has it, a piano alone, a music box, strings only, SMALL without brass, choir and large drums',
  ),
  lead: kind(['MOOD', ...LEADS], 'MOOD', 'Who has the melody'),
  theme: count(1, 9999, 'Number of its motif: pieces with the same number share it, whatever their mood'),
  hits: z
    .array(z.number().min(0).max(LONGEST_SCORE))
    .max(MOST_HITS)
    .default([])
    .describe('Seconds at which an accent falls exactly'),
  sections: z
    .array(section)
    .max(MOST_SECTIONS)
    .default([])
    .describe('Changes of mood: [{at, mood, energy, lead, key}]; before the first one `mood` holds'),
  ending: kind(
    SCORE_ENDINGS,
    'RESOLVE',
    'RESOLVE: the last chord comes home and dies away at the end; OPEN: it asks; CUT: the music breaks off',
  ),
};

/** The notes of music.score with these parameters, given the generator's random numbers. */
export function scoreOf(params: Record<string, unknown>, rng: Rng): Score {
  return compose(params as unknown as ScoreOptions, rng.int(0, 2 ** 30));
}

export const SCORE_SOUND = defineSound({
  id: 'music.score',
  label: 'Score',
  group: 'Music',
  about:
    'Film music composed for a length of the film: a motif that comes back changed, chords, bass, counter-melody ' +
    'and drums, with changes of mood and accents at exact seconds, and an ending that comes home.',
  words: `music song tune melody theme soundtrack background orchestra piano strings ${MOODS.join(' ').toLowerCase()} happy love romantic dark scary epic action heroic magical calm quiet funny night christmas`,
  bus: 'MUSIC',
  params,
  loops: false,
  channels: 2,
  seconds: (p) => p.seconds,
  level: (p) => scoreLevel(p),
  make(stage, p, rng: Rng) {
    const score = scoreOf(p, rng);
    perform(stage, score, rng.fork(1));
    return score.hits[0] ?? 0;
  },
});

/** A piece is as loud as its strongest part: a soft one stays softer than a loud one. */
function scoreLevel(p: z.output<z.ZodObject<typeof params>>): number {
  const own = (mood: ScoreOptions['mood']) => (mood === 'SILENCE' ? 0 : MOOD_DATA[mood].energy);
  const all = p.sections.map((s) => (s.mood === 'SILENCE' ? 0 : (s.energy ?? own(s.mood))));
  // what plays before the first section
  if (!p.sections.some((s) => s.at < 0.02)) all.push(p.energy < 0 ? own(p.mood) : p.energy);
  return -21 + 6 * Math.max(...all);
}

export const STING_SOUND = defineSound({
  id: 'music.sting',
  label: 'Sting',
  group: 'Music',
  about:
    'Music for one moment, with its main moment as the accent (sound.place with align ACCENT): ' +
    `${STINGS.map((s) => `${s} ${STING_ABOUT[s]}`).join('; ')}.`,
  words:
    'stinger accent jingle fanfare suspense horror shock surprise win lose transition logo title rise build harp glissando',
  bus: 'MUSIC',
  params: {
    kind: kind(STINGS, 'REVEAL', 'What it says'),
    key: kind(NOTE_NAMES, 'D', 'Its tonic: the key of the score around it'),
    energy: share(0.6, '0 soft … 1 with everybody'),
    lead: seconds(1.2, 0.3, 12, 'Seconds a RISER, REVEAL or MAGIC takes to its main moment'),
    tail: seconds(3, 0.6, 12, 'Seconds it rings on after its main moment'),
  },
  loops: false,
  channels: 2,
  seconds: (p) => stingTimes(p.kind, p.lead, p.tail).seconds,
  level: (p) => -21 + 7 * p.energy,
  make(stage, p, rng) {
    const notes = stingNotes(p.kind, NOTE_NAMES.indexOf(p.key), p.energy, p.lead, p.tail, rng.fork(1));
    perform(stage, { notes }, rng.fork(2));
    return stingTimes(p.kind, p.lead, p.tail).accent;
  },
});

export const MUSIC_SOUNDS: readonly SoundGenerator[] = [SCORE_SOUND, STING_SOUND];
