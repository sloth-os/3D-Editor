import type { Vec3 } from '../math/types';
import { projectPoint, type CameraView, type DeskSubject } from './layout';

/*
 * How large a head is in a picture. The desk measures a person by points: the eyes, which are at the front of the
 * face, and the crown. A head with its hair reaches much farther back from the eyes than before them, so who looks
 * out of a picture at its edge can have the eyes inside of it and half the head outside.
 */

/** Half of how broad a head is with its hair, and how far its middle is behind its eyes, in ways from eyes to crown. */
const HALF = 0.85;
const BEHIND = 0.65;

/** How far over the top of a head a film keeps in its picture: hair, a cap, and a little air (m). */
export const HAIR_M = 0.05;

type Head = Pick<DeskSubject, 'eyes' | 'head' | 'facing' | 'face'>;

const crownOver = (s: Pick<DeskSubject, 'eyes' | 'head'>): number =>
  Math.hypot(s.head[0] - s.eyes[0], s.head[1] - s.eyes[1], s.head[2] - s.eyes[2]);

/** Half of how broad and deep somebody's head is (m). */
export const headHalf = (s: Pick<DeskSubject, 'eyes' | 'head'>): number => HALF * crownOver(s);

/** The middle of somebody's head, at the height of the eyes. */
export function headMiddle(s: Head): Vec3 {
  const [x, y] = s.face ?? s.facing;
  const behind = BEHIND * crownOver(s);
  return [s.eyes[0] - x * behind, s.eyes[1] - y * behind, s.eyes[2]];
}

/** From where to where a head stands across a picture (−1 … 1), and how high its eyes are; null: behind the lens. */
export function headAcross(v: CameraView, s: Head): { from: number; to: number; y: number } | null {
  const at = projectPoint(v, headMiddle(s));
  if (!Number.isFinite(at.x)) return null;
  const half = headHalf(s) / (at.depth * v.tanH);
  return { from: at.x - half, to: at.x + half, y: at.y };
}
