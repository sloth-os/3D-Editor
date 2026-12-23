import { describe, expect, it } from 'vitest';
import {
  filmShadowBytes,
  filmShadowSizes,
  lampShadow,
  spotShadow,
  sunShadow,
  type FilmDepthPass,
  type FilmLamp,
  type FilmShadow,
} from '../src/render/film-shadows';
import { viewFromSpec, type RenderView } from '../src/render/view';
import type { Vec3 } from '../src/math/types';

/** Draws the depths of a floor at z = 0 and balls by rays; counts the maps asked for. */
function ballsPass(balls: { c: Vec3; r: number }[]): { pass: FilmDepthPass; drawn: string[] } {
  const drawn: string[] = [];
  const pass: FilmDepthPass = (role) => (view, w, h) => {
    drawn.push(role);
    const out = new Float32Array(w * h);
    const { right: R, up: U, forward: F, eye, near, far } = view;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const a = (((x + 0.5) / w) * 2 - 1) / view.proj[0];
        const b = (1 - ((y + 0.5) / h) * 2) / view.proj[5];
        const o: Vec3 = view.ortho ? ([0, 1, 2].map((k) => eye[k] + R[k] * a + U[k] * b) as Vec3) : eye;
        const d: Vec3 = view.ortho ? F : ([0, 1, 2].map((k) => F[k] + R[k] * a + U[k] * b) as Vec3);
        let best = d[2] < 0 ? -o[2] / d[2] : Infinity;
        if (!(best > near)) best = Infinity;
        const dd = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
        for (const { c, r } of balls) {
          const q = [o[0] - c[0], o[1] - c[1], o[2] - c[2]];
          const m = (q[0] * d[0] + q[1] * d[1] + q[2] * d[2]) / dd;
          const n = (q[0] ** 2 + q[1] ** 2 + q[2] ** 2 - r * r) / dd;
          const t = -m - Math.sqrt(m * m - n);
          if (t > near && t < best) best = t;
        }
        if (best < far) out[y * w + x] = view.ortho ? (2 * (far - best)) / (far - near) : 1 / best;
      }
    return out;
  };
  return { pass, drawn };
}

const lampAt = (position: Vec3, radius: number): FilmLamp => ({
  position,
  right: [1, 0, 0],
  up: [0, 1, 0],
  back: [0, 0, 1],
  radius,
  power: 100,
});
const onFloor = (s: FilmShadow, x: number, y: number) => s.visibility(x, y, 0, 0, 0, 1, 0, 0, 1);
/** Width along x of the part of the floor that is neither lit nor dark. */
function halfShadow(s: FilmShadow, from: number, to: number): number {
  const n = 400;
  let count = 0;
  for (let i = 0; i <= n; i++) {
    const v = onFloor(s, from + ((to - from) * i) / n, 0);
    if (v > 0.05 && v < 0.95) count++;
  }
  return (count / n) * (to - from);
}

describe('shadows of the film camera', () => {
  const ball = { c: [0, 0, 1] as Vec3, r: 0.3 };

  it('a point light darkens what is behind a ball and nothing else', () => {
    const { pass, drawn } = ballsPass([ball]);
    const s = lampShadow(lampAt([0, 0, 3], 0.05), 256, pass, 'a');
    expect(drawn).toEqual([]);
    expect(onFloor(s, 0, 0)).toBe(0);
    expect(onFloor(s, 1.2, 0.3)).toBe(1);
    // one side of the six was asked for
    expect(drawn).toEqual(['a:5']);
    // over the edge of the cube's side: another one, and still lit
    expect(onFloor(s, 4, 0)).toBe(1);
    expect(drawn).toHaveLength(2);
  });

  it('a larger light gives a wider half-shadow, a nearer thing a narrower one', () => {
    const { pass } = ballsPass([ball]);
    const at = (r: number) => halfShadow(lampShadow(lampAt([0, 0, 3], r), 512, pass, 'b'), 0.1, 1.2);
    const small = at(0.05);
    const large = at(0.15);
    // the disc of the lamp through the edge of the ball: 2 r × 1 / 2
    expect(small).toBeGreaterThan(0.03);
    expect(small).toBeLessThan(0.09);
    expect(large).toBeGreaterThan(2 * small);
    expect(large).toBeLessThan(0.25);
    const low = ballsPass([{ c: [0, 0, 0.3], r: 0.3 }]);
    const touching = lampShadow(lampAt([0, 0, 3], 0.15), 512, low.pass, 'c');
    expect(halfShadow(touching, 0.1, 1.2)).toBeLessThan(0.6 * large);
  });

  it('nothing shadows itself, and shadows reach the thing they belong to, at every size of scene', () => {
    for (const k of [0.1, 1, 100]) {
      const { pass } = ballsPass([{ c: [0, 0, 0.25 * k], r: 0.25 * k }]);
      const camera = viewFromSpec(
        { position: [0, -3 * k, 1.5 * k], target: [0, 0, 0], up: [0, 0, 1], fovY: 0.7 },
        16 / 9,
        null,
      );
      const bounds = { min: [-5 * k, -5 * k, 0] as Vec3, max: [5 * k, 5 * k, 0.5 * k] as Vec3 };
      const sun = sunShadow([0.5, 0, 1], 0.005, camera, bounds, 1024, pass, 'sun');
      const lamp = spotShadow(lampAt([k, 0, 2 * k], 0.02 * k), 1.8, 512, pass, 'spot');
      for (const s of [sun, lamp]) {
        for (let i = 0; i < 40; i++) {
          // on a ring around the ball, on the light's side
          const a = -1.2 + (2.4 * i) / 39;
          expect(onFloor(s, 0.7 * k * Math.cos(a), 0.7 * k * Math.sin(a))).toBe(1);
        }
        // close to where the ball stands, on the far side
        expect(onFloor(s, -0.04 * k, 0)).toBe(0);
      }
    }
  });

  it("a sun's shadow stays where it is while the camera glides", () => {
    const { pass } = ballsPass([ball]);
    const bounds = { min: [-20, -20, 0] as Vec3, max: [20, 20, 1.3] as Vec3 };
    const camera = (x: number): RenderView =>
      viewFromSpec({ position: [x, -6, 2], target: [x, 0, 0], up: [0, 0, 1], fovY: 0.7 }, 16 / 9, null);
    const suns = [0, 0.0137, 0.031, 0.05].map((x) =>
      sunShadow([0.4, 0.2, 1], 0.005, camera(x), bounds, 1024, pass, 'sun'),
    );
    let edge = 0;
    for (let i = 0; i < 300; i++) {
      const x = -1.2 + i * 0.006;
      const v = suns.map((s) => onFloor(s, x, -0.2));
      if (v[0] > 0.02 && v[0] < 0.98) edge++;
      expect(Math.max(...v) - Math.min(...v)).toBeLessThan(0.02);
    }
    expect(edge).toBeGreaterThan(2);
  });

  it('with many lamps each gets smaller maps, and a draft smaller ones still', () => {
    const few = filmShadowSizes('standard', 2);
    const many = filmShadowSizes('standard', 20);
    expect(many.side).toBeLessThan(few.side);
    expect(filmShadowSizes('draft', 2).side).toBeLessThan(few.side);
    expect(filmShadowBytes('POINT', few)).toBe(6 * few.side ** 2 * 4);
    expect(20 * filmShadowBytes('POINT', many)).toBeLessThan(150e6);
  });
});
