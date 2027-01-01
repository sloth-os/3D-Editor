import { describe, expect, it } from 'vitest';
import { createCube, createGrid, createTorus, createUVSphere } from '../src';
import { Rng } from '../src/generate/random';
import { compose4 } from '../src/math/mat4';
import type { Mat4, Vec3 } from '../src/math/types';
import { normalize3 } from '../src/math/vec3';
import type { MeshData } from '../src/mesh/types';
import { buildRenderBuffers } from '../src/mesh/render-buffers';
import { drawDepths } from '../src/render/quick-depths';
import { Rasterizer, SHADE_DEPTH, type SurfaceMaterial } from '../src/render/raster';
import { orthoView, perspectiveView, type RenderView } from '../src/render/view';

/*
 * Shadow maps, the maps of the sky and the first pass of a film picture are drawn by render/quick-depths.ts. It has to
 * give what the general way gives, pixel by pixel: a place that is lit in one of them and dark in the other
 * would show as a speck.
 */

const SIZE = 96;
const material = (m: Partial<SurfaceMaterial> = {}) => ({ blend: 0, cull: false, ...m }) as SurfaceMaterial;

/** The depth keys of meshes, drawn the quick way or the general one. */
function keysOf(
  view: RenderView,
  things: readonly { mesh: MeshData; world: Mat4 }[],
  quick: boolean,
  opts: { first?: boolean; mats?: SurfaceMaterial[]; asLight?: boolean } = {},
): { keys: Float32Array; quickly: number } {
  const ras = new Rasterizer(SIZE, SIZE, view);
  ras.mode = SHADE_DEPTH;
  ras.sortTriangles = false;
  ras.quickDepths = !opts.first;
  ras.depthsFirst = !!opts.first;
  ras.asLight = opts.asLight ?? false;
  const inside = ras as unknown as { drawnQuickly(...a: unknown[]): boolean };
  const own = inside.drawnQuickly.bind(ras);
  let quickly = 0;
  inside.drawnQuickly = (...a) => {
    const drawn = quick && own(...a);
    if (drawn) quickly++;
    return drawn;
  };
  for (const { mesh, world } of things) ras.drawMesh(mesh, world, opts.mats ?? [], material());
  return { keys: ras.depth, quickly };
}

/** Some shapes about the origin: turned, stretched, mirrored. */
function shapes(seed: number): { mesh: MeshData; world: Mat4 }[] {
  const rng = new Rng(seed, 7);
  const kinds = [
    createUVSphere({ segments: 24, ring_count: 12, radius: 1 }),
    createTorus({ major_segments: 24, minor_segments: 8, major_radius: 1, minor_radius: 0.3 }),
    createCube({ size: 1.5 }),
    createGrid({ x_subdivisions: 9, y_subdivisions: 7, size: 2 }),
  ];
  return Array.from({ length: 12 }, (_, i) => {
    const size = (): number => rng.range(0.2, 1.3) * (rng.chance(0.3) ? -1 : 1);
    return {
      mesh: kinds[i % kinds.length],
      world: compose4(
        [rng.range(-3, 3), rng.range(-3, 3), rng.range(-2, 2)],
        [rng.range(0, 6), rng.range(0, 6), rng.range(0, 6)],
        [size(), size(), size()],
      ),
    };
  });
}

const sun = (to: Vec3) =>
  orthoView([0, 0, 0], to, [0, 1, 0], { left: -3, right: 3, bottom: -3, top: 3, near: -9, far: 9 });
const camera = (from: Vec3, fovY = 0.9) =>
  perspectiveView(from, normalize3([-from[0], -from[1], -from[2]]), [0, 0, 1], fovY, 1, 0.1, 50);

function expectSame(a: Float32Array, b: Float32Array): void {
  let worst = 0;
  let covered = 0;
  for (let i = 0; i < a.length; i++) {
    worst = Math.max(worst, Math.abs(a[i] - b[i]));
    if (a[i] > 0) covered++;
  }
  expect(covered).toBeGreaterThan(SIZE * SIZE * 0.05);
  expect(worst).toBeLessThan(1e-6);
}

describe('depths drawn the quick way', () => {
  it.each([
    ['a sun from above', sun([0, 0, -1])],
    ['a slanting sun', sun([0.48, 0.6, -0.64])],
    ['a camera', camera([0, -14, 3])],
    ['a wide lens among the things', camera([0.5, -6.5, 0.4], 1.6)],
  ])('are those of the general way: %s', (_, view) => {
    for (const seed of [1, 2, 3]) {
      const things = shapes(seed);
      for (const first of [false, true])
        for (const cull of [false, true]) {
          const mats = [material({ cull })];
          const slow = keysOf(view, things, false, { first, mats });
          const fast = keysOf(view, things, true, { first, mats });
          expect(slow.quickly).toBe(0);
          expect(fast.quickly).toBeGreaterThan(things.length / 2);
          expectSame(fast.keys, slow.keys);
        }
    }
  });

  it('leave what the near plane cuts to the general way', () => {
    // the camera stands on a floor that reaches behind it
    const floor = {
      mesh: createGrid({ x_subdivisions: 4, y_subdivisions: 4, size: 40 }),
      world: compose4([0, 0, -1], [0, 0, 0], [1, 1, 1]),
    };
    const view = camera([0, -6, 1]);
    const rb = buildRenderBuffers(floor.mesh);
    const to = {
      view,
      width: SIZE,
      height: SIZE,
      depth: new Float32Array(SIZE * SIZE),
      zMin: 0,
      behind: 1,
      edge: 0,
    };
    expect(drawDepths(to, rb, floor.world, [0])).toBe(false);
    expect(to.depth.every((k) => k === 0)).toBe(true);
    const fast = keysOf(view, [floor, ...shapes(4)], true);
    expect(fast.quickly).toBe(12);
    expectSame(fast.keys, keysOf(view, [floor, ...shapes(4)], false).keys);
  });

  it('leave out glass, and cut-outs where the picture shades them later', () => {
    const view = sun([0, 0, -1]);
    const things = shapes(5);
    const empty = (o: Parameters<typeof keysOf>[3]) =>
      keysOf(view, things, true, o).keys.every((k) => k === 0);
    expect(empty({ mats: [material({ blend: 2 })] })).toBe(true);
    expect(empty({ mats: [material({ transmission: 0.9 })] })).toBe(true);
    expect(empty({ mats: [material({ blend: 1 })], first: true })).toBe(true);
    // (the holes of a cut-out in a shadow map are only known to the general way)
    const cut = keysOf(view, things, true, { mats: [material({ blend: 1 })] });
    expect(cut.quickly).toBe(0);
  });

  it('show both sides to a lamp', () => {
    const view = sun([0, 0, 1]);
    const sheet = {
      mesh: createGrid({ x_subdivisions: 2, y_subdivisions: 2, size: 3 }),
      world: compose4([0, 0, 0], [0, 0, 0], [1, 1, 1]),
    };
    const mats = [material({ cull: true })];
    expect(keysOf(view, [sheet], true, { mats }).keys.some((k) => k > 0)).toBe(false);
    expect(keysOf(view, [sheet], true, { mats, asLight: true }).keys.some((k) => k > 0)).toBe(true);
  });
});
