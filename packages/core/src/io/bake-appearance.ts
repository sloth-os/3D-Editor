import type { MaterialData } from '../doc/types';
import type { RenderItem } from '../eval/renderables';
import { smartProject } from '../mesh/uv';
import { emptySelection } from '../mesh/selection';
import type { MeshData } from '../mesh/types';
import { describeUVs, usableForPaint } from '../mesh/uv-islands';
import { fillHoles } from '../paint/pixels';
import { facedUVs } from '../paint/mesh-paint';
import { flatUVs, surfaceAtlas } from '../paint/surface';
import { linearToSrgbByte } from '../render/color';
import type { PNGImage } from '../render/png';
import { SurfaceReader, inMapFrame, mapFrames, readTexels, type BakeDeps } from '../render/pathtrace/bake';
import type { Vec3 } from '../math/types';

/*
 * The whole look of a mesh as pictures on one UV map, for files that know nothing of pictures thrown on
 * from three sides (projection BOX) or of paint: every material of the mesh in the same pictures.
 */

/** What a material needs of the pictures; the rest it has as plain numbers. */
export interface LookChannels {
  color: boolean;
  /** Roughness in green, metallic in blue. */
  shine: boolean;
  normal: boolean;
  glow: boolean;
}

export interface BakedLook {
  baseColor?: PNGImage;
  metallicRoughness?: PNGImage;
  normal?: PNGImage;
  emissive?: PNGImage;
  /** What the glow picture is multiplied by. */
  glow: number;
  warnings: string[];
}

const pictured = (m: MaterialData | null, channel: string) => {
  const s = (
    m?.textures as Record<string, { image?: string | null; procedural?: unknown } | null> | undefined
  )?.[channel];
  return !!s && (!!s.image || !!s.procedural);
};

/** Whether a mesh can only be exported with its look baked: painted, or with pictures laid by BOX. */
export function needsLook(mesh: MeshData, materials: readonly (MaterialData | null)[]): boolean {
  if (!mesh.faces.length) return false;
  if (mesh.paint) return true;
  const used = new Set(mesh.faceMaterials);
  return materials.some(
    (m, i) =>
      used.has(i) &&
      Object.values(m?.textures ?? {}).some((s) => s?.image && !s.procedural && s.projection === 'BOX'),
  );
}

/** What each material of a mesh takes from the pictures. */
export function lookChannels(mesh: MeshData, m: MaterialData | null): LookChannels {
  return {
    color: !!mesh.paint || !!mesh.colors || pictured(m, 'base_color') || pictured(m, 'alpha'),
    shine: pictured(m, 'roughness') || pictured(m, 'metallic'),
    normal: pictured(m, 'normal'),
    glow: pictured(m, 'emission') && (m?.emission_strength ?? 0) > 0,
  };
}

/** The mesh with a map that has one place for every place of its surface: its own, its painting's, or a new one. */
export function lookMesh(mesh: MeshData): MeshData {
  const plain: MeshData = { ...mesh, colors: null, paint: undefined };
  if (mesh.paint && mesh.paint.uvs.every((x) => x >= 0))
    return { ...plain, uvs: facedUVs(mesh.faces, mesh.paint.uvs) };
  if (mesh.uvs && usableForPaint(describeUVs(mesh))) return plain;
  return {
    ...plain,
    uvs: smartProject({ ...plain, uvs: null }, emptySelection(), { islandMargin: 0.01 }).mesh.uvs,
  };
}

/** Bakes the look of `item` onto the UV map of `onto` (`lookMesh` of its mesh). */
export function bakeLook(item: RenderItem, onto: MeshData, size: number, deps: BakeDeps): BakedLook {
  const reader = new SurfaceReader([item], deps);
  const world = item.worldMatrix;
  const atlas = surfaceAtlas(
    onto,
    flatUVs(onto.uvs!),
    size,
    [0, 4, 8].map((k) => Math.hypot(world[k]!, world[k + 1]!, world[k + 2]!) || 1) as Vec3,
  );
  const needs = (item.materials.length ? item.materials : [null]).map((m) => lookChannels(item.mesh, m));
  const any = (k: keyof LookChannels) => needs.some((n) => n[k]);
  const blank = () => new Uint8ClampedArray(size * size * 4);
  const color = any('color') ? blank() : null;
  const alpha = color ? new Uint8Array(size * size) : null;
  const shine = any('shine') ? blank() : null;
  const normal = any('normal') ? blank() : null;
  const glow = any('glow') ? new Float32Array(size * size * 3) : null;
  const frames = normal ? mapFrames(atlas, onto, world) : null;
  let brightest = 0;
  const m: Vec3 = [0, 0, 1];
  const out: Vec3 = [0, 0, 1];
  // smooth normals without bumps, to measure the bumps against
  const plain = normal ? new Float32Array(atlas.texels.length * 3) : null;
  if (plain)
    readTexels(
      atlas,
      reader,
      item,
      (_texel, _s, at, _slot, k) => plain.set([at.nrmX, at.nrmY, at.nrmZ], k * 3),
      true,
    );
  readTexels(atlas, reader, item, (texel, s, at, _slot, k) => {
    const o = texel * 4;
    if (color) {
      color[o] = linearToSrgbByte(s.baseR);
      color[o + 1] = linearToSrgbByte(s.baseG);
      color[o + 2] = linearToSrgbByte(s.baseB);
      color[o + 3] = 255;
      alpha![texel] = Math.round(Math.min(1, Math.max(0, s.alpha)) * 255);
    }
    if (shine) {
      shine[o] = 255;
      shine[o + 1] = s.roughness * 255;
      shine[o + 2] = s.metallic * 255;
      shine[o + 3] = 255;
    }
    if (normal) {
      m[0] = at.nrmX;
      m[1] = at.nrmY;
      m[2] = at.nrmZ;
      inMapFrame(frames!, atlas.tri[k]!, plain![k * 3]!, plain![k * 3 + 1]!, plain![k * 3 + 2]!, m, out);
      for (let c = 0; c < 3; c++) normal[o + c] = (out[c]! * 0.5 + 0.5) * 255;
      normal[o + 3] = 255;
    }
    if (glow) {
      glow[texel * 3] = s.emitR;
      glow[texel * 3 + 1] = s.emitG;
      glow[texel * 3 + 2] = s.emitB;
      brightest = Math.max(brightest, s.emitR, s.emitG, s.emitB);
    }
  });
  const picture = (data: Uint8ClampedArray): PNGImage => {
    fillHoles(data, size);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    return { width: size, height: size, data };
  };
  const result: BakedLook = { glow: brightest, warnings: [...reader.warnings] };
  if (color) {
    result.baseColor = picture(color);
    for (const t of atlas.texels) color[t * 4 + 3] = alpha![t]!;
    for (let i = 0; i < atlas.bleedTo.length; i++)
      color[atlas.bleedTo[i]! * 4 + 3] = alpha![atlas.bleedFrom[i]!]!;
  }
  if (shine) result.metallicRoughness = picture(shine);
  if (normal) result.normal = picture(normal);
  if (glow && brightest > 0) {
    const g = blank();
    for (const t of atlas.texels) {
      for (let c = 0; c < 3; c++) g[t * 4 + c] = linearToSrgbByte(glow[t * 3 + c]! / brightest);
      g[t * 4 + 3] = 255;
    }
    result.emissive = picture(g);
  }
  return result;
}
