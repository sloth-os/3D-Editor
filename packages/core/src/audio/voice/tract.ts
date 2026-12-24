import type { Rng } from '../../generate/random';
import { SOUND_RATE } from '../pcm';
import { biquad, calm, runBiquad } from '../dsp/filters';
import { drift } from '../dsp/control';
import type { Band } from './phones';
import { glottalTable, GLOTTAL_SIZE, rdPlace } from './glottis';

/*
 * A mouth that sounds: the pulses of the glottis and the breath run through the resonances of the vocal
 * tract one after the other (Klatt 1980), and what hisses at the teeth and lips is added behind them.
 * What happens is given by tracks with one value a millisecond.
 */

/** Values of the tracks a second, and the samples between two of them. */
export const TRACK_RATE = 1000;
const HOP = SOUND_RATE / TRACK_RATE;

export interface Tracks {
  /** Pitch (Hz). */
  pitch: Float32Array;
  /** Level of the voice, and how much of it is dulled by a closed mouth (0…1). */
  voice: Float32Array;
  closed: Float32Array;
  /** Level of the breath through the open glottis. */
  breath: Float32Array;
  /** Tension of the glottis (Rd). */
  rd: Float32Array;
  /** The resonances (Hz), and the width of the first (Hz). */
  f1: Float32Array;
  f2: Float32Array;
  f3: Float32Array;
  b1: Float32Array;
  /** How much the second and third are damped, as they are behind a shut mouth (0…1). */
  damped: Float32Array;
  /** How far the way through the nose is open (0…1). */
  nose: Float32Array;
}

/** What hisses at a place in the mouth. */
export interface Hiss {
  at: number;
  seconds: number;
  bands: readonly Band[];
  /** Nothing below this (Hz). */
  high: number;
  /** Its level against a stressed vowel (dB). */
  db: number;
  /** Seconds it comes and goes in; a burst comes at once. */
  rise: number;
  fall: number;
  /** Whether the voice shakes it. */
  voiced: boolean;
}

export interface Tract {
  /** 1: a man's (17.5 cm). Resonances lie at 1/size of his. */
  size: number;
  /** Hoarseness (0…1): turns of uneven length and strength, every other one weaker. */
  rough: number;
  /** Unsteadiness of the pitch that every voice has (1 = usual). */
  unsteady: number;
}

export const emptyTracks = (seconds: number): Tracks => {
  const n = Math.ceil(seconds * TRACK_RATE) + 2;
  const f = (v: number) => new Float32Array(n).fill(v);
  return {
    pitch: f(150),
    voice: f(0),
    closed: f(0),
    breath: f(0),
    rd: f(1),
    f1: f(500),
    f2: f(1500),
    f3: f(2500),
    b1: f(80),
    damped: f(0),
    nose: f(0),
  };
};

/**
 * The fourth and higher resonances of a man's mouth and their widths. A tube has no last one: without those
 * far up everything above 3 kHz would be too weak.
 */
const HIGHER: readonly (readonly [number, number])[] = [
  [3450, 180],
  [4350, 270],
  [5300, 420],
  [6250, 520],
  [7200, 640],
  [8200, 780],
  [9200, 900],
  [10300, 1050],
  [11500, 1300],
  [12800, 1500],
  [14100, 1700],
  [15500, 1900],
  [16900, 2100],
  [18400, 2300],
  [19900, 2500],
];

/** Level of the breath's noise that is as loud as the voice through the same vowel. */
const BREATH = 0.1;

/**
 * The sound of a mouth. The voice has a stressed vowel at about −20 dB (root mean square); `reference`
 * says how loud hisses are to be when nothing is voiced.
 */
export function soundOfTract(t: Tracks, hisses: readonly Hiss[], tract: Tract, rng: Rng): Float32Array {
  const frames = t.pitch.length;
  const n = (frames - 2) * HOP;
  const out = new Float32Array(n);
  const shut = new Float32Array(n);
  const wander = drift(n, rng.fork(1), 3);
  const flutter = drift(n, rng.fork(2), 14);
  const uneven = rng.fork(3);
  const noise = rng.fork(4);
  const { rough } = tract;

  // the glottis
  let phase = 0;
  let stretch = 1;
  let push = 1;
  let odd = false;
  let dull = 0;
  let b0 = 0;
  let b1 = 0;
  for (let k = 0; k < frames - 2; k++) {
    const base = k * HOP;
    const steady = tract.unsteady * (0.006 * wander[base] + 0.0035 * flutter[base]);
    const pitch = t.pitch[k] * (1 + steady);
    const place = rdPlace(t.rd[k]);
    const index = Math.floor(place);
    const mix = place - index;
    const silent = t.voice[k] <= 0 && t.voice[k + 1] <= 0;
    const near = silent ? null : glottalTable(index, pitch, 19000);
    const far = silent || mix < 0.01 ? near : glottalTable(index + 1, pitch, 19000);
    const closedAt = near?.closed ?? 0.6;
    // the mouth shut: only what goes through the cheeks and the throat is heard
    const soft = 1 - Math.exp((-2 * Math.PI * 260) / SOUND_RATE);
    for (let j = 0; j < HOP; j++) {
      const x = j / HOP;
      const i = base + j;
      let v = 0;
      if (near && far) {
        const p = phase * GLOTTAL_SIZE;
        const q = p | 0;
        const r = p - q;
        const a = near.data[q] + (near.data[q + 1] - near.data[q]) * r;
        const b = far.data[q] + (far.data[q + 1] - far.data[q]) * r;
        v = (a + (b - a) * mix) * push * (t.voice[k] + (t.voice[k + 1] - t.voice[k]) * x);
      }
      dull += soft * (v - dull);
      const c = t.closed[k] + (t.closed[k + 1] - t.closed[k]) * x;
      v += (dull * 1.6 - v) * c;
      // air flows while the folds are open; there it is loudest just before they shut
      const open = phase < closedAt ? Math.sin((Math.PI * phase) / closedAt) ** 2 * (0.4 + phase) : 0;
      shut[i] = open;
      const level = t.breath[k] + (t.breath[k + 1] - t.breath[k]) * x;
      const w = noise.next() * 2 - 1;
      // breath is made in the throat: little below 500 Hz, falling above 1.2 kHz
      b0 += 0.145 * (w - b0);
      b1 += 0.075 * (b0 - b1);
      const beat = t.voice[k] > 0.02 ? 0.35 + 1.1 * open : 0.75;
      out[i] = v + (b0 - b1) * level * BREATH * 9 * beat;
      phase += (pitch * stretch) / SOUND_RATE;
      if (phase >= 1) {
        phase -= Math.floor(phase);
        odd = !odd;
        stretch = 1 + uneven.normal() * (0.003 + 0.022 * rough) * tract.unsteady + (odd ? 0.018 * rough : 0);
        push = Math.max(0.3, 1 + uneven.normal() * (0.025 + 0.12 * rough) - (odd ? 0.3 * rough : 0));
      }
    }
    dull = calm(dull);
  }

  // the nose: a resonance at 270 Hz whose shadow lies upon it while the nose is shut
  const scale = 1 / tract.size;
  noseOf(out, t.nose, 270 * Math.sqrt(scale));
  resonate(out, t.f1, t.b1);
  resonate(
    out,
    t.f2,
    t.damped.map((d) => 80 + 25 * scale + 260 * d),
  );
  resonate(
    out,
    t.f3,
    t.damped.map((d) => 95 + 35 * scale + 300 * d),
  );
  for (const [f, b] of HIGHER) {
    const at = f * scale;
    if (at < 21000) resonate(out, new Float32Array(frames).fill(at), b * scale);
  }

  // what a microphone near the mouth adds, and what the damped resonances above lack
  // the lips throw high tones better than low ones; the lift at 2.6 kHz is where words are understood
  runBiquad(out, biquad('highshelf', 1500, 0.7, 4.5));
  runBiquad(out, biquad('peak', 2600, 0.7, 4));

  // hisses are measured against the vowels of the line
  let loudest = 0;
  const window = SOUND_RATE / 20;
  for (let i = 0; i + window <= n; i += window) {
    let sum = 0;
    for (let j = i; j < i + window; j++) sum += out[j] * out[j];
    loudest = Math.max(loudest, sum / window);
  }
  const vowel = Math.sqrt(loudest) * 0.8 || 0.1;
  for (const [k, h] of hisses.entries()) addHiss(out, shut, h, vowel, scale ** 0.6, rng.fork(100 + k));
  return out;
}

/** A resonance that moves (Hz a millisecond), 1 at 0 Hz: Klatt's digital resonator. */
function resonate(x: Float32Array, freq: Float32Array, width: number | Float32Array): void {
  let y1 = 0;
  let y2 = 0;
  const w = -Math.PI / SOUND_RATE;
  for (let k = 0, i = 0; i < x.length; k++) {
    const b = typeof width === 'number' ? width : width[k];
    const r = Math.exp(w * b);
    const c = -r * r;
    const d = 2 * r * Math.cos((2 * Math.PI * freq[k]) / SOUND_RATE);
    const a = 1 - c - d;
    for (const end = Math.min(x.length, i + HOP); i < end; i++) {
      const y = a * x[i] + d * y1 + c * y2;
      y2 = y1;
      y1 = y;
      x[i] = y;
    }
    y1 = calm(y1);
    y2 = calm(y2);
  }
}

function noseOf(x: Float32Array, open: Float32Array, pole: number): void {
  const width = 100;
  const w = -Math.PI / SOUND_RATE;
  const r = Math.exp(w * width);
  const pc = -r * r;
  const pb = 2 * r * Math.cos((2 * Math.PI * pole) / SOUND_RATE);
  const pa = 1 - pb - pc;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let k = 0, i = 0; i < x.length; k++) {
    // the zero moves up from the pole as the nose opens
    const zero = pole * (1 + 0.72 * open[k]);
    const zb = 2 * r * Math.cos((2 * Math.PI * zero) / SOUND_RATE);
    const za = 1 - zb - pc;
    for (const end = Math.min(x.length, i + HOP); i < end; i++) {
      const v = x[i];
      const z = (v - zb * x1 - pc * x2) / za;
      x2 = x1;
      x1 = v;
      const y = pa * z + pb * y1 + pc * y2;
      y2 = y1;
      y1 = y;
      x[i] = y;
    }
    y1 = calm(y1);
    y2 = calm(y2);
  }
}

function addHiss(
  out: Float32Array,
  open: Float32Array,
  h: Hiss,
  vowel: number,
  scale: number,
  rng: Rng,
): void {
  const n = Math.max(8, Math.round(h.seconds * SOUND_RATE));
  const from = Math.round(h.at * SOUND_RATE);
  // room before it for the filters to settle
  const warm = 480;
  const white = new Float32Array(n + warm);
  for (let i = 0; i < white.length; i++) white[i] = rng.next() * 2 - 1;
  const sum = new Float32Array(white.length);
  for (const [f, width, db] of h.bands) {
    const x = white.slice();
    const at = Math.min(17000, f * scale);
    runBiquad(x, biquad('band', at, at / (width * scale)));
    // as loud whatever its width
    const g = 10 ** (db / 20) / Math.sqrt((width * scale) / 1000);
    for (let i = 0; i < x.length; i++) sum[i] += x[i] * g;
  }
  runBiquad(sum, biquad('high', h.high * scale));
  let power = 0;
  for (let i = warm; i < sum.length; i++) power += sum[i] * sum[i];
  const gain = (vowel * 10 ** (h.db / 20)) / Math.sqrt(power / n || 1);
  const rise = Math.max(1, h.rise * SOUND_RATE);
  const fall = Math.max(1, h.fall * SOUND_RATE);
  for (let i = 0; i < n; i++) {
    const j = from + i;
    if (j < 0 || j >= out.length) continue;
    const up = i < rise ? Math.sin((Math.PI / 2) * ((i + 1) / rise)) : 1;
    const down = n - i < fall ? Math.sin((Math.PI / 2) * ((n - i) / fall)) ** 2 : 1;
    const beat = h.voiced ? 0.35 + 1.3 * open[j] : 1;
    out[j] += sum[i + warm] * gain * up * down * beat;
  }
}
