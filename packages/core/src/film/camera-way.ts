import { createFCurve } from '../anim/fcurve';
import { withNoise } from '../desk/moves';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { CameraData, FCurve, Keyframe, ObjectData } from '../doc/types';
import type { Vec3 } from '../math/types';

/*
 * The way of a camera frame by frame, and the keys that show it: what an operator follows of somebody who moves, how
 * values go from mark to mark without a jerk, and cubic pieces from key to key, as few as show the same picture.
 */

// ------------------------------------------------------------------------ following

/** Where something goes over some frames, as an operator follows it. */
export class Followed {
  constructor(
    private readonly from: number,
    private readonly step: number,
    private readonly points: readonly Vec3[],
  ) {}

  at(frame: number): Vec3 {
    const { points } = this;
    const x = Math.min(points.length - 1, Math.max(0, (frame - this.from) / this.step));
    const i = Math.min(points.length - 2, Math.floor(x));
    if (i < 0) return [...points[0]];
    return [0, 1, 2].map((c) => points[i][c] + (points[i + 1][c] - points[i][c]) * (x - i)) as Vec3;
  }
}

/**
 * Reads where something is from a frame to another and evens it out. `stirs`: metres it may stir before anybody
 * follows; `sigma`: over how many frames the way is evened (a Gaussian's width). Null when it is nowhere.
 */
export function followed(
  read: (frame: number) => Readonly<Vec3> | null,
  from: number,
  to: number,
  o: { stirs: number; sigma: number },
): Followed | null {
  const span = Math.max(1, to - from);
  // long shots are read at every other frame, or fewer: nobody changes their way twice in between
  const step = span > 1200 ? Math.ceil(span / 600) : span > 160 ? 2 : 1;
  const count = Math.ceil(span / step) + 1;
  const raw = Array.from({ length: count }, (_, i) => read(Math.min(to, from + i * step)));
  const known = raw.flatMap((p, i) => (p ? [i] : []));
  if (!known.length) return null;
  // away for a while (not come in yet, hidden): where they are next
  const all = raw.map(
    (p, i) => p ?? raw[known.reduce((a, b) => (Math.abs(b - i) < Math.abs(a - i) ? b : a))]!,
  );
  let held: Vec3 = [...all[0]];
  const even = all.map((p) => {
    const d = [0, 1, 2].map((c) => p[c] - held[c]);
    const far = Math.hypot(...d);
    if (far > o.stirs) held = held.map((v, c) => v + d[c] * (1 - o.stirs / far)) as Vec3;
    return held;
  });
  return new Followed(from, step, smoothed(even, o.sigma / step));
}

/** Points evened out by a Gaussian; the ends stay where they are, and go on as they came. */
function smoothed(points: readonly Vec3[], sigma: number): Vec3[] {
  const reach = Math.min(Math.ceil(3 * sigma), points.length - 1);
  if (reach < 1) return points.map((p) => [...p]);
  const last = points.length - 1;
  const weights = Array.from({ length: reach + 1 }, (_, i) => Math.exp(-(i * i) / (2 * sigma * sigma)));
  const total = weights.reduce((a, b) => a + b, 0) * 2 - 1;
  /** The point at an index, mirrored through the end it lies beyond. */
  const at = (i: number, c: number): number =>
    i < 0
      ? 2 * points[0][c] - points[-i][c]
      : i > last
        ? 2 * points[last][c] - points[2 * last - i][c]
        : points[i][c];
  return points.map(
    (_p, i) =>
      [0, 1, 2].map((c) => {
        let sum = at(i, c);
        for (let k = 1; k <= reach; k++) sum += weights[k] * (at(i - k, c) + at(i + k, c));
        return sum / total;
      }) as Vec3,
  );
}

// ------------------------------------------------------------------------ from mark to mark

/** A value `t` frames on its way from `a` to `b` in `n` frames, which leaves at `from` a frame and comes at `to`. */
export function eased(a: number, b: number, from: number, to: number, n: number, t: number): number {
  const u = Math.min(1, Math.max(0, t / n));
  const [u2, u3] = [u * u, u * u * u];
  return (
    (2 * u3 - 3 * u2 + 1) * a + (u3 - 2 * u2 + u) * n * from + (3 * u2 - 2 * u3) * b + (u3 - u2) * n * to
  );
}

/** A value at four marks in a row (the outer ones null: the way rests at the inner one), and the frames between them. */
export interface Between {
  values: readonly [number | null, number, number, number | null];
  frames: readonly [number, number, number];
}

/**
 * A value on the way from the second of four marks to the third, `t` frames after it left: it sets off and comes to
 * rest gently, or goes through a mark without stopping. It never goes past a mark it stays at or comes back from.
 */
export function between({ values, frames }: Between, t: number): number {
  const [a, b, c, d] = values;
  const [before, own, after] = frames;
  const way = (c - b) / own;
  const slope = (w0: number, h0: number, w1: number, h1: number): number => {
    if (w0 * w1 <= 0) return 0;
    const [k0, k1] = [2 * h1 + h0, h1 + 2 * h0];
    return (k0 + k1) / (k0 / w0 + k1 / w1);
  };
  const m0 = a === null ? 0 : slope((b - a) / before, before, way, own);
  const m1 = d === null ? 0 : slope(way, own, (d - c) / after, after);
  return eased(b, c, m0, m1, own, t);
}

/**
 * How fast something with weight goes through a place it does not stop at, which it comes to at `w0` (over `h0`
 * frames) and leaves at `w1` (over `h1`): straight on without slowing down, round a corner slower, and back the way
 * it came by way of a halt.
 */
export function passing(w0: Readonly<Vec3>, h0: number, w1: Readonly<Vec3>, h1: number): Vec3 {
  const [n0, n1] = [Math.hypot(...w0), Math.hypot(...w1)];
  if (n0 < 1e-9 || n1 < 1e-9) return [0, 0, 0];
  const along = (w0[0] * w1[0] + w0[1] * w1[1] + w0[2] * w1[2]) / (n0 * n1);
  const mean = [0, 1, 2].map((i) => ((w0[i] * h1 + w1[i] * h0) / (h0 + h1)) * (0.5 + 0.5 * along));
  // no faster than what it does not overshoot by much
  const most = (3 * Math.min(n0, n1)) / Math.max(1e-9, Math.hypot(...mean));
  return mean.map((v) => v * Math.min(1, most)) as Vec3;
}

// ------------------------------------------------------------------------ keys

/** No two keys are nearer than this (frames). */
const LEAST = 2;

/** One channel of a camera's way: what it holds all the time, or its keys. */
export type WayChannel = number | Keyframe[];

const round = (v: number, n: number): number => Math.round(v * 10 ** n) / 10 ** n || 0;

/**
 * The keys of some channels that belong together (a place, a rotation), from their values at every frame. `rows[i][c]`:
 * channel `c` at frame `from + i`. `knots`: indices where the way sets off or comes to rest. `off`: how wrong a
 * picture is at a frame by these differences (1: as much as may be).
 */
export function wayKeys(
  rows: readonly (readonly number[])[],
  from: number,
  knots: readonly number[],
  off: (i: number, d: readonly number[]) => number,
): WayChannel[] {
  const last = rows.length - 1;
  const channels = rows[0].map((_, c) => c);
  const fixed = new Set([0, last, ...knots.map((k) => Math.round(k)).filter((k) => k > 0 && k < last)]);
  /** How fast a channel goes at a frame, towards the end of the piece it is looked at from. */
  const slope = (i: number, c: number, side: 1 | -1, end: number): number => {
    const v = (k: number): number => rows[k][c];
    if (!fixed.has(i)) return (v(i + 1) - v(i - 1)) / 2;
    if (Math.abs(end - i) < 2) return side * (v(i + side) - v(i));
    return (side * (4 * v(i + side) - 3 * v(i) - v(i + 2 * side))) / 2;
  };
  const piece = (a: number, b: number): void => {
    if (b - a < 2 * LEAST) return;
    const n = b - a;
    const ends = channels.map((c) => [slope(a, c, 1, b), slope(b, c, -1, a)]);
    let [worst, where] = [1, -1];
    for (let i = a + 1; i < b; i++) {
      const u = (i - a) / n;
      const [u2, u3] = [u * u, u * u * u];
      const d = channels.map(
        (c) =>
          (2 * u3 - 3 * u2 + 1) * rows[a][c] +
          (u3 - 2 * u2 + u) * n * ends[c][0] +
          (3 * u2 - 2 * u3) * rows[b][c] +
          (u3 - u2) * n * ends[c][1] -
          rows[i][c],
      );
      const e = off(i, d);
      if (e > worst) [worst, where] = [e, i];
    }
    if (where < 0) return;
    const at = Math.min(b - LEAST, Math.max(a + LEAST, where));
    extra.push(at);
    piece(a, at);
    piece(at, b);
  };
  const extra: number[] = [];
  const first = [...fixed].sort((a, b) => a - b);
  for (let i = 0; i + 1 < first.length; i++) piece(first[i], first[i + 1]);
  const all = [...new Set([...first, ...extra])].sort((a, b) => a - b);
  return channels.map((c) => {
    const values = rows.map((r) => r[c]);
    const [low, high] = [Math.min(...values), Math.max(...values)];
    if (high - low < 1e-6) return round(values[0], 6);
    return all.map((i, k): Keyframe => {
      const handle = (to: number | undefined, side: 1 | -1): [number, number] | null =>
        to === undefined ? null : [round((to - i) / 3, 4), round((slope(i, c, side, to) * (to - i)) / 3, 6)];
      const [left, right] = [handle(all[k - 1], -1), handle(all[k + 1], 1)];
      const type = fixed.has(i) && left && right ? 'FREE' : 'ALIGNED';
      return {
        frame: from + i,
        value: round(values[i], 6),
        interpolation: 'BEZIER',
        ...(left && { handle_left_type: type, handle_left: left }),
        ...(right && { handle_right_type: type, handle_right: right }),
      };
    });
  });
}

/** The channels of a camera's way. */
export interface CameraWay {
  location: WayChannel[];
  rotation_euler: WayChannel[];
  lens: WayChannel;
  /** Null: what is sharp is left as it is. */
  focus: WayChannel | null;
}

/** Writes a way as a camera's own keys, instead of all it has. The answer: how many keys. */
export function writeCameraWay(
  doc: SceneDoc,
  cameraId: string,
  way: CameraWay,
  handheld: { seed: string; fps: number; amount: number; from: number; to: number } | null,
): number {
  const cam = doc.getObject(cameraId)!;
  let count = 0;
  const put = (
    type: 'object' | 'camera',
    id: string,
    path: string,
    index: number,
    channel: WayChannel,
  ): number => {
    const c = { target_type: type, target_id: id, path, index };
    doc.removeFCurve(fcurveKey(c));
    const first = typeof channel === 'number' ? channel : channel[0].value;
    const breathes = handheld && type === 'object';
    if (typeof channel === 'number' && !breathes) return first;
    const keyframes: Keyframe[] =
      typeof channel === 'number'
        ? [{ frame: handheld!.from, value: channel, interpolation: 'BEZIER' }]
        : channel;
    let curve: FCurve = { ...createFCurve(c), keyframes };
    if (breathes)
      curve = withNoise(curve, { type: 'object', id, path, index }, handheld.from, handheld.to, handheld);
    doc.setFCurve(curve);
    count += keyframes.length;
    return first;
  };
  const patch: Partial<ObjectData> = {
    location: way.location.map((v, i) => put('object', cam.id, 'location', i, v)) as Vec3,
    rotation_euler: way.rotation_euler.map((v, i) => put('object', cam.id, 'rotation_euler', i, v)) as Vec3,
  };
  doc.updateObject(cam.id, patch);
  const data: Partial<CameraData> = { lens: put('camera', cam.data!, 'lens', 0, way.lens) };
  if (way.focus !== null) {
    data.dof_focus_distance = put('camera', cam.data!, 'dof_focus_distance', 0, way.focus);
    data.dof_use = true;
    data.dof_focus_object = null;
  }
  doc.updateCamera(cam.data!, data);
  return count;
}
