import type { Vec3 } from '../math/types';
import { normalize3 } from '../math/vec3';
import { fieldGradient, projectToField, surfaceNet } from '../generate/surface-nets';
import { SIDES, sideSign } from '../desk/characters/rig';
import { ShapeField, ellipsoidShape } from './field';
import { bodyField, massOf, neckSeam, pastNeck, type BodyShape } from './shape';
import {
  addBand,
  addRoll,
  evenLoop,
  keepFaces,
  openLoops,
  splitAlong,
  surfaceOf,
  trimSurface,
  type Surface,
} from './surface';

/*
 * The head: skull and cheeks of the body's field with nose and ears on a finer grid, eyeballs under a
 * lid, brows, a mouth and short hair. It is a surface of its own that ends in the edge the body has at
 * the neck, point by point, so the two meet without a gap.
 */

/** Material slots of the head's surface, of the eyes' and of the hair's. */
export const HEAD_SKIN = 0;
export const HEAD_LIPS = 1;
export const EYE_WHITE = 0;
export const EYE_IRIS = 1;
export const EYE_PUPIL = 2;

/** Points and sizes of the face (m, character space at rest). */
export interface FaceMarks {
  H: number;
  chin: number;
  /** Middle of each eyeball (left, right) and its radius. */
  eyeL: Vec3;
  eyeR: Vec3;
  eyeR0: number;
  nose: Vec3;
  earL: Vec3;
  earR: Vec3;
}

export function faceMarks(shape: BodyShape): FaceMarks {
  const { headH: H, chin } = shape.skeleton.marks;
  const child = shape.design.kind === 'child' || shape.design.kind === 'toddler';
  const z = chin + (child ? 0.415 : 0.44) * H;
  const x = 0.158 * H;
  const y = -0.292 * H;
  return {
    H,
    chin,
    eyeL: [x, y, z],
    eyeR: [-x, y, z],
    eyeR0: (child ? 0.125 : 0.115) * H,
    nose: [0, -0.445 * H, chin + (child ? 0.315 : 0.325) * H],
    earL: [0.385 * H, 0.03 * H, chin + 0.43 * H],
    earR: [-0.385 * H, 0.03 * H, chin + 0.43 * H],
  };
}

/** The field of the head with nose and ears; without `eyes` the sockets are left out. */
export function headField(shape: BodyShape, eyes = true): ShapeField {
  const f = bodyField(shape);
  const m = faceMarks(shape);
  const { H } = m;
  const child = shape.design.kind === 'child' || shape.design.kind === 'toddler';
  const n = child ? 0.85 : shape.design.kind === 'elder' ? 1.2 : 1;
  // shallow sockets, a soft brow above them
  if (eyes)
    for (const e of [m.eyeL, m.eyeR])
      f.cut(
        ellipsoidShape([e[0] * 1.04, e[1] - 0.14 * H, e[2] + 0.005 * H], [0.115 * H, 0.055 * H, 0.105 * H]),
        0.06 * H,
      );
  f.add(ellipsoidShape(m.nose, [0.045 * H * n, 0.05 * H * n, 0.042 * H * n]), 0.03 * H);
  f.add(
    ellipsoidShape([0, m.nose[1] + 0.045 * H, m.nose[2] + 0.055 * H], [0.022 * H, 0.04 * H, 0.07 * H]),
    0.04 * H,
  );
  for (const S of SIDES) {
    const s = sideSign(S);
    const c = S === 'L' ? m.earL : m.earR;
    // ears turned a little forward: a flat shell with a hollow
    const a = 0.42;
    const out = normalize3([s * Math.cos(a), -Math.sin(a) * 1.1, 0]);
    const back: Vec3 = [s * Math.sin(a), Math.cos(a), 0];
    const up: Vec3 = [0, 0.12, 0.99];
    const e = shape.design.kind === 'elder' ? 1.15 : 1;
    f.add(
      ellipsoidShape(
        [c[0] + s * 0.028 * H, c[1] + 0.02 * H, c[2]],
        [0.026 * H, 0.062 * H * e, 0.098 * H * e],
        [out, back, up],
      ),
      0.025 * H,
    );
    f.cut(
      ellipsoidShape(
        [c[0] + s * 0.062 * H, c[1] - 0.012 * H, c[2] + 0.012 * H],
        [0.03 * H, 0.032 * H, 0.055 * H],
        [out, back, up],
      ),
      0.012 * H,
    );
  }
  return f;
}

/** The skin of the head in the modelling pose, open at the neck (its edge just above the body's), with the mouth and the lids. */
export function headSurface(shape: BodyShape, cell: number): Surface {
  const m = faceMarks(shape);
  const { H } = m;
  const f = headField(shape);
  const seam = neckSeam(shape);
  const past = pastNeck(shape);
  const net = surfaceNet(f, {
    min: [-0.62 * H, -0.62 * H, seam - 2 * cell],
    max: [0.62 * H, 0.62 * H, m.chin + 1.05 * H],
    cell,
  });
  const s = trimSurface(surfaceOf(net.positions, net.quads, HEAD_SKIN), (p) => past(p) - 0.45 * cell);
  const near = (p: Readonly<Vec3>) => f.near(p[0], p[1], p[2], 2 * cell);
  const onto = (p: Vec3): Vec3 => projectToField(near(p), p, 0.02 * cell, 0.1 * H, 3);
  const normal = (p: Readonly<Vec3>): Vec3 =>
    normalize3(fieldGradient(near(p), p[0], p[1], p[2], 0.2 * cell));
  // lids: a shell over the top of each eyeball, thick at its edge
  for (const e of [m.eyeL, m.eyeR]) addLid(s, e, m.eyeR0, 0.56, 1);
  for (const e of [m.eyeL, m.eyeR]) addLid(s, e, m.eyeR0, 0.8, -1);
  const mouth: Vec3[] = [];
  const z = m.chin + 0.185 * H;
  for (let i = 0; i <= 12; i++) {
    const u = (i / 12) * 2 - 1;
    mouth.push(onto([u * 0.1 * H, -0.4 * H, z + 0.022 * H * u * u]));
  }
  addRoll(
    s,
    mouth,
    normal,
    (t) => [H * 0.012 * (0.35 + 0.65 * Math.sqrt(Math.sin(Math.PI * t))), 0.006 * H],
    HEAD_LIPS,
    8,
  );
  return s;
}

/** A lid: the part of a slightly larger sphere above (`way` 1) or below (−1) the eye's opening. */
function addLid(s: Surface, c: Readonly<Vec3>, r: number, open: number, way: 1 | -1): void {
  const first = s.positions.length / 3;
  const cols = 20;
  // angle of the lid's edge over the middle of the eye
  const edge = Math.asin(open);
  const rows: [number, number][] = [
    [1.0, edge],
    [1.045, edge - 0.015],
    [1.075, edge + 0.035],
    [1.075, edge + 0.16],
  ];
  for (let i = 1; i <= 6; i++) rows.push([1.075, edge + 0.16 + ((Math.PI / 2 + 0.5 - edge) * i) / 6]);
  for (const [k, a] of rows)
    for (let j = 0; j <= cols; j++) {
      // from corner to corner across the front, the edge dropping towards the corners
      const b = (j / cols) * Math.PI - Math.PI / 2;
      const y = -Math.cos(b) * Math.cos(a);
      const x = Math.sin(b);
      const zz = Math.cos(b) * Math.sin(a) * way;
      const q = normalize3([x, y, zz]);
      s.positions.push(c[0] + q[0] * r * k, c[1] + q[1] * r * k, c[2] + q[2] * r * k);
    }
  const w = cols + 1;
  for (let i = 0; i + 1 < rows.length; i++)
    for (let j = 0; j < cols; j++) {
      const q = [
        first + i * w + j,
        first + i * w + j + 1,
        first + (i + 1) * w + j + 1,
        first + (i + 1) * w + j,
      ];
      s.faces.push(way > 0 ? q : q.reverse());
      s.materials.push(HEAD_SKIN);
    }
}

/** Both eyeballs: white, iris and pupil as rings round the direction they look in. */
export function eyeSurface(shape: BodyShape): Surface {
  const m = faceMarks(shape);
  const s = surfaceOf([], []);
  const around = 24;
  const iris = 0.62;
  const rings = [0.17, 0.37, iris * 0.75, iris, 0.85, 1.15, 1.5, 1.9, 2.35, 2.8];
  const slot = (i: number) => (i < 2 ? EYE_PUPIL : i < 4 ? EYE_IRIS : EYE_WHITE);
  for (const c of [m.eyeL, m.eyeR]) {
    const r = m.eyeR0;
    const first = s.positions.length / 3;
    s.positions.push(c[0], c[1] - r, c[2]);
    for (const a of rings)
      for (let k = 0; k < around; k++) {
        const b = (2 * Math.PI * k) / around;
        s.positions.push(
          c[0] + r * Math.sin(a) * Math.cos(b),
          c[1] - r * Math.cos(a),
          c[2] + r * Math.sin(a) * Math.sin(b),
        );
      }
    const put = (f: number[], mat: number) => {
      s.faces.push(f);
      s.materials.push(mat);
    };
    const at = (i: number, k: number) => first + 1 + i * around + (k % around);
    for (let k = 0; k < around; k++) {
      put([first, at(0, k), at(0, k + 1)], EYE_PUPIL);
      for (let i = 0; i + 1 < rings.length; i++)
        put([at(i, k), at(i + 1, k), at(i + 1, k + 1), at(i, k + 1)], slot(i + 1));
    }
    put(
      Array.from({ length: around }, (_, k) => at(rings.length - 1, k)),
      EYE_WHITE,
    );
  }
  return s;
}

/** The brows: a tapering roll over each eye. */
export function browSurface(shape: BodyShape): Surface {
  const m = faceMarks(shape);
  const { H } = m;
  const f = headField(shape);
  const s = surfaceOf([], []);
  const heavy = shape.design.kind === 'woman' ? 0.8 : shape.design.kind === 'man' ? 1.2 : 1;
  const step = 0.004 * H;
  for (const S of SIDES) {
    const x = sideSign(S);
    const line: Vec3[] = [];
    for (let i = 0; i <= 8; i++) {
      const u = i / 8;
      const z = m.eyeL[2] + 0.17 * H + 0.03 * H * Math.sin(Math.PI * Math.min(1, 0.2 + 0.75 * u));
      const q = projectToField(f.value, [x * (0.075 + 0.19 * u) * H, -0.4 * H, z], step, 0.1 * H, 4);
      const g = normalize3(fieldGradient(f.value, q[0], q[1], q[2], step));
      line.push([0, 1, 2].map((k) => q[k] + g[k] * 0.006 * H) as Vec3);
    }
    const normal = (p: Readonly<Vec3>) => normalize3(fieldGradient(f.value, p[0], p[1], p[2], step));
    addRoll(
      s,
      line,
      normal,
      (t) => {
        const k = heavy * (t < 0.15 ? 0.7 + 2 * t : 1 - 0.75 * ((t - 0.15) / 0.85) ** 1.6);
        return [0.021 * H * k, 0.014 * H * k];
      },
      0,
      10,
    );
  }
  return s;
}

/** Short hair: a cap over the skull with a rounded edge along the hairline, or null for a bald head. */
export function hairSurface(shape: BodyShape, cell: number): Surface | null {
  if (shape.design.hair.style === 'none') return null;
  const m = faceMarks(shape);
  const { H, chin } = m;
  const f = new ShapeField();
  for (const [k, b] of shape.skull.slice(0, 2).entries())
    f.add(massOf({ ...b, radii: b.radii.map((r) => r + (k ? 0.018 : 0.03) * H) as Vec3 }), k ? 0.1 * H : 0);
  // fuller on top and at the back, swept to one side in front
  f.add(ellipsoidShape([0, 0.1 * H, chin + 0.66 * H], [0.4 * H, 0.42 * H, 0.38 * H]), 0.08 * H);
  f.add(ellipsoidShape([0.09 * H, -0.2 * H, chin + 0.9 * H], [0.27 * H, 0.21 * H, 0.13 * H]), 0.1 * H);
  // the hairline by the direction round the head: high over the forehead, in front of the ears, down the nape
  const line = (p: Readonly<Vec3>): number => {
    const a = Math.atan2(Math.abs(p[0]), -(p[1] - 0.03 * H)) / Math.PI;
    const keys: [number, number][] = [
      [0, 0.745],
      [0.16, 0.76],
      [0.3, 0.66],
      [0.42, 0.44],
      [0.5, 0.47],
      [0.58, 0.47],
      [0.68, 0.27],
      [1, 0.17],
    ];
    let i = 0;
    while (i + 2 < keys.length && keys[i + 1][0] < a) i++;
    const u = (a - keys[i][0]) / (keys[i + 1][0] - keys[i][0]);
    const e = u * u * (3 - 2 * u);
    return chin + H * (keys[i][1] + (keys[i + 1][1] - keys[i][1]) * e);
  };
  const g = (p: Readonly<Vec3>) => p[2] - line(p);
  const { min, max } = f.bounds(2 * cell);
  const net = surfaceNet(f, { min, max, cell });
  const near = (p: Readonly<Vec3>) => f.near(p[0], p[1], p[2], 2 * cell);
  const onto = (p: Vec3): Vec3 => projectToField(near(p), p, 0.02 * cell, cell, 2);
  let s = surfaceOf(net.positions, net.quads);
  s = keepFaces(s, splitAlong(s, g, onto).positive);
  const normal = (p: Readonly<Vec3>): Vec3 =>
    normalize3(fieldGradient(near(p), p[0], p[1], p[2], 0.2 * cell));
  const r = 0.03 * H;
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
  return s;
}
