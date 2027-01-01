import { describe, expect, it } from 'vitest';
import { estimateRenderBufferBytes, renderSceneSoftware, SceneDoc, supersampling } from '../src';
import { createGrid } from '../src/mesh/primitives';

/** A white square, turned a little, that glows before the black world. */
function glowingSquare(): SceneDoc {
  const doc = SceneDoc.create({ name: 'Edges', empty: true });
  doc.updateWorld({ color: [0, 0, 0], environment: 'NONE' });
  doc.updateRender({ view_transform: 'STANDARD', film_transparent: false });
  const white = doc.addMaterial({
    name: 'Glow',
    base_color: [0, 0, 0, 1],
    emission_color: [1, 1, 1],
    emission_strength: 1,
  });
  const mesh = doc.addMesh('Square', createGrid({ x_subdivisions: 1, y_subdivisions: 1, size: 2 }));
  doc.addObject({
    type: 'MESH',
    name: 'Square',
    data: mesh,
    material_slots: [white],
    rotation_euler: [Math.PI / 2, 0.11, 0],
  });
  return doc;
}

const draw = (doc: SceneDoc, samples: number) =>
  renderSceneSoftware(doc, {
    ...{ width: 96, height: 54, samples, engine: 'RASTER', filmLight: 'standard', msaa: true },
    view: { position: [0, -5, 0], target: [0, 0, 0], up: [0, 0, 1], fovY: 0.6 },
  });

/** The shades of grey that lie on the outline. */
const levels = (data: Uint8ClampedArray): Set<number> => {
  const out = new Set<number>();
  for (let i = 0; i < data.length; i += 4) if (data[i] > 2 && data[i] < 250) out.add(data[i]);
  return out;
};

const off = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i += 4) sum += Math.abs(a[i] - b[i]);
  return sum / (a.length / 4);
};

describe('the samples of a film picture', () => {
  it('are 16 a pixel in high up to 1080p, 9 at 1440p, and 4 at 2160p in both', () => {
    const side = (w: number, h: number, quality: 'draft' | 'standard' | 'high') =>
      supersampling(w, h, { samples: { draft: 1, standard: 2, high: 4 }[quality], filmLight: quality });
    for (const [w, h, high, standard] of [
      [1280, 720, 4, 2],
      [1920, 1080, 4, 2],
      [1080, 1920, 4, 2],
      [2560, 1440, 3, 2],
      [3840, 2160, 2, 2],
      [2160, 3840, 2, 2],
      [4096, 4096, 1, 1],
    ]) {
      expect(side(w, h, 'high'), `${w} × ${h}`).toBe(high);
      expect(side(w, h, 'standard'), `${w} × ${h}`).toBe(standard);
      expect(side(w, h, 'draft')).toBe(1);
    }
  });

  it('leaves every other picture as it was', () => {
    for (const [w, h, samples, side] of [
      [1280, 720, 4, 4],
      [1920, 1080, 4, 2],
      [1920, 1080, 3, 2],
      [3840, 2160, 2, 1],
      [640, 360, 9, 4],
      [640, 360, 0, 1],
    ])
      expect(supersampling(w, h, { samples }), `${w} × ${h}, ${samples}`).toBe(side);
    expect(supersampling(640, 360, {})).toBe(2);
  });

  it('draws an outline the finer the more there are, with three a side too', () => {
    const doc = glowingSquare();
    const [one, two, three, four] = [1, 2, 3, 4].map((k) => draw(doc, k).data as Uint8ClampedArray);
    expect(levels(one).size).toBe(0);
    expect(levels(two).size).toBeLessThanOrEqual(3);
    expect(levels(three).size).toBeGreaterThan(levels(two).size);
    expect(levels(three).size).toBeLessThanOrEqual(8);
    expect(levels(four).size).toBeGreaterThan(levels(three).size);
    expect(off(three, four)).toBeLessThan(off(two, four));
    expect(off(two, four)).toBeLessThan(off(one, four));
  });

  it('counts their memory', () => {
    const bytes = (height: number, filmLight?: 'high') =>
      estimateRenderBufferBytes({ width: (height * 16) / 9, height, samples: 4, filmLight, ao: true });
    const n = 7680 * 4320;
    expect(bytes(1080, 'high')).toBeGreaterThan(n * 24);
    expect(bytes(1440, 'high')).toBeGreaterThan(n * 24);
    expect(bytes(2160, 'high')).toBeGreaterThan(n * 24);
    expect(bytes(1080)).toBeLessThan((n / 4) * 24 * 1.6);
  });
});
