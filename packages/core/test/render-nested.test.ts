import { describe, expect, it } from 'vitest';
import {
  SceneDoc,
  createEditorState,
  createOperatorRegistry,
  createUVSphere,
  renderSceneSoftware,
} from '../src';

/*
 * Pictures that are drawn while another one is being drawn: the shadows of a lamp of the film are drawn when the
 * first surface asks for them, also when that surface is one the water mirrors (render/raster.ts drawMesh).
 */

/** A lamp among balls over a calm sea, seen from the side. */
function lampByTheSea(): SceneDoc {
  const doc = SceneDoc.create({ empty: true });
  const ctx = {
    doc,
    state: createEditorState(),
    origin: null,
    source: 'api' as const,
    report: () => undefined,
  };
  const sea = createOperatorRegistry().run(ctx, 'fx.ocean_add', { height: 0.1 });
  expect(sea.error ?? '').toBe('');
  const red = doc.addMaterial({ name: 'Red', base_color: [0.8, 0.1, 0.05, 1], roughness: 0.6 });
  // (dense enough that a ball is still being drawn when its first lit triangle asks for the lamp's shadows)
  const mesh = doc.addMesh('Ball', createUVSphere({ segments: 48, ring_count: 24, radius: 0.8 }));
  for (const [i, x] of [-2.4, -0.8, 0.8, 2.4].entries())
    doc.addObject({
      type: 'MESH',
      name: `Ball ${i}`,
      data: mesh,
      location: [x, i % 2, 1.4],
      material_slots: [red],
    });
  const lamp = doc.addLight({ name: 'Lamp', type: 'POINT', energy: 400, shadow_soft_size: 0.1 });
  doc.addObject({ type: 'LIGHT', name: 'Lamp', data: lamp, location: [0, -2.5, 3] });
  doc.updateWorld({ environment: 'NONE', color: [0.02, 0.03, 0.05], strength: 1 });
  return doc;
}

const picture = (doc: SceneDoc) =>
  renderSceneSoftware(doc, {
    width: 160,
    height: 90,
    frame: 1,
    view: { position: [0, -9, 1.6], target: [0, 0, 1], fovY: 0.7, up: [0, 0, 1] },
    engine: 'RASTER',
    samples: 1,
    shadows: 'scene',
    msaa: true,
    materialMaps: true,
    filmLight: 'draft',
  }).data;

describe('a picture drawn in the middle of another', () => {
  it('leaves that other one as it was, however much was drawn before', () => {
    const doc = lampByTheSea();
    const first = picture(doc);
    // the balls and what the water shows of them
    let red = 0;
    for (let i = 0; i < first.length; i += 4) if (first[i] > first[i + 2] + 40) red++;
    expect(red).toBeGreaterThan(400);
    for (let again = 0; again < 2; again++) {
      const next = picture(doc);
      let differ = 0;
      for (let i = 0; i < first.length; i++) if (first[i] !== next[i]) differ++;
      expect(differ).toBe(0);
    }
  });
});
