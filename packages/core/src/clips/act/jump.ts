import type { HipsKey, HumanClip, PartKey } from './types';

/*
 * A jump of a given height and length: the library's jump with the flight as long as a body needs that
 * goes up so high, and the feet and hips on the arc of a thrown thing.
 */

const G = 9.81;
/** The flight of the library's 'jump': seconds of taking off and landing. */
const OFF = 0.73;
const DOWN = 1.13;

/** Seconds in the air for a rise of the body's centre of `height` metres. */
export const flightSeconds = (height: number, drop = 0): number =>
  Math.sqrt((2 * height) / G) + Math.sqrt((2 * Math.max(0, height + drop)) / G);

/** The clip `jump` rising `height` metres, for legs of `leg` metres. */
export function jumpClip(jump: HumanClip, height: number, leg: number): HumanClip {
  const air = Math.max(0.16, flightSeconds(height));
  // a higher jump is taken from deeper knees and landed in deeper ones
  const deep = Math.max(0.55, Math.min(1.35, Math.sqrt(height / (0.28 * leg))));
  const slow = 0.75 + 0.25 * deep;
  const at = (t: number): number => {
    if (t <= OFF) return t * slow;
    if (t >= DOWN) return OFF * slow + air + (t - DOWN) * slow;
    return OFF * slow + ((t - OFF) / (DOWN - OFF)) * air;
  };
  const retime = <T extends PartKey>(keys: readonly T[] | undefined): T[] | undefined =>
    keys?.map((k) => ({ ...k, t: at(k.t) }));
  const rise = height / leg;
  const hips = jump.hips!.map((k): HipsKey => {
    const z = k.z ?? 1;
    if (k.t > OFF - 0.06 && k.t < DOWN) return { ...k, t: at(k.t), z: k.t > 0.8 && k.t < 1 ? 1 + rise : z };
    return { ...k, t: at(k.t), z: z < 0.95 ? 1 - (1 - z) * deep : z };
  });
  const feet = (keys: HumanClip['footL']) =>
    keys!.map((k) => ({
      ...k,
      t: at(k.t),
      // the feet are drawn up under the body: a little higher than it rises
      ...(k.z ? { z: k.t > 0.9 ? rise + 0.06 : 0.55 * rise + 0.02 } : {}),
    }));
  return {
    ...jump,
    seconds: at(jump.seconds),
    hips,
    chest: retime(jump.chest)?.map((k) => (k.lean && k.lean > 15 ? { ...k, lean: k.lean * deep } : k)),
    head: retime(jump.head),
    footL: feet(jump.footL),
    footR: feet(jump.footR),
    armL: retime(jump.armL),
    armR: retime(jump.armR),
    handL: retime(jump.handL),
    handR: retime(jump.handR),
    face: jump.face?.map((f) => ({ ...f, t: at(f.t) })),
    hits: jump.hits?.map((h) => ({ ...h, t: at(h.t) })),
  };
}

/** Seconds of a jump clip at which it leaves the ground and lands. */
export function jumpFlight(clip: HumanClip): [number, number] {
  const [off, land] = clip.hits!;
  return [off.t, land.t];
}
