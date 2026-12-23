import { describe, expect, it } from 'vitest';
import {
  estimateRenderBufferBytes,
  farthestFirst,
  fitWorldLight,
  renderSceneSoftware,
  type EmitterPatch,
  type SoftwareRenderOptions,
} from '../src/index';
import { addEmitters, fxScene, type FxScene } from './fx-helpers';

const W = 96;
const H = 72;
const shoot = (s: FxScene, o: Partial<SoftwareRenderOptions> = {}) =>
  renderSceneSoftware(s.doc, {
    width: W,
    height: H,
    frame: 10,
    samples: 2,
    engine: 'RASTER',
    view: { position: [0, -6, 1], target: [0, 0, 1], fovY: 0.7 },
    ...o,
  }).data;
/** Mean rgb of a square of pixels around (x, y), shares of the picture. */
function mean(d: ArrayLike<number>, x: number, y: number, r = 3): number[] {
  const out = [0, 0, 0];
  const cx = Math.round(x * W);
  const cy = Math.round(y * H);
  for (let j = cy - r; j <= cy + r; j++)
    for (let i = cx - r; i <= cx + r; i++) for (let c = 0; c < 3; c++) out[c] += d[(j * W + i) * 4 + c];
  return out.map((v) => v / (2 * r + 1) ** 2);
}
const lum = (c: number[]) => 0.3 * c[0] + 0.6 * c[1] + 0.1 * c[2];
/** One large still sprite in the middle. */
const still = (patch: EmitterPatch): EmitterPatch => ({
  bursts: [{ frame: 1, count: 1, repeat: 1, every: 24 }],
  lifetime: 100,
  size: 0.8,
  size_random: 0,
  opacity: 1,
  opacity_over_life: [1],
  lit: 0,
  ...patch,
});
const RED: EmitterPatch = { colors: [[1, 0, 0]], color_random: 0, shape: 'SOFT' };

describe('soft particles in a rasterized picture', () => {
  it('show in front of things and not through them', () => {
    const s = fxScene();
    s.ok('mesh.primitive_cube_add', { size: 1.4, location: [0, 0, 1] });
    addEmitters(s, { a: still(RED) }, { location: [0, 3, 1] });
    const behind = shoot(s);
    s.doc.updateObject(s.doc.resolveObject('Emitter')!.id, { location: [0, -2, 1] });
    const front = shoot(s);
    const none = fxScene();
    none.ok('mesh.primitive_cube_add', { size: 1.4, location: [0, 0, 1] });
    const plain = shoot(none);
    expect(mean(behind, 0.5, 0.5)).toEqual(mean(plain, 0.5, 0.5));
    const [r, g] = mean(front, 0.5, 0.5);
    expect(r).toBeGreaterThan(g + 60);
  });

  it('show close to the lens, nearer than every surface of the scene', () => {
    const s = fxScene();
    s.ok('mesh.primitive_cube_add', { size: 1, location: [0, 40, 1] });
    addEmitters(s, { a: still({ ...RED, size: 0.1 }) }, { location: [0, -5, 1] });
    const [r, g] = mean(shoot(s), 0.5, 0.5, 1);
    expect(r).toBeGreaterThan(g + 60);
  });

  it('nearer ones cover farther ones, across emitters', () => {
    const s = fxScene();
    addEmitters(s, { near: still(RED) }, { location: [0, -1, 1], name: 'A' });
    addEmitters(s, { far: still({ ...RED, colors: [[0, 0, 1]] }) }, { location: [0, 1, 1], name: 'B' });
    const [r, , b] = mean(shoot(s), 0.5, 0.5, 1);
    expect(r).toBeGreaterThan(b + 60);
  });

  it('fade where they meet the ground instead of being cut off', () => {
    const edge = (softness: number) => {
      const s = fxScene();
      s.ok('mesh.primitive_plane_add', { size: 1.5, location: [0, 0, 1], rotation: [Math.PI / 2, 0, 0] });
      addEmitters(s, { a: still({ ...RED, softness }) }, { location: [0, -0.1, 1] });
      const [r, g] = mean(shoot(s), 0.5, 0.5, 1);
      return r - g;
    };
    expect(edge(0.01)).toBeGreaterThan(edge(0.6) + 40);
  });

  it('the tongues of a fire add up: more of them, hotter', () => {
    const fire = (count: number) => {
      const s = fxScene();
      addEmitters(s, {
        a: {
          ...still({ shape: 'FLAME', ragged: 0, emission: 1, softness: 0.01, blend: 'ALPHA' }),
          bursts: [{ frame: 1, count, repeat: 1, every: 24 }],
          heat_over_life: [0.3],
          heat_colors: [
            [0, 0, 0],
            [1, 0.1, 0],
            [1, 1, 0.8],
          ],
        },
      });
      return Math.max(...[0.3, 0.4, 0.5].map((y) => lum(mean(shoot(s), 0.5, y))));
    };
    expect(fire(12)).toBeGreaterThan(fire(1) * 1.3);
  });

  it('smoke is bright on the side of the sun', () => {
    const s = fxScene();
    s.ok('object.light_add', { type: 'SUN', rotation: [0, 1.4, 0], energy: 6 });
    addEmitters(
      s,
      {
        a: still({ shape: 'SMOKE', colors: [[0.6, 0.6, 0.6]], lit: 1, ragged: 0.1, size: 1.2 }),
      },
      { location: [0, 0, 1] },
    );
    const d = shoot(s);
    expect(lum(mean(d, 0.6, 0.5))).toBeGreaterThan(lum(mean(d, 0.4, 0.5)) + 15);
  });

  it('are the same in any order of frames, and not in clay renders', () => {
    const s = fxScene();
    s.ok('mesh.primitive_plane_add', { size: 20 });
    s.ok('fx.add', { preset: 'campfire', scale: 2 });
    const a = shoot(s, { frame: 30 });
    shoot(s, { frame: 47 });
    expect(Buffer.from(shoot(s, { frame: 30 })).equals(Buffer.from(a))).toBe(true);
    const id = s.doc.resolveObject('Campfire')!.id;
    const clay = shoot(s, { frame: 30, shading: 'SOLID' });
    s.ok('fx.remove', { effects: [id] });
    expect(Buffer.from(shoot(s, { frame: 30, shading: 'SOLID' })).equals(Buffer.from(clay))).toBe(true);
  });

  it('a hidden effect is not drawn', () => {
    const s = fxScene();
    s.ok('mesh.primitive_plane_add', { size: 20 });
    const plain = shoot(s);
    const id = addEmitters(s, { a: still(RED) }, { location: [0, 0, 1] });
    expect(Buffer.from(shoot(s)).equals(Buffer.from(plain))).toBe(false);
    s.doc.updateObject(id, { hide_render: true });
    expect(Buffer.from(shoot(s)).equals(Buffer.from(plain))).toBe(true);
  });

  it('count in the memory a render needs', () => {
    const s = fxScene();
    s.ok('mesh.primitive_plane_add');
    const before = estimateRenderBufferBytes({ width: W, height: H }, s.doc);
    s.ok('fx.add', { preset: 'rain' });
    expect(estimateRenderBufferBytes({ width: W, height: H }, s.doc)).toBeGreaterThan(before);
  });

  it('farthestFirst sorts from the back, equal ones in order', () => {
    expect([...farthestFirst(Float64Array.from([1, 5, 3, 5, 9]), 5)]).toEqual([4, 1, 3, 2, 0]);
    expect([...farthestFirst(new Float64Array(4), 0)]).toEqual([]);
  });

  it('fitWorldLight: light from above is a constant and a slope upwards', () => {
    const out = new Float64Array(12);
    fitWorldLight((_x, _y, z, c) => c.fill(1 + z), out);
    expect([...out.slice(0, 3)]).toEqual([1, 1, 1]);
    expect(out[3]).toBeCloseTo(0);
    expect(out[9]).toBeCloseTo(1);
  });
});
