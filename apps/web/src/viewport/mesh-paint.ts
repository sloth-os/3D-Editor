import {
  bleedTargets,
  byteTable,
  type MeshPaint,
  type PaintPixels,
  type SurfaceAtlas,
} from '@3d-editor/core';
import * as THREE from 'three';
import type { ShaderSource } from './procedural-glsl';

/*
 * What is painted on a mesh (core paint/mesh-paint.ts), drawn over the base colour as the film draws it:
 * shown = below × keep + add, before the light.
 */

interface PaintTextures {
  paint: MeshPaint;
  keep: THREE.DataTexture;
  add: THREE.DataTexture;
  /** The bytes are the viewport's own (else those of the painting, which films read too). */
  own: boolean;
}

/** The pictures on the graphics card, by mesh datablock, those used last at the end. */
const uploaded = new Map<string, PaintTextures>();
const KEPT = 48;

const meshOf = (p: MeshPaint) => p.key.slice(0, p.key.lastIndexOf(':'));

function texture(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = 4;
  t.onUpdate = () => (t.userData.sent = t.version);
  return t;
}

/** The textures of a painting; a new state of the same painting goes into the same ones. */
export function paintTextures(paint: MeshPaint): PaintTextures {
  const id = meshOf(paint);
  let t = uploaded.get(id);
  if (t) uploaded.delete(id);
  if (!t || t.paint.size !== paint.size) {
    t?.keep.dispose();
    t?.add.dispose();
    t = { paint, keep: texture(), add: texture(), own: false };
    fill(t, paint);
  } else if (t.paint !== paint) {
    // where the painting went on by a stroke, or back by one, only its texels change
    if (paint.step?.from === t.paint.key) drawTexels(t, paint.pixels(), paint.atlas(), paint.step.index);
    else fill(t, paint);
    t.paint = paint;
  }
  uploaded.set(id, t);
  for (const [old, o] of uploaded) {
    if (uploaded.size <= KEPT) break;
    o.keep.dispose();
    o.add.dispose();
    uploaded.delete(old);
  }
  return t;
}

function fill(t: PaintTextures, paint: MeshPaint): void {
  const { keep, add } = paint.pictures();
  t.paint = paint;
  t.own = false;
  for (const [to, from] of [
    [t.keep, keep],
    [t.add, add],
  ] as const) {
    const data = new Uint8Array(from.data.buffer, from.data.byteOffset, from.data.byteLength);
    to.clearUpdateRanges();
    to.image = { data, width: from.width, height: from.height };
    to.needsUpdate = true;
  }
}

/** Shows other colours at some covered texels (places in the atlas's lists): only their rows go to the card. */
function drawTexels(t: PaintTextures, p: PaintPixels, atlas: SurfaceAtlas, index: Int32Array): void {
  if (!index.length) return;
  if (!t.own) {
    for (const x of [t.keep, t.add]) x.image = { ...x.image, data: (x.image.data as Uint8Array).slice() };
    t.own = true;
  }
  const { size } = p;
  const table = byteTable();
  const { start, to } = bleedTargets(atlas);
  const low = new Int32Array(size).fill(size);
  const high = new Int32Array(size).fill(-1);
  const keep = t.keep.image.data as Uint8Array;
  const add = t.add.image.data as Uint8Array;
  const put = (texel: number, from: number) => {
    for (let k = 0; k < 3; k++) {
      keep[texel * 4 + k] = table[p.keep[from + k]];
      add[texel * 4 + k] = table[p.add[from + k]];
    }
    const y = Math.floor(texel / size);
    const x = texel - y * size;
    if (x < low[y]) low[y] = x;
    if (x > high[y]) high[y] = x;
  };
  for (const k of index) {
    const from = atlas.texels[k] * 3;
    put(atlas.texels[k], from);
    for (let i = start[k]; i < start[k + 1]; i++) put(to[i], from);
  }
  for (const x of [t.keep, t.add]) {
    // (a picture that waits to be sent whole takes these along)
    const whole = x.version > (x.userData.sent ?? -1) && !x.updateRanges.length;
    if (!whole)
      for (let y = 0; y < size; y++)
        if (high[y] >= 0) x.addUpdateRange((y * size + low[y]) * 4, (high[y] - low[y] + 1) * 4);
    x.needsUpdate = true;
  }
}

/** Told what of a painting is shown anew while a brush moves: places in the atlas's lists. */
export const paintListeners = new Set<
  (paint: MeshPaint, p: PaintPixels, atlas: SurfaceAtlas, index: Int32Array) => void
>();

/** What a brush has changed on a painting that is shown, before the document has it. */
export function showStroke(paint: MeshPaint, p: PaintPixels, atlas: SurfaceAtlas, index: Int32Array): void {
  drawTexels(paintTextures(paint), p, atlas, index);
  for (const f of paintListeners) f(paint, p, atlas, index);
}

const PAINT_ANCHOR = '#include <color_fragment>';

/** Puts the painting over the base colour, after textures and vertex colours. */
export function injectPaintShader(shader: ShaderSource): void {
  for (const [part, anchor] of [
    ['vertexShader', '#include <begin_vertex>'],
    ['fragmentShader', PAINT_ANCHOR],
  ] as const)
    if (!shader[part].includes(anchor)) throw new Error(`paint shader: anchor ${anchor} not found`);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec2 paintUv;\nvarying vec2 vPaintUv;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPaintUv = paintUv;');
  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      '#include <common>\nvarying vec2 vPaintUv;\nuniform sampler2D paintKeep;\nuniform sampler2D paintAdd;\nuniform float paintOn;',
    )
    .replace(
      PAINT_ANCHOR,
      `${PAINT_ANCHOR}
{
  // (rows from the top; below 0: a face with no place on the painting)
  vec2 paintAt = vec2(vPaintUv.x, 1.0 - vPaintUv.y);
  vec3 paintKept = texture2D(paintKeep, paintAt).rgb;
  vec3 paintAdded = texture2D(paintAdd, paintAt).rgb;
  if (paintOn > 0.5 && vPaintUv.x >= 0.0) diffuseColor.rgb = diffuseColor.rgb * paintKept + paintAdded;
}`,
    );
}

/** Makes a material show the painting of the geometry it is drawn on (`userData.paint`). */
export function installPaint(mat: THREE.Material): void {
  const keep = { value: null as THREE.Texture | null };
  const add = { value: null as THREE.Texture | null };
  const on = { value: 0 };
  const compile = mat.onBeforeCompile;
  const inner = mat.customProgramCacheKey;
  const before = mat.onBeforeRender;
  mat.onBeforeCompile = (shader, renderer) => {
    Object.assign(shader.uniforms, { paintKeep: keep, paintAdd: add, paintOn: on });
    injectPaintShader(shader);
    compile.call(mat, shader, renderer);
  };
  mat.customProgramCacheKey = () => `paint|${inner.call(mat)}`;
  mat.onBeforeRender = (renderer, scene, camera, geometry, object, group) => {
    before.call(mat, renderer, scene, camera, geometry, object, group);
    const paint = geometry.userData.paint as MeshPaint | undefined;
    const t = paint && paintTextures(paint);
    on.value = t ? 1 : 0;
    if (t) {
      keep.value = t.keep;
      add.value = t.add;
    }
  };
}
