import type { Mat4, Vec3 } from '../math/types';
import { compose4, eulerFromRotation, multiply4, rotationFromEuler } from '../math/mat4';
import { cross3, normalize3, scale3, transformDirection3, transformPoint3 } from '../math/vec3';
import type { FCurve, ObjectData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { FrameState } from '../eval/frame-state';
import { nearestEuler } from '../anim/nla';
import { OperatorError } from '../operators/context';
import { localBounds } from '../desk/physics/common';
import { writeValues } from './act/apply';

/*
 * Motion for props: ready movements with weight. Whatever is squashed keeps its volume and stays with
 * its foot on the ground, whatever hits something tells the frame, for its sound.
 */

export const MOTIONS = {
  bounce: {
    about: 'bounces on the spot like a ball, each time lower',
    amount: 1,
    unit: 'metres high',
    times: 4,
  },
  hop: {
    about: "hops along to 'to' (or on the spot), squashing before and after",
    amount: 0.4,
    unit: 'metres high',
    times: 3,
  },
  drop: {
    about: 'falls from above to where it stands and settles',
    amount: 2,
    unit: 'metres high',
    times: 3,
  },
  wobble: { about: 'rocks on its foot and comes to rest', amount: 14, unit: 'degrees', times: 4 },
  pendulum: { about: 'swings about its origin', amount: 25, unit: 'degrees', times: 3 },
  float: {
    about: 'rises and sinks softly, tilting a little; a loop',
    amount: 0.12,
    unit: 'metres up and down',
    times: 2,
  },
  spin: { about: 'turns about its axis', amount: 360, unit: 'degrees a turn', times: 1 },
  shake: { about: 'trembles and dies down', amount: 0.03, unit: 'metres', times: 12 },
  pop_in: {
    about: 'appears from nothing with a jolt past its size',
    amount: 0.18,
    unit: 'of its size past it',
    times: 1,
  },
  pop_out: { about: 'swells a little and is gone', amount: 0.15, unit: 'of its size past it', times: 1 },
  roll: {
    about: "rolls to 'to' or along the curve 'path'",
    amount: 1,
    unit: 'of the turning its size asks for',
    times: 1,
  },
  spring: {
    about: 'jolts like something on a spring: squashes, stretches, settles',
    amount: 0.3,
    unit: 'of its height',
    times: 4,
  },
} as const;
export type MotionPreset = keyof typeof MOTIONS;
export const MOTION_PRESETS = Object.keys(MOTIONS) as [MotionPreset, ...MotionPreset[]];

export interface MotionOptions {
  preset: MotionPreset;
  frame: number;
  length?: number;
  amount?: number;
  times?: number;
  /** 0 … 1: how much it squashes and stretches. */
  squash: number;
  /** Height of each bounce as a share of the one before; swings likewise. */
  decay?: number;
  axis?: Vec3;
  to?: Vec3;
  path?: string;
}

const G = 9.81;
const TURN = 2 * Math.PI;
const smooth = (u: number) => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

/** How a prop stands at a moment, relative to how it stands without the motion. */
interface Offset {
  /** Point of the object that stays where it is, instead of the one of the whole motion. */
  on?: Vec3;
  move: Vec3;
  /** Turn about `axis`, radians. */
  turn: number;
  /** Stretch along the object's own up; the width follows so that the volume stays. */
  tall: number;
  /** Size of all of it. */
  size: number;
}
const still = (): Offset => ({ move: [0, 0, 0], turn: 0, tall: 1, size: 1 });

/** Hops one after the other: heights in metres, `contact` seconds on the ground between them. */
export interface Hops {
  heights: number[];
  contact: number;
  /** Seconds of gathering before the first and settling after the last. */
  before: number;
  after: number;
  /** Seconds of each flight. */
  air: number[];
  total: number;
}

export function hopTimes(heights: number[], contact: number, before: number, after: number): Hops {
  const air = heights.map((h) => 2 * Math.sqrt((2 * h) / G));
  const total = before + after + air.reduce((a, b) => a + b, 0) + contact * (heights.length - 1);
  return { heights, contact, before, after, air, total };
}

/** Height, share of the way, and squash of hops at a second. */
export function hopsAt(h: Hops, t: number, squash: number): { z: number; way: number; tall: number } {
  const top = Math.max(...h.heights);
  const n = h.heights.length;
  const force = (i: number) => Math.sqrt(Math.max(0, h.heights[i] ?? 0) / top);
  const stretch = 0.32 * squash;
  const deep = 0.42 * squash;
  // on the ground: from stretched by the speed it lands with, down, and up again into the next flight
  const press = (u: number, a: number, b: number): number => {
    const side = Math.abs(Math.cos(Math.PI * u));
    const d = Math.max(a, b);
    return 1 + stretch * (u < 0.5 ? a : b) * side * side - deep * d * Math.sin(Math.PI * u);
  };
  if (t < h.before) {
    if (h.before <= 0) return { z: 0, way: 0, tall: 1 };
    const u = t / h.before;
    const down = u < 0.6 ? smooth(u / 0.6) : 1 - (u - 0.6) / 0.4;
    return {
      z: 0,
      way: 0,
      tall: 1 - deep * force(0) * down + (u > 0.6 ? stretch * force(0) * ((u - 0.6) / 0.4) ** 2 : 0),
    };
  }
  let s = t - h.before;
  for (let i = 0; i < n; i++) {
    if (s <= h.air[i]) {
      const u = s / h.air[i];
      const speed = Math.abs(1 - 2 * u);
      return {
        z: 4 * h.heights[i] * u * (1 - u),
        way: (i + u) / n,
        tall: 1 + stretch * force(i) * speed * speed,
      };
    }
    s -= h.air[i];
    if (i < n - 1) {
      if (s < h.contact)
        return { z: 0, way: (i + 1) / n, tall: press(s / h.contact, force(i), force(i + 1)) };
      s -= h.contact;
    }
  }
  // comes to rest in one soft swing and a half
  const u = h.after > 0 ? Math.min(1, s / h.after) : 1;
  const f = force(n - 1);
  const wave = Math.cos(3 * Math.PI * u + 0.25 * Math.PI) / Math.cos(0.25 * Math.PI);
  return {
    z: 0,
    way: 1,
    tall:
      1 +
      stretch * f * wave * (1 - u) ** 2 -
      (u > 0 && u < 0.4 ? 0.5 * deep * f * Math.sin((Math.PI * u) / 0.4) : 0),
  };
}

const jitter = (t: number, seed: number): number =>
  0.5 * Math.sin(TURN * t + seed) +
  0.3 * Math.sin(TURN * 1.73 * t + 2.1 * seed) +
  0.2 * Math.sin(TURN * 2.71 * t + 4.3 * seed);

export interface MotionResult {
  frames: [number, number];
  hits: { frame: number; what: string }[];
  keys: number;
  warnings: string[];
}

export function applyMotion(doc: SceneDoc, o: ObjectData, opts: MotionOptions): MotionResult {
  const fps = doc.getScene().fps;
  const what = MOTIONS[opts.preset];
  const amount = opts.amount ?? what.amount;
  const times = opts.times ?? what.times;
  const warnings: string[] = [];
  const hits: MotionResult['hits'] = [];
  const fs = new FrameState(doc, opts.frame);
  const now = fs.get<ObjectData>('object', o.id) ?? o;
  const box = localBounds(doc, o);
  const size = box
    ? ([0, 1, 2].map((i) => (box.max[i] - box.min[i]) * Math.abs(now.scale[i])) as Vec3)
    : ([1, 1, 1] as Vec3);
  const foot: Vec3 = box ? [0, 0, box.min[2]] : [0, 0, 0];
  const middle: Vec3 = box
    ? ([0, 1, 2].map((i) => (box.max[i] + box.min[i]) / 2) as unknown as Vec3)
    : [0, 0, 0];
  let seconds = opts.length ? opts.length / fps : 0;
  let at: (t: number) => Offset;
  let axis: Vec3 = opts.axis ?? [0, 0, 1];
  let pivot: Vec3 = foot;
  let goes: Vec3 = [0, 0, 0];
  if (opts.to)
    goes = [opts.to[0] - now.location[0], opts.to[1] - now.location[1], opts.to[2] - now.location[2]];
  const far = Math.hypot(...goes);
  if ((opts.to || opts.path) && opts.preset !== 'hop' && opts.preset !== 'roll')
    throw new OperatorError(
      `'${opts.preset}' stays where it is: 'to' and 'path' are for hop and roll`,
      'INVALID_PARAMS',
    );

  const hopping = (h: Hops, z: (z: number, t: number) => number, way: boolean): ((t: number) => Offset) => {
    // a length asked for stretches the time, a natural one follows gravity
    const k = seconds ? h.total / seconds : 1;
    seconds ||= h.total;
    let t = h.before;
    h.air.forEach((a) => {
      t += a;
      hits.push({ frame: Math.round(opts.frame + (t / k) * fps), what: 'hit' });
      t += h.contact;
    });
    return (s) => {
      const p = hopsAt(h, s * k, opts.squash);
      const u = way ? p.way : 0;
      return { ...still(), move: [goes[0] * u, goes[1] * u, goes[2] * u + z(p.z, s * k)], tall: p.tall };
    };
  };

  switch (opts.preset) {
    case 'bounce': {
      const decay = opts.decay ?? 0.55;
      const heights = Array.from({ length: times }, (_v, i) => amount * decay ** i);
      at = hopping(hopTimes(heights, 0.09, 0.3, 0.3), (z) => z, false);
      break;
    }
    case 'hop':
      at = hopping(
        hopTimes(
          Array.from({ length: times }, () => amount),
          0.2,
          0.35,
          0.4,
        ),
        (z) => z,
        true,
      );
      break;
    case 'drop': {
      // half a hop from the top, then lower ones
      const decay = opts.decay ?? 0.18;
      const h = hopTimes(
        Array.from({ length: times }, (_v, i) => amount * decay ** i),
        0.08,
        0,
        0.35,
      );
      const skip = h.air[0] / 2;
      const k = seconds ? (h.total - skip) / seconds : 1;
      seconds ||= h.total - skip;
      let t = -skip;
      h.air.forEach((a) => {
        t += a;
        hits.push({ frame: Math.round(opts.frame + (t / k) * fps), what: 'hit' });
        t += h.contact;
      });
      at = (s) => {
        const p = hopsAt(h, skip + s * k, opts.squash);
        return { ...still(), move: [0, 0, p.z], tall: p.tall };
      };
      break;
    }
    case 'wobble': {
      seconds ||= times * 0.42;
      axis = opts.axis ?? [0.94, 0.34, 0];
      const decay = opts.decay ?? 0.5;
      const a = (amount * Math.PI) / 180;
      // rocks over the edge of its foot on the side it leans to
      const lean = cross3(normalize3(axis), [0, 0, 1]);
      const edges = [rim(doc, o, now, lean) ?? foot, rim(doc, o, now, scale3(lean, -1)) ?? foot];
      at = (s) => {
        const p = (s / seconds) * times;
        const turn = a * Math.sin(TURN * p) * decay ** p * (1 - smooth(s / seconds) * 0.999);
        return { ...still(), turn, on: edges[turn >= 0 ? 0 : 1] };
      };
      break;
    }
    case 'pendulum': {
      const long = box
        ? Math.max(0.05, Math.max(Math.abs(box.min[2]), Math.abs(box.max[2])) * Math.abs(now.scale[2]))
        : 1;
      if (!box) warnings.push(`'${o.name}' has no mesh of its own: it swings as if it were 1 m long`);
      seconds ||= times * TURN * Math.sqrt((0.67 * long) / G);
      axis = opts.axis ?? [0, 1, 0];
      pivot = [0, 0, 0];
      const decay = opts.decay ?? 1;
      const a = (amount * Math.PI) / 180;
      at = (s) => {
        const p = (s / seconds) * times;
        return { ...still(), turn: a * Math.sin(TURN * p) * decay ** p };
      };
      break;
    }
    case 'float': {
      seconds ||= times * 3.2;
      axis = opts.axis ?? [0.8, 0.6, 0];
      pivot = middle;
      const tilt = Math.min(0.12, 0.35 * (amount / Math.max(0.2, Math.max(...size))));
      at = (s) => {
        const p = (s / seconds) * times;
        return {
          ...still(),
          move: [0, 0, amount * Math.sin(TURN * p)],
          turn: tilt * Math.sin(TURN * p - 1.1) + tilt * Math.sin(1.1),
        };
      };
      break;
    }
    case 'spin': {
      seconds ||= times * 2;
      pivot = opts.axis && (opts.axis[0] || opts.axis[1]) ? middle : foot;
      const a = (amount * times * Math.PI) / 180;
      at = (s) => ({ ...still(), turn: (a * s) / seconds });
      break;
    }
    case 'shake': {
      seconds ||= 0.9;
      const decay = opts.decay ?? 0.1;
      at = (s) => {
        const u = s / seconds;
        const e = amount * decay ** u * Math.min(1, s * 14) * (1 - smooth((u - 0.8) / 0.2));
        const p = u * times;
        return {
          ...still(),
          move: [e * jitter(p, 1.3), e * jitter(p, 2.9), 0.6 * e * jitter(p, 5.1)],
          turn: (e / Math.max(0.1, size[2])) * jitter(p, 7.7),
        };
      };
      axis = opts.axis ?? [0.6, 0.8, 0];
      break;
    }
    case 'pop_in':
      seconds ||= 0.5;
      at = (s) => {
        const u = s / seconds;
        const grow =
          u < 0.42
            ? smooth(u / 0.42) * (1 + amount)
            : 1 + amount * Math.cos(((u - 0.42) / 0.58) * 2.5 * Math.PI) * (1 - (u - 0.42) / 0.58) ** 2;
        const tall = 1 + opts.squash * 0.35 * Math.sin(Math.min(1, u / 0.6) * TURN) * (1 - u);
        return { ...still(), size: Math.max(1e-4, grow), tall };
      };
      break;
    case 'pop_out':
      seconds ||= 0.4;
      at = (s) => {
        const u = s / seconds;
        const big = u < 0.45 ? 1 + amount * smooth(u / 0.45) : (1 + amount) * (1 - smooth((u - 0.45) / 0.55));
        return {
          ...still(),
          size: Math.max(1e-4, big),
          tall: 1 - opts.squash * 0.3 * Math.sin(Math.min(1, u / 0.5) * Math.PI),
        };
      };
      warnings.push(
        `'${o.name}' has no size after frame ${opts.frame + Math.round(seconds * fps)}: 'pop_in' brings it back`,
      );
      break;
    case 'spring': {
      seconds ||= times * 0.28;
      const decay = opts.decay ?? 0.45;
      at = (s) => {
        const p = (s / seconds) * times;
        const w = Math.sin(TURN * p) * decay ** p * (1 - smooth((s / seconds - 0.7) / 0.3));
        return { ...still(), tall: Math.max(0.2, 1 - amount * w) };
      };
      break;
    }
    case 'roll':
      if (!opts.to && !opts.path)
        throw new OperatorError("'roll' needs 'to' (a point) or 'path' (a curve)", 'INVALID_PARAMS');
      seconds ||= Math.max(0.5, (opts.path ? 3 : far) / 1.6);
      at = still;
      break;
  }

  const n = Math.max(2, Math.round(seconds * fps));
  if (n > 14_400)
    throw new OperatorError(`${n} frames are more than one call fills (14400)`, 'INVALID_PARAMS');
  const loc: Vec3[] = [];
  const rot: Vec3[] = [];
  const scl: Vec3[] = [];
  const R0 = rotationFromEuler(now.rotation_euler);
  const up = normalize3(axis);
  if (opts.preset === 'roll') {
    const r = Math.max(1e-4, size[2] / 2);
    const curve = opts.path ? doc.resolveObject(opts.path) : null;
    if (opts.path && curve?.type !== 'CURVE')
      throw new OperatorError(
        `'${opts.path}' is not a curve: draw the way as a curve or give 'to'`,
        'NOT_FOUND',
      );
    const p = curve ? fs.curvePath(curve.id) : null;
    if (curve && !p)
      throw new OperatorError(`Curve '${curve.name}' has no length to roll along`, 'INVALID_PARAMS');
    if (o.parent) warnings.push(`'${o.name}' has a parent: the way counts in the parent's space`);
    const start = p ? transformPoint3(p.matrix, p.path.sample(0).position) : ([0, 0, 0] as Vec3);
    const place = (u: number): Vec3 => {
      if (!p)
        return [now.location[0] + goes[0] * u, now.location[1] + goes[1] * u, now.location[2] + goes[2] * u];
      const q = transformPoint3(p.matrix, p.path.sample(p.path.cyclic && u >= 1 ? 0 : u).position);
      // over the curve by as much as it stood over its start
      return [
        q[0],
        q[1],
        q[2] + (Math.abs(now.location[2] - start[2]) < 3 * r ? now.location[2] - start[2] : r),
      ];
    };
    let turned: Mat4 = R0;
    let last = place(0);
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      // sets off, rolls, and runs out slowly
      const way = u < 0.15 ? (u * u) / 0.3 : u < 0.6 ? u - 0.075 : 0.525 + (0.16 - (1 - u) ** 2) / 0.8;
      const q = place(Math.min(1, way / 0.725));
      const d: Vec3 = [q[0] - last[0], q[1] - last[1], q[2] - last[2]];
      const step = Math.hypot(d[0], d[1], d[2]);
      if (step > 1e-9) {
        const side = normalize3(cross3([0, 0, 1], d));
        turned = multiply4(aboutAxis(side, (step / r) * amount), turned);
      }
      last = q;
      loc.push(q);
      rot.push(
        nearestEuler(eulerFromRotation(turned), rot.length ? rot[rot.length - 1] : now.rotation_euler),
      );
      scl.push([...now.scale] as Vec3);
    }
  } else
    for (let i = 0; i <= n; i++) {
      const f = at(i / fps < seconds ? i / fps : seconds);
      const wide = f.size / Math.sqrt(f.tall);
      const s: Vec3 = [now.scale[0] * wide, now.scale[1] * wide, now.scale[2] * f.size * f.tall];
      const R = multiply4(aboutAxis(up, f.turn), R0);
      // the pivot stays where it is
      const pin = f.on ?? pivot;
      const a = transformDirection3(R0, [
        pin[0] * now.scale[0],
        pin[1] * now.scale[1],
        pin[2] * now.scale[2],
      ]);
      const b = transformDirection3(R, [pin[0] * s[0], pin[1] * s[1], pin[2] * s[2]]);
      loc.push([0, 1, 2].map((k) => now.location[k] + f.move[k] + a[k] - b[k]) as unknown as Vec3);
      rot.push(
        f.turn
          ? nearestEuler(eulerFromRotation(R), rot.length ? rot[rot.length - 1] : now.rotation_euler)
          : rot.length
            ? nearestEuler([...now.rotation_euler] as Vec3, rot[rot.length - 1])
            : ([...now.rotation_euler] as Vec3),
      );
      scl.push(s);
    }
  let keys = 0;
  const grain = 0.0008 * Math.max(0.05, Math.max(...size));
  const put = (path: FCurve['path'], v: Vec3[], tolerance: number) => {
    for (let k = 0; k < 3; k++) {
      const one = v.map((x) => x[k]);
      const moves = one.some((x) => Math.abs(x - one[0]) > 1e-7);
      const keyed = doc.listFCurves(o.id).some((c) => c.path === path && c.index === k && c.keyframes.length);
      if (moves || keyed)
        keys += writeValues(doc, { target_id: o.id, path, index: k }, opts.frame, one, tolerance);
    }
  };
  put('location', loc, grain);
  put('rotation_euler', rot, 0.0015);
  put('scale', scl, 0.0008);
  return {
    frames: [opts.frame, opts.frame + n],
    hits: hits.filter((h) => h.frame <= opts.frame + n),
    keys,
    warnings,
  };
}

/** Outermost point, in the object's own space, of what a mesh stands on, in a direction. */
function rim(doc: SceneDoc, o: ObjectData, now: ObjectData, dir: Readonly<Vec3>): Vec3 | null {
  const P = o.type === 'MESH' && o.data ? doc.getMesh(o.data)?.positions : null;
  if (!P?.length) return null;
  const m = compose4([0, 0, 0], now.rotation_euler, now.scale);
  const points: [Vec3, Vec3][] = [];
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i + 2 < P.length; i += 3) {
    const own: Vec3 = [P[i], P[i + 1], P[i + 2]];
    const w = transformPoint3(m, own);
    lo = Math.min(lo, w[2]);
    hi = Math.max(hi, w[2]);
    points.push([own, w]);
  }
  let best: Vec3 | null = null;
  let far = -Infinity;
  for (const [own, w] of points) {
    const d = w[0] * dir[0] + w[1] * dir[1];
    if (w[2] - lo < 0.01 * (hi - lo) + 1e-6 && d > far) [best, far] = [own, d];
  }
  return best;
}

function aboutAxis(u: Readonly<Vec3>, a: number): Mat4 {
  const [c, s] = [Math.cos(a), Math.sin(a)];
  const k = 1 - c;
  const [x, y, z] = u;
  return [
    c + x * x * k,
    y * x * k + z * s,
    z * x * k - y * s,
    0,
    x * y * k - z * s,
    c + y * y * k,
    z * y * k + x * s,
    0,
    x * z * k + y * s,
    y * z * k - x * s,
    c + z * z * k,
    0,
    0,
    0,
    0,
    1,
  ] as unknown as Mat4;
}
