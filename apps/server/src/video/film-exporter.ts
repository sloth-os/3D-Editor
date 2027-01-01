import { rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  freshSwings,
  freshSwingsWarning,
  SOUND_BUSES,
  aboutLayerFileBytes,
  downscaleRGBA,
  estimateFilmFrameBytes,
  estimateFilmLayersBytes,
  estimateRenderMemory,
  filmCreditsText,
  filmCues,
  filmFramePlan,
  filmLayerShots,
  filmSheetFrames,
  filmShotList,
  planFilmExport,
  renderInOrder,
  round6,
  simulatesRigidBodies,
  writeSrt,
  writeVtt,
  type FilmCodec,
  type FilmExportParams,
  type FilmExportPlan,
  type FilmFrameOptions,
  type FilmFramePlan,
  type SceneDoc,
  type SheetFrame,
  type SoundBus,
} from '@3d-editor/core';
import { ToolError } from '../mcp/agent';
import type { FilmFrameResult, FilmLayersResult, FilmPictures, FilmSoundResult } from '../render/film';
import { freeDisk } from '../render/picture-store';
import type { RenderThread } from '../render/pool';
import type { SoundStoreOptions } from '../render/sound-store';
import type { DocRef, PhysicsFrame, RawFrame } from '../render/protocol';
import {
  MAX_BYTES_AHEAD,
  MAX_PROCESS_DEATHS,
  SEGMENT_FRAMES,
  SEGMENT_MS,
  deathsWarning,
  decideMemory,
  mainThreadError,
  notTheCause,
  removeOutputs,
  sha256File,
  type ExportEnvironment,
} from './exporter';
import { FfmpegProcess, posterArgs, runFfmpeg } from './ffmpeg';
import { checkFilm, type FilmCheck } from './film-check';
import { FILM_ENCODER_MEMORY, filmCodec, filmEncoderArgs, filmExtension, filmMuxArgs } from './film-ffmpeg';
import { LayerArchives, layerPictures } from './film-layers';
import {
  RENDER_PROCESS_SLACK_BYTES,
  ffmpegBytes,
  fewerProcessesWarning,
  outOfMemoryMessage,
  readMachineMemory,
  renderInfo,
  serverBytes,
  type ExportNeeds,
  type ExportRenderInfo,
  type RenderProcessEstimate,
} from './memory';
import { exportToolError } from './plan';
import type { ExportFile, ExportProgress } from './index';

/*
 * One film export, run from its snapshot (docs/film-export.md): the mix first, then the pictures, each
 * once (a frame that shows what the one before it shows is written again), drawn by the leased render
 * processes and written in order into ffmpeg; the shots once more as layers, when they are asked for;
 * then the file with both, a check of it, and what lies beside it. The render processes keep the pictures
 * of shots they draw (render/picture-store.ts), so
 * that the next export, and this one started again after the server stopped, draws only what is new.
 *
 * Leases, memory and render processes that die are treated as in a video export (exporter.ts).
 */

/** Free space on the disk below which no more pictures are kept, and no more layers drawn. */
const MIN_FREE_BYTES = 2 * 1024 ** 3;
/** Pictures on a film's contact sheet at most, and how large (the longer side). */
const MAX_SHEET = 60;
const SHEET_SIDE = 400;
/** Frames planned before other work of the server gets its turn. */
const PLAN_AT_ONCE = 200;

/** Where the pictures of an export come from (`FilmJobInfo.pictures`). */
export interface FilmPictureCounts {
  drawn: number;
  regraded: number;
  kept: number;
  repeated: number;
}

/** What a film export knows of itself (job status `film`). */
export interface FilmJobInfo {
  params: FilmExportParams;
  title: string;
  /** Film frames in the file: first, last (inclusive), how many. */
  from: number;
  to: number;
  frames: number;
  fps: number;
  width: number;
  height: number;
  duration_s: number;
  shots: number;
  /**
   * Pictures of shots drawn for it, finished with another look from the light of earlier exports, and taken
   * from these as they are; and frames that show the same as the frame before them.
   */
  pictures: FilmPictureCounts;
  /** The mix (null before it is made, and without a sound track). */
  sound: FilmSoundInfo | null;
  /** What the finished file holds, and what to look at. */
  check: FilmCheck | null;
  /** How often it was taken up again after the server had stopped. */
  resumed?: number;
}

export interface FilmSoundInfo {
  /** Loudness of the film (LUFS; null: it is silent), what it aims at, its range (LU) and true peak (dBTP). */
  loudness: number | null;
  target: number;
  range: number;
  peak: number;
  /** What the mix was raised by, and the most the limiter took away (dB). */
  gain_db: number;
  limited_db: number;
  /** Loudness of every bus that sounds (LUFS). */
  buses: Partial<Record<SoundBus, number>>;
}

export interface FilmEnvironment extends ExportEnvironment {
  /**
   * The folder of the project's kept pictures, the renderer's version, and the bytes after which an export
   * keeps only finished pictures, without their light; null keeps none.
   */
  pictures: (Pick<FilmPictures, 'dir' | 'version'> & { most: number }) | null;
  /** Pictures of shots by where they come from (metrics). */
  onPictures?(n: Pick<FilmPictureCounts, 'drawn' | 'regraded' | 'kept'>): void;
}

export interface FilmRunInput {
  params: FilmExportParams;
  snapshot: SceneDoc;
  /** The job's directory (exists). */
  dir: string;
  signal: AbortSignal;
  fileUrl(name: string): string;
  onStatus(status: 'running' | 'encoding'): void;
  onProgress(p: ExportProgress): void;
  onRender?(info: ExportRenderInfo): void;
  onWarning(message: string): void;
  onFilm(patch: Partial<FilmJobInfo>): void;
}

export interface FilmRunResult {
  files: ExportFile[];
  plan: FilmExportPlan;
  /** Milliseconds of the parts, and what the pictures' keys and drawing took all render processes (logs). */
  timing: Record<string, number>;
  /** Bytes of the pictures newly kept. */
  stored: number;
}

/** The plan of a film export, its errors as the server's tool errors. */
export function planFilm(doc: SceneDoc, params: FilmExportParams): FilmExportPlan {
  try {
    return planFilmExport(doc, params);
  } catch (err) {
    throw exportToolError(err);
  }
}

/** What a render process needs to draw pictures of the film (and its layers), on top of its base. */
export function filmProcessNeeds(
  doc: SceneDoc,
  options: Pick<FilmFrameOptions, 'width' | 'height' | 'quality'>,
  layers: FilmExportParams['layers'] = [],
): RenderProcessEstimate {
  const { width, height } = options;
  const scene = estimateRenderMemory(doc).bytes;
  const buffers = Math.max(
    estimateFilmFrameBytes(doc, options),
    layers.length ? estimateFilmLayersBytes(doc, { ...options, layers }) : 0,
  );
  // the frame on its way to the server, and a kept picture being packed or unpacked
  const frame = 2 * width * height * 4 + 2 * width * height * 3;
  return {
    scene,
    buffers,
    textures: 0,
    frame,
    total: scene + buffers + frame + RENDER_PROCESS_SLACK_BYTES,
  };
}

/** Bytes to keep free for a picture with layers on its way: packed they are far smaller than they could be. */
const layerItemBytes = (layers: FilmExportParams['layers'], width: number, height: number): number =>
  2 * aboutLayerFileBytes(layers, width, height);

/** What a film export needs of the machine (memory.ts). */
export function filmNeeds(
  doc: SceneDoc,
  plan: FilmExportPlan,
  params: FilmExportParams,
  codec: FilmCodec,
  capacity: number,
): ExportNeeds {
  const { width, height } = plan;
  const { layers } = params;
  // what waits for its turn to be written
  const frame = Math.max(width * height * 4, layers.length ? layerItemBytes(layers, width, height) : 0);
  // decoded sounds stay in the process that mixes them: two channels of 32-bit numbers
  const sounds = params.audio
    ? doc.listSounds().reduce((n, s) => n + (s.source === 'FILE' ? s.duration * 48000 * 8 : 0), 0)
    : 0;
  const small = 4 * SHEET_SIDE * SHEET_SIDE * MAX_SHEET;
  return {
    capacity: Math.max(1, capacity),
    process: filmProcessNeeds(doc, plan.options, layers),
    ffmpeg: ffmpegBytes([{ codec }], FILM_ENCODER_MEMORY[params.video_quality], width, height),
    server: serverBytes(Math.max(1, capacity), frame, MAX_BYTES_AHEAD) + sounds + small,
    encoders: 1,
  };
}

/** Frames of the file that show one picture. */
interface Run {
  /** First frame of the file, and how many. */
  start: number;
  count: number;
  plan: FilmFramePlan;
}

/** The pictures of the film: equal ones next to each other are one. */
async function planRuns(doc: SceneDoc, plan: FilmExportPlan, signal: AbortSignal) {
  const runs: Run[] = [];
  const frames: FilmFramePlan[] = [];
  for (let i = 0; i < plan.frames; i++) {
    const p = filmFramePlan(doc, plan.from + i, plan.options);
    const last = runs[runs.length - 1];
    if (last && last.plan.key === p.key) {
      last.count++;
      frames.push(last.plan);
    } else {
      runs.push({ start: i, count: 1, plan: p });
      frames.push(p);
    }
    if (i % PLAN_AT_ONCE === PLAN_AT_ONCE - 1) {
      await new Promise<void>((r) => setImmediate(r));
      if (signal.aborted) throw cancelled();
    }
  }
  return { runs, frames };
}

/** The frames of the contact sheet: several of each shot of a short film, one of a long one. */
function sheetFrames(doc: SceneDoc, plan: FilmExportPlan): SheetFrame[] {
  const per_shot = plan.shots.length <= 8 ? 3 : plan.shots.length <= 20 ? 2 : 1;
  const all = filmSheetFrames(doc, { per_shot }).filter((f) => f.frame >= plan.from && f.frame <= plan.to);
  if (!all.length) return filmSheetFrames(doc, { frames: [plan.poster] });
  if (all.length <= MAX_SHEET) return all;
  return Array.from({ length: MAX_SHEET }, (_, i) => all[Math.floor((i * all.length) / MAX_SHEET)]);
}

/** Frames per second of late: kept pictures come much faster than drawn ones, so an average misleads. */
class Pace {
  private readonly marks: [number, number][] = [];

  add(done: number): number {
    const now = performance.now();
    this.marks.push([now, done]);
    while (this.marks.length > 2 && now - this.marks[0][0] > 20_000) this.marks.shift();
    const [t, d] = this.marks[0];
    return now > t ? ((done - d) * 1000) / (now - t) : 0;
  }
}

/** Runs a film export to its files; throws (after deleting partial outputs) when it fails or is cancelled. */
export async function runFilmExport(env: FilmEnvironment, input: FilmRunInput): Promise<FilmRunResult> {
  const { snapshot, params, dir, signal } = input;
  const { renderer } = env;
  const warn = input.onWarning;
  const plan = planFilm(snapshot, params);
  plan.warnings.forEach(warn);
  const { width, height, fps } = plan;
  const film = snapshot.getFilm();
  let codec = filmCodec(params.codec, env.encoders);
  let audio = params.audio;
  if (codec === 'vp9' && audio && !env.encoders.has('libopus')) codec = 'h264';
  if (codec !== params.codec)
    warn(
      `codec ${params.codec}: this server's ffmpeg has no ${codec === 'h264' && params.codec === 'vp9' ? 'libvpx-vp9 or libopus' : 'prores_ks'} encoder, so the film is an H.264 MP4`,
    );
  if (audio && codec === 'h264' && !env.encoders.has('aac')) {
    warn("this server's ffmpeg has no AAC encoder: the film has no sound track, its mix is in the WAV file");
    audio = false;
  }
  if (renderer.pool.mode === 'main-thread') throw mainThreadError();
  const memory = await decideMemory(
    renderer.pool,
    filmNeeds(snapshot, plan, params, codec, renderer.pool.capacity),
    { read: env.memory ?? readMachineMemory, contactSheet: false, signal },
  );
  input.onRender?.(renderInfo(memory));
  if (memory.processes < 1) throw new ToolError(outOfMemoryMessage(memory, width, height), 'OUT_OF_MEMORY');
  if (memory.processes < memory.capacity) warn(fewerProcessesWarning(memory));

  // in this copy only: an export writes nothing into the project
  const swings = await freshSwings(snapshot, async () => {
    await new Promise<void>((r) => setImmediate(r));
    if (signal.aborted) throw cancelled();
  });
  if (swings.length) warn(freshSwingsWarning(swings));
  const doc: DocRef = renderer.docRef('film', snapshot);
  const used = new Set<RenderThread>();
  const deaths: Error[] = [];
  const keep = new Set(['job.json', 'snapshot.ybin']);
  const file = (name: string) => path.join(dir, name);
  const timing: Record<string, number> = {};
  let lap = performance.now();
  const mark = (name: string) => {
    const now = performance.now();
    timing[name] = Math.round(now - lap);
    lap = now;
  };
  let encoder: FfmpegProcess | null = null;
  let archives: LayerArchives | null = null;
  let buffersReleased = false;
  const releaseBuffers = () => {
    if (buffersReleased) return;
    buffersReleased = true;
    const documents = !((renderer.pool.activeLongRenders || 0) > 0);
    for (const t of used) if (t.alive) t.releaseBuffers?.({ documents });
  };

  /** Runs `job` on one render process, again on a new one when it died of something else. */
  const onOne = async <T>(job: (t: RenderThread) => Promise<T>): Promise<T> => {
    for (let caused = 0; ;) {
      const lease = await renderer.pool.lease(1, signal);
      const t = lease.threads[0];
      used.add(t);
      try {
        return await job(t);
      } catch (err) {
        if (signal.aborted || t.alive) throw err;
        const e = err instanceof Error ? err : new Error(String(err));
        deaths.push(e);
        if (!notTheCause(e) && ++caused >= MAX_PROCESS_DEATHS) throw err;
      } finally {
        lease.release();
      }
    }
  };

  const simulates = simulatesRigidBodies(snapshot);
  const deathsOf = new Map<string, number>();
  /** Counts a render process that ended at some work; false: it was that work, again and again. */
  const died = (work: string, err: Error): boolean => {
    deaths.push(err);
    if (notTheCause(err)) return true;
    const n = (deathsOf.get(work) ?? 0) + 1;
    deathsOf.set(work, n);
    return n < MAX_PROCESS_DEATHS;
  };

  /** Has pictures drawn by the leased render processes and written in order, a part of them at a time. */
  const inOrder = async <T>(work: {
    name: string;
    count: number;
    /** Bytes of a picture on its way. */
    itemBytes: number;
    /** The scene frames a picture shows. */
    sceneFrames(i: number): number[];
    /** Before each part. */
    before(): Promise<void>;
    render(i: number, t: RenderThread, physics: PhysicsFrame[] | undefined): Promise<T>;
    write(i: number, picture: T): Promise<void>;
  }): Promise<void> => {
    for (let base = 0; base < work.count;) {
      if (signal.aborted) throw cancelled();
      await work.before();
      const count = Math.min(SEGMENT_FRAMES, work.count - base);
      const lease = await renderer.pool.lease(memory.processes, signal);
      for (const t of lease.threads) used.add(t);
      try {
        if (lease.threads.some((t) => t.kind === 'main')) throw mainThreadError();
        let physics: Map<number, PhysicsFrame> | null = null;
        if (simulates) {
          const first = lease.threads.find((t) => t.alive) ?? lease.threads[0];
          const at = Array.from({ length: count }, (_, i) => work.sceneFrames(base + i)).flat();
          if (at.length) physics = await renderer.physics(snapshot, doc, at, first, signal);
          if (!first.alive) {
            if (!died('physics', new Error('the simulation of rigid bodies ended its render process')))
              throw new Error('the simulation of rigid bodies ended its render process again and again');
            continue;
          }
        }
        const from = base;
        const { done } = await renderInOrder<T, RenderThread>({
          count,
          threads: lease.threads,
          maxAhead: 2 * lease.threads.length,
          maxBytes: MAX_BYTES_AHEAD,
          itemBytes: work.itemBytes,
          signal,
          stopAfterMs: SEGMENT_MS,
          retryAfterDeath: (i, err) => died(`${work.name} ${from + i}`, err),
          render: (i, t) => {
            const simulated = physics && work.sceneFrames(from + i).flatMap((f) => physics.get(f) ?? []);
            return work.render(from + i, t, simulated?.length ? simulated : undefined);
          },
          write: (i, picture) => work.write(from + i, picture),
        });
        base += done;
      } finally {
        lease.release();
      }
    }
  };

  try {
    input.onStatus('running');
    const files: ExportFile[] = [];
    const add = async (name: string, f: Omit<ExportFile, 'name' | 'bytes' | 'url' | 'sha256'>) => {
      const st = await stat(file(name));
      files.push({
        name,
        ...f,
        bytes: st.size,
        url: input.fileUrl(name),
        sha256: await sha256File(file(name)),
      });
      keep.add(name);
    };
    const { runs, frames } = await planRuns(snapshot, plan, signal);
    const layered = params.layers.length ? layerPictures(filmLayerShots(snapshot, plan, frames)) : [];
    if (params.layers.length) {
      const drawn = new Set(layered.map((x) => x.shot.id));
      const without = plan.shots.filter((s) => !drawn.has(s.id)).map((s) => s.name);
      if (without.length)
        warn(
          `no layers of shots that show a storyboard panel or a slate: ${without.slice(0, 12).join(', ')}`,
        );
    }
    mark('plan');

    // ---------------------------------------------------------------- sound
    let sound: FilmSoundResult | null = null;
    const wantStems = params.files.includes('stems');
    if (params.audio || params.files.includes('mix') || wantStems) {
      const stopFile = file('.stop');
      const stop = () => void writeFile(stopFile, '').catch(() => undefined);
      signal.addEventListener('abort', stop, { once: true });
      const sounds: SoundStoreOptions | null = env.pictures && {
        ...env.pictures,
        read: params.reuse,
        write: (await freeDisk(env.pictures.dir)) > MIN_FREE_BYTES,
      };
      try {
        sound = await onOne((t) =>
          t.call<FilmSoundResult>({
            type: 'film-sound',
            doc,
            from: plan.sampleFrom,
            samples: plan.samples,
            mix: file('mix.wav'),
            ...(wantStems
              ? {
                  stems: Object.fromEntries(SOUND_BUSES.map((b) => [b, file(`stem-${b.toLowerCase()}.wav`)])),
                }
              : {}),
            ...(sounds ? { sounds } : {}),
            ffmpegPath: env.ffmpegPath,
            stopFile,
          }),
        );
      } finally {
        signal.removeEventListener('abort', stop);
      }
      if (signal.aborted) throw cancelled();
      for (const p of sound.problems) warn(`sound: ${p}`);
      const { loudness, target, range, peak, gain_db, limited_db, buses } = sound;
      const round = (v: number) => Math.round(v * 10) / 10;
      input.onFilm({
        sound: {
          loudness: loudness === null ? null : round(loudness),
          target,
          range: round(range),
          peak: round(peak),
          gain_db: round(gain_db),
          limited_db: round(limited_db),
          buses: Object.fromEntries(Object.entries(buses).map(([b, v]) => [b, round(v)])),
        },
      });
    }
    mark('sound');

    // ---------------------------------------------------------------- picture
    const picture = `.picture.${filmExtension(codec)}`;
    encoder = new FfmpegProcess(
      env.ffmpegPath,
      filmEncoderArgs({
        width,
        height,
        fps,
        codec,
        video_quality: params.video_quality,
        keyframes: plan.shots.map((s) => s.start),
        output: file(picture),
      }),
    );
    const enc = encoder;
    const sheet = params.files.includes('contact_sheet') ? sheetFrames(snapshot, plan) : [];
    const wantSmall = new Set(sheet.map((f) => f.frame - plan.from));
    const small = new Map<number, RawFrame>();
    const k = Math.min(1, SHEET_SIDE / Math.max(width, height));
    const smallSize = {
      width: Math.max(2, Math.round(width * k)),
      height: Math.max(2, Math.round(height * k)),
    };
    const posterAt = params.files.includes('poster') ? plan.poster - plan.from : -1;
    let poster: Promise<void> | null = null;
    const pictures = { drawn: 0, regraded: 0, kept: 0, repeated: plan.frames - runs.length };
    const pace = new Pace();
    pace.add(0);
    let written = 0;
    let stored = 0;
    const total = plan.frames + layered.reduce((n, x) => n + x.frames.length, 0);
    const progress = (shot: string | null) => {
      const speed = pace.add(written);
      input.onProgress({
        frames_done: written,
        frames_total: total,
        fraction: written / total,
        fps: Math.round(speed * 100) / 100,
        eta_s: speed > 0 ? Math.round((total - written) / speed) : null,
        shot,
      });
    };

    const writeRun = async (run: Run, img: FilmFrameResult) => {
      const bytes = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
      for (let i = run.start; i < run.start + run.count; i++) {
        await enc.write(bytes);
        written++;
        env.onFrames?.(1);
        if (wantSmall.has(i))
          small.set(i, {
            ...smallSize,
            data: downscaleRGBA(bytes, width, height, smallSize.width, smallSize.height),
          });
        if (i === posterAt) {
          const p = new FfmpegProcess(
            env.ffmpegPath,
            posterArgs(width, height, file('poster.png'), file('poster.jpg')),
          );
          poster = p.write(bytes).then(() => p.finish());
          // awaited at the end
          poster.catch(() => undefined);
        }
      }
      pictures.drawn += img.drawn;
      pictures.regraded += img.regraded;
      pictures.kept += img.kept;
      timing.keys = (timing.keys ?? 0) + img.key_ms;
      timing.drawing = (timing.drawing ?? 0) + img.draw_ms;
      timing.grading = (timing.grading ?? 0) + img.grade_ms;
      stored += img.stored;
      env.onPictures?.(img);
      if (img.problem) warn(`pictures could not be kept for the next export: ${img.problem}`);
      input.onFilm({ pictures: { ...pictures } });
      progress(run.plan.shots[0]?.shot ?? null);
    };

    let store: FilmPictures | undefined;
    await inOrder<FilmFrameResult>({
      name: 'frame',
      count: runs.length,
      itemBytes: width * height * 4,
      sceneFrames: (i) => runs[i].plan.shots.filter((s) => s.source === 'SHOT').map((s) => s.scene_frame),
      before: async () => {
        if (!env.pictures) return;
        const room = (await freeDisk(env.pictures.dir)) > MIN_FREE_BYTES;
        if (!room) warn('the disk is nearly full: pictures are not kept for the next export');
        const { dir, version } = env.pictures;
        store = { dir, version, read: params.reuse, write: room };
      },
      render: (i, t, physics) =>
        t.call<FilmFrameResult>({
          type: 'film-frame',
          doc,
          frame: plan.from + runs[i].start,
          options: plan.options,
          ...(store ? { pictures: { ...store, light: stored < env.pictures!.most } } : {}),
          ...(physics ? { physics } : {}),
        }),
      write: (i, img) => writeRun(runs[i], img),
    });
    mark('picture');
    for (const k of ['keys', 'drawing', 'grading']) timing[k] = Math.round(timing[k] ?? 0);

    if (!layered.length) input.onStatus('encoding');
    await enc.finish();
    encoder = null;
    mark('encode');

    // ---------------------------------------------------------------- layers
    if (layered.length) {
      const { quality } = plan.options;
      let since = 0;
      const room = async () => {
        since = 0;
        if ((await freeDisk(dir)) < MIN_FREE_BYTES)
          throw new ToolError(
            'The disk is nearly full (less than 2 GB free): export layers of fewer shots (range.shots), or make room.',
            'FAILED',
          );
      };
      archives = new LayerArchives(dir, snapshot, plan, params.layers, add);
      const into = archives;
      await inOrder<FilmLayersResult>({
        name: 'layers',
        count: layered.length,
        itemBytes: layerItemBytes(params.layers, width, height),
        sceneFrames: (i) => [layered[i].frames[0].scene_frame],
        before: room,
        render: (i, t, physics) =>
          t.call<FilmLayersResult>({
            type: 'film-layers',
            doc,
            shot: layered[i].shot.id,
            scene_frame: layered[i].frames[0].scene_frame,
            options: { width, height, quality, layers: params.layers },
            ...(physics ? { physics } : {}),
          }),
        write: async (i, picture) => {
          await into.add(layered[i], picture);
          since += picture.data.length * layered[i].frames.length;
          if (since > MIN_FREE_BYTES / 4) await room();
          timing.drawing_layers = (timing.drawing_layers ?? 0) + picture.ms;
          written += layered[i].frames.length;
          env.onFrames?.(layered[i].frames.length);
          progress(layered[i].shot.id);
        },
      });
      await into.finish();
      archives = null;
      timing.drawing_layers = Math.round(timing.drawing_layers ?? 0);
      input.onStatus('encoding');
      mark('layers');
    }

    // ---------------------------------------------------------------- the file, and what lies beside it
    const cues = plan.subtitles === 'NONE' ? [] : filmCues(snapshot, plan);
    if (cues.length) {
      await writeFile(file('subtitles.srt'), writeSrt(cues));
      await writeFile(file('subtitles.vtt'), writeVtt(cues));
    }
    const soft = plan.subtitles === 'SOFT' && cues.length > 0;
    if (plan.subtitles === 'SOFT' && !cues.length)
      warn('the film has no subtitles for a track: make them first (film.subtitles)');
    const name = `${plan.slug}.${filmExtension(codec)}`;
    const muxed = `.film.${filmExtension(codec)}`;
    await runFfmpeg(
      env.ffmpegPath,
      filmMuxArgs({
        video: file(picture),
        sound: audio ? file('mix.wav') : null,
        subtitles: soft ? file('subtitles.srt') : null,
        output: file(muxed),
        codec,
        audio_bitrate: params.audio_bitrate,
        from: plan.from,
        fps,
        title: film.title,
        author: film.author,
      }),
      { signal },
    );
    await rename(file(muxed), file(name));
    await rm(file(picture), { force: true });
    mark('mux');
    const check = await checkFilm(
      env.ffmpegPath,
      file(name),
      { plan, frames, audio, subtitles: soft, target: sound?.loudness == null ? null : sound.target },
      signal,
    );
    input.onFilm({ check });
    mark('check');

    const duration_s = round6(plan.frames / fps);
    await add(name, { kind: 'film', frames: plan.frames, duration_s });
    if (cues.length) for (const ext of ['srt', 'vtt']) await add(`subtitles.${ext}`, { kind: 'subtitles' });
    if (params.files.includes('mix') || (params.audio && !audio))
      await add('mix.wav', { kind: 'sound', duration_s });
    for (const bus of wantStems ? (sound?.stems ?? []) : [])
      await add(`stem-${bus.toLowerCase()}.wav`, { kind: 'sound', duration_s });
    if (poster) {
      await (poster as Promise<void>);
      for (const ext of ['png', 'jpg']) await add(`poster.${ext}`, { kind: 'poster' });
    }
    const shown = sheet.filter((f) => small.has(f.frame - plan.from));
    if (shown.length) {
      const laid = await onOne((t) =>
        t.call<RawFrame>({
          type: 'film-sheet',
          frames: shown.map((f) => small.get(f.frame - plan.from)!),
          labels: shown.map((f) => ({ name: f.name, timecode: f.timecode })),
        }),
      );
      const p = new FfmpegProcess(
        env.ffmpegPath,
        posterArgs(laid.width, laid.height, file('contact-sheet.png'), file('.sheet.jpg')),
      );
      await p.write(new Uint8Array(laid.data.buffer, laid.data.byteOffset, laid.data.byteLength));
      await p.finish();
      await add('contact-sheet.png', { kind: 'contact_sheet' });
    }
    if (params.files.includes('shot_list')) {
      await writeFile(file('shots.csv'), filmShotList(snapshot, plan));
      await add('shots.csv', { kind: 'text' });
    }
    if (params.files.includes('credits')) {
      await writeFile(file('credits.txt'), filmCreditsText(snapshot));
      await add('credits.txt', { kind: 'text' });
    }
    releaseBuffers();
    if (deaths.length) warn(deathsWarning(deaths));
    // the mix that only the film needed, and everything in between
    await removeOutputs(dir, keep);
    // (the film first)
    files.sort((a, b) => Number(a.kind === 'layers') - Number(b.kind === 'layers'));
    mark('files');
    return { files, plan, timing, stored };
  } catch (err) {
    releaseBuffers();
    await encoder?.kill().catch(() => undefined);
    await archives?.leave().catch(() => undefined);
    await removeOutputs(dir, new Set(['job.json', 'snapshot.ybin']));
    throw signal.aborted && !(err instanceof ToolError) ? cancelled() : err;
  }
}

function cancelled(): Error {
  const e = new Error('export cancelled');
  e.name = 'ExportCancelledError';
  return e;
}
