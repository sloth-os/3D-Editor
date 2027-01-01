import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  LOOK_PRESETS,
  completeLook,
  finishFilm,
  planFinish,
  type FinishPlan,
  type LookLut,
  type LookSettings,
} from '@3d-editor/core';
import {
  FINISH_GRADE_GLSL,
  FINISH_LIGHT_GLSL,
  FINISH_VIGNETTE_GLSL,
  curveTexels,
  finishUniforms,
  lutTexels,
} from '../src/viewport/film-finish';
import { linkedDecay, linkedLights } from '../src/viewport/light-links';
import { glslProgram } from './glsl';

/*
 * The finish of the film as the viewport computes it (viewport/film-finish.ts), run on the CPU and compared
 * with the core's, which makes the pictures of the film.
 */

const W = 64;
const H = 36;
/** Colours from black over muted and strong ones to white, and light far above it. */
const COLOURS: [number, number, number][] = [
  [0, 0, 0],
  [0.02, 0.03, 0.05],
  [0.42, 0.31, 0.24],
  [0.8, 0.12, 0.1],
  [0.1, 0.45, 0.2],
  [0.12, 0.2, 0.75],
  [0.5, 0.5, 0.5],
  [0.95, 0.9, 0.7],
  [1, 1, 1],
];

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const display = (v: number) =>
  Math.min(1, v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055);

function shaders(look: LookSettings, plan: FinishPlan, lut: LookLut | null) {
  const values = finishUniforms(look, plan);
  const globals = Object.fromEntries(
    Object.entries(values).map(([k, v]) => [
      k,
      v instanceof THREE.Vector3
        ? v.toArray()
        : v instanceof THREE.Matrix3
          ? [0, 1, 2].map((c) => v.elements.slice(c * 3, c * 3 + 3))
          : v,
    ]),
  );
  const curve = plan.grade?.curve ? curveTexels(plan.grade.curve) : new Float32Array(4);
  const table = lut ? { texels: lutTexels(lut), width: lut.size * lut.size } : null;
  const source = (FINISH_LIGHT_GLSL + FINISH_GRADE_GLSL + FINISH_VIGNETTE_GLSL).replace(
    /^uniform .*;$/gm,
    '',
  );
  return glslProgram(source, {
    globals: { ...globals, gradeCurve: 'curve', lutImage: 'lut' },
    natives: {
      ivec2: (x: number, y: number) => [x, y],
      texelFetch: (of: string, [x, y]: number[]) => {
        const [data, at] = of === 'curve' ? [curve, x] : [table!.texels, y * table!.width + x];
        return [...data.subarray(at * 4, at * 4 + 4)];
      },
    },
  });
}

/** A small table that turns the hues and bends the tones. */
function table(): LookLut {
  const size = 5;
  const values = new Float32Array(size ** 3 * 3);
  for (let i = 0; i < size ** 3; i++) {
    const [r, g, b] = [i % size, Math.floor(i / size) % size, Math.floor(i / size / size)].map(
      (v) => v / (size - 1),
    );
    values.set([0.9 * r + 0.1 * g * g, 0.8 * g + 0.15 * b, 0.05 + 0.85 * Math.sqrt(b)], i * 3);
  }
  return { size, values } as LookLut;
}

const LOOKS: [string, Partial<LookSettings>, LookLut | null][] = [
  ...Object.values(LOOK_PRESETS).map((p): [string, Partial<LookSettings>, null] => [
    p.id,
    p.look as Partial<LookSettings>,
    null,
  ]),
  ['a look-up table', { lut: { asset: 'a', amount: 0.7 } as unknown as LookSettings['lut'] }, table()],
];

describe('the finish of the film in the viewport', () => {
  it('has the names of the looks', () => expect(LOOKS.length).toBeGreaterThan(8));

  it.each(LOOKS)('grades like the film: %s', (_name, given, lut) => {
    // what lies side by side in the picture is another matter: colours alone here
    const look = completeLook({ ...given, bloom: 0, halation: 0, diffusion: 0, grain: 0, sharpen: 0 });
    const plan = planFinish(look, W, H, { lut });
    const glsl = shaders(look, plan, lut);
    for (const c of COLOURS) {
      const light = new Float32Array(W * H * 4).fill(1);
      for (let i = 0; i < W * H; i++) light.set(c.map(linear), i * 4);
      const film = finishFilm(light, W, H, { ...look, vignette: 0 }, { lut });
      const shown = (glsl('lookLight', c.map(linear)) as number[]).map(display);
      const graded = glsl('lookGrade', shown) as number[];
      const middle = ((H / 2) * W + W / 2) * 4;
      for (let k = 0; k < 3; k++)
        expect(Math.abs(graded[k] * 255 - film[middle + k]), `${c} ${k}`).toBeLessThan(1.6);
    }
  });

  it('darkens the edge like the film', () => {
    const look = completeLook({ vignette: 0.8, vignette_softness: 0.4 });
    const plan = planFinish(look, W, H);
    const glsl = shaders(look, plan, null);
    const film = finishFilm(new Float32Array(W * H * 4).fill(1), W, H, look);
    for (const [x, y] of [
      [0, 0],
      [W / 2, 0],
      [5, 20],
      [W / 2, H / 2],
    ]) {
      const d = Math.hypot(x + 0.5 - W / 2, y + 0.5 - H / 2) / Math.hypot(W / 2, H / 2);
      expect(Math.abs(display(glsl('vignetteAt', d) as number) * 255 - film[(y * W + x) * 4])).toBeLessThan(
        1.6,
      );
    }
  });
});

describe('lamps for some objects alone', () => {
  it('finds the lines of the lighting it changes', () => {
    const chunk = linkedLights(THREE.ShaderChunk.lights_fragment_begin);
    expect(chunk).toContain('litBy( mod( floor( pointLights[ i ].decay / 16.0 ), 32.0 ) )');
    expect(chunk).toContain('litBy( mod( floor( spotLights[ i ].decay / 16.0 ), 32.0 ) )');
    // another version of the lighting is left as it is
    expect(linkedLights('void main() {}')).toBeNull();
  });

  it('carries the set beside the decay', () => {
    expect(linkedDecay(2, 0)).toBe(2);
    expect(linkedDecay(2, 3) % 16).toBe(2);
    expect(Math.floor(linkedDecay(2, 3) / 16)).toBe(3);
  });
});
