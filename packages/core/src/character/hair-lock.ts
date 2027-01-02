import type { Vec3 } from '../math/types';
import { cross3, dot3, normalize3 } from '../math/vec3';
import { fieldGradient } from '../generate/surface-nets';
import { headField } from './face';
import { ShapeField } from './field';
import { massOf, type BodyShape } from './shape';
import type { Surface } from './surface';
import { dressTube, type Ribbons, type TubeDress, type TubeRow } from './strand-cards';

/*
 * Locks of hair: tapering bodies with a ridge that run along a line over the head and hang off it.
 * A lock is drawn as a clump of strands that lie together at the root and part towards the tip, so
 * that the light breaks on them and the outline ends in points of different lengths.
 */

/** A number in 0…1 from integers: the same on every machine. */
export function chance(seed: number, n: number): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(n + 0x165667b1, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/** 0 → 1 between a and b, eased at both ends. */
export const ease = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * A place of a lock, in degrees and head heights. On the head: `a` round it (0 the front, 90 the
 * character's left, ±180 the back), `up` from the horizon through its middle to the crown, `lift` over the skin.
 * On the face: at `a` and the height `at` over the chin. Off the head: at `a`, `r` from its axis, `z` over the chin.
 */
export type LockPoint =
  | { a: number; up: number; lift?: number }
  | { a: number; at: number; lift?: number }
  | { a: number; r: number; z: number }
  | { p: Readonly<Vec3> };

export interface Lock {
  /** From the root to the tip. */
  path: readonly LockPoint[];
  /** Half its width where it is widest, and its thickness there (head heights). */
  width: number;
  thick: number;
  /** Width at the root and at the tip, shares of the widest. */
  root?: number;
  tip?: number;
  /** Where along it (0…1) it is widest. */
  belly?: number;
  /** Strands it is parted into, and how far they part at the tip (widths). */
  strands?: number;
  fan?: number;
  /** Winds round its line: radius (head heights) and turns. */
  curl?: { r: number; turns: number; phase?: number };
  /** Section: 1 a flat lock lying on the head, 0 a round one. */
  flat?: number;
  /** Brightness over the hair's own colour. */
  shade?: number;
  /** Chains of bones it swings with (character/chains.ts), and where along it that begins (0…1). */
  chain?: readonly { name: string; share: number }[];
  hold?: number;
  /** Material slot. */
  mat?: number;
  /** How its ribbons of strands lie where that differs from other locks (lengths in head heights). */
  dress?: Partial<TubeDress>;
}

/** What a vertex of the hair hangs on: the chains with their shares, the rest is the head's. */
export type HairHold = readonly { name: string; share: number }[] | null;

/** Hair as it is put together: a surface with a colour and a hold for each vertex. */
export interface HairSurface {
  surface: Surface;
  /** Linear RGBA per vertex. */
  colors: number[];
  holds: HairHold[];
  /**
   * Two numbers per vertex, the UV map of the hair: round a strand, and along it, from the root (1) to the
   * tip (0). What shines on hair runs along the second.
   */
  along?: number[];
  /** Normals of its own per vertex (0, 0, 0: as the faces give them): ribbons of strands have those of the head. */
  normals?: number[];
  /** Ribbons of strands that lie on it, for hair that is no sculpture (character/strand-cards.ts). */
  ribbons?: Ribbons;
  /** The sides are shaved: skin shines through the layer under the locks. */
  shaved?: boolean;
}

/** The head and the shoulders as hair lies on them. */
export class Scalp {
  readonly H: number;
  readonly chin: number;
  /** The middle of the head directions are measured from. */
  readonly O: Vec3;
  private readonly skin: ShapeField;
  private readonly skull = new ShapeField();

  constructor(
    shape: BodyShape,
    /** What else hair stays outside of (collars, scarves), with the room to it (m). */
    readonly clothes: readonly { field: ShapeField; gap: number }[] = [],
  ) {
    const m = shape.skeleton.face;
    this.H = m.H;
    this.chin = m.chin;
    this.O = [0, 0.03 * m.H, m.chin + 0.6 * m.H];
    this.skin = headField(shape, false);
    for (const b of shape.skull.slice(0, 2)) this.skull.add(massOf(b), b.k);
  }

  /** Direction away from the head; low on it more to the side than down. */
  out(p: Readonly<Vec3>): Vec3 {
    const n = fieldGradient(this.skull.value, p[0], p[1], p[2], 0.01 * this.H);
    n[2] *= n[2] < 0 ? 1 - 0.8 * ease(0.55, 0.3, (p[2] - this.chin) / this.H) : 1;
    return normalize3(n);
  }

  /** How far outside the skin and the clothes a place is (m). */
  over(p: Readonly<Vec3>, room = 0): number {
    let d = this.skin.near(p[0], p[1], p[2], 0.02 * this.H)(p[0], p[1], p[2]) - room;
    for (const c of this.clothes) d = Math.min(d, c.field.value(p[0], p[1], p[2]) - c.gap - 0.3 * room);
    return d;
  }

  /** A place moved out of the skin and the clothes until it has `gap` metres of room. */
  clear(p: Vec3, gap: number): Vec3 {
    let q = p;
    for (let i = 0; i < 4; i++) {
      const d = this.over(q, gap);
      if (d > -1e-4 * this.H) break;
      const g = fieldGradient((x, y, z) => this.over([x, y, z], gap), q[0], q[1], q[2], 0.01 * this.H);
      const l = Math.hypot(...g) || 1;
      q = [q[0] - (g[0] / l) * d, q[1] - (g[1] / l) * d, q[2] - (g[2] / l) * d];
    }
    return q;
  }

  /** The skin in a direction (degrees), `lift` head heights over it. */
  on(a: number, up: number, lift = 0): Vec3 {
    const [t, e] = [(a * Math.PI) / 180, (up * Math.PI) / 180];
    const d: Vec3 = [Math.cos(e) * Math.sin(t), -Math.cos(e) * Math.cos(t), Math.sin(e)];
    const { O, H } = this;
    // from outside inwards to the skin: the head is seen whole from its middle
    let s = 0.8 * H;
    for (let i = 0; i < 24; i++) {
      const v = this.skin.value(O[0] + d[0] * s, O[1] + d[1] * s, O[2] + d[2] * s);
      if (Math.abs(v) < 2e-4 * H) break;
      s -= 0.9 * v;
    }
    const p: Vec3 = [O[0] + d[0] * s, O[1] + d[1] * s, O[2] + d[2] * s];
    if (!lift) return p;
    const n = this.out(p);
    return [p[0] + n[0] * lift * H, p[1] + n[1] * lift * H, p[2] + n[2] * lift * H];
  }

  /** The skin at a height over the chin, seen from the side `a` degrees round the head's axis. */
  private atHeight(a: number, z: number, lift: number): Vec3 {
    const t = (a * Math.PI) / 180;
    const d: Vec3 = [Math.sin(t), -Math.cos(t), 0];
    const h = this.chin + z * this.H;
    let s = 0.75 * this.H;
    for (let i = 0; i < 24; i++) {
      const v = this.skin.value(d[0] * s, this.O[1] + d[1] * s, h);
      if (Math.abs(v) < 2e-4 * this.H) break;
      s -= 0.8 * v;
    }
    const p: Vec3 = [d[0] * s, this.O[1] + d[1] * s, h];
    const n = this.out(p);
    return [0, 1, 2].map((k) => p[k] + n[k] * lift * this.H) as Vec3;
  }

  place(k: LockPoint): Vec3 {
    if ('p' in k) return [k.p[0] * this.H, k.p[1] * this.H, this.chin + k.p[2] * this.H];
    if ('up' in k) return this.on(k.a, k.up, k.lift ?? 0.02);
    if ('at' in k) return this.atHeight(k.a, k.at, k.lift ?? 0.02);
    const t = (k.a * Math.PI) / 180;
    return [k.r * Math.sin(t) * this.H, this.O[1] - k.r * Math.cos(t) * this.H, this.chin + k.z * this.H];
  }
}

/** A smooth line through points, `t` 0…1 along it by its length. */
function lineThrough(points: readonly Vec3[]): (t: number) => Vec3 {
  const n = points.length;
  const len = [0];
  for (let i = 1; i < n; i++)
    len.push(len[i - 1] + Math.hypot(...([0, 1, 2].map((k) => points[i][k] - points[i - 1][k]) as Vec3)));
  const total = len[n - 1] || 1;
  // slopes over the length
  const m = points.map((p, i): Vec3 => {
    const [a, b] = [Math.max(0, i - 1), Math.min(n - 1, i + 1)];
    const d = len[b] - len[a] || 1;
    return [0, 1, 2].map((k) => (points[b][k] - points[a][k]) / d) as Vec3;
  });
  return (t) => {
    const s = Math.min(1, Math.max(0, t)) * total;
    let i = 0;
    while (i + 2 < n && len[i + 1] < s) i++;
    const h = len[i + 1] - len[i] || 1;
    const u = (s - len[i]) / h;
    const [u2, u3] = [u * u, u * u * u];
    return [0, 1, 2].map(
      (k) =>
        points[i][k] * (2 * u3 - 3 * u2 + 1) +
        m[i][k] * h * (u3 - 2 * u2 + u) +
        points[i + 1][k] * (3 * u2 - 2 * u3) +
        m[i + 1][k] * h * (u3 - u2),
    ) as Vec3;
  };
}

export interface LockGrain {
  /** Vertices round a strand, and rows along a head height. */
  across: number;
  along: number;
}

const liftOf = (k: LockPoint): number => ('up' in k || 'at' in k ? (k.lift ?? 0.02) : 0.02);

/** A place on the line of a lock with its frame: along it, across it, away from the head. */
export interface LinePlace {
  p: Vec3;
  dir: Vec3;
  side: Vec3;
  up: Vec3;
}

/** The line through a lock's points, outside the skin and the clothes; `rowsFor` gives the rows for its length. */
export function lockLine(
  scalp: Scalp,
  path: readonly LockPoint[],
  rowsFor: (length: number) => number,
): LinePlace[] {
  const { H } = scalp;
  const points = path.map((p) => scalp.place(p));
  const line = lineThrough(points);
  const gaps = path.map(liftOf);
  let long = 0;
  for (let i = 1; i < points.length; i++)
    long += Math.hypot(...([0, 1, 2].map((d) => points[i][d] - points[i - 1][d]) as Vec3));
  const rows = rowsFor(long);
  const mids: LinePlace[] = [];
  const at = Array.from({ length: rows + 1 }, (_, i) => {
    const t = i / rows;
    const g = t * (gaps.length - 1);
    const j = Math.min(gaps.length - 2, Math.floor(g));
    const gap = gaps[j] + (gaps[j + 1] - gaps[j]) * (g - j);
    return scalp.clear(line(t), 0.9 * gap * H);
  });
  for (let i = 0; i <= rows; i++) {
    const [a, b] = [at[Math.max(0, i - 1)], at[Math.min(rows, i + 1)]];
    const dir = normalize3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const n = scalp.out(at[i]);
    let c = dot3(n, dir);
    let up: Vec3 = [n[0] - dir[0] * c, n[1] - dir[1] * c, n[2] - dir[2] * c];
    // a lock that stands off the head keeps the side it began with
    const sure = ease(0.15, 0.6, Math.hypot(...up));
    const last: Vec3 = i ? mids[i - 1].up : [0, 1, 0.2];
    c = dot3(last, dir);
    up = normalize3([0, 1, 2].map((d) => up[d] * sure + (last[d] - dir[d] * c) * (1 - sure)) as Vec3);
    mids.push({ p: at[i], dir, side: normalize3(cross3(dir, up)), up });
  }
  return mids;
}

/** Adds a lock to the hair. With `rootAt`, `roots` gets the place of the skin each vertex moves with. */
export function addLock(
  h: HairSurface & { roots?: Vec3[] },
  scalp: Scalp,
  k: Lock,
  grain: LockGrain,
  rootAt?: (p: Readonly<Vec3>) => Vec3,
): void {
  const { H } = scalp;
  const turns = k.curl?.turns ?? 0;
  const mids = lockLine(scalp, k.path, (long) =>
    Math.max(6, Math.min(48, Math.round((grain.along * long) / H + 5 * turns))),
  );
  const rows = mids.length - 1;
  const roots = rootAt ? mids.map((m) => rootAt(m.p)) : null;
  const strands = k.strands ?? 3;
  const fan = k.fan ?? 0.2;
  const w0 = k.width * H;

  const s = h.surface;
  const flat = k.flat ?? 1;
  const belly = k.belly ?? 0.45;
  const [root, tip] = [k.root ?? 0.45, k.tip ?? 0.04];
  const wide = (t: number): number =>
    t < belly
      ? root + (1 - root) * ease(0, 1, t / belly)
      : tip + (1 - tip) * (1 - ((t - belly) / (1 - belly)) ** 2.3);
  const bright = k.shade ?? 1;
  const across = grain.across;
  // (under ribbons of strands it is the dark one sees between them)
  const { ribbons } = h;
  const [slim, low, dim] = ribbons ? [0.72, 0.62, 0.55] : [1, 1, 1];
  for (let q = 0; q < strands; q++) {
    // the middle strand lies on top and is the longest; the others lie beside it
    const o = strands === 1 ? 0 : (2 * q) / (strands - 1) - 1;
    const own = strands === 1 ? 1 : 0.66;
    const end = strands === 1 ? 1 : 1 - 0.17 * Math.abs(o) - 0.05 * (q % 2);
    const first = s.positions.length / 3;
    const tube: TubeRow[] = [];
    /** A slice of the strand; `cut`: how much of its length is asked for. */
    const slice = (i: number, cut: number) => {
      const s = (i / rows) * cut;
      const t = s * end;
      const g = t * rows;
      const j = Math.min(rows - 1, Math.floor(g));
      const u = g - j;
      const mix = (f: (m: (typeof mids)[number]) => Vec3): Vec3 =>
        [0, 1, 2].map((d) => f(mids[j])[d] * (1 - u) + f(mids[j + 1])[d] * u) as Vec3;
      const p = mix((m) => m.p);
      const side = normalize3(mix((m) => m.side));
      const up = normalize3(mix((m) => m.up));
      const w = w0 * wide(s);
      // beside the middle one, further apart towards the tip
      let shift = o * (0.52 * w + fan * w0 * ease(0.45, 1, t));
      let lift = -0.35 * Math.abs(o) * k.thick * H * ease(0, 0.4, t);
      if (k.curl) {
        const phase = 2 * Math.PI * (turns * t + (k.curl.phase ?? 0) + 0.33 * q);
        const r = k.curl.r * H * ease(0, 0.25, t);
        shift += r * Math.cos(phase);
        lift += r * (1 + Math.sin(phase));
      }
      const half = own * w;
      // thin at the tip as it is narrow
      const point = i === rows ? 0.35 : Math.min(1, 0.25 + 2.5 * wide(s));
      const high = k.thick * H * (0.35 + 0.65 * wide(s)) * point * (strands === 1 ? 1 : 0.85);
      const swing = k.chain ? ease(k.hold ?? 0.3, 1, t) : 0;
      const hold = swing > 0 ? k.chain!.map((x) => ({ name: x.name, share: x.share * swing })) : null;
      const root = roots?.[Math.min(rows, Math.round(g))];
      return { t, p, side, up, shift, lift, half, high, hold, root };
    };
    for (let i = 0; i <= rows; i++) {
      if (ribbons) {
        const { p, side, up, shift, lift, half, high, hold, root } = slice(i, 1);
        const bend = (flat * 0.5 * shift * shift) / (0.45 * H);
        const at = [0, 1, 2].map((d) => p[d] + side[d] * shift + up[d] * (lift - bend)) as Vec3;
        tube.push({ t: i / rows, p: at, side, up, half, high, hold, ...(root && { root }) });
      }
      // (under ribbons the body ends before the hairs do: else it would stand out as a spike)
      const { t, p, side, up, shift, lift, half, high, hold, root } = slice(i, ribbons ? 0.84 : 1);
      for (let e = 0; e < across; e++) {
        const f = (2 * Math.PI * e) / across;
        const [c, z] = [Math.cos(f), Math.sin(f)];
        const x =
          shift + c * half * slim * (ribbons ? ease(-0.12, 0.2, t) * (1 - 0.85 * ease(0.5, 0.82, t)) : 1);
        const y = lift + low * (z > 0 ? high * z ** 0.8 : (0.3 + 0.7 * (1 - flat)) * high * z);
        // its edges follow the curve of the head
        const bend = (flat * 0.5 * (x * x)) / (0.45 * H);
        for (let d = 0; d < 3; d++) s.positions.push(p[d] + side[d] * x + up[d] * (y - bend));
        const deep = strands === 1 ? 1 : 1 - 0.1 * Math.abs(o);
        const v = bright * deep * (0.66 + 0.34 * Math.max(0, z)) * (0.8 + 0.3 * ease(0.05, 0.8, t)) * dim;
        h.colors.push(v, v, v, 1);
        h.along?.push((q + e / across) / strands, 1 - t);
        if (root) h.roots!.push(root);
        h.holds.push(hold);
      }
    }
    if (ribbons)
      dressTube(ribbons, tube, {
        count: 7,
        round: 0.5 + 0.5 * (1 - flat),
        half: Math.max(0.42 * own * w0, 0.013 * H),
        over: 0.06,
        part: 0.5 * (1 + fan),
        stray: 1.2,
        away: 0.06 * H,
        shade: bright * (strands === 1 ? 1 : 1 - 0.08 * Math.abs(o)),
        roots: 0.4,
        clear: (x, gap) => scalp.clear(x, gap),
        gap: 0.006 * H,
        ...dressOf(k, H),
      });
    const put = (f: number[]) => {
      s.faces.push(f);
      s.materials.push(k.mat ?? 0);
    };
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < across; j++) {
        const [a, b] = [first + i * across, first + (i + 1) * across];
        const r = (j + 1) % across;
        put([a + j, b + j, b + r, a + r]);
      }
    put(Array.from({ length: across }, (_, j) => first + j));
    put(Array.from({ length: across }, (_, j) => first + rows * across + across - 1 - j));
  }
}

const dressOf = (k: Lock, H: number): Partial<TubeDress> =>
  k.dress
    ? {
        ...k.dress,
        ...(k.dress.half !== undefined && { half: k.dress.half * H }),
        ...(k.dress.away !== undefined && { away: k.dress.away * H }),
      }
    : {};

/** What a hat does to the hair: how far a place lies under it (m, negative outside) and the room it leaves. */
export interface HatRoom {
  under: (p: Readonly<Vec3>) => number;
  room: number;
}
