import type { Vec3 } from '../math/types';
import type { EvaluatedScene } from '../eval/evaluate';
import type { SpriteBatch } from './types';
import { isCrowdCopy } from './crowd/data';

/*
 * Where in the world the effects of an object are seen: for reports, and for a camera that is to show
 * one. An object that carries an effect has no geometry of its own; its size is that of its particles.
 */

export interface EffectBox {
  min: Vec3;
  max: Vec3;
}

type Seen = Pick<EvaluatedScene, 'sprites' | 'instances'>;

/** The least share of the particles left out at each end of an axis: a stray spark is not the fire. */
const STRAY = 0.08;

/** Everything the emitters of `id` show; null when they show nothing, or all around the viewer. */
export function effectBounds(scene: Seen, id: string): EffectBox | null {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const add = (at: ArrayLike<number>, i: number, r: number) => {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], at[i + a] - r);
      max[a] = Math.max(max[a], at[i + a] + r);
    }
  };
  for (const b of scene.sprites)
    if (b.ownerId === id && !b.around) for (let i = 0; i < b.count; i++) add(b.positions, i * 3, b.sizes[i]);
  for (const i of scene.instances) {
    if (i.ownerId !== id) continue;
    if (i.particle) add(i.matrix, 12, 0);
    else if (isCrowdCopy(i)) {
      // from the feet to the crown
      add(i.matrix, 12, 0);
      max[2] = Math.max(max[2], i.matrix[14] + 1.75 * i.matrix[10]);
    }
  }
  return min[0] <= max[0] ? { min, max } : null;
}

/**
 * What an eye takes for the effect of `id` over the evaluated frames: its flames, not the smoke high above
 * them, and without the few particles that fly off. Null like {@link effectBounds}.
 */
export function effectBody(frames: readonly Seen[], id: string): EffectBox | null {
  const own = frames.map((f) => f.sprites.filter((b) => b.ownerId === id && !b.around && b.count > 0));
  const glows = own.map((list) => list.filter((b) => b.emission > 0 && b.shape === 'FLAME'));
  const batches: SpriteBatch[] = (glows.some((l) => l.length) ? glows : own).flat();
  const count = batches.reduce((n, b) => n + b.count, 0);
  if (!count) {
    const boxes = frames.flatMap((f) => effectBounds(f, id) ?? []);
    return boxes.length ? joined(boxes) : null;
  }
  const box: EffectBox = { min: [0, 0, 0], max: [0, 0, 0] };
  const low = new Float64Array(count);
  const high = new Float64Array(count);
  const drop = Math.floor(count * STRAY);
  for (let a = 0; a < 3; a++) {
    let n = 0;
    for (const b of batches)
      for (let i = 0; i < b.count; i++, n++) {
        // half of a soft sprite is hardly seen
        low[n] = b.positions[i * 3 + a] - b.sizes[i] * 0.6;
        high[n] = b.positions[i * 3 + a] + b.sizes[i] * 0.6;
      }
    box.min[a] = low.sort()[drop];
    box.max[a] = high.sort()[count - 1 - drop];
  }
  return box;
}

const joined = (boxes: readonly EffectBox[]): EffectBox => ({
  min: [0, 1, 2].map((a) => Math.min(...boxes.map((b) => b.min[a]))) as Vec3,
  max: [0, 1, 2].map((a) => Math.max(...boxes.map((b) => b.max[a]))) as Vec3,
});
