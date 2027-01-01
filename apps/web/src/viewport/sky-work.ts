import { skyEquirectSteps, type WorldSettings } from '@3d-editor/core';

/*
 * Skies with clouds drawn beside the page (sky.worker.ts): a sharp one takes seconds. What both sides say to
 * each other, and the work itself.
 */

export interface SkyWish {
  width: number;
  height: number;
  /** Whether the sun's disc is in the picture. */
  sun: boolean;
}

export interface SkyRequest {
  id: number;
  world: WorldSettings;
  /** Drawn one after the other; what is not done is left when another sky is asked for. */
  pictures: readonly SkyWish[];
}

/** Equirectangular half floats (RGBA) as three.js lays them out: row 0 is the nadir. */
export interface SkyPicture extends SkyWish {
  data: Uint16Array<ArrayBuffer>;
}

export type SkyAnswer = { id: number; at: number; picture: SkyPicture } | { id: number; error: string };

/** The longest stretch of work after which the worker looks whether another sky is wanted (ms). */
const STRETCH = 20;

const float = new Float32Array(1);
const bits = new Uint32Array(float.buffer);

/** The nearest half float of a light (not below 0, at most 65504). */
export function halfOf(v: number): number {
  if (!(v > 0)) return 0;
  if (v >= 65504) return 0x7bff;
  if (v < 6.104e-5) return Math.round(v * 16777216);
  float[0] = v;
  const x = bits[0];
  return (x >> 13) - 0x1c000 + ((x >> 12) & 1);
}

/** A picture of the core (`skyEquirect`: row 0 is the zenith) for three.js. */
export function halfPixels(src: Float32Array, width: number, height: number): Uint16Array<ArrayBuffer> {
  const data = new Uint16Array(width * height * 4);
  const one = halfOf(1);
  for (let y = 0, o = 0; y < height; y++) {
    let i = (height - 1 - y) * width * 3;
    for (let x = 0; x < width; x++, i += 3, o += 4) {
      data[o] = halfOf(src[i]);
      data[o + 1] = halfOf(src[i + 1]);
      data[o + 2] = halfOf(src[i + 2]);
      data[o + 3] = one;
    }
  }
  return data;
}

/** The sky at once (final renders). */
export function skyPicture(world: WorldSettings, wish: SkyWish): SkyPicture {
  const steps = skyEquirectSteps(world, wish.width, wish.height, { sun: wish.sun });
  for (;;) {
    const s = steps.next();
    if (s.done) return { ...wish, data: halfPixels(s.value, wish.width, wish.height) };
  }
}

const pause = () => new Promise<void>((r) => setTimeout(r, 0));

/** The worker's side: answers every picture of the newest request. */
export function serveSky(post: (a: SkyAnswer, transfer: Transferable[]) => void): (r: SkyRequest) => void {
  let newest = 0;
  const draw = async (r: SkyRequest) => {
    for (const [at, wish] of r.pictures.entries()) {
      const steps = skyEquirectSteps(r.world, wish.width, wish.height, { sun: wish.sun });
      let since = performance.now();
      for (;;) {
        const s = steps.next();
        if (s.done) {
          const data = halfPixels(s.value, wish.width, wish.height);
          post({ id: r.id, at, picture: { ...wish, data } }, [data.buffer]);
          break;
        }
        if (performance.now() - since < STRETCH) continue;
        await pause();
        if (newest !== r.id) return;
        since = performance.now();
      }
      await pause();
      if (newest !== r.id) return;
    }
  };
  return (r) => {
    newest = r.id;
    draw(r).catch((e: unknown) => post({ id: r.id, error: e instanceof Error ? e.message : String(e) }, []));
  };
}
