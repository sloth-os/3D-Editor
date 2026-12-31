import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SceneDoc, SceneEvaluator, blankPaint, blendTexel, createCube } from '@3d-editor/core';
import { injectPaintShader, installPaint, paintTextures } from '../src/viewport/mesh-paint';
import { geometryFromMesh } from '../src/viewport/scene-objects';

/* What is painted on a mesh, in the viewport: its textures, its map, and the shader that lays it on. */

const painted = () => {
  const doc = SceneDoc.create({ empty: true });
  const id = doc.addMesh('Box', createCube({ size: 1 }));
  const object = doc.addObject({ name: 'Box', type: 'MESH', data: id });
  return { doc, id, object, mesh: () => new SceneEvaluator(doc).evaluate(1).byId.get(object)!.mesh! };
};
const record = (size: number, value: number) => ({
  size,
  scale: [1, 1, 1] as [number, number, number],
  uvs: new Uint8Array(new Float32Array(48).fill(value).buffer),
});

describe('paint in the viewport', () => {
  it('goes into the shader after the colours and before the light', () => {
    const shader = {
      vertexShader: THREE.ShaderLib.physical.vertexShader,
      fragmentShader: THREE.ShaderLib.physical.fragmentShader,
    };
    injectPaintShader(shader);
    const f = shader.fragmentShader;
    const at = [
      '#include <map_fragment>',
      '#include <color_fragment>',
      'paintKept + paintAdded',
      '#include <lights_physical_fragment>',
    ].map((x) => f.indexOf(x));
    expect(at.every((x, i) => x > 0 && (!i || x > at[i - 1]!))).toBe(true);
    expect(shader.vertexShader).toContain('attribute vec2 paintUv;');
    expect(() => injectPaintShader({ vertexShader: '', fragmentShader: '' })).toThrow(/anchor/);
  });

  it('is an attribute of painted meshes only, and its textures follow the document', () => {
    const { doc, id, mesh } = painted();
    expect(geometryFromMesh(mesh()).geometry.getAttribute('paintUv')).toBeUndefined();
    doc.setMeshPaint(id, record(64, 0.5));
    const { geometry } = geometryFromMesh(mesh());
    expect(geometry.getAttribute('paintUv').count).toBe(geometry.getAttribute('position').count);
    const first = paintTextures(doc.getMeshPaint(id)!);
    expect(first.keep.image.width).toBe(64);
    const version = first.keep.version;
    // another state of the same painting is uploaded into the same textures
    const p = blankPaint(64);
    blendTexel(p, 0, 'MIX', 1, 0, 0, 1);
    doc.setMeshPaint(id, { ...record(64, 0.25) });
    const second = paintTextures(doc.getMeshPaint(id)!);
    expect(second.keep).toBe(first.keep);
    expect(second.keep.version).toBeGreaterThan(version);
    expect(paintTextures(doc.getMeshPaint(id)!).keep.version).toBe(second.keep.version);
    doc.setMeshPaint(id, record(128, 0.5));
    expect(paintTextures(doc.getMeshPaint(id)!).keep.image.width).toBe(128);
  });

  it('is switched on by the geometry that is drawn', () => {
    const { doc, id, mesh } = painted();
    doc.setMeshPaint(id, record(64, 0.5));
    const { geometry } = geometryFromMesh(mesh());
    const mat = new THREE.MeshPhysicalMaterial();
    installPaint(mat);
    expect(mat.customProgramCacheKey()).toMatch(/^paint\|/);
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: THREE.ShaderLib.physical.vertexShader,
      fragmentShader: THREE.ShaderLib.physical.fragmentShader,
    };
    const none = null as never;
    mat.onBeforeCompile(shader as never, none);
    mat.onBeforeRender(none, none, none, geometry, none, none);
    expect(shader.uniforms.paintOn!.value).toBe(1);
    expect(shader.uniforms.paintKeep!.value).toBeInstanceOf(THREE.DataTexture);
    mat.onBeforeRender(none, none, none, new THREE.BufferGeometry(), none, none);
    expect(shader.uniforms.paintOn!.value).toBe(0);
  });
});
