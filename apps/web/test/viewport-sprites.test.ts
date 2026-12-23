import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SPRITE_SHAPES, type SpriteBatch } from '@3d-editor/core';
import { ViewportSprites, lampsOf, writeSprites, type SpriteScene } from '../src/viewport/sprites';
import { FIRE_SHAPE } from '../src/viewport/sprites-glsl';

/** What sprites.ts writes per sprite, by the place of its numbers. */
const STRIDE = 32;
const AT = { size: 3, axis: 4, shape: 11, alpha: 14, cover: 15, light: 20 };

const DARK: SpriteScene = { lamps: [], ambient: new Float64Array(12), mist: null };

function camera(): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
  c.up.set(0, 0, 1);
  c.position.set(0, -10, 0);
  c.lookAt(0, 0, 0);
  c.updateMatrixWorld();
  return c;
}

function batch(places: [number, number, number][], more: Partial<SpriteBatch> = {}): SpriteBatch {
  const n = places.length;
  return {
    id: 'b',
    ownerId: 'o',
    key: 'k',
    shape: 'SOFT',
    count: n,
    positions: Float32Array.from(places.flat()),
    sizes: new Float32Array(n).fill(0.5),
    colors: new Float32Array(n * 4).fill(1),
    emission: 0,
    lit: 0,
    blend: 'ALPHA',
    softness: 0.1,
    stretch: 0,
    ...more,
  };
}

const row = (d: Float32Array, i: number) => d.subarray(i * STRIDE, (i + 1) * STRIDE);
const write = (b: SpriteBatch[], scene = DARK, height = 800) =>
  writeSprites(b, camera(), height, scene, new Map());

describe('sprites of the viewport', () => {
  it('come from the back to the front, across batches', () => {
    const { data, count } = write([
      batch([
        [0, 0, 0],
        [0, 5, 0],
        [0, -4, 0],
      ]),
      batch([[0, 2, 0]], { shape: 'STAR', blend: 'ADD' }),
    ]);
    expect(count).toBe(4);
    expect([0, 1, 2, 3].map((i) => row(data, i)[1])).toEqual([5, 2, 0, -4]);
    expect(row(data, 1)[AT.shape]).toBe(SPRITE_SHAPES.indexOf('STAR'));
    expect([row(data, 0)[AT.cover], row(data, 1)[AT.cover]]).toEqual([1, 0]);
  });

  it('leave out what is behind the camera, transparent or without size', () => {
    const b = batch([
      [0, -12, 0],
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0],
    ]);
    b.colors[7] = 0;
    b.sizes[2] = 0;
    const { data, count } = write([b]);
    expect(count).toBe(1);
    expect(row(data, 0)[0]).toBe(2);
  });

  it('what is finer than a pixel is drawn as wide as one, but fainter', () => {
    const b = batch([[0, 0, 0]]);
    b.sizes[0] = 0.001;
    const r = row(write([b]).data, 0);
    const pixels = (camera().projectionMatrix.elements[5] * 400) / 10;
    expect(r[AT.size] * pixels).toBeCloseTo(0.75, 4);
    expect(r[AT.alpha]).toBeCloseTo((0.001 * pixels) ** 2 / 0.75 ** 2, 4);
  });

  it('go soft and vanish right before the lens', () => {
    const alpha = (y: number) => {
      const { data, count } = write([batch([[0, y, 0]])]);
      return count ? row(data, 0)[AT.alpha] : 0;
    };
    expect(alpha(-5)).toBe(1);
    expect(alpha(-8.8)).toBeGreaterThan(0);
    expect(alpha(-8.8)).toBeLessThan(1);
    expect(alpha(-9.5)).toBe(0);
  });

  it('a spark is a line along its motion on the picture', () => {
    const b = batch([[0, 0, 0]], {
      shape: 'SPARK',
      velocities: Float32Array.of(0, 0, 6),
      stretch: 0.1,
      emission: 2,
    });
    const r = row(write([b]).data, 0);
    expect(r[AT.axis]).toBeCloseTo(0);
    expect(r[AT.axis + 1]).toBeCloseTo(1);
    expect(r[AT.axis + 2]).toBeCloseTo(0.3);
    expect(r[AT.light]).toBeCloseTo(2);
  });

  it('take light from the lamps, with a bright side', () => {
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight(0xffffff, Math.PI);
    sun.position.set(5, 0, 0);
    const off = new THREE.PointLight(0xffffff, 100);
    off.visible = false;
    scene.add(sun, sun.target, off, new THREE.AmbientLight(0xffffff, Math.PI * 0.2));
    scene.updateMatrixWorld();
    const ambient = new Float64Array(12);
    const lamps = lampsOf(scene, ambient);
    expect(lamps).toHaveLength(1);
    expect(ambient[0]).toBeCloseTo(0.2);
    const r = row(
      write([batch([[0, 0, 0]], { shape: 'SMOKE', lit: 1 })], { lamps, ambient, mist: null }).data,
      0,
    );
    // the constant, then the change to the right, up and towards the eye
    expect(r[AT.light]).toBeCloseTo(0.7);
    expect(r[AT.light + 3]).toBeCloseTo(0.5);
    expect(r[AT.light + 6]).toBeCloseTo(0);
    expect(r[AT.light + 9]).toBeCloseTo(0);
  });

  it('mist takes them back as it does the surfaces', () => {
    const { data } = write([batch([[0, 0, 0]])], {
      ...DARK,
      mist: { density: 0.1, color: [0, 0, 1] },
    });
    const clear = Math.exp(-1);
    expect(row(data, 0)[AT.light]).toBeCloseTo(clear);
    expect(row(data, 0)[AT.light + 2]).toBeCloseTo(1);
  });

  it('a fire is one sprite over the part of the picture its tongues cover', () => {
    const flame = (x: number) =>
      batch(
        [
          [x, 0, 0],
          [x + 0.2, 0, 0.2],
        ],
        { shape: 'FLAME', heats: Float32Array.of(1, 1), ramp: new Float32Array(8), aspect: 2 },
      );
    const { data, count, tongueCount } = write([flame(-1), flame(1)]);
    expect([count, tongueCount]).toEqual([2, 4]);
    for (let i = 0; i < 2; i++) {
      const [x0, y0, x1, y1] = row(data, i);
      expect(row(data, i)[AT.shape]).toBe(FIRE_SHAPE);
      expect(x1).toBeGreaterThan(x0);
      expect(y1).toBeGreaterThan(y0);
      // it stands above the place it burns at
      expect(y1).toBeGreaterThan(-y0);
    }
    expect(FIRE_SHAPE).toBe(SPRITE_SHAPES.length);
  });

  it('a scene without effects gets nothing', () => {
    const scene = new THREE.Scene();
    const sprites = new ViewportSprites(scene);
    sprites.sync({ sprites: [], byId: new Map() } as never, 'RENDERED');
    sprites.prepare(null as never, camera(), 100, 100);
    expect(scene.children).toHaveLength(0);
    expect(sprites.count).toBe(0);
    sprites.dispose();
  });
});
