import type { Vec3 } from '../math/types';
import { SIDES, type Side } from '../desk/characters/rig';
import { onEyeball, type FaceMeasures } from './face-measures';
import { surfaceOf, type Surface } from './surface';

/*
 * The eyeballs: white, iris and pupil as rings round the direction they look in, shaded by vertex
 * colours (a dark rim, light gathered in the lower half of the iris, the lid's shade on the white),
 * and a glint that stays where the light is while the eye turns under it.
 */

export const EYE_WHITE = 0;
export const EYE_IRIS = 1;
export const EYE_PUPIL = 2;
export const EYE_GLINT = 3;

export interface EyeMesh {
  surface: Surface;
  /** Per vertex: the eye it turns with, or null for the glints, which stay with the head. */
  side: (Side | null)[];
  /** Linear RGBA per vertex, over the materials' colours. */
  colors: number[];
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function eyeSurface(m: FaceMeasures, detail: 0 | 1 | 2): EyeMesh {
  const s = surfaceOf([], []);
  const side: (Side | null)[] = [];
  const colors: number[] = [];
  const around = [20, 32, 48][detail];
  const { iris, pupil, eyeR: R } = m;
  // angle of each ring, the material of the faces that end at it, and its shade
  const rim = iris * 0.86;
  const rings: { a: number; mat: number; tint: (up: number) => [number, number, number] }[] = [];
  const irisTint =
    (k: number) =>
    (up: number): [number, number, number] => {
      // dark under the lid, bright where the light leaves it
      const x = k * (0.62 + 1.05 * smooth(0.35, -0.95, up));
      return [x, x, x];
    };
  const white =
    (a: number) =>
    (up: number): [number, number, number] => {
      const e = Math.sin(a) * up;
      const shade = 1 - 0.24 * smooth(0.12, 0.62, e) - 0.05 * smooth(0.75, 1.1, a);
      return [shade, shade * (1 - 0.02 * (1 - shade)), shade];
    };
  rings.push({ a: pupil * 0.55, mat: EYE_PUPIL, tint: () => [1, 1, 1] });
  rings.push({ a: pupil, mat: EYE_PUPIL, tint: () => [1, 1, 1] });
  rings.push({ a: pupil * 1.001, mat: EYE_IRIS, tint: irisTint(0.6) });
  rings.push({ a: pupil + 0.22 * (rim - pupil), mat: EYE_IRIS, tint: irisTint(1.05) });
  rings.push({ a: pupil + 0.62 * (rim - pupil), mat: EYE_IRIS, tint: irisTint(0.95) });
  rings.push({ a: rim, mat: EYE_IRIS, tint: irisTint(0.66) });
  rings.push({ a: iris * 0.95, mat: EYE_IRIS, tint: irisTint(0.24) });
  rings.push({ a: iris, mat: EYE_IRIS, tint: irisTint(0.2) });
  rings.push({
    a: iris * 1.001,
    mat: EYE_WHITE,
    tint: (u) => white(iris)(u).map((x) => 0.55 * x) as [number, number, number],
  });
  rings.push({
    a: iris * 1.06,
    mat: EYE_WHITE,
    tint: (u) => white(iris)(u).map((x) => 0.94 * x) as [number, number, number],
  });
  for (const a of [0.92, 1.12, 1.35, 1.7, 2.1, 2.6]) rings.push({ a, mat: EYE_WHITE, tint: white(a) });

  const face = (f: number[], mat: number) => {
    s.faces.push(f);
    s.materials.push(mat);
  };
  const count = () => s.positions.length / 3;
  for (const S of SIDES) {
    const c = m.eye[S];
    const first = count();
    s.positions.push(c[0], c[1] - R, c[2]);
    side.push(S);
    colors.push(1, 1, 1, 1);
    for (const r of rings)
      for (let k = 0; k < around; k++) {
        const b = (2 * Math.PI * k) / around;
        s.positions.push(
          c[0] + R * Math.sin(r.a) * Math.cos(b),
          c[1] - R * Math.cos(r.a),
          c[2] + R * Math.sin(r.a) * Math.sin(b),
        );
        side.push(S);
        colors.push(...r.tint(Math.sin(b)), 1);
      }
    const at = (i: number, k: number) => first + 1 + i * around + (k % around);
    for (let k = 0; k < around; k++) {
      face([first, at(0, k), at(0, k + 1)], EYE_PUPIL);
      for (let i = 0; i + 1 < rings.length; i++)
        face([at(i, k), at(i + 1, k), at(i + 1, k + 1), at(i, k + 1)], rings[i + 1].mat);
    }
    face(
      Array.from({ length: around }, (_, k) => at(rings.length - 1, k)),
      EYE_WHITE,
    );
    // the glints: the window up on one side (the same side for both eyes), its echo below on the other
    const seen = S === 'L' ? 1 : -1;
    const glints: [number, number, number][] = [
      [-0.3, 0.24, 0.135],
      [0.27, -0.3, 0.06],
    ];
    for (const [a, e, r] of glints) {
      const n = [10, 16, 24][detail];
      const base = count();
      const put = (da: number, de: number, k: number): void => {
        s.positions.push(...(onEyeball(c, S, seen * a + seen * da, e + de, k * R) as Vec3));
        side.push(null);
        colors.push(1, 1, 1, 1);
      };
      put(0, 0, 1.007);
      for (let k = 0; k < n; k++) {
        const b = (2 * Math.PI * k) / n;
        put(r * Math.cos(b), r * 1.1 * Math.sin(b), 1.004);
      }
      for (let k = 0; k < n; k++) face([base, base + 1 + k, base + 1 + ((k + 1) % n)], EYE_GLINT);
    }
  }
  return { surface: s, side, colors };
}
