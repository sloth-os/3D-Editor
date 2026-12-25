import type { Vec2, Vec3 } from '../../math/types';
import { clampNum, smoothstep } from '../../generate/builder';
import { GradientNoise } from '../../generate/noise';
import { hexLinear, linearHex, type Palette } from '../palette';
import type { Planner } from '../planner';
import { gradedAxis } from '../site';

/*
 * The sea of a set: one plane at a level, with standing waves, lighter where it is shallow and white
 * where it breaks. It is named and entered in the plan's waters, so that a moving sea can take its place.
 */

export interface SeaOptions {
  key?: string;
  label?: string;
  level: number;
  /** Half of the part that is fine, and the size of its cells (m). */
  half: Vec2;
  mid?: Vec2;
  cell: number;
  /** How far it reaches (m). */
  reach: number;
  /** 0 a mirror … 1 a storm: waves of about two metres. */
  waves: number;
  /** Where the waves run to (radians from +Y towards +X). */
  heading: number;
  /** Rocks and posts the water breaks at: x, y, radius. */
  breaks?: readonly (readonly [number, number, number])[];
  /** Where it lies quieter, as under a boat that rests on it: x, y, radius. */
  calm?: readonly (readonly [number, number, number])[];
  /** Where there is water. */
  where?: (x: number, y: number) => boolean;
  palette: Palette;
}

/** Height of the standing waves over the level, for a cell size that can carry them. */
export function seaWaves(
  noise: GradientNoise,
  waves: number,
  heading: number,
): (x: number, y: number, cell: number) => number {
  const high = 0.03 + 1.05 * waves ** 1.5;
  const parts = [
    { l: 9 + 17 * waves, a: 1, turn: 0 },
    { l: 5.5 + 9 * waves, a: 0.5, turn: 0.55 },
    { l: 3.6 + 5 * waves, a: 0.3, turn: -0.7 },
    { l: 2.1 + 1.6 * waves, a: 0.14, turn: 0.25 },
  ].map((p) => ({ ...p, k: [Math.sin(heading + p.turn), Math.cos(heading + p.turn)] as Vec2 }));
  return (x, y, cell) => {
    let z = 0;
    // waves come in groups, their crests wander
    const drift = noise.noise3(x / 21, y / 21, 1) * 5;
    const group = 0.6 + 0.55 * noise.noise3(x / 38, y / 38, 7);
    for (const p of parts) {
      const carry = smoothstep(0.42, 0.2, cell / p.l);
      if (carry <= 0) continue;
      const u = ((x * p.k[0] + y * p.k[1]) / p.l) * Math.PI * 2 + drift * (4 / p.l + 0.4);
      // sharp crests, flat troughs
      const s = 1 - Math.abs(Math.sin(u / 2));
      z += p.a * carry * (1.9 * s ** 1.6 - 0.75);
    }
    return z * high * group;
  };
}

/** Lays the sea of a set. */
export function sea(pl: Planner, o: SeaOptions): void {
  const site = pl.site;
  const noise = new GradientNoise(pl.rng(0x5ea).int(0, 1 << 20));
  const [mx, my] = o.mid ?? [0, 0];
  const xs = gradedAxis(o.half[0], o.reach, o.cell);
  const ys = gradedAxis(o.half[1], o.reach, o.cell);
  const height = seaWaves(noise, o.waves, o.heading);
  const [deep, shallow, foam] = [o.palette.sea, o.palette.water, o.palette.foam].map(hexLinear);
  const base = [0, 1, 2].map((k) => Math.max(deep[k], shallow[k], foam[k])) as Vec3;
  const W = xs.length;
  const positions: number[] = [];
  const shades: number[] = [];
  const dry: boolean[] = [];
  const stepAt = (axis: readonly number[], i: number): number =>
    axis[Math.min(axis.length - 1, i + 1)] - axis[Math.max(0, i - 1)];
  for (let j = 0; j < ys.length; j++)
    for (let i = 0; i < W; i++) {
      const [x, y] = [mx + xs[i], my + ys[j]];
      const known = site && Math.abs(x) < site.reach && Math.abs(y) < site.reach;
      const ground = known ? site.height(x, y) : -30;
      const depth = o.level - ground;
      const cell = Math.max(stepAt(xs, i), stepAt(ys, j)) / 2;
      let calm = 0.12 + 0.88 * smoothstep(0.2, 3.2, depth);
      for (const [cx, cy, r] of o.calm ?? [])
        calm *= 0.15 + 0.85 * smoothstep(r * 0.7, r * 2, Math.hypot(x - cx, y - cy));
      const h = height(x, y, cell) * calm;
      positions.push(x, y, o.level + h);
      dry.push(depth < -0.9 - 1.6 * o.waves || (o.where !== undefined && !o.where(x, y)));
      // shallow water over sand is light, the deep takes the colour of the sky
      const s = smoothstep(4.2, 0.3, depth) * 0.85;
      const patch = 0.5 + 0.5 * noise.noise3(x / 13, y / 7, 3);
      const c = [0, 1, 2].map((k) => (deep[k] + (shallow[k] - deep[k]) * s) * (0.8 + 0.2 * patch)) as Vec3;
      // foam: along the shore, about rocks, on the crests of a storm
      const lace = 0.5 + 0.5 * noise.noise3(x / 1.7, y / 1.7, 5) + 0.25 * noise.noise3(x / 0.6, y / 0.6, 9);
      let f = smoothstep(0.62 + 0.4 * o.waves, 0.02, depth + 0.32 * (lace - 0.5));
      // a second line of foam a little way out
      f = Math.max(
        f,
        0.55 * smoothstep(0.2, 0.02, Math.abs(depth - 1.05 - 0.5 * o.waves + 0.5 * (lace - 0.5))) * lace,
      );
      for (const [bx, by, r] of o.breaks ?? []) {
        const d = Math.hypot(x - bx, y - by) - r;
        if (d < 1.6 + o.waves) f = Math.max(f, smoothstep(1.1 + o.waves, 0, d + 0.9 * (lace - 0.4)));
      }
      if (o.waves > 0.35) {
        const top = height(x, y, cell) / (0.03 + 1.05 * o.waves ** 1.5);
        f = Math.max(f, smoothstep(0.85, 1.7, top + 0.7 * (lace - 0.5)) * smoothstep(0.35, 0.8, o.waves));
      }
      f *= smoothstep(6, 1.5, cell);
      for (let k = 0; k < 3; k++) shades.push(clampNum((c[k] + (foam[k] - c[k]) * 0.92 * f) / base[k], 0, 1));
    }
  const faces: number[][] = [];
  for (let j = 0; j + 1 < ys.length; j++)
    for (let i = 0; i + 1 < W; i++) {
      const a = j * W + i;
      const q = [a, a + 1, a + W + 1, a + W];
      if (!q.every((v) => dry[v])) faces.push(q);
    }
  // vertices no face uses are left out
  const at = new Map<number, number>();
  const P: number[] = [];
  const S: number[] = [];
  for (const f of faces)
    for (let k = 0; k < 4; k++) {
      let n = at.get(f[k]);
      if (n === undefined) {
        at.set(f[k], (n = P.length / 3));
        for (let c = 0; c < 3; c++) {
          P.push(positions[f[k] * 3 + c]);
          S.push(shades[f[k] * 3 + c]);
        }
      }
      f[k] = n;
    }
  const key = pl.key(o.key ?? 'sea');
  pl.waters.push({ key, level: o.level });
  pl.surfaces.push({
    key,
    label: o.label ?? 'Sea',
    layer: 'ground',
    positions: P,
    faces,
    face_slots: faces.map(() => 0),
    slots: ['sea'],
    shades: S,
    smooth: true,
  });
  o.palette.sea = linearHex(base);
}
