import * as THREE from 'three';
import {
  MATERIAL_TEXTURE_CHANNELS,
  boxProjectionScale,
  buildRenderBuffers,
  meshBounds,
  orcoMesh,
  proceduralSurface,
  sceneOrcoDependencies,
  thrownPictures,
  type EvaluatedScene,
  type MaterialData,
  type MaterialMapChannel,
  type MeshData,
  type ProceduralSurface,
  type SceneDoc,
} from '@3d-editor/core';
import { installGround } from './ground';
import { installLightLinks } from './light-links';
import { installSunShadowOffset } from './sun-shadow';
import { installTransmissionLayer } from './transmission';
import {
  injectProceduralShader,
  proceduralProgramKey,
  proceduralUniformName,
  proceduralUniformValue,
} from './procedural-glsl';
import { injectSlotShader, needsSlotShader, slotProgramKey, slotReads, type SlotRead } from './slot-glsl';

let matcap: THREE.Texture | null = null;

/** Procedural studio matcap (soft key light from top-left, rim light) for Solid shading. */
export function studioMatcap(): THREE.Texture {
  if (matcap) return matcap;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(size, size);
    const light = new THREE.Vector3(-0.45, 0.6, 0.66).normalize();
    const fill = new THREE.Vector3(0.6, -0.2, 0.75).normalize();
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const nx = (x / (size - 1)) * 2 - 1;
        const ny = 1 - (y / (size - 1)) * 2;
        const r2 = nx * nx + ny * ny;
        const i = (y * size + x) * 4;
        if (r2 > 1) {
          img.data[i + 3] = 255;
          continue;
        }
        const n = new THREE.Vector3(nx, ny, Math.sqrt(1 - r2));
        const diff = Math.max(0, n.dot(light)) * 0.75 + Math.max(0, n.dot(fill)) * 0.25;
        const spec =
          Math.pow(
            Math.max(
              0,
              n
                .clone()
                .reflect(new THREE.Vector3(0, 0, 1))
                .negate()
                .dot(light),
            ),
            24,
          ) * 0.25;
        const rim = Math.pow(1 - n.z, 3) * 0.18;
        const v = Math.min(1, 0.16 + diff * 0.82 + spec + rim);
        const c = Math.round(Math.pow(v, 1 / 2.2) * 255);
        img.data[i] = c;
        img.data[i + 1] = c;
        img.data[i + 2] = c;
        img.data[i + 3] = 255;
      }
    ctx.putImageData(img, 0, 0);
  }
  matcap = new THREE.CanvasTexture(canvas);
  matcap.colorSpace = THREE.SRGBColorSpace;
  return matcap;
}

const DEFAULT_GREY = new THREE.Color(0.8, 0.8, 0.8);

export type ShadingKind = 'SOLID' | 'PBR';

/** Pictures of a movie that stay on the GPU: as many as screens that show it may be apart. */
const MOVING_KEPT = 16;
const movieRow = (imageId: string, srgb: boolean): string =>
  `${imageId.slice(0, imageId.lastIndexOf(':'))}:${srgb ? 's' : 'l'}`;
/** What is here of the moving pictures of a material: with the next of them it is built anew. '' without any. */
export const movieKey = (doc: SceneDoc, m: MaterialData | null, revision: number): string => {
  const moving = Object.values(m?.textures ?? {}).filter((t) => t?.moving);
  return moving.length
    ? `|moving ${revision} ${moving.map((t) => (t!.image && doc.getImageBytes(t!.image) ? 1 : 0)).join('')}`
    : '';
};

/** Image datablock → GPU texture cache (decoded asynchronously). */
export class TextureCache {
  private cache = new Map<
    string,
    { texture: THREE.Texture; bytes: Uint8Array; laid: Map<string, THREE.Texture>; loaded: boolean }
  >();
  private pending = new Set<Promise<void>>();
  /** The pictures of each movie that are ready, the last one at the end. */
  private moving = new Map<string, string[]>();
  /** Goes up when a picture of a movie is ready: what shows one is built anew. */
  movingRevision = 0;
  constructor(private readonly onLoaded: () => void) {}

  /**
   * An image's texture. With `lay` (repeats and offset) one that lies so: materials that lay the same
   * image differently share its picture, each with a texture of its own.
   */
  get(
    doc: SceneDoc,
    imageId: string,
    srgb: boolean,
    lay?: { scale: readonly number[]; offset: readonly number[] },
  ): THREE.Texture | null {
    const bytes = doc.getImageBytes(imageId);
    // until a picture of a movie is ready, the one before stands
    const row = imageId.startsWith('movie:') ? movieRow(imageId, srgb) : null;
    const before = row ? this.cache.get(this.moving.get(row)?.at(-1) ?? '') : undefined;
    if (!bytes) return before ? this.laid(before, lay) : null;
    const key = `${imageId}:${srgb ? 's' : 'l'}`;
    const hit = this.cache.get(key);
    if (hit && hit.bytes === bytes) return this.laid(hit.loaded || !before ? hit : before, lay);
    if (hit) for (const t of [hit.texture, ...hit.laid.values()]) t.dispose();
    const tex = new THREE.Texture();
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.flipY = false;
    const entry = { texture: tex, bytes, laid: new Map<string, THREE.Texture>(), loaded: false };
    this.cache.set(key, entry);
    const mime = doc.getImage(imageId)?.mime ?? 'image/png';
    const loading: Promise<void> = createImageBitmap(new Blob([bytes as BlobPart], { type: mime }), {
      imageOrientation: 'flipY',
    })
      .then((bmp) => {
        tex.image = bmp;
        entry.loaded = true;
        for (const t of [tex, ...entry.laid.values()]) t.needsUpdate = true;
        if (row) this.came(row, key);
        this.onLoaded();
      })
      .catch(() => undefined)
      .finally(() => this.pending.delete(loading));
    this.pending.add(loading);
    return this.laid(before ?? entry, lay);
  }

  /** A picture of a movie is ready; the ones longest past make room. */
  private came(row: string, key: string): void {
    const keys = this.moving.get(row) ?? [];
    keys.push(key);
    this.moving.set(row, keys);
    for (const old of keys.splice(0, Math.max(0, keys.length - MOVING_KEPT))) {
      const e = this.cache.get(old);
      this.cache.delete(old);
      if (e) for (const t of [e.texture, ...e.laid.values()]) t.dispose();
    }
    this.movingRevision++;
  }

  /**
   * Resolves once the images of all materials, and those that lamps throw, are decoded: a picture taken then
   * shows them. Null: they are.
   */
  ready(doc: SceneDoc): Promise<unknown> | null {
    for (const m of doc.listMaterials())
      for (const [channel, slot] of Object.entries(m.textures))
        if (slot && !slot.procedural && slot.image)
          this.get(doc, slot.image, channel === 'base_color' || channel === 'emission');
    for (const image of thrownPictures(doc)) this.get(doc, image, true);
    return this.pending.size ? Promise.all(this.pending) : null;
  }

  private laid(
    e: { texture: THREE.Texture; laid: Map<string, THREE.Texture>; loaded: boolean },
    lay: { scale: readonly number[]; offset: readonly number[] } | undefined,
  ): THREE.Texture {
    const key = lay ? [...lay.scale, ...lay.offset].join() : '1,1,0,0';
    if (key === '1,1,0,0') return e.texture;
    let t = e.laid.get(key);
    if (!t) {
      // (a clone shares the picture and its upload to the GPU)
      t = e.texture.clone();
      t.repeat.set(lay!.scale[0], lay!.scale[1]);
      t.offset.set(lay!.offset[0], lay!.offset[1]);
      if (e.loaded) t.needsUpdate = true;
      e.laid.set(key, t);
    }
    return t;
  }

  dispose(): void {
    for (const { texture, laid } of this.cache.values())
      for (const t of [texture, ...laid.values()]) t.dispose();
    this.cache.clear();
    this.moving.clear();
  }
}

/** Builds a three.js material for a material slot in the given shading mode. */
export function buildMaterial(
  m: MaterialData | null,
  kind: ShadingKind,
  doc: SceneDoc,
  textures: TextureCache,
  opts: {
    objectColor?: [number, number, number, number];
    vertexColors?: boolean;
    /** The mesh has normals of its own, which hold for both sides of its faces (leaves). */
    ownNormals?: boolean;
  } = {},
): THREE.Material {
  if (kind === 'SOLID') {
    const mat = new THREE.MeshMatcapMaterial({ matcap: studioMatcap() });
    // (without their picture ribbons of strands would be plain strips: the locks under them show alone)
    mat.visible = !m?.strands;
    if (m) mat.color.setRGB(m.base_color[0], m.base_color[1], m.base_color[2]);
    else mat.color.copy(DEFAULT_GREY);
    if (opts.objectColor && !m)
      mat.color.setRGB(opts.objectColor[0], opts.objectColor[1], opts.objectColor[2]);
    mat.vertexColors = !!opts.vertexColors;
    mat.side = m?.use_backface_culling ? THREE.FrontSide : THREE.DoubleSide;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = 1;
    mat.polygonOffsetUnits = 1;
    return mat;
  }
  const mat = new THREE.MeshPhysicalMaterial();
  // sun shadow normal offsets follow the map's texels along each face's slope (sun-shadow.ts)
  installSunShadowOffset(mat);
  installLightLinks(mat);
  installGround(mat);
  const d = m;
  if (!d) {
    mat.color.copy(DEFAULT_GREY);
    mat.roughness = 0.5;
    mat.side = THREE.DoubleSide;
    return mat;
  }
  mat.name = d.name;
  mat.color.setRGB(d.base_color[0], d.base_color[1], d.base_color[2]);
  mat.metalness = d.metallic;
  mat.roughness = d.roughness;
  mat.ior = d.ior;
  mat.transmission = d.transmission;
  // the object's size, set by SceneObjects (transmission.ts transmissionThickness)
  mat.thickness = 0;
  mat.emissive.setRGB(d.emission_color[0], d.emission_color[1], d.emission_color[2]);
  mat.emissiveIntensity = d.emission_strength;
  mat.clearcoat = d.coat_weight;
  mat.clearcoatRoughness = d.coat_roughness;
  mat.sheen = d.sheen_weight;
  mat.sheenColor.setRGB(d.sheen_tint[0], d.sheen_tint[1], d.sheen_tint[2]);
  const alpha = d.alpha * d.base_color[3];
  mat.opacity = alpha;
  // (an image whose format can be clear in places makes a blended material so)
  const cover = d.textures.alpha ?? d.textures.base_color;
  const clear = !!cover && !cover.procedural && doc.getImage(cover.image)?.mime !== 'image/jpeg';
  mat.transparent = d.blend_method === 'BLEND' && (alpha < 1 || clear);
  mat.alphaTest = d.blend_method === 'CLIP' ? d.alpha_threshold : 0;
  mat.depthWrite = !mat.transparent;
  mat.side = d.use_backface_culling ? THREE.FrontSide : THREE.DoubleSide;
  mat.vertexColors = !!opts.vertexColors;
  const tex = (ch: MaterialMapChannel, srgb: boolean) => {
    const slot = d.textures[ch];
    // procedural slots are evaluated in the shader (see installProcedural), and so are images that
    // three.js cannot lay as the film does (see installSlots)
    if (!slot || slot.procedural || needsSlotShader(slot, ch)) return null;
    return textures.get(doc, slot.image, srgb, {
      scale: [slot.scale?.[0] ?? 1, slot.scale?.[1] ?? 1],
      offset: [slot.offset?.[0] ?? 0, slot.offset?.[1] ?? 0],
    });
  };
  mat.map = tex('base_color', true);
  mat.roughnessMap = tex('roughness', false);
  mat.metalnessMap = tex('metallic', false);
  mat.normalMap = tex('normal', false);
  const bumps = d.normal_strength * (d.textures.normal?.strength ?? 1);
  if (mat.normalMap) mat.normalScale.set(bumps, bumps);
  mat.aoMap = tex('occlusion', false);
  if (mat.aoMap) mat.aoMapIntensity = d.textures.occlusion?.strength ?? 1;
  mat.emissiveMap = tex('emission', true);
  // a screen whose picture is on its way, or is that of another shot, glows a little instead of white
  if (d.textures.emission?.moving && !mat.emissiveMap) mat.emissive.setRGB(0.05, 0.07, 0.1);
  mat.alphaMap = tex('alpha', false);
  const surface = proceduralSurface(d);
  if (surface) installProcedural(mat, d, surface, doc);
  installSlots(mat, d, doc, textures);
  if (opts.ownNormals) installOwnNormals(mat);
  // glass and liquids seen through other glass refract their own layer picture (transmission.ts)
  if (mat.transmission > 0) installTransmissionLayer(mat, surface?.roughness ? 1 : mat.roughness);
  return mat;
}

type Box = { min: number[]; max: number[] };
const meshBoxes = new WeakMap<MeshData, Box | null>();
const geometryBoxes = new WeakMap<THREE.BufferGeometry, Box | null>();

/**
 * GENERATED texture space of the object being drawn: bounds of its base mesh from the document
 * (like the CPU renderers), else of the drawn (evaluated) geometry, e.g. for curves and text.
 */
function texSpaceOf(doc: SceneDoc, object: THREE.Object3D, geometry: THREE.BufferGeometry): Box | null {
  const id = (object.userData.instanceOf ?? object.userData.objectId) as string | undefined;
  const y = id ? doc.map('objects').get(id) : undefined;
  const meshId = y && y.get('type') === 'MESH' ? y.get('data') : null;
  const mesh = typeof meshId === 'string' ? doc.getMesh(meshId) : null;
  if (mesh) {
    let b = meshBoxes.get(mesh);
    if (b === undefined) meshBoxes.set(mesh, (b = meshBounds(mesh)));
    if (b) return b;
  }
  let g = geometryBoxes.get(geometry);
  if (g === undefined) {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const bb = geometry.boundingBox;
    g = bb && !bb.isEmpty() ? { min: bb.min.toArray(), max: bb.max.toArray() } : null;
    geometryBoxes.set(geometry, g);
  }
  return g;
}

const EVALUATED_SCENE = 'pfxEvaluatedScene';

/**
 * Publishes the evaluated scene on the three.js scene, where procedural materials look up the
 * undeformed (orco) positions of the objects they draw (see `viewportOrco`). Called on every sync.
 */
export function setProceduralScene(scene: THREE.Scene, ev: EvaluatedScene): void {
  scene.userData[EVALUATED_SCENE] = ev;
}

/** Undeformed positions per render vertex as an RGBA float texture (see `injectProceduralShader`). */
export interface OrcoTexture {
  texture: THREE.DataTexture;
  /** Texels per row (vertex i at (i mod width, i div width)). */
  width: number;
  /** Render vertices. */
  count: number;
}

/** Largest orco texture side (WebGL2 guarantees 2048). */
const ORCO_TEXTURE_SIZE = 2048;
/** Orco textures by orco mesh, least recently used first (disposed when evicted). */
const orcoTextures = new Map<MeshData, OrcoTexture | null>();
const ORCO_CACHE_SIZE = 32;

/** A direction in one float: its place on an octahedron in 4096 × 4096 steps (slot-glsl.ts unpacks it). */
export function packNormal(x: number, y: number, z: number): number {
  const s = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
  let u = x / s;
  let v = y / s;
  if (z < 0) [u, v] = [(1 - Math.abs(v)) * (u < 0 ? -1 : 1), (1 - Math.abs(u)) * (v < 0 ? -1 : 1)];
  return Math.round((u + 1) * 2047.5) * 4096 + Math.round((v + 1) * 2047.5);
}

/**
 * Orco texture of a mesh: its render-vertex positions (and packed normals) in the order `buildRenderBuffers` emits them,
 * which is also the vertex order of the deformed geometry built from the same topology. Null for
 * empty or too large meshes (more than 2048² render vertices).
 */
export function orcoTexture(orco: MeshData): OrcoTexture | null {
  const hit = orcoTextures.get(orco);
  if (hit !== undefined) {
    orcoTextures.delete(orco);
    orcoTextures.set(orco, hit);
    return hit;
  }
  const rb = buildRenderBuffers(orco);
  const count = rb.positions.length / 3;
  const width = Math.max(1, Math.min(ORCO_TEXTURE_SIZE, count));
  const height = Math.max(1, Math.ceil(count / width));
  let t: OrcoTexture | null = null;
  if (count > 0 && height <= ORCO_TEXTURE_SIZE) {
    const data = new Float32Array(width * height * 4);
    for (let i = 0; i < count; i++) {
      data[i * 4] = rb.positions[i * 3];
      data[i * 4 + 1] = rb.positions[i * 3 + 1];
      data[i * 4 + 2] = rb.positions[i * 3 + 2];
      data[i * 4 + 3] = packNormal(rb.normals[i * 3], rb.normals[i * 3 + 1], rb.normals[i * 3 + 2]);
    }
    const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
    texture.minFilter = THREE.NearestFilter;
    texture.magFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    t = { texture, width, count };
  }
  orcoTextures.set(orco, t);
  for (const [mesh, old] of orcoTextures) {
    if (orcoTextures.size <= ORCO_CACHE_SIZE) break;
    old?.texture.dispose();
    orcoTextures.delete(mesh);
  }
  return t;
}

/**
 * Orco texture of the object drawn with `geometry`, or null when its geometry is undeformed (or the
 * orco cannot be matched to it): GENERATED coordinates then use the vertex positions.
 */
export function viewportOrco(
  doc: Pick<SceneDoc, 'meshAttrVersion'>,
  scene: THREE.Object3D,
  object: THREE.Object3D,
  geometry: THREE.BufferGeometry,
): OrcoTexture | null {
  const ev = scene.userData[EVALUATED_SCENE] as EvaluatedScene | undefined;
  const id = (object.userData.instanceOf ?? object.userData.objectId) as string | undefined;
  const eo = ev && id ? ev.byId.get(id) : undefined;
  if (!ev || !eo?.mesh || !eo.baseMesh) return null;
  const meshId = eo.type === 'MESH' ? eo.data.data : null;
  const orco = orcoMesh({
    object: eo.data,
    base: eo.baseMesh,
    hasShapeKeys: !!meshId && doc.meshAttrVersion(meshId, 'shape_keys') !== 0,
    forRender: false,
    frame: ev.frame,
    objectMatrix: eo.worldMatrix,
    deps: sceneOrcoDependencies(ev),
  });
  if (!orco || orco === eo.mesh) return null;
  const t = orcoTexture(orco);
  return t && t.count === geometry.getAttribute('position')?.count ? t : null;
}

/**
 * Evaluates the material's procedural texture slots in the shader (procedural-glsl.ts): uniforms
 * hold the compiled textures, one shader program is shared by all materials with the same set of
 * procedural channels, and the GENERATED texture space (base mesh bounds) and undeformed positions
 * follow the object being drawn.
 */
function installProcedural(
  mat: THREE.MeshPhysicalMaterial,
  d: MaterialData,
  surface: ProceduralSurface,
  doc: SceneDoc,
): void {
  const channels = MATERIAL_TEXTURE_CHANNELS.filter((ch) => surface[ch]);
  const texMin = { value: new THREE.Vector3(0, 0, 0) };
  const texSize = { value: new THREE.Vector3(1, 1, 1) };
  const hasUv = { value: 1 };
  const orco = { value: null as THREE.Texture | null };
  const orcoWidth = { value: 0 };
  const uniforms: Record<string, { value: unknown }> = {
    pfxTexMin: texMin,
    pfxTexSize: texSize,
    pfxHasUv: hasUv,
    pfxBumpDistance: { value: surface.bump },
    pfxEmissionStrength: { value: Math.max(0, d.emission_strength) },
    pfxOrco: orco,
    pfxOrcoWidth: orcoWidth,
  };
  for (const ch of channels)
    uniforms[proceduralUniformName(ch)] = { value: proceduralUniformValue(surface[ch]!) };
  // the shader replaces the base colour; an alpha texture replaces the material alpha
  if (surface.base_color) mat.color.setRGB(1, 1, 1);
  const baseAlpha = surface.base_color
    ? Math.min(surface.base_color.colorA[3], surface.base_color.colorB[3])
    : 1;
  if (surface.alpha || baseAlpha < 1) {
    mat.opacity = d.base_color[3] * (surface.alpha ? 1 : d.alpha);
    mat.transparent = d.blend_method === 'BLEND';
    mat.depthWrite = !mat.transparent;
  }
  const key = proceduralProgramKey(channels);
  // before the sun shadow offset patch installed by buildMaterial
  const after = mat.onBeforeCompile;
  const inner = mat.customProgramCacheKey;
  mat.onBeforeCompile = (shader, renderer) => {
    Object.assign(shader.uniforms, uniforms);
    injectProceduralShader(shader, channels);
    after.call(mat, shader, renderer);
  };
  mat.customProgramCacheKey = () => `${key}|${inner.call(mat)}`;
  mat.onBeforeRender = (_renderer, scene, _camera, geometry, object) => {
    const b = texSpaceOf(doc, object, geometry);
    if (b) {
      texMin.value.set(b.min[0], b.min[1], b.min[2]);
      texSize.value.set(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
    }
    hasUv.value = geometry.getAttribute('uv') ? 1 : 0;
    if (surface.usesGenerated) {
      const t = viewportOrco(doc, scene, object, geometry);
      orco.value = t?.texture ?? null;
      orcoWidth.value = t?.width ?? 0;
    }
  };
}

/** What three.js does to a normal on the back of a face, and what leaves want instead. */
const FACING = /float faceDirection = gl_FrontFacing \? 1\.0 : - ?1\.0;/;

/** Lights both sides of a face by the normals of its mesh (`MeshData.normals`: leaves lit as the crown is). */
export function installOwnNormals(mat: THREE.MeshPhysicalMaterial): void {
  const compile = mat.onBeforeCompile;
  const inner = mat.customProgramCacheKey;
  mat.onBeforeCompile = (shader, renderer) => {
    compile.call(mat, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      THREE.ShaderChunk.normal_fragment_begin.replace(FACING, 'float faceDirection = 1.0;'),
    );
  };
  mat.customProgramCacheKey = () => `own-normals|${inner.call(mat)}`;
}

/**
 * Reads the image slots that three.js's maps cannot show (projected by BOX, turned, counting in part) in
 * the shader (slot-glsl.ts), with the undeformed surface and the stored scale of the object drawn.
 */
function installSlots(
  mat: THREE.MeshPhysicalMaterial,
  d: MaterialData,
  doc: SceneDoc,
  textures: TextureCache,
): void {
  const slots = (Object.keys(d.textures) as MaterialMapChannel[]).flatMap((channel) => {
    const slot = d.textures[channel];
    return slot && needsSlotShader(slot, channel) && doc.getImageBytes(slot.image) ? [{ channel, slot }] : [];
  });
  if (!slots.length) return;
  const reads: SlotRead[] = slotReads(slots);
  const scale = { value: new THREE.Vector3(1, 1, 1) };
  const orco = { value: null as THREE.Texture | null };
  const orcoWidth = { value: 0 };
  const uniforms: Record<string, { value: unknown }> = {
    slotScale: scale,
    slotOrco: orco,
    slotOrcoWidth: orcoWidth,
  };
  reads.forEach((r, i) => {
    uniforms[`slotMap${i}`] = { value: textures.get(doc, r.image, r.srgb) };
    uniforms[`slotU${i}`] = { value: r.rowU };
    uniforms[`slotV${i}`] = { value: r.rowV };
    uniforms[`slotTurn${i}`] = { value: r.turn };
    for (const u of r.uses)
      uniforms[`slotStrength_${u.channel}`] = {
        value: u.channel === 'normal' ? u.strength * d.normal_strength : u.strength,
      };
  });
  const box = reads.some((r) => r.turn[2] >= 0);
  const compile = mat.onBeforeCompile;
  const inner = mat.customProgramCacheKey;
  const before = mat.onBeforeRender;
  const key = slotProgramKey(reads);
  mat.onBeforeCompile = (shader, renderer) => {
    Object.assign(shader.uniforms, uniforms);
    injectSlotShader(shader, reads);
    compile.call(mat, shader, renderer);
  };
  mat.customProgramCacheKey = () => `${key}|${inner.call(mat)}`;
  mat.onBeforeRender = (renderer, scene, camera, geometry, object, group) => {
    before.call(mat, renderer, scene, camera, geometry, object, group);
    if (!box) return;
    const id = (object.userData.instanceOf ?? object.userData.objectId) as string | undefined;
    const data = id ? doc.getObject(id) : null;
    if (data) scale.value.fromArray(boxProjectionScale(doc, { id: data.id, data }));
    const t = viewportOrco(doc, scene, object, geometry);
    orco.value = t?.texture ?? null;
    orcoWidth.value = t?.width ?? 0;
  };
}

export function materialKey(
  m: MaterialData | null,
  kind: ShadingKind,
  vertexColors: boolean,
  imagesRev: number,
): string {
  return `${kind}|${vertexColors ? 1 : 0}|${imagesRev}|${m ? JSON.stringify(m) : 'none'}`;
}
