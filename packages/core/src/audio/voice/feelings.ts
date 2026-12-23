/*
 * How a feeling changes a voice: pitch, melody, pace, breath, tension. After what is known of acted
 * speech (Scherer 1986, Murray and Arnott 1993): joy and fear are high and quick, joy with a wide
 * melody; sadness is low, slow, narrow and breathy; anger is tense, loud and falls hard.
 */

export const FEELINGS = [
  'NEUTRAL',
  'HAPPY',
  'EXCITED',
  'SAD',
  'ANGRY',
  'AFRAID',
  'TENDER',
  'PLEADING',
  'TIRED',
] as const;
export type Feeling = (typeof FEELINGS)[number];

/** How a line is given: at the voice's level, softly, without voice, or across a storm. */
export const DELIVERIES = ['NORMAL', 'SOFT', 'WHISPER', 'SHOUT'] as const;
export type Delivery = (typeof DELIVERIES)[number];

export interface Manner {
  /** Semitones the pitch is moved by. */
  pitch: number;
  /** Factors of the melody's range, the pace, and the pauses. */
  range: number;
  pace: number;
  pauses: number;
  /** Tension of the glottis: + is pressed, − is lax and soft. */
  tense: number;
  /** Added breath (0…1) and hoarseness (0…1). */
  breath: number;
  rough: number;
  /** Trembling of the pitch: semitones, and how often a second. */
  tremble: number;
  trembles: number;
  /** Lips spread by a smile (+) or drawn down (−): factor on F2 and F3. */
  smile: number;
  /** How much of a breath is heard before a phrase (0…1). */
  gasp: number;
  /** Semitones a phrase drops from its beginning to its end. */
  fall: number;
}

const EVEN: Manner = {
  pitch: 0,
  range: 1,
  pace: 1,
  pauses: 1,
  tense: 0,
  breath: 0,
  rough: 0,
  tremble: 0,
  trembles: 5.5,
  smile: 0,
  gasp: 0.25,
  fall: 3,
};

const MANNERS: Readonly<Record<Feeling, Partial<Manner>>> = {
  NEUTRAL: {},
  HAPPY: { pitch: 2.2, range: 1.45, pace: 1.06, pauses: 0.85, tense: 0.1, smile: 0.05, fall: 2 },
  EXCITED: { pitch: 4, range: 1.75, pace: 1.18, pauses: 0.65, tense: 0.3, smile: 0.04, gasp: 0.5, fall: 1.5 },
  SAD: {
    pitch: -1.6,
    range: 0.55,
    pace: 0.87,
    pauses: 1.2,
    tense: -0.45,
    breath: 0.22,
    tremble: 0.18,
    smile: -0.03,
    gasp: 0.4,
    fall: 4,
  },
  ANGRY: {
    pitch: 1.2,
    range: 1.35,
    pace: 1.06,
    pauses: 0.8,
    tense: 0.75,
    rough: 0.22,
    smile: -0.01,
    fall: 5,
  },
  AFRAID: {
    pitch: 3.6,
    range: 0.85,
    pace: 1.16,
    pauses: 0.9,
    tense: 0.05,
    breath: 0.28,
    tremble: 0.45,
    trembles: 7,
    gasp: 0.9,
    fall: 1,
  },
  TENDER: {
    pitch: -0.4,
    range: 0.8,
    pace: 0.92,
    pauses: 1.1,
    tense: -0.45,
    breath: 0.24,
    smile: 0.02,
    fall: 2.5,
  },
  PLEADING: {
    pitch: 1.6,
    range: 1.05,
    pace: 0.92,
    pauses: 1.2,
    tense: -0.25,
    breath: 0.24,
    tremble: 0.16,
    trembles: 6,
    smile: -0.015,
    gasp: 0.6,
    fall: 1.2,
  },
  TIRED: {
    pitch: -2,
    range: 0.5,
    pace: 0.86,
    pauses: 1.25,
    tense: -0.35,
    breath: 0.2,
    rough: 0.1,
    gasp: 0.45,
    fall: 4.5,
  },
};

/** What a feeling at a strength (0…1; 0.6 is plain to hear) and a delivery make of an even voice. */
export function mannerOf(feeling: Feeling, strength: number, delivery: Delivery = 'NORMAL'): Manner {
  const to = MANNERS[feeling];
  const k = strength / 0.6;
  const out = { ...EVEN };
  for (const key of Object.keys(EVEN) as (keyof Manner)[]) {
    const v = to[key];
    if (v === undefined) continue;
    const factor = key === 'range' || key === 'pace' || key === 'pauses';
    out[key] = factor ? v ** k : EVEN[key] + (v - EVEN[key]) * k;
  }
  if (delivery === 'SOFT') {
    out.tense -= 0.35;
    out.breath += 0.15;
    out.pitch -= 0.7;
    out.range *= 0.85;
  } else if (delivery === 'WHISPER') {
    out.pace *= 0.93;
    out.gasp = Math.max(out.gasp, 0.5);
  } else if (delivery === 'SHOUT') {
    out.tense += 0.7;
    out.pitch += 5;
    out.range *= 1.15;
    out.pace *= 0.93;
    out.breath *= 0.4;
    out.gasp = Math.max(out.gasp, 0.5);
  }
  return out;
}
