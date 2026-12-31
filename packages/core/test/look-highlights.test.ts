import { describe, expect, it } from 'vitest';
import { SceneDoc, SceneEvaluator, createCylinder, createUVSphere, renderSceneSoftware } from '../src';
import type { MeshData } from '../src/mesh/types';
import { highlightSpread, rimShare } from '../src/render/film-shade';

/*
 * Highlights on small round things in the pictures of the film (render/film-shade.ts): a rail, a rivet, a ball far
 * away shine steadily, without glittering along their edges or from frame to frame.
 */

type Vec = [number, number, number];
const [W, H] = [120, 68];

/** A dark thing with a smooth surface under a sky as good as black, and a lamp. */
function scene(
  mesh: MeshData,
  roughness: number,
  light: { at: Vec; energy: number; size: number },
  turn: Vec,
) {
  const doc = SceneDoc.create({ empty: true });
  doc.updateWorld({ environment: 'NONE', color: [0.0005, 0.0005, 0.0005], strength: 1 });
  const id = doc.addObject({
    type: 'MESH',
    name: 'Thing',
    data: doc.addMesh('Thing', { ...mesh, faceSmooth: mesh.faces.map(() => true) }),
    rotation_euler: turn,
    material_slots: [doc.addMaterial({ base_color: [0.03, 0.03, 0.03, 1], roughness })],
  });
  doc.addObject({
    type: 'LIGHT',
    name: 'Lamp',
    data: doc.addLight({ type: 'POINT', energy: light.energy, shadow_soft_size: light.size }),
    location: light.at,
  });
  return { doc, id };
}

/** Brightness of the pixels of a picture of the film, seen from 4 m away: a pixel is 1.6 cm there. */
function picture(doc: SceneDoc): Float64Array {
  const { data } = renderSceneSoftware(doc, {
    width: W,
    height: H,
    view: { position: [0, -4, 0], target: [0, 0, 0], fovY: 0.27 },
    evaluator: new SceneEvaluator(doc),
    engine: 'RASTER',
    samples: 2,
    msaa: true,
    shadows: 'scene',
    resolve: 'tonemap',
    filmLight: 'standard',
  });
  return Float64Array.from({ length: W * H }, (_, i) => data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]);
}

describe('highlights of small round things', () => {
  it('get wider by what the normal turns within a pixel, and count no more than the round thing shows', () => {
    expect(highlightSpread(0)).toBe(0);
    // a head as large as the picture keeps its highlights, a wire of two pixels has broad ones
    expect(highlightSpread(2 * 0.01 ** 2)).toBeLessThan(2e-4);
    expect(highlightSpread(0.5 ** 2)).toBeGreaterThan(0.1);
    expect(highlightSpread(100)).toBeLessThan(0.2);
    // flat things, and round ones where they face the viewer, keep all of it
    for (const v of [0.02, 0.3, 1]) expect(rimShare(v, v)).toBe(1);
    expect(rimShare(0.9, 0.95)).toBe(1);
    expect(rimShare(-0.1, 0.2)).toBe(0);
    let last = 0;
    for (let v = 0; v < 0.5; v += 0.001) {
      const now = rimShare(v, 0.45);
      expect(now).toBeGreaterThanOrEqual(last);
      expect(now - last).toBeLessThan(0.01);
      last = now;
    }
  });

  it('do not run along a thin rail as a row of dots', () => {
    const deg = Math.PI / 180;
    // behind the rail and to the side: the light grazes its edge
    const light = {
      at: [1.45 * Math.sin(55 * deg), 1.45 * Math.cos(55 * deg), 0.2] as Vec,
      energy: 25,
      size: 0.1,
    };
    for (const turn of [0, 10, 50]) {
      const rail = createCylinder({ vertices: 6, radius: 0.026, depth: 3 });
      const p = picture(scene(rail, 0.34, light, [0, 0.13, turn * deg]).doc);
      const rows = Array.from({ length: H - 16 }, (_, y) =>
        Math.max(...p.subarray((y + 8) * W, (y + 9) * W)),
      );
      const mean = rows.reduce((a, b) => a + b) / rows.length;
      expect(mean).toBeGreaterThan(50);
      expect(Math.max(...rows) / mean, `turned by ${turn}°`).toBeLessThan(2.4);
    }
  });

  it('do not flicker on a small ball that moves', () => {
    const light = { at: [-1.5, -2.5, 1.5] as Vec, energy: 200, size: 0.03 };
    for (const [segments, radius, roughness] of [
      [24, 0.045, 0.1],
      [32, 0.04, 0.05],
    ]) {
      const ball = createUVSphere({ segments, ring_count: segments / 2, radius });
      const { doc, id } = scene(ball, roughness, light, [0, 0, 0]);
      const all = (at: Vec) => {
        doc.updateObject(id, { location: at });
        return picture(doc).reduce((a, b) => a + b, 0);
      };
      const dark = all([9, 9, 9]);
      const own = Array.from({ length: 16 }, (_, i) => all([0.0021 * i, 0, 0.0013 * i]) - dark);
      expect(Math.max(...own) / Math.min(...own), `${radius} m`).toBeLessThan(1.15);
    }
  });
});

describe('a lamp that only fills a place', () => {
  it('lies in no highlight with specular_factor 0; without the field nothing changes', () => {
    const shown = (specular_factor?: number) => {
      const { doc } = scene(
        createUVSphere({ radius: 0.4 }),
        0.1,
        { at: [0, -3, 2], energy: 300, size: 0.5 },
        [0, 0, 0],
      );
      const lamp = doc.listObjects().find((o) => o.type === 'LIGHT')!;
      if (specular_factor !== undefined) doc.updateLight(lamp.data!, { specular_factor });
      return picture(doc);
    };
    const usual = shown();
    expect(shown(1)).toEqual(usual);
    const without = shown(0);
    expect(Math.max(...usual)).toBeGreaterThan(500);
    expect(Math.max(...without)).toBeLessThan(Math.max(...usual) / 2);
    // it still lights the thing
    expect(Math.max(...without)).toBeGreaterThan(30);
  });
});
