import type { Rng } from '../../generate/random';
import { SOUND_RATE } from '../pcm';
import { curveAt, samplesOf, type Points } from './control';
import { calm } from './filters';
import { Wave } from './wave';

export interface Pluck {
  /** Pitch (Hz), or a path of it: a string that is stretched, a rubber band. */
  freq: number | Points;
  seconds: number;
  /** Seconds it takes to fall by 60 dB. */
  t60: number;
  /** 0 a thumb … 1 a pick: how bright it starts. */
  bright?: number;
  /** 0 … 1: how much longer the low tones last than the high ones. */
  damp?: number;
  /** Where it is plucked, as a share of its length: near an end (0.05) it is thin, in the middle hollow. */
  at?: number;
}

/**
 * A plucked string (Karplus and Strong, with the extensions of Jaffe and Smith): a burst of noise that
 * goes round in a delay as long as one turn of the pitch and loses a little of its high tones each time.
 */
export function pluck(rng: Rng, p: Pluck): Wave {
  const n = samplesOf(p.seconds);
  const out = new Float32Array(n);
  const freq = (i: number) =>
    typeof p.freq === 'number' ? p.freq : curveAt(p.freq, i / SOUND_RATE, 'smooth');
  let lowest = freq(0);
  if (typeof p.freq !== 'number') for (const [, f] of p.freq) lowest = Math.min(lowest, f);
  const size = Math.ceil(SOUND_RATE / lowest) + 8;
  const line = new Float64Array(size);
  const turn = Math.min(size - 4, Math.round(SOUND_RATE / freq(0)));
  // the pluck: noise, duller for a thumb, with a notch where the string is held
  const a = 0.15 + 0.85 * (p.bright ?? 0.5);
  const burst = new Float64Array(turn);
  let y = 0;
  let mean = 0;
  for (let i = 0; i < turn; i++) {
    y += a * (rng.next() * 2 - 1 - y);
    burst[i] = y;
    mean += y / turn;
  }
  const notch = Math.max(1, Math.round(turn * (p.at ?? 0.13)));
  for (let i = 0; i < turn; i++) line[i] = burst[i] - mean - (burst[(i + turn - notch) % turn] - mean) * 0.9;
  let write = turn % size;
  const s = 0.5 * (0.08 + 0.92 * (p.damp ?? 0.5));
  let last = 0;
  let f = freq(0);
  let g = 10 ** (-3 / (f * p.t60));
  for (let i = 0; i < n; i++) {
    if ((i & 15) === 0 && typeof p.freq !== 'number') {
      f = freq(i);
      g = 10 ** (-3 / (f * p.t60));
    }
    // the average of two samples delays by s: the line is shorter by that much
    const d = SOUND_RATE / f - s;
    const whole = Math.floor(d);
    const t = d - whole;
    const k0 = (((write - whole) % size) + size) % size;
    const k1 = (((write - whole - 1) % size) + size) % size;
    const v = line[k0] * (1 - t) + line[k1] * t;
    const w = calm(g * ((1 - s) * v + s * last));
    last = v;
    line[write] = w;
    if (++write === size) write = 0;
    out[i] = v;
  }
  return new Wave(out);
}
