import type { Rng } from '../../generate/random';
import { SOUND_RATE } from '../pcm';
import { samplesOf, type Control, type Points, curveAt, controlOf } from './control';
import { biquad, runBiquad, runOnePole, runSweep, calm, type SweepMode } from './filters';
import { loudestOf } from './level';

/*
 * A mono piece of sound and what can be done to it, in place and in a chain:
 *
 *   new Wave(0.2).white(rng).band(1800, 1).percuss(0.001, 0.12)
 *
 * A wave with `loop` is one turn of a sound that goes round: noise, tones, filters and echoes are all
 * periodic over its length, so its end leads into its start and nothing has to be cross-faded.
 */

/** What a filter runs over before a loop's start (seconds), long enough for every filter to settle. */
const WARM = 1;

export class Wave {
  readonly data: Float32Array;

  constructor(
    /** Seconds, or the samples themselves. */
    length: number | Float32Array,
    readonly loop = false,
  ) {
    this.data = typeof length === 'number' ? new Float32Array(samplesOf(length)) : length;
  }

  get length(): number {
    return this.data.length;
  }

  get seconds(): number {
    return this.data.length / SOUND_RATE;
  }

  private get warm(): number {
    return this.loop ? Math.min(this.length, WARM * SOUND_RATE) : 0;
  }

  copy(): Wave {
    return new Wave(this.data.slice(), this.loop);
  }

  // ------------------------------------------------------------------ sources (added to what is there)

  /** White noise: every frequency alike. */
  white(rng: Rng, gain = 1): this {
    const x = this.data;
    for (let i = 0; i < x.length; i++) x[i] += gain * (rng.next() * 2 - 1);
    return this;
  }

  /** Pink noise (−3 dB per octave): what rain, wind and traffic are nearest to. */
  pink(rng: Rng, gain = 1): this {
    const x = this.data;
    const noise = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) noise[i] = rng.next() * 2 - 1;
    let a = 0;
    let b = 0;
    let c = 0;
    for (let i = x.length - this.warm; i < x.length && this.loop; i++) {
      const w = noise[i];
      a = 0.99765 * a + w * 0.099046;
      b = 0.963 * b + w * 0.2965164;
      c = 0.57 * c + w * 1.0526913;
    }
    const g = gain * 0.24;
    for (let i = 0; i < x.length; i++) {
      const w = noise[i];
      a = 0.99765 * a + w * 0.099046;
      b = 0.963 * b + w * 0.2965164;
      c = 0.57 * c + w * 1.0526913;
      x[i] += g * (a + b + c + w * 0.1848);
    }
    return this;
  }

  /** Brown noise (−6 dB per octave): rumble. */
  brown(rng: Rng, gain = 1): this {
    const w = new Wave(new Float32Array(this.length), this.loop).white(rng, 17);
    runOnePole(w.data, 15, false, this.warm);
    return this.add(w, 0, gain);
  }

  /** Single clicks of random height, `rate` of them a second. */
  dust(rng: Rng, rate: Control, gain = 1): this {
    const x = this.data;
    const p = typeof rate === 'number' ? rate / SOUND_RATE : 0;
    for (let i = 0; i < x.length; i++)
      if (rng.next() < (p || (rate as Float32Array)[i] / SOUND_RATE)) x[i] += gain * (rng.next() * 2 - 1);
    return this;
  }

  /**
   * Phase of a tone in turns at each sample, handed to `f`. In a loop the pitch is moved by less than
   * can be heard, so that it makes whole turns.
   */
  private turns(freq: Control, phase: number, f: (turn: number, i: number) => number): this {
    const x = this.data;
    const n = x.length;
    let scale = 1 / SOUND_RATE;
    if (this.loop) {
      let sum = 0;
      if (typeof freq === 'number') sum = freq * n;
      else for (let i = 0; i < n; i++) sum += freq[i];
      const whole = Math.max(1, Math.round(sum / SOUND_RATE));
      if (sum > 0) scale = whole / sum;
    }
    let t = phase;
    if (typeof freq === 'number') {
      const step = freq * scale;
      for (let i = 0; i < n; i++) {
        x[i] += f(t, i);
        t += step;
        if (t >= 1) t -= Math.floor(t);
      }
    } else
      for (let i = 0; i < n; i++) {
        x[i] += f(t, i);
        t += freq[i] * scale;
        if (t >= 1) t -= Math.floor(t);
      }
    return this;
  }

  /** A sine tone; `level` may move. */
  sine(freq: Control, level: Control = 1, phase = 0): this {
    if (typeof level === 'number') return this.turns(freq, phase, (t) => level * Math.sin(2 * Math.PI * t));
    return this.turns(freq, phase, (t, i) => level[i] * Math.sin(2 * Math.PI * t));
  }

  /** A sine whose phase is moved by another one at `ratio` times its pitch (FM): bells, brass, robots. */
  fm(freq: Control, ratio: number, index: Control, level: Control = 1, phase = 0): this {
    // the modulator runs on the carrier's own turns, counted on: exact for whole ratios, free otherwise
    const n = this.length;
    let m = 0;
    let scale = ratio / SOUND_RATE;
    if (this.loop) scale = Math.max(1, Math.round((ratio * n * mean(freq)) / SOUND_RATE)) / (n * mean(freq));
    return this.turns(freq, phase, (t, i) => {
      const d = (typeof index === 'number' ? index : index[i]) * Math.sin(2 * Math.PI * m);
      m += (typeof freq === 'number' ? freq : freq[i]) * scale;
      if (m >= 1) m -= Math.floor(m);
      return (typeof level === 'number' ? level : level[i]) * Math.sin(2 * Math.PI * t + d);
    });
  }

  /** A sawtooth without the false tones of a drawn one. */
  saw(freq: Control, level: Control = 1, phase = 0): this {
    return this.turns(freq, phase, (t, i) => {
      const dt = (typeof freq === 'number' ? freq : freq[i]) / SOUND_RATE;
      return (typeof level === 'number' ? level : level[i]) * (2 * t - 1 - step(t, dt));
    });
  }

  /** A pulse wave; `width` is the share of a turn it is up (0.5: a square wave). */
  pulse(freq: Control, width = 0.5, level: Control = 1, phase = 0): this {
    return this.turns(freq, phase, (t, i) => {
      const dt = (typeof freq === 'number' ? freq : freq[i]) / SOUND_RATE;
      const back = t < width ? t - width + 1 : t - width;
      const v = (t < width ? 1 : -1) + step(t, dt) - step(back, dt) + 1 - 2 * width;
      return (typeof level === 'number' ? level : level[i]) * v;
    });
  }

  // ------------------------------------------------------------------ filters

  low(freq: number, q?: number): this {
    runBiquad(this.data, biquad('low', freq, q), this.warm);
    return this;
  }

  high(freq: number, q?: number): this {
    runBiquad(this.data, biquad('high', freq, q), this.warm);
    return this;
  }

  /** Passes a band around `freq`, the narrower the higher `q` is; 1 at `freq`. */
  band(freq: number, q = 1): this {
    runBiquad(this.data, biquad('band', freq, q), this.warm);
    return this;
  }

  notch(freq: number, q = 1): this {
    runBiquad(this.data, biquad('notch', freq, q), this.warm);
    return this;
  }

  /** Raises or lowers a band by `db`. */
  peak(freq: number, db: number, q = 1): this {
    runBiquad(this.data, biquad('peak', freq, q, db), this.warm);
    return this;
  }

  lowShelf(freq: number, db: number): this {
    runBiquad(this.data, biquad('lowshelf', freq, Math.SQRT1_2, db), this.warm);
    return this;
  }

  highShelf(freq: number, db: number): this {
    runBiquad(this.data, biquad('highshelf', freq, Math.SQRT1_2, db), this.warm);
    return this;
  }

  /** Gentle filters of 6 dB per octave. */
  soften(freq: number): this {
    runOnePole(this.data, freq, false, this.warm);
    return this;
  }

  thin(freq: number): this {
    runOnePole(this.data, freq, true, this.warm);
    return this;
  }

  /** A filter whose frequency moves. */
  sweep(freq: Float32Array, q = 1, mode: SweepMode = 'band'): this {
    runSweep(this.data, freq, q, mode, this.warm);
    return this;
  }

  /**
   * The sound in a pipe: it comes back every 1/`freq` seconds, `feedback` times as strong (negative: a
   * pipe closed at one end) and duller each time.
   */
  pipe(freq: number, feedback: number, damp = 4000, mix = 1): this {
    const x = this.data;
    const n = x.length;
    const delay = SOUND_RATE / freq;
    const size = Math.ceil(delay) + 2;
    const line = new Float64Array(size);
    const a = 1 - Math.exp((-2 * Math.PI * Math.min(damp, 0.45 * SOUND_RATE)) / SOUND_RATE);
    // the damping filter itself delays the sound a little
    const d = Math.max(1, delay - (1 - a) / a);
    const whole = Math.floor(d);
    const part = d - whole;
    let at = 0;
    let y = 0;
    const run = (from: number, write: boolean) => {
      for (let i = from; i < n; i++) {
        const r = at - whole;
        const p = line[r < 0 ? r + size : r];
        const q = line[r - 1 < 0 ? r - 1 + size : r - 1];
        y = calm(y + a * (p + (q - p) * part - y));
        const v = x[i] + feedback * y;
        line[at] = v;
        if (++at === size) at = 0;
        if (write) x[i] = x[i] * (1 - mix) + v * mix;
      }
    };
    if (this.loop) run(n - this.warm, false);
    run(0, true);
    return this;
  }

  // ------------------------------------------------------------------ level

  gain(g: number): this {
    const x = this.data;
    for (let i = 0; i < x.length; i++) x[i] *= g;
    return this;
  }

  /** Multiplies by a curve or by another wave. */
  times(c: Control | Wave): this {
    if (typeof c === 'number') return this.gain(c);
    const x = this.data;
    const y = c instanceof Wave ? c.data : c;
    for (let i = 0; i < x.length; i++) x[i] *= y[i] ?? 0;
    return this;
  }

  /**
   * Shapes the level by points (seconds, 0…1). The curve between them is raised to `power`: 2 begins and
   * dies softly, as loudness is heard.
   */
  shape(points: Points, power = 2): this {
    return this.times(
      controlOf(this.length, (i) => {
        const v = curveAt(points, i / SOUND_RATE);
        return power === 1 ? v : power === 2 ? v * Math.abs(v) : Math.abs(v) ** power;
      }),
    );
  }

  /** A stroke: up in `attack` seconds, then down by 60 dB in `fall` seconds. */
  percuss(attack: number, fall: number): this {
    const x = this.data;
    const a = Math.max(1, Math.round(attack * SOUND_RATE));
    const k = 10 ** (-3 / (fall * SOUND_RATE));
    let e = 1;
    for (let i = 0; i < x.length; i++) {
      if (i < a) x[i] *= 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / a);
      else {
        x[i] *= e;
        e *= k;
      }
    }
    return this;
  }

  /** Fades the first and the last seconds. */
  fade(from: number, to = from): this {
    const x = this.data;
    const n = x.length;
    const a = Math.min(n, Math.round(from * SOUND_RATE));
    const b = Math.min(n, Math.round(to * SOUND_RATE));
    for (let i = 0; i < a; i++) x[i] *= 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / a);
    for (let i = 0; i < b; i++) x[n - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / b);
    return this;
  }

  /** Drives the sound into a soft limit: denser and warmer with `amount` (1 = hardly). */
  drive(amount: number, bias = 0): this {
    const x = this.data;
    const g = 1 / saturate(amount);
    const zero = saturate(bias);
    for (let i = 0; i < x.length; i++) x[i] = (saturate(x[i] * amount + bias) - zero) * g;
    return this;
  }

  /** The largest sample, whatever its sign. */
  top(): number {
    let m = 0;
    for (const v of this.data) if (Math.abs(v) > m) m = Math.abs(v);
    return m;
  }

  /** Scales the sound so that its largest sample is `level`. */
  level(level = 1): this {
    const m = this.top();
    return m > 0 ? this.gain(level / m) : this;
  }

  /**
   * Scales the sound so that its loudest 0.4 seconds are `db` (0: as loud as a full-scale tone). Layers of
   * a sound are mixed by this.
   */
  loud(db = 0): this {
    const now = loudestOf(this.data);
    return now > -190 ? this.gain(10 ** ((db - now) / 20)) : this;
  }

  /** Scales the sound so that its mean level (root mean square) is `level`. */
  body(level = 0.2): this {
    let sum = 0;
    for (const v of this.data) sum += v * v;
    const m = Math.sqrt(sum / this.length);
    return m > 0 ? this.gain(level / m) : this;
  }

  // ------------------------------------------------------------------ mixing

  /** Adds another wave from `at` seconds on; in a loop what goes past the end comes in at the start. */
  add(other: Wave, at = 0, gain = 1): this {
    mixInto(this.data, other.data, Math.round(at * SOUND_RATE), gain, this.loop);
    return this;
  }

  /** The sound played at another speed (2: an octave up, half as long). */
  faster(ratio: number): Wave {
    const n = Math.max(1, Math.floor(this.length / ratio));
    const out = new Float32Array(n);
    const x = this.data;
    for (let i = 0; i < n; i++) {
      const p = i * ratio;
      const k = Math.floor(p);
      const t = p - k;
      out[i] = x[k] * (1 - t) + (x[k + 1] ?? 0) * t;
    }
    return new Wave(out);
  }
}

/** Adds `src` to `out` from sample `at` on; `wrap`: what goes past the end comes in at the start. */
export function mixInto(out: Float32Array, src: Float32Array, at: number, gain: number, wrap: boolean): void {
  const n = out.length;
  if (!wrap) {
    const from = Math.max(0, -at);
    const to = Math.min(src.length, n - at);
    for (let i = from; i < to; i++) out[at + i] += src[i] * gain;
    return;
  }
  let p = ((at % n) + n) % n;
  for (let i = 0; i < src.length; i++) {
    out[p] += src[i] * gain;
    if (++p === n) p = 0;
  }
}

/** A soft limit: a line for small values, ±1 for large ones (a rational curve near tanh). */
export function saturate(x: number): number {
  if (x >= 3) return 1;
  if (x <= -3) return -1;
  const s = x * x;
  return (x * (27 + s)) / (27 + 9 * s);
}

/** What a jump at turn 0 lacks to be free of false tones (a polynomial band-limited step). */
function step(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

function mean(c: Control): number {
  if (typeof c === 'number') return c;
  let s = 0;
  for (const v of c) s += v;
  return s / c.length;
}
