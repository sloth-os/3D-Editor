import type { SceneDoc } from '../doc/scene-doc';
import type { MaterialData, TextureSlot } from '../doc/types';
import { materialUsers, metresPerUV } from './assign';
import { encodeJPEG } from './jpeg-encode';
import { TEXTURE_LIBRARY, type TextureKind } from './library';
import { makeTextureSet, type TextureSetOptions, type TextureStyle } from './texture-set';

/*
 * Generated textures in the project: made once, kept as JPEG images, and laid on materials in metres.
 */

/** A texture set as files. */
export interface TextureFiles {
  size: number;
  color: Uint8Array;
  normal: Uint8Array;
  packed: Uint8Array;
  metal: boolean;
  average: string;
  roughness: number;
}

export interface GenerateOptions extends TextureSetOptions {
  kind: TextureKind;
}

/** Sets made lately, by all that makes them what they are: dressing a second place costs nothing. */
const made = new Map<string, TextureFiles>();
const KEPT = 24;

export function textureFiles(o: GenerateOptions): TextureFiles {
  const colors = o.tint ? [] : (o.colors ?? []).map((c) => c?.toLowerCase() ?? '');
  const key = JSON.stringify([o.kind, o.style, o.seed, o.resolution, o.wear, colors, !!o.tint]);
  const hit = made.get(key);
  if (hit) {
    made.delete(key);
    made.set(key, hit);
    return hit;
  }
  const s = makeTextureSet(TEXTURE_LIBRARY[o.kind], o);
  const files: TextureFiles = {
    size: o.resolution,
    color: encodeJPEG(s.color, 90),
    normal: encodeJPEG(s.normal, 90),
    packed: encodeJPEG(s.packed, 86),
    metal: s.metal,
    average: s.average,
    roughness: s.roughness,
  };
  made.set(key, files);
  for (const k of made.keys()) {
    if (made.size <= KEPT) break;
    made.delete(k);
  }
  return files;
}

/** The image of the project with these bytes: the one that is there, else a new one. */
export function keepImage(
  doc: SceneDoc,
  name: string,
  file: { mime: string; width: number; height: number; bytes: Uint8Array },
): { id: string; there: boolean } {
  const { bytes } = file;
  const same = doc.listImages().find((i) => {
    if (i.width !== file.width || i.height !== file.height) return false;
    const b = doc.getImageBytes(i.id);
    return !!b && b.length === bytes.length && b.every((v, k) => v === bytes[k]);
  });
  if (same) return { id: same.id, there: true };
  const { mime, width, height } = file;
  return { id: doc.addImage({ name, mime, width, height, data: bytes }), there: false };
}

/** The images of a set in the project. */
export interface TextureImages {
  color: string;
  normal: string;
  packed: string;
}

export function keepTexture(doc: SceneDoc, name: string, f: TextureFiles): TextureImages & { added: number } {
  let added = 0;
  const keep = (bytes: Uint8Array, what: string) => {
    const r = keepImage(doc, `${name}${what}`, { mime: 'image/jpeg', width: f.size, height: f.size, bytes });
    if (!r.there) added += bytes.length;
    return r.id;
  };
  return {
    color: keep(f.color, ''),
    normal: keep(f.normal, ' Bumps'),
    packed: keep(f.packed, ' Shine'),
    added,
  };
}

/** How a generated texture lies: BOX, or by coordinates the mesh is given (or has). */
export type TextureLay = 'BOX' | 'GRAIN' | 'LEVEL' | 'UV';

export interface LayOptions {
  kind: TextureKind;
  images: TextureImages;
  files: Pick<TextureFiles, 'metal'>;
  lay: TextureLay;
  /** Metres of one repeat. */
  size: number;
  rotation?: number;
  offset?: [number, number];
  /** Height of the bumps against nature (1). */
  bumps?: number;
  /** The picture multiplies the material's own values (made with `tint`). */
  tint?: boolean;
  /** How much of the colour picture counts (with `tint`). */
  strength?: number;
}

/** The change of a material that puts a texture set on it. Procedural textures in its channels go. */
export function texturePatch(doc: SceneDoc, m: MaterialData, o: LayOptions): Partial<MaterialData> {
  const box = o.lay === 'BOX';
  const users = materialUsers(doc, m.id);
  const unit = box ? 1 : o.lay === 'UV' && users[0] ? (metresPerUV(doc, users[0]) ?? 1) : 1;
  const repeat = Math.round((unit / o.size) * 1e6) / 1e6;
  const slot = (image: string, strength = 1): TextureSlot => ({
    image,
    scale: [repeat, repeat],
    offset: [o.offset?.[0] ?? 0, o.offset?.[1] ?? 0],
    projection: box ? 'BOX' : 'UV',
    ...(o.rotation ? { rotation: o.rotation } : {}),
    ...(strength !== 1 ? { strength } : {}),
    ...(box ? { blend: TEXTURE_LIBRARY[o.kind].blend ?? 0.35 } : {}),
  });
  const textures: MaterialData['textures'] = { ...m.textures };
  textures.base_color = slot(o.images.color, o.tint ? (o.strength ?? 1) : 1);
  textures.normal = slot(o.images.normal, o.bumps ?? 1);
  textures.roughness = slot(o.images.packed);
  textures.occlusion = slot(o.images.packed);
  delete textures.metallic;
  const metal = o.files.metal && (!o.tint || m.metallic > 0);
  if (metal) textures.metallic = slot(o.images.packed);
  const patch: Partial<MaterialData> = { textures };
  if (!(m.normal_strength > 0)) patch.normal_strength = 1;
  if (!o.tint) {
    patch.base_color = [1, 1, 1, m.base_color[3] ?? 1];
    patch.roughness = 1;
    patch.metallic = metal ? 1 : 0;
  }
  return patch;
}

/** The name an image set is given. */
export const textureName = (kind: TextureKind, style: TextureStyle, tint: boolean): string =>
  `${TEXTURE_LIBRARY[kind].label}${style === 'NATURAL' ? ' (natural)' : ''}${tint ? ' Tint' : ''}`;
