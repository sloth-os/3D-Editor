import { createCube, createMesh, transformUVs, uvBounds, type Vec3 } from '@3d-editor/core';
import { describe, expect, it } from 'vitest';
import {
  STILL,
  faceAt,
  facesIn,
  gesture,
  islandsOf,
  isStill,
  matrixOf,
  stretchOf,
  wholeIslands,
  type UV,
} from '../src/stage/uv/layout';

/* The UV map as the editor handles it (docs/film-interface.md, "UV Editor"). */

/** Four squares of a metre side by side; the first two hang together on the map, the third lies over them. */
const strip = () => {
  const positions: number[] = [];
  for (let i = 0; i <= 4; i++) positions.push(i, 0, 0, i, 0, 1);
  const at = (u: number, w: number, v = 0) => [u, v, u + w, v, u + w, v + 0.2, u, v + 0.2];
  return createMesh({
    positions,
    faces: [0, 1, 2, 3].map((i) => [i * 2, i * 2 + 2, i * 2 + 3, i * 2 + 1]),
    uvs: [at(0, 0.2), at(0.2, 0.2), at(0.1, 0.2), at(0.6, 0.4)],
  });
};

describe('what lies where', () => {
  it('finds faces, those over each other one after the other', () => {
    const { uvs } = strip();
    expect(faceAt(uvs!, 0.05, 0.1)).toBe(0);
    expect(faceAt(uvs!, 0.15, 0.1)).toBe(0);
    expect(faceAt(uvs!, 0.15, 0.1, 0)).toBe(2);
    expect(faceAt(uvs!, 0.15, 0.1, 2)).toBe(0);
    expect(faceAt(uvs!, 0.5, 0.1)).toBe(-1);
    expect(faceAt(uvs!, 0.595, 0.1)).toBe(-1);
    expect(faceAt(uvs!, 0.595, 0.1, -1, 0.01)).toBe(3);
    expect(facesIn(uvs!, [0.55, 0, 1, 0.1])).toEqual([3]);
    // (a box inside a face takes it by its middle)
    expect(facesIn(uvs!, [0.75, 0.05, 0.85, 0.15])).toEqual([3]);
  });

  it('knows whole islands', () => {
    const m = strip();
    expect(islandsOf(m).list).toEqual([[0, 1], [2], [3]]);
    expect(wholeIslands(m, [1, 3])).toEqual([0, 1, 3]);
    expect(islandsOf(m)).toBe(islandsOf(m));
  });

  it('measures how much each face is drawn out', () => {
    const s = stretchOf(strip(), [1, 1, 1]);
    // the last one is twice as wide as it should be
    expect(s[3]).toBeGreaterThan(s[0] + 0.7);
    const cube = createCube({ size: 1 }) as ReturnType<typeof createMesh>;
    const even = stretchOf(cube, [1, 1, 1]);
    expect(Math.max(...even) - Math.min(...even)).toBeLessThan(0.6);
    expect(stretchOf({ ...cube, uvs: null }, [1, 1, 1] as Vec3)).toEqual(new Float32Array(6));
  });
});

describe('gestures', () => {
  const pivot: UV = [0.5, 0.5];

  it('move, turn and scale as the pointer goes', () => {
    expect(gesture('move', pivot, [0.1, 0.1], [0.3, 0.2]).move).toEqual([0.3 - 0.1, 0.2 - 0.1]);
    expect(gesture('move', pivot, [0, 0], [0.3, 0.2], { axis: 'V' }).move).toEqual([0, 0.2]);
    expect(gesture('move', pivot, [0, 0], [0.3, 0.2], { snap: true }).move).toEqual([10 / 32, 6 / 32]);
    expect(gesture('rotate', pivot, [0.7, 0.5], [0.5, 0.7]).rotate).toBeCloseTo(Math.PI / 2);
    expect(gesture('rotate', pivot, [0.7, 0.5], [0.5, 0.7], { typed: 30 }).rotate).toBeCloseTo(Math.PI / 6);
    expect(gesture('scale', pivot, [0.6, 0.5], [0.7, 0.5]).scale[0]).toBeCloseTo(2);
    expect(gesture('scale', pivot, [0.6, 0.5], [0.7, 0.5], { axis: 'U', typed: 3 }).scale).toEqual([3, 1]);
    expect(isStill(STILL)).toBe(true);
    expect(isStill(gesture('scale', pivot, [0.6, 0.5], [0.6, 0.5]))).toBe(true);
  });

  it('are drawn as uv.transform stores them', () => {
    const { uvs } = strip();
    const g = { move: [0.1, -0.05] as UV, rotate: 0.4, scale: [1.5, 0.7] as UV };
    const [a, b, c, d, e, f] = matrixOf(g, pivot);
    const stored = transformUVs(uvs!, [0, 1], { ...g, pivot });
    const [u, v] = uvs![1];
    expect(a * u + c * v + e).toBeCloseTo(stored[1][0], 10);
    expect(b * u + d * v + f).toBeCloseTo(stored[1][1], 10);
    expect(uvBounds(stored, [2])).toEqual(uvBounds(uvs!, [2]));
  });
});
