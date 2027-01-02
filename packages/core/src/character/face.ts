import type { Vec3 } from '../math/types';
import { cross3, normalize3 } from '../math/vec3';
import { SIDES, sideSign, type Side } from '../desk/characters/rig';
import { fieldGradient, projectToField, surfaceNet, type SignedField } from '../generate/surface-nets';
import { beardArea, beardSurface } from './beard';
import { beardStrands, browStrands, lashStrands, type BrowPlace, type StrandTag } from './face-strands';
import { Scalp, type HairHold } from './hair-lock';
import { Ribbons } from './strand-cards';
import { ShapeField, ellipsoidShape } from './field';
import { lidEdge, lidTurn, onEyeball, type FaceMeasures } from './face-measures';
import { creatureEars, noseSurface, whiskers, type CreatureEars } from './creature';
import { formOf } from './species';
import { loftOf, massOf, pastNeck, type BodyShape } from './shape';
import { mergeSurface, openLoops, surfaceOf, type Surface } from './surface';

/*
 * The head: a grid of quads wrapped round a field (skull, cheeks, nose, the balls of the lids), in
 * which the cells at the eyes and at the mouth are replaced by rings, so that lids can close and lips
 * can open and round without a crease in the wrong place. Everything the expressions move belongs to
 * this one mesh: skin, lips, brows, lashes, teeth and tongue. Each vertex says what it is part of; the
 * weights (`faceWeights`) and the shape keys (face-keys.ts) go by that.
 */

/** Material slots of the head. */
export const HEAD_SLOTS = [
  'skin',
  'brows',
  'lashes',
  'mouth',
  'teeth',
  'tongue',
  'beard',
  'nose',
  'whiskers',
  'beard_strands',
  'brow_strands',
  'lash_strands',
] as const;
export type HeadSlot = (typeof HEAD_SLOTS)[number];
const slot = (s: HeadSlot): number => HEAD_SLOTS.indexOf(s);

export type FaceZone =
  | 'skin'
  | 'lid'
  | 'lip'
  | 'bag'
  | 'brow'
  | 'lash'
  | 'teeth_upper'
  | 'teeth_lower'
  | 'tongue'
  | 'ear'
  | 'beard'
  | 'nose';

/** What the vertices of the head are part of. */
export interface FaceInfo {
  zone: FaceZone[];
  /** Lids: the eye. */
  side: (Side | null)[];
  /** Lids: how far a vertex turns with the lid's edge, 0…1; lips: 1 at the lips, less in the skin round them. */
  near: number[];
  /** Lips and bag: +1 the upper, −1 the lower lip, between them at the corners. */
  half: number[];
  /** Lids: angle about the eye's X axis the edge has to turn by to meet the other lid. */
  turn: number[];
  /** Lips: how much lip there is (its colour). */
  lip: number[];
  /** Beard: the place of the skin a vertex moves with. */
  root: (Vec3 | null)[];
}

export interface FaceMesh {
  surface: Surface;
  info: FaceInfo;
  measures: FaceMeasures;
  /** Height of the bare face over the plane y = 0 at (x, z): where skin slides along. */
  front: (x: number, z: number) => number;
  /** The rings of skin round each eye, from the face to the lids' edge: the same columns in each. */
  lids: Record<Side, number[][]>;
  /** The open edge at the neck. */
  neck: number[];
  /** The beard's vertices: the first, their colours and what they swing with. */
  beard: { first: number; colors: number[]; holds: HairHold[] } | null;
  /** The ears of a creature. */
  ears: (CreatureEars & { first: number }) | null;
  /** Ribbons of strands on beard, brows and lashes, with all that is told per vertex of them. */
  strands: {
    first: number;
    colors: number[];
    along: number[];
    normals: number[];
    holds: HairHold[];
    /** Of the beard under them, which has strands of its own. */
    beardAlong: number[];
  } | null;
}

/** Fineness by detail: columns, rows, rings of skin round eye and mouth. */
const GRIDS = [
  { columns: 48, rows: 30, rings: 3 },
  { columns: 72, rows: 44, rings: 4 },
  { columns: 104, rows: 62, rings: 6 },
] as const;

const ease = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const mix = (a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** The head's field: skull, neck and nose, with the balls of the lids or (`eyes` false) without sockets and nose. */
export function headField(shape: BodyShape, features = true): ShapeField {
  const m = shape.skeleton.face;
  const { H } = m;
  const f = new ShapeField();
  f.add(loftOf(shape.torso), 0);
  for (const S of SIDES) f.add(loftOf(shape.slope[S]), shape.seam.neck);
  f.add(loftOf(shape.neck), shape.seam.neck);
  for (const b of shape.skull) f.add(massOf(b), b.k);
  if (!features) return f;
  // the sockets: a fold over each lid, deeper towards the nose
  for (const S of SIDES) {
    const [x, , z] = m.eye[S];
    const s = sideSign(S);
    const k = m.eyeR / H;
    f.cut(
      ellipsoidShape(
        [x - s * 0.012 * H, -0.475 * H, z + 0.3 * m.eyeR],
        [1.12 * k * H, 0.1 * H, 0.98 * k * H],
      ),
      0.05 * H,
    );
  }
  if (shape.design.species === 'person') addNose(f, shape);
  for (const S of SIDES) f.add(ellipsoidShape(m.eye[S], [m.lidR, m.lidR, m.lidR]), 0.022 * H);
  return f;
}

function addNose(f: ShapeField, shape: BodyShape): void {
  const m = shape.skeleton.face;
  const { H, noseK: k, nose } = m;
  const kind = shape.design.face.nose;
  const tip =
    { button: 0.047, snub: 0.046, round: 0.062, straight: 0.044, long: 0.046, broad: 0.056, hooked: 0.048 }[
      kind
    ] *
    H *
    k;
  const wing = { button: 0, snub: 0.55, round: 0.7, straight: 0.6, long: 0.65, broad: 1, hooked: 0.75 }[kind];
  const wide = kind === 'broad' ? 1.3 : kind === 'button' ? 1.12 : 1;
  const c: Vec3 = [0, nose[1] + 0.92 * tip, nose[2]];
  // the bridge, from between the eyes down to the tip
  if (kind !== 'button') {
    const top: Vec3 = [0, -0.385 * H, m.eye.L[2] + 0.02 * H];
    const hump = kind === 'hooked' ? 0.022 * H : kind === 'snub' ? -0.012 * H : 0;
    for (let i = 1; i <= 4; i++) {
      const t = i / 5;
      const p = mix(top, [0, c[1] - 0.1 * tip, c[2]], t);
      const r = tip * (0.42 + 0.38 * t);
      f.add(
        ellipsoidShape([0, p[1] - hump * Math.sin(Math.PI * t) + 0.2 * r, p[2]], [r, r, 1.5 * r]),
        0.03 * H,
      );
    }
  } else
    f.add(ellipsoidShape([0, c[1] + 0.03 * H, c[2] + 0.055 * H], [0.024 * H, 0.03 * H, 0.06 * H]), 0.045 * H);
  if (wing > 0)
    for (const s of [1, -1])
      f.add(
        ellipsoidShape(
          [s * tip * (0.75 + 0.22 * wide), c[1] + 0.55 * tip, c[2] - 0.12 * tip],
          [tip * 0.52 * wing * wide, tip * 0.7, tip * 0.5],
        ),
        0.02 * H,
      );
  f.add(ellipsoidShape(c, [tip * wide, tip * 0.95, tip * (kind === 'hooked' ? 1.05 : 0.92)]), 0.026 * H);
  if (kind !== 'button' && shape.design.detail > 0)
    for (const s of [1, -1])
      f.cut(
        ellipsoidShape(
          [s * tip * 0.48 * wide, c[1] + 0.1 * tip, c[2] - 1.02 * tip],
          [0.24 * tip, 0.34 * tip, 0.3 * tip],
        ),
        0.012 * H,
      );
}

/** Where a ray from inside a field first leaves it. */
function exitOf(f: ShapeField, o: Readonly<Vec3>, d: Readonly<Vec3>, reach: number): Vec3 {
  let t = 0;
  let last = 0;
  const at = (s: number) => f.value(o[0] + d[0] * s, o[1] + d[1] * s, o[2] + d[2] * s);
  for (let i = 0; i < 200 && t < reach; i++) {
    const v = at(t);
    if (v >= 0) break;
    last = t;
    t += Math.max(0.004 * reach, -0.6 * v);
  }
  for (let i = 0; i < 16; i++) {
    const mid = (last + t) / 2;
    if (at(mid) < 0) last = mid;
    else t = mid;
  }
  return [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
}

/** Height field of the front of a face, sampled once and read smoothly. */
function frontSurface(f: ShapeField, m: FaceMeasures): (x: number, z: number) => number {
  const { H, chin } = m;
  const n = 72;
  const x0 = -0.42 * H;
  const z0 = chin - 0.06 * H;
  const step = (0.84 * H) / (n - 1);
  const y = new Float64Array(n * n);
  const from = Math.min(-0.6 * H, m.nose[1] - 0.12 * H);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = x0 + i * step;
      const z = z0 + j * step;
      let t = from;
      for (let k = 0; k < 80; k++) {
        const v = f.value(x, t, z);
        if (v < 1e-4 * H || t > 0.05 * H) break;
        t += Math.max(0.002 * H, 0.7 * v);
      }
      y[j * n + i] = Math.min(t, 0.05 * H);
    }
  return (x, z) => {
    const u = Math.min(n - 1.001, Math.max(0, (x - x0) / step));
    const v = Math.min(n - 1.001, Math.max(0, (z - z0) / step));
    const [i, j] = [Math.floor(u), Math.floor(v)];
    const [a, b] = [u - i, v - j];
    const q = (p: number, r: number) => y[(j + r) * n + i + p];
    return (q(0, 0) * (1 - a) + q(1, 0) * a) * (1 - b) + (q(0, 1) * (1 - a) + q(1, 1) * a) * b;
  };
}

/** Collects vertices with what they are part of. */
class FaceBuilder {
  readonly s = surfaceOf([], []);
  readonly info: FaceInfo = { zone: [], side: [], near: [], half: [], turn: [], lip: [], root: [] };

  vertex(
    p: Readonly<Vec3>,
    zone: FaceZone,
    x: Partial<{ side: Side; near: number; half: number; turn: number; lip: number }> = {},
  ): number {
    this.s.positions.push(p[0], p[1], p[2]);
    this.tag(zone, x);
    return this.s.positions.length / 3 - 1;
  }

  tag(
    zone: FaceZone,
    x: Partial<{ side: Side; near: number; half: number; turn: number; lip: number }> = {},
  ): void {
    const i = this.info;
    i.zone.push(zone);
    i.side.push(x.side ?? null);
    i.near.push(x.near ?? 0);
    i.half.push(x.half ?? 0);
    i.turn.push(x.turn ?? 0);
    i.lip.push(x.lip ?? 0);
    i.root.push(null);
  }

  face(f: number[], mat: HeadSlot): void {
    this.s.faces.push(f);
    this.s.materials.push(slot(mat));
  }

  at(v: number): Vec3 {
    const p = this.s.positions;
    return [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]];
  }

  put(v: number, p: Readonly<Vec3>): void {
    this.s.positions[v * 3] = p[0];
    this.s.positions[v * 3 + 1] = p[1];
    this.s.positions[v * 3 + 2] = p[2];
  }

  /** A closed surface of its own, all of one zone. */
  add(
    s: Surface,
    mat: HeadSlot,
    zone: FaceZone,
    x: (p: Vec3) => Partial<{ side: Side; near: number; half: number; turn: number }> = () => ({}),
  ): void {
    const n = s.positions.length / 3;
    mergeSurface(this.s, { ...s, materials: s.faces.map(() => slot(mat)) });
    for (let v = 0; v < n; v++)
      this.tag(zone, x([s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]]));
  }
}

/** The whole head at rest, open at the neck. */
export function faceMesh(
  shape: BodyShape,
  neckCell: number,
  clothes: readonly { field: ShapeField; gap: number }[] = [],
): FaceMesh {
  const m = shape.skeleton.face;
  const creature = formOf(shape.design.species);
  const { H, chin } = m;
  const grid = GRIDS[shape.design.detail];
  const field = headField(shape);
  const bare = headField(shape, false);
  const front = frontSurface(bare, m);
  const b = new FaceBuilder();
  const NU = grid.columns;
  const C = NU / 2;
  const past = pastNeck(shape);
  const O: Vec3 = [0, -0.02 * H, chin + 0.46 * H];

  // ---- the grid: longitudes closer together in front, rows closer together over the face
  const theta = (i: number): number => {
    const t = (2 * Math.PI * (i - C)) / NU;
    return t - 0.42 * Math.sin(t);
  };
  const way = (th: number, ph: number): Vec3 => [
    Math.sin(ph) * Math.sin(th),
    -Math.sin(ph) * Math.cos(th),
    Math.cos(ph),
  ];
  const DEG = Math.PI / 180;
  const jawRow = 146 * DEG;
  const low = Math.round(grid.rows * 0.86);
  const dense = (ph: number) => 0.55 + 0.75 * ease(38 * DEG, 78 * DEG, ph);
  const phis: number[] = [];
  {
    const steps = 720;
    const sum = [0];
    for (let i = 0; i < steps; i++) sum.push(sum[i] + dense((jawRow * (i + 0.5)) / steps));
    let i = 0;
    for (let j = 0; j <= low; j++) {
      const want = (sum[steps] * j) / low;
      while (i < steps && sum[i + 1] < want) i++;
      phis.push(
        (jawRow * (i + (want - sum[i]) / Math.max(1e-9, sum[Math.min(steps, i + 1)] - sum[i]))) / steps,
      );
    }
  }
  const NV = grid.rows;
  const ids: number[][] = [];
  const crown = b.vertex(exitOf(field, O, [0, 0, 1], H), 'skin');
  const places: Vec3[][] = [];
  const bottoms: number[] = [];
  for (let i = 0; i < NU; i++) {
    const th = theta(i);
    // where the ray meets the seam of the neck
    let [a, z] = [100 * DEG, 178 * DEG];
    for (let k = 0; k < 26; k++) {
      const mid = (a + z) / 2;
      if (past(exitOf(field, O, way(th, mid), 1.2 * H)) > 0.4 * neckCell) a = mid;
      else z = mid;
    }
    bottoms.push(a);
  }
  for (let j = 0; j <= NV; j++) {
    const row: Vec3[] = [];
    for (let i = 0; i < NU; i++) {
      const th = theta(i);
      const end = bottoms[i];
      const top = Math.min(jawRow, end - 2 * DEG);
      const ph = j <= low ? (phis[j] / jawRow) * top : top + ((end - top) * (j - low)) / (NV - low);
      row.push(j === 0 ? b.at(crown) : exitOf(field, O, way(th, ph), 1.2 * H));
    }
    places.push(row);
  }

  // ---- the cells the eyes and the mouth take
  const taken = new Map<number, 'L' | 'R' | 'mouth'>();
  // on a muzzle the rings end before its sides turn back to the cheeks
  const wide = creature
    ? Math.max(1.26, Math.min(1.5, (0.98 * creature.head.muzzle.w * H) / m.mouth.half))
    : 1.5;
  const back = creature ? front(1.12 * m.mouth.half, m.mouth.z) + 0.05 * H : Infinity;
  const cell = (i: number, j: number) => j * NU + ((i + NU) % NU);
  for (let j = 1; j < NV; j++)
    for (let i = 0; i < NU; i++) {
      const p = [places[j][i], places[j][(i + 1) % NU], places[j + 1][i], places[j + 1][(i + 1) % NU]];
      const q = [0, 1, 2].map((k) => (p[0][k] + p[1][k] + p[2][k] + p[3][k]) / 4) as Vec3;
      if (q[1] > -0.1 * H) continue;
      for (const S of SIDES) {
        const e = m.eye[S];
        const out = sideSign(S) * (q[0] - e[0]);
        const u = out / (out < 0 ? 1.2 * m.eyeR : 1.3 * m.eyeR);
        const v = (q[2] - e[2]) / ((q[2] > e[2] ? 1.22 : 1.12) * m.eyeR);
        if (u * u + v * v < 1 && sideSign(S) * q[0] > 0.016 * H) taken.set(cell(i, j), S);
      }
      const u = q[0] / (wide * m.mouth.half);
      const v = (q[2] - m.mouth.z) / ((q[2] > m.mouth.z ? 0.075 : 0.085) * H);
      if (u * u + v * v < 1 && q[1] < back) taken.set(cell(i, j), 'mouth');
    }
  // two openings that touch would become one: on a coarse grid large eyes give way, the mouth to the eyes
  const near = [...taken].filter(([k, who]) => {
    const [i, j] = [k % NU, Math.floor(k / NU)];
    for (const a of [-1, 0, 1])
      for (const c of [-1, 0, 1]) {
        const other = taken.get(cell(i + a, j + c));
        if (other && other !== who && (who === 'mouth' || other !== 'mouth')) return true;
      }
    return false;
  });
  for (const [k] of near) taken.delete(k);
  const used = new Set<number>();
  for (let j = 1; j < NV; j++)
    for (let i = 0; i < NU; i++)
      if (!taken.has(cell(i, j)))
        for (const [a, c] of [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ])
          used.add(cell(i + a, j + c));
  for (let j = 0; j <= NV; j++)
    ids.push(
      Array.from({ length: NU }, (_, i) =>
        j === 0 ? crown : used.has(cell(i, j)) || j === 1 || j === NV ? b.vertex(places[j][i], 'skin') : -1,
      ),
    );
  const id = (i: number, j: number) => ids[j][(i + NU) % NU];
  for (let i = 0; i < NU; i++) b.face([crown, id(i, 1), id(i + 1, 1)], 'skin');
  for (let j = 1; j < NV; j++)
    for (let i = 0; i < NU; i++)
      if (!taken.has(cell(i, j))) b.face([id(i, j), id(i, j + 1), id(i + 1, j + 1), id(i + 1, j)], 'skin');
  const skinFaces = b.s.faces.length;
  const gridEnd = b.s.positions.length / 3;
  const still = new Set([crown, ...ids[NV]]);
  // under the jaw the rays graze the skin: there the grid needs longer to settle into the fold of the neck
  const settled = new Set(still);
  for (let v = 0; v < gridEnd; v++) if (b.at(v)[2] > chin + 0.16 * H) settled.add(v);
  evenOut(b, field, settled, skinFaces, gridEnd, 14, 0.02 * H);
  evenOut(b, field, still, skinFaces, gridEnd, 3, 0.02 * H);

  // ---- rings round the eyes and the mouth
  const open = openLoops(b.s);
  const neck = open.find((l) => l.includes(ids[NV][0]))!;
  const holes = open.filter((l) => l !== neck);
  const middle = (l: readonly number[]): Vec3 => {
    const c: Vec3 = [0, 0, 0];
    for (const v of l) b.at(v).forEach((x, k) => (c[k] += x / l.length));
    return c;
  };
  const margins = {} as Record<Side, { id: number[]; psi: number[]; rings: number[][] }>;
  for (const loop of holes) {
    const c = middle(loop);
    if (c[2] < (m.mouth.z + m.eye.L[2]) / 2) mouthRings(b, m, field, front, loop, grid.rings);
    else margins[c[0] > 0 ? 'L' : 'R'] = lidRings(b, m, field, c[0] > 0 ? 'L' : 'R', loop, grid.rings);
  }

  const { look, beard } = shape.design.hair;
  const own =
    look === 'STRANDS'
      ? {
          brow: new Ribbons(shape.design.seed + 101),
          lash: new Ribbons(shape.design.seed + 102),
          beard: new Ribbons(shape.design.seed + 103),
        }
      : null;
  for (const S of SIDES) {
    lashes(b, m, S, margins[S], shape.design.eyes.lashes, own?.lash);
    brow(b, m, bare, front, S, shape, own?.brow);
    if (!creature) b.add(earSurface(shape, S), 'skin', 'ear', () => ({ side: S }));
  }
  const kind = creature?.head.teeth ?? 'plain';
  if (kind !== 'none') {
    teeth(b, m, front, 1);
    // in a muzzle the lower row would only show its ends
    if (!creature) teeth(b, m, front, -1);
  }
  if (kind === 'front' || kind === 'fangs') longTeeth(b, m, front, kind);
  tongue(b, m, front);
  const locks = beardSurface(shape, clothes);
  const first = b.s.positions.length / 3;
  if (locks) {
    b.add(locks.surface, 'beard', 'beard');
    locks.roots.forEach((r, i) => (b.info.root[first + i] = r));
  }
  const ears = creature ? creatureEars(shape.design, H, chin) : null;
  const firstEar = b.s.positions.length / 3;
  if (ears) {
    b.add(ears.surface, 'skin', 'ear');
    ears.side.forEach((S, i) => {
      b.info.side[firstEar + i] = S;
      b.info.near[firstEar + i] = ears.along[i];
    });
  }
  if (creature) {
    const nose = noseSurface(creature, H, chin, front, shape.design.detail, shape.design.face.nose_size);
    const more = whiskers(creature, H, chin, front, shape.design.detail).map((w) => ({
      ...w,
      mat: (w.root ? 'whiskers' : 'nose') as HeadSlot,
    }));
    if (nose) more.push({ surface: nose, root: [m.nose[0], front(0, m.nose[2]), m.nose[2]], mat: 'nose' });
    for (const { surface, root, mat } of more) {
      const from = b.s.positions.length / 3;
      b.add(surface, mat, 'nose');
      if (root) for (let v = from; v < b.info.root.length; v++) b.info.root[v] = root;
    }
  }
  let strands: FaceMesh['strands'] = null;
  if (own) {
    const scalp = new Scalp(shape, clothes);
    const clear = (p: Vec3) => scalp.clear(p, 0.001 * H);
    if (beard !== 'none') {
      const onto = (p: Vec3): { p: Vec3; n: Vec3 } => {
        const on = projectToField(bare.near(p[0], p[1], p[2], 0.08 * H), p, 1e-4 * H, 0.01 * H, 3);
        return { p: on, n: normalize3(fieldGradient(bare.value, on[0], on[1], on[2], 0.01 * H)) };
      };
      beardStrands(own.beard, m, beard, (a, at) => scalp.place({ a, at, lift: 0 }), beardArea(shape), onto);
    }
    const at = b.s.positions.length / 3;
    strands = {
      first: at,
      colors: [],
      along: [],
      normals: [],
      holds: [],
      beardAlong: locks?.along ?? [],
    };
    const lay = (from: Ribbons | undefined, mat: HeadSlot, zone: FaceZone, out: (p: Vec3) => Vec3) => {
      if (!from?.count) return;
      const h = {
        surface: surfaceOf([], []),
        colors: strands!.colors,
        holds: strands!.holds,
        along: strands!.along,
        normals: [] as number[],
        roots: [] as (Vec3 | null)[],
        tags: [] as (StrandTag | null)[],
      };
      from.into(h, 0, out);
      const begin = b.s.positions.length / 3;
      let n = 0;
      b.add(h.surface, mat, zone, () => h.tags[n++] ?? {});
      h.roots.forEach((r, i) => (b.info.root[begin + i] = r));
      strands!.normals.push(...h.normals);
    };
    lay(locks?.ribbons, 'beard_strands', 'beard', clear);
    lay(own.beard, 'beard_strands', 'beard', (p) => p);
    lay(own.brow, 'brow_strands', 'brow', (p) => p);
    lay(own.lash, 'lash_strands', 'lash', (p) => p);
  }
  return {
    strands,
    ears: ears ? { ...ears, first: firstEar } : null,
    beard: locks ? { first, colors: locks.colors, holds: locks.holds } : null,
    surface: b.s,
    info: b.info,
    measures: m,
    front,
    neck,
    lids: { L: margins.L.rings, R: margins.R.rings },
  };
}

/** Spreads the vertices of the grid evenly along the field, so that quads under the jaw and at cut cells are regular. */
function evenOut(
  b: FaceBuilder,
  f: ShapeField,
  fixed: ReadonlySet<number>,
  faces: number,
  count: number,
  rounds: number,
  h: number,
): void {
  const links = new Map<number, Set<number>>();
  const join = (a: number, c: number) => {
    if (!links.has(a)) links.set(a, new Set());
    links.get(a)!.add(c);
  };
  for (const q of b.s.faces.slice(0, faces))
    q.forEach((a, i) => {
      const c = q[(i + 1) % q.length];
      join(a, c);
      join(c, a);
    });
  for (let r = 0; r < rounds; r++) {
    const next = new Map<number, Vec3>();
    for (let v = 0; v < count; v++) {
      if (fixed.has(v)) continue;
      const near = links.get(v);
      if (!near) continue;
      const p = b.at(v);
      const mean: Vec3 = [0, 0, 0];
      for (const w of near) b.at(w).forEach((x, k) => (mean[k] += x / near.size));
      const local: SignedField = f.near(p[0], p[1], p[2], 2 * h);
      next.set(v, projectToField(local, mix(p, mean, 0.5), 0.05 * h, h, 3));
    }
    for (const [v, p] of next) b.put(v, p);
  }
}

/** Angles of a loop's vertices about its middle, one of them exactly at each corner (0 and π). */
function cornered(angles: readonly number[]): number[] {
  const n = angles.length;
  const nearest = (a: number) => {
    let best = 0;
    let least = Infinity;
    angles.forEach((x, i) => {
      const d = Math.abs(Math.atan2(Math.sin(x - a), Math.cos(x - a)));
      if (d < least) [least, best] = [d, i];
    });
    return best;
  };
  const [i0, i1] = [nearest(0), nearest(Math.PI)];
  const out = new Array<number>(n);
  // each half spread by half its own angles, by half evenly
  const fill = (from: number, to: number, a: number) => {
    const span = (to - from + n) % n;
    const turn = Math.sign(Math.sin(angles[(from + Math.floor(span / 2)) % n])) || 1;
    for (let k = 0; k <= span; k++) {
      const i = (from + k) % n;
      const even = (Math.PI * k) / span;
      const own = Math.abs(Math.atan2(Math.sin(angles[i] - a), Math.cos(angles[i] - a)));
      const t = k === 0 ? 0 : k === span ? Math.PI : 0.6 * even + 0.4 * Math.min(Math.PI, own);
      out[i] = a + turn * (a === 0 ? t : -t);
    }
  };
  fill(i0, i1, 0);
  fill(i1, i0, Math.PI);
  return out;
}

/** Joins the last ring of vertices to the next one with quads, and returns the new one. */
function ringOn(b: FaceBuilder, last: readonly number[], next: number[], mat: HeadSlot): number[] {
  const n = last.length;
  for (let i = 0; i < n; i++) b.face([last[(i + 1) % n], last[i], next[i], next[(i + 1) % n]], mat);
  return next;
}

/** How far (radians) round a lid's edge the skin moves with it. */
const LID_SPAN = 0.62;

/** The skin round an eye down to the edge of the lids, and the lids' thickness; returns the edge. */
function lidRings(
  b: FaceBuilder,
  m: FaceMeasures,
  f: ShapeField,
  S: Side,
  loop: number[],
  rings: number,
): { id: number[]; psi: number[]; rings: number[][] } {
  const s = sideSign(S);
  const c = m.eye[S];
  const angles = (p: Readonly<Vec3>): [number, number] => {
    const d = normalize3([s * (p[0] - c[0]), p[1] - c[1], p[2] - c[2]]);
    return [Math.atan2(d[0], -d[1]), Math.asin(d[2])];
  };
  const from = loop.map((v) => angles(b.at(v)));
  const psi = cornered(from.map(([a, e]) => Math.atan2(e, a)));
  const edge = psi.map((q) => lidEdge(m.lids, q));
  const turn = psi.map((q) => lidTurn(m.lids, q));
  const near = f.near(c[0], c[1], c[2], 2.2 * m.eyeR);
  const start = loop.map((v) => b.at(v));
  const margin = edge.map(([a, e]) => onEyeball(c, S, a, e, m.lidR));
  // the edge all round, to find how near a place is to it and how far the edge there has to turn: by the
  // place alone, so that neighbours move alike and a closed lid is smooth
  const samples = Array.from({ length: 96 }, (_, k) => {
    const q = (2 * Math.PI * (k + 0.5)) / 96;
    return { d: onEyeball([0, 0, 0], S, ...lidEdge(m.lids, q), 1), turn: lidTurn(m.lids, q) };
  });
  const byEdge = (p: Readonly<Vec3>): { near: number; turn: number } => {
    const q: Vec3 = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    const r = Math.hypot(...q);
    const far = samples.map(({ d }) => Math.acos(Math.min(1, (q[0] * d[0] + q[1] * d[1] + q[2] * d[2]) / r)));
    const least = Math.min(...far);
    let [sum, turn] = [0, 0];
    far.forEach((x, k) => {
      const w = Math.exp((least - x) / 0.09);
      sum += w;
      turn += w * samples[k].turn;
    });
    // what lies well before the ball (the root of the nose) is no lid
    return { near: Math.max(0, 1 - least / LID_SPAN) * (1 - ease(1.05, 1.3, r / m.lidR)), turn: turn / sum };
  };
  let last = loop;
  const all = [loop];
  const K = rings + 2;
  for (let k = 1; k <= K; k++) {
    const t = k / K;
    // rings lie closer together towards the edge
    const u = 1 - (1 - t) ** 1.35;
    last = ringOn(
      b,
      last,
      psi.map((_, i) => {
        const a = from[i][0] + (edge[i][0] - from[i][0]) * u;
        const e = from[i][1] + (edge[i][1] - from[i][1]) * u;
        const ball = onEyeball(c, S, a, e, m.lidR);
        const p = mix(start[i], margin[i], u);
        const skin = projectToField(near, p, 0.002 * m.H, 0.04 * m.H, 4);
        const q = mix(skin, ball, ease(0.35, 1, t));
        const w = k === K ? { near: 1, turn: turn[i] } : byEdge(q);
        return b.vertex(q, 'lid', { side: S, ...w, half: Math.sin(psi[i]) });
      }),
      'skin',
    );
    all.push(last);
  }
  const outer = last;
  const inward: [number, number][] = [
    [1.05, 0.012],
    [1.02, 0.02],
    [1.01, 0.22],
  ];
  for (const [r, grow] of inward)
    last = ringOn(
      b,
      last,
      psi.map((q, i) => {
        const [a, e] = edge[i];
        const k = 1 + grow;
        return b.vertex(
          onEyeball(c, S, a * (1 + 0.6 * grow), e * k + (Math.sin(q) >= 0 ? 0.3 : -0.3) * grow, r * m.eyeR),
          'lid',
          {
            side: S,
            near: 1,
            turn: turn[i],
            half: Math.sin(q),
          },
        );
      }),
      'skin',
    );
  return { id: outer, psi, rings: all };
}

/** The lips and the inside of the mouth. */
function mouthRings(
  b: FaceBuilder,
  m: FaceMeasures,
  f: ShapeField,
  front: (x: number, z: number) => number,
  loop: number[],
  rings: number,
): void {
  const { H } = m;
  const M = m.mouth;
  const from = loop.map((v) => b.at(v));
  const psi = cornered(from.map((p) => Math.atan2((p[2] - M.z) * 2.2, p[0])));
  const line = (x: number) => M.curve * (Math.abs(x) / M.half) ** 1.8;
  /** A place on a contour of the lips: `w` of the width, `h` of the lips' heights (plus `gap`), `out` from the skin. */
  const lip = (q: number, w: number, h: number, out: number, gap = 0): Vec3 => {
    const cq = Math.cos(q);
    const sq = Math.sin(q);
    const x = M.half * w * cq;
    const u = Math.abs(cq);
    const bow =
      sq > 0 ? 1 - 0.2 * Math.exp(-((u / 0.16) ** 2)) + 0.1 * Math.exp(-(((u - 0.3) / 0.2) ** 2)) : 1;
    const tall = (sq > 0 ? M.upper : M.lower) * bow * h + gap;
    const z = M.z + line(x) + Math.sign(sq) * Math.abs(sq) ** 1.15 * tall;
    return [x, front(x, z) - out * (0.25 + 0.75 * Math.abs(sq)), z];
  };
  const border = psi.map((q) => lip(q, 1.1, 1.45, 0.002 * H));
  let last = loop;
  const K = rings;
  const h = 0.02 * H;
  for (let k = 1; k <= K; k++) {
    const t = k / K;
    last = ringOn(
      b,
      last,
      psi.map((q, i) => {
        const p = mix(from[i], border[i], 1 - (1 - t) ** 1.2);
        const near = f.near(p[0], p[1], p[2], 0.08 * H);
        const on = projectToField(near, p, 0.05 * h, h, 4);
        return b.vertex(mix(on, border[i], ease(0.5, 1, t)), 'lip', { near: t * 0.9, half: Math.sin(q) });
      }),
      'skin',
    );
  }
  const full = M.full;
  const contour: { w: number; h: number; out: number; gap: number; lip: number }[] = [
    { w: 1.0, h: 1.0, out: 0.35 * full, gap: 0, lip: 0.75 },
    { w: 0.985, h: 0.66, out: full, gap: 0, lip: 1 },
    { w: 0.975, h: 0.3, out: 0.92 * full, gap: 0.0005 * H, lip: 1 },
    { w: 0.965, h: 0.06, out: 0.35 * full, gap: 0.0008 * H, lip: 1.25 },
    { w: 0.96, h: 0.0, out: -0.012 * H, gap: 0.001 * H, lip: 1.6 },
  ];
  for (const r of contour)
    last = ringOn(
      b,
      last,
      psi.map((q) =>
        b.vertex(lip(q, r.w, r.h, r.out, r.gap), 'lip', { near: 1, half: Math.sin(q), lip: r.lip }),
      ),
      'skin',
    );
  // the bag behind the lips, round the teeth and the tongue
  // (in a muzzle it stays between its sides)
  const bag: [number, number, number][] = m.ears
    ? [
        [0.97, 0.026, 0.024],
        [0.93, 0.06, 0.055],
        [0.9, 0.066, 0.13],
        [0.7, 0.05, 0.22],
      ]
    : [
        [1.0, 0.03, 0.024],
        [1.16, 0.075, 0.055],
        [1.2, 0.085, 0.13],
        [0.85, 0.055, 0.22],
      ];
  for (const [w, tall, back] of bag)
    last = ringOn(
      b,
      last,
      psi.map((q) => {
        const x = M.half * w * Math.cos(q);
        const z = M.z + line(x) + Math.sign(Math.sin(q)) * Math.abs(Math.sin(q)) ** 0.8 * tall * H;
        return b.vertex([x, front(x, M.z) + back * H, z], 'bag', { near: 1, half: Math.sin(q) });
      }),
      'mouth',
    );
  b.face([...last].reverse(), 'mouth');
}

/** A dark line along the edge of the upper lid, fuller and longer towards the temple. */
function lashes(
  b: FaceBuilder,
  m: FaceMeasures,
  S: Side,
  edge: { id: number[]; psi: number[] },
  long: number,
  strands?: Ribbons,
): void {
  const c = m.eye[S];
  const at = edge.psi
    .map((q, i) => ({ q: Math.atan2(Math.sin(q), Math.cos(q)), i }))
    .filter((x) => Math.sin(x.q) > 0.02 || Math.abs(Math.sin(x.q)) <= 0.02)
    .sort((x, y) => y.q - x.q);
  if (at.length < 4) return;
  const ring = at.map(({ q, i }, k) => {
    const t = k / (at.length - 1);
    const [a, e] = lidEdge(m.lids, q);
    // from the inner corner (t = 0) to the outer one
    const thick = (0.034 + 0.03 * long) * (0.35 + 0.65 * ease(0, 0.6, t)) * (1 - 0.75 * ease(0.9, 1, t));
    // (single lashes go further than the line they stand in)
    const reach =
      (strands ? 0.35 : 1) *
      (0.012 + 0.11 * long * ease(0.35, 0.95, t) ** 1.4) *
      (1 - 0.35 * ease(0.95, 1, t));
    const lift = thick + 0.5 * reach;
    const out = 0.45 * reach * ease(0.5, 1, t);
    const R = m.eyeR;
    const x = { side: S, near: 1, turn: b.info.turn[edge.id[i]], half: Math.sin(q) };
    const pts: [number, number, number][] = [
      [a, e - 0.016, 1.03 * R],
      [a, e - 0.022, 1.083 * R],
      [a + out, e + lift * 0.5, (1.093 + reach) * R],
      [a, e + thick, 1.084 * R],
    ];
    return pts.map(([aa, ee, r]) => b.vertex(onEyeball(c, S, aa, ee, r), 'lash', x));
  });
  if (strands)
    lashStrands(
      strands,
      m,
      S,
      at.map(({ q, i }, k) => {
        const [a, e] = lidEdge(m.lids, q);
        return { a, e, t: k / (at.length - 1), turn: b.info.turn[edge.id[i]], half: Math.sin(q) };
      }),
      long,
    );
  const flip = S === 'L';
  const put = (f: number[]) => b.face(flip ? f : [...f].reverse(), 'lashes');
  for (let k = 0; k + 1 < ring.length; k++)
    for (let i = 0; i < 4; i++)
      put([ring[k][i], ring[k + 1][i], ring[k + 1][(i + 1) % 4], ring[k][(i + 1) % 4]]);
  put([...ring[0]]);
  put([...ring[ring.length - 1]].reverse());
}

/** A brow: a soft, tapering body on the bone over the eye. */
function brow(
  b: FaceBuilder,
  m: FaceMeasures,
  bare: ShapeField,
  front: (x: number, z: number) => number,
  S: Side,
  shape: BodyShape,
  strands?: Ribbons,
): void {
  const { H } = m;
  const s = sideSign(S);
  const d = shape.design.face;
  const n = shape.design.detail === 0 ? 8 : 14;
  const around = shape.design.detail === 0 ? 8 : 12;
  const form = {
    soft: { arch: 0.032, peak: 0.5, inner: 0.004, outer: -0.006, thick: 1 },
    straight: { arch: 0.012, peak: 0.6, inner: 0.002, outer: 0.004, thick: 1.05 },
    arched: { arch: 0.04, peak: 0.6, inner: 0.004, outer: -0.01, thick: 0.9 },
    bushy: { arch: 0.026, peak: 0.5, inner: 0.004, outer: -0.006, thick: 1.45 },
    round: { arch: 0.042, peak: 0.5, inner: -0.008, outer: -0.03, thick: 0.95 },
  }[d.brows];
  const half = 0.0245 * H * form.thick * (1 + 0.4 * d.brow_size);
  const long = 0.98 + 0.08 * d.brow_size;
  const ex = Math.abs(m.eye.L[0]);
  const step = 0.01 * H;
  const rows: number[][] = [];
  const places: BrowPlace[] = [];
  const g = (p: Readonly<Vec3>) => normalize3(fieldGradient(bare.value, p[0], p[1], p[2], step));
  const line: Vec3[] = [];
  /** Places along the brow, closer together at its blunt end. */
  const along = (i: number) => (i / n) ** 1.5;
  for (let i = 0; i <= n; i++) {
    const t = along(i);
    const x = ex + (-0.108 + 0.232 * t * long) * H;
    const arch = Math.sin(
      Math.PI * (t < form.peak ? (0.5 * t) / form.peak : 0.5 + (0.5 * (t - form.peak)) / (1 - form.peak)),
    );
    const z = m.eye.L[2] + m.brow + (form.arch * (arch - 0.5) + form.inner * (1 - t) + form.outer * t) * H;
    line.push([s * x, front(s * x, z), z]);
  }
  for (let i = 0; i <= n; i++) {
    const t = along(i);
    const [p, q] = [line[Math.max(0, i - 1)], line[Math.min(n, i + 1)]];
    const dir = normalize3([q[0] - p[0], q[1] - p[1], q[2] - p[2]]);
    const up = g(line[i]);
    // across the brow, upwards
    let side = normalize3(cross3(dir, up));
    if (side[2] < 0) side = [-side[0], -side[1], -side[2]];
    // blunt at the nose, thin at the temple
    const w =
      half *
      (t < 0.16 ? Math.sqrt(0.05 + 0.95 * (1 - (1 - t / 0.16) ** 2)) : 1 - 0.86 * ((t - 0.16) / 0.84) ** 1.8);
    const lift = 0.021 * H * Math.sqrt(form.thick) * (w / half);
    if (strands) places.push({ t, p: line[i], dir, side, up, w, lift });
    // (under single hairs the body is the dark between them)
    const [slim, low] = strands ? [0.8, 0.5] : [1, 1];
    rows.push(
      Array.from({ length: around }, (_, k) => {
        const a = (2 * Math.PI * k) / around;
        const u = Math.cos(a) * w * slim;
        const v = (Math.sin(a) > 0 ? Math.sin(a) ** 0.8 * lift : 0.35 * Math.sin(a) * lift) * low;
        return b.vertex(
          [0, 1, 2].map((j) => line[i][j] + side[j] * u + up[j] * (v + 0.001 * H)) as Vec3,
          'brow',
          { side: S, near: t },
        );
      }),
    );
  }
  if (strands) browStrands(strands, S, H, places, form.thick);
  const put = (f: number[]) => b.face(s > 0 ? f : [...f].reverse(), 'brows');
  for (let i = 0; i < n; i++)
    for (let k = 0; k < around; k++) {
      const q = (k + 1) % around;
      put([rows[i][k], rows[i][q], rows[i + 1][q], rows[i + 1][k]]);
    }
  put([...rows[0]].reverse());
  put([...rows[n]]);
}

/** An ear: a shell turned a little forward, with a rim, a hollow and a lobe. */
export function earSurface(shape: BodyShape, S: Side): Surface {
  const m = shape.skeleton.face;
  const { H } = m;
  const s = sideSign(S);
  const k = m.earK;
  const c = m.ear[S];
  const a = 0.5;
  const out: Vec3 = normalize3([s * Math.cos(a), -Math.sin(a), 0]);
  const back: Vec3 = [s * Math.sin(a), Math.cos(a), 0];
  const tip = 0.2;
  const up: Vec3 = normalize3([back[0] * tip, back[1] * tip, 1]);
  const axes: [Vec3, Vec3, Vec3] = [out, back, up];
  const at = (o: number, y: number, z: number): Vec3 =>
    [0, 1, 2].map((i) => c[i] + (out[i] * o + back[i] * y + up[i] * z) * H * k) as Vec3;
  const size = (o: number, y: number, z: number): Vec3 => [o * H * k, y * H * k, z * H * k];
  const f = new ShapeField();
  f.add(ellipsoidShape(at(0.024, 0.03, 0.02), size(0.03, 0.068, 0.085), axes), 0);
  f.add(ellipsoidShape(at(0.016, 0.006, -0.07), size(0.022, 0.036, 0.04), axes), 0.05 * H);
  f.add(ellipsoidShape(at(-0.02, -0.005, 0), size(0.05, 0.045, 0.075), axes), 0.03 * H);
  f.cut(ellipsoidShape(at(0.062, 0.022, 0.022), size(0.032, 0.044, 0.062), axes), 0.014 * H);
  f.cut(ellipsoidShape(at(0.045, 0.0, -0.02), size(0.028, 0.026, 0.034), axes), 0.014 * H);
  const step = [0.03, 0.021, 0.014][shape.design.detail] * H * k;
  const { min, max } = f.bounds(2 * step);
  const net = surfaceNet(f, { min, max, cell: step });
  return surfaceOf(net.positions, net.quads);
}

/** The sides of the row's section (between its points 2 and 3, 3 and 4) that lie in the gum and at the tongue. */
const TEETH_ROOT = 2;
const TEETH_BACK = 3;

/** A row of teeth, as one smooth band along the inside of the lips. */
function teeth(b: FaceBuilder, m: FaceMeasures, front: (x: number, z: number) => number, way: 1 | -1): void {
  const { H } = m;
  const M = m.mouth;
  const n = 18;
  const half = (m.ears ? (way > 0 ? 0.92 : 0.8) : 1.16) * M.half;
  const tall = (way > 0 ? 0.042 : 0.034) * H;
  const edge = way > 0 ? M.z - 0.004 * H : M.z - 0.012 * H;
  const rows: number[][] = [];
  const zone = way > 0 ? 'teeth_upper' : 'teeth_lower';
  for (let i = 0; i <= n; i++) {
    const u = (i / n) * 2 - 1;
    const x = half * Math.sin((u * Math.PI) / 2);
    const y = front(0.72 * x, M.z) + 0.026 * H + 0.15 * H * (1 - Math.cos((u * Math.PI) / 2));
    const e = 1 - 0.45 * u * u;
    // the row rises towards the back, like a smile
    const arc = (way > 0 ? 0.022 : 0.016) * H * u * u;
    const d = 0.013 * H;
    const o = 0.0035 * H;
    const sect: [number, number][] = [
      [0, o],
      [-0.3 * d, 0.25 * tall * e],
      [0, tall],
      [d, tall],
      [d, o],
      [0.6 * d, 0],
      [0.3 * d, 0],
    ];
    rows.push(sect.map(([dy, dz]) => b.vertex([x, y + dy, edge + arc + way * dz], zone)));
  }
  const w = rows[0].length;
  const put = (f: number[], slot: HeadSlot = 'teeth') => b.face(way > 0 ? f : [...f].reverse(), slot);
  for (let i = 0; i < n; i++)
    for (let k = 0; k < w; k++) {
      const q = (k + 1) % w;
      // the side of the tongue lies in the dark: white, the far teeth would look like a fang in an open mouth
      const slot = k === TEETH_ROOT || k === TEETH_BACK ? 'mouth' : 'teeth';
      put([rows[i][k], rows[i + 1][k], rows[i + 1][q], rows[i][q]], slot);
    }
  put([...rows[0]]);
  put([...rows[n]].reverse());
}

/** Two long front teeth of a rodent, or two tusks that stand up from the lower lip. */
function longTeeth(
  b: FaceBuilder,
  m: FaceMeasures,
  front: (x: number, z: number) => number,
  kind: 'front' | 'fangs',
): void {
  const { H } = m;
  const M = m.mouth;
  const f = kind === 'front';
  for (const s of [1, -1]) {
    const x = f ? 0.021 * H * s : 0.6 * M.half * s;
    const z = M.z + M.curve * (Math.abs(x) / M.half) ** 1.8;
    const n = 6;
    const around = 10;
    const [w, d, long] = f ? [0.0205 * H, 0.01 * H, -0.056 * H] : [0.026 * H, 0.02 * H, 0.085 * H];
    const y = front(x, M.z) + (f ? 0.006 : 0.004) * H;
    const zone = f ? 'teeth_upper' : 'teeth_lower';
    const rows = Array.from({ length: n + 1 }, (_, i) => {
      const t = i / n;
      const k = f ? Math.sqrt(1 - 0.75 * Math.max(0, (t - 0.75) / 0.25) ** 2) : Math.sqrt(1.002 - t * t);
      return Array.from({ length: around }, (_, q) => {
        const g = (2 * Math.PI * q) / around;
        const sq = (v: number) => Math.sign(v) * Math.abs(v) ** (f ? 0.6 : 1);
        return b.vertex(
          [
            x + sq(Math.cos(g)) * w * k,
            y + sq(Math.sin(g)) * d * k - (f ? 0 : 0.012 * H * t),
            z + (f ? 0.02 * H : -0.025 * H) + long * t,
          ],
          zone,
        );
      });
    });
    const put = (q: number[]) => b.face(f ? [...q].reverse() : q, 'teeth');
    for (let i = 0; i < n; i++)
      for (let q = 0; q < around; q++) {
        const r = (q + 1) % around;
        put([rows[i][q], rows[i][r], rows[i + 1][r], rows[i + 1][q]]);
      }
    put([...rows[0]].reverse());
    put([...rows[n]]);
  }
}

function tongue(b: FaceBuilder, m: FaceMeasures, front: (x: number, z: number) => number): void {
  const { H } = m;
  const M = m.mouth;
  const [n, around] = [9, 12];
  const y0 = front(0, M.z) + 0.05 * H;
  const rows: number[][] = [];
  const first = b.vertex([0, y0 - 0.004 * H, M.z - 0.032 * H], 'tongue', { near: 0 });
  for (let i = 0; i < n; i++) {
    const t = (i + 0.6) / n;
    const w = 0.082 * H * Math.min(1, Math.sin(Math.min(1, t * 1.9 + 0.08) * (Math.PI / 2)) ** 0.8);
    const h = 0.021 * H * Math.min(1, 0.45 + 1.4 * t);
    const y = y0 + 0.17 * H * t;
    const z = M.z - 0.032 * H - 0.012 * H * t;
    rows.push(
      Array.from({ length: around }, (_, k) => {
        const a = (2 * Math.PI * k) / around;
        // a shallow groove along the middle
        const top = Math.sin(a) > 0 ? 1 - 0.3 * Math.exp(-((Math.cos(a) / 0.35) ** 2)) : 1;
        return b.vertex([Math.cos(a) * w, y, z + Math.sin(a) * h * top], 'tongue', { near: t });
      }),
    );
  }
  for (let k = 0; k < around; k++) b.face([first, rows[0][k], rows[0][(k + 1) % around]], 'tongue');
  for (let i = 0; i + 1 < n; i++)
    for (let k = 0; k < around; k++) {
      const q = (k + 1) % around;
      b.face([rows[i][k], rows[i + 1][k], rows[i + 1][q], rows[i][q]], 'tongue');
    }
  b.face([...rows[n - 1]].reverse(), 'tongue');
}
