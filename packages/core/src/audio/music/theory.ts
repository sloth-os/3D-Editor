/*
 * Notes, keys and chords. Pitches are MIDI numbers (60 = C4, 69 = A4 = 440 Hz); chords are written as
 * roman numerals over the tonic: 'I', 'vi7', 'bVII', 'V/3' (its third in the bass), 'Vsus4', 'Iadd9'.
 */

export const NOTE_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const;
export type KeyName = (typeof NOTE_NAMES)[number];

export const hertz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);
export const noteName = (midi: number): string =>
  `${NOTE_NAMES[((Math.round(midi) % 12) + 12) % 12]}${Math.floor(Math.round(midi) / 12) - 1}`;
export const pitchClass = (midi: number): number => ((midi % 12) + 12) % 12;

/** Semitones of the seven steps of a scale over its tonic. */
export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
} as const;
export type ScaleName = keyof typeof SCALES;

export interface Chord {
  /** As it is written. */
  name: string;
  /** Semitones over the tonic: the root, all tones (the root first) and the bass, 0…11 each. */
  root: number;
  tones: number[];
  bass: number;
}

const STEPS: Readonly<Record<string, number>> = { i: 0, ii: 2, iii: 4, iv: 5, v: 7, vi: 9, vii: 11 };
const ADDED: Readonly<Record<string, readonly number[]>> = {
  '': [],
  '6': [9],
  '7': [10],
  maj7: [11],
  add9: [2],
  '9': [10, 2],
  maj9: [11, 2],
};

const chords = new Map<string, Chord>();

/** A chord by its roman numeral. */
export function chordOf(name: string): Chord {
  const known = chords.get(name);
  if (known) return known;
  const m = /^([b#]?)(vii|vi|iv|v|iii|ii|i)(o|\+)?(sus2|sus4|5)?(maj7|maj9|add9|6|7|9)?(?:\/([357]))?$/i.exec(
    name,
  );
  if (!m) throw new Error(`'${name}' is no chord`);
  const [, shift, roman, kind, fixed, added = '', below] = m;
  const root = (STEPS[roman.toLowerCase()] + (shift === 'b' ? -1 : shift === '#' ? 1 : 0) + 12) % 12;
  const major = roman === roman.toUpperCase();
  const third = major ? 4 : 3;
  const fifth = kind === 'o' ? 6 : kind === '+' ? 8 : 7;
  const over =
    fixed === 'sus2' ? [0, 2, 7] : fixed === 'sus4' ? [0, 5, 7] : fixed === '5' ? [0, 7] : [0, third, fifth];
  const tones = [...over, ...ADDED[added]].map((t) => (root + t) % 12);
  const bass =
    below === '3'
      ? (root + third) % 12
      : below === '5'
        ? (root + fifth) % 12
        : below === '7'
          ? (root + 10) % 12
          : root;
  const chord = { name, root, tones, bass };
  chords.set(name, chord);
  return chord;
}

/** The scale a melody uses over a chord: the scale's steps, those the chord changes put right. */
export function scaleOver(scale: readonly number[], chord: Chord): number[] {
  const out = [...scale];
  for (const t of chord.tones) {
    if (out.includes(t)) continue;
    // the nearest step moves: the raised seventh of a minor key, the lowered sixth of a borrowed chord
    let best = 0;
    for (let i = 1; i < 7; i++) if (Math.abs(out[i] - t) < Math.abs(out[best] - t)) best = i;
    if (!chord.tones.includes(out[best])) out[best] = t;
  }
  return out;
}

/** The pitch of a step of a scale: step 0 is the tonic `tonic`, 7 an octave above it, −1 the step below. */
export function pitchOfStep(tonic: number, scale: readonly number[], step: number): number {
  const octave = Math.floor(step / 7);
  return tonic + 12 * octave + scale[step - 7 * octave];
}

/** The nearest pitch to `near` that is one of the chord's tones, at least `apart` semitones from it. */
export function chordToneNear(tonic: number, chord: Chord, near: number, way = 0): number {
  for (let d = 0; d < 12; d++)
    for (const p of way < 0 ? [near - d, near + d] : [near + d, near - d])
      if (chord.tones.includes(pitchClass(p - tonic))) return p;
  return near;
}

/**
 * Places a chord in a range so that its voices move as little as they can from where they were: the
 * inner voices of an accompaniment. No two voices share a pitch, and the chord's third is always there.
 */
export function voiced(
  tonic: number,
  chord: Chord,
  count: number,
  before: readonly number[] | null,
  low: number,
  high: number,
): number[] {
  // with few voices the fifth goes first, never the third or the seventh
  let tones = [...chord.tones];
  if (tones.length > count && count >= 2) tones = tones.filter((_t, i) => i !== 2);
  if (tones.length > count) tones = count > 2 ? tones.slice(0, count) : tones.slice(1, 1 + count);
  const pitches: number[] = [];
  for (let p = low; p <= high; p++) if (tones.includes(pitchClass(p - tonic))) pitches.push(p);
  let best: number[] | null = null;
  let least = Infinity;
  const middle = (low + high) / 2;
  const pick = (from: number, chosen: number[]) => {
    if (chosen.length === count) {
      const has = new Set(chosen.map((p) => pitchClass(p - tonic)));
      let cost = (Math.min(tones.length, count) - has.size) * 9;
      for (let i = 1; i < count; i++) {
        const gap = chosen[i] - chosen[i - 1];
        if (gap > 9) cost += (gap - 9) * 1.5;
        if (gap < 3) cost += (3 - gap) * (chosen[i - 1] < 55 ? 4 : 1);
      }
      if (before && before.length === count)
        for (let i = 0; i < count; i++) {
          const move = Math.abs(chosen[i] - before[i]);
          cost += move + (move > 5 ? 3 : 0);
        }
      cost += Math.abs(chosen.reduce((a, b) => a + b, 0) / count - middle) * (before ? 0.35 : 1);
      if (cost < least) {
        least = cost;
        best = [...chosen];
      }
      return;
    }
    for (let i = from; i < pitches.length; i++) {
      const last = chosen[chosen.length - 1];
      if (last !== undefined && pitches[i] - last > 14) break;
      chosen.push(pitches[i]);
      pick(i + 1, chosen);
      chosen.pop();
    }
  };
  pick(0, []);
  return best ?? pitches.slice(0, count);
}
