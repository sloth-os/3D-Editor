import { SOUND_RATE } from '../pcm';
import { controlOf, samplesOf, type Control } from './control';
import { biquad, runBiquad } from './filters';
import { reverb, type RoomName, type Room, ROOMS } from './reverb';
import { Wave, mixInto } from './wave';

/** Speed of sound in air (m/s). */
export const SOUND_SPEED = 343;

/** What passes the listener: how fast, how near, and when it is nearest. */
export interface PassBy {
  /** Metres per second; negative: from right to left. */
  speed: number;
  /** Metres at the nearest point. */
  near: number;
  /** Seconds from the stage's start to the nearest point. */
  at: number;
  /** How far its pitch bends (1 = as in nature). */
  bend?: number;
}

/**
 * Where a sound is put together: one or two channels of a fixed length to which waves are added at a time,
 * a level and a place. A stage with `loop` goes round: what is added past its end comes in at its start.
 */
export class Stage {
  readonly left: Wave;
  /** The same as `left` when the sound is mono. */
  readonly right: Wave;
  readonly length: number;

  constructor(
    readonly seconds: number,
    readonly stereo: boolean,
    readonly loop: boolean,
  ) {
    this.length = samplesOf(seconds);
    this.left = new Wave(new Float32Array(this.length), loop);
    this.right = stereo ? new Wave(new Float32Array(this.length), loop) : this.left;
  }

  /** The channels there are. */
  get waves(): Wave[] {
    return this.stereo ? [this.left, this.right] : [this.left];
  }

  /** An empty wave as long as the stage, going round when it does. */
  wave(): Wave {
    return new Wave(new Float32Array(this.length), this.loop);
  }

  /** Adds a wave at `at` seconds; `pan` −1 left … 1 right, with the same power everywhere. */
  add(wave: Wave, at = 0, gain = 1, pan = 0): this {
    const from = Math.round(at * SOUND_RATE);
    if (!this.stereo) {
      mixInto(this.left.data, wave.data, from, gain, this.loop);
      return this;
    }
    const x = ((Math.max(-1, Math.min(1, pan)) + 1) * Math.PI) / 4;
    // √2: a sound in the middle keeps its level in both channels
    mixInto(this.left.data, wave.data, from, gain * Math.cos(x) * Math.SQRT2, this.loop);
    mixInto(this.right.data, wave.data, from, gain * Math.sin(x) * Math.SQRT2, this.loop);
    return this;
  }

  /** Adds a stereo pair. */
  pair(left: Wave, right: Wave, at = 0, gain = 1): this {
    const from = Math.round(at * SOUND_RATE);
    mixInto(this.left.data, left.data, from, this.stereo ? gain : gain / 2, this.loop);
    mixInto(this.right.data, right.data, from, this.stereo ? gain : gain / 2, this.loop);
    return this;
  }

  /** Adds a sound made anew for each side: wide noise. `make` is asked once in mono. */
  wide(make: (side: number) => Wave, at = 0, gain = 1): this {
    if (!this.stereo) return this.add(make(0), at, gain);
    mixInto(this.left.data, make(0).data, Math.round(at * SOUND_RATE), gain, this.loop);
    mixInto(this.right.data, make(1).data, Math.round(at * SOUND_RATE), gain, this.loop);
    return this;
  }

  /** Adds a wave that moves: level and place change over time (one value per sample of the wave). */
  move(wave: Wave, gain: Control, pan: Control, at = 0): this {
    const n = wave.length;
    const value = (c: Control, i: number) => (typeof c === 'number' ? c : c[Math.min(n - 1, i)]);
    if (!this.stereo) return this.add(wave.copy().times(gain), at);
    for (const side of [0, 1]) {
      const level = controlOf(n, (i) => {
        const x = ((Math.max(-1, Math.min(1, value(pan, i))) + 1) * Math.PI) / 4;
        return value(gain, i) * Math.SQRT2 * (side ? Math.sin(x) : Math.cos(x));
      });
      (side ? this.right : this.left).add(wave.copy().times(level), at);
    }
    return this;
  }

  /**
   * Adds a wave as something that passes by: it swells and dies with the distance, its pitch falls as it
   * passes (Doppler), it crosses from one side to the other and is dull from afar.
   */
  pass(wave: Wave, p: PassBy, gain = 1): this {
    const n = this.length;
    const src = wave.data;
    const bend = p.bend ?? 1;
    const place = (i: number) => p.speed * (i / SOUND_RATE - p.at);
    const distance = (i: number) => Math.hypot(place(i), p.near);
    const far = new Float32Array(n);
    const near = new Float32Array(n);
    const late = controlOf(n, (i) => ((distance(i) - p.near) / SOUND_SPEED) * SOUND_RATE * bend);
    const shareNear = controlOf(n, (i) => Math.min(1, (p.near * 1.6) / distance(i)) ** 1.5);
    const level = controlOf(n, (i) => p.near / distance(i));
    const at = (j: number): number => {
      if (j >= 0 && j < src.length) return src[j];
      return this.loop ? src[((j % src.length) + src.length) % src.length] : 0;
    };
    for (let i = 0; i < n; i++) {
      const x = i - late[i];
      const k = Math.floor(x);
      const t = x - k;
      const a = at(k - 1);
      const b = at(k);
      const c = at(k + 1);
      const d = at(k + 2);
      // a cubic through four samples
      const v = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
      near[i] = v * level[i] * shareNear[i];
      far[i] = v * level[i] * (1 - shareNear[i]);
    }
    runBiquad(far, biquad('low', 1800, 0.6));
    for (let i = 0; i < n; i++) near[i] += far[i];
    const pan = controlOf(n, (i) => (0.85 * place(i)) / distance(i));
    return this.move(new Wave(near), gain, pan);
  }

  /** Runs something over every channel. */
  each(f: (w: Wave) => unknown): this {
    for (const w of this.waves) f(w);
    return this;
  }

  /** Adds the echo of a room to what is there: `amount` 0…1 of it, and what stays of the direct sound. */
  room(room: RoomName | Room, amount: number, direct = 1): this {
    const wet = reverb(
      this.waves.map((w) => w.data),
      typeof room === 'string' ? ROOMS[room] : room,
      this.loop,
    );
    this.waves.forEach((w, c) => {
      const x = w.data;
      const y = wet[c];
      for (let i = 0; i < x.length; i++) x[i] = x[i] * direct + y[i] * amount;
    });
    return this;
  }
}
