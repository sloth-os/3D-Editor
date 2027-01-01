import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import {
  SILENT_LUFS,
  SOUND_BUSES,
  encodeOpenEXR,
  finishShotLight,
  layFilmSheet,
  mixFilm,
  physicsMatrices,
  renderFilmFrame,
  renderFilmLayers,
  renderShotLight,
  shotPictureKey,
  withScenes,
  type ExportRenderDocument,
  type FilmFrameOptions,
  type FilmLayerOptions,
  type LayerCamera,
  type PhysicsFrame,
  type SceneDoc,
  type SheetLayoutOptions,
  type SoundBus,
  type WantedShotPicture,
} from '@3d-editor/core';
import { decodeSound } from '../video/sound-decode';
import { readLight, readPicture, writeLight, writePicture } from './picture-store';
import type { RawFrame } from './protocol';
import { soundStore, type SoundStoreOptions } from './sound-store';
import { WavFile } from './wav-file';

/*
 * What a render process does for a film export: a frame of the film, with the pictures of its shots
 * taken from the kept ones or kept; a picture of a shot as layers; the mix as WAV files; the contact
 * sheet. The server only passes on what is ready: to ffmpeg, into archives.
 */

/** Where the pictures of shots are kept, and the renderer they are of. */
export interface FilmPictures {
  dir: string;
  version: string;
  /** Whether kept ones are used, and new ones kept. */
  read: boolean;
  write: boolean;
  /** False: of new pictures the light is not kept (default: it is). */
  light?: boolean;
}

export interface FilmFrameRequest {
  /** Film frame. */
  frame: number;
  options: Omit<FilmFrameOptions, 'shotPicture'>;
  pictures?: FilmPictures;
  /** Rigid bodies at the scene frames shown, simulated once for all processes. */
  physics?: PhysicsFrame[];
}

export interface FilmFrameResult {
  width: number;
  height: number;
  /** RGBA8. */
  data: Uint8ClampedArray;
  /**
   * Pictures of shots drawn for it, finished with another look from light that was kept, and taken from the
   * kept ones as they are.
   */
  drawn: number;
  regraded: number;
  kept: number;
  /** Bytes newly kept. */
  stored: number;
  /** Milliseconds: in all, for the keys, for drawing, for finishing kept light. */
  ms: number;
  key_ms: number;
  draw_ms: number;
  grade_ms: number;
  /** Why pictures could not be kept. */
  problem?: string;
}

/** Draws a frame of the film (core `renderFilmFrame`) with the kept pictures of its shots. */
export function drawFilmFrame(entry: ExportRenderDocument, req: FilmFrameRequest): FilmFrameResult {
  const t0 = performance.now();
  const { pictures } = req;
  const out = { drawn: 0, regraded: 0, kept: 0, stored: 0, key_ms: 0, draw_ms: 0, grade_ms: 0 };
  let problem: string | undefined;
  const simulated = new Map(req.physics?.map((p) => [p.frame, p]));
  const took = <T>(what: 'key_ms' | 'draw_ms' | 'grade_ms', run: () => T): T => {
    const t = performance.now();
    const result = run();
    out[what] += performance.now() - t;
    return result;
  };
  const keep = (write: () => number) => {
    if (!pictures?.write) return;
    try {
      out.stored += write();
    } catch (err) {
      // a full disk: the film goes on without keeping
      problem = err instanceof Error ? err.message : String(err);
    }
  };
  const shotPicture = (want: WantedShotPicture, draw: () => RawFrame) => {
    const { shot, sceneFrame, opts } = want;
    const p = simulated.get(sceneFrame);
    entry.physics = p ? { frame: p.frame, matrices: physicsMatrices(p) } : null;
    if (!pictures || !(pictures.read || pictures.write)) {
      out.drawn++;
      return took('draw_ms', draw);
    }
    const { dir, read, version } = pictures;
    const names = took('key_ms', () => shotPictureKey(entry, shot, sceneFrame, opts, version));
    const fits = (x: { width: number; height: number } | null) =>
      !!x && x.width === opts.width && x.height === opts.height;
    const had = read ? readPicture(dir, names.key) : null;
    if (had && fits(had)) {
      out.kept++;
      return had;
    }
    const seen = withScenes(entry, shot.id, names.scenes);
    let light = read ? took('grade_ms', () => readLight(dir, names.light)) : null;
    if (light && fits(light)) out.regraded++;
    else {
      light = took('draw_ms', () => renderShotLight(seen, shot, sceneFrame, { ...opts, keep: true }));
      out.drawn++;
      const drawn = light;
      if (pictures.light !== false) keep(() => writeLight(dir, names.light, drawn));
    }
    const lit = light;
    const picture = took('grade_ms', () => finishShotLight(seen, shot, sceneFrame, lit, opts));
    keep(() => writePicture(dir, names.key, picture));
    return picture;
  };
  try {
    const { width, height, data } = renderFilmFrame(entry, req.frame, { ...req.options, shotPicture });
    return { width, height, data, ...out, ms: performance.now() - t0, ...(problem ? { problem } : {}) };
  } finally {
    entry.physics = null;
  }
}

// ---------------------------------------------------------------------------- layers

export interface FilmLayersRequest {
  /** The shot's id, and the scene frame it is drawn at. */
  shot: string;
  scene_frame: number;
  options: FilmLayerOptions;
  physics?: PhysicsFrame[];
}

export interface FilmLayersResult {
  /** The OpenEXR file, and the CRC-32 of its bytes. */
  data: Uint8Array;
  crc: number;
  camera: LayerCamera;
  ms: number;
}

/** Light pictures pack nearly as small at this level as at the best one, in a third of the time. */
const PACKING = 4;

/** Draws a shot of the film as layers and writes them into an OpenEXR file. */
export function drawFilmLayers(entry: ExportRenderDocument, req: FilmLayersRequest): FilmLayersResult {
  const t0 = performance.now();
  const p = req.physics?.find((x) => x.frame === req.scene_frame);
  entry.physics = p ? { frame: p.frame, matrices: physicsMatrices(p) } : null;
  try {
    const { image, camera } = renderFilmLayers(entry, req.shot, req.scene_frame, req.options);
    const data = encodeOpenEXR(image, { deflate: (b) => deflateSync(b, { level: PACKING }) });
    return { data, crc: crc32(data), camera, ms: performance.now() - t0 };
  } finally {
    entry.physics = null;
  }
}

// ---------------------------------------------------------------------------- sound

export interface FilmSoundRequest {
  /** The part of the mix that is written: its first sample, and how many (48 kHz). */
  from: number;
  samples: number;
  /** The WAV file of the mix, and those of the buses asked for. */
  mix: string;
  stems?: Partial<Record<SoundBus, string>>;
  /** Where the sounds of the film are kept. */
  sounds?: SoundStoreOptions;
  ffmpegPath: string;
  /** The mixing stops when this file exists. */
  stopFile: string;
}

export interface FilmSoundResult {
  /** Samples written to each file. */
  samples: number;
  /** Of the whole film: loudness (LUFS), loudness range, peak (dBTP), what the mixer did to it. */
  loudness: number | null;
  range: number;
  peak: number;
  gain_db: number;
  limited_db: number;
  target: number;
  /** Loudness of every bus that sounds. */
  buses: Partial<Record<SoundBus, number>>;
  /** Buses with sound that were written as stems. */
  stems: SoundBus[];
  problems: string[];
  ms: number;
}

/** Mixes the film and writes the part asked for; loudness is that of the whole film. */
export async function mixFilmFiles(doc: SceneDoc, req: FilmSoundRequest): Promise<FilmSoundResult> {
  const t0 = performance.now();
  const files: WavFile[] = [];
  const stems = new Map<SoundBus, WavFile>();
  try {
    const mix = await WavFile.create(req.mix, 'S24', req.samples);
    files.push(mix);
    for (const bus of SOUND_BUSES) {
      const file = req.stems?.[bus];
      if (!file) continue;
      const w = await WavFile.create(file, 'S24', req.samples);
      files.push(w);
      stems.set(bus, w);
    }
    let written = 0;
    const end = req.from + req.samples;
    const mixed = await mixFilm(doc, {
      decode: (bytes, mime) => decodeSound(req.ffmpegPath, bytes, mime, path.dirname(req.mix)),
      keep: req.sounds && soundStore(req.sounds).keep,
      stems: stems.size > 0,
      pause: async () => {
        await new Promise<void>((r) => setImmediate(r));
        if (existsSync(req.stopFile)) throw new Error('the mix was stopped');
      },
      onBlock: async (block, start, parts) => {
        const a = Math.max(start, req.from);
        const b = Math.min(start + block[0].length, end);
        if (b <= a) return;
        await mix.write(block, a - start, b - a);
        for (const [bus, w] of stems) if (parts[bus]) await w.write(parts[bus], a - start, b - a);
        written += b - a;
      },
    });
    // a film without a sound is as long all the same
    const silence: [Float32Array, Float32Array] = [new Float32Array(48000), new Float32Array(48000)];
    for (; written < req.samples;) {
      const n = Math.min(48000, req.samples - written);
      for (const w of files) await w.write(silence, 0, n);
      written += n;
    }
    for (const w of files) await w.close();
    files.length = 0;
    const { report, buses, problems } = mixed;
    for (const [bus, w] of stems)
      if (buses[bus] === undefined) {
        await rm(w.path, { force: true });
        stems.delete(bus);
      }
    return {
      samples: written,
      loudness: report.integrated > SILENT_LUFS ? report.integrated : null,
      range: report.range,
      peak: report.true_peak,
      gain_db: report.gain_db,
      limited_db: report.limited_db,
      target: doc.getFilm().mix.loudness,
      buses,
      stems: [...stems.keys()],
      problems: [...problems],
      ms: performance.now() - t0,
    };
  } finally {
    for (const w of files) await w.close().catch(() => undefined);
  }
}

/** The contact sheet of a film's small pictures. */
export function filmSheet(
  frames: readonly RawFrame[],
  labels: readonly { name: string; timecode: string }[],
  options: SheetLayoutOptions = {},
): RawFrame {
  return layFilmSheet(frames, labels, options);
}
