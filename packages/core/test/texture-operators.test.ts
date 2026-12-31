import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { exportGLTF } from '../src/io/gltf-export';
import { importGLTF } from '../src/io/gltf-import';
import { slotMapping } from '../src/render/textures';
import { SceneDoc, base64Encode, createEditorState, createOperatorRegistry, encodePNG } from '../src';
import type { OperatorContext } from '../src/operators';

/* texture.image_import, texture.assign, texture.remove, texture.describe. */

function setup() {
  const doc = SceneDoc.create({ empty: true });
  const reg = createOperatorRegistry();
  const reports: string[] = [];
  const ctx = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'mcp',
    report: (level: string, message: string) => reports.push(`${level} ${message}`),
  } as unknown as OperatorContext;

  const ok = (id: string, p?: unknown): any => {
    const r = reg.run(ctx, id, p);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result;
  };
  const fail = (id: string, p?: unknown) => {
    const r = reg.run(ctx, id, p);
    expect(r.ok, `${id} should be refused`).toBe(false);
    return r;
  };
  return { doc, ok, fail, reports };
}

function png(w = 8, h = 8, c: readonly number[] = [128, 128, 255, 255], c2 = c): string {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(i % 2 ? c2 : c, i * 4);
  return base64Encode(encodePNG({ width: w, height: h, data }));
}

describe('texture.image_import', () => {
  it('keeps the file, says what it holds, and takes the same file once', () => {
    const { doc, ok } = setup();
    const r = ok('texture.image_import', { data_base64: png(), name: 'bumps' });
    expect(r).toMatchObject({
      name: 'bumps',
      width: 8,
      height: 8,
      mime: 'image/png',
      already_there: false,
      average_color: '#8080ff',
      looks_like_normal_map: true,
      transparent_part: 0,
    });
    expect(doc.getImageBytes(r.image)!.length).toBe(r.file_bytes);
    const again = ok('texture.image_import', { data_base64: `data:image/png;base64,${png()}`, name: 'x' });
    expect(again).toMatchObject({ image: r.image, name: 'bumps', already_there: true });
    expect(doc.listImages()).toHaveLength(1);
  });

  it('refuses what is no picture and leaves nothing behind', () => {
    const { doc, fail } = setup();
    fail('texture.image_import', { data_base64: base64Encode(new Uint8Array([1, 2, 3, 4])) });
    fail('texture.image_import', { data_base64: '!!!' });
    const cut = png(64, 64).slice(0, 60);
    fail('texture.image_import', { data_base64: cut });
    const webp = new Uint8Array(32);
    webp.set(
      [...'RIFF'].map((c) => c.charCodeAt(0)),
      0,
    );
    webp.set(
      [...'WEBP'].map((c) => c.charCodeAt(0)),
      8,
    );
    expect(fail('texture.image_import', { data_base64: base64Encode(webp) }).error).toMatch(/PNG or JPEG/);
    expect(doc.listImages()).toHaveLength(0);
  });
});

describe('texture.assign', () => {
  it('gives an object without a material one, laid by its UV map in metres', () => {
    const { doc, ok } = setup();
    ok('mesh.primitive_plane_add', { size: 4 });
    const { image } = ok('texture.image_import', { data_base64: png() });
    const r = ok('texture.assign', { image, size: 2 });
    expect(r.created).toBe(true);
    expect(r.channels).toHaveLength(1);
    expect(r.channels[0]).toMatchObject({ channel: 'base_color', projection: 'UV', strength: 1 });
    // the plane's UV map covers its 4 m once: two repeats of 2 m
    expect(r.channels[0].scale[0]).toBeCloseTo(2);
    expect(r.metres_per_repeat[0]).toBeCloseTo(2);
    const m = doc.getMaterial(r.material.id)!;
    expect(m.base_color).toEqual([1, 1, 1, 1]);
    expect(m.textures.base_color!.projection).toBe('UV');
  });

  it('projects by BOX where a UV map is missing, and says so when told otherwise', () => {
    const { doc, ok, reports } = setup();
    ok('mesh.primitive_cube_add', {});
    const o = doc.listObjects()[0]!;
    doc.setMesh(o.data!, { ...doc.getMesh(o.data!)!, uvs: null });
    const { image } = ok('texture.image_import', { data_base64: png() });
    const r = ok('texture.assign', { image, object: o.name, size: 0.5, rotation: 0.3 });
    expect(r.channels[0]).toMatchObject({ projection: 'BOX', scale: [2, 2], rotation: 0.3, blend: 0.25 });
    expect(r.metres_per_repeat).toEqual([0.5, 0.5]);
    expect(reports.filter((x) => x.startsWith('WARNING'))).toEqual([]);
    ok('texture.assign', { image, object: o.name, projection: 'UV' });
    expect(reports.some((x) => x.startsWith('WARNING') && x.includes(o.name))).toBe(true);
  });

  it('puts a packed picture on several channels and makes them show', () => {
    const { doc, ok } = setup();
    ok('mesh.primitive_plane_add', {});
    const { image } = ok('texture.image_import', { data_base64: png(), name: 'orm' });
    const r = ok('texture.assign', { image: 'orm', channel: ['occlusion', 'roughness', 'metallic'] });
    expect(r.channels.map((c: { channel: string }) => c.channel).sort()).toEqual([
      'metallic',
      'occlusion',
      'roughness',
    ]);
    const m = doc.getMaterial(r.material.id)!;
    expect([m.metallic, m.roughness]).toEqual([1, 1]);
    const e = ok('texture.assign', { image, channel: 'emission' });
    expect(e.changed.emission_strength ?? 1).toBeGreaterThan(0);
    ok('texture.assign', { image, channel: 'alpha' });
    expect(doc.getMaterial(m.id)!.blend_method).toBe('CLIP');
    // keep_value: the material's own colour tints the picture
    ok('material.update', { material: m.id, base_color: [1, 0.5, 0.5, 1] });
    ok('texture.assign', { image, keep_value: true });
    expect(doc.getMaterial(m.id)!.base_color).toEqual([1, 0.5, 0.5, 1]);
  });

  it('changes one object alone when asked to', () => {
    const { doc, ok } = setup();
    ok('mesh.primitive_plane_add', {});
    const a = doc.listObjects()[0]!;
    const id = doc.addMaterial({ name: 'Shared' });
    doc.updateObject(a.id, { material_slots: [id] });
    ok('mesh.primitive_plane_add', {});
    const b = doc.listObjects().find((o) => o.id !== a.id)!;
    doc.updateObject(b.id, { material_slots: [id] });
    const { image } = ok('texture.image_import', { data_base64: png() });
    const r = ok('texture.assign', { image, object: b.id, single_user: true });
    expect(r.material.id).not.toBe(id);
    expect(r.objects).toEqual([b.name]);
    expect(doc.getMaterial(id)!.textures.base_color ?? null).toBeNull();
    expect(ok('texture.assign', { image, object: a.id }).objects).toEqual([a.name]);
  });

  it('is one undo step', () => {
    const doc = SceneDoc.create({ empty: true });
    const reg = createOperatorRegistry();
    const ctx = {
      doc,
      state: createEditorState(),
      origin: doc.origin,
      source: 'ui',
      report: () => {},
    } as unknown as OperatorContext;
    const undo = new Y.UndoManager(doc.sharedTypes(), {
      trackedOrigins: new Set([doc.origin]),
      captureTimeout: 0,
    });
    reg.run(ctx, 'mesh.primitive_plane_add', {});
    const { image } = reg.run(ctx, 'texture.image_import', { data_base64: png() }).result as {
      image: string;
    };
    const state = () => JSON.stringify([doc.listMaterials(), doc.listObjects(), doc.listImages()]);
    const before = state();
    expect(reg.run(ctx, 'texture.assign', { image, channel: ['base_color', 'normal'] }).ok).toBe(true);
    expect(state()).not.toBe(before);
    undo.undo();
    expect(state()).toBe(before);
  });

  it('refuses what cannot be meant', () => {
    const { ok, fail } = setup();
    ok('mesh.primitive_plane_add', {});
    const { image } = ok('texture.image_import', { data_base64: png() });
    fail('texture.assign', { image: 'nothing' });
    fail('texture.assign', { image, object: 'nobody' });
    fail('texture.assign', { image, material: 'nobody' });
    fail('texture.assign', { image, size: 1, scale: 2 });
    fail('texture.assign', { image, scale: 0 });
    fail('texture.assign', { image, strength: 2 });
    ok('texture.assign', { image, channel: 'normal', strength: 2 });
    ok('object.light_add', { type: 'SUN' });
    fail('texture.assign', { image });
  });
});

describe('texture.remove and texture.describe', () => {
  it('list what is where and take it off again', () => {
    const { doc, ok, fail } = setup();
    ok('mesh.primitive_plane_add', {});
    const o = doc.listObjects()[0]!;
    fail('texture.remove', {});
    const { image } = ok('texture.image_import', { data_base64: png(), name: 'wall' });
    const m = ok('texture.assign', { image, channel: ['base_color', 'roughness'] }).material;
    ok('texture.image_import', { data_base64: png(4, 4, [1, 2, 3, 255]), name: 'spare' });
    const d = ok('texture.describe');
    expect(d.images).toHaveLength(2);
    expect(d.images.find((i: { name: string }) => i.name === 'wall').used_by).toHaveLength(2);
    expect(d.materials).toMatchObject([{ id: m.id, objects: [o.name], problems: [] }]);
    expect(d.totals.images).toBe(2);
    doc.updateMaterial(m.id, { roughness: 0 });
    expect(ok('texture.describe', { object: o.id }).materials[0].problems).toHaveLength(1);
    expect(ok('texture.describe', { material: m.name }).images).toHaveLength(1);
    expect(ok('texture.remove', { channel: 'roughness' }).removed).toHaveLength(1);
    fail('texture.remove', { channel: 'roughness' });
    expect(ok('texture.remove', { material: m.id }).removed[0].channel).toBe('base_color');
    expect(doc.getMaterial(m.id)!.textures).toEqual({});
    expect(doc.listImages()).toHaveLength(2);
  });
});

describe('glTF', () => {
  it('carries turned pictures, strengths and occlusion there and back, and names what it leaves out', () => {
    const { doc, ok } = setup();
    ok('mesh.primitive_plane_add', {});
    const { image } = ok('texture.image_import', { data_base64: png() });
    const lay = { image, projection: 'UV', scale: 2, rotation: 0.4, offset: [0.1, 0.3] };
    const id = ok('texture.assign', lay).material.id;
    ok('texture.assign', { ...lay, channel: 'normal', strength: 1.5 });
    ok('texture.assign', { ...lay, channel: 'occlusion', strength: 0.5 });
    const file = exportGLTF(doc, {}, true);
    expect(file.warnings).toEqual([]);
    const bytes = file.data as Uint8Array;
    const size = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + size)));
    expect(json.materials[0].normalTexture.scale).toBeCloseTo(1.5);
    expect(json.materials[0].occlusionTexture.strength).toBe(0.5);
    // the point the format's own formula reads (v down) is the one read here (v up)
    const t = json.materials[0].pbrMetallicRoughness.baseColorTexture.extensions.KHR_texture_transform;
    const here = slotMapping(doc.getMaterial(id)!.textures.base_color!, 'base_color');
    const cos = Math.cos(t.rotation);
    const sin = Math.sin(t.rotation);
    for (const [u, v] of [
      [0, 0],
      [1, 0],
      [0.3, 0.8],
    ] as const) {
      const x = t.scale[0] * u;
      const y = t.scale[1] * (1 - v);
      expect(cos * x + sin * y + t.offset[0]).toBeCloseTo(here.a * u + here.b * v + here.ox, 5);
      expect(1 - (-sin * x + cos * y + t.offset[1])).toBeCloseTo(here.c * u + here.d * v + here.oy, 5);
    }
    const back = SceneDoc.create({ empty: true });
    importGLTF(back, bytes);
    const m = back.listMaterials()[0]!;
    expect(m.textures.base_color!.rotation).toBeCloseTo(0.4);
    expect(m.textures.base_color!.offset[0]).toBeCloseTo(0.1);
    expect(m.textures.base_color!.offset[1]).toBeCloseTo(0.3);
    expect(m.textures.occlusion!.strength).toBe(0.5);

    // a strength that glTF does not have is named; baked with what lies by BOX, nothing is lost
    ok('texture.assign', { image, channel: 'roughness', projection: 'UV', strength: 0.5 });
    const warnings = () => (exportGLTF(doc, {}, true).warnings ?? []).join('\n');
    expect(warnings()).toMatch(/roughness/);
    ok('texture.assign', { image, projection: 'BOX' });
    expect(warnings()).toMatch(/BOX/);
    expect(warnings()).not.toMatch(/roughness/);
  });
});
