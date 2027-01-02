import { createWriteStream } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  SceneDoc,
  filmTimeline,
  shotOfRow,
  type ImportCall,
  type PictureRow,
  type ReturnedShot,
  type SceneDoc as Doc,
} from '@3d-editor/core';
import { ToolError } from '../mcp/agent';
import { errorMessage } from '../observability/tracing';
import { freeDisk } from '../render/picture-store';
import type { ServiceContext } from '../services';
import { hasFfmpeg } from '../video/ffmpeg';
import type { Room } from '../sync/room';
import { mediaCall } from './import';
import {
  MAX_MOVIE_UPLOAD,
  beginning,
  movieContainer,
  openPictureArchive,
  takeFilmApart,
  type MovieFacts,
  type TakeApart,
} from './movie-import';
import { MovieStore } from './movie-store';

/*
 * Moving pictures of projects on the server: brings them in (media_import and POST /api/projects/:id/movies give the same
 * answer: the calls that bring them into the project), gives their files out, and deletes those nobody has any more.
 */

/** What a file is called without its ending: `Comp v2.mp4` is the moving picture 'Comp v2'. */
const movieName = (name: string | undefined): string =>
  (name ?? '').trim().replace(/\.(mp4|m4v|mov|webm|mkv|gif|webp|png|apng|zip)$/i, '');

/** MOVIE: one moving picture. SHOTS: finished pictures of shots, each put back to its shot by its name. */
export const MOVIE_USES = ['MOVIE', 'SHOTS'] as const;
export type MovieUse = (typeof MOVIE_USES)[number];

export interface MovieRequest {
  as?: MovieUse;
  name?: string;
  /** Pictures a second; numbered ones have the film's when it is not given. */
  fps?: number;
  /** Whether the sound of a film file comes with it. */
  sound?: boolean;
  credit?: string;
  /** SHOTS: DONE shows them as they are, APPLY puts scene-linear light through the look (the default of OpenEXR). */
  look?: 'DONE' | 'APPLY';
}

export interface MovieImported {
  calls: ImportCall[];
  movies: {
    name: string;
    files: string;
    frames: number;
    fps: number;
    width: number;
    height: number;
    alpha: boolean;
    light: boolean;
    bytes: number;
    codec?: string;
    with_sound?: boolean;
    /** SHOTS: the shot it was put back to. */
    shot?: string;
  }[];
  /** SHOTS: names of pictures no shot of the film has, and shots of it that got none. */
  unknown?: string[];
  without?: string[];
  notes: string[];
}

/** How long files stay that no project holds: for undo, older states, and copies that lie elsewhere. */
const UNUSED_MS = 30 * 24 * 3_600_000;
const SWEEP_MS = 24 * 3_600_000;
/** Rows of numbered pictures in one archive. */
const MAX_ROWS = 400;

export class MovieService {
  readonly store: MovieStore;
  private readonly controller = new AbortController();
  /** One is taken apart at a time: each takes the machine whole. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly timer: NodeJS.Timeout;
  private readonly off: (() => void)[];

  constructor(private readonly ctx: ServiceContext) {
    const { config, rooms } = ctx;
    this.store = new MovieStore(config.moviesDir, config.moviesMaxBytes);
    const uses = (room: Room) => this.uses(room.id, room.scene);
    this.off = [
      rooms.onRoomOpened(uses),
      rooms.onRoomClosed((room) => void uses(room).catch(() => undefined)),
    ];
    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref();
  }

  async close(): Promise<void> {
    this.controller.abort();
    clearInterval(this.timer);
    for (const off of this.off) off();
    await this.queue.catch(() => undefined);
  }

  /** Writes down that a project uses its moving pictures. */
  async uses(project: string, scene: Doc): Promise<void> {
    for (const m of scene.listMovies()) await this.store.use(m.files, project);
  }

  /** Receives a file into a folder of its own; `import` takes it from there and removes it. */
  async receive(from: Readable | Uint8Array): Promise<string> {
    const dir = await this.store.workshop();
    const file = path.join(dir, 'received');
    try {
      if (from instanceof Uint8Array) await writeFile(file, from);
      else {
        let bytes = 0;
        const free = (await freeDisk(dir)) - 1024 ** 3;
        const counted = new Transform({
          transform(chunk: Buffer, _enc, done) {
            bytes += chunk.length;
            if (bytes > MAX_MOVIE_UPLOAD)
              done(
                new ToolError(`The file has more than ${MAX_MOVIE_UPLOAD / 1024 ** 3} GB.`, 'INVALID_PARAMS'),
              );
            else if (bytes > free)
              done(new ToolError('The disk of the server is nearly full.', 'MOVIES_FULL'));
            else done(null, chunk);
          },
        });
        await pipeline(from, counted, createWriteStream(file));
      }
      return file;
    } catch (err) {
      await rm(dir, { recursive: true, force: true });
      throw err;
    }
  }

  /** Takes a received file apart for a project; the calls that bring it in. The file is gone afterwards. */
  import(
    target: { id: string; scene: Doc },
    file: string,
    req: MovieRequest,
    signal?: AbortSignal,
  ): Promise<MovieImported> {
    const job = this.queue
      .catch(() => undefined)
      .then(() => this.take(target, file, req, signal ?? this.controller.signal))
      .finally(() => rm(path.dirname(file), { recursive: true, force: true }));
    this.queue = job.catch(() => undefined);
    return job;
  }

  private async take(
    { id, scene }: { id: string; scene: Doc },
    file: string,
    req: MovieRequest,
    signal: AbortSignal,
  ): Promise<MovieImported> {
    const { ffmpegPath } = this.ctx.config;
    const t0 = performance.now();
    if (!(await hasFfmpeg(ffmpegPath)))
      throw new ToolError(
        'A moving picture has to be taken apart, and this server has no ffmpeg to do it with.',
        'FFMPEG_UNAVAILABLE',
      );
    const room = this.store.maxBytes - (await this.store.bytes());
    if (room <= 0)
      throw new ToolError(
        `The moving pictures of this server take all the room they may (${Math.round(this.store.maxBytes / 1024 ** 2)} MB): take some out of projects, or give the server more (MOVIES_MB).`,
        'MOVIES_FULL',
      );
    const env: TakeApart = { ffmpegPath, room, signal: AbortSignal.any([signal, this.controller.signal]) };
    const container = movieContainer(await beginning(file));
    if (!container)
      throw new ToolError(
        'This is no moving picture this server knows (MP4, MOV, WebM, MKV, AVI, GIF, animated PNG, or a ZIP archive of numbered PNG, JPEG or OpenEXR pictures).',
        'INVALID_PARAMS',
      );
    const out: MovieImported = { calls: [], movies: [], notes: [] };
    if (container === 'zip') await this.archive(id, scene, file, req, env, out);
    else {
      if (req.as === 'SHOTS')
        throw new ToolError(
          'SHOTS takes a ZIP archive with the numbered pictures of shots; give one film to a shot with film.shot {"plate": {"movie": …}}.',
          'INVALID_PARAMS',
        );
      const name = movieName(req.name) || 'Moving picture';
      const made = await this.kept(id, env, (dir, o) =>
        takeFilmApart(file, container, dir, { ...o, fps: req.fps, sound: req.sound !== false }),
      );
      out.notes.push(...made.notes);
      let sound = false;
      if (made.sound) {
        const call = await mediaCall(
          {
            kind: 'sound',
            data_base64: Buffer.from(made.sound).toString('base64'),
            name,
            credit: req.credit,
          },
          { ffmpegPath, fetch: this.ctx.fetch },
        );
        out.calls.push({ operator: call.operator, params: call.params, as: 'sound', id: 'sound' });
        sound = true;
      }
      this.add(out, name, made, req, sound ? '$sound' : undefined);
      Object.assign(out.movies[0], { codec: made.codec, with_sound: sound });
    }
    this.ctx.log.info(
      {
        project: id,
        movies: out.movies.length,
        pictures: out.movies.reduce((n, m) => n + m.frames, 0),
        bytes: out.movies.reduce((n, m) => n + m.bytes, 0),
        ms: Math.round(performance.now() - t0),
      },
      'moving pictures taken apart',
    );
    return out;
  }

  /** Fills a folder and takes it in. */
  private async kept<T extends { facts: MovieFacts }>(
    project: string,
    env: TakeApart,
    job: (dir: string, o: TakeApart) => Promise<T>,
  ): Promise<T & { files: string; bytes: number }> {
    const dir = await this.store.workshop();
    try {
      const made = await job(dir, env);
      const kept = await this.store.keep(dir, project, made.facts.frames);
      env.room -= kept.bytes;
      return { ...made, ...kept };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private add(
    out: MovieImported,
    name: string,
    made: { facts: MovieFacts; files: string; bytes: number },
    req: MovieRequest,
    sound?: string,
  ): string {
    const { means, ...facts } = made.facts;
    const as = `movie${out.movies.length}`;
    out.movies.push({ name, files: made.files, bytes: made.bytes, ...facts });
    out.calls.push({
      operator: 'film.movie_add',
      params: {
        ...{ name, files: made.files, bytes: made.bytes, ...facts, means },
        ...(sound && { sound }),
        ...(req.credit && { credit: req.credit }),
      },
      as,
      id: 'movie',
    });
    return as;
  }

  private async archive(
    id: string,
    scene: Doc,
    file: string,
    req: MovieRequest,
    env: TakeApart,
    out: MovieImported,
  ): Promise<void> {
    const archive = await openPictureArchive(file);
    try {
      const { rows } = archive;
      if (!rows.length)
        throw new ToolError(
          'There are no numbered pictures in this archive: their names must end in a number, like comp.0001.png.',
          'INVALID_PARAMS',
        );
      if (rows.length > MAX_ROWS)
        throw new ToolError(
          `The archive has ${rows.length} rows of numbered pictures; at most ${MAX_ROWS} are taken at once.`,
          'INVALID_PARAMS',
        );
      const { fps, shots } = filmTimeline(scene);
      const rate = req.fps ?? fps;
      if (req.as !== 'SHOTS') {
        const [row] = rows;
        const made = await this.kept(id, env, (dir, o) => archive.take(row, dir, { ...o, fps: rate }));
        out.notes.push(...made.notes);
        for (const r of rows.slice(1, 9))
          out.notes.push(
            `${r.name} (${r.files.length} ${r.ending}) lies beside it in the archive and was left out`,
          );
        this.add(out, movieName(req.name) || row.name || 'Moving picture', made, req);
        return;
      }
      const filled = new Set<string>();
      out.unknown = [];
      for (const { row, at } of await placed(scene, archive)) {
        if (!at) {
          out.unknown.push(`${row.folder ? `${row.folder}/` : ''}${row.name}.*.${row.ending}`);
          continue;
        }
        if (filled.has(at.shot)) {
          out.notes.push(`${row.name} (${row.ending}) is of shot ${at.name} too and was left out`);
          continue;
        }
        const made = await this.kept(id, env, (dir, o) => archive.take(row, dir, { ...o, fps: rate }));
        out.notes.push(...made.notes);
        const as = this.add(out, `${at.name}, finished`, made, req);
        out.movies[out.movies.length - 1].shot = at.name;
        const look = req.look ?? (made.facts.light ? 'APPLY' : 'DONE');
        out.calls.push({
          operator: 'film.shot',
          params: {
            shot: at.shot,
            plate: { movie: `$${as}`, from: at.from, look, ...(at.shown && { shown: at.shown }) },
          },
        });
        filled.add(at.shot);
      }
      out.without = shots.filter((s) => !filled.has(s.shot.id)).map((s) => s.shot.name);
      if (!filled.size)
        throw new ToolError(
          `No shot of the film is called like these pictures: ${out.unknown.slice(0, 8).join(', ')}. Its shots are ${shots
            .slice(0, 20)
            .map((s) => s.shot.name)
            .join(', ')}.`,
          'INVALID_PARAMS',
        );
    } finally {
      await archive.close();
    }
  }

  /** Deletes what no project holds any more. */
  async sweep(): Promise<void> {
    try {
      const r = await this.store.sweep(
        async (project, files) => {
          const live = this.ctx.rooms.get(project)?.scene;
          const scene = live ?? (await this.stored(project));
          const held = !!scene?.listMovies().some((m) => m.files === files);
          if (!live) scene?.destroy();
          return held;
        },
        { now: Date.now(), unusedMs: UNUSED_MS },
      );
      if (r.deleted)
        this.ctx.log.info(
          { deleted: r.deleted, freed: r.freed, kept: r.kept, bytes: r.bytes },
          'movies cleaned',
        );
    } catch (err) {
      this.ctx.log.warn({ err: errorMessage(err) }, 'cleaning movies failed');
    }
  }

  private async stored(project: string): Promise<Doc | null> {
    const update = await this.ctx.rooms.storedUpdate(project);
    return update && SceneDoc.fromUpdate(update);
  }
}

/** The rows of an archive, each with its shot; pictures with light before others of the same shot. */
async function placed(
  scene: Doc,
  archive: { rows: PictureRow[]; note(r: PictureRow): Promise<Parameters<typeof shotOfRow>[2] | null> },
): Promise<{ row: PictureRow; at: ReturnedShot | null }[]> {
  const out: { row: PictureRow; at: ReturnedShot | null }[] = [];
  for (const row of archive.rows) out.push({ row, at: shotOfRow(scene, row, await archive.note(row)) });
  const order = new Map(filmTimeline(scene).shots.map((s, i) => [s.shot.id, i]));
  const rank = (r: { row: PictureRow; at: ReturnedShot | null }) =>
    (r.at ? (order.get(r.at.shot) ?? 0) * 2 : 1e6) + (r.row.ending === 'exr' ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b));
}
