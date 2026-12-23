import type { Rng } from '../../generate/random';
import { drift, type Control } from './control';
import { ring, type Mode } from './modes';
import { Wave } from './wave';

/*
 * Things that rub: the surfaces stick, bend and slip again and again. Slow slips are heard one by one (a
 * floorboard), fast ones as a tone (a hinge, a brake).
 */

/** Slips at `rate` a second, each a sudden jolt; `uneven` 0…1 is how irregular they are. */
export function slips(rng: Rng, length: number, rate: Control, uneven = 0.3): Wave {
  const out = new Wave(length);
  const x = out.data;
  let phase = rng.next();
  let next = 1;
  for (let i = 0; i < x.length; i++) {
    phase += (typeof rate === 'number' ? rate : rate[i]) / 48000;
    if (phase < next) continue;
    next = phase + 1 + rng.spread(uneven);
    const h = 1 - uneven * rng.next();
    x[i] += h;
    // it swings back within a third of a millisecond
    for (let k = 1; k < 16 && i + k < x.length; k++) x[i + k] -= (h * (16 - k)) / 120;
  }
  return out;
}

/** What a body answers to being rubbed: its tones, driven by the slips and a little noise. */
export function rub(rng: Rng, driver: Wave, modes: readonly Mode[], hiss = 0.05): Wave {
  const force = driver.copy();
  const rough = drift(force.length, rng, 30);
  for (let i = 0; i < force.length; i++)
    force.data[i] += hiss * (rng.next() * 2 - 1) * (0.5 + 0.5 * rough[i]);
  const out = new Wave(new Float32Array(driver.length));
  ring(out.data, modes, force.data, 1);
  return out;
}
