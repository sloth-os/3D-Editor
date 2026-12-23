import { kWeighting } from '../loudness';
import { SOUND_RATE } from '../pcm';

/*
 * How loud a layer is, to mix layers by what is heard and not by the height of their samples: a click of
 * two milliseconds and a rumble of half a second of the same height are 20 dB apart.
 */

const [SHELF, HIGH] = kWeighting(SOUND_RATE);
const STEP = SOUND_RATE / 10;

/** The loudest 0.4 seconds of a layer (LUFS), with silence around it when it is shorter. */
export function loudestOf(x: Float32Array): number {
  const [b0, b1, b2, a1, a2] = SHELF;
  const [, , , c1, c2] = HIGH;
  let s1 = 0;
  let s2 = 0;
  let h1 = 0;
  let h2 = 0;
  const last = [0, 0, 0, 0];
  let most = 0;
  let sum = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    const y = b0 * v + s1;
    s1 = b1 * v - a1 * y + s2;
    s2 = b2 * v - a2 * y;
    const w = y + h1;
    h1 = -2 * y - c1 * w + h2;
    h2 = y - c2 * w;
    sum += w * w;
    if ((i + 1) % STEP === 0 || i === x.length - 1) {
      last.shift();
      last.push(sum);
      sum = 0;
      most = Math.max(most, last[0] + last[1] + last[2] + last[3]);
    }
  }
  return most > 0 ? -0.691 + 10 * Math.log10(most / (4 * STEP)) : -200;
}

/** Decibels as a factor. */
export const dB = (v: number): number => 10 ** (v / 20);
