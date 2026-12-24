/*
 * What a sound is made of: the power of a short stretch of it by frequency, for spectrograms. A Hann
 * window and a radix-2 Fourier transform of real numbers, so that a page or a server needs no library.
 */

export class PowerSpectrum {
  /** Numbers in a result: from 0 Hz to half the sample rate. */
  readonly bins: number;
  private readonly window: Float64Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly order: Uint32Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;

  /** `size`: samples looked at together, a power of two; longer tells pitches apart better, shorter times. */
  constructor(readonly size: number) {
    if (!(size >= 8) || size & (size - 1)) throw new Error(`${size} is no power of two from 8 on`);
    const half = size / 2;
    this.bins = half + 1;
    this.window = Float64Array.from(
      { length: size },
      (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size),
    );
    this.cos = Float64Array.from({ length: half }, (_, i) => Math.cos((2 * Math.PI * i) / size));
    this.sin = Float64Array.from({ length: half }, (_, i) => -Math.sin((2 * Math.PI * i) / size));
    const bits = Math.log2(half);
    this.order = Uint32Array.from({ length: half }, (_, i) => {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      return r;
    });
    this.re = new Float64Array(half);
    this.im = new Float64Array(half);
  }

  /** The frequency a number of the result stands for (Hz). */
  frequency(bin: number, rate: number): number {
    return (bin * rate) / this.size;
  }

  /**
   * Adds to `into` the power by frequency of the `size` samples of `x` from `at` on; a sine of full scale
   * gives 1 at its frequency. Before and after `x` there is silence.
   */
  add(x: Float32Array, at: number, into: Float64Array): void {
    const { size, re, im, order, window: w } = this;
    const half = size / 2;
    const sample = (i: number): number => {
      const v = x[at + i];
      return v === undefined ? 0 : v * w[i];
    };
    // two samples as one complex number: half the work
    for (let i = 0; i < half; i++) {
      const j = order[i];
      re[j] = sample(2 * i);
      im[j] = sample(2 * i + 1);
    }
    for (let span = 2; span <= half; span *= 2) {
      const step = size / span;
      const s = span / 2;
      for (let from = 0; from < half; from += span)
        for (let k = 0; k < s; k++) {
          const c = this.cos[k * step];
          const d = this.sin[k * step];
          const a = from + k;
          const b = a + s;
          const tr = re[b] * c - im[b] * d;
          const ti = re[b] * d + im[b] * c;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
    }
    // the window lets half of a sine through, and each side of the spectrum has half of that
    const scale = 1 / (size / 4) ** 2;
    into[0] += (re[0] + im[0]) ** 2 * scale * 0.25;
    into[half] += (re[0] - im[0]) ** 2 * scale * 0.25;
    for (let k = 1; k < half; k++) {
      const m = half - k;
      const er = (re[k] + re[m]) / 2;
      const ei = (im[k] - im[m]) / 2;
      const or = (im[k] + im[m]) / 2;
      const oi = (re[m] - re[k]) / 2;
      const c = this.cos[k];
      const d = this.sin[k];
      const r = er + or * c - oi * d;
      const i = ei + or * d + oi * c;
      into[k] += (r * r + i * i) * scale;
    }
  }
}

/** Where the rows of a spectrogram lie: evenly by pitch from `low` to `high` Hz, the highest first. */
export function spectrumRows(rows: number, low: number, high: number): Float64Array {
  return Float64Array.from({ length: rows + 1 }, (_, i) => high * (low / high) ** (i / Math.max(1, rows)));
}
