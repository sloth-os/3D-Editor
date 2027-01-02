import type { SceneDoc } from '../doc/scene-doc';
import type {
  LightPattern,
  MaterialData,
  MaterialMapChannel,
  ObjectData,
  TextureSlot,
  WorldSettings,
} from '../doc/types';
import { readImageInfo, sniffImageMime } from '../io/image-info';
import { RADIANCE_MIME, decodeRadiance } from '../io/radiance';
import type { Vec3 } from '../math/types';
import { MAX_IMAGE_PIXELS, decodeImage } from '../paint/decode';
import { linearToSrgb } from './color';
import type { SampledTexture } from './raster';
import type { MeshPaint } from '../paint/mesh-paint';

/*
 * Images as the renderers use them: decoded once per file (`TextureCache`), reduced to mip levels for
 * the rasterizer (`mipTexture`), and looked up through a material's slots (`surfaceMaps`,
 * `MapSampler`) with a filter as wide as the pixel is on the surface, so that a floor running to the
 * horizon neither crawls nor turns to mush.
 *
 * What the channels mean is the path tracer's reading of them (pathtrace/material.ts).
 */

/** sRGB byte → linear. */
export const SRGB_TO_LINEAR = new Float32Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});
const BYTE_TO_UNIT = new Float32Array(256).map((_, i) => i / 255);
/** Byte of a normal map → component −1 … 1. */
const BYTE_TO_SIGNED = new Float32Array(256).map((_, i) => (i / 255) * 2 - 1);

// ---------------------------------------------------------------- decoded files

/** The pixels of an image file and the mip levels made from them. */
interface Decoded {
  /** Null: the file cannot be decoded. */
  image: SampledTexture | null;
  mips: Map<string, MipTexture>;
  bytes: number;
  /** The render that used it last (`renderSerial`). */
  used: number;
  file: WeakRef<Uint8Array>;
}

/**
 * Decoded pixels and mip levels kept from render to render by their file's bytes (which the document
 * hands out as one unchanging object), so an animation decodes its textures once.
 */
const decoded = new WeakMap<Uint8Array, Decoded>();
const kept = new Set<Decoded>();
let keptBytes = 0;
/** What is kept at most; what the current render uses is never dropped for it. */
const KEPT_BYTES_MAX = 512 * 1024 * 1024;
let renderSerial = 0;

/** The pixels of a file, those of an .hdr file as they are in it (`encoding`). */
function pixelsOf(file: Uint8Array): SampledTexture | null {
  if (sniffImageMime(file) !== RADIANCE_MIME) return decodeImage(file);
  try {
    return decodeRadiance(file, MAX_IMAGE_PIXELS);
  } catch {
    return null;
  }
}

function decodedOf(file: Uint8Array): Decoded {
  let d = decoded.get(file);
  if (!d) {
    const image = pixelsOf(file);
    d = { image, mips: new Map(), bytes: 0, used: renderSerial, file: new WeakRef(file) };
    decoded.set(file, d);
    kept.add(d);
    account(d, image ? image.data.byteLength : 0);
  }
  if (d.used !== renderSerial) {
    // (a set keeps the order of insertion: the least recently used come first)
    d.used = renderSerial;
    kept.delete(d);
    kept.add(d);
  }
  return d;
}

function account(d: Decoded, bytes: number): void {
  d.bytes += bytes;
  keptBytes += bytes;
  if (keptBytes <= KEPT_BYTES_MAX) return;
  for (const o of kept) {
    if (keptBytes <= KEPT_BYTES_MAX) return;
    const file = o.file.deref();
    if (file && o.used === renderSerial) continue;
    kept.delete(o);
    keptBytes -= o.bytes;
    if (file) decoded.delete(file);
  }
}

/** Bytes of decoded pictures and mip levels kept for the next renders. */
export function decodedTextureBytes(): number {
  return keptBytes;
}

/** The world of the project, and what its film scenes and shots say of theirs. */
function worldsOf(doc: SceneDoc): (Partial<WorldSettings> | null)[] {
  const worlds: (Partial<WorldSettings> | null)[] = [doc.getWorld()];
  for (const scene of Object.values(doc.getFilm().scenes)) worlds.push(scene.world);
  for (const id of doc.shotFilmIds()) worlds.push(doc.getShotFilm(id).world);
  return worlds;
}

/** The pictures that the suns of these worlds shine through (`WorldSettings.sun_pattern`; image ids). */
export function sunPictures(doc: SceneDoc): Set<string> {
  return new Set(worldsOf(doc).flatMap((w) => pictureOf(w?.sun_pattern) ?? []));
}

const pictureOf = (p: LightPattern | null | undefined): string | null =>
  (p?.kind === 'IMAGE' && p.image) || null;

/** The pictures that lamps and suns throw (image ids). */
export function thrownPictures(doc: SceneDoc): Set<string> {
  const out = sunPictures(doc);
  for (const light of doc.listLights()) {
    const image = pictureOf(light.pattern);
    if (image) out.add(image);
  }
  return out;
}

/** The pictures that stand behind and light the project, its film scenes and its shots (image ids). */
export function worldPictures(doc: SceneDoc): Set<string> {
  const worlds = worldsOf(doc);
  const out = new Set<string>();
  if (worlds.some((w) => w?.environment === 'IMAGE'))
    for (const w of worlds) if (w?.environment_image) out.add(w.environment_image);
  return out;
}

/**
 * What the pictures of a document's materials and of its world take while it is drawn (bytes), by the sizes
 * their files state: 4 per pixel, and a third of that for each kind of mip levels made from them. A project
 * without `usesMaterialMaps` has only its PNG base colours decoded (`maps` false; film pictures draw all maps
 * of any project). `seen`: the objects of one shot. What it does not use of the rest stays for the next
 * renders only as far as there is room, `KEPT_BYTES_MAX` in all.
 */
export function estimateTextureBytes(
  doc: SceneDoc,
  opts: { maps?: boolean; seen?: (o: ObjectData) => boolean } = {},
): number {
  const { seen } = opts;
  const maps = opts.maps ?? usesMaterialMaps(doc);
  const skies = worldPictures(doc);
  const slots = seen
    ? new Set(
        doc
          .listObjects()
          .filter(seen)
          .flatMap((o) => o.material_slots),
      )
    : null;
  const all = materialPictureBytes(doc, doc.listMaterials(), skies, maps);
  if (!slots) return all;
  const used = materialPictureBytes(
    doc,
    doc.listMaterials().filter((m) => slots.has(m.id)),
    skies,
    maps,
  );
  return Math.max(used, Math.min(all, KEPT_BYTES_MAX));
}

function materialPictureBytes(
  doc: SceneDoc,
  materials: readonly MaterialData[],
  skies: ReadonlySet<string>,
  maps: boolean,
): number {
  /** What each picture is reduced for; none: only its pixels are kept. */
  const uses = new Map<string, Set<string>>();
  const add = (image: string, use: string | null) => {
    const list = uses.get(image) ?? new Set();
    if (use) list.add(use);
    uses.set(image, list);
  };
  for (const sky of skies) add(sky, null);
  const thrown = thrownPictures(doc);
  for (const image of thrown) add(image, 'colour');
  for (const m of materials)
    for (const [channel, s] of Object.entries(m.textures ?? {}) as [MaterialMapChannel, TextureSlot][]) {
      if (!s?.image || (s.procedural && typeof s.procedural === 'object')) continue;
      if (!maps) {
        if (channel === 'base_color') add(s.image, null);
        continue;
      }
      const colour = channel === 'base_color' || channel === 'emission';
      const cut = channel === 'base_color' || channel === 'alpha' ? `:${m.blend_method}` : '';
      const at = cut && m.blend_method === 'CLIP' ? `:${m.alpha_threshold}` : '';
      add(s.image, (colour ? 'colour' : channel === 'normal' ? channel : 'data') + cut + at);
    }
  let bytes = 0;
  // of a moving picture two at most are open at a time: with motion blur, where one goes over into the next
  for (const m of materials)
    for (const s of Object.values(m.textures ?? {}) as TextureSlot[]) {
      if (!s?.moving) continue;
      const movie = s.moving.movie ? doc.getMovie(s.moving.movie) : null;
      bytes += Math.ceil((movie ? movie.width * movie.height : 640 * 640) * 4 * (4 / 3) * 2);
    }
  for (const [image, list] of uses) {
    const file = doc.getImageBytes(image);
    const info = file && readImageInfo(file);
    const drawn =
      info?.mime === 'image/png' ||
      (info?.mime === 'image/jpeg' && (maps || skies.has(image) || thrown.has(image))) ||
      (info?.mime === RADIANCE_MIME && skies.has(image));
    if (!info || !drawn) continue;
    const pixels = info.width * info.height;
    if (pixels <= MAX_IMAGE_PIXELS) bytes += Math.ceil(pixels * 4 * (1 + list.size / 3));
  }
  return bytes;
}

/** Drops the pictures of files nobody holds any more: those of closed projects. */
function dropForgotten(): void {
  for (const d of kept) {
    if (d.file.deref()) continue;
    kept.delete(d);
    keptBytes -= d.bytes;
  }
}

/** Drops the decoded pictures (the next render decodes what it needs again). */
export function releaseTextures(): void {
  for (const d of kept) {
    const file = d.file.deref();
    if (file) decoded.delete(file);
  }
  kept.clear();
  keptBytes = 0;
}

/**
 * Whether a project's materials say where an image's coordinates come from (`TextureSlot.projection`),
 * as `texture.assign` writes it. Such projects have their JPEG files and all their maps drawn by every
 * renderer; in others, which were made before there was a decoder for JPEG and a reader for the maps
 * here, the plain rasterizer goes on drawing PNG base colours only and their pictures stay the same.
 */
export function usesMaterialMaps(doc: SceneDoc): boolean {
  return doc
    .listMaterials()
    .some((m) => Object.values(m.textures ?? {}).some((s) => !!s && s.projection !== undefined));
}

/** The decoded images of a document for one render. */
export class TextureCache {
  private readonly means = new Map<string, Vec3 | null>();
  private jpeg: boolean | undefined;

  /** `jpeg`: also decode JPEG files (default: when the project asks for it, see `usesMaterialMaps`). */
  constructor(
    private readonly doc: SceneDoc,
    opts: { jpeg?: boolean } = {},
  ) {
    this.jpeg = opts.jpeg;
    renderSerial++;
    dropForgotten();
  }

  private entry(imageId: string | undefined): Decoded | null {
    const file = imageId ? this.doc.getImageBytes(imageId) : null;
    if (!file) return null;
    const mime = sniffImageMime(file);
    // (the full range of light is for the world: no material can show it)
    if (mime === RADIANCE_MIME) return null;
    if (mime !== 'image/png') {
      this.jpeg ??= usesMaterialMaps(this.doc);
      if (!this.jpeg) return null;
    }
    const d = decodedOf(file);
    return d.image ? d : null;
  }

  /** The pixels of an image, or null when there is none or it cannot be decoded. */
  get(imageId: string | undefined): SampledTexture | null {
    return this.entry(imageId)?.image ?? null;
  }

  /** The picture of the world: PNG, JPEG or .hdr (`encoding`), or null like `get`. */
  panorama(imageId: string | null | undefined): SampledTexture | null {
    const file = imageId ? this.doc.getImageBytes(imageId) : null;
    return file && decodedOf(file).image;
  }

  /** Whether an image has no clear parts by its kind of file. */
  solid(imageId: string): boolean {
    const file = this.doc.getImageBytes(imageId);
    return !!file && sniffImageMime(file) === 'image/jpeg';
  }

  /** The image with its mip levels for `use`. */
  mips(imageId: string | undefined, use: MipUse, threshold = 0.5): MipTexture | null {
    const d = this.entry(imageId);
    return d && this.levels(d, use, threshold);
  }

  /** A picture that a lamp throws (PNG or JPEG, whatever the materials of the project may show), or null. */
  thrown(imageId: string): MipTexture | null {
    const file = this.doc.getImageBytes(imageId);
    const d = file && sniffImageMime(file) !== RADIANCE_MIME ? decodedOf(file) : null;
    return d?.image ? this.levels(d, 'colour') : null;
  }

  private levels(d: Decoded, use: MipUse, threshold = 0.5): MipTexture {
    const cut = use === 'cutout' || use === 'mask';
    const at = cut ? Math.min(0.95, Math.max(0.05, threshold)) : 0.5;
    const key = cut ? `${use}:${at.toFixed(3)}` : use;
    let m = d.mips.get(key);
    if (!m) {
      m = mipTexture(d.image!, use, at);
      d.mips.set(key, m);
      account(
        d,
        m.levels.reduce((n, l, i) => n + (i ? l.data.byteLength : 0), 0),
      );
    }
    return m;
  }

  /** The mean linear colour of an image (every image under MEAN_SAMPLES pixels, else a grid of them), or null. */
  mean(imageId: string | undefined): Vec3 | null {
    if (!imageId) return null;
    let m = this.means.get(imageId);
    if (m === undefined) {
      const t = this.get(imageId);
      m = t ? meanLinearColour(t) : null;
      this.means.set(imageId, m);
    }
    return m;
  }
}

/** How many pixels of an image TextureCache.mean averages at most. */
const MEAN_SAMPLES = 65536;

/** The mean linear colour of an image's pixels, weighted by alpha (a grid of at most MEAN_SAMPLES). */
function meanLinearColour(t: SampledTexture): Vec3 | null {
  const step = Math.max(1, Math.ceil(Math.sqrt((t.width * t.height) / MEAN_SAMPLES)));
  let r = 0;
  let g = 0;
  let b = 0;
  let w = 0;
  for (let y = 0; y < t.height; y += step)
    for (let x = 0; x < t.width; x += step) {
      const i = (y * t.width + x) * 4;
      const a = t.data[i + 3]! / 255;
      r += SRGB_TO_LINEAR[t.data[i]!]! * a;
      g += SRGB_TO_LINEAR[t.data[i + 1]!]! * a;
      b += SRGB_TO_LINEAR[t.data[i + 2]!]! * a;
      w += a;
    }
  return w > 0 ? [r / w, g / w, b / w] : null;
}

// ---------------------------------------------------------------- mip levels

/**
 * What an image is reduced for: 'colour' (averaged in linear light), 'cutout' and 'blend' (colour whose
 * alpha shows; colours weigh by their alpha, and a cutout keeps the share of its area above the
 * threshold, so that leaves do not thin out with distance), 'mask' (the same for a separate alpha map,
 * in green), 'data' (roughness, metallic, occlusion) and 'normal' (directions; the bumps that average
 * away are kept as their spread, in alpha, and make the surface rougher instead).
 */
export type MipUse = 'colour' | 'cutout' | 'blend' | 'mask' | 'data' | 'normal';

export interface MipLevel {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  /** The same bytes, a pixel at a time (red lowest). */
  pixels: Uint32Array;
}

function mipLevel(width: number, height: number, data: Uint8ClampedArray): MipLevel {
  // (every machine this runs on is little-endian; a view needs an aligned start)
  const aligned = data.byteOffset % 4 === 0 ? data : data.slice();
  const pixels = new Uint32Array(aligned.buffer, aligned.byteOffset, width * height);
  return { width, height, data, pixels };
}

/** An image and its reductions, each half as large as the one before, down to one pixel. */
export interface MipTexture {
  use: MipUse;
  levels: MipLevel[];
  /** Bytes → values: linear light, 0 … 1 or −1 … 1. */
  table: Float32Array;
  /** Colours are weighed by their alpha (cutout and blended pictures). */
  weighted: boolean;
}

/** Linear value (steps of 1/65535) → sRGB byte. */
let toSrgbByte: Uint8Array | null = null;
function srgbByteTable(): Uint8Array {
  if (!toSrgbByte) {
    toSrgbByte = new Uint8Array(65536);
    for (let i = 0; i < 65536; i++) toSrgbByte[i] = Math.round(linearToSrgb(i / 65535) * 255);
  }
  return toSrgbByte;
}

/** The pixels of a side of `n` that each of the `m` pixels of the next level covers, and their shares. */
function boxTaps(n: number, m: number): { taps: number; at: Int32Array; share: Float64Array } {
  const taps = n === m ? 1 : n === 2 * m ? 2 : 3;
  const at = new Int32Array(m * taps);
  const share = new Float64Array(m * taps);
  const size = n / m;
  for (let i = 0; i < m; i++) {
    const from = i * size;
    const first = Math.floor(from + 1e-9);
    for (let k = 0; k < taps; k++) {
      const p = first + k;
      const w = Math.min(from + size, p + 1) - Math.max(from, p);
      at[i * taps + k] = Math.min(n - 1, p);
      share[i * taps + k] = Math.max(0, w) / size;
    }
  }
  return { taps, at, share };
}

/** The mip levels of an image for a use; level 0 is the image's own pixels. */
export function mipTexture(img: SampledTexture, use: MipUse, threshold = 0.5): MipTexture {
  const srgb = use === 'colour' || use === 'cutout' || use === 'blend';
  const table = srgb ? SRGB_TO_LINEAR : use === 'normal' ? BYTE_TO_SIGNED : BYTE_TO_UNIT;
  const weighted = (use === 'cutout' || use === 'blend') && hasAlpha(img);
  const levels: MipLevel[] = [mipLevel(img.width, img.height, img.data)];
  const channel = use === 'cutout' ? 3 : 1;
  const keepArea = (use === 'cutout' && weighted) || use === 'mask';
  const area = keepArea ? shareAbove(img, channel, threshold) : 0;
  // (the area is restored on copies: a level is reduced from the plain averages before it)
  let from = levels[0]!;
  while (from.width > 1 || from.height > 1) {
    const next = halve(from, use, table, weighted, levels.length === 1);
    levels.push(keepArea ? restoreArea(next, channel, threshold, area) : next);
    from = next;
  }
  return { use, levels, table, weighted };
}

function hasAlpha(img: SampledTexture): boolean {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) return true;
  return false;
}

function halve(src: MipLevel, use: MipUse, table: Float32Array, weighted: boolean, first: boolean): MipLevel {
  const width = Math.max(1, src.width >> 1);
  const height = Math.max(1, src.height >> 1);
  const X = boxTaps(src.width, width);
  const Y = boxTaps(src.height, height);
  const s = src.data;
  const out = new Uint8ClampedArray(width * height * 4);
  const srgb = table === SRGB_TO_LINEAR ? srgbByteTable() : null;
  const normal = use === 'normal';
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let sum = 0;
      for (let j = 0; j < Y.taps; j++) {
        const row = Y.at[y * Y.taps + j]! * src.width;
        const wy = Y.share[y * Y.taps + j]!;
        for (let i = 0; i < X.taps; i++) {
          const p = (row + X.at[x * X.taps + i]!) * 4;
          const w = wy * X.share[x * X.taps + i]!;
          const pa = s[p + 3]!;
          let k = w;
          if (weighted) k *= pa;
          else if (normal) {
            // a direction of length 1, shortened by the spread kept with it
            const nx = table[s[p]!]!;
            const ny = table[s[p + 1]!]!;
            const nz = table[s[p + 2]!]!;
            const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
            const e = first ? 0 : pa / 255;
            k *= (1 - e * e) / l;
          }
          r += table[s[p]!]! * k;
          g += table[s[p + 1]!]! * k;
          b += table[s[p + 2]!]! * k;
          a += pa * w;
          sum += k;
        }
      }
      const o = (y * width + x) * 4;
      if (normal) {
        const l = Math.sqrt(r * r + g * g + b * b);
        const n = l > 1e-6 ? 127.5 / l : 0;
        out[o] = 127.5 + r * n;
        out[o + 1] = 127.5 + g * n;
        out[o + 2] = l > 1e-6 ? 127.5 + b * n : 255;
        out[o + 3] = Math.sqrt(Math.max(0, 1 - l)) * 255;
        continue;
      }
      if (weighted && sum > 0) {
        r /= sum;
        g /= sum;
        b /= sum;
      }
      if (srgb) {
        out[o] = srgb[Math.min(65535, (r * 65535 + 0.5) | 0)]!;
        out[o + 1] = srgb[Math.min(65535, (g * 65535 + 0.5) | 0)]!;
        out[o + 2] = srgb[Math.min(65535, (b * 65535 + 0.5) | 0)]!;
      } else {
        out[o] = r * 255;
        out[o + 1] = g * 255;
        out[o + 2] = b * 255;
      }
      out[o + 3] = a;
    }
  return mipLevel(width, height, out);
}

/** The share of an image's pixels whose channel reaches `threshold`. */
function shareAbove(img: SampledTexture, channel: number, threshold: number): number {
  const d = img.data;
  const t = threshold * 255;
  let n = 0;
  for (let i = channel; i < d.length; i += 4) if (d[i]! >= t) n++;
  return n / (d.length / 4);
}

/** A level with its alpha scaled so that the share `area` of it reaches the threshold again. */
function restoreArea(level: MipLevel, channel: number, threshold: number, area: number): MipLevel {
  const count = new Uint32Array(256);
  const d = level.data;
  for (let i = channel; i < d.length; i += 4) count[d[i]!]!++;
  const want = area * (d.length / 4);
  let above = 0;
  let v = 255;
  for (; v > 0; v--) {
    above += count[v]!;
    if (above >= want) break;
  }
  // (a level of a few pixels has no meaningful share any more: it keeps its average)
  if (v < 1 || d.length < 64) return level;
  const scale = Math.min(4, Math.max(0.25, (threshold * 255) / v));
  if (Math.abs(scale - 1) < 0.02) return level;
  const data = new Uint8ClampedArray(d);
  for (let i = channel; i < d.length; i += 4) data[i] = d[i]! * scale;
  return mipLevel(level.width, level.height, data);
}

// ---------------------------------------------------------------- a material's maps

const fin = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** How a slot lays its image on the surface: image coordinates = (a·u + b·v + ox, c·u + d·v + oy). */
export interface SlotMapping {
  a: number;
  b: number;
  c: number;
  d: number;
  ox: number;
  oy: number;
  /** The rotation of the slot (a normal map's directions turn with it). */
  cos: number;
  sin: number;
  box: boolean;
  /** BOX: softness 0 … 1 of the change from side to side. */
  blend: number;
  strength: number;
}

/** The mapping of a texture slot with its defaults. */
export function slotMapping(s: TextureSlot, channel: MaterialMapChannel): SlotMapping {
  const sx = fin(s.scale?.[0], 1);
  const sy = fin(s.scale?.[1], 1);
  const r = fin(s.rotation, 0);
  const cos = r ? Math.cos(r) : 1;
  const sin = r ? Math.sin(r) : 0;
  return {
    a: sx * cos,
    b: r ? sx * sin : 0,
    c: r ? -sy * sin : 0,
    d: sy * cos,
    ox: fin(s.offset?.[0], 0),
    oy: fin(s.offset?.[1], 0),
    cos,
    sin,
    box: s.projection === 'BOX',
    blend: Math.min(1, Math.max(0, fin(s.blend, 0.25))),
    strength: Math.min(channel === 'normal' ? 10 : 1, Math.max(0, fin(s.strength, 1))),
  };
}

/**
 * The shares of the three sides of a BOX projection where the undeformed surface looks along (nx, ny, nz):
 * the side it faces most, and with `blend` the others as far as they come near it.
 */
export function boxShares(nx: number, ny: number, nz: number, blend: number, out: Float64Array): void {
  const x = Math.abs(nx);
  const y = Math.abs(ny);
  const z = Math.abs(nz);
  const m = Math.max(x, y, z);
  if (!(m > 0)) {
    out[0] = out[1] = 0;
    out[2] = 1;
    return;
  }
  const cut = m * (1 - Math.max(1e-3, blend));
  const a = Math.max(0, x - cut);
  const b = Math.max(0, y - cut);
  const c = Math.max(0, z - cut);
  const s = 1 / (a + b + c);
  out[0] = a * s;
  out[1] = b * s;
  out[2] = c * s;
}

/**
 * The normals of an undeformed surface per render vertex (what a BOX projection chooses its sides by):
 * the triangles' normals around each vertex, by their area; hard edges stay hard, since the render
 * vertices are split there.
 */
export function undeformedNormals(indices: ArrayLike<number>, positions: ArrayLike<number>): Float32Array {
  const out = new Float32Array(positions.length);
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t]! * 3;
    const b = indices[t + 1]! * 3;
    const c = indices[t + 2]! * 3;
    const ux = positions[b]! - positions[a]!;
    const uy = positions[b + 1]! - positions[a + 1]!;
    const uz = positions[b + 2]! - positions[a + 2]!;
    const vx = positions[c]! - positions[a]!;
    const vy = positions[c + 1]! - positions[a + 1]!;
    const vz = positions[c + 2]! - positions[a + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      out[v]! += nx;
      out[v + 1]! += ny;
      out[v + 2]! += nz;
    }
  }
  return out;
}

/** An image of a material with the way it lies on the surface. */
export interface SurfaceMap extends SlotMapping {
  mip: MipTexture;
  /** The one channel that is read (0 red, 1 green, 2 blue), or −1: the colour. */
  channel: number;
  /** Maps of one material with equal numbers lie alike and are equally large: they share footprints. */
  group: number;
}

/** The image maps of a material for the rasterizer (its procedural channels are left out). */
export interface SurfaceMaps {
  base: SurfaceMap | null;
  metallic: SurfaceMap | null;
  roughness: SurfaceMap | null;
  normal: SurfaceMap | null;
  emission: SurfaceMap | null;
  alpha: SurfaceMap | null;
  occlusion: SurfaceMap | null;
  /** The material's normal strength × the slot's. */
  normalStrength: number;
  /** Some map is projected by BOX (undeformed positions and normals are needed). */
  box: boolean;
  /** Some map reads the mesh's UV map. */
  uv: boolean;
  /** The softest BOX blend of the maps. */
  blend: number;
  /** Object scale the BOX coordinates are multiplied by. */
  boxScale: Vec3;
}

/**
 * The image maps of a material, or null when it has none that can be drawn. `on.hasUV`: whether the
 * mesh has a UV map (without one, only BOX slots show); `blend` 0 opaque, 1 alpha clip, 2 alpha blend.
 */
export function surfaceMaps(
  m: MaterialData,
  textures: TextureCache,
  on: { hasUV: boolean; boxScale: () => Vec3 },
  blend: number,
): SurfaceMaps | null {
  const groups: SurfaceMap[] = [];
  const get = (channel: MaterialMapChannel, use: MipUse, only = -1): SurfaceMap | null => {
    const s = m.textures?.[channel];
    if (!s || !s.image || (s.procedural && typeof s.procedural === 'object')) return null;
    if (!on.hasUV && s.projection !== 'BOX') return null;
    const map = slotMapping(s, channel);
    if (!(map.strength > 0)) return null;
    const mip = textures.mips(s.image, use, m.alpha_threshold ?? 0.5);
    if (!mip) return null;
    const out: SurfaceMap = { ...map, mip, channel: only, group: 0 };
    const at = groups.findIndex((g) => sameLay(g, out));
    out.group = at >= 0 ? at : groups.push(out) - 1;
    return out;
  };
  // (where another picture cuts it out, a file without alpha need not be asked at every sample)
  const cut = m.textures?.alpha?.image && m.textures.base_color?.image;
  const plain = cut ? textures.solid(m.textures!.base_color!.image) : false;
  const out: SurfaceMaps = {
    base: get('base_color', plain || !blend ? 'colour' : blend === 1 ? 'cutout' : 'blend'),
    metallic: get('metallic', 'data', 2),
    roughness: get('roughness', 'data', 1),
    normal: (m.normal_strength ?? 1) > 0 ? get('normal', 'normal') : null,
    emission: (m.emission_strength ?? 0) > 0 ? get('emission', 'colour') : null,
    // (hair gets paler with distance; what is cut out keeps its area)
    alpha: blend ? get('alpha', blend === 1 && !m.strands ? 'mask' : 'data', 1) : null,
    occlusion: get('occlusion', 'data', 0),
    normalStrength: 0,
    box: false,
    uv: false,
    blend: 0,
    boxScale: [1, 1, 1],
  };
  const all = [out.base, out.metallic, out.roughness, out.normal, out.emission, out.alpha, out.occlusion];
  if (!all.some((x) => x)) return null;
  out.normalStrength = Math.max(0, fin(m.normal_strength, 1)) * (out.normal?.strength ?? 0);
  out.box = all.some((x) => x?.box);
  out.uv = all.some((x) => x && !x.box);
  out.blend = Math.max(0, ...all.map((x) => (x?.box ? x.blend : 0)));
  if (out.box) out.boxScale = on.boxScale();
  return out;
}

const paintings = new WeakMap<MeshPaint, SurfaceMaps>();

/** The painting of a mesh for `MapSampler`: what it keeps of the colour below as `base`, what it adds as `emission`. */
export function paintMaps(paint: MeshPaint): SurfaceMaps {
  let out = paintings.get(paint);
  if (out) return out;
  const { keep, add } = paint.pictures();
  const map = (picture: SampledTexture): SurfaceMap => ({
    ...{ a: 1, b: 0, c: 0, d: 1, ox: 0, oy: 0, cos: 1, sin: 0 },
    ...{ box: false, blend: 0, strength: 1, channel: -1, group: 0 },
    mip: mipTexture(picture, 'colour'),
  });
  out = {
    ...{ base: map(keep), emission: map(add) },
    ...{ metallic: null, roughness: null, normal: null, alpha: null, occlusion: null },
    ...{ normalStrength: 0, box: false, uv: true, blend: 0, boxScale: [1, 1, 1] },
  };
  paintings.set(paint, out);
  return out;
}

function sameLay(a: SurfaceMap, b: SurfaceMap): boolean {
  const p = a.mip.levels[0]!;
  const q = b.mip.levels[0]!;
  return (
    p.width === q.width &&
    p.height === q.height &&
    a.box === b.box &&
    a.a === b.a &&
    a.b === b.b &&
    a.c === b.c &&
    a.d === b.d &&
    a.ox === b.ox &&
    a.oy === b.oy
  );
}

/** The least value of a roughness map (green), read from a small level: 1 without a map. */
export function leastOf(map: SurfaceMap | null | undefined): number {
  if (!map) return 1;
  const level = map.mip.levels.find((l) => l.width * l.height <= 256) ?? map.mip.levels.at(-1)!;
  let least = 255;
  for (let i = 1; i < level.data.length; i += 4) if (level.data[i]! < least) least = level.data[i]!;
  return 1 + (least / 255 - 1) * map.strength;
}

/**
 * What the undeformed positions of an object are multiplied by for a BOX projection: the scale stored
 * in the document, so that a wall made of a stretched cube shows the same grain as the beam beside it,
 * while an animated scale takes the picture with it.
 */
export function boxProjectionScale(
  doc: Pick<SceneDoc, 'getObject'>,
  object: { id: string; data: { scale: Vec3 } },
): Vec3 {
  const s = doc.getObject(object.id)?.scale ?? object.data.scale;
  return s.every(Number.isFinite) ? [s[0], s[1], s[2]] : [1, 1, 1];
}

// ---------------------------------------------------------------- lookup

/** Lookups along the longer side of a pixel's footprint at most: beyond, the filter widens instead. */
const MAX_TAPS = 8;
/** A number and its bits (its exponent is the whole part of its binary logarithm). */
const asFloat = new Float32Array(1);
const asBits = new Int32Array(asFloat.buffer);
/** What is kept of a footprint: u, v, the way to the next lookup, their number, mip level and its share. */
const FOOT = 7;

/** Where the attributes lie in the rasterizer's vertex record (`Rasterizer` VS). */
export interface VertexLayout {
  world: number;
  uv: number;
  /** Undeformed position. */
  object: number;
  /** Undeformed normal. */
  normal: number;
}

/**
 * Reads the maps of a material at the points of a triangle on the screen. `triangle` takes the
 * triangle; `at` a point on it and the step to the next one; then `read` gives a map's value there and
 * `bend` the normal its normal map makes. No allocations per point.
 */
export class MapSampler {
  /** The value `read` found, and for a normal map the spread of the bumps averaged away. */
  r = 1;
  g = 1;
  b = 1;
  a = 1;
  spread = 0;
  /** The normal `bend` made. */
  nx = 0;
  ny = 0;
  nz = 1;

  private maps: SurfaceMaps | null = null;
  /** Per triangle: the coordinates (u, v and the object position) at its corners × their 1/w. */
  private readonly c = new Float64Array(15);
  /** Their change to the next sample in x and in y, still to be divided. */
  private readonly cx = new Float64Array(5);
  private readonly cy = new Float64Array(5);
  private readonly q = new Float64Array(3);
  /** The one side of the box that the triangle shows (its coordinates are then in u and v), or −1. */
  private only = -1;
  /** The triangle's corners are about equally far away. */
  private even = false;
  /** The mip level `opacity` reads on this triangle, −1 until its first sample. */
  private still = -1;
  private wx = 0;
  private wy = 0;
  private readonly on = new Float64Array(9);
  /** Per point: the coordinates and their change to the next pixel. */
  private readonly p = new Float64Array(5);
  private readonly px = new Float64Array(5);
  private readonly py = new Float64Array(5);
  private readonly n = new Float64Array(3);
  private readonly share = new Float64Array(3);
  private readonly sign = new Float64Array(3);
  /** World directions of the image's axes: the UV map's, then those of the three sides of the box. */
  private readonly tangents = new Float64Array(24);
  /** 0 not computed, 1 usable, 2 degenerate. */
  private readonly tangentState = new Uint8Array(4);
  private readonly edges = new Float64Array(6);
  /** Footprints on the UV map and the three sides of the box at the current point, and their maps' group. */
  private readonly foot = new Float64Array(FOOT * 4);
  private readonly footGroup = new Int32Array(4);
  // sums of the taps of one lookup
  private tr = 0;
  private tg = 0;
  private tb = 0;
  private ta = 0;
  private ts = 0;

  constructor(private readonly layout: VertexLayout) {}

  /**
   * Takes a triangle: vertex records at `oa`, `ob`, `oc` of `S`, 1/w of its corners, and the change of
   * the screen-space barycentrics to the next sample in x (a0 …) and in y (b0 …).
   */
  triangle(
    maps: SurfaceMaps,
    S: Float64Array,
    oa: number,
    ob: number,
    oc: number,
    q0: number,
    q1: number,
    q2: number,
    a0: number,
    a1: number,
    a2: number,
    b0: number,
    b1: number,
    b2: number,
  ): void {
    const L = this.layout;
    this.maps = maps;
    this.q[0] = q0;
    this.q[1] = q1;
    this.q[2] = q2;
    this.wx = a0 * q0 + a1 * q1 + a2 * q2;
    this.wy = b0 * q0 + b1 * q1 + b2 * q2;
    const side = maps.box && !maps.uv ? this.oneSide(maps, S, oa, ob, oc) : -1;
    this.only = side;
    this.still = -1;
    this.even = Math.max(q0, q1, q2) < 1.3 * Math.min(q0, q1, q2);
    if (maps.normal) {
      this.tangentState.fill(0);
      for (let k = 0; k < 3; k++) {
        const w = S[oa + L.world + k]!;
        this.edges[k] = S[ob + L.world + k]! - w;
        this.edges[k + 3] = S[oc + L.world + k]! - w;
      }
    }
    if (side >= 0) {
      // a flat side of a box sees one picture: its two coordinates stand in for u and v
      const u = side === 0 ? 1 : 0;
      const v = side === 2 ? 1 : 2;
      const su = maps.boxScale[u]! * this.sign[side]!;
      const sv = maps.boxScale[v]!;
      this.coordinate(0, S, oa, ob, oc, L.object + u, su, a0, a1, a2, b0, b1, b2);
      this.coordinate(1, S, oa, ob, oc, L.object + v, sv, a0, a1, a2, b0, b1, b2);
      return;
    }
    const from = maps.uv ? 0 : 2;
    const to = maps.box ? 5 : 2;
    for (let k = from; k < to; k++) {
      const at = k < 2 ? L.uv + k : L.object + k - 2;
      this.coordinate(k, S, oa, ob, oc, at, k < 2 ? 1 : maps.boxScale[k - 2]!, a0, a1, a2, b0, b1, b2);
    }
    if (maps.box)
      for (let k = 0; k < 3; k++) {
        this.on[k] = S[oa + L.normal + k]!;
        this.on[k + 3] = S[ob + L.normal + k]!;
        this.on[k + 6] = S[oc + L.normal + k]!;
      }
  }

  /** Takes coordinate `k` from the vertices (× scale) and its change from sample to sample. */
  private coordinate(
    k: number,
    S: Float64Array,
    oa: number,
    ob: number,
    oc: number,
    at: number,
    scale: number,
    a0: number,
    a1: number,
    a2: number,
    b0: number,
    b1: number,
    b2: number,
  ): void {
    const C = this.c;
    const q = this.q;
    const A = S[oa + at]! * scale;
    const B = S[ob + at]! * scale;
    const D = S[oc + at]! * scale;
    C[k] = A;
    C[k + 5] = B;
    C[k + 10] = D;
    this.cx[k] = a0 * q[0]! * A + a1 * q[1]! * B + a2 * q[2]! * D;
    this.cy[k] = b0 * q[0]! * A + b1 * q[1]! * B + b2 * q[2]! * D;
  }

  /** The one side of the box that a flat triangle shows for every map, or −1; sets its sign. */
  private oneSide(maps: SurfaceMaps, S: Float64Array, oa: number, ob: number, oc: number): number {
    const n = this.layout.normal;
    for (let k = n; k < n + 3; k++) if (S[oa + k] !== S[ob + k] || S[oa + k] !== S[oc + k]) return -1;
    this.lookAt(maps, S[oa + n]!, S[oa + n + 1]!, S[oa + n + 2]!);
    boxShares(this.n[0]!, this.n[1]!, this.n[2]!, maps.blend, this.share);
    return this.share.indexOf(1);
  }

  /** Takes the undeformed normal at a point, and which way round the pictures of the three sides lie. */
  private lookAt(maps: SurfaceMaps, x: number, y: number, z: number): void {
    // (a mirrored object scale mirrors the coordinates: the side looked at with them)
    this.n[0] = maps.boxScale[0] < 0 ? -x : x;
    this.n[1] = maps.boxScale[1] < 0 ? -y : y;
    this.n[2] = maps.boxScale[2] < 0 ? -z : z;
    // pictures read the right way round from outside on all six sides
    this.sign[0] = this.n[0]! < 0 ? -1 : 1;
    this.sign[1] = this.n[1]! < 0 ? 1 : -1;
    this.sign[2] = this.n[2]! < 0 ? -1 : 1;
  }

  /** Goes to the point with perspective-correct weights l0 … l2; `step` samples to the next point. */
  at(l0: number, l1: number, l2: number, step: number): void {
    const m = this.maps!;
    const { c: C, p, px, py, cx, cy, q, wx, wy } = this;
    // 1/w here: the weights are w_k·q_k/Σ, so Σ l_k/q_k = 1/Σ
    const s = (l0 / q[0]! + l1 / q[1]! + l2 / q[2]!) * step;
    this.footGroup.fill(-1);
    if (m.uv || this.only >= 0) {
      const u = l0 * C[0]! + l1 * C[5]! + l2 * C[10]!;
      const v = l0 * C[1]! + l1 * C[6]! + l2 * C[11]!;
      p[0] = u;
      p[1] = v;
      px[0] = (cx[0]! - u * wx) * s;
      py[0] = (cy[0]! - u * wy) * s;
      px[1] = (cx[1]! - v * wx) * s;
      py[1] = (cy[1]! - v * wy) * s;
      if (!m.box || this.only >= 0) return;
    }
    for (let k = 2; k < 5; k++) {
      const v = l0 * C[k]! + l1 * C[k + 5]! + l2 * C[k + 10]!;
      p[k] = v;
      px[k] = (cx[k]! - v * wx) * s;
      py[k] = (cy[k]! - v * wy) * s;
    }
    const N = this.on;
    this.lookAt(
      m,
      l0 * N[0]! + l1 * N[3]! + l2 * N[6]!,
      l0 * N[1]! + l1 * N[4]! + l2 * N[7]!,
      l0 * N[2]! + l1 * N[5]! + l2 * N[8]!,
    );
  }

  /**
   * How much the maps `base` (alpha) and `alpha` leave of the surface at a point, from sample to sample
   * of a cut-out. Where a triangle lies about evenly far away, its first sample's mip level serves for
   * all: what is wanted here is the outline.
   */
  opacity(l0: number, l1: number, l2: number): number {
    const m = this.maps!;
    const one = (m.base ?? m.alpha)!;
    let a = 1;
    if (this.even && !m.box && (!m.base || !m.alpha || m.base.group === m.alpha.group)) {
      const F = this.foot;
      if (this.still < 0) {
        this.at(l0, l1, l2, 1);
        this.lookup(one, 0, 0, 1, 1);
        // one lookup, in the level nearest to the footprint's
        this.still = F[5]! + (F[6]! > 0.5 ? 1 : 0);
        F[2] = F[3] = F[6] = 0;
        F[4] = 1;
        F[5] = this.still;
      }
      const C = this.c;
      const u = l0 * C[0]! + l1 * C[5]! + l2 * C[10]!;
      const v = l0 * C[1]! + l1 * C[6]! + l2 * C[11]!;
      F[0] = one.a * u + one.b * v + one.ox;
      F[1] = one.c * u + one.d * v + one.oy;
      F[2] = F[3] = F[6] = 0;
      F[4] = 1;
      F[5] = this.still;
      this.footGroup[0] = one.group;
    } else this.at(l0, l1, l2, 1);
    if (m.base?.mip.weighted) {
      this.read(m.base);
      a *= 1 + (this.a - 1) * m.base.strength;
    }
    if (m.alpha) {
      this.read(m.alpha);
      a *= 1 + (this.g - 1) * m.alpha.strength;
    }
    return a;
  }

  /** The value of a map at the point, into r, g, b, a (and `spread`). */
  read(m: SurfaceMap): void {
    if (!m.box || this.only >= 0) {
      this.lookup(m, 0, 0, 1, 1);
      this.r = this.tr;
      this.g = this.tg;
      this.b = this.tb;
      this.a = this.ta;
      this.spread = this.ts;
      return;
    }
    const w = this.share;
    boxShares(this.n[0]!, this.n[1]!, this.n[2]!, m.blend, w);
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    for (let k = 0; k < 3; k++) {
      if (!(w[k]! > 0)) continue;
      this.side(m, k);
      r += this.tr * w[k]!;
      g += this.tg * w[k]!;
      b += this.tb * w[k]!;
      a += this.ta * w[k]!;
    }
    this.r = r;
    this.g = g;
    this.b = b;
    this.a = a;
  }

  /** The map on side `k` of the box: across y, x, x and up z, z, y on the sides facing x, y, z. */
  private side(m: SurfaceMap, k: number): void {
    this.lookup(m, k + 1, k === 0 ? 3 : 2, k === 2 ? 3 : 4, this.sign[k]!);
  }

  /**
   * The normal (nx, ny, nz: the shading normal on the viewer's side) as the normal map bends it, into
   * nx, ny, nz; `spread` tells how rough what the filter averaged away makes the surface. The same
   * frame as the path tracer's (`applyNormalMap`): along ∂p/∂u of the triangle, square to the normal.
   */
  bend(m: SurfaceMap, strength: number, nx: number, ny: number, nz: number): void {
    this.nx = nx;
    this.ny = ny;
    this.nz = nz;
    this.spread = 0;
    if (!m.box || this.only >= 0) {
      this.read(m);
      if (!this.turn(m, 0, 1, nx, ny, nz)) return;
    } else {
      const w = this.share;
      boxShares(this.n[0]!, this.n[1]!, this.n[2]!, m.blend, w);
      let x = 0;
      let y = 0;
      let z = 0;
      let spread = 0;
      for (let k = 0; k < 3; k++) {
        if (!(w[k]! > 0)) continue;
        this.side(m, k);
        this.r = this.tr;
        this.g = this.tg;
        this.b = this.tb;
        if (!this.turn(m, k + 1, this.sign[k]!, nx, ny, nz)) {
          this.nx = nx;
          this.ny = ny;
          this.nz = nz;
        }
        x += this.nx * w[k]!;
        y += this.ny * w[k]!;
        z += this.nz * w[k]!;
        spread += this.ts * w[k]!;
      }
      const l = Math.sqrt(x * x + y * y + z * z) || 1;
      this.nx = x / l;
      this.ny = y / l;
      this.nz = z / l;
      this.spread = spread;
    }
    if (strength !== 1) {
      const x = nx + (this.nx - nx) * strength;
      const y = ny + (this.ny - ny) * strength;
      const z = nz + (this.nz - nz) * strength;
      const l = Math.sqrt(x * x + y * y + z * z);
      if (l > 0) {
        this.nx = x / l;
        this.ny = y / l;
        this.nz = z / l;
      }
      this.spread *= strength;
    }
  }

  /** The map's direction r, g, b in the frame of tangent set `set`, into nx, ny, nz (unit). */
  private turn(m: SurfaceMap, set: number, sign: number, nx: number, ny: number, nz: number): boolean {
    if (this.tangentState[set] === 0) this.tangentState[set] = this.tangentsOf(set) ? 1 : 2;
    if (this.tangentState[set] === 2) return false;
    const T = this.tangents;
    const o = set * 6;
    let tx = T[o]! * sign;
    let ty = T[o + 1]! * sign;
    let tz = T[o + 2]! * sign;
    const d = tx * nx + ty * ny + tz * nz;
    tx -= nx * d;
    ty -= ny * d;
    tz -= nz * d;
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (!(tl > 0)) return false;
    tx /= tl;
    ty /= tl;
    tz /= tl;
    let bx = ny * tz - nz * ty;
    let by = nz * tx - nx * tz;
    let bz = nx * ty - ny * tx;
    if (bx * T[o + 3]! + by * T[o + 4]! + bz * T[o + 5]! < 0) {
      bx = -bx;
      by = -by;
      bz = -bz;
    }
    // the picture turned on the surface turns its directions
    const u = m.cos * this.r - m.sin * this.g;
    const v = m.sin * this.r + m.cos * this.g;
    const w = this.b;
    const x = tx * u + bx * v + nx * w;
    const y = ty * u + by * v + ny * w;
    const z = tz * u + bz * v + nz * w;
    const l = Math.sqrt(x * x + y * y + z * z);
    if (!(l > 0)) return false;
    this.nx = x / l;
    this.ny = y / l;
    this.nz = z / l;
    return true;
  }

  /** World directions of a coordinate pair's two axes on the triangle; false when degenerate. */
  private tangentsOf(set: number): boolean {
    const u = set === 0 ? 0 : set === 1 ? 3 : 2;
    const v = set === 0 ? 1 : set === 3 ? 3 : 4;
    const C = this.c;
    const du1 = C[u + 5]! - C[u]!;
    const dv1 = C[v + 5]! - C[v]!;
    const du2 = C[u + 10]! - C[u]!;
    const dv2 = C[v + 10]! - C[v]!;
    const det = du1 * dv2 - du2 * dv1;
    if (!(Math.abs(det) > 1e-20)) return false;
    const r = 1 / det;
    const E = this.edges;
    const T = this.tangents;
    const o = set * 6;
    let sum = 0;
    for (let k = 0; k < 3; k++) {
      T[o + k] = (E[k]! * dv2 - E[k + 3]! * dv1) * r;
      T[o + k + 3] = (E[k + 3]! * du1 - E[k]! * du2) * r;
      sum += T[o + k]! + T[o + k + 3]!;
    }
    return Number.isFinite(sum);
  }

  /** The mean of a map over the pixel's footprint on coordinates `cu` (× sign) and `cv` (set `set`). */
  private lookup(m: SurfaceMap, set: number, cu: number, cv: number, sign: number): void {
    const o = set * FOOT;
    const F = this.foot;
    if (this.footGroup[set] !== m.group) {
      this.footGroup[set] = m.group;
      const { p, px, py } = this;
      this.footprint(m, o, p[cu]! * sign, p[cv]!, px[cu]! * sign, px[cv]!, py[cu]! * sign, py[cv]!);
    }
    const t = m.mip;
    let wider = 1;
    let taps = F[o + 4]!;
    let level = F[o + 5]!;
    const f = F[o + 6]!;
    if (taps > 2 && t.table !== SRGB_TO_LINEAR && level + 2 < t.levels.length) {
      // plain values and normals need no more than half the lookups, each twice as wide: what a colour
      // would lose by it shows, a grain of roughness does not
      taps = (taps + 1) >> 1;
      level++;
      wider = F[o + 4]! / taps;
    }
    this.tr = this.tg = this.tb = this.ta = this.ts = 0;
    if (m.channel >= 0) {
      if (f < 1) this.tapOne(t, level, m.channel, o, taps, wider, (1 - f) / taps);
      if (f > 0) this.tapOne(t, level + 1, m.channel, o, taps, wider, f / taps);
      this.tg = this.tb = this.tr;
      return;
    }
    if (f < 1) this.tap(t, level, o, taps, wider, (1 - f) / taps);
    if (f > 0) this.tap(t, level + 1, o, taps, wider, f / taps);
  }

  /**
   * How to average an image over the parallelogram that a pixel covers on it: lookups along its longer
   * axis in the mip level that its shorter axis asks for (Heckbert's ellipse, McCormack's "Feline" in
   * short). Into `foot[o …]`.
   */
  private footprint(
    m: SurfaceMap,
    o: number,
    u: number,
    v: number,
    ux: number,
    vx: number,
    uy: number,
    vy: number,
  ): void {
    const F = this.foot;
    const levels = m.mip.levels;
    const w = levels[0]!.width;
    const h = levels[0]!.height;
    const U = m.a * u + m.b * v + m.ox;
    const V = m.c * u + m.d * v + m.oy;
    const known = Number.isFinite(U) && Number.isFinite(V);
    F[o] = known ? U : 0;
    F[o + 1] = known ? V : 0;
    F[o + 2] = F[o + 3] = F[o + 5] = F[o + 6] = 0;
    F[o + 4] = 1;
    const a = (m.a * ux + m.b * vx) * w;
    const b = (m.a * uy + m.b * vy) * w;
    const c = (m.c * ux + m.d * vx) * h;
    const d = (m.c * uy + m.d * vy) * h;
    const p = a * a + b * b;
    const r = c * c + d * d;
    const q = a * c + b * d;
    const e = Math.sqrt((p - r) * (p - r) + 4 * q * q);
    const long2 = (p + r + e) * 0.5;
    if (!(long2 > 1) || levels.length === 1) return;
    const long = Math.sqrt(long2);
    const short2 = (p + r - e) * 0.5;
    let width = long / MAX_TAPS;
    if (width < 1) width = 1;
    if (short2 > width * width) width = Math.sqrt(short2);
    // (lookups are a little over a texel wide: a gap of a quarter more between them does not show)
    const taps = Math.min(MAX_TAPS, Math.ceil(long / width / 1.25));
    if (taps > 1) {
      // the longer axis (a unit vector in texels), and the way from tap to tap in image coordinates
      let x = p >= r ? e + p - r : 2 * q;
      let y = p >= r ? 2 * q : e + r - p;
      const l = Math.sqrt(x * x + y * y);
      x = l > 0 ? x / l : 1;
      y = l > 0 ? y / l : 0;
      F[o + 2] = (x * long) / taps / w;
      F[o + 3] = (y * long) / taps / h;
    }
    F[o + 4] = taps;
    const last = levels.length - 1;
    // the level a texel of which is as wide: the exponent of the number, and how far to the next
    asFloat[0] = width;
    const level = (asBits[0]! >> 23) - 127;
    if (level >= last) {
      F[o + 5] = last;
      return;
    }
    F[o + 5] = level;
    // most of the way between two levels is spent on one of them: half the reads, no visible step
    const way = (asBits[0]! & 0x7fffff) / 0x800000;
    F[o + 6] = way <= 0.25 ? 0 : way >= 0.75 ? 1 : (way - 0.25) * 2;
  }

  /**
   * Adds `taps` bilinear lookups of a level along the footprint at `foot[o …]`, `share` each, `wider` times as far apart: the colour,
   * its alpha where it shows, and a normal map's spread.
   */
  private tap(t: MipTexture, index: number, o: number, taps: number, wider: number, share: number): void {
    const level = t.levels[index]!;
    const w = level.width;
    const h = level.height;
    const D = level.pixels;
    const T = t.table;
    const F = this.foot;
    const weighted = t.weighted;
    const alpha = weighted || (index > 0 && t.use === 'normal');
    const pow2 = (w & (w - 1)) === 0 && (h & (h - 1)) === 0;
    const du = F[o + 2]! * wider;
    const dv = F[o + 3]! * wider;
    let U = (F[o]! - du * (taps - 1) * 0.5) * w - 0.5;
    // (row 0 is the top of the picture: v = 1)
    let V = (1 - F[o + 1]! + dv * (taps - 1) * 0.5) * h - 0.5;
    const dU = du * w;
    const dV = -dv * h;
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    for (let i = 0; i < taps; i++, U += dU, V += dV) {
      const x0 = Math.floor(U);
      const y0 = Math.floor(V);
      const ax = U - x0;
      const ay = V - y0;
      let xa: number;
      let xb: number;
      let ya: number;
      let yb: number;
      if (pow2) {
        xa = x0 & (w - 1);
        xb = (xa + 1) & (w - 1);
        ya = y0 & (h - 1);
        yb = (ya + 1) & (h - 1);
      } else {
        xa = ((x0 % w) + w) % w;
        ya = ((y0 % h) + h) % h;
        xb = xa + 1 === w ? 0 : xa + 1;
        yb = ya + 1 === h ? 0 : ya + 1;
      }
      const c00 = D[ya * w + xa]!;
      const c10 = D[ya * w + xb]!;
      const c01 = D[yb * w + xa]!;
      const c11 = D[yb * w + xb]!;
      let w11 = ax * ay;
      let w10 = ax - w11;
      let w01 = ay - w11;
      let w00 = 1 - ax - w01;
      if (alpha) {
        const a00 = (c00 >>> 24) * w00;
        const a10 = (c10 >>> 24) * w10;
        const a01 = (c01 >>> 24) * w01;
        const a11 = (c11 >>> 24) * w11;
        a += a00 + a10 + a01 + a11;
        if (weighted) {
          // colour × alpha: what is transparent has no say in the colour
          w00 = a00;
          w10 = a10;
          w01 = a01;
          w11 = a11;
        }
      }
      r += T[c00 & 255]! * w00 + T[c10 & 255]! * w10 + T[c01 & 255]! * w01 + T[c11 & 255]! * w11;
      g +=
        T[(c00 >>> 8) & 255]! * w00 +
        T[(c10 >>> 8) & 255]! * w10 +
        T[(c01 >>> 8) & 255]! * w01 +
        T[(c11 >>> 8) & 255]! * w11;
      b +=
        T[(c00 >>> 16) & 255]! * w00 +
        T[(c10 >>> 16) & 255]! * w10 +
        T[(c01 >>> 16) & 255]! * w01 +
        T[(c11 >>> 16) & 255]! * w11;
    }
    let k = share;
    if (weighted) k = a > 0 ? (share * taps) / a : 0;
    this.tr += r * k;
    this.tg += g * k;
    this.tb += b * k;
    if (weighted) this.ta += (a / 255) * share;
    else {
      this.ta += share * taps;
      if (alpha) this.ts += (a / 255) * share;
    }
  }

  /** `tap` for one channel of a map of plain values, into `tr`. */
  private tapOne(
    t: MipTexture,
    index: number,
    channel: number,
    o: number,
    taps: number,
    wider: number,
    share: number,
  ): void {
    const level = t.levels[index]!;
    const w = level.width;
    const h = level.height;
    const D = level.data;
    const F = this.foot;
    const pow2 = (w & (w - 1)) === 0 && (h & (h - 1)) === 0;
    const du = F[o + 2]! * wider;
    const dv = F[o + 3]! * wider;
    let U = (F[o]! - du * (taps - 1) * 0.5) * w - 0.5;
    let V = (1 - F[o + 1]! + dv * (taps - 1) * 0.5) * h - 0.5;
    const dU = du * w;
    const dV = -dv * h;
    let r = 0;
    for (let i = 0; i < taps; i++, U += dU, V += dV) {
      const x0 = Math.floor(U);
      const y0 = Math.floor(V);
      const ax = U - x0;
      const ay = V - y0;
      let xa: number;
      let xb: number;
      let ya: number;
      let yb: number;
      if (pow2) {
        xa = x0 & (w - 1);
        xb = (xa + 1) & (w - 1);
        ya = y0 & (h - 1);
        yb = (ya + 1) & (h - 1);
      } else {
        xa = ((x0 % w) + w) % w;
        ya = ((y0 % h) + h) % h;
        xb = xa + 1 === w ? 0 : xa + 1;
        yb = ya + 1 === h ? 0 : ya + 1;
      }
      const top = ya * w;
      const low = yb * w;
      const a = D[(top + xa) * 4 + channel]!;
      const b = D[(low + xa) * 4 + channel]!;
      const up = a + (D[(top + xb) * 4 + channel]! - a) * ax;
      const down = b + (D[(low + xb) * 4 + channel]! - b) * ax;
      r += up + (down - up) * ay;
    }
    this.tr += (r * share) / 255;
  }
}

/** The roughness of a surface whose normal map's bumps the filter averaged away (`MapSampler.spread`). */
export function spreadRoughness(roughness: number, spread: number): number {
  if (!(spread > 0)) return roughness;
  const a = roughness * roughness;
  const wider = Math.min(1, a * a + 2 * spread * spread);
  return Math.sqrt(Math.sqrt(wider));
}
