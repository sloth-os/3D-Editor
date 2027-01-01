import type { SceneDoc } from '../doc/scene-doc';
import type { MaterialData, TextureSlot } from '../doc/types';
import { encodePNG } from '../render/png';
import { keepImage } from './generated';
import { encodeJPEG } from './jpeg-encode';
import { LEAF_CELLS, LEAF_KINDS, LEAF_PARTS, makeLeafPicture, type LeafPictureOptions } from './leaves';

/*
 * The pictures of leaves in a project: made once, kept as files, and laid on materials whose meshes carry cards
 * with the places of the cut-outs (LEAF_CELLS). Colour and bumps are JPEG files, the cut-out is a PNG.
 */

export interface LeafFiles {
  width: number;
  height: number;
  color: Uint8Array;
  mask: Uint8Array;
  normal: Uint8Array;
  packed: Uint8Array;
  average: string;
  covered: [number, number, number];
}

const made = new Map<string, LeafFiles>();
const KEPT = 24;

export function leafFiles(o: LeafPictureOptions): LeafFiles {
  const key = JSON.stringify([
    o.species,
    o.season,
    o.seed,
    o.resolution,
    o.style,
    o.color?.toLowerCase() ?? '',
  ]);
  const hit = made.get(key);
  if (hit) {
    made.delete(key);
    made.set(key, hit);
    return hit;
  }
  const p = makeLeafPicture(o);
  const files: LeafFiles = {
    width: p.color.width,
    height: p.color.height,
    color: encodeJPEG(p.color, 88),
    mask: encodePNG(p.mask),
    normal: encodeJPEG(p.normal, 86),
    packed: encodeJPEG(p.packed, 80),
    average: p.average,
    covered: p.covered,
  };
  made.set(key, files);
  for (const k of made.keys()) {
    if (made.size <= KEPT) break;
    made.delete(k);
  }
  return files;
}

export interface LeafImages {
  color: string;
  mask: string;
  normal: string;
  packed: string;
}

/** The pictures in the project: those that are there, else new ones. `packed`: also how glossy the leaves are. */
export function keepLeaves(doc: SceneDoc, name: string, f: LeafFiles): LeafImages & { added: number } {
  let added = 0;
  const keep = (bytes: Uint8Array, what: string, mime = 'image/jpeg') => {
    const r = keepImage(doc, `${name}${what}`, { mime, width: f.width, height: f.height, bytes });
    if (!r.there) added += bytes.length;
    return r.id;
  };
  return {
    color: keep(f.color, ''),
    mask: keep(f.mask, ' Outline', 'image/png'),
    normal: keep(f.normal, ' Bumps'),
    packed: keep(f.packed, ' Shine'),
    added,
  };
}

/**
 * The change of a material that puts leaves on it: the picture shades its colour, its outline cuts it out. `part`:
 * the whole of a UV map shows one of the cut-outs (a single card).
 */
export function leafPatch(
  m: MaterialData,
  images: LeafImages,
  o: { bumps?: number; part?: (typeof LEAF_PARTS)[number] } = {},
): Partial<MaterialData> {
  const [u0, u1] = o.part ? LEAF_CELLS[LEAF_PARTS.indexOf(o.part)]! : [0, 1];
  const slot = (image: string, strength = 1): TextureSlot => ({
    image,
    scale: [u1 - u0, 1],
    offset: [u0, 0],
    projection: 'UV',
    ...(strength !== 1 ? { strength } : {}),
  });
  return {
    textures: {
      ...m.textures,
      base_color: slot(images.color),
      alpha: slot(images.mask),
      normal: slot(images.normal, o.bumps ?? 1),
      roughness: slot(images.packed),
    },
    roughness: 1,
    blend_method: 'CLIP',
    alpha_threshold: 0.5,
    ...(m.normal_strength > 0 ? {} : { normal_strength: 1 }),
  };
}

export const leafName = (
  o: Pick<LeafPictureOptions, 'species' | 'season' | 'style'>,
  tint: boolean,
): string =>
  `${LEAF_KINDS[o.species].label}${LEAF_KINDS[o.species].evergreen ? '' : ` ${o.season[0]}${o.season.slice(1).toLowerCase()}`}${o.style === 'NATURAL' ? ' (natural)' : ''}${tint ? ' Tint' : ''}`;
