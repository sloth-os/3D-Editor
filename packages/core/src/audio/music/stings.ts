import type { Rng } from '../../generate/random';
import type { ScoreNote } from './compose';
import type { InstrumentName } from './instruments';
import { chordOf, pitchClass, voiced } from './theory';

/*
 * Short pieces of music for one moment: a blow, a rise that leads into a cut, a discovery, a joke. Every
 * one has a moment it is about (its accent), to be put on a frame.
 */

export const STINGS = [
  'HIT',
  'RISER',
  'REVEAL',
  'MAGIC',
  'SUSPENSE',
  'SAD',
  'COMIC',
  'SUCCESS',
  'FAIL',
  'QUESTION',
] as const;
export type StingName = (typeof STINGS)[number];

/** What each is, for the library. */
export const STING_ABOUT: Readonly<Record<StingName, string>> = {
  HIT: 'a dark blow of drums, low brass and basses',
  RISER: 'strings and a cymbal that climb to a point and stop',
  REVEAL: 'a harp runs up into a wide, warm chord',
  MAGIC: 'bells and harp glitter upwards',
  SUSPENSE: 'trembling strings over a deep note that never resolve',
  SAD: 'a piano says three falling notes',
  COMIC: 'plucked strings trip down and a bassoon-like clarinet ends it',
  SUCCESS: 'a short fanfare that comes home',
  FAIL: 'three steps down, the last one sour',
  QUESTION: 'a small phrase that stays open',
};

/** Seconds before the accent, and from there to the end. */
export function stingTimes(kind: StingName, lead: number, tail: number): { accent: number; seconds: number } {
  const own: Partial<Record<StingName, number>> = {
    HIT: 0.02,
    SUSPENSE: 0.02,
    SAD: 0.02,
    COMIC: 0.62,
    SUCCESS: 0.54,
    FAIL: 0.96,
    QUESTION: 0.6,
  };
  const accent = own[kind] ?? lead;
  return { accent, seconds: accent + (kind === 'RISER' ? 0.35 : tail) };
}

export function stingNotes(
  kind: StingName,
  tonicClass: number,
  energy: number,
  lead: number,
  tail: number,
  rng: Rng,
): ScoreNote[] {
  const out: ScoreNote[] = [];
  const { accent, seconds } = stingTimes(kind, lead, tail);
  const f = 0.45 + 0.5 * energy;
  /** The tonic in the octave that begins at `from`. */
  const at = (from: number) => from + pitchClass(tonicClass - from);
  const put = (
    part: InstrumentName,
    time: number,
    pitch: number,
    long: number,
    force: number,
    way?: ScoreNote['way'],
  ) =>
    out.push({
      at: Math.max(0, time),
      seconds: Math.max(0.05, Math.min(long, seconds - time)),
      pitch,
      force: Math.max(0.04, Math.min(1, force * f)),
      part,
      role: 'ACCENT',
      ...(way ? { way } : {}),
    });
  const chord = (
    name: string,
    part: InstrumentName,
    count: number,
    low: number,
    high: number,
    time: number,
    long: number,
    force: number,
    way?: ScoreNote['way'],
  ) =>
    voiced(tonicClass, chordOf(name), count, null, low, high).forEach((p) =>
      put(part, time, p, long, force, way),
    );
  /** A run through a chord's tones that arrives at `to`. */
  const run = (
    part: InstrumentName,
    name: string,
    low: number,
    high: number,
    from: number,
    to: number,
    a: number,
    b: number,
  ) => {
    const { tones } = chordOf(name);
    const steps: number[] = [];
    for (let p = low; p <= high; p++) if (tones.includes(pitchClass(p - tonicClass))) steps.push(p);
    steps.forEach((p, i) => {
      const x = i / steps.length;
      put(part, from + (to - from) * x ** 0.88 + rng.spread(0.006), p, 1.4, a + (b - a) * x);
    });
  };
  switch (kind) {
    case 'HIT':
      put('TAIKO', accent, 60, 2, 1);
      put('TIMPANI', accent, at(38), 2, 0.9);
      put('CYMBAL', accent, 60, 3, 0.55);
      chord('i5', 'BRASS', 3, 36, 55, accent, tail, 0.95, 'FADE');
      put('BASSES', accent, at(31), tail, 1, 'FADE');
      chord('i5', 'SPICCATO', 3, 43, 62, accent, 0.4, 0.9);
      if (energy > 0.7) put('BRASS', accent, at(43) + 1, tail, 0.6, 'FADE');
      break;
    case 'RISER': {
      // a cluster that climbs by halves, faster and faster, under a growing cymbal
      const steps = Math.max(6, Math.round(lead * 5));
      for (let i = 0; i < steps; i++) {
        const x = i / steps;
        const y = (i + 1) / steps;
        const from = accent * x ** 0.72;
        const long = accent * y ** 0.72 - from;
        for (const [k, base] of [at(48), at(48) + 7].entries())
          put(
            'STRINGS',
            from,
            base + Math.round(17 * x),
            long + 0.03,
            (0.3 + 0.7 * x) * (k ? 0.85 : 1),
            'TREMBLE',
          );
      }
      put('SWELL', 0, 60, accent, 1);
      put('TIMPANI', accent, at(38), 0.5, 0.4);
      break;
    }
    case 'REVEAL':
      run('HARP', 'Iadd9', 48, 91, Math.max(0, accent - Math.min(lead, 1.1)), accent, 0.35, 0.85);
      if (lead > 0.5) put('SWELL', 0, 60, accent, 0.55);
      chord('Iadd9', 'STRINGS', 5, 50, 81, accent, tail, 0.8, 'FADE');
      chord('Iadd9', 'CHOIR', 4, 55, 76, accent, tail, 0.65, 'FADE');
      chord('I', 'HORN', 2, 50, 64, accent, tail, 0.6, 'FADE');
      put('BASSES', accent, at(31), tail, 0.9, 'FADE');
      chord('Iadd9', 'CELESTA', 4, 74, 96, accent, 2, 0.6);
      if (energy > 0.5) put('CYMBAL', accent, 60, 3, 0.4);
      break;
    case 'MAGIC':
      run('CELESTA', 'Imaj9', 72, 101, 0, accent, 0.3, 0.8);
      run('HARP', 'Imaj9', 60, 96, 0, accent, 0.3, 0.7);
      put('TRIANGLE', accent, 60, 2, 0.5);
      chord('Imaj7', 'GLASS', 3, 72, 88, accent, tail, 0.5, 'FADE');
      for (let i = 0; i < 6; i++)
        put(
          'MUSIC_BOX',
          accent + 0.1 + i * 0.13 + rng.range(0, 0.05),
          at(84) + [0, 4, 7, 11, 2, 7][i],
          1.4,
          0.65 - i * 0.07,
        );
      break;
    case 'SUSPENSE':
      chord('i5', 'STRINGS', 2, 62, 79, 0, tail, 0.45, 'TREMBLE');
      put('STRINGS', 0, at(62) + 1, tail, 0.35, 'TREMBLE');
      put('BASSES', 0, at(28), tail, 0.9, 'SWELL');
      put('TAIKO', accent, 60, 2, 0.5);
      put('PIANO', accent, at(28), tail, 0.6);
      break;
    case 'SAD': {
      const step = Math.min(0.75, tail / 5);
      for (const [i, p] of [7, 3, 2].entries())
        put('PIANO', accent + i * step, at(67) - 12 + p, step * 1.3, 0.7 - i * 0.08);
      put('PIANO', accent + 3 * step, at(55), tail, 0.6);
      chord('i', 'PIANO', 3, 48, 64, accent, step * 3, 0.42);
      chord('iv', 'STRINGS', 3, 50, 68, accent, step * 3, 0.35, 'SWELL');
      chord('i', 'STRINGS', 3, 50, 68, accent + 3 * step, tail, 0.4, 'FADE');
      put('PIANO', accent + 3 * step, at(36), tail, 0.5);
      break;
    }
    case 'COMIC': {
      for (const [i, p] of [12, 9, 7, 4].entries())
        put('PIZZICATO', i * 0.15, at(60) + p, 0.3, 0.7 + 0.05 * i);
      put('CLARINET', accent, at(50), 0.32, 0.9);
      put('PIZZICATO', accent, at(43), 0.4, 1);
      chord('I6', 'PIZZICATO', 3, 57, 74, accent, 0.4, 0.7);
      put('WOODBLOCK', accent + 0.3, 67, 0.2, 0.7);
      break;
    }
    case 'SUCCESS':
      for (const [i, t] of [0, 0.18, 0.36].entries()) {
        put('BRASS', t, at(55) + [0, 0, 4][i], 0.17, 0.85);
        put('STRINGS', t, at(67) + [0, 0, 4][i], 0.17, 0.75);
      }
      chord('I', 'BRASS', 3, 50, 69, accent, tail, 0.9, 'FADE');
      chord('I', 'STRINGS', 4, 60, 84, accent, tail, 0.85, 'FADE');
      put('BASSES', accent, at(31), tail, 0.9, 'FADE');
      put('TIMPANI', accent, at(38), 2, 0.8);
      put('CYMBAL', accent, 60, 3, 0.55);
      chord('I', 'CELESTA', 3, 72, 91, accent, 2, 0.5);
      break;
    case 'FAIL':
      for (const [i, p] of [0, -1, -2].entries()) {
        const t = i * 0.32;
        for (const third of [0, -4]) put('BRASS', t, at(55) + p + third, 0.28, 0.75);
      }
      for (const p of [-3, -7]) put('BRASS', accent, at(55) + p, Math.min(tail, 1.3), 0.85, 'FADE');
      put('BASSES', accent, at(31) - 3 < 26 ? at(31) + 9 : at(31) - 3, tail, 0.8, 'FADE');
      put('TIMPANI', accent, at(38), 2, 0.5);
      break;
    case 'QUESTION':
      for (const [i, p] of [4, 2, 4].entries()) put('CELESTA', i * 0.2, at(72) + p, 0.6, 0.6);
      put('CELESTA', accent, at(72) + 7, 2, 0.8);
      chord('Vsus4', 'HARP', 4, 55, 74, accent, 2, 0.5);
      chord('Vsus4', 'STRINGS', 3, 57, 76, accent, tail, 0.35, 'FADE');
      break;
  }
  return out.sort((a, b) => a.at - b.at || a.pitch - b.pitch);
}
