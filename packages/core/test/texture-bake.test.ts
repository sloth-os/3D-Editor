import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SceneDoc,
  createCube,
  createEditorState,
  createGrid,
  createOperatorRegistry,
  createUVSphere,
  decodePNG,
  encodePNG,
  exportScene,
  surfaceAtlas,
  surfaceField,
  type MeshData,
  type OperatorContext,
} from '../src';
import { facesInsideOut, flatUVs } from '../src/paint/surface';

/* Baking (texture.bake, render/pathtrace/bake.ts) and the pictures of glTF files that come from it. */

function setup() {
  const doc = SceneDoc.create({ empty: true });
  const um = new Y.UndoManager(doc.sharedTypes(), { trackedOrigins: new Set([doc.origin]) });
  const registry = createOperatorRegistry();
  const ctx = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: () => {},
  } as unknown as OperatorContext;
  const run = (id: string, params?: unknown) => {
    um.stopCapturing();
    return registry.run<any>(ctx, id, params);
  };
  const ok = (id: string, params?: unknown) => {
    const r = run(id, params);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result;
  };
  const add = (name: string, mesh: MeshData, at = [0, 0, 0], material: any = null) => {
    const id = doc.addObject({
      name,
      type: 'MESH',
      data: doc.addMesh(name, mesh),
      location: at as any,
      material_slots: material ? [doc.addMaterial({ name: `${name} Stuff`, ...material })] : [],
    });
    return id;
  };
  const image = (name: string, w: number, h: number, px: (x: number, y: number) => number[]) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([...px(x, y), 255], (y * w + x) * 4);
    return doc.addImage({
      name,
      mime: 'image/png',
      width: w,
      height: h,
      data: encodePNG({ width: w, height: h, data }),
    });
  };
  const pixels = (id: string) => decodePNG(doc.getImageBytes(id)!);
  /** Pixel of an image at u, v. */
  const at = (img: { width: number; height: number; data: Uint8ClampedArray }, u: number, v: number) => {
    const o = (Math.floor((1 - v) * img.height) * img.width + Math.floor(u * img.width)) * 4;
    return [...img.data.slice(o, o + 3)];
  };
  return { doc, um, ctx, run, ok, add, image, pixels, at };
}

const plane = (size = 2) => createGrid({ x_subdivisions: 1, y_subdivisions: 1, size });

describe('texture.bake', () => {
  it('OCCLUSION shades where little sky is seen, by other objects too', () => {
    const { ok, add, pixels, at } = setup();
    add('Floor', plane());
    add('Post', createCube({ size: 0.4 }), [0, 0, 0.201]);
    const alone = ok('texture.bake', { object: 'Floor', what: 'OCCLUSION', to: 'IMAGE', size: 256 });
    expect(alone).toMatchObject({ to: 'IMAGE', size: 256, mean: 0, image: 'Floor Occlusion' });
    const r = ok('texture.bake', {
      object: 'Floor',
      what: 'OCCLUSION',
      to: 'IMAGE',
      size: 256,
      with: 'Post',
      name: 'AO',
    });
    expect(r.image).toBe('AO');
    const img = pixels(r.image_id);
    expect(at(img, 0.5, 0.5)[0]).toBeLessThan(40);
    expect(at(img, 0.63, 0.5)[0]).toBeLessThan(200);
    expect(at(img, 0.05, 0.05)[0]).toBe(255);
    // as paint: the same place turns dark
    const p = ok('texture.bake', { object: 'Floor', what: 'OCCLUSION', size: 256, with: 'Post' });
    expect(p).toMatchObject({ to: 'PAINT', begun: true });
    expect(ok('texture.paint_describe', { object: 'Floor' }).covered).toBeGreaterThan(0.05);
  });

  it('is the same every time and one step to undo', () => {
    const { ok, add, um, doc } = setup();
    const o = add('Box', createCube({ size: 1 }));
    const id = doc.getObject(o)!.data!;
    ok('texture.bake', { object: 'Box', what: 'EDGES', size: 256, samples: 8 });
    const first = doc.getMeshPaint(id)!.record.base;
    um.undo();
    expect(doc.getMeshPaint(id)).toBeNull();
    ok('texture.bake', { object: 'Box', what: 'EDGES', size: 256, samples: 8 });
    expect(doc.getMeshPaint(id)!.record.base).toEqual(first);
  });

  it('takes the outer side of a thing that is wound inside out, but not of a room', () => {
    const { ok, add, um } = setup();
    const turned = (size: number): MeshData => {
      const m = createCube({ size });
      return { ...m, faces: m.faces.map((f) => [...f].reverse()) };
    };
    add('Good', createCube({ size: 0.5 }));
    add('Turned', turned(0.5), [5, 0, 0]);
    add('Room', turned(4), [20, 0, 0]);
    const shade = (object: string) => ok('texture.bake', { object, what: 'OCCLUSION', size: 256 }).mean;
    expect(shade('Good')).toBe(0);
    expect(shade('Turned')).toBe(0);
    expect(shade('Room')).toBeGreaterThan(0.2);
    um.undo();
    ok('texture.paint_fill', { object: 'Turned', color: '#ff0000', size: 256, where: { facing: 'UP' } });
    const up = ok('texture.paint_describe', { object: 'Turned' });
    expect(up.warnings ?? []).toEqual([]);
    expect(facesInsideOut(turned(0.5))!.every((x) => x === 1)).toBe(true);
    expect(facesInsideOut(createCube({ size: 0.5 }))).toBeNull();
  });

  it('EDGES lie on outer edges, not where one part sticks in another', () => {
    const post = createCube({ size: 1 });
    const peg = createCube({ size: 0.4 });
    const n = post.positions.length / 3;
    const both: MeshData = {
      ...post,
      positions: [...post.positions, ...peg.positions.map((x, i) => (i % 3 === 0 ? x + 0.5 : x))],
      faces: [...post.faces, ...peg.faces.map((f) => f.map((v) => v + n))],
      faceMaterials: [...post.faces, ...peg.faces].map(() => 0),
      uvs: null,
    };
    // a plane that looks at the +X side of the post, to read the places of its map by
    const uvs = flatUVs([...post.faces, ...peg.faces].map((f) => new Array<number>(f.length * 2).fill(0)));
    const side = both.faces.findIndex((f, i) => i < 6 && f.every((v) => both.positions[v * 3]! > 0.49));
    both.faces[side]!.forEach((v, k) => {
      uvs[side * 8 + k * 2] = both.positions[v * 3 + 1]! + 0.5;
      uvs[side * 8 + k * 2 + 1] = both.positions[v * 3 + 2]! + 0.5;
    });
    const f = surfaceField(surfaceAtlas(both, uvs, 128, [1, 1, 1]), both, 'EDGES', {
      samples: 64,
      distance: 0.1,
    });
    const at = (u: number, v: number) => f[Math.floor((1 - v) * 128) * 128 + Math.floor(u * 128)]!;
    expect(at(0.985, 0.5)).toBeGreaterThan(0.1);
    expect(at(0.72, 0.5)).toBeLessThan(0.01);
    expect(at(0.5, 0.73)).toBeLessThan(0.01);
  });

  it('COLOR writes pictures laid by BOX, material and paint into one image', () => {
    const { ok, add, image, pixels, at } = setup();
    const halves = image('Halves', 16, 16, (x) => (x < 8 ? [255, 0, 0] : [0, 0, 255]));
    add('Wall', plane(), [0, 0, 0], {
      base_color: [1, 1, 1, 1],
      textures: { base_color: { image: halves, scale: [1, 1], offset: [0, 0], projection: 'BOX' } },
    });
    ok('texture.paint_fill', {
      object: 'Wall',
      color: '#00ff00',
      size: 256,
      where: { near: { co: [0.8, 0.8, 0], radius: 0.1 } },
    });
    const r = ok('texture.bake', { object: 'Wall', what: 'COLOR', to: 'IMAGE', size: 256 });
    const img = pixels(r.image_id);
    // metres: x = 0.25 is in the left half of the picture, x = 0.75 in the right one
    expect(at(img, 0.625, 0.5)).toEqual([255, 0, 0]);
    expect(at(img, 0.875, 0.5)).toEqual([0, 0, 255]);
    expect(at(img, 0.9, 0.9)[1]).toBeGreaterThan(200);
  });

  it('takes colours and relief from a finer mesh', () => {
    const { ok, add, run, pixels, at, doc } = setup();
    // a dome over a plane: normals lean away from its middle
    const dome = createUVSphere({ radius: 1, segments: 48, ring_count: 24 });
    dome.faceSmooth = dome.faces.map(() => true);
    for (let i = 2; i < dome.positions.length; i += 3) dome.positions[i]! *= 0.3;
    add('Fine', dome, [0, 0, 0], { base_color: [0.2, 0.6, 0.1, 1] });
    add('Rough', plane());
    const r = ok('texture.bake', { object: 'Rough', what: 'NORMAL', from: 'Fine', size: 256, reach: 0.5 });
    const img = pixels(r.image_id);
    expect(at(img, 0.5, 0.5)[2]).toBeGreaterThan(250);
    const right = at(img, 0.85, 0.5);
    const left = at(img, 0.15, 0.5);
    expect(right[0]).toBeGreaterThan(155);
    expect(left[0]).toBeLessThan(100);
    expect(Math.abs(right[1]! - 128)).toBeLessThan(4);
    expect(at(img, 0.5, 0.85)[1]).toBeGreaterThan(155);
    // the direction itself: z ∝ 1 / 0.3² under a dome flattened to 0.3
    const x = 0.7;
    const z = 0.3 * Math.sqrt(1 - x * x);
    const n = [x, 0, z / 0.09];
    const want = n[0]! / Math.hypot(...n);
    expect(right[0]! / 127.5 - 1).toBeCloseTo(want, 1);
    const c = ok('texture.bake', { object: 'Rough', what: 'COLOR', from: ['Fine'], size: 256, reach: 0.5 });
    expect(c.to).toBe('PAINT');
    const paint = doc.getMeshPaint(doc.resolveObject('Rough')!.data!)!.pixels();
    const mid = (128 * 256 + 128) * 3;
    expect(paint.add[mid]! / 65535).toBeCloseTo(0.2, 2);
    expect(paint.add[mid + 1]! / 65535).toBeCloseTo(0.6, 2);
    expect(run('texture.bake', { object: 'Rough', what: 'NORMAL', to: 'PAINT' }).error).toMatch(/to: IMAGE/);
    expect(run('texture.bake', { object: 'Rough', what: 'COLOR' }).error).toMatch(/from/);
    expect(run('texture.bake', { object: 'Rough', what: 'EDGES', from: 'Fine' }).error).toMatch(/from/);
    expect(run('texture.bake', { object: 'Rough', what: 'LIGHT', samples: 1024 * 4 }).ok).toBe(false);
    expect(run('texture.bake', { object: 'Rough', what: 'NORMAL', from: 'Nobody' }).error).toMatch(
      /not found/,
    );
  });

  it('NORMAL keeps the bumps of a normal map as they are', () => {
    const { ok, add, image, pixels, at } = setup();
    const lean = image('Lean', 8, 8, () => [180, 100, 230]);
    add('Wall', plane(), [0, 0, 0], {
      textures: { normal: { image: lean, scale: [1, 1], offset: [0, 0] } },
      normal_strength: 1,
    });
    const img = pixels(ok('texture.bake', { object: 'Wall', what: 'NORMAL', size: 256 }).image_id);
    const l = Math.hypot(...[180, 100, 230].map((v) => v / 127.5 - 1));
    at(img, 0.3, 0.7).forEach((v, k) => {
      expect(Math.abs(v / 127.5 - 1 - ([180, 100, 230][k]! / 127.5 - 1) / l)).toBeLessThan(0.03);
    });
  });

  it('LIGHT is what lamps and shadows give', () => {
    const { ok, add, pixels, at, doc } = setup();
    doc.updateWorld({ environment: 'NONE', color: [0, 0, 0], strength: 0 } as any);
    add('Floor', plane());
    add('Roof', createCube({ size: 0.8 }), [-0.5, 0, 1]);
    ok('object.light_add', { type: 'SUN', location: [0, 0, 5] });
    const r = ok('texture.bake', { object: 'Floor', what: 'LIGHT', to: 'IMAGE', size: 256, samples: 4 });
    const img = pixels(r.image_id);
    expect(r.brightest).toBeGreaterThan(0);
    expect(at(img, 0.9, 0.5)[0]).toBeGreaterThan(240);
    expect(at(img, 0.25, 0.5)[0]).toBeLessThan(120);
  });

  it('unwraps for an image, unless the map is used by pictures', () => {
    const { ok, run, add, image, doc } = setup();
    const o = add('Bare', { ...createCube({ size: 1 }), uvs: null });
    const r = ok('texture.bake', { object: 'Bare', what: 'EDGES', to: 'IMAGE', size: 256, samples: 4 });
    expect(r.warnings.join()).toMatch(/unwrapped/);
    expect(doc.getMesh(doc.getObject(o)!.data!)!.uvs).toHaveLength(6);
    const stacked = createCube({ size: 1 });
    stacked.uvs = stacked.faces.map(() => [0, 0, 1, 0, 1, 1, 0, 1]);
    add('Crate', stacked, [0, 0, 0], {
      textures: { base_color: { image: image('i', 2, 2, () => [9, 9, 9]), scale: [1, 1], offset: [0, 0] } },
    });
    expect(run('texture.bake', { object: 'Crate', what: 'EDGES', to: 'IMAGE' }).error).toMatch(/to: PAINT/);
  });
});

describe('glTF', () => {
  const read = (doc: SceneDoc, opts = {}) => {
    const out = exportScene(doc, 'gltf', opts as any);
    const json = JSON.parse(new TextDecoder().decode(out.data as Uint8Array));
    const bin = Buffer.from(json.buffers[0].uri.split(',')[1], 'base64');
    const view = (i: number) => {
      const v = json.bufferViews[i];
      return bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
    };
    const picture = (tex: { index: number }) =>
      decodePNG(new Uint8Array(view(json.images[json.textures[tex.index].source].bufferView)));
    const floats = (i: number) => {
      const a = json.accessors[i];
      const b = view(a.bufferView).subarray(a.byteOffset ?? 0);
      const n = a.count * ({ VEC2: 2, VEC3: 3, SCALAR: 1 } as any)[a.type];
      return Array.from({ length: n }, (_, k) => b.readFloatLE(k * 4));
    };
    return { json, picture, floats, warnings: (out.warnings ?? []).join('\n') };
  };

  it('has pictures laid by BOX, and paint, on a map of their own', () => {
    const { doc, ok, add, image, at } = setup();
    const halves = image('Halves', 16, 16, (x) => (x < 8 ? [255, 0, 0] : [0, 0, 255]));
    const slot = { image: halves, scale: [1, 1], offset: [0, 0], projection: 'BOX' };
    add('Wall', { ...createCube({ size: 1.6 }), uvs: null }, [0, 0, 0], {
      base_color: [1, 1, 1, 1],
      textures: { base_color: slot, roughness: slot },
    });
    add('Plain', createCube({ size: 1 }), [3, 0, 0], { base_color: [0.3, 0.3, 0.3, 1] });
    ok('texture.paint_fill', { object: 'Plain', color: '#00ff00', size: 256, where: { facing: 'UP' } });
    const { json, picture, floats, warnings } = read(doc);
    expect(warnings).toMatch(/2 meshes have pictures of/);
    expect(warnings).not.toMatch(/exported without/);
    const mat = (name: string) => json.materials.find((m: any) => m.name === `${name} Stuff`);
    const wall = mat('Wall').pbrMetallicRoughness;
    expect(wall.baseColorFactor).toBeUndefined();
    expect(wall.metallicRoughnessTexture).toBeDefined();
    // every vertex: the colour the picture has at its place in metres
    const mesh = json.meshes[json.nodes.find((n: any) => n.name === 'Wall').mesh].primitives[0];
    const [P, UV] = [floats(mesh.attributes.POSITION), floats(mesh.attributes.TEXCOORD_0)];
    const img = picture(wall.baseColorTexture);
    // (top face: four vertices with y = 0.8 in glTF; halfway to the middle, away from the edges)
    let looked = 0;
    for (let i = 0; i < UV.length / 2; i += 4) {
      const c = [0, 1].map(
        (k) => (UV[i * 2 + k]! + UV[i * 2 + 2 + k]! + UV[i * 2 + 4 + k]! + UV[i * 2 + 6 + k]!) / 4,
      );
      if (![0, 1, 2, 3].every((k) => Math.abs(P[(i + k) * 3 + 1]! - 0.8) < 1e-5)) continue;
      for (let k = 0; k < 4; k++) {
        const x = P[(i + k) * 3]! * 0.4;
        const uv = [0, 1].map((d) => c[d]! + (UV[(i + k) * 2 + d]! - c[d]!) * 0.4);
        const right = x - Math.floor(x) >= 0.5;
        expect(at(img, uv[0]!, 1 - uv[1]!)).toEqual(right ? [0, 0, 255] : [255, 0, 0]);
        looked++;
      }
    }
    expect(looked).toBe(4);
    const plain = picture(mat('Plain').pbrMetallicRoughness.baseColorTexture);
    const has = (rgb: number[]) => {
      for (let i = 0; i < plain.data.length; i += 4)
        if (rgb.every((v, k) => Math.abs(plain.data[i + k]! - v) < 3)) return true;
      return false;
    };
    expect(has([0, 255, 0])).toBe(true);
    expect(has([149, 149, 149])).toBe(true);
  });

  it('shares pictures between copies and takes the size asked for', () => {
    const { doc, add, image } = setup();
    const slot = {
      image: image('i', 4, 4, () => [90, 90, 90]),
      scale: [1, 1],
      offset: [0, 0],
      projection: 'BOX',
    };
    const first = add('A', createCube({ size: 1 }), [0, 0, 0], { textures: { base_color: slot } });
    const a = doc.getObject(first)!;
    doc.addObject({
      name: 'B',
      type: 'MESH',
      data: a.data,
      material_slots: a.material_slots,
      location: [3, 0, 0],
    });
    const { json, picture } = read(doc, { bakeResolution: 256 });
    expect(json.images).toHaveLength(1);
    expect(json.materials).toHaveLength(1);
    expect(picture({ index: 0 }).width).toBe(256);
  });
});
