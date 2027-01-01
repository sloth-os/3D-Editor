import { describe, expect, it } from 'vitest';
import {
  SceneDoc,
  SceneEvaluator,
  createEditorState,
  createExportRenderDocument,
  createOperatorRegistry,
  createPlane,
  createUVSphere,
  renderItems,
  renderSceneSoftware,
  shotPictureKey,
  type SoftwareRenderOptions,
  type Vec3,
} from '../src';
import { pieceOf } from '../src/sets/write';
import { boxOverGround, luma, projectToPixel, type TestLight } from './render-desk-helpers';
import { mean, topCamera, traceLinear } from './pathtrace-helpers';

/*
 * Things that are seen but throw no shadows (`visible_shadow` off, docs/film-look.md): in the pictures of the film,
 * in plain renders and in traced ones, for objects and their copies; and the clouds of the sets, which do so.
 */

/** A sun tilted 30° from vertical: the shadow of the cube lies from y = 0.08 to 1.65. */
const SUN: TestLight = {
  data: { type: 'SUN', energy: 3 },
  location: [0, 0, 6],
  rotation: [Math.PI / 6, 0, 0],
};
const LAMP: TestLight = {
  data: { type: 'POINT', energy: 800, shadow_soft_size: 0.05 },
  location: [0, 0, 4],
};
const [W, H] = [128, 96];
const FILM: Partial<SoftwareRenderOptions> = { filmLight: 'standard', msaa: true, resolve: 'tonemap' };

function editor(doc: SceneDoc) {
  const registry = createOperatorRegistry();
  const ctx = {
    doc,
    state: createEditorState(),
    origin: { type: 'test' },
    source: 'test' as const,
    report: () => {},
  };
  const run = (id: string, params: unknown = {}) => registry.run(ctx, id, params);
  return {
    run,
    ok: (id: string, params: unknown = {}): any => {
      const r = run(id, params);
      if (!r.ok) throw new Error(`${id}: ${r.error}`);
      return r.result;
    },
  };
}

/** Brightness of the ground in the cube's shadow and beside it, and of the cube's top. */
function look(doc: SceneDoc, o: Partial<SoftwareRenderOptions>, shaded: Vec3) {
  const img = renderSceneSoftware(doc, {
    width: W,
    height: H,
    samples: 2,
    shadows: 'scene',
    aovs: ['depth'],
    ...o,
  });
  const at = (p: Vec3) => {
    const [x, y] = projectToPixel(img.view!, p, W, H)!;
    return luma(img, x, y);
  };
  return { shaded: at(shaded), open: at([2, shaded[1], 0]), cube: at([0.1, 0.3, 2]) };
}

describe('things that throw no shadows', () => {
  it.each([
    ['a sun, in the film', SUN, FILM, [0, 1.1, 0]],
    ['a sun, in a plain render', SUN, {}, [0, 1.1, 0]],
    ['a lamp, in the film', LAMP, FILM, [0.3, 0.7, 0]],
    [
      'a spot, in a plain render',
      { ...LAMP, data: { ...LAMP.data, type: 'SPOT', spot_size: 1.8 } },
      {},
      [0.3, 0.7, 0],
    ],
  ] as [string, TestLight, Partial<SoftwareRenderOptions>, Vec3][])(
    'are seen, and the light goes through: %s',
    (_name, light, o, shaded) => {
      const { doc, ids } = boxOverGround([light]);
      const dark = look(doc, o, shaded);
      doc.updateObject(ids.Cube, { visible_shadow: false });
      const lit = look(doc, o, shaded);
      expect(dark.shaded).toBeLessThan(0.6 * lit.shaded);
      expect(lit.shaded).toBeGreaterThan(0.75 * lit.open);
      // the ground beside it stays what it was, and the cube is as bright as before
      expect(lit.open).toBeCloseTo(dark.open, 0);
      expect(Math.abs(lit.cube - dark.cube)).toBeLessThan(3);
      // what the cube is told not to throw, it can still catch: nothing else changes for it
      doc.updateObject(ids.Cube, { visible_shadow: true });
      expect(look(doc, o, shaded)).toEqual(dark);
    },
  );

  it('let the shadow rays of the path tracer pass, as many of them as stand in the way', () => {
    const doc = SceneDoc.create({ empty: true });
    doc.updateWorld({ environment: 'NONE', color: [0, 0, 0] });
    const matte = doc.addMaterial({ base_color: [0.8, 0.8, 0.8, 1], roughness: 1, ior: 1 });
    const plate = (name: string, size: number, location: Vec3) =>
      doc.addObject({
        type: 'MESH',
        name,
        data: doc.addMesh(name, createPlane({ size })),
        material_slots: [matte],
        location,
      });
    plate('Floor', 20, [0, 0, 0]);
    doc.addObject({
      type: 'LIGHT',
      name: 'Sun',
      data: doc.addLight({ type: 'SUN', energy: 2 }),
      rotation_euler: [0, Math.PI / 4, 0],
    });
    topCamera(doc, 0.1, 5);
    const lit = () =>
      mean(traceLinear(doc, { width: 4, height: 4, samples: 4, maxBounces: 0 }).img, 4, 0, 0, 4, 4)[0];
    const open = lit();
    expect(open).toBeGreaterThan(0.3);
    const near = plate('Near', 1, [1, 0, 1]);
    const far = plate('Far', 1, [2, 0, 2]);
    expect(lit()).toBe(0);
    doc.updateObject(near, { visible_shadow: false });
    expect(lit()).toBe(0);
    doc.updateObject(far, { visible_shadow: false });
    expect(lit()).toBeCloseTo(open, 6);
    // a glass plate that throws none is not asked how much it lets through either
    doc.updateMaterial(matte, { alpha: 0.5, blend_method: 'BLEND' });
    const veiled = lit();
    doc.removeObjects([near, far]);
    expect(veiled).toBeCloseTo(lit(), 6);
  });

  it('are copies when their source or what copies them says so', () => {
    const doc = SceneDoc.create({ empty: true });
    const { ok } = editor(doc);
    ok('mesh.primitive_plane_add', { size: 10, name: 'Ground' });
    ok('mesh.primitive_cube_add', { size: 0.2, name: 'Pebble' });
    ok('object.scatter_add', { surface: 'Ground', objects: ['Pebble'], count: 6, seed: 3 });
    const copies = () => {
      const ev = new SceneEvaluator(doc).evaluate(1, { forRender: true });
      return renderItems(ev, { forRender: true })
        .filter((i) => i.instance)
        .map((i) => i.no_shadow);
    };
    expect(copies()).toEqual(Array(6).fill(undefined));
    for (const name of ['Ground', 'Pebble']) {
      ok('data.set_property', { kind: 'objects', target: name, values: { visible_shadow: false } });
      expect(copies(), name).toEqual(Array(6).fill(true));
      ok('data.set_property', { kind: 'objects', target: name, values: { visible_shadow: true } });
      expect(copies(), name).toEqual(Array(6).fill(undefined));
    }
  });

  it('are told so with data.set_property, which knows the field before an object has it', () => {
    const { doc, ids } = boxOverGround([SUN]);
    const { run } = editor(doc);
    expect(doc.getObject(ids.Cube)).not.toHaveProperty('visible_shadow');
    const set = (values: object) => run('data.set_property', { kind: 'objects', target: 'Cube', values });
    expect(set({ visible_shadow: false }).ok).toBe(true);
    expect(doc.getObject(ids.Cube)!.visible_shadow).toBe(false);
    expect(set({ visible_shadow: 'no' })).toMatchObject({ ok: false, code: 'INVALID_PARAMS' });
    expect(set({ visible_shadows: false }).error).toContain("Unknown field 'visible_shadows'");
    // (only objects have it)
    expect(
      run('data.set_property', { kind: 'lights', target: 'Light0', values: { visible_shadow: false } }).error,
    ).toContain("Unknown field 'visible_shadow'");
  });

  it('give their shot another picture, also when only their copies do', () => {
    const doc = SceneDoc.create({ empty: true });
    const { ok } = editor(doc);
    ok('mesh.primitive_plane_add', { size: 10, name: 'Ground' });
    ok('mesh.primitive_cube_add', { size: 0.2, name: 'Pebble' });
    ok('object.scatter_add', { surface: 'Ground', objects: ['Pebble'], count: 6, seed: 3 });
    const eye = doc.addObject({ type: 'CAMERA', data: doc.addCamera({ name: 'Eye' }), location: [0, 0, 9] });
    const key = () =>
      shotPictureKey(createExportRenderDocument(doc), { id: 'a', camera: eye }, 1, { width: 32, height: 18 })
        .key;
    const first = key();
    for (const name of ['Ground', 'Pebble']) {
      ok('data.set_property', { kind: 'objects', target: name, values: { visible_shadow: false } });
      expect(key(), name).not.toBe(first);
      doc.clearFields('objects', doc.findObjectByName(name)!.id, ['visible_shadow']);
      expect(key(), name).toBe(first);
    }
  });
});

describe('the sky of a set', () => {
  it('throws no shadows on it, whoever lays it, and everything else does', () => {
    const doc = SceneDoc.create({ empty: true });
    const { ok } = editor(doc);
    const { root } = ok('set.create', { kind: 'MEADOW', size: 36, name: 'Meadow', params: { clouds: 1 } });
    const all = () => {
      const up: string[] = [];
      let rest = 0;
      for (const o of doc.listObjects()) {
        const key = String(o.custom_props.set_key ?? '');
        if (/^(stars|moon|aurora)/.test(key)) {
          up.push(key.replace(/_\d+$/, ''));
          expect(o.visible_shadow, key).toBe(false);
          // the clouds of the sky pass before them
          expect(o.behind_clouds, key).toBe(true);
        } else if (o.type === 'MESH') {
          rest++;
          expect(o, key).not.toHaveProperty('visible_shadow');
          expect(o, key).not.toHaveProperty('behind_clouds');
        }
      }
      return { up: [...new Set(up)].sort(), rest };
    };
    const day = all();
    expect(day.up).toEqual([]);
    expect(doc.getWorld().clouds).toMatchObject({ amount: 1 });
    expect(day.rest).toBeGreaterThan(5);
    ok('set.sky', { set: root, light: 'NIGHT', aurora: 0.5, clouds: 1 });
    expect(all().up).toEqual(['aurora', 'moon', 'stars']);
    expect(pieceOf(doc, root, 'moon')).toBeTruthy();
  });
});

describe('highlights without shadows', () => {
  it('are those with them where nothing stands in the light', () => {
    const doc = SceneDoc.create({ empty: true });
    doc.updateWorld({ environment: 'NONE', color: [0.001, 0.001, 0.001], strength: 1 });
    const ball = createUVSphere({ segments: 10, ring_count: 6, radius: 1 });
    doc.addObject({
      type: 'MESH',
      name: 'Ball',
      data: doc.addMesh('Ball', { ...ball, faceSmooth: ball.faces.map(() => true) }),
      material_slots: [doc.addMaterial({ base_color: [0.02, 0.02, 0.02, 1], roughness: 0.3 })],
    });
    doc.addObject({
      type: 'LIGHT',
      name: 'Lamp',
      data: doc.addLight({ type: 'POINT', energy: 6000, shadow_soft_size: 0.3 }),
      location: [2, -6, 5],
    });
    const picture = () =>
      Uint8ClampedArray.from(
        renderSceneSoftware(doc, {
          ...FILM,
          width: 64,
          height: 64,
          view: { position: [0, -5, 0], target: [0, 0, 0], fovY: 0.45 },
          engine: 'RASTER',
          samples: 2,
          shadows: 'scene',
        }).data,
      );
    const lit = picture();
    doc.updateRender({ use_shadows: false });
    const bare = picture();
    // (the light a ball gives back belongs to the shadow maps: a trace of it on the dark side)
    let most = 0;
    for (let i = 0; i < lit.length; i += 4)
      if (lit[i + 1] > 40) most = Math.max(most, Math.abs(lit[i + 1] - bare[i + 1]));
    expect(lit.filter((_, i) => i % 4 === 1 && lit[i] > 40).length).toBeGreaterThan(100);
    expect(most).toBeLessThan(8);
  });
});
