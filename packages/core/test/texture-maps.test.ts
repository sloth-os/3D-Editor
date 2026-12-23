import { describe, expect, it } from 'vitest';
import { SceneDoc, encodePNG, renderSceneSoftware, type TextureSlot } from '../src';
import { defaultMaterial } from '../src/doc/defaults';
import {
  TextureCache,
  decodedTextureBytes,
  estimateTextureBytes,
  releaseTextures,
  usesMaterialMaps,
} from '../src/render';
import { estimateShotPictureBytes } from '../src/look';
import {
  MapSampler,
  boxShares,
  mipTexture,
  slotMapping,
  spreadRoughness,
  surfaceMaps,
} from '../src/render/textures';
import { createMesh, type MeshData } from '../src/mesh';

/*
 * Images on surfaces: mip levels, the filter, the material maps of the rasterizer against the path
 * tracer's, BOX projection, the decoded pictures kept from render to render.
 */

type Px = (x: number, y: number) => readonly number[];
/** A picture from a function of the pixel (values 0 … 255, alpha 255 by default). */
function picture(w: number, h: number, f: Px) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = f(x, y);
      data.set([c[0]!, c[1]!, c[2]!, c[3] ?? 255], (y * w + x) * 4);
    }
  return { width: w, height: h, data };
}
const checker = (n: number, cell: number) =>
  picture(n, n, (x, y) => ((((x / cell) | 0) + ((y / cell) | 0)) & 1 ? [255, 255, 255] : [0, 0, 0]));

function addImage(doc: SceneDoc, img: ReturnType<typeof picture>, name = 'img'): string {
  const data = encodePNG(img);
  return doc.addImage({ name, mime: 'image/png', width: img.width, height: img.height, data });
}

/** A square of side 2 facing the camera of `shoot`, with UVs 0 … 1 (or none). */
function square(uv: boolean): MeshData {
  return createMesh({
    positions: [-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1],
    faces: [[0, 1, 2, 3]],
    uvs: uv ? [[0, 0, 1, 0, 1, 1, 0, 1]] : null,
  });
}

interface Scene {
  doc: SceneDoc;
  object: string;
}

function scene(material: Record<string, unknown>, opts: { uv?: boolean; mesh?: MeshData } = {}): Scene {
  const doc = SceneDoc.create({ empty: true });
  const mesh = doc.addMesh('m', opts.mesh ?? square(opts.uv ?? true));
  const mat = doc.addMaterial({
    ...defaultMaterial('', 'M'),
    base_color: [1, 1, 1, 1],
    roughness: 1,
    ...material,
  } as never);
  const object = doc.addObject({ name: 'o', type: 'MESH', data: mesh, material_slots: [mat] });
  doc.updateWorld({ environment: 'NONE', color: [1, 1, 1], strength: 1 } as never);
  doc.updateRender({ view_transform: 'STANDARD' } as never);
  return { doc, object };
}

const slot = (image: string, more: Partial<TextureSlot> = {}): TextureSlot => ({
  image,
  scale: [1, 1],
  offset: [0, 0],
  ...more,
});

const shoot = (doc: SceneDoc, more: Record<string, unknown> = {}) =>
  renderSceneSoftware(doc, {
    width: 64,
    height: 64,
    frame: 1,
    engine: 'RASTER',
    view: { position: [0, -10, 0], target: [0, 0, 0], fovY: 2 * Math.atan(0.1) },
    samples: 1,
    msaa: true,
    ...more,
  } as never);
const at = (img: { width: number; data: Uint8ClampedArray }, x: number, y: number) => [
  ...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3),
];

describe('mip levels', () => {
  it('average colours in linear light, plain values as they are', () => {
    const img = checker(8, 1);
    const colour = mipTexture(img, 'colour');
    expect(colour.levels.map((l) => l.width)).toEqual([8, 4, 2, 1]);
    expect(colour.levels[0]!.data).toBe(img.data);
    // half the light is sRGB 188, not 128
    expect(colour.levels[1]!.data[0]).toBe(188);
    expect(colour.levels[3]!.data[0]).toBe(188);
    expect(mipTexture(img, 'data').levels[3]!.data[0]).toBeCloseTo(128, -1);
  });

  it('go down to one pixel from any size and keep the mean', () => {
    for (const [w, h] of [
      [7, 3],
      [1, 9],
      [13, 13],
    ] as const) {
      const img = picture(w, h, (x, y) => [(x * 37 + y * 11) % 256, 0, 0]);
      const m = mipTexture(img, 'data');
      const last = m.levels.at(-1)!;
      expect([last.width, last.height]).toEqual([1, 1]);
      let sum = 0;
      for (let i = 0; i < w * h; i++) sum += img.data[i * 4]!;
      expect(Math.abs(last.data[0]! - sum / (w * h))).toBeLessThan(3);
    }
  });

  it('weigh colours by their alpha and keep the area of cut-outs', () => {
    // green leaves of 3 × 3 in transparent red, 1/7 of the area
    const img = picture(64, 64, (x, y) => (x % 8 < 3 && y % 8 < 3 ? [0, 200, 0, 255] : [255, 0, 0, 0]));
    const m = mipTexture(img, 'cutout');
    for (const l of m.levels.slice(1, 4))
      for (let i = 0; i < l.data.length; i += 4) if (l.data[i + 3]) expect(l.data[i]).toBe(0);
    const share = (l: { data: Uint8ClampedArray }) => {
      let n = 0;
      for (let i = 3; i < l.data.length; i += 4) if (l.data[i]! >= 128) n++;
      return n / (l.data.length / 4);
    };
    const plain = mipTexture(img, 'blend');
    expect(share(plain.levels[3]!)).toBe(0);
    expect(share(m.levels[3]!)).toBeGreaterThan(0.1);
  });

  it('turn averaged bumps of a normal map into roughness', () => {
    // slopes to the left and right by turns: flat on average
    const img = picture(8, 8, (x) => (x & 1 ? [218, 128, 218] : [38, 128, 218]));
    const l = mipTexture(img, 'normal').levels[1]!;
    expect(Math.abs(l.data[0]! - 128)).toBeLessThanOrEqual(1);
    expect(l.data[2]).toBeGreaterThan(253);
    const spread = l.data[3]! / 255;
    expect(spread).toBeGreaterThan(0.4);
    expect(spreadRoughness(0.2, spread)).toBeGreaterThan(0.6);
    expect(spreadRoughness(0.2, 0)).toBe(0.2);
    const flat = picture(8, 8, () => [128, 128, 255]);
    expect(mipTexture(flat, 'normal').levels[1]!.data[3]).toBe(0);
  });
});

describe('the filter', () => {
  it('reads a map as wide as the pixel is: a far checker is an even grey, a near one is sharp', () => {
    const { doc } = scene({});
    const id = addImage(doc, checker(64, 8));
    const m = { ...defaultMaterial('', 'M'), textures: { base_color: slot(id) } };
    const maps = surfaceMaps(m, new TextureCache(doc), { hasUV: true, boxScale: () => [1, 1, 1] }, 0)!;
    const s = new MapSampler({ world: 0, uv: 3, object: 5, normal: 8 });
    // one triangle in the plane, u and v along x and y, w = 1
    const V = new Float64Array(33);
    V.set([0, 0, 0, 0, 0], 0);
    V.set([1, 0, 0, 1, 0], 11);
    V.set([0, 1, 0, 0, 1], 22);
    const read = (u: number, v: number, dx: number, dy: number) => {
      s.triangle(maps, V, 0, 11, 22, 1, 1, 1, -dx, dx, 0, -dy, 0, dy);
      s.at(1 - u - v, u, v, 1);
      s.read(maps.base!);
      return s.r;
    };
    expect(read(0.06, 0.06, 1 / 640, 1 / 640)).toBeCloseTo(read(0.31, 0.06, 1 / 640, 1 / 640), 5);
    expect(Math.abs(read(0.06, 0.06, 1 / 640, 1 / 640) - read(0.19, 0.06, 1 / 640, 1 / 640))).toBe(1);
    expect(read(0.1, 0.3, 2, 2)).toBeCloseTo(0.5, 1);
    // a pixel eight fields long and a sliver high keeps the rows apart (no mush), and averages along
    const long = read(0.3, 0.3, 1, 1 / 640);
    expect(long).toBeGreaterThan(0.35);
    expect(long).toBeLessThan(0.65);
    const stripes = picture(64, 64, (_x, y) => (((y / 8) | 0) & 1 ? [255, 255, 255] : [0, 0, 0]));
    const id2 = addImage(doc, stripes);
    const maps2 = surfaceMaps(
      { ...m, textures: { base_color: slot(id2) } },
      new TextureCache(doc),
      { hasUV: true, boxScale: () => [1, 1, 1] },
      0,
    )!;
    const row = (v: number) => {
      s.triangle(maps2, V, 0, 11, 22, 1, 1, 1, -0.1, 0.1, 0, -1 / 640, 0, 1 / 640);
      s.at(1 - 0.3 - v, 0.3, v, 1);
      s.read(maps2.base!);
      return s.r;
    };
    expect(Math.abs(row(0.06) - row(0.19))).toBeGreaterThan(0.95);
  });

  it('turns pictures counter-clockwise and scales them along their own sides', () => {
    const m = slotMapping(
      slot('x', { rotation: Math.PI / 2, scale: [2, 3], offset: [0.1, 0.2] }),
      'base_color',
    );
    // the point one up on the surface is one to the right in a picture turned by a quarter
    expect(m.a * 0 + m.b * 1 + m.ox).toBeCloseTo(2.1);
    expect(m.c * 0 + m.d * 1 + m.oy).toBeCloseTo(0.2);
  });
});

describe('box projection', () => {
  it('takes the side a surface faces, and shares between sides by softness', () => {
    const w = new Float64Array(3);
    boxShares(0, 0, -1, 0.25, w);
    expect([...w]).toEqual([0, 0, 1]);
    boxShares(1, 1, 0, 0, w);
    expect([...w]).toEqual([0.5, 0.5, 0]);
    boxShares(1, 0.6, 0, 0.25, w);
    expect([...w]).toEqual([1, 0, 0]);
    boxShares(1, 0.6, 0, 1, w);
    expect(w[1]! / w[0]!).toBeCloseTo(0.6);
    boxShares(0, 0, 0, 0.25, w);
    expect(w[0]! + w[1]! + w[2]!).toBe(1);
  });

  it('lays a picture in metres on things without a UV map, upright and unmirrored, and by the object’s scale', () => {
    // red left, blue right in the lower half; white above
    const img = picture(32, 32, (x, y) => (y < 16 ? [255, 255, 255] : x < 16 ? [255, 0, 0] : [0, 0, 255]));
    const { doc, object } = scene({}, { uv: false });
    const id = addImage(doc, img);
    const mat = doc.listMaterials()[0]!;
    // the square spans −1 … 1: one repeat of 2 m, shifted to begin at its corner
    const box = slot(id, { projection: 'BOX', scale: [0.5, 0.5], offset: [0.5, 0.5] });
    doc.updateMaterial(mat.id, { textures: { base_color: box } });
    const img1 = shoot(doc);
    expect(at(img1, 16, 48)[0]).toBeGreaterThan(200);
    expect(at(img1, 16, 48)[2]).toBeLessThan(80);
    expect(at(img1, 48, 48)[2]).toBeGreaterThan(200);
    expect(at(img1, 48, 48)[0]).toBeLessThan(80);
    expect(at(img1, 48, 16)[0]).toBeGreaterThan(200);
    // stretched to half: the picture keeps its size, so its lower half reaches as far down as before
    doc.updateObject(object, { scale: [0.5, 1, 1] });
    const img2 = shoot(doc);
    expect(at(img2, 20, 48)[0]).toBeGreaterThan(200);
    expect(at(img2, 44, 48)[2]).toBeGreaterThan(200);
  });

  it('sticks to a surface that a modifier bends away', () => {
    const img = checker(32, 16);
    const { doc, object } = scene({}, { uv: false });
    const id = addImage(doc, img);
    const mat = doc.listMaterials()[0]!;
    doc.updateMaterial(mat.id, {
      textures: { base_color: slot(id, { projection: 'BOX', scale: [0.5, 0.5], offset: [0.5, 0.5] }) },
    });
    const before = shoot(doc);
    expect(at(before, 16, 16)).not.toEqual(at(before, 48, 16));
    // moved a whole field to the right by a modifier: the picture goes with it
    doc.updateObject(object, {
      modifiers: [
        {
          id: 'd',
          name: 'Displace',
          type: 'DISPLACE',
          show_viewport: true,
          show_render: true,
          params: { strength: 1, mid_level: 0, direction: 'X', texture_type: 'NONE' },
        },
      ],
    } as never);
    const after = shoot(doc);
    expect(at(after, 48, 16)).toEqual(at(before, 16, 16));
    expect(at(after, 60, 48)).toEqual(at(before, 28, 48));
  });
});

describe('the maps of the rasterizer', () => {
  const half = (l: readonly number[], r: readonly number[]) => picture(32, 32, (x) => (x < 16 ? l : r));
  /** Raster and path tracer of one material, as mean colours of the left and the right half. */
  function both(material: Record<string, unknown>, img: ReturnType<typeof picture>, ch: string, more = {}) {
    // (ior 1: no gloss, which the two shade differently)
    const { doc } = scene({ ior: 1, ...material });
    const id = addImage(doc, img);
    doc.updateMaterial(doc.listMaterials()[0]!.id, { textures: { [ch]: slot(id, more) } });
    doc.updateWorld({ color: [0.4, 0.4, 0.4] } as never);
    const sides = (im: { width: number; data: Uint8ClampedArray }) =>
      [20, 44].map((x0) => {
        let s = 0;
        for (let y = 20; y < 44; y++) for (let x = x0 - 8; x < x0 + 8; x++) s += at(im, x, y)[1]!;
        return s / (24 * 16);
      });
    return {
      raster: sides(shoot(doc, { materialMaps: true })),
      plain: sides(shoot(doc, { materialMaps: false })),
      traced: sides(shoot(doc, { engine: 'PATHTRACER', samples: 32, denoise: false })),
    };
  }
  const near = (a: number[], b: number[], tol: number) =>
    a.forEach((v, i) => expect(Math.abs(v - b[i]!)).toBeLessThan(tol));

  it('read base colour, emission and alpha like the path tracer', () => {
    const base = both({}, half([200, 200, 200], [60, 60, 60]), 'base_color');
    near(base.raster, base.traced, 12);
    expect(base.raster[0]! - base.raster[1]!).toBeGreaterThan(60);
    const weak = both({}, half([255, 255, 255], [0, 0, 0]), 'base_color', { strength: 0.5 });
    near(weak.raster, weak.traced, 12);
    const emission = both(
      { base_color: [0, 0, 0, 1], emission_color: [1, 1, 1], emission_strength: 0.5 },
      half([255, 255, 255], [0, 0, 0]),
      'emission',
    );
    near(emission.raster.slice(0, 1), emission.traced.slice(0, 1), 8);
    expect(emission.raster[0]! - emission.raster[1]!).toBeGreaterThan(100);
    const alpha = both(
      { base_color: [0, 0, 0, 1], blend_method: 'BLEND' },
      half([255, 255, 255], [128, 128, 128]),
      'alpha',
    );
    near(alpha.raster, alpha.traced, 10);
    expect(alpha.raster[1]! - alpha.raster[0]!).toBeGreaterThan(40);
    // only base colours were ever drawn without the option
    expect(emission.plain[0]).toBeCloseTo(emission.plain[1]!, 1);
  });

  it('read metallic from blue and roughness from green', () => {
    const doc = scene({ metallic: 1, base_color: [1, 0.2, 0.1, 1] }).doc;
    const id = addImage(doc, half([0, 0, 255], [0, 0, 0]));
    const mat = doc.listMaterials()[0]!.id;
    doc.updateMaterial(mat, { textures: { metallic: slot(id) } });
    doc.addObject({ name: 'sun', type: 'LIGHT', data: doc.addLight({ name: 's', type: 'SUN' } as never) });
    const img = shoot(doc, { materialMaps: true });
    expect(at(img, 16, 32)).not.toEqual(at(img, 48, 32));
    const plain = shoot(doc, { materialMaps: false });
    expect(at(plain, 16, 32)).toEqual(at(plain, 48, 32));
  });

  it('bend the light with normal maps like the path tracer, also turned', () => {
    // the left half leans to +u, the right half to −u; a sun from the right
    const n = (a: number) => [127.5 + 127.5 * Math.sin(a), 128, 127.5 + 127.5 * Math.cos(a)];
    const img = half(n(0.7), n(-0.7));
    const run = (rotation: number, engine: string) => {
      const { doc } = scene({});
      const id = addImage(doc, img);
      doc.updateMaterial(doc.listMaterials()[0]!.id, {
        textures: { normal: slot(id, rotation ? { rotation, offset: [1, 1] } : {}) },
      });
      doc.updateWorld({ color: [0, 0, 0], strength: 0 } as never);
      const light = doc.addLight({ name: 's', type: 'SUN', energy: 2 } as never);
      // shining along (−1, 1, 0)/√2: from the camera's right
      doc.addObject({
        name: 'sun',
        type: 'LIGHT',
        data: light,
        rotation_euler: [Math.PI / 2, 0, Math.PI / 4],
      } as never);
      const im = shoot(doc, {
        engine,
        materialMaps: true,
        samples: engine === 'RASTER' ? 1 : 32,
        denoise: false,
      });
      return [at(im, 16, 16)[0]!, at(im, 48, 16)[0]!, at(im, 16, 48)[0]!, at(im, 48, 48)[0]!];
    };
    for (const r of [0, Math.PI]) {
      const raster = run(r, 'RASTER');
      const traced = run(r, 'PATHTRACER');
      expect(Math.abs(raster[0]! - raster[1]!)).toBeGreaterThan(60);
      near(raster, traced, 16);
    }
    // turned by half, the picture is upside down and so are its directions: the halves stay as they were
    const a = run(0, 'RASTER');
    const b = run(Math.PI, 'RASTER');
    near(a, b, 3);
  });

  it('cut alpha maps out of the picture and out of the shadow', () => {
    const { doc, object } = scene({ blend_method: 'CLIP' });
    const id = addImage(doc, half([255, 255, 255], [0, 0, 0]));
    doc.updateMaterial(doc.listMaterials()[0]!.id, { textures: { alpha: slot(id) } });
    const wall = doc.addObject({
      name: 'wall',
      type: 'MESH',
      data: doc.addMesh('w', square(false)),
      location: [0, 3, 0],
      scale: [5, 1, 5],
    } as never);
    void wall;
    doc.updateWorld({ color: [0.05, 0.05, 0.05] } as never);
    const light = doc.addLight({ name: 's', type: 'SUN', energy: 3 } as never);
    doc.addObject({
      name: 'sun',
      type: 'LIGHT',
      data: light,
      rotation_euler: [Math.PI / 2, 0, 0],
    } as never);
    // seen from the side, only the shadow on the wall shows
    doc.updateObject(object, { location: [0, 0, 0] });
    const img = shoot(doc, { materialMaps: true, shadows: true });
    // the right half is gone: the lit wall shows there
    expect(at(img, 48, 32)[0]).toBeGreaterThan(150);
    const side = renderSceneSoftware(doc, {
      width: 64,
      height: 64,
      frame: 1,
      engine: 'RASTER',
      samples: 1,
      materialMaps: true,
      shadows: true,
      view: { position: [0, 2, 0], target: [0, 3, 0], fovY: Math.PI / 2 },
    } as never);
    expect(at(side, 48, 32)[0]! - at(side, 16, 32)[0]!).toBeGreaterThan(80);
  });

  it('darken only the ambient light with an occlusion map', () => {
    const run = (sun: number, ambient: number) => {
      const { doc } = scene({});
      const id = addImage(doc, half([0, 0, 0], [255, 255, 255]));
      doc.updateMaterial(doc.listMaterials()[0]!.id, { textures: { occlusion: slot(id) } });
      doc.updateWorld({ color: [ambient, ambient, ambient] } as never);
      const light = doc.addLight({ name: 's', type: 'SUN', energy: sun } as never);
      doc.addObject({
        name: 'sun',
        type: 'LIGHT',
        data: light,
        rotation_euler: [Math.PI / 2, 0, 0],
      } as never);
      const im = shoot(doc, { materialMaps: true });
      return [at(im, 16, 32)[0]!, at(im, 48, 32)[0]!];
    };
    const ambient = run(0, 0.5);
    expect(ambient[0]).toBeLessThan(5);
    expect(ambient[1]).toBeGreaterThan(150);
    const direct = run(2, 0);
    expect(direct[0]).toBe(direct[1]);
  });

  it('show nothing of a picture laid by UV where there is no UV map', () => {
    const { doc } = scene({}, { uv: false });
    const id = addImage(doc, half([255, 0, 0], [0, 0, 255]));
    doc.updateMaterial(doc.listMaterials()[0]!.id, { textures: { base_color: slot(id) } });
    const img = shoot(doc, { materialMaps: true });
    expect(at(img, 16, 32)).toEqual(at(img, 48, 32));
    expect(at(img, 16, 32)[1]).toBeGreaterThan(150);
  });
});

describe('projects from before', () => {
  it('draw their maps only when asked, or once a slot names its projection', () => {
    const { doc } = scene({
      base_color: [0, 0, 0, 1],
      emission_color: [1, 1, 1],
      emission_strength: 0.5,
    });
    const id = addImage(doc, checker(32, 16));
    const mat = doc.listMaterials()[0]!.id;
    doc.updateMaterial(mat, { textures: { emission: slot(id) } });
    expect(usesMaterialMaps(doc)).toBe(false);
    const before = shoot(doc);
    expect(before.data).toEqual(shoot(doc, { materialMaps: false }).data);
    doc.updateMaterial(mat, { textures: { emission: slot(id, { projection: 'UV' }) } });
    expect(usesMaterialMaps(doc)).toBe(true);
    const after = shoot(doc);
    expect(after.data).not.toEqual(before.data);
    expect(after.data).toEqual(shoot(doc, { materialMaps: true }).data);
  });

  it('decode a file once for all renders and give the same picture cold and warm', () => {
    releaseTextures();
    expect(decodedTextureBytes()).toBe(0);
    const { doc } = scene({});
    const id = addImage(doc, checker(64, 3));
    doc.updateMaterial(doc.listMaterials()[0]!.id, { textures: { base_color: slot(id, { scale: [5, 5] }) } });
    const cold = shoot(doc, { materialMaps: true });
    const bytes = decodedTextureBytes();
    expect(bytes).toBeGreaterThanOrEqual(64 * 64 * 4);
    expect(bytes).toBeLessThan(64 * 64 * 4 * 1.4);
    const pixels = new TextureCache(doc).get(id);
    expect(shoot(doc, { materialMaps: true }).data).toEqual(cold.data);
    expect(new TextureCache(doc).get(id)).toBe(pixels);
    expect(decodedTextureBytes()).toBe(bytes);
    releaseTextures();
    expect(shoot(doc, { materialMaps: true }).data).toEqual(cold.data);
  });
});

describe('the memory estimate of textures', () => {
  const MB = 1024 * 1024;
  /** The start of a PNG file of a size: all an estimate reads. */
  const pngOf = (width: number, height: number): Uint8Array => {
    const b = new Uint8Array(33);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(b.buffer).setUint32(16, width);
    new DataView(b.buffer).setUint32(20, height);
    b.set([8, 6], 24);
    return b;
  };

  it('is what a render keeps of the pictures, each picture once with the levels its channels need', () => {
    const { doc } = scene({});
    const colour = addImage(doc, checker(64, 3));
    const surface = addImage(doc, checker(32, 5), 'surface');
    const unused = addImage(doc, checker(128, 5), 'unused');
    expect(unused).not.toBe(surface);
    doc.updateMaterial(doc.listMaterials()[0]!.id, {
      textures: { base_color: slot(colour), roughness: slot(surface), metallic: slot(surface) },
    });
    releaseTextures();
    shoot(doc, { materialMaps: true });
    const kept = decodedTextureBytes();
    const estimate = estimateTextureBytes(doc, { maps: true });
    expect(estimate).toBeGreaterThanOrEqual(kept);
    expect(estimate).toBeLessThan(kept * 1.02);
    // without the maps of the film only the base colour is decoded, and no levels are made
    releaseTextures();
    shoot(doc);
    expect(estimateTextureBytes(doc)).toBe(64 * 64 * 4);
    expect(decodedTextureBytes()).toBe(64 * 64 * 4);
    releaseTextures();
  });

  it('counts for a shot what it shows, and the rest only as far as it is kept', () => {
    const { doc, object } = scene({});
    const large = () => {
      const data = pngOf(8192, 8192);
      return doc.addImage({ name: 'large', mime: 'image/png', width: 1, height: 1, data });
    };
    const each = Math.ceil(8192 * 8192 * 4 * (4 / 3));
    doc.updateMaterial(doc.listMaterials()[0]!.id, { textures: { base_color: slot(large()) } });
    expect(estimateTextureBytes(doc, { maps: true, seen: () => false })).toBe(each);
    for (let i = 0; i < 3; i++) {
      const m = doc.addMaterial({
        ...defaultMaterial('', `far ${i}`),
        textures: { emission: slot(large()) },
      });
      doc.addObject({ name: 'far', type: 'MESH', data: null, material_slots: [m] });
    }
    expect(estimateTextureBytes(doc, { maps: true })).toBe(4 * each);
    expect(estimateTextureBytes(doc, { maps: true, seen: (o) => o.id === object })).toBe(512 * MB);
    expect(estimateTextureBytes(doc, { maps: true, seen: (o) => o.id !== object })).toBe(3 * each);
  });

  it('is part of what a picture of the film needs', () => {
    const { doc } = scene({});
    const size = { width: 64, height: 36, quality: 'draft' as const };
    const plain = estimateShotPictureBytes(doc, '', size);
    const id = addImage(doc, checker(64, 3));
    doc.updateMaterial(doc.listMaterials()[0]!.id, { textures: { normal: slot(id) } });
    const more = estimateShotPictureBytes(doc, '', size) - plain;
    expect(more).toBe(Math.ceil(64 * 64 * 4 * (4 / 3)));
  });
});
