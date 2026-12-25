import { projectPoint, type CameraView } from '../../desk/layout';
import type { Vec3 } from '../../math/types';
import type { Heard } from './cue';

/*
 * How something is heard from where the camera is. A film's sound is nearer than the picture: what happens
 * far away is quieter and duller, but never as faint as it would be there, and what stands at the edge of
 * the picture moves only part of the way to that side.
 */

/** As far away as this it has the level of its kind (m). */
const NEAR_M = 3;
/** dB for every doubling of the distance beyond, and the most that is taken away. */
const PER_DOUBLING = 3.6;
const MOST_DB = 20;
/** How far to a side what stands at the edge of the picture is heard. */
const EDGE_PAN = 0.5;
/** Air takes the high tones: beyond this distance (m) from 16 kHz down. */
const CLEAR_M = 12;

export function distanceDb(m: number): number {
  return -Math.min(MOST_DB, PER_DOUBLING * Math.log2(Math.max(1, m / NEAR_M)));
}

/** Hertz above which something so far away is softened; 0: nothing is. */
export function distanceLowpass(m: number): number {
  if (m <= CLEAR_M) return 0;
  return Math.round(Math.max(700, 16000 * (CLEAR_M / m) ** 0.75) / 50) * 50;
}

export function panOf(view: CameraView, p: Readonly<Vec3>): number {
  const q = projectPoint(view, p);
  if (Number.isFinite(q.x)) return Math.max(-1, Math.min(1, q.x)) * EDGE_PAN;
  // beside or behind the camera: on the side it is on
  const d = [0, 1, 2].map((i) => p[i] - view.position[i]);
  const side = d[0] * view.right[0] + d[1] * view.right[1] + d[2] * view.right[2];
  return (side / Math.max(0.5, Math.hypot(...d))) * EDGE_PAN;
}

/** A place at a film frame of a cue, with the camera there. */
export interface HeardPlace {
  frame: number;
  at: Readonly<Vec3>;
  view: CameraView | null;
}

const round = (v: number, d: number): number => Math.round(v * 10 ** d) / 10 ** d;

/** Leaves out points of a curve that lie on the way between their neighbours. */
export function thin(points: readonly [number, number][], near: number): [number, number][] {
  if (points.length < 3) return points.slice();
  const [a, b] = [points[0], points[points.length - 1]];
  let far = 0;
  let at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [t, v] = points[i];
    const line = a[1] + ((b[1] - a[1]) * (t - a[0])) / Math.max(1e-6, b[0] - a[0]);
    if (Math.abs(v - line) > far) [far, at] = [Math.abs(v - line), i];
  }
  if (far <= near) return [a, b];
  return [...thin(points.slice(0, at + 1), near), ...thin(points.slice(at), near).slice(1)];
}

/** How something that is at these places is heard. */
export function hear(places: readonly HeardPlace[]): Heard {
  const seen = places.filter((p) => p.view);
  if (!seen.length) return { envelope: [], pan: 0 };
  const far = seen.map((p) => Math.hypot(...[0, 1, 2].map((i) => p.at[i] - p.view!.position[i])));
  const level = thin(
    seen.map((p, i): [number, number] => [round(p.frame, 2), round(distanceDb(far[i]), 1)]),
    1,
  );
  const pans = thin(
    seen.map((p): [number, number] => [round(p.frame, 2), round(panOf(p.view!, p.at), 2)]),
    0.05,
  );
  const moves = pans.some((p) => Math.abs(p[1] - pans[0][1]) > 0.08);
  const middle = far.reduce((a, b) => a + b, 0) / far.length;
  const lowpass = distanceLowpass(middle);
  const still = level.every((p) => Math.abs(p[1] - level[0][1]) <= 1);
  return {
    envelope: still ? [[0, level[0][1]]] : level,
    pan: moves ? 0 : pans[0][1],
    ...(moves ? { pan_curve: pans } : {}),
    ...(lowpass ? { lowpass } : {}),
  };
}
