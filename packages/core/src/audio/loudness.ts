import { SOUND_RATE, soundSamples, type PcmSound } from './pcm';

/*
 * Loudness as broadcasters and streaming services measure it: ITU-R BS.1770-5 (K-weighting, gated
 * blocks of 400 ms, true peak from four times the samples) and the loudness range of EBU Tech 3342.
 * The meter takes a sound in blocks of any size and holds one number per 100 ms, so a whole film can be
 * measured while it is mixed.
 */

export interface LoudnessReport {
  /** Loudness of the whole, its quiet passages gated out (LUFS; −70 = silence). */
  integrated: number;
  /** The loudest 3 seconds and the loudest 0.4 seconds (LUFS). */
  short_term: number;
  momentary: number;
  /** Loudness range: between the quiet and the loud passages (LU). */
  range: number;
  /** The highest peak between the samples too (dBTP; −120 = silence). */
  true_peak: number;
  seconds: number;
}

/** What a meter calls silence. */
export const SILENT_LUFS = -70;
const SILENT_DB = -120;

export const dbToGain = (db: number): number => 10 ** (db / 20);
export const gainToDb = (gain: number): number => (gain > 1e-6 ? 20 * Math.log10(gain) : SILENT_DB);

const energyToLufs = (e: number): number =>
  e > 0 ? Math.max(SILENT_LUFS, -0.691 + 10 * Math.log10(e)) : SILENT_LUFS;

/** Coefficients b0 b1 b2 a1 a2 of the two filters of the K-weighting at a sample rate. */
export function kWeighting(rate: number): [readonly number[], readonly number[]] {
  if (rate === 48000)
    return [
      [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585],
      [1, -2, 1, -1.99004745483398, 0.99007225036621],
    ];
  const filter = (f: number, q: number, make: (k: number) => [number, number, number]) => {
    const k = Math.tan((Math.PI * f) / rate);
    const a0 = 1 + k / q + k * k;
    const [b0, b1, b2] = make(k);
    return [b0 / a0, b1 / a0, b2 / a0, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0];
  };
  const vh = 10 ** (3.999843853973347 / 20);
  const vb = vh ** 0.4996667741545416;
  const q = 0.7071752369554196;
  const shelf = filter(1681.974450955533, q, (k) => [
    vh + (vb * k) / q + k * k,
    2 * (k * k - vh),
    vh - (vb * k) / q + k * k,
  ]);
  const high = filter(38.13547087602444, 0.5003270373238773, () => [1, -2, 1]);
  // the standard's high-pass has the plain numerator 1 −2 1
  return [shelf, [1, -2, 1, high[3], high[4]]];
}

/**
 * The interpolator of BS.1770 annex 2: two of its four phases, the other two are these backwards. A
 * phase of any signal is at most OVERSHOOT times its largest sample.
 */
const PHASE_0 = [
  0.001708984375, 0.010986328125, -0.0196533203125, 0.033203125, -0.0594482421875, 0.1373291015625,
  0.97216796875, -0.102294921875, 0.047607421875, -0.026611328125, 0.014892578125, -0.00830078125,
];
const PHASE_1 = [
  -0.0291748046875, 0.029296875, -0.0517578125, 0.089111328125, -0.16650390625, 0.465087890625, 0.77978515625,
  -0.2003173828125, 0.1015625, -0.0582275390625, 0.0330810546875, -0.0189208984375,
];
const OVERSHOOT = 2.03;
/** Samples before a sample that its interpolated neighbours are made of. */
export const PEAK_HISTORY = 11;

/**
 * The largest absolute value of `x` from sample `from` to before `to`, between the samples too.
 * `x` must hold PEAK_HISTORY samples before `from`. Values that cannot exceed `floor` may be returned
 * as `floor`: that saves most of the work.
 */
export function truePeakOf(x: Float32Array, from: number, to: number, floor = 0): number {
  let peak = floor;
  const cell = 32;
  for (let a = from; a < to; a += cell) {
    const b = Math.min(to, a + cell);
    let top = 0;
    for (let i = a - PEAK_HISTORY; i < b; i++) {
      const v = Math.abs(x[i]);
      if (v > top) top = v;
    }
    if (top * OVERSHOOT <= peak) continue;
    for (let i = a; i < b; i++) {
      let p0 = 0;
      let p1 = 0;
      let p2 = 0;
      let p3 = 0;
      for (let k = 0; k < 12; k++) {
        const s = x[i - k];
        p0 += PHASE_0[k] * s;
        p1 += PHASE_1[k] * s;
        p2 += PHASE_1[11 - k] * s;
        p3 += PHASE_0[11 - k] * s;
      }
      const v = Math.max(Math.abs(x[i]), Math.abs(p0), Math.abs(p1), Math.abs(p2), Math.abs(p3));
      if (v > peak) peak = v;
    }
  }
  return peak;
}

/** Energies of windows of `length` steps, one per step from the first whole one on. */
function windowsOf(e: readonly number[], length: number): number[] {
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < e.length; i++) {
    sum += e[i];
    if (i >= length) sum -= e[i - length];
    if (i >= length - 1) out.push(Math.max(0, sum) / length);
  }
  return out;
}

const meanOf = (w: readonly number[]): number => (w.length ? w.reduce((a, b) => a + b, 0) / w.length : 0);

const above = (w: readonly number[], lufs: number): number[] => w.filter((e) => energyToLufs(e) > lufs);

/**
 * Integrated loudness (LUFS) from the energies of the 100 ms steps of a sound (LoudnessMeter.energies):
 * its quiet passages are gated out.
 */
export function integratedLoudness(energies: readonly number[]): number {
  const heard = above(windowsOf(energies, 4), SILENT_LUFS);
  return energyToLufs(meanOf(above(heard, energyToLufs(meanOf(heard)) - 10)));
}

/** Measures loudness of a sound given in blocks. */
export class LoudnessMeter {
  private readonly shelf: readonly number[];
  private readonly high: readonly number[];
  /** Filter memories, 4 per channel (both filters in transposed form). */
  private readonly state: Float64Array;
  private readonly tails: Float32Array[];
  /** Samples of a 100 ms step. */
  private readonly step: number;
  private filled = 0;
  private sum = 0;
  /** Mean energy of every whole step so far. */
  private readonly steps: number[] = [];
  private peak = 0;
  private samples = 0;

  constructor(
    readonly rate = SOUND_RATE,
    channels = 2,
  ) {
    [this.shelf, this.high] = kWeighting(rate);
    this.state = new Float64Array(channels * 4);
    this.tails = Array.from({ length: channels }, () => new Float32Array(PEAK_HISTORY));
    this.step = Math.round(rate / 10);
  }

  /** Adds the next `n` samples of every channel. */
  add(channels: readonly Float32Array[], n = channels[0]?.length ?? 0): void {
    channels.forEach((x, c) => {
      if (c < this.tails.length) this.scanPeak(x, n, this.tails[c]);
    });
    for (let from = 0; from < n;) {
      const to = Math.min(n, from + this.step - this.filled);
      for (let c = 0; c < channels.length && c < this.tails.length; c++)
        this.sum += this.energy(channels[c], from, to, c * 4);
      this.filled += to - from;
      from = to;
      if (this.filled === this.step) {
        this.steps.push(this.sum / this.step);
        this.sum = 0;
        this.filled = 0;
      }
    }
    this.samples += n;
  }

  private scanPeak(x: Float32Array, n: number, tail: Float32Array): void {
    const head = new Float32Array(PEAK_HISTORY + Math.min(n, PEAK_HISTORY));
    head.set(tail);
    head.set(x.subarray(0, head.length - PEAK_HISTORY), PEAK_HISTORY);
    this.peak = truePeakOf(head, PEAK_HISTORY, head.length, this.peak);
    if (n > PEAK_HISTORY) this.peak = truePeakOf(x, PEAK_HISTORY, n, this.peak);
    if (n >= PEAK_HISTORY) tail.set(x.subarray(n - PEAK_HISTORY, n));
    else {
      tail.copyWithin(0, n);
      tail.set(x.subarray(0, n), PEAK_HISTORY - n);
    }
  }

  private energy(x: Float32Array, from: number, to: number, at: number): number {
    const [b0, b1, b2, a1, a2] = this.shelf;
    const [, , , c1, c2] = this.high;
    const z = this.state;
    let s1 = z[at];
    let s2 = z[at + 1];
    let h1 = z[at + 2];
    let h2 = z[at + 3];
    let sum = 0;
    for (let i = from; i < to; i++) {
      const v = x[i];
      const y = b0 * v + s1;
      s1 = b1 * v - a1 * y + s2;
      s2 = b2 * v - a2 * y;
      const w = y + h1;
      h1 = -2 * y - c1 * w + h2;
      h2 = y - c2 * w;
      sum += w * w;
    }
    // numbers too small to matter would slow the filters down for good
    const calm = (v: number) => (Math.abs(v) < 1e-20 ? 0 : v);
    z[at] = calm(s1);
    z[at + 1] = calm(s2);
    z[at + 2] = calm(h1);
    z[at + 3] = calm(h2);
    return sum;
  }

  /** Energies of windows of `length` steps; a sound shorter than the window has silence around it. */
  private windows(length: number, padded: boolean): number[] {
    return windowsOf(padded ? this.padded(length) : this.steps, length);
  }

  private padded(length: number): number[] {
    const e = this.steps.slice();
    if (this.filled) e.push(this.sum / this.step);
    while (e.length < length) e.push(0);
    return e;
  }

  /** Energy of every whole 100 ms so far, K-weighted, all channels together. */
  get energies(): readonly number[] {
    return this.steps;
  }

  /** What was measured so far. */
  report(): LoudnessReport {
    const loudest = (w: number[]) => energyToLufs(w.reduce((a, b) => Math.max(a, b), 0));
    const momentary = loudest(this.windows(4, true));
    const integrated = integratedLoudness(this.steps.length < 4 ? this.padded(4) : this.steps);
    const spans = above(this.windows(30, false), SILENT_LUFS);
    const kept = above(spans, energyToLufs(meanOf(spans)) - 20)
      .map(energyToLufs)
      .sort((a, b) => a - b);
    const at = (share: number) => kept[Math.round((kept.length - 1) * share)] ?? 0;
    return {
      integrated,
      short_term: loudest(this.windows(30, true)),
      momentary,
      range: kept.length > 1 ? at(0.95) - at(0.1) : 0,
      true_peak: gainToDb(this.peak),
      seconds: this.samples / this.rate,
    };
  }
}

/** The loudness of a sound. */
export function measureLoudness(sound: PcmSound): LoudnessReport {
  const meter = new LoudnessMeter(sound.rate, sound.channels.length);
  meter.add(sound.channels, soundSamples(sound));
  return meter.report();
}
