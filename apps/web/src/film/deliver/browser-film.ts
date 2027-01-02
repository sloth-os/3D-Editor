import {
  freshSwings,
  freshSwingsWarning,
  estimateFilmFrameBytes,
  estimateRenderMemory,
  filmCreditsText,
  filmCues,
  filmExportParamsSchema,
  filmShotList,
  planFilmExport,
  SceneDoc,
  writeSrt,
  writeVtt,
  writeWav,
  type FilmExportInput,
  type FilmExportPlan,
  type MixMeasurement,
  type PcmSound,
} from '@3d-editor/core';
import * as Y from 'yjs';
import { chooseEncoding, gopFrames, KeyFrameSchedule, type ConfigProbe } from '../../export/codec';
import { StreamEncoder, type VideoEncoderFactory, type VideoFrameFactory } from '../../export/encode';
import { exportId, keepAwake } from '../../export/engine';
import { FILM_SOUND, FilmMuxer, filmSoundCodec } from '../../export/film-mux';
import {
  MemoryStore,
  opfsAvailable,
  OpfsStore,
  sweepExportDirectories,
  type ExportStore,
  type FileInfo,
  type RandomAccessFile,
  type StoredFile,
} from '../../export/store';
import { toI420 } from '../../export/yuv';
import type { MixBlock } from '../../playback/protocol';
import { decodeSoundFile } from '../../playback/sound-player';
import { SoundThread, type SoundWorkerFactory } from '../../playback/sound-thread';
import type { MoviesAt } from '../movies/picture-files';
import { FramePool, URGENCY, type FramePoolOptions } from '../frames/pool';

/*
 * The film made in the browser (docs/film-export.md, "Without a server"): the frames are drawn in workers
 * by the function the server draws them with, the mix comes from the sound worker, and the browser's own
 * encoders make the file. It works on a copy of the document, so one can go on editing meanwhile.
 */

export interface FilmProgress {
  stage: 'sound' | 'pictures' | 'finishing';
  /** Frames that are in the file. */
  done: number;
  total: number;
  /** Seconds left; null while nobody can say. */
  left: number | null;
}

export interface BrowserFilm {
  id: string;
  plan: FilmExportPlan;
  /** The film first, then the files beside it. */
  files: StoredFile[];
  warnings: string[];
  /** Takes its files away. */
  dispose(): Promise<void>;
}

/** What stands in for the browser's parts in tests. */
export interface BrowserFilmParts {
  probe?: ConfigProbe;
  encoder?: VideoEncoderFactory;
  frame?: VideoFrameFactory;
  soundCodec?: typeof filmSoundCodec;
  sound?: SoundWorkerFactory;
  decode?: (bytes: Uint8Array) => Promise<PcmSound>;
  frames?: FramePoolOptions;
  store?: ExportStore;
}

export class FilmCancelled extends Error {
  constructor() {
    super('The export was cancelled');
  }
}

const QUALITY = { small: 'draft', good: 'standard', best: 'high' } as const;
/** Bytes of drawn frames that wait to be encoded at most. */
const BYTES_AHEAD = 160 * 2 ** 20;
/** Files only the server makes. */
const SERVER_FILES = { contact_sheet: 'the contact sheet', stems: 'the stems' } as const;

/** What a worker is counted with at least (GB): itself, its copy of a small film, a picture at 1080p. */
const LEAST_GB = 0.75;

/**
 * Workers that draw: all processors but one, and no more than half of the device's memory holds. `need` is
 * what one of them takes for this film at its size (bytes).
 */
export function drawingThreads(
  need: number,
  nav: { hardwareConcurrency?: number; deviceMemory?: number } = typeof navigator === 'undefined'
    ? {}
    : navigator,
): number {
  const cores = nav.hardwareConcurrency ?? 4;
  const memory = nav.deviceMemory ?? 8;
  return Math.max(1, Math.min(6, cores - 1, Math.floor(memory / 2 / Math.max(LEAST_GB, need / 2 ** 30))));
}

export async function makeBrowserFilm(
  source: SceneDoc,
  input: FilmExportInput,
  o: {
    signal?: AbortSignal;
    onProgress?: (p: FilmProgress) => void;
    parts?: BrowserFilmParts;
    movies?: MoviesAt | null;
  } = {},
): Promise<BrowserFilm> {
  const { signal, onProgress, parts = {} } = o;
  const stop = (): void => {
    if (signal?.aborted) throw new FilmCancelled();
  };
  const doc = SceneDoc.fromUpdate(Y.encodeStateAsUpdate(source.ydoc));
  const params = filmExportParamsSchema.parse(input);
  const plan = planFilmExport(doc, params);
  const warnings = [...plan.warnings];
  const { width, height, fps, frames } = plan;

  const wish = { width, height, fps, quality: QUALITY[params.video_quality] };
  const swings = await freshSwings(doc, async () => {
    await new Promise<void>((r) => setTimeout(r, 0));
    stop();
  });
  if (swings.length) warnings.push(freshSwingsWarning(swings));
  const webm = params.codec === 'vp9';
  const encoding =
    (await chooseEncoding(webm ? 'vp9' : 'h264', wish, parts.probe)) ??
    (await chooseEncoding(webm ? 'h264' : 'vp9', wish, parts.probe));
  if (!encoding)
    throw new Error('This browser cannot encode video of this size. Try a smaller size, or another browser.');
  const { container } = encoding;
  if (params.codec === 'prores') warnings.push(`Only the server makes masters: the film is ${container}`);
  else if (container !== (webm ? 'webm' : 'mp4'))
    warnings.push(`This browser has no encoder for ${params.codec}: the film is ${container}`);
  if (params.layers.length) warnings.push('Only the server makes the layers');

  const id = exportId();
  let store = parts.store;
  if (!store && opfsAvailable()) {
    void sweepExportDirectories(new Set([id]));
    store = await OpfsStore.open(id).catch(() => undefined);
  }
  store ??= new MemoryStore();
  const kept = store;
  const sound = new SoundThread('film-export-sound', parts.decode ?? decodeSoundFile, parts.sound);
  const need =
    estimateRenderMemory(doc).bytes + estimateFilmFrameBytes(doc, { width, height, quality: params.quality });
  const pool = new FramePool(
    { doc, revision: () => 1, movies: () => o.movies ?? null },
    { threads: drawingThreads(need), ...parts.frames },
  );
  const awake = keepAwake();
  let encoder: StreamEncoder | null = null;
  let muxer: FilmMuxer | null = null;
  const abort = new AbortController();
  const give = (): void => abort.abort();
  signal?.addEventListener('abort', give);
  try {
    stop();
    // the sound as a whole first: how loud it is decides how loud each piece of it is
    const sounds = doc.listStrips().some((x) => x.type === 'SOUND' && !x.mute);
    const audio = sounds ? await (parts.soundCodec ?? filmSoundCodec)(container) : null;
    if (sounds && !audio) warnings.push('This browser cannot encode sound: the film is silent');
    const wav: [Float32Array[], Float32Array[]] = [[], []];
    const wavWanted = params.files.includes('mix');
    if (audio || (sounds && wavWanted)) {
      onProgress?.({ stage: 'sound', done: 0, total: frames, left: null });
      sound.send(doc, 1);
      const levels = await sound.ask<MixMeasurement | null>({ type: 'measure' });
      stop();
      await sound.ask({ type: 'levels', levels });
    }

    const film: FileInfo = {
      name: `${plan.slug}.${container}`,
      kind: 'sequence',
      pass: null,
      shot: null,
      mime: encoding.mime,
      frames,
      duration_s: frames / fps,
    };
    const file: RandomAccessFile | null = await kept.randomAccess(film);
    const mux = (muxer = new FilmMuxer({
      container,
      video: encoding.muxCodec,
      audio,
      fps,
      frames,
      samples: plan.samples,
      file: file?.writable ?? null,
    }));
    const enc = (encoder = new StreamEncoder({
      encoding,
      width,
      height,
      fps: { num: fps, den: 1 },
      onChunk: (chunk, config) => mux.picture(chunk, config),
      encoderFactory: parts.encoder,
      frameFactory: parts.frame,
    }));

    /** The mix up to a sample of the exported part, a second at a time. */
    let heard = 0;
    const hear = async (until: number): Promise<void> => {
      while ((audio || (sounds && wavWanted)) && heard < Math.min(until, plan.samples)) {
        const count = Math.min(FILM_SOUND.rate, plan.samples - heard);
        const b = await sound.ask<MixBlock & { problems: string[] }>({
          type: 'mix',
          start: plan.sampleFrom + heard,
          count,
        });
        for (const p of b.problems) if (!warnings.includes(p)) warnings.push(p);
        if (wavWanted) {
          wav[0].push(b.left);
          wav[1].push(b.right);
        }
        await mux.sound(b.left, b.right);
        heard += count;
      }
    };

    const keys = new KeyFrameSchedule(
      plan.shots.map((x) => x.start),
      gopFrames(fps),
    );
    const ahead = Math.max(2, Math.min(2 * pool.size, Math.floor(BYTES_AHEAD / (width * height * 4))));
    const waiting: ReturnType<FramePool['draw']>[] = [];
    let asked = 0;
    const began = performance.now();
    const drawn = (frame: number) =>
      pool.draw(
        { frame, width, height, quality: params.quality, options: plan.options },
        URGENCY.EXACT,
        abort.signal,
      );
    for (let i = 0; i < frames; i++) {
      while (asked < frames && waiting.length < ahead) {
        const p = drawn(plan.from + asked++);
        // (a failure is met when its turn comes)
        p.catch(() => undefined);
        waiting.push(p);
      }
      stop();
      const picture = await waiting.shift()!;
      stop();
      if (!picture.data) throw new Error('a frame came without its pixels');
      await hear(Math.round(((i + 1) / fps) * FILM_SOUND.rate));
      await enc.encode(toI420(picture.data, 'rgba', width, height), i, keys.keyFrame(i));
      const spent = (performance.now() - began) / 1000;
      const left = i >= 2 * pool.size ? (spent / (i + 1)) * (frames - i - 1) : null;
      onProgress?.({ stage: 'pictures', done: i + 1, total: frames, left });
    }
    onProgress?.({ stage: 'finishing', done: frames, total: frames, left: null });
    await enc.flush();
    await hear(plan.samples);
    const bytes = await mux.finish();
    const files: StoredFile[] = [bytes ? await kept.bytes(film, bytes) : await file!.close()];

    const put = async (n: string, mime: string, data: Uint8Array | string): Promise<void> => {
      files.push(
        await kept.bytes(
          { name: n, kind: 'manifest', pass: null, shot: null, mime, frames: null, duration_s: null },
          typeof data === 'string' ? new TextEncoder().encode(data) : data,
        ),
      );
    };
    const part = { from: plan.from, frames };
    if (plan.subtitles !== 'NONE') {
      const cues = filmCues(doc, part);
      if (cues.length) {
        await put(`${plan.slug}.srt`, 'application/x-subrip', writeSrt(cues));
        await put(`${plan.slug}.vtt`, 'text/vtt', writeVtt(cues));
        if (plan.subtitles === 'SOFT')
          warnings.push('The subtitles are files beside the film: a switchable track needs the server');
      }
    }
    if (params.files.includes('poster')) {
      const p = await drawn(plan.poster);
      const jpeg = p.data && (await jpegOf(p.data, width, height));
      if (jpeg) await put(`${plan.slug}-poster.jpg`, 'image/jpeg', jpeg);
    }
    if (wavWanted && wav[0].length)
      await put(
        `${plan.slug}-mix.wav`,
        'audio/wav',
        writeWav({ rate: FILM_SOUND.rate, channels: wav.map((x) => joined(x)) }),
      );
    if (params.files.includes('shot_list'))
      await put(`${plan.slug}-shots.csv`, 'text/csv', filmShotList(doc, part));
    if (params.files.includes('credits'))
      await put(`${plan.slug}-credits.txt`, 'text/plain', filmCreditsText(doc));
    for (const [k, words] of Object.entries(SERVER_FILES))
      if (params.files.includes(k as keyof typeof SERVER_FILES))
        warnings.push(`Only the server makes ${words}`);
    stop();
    return { id, plan, files, warnings, dispose: () => kept.dispose() };
  } catch (e) {
    await muxer?.cancel();
    encoder?.close();
    encoder = null;
    await kept.dispose().catch(() => undefined);
    throw signal?.aborted ? new FilmCancelled() : e;
  } finally {
    signal?.removeEventListener('abort', give);
    encoder?.close();
    pool.stop();
    sound.stop();
    awake();
  }
}

function joined(parts: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of parts) {
    out.set(x, at);
    at += x.length;
  }
  return out;
}

async function jpegOf(data: Uint8ClampedArray, width: number, height: number): Promise<Uint8Array | null> {
  if (typeof OffscreenCanvas !== 'function') return null;
  const c = new OffscreenCanvas(width, height);
  c.getContext('2d')?.putImageData(
    new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height),
    0,
    0,
  );
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer());
}
