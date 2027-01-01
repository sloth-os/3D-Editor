import type { Vec2, Vec3 } from '../math/types';
import type { SkyClouds, WorldSettings } from '../doc/types';
import { clampNum, smoothstep } from '../generate/builder';
import { GradientNoise } from '../generate/noise';
import { Rng } from '../generate/random';
import { prepareSky, sampleSkyModel } from '../render/sky';
import { hexLinear } from './palette';
import type { SetToken } from './palette';
import type { Shape } from './shape';
import { SET_PROPS, buildProp, fitProp } from './props';
import { Site, dist, lineAt, lineLength, type GroundPaint } from './site';
import type {
  SetLamp,
  SetLayer,
  SetPiece,
  SetScatter,
  SetPart,
  SetSpot,
  SetSurface,
  SetWater,
  SetWay,
  TokenSwap,
} from './types';

/*
 * What every kind of set is planned with: the lists of the plan, and the moves of a set designer that
 * all kinds share: place a prop on the ground, strew plants in layers, keep the view of a camera free,
 * put hills on the horizon, light a place.
 */

const TAU = Math.PI * 2;

/** The turn about Z that makes something at `from` face `to` (a model's front is −Y). */
export function facing(from: Readonly<Vec2> | Readonly<Vec3>, to: Readonly<Vec2> | Readonly<Vec3>): number {
  return Math.atan2(to[0] - from[0], -(to[1] - from[1]));
}

/** Euler rotation of a camera at `eye` that looks at `look` with a level horizon. */
export function cameraRotation(eye: Readonly<Vec3>, look: Readonly<Vec3>): Vec3 {
  const d: Vec3 = [look[0] - eye[0], look[1] - eye[1], look[2] - eye[2]];
  const flat = Math.hypot(d[0], d[1]);
  return [Math.atan2(flat, -d[2]), 0, flat > 1e-9 ? Math.atan2(-d[0], d[1]) : 0];
}

export interface PieceOptions {
  layer?: SetLayer;
  label?: string;
  yaw?: number;
  scale?: number | Vec3;
  tokens?: TokenSwap;
  tilt?: readonly [number, number];
  /** Height of its foot; default: the lowest ground under its foot. */
  z?: number;
  /** Radius of its foot, for the ground it stands on (m). */
  foot?: number;
  /** How far it is sunk into the ground (m). */
  sink?: number;
  /** Radius that stays free of other things around it; false: nothing is kept. */
  solid?: number | false | { half: Vec2; round?: boolean };
  /** Height of what is kept free (default 1). */
  height?: number;
  /** Key of the piece it hangs from. */
  on?: string;
}

export class Planner {
  readonly surfaces: SetSurface[] = [];
  readonly pieces: SetPiece[] = [];
  readonly scatters: SetScatter[] = [];
  readonly lamps: SetLamp[] = [];
  readonly spots: SetSpot[] = [];
  readonly parts: SetPart[] = [];
  readonly waters: SetWater[] = [];
  readonly warnings: string[] = [];
  /** The clouds over the place: part of its sky. */
  clouds: SkyClouds | null = null;
  private readonly names = new Map<string, number>();

  constructor(
    readonly seed: number,
    readonly site: Site | null = null,
  ) {}

  rng(salt: number): Rng {
    return new Rng(this.seed, salt);
  }

  /** A key of the set: `base`, then `base_2`, `base_3` … */
  key(base: string): string {
    const n = (this.names.get(base) ?? 0) + 1;
    this.names.set(base, n);
    return n === 1 ? base : `${base}_${n}`;
  }

  private spotName(base: string): string {
    let n = base;
    for (let i = 2; this.spots.some((s) => s.name === n); i++) n = `${base}_${i}`;
    return n;
  }

  /** Height of the ground (0 without a site). */
  ground(x: number, y: number): number {
    return this.site ? this.site.height(x, y) : 0;
  }

  /** Puts a prop on the ground at x, y. */
  put(
    key: string,
    model: string,
    params: Record<string, unknown>,
    x: number,
    y: number,
    o: PieceOptions = {},
  ): SetPiece {
    const foot = o.foot ?? 0;
    const z =
      o.z ??
      (this.site ? (foot > 0 ? this.site.lowest(x, y, foot) : this.site.height(x, y)) : 0) - (o.sink ?? 0);
    const k = this.key(key);
    const piece: SetPiece = {
      key: k,
      label: o.label ?? titleOf(k),
      layer: o.layer ?? 'dressing',
      model,
      params: fitProp(model, params),
      at: [x, y, z],
      yaw: o.yaw ?? 0,
      scale: o.scale ?? 1,
      ...(o.tokens ? { tokens: o.tokens } : {}),
      ...(o.tilt ? { tilt: o.tilt } : {}),
      ...(o.on ? { on: o.on } : {}),
    };
    this.pieces.push(piece);
    if (this.site && o.solid !== false && o.solid !== undefined) {
      const s = o.solid;
      this.site.addSolid(
        typeof s === 'number'
          ? { key: k, at: [x, y], half: [s, s], yaw: 0, round: true, height: o.height ?? 1 }
          : {
              key: k,
              at: [x, y],
              half: s.half,
              yaw: piece.yaw,
              round: s.round ?? false,
              height: o.height ?? 1,
            },
      );
    }
    return piece;
  }

  /** Copies of a prop at many points of the ground. */
  scatter(
    key: string,
    model: string,
    params: Record<string, unknown>,
    points: readonly Vec2[],
    o: {
      label?: string;
      layer?: 'scatter' | 'backdrop';
      size?: number;
      size_random?: number;
      tokens?: TokenSwap;
      sink?: number;
      foot?: number;
      z?: number;
    } = {},
  ): void {
    if (!points.length) return;
    const k = this.key(key);
    const flat: number[] = [];
    for (const [x, y] of points) {
      const z = o.z ?? (this.site ? (o.foot ? this.site.lowest(x, y, o.foot) : this.site.height(x, y)) : 0);
      flat.push(round(x, 1e3), round(y, 1e3), round(z - (o.sink ?? 0), 1e3));
    }
    this.scatters.push({
      key: k,
      label: o.label ?? titleOf(k),
      layer: o.layer ?? 'scatter',
      model,
      params: fitProp(model, params),
      points: flat,
      size: o.size ?? 1,
      size_random: o.size_random ?? 0.35,
      seed: this.scatters.length + 1,
      ...(o.tokens ? { tokens: o.tokens } : {}),
    });
  }

  /** The same points shared out over several variants of a prop. */
  scatterMix(
    key: string,
    variants: readonly {
      model: string;
      params: Record<string, unknown>;
      tokens?: TokenSwap;
      size?: number;
    }[],
    points: readonly Vec2[],
    o: Omit<Parameters<Planner['scatter']>[4] & object, 'tokens'> = {},
  ): void {
    const lists: Vec2[][] = variants.map(() => []);
    points.forEach((p, i) => lists[i % variants.length].push(p));
    variants.forEach((v, i) =>
      this.scatter(key, v.model, v.params, lists[i], {
        ...o,
        tokens: v.tokens,
        size: (o.size ?? 1) * (v.size ?? 1),
      }),
    );
  }

  /** A surface of the set from a shape: its shades, its smooth and flat faces, its slots by token. */
  shape(o: {
    key: string;
    label: string;
    layer?: SetLayer;
    shape: Shape;
    slots: readonly SetToken[];
    /** Seen from its front only. */
    one_sided?: boolean;
  }): SetSurface {
    const b = o.shape;
    const used = [...new Set(b.faceMats)].sort((x, y) => x - y);
    const shades: number[] = [];
    const opacity: number[] = [];
    for (let i = 0; i < b.vertexCount; i++) {
      for (let k = 0; k < 3; k++) shades.push(clampNum(b.shades[i * 4 + k], 0, 1));
      opacity.push(b.shades[i * 4 + 3]);
    }
    const s: SetSurface = {
      key: this.key(o.key),
      label: o.label,
      layer: o.layer ?? 'structures',
      positions: b.positions.map((v) => round(v, 1e5)),
      faces: b.faces.map((f) => [...f]),
      face_slots: b.faceMats.map((m) => used.indexOf(m)),
      slots: used.map((m) => o.slots[m]),
      shades,
      smooth: true,
      flat: b.faceSmooth.map((v) => !v),
      ...(opacity.some((v) => v < 1) ? { opacity } : {}),
      ...(o.one_sided ? { one_sided: true } : {}),
    };
    this.surfaces.push(s);
    return s;
  }

  // ------------------------------------------------------------- places

  /** A free place on the ground for an actor. */
  mark(
    name: string,
    x: number,
    y: number,
    o: { yaw?: number; radius?: number; z?: number; note: string; on?: string },
  ): SetSpot {
    const spot: SetSpot = {
      name: this.spotName(name),
      kind: 'mark',
      at: [x, y, o.z ?? this.ground(x, y)],
      yaw: o.yaw ?? 0,
      radius: o.radius ?? 0.9,
      note: o.note,
      ...(o.on ? { on: o.on } : {}),
    };
    this.spots.push(spot);
    this.site?.keepFree({ at: [x, y], radius: spot.radius!, above: 0.32 });
    return spot;
  }

  /** Names a part of a larger piece, `radius` metres round its middle, for scripts that speak of it. */
  part(label: string, at: Readonly<Vec3>, radius: number): void {
    const key = this.key(`part_${label.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`);
    this.parts.push({ key, label, at: [...at], radius });
  }

  /** Marks for the places a prop has: its seats, its deck. They move with it. */
  placesOf(piece: SetPiece): void {
    const k = typeof piece.scale === 'number' ? piece.scale : piece.scale[0];
    const [c, s] = [Math.cos(piece.yaw), Math.sin(piece.yaw)];
    for (const q of SET_PROPS.get(piece.model)?.places?.(
      SET_PROPS.get(piece.model)!.schema.parse(piece.params),
    ) ?? [])
      this.mark(
        q.name,
        piece.at[0] + (q.at[0] * c - q.at[1] * s) * k,
        piece.at[1] + (q.at[0] * s + q.at[1] * c) * k,
        {
          yaw: q.yaw + piece.yaw,
          radius: q.radius,
          z: piece.at[2] + q.at[2] * k,
          note: q.note,
          on: piece.key,
        },
      );
  }

  /**
   * A place with a good view. The wedge between it and what it looks at is kept free of anything
   * taller than `above`; what frames the picture stands beside the wedge.
   */
  camera(
    name: string,
    at: Readonly<Vec3>,
    look: Readonly<Vec3>,
    o: {
      shot: NonNullable<SetSpot['shot']>;
      lens: number;
      note: string;
      /** Share of the picture's half width that stays free (default 0.55). */
      free?: number;
      /** How far the wedge reaches: a share of the way to the target (default 1). */
      reach?: number;
    },
  ): SetSpot {
    const spot: SetSpot = {
      name: this.spotName(name),
      kind: 'camera',
      at: [...at],
      yaw: facing(at, look),
      look: [...look],
      lens: o.lens,
      shot: o.shot,
      note: o.note,
    };
    this.spots.push(spot);
    const d = Math.hypot(look[0] - at[0], look[1] - at[1]);
    const eye = at[2] - this.ground(at[0], at[1]);
    const aim = Math.max(0, look[2] - this.ground(look[0], look[1]));
    const above = Math.min(0.55, eye * 0.45);
    this.site?.keepFree({
      at: [at[0], at[1]],
      // up in the air the crowns of the trees are near
      radius: eye > 4 ? 3 : 1.1,
      above,
      rise: Math.max(0, clampNum(aim * 0.4, 0.4, 1.3) - above),
      dir: d > 0 ? [(look[0] - at[0]) / d, (look[1] - at[1]) / d] : [0, 1],
      half_angle: Math.atan(18 / o.lens) * (o.free ?? 0.55),
      length: d * (o.reach ?? 1),
    });
    return spot;
  }

  // ------------------------------------------------------------- horizon

  /**
   * Hills or mountains on the horizon: a strip that stands around the set (or over a part of it) with a
   * crest of noise, its foot hazier than its crest.
   */
  ridge(o: {
    key: string;
    label: string;
    token: SetToken;
    /** Distance of the strip from the middle, and how deep it goes behind its foot (m). */
    distance: number;
    depth: number;
    height: number;
    /** Length of the waves of its crest (m), and how sharp its peaks are (0 round, 1 rocky). */
    wave: number;
    sharp: number;
    /** Middle and half of the arc it covers, radians about Z from +Y; default all around. */
    arc?: readonly [number, number];
    base?: number;
    salt: number;
    /** Snow above this share of the height. */
    snow?: number;
    /** Shade of the crest against the foot (default 0.72). */
    crest?: number;
    segments?: number;
  }): void {
    const noise = new GradientNoise(this.rng(o.salt).int(0, 1 << 20));
    const full = !o.arc;
    const [mid, half] = o.arc ?? [0, Math.PI];
    const n = o.segments ?? Math.max(24, Math.min(220, Math.round((2 * half * o.distance) / (o.wave / 7))));
    const rows = 7;
    const positions: number[] = [];
    const shades: number[] = [];
    const faces: number[][] = [];
    const slotsOf: number[] = [];
    const R = o.distance / o.wave;
    const heights: number[] = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const a = mid - half + 2 * half * u;
      const p: Vec2 = [Math.cos(a) * R, Math.sin(a) * R];
      const soft = 0.5 + 0.5 * noise.fractal(p[0], p[1], 1.5, { octaves: 3 });
      const rocky = 1 - Math.abs(noise.fractal(p[0] * 0.8, p[1] * 0.8, 7.5, { octaves: 4 })) * 1.7;
      const crest = clampNum(soft + (rocky - soft) * o.sharp, 0.06, 1);
      // an open strip sinks towards its ends
      const end = full ? 1 : smoothstep(0, 0.22, u) * smoothstep(0, 0.22, 1 - u);
      heights.push(o.height * crest * (0.25 + 0.75 * end) * (full ? 1 : 0.35 + 0.65 * end));
    }
    if (full) heights[n] = heights[0];
    for (let j = 0; j < rows; j++) {
      const t = j / (rows - 1);
      for (let i = 0; i <= n; i++) {
        const a = mid - half + (2 * half * (full && i === n ? 0 : i)) / n;
        const h = heights[i];
        // ribs run down from the crest
        const rib =
          noise.noise3(Math.cos(a) * R * 3.1, Math.sin(a) * R * 3.1, t * 1.2 + 20) * (1 - t) * o.sharp;
        const d = o.distance + o.depth * Math.pow(t, 0.85) * (1 + 0.45 * rib);
        const z = (o.base ?? 0) - 1.5 + (h + 1.5) * Math.pow(t, 0.9) * (1 + 0.16 * rib * (1 - t));
        positions.push(Math.sin(a) * d, Math.cos(a) * d, z);
        const c = 1 - (1 - (o.crest ?? 0.72)) * Math.pow(t, 0.8);
        const s = clampNum(c * (1 + 0.12 * rib + 0.06 * noise.noise3(i * 0.31, j * 0.9, 3)), 0, 1);
        shades.push(s, s, s);
      }
    }
    const W = n + 1;
    for (let j = 0; j + 1 < rows; j++)
      for (let i = 0; i < n; i++) {
        const a = j * W + i;
        faces.push([a, a + W, a + W + 1, a + 1]);
        const z = (positions[(a + W) * 3 + 2] - (o.base ?? 0)) / o.height;
        const wild = 0.09 * noise.noise3(i * 0.42, j * 1.7, 9);
        slotsOf.push(o.snow !== undefined && z + wild > o.snow ? 1 : 0);
      }
    this.surfaces.push({
      key: this.key(o.key),
      label: o.label,
      layer: 'backdrop',
      positions,
      faces,
      face_slots: slotsOf,
      slots: o.snow !== undefined ? [o.token, 'snow'] : [o.token],
      shades,
      smooth: o.sharp < 0.5,
      one_sided: false,
    });
  }

  /** A strip of water along a way, on its bed. */
  water(o: {
    key: string;
    label: string;
    way: SetWay;
    level: (t: number) => number;
    width: number;
    reach?: number;
  }): void {
    const line = o.way.points;
    const n = line.length;
    const across = 4;
    const positions: number[] = [];
    const shades: number[] = [];
    const faces: number[][] = [];
    const noise = new GradientNoise(this.rng(0x7761).int(0, 1 << 20));
    for (let i = 0; i < n; i++) {
      const a = line[Math.max(0, i - 1)];
      const b = line[Math.min(n - 1, i + 1)];
      const l = dist(a, b) || 1;
      const side: Vec2 = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
      for (let k = 0; k <= across; k++) {
        const u = (k / across) * 2 - 1;
        const x = line[i][0] + side[0] * u * o.width * 0.5;
        const y = line[i][1] + side[1] * u * o.width * 0.5;
        const ripple = 0.012 * Math.min(1, o.width / 3) * noise.noise3(x * 1.4, y * 1.4, 2);
        positions.push(x, y, o.level(i / (n - 1)) + ripple);
        const s = clampNum(0.72 + 0.28 * Math.abs(u) ** 1.5 + 0.08 * noise.noise3(x * 0.8, y * 0.8, 6), 0, 1);
        shades.push(s, s, s);
      }
    }
    const W = across + 1;
    for (let i = 0; i + 1 < n; i++)
      for (let k = 0; k < across; k++) {
        const a = i * W + k;
        faces.push([a, a + W, a + W + 1, a + 1]);
      }
    // seen from above, whichever way the line runs
    const area = signedArea(positions, faces[0]);
    if (area < 0) for (const f of faces) f.reverse();
    this.surfaces.push({
      key: this.key(o.key),
      label: o.label,
      layer: 'ground',
      positions,
      faces,
      face_slots: faces.map(() => 0),
      slots: ['water'],
      shades,
      smooth: true,
    });
  }

  /** A lamp of the set at a place, warm unless told otherwise. */
  lamp(
    o: Omit<SetLamp, 'type' | 'rotation' | 'color'> & {
      type?: SetLamp['type'];
      rotation?: Vec3;
      color: string;
    },
  ): void {
    this.lamps.push({
      ...o,
      key: this.key(o.key),
      type: o.type ?? 'POINT',
      rotation: o.rotation ?? [0, 0, 0],
      color: hexLinear(o.color),
    });
  }

  /**
   * Cobbles along a street and in rings over a square: stones with their own shade, laid in rows across
   * the way, with a kerb of long stones.
   */
  cobbles(o: {
    key: string;
    label: string;
    line: readonly Vec2[];
    width: number;
    from: number;
    to: number;
    disc: { at: Vec2; r: number } | null;
    snow: boolean;
    wear: number;
  }): void {
    const site = this.site!;
    const rng = this.rng(0x636f);
    const positions: number[] = [];
    const shades: number[] = [];
    const faces: number[][] = [];
    const slots: number[] = [];
    const stone = (q: Vec2[], lift: number, slot: number, shade: number, fine: boolean): void => {
      const mx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4;
      const my = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
      const n = positions.length / 3;
      if (!fine) {
        for (const p of q) {
          positions.push(p[0], p[1], site.height(p[0], p[1]) + lift);
          shades.push(shade * 0.94, shade * 0.94, shade * 0.94);
        }
        faces.push([n, n + 1, n + 2, n + 3]);
        slots.push(slot);
        return;
      }
      for (const p of q) {
        positions.push(p[0], p[1], site.height(p[0], p[1]) + 0.002);
        shades.push(shade * 0.5, shade * 0.5, shade * 0.5);
      }
      for (const p of q) {
        const x = mx + (p[0] - mx) * 0.74;
        const y = my + (p[1] - my) * 0.74;
        positions.push(x, y, site.height(x, y) + lift);
        shades.push(shade, shade, shade);
      }
      faces.push([n + 4, n + 5, n + 6, n + 7]);
      slots.push(slot);
      for (let k = 0; k < 4; k++) {
        const m = (k + 1) % 4;
        faces.push([n + k, n + m, n + 4 + m, n + 4 + k]);
        slots.push(slot);
      }
    };
    /** Snow lies where nobody walks: towards the edges, in drifts. */
    const white = (x: number, y: number, edge: number): boolean =>
      o.snow && smoothstep(1.6, 0.2, edge) * 0.8 + site.patch(x, y, 2.4, 31) * 0.55 > 0.62;
    const total = lineLength(o.line);
    const row = 0.25;
    const across = Math.max(4, Math.round(o.width / 0.23));
    const rows = Math.floor((total * (o.to - o.from)) / row);
    const frame = (d: number): { p: Vec2; n: Vec2 } => {
      const { p, dir } = lineAt(o.line, clampNum(d / total, 0, 1));
      return { p, n: [dir[1], -dir[0]] };
    };
    const inDisc = (x: number, y: number): boolean =>
      o.disc !== null && dist([x, y], o.disc.at) < o.disc.r + 0.05;
    for (let r = 0; r < rows; r++) {
      const d0 = o.from * total + r * row;
      const a = frame(d0);
      const c = frame(d0 + row);
      const fine = Math.max(Math.abs(a.p[0]) / site.half[0], Math.abs(a.p[1]) / site.half[1]) < 1.02;
      const shift = r % 2 ? 0.5 : 0;
      for (let i = 0; i < across; i++) {
        const u0 = ((i + shift * 0.6 + 0.04 * rng.spread(1)) / across - 0.5) * o.width;
        const u1 = Math.min(o.width / 2, ((i + 1 + shift * 0.6) / across - 0.5) * o.width - 0.012);
        if (u1 - u0 < 0.05) continue;
        // rows bow a little towards the front
        const bow = (u: number) => 0.18 * (1 - (2 * u) / o.width) * (1 + (2 * u) / o.width);
        const f = (e: { p: Vec2; n: Vec2 }, u: number, k: number): Vec2 => [
          e.p[0] + e.n[0] * u + e.n[1] * (bow(u) + k),
          e.p[1] + e.n[1] * u - e.n[0] * (bow(u) + k),
        ];
        const q = [f(a, u1, -0.006), f(a, u0, -0.006), f(c, u0, 0.006), f(c, u1, 0.006)];
        if (area2(q) < 0) q.reverse();
        const mx = (q[0][0] + q[2][0]) / 2;
        const my = (q[0][1] + q[2][1]) / 2;
        if (inDisc(mx, my)) continue;
        const snow = white(mx, my, o.width / 2 - Math.abs((u0 + u1) / 2));
        const rut = 1 - 0.12 * Math.exp(-(((Math.abs((u0 + u1) / 2) - 0.75) / 0.3) ** 2));
        stone(q, 0.03 + 0.014 * rng.next(), snow ? 1 : 0, snow ? 1 : rng.range(0.66, 1) * rut, fine);
      }
    }
    // the kerb
    const kerbs = Math.floor((total * (o.to - o.from)) / 0.7);
    for (let i = 0; i < kerbs; i++)
      for (const side of [-1, 1]) {
        const a = frame(o.from * total + i * 0.7 + 0.01);
        const c = frame(o.from * total + (i + 1) * 0.7 - 0.01);
        const f = (e: { p: Vec2; n: Vec2 }, u: number): Vec2 => [
          e.p[0] + e.n[0] * side * u,
          e.p[1] + e.n[1] * side * u,
        ];
        const h = o.width / 2;
        const q = [f(a, h - 0.02), f(a, h + 0.26), f(c, h + 0.26), f(c, h - 0.02)];
        if (area2(q) < 0) q.reverse();
        if (inDisc((q[0][0] + q[2][0]) / 2, (q[0][1] + q[2][1]) / 2)) continue;
        stone(q, 0.075, o.snow && rng.chance(0.7) ? 1 : 2, rng.range(0.8, 1), true);
      }
    if (o.disc) {
      const { at, r } = o.disc;
      const rings = Math.round(r / 0.27);
      for (let j = 0; j < rings; j++) {
        const r0 = (r * j) / rings;
        const r1 = (r * (j + 1)) / rings - 0.012;
        const n = Math.max(5, Math.round((TAU * (r0 + r1)) / 2 / 0.26));
        const band = j % 9 === 0 && j > 0;
        for (let i = 0; i < n; i++) {
          const a0 = (TAU * (i + (j % 2) * 0.5)) / n;
          const a1 = (TAU * (i + 0.95 + (j % 2) * 0.5)) / n;
          const P = (q: number, a: number): Vec2 => [at[0] + Math.cos(a) * q, at[1] + Math.sin(a) * q];
          const q = [P(r0, a0), P(r1, a0), P(r1, a1), P(r0, a1)];
          const m = P((r0 + r1) / 2, (a0 + a1) / 2);
          const snow = white(m[0], m[1], r - r0);
          stone(q, 0.03 + 0.014 * rng.next(), snow ? 1 : band ? 2 : 0, snow ? 1 : rng.range(0.66, 1), true);
        }
      }
    }
    this.surfaces.push({
      key: this.key(o.key),
      label: o.label,
      layer: 'ground',
      positions,
      faces,
      face_slots: slots,
      slots: ['cobble', 'snow', 'stone'],
      shades,
      smooth: false,
    });
  }

  /** Adds the ground of the site, painted. Returns the lightest colour of the paints (the material's). */
  addGround(
    palette: Record<string, string>,
    paints: readonly GroundPaint[],
    shade?: (x: number, y: number) => number,
    skip?: (x: number, y: number) => boolean,
    broken?: (x: number, y: number) => boolean,
  ): [number, number, number] {
    const { surface, base } = this.site!.surface({
      key: 'ground',
      label: 'Ground',
      paints,
      color: (t) => hexLinear(palette[t]),
      shade,
      skip,
      broken,
    });
    this.surfaces.push(surface);
    this.key('ground');
    return base;
  }
}

/** Twice the area of a quad seen from above (positive: counter-clockwise). */
const area2 = (q: readonly Vec2[]): number =>
  q.reduce((a, p, i) => a + p[0] * q[(i + 1) % q.length][1] - p[1] * q[(i + 1) % q.length][0], 0);

function signedArea(p: readonly number[], f: readonly number[]): number {
  let a = 0;
  for (let i = 0; i < f.length; i++) {
    const u = f[i] * 3;
    const v = f[(i + 1) % f.length] * 3;
    a += p[u] * p[v + 1] - p[v] * p[u + 1];
  }
  return a;
}

const round = (v: number, k: number): number => Math.round(v * k) / k;

/** 'street_lamp_2' → 'Street Lamp 2'. */
export function titleOf(key: string): string {
  return key
    .split(/[_\s]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** Half size of a prop on the ground (m), of its built shape. */
export function footprint(
  model: string,
  params: Record<string, unknown>,
): { half: Vec2; mid: Vec2; height: number } {
  const b = buildProp(model, fitProp(model, params));
  return {
    half: [(b.max[0] - b.min[0]) / 2, (b.max[1] - b.min[1]) / 2],
    mid: [(b.max[0] + b.min[0]) / 2, (b.max[1] + b.min[1]) / 2],
    height: b.max[2],
  };
}

// ---------------------------------------------------------------- light

export const SEASONS = ['SPRING', 'SUMMER', 'AUTUMN', 'WINTER'] as const;
export type Season = (typeof SEASONS)[number];

/** Density of the mist per metre for an amount between 0 (clear) and 1 (thick fog). */
export function mistDensity(amount: number): number {
  return amount <= 0 ? 0 : 0.0012 + 0.03 * Math.pow(amount, 1.6);
}

/** A sun below this height (degrees) is seen as large as it feels: as large as it is, it is a dot in the picture. */
const LOW_SUN = 16;
const LOW_DISC = 2.4;

/** Daylight for a set: the sky, where the sun stands and the mist. */
export function daylight(o: {
  /** Sun: degrees around (0 the audience's side −Y, 90 right +X, 180 the back) and above the horizon. */
  azimuth: number;
  elevation: number;
  /** Colours '#rrggbb'. */
  sun?: string;
  zenith: string;
  horizon: string;
  ground?: string;
  intensity: number;
  /** Strength of the sky's light. */
  ambient: number;
  /** Density of the mist per metre (0: none). */
  mist: number;
  /** Its colour; default: the sky's low over the horizon. */
  mist_color?: string;
}): Partial<WorldSettings> {
  const turn = (o.azimuth * Math.PI) / 180 + Math.PI;
  const world: Partial<WorldSettings> = {
    environment: 'SKY',
    show_environment_background: true,
    environment_strength: o.ambient,
    sky_zenith_color: hexLinear(o.zenith),
    sky_horizon_color: hexLinear(o.horizon),
    sky_ground_color: hexLinear(o.ground ?? '#7d7a6c'),
    sun_elevation: (o.elevation * Math.PI) / 180,
    sun_rotation: ((turn % TAU) + TAU) % TAU,
    sun_intensity: o.intensity,
    sun_color: hexLinear(o.sun ?? '#fff1dc'),
    sun_size: ((o.elevation < LOW_SUN ? LOW_DISC : 0.545) * Math.PI) / 180,
    mist_density: o.mist,
  };
  world.mist_color = o.mist_color ? hexLinear(o.mist_color) : skyLow(world);
  return world;
}

/** The colour of a sky low over the horizon, so that what fades into the mist fades into the sky. */
export function skyLow(world: Partial<WorldSettings>): Vec3 {
  const sky = prepareSky({ ...world, clouds: null });
  const sum: Vec3 = [0, 0, 0];
  const c = [0, 0, 0];
  const n = 9;
  for (let i = 0; i < n; i++) {
    const a = ((i - (n - 1) / 2) / n) * Math.PI;
    const z = 0.04;
    const f = Math.sqrt(1 - z * z);
    sampleSkyModel(sky, Math.sin(a) * f, Math.cos(a) * f, z, false, c);
    for (let k = 0; k < 3; k++) sum[k] += (c[k] * (world.environment_strength ?? 1)) / n;
  }
  return sum;
}

/** What falls on a wall that reads as brightly lit and still keeps its colour, W/m². */
const BRIGHT_WALL = 45;

/**
 * What a lamp of `energy` watts shines with when a wall is only `metres` away: no more than the wall takes
 * without burning out, but at least a third, for the ground below it.
 */
export function besideWall(energy: number, metres: number): number {
  const most = 4 * Math.PI * Math.max(0, metres) ** 2 * BRIGHT_WALL;
  return Math.round(Math.min(energy, Math.max(energy / 3, most)));
}

/** The light after sunset: a glow low over the horizon, blue from above; lamps and windows carry it. */
export function eveningLight(o: { azimuth: number; mist: number; winter?: boolean }): Partial<WorldSettings> {
  return daylight({
    azimuth: o.azimuth,
    elevation: 6,
    sun: '#ffa36b',
    zenith: '#2a66b4',
    horizon: '#f2bf97',
    ground: o.winter ? '#7688a6' : '#4a5163',
    intensity: 1.2,
    ambient: 1.15,
    mist: o.mist,
  });
}
