import type { Vec3 } from '../math/types';
import { cross3, normalize3 } from '../math/vec3';
import { fieldGradient, projectToField, surfaceNet } from '../generate/surface-nets';
import { headField } from './face';
import { ShapeField, ellipsoidShape } from './field';
import { massOf, type BodyShape } from './shape';
import { addBand, evenLoop, keepFaces, openLoops, splitAlong, surfaceOf, type Surface } from './surface';

/*
 * Hair: a cap over the skull and, on it, sculpted locks that follow a flow from the parting to the
 * hairline. The locks overlap like tiles, each a tapering body with a ridge, so that the light breaks
 * on them and the outline of the head is not one line.
 */

/** Two shades of the hair: the locks and the roots under them. */
export const HAIR_LOCKS = 0;

export interface HairMesh {
  surface: Surface;
  /** Linear RGBA per vertex. */
  colors: number[];
}

const ease = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Direction on the head: 0 front, ±π back, positive to the character's left; `up` from the horizon to the crown. */
const dirOf = (a: number, up: number): Vec3 => [
  Math.cos(up) * Math.sin(a),
  -Math.cos(up) * Math.cos(a),
  Math.sin(up),
];

function slerp(a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 {
  const d = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const w = Math.acos(d);
  if (w < 1e-4) return [...a] as Vec3;
  const [p, q] = [Math.sin((1 - t) * w) / Math.sin(w), Math.sin(t * w) / Math.sin(w)];
  return [a[0] * p + b[0] * q, a[1] * p + b[1] * q, a[2] * p + b[2] * q];
}

/** A number in 0…1 from integers: the same on every machine. */
export function chance(seed: number, n: number): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(n + 0x165667b1, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

export interface Lock {
  /** Directions from the middle of the head: root, a place on the way, tip. */
  from: Vec3;
  over: Vec3;
  to: Vec3;
  /** Half its width in the middle and its thickness (head heights). */
  width: number;
  thick: number;
  /** Lift over the skull at the root, in the middle and at the tip (head heights). */
  lift: [number, number, number];
}

/** Short hair with a side parting, or null for a bald head. */
export function hairSurface(shape: BodyShape, cell: number): HairMesh | null {
  if (shape.design.hair.style === 'none') return null;
  const m = shape.skeleton.face;
  const { H, chin } = m;
  const seed = shape.design.seed;
  const detail = shape.design.detail;
  // ---- the cap: the skull with some room, cut along the hairline
  const f = new ShapeField();
  for (const [k, b] of shape.skull.slice(0, 2).entries())
    f.add(massOf({ ...b, radii: b.radii.map((r) => r + (k ? 0.012 : 0.02) * H) as Vec3 }), k ? 0.1 * H : 0);
  const line = hairline(H, chin);
  cell *= 1.7;
  const { min, max } = f.bounds(2 * cell);
  const net = surfaceNet(f, { min, max, cell });
  const near = (p: Readonly<Vec3>) => f.near(p[0], p[1], p[2], 2 * cell);
  const onto = (p: Vec3): Vec3 => projectToField(near(p), p, 0.02 * cell, cell, 2);
  let s = surfaceOf(net.positions, net.quads);
  s = keepFaces(s, splitAlong(s, (p) => p[2] - line(p), onto).positive);
  const normal = (p: Readonly<Vec3>): Vec3 =>
    normalize3(fieldGradient(near(p), p[0], p[1], p[2], 0.2 * cell));
  const r = 0.024 * H;
  for (const loop of openLoops(s)) {
    const edge = loop.map(
      (v) => [s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]] as Vec3,
    );
    addBand(s, evenLoop(edge, 0.7 * cell), normal, {
      mat: 0,
      profile: [
        [-0.8 * r, -0.02 * r],
        [-0.2 * r, -0.05 * r],
        [0.15 * r, -0.35 * r],
        [0.2 * r, -0.8 * r],
        [0, -1.5 * r],
      ],
    });
  }
  const colors: number[] = [];
  for (let v = 0; v < s.positions.length / 3; v++) colors.push(0.72, 0.72, 0.72, 1);

  // ---- the locks
  const O: Vec3 = [0, 0.03 * H, chin + 0.6 * H];
  const skin = headField(shape, false);
  const lineAt = (a: number): number => line([Math.sin(a), 0.03 * H - Math.cos(a), 0]);
  /** Elevation over the middle of the head of the hairline at angle `a`. */
  const edge = (a: number): number => Math.atan2(lineAt(a) - O[2], 0.41 * H);
  const locks = partedLocks(edge, seed);
  const across = [7, 10, 14][detail];
  const along = [7, 12, 20][detail];
  locks.forEach((k, i) =>
    addLock(s, colors, k, { O, H, skin, across, along, shade: 0.88 + 0.24 * chance(seed, 400 + i) }),
  );
  return { surface: s, colors };
}

/** Height of the hairline by the direction round the head: over the forehead, in front of the ears, down the nape. */
function hairline(H: number, chin: number): (p: Readonly<Vec3>) => number {
  const keys: [number, number][] = [
    [0, 0.86],
    [0.12, 0.83],
    [0.2, 0.75],
    [0.3, 0.66],
    [0.4, 0.45],
    [0.47, 0.44],
    [0.52, 0.53],
    [0.6, 0.45],
    [0.7, 0.24],
    [1, 0.17],
  ];
  return (p) => {
    const a = Math.atan2(Math.abs(p[0]), -(p[1] - 0.03 * H)) / Math.PI;
    let i = 0;
    while (i + 2 < keys.length && keys[i + 1][0] < a) i++;
    const u = (a - keys[i][0]) / (keys[i + 1][0] - keys[i][0]);
    const e = u * u * (3 - 2 * u);
    return chin + H * (keys[i][1] + (keys[i + 1][1] - keys[i][1]) * e);
  };
}

/** The flow of a short cut parted on the character's left: over the top to the right, down the sides, down the nape. */
function partedLocks(edge: (a: number) => number, seed: number): Lock[] {
  const D = Math.PI / 180;
  const out: Lock[] = [];
  const part = 26 * D;
  let n = 0;
  const jit = (k: number) => (chance(seed, n++) - 0.5) * 2 * k;
  const crown = dirOf(150 * D, 66 * D);
  // back and nape, from the crown down, the lower layer first
  for (const [layer, count, stop] of [
    [0, 9, 0.02],
    [1, 8, 0.34],
  ] as const)
    for (let i = 0; i < count; i++) {
      const a = (95 + (170 * (i + 0.5 * layer + 0.5)) / count) * D;
      const e = edge(a);
      const to = dirOf(a + jit(0.05), e - 0.05 + stop + jit(0.05));
      const from = slerp(crown, dirOf(a, 60 * D), 0.35);
      out.push({
        from,
        over: dirOf(a - jit(0.04), (e + stop + 62 * D) / 2),
        to,
        width: 0.125 - 0.01 * layer,
        thick: 0.03,
        lift: [0.012, 0.03 + 0.01 * layer + 0.01 * (i % 2), 0.012],
      });
    }
  // the sides, combed back a little from the temple over the ear
  for (const s of [1, -1])
    for (let i = 0; i < 4; i++) {
      const t = i / 3;
      const a = s * (58 + 46 * t) * D;
      const e = edge(a);
      const root = s > 0 ? dirOf(part + 0.1 + 0.55 * t, 58 * D) : dirOf(-(40 + 60 * t) * D, 62 * D);
      out.push({
        from: root,
        over: dirOf(a - s * 0.06, (e + 56 * D) / 2 + 0.05),
        to: dirOf(a + s * 0.06 + jit(0.03), e - 0.03 + jit(0.03)),
        width: 0.105,
        thick: 0.03,
        lift: [0.014, 0.034 + 0.01 * (i % 2), 0.012],
      });
    }
  // over the top from the parting to the right, falling towards the brow
  const sweep = 7;
  for (let i = 0; i < sweep; i++) {
    const t = i / (sweep - 1);
    const from = slerp(dirOf(part, 40 * D), dirOf(120 * D, 78 * D), t * 0.95);
    const a = (-34 - 92 * t) * D;
    const e = edge(a) + (0.03 + 0.12 * t);
    out.push({
      from,
      over: dirOf(a * 0.42, (60 + 18 * Math.sin(Math.PI * t)) * D),
      to: dirOf(a + jit(0.05), e + jit(0.04)),
      width: 0.13 - 0.02 * t,
      thick: 0.045 - 0.01 * t,
      lift: [0.02, 0.085 - 0.03 * t + 0.012 * (i % 2), 0.028],
    });
  }
  // the front: three locks swept up from the parting and over the forehead
  for (let i = 0; i < 3; i++) {
    const t = i / 2;
    out.push({
      from: dirOf(part - 0.02 - 0.05 * t, (40 + 7 * t) * D),
      over: dirOf((4 - 10 * t) * D, (45 + 9 * t) * D),
      to: dirOf((-30 - 17 * t) * D + jit(0.03), (23 + 4 * t) * D + jit(0.02)),
      width: 0.088,
      thick: 0.045,
      lift: [0.02, 0.075 + 0.012 * t, 0.035],
    });
  }
  // on the short side of the parting, down to the temple
  for (let i = 0; i < 3; i++) {
    const t = i / 2;
    const a = (38 + 30 * t) * D;
    out.push({
      from: slerp(dirOf(part + 0.03, 41 * D), dirOf(100 * D, 76 * D), t * 0.8),
      over: dirOf(a - 0.03, 42 * D),
      to: dirOf(a + 0.1 + jit(0.03), edge(a + 0.1) + 0.02),
      width: 0.095,
      thick: 0.034,
      lift: [0.016, 0.04, 0.016],
    });
  }
  return out;
}

/** Adds a lock: a tapering body along its way over the head, with a ridge along the middle. */
export function addLock(
  s: Surface,
  colors: number[],
  k: Lock,
  o: { O: Vec3; H: number; skin: ShapeField; across: number; along: number; shade: number },
): void {
  const { O, H, skin, across, along } = o;
  const step = 0.01 * H;
  const place = (t: number): { p: Vec3; n: Vec3 } => {
    // a curve through the middle direction
    const a = slerp(k.from, k.over, t);
    const b = slerp(k.over, k.to, t);
    const d = normalize3(slerp(a, b, t));
    const reach: Vec3 = [O[0] + d[0] * 0.43 * H, O[1] + d[1] * 0.43 * H, O[2] + d[2] * 0.42 * H];
    const on = projectToField(skin.near(reach[0], reach[1], reach[2], 0.12 * H), reach, step, 0.12 * H, 4);
    const n = normalize3(fieldGradient(skin.near(on[0], on[1], on[2], 2 * step), on[0], on[1], on[2], step));
    const u = 1 - t;
    const mid = 2 * k.lift[1] - (k.lift[0] + k.lift[2]) / 2;
    const h = (u * u * k.lift[0] + 2 * u * t * mid + t * t * k.lift[2]) * H;
    return { p: [on[0] + n[0] * h, on[1] + n[1] * h, on[2] + n[2] * h], n };
  };
  const line = Array.from({ length: along + 1 }, (_, i) => place(i / along));
  const first = s.positions.length / 3;
  for (let i = 0; i <= along; i++) {
    const t = i / along;
    const [a, b] = [line[Math.max(0, i - 1)].p, line[Math.min(along, i + 1)].p];
    const dir = normalize3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const { p, n } = line[i];
    const side = normalize3(cross3(dir, n));
    const up = cross3(side, dir);
    const w = k.width * H * (0.3 + 0.7 * ease(0, 0.35, t)) * (1 - 0.93 * ease(0.45, 1, t) ** 1.3);
    const h = k.thick * H * (0.4 + 0.6 * ease(0, 0.3, t)) * (1 - 0.8 * ease(0.6, 1, t));
    for (let j = 0; j < across; j++) {
      const q = (2 * Math.PI * j) / across;
      const [c, z] = [Math.cos(q), Math.sin(q)];
      // round above, flat below, the edges bent down to the head
      const x = c * w;
      const y = z > 0 ? h * z ** 0.85 : 0.35 * h * z;
      const bend = (0.55 * (x * x)) / (0.42 * H);
      s.positions.push(...([0, 1, 2].map((d) => p[d] + side[d] * x + up[d] * (y - bend)) as Vec3));
      const g = o.shade * (0.62 + 0.38 * Math.max(0, z)) * (0.86 + 0.24 * ease(0.1, 0.8, t));
      colors.push(g, g, g, 1);
    }
  }
  const put = (f: number[]) => {
    s.faces.push(f);
    s.materials.push(0);
  };
  for (let i = 0; i < along; i++)
    for (let j = 0; j < across; j++) {
      const [a, b] = [first + i * across, first + (i + 1) * across];
      const q = (j + 1) % across;
      put([a + j, b + j, b + q, a + q]);
    }
  put(Array.from({ length: across }, (_, j) => first + j));
  put(Array.from({ length: across }, (_, j) => first + along * across + across - 1 - j));
}
