import { SOUND_RATE, soundSamples, type PcmSound } from './pcm';

/*
 * Reading a sound between its samples: for files of other rates and for strips that play faster or
 * slower. Each output sample is a windowed sinc over the sound around its place, so any part can be
 * read alone and gives the same samples as reading everything.
 */

/** Zero crossings of the sinc on each side, and the share of the band that is kept. */
const HALF = 24;
const CUTOFF = 0.915;
/** Shape of the Kaiser window: 80 dB of suppression. */
const BETA = 7.9;

interface SincTable {
  /** Samples read on each side of a position. */
  half: number;
  phases: number;
  /** (phases + 1) rows of 2·half weights: a position between two rows is read from both. */
  weights: Float64Array;
}

/** The modified Bessel function I0. */
function bessel(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 40; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
    if (term < sum * 1e-12) break;
  }
  return sum;
}

const tables = new Map<number, SincTable>();

/** The weights for steps of up to `scale` samples: the band narrows as the step grows, against aliasing. */
function sincTable(scale: number): SincTable {
  const known = tables.get(scale);
  if (known) return known;
  const half = Math.ceil(HALF * scale);
  const phases = Math.max(32, Math.ceil(512 / scale));
  const weights = new Float64Array((phases + 1) * 2 * half);
  const band = CUTOFF / scale;
  const top = bessel(BETA);
  for (let p = 0; p <= phases; p++) {
    let sum = 0;
    for (let j = 0; j < 2 * half; j++) {
      const x = j - half + 1 - p / phases;
      const edge = x / (HALF * scale);
      const w = Math.abs(edge) < 1 ? bessel(BETA * Math.sqrt(1 - edge * edge)) / top : 0;
      const a = Math.PI * x * band;
      const v = band * (Math.abs(a) < 1e-9 ? 1 : Math.sin(a) / a) * w;
      weights[p * 2 * half + j] = v;
      sum += v;
    }
    // every phase passes a constant unchanged
    for (let j = 0; j < 2 * half; j++) weights[p * 2 * half + j] /= sum;
  }
  const table = { half, phases, weights };
  if (tables.size > 24) tables.clear();
  tables.set(scale, table);
  return table;
}

/**
 * Adds to `out` (from `at`, `n` samples) the sound `src` read from position `pos` on, `step` samples of
 * it per output sample. Outside the sound there is silence, or with `wrap` the sound goes round. Whoever
 * reads in blocks gives each the position start + i · step, never a sum of steps.
 */
export function readAt(
  src: Float32Array,
  pos: number,
  step: number,
  out: Float32Array,
  at: number,
  n: number,
  wrap = false,
): void {
  const len = src.length;
  if (!len) return;
  if (step === 1 && Number.isInteger(pos)) {
    if (wrap) {
      let p = ((pos % len) + len) % len;
      for (let i = 0; i < n; i++) {
        out[at + i] += src[p];
        if (++p === len) p = 0;
      }
    } else {
      const from = Math.max(0, -pos);
      const to = Math.min(n, len - pos);
      for (let i = from; i < to; i++) out[at + i] += src[pos + i];
    }
    return;
  }
  // tables are kept per step, in steps of 1/64
  const table = sincTable(Math.max(1, Math.ceil(step * 64) / 64));
  const { half, phases, weights } = table;
  const taps = 2 * half;
  for (let i = 0; i < n; i++) {
    const x = pos + i * step;
    const base = Math.floor(x);
    if (!wrap && (base + half < 0 || base - half + 1 >= len)) continue;
    const f = (x - base) * phases;
    const row = Math.floor(f);
    const t = f - row;
    const a = row * taps;
    const b = a + taps;
    let k = base - half + 1;
    let sum = 0;
    if (k >= 0 && k + taps <= len)
      for (let j = 0; j < taps; j++) {
        const w = weights[a + j];
        sum += src[k + j] * (w + (weights[b + j] - w) * t);
      }
    else if (wrap) {
      k = ((k % len) + len) % len;
      for (let j = 0; j < taps; j++) {
        const w = weights[a + j];
        sum += src[k] * (w + (weights[b + j] - w) * t);
        if (++k === len) k = 0;
      }
    } else
      for (let j = Math.max(0, -k); j < taps && k + j < len; j++) {
        const w = weights[a + j];
        sum += src[k + j] * (w + (weights[b + j] - w) * t);
      }
    out[at + i] += sum;
  }
}

/** The sound at another sample rate. */
export function resampleSound(sound: PcmSound, rate = SOUND_RATE): PcmSound {
  if (sound.rate === rate) return sound;
  const step = sound.rate / rate;
  const n = Math.round(soundSamples(sound) / step);
  return {
    rate,
    channels: sound.channels.map((c) => {
      const out = new Float32Array(n);
      readAt(c, 0, step, out, 0, n);
      return out;
    }),
  };
}
