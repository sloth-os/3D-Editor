import type { Quat, Vec3 } from '../../math/types';
import { eulerFromQuat, multiplyQuat, slerpQuat } from '../../math/quat';
import { quatFromRotationMatrix } from '../../armature/bone-math';
import { FbxArray, childOf, childrenOf, numberOf, numbersOf, textOf, type FbxNode } from './container';
import { nameOf, numberProp, type FbxObject, type FbxScene } from './scene';
import { turnOf } from './transform';

/*
 * Movement in an FBX file: takes (animation stacks) of layers of curves. Times are whole ticks of the file's clock.
 */

/** Ticks of a second. */
export const TICKS = 46186158000;

const [CONSTANT, NEXT, LINEAR, CUBIC] = [0, 1, 2, 3];

interface Beyond {
  mode: 'hold' | 'slope' | 'repeat' | 'mirror' | 'offset';
  /** How often it repeats (-1: for ever). */
  count: number;
}

export interface FbxCurve {
  /** Seconds. */
  times: Float64Array;
  values: Float64Array;
  /** For the way from each key to the next: how it goes, the slopes at both ends (per second), their weights. */
  kind: Uint8Array;
  right: Float64Array;
  left: Float64Array;
  rightWeight: Float64Array;
  leftWeight: Float64Array;
  pre: Beyond;
  post: Beyond;
}

const HOLD: Beyond = { mode: 'hold', count: 0 };

const emptyCurve = (n: number): FbxCurve => ({
  times: new Float64Array(n),
  values: new Float64Array(n),
  kind: new Uint8Array(n).fill(LINEAR),
  right: new Float64Array(n),
  left: new Float64Array(n),
  rightWeight: new Float64Array(n).fill(1 / 3),
  leftWeight: new Float64Array(n).fill(1 / 3),
  pre: HOLD,
  post: HOLD,
});

const [TCB, USER, CLAMP, PROGRESSIVE, WHOLE] = [0x200, 0x400, 0x1000, 0x4000, 0x2000];
/** How the slope of a key is worked out: not at all (the file gives it), or from its neighbours. */
enum Auto {
  GIVEN,
  PLAIN,
  CLAMPED,
  PROGRESSIVE,
  TCB,
  EVEN = 8,
}

/** Slope of a key whose tangent the program works out itself: that of its neighbours, held where it would overshoot. */
function autoSlope(c: FbxCurve, i: number, progressive: boolean, even: boolean): number {
  const { times: t, values: v } = c;
  const n = t.length;
  // the first and the last key go straight towards their neighbour, or start from rest where nothing may overshoot
  if (i <= 0 || i >= n - 1) {
    const [a, b] = i <= 0 ? [0, 1] : [n - 2, n - 1];
    return progressive || n < 2 || !(t[b] > t[a]) ? 0 : (v[b] - v[a]) / (t[b] - t[a]);
  }
  const span = t[i + 1] - t[i - 1];
  if (!(span > 0)) return 0;
  const slope = even
    ? ((v[i] - v[i - 1]) / (t[i] - t[i - 1] || 1) + (v[i + 1] - v[i]) / (t[i + 1] - t[i] || 1)) / 2
    : (v[i + 1] - v[i - 1]) / span;
  if (!progressive) return slope;
  const sign = slope < 0 ? -1 : 1;
  const most = (dv: number, dt: number) => (dt > 0 ? Math.max(0, (sign * dv) / dt) : 0);
  return (
    sign *
    Math.min(
      Math.abs(slope),
      most(v[i] - v[i - 1], c.leftWeight[i - 1] * (t[i] - t[i - 1])),
      most(v[i + 1] - v[i], c.rightWeight[i] * (t[i + 1] - t[i])),
    )
  );
}

/** An AnimationCurve of versions from 7 on. */
export function readCurve(n: FbxNode): FbxCurve | null {
  const times = numbersOf(childOf(n, 'KeyTime'));
  const values = numbersOf(childOf(n, 'KeyValueFloat'));
  const count = Math.min(times.length, values.length);
  if (!count) return null;
  const c = emptyCurve(count);
  let last = -Infinity;
  for (let i = 0; i < count; i++) {
    last = Math.max(last, times[i] / TICKS);
    c.times[i] = last;
    c.values[i] = Number.isFinite(values[i]) ? values[i] : 0;
  }
  const flags = numbersOf(childOf(n, 'KeyAttrFlags'));
  const data = childOf(n, 'KeyAttrDataFloat');
  // (text files have the bits of these floats as whole numbers)
  const attr = numbersOf(data).map((v) =>
    Number.isInteger(v) && Math.abs(v) >= 2 ** 23 ? new Float32Array(Int32Array.of(v).buffer)[0] : v,
  );
  const packed = data?.values[0] instanceof FbxArray ? data.values[0].bits() : new Uint32Array(0);
  const refs = numbersOf(childOf(n, 'KeyAttrRefCount'));
  // the attributes hold for as many keys as their count says
  const auto = new Uint8Array(count);
  const tcb: (readonly [number, number, number] | null)[] = [];
  let k = 0;
  for (let a = 0; a < flags.length && k < count; a++) {
    const f = flags[a];
    const many = refs.length ? Math.max(0, refs[a] ?? 0) : 1;
    for (let j = 0; j < many && k < count; j++, k++) {
      if (f & 2) c.kind[k] = f & 0x100 ? NEXT : CONSTANT;
      else if (f & 8) {
        c.kind[k] = CUBIC;
        const at = (i: number) => (Number.isFinite(attr[4 * a + i]) ? attr[4 * a + i] : 0);
        c.right[k] = at(0);
        c.left[k] = at(1);
        const bits = packed[4 * a + 2] ?? 0;
        if (f & 0x1000000) c.rightWeight[k] = (bits & 0xffff) / 10000;
        if (f & 0x2000000) c.leftWeight[k] = (bits >>> 16) / 10000;
        if (f & TCB) {
          auto[k] = Auto.TCB;
          tcb[k] = [at(0), at(1), at(2)];
        } else if (!(f & USER)) {
          auto[k] = f & PROGRESSIVE ? Auto.PROGRESSIVE : f & CLAMP ? Auto.CLAMPED : Auto.PLAIN;
          if (!(f & WHOLE)) auto[k] |= Auto.EVEN;
        }
      } else c.kind[k] = LINEAR;
    }
  }
  settle(c, auto, tcb);
  c.pre = beyondOf(childOf(n, 'Pre-Extrapolation'));
  c.post = beyondOf(childOf(n, 'Post-Extrapolation'));
  return c;
}

/** Works out the slopes the file leaves to the program. */
function settle(c: FbxCurve, auto: Uint8Array, tcb: (readonly [number, number, number] | null)[]): void {
  const n = c.times.length;
  for (let i = 0; i < n; i++) {
    if (auto[i] === Auto.GIVEN || c.kind[i] !== CUBIC) continue;
    if (auto[i] === Auto.TCB) {
      const [tension, continuity, bias] = tcb[i] ?? [0, 0, 0];
      const before = i > 0 ? (c.values[i] - c.values[i - 1]) / (c.times[i] - c.times[i - 1] || 1) : 0;
      const next = i + 1 < n ? (c.values[i + 1] - c.values[i]) / (c.times[i + 1] - c.times[i] || 1) : 0;
      const lean = (1 - tension) / 2;
      const out = lean * ((1 + bias) * (1 - continuity) * before + (1 - bias) * (1 + continuity) * next);
      const into = lean * ((1 + bias) * (1 + continuity) * before + (1 - bias) * (1 - continuity) * next);
      c.right[i] = out;
      if (i) c.left[i - 1] = into;
      continue;
    }
    // a key as high as its neighbour rests there, when it is clamped
    const flat = (j: number) =>
      j >= 0 && j < n && Math.abs(c.values[j] - c.values[i]) <= 1e-6 * Math.max(1, Math.abs(c.values[i]));
    const way = auto[i] & 7;
    const slope =
      way === Auto.CLAMPED && (flat(i - 1) || flat(i + 1))
        ? 0
        : autoSlope(c, i, way === Auto.PROGRESSIVE, (auto[i] & Auto.EVEN) !== 0);
    c.right[i] = slope;
    if (i) c.left[i - 1] = slope;
  }
}

function beyondOf(n: FbxNode | undefined): Beyond {
  if (!n) return HOLD;
  const type = childOf(n, 'Type')?.values[0];
  const code = typeof type === 'number' ? String.fromCharCode(type) : String(type ?? 'C').charAt(0);
  const mode = { R: 'repeat', M: 'mirror', K: 'slope', A: 'offset', r: 'offset' }[code] as Beyond['mode'];
  return mode ? { mode, count: numberOf(childOf(n, 'Repetition'), -1) } : HOLD;
}

/** A curve of a "Takes" channel: time, value, a letter for the way to the next key, and what that needs. */
function readTakeCurve(n: FbxNode): FbxCurve | null {
  const raw = childOf(n, 'Key')?.values ?? [];
  const list: (number | string)[] = [];
  for (const v of raw) {
    if (v instanceof FbxArray) for (const x of v.read()) list.push(x);
    else if (typeof v === 'number') list.push(v);
    // (a letter as text, or in some binary files as its code among bytes)
    else if (typeof v === 'string') list.push(v);
  }
  if (list.length < 2) return null;
  const keys: {
    t: number;
    v: number;
    mode: string;
    way: string;
    slopes: number[];
    weights: [string, number[]];
  }[] = [];
  const num = (i: number) => (typeof list[i] === 'number' ? list[i] : 0);
  let i = 0;
  while (i + 1 < list.length) {
    const key = {
      t: num(i),
      v: num(i + 1),
      mode: 'L',
      way: '',
      slopes: [] as number[],
      weights: ['n', []] as [string, number[]],
    };
    keys.push(key);
    i += 2;
    let part = 0;
    while (i < list.length && typeof list[i] === 'string') {
      const letter = list[i++] as string;
      let run = 0;
      while (i + run < list.length && typeof list[i + run] === 'number') run++;
      // a key of its own begins two numbers before a capital letter
      const next = list[i + run];
      const own = typeof next === 'string' && /^[A-Z]/.test(next) ? Math.max(0, run - 2) : run;
      const params = list.slice(i, i + own) as number[];
      if (part === 0) key.mode = letter;
      else if (part === 1) [key.way, key.slopes] = [letter, params];
      else if (part === 2) key.weights = [letter, params];
      part++;
      i += own;
      if (own !== run) break;
    }
    if (typeof list[i] !== 'number') break;
  }
  if (!keys.length) return null;
  const c = emptyCurve(keys.length);
  const auto = new Uint8Array(keys.length);
  const tcb: (readonly [number, number, number] | null)[] = [];
  let last = -Infinity;
  keys.forEach((k, j) => {
    last = Math.max(last, k.t / TICKS);
    c.times[j] = last;
    c.values[j] = k.v;
    if (k.mode === 'C') c.kind[j] = k.way === 'n' ? NEXT : CONSTANT;
    else if (k.mode === 'L') c.kind[j] = LINEAR;
    else {
      c.kind[j] = CUBIC;
      if (k.way === 's' || k.way === 'b') [c.right[j], c.left[j]] = [k.slopes[0] ?? 0, k.slopes[1] ?? 0];
      else if (k.way === 't') {
        auto[j] = Auto.TCB;
        tcb[j] = [k.slopes[0] ?? 0, k.slopes[1] ?? 0, k.slopes[2] ?? 0];
      } else auto[j] = Auto.PROGRESSIVE;
      const [mode, w] = k.weights;
      if (mode === 'a' && w.length >= 2) [c.rightWeight[j], c.leftWeight[j]] = [w[0], w[1]];
      else if (mode === 'r' && w.length) c.rightWeight[j] = w[0];
      else if (mode === 'l' && w.length) c.leftWeight[j] = w[0];
    }
  });
  settle(c, auto, tcb);
  return c;
}

/** Position on the way between two keys whose handles stand at x1 and x2 (0…1) when time is at x. */
function bezierAt(x1: number, x2: number, x: number): number {
  let [lo, hi] = [0, 1];
  let t = x;
  for (let i = 0; i < 40; i++) {
    const u = 1 - t;
    const at = 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t;
    const off = at - x;
    if (Math.abs(off) < 1e-10) break;
    if (off > 0) hi = t;
    else lo = t;
    const d = 3 * u * u * x1 + 6 * u * t * (x2 - x1) + 3 * t * t * (1 - x2);
    const next = d > 1e-9 ? t - off / d : NaN;
    t = next > lo && next < hi ? next : (lo + hi) / 2;
  }
  return t;
}

export function curveAt(c: FbxCurve, time: number): number {
  const n = c.times.length;
  const [first, last] = [c.times[0], c.times[n - 1]];
  let t = time;
  let add = 0;
  if ((t < first || t > last) && n > 1 && last > first) {
    const before = t < first;
    const { mode, count } = before ? c.pre : c.post;
    const edge = before ? first : last;
    if (mode === 'hold') return before ? c.values[0] : c.values[n - 1];
    if (mode === 'slope') {
      const slope = before
        ? c.kind[0] === LINEAR
          ? (c.values[1] - c.values[0]) / (c.times[1] - first || 1)
          : c.right[0]
        : c.kind[n - 2] === LINEAR
          ? (c.values[n - 1] - c.values[n - 2]) / (last - c.times[n - 2] || 1)
          : c.left[n - 2];
      return (before ? c.values[0] : c.values[n - 1]) + slope * (t - edge);
    }
    const span = last - first;
    const away = Math.abs(t - edge) / span;
    let round = Math.floor(away);
    let part = away - round;
    // the rounds it repeats are over: it stays as the last one ends
    if (count >= 0 && away >= count) [round, part] = count ? [count - 1, 1] : [-1, 1];
    if (round < 0) return before ? c.values[0] : c.values[n - 1];
    const back = mode === 'mirror' && round % 2 === 0;
    t = before === back ? first + part * span : last - part * span;
    if (mode === 'offset') add = (before ? -1 : 1) * (round + 1) * (c.values[n - 1] - c.values[0]);
  }
  if (t <= first) return c.values[0] + add;
  if (t >= last) return c.values[n - 1] + add;
  let [lo, hi] = [0, n - 1];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (c.times[mid] <= t) lo = mid;
    else hi = mid;
  }
  const span = c.times[hi] - c.times[lo];
  const [a, b] = [c.values[lo], c.values[hi]];
  if (!(span > 0)) return b + add;
  const x = (t - c.times[lo]) / span;
  switch (c.kind[lo]) {
    case CONSTANT:
      return a + add;
    case NEXT:
      return b + add;
    case LINEAR:
      return a + (b - a) * x + add;
    default: {
      const [w1, w2] = [c.rightWeight[lo], c.leftWeight[lo]].map((w) => Math.min(1, Math.max(0, w)));
      const p = bezierAt(w1, 1 - w2, x);
      const u = 1 - p;
      const y1 = a + c.right[lo] * w1 * span;
      const y2 = b - c.left[lo] * w2 * span;
      return u * u * u * a + 3 * u * u * p * y1 + 3 * u * p * p * y2 + p * p * p * b + add;
    }
  }
}

// ---------------------------------------------------------------- takes and layers

/** The curves of one property on one layer: a curve or a fixed value for each of its parts. */
export interface Track {
  curves: (FbxCurve | null)[];
  still: number[];
}

interface Layer {
  /** 0…1, or a curve of 0…100. */
  weight: number;
  weightCurve: FbxCurve | null;
  additive: boolean;
  /** Turns and scales join as turns and factors, not as numbers. */
  asTurns: boolean;
  asFactors: boolean;
  tracks: Map<string, Map<string, Track>>;
}

export interface FbxTake {
  name: string;
  /** Seconds. */
  start: number;
  end: number;
  layers: Layer[];
}

const PARTS: Readonly<Record<string, number>> = { X: 0, Y: 1, Z: 2 };

/** Seconds from the first to the last key of a take. */
function keyedSpan(layers: readonly Layer[]): [number, number] | null {
  let [a, b] = [Infinity, -Infinity];
  for (const l of layers)
    for (const tracks of l.tracks.values())
      for (const t of tracks.values())
        for (const c of t.curves)
          if (c && c.times.length > 1) {
            a = Math.min(a, c.times[0]);
            b = Math.max(b, c.times[c.times.length - 1]);
          }
  return b > a ? [a, b] : null;
}

function span(from: number, to: number, layers: readonly Layer[]): [number, number] {
  const keyed = keyedSpan(layers);
  if (!(to > from) || to - from > 1e5) return keyed ?? [0, 0];
  // the time line of a file is often longer than what moves on it
  if (!keyed || keyed[1] <= from || keyed[0] >= to) return keyed ?? [from, from];
  return [from, Math.min(to, Math.max(keyed[1], from + 1e-3))];
}

export function takesOf(s: FbxScene): FbxTake[] {
  const out: FbxTake[] = [];
  const time = (o: FbxObject, name: string) => numberProp(o, name, 0) / TICKS;
  const read = new Map<string, FbxCurve | null>();
  const curveOf = (o: FbxObject): FbxCurve | null => {
    let c = read.get(o.id);
    if (c === undefined) read.set(o.id, (c = readCurve(o.node)));
    return c;
  };
  for (const stack of s.objects.values()) {
    if (stack.kind !== 'AnimationStack') continue;
    const layers = s
      .under(stack.id)
      .filter((l) => l.object.kind === 'AnimationLayer')
      .map(({ object: o }) => o);
    const solo = layers.some((l) => numberProp(l, 'Solo', 0) === 1);
    const made = layers
      .filter((l) => numberProp(l, 'Mute', 0) !== 1 && (!solo || numberProp(l, 'Solo', 0) === 1))
      .map((l): Layer => {
        const tracks: Layer['tracks'] = new Map();
        for (const { object: node } of s.under(l.id)) {
          if (node.kind !== 'AnimationCurveNode') continue;
          const names = [...node.own.keys()].filter((k) => k.startsWith('d|'));
          const letters = names.length ? names.map((k) => k.slice(2)) : ['X', 'Y', 'Z'];
          const track: Track = { curves: [], still: [] };
          letters.forEach((k, i) => {
            const at = PARTS[k] ?? i;
            track.still[at] = numberProp(node, `d|${k}`, 0);
            track.curves[at] = null;
          });
          for (const { object: c, prop } of s.under(node.id)) {
            if (c.kind !== 'AnimationCurve') continue;
            const i = letters.indexOf(prop.replace(/^d\|/, ''));
            const at = PARTS[letters[i]] ?? Math.max(0, i);
            track.curves[at] = curveOf(c);
          }
          for (const { object: to, prop } of s.over(node.id)) {
            if (!prop) continue;
            if (!tracks.has(to.id)) tracks.set(to.id, new Map());
            tracks.get(to.id)!.set(prop, track);
          }
        }
        const weightTrack = [...s.under(l.id)].find((x) => x.prop === 'Weight')?.object;
        const w = weightTrack && s.under(weightTrack.id).find((x) => x.object.kind === 'AnimationCurve');
        return {
          weight: numberProp(l, 'Weight', 100) / 100,
          weightCurve: w ? curveOf(w.object) : null,
          additive: numberProp(l, 'BlendMode', 0) === 0,
          asTurns: numberProp(l, 'RotationAccumulationMode', 0) === 0,
          asFactors: numberProp(l, 'ScaleAccumulationMode', 0) === 0,
          tracks,
        };
      });
    if (!made.some((l) => l.tracks.size)) continue;
    const [start, end] = span(time(stack, 'LocalStart'), time(stack, 'LocalStop'), made);
    out.push({ name: stack.name || 'Take', start, end, layers: made });
  }
  if (!out.length) out.push(...oldTakes(s));
  return out;
}

const OLD_NAMES: Readonly<Record<string, string>> = {
  T: 'Lcl Translation',
  R: 'Lcl Rotation',
  S: 'Lcl Scaling',
};

/** The takes of a file before 7. */
function oldTakes(s: FbxScene): FbxTake[] {
  return childrenOf(s.takes, 'Take').flatMap((take) => {
    const tracks: Layer['tracks'] = new Map();
    const shapes = new Map<string, string>();
    for (const o of s.objects.values())
      if (o.sub === 'BlendShapeChannel') shapes.set(`${o.id.split('#')[0]}:${o.name}`, o.id);
    for (const m of take.children) {
      const id = typeof m.values[0] === 'string' ? m.values[0] : '';
      const key = id.includes('\0\x01')
        ? `${id.slice(id.indexOf('\0\x01') + 2)}::${id.slice(0, id.indexOf('\0\x01'))}`
        : id;
      if (!s.objects.has(key)) continue;
      const put = (object: string, prop: string, parts: FbxNode[]) => {
        const track: Track = {
          curves: parts.map(readTakeCurve),
          still: parts.map((p) => numberOf(childOf(p, 'Default'))),
        };
        if (!tracks.has(object)) tracks.set(object, new Map());
        tracks.get(object)!.set(prop, track);
      };
      for (const c of childrenOf(m, 'Channel')) {
        const name = textOf(c);
        const parts = childrenOf(c, 'Channel');
        if (name === 'Transform')
          for (const p of parts) put(key, OLD_NAMES[textOf(p)] ?? textOf(p), childrenOf(p, 'Channel'));
        else {
          const shape = shapes.get(`${key}:${name}`);
          const at = shape ?? (s.objects.has(`${key}#data`) && name !== 'Visibility' ? `${key}#data` : key);
          put(at, shape ? 'DeformPercent' : name, parts.length ? parts : [c]);
        }
      }
    }
    if (!tracks.size) return [];
    const layers: Layer[] = [
      { weight: 1, weightCurve: null, additive: true, asTurns: true, asFactors: true, tracks },
    ];
    const t = (name: string) => Array.from(numbersOf(childOf(take, name)), (v) => v / TICKS);
    const local = t('LocalTime');
    const [a, b] = local.length === 2 ? local : [0, 0];
    const [start, end] = span(a, b, layers);
    return [{ name: nameOf(take.values[0]) || 'Take', start, end, layers }];
  });
}

/** Whether a take moves a property of an object at all. */
export const moves = (take: FbxTake, id: string, prop: string): boolean =>
  take.layers.some((l) =>
    l.tracks
      .get(id)
      ?.get(prop)
      ?.curves.some((c) => c !== null),
  );

export const touches = (take: FbxTake, id: string, prop: string): boolean =>
  take.layers.some((l) => l.tracks.get(id)?.has(prop));

type How = 'plain' | 'turn' | 'scale';

/** A reader of a property's value at any second of a take, its layers put together. */
export function trackReader(
  take: FbxTake,
  id: string,
  prop: string,
  still: readonly number[],
  how: How = 'plain',
  order = 0,
): (time: number) => number[] {
  const used = take.layers.flatMap((layer) => {
    const track = layer.tracks.get(id)?.get(prop);
    return track ? [{ layer, track }] : [];
  });
  if (!used.length) return () => [...still];
  const at = (track: Track, time: number) =>
    still.map((v, i) => {
      const c = track.curves[i];
      return c ? curveAt(c, time) : (track.still[i] ?? v);
    });
  if (used.length === 1 && used[0].layer.weight >= 1 && !used[0].layer.weightCurve)
    return (time) => at(used[0].track, time);
  return (time) => {
    let out: number[] | null = null;
    for (const { layer, track } of used) {
      const v = at(track, time);
      const share = layer.weightCurve ? curveAt(layer.weightCurve, time) / 100 : layer.weight;
      const w = Math.max(0, Math.min(1, share));
      // the first layer is what the others go onto; over it, one that adds begins at nothing
      if (!out) {
        out = layer === take.layers[0] || !layer.additive ? v : join(still, v, w, layer, how, order);
        continue;
      }
      out = join(out, v, w, layer, how, order);
    }
    return out!;
  };
}

function join(a: readonly number[], v: number[], w: number, l: Layer, how: How, order: number): number[] {
  if (how === 'turn' && l.asTurns) {
    const [qa, qv] = [a, v].map((e) => quatFromRotationMatrix(turnOf(e as unknown as Vec3, order)));
    const q = l.additive ? multiplyQuat(slerpQuat([0, 0, 0, 1], qv, w), qa) : slerpQuat(qa, qv, w);
    return anglesOf(q, order);
  }
  if (how === 'scale' && l.asFactors) {
    const pow = (x: number, e: number) => Math.sign(x) * Math.abs(x) ** e;
    return a.map((x, i) => (l.additive ? x * pow(v[i], w) : pow(x, 1 - w) * pow(v[i], w)));
  }
  return a.map((x, i) => (l.additive ? x + v[i] * w : x * (1 - w) + v[i] * w));
}

/** Degrees that give a turn in an order of axes. */
function anglesOf(q: Readonly<Quat>, order: number): number[] {
  const DEG = Math.PI / 180;
  if (!order || order > 5) return eulerFromQuat(q).map((x) => x / DEG);
  // looked for from both sides: turns about the last axis are taken off until the plain case is left
  const m = turnMatrixOf(q);
  const [a, b, c] = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 2, 0],
    [1, 0, 2],
    [2, 0, 1],
    [2, 1, 0],
  ][order];
  // a is turned first, c last: the row of c along a holds the sine of the middle angle
  const even = (b - a + 3) % 3 === 1 ? 1 : -1;
  const el = (row: number, col: number) => m[4 * col + row];
  const mid = Math.asin(Math.max(-1, Math.min(1, -even * el(c, a))));
  const out = [0, 0, 0];
  out[b] = mid;
  if (Math.abs(el(c, a)) < 1 - 1e-9) {
    out[a] = Math.atan2(even * el(c, b), el(c, c));
    out[c] = Math.atan2(even * el(b, a), el(a, a));
  } else out[a] = Math.atan2(-even * el(b, c), el(b, b));
  return out.map((x) => x / DEG);
}

function turnMatrixOf(q: Readonly<Quat>): number[] {
  const e = eulerFromQuat(q);
  return turnOf(e.map((x) => (x * 180) / Math.PI) as Vec3);
}
