import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { SceneDoc, slotMapping, type MaterialData, type MeshData, type TextureSlot } from '@3d-editor/core';
import { TextureCache, buildMaterial, orcoTexture, packNormal } from '../src/viewport/materials';
import {
  SLOT_GLSL_LIB,
  injectSlotShader,
  needsSlotShader,
  slotProgramKey,
  slotReads,
} from '../src/viewport/slot-glsl';
import { glslProgram } from './glsl';

/*
 * Image slots drawn by the viewport's own shader code (slot-glsl.ts): projected by BOX, turned, counting
 * in part. The GLSL runs in the test interpreter; that a browser shows what the film shows is checked in
 * e2e/tests/texture-viewport.spec.ts.
 */

const slot = (o: Partial<TextureSlot> = {}): TextureSlot => ({
  image: 'a',
  scale: [1, 1],
  offset: [0, 0],
  ...o,
});

describe('which slots need the shader', () => {
  it('those three.js would lay elsewhere', () => {
    expect(needsSlotShader(slot(), 'base_color')).toBe(false);
    expect(needsSlotShader(slot({ scale: [3, 2], offset: [0.5, 0] }), 'base_color')).toBe(false);
    expect(needsSlotShader(slot({ projection: 'BOX' }), 'base_color')).toBe(true);
    expect(needsSlotShader(slot({ rotation: 0.3 }), 'normal')).toBe(true);
    expect(needsSlotShader(slot({ strength: 0.5 }), 'roughness')).toBe(true);
    // three.js has strengths for these
    expect(needsSlotShader(slot({ strength: 0.5 }), 'normal')).toBe(false);
    expect(needsSlotShader(slot({ strength: 0.5 }), 'occlusion')).toBe(false);
    expect(needsSlotShader(null, 'normal')).toBe(false);
  });
  it('a picture laid alike is read once for all it drives', () => {
    const box = slot({ image: 'packed', projection: 'BOX', scale: [2, 2] });
    const reads = slotReads([
      { channel: 'base_color', slot: slot({ image: 'color', projection: 'BOX', scale: [2, 2] }) },
      { channel: 'roughness', slot: box },
      { channel: 'occlusion', slot: { ...box, strength: 0.5 } },
      { channel: 'metallic', slot: { ...box, scale: [3, 3] } },
    ]);
    expect(reads.map((r) => r.uses)).toEqual([
      [{ channel: 'base_color', strength: 1 }],
      [
        { channel: 'roughness', strength: 1 },
        { channel: 'occlusion', strength: 0.5 },
      ],
      [{ channel: 'metallic', strength: 1 }],
    ]);
    expect(slotProgramKey(reads)).toBe('slots:base_color|roughness+occlusion|metallic');
  });
});

describe('leaves', () => {
  it('are lit by the normals of their crown on both sides, other faces as before', () => {
    const doc = SceneDoc.create({ empty: true });
    const material = doc.getMaterial(doc.addMaterial({ name: 'Leaves' }))!;
    const source = (ownNormals: boolean): string => {
      const mat = buildMaterial(material, 'PBR', doc, new TextureCache(() => {}), { ownNormals });
      const shader = {
        uniforms: {},
        ...THREE.ShaderLib.physical,
      } as never as THREE.WebGLProgramParametersWithUniforms;
      mat.onBeforeCompile(shader, null as never);
      return shader.fragmentShader + mat.customProgramCacheKey();
    };
    expect(source(true)).toContain('float faceDirection = 1.0;');
    expect(source(true)).toContain('own-normals|');
    expect(source(false)).toContain('#include <normal_fragment_begin>');
    expect(source(false)).not.toContain('own-normals|');
  });
});

describe('the GLSL', () => {
  const run = glslProgram(SLOT_GLSL_LIB);
  it('chooses the sides like the film’s renderer', () => {
    expect(run('slotShares', [0, 0, 1], 0.25)).toEqual([0, 0, 1]);
    expect(run('slotShares', [0, 0, 0], 0.25)).toEqual([0, 0, 1]);
    const [x, y, z] = run('slotShares', [1, -1, 0.1], 0.25) as number[];
    expect([x, y, z]).toEqual([0.5, 0.5, 0]);
    const soft = run('slotShares', [1, 0.9, 0], 0.25) as number[];
    expect(soft[0]).toBeCloseTo(0.25 / 0.4, 9);
  });
  it('reads the right way round from outside on all six sides', () => {
    // the picture's right is the viewer's right, its up is up (or north on the floor)
    const p = [2, 3, 5];
    expect(run('slotSide', p, [1, 0, 0], 0)).toEqual([3, 5]);
    expect(run('slotSide', p, [-1, 0, 0], 0)).toEqual([-3, 5]);
    expect(run('slotSide', p, [0, -1, 0], 1)).toEqual([2, 5]);
    expect(run('slotSide', p, [0, 1, 0], 1)).toEqual([-2, 5]);
    expect(run('slotSide', p, [0, 0, 1], 2)).toEqual([2, 3]);
    expect(run('slotSide', p, [0, 0, -1], 2)).toEqual([-2, 3]);
  });
  it('lays repeats, rotation and offset as the core does', () => {
    const s = slot({ scale: [2, 3], offset: [0.25, 0.5], rotation: 0.7, projection: 'BOX' });
    const m = slotMapping(s, 'base_color');
    const [read] = slotReads([{ channel: 'base_color', slot: s }]);
    const at = run('slotPlace', [0.3, 0.8], read!.rowU, read!.rowV) as number[];
    expect(at[0]).toBeCloseTo(m.a * 0.3 + m.b * 0.8 + m.ox, 12);
    expect(at[1]).toBeCloseTo(m.c * 0.3 + m.d * 0.8 + m.oy, 12);
  });
  it('bends normals along the surface, turned with the picture', () => {
    // a wall seen from −Y: x to the right, z up on the screen; pictures lie u = x, v = z
    const at = (texel: number[], turn: number[]) =>
      (
        run('slotBent', texel, turn, [0.01, 0], [0, 0.01], [0.01, 0, 0], [0, 0, 0.01], [0, -1, 0]) as number[]
      ).map((v) => Math.round(v * 1e6) / 1e6 + 0);
    expect(at([0.5, 0.5, 1], [1, 0])).toEqual([0, -1, 0]);
    expect(at([1, 0.5, 0.5], [1, 0])).toEqual([1, 0, 0]);
    expect(at([0.5, 1, 0.5], [1, 0])).toEqual([0, 0, 1]);
    // turned a quarter counter-clockwise the picture's right points up
    expect(at([1, 0.5, 0.5], [0, 1])).toEqual([0, 0, 1]);
    // a surface seen edge-on stays as it is
    expect(run('slotBent', [1, 0.5, 0.5], [1, 0], [0, 0], [0, 0], [0, 0, 0], [0, 0, 0], [0, -1, 0])).toEqual([
      0, -1, 0,
    ]);
  });
  it('goes into three.js’s shader, every channel in its place', () => {
    const channels = [
      'base_color',
      'normal',
      'roughness',
      'metallic',
      'emission',
      'alpha',
      'occlusion',
    ] as const;
    const reads = slotReads(channels.map((channel) => ({ channel, slot: slot({ projection: 'BOX' }) })));
    const shader = {
      vertexShader: THREE.ShaderLib.physical.vertexShader,
      fragmentShader: THREE.ShaderLib.physical.fragmentShader,
    };
    injectSlotShader(shader, reads);
    for (const c of channels) expect(shader.fragmentShader).toContain(`uniform float slotStrength_${c};`);
    const order = [
      'diffuseColor *=',
      'diffuseColor.a *=',
      'roughnessFactor *=',
      'slotN = vec3',
      'slotOpen =',
    ];
    const at = order.map((code) => shader.fragmentShader.indexOf(code));
    expect(at.every((v) => v > 0)).toBe(true);
    expect(() => injectSlotShader({ vertexShader: '', fragmentShader: '' }, reads)).toThrow(/anchor/);
  });
});

describe('undeformed normals', () => {
  it('fit into one float', () => {
    for (const n of [
      [0, 0, 1],
      [0, 0, -1],
      [1, 0, 0],
      [-0.6, 0.48, -0.64],
      [0.36, -0.48, 0.8],
    ]) {
      const packed = Math.fround(packNormal(n[0]!, n[1]!, n[2]!));
      const x = Math.floor(packed / 4096);
      const e = [x / 2047.5 - 1, (packed - x * 4096) / 2047.5 - 1];
      let v = [e[0]!, e[1]!, 1 - Math.abs(e[0]!) - Math.abs(e[1]!)];
      if (v[2]! < 0)
        v = [
          (1 - Math.abs(e[1]!)) * (e[0]! < 0 ? -1 : 1),
          (1 - Math.abs(e[0]!)) * (e[1]! < 0 ? -1 : 1),
          v[2]!,
        ];
      const l = Math.hypot(...v);
      v.forEach((c, k) => expect(c / l).toBeCloseTo(n[k]!, 2));
    }
  });
  it('travel with the undeformed positions', () => {
    const mesh = {
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      faces: [[0, 1, 2]],
      faceMaterials: [0],
      faceSmooth: [false],
    } as unknown as MeshData;
    const t = orcoTexture(mesh)!;
    const data = t.texture.image.data as Float32Array;
    expect(data[3]).toBe(packNormal(0, 0, 1));
  });
});

describe('materials of the viewport', () => {
  function project() {
    vi.stubGlobal('createImageBitmap', () => new Promise(() => undefined));
    const doc = SceneDoc.create({ empty: true });
    const image = (name: string, mime = 'image/jpeg') =>
      doc.addImage({ name, mime, width: 4, height: 4, data: new Uint8Array([1, 2, 3, name.length]) });
    const material = (patch: Partial<MaterialData>) =>
      buildMaterial(
        doc.getMaterial(doc.addMaterial(patch))!,
        'PBR',
        doc,
        textures,
      ) as THREE.MeshPhysicalMaterial;
    const textures = new TextureCache(() => undefined);
    return { doc, image, material, textures };
  }
  it('two materials may lay one image differently', () => {
    const { image, material } = project();
    const id = image('wood');
    const [a, b, c] = [1, 4, 4].map((n) =>
      material({ textures: { base_color: slot({ image: id, scale: [n, n] }) } as never }),
    );
    expect(a!.map!.repeat.x).toBe(1);
    expect(b!.map!.repeat.x).toBe(4);
    expect(b!.map).toBe(c!.map);
    expect(b!.map!.source).toBe(a!.map!.source);
  });
  it('plain slots stay three.js’s own, also occlusion; others go to the shader', () => {
    const { image, material } = project();
    const id = image('wood');
    const plain = material({ textures: { occlusion: slot({ image: id, strength: 0.4 }) } as never });
    expect(plain.aoMap).toBeTruthy();
    expect(plain.aoMapIntensity).toBe(0.4);
    expect(plain.customProgramCacheKey()).not.toContain('slots:');
    const box = material({
      normal_strength: 0.5,
      textures: {
        base_color: slot({ image: id, projection: 'BOX' }),
        normal: slot({ image: id, projection: 'BOX', strength: 0.5 }),
      } as never,
    });
    expect(box.map).toBeNull();
    expect(box.normalMap).toBeNull();
    expect(box.customProgramCacheKey()).toContain('slots:base_color|normal');
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: THREE.ShaderLib.physical.vertexShader,
      fragmentShader: THREE.ShaderLib.physical.fragmentShader,
    };
    box.onBeforeCompile(shader as never, null as never);
    expect(shader.uniforms.slotStrength_normal!.value).toBe(0.25);
    expect(shader.fragmentShader).toContain('slotMap1');
  });
  it('says when all pictures are decoded', async () => {
    const { doc, image, textures } = project();
    const waiting: ((b: unknown) => void)[] = [];
    vi.stubGlobal('createImageBitmap', () => new Promise((done) => waiting.push(done)));
    const [a, b] = [image('one'), image('other')];
    doc.addMaterial({ textures: { base_color: slot({ image: a }), normal: slot({ image: b }) } as never });
    let ready = false;
    const all = textures.ready(doc)!.then(() => (ready = true));
    expect(waiting).toHaveLength(2);
    waiting[0]!({ width: 4, height: 4 });
    await new Promise((done) => setTimeout(done, 0));
    expect(ready).toBe(false);
    waiting[1]!({ width: 4, height: 4 });
    await all;
    expect(textures.ready(doc)).toBeNull();
    expect(textures.get(doc, a, true)!.image).toEqual({ width: 4, height: 4 });
  });
  it('a blended picture that may be clear is drawn see-through', () => {
    const { image, material } = project();
    const cut = { base_color: slot({ image: image('stain', 'image/png') }) } as never;
    const full = { base_color: slot({ image: image('photo') }) } as never;
    expect(material({ blend_method: 'BLEND', textures: cut }).transparent).toBe(true);
    expect(material({ blend_method: 'BLEND', textures: full }).transparent).toBe(false);
    expect(material({ blend_method: 'OPAQUE', textures: cut }).transparent).toBe(false);
  });
});
