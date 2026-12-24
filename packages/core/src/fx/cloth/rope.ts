import { z } from 'zod';
import type { Vec3 } from '../../math/types';
import { createMesh, type MeshData } from '../../mesh/types';

/*
 * What hangs on the lines of a mesh (its loose edges, moved by the modifier CLOTH): the twisted strands of a
 * rope, the links of a chain, the planks and side ropes of a hanging bridge, a lantern or a balloon at the end.
 */

export const ropeSchema = z.object({
  kind: z.enum(['ROPE', 'CHAIN', 'STRING', 'BRIDGE']).default('ROPE').describe('What the lines are drawn as'),
  radius: z.number().min(0.0005).max(2).default(0.015).describe('Half the thickness (m)'),
  points: z
    .number()
    .int()
    .min(2)
    .max(400)
    .default(24)
    .describe('Points of each line: the lines follow each other in the mesh'),
  planks: z.number().int().min(0).max(300).default(20).describe('BRIDGE: how many'),
  plank: z.number().min(0.01).max(5).default(0.22).describe('BRIDGE: depth of a plank along the way (m)'),
  load: z.string().default('').describe('Mesh object whose copy hangs at the end of the first line'),
  load_slot: z
    .number()
    .int()
    .min(0)
    .max(64)
    .default(1)
    .describe('Material slot of the first of its materials'),
});
export type RopeParams = z.infer<typeof ropeSchema>;

/** Points a metre apart by the length along the line, smooth between the points of the line. */
class Line {
  readonly long: Float64Array;
  constructor(readonly p: Vec3[]) {
    this.long = new Float64Array(p.length);
    for (let i = 1; i < p.length; i++)
      this.long[i] =
        this.long[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1], p[i][2] - p[i - 1][2]);
  }
  get length(): number {
    return this.long[this.long.length - 1];
  }
  /** Place at a share (0…1) of the points, on a curve through all of them. */
  at(share: number): Vec3 {
    const { p } = this;
    const f = Math.min(1, Math.max(0, share)) * (p.length - 1);
    const i = Math.min(p.length - 2, Math.floor(f));
    const t = f - i;
    const [a, b] = [p[i], p[i + 1]];
    const before = p[i - 1] ?? [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]];
    const after = p[i + 2] ?? [2 * b[0] - a[0], 2 * b[1] - a[1], 2 * b[2] - a[2]];
    return [0, 1, 2].map(
      (k) =>
        0.5 *
        (2 * a[k] +
          (b[k] - before[k]) * t +
          (2 * before[k] - 5 * a[k] + 4 * b[k] - after[k]) * t * t +
          (3 * a[k] - before[k] - 3 * b[k] + after[k]) * t * t * t),
    ) as Vec3;
  }
  along(share: number): Vec3 {
    const e = 0.25 / (this.p.length - 1);
    const [a, b] = [this.at(share - e), this.at(share + e)];
    return unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  }
}

const unit = (v: Vec3): Vec3 => {
  const l = Math.hypot(...v);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
};
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
/** A direction across `t`, turned as little as can be from `like`. */
const across = (t: Vec3, like: Vec3): Vec3 => {
  const d = t[0] * like[0] + t[1] * like[1] + t[2] * like[2];
  const v: Vec3 = [like[0] - d * t[0], like[1] - d * t[1], like[2] - d * t[2]];
  return Math.hypot(...v) > 1e-3 ? unit(v) : unit(cross(t, Math.abs(t[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]));
};

class Builder {
  readonly positions: number[] = [];
  readonly faces: number[][] = [];
  readonly materials: number[] = [];
  readonly smooth: boolean[] = [];

  point(v: Vec3): number {
    this.positions.push(v[0], v[1], v[2]);
    return this.positions.length / 3 - 1;
  }
  face(f: number[], material: number, smooth: boolean): void {
    this.faces.push(f);
    this.materials.push(material);
    this.smooth.push(smooth);
  }
  /** A tube round places; `shape(row, angle)`: its radius there. */
  tube(at: Vec3[], sides: number, shape: (row: number, a: number) => number, material: number): void {
    const first = this.positions.length / 3;
    let u: Vec3 = [1, 0, 0];
    at.forEach((c, j) => {
      const [a, b] = [at[Math.max(0, j - 1)], at[Math.min(at.length - 1, j + 1)]];
      const t = unit([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
      u = across(t, u);
      const v = cross(t, u);
      for (let i = 0; i < sides; i++) {
        const q = (2 * Math.PI * i) / sides;
        const r = shape(j, q);
        const [x, y] = [Math.cos(q) * r, Math.sin(q) * r];
        this.point([0, 1, 2].map((k) => c[k] + u[k] * x + v[k] * y) as Vec3);
      }
    });
    for (let j = 0; j + 1 < at.length; j++)
      for (let i = 0; i < sides; i++) {
        const n = (i + 1) % sides;
        this.face(
          [
            first + j * sides + i,
            first + j * sides + n,
            first + (j + 1) * sides + n,
            first + (j + 1) * sides + i,
          ],
          material,
          true,
        );
      }
    const last = first + (at.length - 1) * sides;
    this.face(
      Array.from({ length: sides }, (_, i) => first + sides - 1 - i),
      material,
      false,
    );
    this.face(
      Array.from({ length: sides }, (_, i) => last + i),
      material,
      false,
    );
  }
  /** A box: its middle, and half of each of its sides. */
  box(c: Vec3, u: Vec3, v: Vec3, w: Vec3, material: number): void {
    const at = (a: number, b: number, d: number) =>
      this.point([0, 1, 2].map((k) => c[k] + a * u[k] + b * v[k] + d * w[k]) as Vec3);
    const p = [
      at(-1, -1, -1),
      at(1, -1, -1),
      at(1, 1, -1),
      at(-1, 1, -1),
      at(-1, -1, 1),
      at(1, -1, 1),
      at(1, 1, 1),
      at(-1, 1, 1),
    ];
    for (const f of [
      [3, 2, 1, 0],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ])
      this.face(
        f.map((i) => p[i]),
        material,
        false,
      );
  }
}

const rows = (n: number): number[] => Array.from({ length: n + 1 }, (_, i) => i / n);

/** Three strands laid round each other. */
function rope(b: Builder, line: Line, r: number, rest: number, plain: boolean): void {
  const n = Math.min(
    plain ? 200 : 420,
    Math.max(line.p.length - 1, Math.ceil(rest / (r * (plain ? 8 : 1.6)))),
  );
  // (a long thin rope has no strands that could be seen: it keeps its few faces)
  const strands = !plain && rest / n < r * 2.6;
  const at = rows(n).map((q) => line.at(q));
  const turn = (2 * Math.PI) / (r * 9);
  b.tube(
    at,
    strands ? 9 : 6,
    (j, a) => r * (strands ? 0.9 + 0.16 * Math.cos(3 * (a - (j / n) * rest * turn)) : 1),
    0,
  );
}

const CHAIN_ROUND = 10;
const CHAIN_WIRE = 5;
function chain(b: Builder, line: Line, r: number, rest: number): void {
  // links of wire of the radius r, each a quarter turn from the last
  const step = Math.max(r * 6.2, rest / 260);
  const n = Math.max(2, Math.round(rest / step));
  const k = step / (r * 6.2);
  let side: Vec3 = [1, 0, 0];
  for (let j = 0; j < n; j++) {
    const q = (j + 0.5) / n;
    const c = line.at(q);
    const t = line.along(q);
    side = across(t, side);
    const u = j % 2 ? cross(t, side) : side;
    const w = cross(t, u);
    const first = b.positions.length / 3;
    for (let i = 0; i < CHAIN_ROUND; i++) {
      const a = (2 * Math.PI * i) / CHAIN_ROUND;
      // a round link drawn long
      const [ca, sa] = [Math.cos(a), Math.sin(a)];
      const mid = [
        ca * 2.1 * r * k,
        sa * 2.1 * r * k + Math.sign(sa) * 1.6 * r * k * Math.min(1, Math.abs(sa) * 2),
      ];
      for (let s = 0; s < CHAIN_WIRE; s++) {
        const e = (2 * Math.PI * s) / CHAIN_WIRE;
        const o = Math.cos(e) * r * k;
        const [x, y] = [mid[0] + ca * o, mid[1] + sa * o];
        const h = Math.sin(e) * r * k;
        b.point([0, 1, 2].map((d) => c[d] + u[d] * x + t[d] * y + w[d] * h) as Vec3);
      }
    }
    for (let i = 0; i < CHAIN_ROUND; i++)
      for (let s = 0; s < CHAIN_WIRE; s++) {
        const [i2, s2] = [(i + 1) % CHAIN_ROUND, (s + 1) % CHAIN_WIRE];
        b.face(
          [
            first + i * CHAIN_WIRE + s,
            first + i2 * CHAIN_WIRE + s,
            first + i2 * CHAIN_WIRE + s2,
            first + i * CHAIN_WIRE + s2,
          ],
          0,
          true,
        );
      }
  }
}

/** Four lines: the ropes the planks lie on, left and right, and the hand ropes above them. */
function bridge(b: Builder, lines: Line[], p: RopeParams, rest: number[]): void {
  lines.forEach((l, i) => rope(b, l, i < 2 ? p.radius : p.radius * 0.8, rest[i], false));
  if (lines.length < 2) return;
  const [left, right] = lines;
  for (let k = 0; k < p.planks; k++) {
    const q = (k + 0.5) / p.planks;
    const [l, r] = [left.at(q), right.at(q)];
    const c = [0, 1, 2].map((i) => (l[i] + r[i]) / 2) as Vec3;
    const over = 1.07 + 0.05 * Math.sin(k * 2.4);
    const u = [0, 1, 2].map((i) => ((r[i] - l[i]) / 2) * over) as Vec3;
    const t = across(unit(u), left.along(q));
    const up = cross(unit(u), t);
    const thick = 0.016 + 0.004 * Math.sin(k * 5.1);
    const lift = p.radius + thick;
    // (no plank lies quite like the next)
    const skew = 0.05 * Math.sin(k * 3.7);
    const v = [0, 1, 2].map((i) => ((t[i] + unit(u)[i] * skew) * p.plank) / 2) as Vec3;
    b.box(
      [0, 1, 2].map((i) => c[i] + up[i] * lift * Math.sign(up[2] || 1)) as Vec3,
      u,
      v,
      up.map((x) => x * thick) as Vec3,
      1,
    );
  }
  if (lines.length < 4) return;
  const posts = Math.max(1, Math.round(p.planks / 3));
  for (const [low, high] of [
    [left, lines[2]],
    [right, lines[3]],
  ])
    for (let k = 0; k <= posts; k++) {
      const q = k / posts;
      b.tube([low.at(q), high.at(q)], 5, () => p.radius * 0.55, 0);
    }
}

/** The mesh drawn on the lines of `mesh`; `rest`: the same lines as they are stored. */
export function ropeMesh(mesh: MeshData, p: RopeParams, load: MeshData | null): MeshData {
  const all: Vec3[] = [];
  for (let i = 0; i + 2 < mesh.positions.length; i += 3)
    all.push([mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]);
  const lines: Line[] = [];
  for (let i = 0; i + p.points <= all.length; i += p.points) lines.push(new Line(all.slice(i, i + p.points)));
  if (!lines.length) return mesh;
  // (whole centimetres, so that a line that gives a little keeps its faces)
  const long = lines.map((l) => Math.max(0.05, Math.round(l.length * 20) / 20));
  const b = new Builder();
  if (p.kind === 'BRIDGE') bridge(b, lines, p, long);
  else
    lines.forEach((l, i) => {
      if (p.kind === 'CHAIN') chain(b, l, p.radius, long[i]);
      else rope(b, l, p.radius, long[i], p.kind === 'STRING');
    });
  if (load) hang(b, lines[0], load, p.load_slot);
  return createMesh({
    positions: b.positions,
    faces: b.faces,
    faceMaterials: b.materials,
    faceSmooth: b.smooth,
  });
}

/** A copy of a mesh at the end of a line: its origin there, its Z axis along the last of the line, upwards. */
function hang(b: Builder, line: Line, load: MeshData, slot: number): void {
  const n = line.p.length;
  const end = line.p[n - 1];
  const [a, c] = [line.p[Math.max(0, n - 4)], end];
  let up = unit([a[0] - c[0], a[1] - c[1], a[2] - c[2]]);
  // what floats up stands on its string
  if (up[2] < -0.2) up = [-up[0], -up[1], -up[2]];
  const x = across(up, [1, 0, 0]);
  const y = cross(up, x);
  const first = b.positions.length / 3;
  for (let i = 0; i + 2 < load.positions.length; i += 3) {
    const [px, py, pz] = [load.positions[i], load.positions[i + 1], load.positions[i + 2]];
    b.point([0, 1, 2].map((k) => end[k] + x[k] * px + y[k] * py + up[k] * pz) as Vec3);
  }
  load.faces.forEach((f, i) =>
    b.face(
      f.map((v) => v + first),
      slot + load.faceMaterials[i],
      load.faceSmooth[i],
    ),
  );
}
