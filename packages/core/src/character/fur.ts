import type { Vec3 } from '../math/types';
import { cross3, normalize3 } from '../math/vec3';
import { ease, type HairSurface } from './hair-lock';
import { addTuft, Ribbons } from './strand-cards';
import { DENSE, LOOSE } from './strand-pictures';
import { surfaceOf } from './surface';
import type { Species } from './species';

/*
 * Fur: short ribbons of strands strewn over a skin that is finished, in the colours the skin has there. A ribbon
 * belongs to the triangle it grows on: it has its weights and goes where its shape keys take it.
 */

/** How the fur lies and how long it is at a place of a skin; null where none grows. */
export interface FurPlace {
  /** Its length and how high its tips stand (m). */
  long: number;
  rise: number;
  /** Which way it lies; what points out of the skin does not count. */
  way: Vec3;
}

/** A skin as it is put together (build.ts). */
export interface FurSkin {
  positions: readonly number[];
  faces: readonly (readonly number[])[];
  materials: readonly number[];
  colors: readonly number[];
}

export interface Fur {
  /** The ribbons, to be added to the skin with their own slot. */
  hair: HairSurface & { along: number[]; normals: number[] };
  /** Of every vertex of them the three of the skin it goes with, and its shares of them. */
  from: Int32Array;
  share: Float32Array;
}

interface Tri {
  v: [number, number, number];
  area: number;
}

/**
 * Strews ribbons over the faces of `slot`. `place` is asked at a place of the skin by the three vertices round it
 * and their shares.
 */
export function strewFur(
  skin: FurSkin,
  slot: number,
  seed: number,
  /** Ribbons over each place, and how many there are at most. */
  cover: number,
  most: number,
  place: (
    v: readonly [number, number, number],
    w: readonly [number, number, number],
    n: Vec3,
  ) => FurPlace | null,
): Fur {
  const P = skin.positions;
  const normals = new Float64Array(P.length);
  const tris: Tri[] = [];
  skin.faces.forEach((f, i) => {
    for (let k = 1; k + 1 < f.length; k++) {
      const v: [number, number, number] = [f[0], f[k], f[k + 1]];
      const [a, b, c] = v.map((q) => [P[q * 3], P[q * 3 + 1], P[q * 3 + 2]] as Vec3);
      const n = cross3([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
      for (const q of v) for (let d = 0; d < 3; d++) normals[q * 3 + d] += n[d];
      if (skin.materials[i] !== slot) continue;
      tris.push({ v, area: 0.5 * Math.hypot(...n) });
    }
  });
  const out = new Ribbons(seed);
  const mixed = (A: ArrayLike<number>, v: readonly number[], w: readonly number[], size: number): number[] =>
    Array.from({ length: size }, (_, d) => w.reduce((t, x, i) => t + x * A[v[i] * size + d], 0));
  const normalAt = (v: Tri['v'], w: readonly number[]) => normalize3(mixed(normals, v, w, 3) as Vec3);
  const halfOf = (fur: FurPlace) => 0.24 * fur.long + 0.0022;
  // how many each triangle would have to be covered so often, and the share of them there is room for
  const middle: [number, number, number] = [1 / 3, 1 / 3, 1 / 3];
  let all = 0;
  const wanted = tris.map(({ v, area }) => {
    const fur = place(v, middle, normalAt(v, middle));
    const n = fur ? (area * cover) / (1.4 * halfOf(fur) * fur.long) : 0;
    all += n;
    return n;
  });
  const share0 = Math.min(1, most / (all || 1));
  // (fewer are wider, so that no skin shows)
  const wider = Math.min(1.5, share0 ** -0.4);
  let due = out.u;
  tris.forEach(({ v }, t) => {
    for (due += wanted[t] * share0; due >= 1; due--) {
      const [r, q] = [Math.sqrt(out.u), out.u];
      const w: [number, number, number] = [1 - r, r * (1 - q), r * q];
      const n = normalAt(v, w);
      const fur = place(v, w, n);
      if (!fur) continue;
      const [red, green, blue] = mixed(skin.colors, v, w, 4);
      addTuft(out, {
        p: mixed(P, v, w, 3) as Vec3,
        // (what looks down is lit by the ground and by the hairs round it: not as dark as a floor's underside)
        n: normalize3([n[0], n[1], n[2] < 0 ? 0.45 * n[2] : n[2]]),
        way: normalize3([0, 1, 2].map((d) => fur.way[d] + 0.28 * out.j) as Vec3),
        long: fur.long * (0.75 + 0.5 * out.u),
        half: wider * halfOf(fur),
        rise: fur.rise * (0.7 + 0.6 * out.u),
        column: out.u < 0.2 ? DENSE[Math.floor(4 * out.u)] : LOOSE[Math.floor(2 * out.u)],
        shade: 0.94 + 0.16 * out.u,
        tint: [red, green, blue],
        roots: 0.08,
        rows: 2,
        tag: { v, w },
      });
    }
  });
  const tags: ({ v: number[]; w: number[] } | null)[] = [];
  const hair = { surface: surfaceOf([], []), colors: [], holds: [], along: [], normals: [], tags };
  out.into(hair, slot);
  const from = new Int32Array(tags.length * 3);
  const share = new Float32Array(tags.length * 3);
  tags.forEach((t, i) => {
    from.set(t!.v, i * 3);
    share.set(t!.w, i * 3);
  });
  return { hair, from, share };
}

/** Numbers of the vertices of a skin (`size` to each), with those of its fur after them. */
export function withFur(values: Float32Array, size: number, { from, share }: Fur): Float32Array {
  const out = new Float32Array(values.length + (from.length / 3) * size);
  out.set(values);
  for (let i = 0; i < from.length / 3; i++)
    for (let d = 0; d < size; d++) {
      let x = 0;
      for (let k = 0; k < 3; k++) x += share[i * 3 + k] * values[from[i * 3 + k] * size + d];
      out[values.length + i * size + d] = x;
    }
  return out;
}

/** Lengths of the fur of a head (head heights) from the front of the face to the ruff under the ears. */
export function headFur(
  p: Readonly<Vec3>,
  n: Readonly<Vec3>,
  at: {
    H: number;
    chin: number;
    nose: Readonly<Vec3>;
    eyes: readonly Readonly<Vec3>[];
    eyeR: number;
    mouth: { z: number; half: number };
  },
): FurPlace | null {
  const { H, chin, nose } = at;
  const x = Math.abs(p[0]) / H;
  const y = p[1] / H;
  const z = (p[2] - chin) / H;
  const from = at.eyes.map((c) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]));
  const near = at.eyes[from.indexOf(Math.min(...from))];
  const eye = Math.min(...from) / at.eyeR;
  // none round the nose and the lips
  const snout = Math.hypot(p[0] - nose[0], p[1] - nose[1], p[2] - nose[2]) / H;
  const lips = Math.hypot(Math.max(0, x - at.mouth.half / H), (p[2] - at.mouth.z) / H);
  if (snout < 0.085 || eye < 1.12 || (lips < 0.03 && y < -0.1)) return null;
  const back = ease(-0.3, -0.05, y);
  const ruff = ease(0.24, 0.4, x) * ease(0.62, 0.3, z) * ease(0.3, 0.1, y);
  const long =
    (0.045 + 0.05 * back + 0.085 * ruff) * ease(0.05, 0.3, snout) * (0.35 + 0.65 * ease(1.15, 1.9, eye)) +
    0.012;
  // away from the nose, over the cheeks down and back
  const way: Vec3 = [
    p[0] - nose[0],
    0.6 * (p[1] - nose[1]) + 0.2 * H,
    p[2] - nose[2] - (0.25 + 0.5 * ruff) * H * (1 - ease(0.75, 0.95, z)),
  ];
  // (and beside an eye away from it, never over it)
  const off = (0.8 * H * ease(2.1, 1.3, eye)) / (eye * at.eyeR);
  for (let d = 0; d < 3; d++) way[d] += off * (p[d] - near[d]);
  return {
    long: long * H,
    rise: (0.16 + 0.24 * ruff) * long * H + 0.02 * Math.max(0, n[2]) * long,
    way: normalize3(way),
  };
}

/** How long the coat of a creature is, 1 = a fox's or a bear's in its usual clothes. */
export const FUR_OF: Readonly<Record<Exclude<Species, 'person'>, number>> = {
  cat: 0.85,
  dog: 0.9,
  fox: 1.1,
  bear: 1.2,
  rabbit: 0.95,
  mouse: 0.6,
  monster: 1.2,
};

/** Limbs, along which fur lies; it hangs down everywhere else. */
const LIMB = /^(upper_arm|forearm|hand|thigh|shin|foot)\b/;
/** Where there are pads, claws and soles. */
const BARE = /^(thumb|index|middle|ring|pinky|toe)\b/;
const PAW = /^(hand|foot)\b/;

/** Fur of the body: short on the paws, long on the belly and at the throat, along the limbs. */
export function bodyFur(
  bones: readonly { name: string; head: Readonly<Vec3>; tail: Readonly<Vec3> }[],
  h: number,
): (held: readonly (readonly [string, number])[], belly: number, throat: number) => FurPlace | null {
  const ways = new Map(
    bones.map((b) => [
      b.name,
      LIMB.test(b.name)
        ? normalize3([b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]])
        : ([0, 0.15, -1] as Vec3),
    ]),
  );
  return (held, belly, throat) => {
    const way: Vec3 = [0, 0, -1e-3];
    let bare = 0;
    let paw = 0;
    for (const [name, w] of held) {
      if (BARE.test(name)) bare += w;
      if (PAW.test(name)) paw += w;
      const d = ways.get(name) ?? [0, 0.15, -1];
      for (let k = 0; k < 3; k++) way[k] += w * d[k];
    }
    if (bare > 0.3) return null;
    const long = h * (0.02 + 0.011 * belly + 0.016 * throat) * (1 - 0.6 * Math.min(1, paw + 2 * bare));
    return { long, rise: 0.3 * long, way: normalize3(way) };
  };
}
