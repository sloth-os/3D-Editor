import type { Vec3 } from '../math/types';
import { cross3, normalize3 } from '../math/vec3';
import { fieldGradient, projectToField, surfaceNet } from '../generate/surface-nets';
import { ellipsoidShape, ShapeField } from './field';
import { addLock, ease, lockLine, Scalp, type HairHold, type HairSurface, type HatRoom } from './hair-lock';
import { hairPlan, lineHeight, type Hairline, type HairPlan } from './hair-styles';
import { massOf, type BodyShape } from './shape';
import {
  addBand,
  evenLoop,
  keepFaces,
  mergeSurface,
  openLoops,
  partCrowded,
  splitAlong,
  surfaceOf,
  type Surface,
} from './surface';

/*
 * The hair of a character: a cap over the skull and, on it, the locks of its cut. Under a hat it lies
 * flat, and what sticks out below the brim keeps its shape.
 */

/** Material slots of the hair. */
export const HAIR_LOCKS = 0;
export const HAIR_TIE = 1;
/** The layer under the locks: matt, and the skin shining through where it is shaved. */
export const HAIR_CAP = 2;

/** Fineness by detail: vertices round a strand, rows a head height. */
const GRAINS = [
  { across: 5, along: 7 },
  { across: 7, along: 11 },
  { across: 10, along: 18 },
] as const;

/** The hair of a character, or null for a bald one. */
export function hairSurface(
  shape: BodyShape,
  cell: number,
  around: { clothes?: readonly { field: ShapeField; gap: number }[]; hat?: HatRoom | null } = {},
): HairSurface | null {
  const { style, length, volume } = shape.design.hair;
  const plan = hairPlan(style, { seed: shape.design.seed, length, volume });
  if (!plan) return null;
  const scalp = new Scalp(shape, around.clothes);
  const grain = GRAINS[shape.design.detail];
  const h: HairSurface = {
    surface: surfaceOf([], []),
    colors: [],
    holds: [],
    along: [],
    shaved: !!plan.cap?.shaved,
  };
  if (plan.cap) addPart(h, capOf(shape, cell, plan.cap), () => plan.cap!.shade, null);
  if (plan.masses?.length) addMasses(h, scalp, plan.masses, cell);
  for (const k of plan.locks) addLock(h, scalp, k, grain);
  for (const p of plan.plaits ?? []) addPlait(h, scalp, p, grain);
  for (const t of plan.ties ?? []) addTie(h, scalp, t, grain.across + 9);
  if (around.hat) pressUnder(h.surface, scalp, around.hat);
  return h;
}

function addPart(h: HairSurface, s: Surface, shade: (v: number) => number, hold: HairHold): void {
  mergeSurface(h.surface, s);
  for (let v = 0; v < s.positions.length / 3; v++) {
    const c = shade(v);
    h.colors.push(c, c, c, 1);
    h.holds.push(hold);
    // (it falls from the crown on all sides)
    const [x, y, z] = s.positions.slice(v * 3, v * 3 + 3);
    h.along?.push(0.5 + Math.atan2(x, -y) / (2 * Math.PI), z);
  }
}

/** The layer over the skull, cut along the hairline and finished with a soft edge. */
function capOf(shape: BodyShape, cell: number, cap: NonNullable<HairPlan['cap']>): Surface {
  const { H, chin } = shape.skeleton.face;
  const f = new ShapeField();
  for (const [k, b] of shape.skull.slice(0, 2).entries())
    f.add(
      massOf({ ...b, radii: b.radii.map((r) => r + (k ? 0.6 : 1) * cap.room * H) as Vec3 }),
      k ? 0.1 * H : 0,
    );
  const step = 1.7 * cell;
  const { min, max } = f.bounds(2 * step);
  const net = surfaceNet(f, { min, max, cell: step });
  const near = (p: Readonly<Vec3>) => f.near(p[0], p[1], p[2], 2 * step);
  const onto = (p: Vec3): Vec3 => projectToField(near(p), p, 0.02 * step, step, 2);
  const height = (line: Hairline, p: Readonly<Vec3>): number =>
    chin + H * lineHeight(line, (Math.atan2(p[0], -(p[1] - 0.03 * H)) * 180) / Math.PI);
  let s = surfaceOf(net.positions, net.quads, HAIR_CAP);
  s = keepFaces(s, splitAlong(s, (p) => p[2] - height(cap.line, p), onto).positive);
  if (cap.top) s = keepFaces(s, splitAlong(s, (p) => height(cap.top!, p) - p[2], onto).positive);
  const normal = (p: Readonly<Vec3>): Vec3 =>
    normalize3(fieldGradient(near(p), p[0], p[1], p[2], 0.2 * step));
  const r = Math.max(0.6 * cap.room, 0.012) * H;
  for (const loop of openLoops(s)) {
    const edge = loop.map(
      (v) => [s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]] as Vec3,
    );
    addBand(s, evenLoop(edge, 0.7 * step), normal, {
      mat: HAIR_CAP,
      profile: [
        [-0.8 * r, -0.02 * r],
        [-0.1 * r, -0.05 * r],
        [0.5 * r, -0.4 * r],
        [0.7 * r, -1 * r],
        [0.5 * r, -2 * r],
      ],
    });
  }
  return s;
}

/** Hair that is one soft body: a knot, a cloud of curls. */
function addMasses(
  h: HairSurface,
  scalp: Scalp,
  masses: NonNullable<HairPlan['masses']>,
  cell: number,
): void {
  const { H, chin } = scalp;
  const f = new ShapeField();
  const many = masses.length > 4;
  for (const m of masses)
    f.add(
      ellipsoidShape([m.c[0] * H, m.c[1] * H, chin + m.c[2] * H], m.r.map((r) => r * H) as Vec3),
      many ? 0.04 * H : 0,
    );
  const step = (many ? 0.95 : 1.1) * cell;
  const { min, max } = f.bounds(2 * step);
  const net = surfaceNet(f, { min, max, cell: step });
  let s = surfaceOf(net.positions, net.quads);
  // the inside of a cloud is never seen
  if (many) s = keepFaces(s, shellOf(s, [0, 0.04 * H, chin + 0.6 * H]));
  partCrowded(s);
  const middle: Vec3 = [0, 0.04 * H, chin + 0.6 * H];
  const far = (v: number) =>
    Math.hypot(s.positions[v * 3], s.positions[v * 3 + 1] - middle[1], s.positions[v * 3 + 2] - middle[2]) /
    H;
  // the hollows between the curls are dark
  const reach = many ? Math.max(...Array.from({ length: s.positions.length / 3 }, (_, v) => far(v))) : 1;
  addPart(h, s, (v) => (many ? 0.5 + 0.62 * ease(reach - 0.13, reach - 0.015, far(v)) : 0.8), null);
}

/** Faces that do not look back to the middle: the flanks between two curls belong to what one sees. */
function shellOf(s: Surface, c: Readonly<Vec3>): number[] {
  const at = (v: number): Vec3 => [s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]];
  const keep: number[] = [];
  s.faces.forEach((f, i) => {
    const [p, q, r] = [at(f[0]), at(f[1]), at(f[2])];
    const n = cross3([q[0] - p[0], q[1] - p[1], q[2] - p[2]], [r[0] - p[0], r[1] - p[1], r[2] - p[2]]);
    const out: Vec3 = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    const away = n[0] * out[0] + n[1] * out[1] + n[2] * out[2];
    if (away > -0.6 * Math.hypot(...n) * Math.hypot(...out)) keep.push(i);
  });
  return keep;
}

/** A plait: three strands that cross over each other, tied at the end over a loose tuft. */
function addPlait(
  h: HairSurface,
  scalp: Scalp,
  k: NonNullable<HairPlan['plaits']>[number],
  grain: (typeof GRAINS)[number],
): void {
  const { H } = scalp;
  const pitch = 3.1 * k.width[0] * H;
  let long = 0;
  const mids = lockLine(scalp, k.path, (l) => {
    long = l;
    return Math.round((l / pitch) * (grain.along * 0.9 + 3));
  });
  const rows = mids.length - 1;
  const around = grain.across + 1;
  const chain = (t: number): HairHold => [{ name: k.chain, share: ease(0, k.hold, t) }];
  for (let q = 0; q < 3; q++) {
    const s = surfaceOf([], []);
    const colors: number[] = [];
    const holds: HairHold[] = [];
    const centre = (i: number): Vec3 => {
      const m = mids[Math.min(rows, Math.max(0, i))];
      const t = i / rows;
      const w = (k.width[0] + (k.width[1] - k.width[0]) * t) * H * (0.75 + 0.25 * ease(0, 0.12, t));
      const f = 2 * Math.PI * ((long * t) / pitch + q / 3);
      const [x, y] = [0.6 * w * Math.sin(f), 0.34 * w * Math.sin(2 * f) + 0.4 * w];
      return [0, 1, 2].map((d) => m.p[d] + m.side[d] * x + m.up[d] * y) as Vec3;
    };
    for (let i = 0; i <= rows; i++) {
      const t = i / rows;
      const [a, b] = [centre(Math.max(0, i - 1)), centre(Math.min(rows, i + 1))];
      const dir = normalize3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
      const side = normalize3(cross3(dir, mids[i].up));
      const up = cross3(side, dir);
      const p = centre(i);
      const w = (k.width[0] + (k.width[1] - k.width[0]) * t) * H * (0.75 + 0.25 * ease(0, 0.12, t));
      for (let e = 0; e < around; e++) {
        const f = (2 * Math.PI * e) / around;
        const [x, y] = [Math.cos(f) * 0.5 * w, Math.sin(f) * 0.4 * w];
        for (let d = 0; d < 3; d++) s.positions.push(p[d] + side[d] * x + up[d] * y);
        const v = 0.62 + 0.45 * ease(-0.3, 1, Math.sin(f) * Math.abs(Math.cos(0.5 * f)) + 0.35 * Math.sin(f));
        colors.push(v, v, v, 1);
        holds.push(chain(t));
        h.along?.push((q + e / around) / 3, 1 - t);
      }
    }
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < around; j++) {
        const [a, b] = [i * around, (i + 1) * around];
        const r = (j + 1) % around;
        s.faces.push([a + j, b + j, b + r, a + r]);
      }
    s.faces.push(Array.from({ length: around }, (_, j) => j));
    s.faces.push(Array.from({ length: around }, (_, j) => rows * around + around - 1 - j));
    s.materials = s.faces.map(() => HAIR_LOCKS);
    mergeSurface(h.surface, s);
    h.colors.push(...colors);
    h.holds.push(...holds);
  }
  // the tie and what hangs out of it
  const end = mids[rows];
  const w = k.width[1] * H;
  const local = (p: Readonly<Vec3>): Vec3 => [p[0] / H, p[1] / H, (p[2] - scalp.chin) / H];
  const off = (d: number, out: number): Vec3 =>
    local([0, 1, 2].map((j) => end.p[j] + end.dir[j] * d + end.up[j] * out) as Vec3);
  addTie(
    h,
    scalp,
    { at: { p: off(0, 0.4 * w) }, way: end.dir, r: (0.85 * w) / H, thick: (0.45 * w) / H, chain: k.chain },
    grain.across + 5,
  );
  // a brush of hair: full below the band, then drawn together to a point, in strands that part a little
  const strands = 5;
  for (let i = 0; i < strands; i++) {
    const f = (2 * Math.PI * (i + 0.25)) / strands;
    const [x, y] = [Math.cos(f), Math.sin(f)];
    const at = (d: number, r: number): Vec3 =>
      local(
        [0, 1, 2].map(
          (j) => end.p[j] + end.dir[j] * d * w + (end.side[j] * x * r + end.up[j] * (0.4 + y * r)) * w,
        ) as Vec3,
      );
    const long = 3.3 + 0.5 * Math.cos(2.4 * i);
    addLock(
      h,
      scalp,
      {
        path: [{ p: at(0, 0.18) }, { p: at(0.9, 0.5) }, { p: at(0.62 * long, 0.42) }, { p: at(long, 0.1) }],
        width: (0.95 * w) / H,
        thick: (0.85 * w) / H,
        flat: 0,
        root: 0.7,
        belly: 0.35,
        fan: 0.1,
        chain: [{ name: k.chain, share: 1 }],
        hold: -1,
      },
      grain,
    );
  }
}

/** A band round gathered hair. */
function addTie(
  h: HairSurface,
  scalp: Scalp,
  k: NonNullable<HairPlan['ties']>[number],
  around: number,
): void {
  const { H } = scalp;
  const c = scalp.place(k.at);
  const n = normalize3(k.way as Vec3);
  const x = normalize3(cross3(n, Math.abs(n[2]) > 0.8 ? [0, 1, 0] : [0, 0, 1]));
  const y = cross3(n, x);
  const first = h.surface.positions.length / 3;
  const ring = 7;
  for (let i = 0; i < around; i++) {
    const a = (2 * Math.PI * i) / around;
    const out = [0, 1, 2].map((d) => x[d] * Math.cos(a) + y[d] * Math.sin(a)) as Vec3;
    for (let j = 0; j < ring; j++) {
      const b = (2 * Math.PI * j) / ring;
      const [r, l] = [(k.r + 0.5 * k.thick * Math.cos(b)) * H, 0.8 * k.thick * Math.sin(b) * H];
      for (let d = 0; d < 3; d++) h.surface.positions.push(c[d] + out[d] * r + n[d] * l);
      h.colors.push(1, 1, 1, 1);
      h.along?.push(i / around, j / ring);
      h.holds.push(k.chain ? [{ name: k.chain, share: 1 }] : null);
    }
  }
  for (let i = 0; i < around; i++)
    for (let j = 0; j < ring; j++) {
      const [a, b] = [first + i * ring, first + ((i + 1) % around) * ring];
      const r = (j + 1) % ring;
      h.surface.faces.push([a + j, b + j, b + r, a + r]);
      h.surface.materials.push(HAIR_TIE);
    }
}

/** Presses the hair under a hat flat on the head, softly towards the brim. */
function pressUnder(s: Surface, scalp: Scalp, hat: HatRoom): void {
  const p = s.positions;
  for (let v = 0; v < p.length; v += 3) {
    let q: Vec3 = [p[v], p[v + 1], p[v + 2]];
    const deep = hat.under(q);
    // it is flat at the edge already and stands off again below it
    if (deep <= -0.13 * scalp.H) continue;
    const w = ease(-0.13 * scalp.H, -0.01 * scalp.H, deep);
    for (let i = 0; i < 3; i++) {
      const high = scalp.over(q) - hat.room;
      if (high <= 0) break;
      const n = scalp.out(q);
      q = [q[0] - n[0] * high * w, q[1] - n[1] * high * w, q[2] - n[2] * high * w];
      if (w < 1) break;
    }
    [p[v], p[v + 1], p[v + 2]] = q;
  }
}
