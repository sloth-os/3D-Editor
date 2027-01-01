import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  checkReport,
  encodePNG,
  filmExportSize,
  filmFramePlan,
  filmLooks,
  filmScenes,
  filmTimeline,
  greyPicture,
  isAsBad,
  markAccepted,
  lookLine,
  renderInOrder,
  sheetPictureWidth,
  simulatesRigidBodies,
  sortFindings,
  type BoardMode,
  type FilmFinding,
  type FilmFrameOptions,
  type FilmListening,
  type FilmLook,
  type FilmPick,
  type FilmQuality,
  type FilmStepId,
  type MixMeasurement,
  type SceneDoc,
  type SoundBus,
} from '@3d-editor/core';
import { ToolError } from '../mcp/agent';
import { errorMessage } from '../observability/tracing';
import type { Renderer } from '../render';
import type { FilmFrameResult, FilmPictures } from '../render/film';
import type { MovieImported, MovieRequest } from './movies';
import { freeDisk, rendererVersion } from '../render/picture-store';
import { MAX_SHARED_RENDERS, type RenderLease, type RenderThread } from '../render/pool';
import { abortable } from '../render/path-trace';
import type { DocRef, PhysicsFrame, RawFrame } from '../render/protocol';
import type { ServiceContext } from '../services';
import { MAX_BYTES_AHEAD, MAX_PROCESS_DEATHS, notTheCause } from '../video/exporter';
import { filmProcessNeeds } from '../video/film-exporter';
import { FfmpegProcess, ffmpegEncoders, hasFfmpeg, posterArgs, runFfmpeg } from '../video/ffmpeg';
import { exportMemory, readMachineMemory, serverBytes } from '../video/memory';
import { mediaCall, receive, type MediaCall, type MediaRequest, type Received } from './import';
import type { FilmAnswers, FilmOverviewData, FilmQuestion, FilmQuestions, FilmTopic } from './ask';

/*
 * What agents and hosts see, hear and learn of a film without exporting it (docs/mcp.md, "Film"): how far
 * it is, pictures of any of its frames, what its sound is like, what is wrong with it. The MCP tools
 * (mcp/film-tools.ts) and the REST routes (api/film.ts) call it. All the reading and drawing is done by the
 * render processes; pictures come from the ones kept between exports and are kept for the next.
 *
 * An answer has to arrive while its client still waits (often 60 s), so a call stops by itself in time and
 * says what is left.
 */

/** What a call works on: an open project. */
export interface FilmTarget {
  id: string;
  scene: SceneDoc;
}

export interface CallOptions {
  signal?: AbortSignal;
  /** How far the call is: pictures or parts done of all. */
  onProgress?(done: number, of: number, what: string): void;
}

/** Pictures on a sheet, and single ones, at most in one call. */
export const MAX_SHEET_LOOKS = 48;
export const MAX_SINGLE_LOOKS = 8;
/** Width of a sheet that a model still sees in all its pixels, and of a picture on its own. */
export const SHEET_WIDTH = 1568;
const SINGLE_WIDTH = 960;
/** No picture is started this long after a call began. */
const DRAW_FOR_MS = 40_000;
/** A film whose sounds are not made by then is heard by the next call, which goes on from there. */
const LISTEN_FOR_MS = 40_000;
/** Shots looked at for their exposure this long at most. */
const LOOK_FOR_MS = 35_000;
/** Render processes a call takes at most: exports and other agents need some too. */
const MAX_PROCESSES = 3;
/** Pictures one render process draws before a second is asked for. */
const PICTURES_PER_PROCESS = 3;
const MIN_FREE_BYTES = 2 * 1024 ** 3;

export interface FilmLookRequest extends FilmPick {
  /** Skips the first pictures of the pick: where the call before stopped. */
  skip?: number;
  /** Most pictures. */
  limit?: number;
  /** Width of a picture in pixels. */
  width?: number;
  quality?: FilmQuality;
  /** All on one labelled sheet (default: as soon as there are several). */
  sheet?: boolean;
  columns?: number;
  labels?: boolean;
  /** Without colours: light and dark alone. */
  grey?: boolean;
  boards?: BoardMode;
  /** False leaves out titles and everything else that lies over the shots. */
  strips?: boolean;
  /** Without motion blur, lens blur and grain. */
  plain?: boolean;
}

/** A picture to send. */
export interface FilmImage {
  data: Uint8Array;
  mime: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
}

export interface FilmSeen {
  /** One sheet, or one picture for every look. */
  images: FilmImage[];
  sheet: boolean;
  looks: FilmLook[];
  /** One line for every picture. */
  lines: string[];
  /** Shots, scenes and frames that there are not. */
  unknown: string[];
  /** Pictures of the whole pick, and where to go on (null: all were drawn). */
  of: number;
  next: number | null;
  /** Pictures of shots drawn, finished anew from kept light, and taken from the kept ones. */
  drawn: number;
  regraded: number;
  kept: number;
  seconds: number;
  warnings: string[];
}

export interface FilmHearRequest {
  /** Film frames; `to` is the first one not heard. */
  from?: number;
  to?: number;
  buses?: SoundBus[];
  /** Leaves the picture out. */
  picture?: boolean;
  /** The sound as a file beside it: small (AAC) or as it is (WAV). */
  file?: 'NONE' | 'M4A' | 'WAV';
}

export interface FilmHeard {
  /** Null when the time was too short for all its sounds. */
  heard: Omit<FilmListening & { samples: number }, 'image' | 'measurement'> | null;
  /** The share of the film whose sounds are ready for the next call; 1 when it was heard. */
  ready: number;
  image: FilmImage | null;
  /** The file in the render store. */
  file: { render: string; name: string; mime: string; bytes: number } | null;
  seconds: number;
  warnings: string[];
}

export interface FilmCheckRequest {
  scenes?: string[];
  shots?: string[];
  /** Look through the cameras for people and things that jump (default true). */
  continuity?: boolean;
  /** Also small renders of the shots: too dark, blown out, faces in the dark. */
  pictures?: boolean;
  /** Also everybody's movement, frame by frame: feet, joints, arms, stillness. */
  motion?: boolean;
  /** Also the mix: too loud, too soft, speech drowned. */
  sound?: boolean;
  min_severity?: 'error' | 'warning' | 'info';
  /** Also what is accepted as meant (film.finding_accept). */
  accepted?: boolean;
}

export interface FilmCheckAnswer extends Omit<ReturnType<typeof checkReport>, 'findings'> {
  findings: ReturnType<typeof checkReport>['findings'];
  /** Shots whose pictures were looked at, and those there was no time for. */
  looked: number;
  /** Shots whose people were watched as they move. */
  watched: number;
  not_looked: string[];
  listened: boolean;
  /** Below 1 the sound was asked for, and the time too short: the next call goes on from there. */
  sound_ready: number;
  /** Findings below `min_severity` that are left out. */
  left_out: number;
  seconds: number;
}

/** What an earlier listening measured of the whole film. */
interface Measured {
  version: number;
  measurement: MixMeasurement;
}

const seconds = (since: number): number => Math.round((performance.now() - since) / 100) / 10;

export class FilmService {
  private readonly measured = new WeakMap<object, Measured>();
  private readonly controller = new AbortController();

  constructor(private readonly ctx: ServiceContext) {}

  private get renderer(): Renderer {
    return this.ctx.services.renderer;
  }

  /** Stops what the service is doing (the server ends). */
  close(): void {
    this.controller.abort();
  }

  private signalOf(o: CallOptions): AbortSignal {
    return o.signal ? AbortSignal.any([o.signal, this.controller.signal]) : this.controller.signal;
  }

  // ---------------------------------------------------------------- render processes

  /**
   * Render processes for a call: one without waiting for exports, more when they are free. A long render
   * that waits its turn would keep the caller waiting for minutes.
   */
  private lease(want: number, signal: AbortSignal): Promise<RenderLease> {
    const { pool } = this.renderer;
    const n = Math.min(want, pool.capacity);
    return n > 1 && pool.activeLongRenders < MAX_SHARED_RENDERS
      ? pool.lease(n, signal)
      : pool.lease(1, signal, { interactive: true });
  }

  /** Asks a render process about the film; asks another when the process died of something else. */
  async ask<K extends FilmTopic>(
    target: FilmTarget,
    ask: K,
    what: FilmQuestions[K],
    signal: AbortSignal,
  ): Promise<FilmAnswers[K]> {
    const doc = this.renderer.docRef(target.id, target.scene);
    for (let tries = 0; ;) {
      const lease = await this.lease(1, signal);
      const t = lease.threads[0];
      try {
        return await abortable(
          t.call<FilmAnswers[K]>({
            type: 'film-ask',
            doc,
            question: { ask, what } as FilmQuestion,
          }),
          signal,
        );
      } catch (err) {
        if (signal.aborted || t.alive || !notTheCause(err as Error) || ++tries >= MAX_PROCESS_DEATHS)
          throw err;
      } finally {
        lease.release();
      }
    }
  }

  // ---------------------------------------------------------------- how far it is

  async overview(
    target: FilmTarget,
    o: { scene?: string; step?: FilmStepId; detail?: boolean } = {},
    call: CallOptions = {},
  ): Promise<FilmOverviewData> {
    if (o.scene !== undefined) {
      const numbers = filmScenes(target.scene).flatMap((s) => (s.number ? [s.number] : []));
      if (!numbers.includes(o.scene))
        throw new ToolError(
          `The film has no scene ${o.scene}: ${
            numbers.length ? `it has ${numbers.join(', ')}` : 'it has no script yet (film.script_set)'
          }.`,
          'NOT_FOUND',
        );
    }
    return this.ask(target, 'overview', o, this.signalOf(call));
  }

  // ---------------------------------------------------------------- pictures

  async look(target: FilmTarget, req: FilmLookRequest = {}, call: CallOptions = {}): Promise<FilmSeen> {
    const t0 = performance.now();
    const signal = this.signalOf(call);
    const { scene: doc } = target;
    const { looks: all, unknown } = filmLooks(doc, req);
    if (!all.length)
      throw new ToolError(
        unknown.length
          ? `The film has no ${unknown.join(', no ')}.`
          : req.notes
            ? req.notes === true
              ? 'The review has no open notes here (film.note_set writes them).'
              : `The review has no notes here that are ${req.notes === 'DONE' ? 'done and wait for a look' : 'to do'}; notes: true shows all open ones.`
            : 'The film has no shots yet: film.shots_from_script makes them from the script, desk.shot_add adds one.',
        'NOT_FOUND',
      );
    const skip = Math.min(req.skip ?? 0, all.length);
    const rest = all.slice(skip);
    const sheet = req.sheet ?? rest.length > 1;
    const most = sheet ? MAX_SHEET_LOOKS : MAX_SINGLE_LOOKS;
    const looks = rest.slice(0, Math.min(req.limit ?? (sheet ? 24 : 4), most));
    if (!looks.length)
      throw new ToolError(`There are ${all.length} pictures: skip ${skip} leaves none.`, 'NOT_FOUND');

    const columns = sheet ? Math.min(req.columns ?? 4, looks.length) : 1;
    const width = Math.round(req.width ?? (sheet ? sheetPictureWidth(columns, SHEET_WIDTH) : SINGLE_WIDTH));
    const options: FilmFrameOptions = {
      ...filmExportSize(doc.getRender(), { width }),
      quality: req.quality ?? (sheet ? 'draft' : 'standard'),
      boards: req.boards ?? 'MISSING',
      ...(req.notes ? { notes: req.notes } : {}),
      ...(req.strips === false ? { strips: false, subtitles: false } : {}),
      ...((req.plain ?? sheet) ? { plain: true } : {}),
    };
    const warnings: string[] = [];
    const pictures = await this.pictures(target, looks, options, signal, warnings, call, t0);
    const done = looks.slice(0, pictures.frames.length);
    if (!done.length) throw new ToolError('No picture was drawn in time: ask for fewer or smaller ones.');

    const images: FilmImage[] = [];
    if (sheet) {
      const laid = await this.onOne(signal, (t) =>
        t.call<RawFrame>({
          type: 'film-sheet',
          frames: pictures.frames,
          labels: done.map((l, i) => ({ name: `${skip + i + 1}  ${l.name}`, timecode: l.timecode })),
          options: { columns, labels: req.labels ?? true, grey: req.grey ?? false },
        }),
      );
      images.push(await this.encode(laid));
    } else
      for (const f of pictures.frames) {
        if (req.grey) greyPicture(f);
        images.push(await this.encode(f));
      }
    const end = skip + done.length;
    return {
      images,
      sheet,
      looks: done,
      lines: done.map((l, i) => lookLine(l, skip + i + 1, !!l.shot && l.shot === done[i - 1]?.shot)),
      unknown,
      of: all.length,
      next: end < all.length ? end : null,
      drawn: pictures.drawn,
      regraded: pictures.regraded,
      kept: pictures.kept,
      seconds: seconds(t0),
      warnings,
    };
  }

  /** Draws frames of the film side by side, as many of the first ones as there is time for. */
  private async pictures(
    target: FilmTarget,
    looks: readonly FilmLook[],
    options: FilmFrameOptions,
    signal: AbortSignal,
    warnings: string[],
    call: CallOptions,
    t0: number,
  ): Promise<{ frames: RawFrame[]; drawn: number; regraded: number; kept: number }> {
    const { scene: snapshot } = target;
    const doc = this.renderer.docRef(target.id, snapshot);
    const store = await this.keptPictures(target.id);
    const out = { frames: [] as RawFrame[], drawn: 0, regraded: 0, kept: 0 };
    const problems = new Set<string>();
    let deaths = 0;
    while (out.frames.length < looks.length) {
      const left = DRAW_FOR_MS - (performance.now() - t0);
      if (left <= 0 && out.frames.length) break;
      const base = out.frames.length;
      const part = looks.slice(base);
      const want = Math.min(MAX_PROCESSES, Math.ceil(part.length / PICTURES_PER_PROCESS));
      const lease = await this.lease(want > 1 ? this.processesFor(snapshot, options, want) : 1, signal);
      try {
        const physics = await this.simulated(snapshot, doc, part, options, lease.threads[0], signal);
        const run = await renderInOrder<FilmFrameResult, RenderThread>({
          count: part.length,
          threads: lease.threads,
          maxAhead: 2 * lease.threads.length,
          maxBytes: MAX_BYTES_AHEAD,
          itemBytes: options.width * options.height * 4,
          signal,
          stopAfterMs: Math.max(0, left),
          retryAfterDeath: (_i, err) => notTheCause(err) || ++deaths < MAX_PROCESS_DEATHS,
          render: (i, t) => {
            const simulated = physics?.get(part[i].frame);
            return t.call<FilmFrameResult>({
              type: 'film-frame',
              doc,
              frame: part[i].frame,
              options,
              ...(store ? { pictures: store } : {}),
              ...(simulated?.length ? { physics: simulated } : {}),
            });
          },
          write: (_i, img) => {
            out.frames.push({ width: img.width, height: img.height, data: img.data });
            out.drawn += img.drawn;
            out.regraded += img.regraded;
            out.kept += img.kept;
            if (img.problem) problems.add(img.problem);
            call.onProgress?.(
              out.frames.length,
              looks.length,
              `${out.frames.length} of ${looks.length} pictures`,
            );
            return Promise.resolve();
          },
        });
        if (!run.threadsLost && run.done < part.length) break;
        if (run.threadsLost && ++deaths >= MAX_PROCESS_DEATHS)
          throw run.deaths[0] ?? new Error('the render processes ended');
      } finally {
        lease.release();
      }
    }
    for (const p of problems) warnings.push(`pictures could not be kept for the next look: ${p}`);
    for (const source of ['drawn', 'regraded', 'kept'] as const)
      this.ctx.metrics.filmPictures.inc({ source }, out[source]);
    return out;
  }

  /** How many render processes the free memory allows for pictures like these. */
  private processesFor(doc: SceneDoc, options: FilmFrameOptions, want: number): number {
    const needs = {
      capacity: want,
      process: filmProcessNeeds(doc, options),
      ffmpeg: 0,
      server: serverBytes(want, options.width * options.height * 4, MAX_BYTES_AHEAD),
      encoders: 0,
    };
    return Math.max(1, exportMemory(needs, { machine: readMachineMemory() }).processes);
  }

  /** The rigid bodies of the shots in these pictures, simulated once. By film frame. */
  private async simulated(
    doc: SceneDoc,
    ref: DocRef,
    looks: readonly FilmLook[],
    options: FilmFrameOptions,
    thread: RenderThread,
    signal: AbortSignal,
  ): Promise<Map<number, PhysicsFrame[]> | null> {
    if (!simulatesRigidBodies(doc)) return null;
    const plans = looks.map((l) => ({
      frame: l.frame,
      at: filmFramePlan(doc, l.frame, options).shots.flatMap((s) =>
        s.source === 'SHOT' ? [s.scene_frame] : [],
      ),
    }));
    const frames = plans.flatMap((p) => p.at);
    const got = frames.length ? await this.renderer.physics(doc, ref, frames, thread, signal) : null;
    return got && new Map(plans.map((p) => [p.frame, p.at.flatMap((f) => got.get(f) ?? [])]));
  }

  /** Where the pictures of a project's film are kept (null: nowhere). */
  private async keptPictures(project: string): Promise<FilmPictures | null> {
    const { filmCacheDir, filmCacheMaxBytes } = this.ctx.config;
    if (!(filmCacheMaxBytes > 0) || !filmCacheDir) return null;
    const dir = path.join(filmCacheDir, project);
    return {
      dir,
      version: await rendererVersion(),
      read: true,
      write: (await freeDisk(filmCacheDir)) > MIN_FREE_BYTES,
    };
  }

  private async onOne<T>(signal: AbortSignal, job: (t: RenderThread) => Promise<T>): Promise<T> {
    const lease = await this.lease(1, signal);
    try {
      return await abortable(job(lease.threads[0]), signal);
    } finally {
      lease.release();
    }
  }

  /** JPEG where ffmpeg can make one (a sheet as PNG is four times the size), else PNG. */
  private async encode(p: RawFrame): Promise<FilmImage> {
    const { width, height } = p;
    const bytes = new Uint8Array(p.data.buffer, p.data.byteOffset, p.data.byteLength);
    const { ffmpegPath } = this.ctx.config;
    if (await hasFfmpeg(ffmpegPath)) {
      const dir = await mkdtemp(path.join(tmpdir(), '3d-film-'));
      try {
        const [png, jpeg] = [path.join(dir, 'p.png'), path.join(dir, 'p.jpg')];
        const ff = new FfmpegProcess(ffmpegPath, posterArgs(width, height, png, jpeg));
        await ff.write(bytes);
        await ff.finish();
        return { data: new Uint8Array(await readFile(jpeg)), mime: 'image/jpeg', width, height };
      } catch (err) {
        this.ctx.log.warn({ err: errorMessage(err) }, 'a film picture could not be made a JPEG');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
    return { data: encodePNG(p), mime: 'image/png', width, height };
  }

  // ---------------------------------------------------------------- sound

  async listen(target: FilmTarget, req: FilmHearRequest = {}, call: CallOptions = {}): Promise<FilmHeard> {
    const t0 = performance.now();
    const signal = this.signalOf(call);
    const { scene: doc } = target;
    if (!filmTimeline(doc).length)
      throw new ToolError('The film has no shots yet, so there is nothing to hear.', 'NOT_FOUND');
    const { ffmpegPath } = this.ctx.config;
    const warnings: string[] = [];
    const dir = await mkdtemp(path.join(tmpdir(), '3d-film-'));
    const stopFile = path.join(dir, 'stop');
    const stop = () => void writeFile(stopFile, '').catch(() => undefined);
    signal.addEventListener('abort', stop, { once: true });
    const until = Date.now() + LISTEN_FOR_MS;
    const wav = path.join(dir, 'film.wav');
    const file = req.file ?? 'M4A';
    try {
      const { version } = this.renderer.docRef(target.id, doc);
      const known = this.measured.get(doc.ydoc);
      const store = await this.keptPictures(target.id);
      const answer = await this.ask(
        target,
        'listen',
        {
          from: req.from,
          to: req.to,
          buses: req.buses,
          width: req.picture === false ? 0 : SHEET_WIDTH,
          ...(known?.version === version ? { measured: known.measurement } : {}),
          ...(store ? { sounds: store } : {}),
          until,
          ...(file === 'NONE' ? {} : { wav }),
          ffmpegPath,
          dir,
          stopFile,
        },
        signal,
      );
      const { measurement } = answer;
      if (measurement) this.measured.set(doc.ydoc, { version, measurement });
      if ('ready' in answer)
        return { heard: null, ready: answer.ready, image: null, file: null, seconds: seconds(t0), warnings };
      const { image, measurement: _, ...heard } = answer;
      return {
        heard,
        ready: 1,
        image: image && (await this.encode(image)),
        file: file === 'NONE' ? null : await this.keepSound(target.id, dir, wav, file, warnings, signal),
        seconds: seconds(t0),
        warnings,
      };
    } finally {
      signal.removeEventListener('abort', stop);
      // a process still at work ends at the stop file: leave it time to see it
      if (signal.aborted) setTimeout(() => void rm(dir, { recursive: true, force: true }), 30_000).unref();
      else await rm(dir, { recursive: true, force: true });
    }
  }

  private async keepSound(
    project: string,
    dir: string,
    wav: string,
    format: 'M4A' | 'WAV',
    warnings: string[],
    signal: AbortSignal,
  ): Promise<FilmHeard['file']> {
    const { ffmpegPath } = this.ctx.config;
    let out = { path: wav, name: 'film.wav', mime: 'audio/wav' };
    if (format === 'M4A' && (await ffmpegEncoders(ffmpegPath)).has('aac')) {
      const m4a = path.join(dir, 'film.m4a');
      await runFfmpeg(
        ffmpegPath,
        [
          ...['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-f', 'wav', '-i', wav],
          ...['-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', m4a],
        ],
        { signal },
      );
      out = { path: m4a, name: 'film.m4a', mime: 'audio/mp4' };
    }
    const data = new Uint8Array(await readFile(out.path));
    const render = this.ctx.services.renderStore.put(project, [{ name: out.name, mime: out.mime, data }]);
    if (!render) {
      warnings.push('the sound file is too large to be kept: listen to a shorter stretch');
      return null;
    }
    return { render, name: out.name, mime: out.mime, bytes: data.byteLength };
  }

  // ---------------------------------------------------------------- files from outside

  /** Gets a file that is sent along or lies at an address. */
  received(req: MediaRequest): Promise<Received> {
    return receive(req, this.ctx.fetch);
  }

  /** Makes a file into the operator call that brings it into a project. */
  media(req: MediaRequest, received?: Received): Promise<MediaCall> {
    return mediaCall(req, { ffmpegPath: this.ctx.config.ffmpegPath, fetch: this.ctx.fetch }, received);
  }

  /** Makes a moving picture, or the finished pictures of shots, into the calls that bring them into a project. */
  async movie(
    target: FilmTarget,
    { bytes, file }: Received,
    req: MovieRequest,
    call: CallOptions = {},
  ): Promise<MovieImported> {
    const { movies } = this.ctx.services;
    const name = req.name?.trim() || file.replace(/\.[a-z0-9]{2,8}$/i, '').trim();
    return movies.import(target, await movies.receive(bytes), { ...req, name }, this.signalOf(call));
  }

  // ---------------------------------------------------------------- what is wrong with it

  async check(
    target: FilmTarget,
    req: FilmCheckRequest = {},
    call: CallOptions = {},
  ): Promise<FilmCheckAnswer> {
    const t0 = performance.now();
    const signal = this.signalOf(call);
    const { scene: doc } = target;
    const picked = this.shotsOf(doc, req);
    const parts = [
      this.ask(
        target,
        'check',
        { scenes: req.scenes, shots: req.shots && picked.map((s) => s.id), continuity: req.continuity },
        signal,
      ),
      req.sound && picked.length ? this.listen(target, { picture: false, file: 'NONE' }, { signal }) : null,
      // (one after the other: both take all the processes there are)
      (async () => {
        const seen = req.pictures ? await this.lookAt(target, picked, 'look', signal, call, t0) : null;
        const moves = req.motion ? await this.lookAt(target, picked, 'watch', signal, call, t0) : null;
        return { seen, moves };
      })(),
    ] as const;
    const [found, heard, { seen, moves }] = await Promise.all(parts);
    const all = [
      ...found,
      ...(heard?.heard?.findings ?? []),
      ...(seen?.findings ?? []),
      ...(moves?.findings ?? []),
    ];
    const least = req.min_severity ?? 'info';
    const bad = markAccepted(
      doc,
      all.filter((f) => isAsBad(f, least)),
    );
    const told = sortFindings(req.accepted ? bad : bad.filter((f) => !f.accepted));
    return {
      ...checkReport(doc, told, bad.length - told.length),
      looked: seen?.looked ?? 0,
      watched: moves?.looked ?? 0,
      not_looked: [...new Set([...(seen?.not_looked ?? []), ...(moves?.not_looked ?? [])])],
      listened: !!heard?.heard,
      sound_ready: heard?.ready ?? 1,
      left_out: all.length - bad.length,
      seconds: seconds(t0),
    };
  }

  /** The shots of the film a check is about. */
  private shotsOf(doc: SceneDoc, req: FilmCheckRequest): { id: string; name: string; camera: boolean }[] {
    const film = filmTimeline(doc);
    const { unknown } = filmLooks(doc, { scenes: req.scenes, shots: req.shots });
    if (unknown.length) throw new ToolError(`The film has no ${unknown.join(', no ')}.`, 'NOT_FOUND');
    const all = !req.scenes && !req.shots;
    return film.shots
      .filter(
        (s) =>
          all ||
          req.scenes?.includes(s.film.scene) ||
          req.shots?.some((r) => r === s.shot.id || r === s.shot.name),
      )
      .map((s) => ({ id: s.shot.id, name: s.shot.name, camera: !!s.shot.camera }));
  }

  /** Looks at a small picture of every shot, or at how its people move, for as long as there is time. */
  private async lookAt(
    target: FilmTarget,
    shots: readonly { id: string; name: string; camera: boolean }[],
    ask: 'look' | 'watch',
    signal: AbortSignal,
    call: CallOptions,
    t0: number,
  ): Promise<{ findings: FilmFinding[]; looked: number; not_looked: string[] }> {
    const doc = this.renderer.docRef(target.id, target.scene);
    const todo = shots.filter((s) => s.camera);
    const findings: FilmFinding[] = [];
    if (!todo.length) return { findings, looked: 0, not_looked: [] };
    let deaths = 0;
    const lease = await this.lease(
      Math.min(MAX_PROCESSES, Math.ceil(todo.length / PICTURES_PER_PROCESS)),
      signal,
    );
    try {
      const run = await renderInOrder<FilmFinding[], RenderThread>({
        count: todo.length,
        threads: lease.threads,
        maxAhead: 2 * lease.threads.length,
        maxBytes: Infinity,
        itemBytes: 0,
        signal,
        stopAfterMs: Math.max(0, LOOK_FOR_MS - (performance.now() - t0)),
        retryAfterDeath: () => ++deaths < MAX_PROCESS_DEATHS,
        render: (i, t) =>
          t.call<FilmFinding[]>({
            type: 'film-ask',
            doc,
            question: { ask, what: { shot: todo[i].id } },
          }),
        write: (i, f) => {
          findings.push(...f);
          call.onProgress?.(
            i + 1,
            todo.length,
            `${ask === 'look' ? 'looked at' : 'watched'} ${i + 1} of ${todo.length} shots`,
          );
          return Promise.resolve();
        },
      });
      return { findings, looked: run.done, not_looked: todo.slice(run.done).map((s) => s.name) };
    } finally {
      lease.release();
    }
  }
}
