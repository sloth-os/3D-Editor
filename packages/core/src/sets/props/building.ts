import type { Vec2, Vec3 } from '../../math/types';
import { addBox, addLathe, addTube, clampNum, smoothstep } from '../../generate/builder';
import { GradientNoise } from '../../generate/noise';
import { Rng } from '../../generate/random';
import { Shape, addBevelBox, addPanel, arc, offset } from '../shape';
import type { SetToken } from '../palette';

/*
 * The building kit: facades with real openings and a profile (plaster, weatherboards, logs), windows,
 * doors, roofs laid tile by tile, chimneys, stone footings. A facade is drawn along X facing −Y and
 * then turned into its place; all buildings share one list of material slots.
 */

/** Material slots of every building. */
export const S = {
  wall: 0,
  wall_b: 1,
  trim: 2,
  roof: 3,
  door: 4,
  shutter: 5,
  timber: 6,
  stone: 7,
  glass: 8,
  pane: 9,
  iron: 10,
  snow: 11,
  plank: 12,
  sign: 13,
  cloth: 14,
  cloth_b: 15,
  lamp: 16,
  leaf: 17,
  petal: 18,
  cut: 19,
  paper: 20,
} as const;

export const BUILDING_SLOTS: readonly SetToken[] = [
  'plaster',
  'plaster_b',
  'trim',
  'roof',
  'door',
  'shutter',
  'timber',
  'stone',
  'glass',
  'pane',
  'iron',
  'snow',
  'plank',
  'sign',
  'cloth',
  'cloth_b',
  'lamp',
  'leaf_b',
  'petal_b',
  'cut',
  'paper',
];

const TAU = Math.PI * 2;

/** A hole in a facade: middle and foot, width and height. */
export interface Opening {
  x: number;
  z: number;
  w: number;
  h: number;
}

/** How far the surface of a facade stands out (m) over its height: 'flat', boards or logs. */
export type FacadeProfile =
  { kind: 'FLAT' } | { kind: 'BOARDS'; row: number } | { kind: 'LOGS'; row: number };

/** Where the surface of a profile lies at a height, seen from above (`up`) or below a joint. */
function profileAt(p: FacadeProfile, z: number, up: boolean): number {
  if (p.kind === 'FLAT') return 0;
  let u = z / p.row;
  u -= Math.floor(u + (up ? 1e-6 : -1e-6));
  u = clampNum(u, 0, 1);
  if (p.kind === 'BOARDS') return 0.028 * (1 - u);
  const c = 2 * u - 1;
  return p.row * 0.5 * Math.sqrt(Math.max(0, 1 - c * c * 0.86)) - p.row * 0.18;
}

/**
 * A wall along X from x0 to x1 and z0 to z1 with its face at y = 0 towards −Y. `openings` are cut out
 * and lined `reveal` deep.
 */
export function addFacade(
  b: Shape,
  o: {
    x0: number;
    x1: number;
    z0: number;
    z1: number;
    openings?: readonly Opening[];
    reveal?: number;
    mat: number;
    revealMat?: number;
    profile?: FacadeProfile;
    /** Shade of every row (boards, logs); others get a soft mottle. */
    rng: Rng;
    /** Darkening at the foot (1: none). */
    foot?: number;
    /** Width of the cells of the mottle (m; default 1.3). */
    cell?: number;
    /** Height of the wall at a place (a gable, highest in the middle): nothing is drawn above it. */
    top?: (x: number) => number;
  },
): void {
  const holes = o.openings ?? [];
  const apex = (o.x0 + o.x1) / 2;
  const prof = o.profile ?? { kind: 'FLAT' };
  const xs = axis(
    [o.x0, o.x1, ...(o.top ? [apex] : []), ...holes.flatMap((h) => [h.x - h.w / 2, h.x + h.w / 2])],
    o.x0,
    o.x1,
    o.cell ?? 1.3,
  );
  const rows: number[] = [];
  if (prof.kind === 'FLAT') {
    rows.push(o.z0 + 0.35, o.z1 - 0.3);
    for (let z = o.z0 + 1.4; z < o.z1 - 0.6; z += 1.4) rows.push(z);
  } else {
    const parts = prof.kind === 'LOGS' ? [0, 0.18, 0.5, 0.82] : [0];
    for (let r = Math.floor(o.z0 / prof.row); r * prof.row < o.z1; r++)
      for (const q of parts) rows.push((r + q) * prof.row);
  }
  const zs = axis([o.z0, o.z1, ...holes.flatMap((h) => [h.z, h.z + h.h]), ...rows], o.z0, o.z1, Infinity);
  const inside = (x: number, z: number) =>
    holes.some((h) => Math.abs(x - h.x) < h.w / 2 - 1e-6 && z > h.z + 1e-6 && z < h.z + h.h - 1e-6);
  const start = b.vertexCount;
  const noise = new GradientNoise(o.rng.int(0, 1 << 20));
  const rowShade = new Map<number, number>();
  const shadeOf = (z: number): number => {
    if (prof.kind === 'FLAT') return 1;
    const r = Math.floor(z / prof.row + 1e-6);
    let s = rowShade.get(r);
    if (s === undefined) rowShade.set(r, (s = 0.82 + 0.18 * new Rng(r + 1000, o.rng.int(0, 1) + 77).next()));
    return s;
  };
  for (let j = 0; j + 1 < zs.length; j++) {
    const zm = (zs[j] + zs[j + 1]) / 2;
    const y0 = -profileAt(prof, zs[j], true);
    const y1 = -profileAt(prof, zs[j + 1], false);
    const yl = j > 0 ? -profileAt(prof, zs[j], false) : y0;
    const s = shadeOf(zm);
    let run: [number, number][] | null = null;
    const flush = (r: [number, number][] | null) => {
      if (!r) return;
      // logs and boards run through: one quad per length; plaster keeps its cells for the mottle
      const cells: [number, number][] = prof.kind === 'FLAT' ? r : [[r[0][0], r[r.length - 1][1]]];
      for (const [x0, x1] of cells) {
        const zt = zs[j + 1];
        // under a gable a course ends at the slope: its lower corners there, its upper ones further in
        const [a, c] = o.top ? under(o.top, apex, x0, x1, zs[j]) : [x0, x1];
        const [at, ct] = o.top ? under(o.top, apex, x0, x1, zt) : [x0, x1];
        if (c - a < 1e-4) continue;
        const low =
          prof.kind === 'LOGS' && zs[j] / prof.row - Math.floor(zs[j] / prof.row + 1e-6) < 0.1 ? 0.62 : 1;
        const high =
          prof.kind === 'LOGS' && Math.abs(zs[j + 1] / prof.row - Math.round(zs[j + 1] / prof.row)) < 0.05
            ? 0.7
            : 1;
        b.tint(s * low);
        const poly = [b.vert([a, y0, zs[j]]), b.vert([c, y0, zs[j]])];
        b.tint(s * high);
        if (o.top) {
          // where a slope cuts the end of the cell, between its lower and its upper edge
          const end = (x: number, was: number) => {
            const z = o.top!(x);
            if (Math.abs(was - x) < 1e-6 && z > zs[j] + 1e-3 && z < zt - 1e-3)
              poly.push(b.vert([x, y0 + ((y1 - y0) * (z - zs[j])) / (zt - zs[j]), z]));
          };
          end(x1, c);
          if (ct - at > 1e-4) poly.push(b.vert([ct, y1, zt]), b.vert([at, y1, zt]));
          else if (at > x0 + 1e-6 && at < x1 - 1e-6) poly.push(b.vert([at, y1, Math.min(zt, o.top(at))]));
          else if (o.top(at) >= zt) poly.push(b.vert([at, y1, zt]));
          end(x0, a);
        } else poly.push(b.vert([ct, y1, zt]), b.vert([at, y1, zt]));
        if (poly.length > 2) b.face(poly, o.mat, prof.kind === 'LOGS');
        // the lower edge of a board
        if (prof.kind === 'BOARDS' && Math.abs(yl - y0) > 1e-4) {
          b.tint(s * 0.5);
          b.face(
            [b.vert([a, yl, zs[j]]), b.vert([c, yl, zs[j]]), b.vert([c, y0, zs[j]]), b.vert([a, y0, zs[j]])],
            o.mat,
            false,
          );
        }
      }
    };
    for (let i = 0; i + 1 < xs.length; i++) {
      const xm = (xs[i] + xs[i + 1]) / 2;
      const open =
        inside(xm, zm) ||
        (o.top !== undefined && Math.max(o.top(xs[i]), o.top(xs[i + 1]), o.top(xm)) <= zs[j]);
      if (open) {
        flush(run);
        run = null;
      } else (run ??= []).push([xs[i], xs[i + 1]]);
    }
    flush(run);
  }
  b.tint(1);
  const foot = o.foot ?? 0.72;
  b.paint(start, (p) => {
    const m = prof.kind === 'FLAT' ? 0.93 + 0.07 * noise.noise3(p[0] * 0.9, p[2] * 0.9, 3) : 1;
    return m * (foot + (1 - foot) * smoothstep(o.z0, o.z0 + 0.9, p[2]));
  });
  const d = o.reveal ?? 0.14;
  if (d > 0)
    for (const h of holes) {
      const [x0, x1, z0, z1] = [h.x - h.w / 2, h.x + h.w / 2, h.z, h.z + h.h];
      const m = o.revealMat ?? o.mat;
      const q = (s: number, v: Vec3[]) => {
        b.tint(s);
        b.face(
          v.map((p) => b.vert(p)),
          m,
          false,
        );
      };
      const f = -0.02;
      q(0.72, [
        [x0, f, z1],
        [x0, f, z0],
        [x0, d, z0],
        [x0, d, z1],
      ]);
      q(0.72, [
        [x1, f, z0],
        [x1, f, z1],
        [x1, d, z1],
        [x1, d, z0],
      ]);
      q(0.5, [
        [x1, f, z1],
        [x0, f, z1],
        [x0, d, z1],
        [x1, d, z1],
      ]);
      q(0.9, [
        [x0, f, z0],
        [x1, f, z0],
        [x1, d, z0],
        [x0, d, z0],
      ]);
      b.tint(1);
    }
}

/** The part of x0..x1 that lies under a gable with its ridge at `apex` at height z (one point when none does). */
function under(
  top: (x: number) => number,
  apex: number,
  x0: number,
  x1: number,
  z: number,
): [number, number] {
  const steps = 24;
  const cut = (from: number, to: number): number => {
    if (top(from) >= z - 1e-6) return from;
    let lo = from;
    let hi = to;
    for (let i = 0; i < steps; i++) {
      const m = (lo + hi) / 2;
      if (top(m) >= z) hi = m;
      else lo = m;
    }
    return hi;
  };
  const mid = clampNum(apex, x0, x1);
  if (top(mid) < z) return [mid, mid];
  return [cut(x0, mid), cut(x1, mid)];
}

/** Sorted values between lo and hi without near doubles, gaps wider than `cell` divided. */
function axis(values: readonly number[], lo: number, hi: number, cell: number): number[] {
  const v = values.filter((x) => x >= lo - 1e-9 && x <= hi + 1e-9).sort((a, b) => a - b);
  const out: number[] = [];
  for (const x of v) {
    if (out.length && x - out[out.length - 1] < 1e-4) continue;
    if (out.length && Number.isFinite(cell)) {
      const from = out[out.length - 1];
      const n = Math.ceil((x - from) / cell);
      for (let i = 1; i < n; i++) out.push(from + ((x - from) * i) / n);
    }
    out.push(x);
  }
  return out;
}

export interface WindowOptions {
  w: number;
  h: number;
  /** Lit from inside. */
  lit: boolean;
  /** Panes across and up. */
  panes: readonly [number, number];
  /** How deep the pane sits (m). */
  recess?: number;
  casing?: number;
  shutters?: boolean;
  /** A box with flowers under it. */
  flowers?: boolean;
  sill?: boolean;
  curtains?: boolean;
  snow?: boolean;
  rng: Rng;
  /** 0 all parts, 1 pane, frame and shutters only. */
  detail: 0 | 1;
}

/** A window in an opening of its size, foot of the opening at the origin, seen from −Y. */
export function addWindow(b: Shape, o: WindowOptions): void {
  const { w, h } = o;
  const d = o.recess ?? 0.13;
  const c = o.casing ?? 0.09;
  const x0 = -w / 2;
  const x1 = w / 2;
  // the pane: brighter above, where the lamp hangs
  b.tint(o.lit ? 0.86 : 0.55);
  const p0 = b.vert([x0, d, 0]);
  const p1 = b.vert([x1, d, 0]);
  b.tint(1);
  const p2 = b.vert([x1, d, h]);
  const p3 = b.vert([x0, d, h]);
  b.face([p0, p1, p2, p3], o.lit ? S.pane : S.glass, false);
  if (o.curtains && o.detail === 0) {
    for (const s of [-1, 1]) {
      const cw = w * 0.24;
      const from = s < 0 ? x0 : x1 - cw;
      const folds = 4;
      for (let i = 0; i < folds; i++) {
        const a = from + (cw * i) / folds;
        const e = from + (cw * (i + 1)) / folds;
        b.tint(i % 2 ? 0.95 : 0.72);
        b.face(
          [
            b.vert([a, d - 0.012, 0.01]),
            b.vert([e, d - 0.012, 0.01]),
            b.vert([e, d - 0.012, h - 0.01]),
            b.vert([a, d - 0.012, h - 0.01]),
          ],
          S.cloth_b,
          false,
        );
      }
    }
    b.tint(1);
  }
  // sash and glazing bars
  const t = Math.min(0.055, w * 0.07);
  const y0 = d - 0.055;
  const bar = (min: Vec3, max: Vec3, mat: number, s = 1) => {
    b.tint(s);
    addBox(b, min, max, { mat });
    b.tint(1);
  };
  bar([x0, y0, 0], [x0 + t, d + 0.01, h], S.trim, 0.94);
  bar([x1 - t, y0, 0], [x1, d + 0.01, h], S.trim, 0.94);
  bar([x0 + t, y0, 0], [x1 - t, d + 0.01, t], S.trim);
  bar([x0 + t, y0, h - t], [x1 - t, d + 0.01, h], S.trim, 0.85);
  const [nx, nz] = o.panes;
  const g = t * 0.55;
  for (let i = 1; i < nx; i++) {
    const x = x0 + (w * i) / nx;
    bar([x - g / 2, y0 + 0.015, t], [x + g / 2, d + 0.005, h - t], S.trim, 0.94);
  }
  for (let i = 1; i < nz; i++) {
    const z = (h * i) / nz;
    bar([x0 + t, y0 + 0.018, z - g / 2], [x1 - t, d + 0.005, z + g / 2], S.trim, 0.94);
  }
  // casing on the wall
  if (c > 0) {
    bar([x0 - c, -0.035, -0.02], [x0, 0.02, h], S.trim);
    bar([x1, -0.035, -0.02], [x1 + c, 0.02, h], S.trim);
    bar([x0 - c * 1.35, -0.05, h], [x1 + c * 1.35, 0.02, h + c * 1.25], S.trim);
  }
  if (o.sill !== false) {
    b.tint(1);
    addBevelBox(b, [x0 - c * 1.4, -0.13, -0.085], [x1 + c * 1.4, 0.04, 0], 0.015, { mat: S.trim });
  }
  if (o.snow) {
    b.tint(1);
    addBevelBox(b, [x0 - c * 1.2, -0.12, -0.002], [x1 + c * 1.2, 0.02, 0.055], 0.03, { mat: S.snow });
  }
  if (o.shutters) {
    const sw = Math.max(0.2, w * 0.48);
    for (const s of [-1, 1]) {
      const from = s < 0 ? x0 - c - sw - 0.02 : x1 + c + 0.02;
      const n = 3;
      for (let i = 0; i < n; i++) {
        const a = from + (sw * i) / n;
        b.tint(0.84 + 0.16 * o.rng.next());
        addBox(b, [a + 0.004, -0.045, 0], [a + sw / n - 0.004, 0.01, h], { mat: S.shutter });
      }
      if (o.detail === 0)
        for (const z of [h * 0.17, h * 0.8]) {
          b.tint(0.86);
          addBox(b, [from + 0.02, -0.068, z - 0.04], [from + sw - 0.02, -0.044, z + 0.04], {
            mat: S.shutter,
          });
        }
    }
    b.tint(1);
  }
  if (o.flowers && o.detail === 0) addFlowerBox(b, w + 0.1, -0.13, -0.1, o.rng);
}

/** A planted box that hangs under a window: its top at `z`, its back at `y`. */
export function addFlowerBox(b: Shape, w: number, y: number, z: number, rng: Rng): void {
  b.tint(0.9);
  addBevelBox(b, [-w / 2, y - 0.2, z - 0.19], [w / 2, y, z], 0.015, { mat: S.plank });
  const n = Math.max(6, Math.round(w * 15));
  for (let i = 0; i < n; i++) {
    const x = (rng.next() - 0.5) * w * 0.96;
    const q = y - 0.1 + rng.spread(0.1);
    const s = rng.range(0.07, 0.13);
    const h = z + rng.range(0.03, 0.17);
    const a = rng.range(0, TAU);
    b.tint(rng.range(0.62, 1));
    const m = i % 5 < 2 ? S.petal : S.leaf;
    const up = m === S.petal ? 0.06 : 0;
    const dx = Math.cos(a) * s;
    const dy = Math.sin(a) * s;
    b.face(
      [
        b.vert([x - dx, q - dy, h + up - s * 0.4]),
        b.vert([x + dy * 0.8, q - dx * 0.8, h + up]),
        b.vert([x + dx, q + dy, h + up - s * 0.3]),
        b.vert([x - dy * 0.8, q + dx * 0.8, h + up + s * 0.7]),
      ],
      m,
      false,
    );
  }
  b.tint(1);
}

export interface DoorOptions {
  w: number;
  h: number;
  style: 'PLANK' | 'PANEL' | 'GLASS';
  lit: boolean;
  recess?: number;
  casing?: number;
  /** Height of the step in front of it (m; 0: none). */
  step?: number;
  rng: Rng;
  detail: 0 | 1;
}

/** A door in an opening of its size, threshold at the origin. */
export function addDoor(b: Shape, o: DoorOptions): void {
  const { w, h } = o;
  const d = o.recess ?? 0.12;
  const c = o.casing ?? 0.11;
  const x0 = -w / 2;
  const x1 = w / 2;
  const y = d - 0.05;
  const box = (min: Vec3, max: Vec3, mat: number, s = 1) => {
    b.tint(s);
    addBox(b, min, max, { mat });
    b.tint(1);
  };
  const lightFrom = o.style === 'PLANK' ? h : o.style === 'GLASS' ? h * 0.42 : h * 0.62;
  if (o.style === 'PLANK') {
    const n = Math.max(3, Math.round(w / 0.17));
    for (let i = 0; i < n; i++)
      box(
        [x0 + (w * i) / n + 0.004, y - 0.006 * o.rng.next(), 0.015],
        [x0 + (w * (i + 1)) / n - 0.004, d, h],
        S.door,
        0.8 + 0.2 * o.rng.next(),
      );
    if (o.detail === 0)
      for (const z of [h * 0.2, h * 0.78])
        box([x0 + 0.03, y - 0.03, z - 0.045], [x1 - 0.1, y, z + 0.045], S.iron, 0.9);
    // a small light in the leaf
    box([-0.11, y - 0.012, h * 0.68], [0.11, y - 0.004, h * 0.68 + 0.2], o.lit ? S.pane : S.glass);
  } else {
    box([x0, y, 0.015], [x1, d, h], S.door, 0.9);
    const st = w * 0.13;
    if (o.detail === 0) {
      // raised frame of the leaf
      box([x0, y - 0.022, 0.015], [x0 + st, y, h], S.door);
      box([x1 - st, y - 0.022, 0.015], [x1, y, h], S.door);
      for (const z of [0.015, lightFrom - st, h - st])
        box([x0 + st, y - 0.022, z], [x1 - st, y, z + st], S.door);
      if (o.style === 'PANEL') box([-st / 2, y - 0.02, st], [st / 2, y, lightFrom - st], S.door, 0.97);
    }
    box([x0 + st, y - 0.008, lightFrom], [x1 - st, y - 0.002, h - st], o.lit ? S.pane : S.glass);
    const n = o.style === 'GLASS' ? 2 : 2;
    for (let i = 1; i < n; i++)
      box(
        [x0 + st + ((w - 2 * st) * i) / n - 0.012, y - 0.02, lightFrom],
        [x0 + st + ((w - 2 * st) * i) / n + 0.012, y, h - st],
        S.door,
      );
  }
  // handle
  if (o.detail === 0) {
    const start = b.vertexCount;
    addLathe(
      b,
      [
        [0, 0],
        [0.026, 0.008],
        [0.03, 0.03],
        [0.014, 0.05],
        [0, 0.052],
      ],
      8,
      { mat: S.iron, smooth: true },
    );
    offset(b, start, [x1 - w * 0.09, y - 0.075, h * 0.46]);
  }
  if (c > 0) {
    box([x0 - c, -0.045, 0], [x0, 0.03, h], S.trim);
    box([x1, -0.045, 0], [x1 + c, 0.03, h], S.trim);
    box([x0 - c * 1.35, -0.065, h], [x1 + c * 1.35, 0.03, h + c * 1.3], S.trim);
  }
  if (o.step) {
    b.tint(0.92);
    addBevelBox(b, [x0 - c - 0.12, -0.46, -o.step], [x1 + c + 0.12, d, 0], 0.03, { mat: S.stone });
    b.tint(1);
  }
}

export interface RoofOptions {
  /** Length along the ridge (X) with its overhang. */
  length: number;
  /** Half the depth of the house (Y), wall to middle. */
  half: number;
  /** Overhang of the eaves over the walls (m). */
  eaves: number;
  /** Height of the wall's top. */
  z: number;
  /** Slope in radians. */
  pitch: number;
  style: 'TILE' | 'SLATE' | 'SHINGLE' | 'THATCH' | 'BOARD';
  /** Material slot of the covering (default roof). */
  mat?: number;
  /** Where the length starts (default centred). */
  x0?: number;
  /** Worn: tiles out of line, moss. */
  age: number;
  snow: number;
  rng: Rng;
  detail: 0 | 1;
}

/** A gable roof with its ridge along X above y = 0. Returns the height of the ridge. */
export function addGableRoof(b: Shape, o: RoofOptions): number {
  const { rng } = o;
  const tan = Math.tan(o.pitch);
  const x0 = o.x0 ?? -o.length / 2;
  const x1 = x0 + o.length;
  const reach = o.half + o.eaves;
  const ridge = o.z + o.half * tan;
  const low = ridge - reach * tan;
  const cos = Math.cos(o.pitch);
  const sin = Math.sin(o.pitch);
  const slope = reach / cos;
  const mat = o.mat ?? S.roof;
  /** A point of the slope: `x`, `u` metres up from the eaves, `n` metres off the surface. */
  const at = (side: number, x: number, u: number, n: number): Vec3 => [
    x,
    side * (reach - u * cos + n * sin),
    low + u * sin + n * cos,
  ];
  const quad = (side: number, p: Vec3[], m: number, smooth = false) => {
    const v = p.map((q) => b.vert(q));
    b.face(side < 0 ? v : v.reverse(), m, smooth);
  };
  const thick = o.style === 'THATCH' ? 0.3 : 0.09;
  // the deck: boards seen from below at the eaves
  for (const side of [-1, 1]) {
    b.tint(0.62);
    quad(
      side,
      [
        at(side, x1, 0, -thick * 0.2),
        at(side, x0, 0, -thick * 0.2),
        at(side, x0, slope, -thick * 0.2),
        at(side, x1, slope, -thick * 0.2),
      ],
      S.timber,
    );
    b.tint(0.85);
    if (o.style !== 'THATCH') {
      const start = b.vertexCount;
      quad(
        side,
        [
          at(side, x0, -0.005, -thick),
          at(side, x1, -0.005, -thick),
          at(side, x1, -0.005, 0.03),
          at(side, x0, -0.005, 0.03),
        ],
        S.trim,
      );
      void start;
    }
    // barge boards at the gables
    for (const [x, e] of [
      [x0, -1],
      [x1, 1],
    ] as const) {
      const w = 0.045 * e;
      const [a, c, d1, f] = [
        at(side, x + w, 0, -thick * 1.9),
        at(side, x + w, slope, -thick * 1.9),
        at(side, x + w, slope, 0.03),
        at(side, x + w, 0, 0.03),
      ];
      const v = [a, c, d1, f].map((q) => b.vert(q));
      const inner = [a, c, d1, f].map((q) => b.vert([q[0] - w * 1.6, q[1], q[2]]));
      const flip = side * e > 0;
      b.face(flip ? v : v.slice().reverse(), S.trim, false);
      b.face(flip ? inner.slice().reverse() : inner, S.trim, false);
      // lower and upper edge of the board
      const lowEdge = [v[1], v[0], inner[0], inner[1]];
      b.face(flip ? lowEdge : lowEdge.slice().reverse(), S.trim, false);
      const upEdge = [v[3], v[2], inner[2], inner[3]];
      b.face(flip ? upEdge : upEdge.slice().reverse(), S.trim, false);
    }
    b.tint(1);
  }
  if (o.style === 'THATCH') {
    const nx =
      o.detail === 0 ? Math.max(12, Math.round(o.length * 5)) : Math.max(6, Math.round(o.length * 1.6));
    const nu = o.detail === 0 ? 7 : 4;
    const noise = new GradientNoise(rng.int(0, 1 << 20));
    for (const side of [-1, 1]) {
      const rows: number[][] = [];
      for (let j = 0; j <= nu + 1; j++) {
        const row: number[] = [];
        for (let i = 0; i <= nx; i++) {
          const x = x0 - 0.06 + ((o.length + 0.12) * i) / nx;
          const streak = 0.74 + 0.26 * new Rng(i * 7 + (side > 0 ? 3 : 0), 91).next();
          const rag = 0.07 * new Rng(i, side > 0 ? 5 : 6).spread(1);
          if (j === 0) {
            b.tint(0.5 * streak);
            row.push(b.vert(at(side, x, 0.02 + rag, -0.06)));
          } else {
            const u = ((j - 1) / nu) * slope;
            const g = 0.04 * noise.noise3(x * 0.8, u * 0.9, side) + (j === 1 ? -0.06 : 0);
            b.tint(streak * (j === 1 ? 0.8 : 1) * (0.92 + 0.08 * noise.noise3(x * 2, u * 2, 4)));
            row.push(b.vert(at(side, x, u + (j === 1 ? rag : 0), thick + g)));
          }
        }
        rows.push(row);
      }
      for (let j = 0; j + 1 < rows.length; j++)
        for (let i = 0; i < nx; i++) {
          const f = [rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]];
          b.face(side < 0 ? f : f.reverse(), mat, j > 0);
        }
      // the ends of the thatch at the gables
      for (const i of [0, nx]) {
        const x = x0 - 0.06 + ((o.length + 0.12) * i) / nx;
        for (let j = 0; j < nu; j++) {
          const u0 = (j / nu) * slope;
          const u1 = ((j + 1) / nu) * slope;
          b.tint(0.6);
          const f = [
            b.vert(at(side, x, u0, -0.06)),
            b.vert(at(side, x, u1, -0.06)),
            rows[j + 2][i],
            rows[j + 1][i],
          ];
          b.face(side < 0 === (i === 0) ? f.reverse() : f, mat, false);
        }
      }
    }
    // the ridge roll
    b.tint(0.86);
    const path: Vec3[] = [];
    for (let i = 0; i <= 8; i++)
      path.push([x0 - 0.1 + ((o.length + 0.2) * i) / 8, 0, ridge + thick * 0.95 + 0.03 * Math.sin(i * 2.1)]);
    addTube(b, path, 0.17, o.detail === 0 ? 8 : 5, { mat, smooth: true });
    b.tint(1);
  } else {
    const [tw, tl, up] =
      o.style === 'SLATE'
        ? [0.34, 0.27, 0.028]
        : o.style === 'SHINGLE'
          ? [0.24, 0.36, 0.035]
          : o.style === 'BOARD'
            ? [0.32, slope, 0.03]
            : [0.3, 0.33, 0.05];
    const coarse = o.detail === 0 ? 1 : 2.6;
    const rows = Math.max(1, Math.round(slope / (tl * (o.style === 'BOARD' ? 1 : coarse))));
    const cols = Math.max(2, Math.round(o.length / (tw * coarse)));
    const L = slope / rows;
    const W = o.length / cols;
    for (const side of [-1, 1])
      for (let r = 0; r < rows; r++) {
        const shift = r % 2 && o.style !== 'BOARD' ? 0.5 : 0;
        for (let c = -1; c < cols; c++) {
          const a = Math.max(x0, x0 + (c + shift) * W);
          const e = Math.min(x1, x0 + (c + 1 + shift) * W);
          if (e - a < 0.03) continue;
          const slip = o.age * 0.05 * rng.next() * (rng.chance(0.16) ? 3 : 1);
          const lift = up * (1 + 0.5 * rng.spread(1) * (0.4 + o.age));
          const g = 0.006 + 0.006 * rng.next();
          const u0 = r * L - 0.03 - slip;
          const u1 = Math.min(slope, (r + 1) * L + 0.04);
          const s = 0.74 + 0.26 * rng.next();
          const warm = 1 - 0.1 * rng.next();
          b.tint(s, s * warm, s * warm);
          const p = [
            at(side, a + g, u0, lift + 0.012),
            at(side, e - g, u0, lift + 0.012),
            at(side, e - g, u1, 0.012),
            at(side, a + g, u1, 0.012),
          ];
          if (o.style === 'TILE' && o.detail === 0) {
            // a shallow roll: the middle of a tile stands higher than its sides
            const m = (a + e) / 2;
            const q0 = b.vert(p[0]);
            const q1 = b.vert(p[1]);
            const q2 = b.vert(p[2]);
            const q3 = b.vert(p[3]);
            b.tint(Math.min(1, s * 1.1), s * warm, s * warm);
            const m0 = b.vert(at(side, m, u0, lift + 0.05));
            const m1 = b.vert(at(side, m, u1, 0.035));
            const f1 = [q0, m0, m1, q3];
            const f2 = [m0, q1, q2, m1];
            b.face(side < 0 ? f1 : f1.reverse(), mat, false);
            b.face(side < 0 ? f2 : f2.reverse(), mat, false);
            b.tint(s * 0.5);
            const l0 = b.vert(at(side, a + g, u0, -0.02));
            const l1 = b.vert(at(side, e - g, u0, -0.02));
            const lip = [l0, l1, q1, m0, q0];
            b.face(side < 0 ? lip : lip.reverse(), mat, false);
          } else {
            quad(side, p, mat);
            b.tint(s * 0.5);
            quad(
              side,
              [
                at(side, a + g, u0, -0.02),
                at(side, e - g, u0, -0.02),
                at(side, e - g, u0, lift + 0.012),
                at(side, a + g, u0, lift + 0.012),
              ],
              mat,
            );
          }
        }
      }
    // ridge caps
    const n = Math.max(1, Math.round(o.length / (o.detail === 0 ? 0.42 : 1.4)));
    for (let i = 0; i < n; i++) {
      const a = x0 + (o.length * i) / n - 0.015;
      const e = x0 + (o.length * (i + 1)) / n + 0.03;
      const s = 0.76 + 0.24 * rng.next();
      const z = 0.075 + 0.012 * rng.next();
      b.tint(s);
      for (const side of [-1, 1]) {
        quad(
          side,
          [
            at(side, a, slope - 0.17, z - 0.03),
            at(side, e, slope - 0.17, z - 0.03),
            at(side, e, slope, z),
            at(side, a, slope, z),
          ],
          mat,
        );
        quad(
          side,
          [
            at(side, a, slope - 0.17, 0),
            at(side, e, slope - 0.17, 0),
            at(side, e, slope - 0.17, z - 0.03),
            at(side, a, slope - 0.17, z - 0.03),
          ],
          mat,
        );
      }
      const y = (side: number, u: number, h: number) => b.vert(at(side, i === n - 1 ? e : a, u, h));
      if (i === 0 || i === n - 1) {
        const cap = [
          y(-1, slope - 0.17, 0),
          y(1, slope - 0.17, 0),
          y(1, slope - 0.17, z - 0.03),
          y(1, slope, z),
          y(-1, slope - 0.17, z - 0.03),
        ];
        b.face(i === n - 1 ? cap : cap.reverse(), mat, false);
      }
    }
    b.tint(1);
  }
  if (o.snow > 0) addRoofSnow(b, o, { at, slope, x0, x1, thick: o.style === 'THATCH' ? thick : 0.09 });
  return ridge;
}

function addRoofSnow(
  b: Shape,
  o: RoofOptions,
  g: {
    at: (side: number, x: number, u: number, n: number) => Vec3;
    slope: number;
    x0: number;
    x1: number;
    thick: number;
  },
): void {
  const nx = Math.max(6, Math.round((g.x1 - g.x0) * (o.detail === 0 ? 3 : 1.2)));
  const nu = 5;
  const noise = new GradientNoise(o.rng.int(0, 1 << 20));
  const depth = 0.1 + 0.16 * o.snow;
  for (const side of [-1, 1]) {
    const rows: number[][] = [];
    for (let j = 0; j <= nu + 1; j++) {
      const row: number[] = [];
      for (let i = 0; i <= nx; i++) {
        const t = i / nx;
        const x = g.x0 - 0.03 + (g.x1 - g.x0 + 0.06) * t;
        const edge =
          0.12 +
          0.2 * Math.abs(noise.noise3(x * 1.1, side, 2)) +
          (1 - o.snow) * 0.6 * Math.abs(noise.noise3(x * 0.5, side, 7));
        const end = Math.min(1, Math.min(t, 1 - t) * nx * 0.75 + 0.45);
        if (j === 0) row.push(b.vert(g.at(side, x, edge, g.thick - 0.03)));
        else {
          const v = (j - 1) / nu;
          const u = edge - 0.03 + (g.slope - edge + 0.03) * v;
          const h =
            depth * end * (j === 1 ? 0.62 : 1) * (0.85 + 0.3 * noise.noise3(x * 0.9, u * 0.9, side + 4));
          row.push(b.vert(g.at(side, x, u, g.thick + h)));
        }
      }
      rows.push(row);
    }
    for (let j = 0; j + 1 < rows.length; j++)
      for (let i = 0; i < nx; i++) {
        const f = [rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]];
        b.face(side < 0 ? f : f.reverse(), S.snow, true);
      }
    for (const i of [0, nx])
      for (let j = 1; j <= nu; j++) {
        const x = i === 0 ? g.x0 - 0.03 : g.x1 + 0.03;
        const u0 = ((j - 1) / nu) * g.slope;
        const u1 = (j / nu) * g.slope;
        const f = [
          b.vert(g.at(side, x, Math.max(0.12, u0), g.thick - 0.03)),
          b.vert(g.at(side, x, u1, g.thick - 0.03)),
          rows[j + 1][i],
          rows[j][i],
        ];
        b.face(side < 0 === (i === 0) ? f.reverse() : f, S.snow, true);
      }
  }
}

/** Courses of rough stone blocks around a rectangle: a footing, a chimney. */
export function addStoneCourses(
  b: Shape,
  o: {
    half: Vec2;
    z0: number;
    z1: number;
    row: number;
    mat?: number;
    rng: Rng;
    jut?: number;
    block?: number;
    taper?: number;
  },
): void {
  const { rng } = o;
  const rows = Math.max(1, Math.round((o.z1 - o.z0) / o.row));
  const h = (o.z1 - o.z0) / rows;
  const len = o.block ?? o.row * 1.9;
  const jut = o.jut ?? 0.05;
  for (let r = 0; r < rows; r++) {
    const k = 1 - ((o.taper ?? 0) * r) / rows;
    const hx = o.half[0] * k;
    const hy = o.half[1] * k;
    const z = o.z0 + r * h;
    for (const [L, D, yaw] of [
      [hx, hy, 0],
      [hy, hx, Math.PI / 2],
      [hx, hy, Math.PI],
      [hy, hx, -Math.PI / 2],
    ] as const) {
      const n = Math.max(1, Math.round((2 * L) / len));
      const cuts = Array.from(
        { length: n + 1 },
        (_, i) =>
          -L + ((2 * L) / n) * (i === 0 || i === n ? i : i + 0.28 * rng.spread(1) + (r % 2 ? 0.2 : -0.2)),
      );
      for (let i = 0; i < n; i++) {
        const start = b.vertexCount;
        const s = 0.72 + 0.28 * rng.next();
        b.tint(s, s * (0.97 + 0.03 * rng.next()), s * (0.93 + 0.07 * rng.next()));
        addBlockFace(
          b,
          cuts[i] + (i ? 0.006 : -jut),
          cuts[i + 1] - (i < n - 1 ? 0.006 : -jut),
          z + 0.005,
          z + h - 0.005,
          jut * (0.7 + 0.6 * rng.next()),
          o.mat ?? S.stone,
        );
        b.place(start, [-Math.sin(yaw) * -D, -Math.cos(yaw) * D, 0], yaw);
      }
    }
  }
  b.tint(1);
}

/** The front of a stone in a wall: a bevelled pad that stands out by `d`. */
function addBlockFace(
  b: Shape,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  d: number,
  mat: number,
): void {
  const c = Math.min(d * 0.9, (z1 - z0) * 0.28, (x1 - x0) * 0.28);
  const o = [b.vert([x0, 0.01, z0]), b.vert([x1, 0.01, z0]), b.vert([x1, 0.01, z1]), b.vert([x0, 0.01, z1])];
  const i = [
    b.vert([x0 + c, -d, z0 + c]),
    b.vert([x1 - c, -d, z0 + c]),
    b.vert([x1 - c, -d, z1 - c]),
    b.vert([x0 + c, -d, z1 - c]),
  ];
  b.face(i, mat, false);
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4;
    b.face([o[k], o[n], i[n], i[k]], mat, false);
  }
}

/** Single bricks or stones that show in a plain wall: a hint of masonry (facade coordinates). */
export function addMasonryHints(
  b: Shape,
  o: {
    x0: number;
    x1: number;
    z0: number;
    z1: number;
    count: number;
    openings: readonly Opening[];
    mat: number;
    rng: Rng;
    size?: Vec2;
    top?: (x: number) => number;
  },
): void {
  const [w, h] = o.size ?? [0.24, 0.085];
  for (let i = 0; i < o.count; i++) {
    const row = Math.floor(o.rng.range(o.z0, o.z1 - h) / h);
    const z = row * h;
    const x = (Math.floor(o.rng.range(o.x0, o.x1 - w) / w) + (row % 2) * 0.5) * w;
    if (x < o.x0 || x + w > o.x1 || z < o.z0) continue;
    if (o.top && Math.min(o.top(x), o.top(x + w)) < z + h + 0.1) continue;
    if (
      o.openings.some(
        (q) =>
          x + w > q.x - q.w / 2 - 0.16 &&
          x < q.x + q.w / 2 + 0.16 &&
          z + h > q.z - 0.16 &&
          z < q.z + q.h + 0.16,
      )
    )
      continue;
    b.tint(0.72 + 0.28 * o.rng.next());
    addBlockFace(b, x + 0.006, x + w - 0.006, z + 0.006, z + h - 0.006, 0.014, o.mat);
  }
  b.tint(1);
}

/** A chimney with a cap and pots. `z0` is where it leaves the roof or the ground. */
export function addChimney(
  b: Shape,
  at: Vec3,
  o: { half: Vec2; top: number; rng: Rng; snow: number; brick?: boolean; detail: 0 | 1 },
): void {
  const start = b.vertexCount;
  const z0 = at[2];
  if (o.detail === 0) {
    b.tint(0.6);
    addBox(b, [-o.half[0] + 0.02, -o.half[1] + 0.02, z0], [o.half[0] - 0.02, o.half[1] - 0.02, o.top], {
      mat: S.stone,
    });
    addStoneCourses(b, {
      half: o.half,
      z0,
      z1: o.top,
      row: o.brick ? 0.13 : 0.24,
      rng: o.rng,
      jut: o.brick ? 0.018 : 0.04,
      block: o.brick ? 0.27 : 0.4,
    });
  } else {
    b.tint(0.82);
    addBox(b, [-o.half[0], -o.half[1], z0], [o.half[0], o.half[1], o.top], { mat: S.stone });
  }
  b.tint(0.9);
  addBevelBox(
    b,
    [-o.half[0] - 0.09, -o.half[1] - 0.09, o.top],
    [o.half[0] + 0.09, o.half[1] + 0.09, o.top + 0.12],
    0.02,
    { mat: S.stone },
  );
  if (o.snow > 0) {
    b.tint(1);
    addBevelBox(
      b,
      [-o.half[0] - 0.08, -o.half[1] - 0.08, o.top + 0.115],
      [o.half[0] + 0.08, o.half[1] + 0.08, o.top + 0.24],
      0.06,
      { mat: S.snow },
    );
  } else {
    const st = b.vertexCount;
    b.tint(0.75);
    addLathe(
      b,
      [
        [0.11, 0],
        [0.1, 0.24],
        [0.125, 0.25],
        [0.125, 0.3],
        [0.085, 0.3],
        [0.08, 0.06],
      ],
      o.detail === 0 ? 10 : 6,
      { mat: S.stone, smooth: true },
    );
    offset(b, st, [0, 0, o.top + 0.12]);
  }
  offset(b, start, [at[0], at[1], 0]);
  b.tint(1);
}

/** A wall lantern: bracket, cap and a glowing pane, its back plate at the origin, reaching to −Y. */
export function addLantern(b: Shape, at: Vec3, size = 1): void {
  const start = b.vertexCount;
  b.tint(1);
  addBox(b, [-0.04, -0.02, -0.1], [0.04, 0.01, 0.14], { mat: S.iron });
  addTube(
    b,
    [
      [0, 0, 0.1],
      [0, -0.1, 0.16],
      [0, -0.19, 0.12],
    ],
    0.013,
    5,
    { mat: S.iron, smooth: true },
  );
  const s2 = b.vertexCount;
  addLathe(
    b,
    [
      [0, 0.17],
      [0.03, 0.15],
      [0.1, 0.09],
      [0.1, 0.075],
      [0.07, 0.075],
    ],
    6,
    { mat: S.iron },
  );
  addLathe(
    b,
    [
      [0.052, -0.09],
      [0.07, 0.075],
    ],
    6,
    { mat: S.lamp },
  );
  addLathe(
    b,
    [
      [0, -0.14],
      [0.03, -0.125],
      [0.062, -0.1],
      [0.062, -0.085],
      [0, -0.085],
    ],
    6,
    { mat: S.iron },
  );
  for (let i = 0; i < 6; i++) {
    const a = (TAU * i) / 6;
    addTube(
      b,
      [
        [Math.cos(a) * 0.056, Math.sin(a) * 0.056, -0.09],
        [Math.cos(a) * 0.074, Math.sin(a) * 0.074, 0.075],
      ],
      0.006,
      3,
      { mat: S.iron },
    );
  }
  offset(b, s2, [0, -0.19, 0]);
  b.place(start, at, 0, size);
}

/** Outline of a gable from −w/2 to w/2: straight sides up to `z`, then to the ridge. */
export function gableOutline(w: number, z0: number, z: number, ridge: number): Vec2[] {
  return [
    [-w / 2, z0],
    [w / 2, z0],
    [w / 2, z],
    [0, ridge],
    [-w / 2, z],
  ];
}

/** Firewood stacked against a wall: its back at y = 0. */
export function addWoodpile(
  b: Shape,
  at: Vec3,
  o: { length: number; height: number; rng: Rng; yaw?: number },
): void {
  const start = b.vertexCount;
  const r = 0.075;
  const rows = Math.max(2, Math.floor(o.height / (r * 1.75)));
  for (let j = 0; j < rows; j++) {
    const n = Math.floor(o.length / (r * 2.05)) - (j % 2);
    for (let i = 0; i < n; i++) {
      const q = r * o.rng.range(0.82, 1.06);
      const x = -o.length / 2 + r + (j % 2) * r + i * r * 2.05;
      const s2 = b.vertexCount;
      const l = o.rng.range(0.3, 0.38);
      const f0 = b.faceCount;
      b.tint(o.rng.range(0.72, 1));
      addLathe(
        b,
        [
          [0, 0],
          [q, 0],
          [q, l],
          [0, l],
        ],
        6,
        { mat: S.timber, smooth: false, angle0: o.rng.range(0, 1) },
      );
      for (let f = f0; f < b.faceCount; f++)
        if (
          Math.abs(b.position(b.faces[f][0])[2] - b.position(b.faces[f][1])[2]) < 1e-6 &&
          Math.abs(b.position(b.faces[f][1])[2] - b.position(b.faces[f][2])[2]) < 1e-6
        )
          b.faceMats[f] = S.cut;
      // lying along Y, the cut ends to the front
      b.move(s2, [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, x, 0, r + j * r * 1.76, 1]);
    }
  }
  b.tint(1);
  b.place(start, at, o.yaw ?? 0);
}

/** A hanging or standing board with a carved outline, for signs: middle at the origin, facing −Y. */
export function addSignBoard(
  b: Shape,
  w: number,
  h: number,
  form: 'OVAL' | 'SHIELD' | 'BOARD' | 'BANNER',
  o: { mat: number; rim: number; depth?: number },
): void {
  const d = o.depth ?? 0.05;
  const line: Vec2[] =
    form === 'OVAL'
      ? arc(0, 0, w / 2, 0, TAU * (17 / 18), 17, h / 2)
      : form === 'SHIELD'
        ? [
            [-w / 2, h / 2],
            [-w / 2, -h * 0.05],
            ...arc(0, -h * 0.05, w / 2, Math.PI, TAU, 8, h * 0.45).slice(1, -1),
            [w / 2, -h * 0.05],
            [w / 2, h / 2],
          ]
        : [
            [-w / 2, -h / 2],
            [w / 2, -h / 2],
            [w / 2, h / 2],
            [-w / 2, h / 2],
          ];
  addPanel(b, line, -d / 2, d / 2, { mat: o.rim });
  const k = form === 'BOARD' || form === 'BANNER' ? 1 - 0.09 / Math.min(1, h + 0.4) : 0.88;
  const inner = line.map(([x, z]): Vec2 => [x * k, z * (form === 'BOARD' ? 1 - 0.14 : k)]);
  addPanel(b, inner, -d / 2 - 0.012, d / 2 + 0.012, { mat: o.mat });
}
