import type { Rng } from '../../generate/random';
import type { Manner } from './feelings';
import { isVowel, PHONES, type Consonant } from './phones';
import type { SaidWord } from './text';
import type { TimedLine } from './timing';

/*
 * The melody of a line, in semitones over the voice's pitch: a phrase drifts down from its start, each
 * stressed word lifts it, the last of them most clearly, and the end falls, rises or stays open.
 */

/** Values of the melody are worked out this often (a second). */
export const MELODY_RATE = 200;

/** Semitones over the voice's pitch, MELODY_RATE values a second. */
export function melodyOf(
  line: TimedLine,
  words: readonly SaidWord[],
  manner: Manner,
  expression: number,
  rng: Rng,
): Float32Array {
  const n = Math.ceil(line.seconds * MELODY_RATE) + 2;
  const out = new Float32Array(n);
  const range = (0.45 + 1.1 * expression) * manner.range;
  /** Adds a hill: up from `a`, at its top at `b`, down at `c`. */
  const hill = (a: number, b: number, c: number, height: number) => {
    for (let i = Math.max(0, Math.floor(a * MELODY_RATE)); i < Math.min(n, c * MELODY_RATE); i++) {
      const t = i / MELODY_RATE;
      const x = t < b ? (t - a) / Math.max(0.01, b - a) : (c - t) / Math.max(0.01, c - b);
      if (x > 0) out[i] += height * (0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, x)));
    }
  };
  /** Moves from `a` to `b` by `height`, and stays there to `end`. */
  const ramp = (a: number, b: number, end: number, height: number) => {
    for (let i = Math.max(0, Math.floor(a * MELODY_RATE)); i < Math.min(n, end * MELODY_RATE); i++) {
      const x = Math.min(1, (i / MELODY_RATE - a) / Math.max(0.01, b - a));
      if (x > 0) out[i] += height * (0.5 - 0.5 * Math.cos(Math.PI * x));
    }
  };
  let carried = 0;
  for (const phrase of line.phrases) {
    const segments = line.segments.filter((s) => s.word >= phrase.from && s.word <= phrase.to);
    const vowels = segments.filter((s) => s.phone && isVowel(s.phone));
    const long = Math.max(0.2, phrase.end - phrase.start);
    carried = phrase.first ? 0 : carried - 0.6;
    // the drift: long phrases fall further, but not in proportion
    const drop = manner.fall * Math.min(1.25, 0.55 + long / 4);
    const top = carried + drop * 0.45;
    for (let i = 0; i < n; i++) {
      const x = (i / MELODY_RATE - phrase.start) / long;
      if (x >= -0.2 && x < 1) out[i] += top - drop * Math.max(0, x);
      else if (x >= 1 && i / MELODY_RATE < phrase.end + 0.05) out[i] += top - drop;
    }
    const accents = vowels.filter((s) => s.stress === 1 && !words[s.word].light);
    // without a word that counts the last one carries the melody
    if (!accents.length && vowels.length) accents.push(vowels[vowels.length - 1]);
    const strong = accents.filter((s) => words[s.word].strong);
    const nucleus = strong[strong.length - 1] ?? accents[accents.length - 1];
    accents.forEach((s, k) => {
      const last = s === nucleus;
      const height =
        (last ? 3.4 : k === 0 ? 3.1 : 2.1 + 0.5 * (k % 2)) *
        range *
        (words[s.word].strong ? 1.5 : 1) *
        (1 + rng.spread(0.18));
      // after the word that matters most the melody stays low
      const behind = nucleus && s.start > nucleus.start ? 0.35 : 1;
      const peak = s.start + s.seconds * (last ? 0.32 : 0.62) + rng.spread(0.008);
      if (last && phrase.tone === 'RISE') return;
      hill(s.start - 0.09, peak, peak + (last ? 0.17 : 0.26), height * behind);
    });
    if (!nucleus) continue;
    const at = nucleus.start + nucleus.seconds * 0.3;
    const end = phrase.end + 0.05;
    const span = Math.max(0.12, Math.min(0.35, phrase.end - at));
    switch (phrase.tone) {
      case 'FALL':
        ramp(at, at + span, end, -2.2 * range);
        break;
      case 'EXCLAIM':
        hill(nucleus.start - 0.1, at, at + 0.3, 1.8 * range);
        ramp(at, at + span, end, -2.6 * range);
        break;
      case 'RISE':
        // down into the last word that counts, then up to the end
        ramp(nucleus.start - 0.12, nucleus.start + 0.02, end, -1.2 * range);
        ramp(at, phrase.end - 0.02, end, 6.4 * Math.max(0.55, range));
        break;
      case 'HOLD':
        ramp(at, at + span * 0.7, end, -1 * range);
        ramp(Math.max(at, phrase.end - 0.16), phrase.end, end, 1.7 * range);
        break;
      case 'TRAIL':
        ramp(at, phrase.end, end, -1.1 * range);
        break;
      case 'CUT':
        break;
    }
  }
  // consonants pull on the pitch: down where the mouth is nearly shut and the voice goes on
  for (const s of line.segments) {
    if (!s.phone || isVowel(s.phone)) continue;
    const c = PHONES[s.phone] as Consonant;
    const dip = !c.voiced
      ? 0
      : c.kind === 'FRICATIVE' || c.kind === 'STOP'
        ? -0.8
        : c.kind === 'TAP'
          ? -0.5
          : 0;
    if (dip) hill(s.start - 0.02, s.start + s.seconds / 2, s.start + s.seconds + 0.02, dip);
    if (!c.voiced && c.kind !== 'BREATH') hill(s.start, s.start + s.seconds, s.start + s.seconds + 0.06, 0.5);
  }
  return smooth(out, 5);
}

/** A running mean over 2·r + 1 values, twice: no corners. */
function smooth(x: Float32Array, r: number): Float32Array {
  let from = x;
  for (let pass = 0; pass < 2; pass++) {
    const to = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += from[Math.max(0, Math.min(x.length - 1, i + k))];
      to[i] = sum / (2 * r + 1);
    }
    from = to;
  }
  return from;
}
