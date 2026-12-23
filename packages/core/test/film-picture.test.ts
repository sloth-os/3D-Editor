import { afterEach, describe, expect, it } from 'vitest';
import {
  SceneDoc,
  createCube,
  createExportRenderDocument,
  defaultSceneInfo,
  estimateRenderBufferBytes,
  evaluateScene,
  releaseRenderBuffers,
  renderSceneSoftware,
  renderShotPicture,
  setShots,
  type RenderedImage,
  type SoftwareRenderOptions,
} from '../src';
import { pooledBufferBytes } from '../src/render/buffers';
import { filmRowsToRGBA8 } from '../src/render/pathtrace/display';
import { deskScene, mixedScene, lookCamera } from './render-desk-helpers';

/*
 * The film renderer's way into the rasterizer: a picture in scene-linear light, and the picture of one
 * shot as the film shows it (look/picture.ts).
 */

afterEach(() => releaseRenderBuffers());

const SIZE = { width: 64, height: 36 };

describe('renders in scene-linear light', () => {
  it('are what the display pixels are made from, whatever the view transform', () => {
    for (const [doc, vt] of [
      [deskScene({ segments: 8, people: 1 }).doc, 'AGX'],
      [mixedScene().doc, 'FILMIC'],
    ] as [SceneDoc, 'AGX' | 'FILMIC'][]) {
      doc.updateRender({ view_transform: vt, exposure: 0.5 });
      const o: SoftwareRenderOptions = { ...SIZE, samples: 2, msaa: true, shadows: true, ao: true };
      const shown = renderSceneSoftware(doc, o);
      const linear = renderSceneSoftware(doc, { ...o, linear: true });
      expect(linear.data).toHaveLength(0);
      expect(linear.film).toHaveLength(SIZE.width * SIZE.height * 4);
      const out = new Uint8ClampedArray(shown.data.length);
      filmRowsToRGBA8(linear.film!, SIZE.width, 0, SIZE.height, out, Math.SQRT2, vt);
      expect(out).toEqual(shown.data);
      // Standard has no film of its own in display renders: here it gives the same light
      const light = Float32Array.from(linear.film!);
      doc.updateRender({ view_transform: 'STANDARD' });
      expect(renderSceneSoftware(doc, { ...o, linear: true }).film).toEqual(light);
    }
  });

  it('ignore backgrounds and lines, and count their buffer in the estimate', () => {
    const { doc } = deskScene({ segments: 8, people: 1 });
    const o: SoftwareRenderOptions = {
      ...SIZE,
      samples: 1,
      linear: true,
      background: [1, 0, 0, 1],
      lines: [{ a: [0, 0, 0], b: [1, 1, 2], width_px: 2, color: [1, 1, 1] }],
    };
    const plain = Float32Array.from(renderSceneSoftware(doc, { ...SIZE, samples: 1, linear: true }).film!);
    expect(renderSceneSoftware(doc, o).film).toEqual(plain);
    for (let i = 3; i < plain.length; i += 4) expect(plain[i]).toBe(1);
    releaseRenderBuffers();
    const img: RenderedImage = renderSceneSoftware(doc, { ...SIZE, samples: 2, linear: true });
    expect(img.film!.byteLength).toBe(SIZE.width * SIZE.height * 16);
    expect(estimateRenderBufferBytes({ ...SIZE, samples: 2, linear: true }, doc)).toBe(pooledBufferBytes());
    // the film is the renderer's: display renders between two linear ones leave no trace in it
    const first = Float32Array.from(img.film!);
    renderSceneSoftware(doc, { ...SIZE, samples: 2 });
    expect(renderSceneSoftware(doc, { ...SIZE, samples: 2, linear: true }).film).toEqual(first);
  });
});

describe('the picture of a shot', () => {
  /** Two shots of one place: each has its set, a box in the middle of the picture. */
  function twoSets() {
    const doc = SceneDoc.create({ empty: true });
    const boxes = ['Red', 'Blue'].map((name, i) => {
      const set = doc.addCollection({ name });
      const m = doc.addMaterial({ name, base_color: i ? [0, 0, 1, 1] : [1, 0, 0, 1] });
      const data = doc.addMesh(name, createCube({ size: 1.5 }));
      doc.addObject({ type: 'MESH', name, data, collection: set, material_slots: [m] });
      return set;
    });
    const cam = lookCamera(doc, [0, -5, 0], [0, 0, 0]);
    const S = ['AAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBB'];
    setShots(
      doc,
      S.map((id, i) => ({ id, name: id, camera: cam, frame_start: 1 + i * 10, frame_end: 10 + i * 10 })),
    );
    doc.updateFilm({ sets: boxes });
    S.forEach((id, i) => doc.updateShotFilm(id, { sets: [boxes[i]] }));
    return { doc, S, cam };
  }
  const middle = (img: RenderedImage) => {
    const o = (Math.floor(img.height / 2) * img.width + Math.floor(img.width / 2)) * 4;
    return [...img.data.slice(o, o + 4)];
  };

  it('shows only the sets it plays in, through its own camera', () => {
    const { doc, S, cam } = twoSets();
    const entry = createExportRenderDocument(doc);
    const [red, blue] = S.map((id) => middle(renderShotPicture(entry, { id, camera: cam }, 1, SIZE)));
    expect(red[0]).toBeGreaterThan(red[2] + 60);
    expect(blue[2]).toBeGreaterThan(blue[0] + 60);
    expect([red[3], blue[3]]).toEqual([255, 255]);
    // the same picture however it is reached, at every quality
    for (const quality of ['draft', 'standard', 'high'] as const) {
      const at = () => renderShotPicture(entry, { id: S[0], camera: cam }, 1, { ...SIZE, quality });
      const once = Uint8ClampedArray.from(at().data);
      renderShotPicture(entry, { id: S[1], camera: cam }, 7.5, SIZE);
      expect(at().data).toEqual(once);
    }
  });

  it('sees the set of its script scene, and in a scene without one none that another scene has', () => {
    const { doc, S } = twoSets();
    const { sets } = doc.getFilm();
    const seen = (id: string) =>
      evaluateScene(doc, 1, { shot: id })
        .objects.filter((o) => o.type === 'MESH' && o.renderVisible)
        .map((o) => o.name)
        .sort();
    S.forEach((id, i) => doc.updateShotFilm(id, { sets: null, scene: String(i + 1) }));
    expect(S.map(seen)).toEqual([
      ['Blue', 'Red'],
      ['Blue', 'Red'],
    ]);
    doc.updateFilm({ scenes: { '1': { ...defaultSceneInfo(), set: sets[0] } } });
    expect(S.map(seen)).toEqual([['Red'], ['Blue']]);
    doc.updateFilm({
      scenes: { '1': { ...defaultSceneInfo(), set: sets[0] }, '7': { ...defaultSceneInfo(), set: sets[1] } },
    });
    expect(S.map(seen)).toEqual([['Red'], []]);
    // a shot that belongs to no scene sees everything, as without a film
    doc.updateShotFilm(S[1], { scene: '' });
    expect(seen(S[1])).toEqual(['Blue', 'Red']);
  });
});
