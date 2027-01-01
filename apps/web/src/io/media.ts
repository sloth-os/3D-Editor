import {
  MAX_FONT_BYTES,
  MAX_IMAGE_FILE_BYTES,
  MAX_SOUND_BYTES,
  base64Encode,
  cuesInSeconds,
  isOpenEXR,
  isRadiance,
  looksLikeFbx,
  parseFountain,
  readSubtitles,
} from '@3d-editor/core';
import { session, toast } from '../app/store';
import { registry, runResult } from '../editor/editor';
import { pageGuard } from '../editor/page-guard';
import { foldStep } from '../editor/runner';
import { decodeSoundFile } from '../playback/sound-player';
import { telemetry } from '../telemetry/telemetry';
import { MEDIA_EXTENSIONS } from './media-hook';

/*
 * Files a film takes in, by kind (docs/film-interface.md, "Bringing files in"): one table says what is
 * read as what, how large it may be, which operator stores it, and what has to be done before: pictures
 * the project's own reader does not know become PNG, sounds are measured, texts are decoded. Every
 * file ends in an operator, so that it is one undo step and refused where the operator would be.
 */

export type MediaFileKind = keyof typeof MEDIA_EXTENSIONS;

interface Prepared {
  params: Record<string, unknown>;
}

interface MediaRow {
  kind: MediaFileKind;
  /** What it is called in a sentence: "This picture is …". */
  noun: string;
  extensions: readonly string[];
  /** Media types, for files without an extension. */
  mime: RegExp;
  operator: string;
  /** Bytes a file may have, and what to do about a larger one. */
  most: number;
  tooLarge: string;
  prepare(file: File, bytes: Uint8Array): Promise<Prepared> | Prepared;
  /** What the person is told when it is in. */
  done(file: File, result: Record<string, unknown>): string;
}

const MB = 1024 * 1024;
const baseName = (file: File): string => file.name.replace(/\.[^.]+$/, '').slice(0, 200) || 'Untitled';
const extensionOf = (name: string): string => /\.([^./\\]+)$/.exec(name)?.[1].toLowerCase() ?? '';

/** Said to the person as it is, instead of a failure of the program. */
class Refused extends Error {}

export const MEDIA: readonly MediaRow[] = [
  {
    kind: 'image',
    noun: 'picture',
    extensions: MEDIA_EXTENSIONS.image,
    mime: /^image\/(?!svg|vnd\.radiance|x-hdr|x-exr|aces)/,
    operator: 'texture.image_import',
    most: MAX_IMAGE_FILE_BYTES,
    tooLarge: 'save it smaller: 2048 pixels a side are enough for most surfaces',
    async prepare(file, bytes) {
      const ready = readsAsItIs(bytes) ? bytes : await asPng(file);
      return { params: { data_base64: base64Encode(ready), name: baseName(file) } };
    },
    done: (file, r) =>
      `${file.name} is in the project${typeof r.width === 'number' ? ` (${r.width} × ${String(r.height)})` : ''}`,
  },
  {
    kind: 'panorama',
    noun: 'picture of a place',
    extensions: MEDIA_EXTENSIONS.panorama,
    mime: /^image\/(vnd\.radiance|x-hdr|x-exr|aces)/,
    operator: 'world.environment_set',
    most: 128 * MB,
    tooLarge: 'take a smaller one: 4096 pixels across are plenty',
    async prepare(file, bytes) {
      const ready = isRadiance(bytes) || isOpenEXR(bytes) || readsAsItIs(bytes) ? bytes : await asPng(file);
      return { params: { data_base64: base64Encode(ready), name: baseName(file) } };
    },
    done: (file, r) =>
      `${file.name} lights the world${r.sun ? ', with the sun that is in it' : ''}. Undo brings the light before back`,
  },
  {
    kind: 'sound',
    noun: 'sound',
    extensions: MEDIA_EXTENSIONS.sound,
    mime: /^audio\//,
    operator: 'sound.import',
    most: MAX_SOUND_BYTES,
    tooLarge: 'store it as Ogg, MP3 or FLAC, or cut it',
    async prepare(file, bytes) {
      const params = { data_base64: base64Encode(bytes), name: baseName(file) };
      try {
        const pcm = await decodeSoundFile(bytes);
        return {
          params: {
            ...params,
            seconds: Math.max(0.001, pcm.channels[0].length / pcm.rate),
            channels: pcm.channels.length,
          },
        };
      } catch {
        // the operator measures WAV files itself, and says what is wrong with one
        if (/^RIFF|^RF64/.test(ascii(bytes, 0, 4))) return { params };
        throw new Refused(`${file.name} is no sound this browser can read. Save it as WAV, MP3 or FLAC`);
      }
    },
    done: (file, r) =>
      `${file.name} is in the project${typeof r.seconds === 'number' ? ` (${r.seconds.toFixed(1)} s)` : ''}`,
  },
  {
    kind: 'font',
    noun: 'font',
    extensions: MEDIA_EXTENSIONS.font,
    mime: /^font\/(?!woff2)|^application\/(x-)?font/,
    operator: 'film.font_import',
    most: MAX_FONT_BYTES,
    tooLarge: 'take a file with fewer letters',
    prepare: (_file, bytes) => ({ params: { data_base64: base64Encode(bytes) } }),
    done: (_file, r) => `The font ${String(r.name ?? '')} is ready for titles`,
  },
  {
    kind: 'script',
    noun: 'script',
    extensions: MEDIA_EXTENSIONS.script,
    mime: /^text\/plain/,
    operator: 'film.script_set',
    most: 4 * MB,
    tooLarge: 'it is longer than a script can be',
    prepare(file, bytes) {
      const text = readText(bytes);
      if (!text.trim()) throw new Refused(`${file.name} is empty`);
      const { elements } = parseFountain(text);
      if (extensionOf(file.name) === 'txt' && !elements.some((e) => e.type === 'SCENE_HEADING'))
        throw new Refused(
          `${file.name} holds no scene of a script: scenes begin with a line like "INT. KITCHEN - DAY"`,
        );
      return { params: { text } };
    },
    done(file, r) {
      const scenes = Array.isArray(r.scenes) ? r.scenes.length : null;
      return `${file.name} is the film’s script${scenes === null ? '' : `: ${scenes} scene${scenes === 1 ? '' : 's'}`}. Undo brings the one before back`;
    },
  },
  {
    kind: 'subtitles',
    noun: 'subtitle file',
    extensions: MEDIA_EXTENSIONS.subtitles,
    mime: /^text\/vtt|subrip/,
    operator: 'film.subtitles',
    most: 4 * MB,
    tooLarge: 'it is longer than a film’s subtitles can be',
    prepare(file, bytes) {
      const cues = readSubtitles(readText(bytes));
      if (!cues.length) throw new Refused(`${file.name} holds no subtitles`);
      if (cues.length > 2000)
        throw new Refused(
          `${file.name} holds ${cues.length} subtitles; a film takes 2000: cut the file in parts`,
        );
      return { params: { from: 'CUES', cues: cuesInSeconds(cues) } };
    },
    done: (file) => `The subtitles of ${file.name} are in the film, in place of those there were`,
  },
  {
    kind: 'motion',
    noun: 'motion capture',
    extensions: MEDIA_EXTENSIONS.motion,
    mime: /^application\/x-bvh/,
    operator: 'mocap.import',
    most: 64 * MB,
    tooLarge: 'cut the take',
    prepare: (file, bytes) => ({
      params: { data: looksLikeFbx(bytes) ? base64Encode(bytes) : readText(bytes), name: baseName(file) },
    }),
    done: (file) =>
      `${file.name} is a clip of the project: “Put Motion on a Figure” in the operator search has somebody do it`,
  },
  {
    kind: 'lut',
    noun: 'look-up table',
    extensions: MEDIA_EXTENSIONS.lut,
    mime: /^application\/x-cube/,
    operator: 'look.lut_import',
    most: 12_000_000,
    tooLarge: 'a table of 33 steps is enough',
    prepare: (file, bytes) => ({ params: { cube: readText(bytes), name: baseName(file).slice(0, 120) } }),
    done: (file) => `${file.name} is in the project: choose it under Look, “Lut”`,
  },
];

/** What a file is taken as, by its extension, else by its media type; null: nothing the film takes. */
export function mediaRowOf(file: Pick<File, 'name' | 'type'>): MediaRow | null {
  const ext = extensionOf(file.name);
  return (
    MEDIA.find((r) => r.extensions.includes(ext)) ??
    (ext && !file.type ? null : (MEDIA.find((r) => r.mime.test(file.type)) ?? null))
  );
}

function ascii(b: Uint8Array, from: number, n: number): string {
  return String.fromCharCode(...b.subarray(from, from + n));
}

/** The text of a file: UTF-8 or, with a byte order mark, UTF-16; else what Windows wrote. */
export function readText(bytes: Uint8Array): string {
  const [a, b] = bytes;
  if ((a === 0xff && b === 0xfe) || (a === 0xfe && b === 0xff))
    return new TextDecoder(a === 0xff ? 'utf-16le' : 'utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Which way up a JPEG stands (EXIF orientation; 1: as it is stored). */
export function jpegOrientation(b: Uint8Array): number {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let at = 2; at + 4 <= b.length && b[at] === 0xff;) {
    const marker = b[at + 1];
    const size = v.getUint16(at + 2);
    if (marker === 0xda || size < 2) break;
    if (marker === 0xe1 && ascii(b, at + 4, 4) === 'Exif' && at + 18 <= b.length) {
      const tiff = at + 10;
      const little = ascii(b, tiff, 2) === 'II';
      const dir = tiff + v.getUint32(tiff + 4, little);
      if (dir + 2 > b.length) return 1;
      const n = v.getUint16(dir, little);
      for (let i = 0; i < n && dir + 14 + i * 12 <= b.length; i++) {
        const e = dir + 2 + i * 12;
        if (v.getUint16(e, little) === 0x0112) return v.getUint16(e + 8, little) || 1;
      }
      return 1;
    }
    at += 2 + size;
  }
  return 1;
}

/** Whether the project's own reader takes a picture's bytes as they are (PNG; JPEG that is upright, not CMYK). */
export function readsAsItIs(b: Uint8Array): boolean {
  if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG') return true;
  if (b[0] !== 0xff || b[1] !== 0xd8) return false;
  if (jpegOrientation(b) !== 1) return false;
  for (let at = 2; at + 10 <= b.length && b[at] === 0xff;) {
    const marker = b[at + 1];
    // the frame header: baseline, extended and progressive, with one or three colours
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return marker <= 0xc2 && [1, 3].includes(b[at + 9]);
    at += 2 + ((b[at + 2] << 8) | b[at + 3]);
  }
  return false;
}

/** Longest side of a picture that is made anew, in pixels: what an image may have. */
const LONGEST_SIDE = 8192;

/** A picture as the browser shows it, upright, as PNG. */
async function asPng(file: File): Promise<Uint8Array> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Refused(`${file.name} is no picture this browser can read. Save it as PNG or JPEG`);
  }
  try {
    const { width, height } = bitmap;
    if (Math.max(width, height) > LONGEST_SIDE)
      throw new Refused(
        `${file.name} is ${width} × ${height} pixels; pictures may have ${LONGEST_SIDE} a side: save it smaller`,
      );
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
    if (!blob) throw new Refused(`${file.name} could not be read as a picture`);
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bitmap.close();
  }
}

/** Where a file lands: at a film frame it goes into the cut as well as into the project. */
export interface MediaTarget {
  frame?: number;
  /** What the file is taken for, whatever it looks like: a PNG as the picture of a place, an FBX as a motion. */
  as?: MediaFileKind;
}

export interface MediaIn {
  kind: MediaFileKind;
  /** The operator's answer. */
  result: Record<string, unknown>;
  /** The datablock it became. */
  id: string | null;
}

/** Brings one file into the project; null when it was refused, which was said. */
export async function importMedia(file: File, target: MediaTarget = {}): Promise<MediaIn | null> {
  const s = session.value;
  if (!s) return null;
  const refuse = (message: string) => {
    toast(message, 'error', 6000);
    return null;
  };
  const row = target.as ? MEDIA.find((r) => r.kind === target.as)! : mediaRowOf(file);
  if (!row) {
    if (extensionOf(file.name) === 'woff2')
      return refuse(`${file.name}: WOFF2 fonts are not read here. Take the font’s .ttf, .otf or .woff file`);
    return refuse(`${file.name} is not a file the editor takes`);
  }
  const span = telemetry.startSpan(`import ${row.kind}`, { 'file.format': row.kind, 'file.size': file.size });
  try {
    if (!registry.has(row.operator))
      throw new Refused(`${file.name}: this version of the editor does not read ${row.noun} files yet`);
    const refused = pageGuard.refusal(row.operator);
    if (refused !== null) throw new Refused(refused);
    if (!file.size) throw new Refused(`${file.name} is empty`);
    if (file.size > row.most)
      throw new Refused(
        `${file.name} has ${(file.size / MB).toFixed(1)} MB; a ${row.noun} may have ${Math.floor(row.most / MB)} MB: ${row.tooLarge}`,
      );
    if (file.size > 6 * MB) toast(`Reading ${file.name}…`);
    const { params } = await row.prepare(file, new Uint8Array(await file.arrayBuffer()));
    // the project may have been closed while the file was read
    if (session.peek() !== s) return null;
    const before = s.undo.undoStack.length;
    const res = runResult(row.operator, params, 'ui');
    if (!res?.ok) {
      span.setError(res?.error ?? 'refused');
      return null;
    }
    const result = (res.result ?? {}) as Record<string, unknown>;
    const id = [result[row.kind], result.sound, result.image, result.font, result.id].find(
      (x): x is string => typeof x === 'string',
    );
    span.setOk();
    const steps = s.undo.undoStack.length;
    if (target.frame !== undefined && id && lay(row.kind, id, target.frame)) {
      // the file and its strip are one step
      if (s.undo.undoStack.length > steps && steps > before) {
        const [extra] = s.undo.undoStack.splice(steps - 1, 1);
        foldStep(s.undo, s.undo.undoStack[s.undo.undoStack.length - 1], extra);
      }
      toast(`${file.name} is in the film at frame ${target.frame}`);
    } else toast(row.done(file, result));
    return { kind: row.kind, result, id: id ?? null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    span.setError(message);
    return refuse(err instanceof Refused ? message : `${file.name} could not be brought in: ${message}`);
  } finally {
    span.end();
  }
}

/** Seconds a picture stands in the film when it is dropped into the cut. */
const PICTURE_SECONDS = 3;

/** Lays a sound or a picture of the project into the film; false for what has no place there. */
export function lay(kind: MediaFileKind, id: string, frame: number): boolean {
  const s = session.value;
  if (!s) return false;
  if (kind === 'sound') return runResult('sound.place', { sound: id, frame }, 'ui')?.ok ?? false;
  if (kind !== 'image') return false;
  const { fps } = s.doc.getScene();
  const length = Math.max(1, Math.round(PICTURE_SECONDS * fps));
  return (
    runResult('film.strip_add', { type: 'IMAGE', image: id, frame_start: frame, frame_length: length }, 'ui')
      ?.ok ?? false
  );
}
