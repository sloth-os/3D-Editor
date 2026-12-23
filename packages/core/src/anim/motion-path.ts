import type { SceneDoc } from '../doc/scene-doc';
import { FrameState, type FramePreview } from '../eval/frame-state';
import { transformPoint3 } from '../math/vec3';
import type { Vec3 } from '../math/types';

/*
 * The path of a point over time: an object's origin, or the head or tail of one of its bones. Every
 * point is that of the evaluated scene at its frame; rigid bodies are taken as they are keyed.
 */

export interface PathPoint {
  object: string;
  bone?: string;
  /** Which end of the bone. */
  end?: 'head' | 'tail';
}

/** Where the point is at a frame in world space; null when the object or the bone is not there. */
export function pathPointAt(
  doc: SceneDoc,
  p: PathPoint,
  frame: number,
  preview?: FramePreview | null,
): Vec3 | null {
  const fs = new FrameState(doc, frame, null, preview ? { channels: preview.channels, preview } : undefined);
  if (p.bone) {
    const b = fs.boneMatrix(p.object, p.bone);
    return b ? transformPoint3(b.matrix, [0, p.end === 'head' ? 0 : b.length, 0]) : null;
  }
  const m = fs.world(p.object);
  return m ? [m[12], m[13], m[14]] : null;
}

/** The points at `from`, `from + step`, … up to `to`, as x, y, z after each other; NaN where there is none. */
export function sampleMotionPath(
  doc: SceneDoc,
  p: PathPoint,
  from: number,
  to: number,
  step = 1,
  preview?: FramePreview | null,
): Float64Array {
  const n = Math.max(0, Math.floor((to - from) / step + 1e-6) + 1);
  const out = new Float64Array(n * 3).fill(NaN);
  for (let i = 0; i < n; i++) {
    const at = pathPointAt(doc, p, from + i * step, preview);
    if (at) out.set(at, i * 3);
  }
  return out;
}
