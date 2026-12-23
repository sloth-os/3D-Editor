import type { Rng } from '../../generate/random';
import { SOUND_RATE } from '../pcm';
import { curveAt, drift, samplesOf, type Points } from './control';
import { Wave } from './wave';

/*
 * Voices of animals and of people too far away to be understood: the overtones of a pitch that moves,
 * weighted by the mouth's resonances that move too, plus breath through the same mouth. Built from its
 * overtones the voice has no false tones however high it goes.
 */

/** A resonance of the mouth: where it is over time, how wide, and how strong. */
export interface Formant {
  at: Points | number;
  width: number;
  level: number;
}

export interface Throat {
  seconds: number;
  /** Pitch over time (Hz). */
  pitch: Points;
  formants: readonly Formant[];
  /** Level over time, 0…1. */
  level: Points;
  /** How the overtones fall, dB per octave: −14 soft … −4 shrill. */
  tilt?: number;
  /** Share of breath in the voice, 0…1, or over time. */
  breath?: Points | number;
  /** Unsteadiness of the pitch and the level, 0…1. */
  rough?: number;
  /** A trill: [turns a second, share of the pitch it moves, share of the level it takes away]. */
  trill?: readonly [number, number, number];
  /** Level of sound that no resonance colours, 0…1. */
  open?: number;
  /** Overtones above this are left out (Hz): a voice heard from afar needs none, and is made faster. */
  top?: number;
}

const value = (p: Points | number, t: number): number =>
  typeof p === 'number' ? p : curveAt(p, t, 'smooth');

/** Curves are worked out every so many samples. */
const HOP = 64;

export function throat(rng: Rng, v: Throat): Wave {
  const n = samplesOf(v.seconds);
  const out = new Float32Array(n);
  const rough = v.rough ?? 0.15;
  const tilt = v.tilt ?? -9;
  const open = v.open ?? 0.03;
  const wander = drift(n, rng, 7);
  const jitter = drift(n, rng, 55);
  const flicker = drift(n, rng, 38);
  const [trillRate, trillPitch, trillLevel] = v.trill ?? [0, 0, 0];
  const trillPhase = rng.next();
  const lowest = Math.min(...v.pitch.map((p) => p[1]));
  const most = Math.max(1, Math.min(90, Math.floor((v.top ?? 15000) / Math.max(20, lowest * 0.9))));
  const now = new Float64Array(most + 1);
  const next = new Float64Array(most + 1);
  const turn = (t: number) => Math.sin(2 * Math.PI * (trillRate * t + trillPhase));
  const pitchAt = (i: number) => {
    const t = i / SOUND_RATE;
    const k = Math.min(n - 1, i);
    return (
      curveAt(v.pitch, t, 'smooth') *
      (1 + rough * (0.012 * wander[k] + 0.03 * jitter[k]) + trillPitch * (trillRate ? turn(t) : 0))
    );
  };
  const response = (f: number, t: number) => {
    let r = open;
    for (const q of v.formants) {
      const x = (f - value(q.at, t)) / (q.width / 2);
      r += q.level / Math.sqrt(1 + x * x);
    }
    return r;
  };
  /** Levels of all overtones at sample `i`. */
  const weigh = (i: number, into: Float64Array) => {
    const t = i / SOUND_RATE;
    const f0 = pitchAt(i);
    const k = Math.min(n - 1, i);
    const level =
      curveAt(v.level, t, 'smooth') *
      (1 - rough * 0.45 * (0.5 + 0.5 * flicker[k])) *
      (1 - trillLevel * (0.5 + 0.5 * (trillRate ? turn(t) : -1)));
    for (let h = 1; h <= most; h++) {
      const f = h * f0;
      // overtones fade out before they reach the end of what is heard
      const air = f < 11000 ? 1 : f > 16000 ? 0 : (16000 - f) / 5000;
      into[h] = air ? level * h ** (tilt / 6.02) * response(f, t) * air : 0;
    }
  };
  let phase = 0;
  let fa = pitchAt(0);
  weigh(0, now);
  const pulse = new Float32Array(n);
  for (let i = 0; i < n; i += HOP) {
    const fb = pitchAt(i + HOP);
    weigh(i + HOP, next);
    const m = Math.min(HOP, n - i);
    for (let j = 0; j < m; j++) {
      const t = j / HOP;
      const w = 2 * Math.PI * phase;
      // sines of all overtones from one sine and one cosine
      const c = 2 * Math.cos(w);
      let s0 = 0;
      let s1 = Math.sin(w);
      let sum = 0;
      for (let h = 1; h <= most; h++) {
        const a = now[h];
        sum += (a + (next[h] - a) * t) * s1;
        const s2 = c * s1 - s0;
        s0 = s1;
        s1 = s2;
      }
      out[i + j] = sum;
      pulse[i + j] = phase;
      phase += (fa + (fb - fa) * t) / SOUND_RATE;
      phase -= Math.floor(phase);
    }
    fa = fb;
    now.set(next);
  }
  const breath = v.breath ?? 0;
  if (breath !== 0) {
    // breath flows while the throat is open, so it beats with the voice
    const air = new Wave(new Float32Array(n)).white(rng);
    for (let i = 0; i < n; i++) air.data[i] *= 0.55 + 0.45 * Math.cos(2 * Math.PI * pulse[i]);
    const voiced = new Wave(new Float32Array(n));
    for (const q of v.formants) {
      const f = new Float32Array(n);
      for (let i = 0; i < n; i++) f[i] = (i & 63) === 0 ? value(q.at, i / SOUND_RATE) : f[i - 1];
      voiced.add(air.copy().sweep(f, Math.max(0.7, value(q.at, 0) / (q.width * 1.6))), 0, q.level);
    }
    voiced.add(air.high(3500), 0, 0.12);
    for (let i = 0; i < n; i++) {
      const t = i / SOUND_RATE;
      if ((i & 63) === 0) fa = value(breath, t) * curveAt(v.level, t, 'smooth');
      out[i] += voiced.data[i] * fa;
    }
  }
  return new Wave(out);
}
