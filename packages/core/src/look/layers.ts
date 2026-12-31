import type { SceneDoc } from '../doc/scene-doc';
import type { CameraData, ShotData } from '../doc/types';
import type { ExportRenderDocument } from '../export/document';
import { fpsRational } from '../export/timing';
import { REC709_CHROMATICITIES, type ExrAttribute, type ExrChannel, type ExrImage } from '../io/openexr';
import type { RenderedImage, SoftwareAovName } from '../render';
import type { RenderView } from '../render/view';
import {
  estimateShotPictureBytes,
  renderShotLinear,
  opening,
  shutterOf,
  type ShotPictureOptions,
} from './picture';

/*
 * The picture of a shot taken apart for a compositing program (docs/film-export.md "Further work in other
 * programs"): one OpenEXR picture with its light, its depths, where its surfaces face and move, and mattes
 * of everything in it. All of it comes from the one render that makes the light, so everything fits.
 */

/** The layers, in the order they are described. `LIGHT` is always there. */
export const FILM_LAYERS = ['LIGHT', 'SHARP', 'DEPTH', 'NORMAL', 'MOTION', 'MATTES'] as const;
export type FilmLayer = (typeof FILM_LAYERS)[number];

/** Depth of what is infinitely far: programs that work with depths do not take infinity. */
export const FAR_AWAY = 1e10;

/** Things a pixel's matte can tell apart (two to a layer of four channels); those that cover it most. */
const MATTE_RANKS = 4;

/** The two kinds of mattes: single objects, and what they belong to (a figure, a prop, a set). */
const MATTE_KINDS = ['CryptoObject', 'CryptoAsset'] as const;

// ---------------------------------------------------------------------------- names as numbers

/** MurmurHash3 (x86, 32 bits) of a text in UTF-8, seed 0: what Cryptomatte calls things by. */
export function murmur3(text: string): number {
  const b = new TextEncoder().encode(text);
  const mix = (k: number) => {
    k = Math.imul(k, 0xcc9e2d51);
    return Math.imul((k << 15) | (k >>> 17), 0x1b873593);
  };
  let h = 0;
  const whole = b.length & ~3;
  for (let i = 0; i < whole; i += 4) {
    h ^= mix(b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24));
    h = (Math.imul((h << 13) | (h >>> 19), 5) + 0xe6546b64) | 0;
  }
  let rest = 0;
  for (let i = b.length - 1; i >= whole; i--) rest = (rest << 8) | b[i];
  if (whole < b.length) h ^= mix(rest);
  h ^= b.length;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** The number of a name as a float's bits, never one of those that are no ordinary number. */
function matteBits(name: string): number {
  const h = murmur3(name);
  const exponent = (h >>> 23) & 255;
  return exponent === 0 || exponent === 255 ? (h ^ (1 << 23)) >>> 0 : h;
}

const hex = (bits: number) => bits.toString(16).padStart(8, '0');

/** The number a thing of this name has in a Cryptomatte layer. */
export function matteId(name: string): number {
  return new Float32Array(Uint32Array.of(matteBits(name)).buffer)[0];
}

// ---------------------------------------------------------------------------- mattes

/** For every pixel the things that cover it most, by number (0: nothing), and by how many samples each. */
interface Ranks {
  thing: Uint16Array | Uint32Array;
  count: Uint8Array;
}

/**
 * Counts the samples of every pixel (`side` × `side`, rows of `width × side`) by what they show;
 * `of` puts the samples' numbers together to those of the things asked for.
 */
export function rankSamples(
  samples: { side: number; object: Uint32Array },
  width: number,
  height: number,
  of: ArrayLike<number>,
  things: number,
): Ranks {
  const { side, object } = samples;
  const n = width * height * MATTE_RANKS;
  const thing = things > 0xffff ? new Uint32Array(n) : new Uint16Array(n);
  const count = new Uint8Array(n);
  const row = width * side;
  const all = side * side;
  const seen = new Uint32Array(all);
  const times = new Uint8Array(all);
  for (let y = 0, p = 0; y < height; y++)
    for (let x = 0; x < width; x++, p += MATTE_RANKS) {
      const first = y * side * row + x * side;
      let found = 0;
      for (let sy = 0; sy < side; sy++)
        for (let s = first + sy * row, end = s + side; s < end; s++) {
          const v = of[object[s]];
          let k = 0;
          while (k < found && seen[k] !== v) k++;
          if (k === found) {
            seen[found++] = v;
            times[k] = 1;
          } else times[k]++;
        }
      if (found === 1) {
        if (seen[0]) {
          thing[p] = seen[0];
          count[p] = all;
        }
        continue;
      }
      for (let r = 0; r < MATTE_RANKS; r++) {
        let best = -1;
        for (let k = 0; k < found; k++)
          if (seen[k] && times[k] && (best < 0 || times[k] > times[best])) best = k;
        if (best < 0) break;
        thing[p + r] = seen[best];
        count[p + r] = times[best];
        times[best] = 0;
      }
    }
  return { thing, count };
}

/** Whom an object belongs to: the uppermost it hangs from. */
function assetOf(doc: SceneDoc, id: string): string {
  let o = doc.getObject(id);
  const seen = new Set<string>();
  while (o?.parent && !seen.has(o.id)) {
    seen.add(o.id);
    const up = doc.getObject(o.parent);
    if (!up) break;
    o = up;
  }
  return o?.name ?? id;
}

function addMattes(
  doc: SceneDoc,
  image: RenderedImage,
  channels: ExrChannel[],
  attributes: Record<string, ExrAttribute>,
): void {
  const { samples, objectTable = [''] } = image.aovs!;
  if (!samples) return;
  const all = samples.side * samples.side;
  const shares = Float32Array.from({ length: all + 1 }, (_, i) => i / all);
  for (const kind of MATTE_KINDS) {
    const names = objectTable.map((id, i) =>
      i ? (kind === 'CryptoObject' ? (doc.getObject(id)?.name ?? id) : assetOf(doc, id)) : '',
    );
    const things = ['', ...[...new Set(names.slice(1))].sort()];
    const numbers = new Map(things.map((name, i) => [name, i]));
    const of = Uint32Array.from(names, (name, i) => (i ? numbers.get(name)! : 0));
    const { thing, count } = rankSamples(samples, image.width, image.height, of, things.length);
    const bits = Uint32Array.from(things, (name, i) => (i ? matteBits(name) : 0));
    const ids = new Float32Array(bits.buffer);
    for (let r = 0; r < MATTE_RANKS; r++) {
      const layer = `${kind}0${r >> 1}`;
      const [id, share] = r & 1 ? ['b', 'a'] : ['r', 'g'];
      const at = { type: 'FLOAT', stride: MATTE_RANKS, offset: r } as const;
      channels.push(
        { name: `${layer}.${id}`, ...at, data: thing, table: ids },
        { name: `${layer}.${share}`, ...at, data: count, table: shares },
      );
    }
    const key = `cryptomatte/${hex(matteBits(kind)).slice(0, 7)}`;
    const manifest = Object.fromEntries(things.slice(1).map((name, i) => [name, hex(bits[i + 1])]));
    attributes[`${key}/name`] = { type: 'string', value: kind };
    attributes[`${key}/hash`] = { type: 'string', value: 'MurmurHash3_32' };
    attributes[`${key}/conversion`] = { type: 'string', value: 'uint32_to_float32' };
    attributes[`${key}/manifest`] = { type: 'string', value: JSON.stringify(manifest) };
  }
}

// ---------------------------------------------------------------------------- the picture

const PASSES: Readonly<Partial<Record<FilmLayer, SoftwareAovName>>> = {
  SHARP: 'sharp',
  DEPTH: 'depth',
  NORMAL: 'normal',
  MOTION: 'motion',
  MATTES: 'samples',
};

/** The passes the renderer gives for some layers. */
export const layerPasses = (layers: readonly FilmLayer[]): SoftwareAovName[] =>
  layers.flatMap((l) => PASSES[l] ?? []);

/** Points of the world (rows, as OpenEXR has them) seen from the camera: right, up, ahead. */
function worldToCamera({ right: R, up: U, forward: F, eye: E }: RenderView): number[] {
  const away = (a: readonly number[]) => -(a[0] * E[0] + a[1] * E[1] + a[2] * E[2]);
  return [
    ...[0, 1, 2].flatMap((c) => [R[c], U[c], F[c], 0]),
    ...[away(R), away(U), away(F), 1], // (what moves the camera to the middle)
  ];
}

/** Points of the world on the picture: 0, 0 is its upper left corner, 1, 1 the lower right one. */
function worldToPicture({ viewProj: m }: RenderView): number[] {
  return [0, 4, 8, 12].flatMap((o) => [(m[o] + m[o + 3]) / 2, (m[o + 3] - m[o + 1]) / 2, m[o + 2], m[o + 3]]);
}

/** What of the camera compositing programs read, at the moment the picture shows. */
export interface LayerCamera {
  lens_mm: number | null;
  sensor_mm: number | null;
  /** Null: everything is sharp. */
  focus_m: number | null;
  f_stop: number | null;
  /** Part of a frame its shutter is open: 0 where the picture is not blurred. */
  shutter: number;
  /** Part of a frame the ways of `MOTION` take. */
  motion_shutter: number;
}

export interface ShotLayers {
  image: ExrImage;
  camera: LayerCamera;
}

/**
 * Shot `shot` at `sceneFrame` as the layers asked for: linear light, before exposure, look and titles. The
 * channels read buffers of the renderer, which the next render writes over: encode the picture first.
 */
export function renderShotLayers(
  entry: ExportRenderDocument,
  shot: Pick<ShotData, 'id' | 'camera'>,
  sceneFrame: number,
  opts: ShotPictureOptions & { layers: readonly FilmLayer[] },
): ShotLayers {
  const { doc } = entry;
  const { width, height } = opts;
  const want = new Set(opts.layers);
  const image = renderShotLinear(entry, shot, sceneFrame, { ...opts, aovs: layerPasses([...want]) });
  const { film, view, aovs = {} } = image;
  const channels: ExrChannel[] = [];
  const several = (names: string, type: ExrChannel['type'], data: ArrayLike<number>, stride: number) =>
    names.split(' ').forEach((name, offset) => channels.push({ name, type, data, stride, offset }));
  several('R G B A', 'HALF', film!, 4);
  if (aovs.sharp) several('sharp.R sharp.G sharp.B', 'HALF', aovs.sharp, 4);
  if (aovs.depth) {
    const z = aovs.depth;
    for (let i = 0; i < z.length; i++) if (!(z[i] < FAR_AWAY)) z[i] = FAR_AWAY;
    channels.push({ name: 'Z', type: 'FLOAT', data: z });
  }
  if (aovs.normal && view) several('N.X N.Y N.Z', 'HALF', intoWorld(aovs.normal, view), 3);
  if (aovs.motion) {
    const m = aovs.motion;
    // programs that blur along the way count upwards
    for (let i = 1; i < m.length; i += 2) m[i] = m[i] === 0 ? 0 : -m[i];
    several('forward.u forward.v', 'HALF', m, 2);
  }
  const { num, den } = fpsRational(doc.getScene().fps);
  const part = (o: { shutter?: [number, number] }) => (o.shutter ? o.shutter[1] - o.shutter[0] : 0);
  const camera: LayerCamera = {
    ...lensOf(image.camera ?? null),
    shutter: part(shutterOf(doc, sceneFrame, opts)),
    motion_shutter: part(opening(doc, sceneFrame, opts.range)),
  };
  const attributes: Record<string, ExrAttribute> = {
    chromaticities: { type: 'chromaticities', value: REC709_CHROMATICITIES },
    framesPerSecond: { type: 'rational', value: [num, den] },
    shutterAngle: { type: 'float', value: camera.shutter * 360 },
  };
  if (view) {
    attributes.worldToCamera = { type: 'm44f', value: worldToCamera(view) };
    attributes.worldToNDC = { type: 'm44f', value: worldToPicture(view) };
  }
  if (camera.lens_mm) attributes.pinholeFocalLength = { type: 'float', value: camera.lens_mm };
  if (camera.focus_m) attributes.focus = { type: 'float', value: camera.focus_m };
  if (camera.f_stop) attributes.aperture = { type: 'float', value: camera.f_stop };
  if (want.has('MATTES')) addMattes(doc, image, channels, attributes);
  return { image: { width, height, channels, attributes }, camera };
}

/** Bytes a pixel of a layer takes in the file: before it is packed, and about how many afterwards. */
const FILE_BYTES: Readonly<Record<FilmLayer, readonly [most: number, about: number]>> = {
  LIGHT: [8, 2.6],
  SHARP: [6, 2.6],
  DEPTH: [4, 1.9],
  NORMAL: [6, 1.1],
  MOTION: [4, 0.5],
  MATTES: [2 * MATTE_RANKS * 8, 0.4],
};

const fileBytes = (layers: readonly FilmLayer[], width: number, height: number, which: 0 | 1): number =>
  Math.ceil(
    width *
      height *
      [...new Set<FilmLayer>(['LIGHT', ...layers])].reduce((sum, l) => sum + FILE_BYTES[l][which], 0),
  );

/** Bytes of a picture's file at most. */
export const layerFileBytes = (layers: readonly FilmLayer[], width: number, height: number): number =>
  fileBytes(layers, width, height, 0);

/** Bytes a picture's file takes about, as measured on films. */
export const aboutLayerFileBytes = (layers: readonly FilmLayer[], width: number, height: number): number =>
  fileBytes(layers, width, height, 1);

/** Bytes `renderShotLayers` and the writing of its picture take at most. */
export function estimateShotLayersBytes(
  doc: SceneDoc,
  shotId: string,
  opts: Pick<ShotPictureOptions, 'width' | 'height' | 'quality'> & { layers: readonly FilmLayer[] },
): number {
  const { width, height, layers } = opts;
  const mattes = layers.includes('MATTES') ? width * height * 2 * MATTE_RANKS * 3 : 0;
  return (
    estimateShotPictureBytes(doc, shotId, { ...opts, aovs: layerPasses(layers) }) +
    mattes +
    layerFileBytes(layers, width, height)
  );
}

function lensOf(c: CameraData | null): Omit<LayerCamera, 'shutter' | 'motion_shutter'> {
  const lens = c && c.type === 'PERSP' ? c : null;
  const blurs = lens?.dof_use && lens.dof_aperture_fstop > 0;
  return {
    lens_mm: lens?.lens ?? null,
    sensor_mm: lens?.sensor_width ?? null,
    focus_m: blurs ? lens.dof_focus_distance : null,
    f_stop: blurs ? lens.dof_aperture_fstop : null,
  };
}

/** Directions as the camera sees them (right, up, towards it), in place in the axes of the world. */
function intoWorld(n: Float32Array, { right: R, up: U, forward: F }: RenderView): Float32Array {
  for (let i = 0; i < n.length; i += 3) {
    const [x, y, z] = [n[i], n[i + 1], n[i + 2]];
    if (x === 0 && y === 0 && z === 0) continue;
    for (let c = 0; c < 3; c++) n[i + c] = x * R[c] + y * U[c] - z * F[c];
  }
  return n;
}
