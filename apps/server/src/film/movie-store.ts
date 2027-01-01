import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SceneDoc, movieFileName, type MovieData, type MovieFile } from '@3d-editor/core';

/*
 * The pictures of moving ones on the server (docs/storage-and-sync.md "Moving pictures"): a folder for each,
 * `<root>/<first two digits>/<32 digits>`, named after what its files hold, so that a film that is brought in twice, or
 * a project that is copied, takes no more room. movie.json in it names the projects that use it; the time that file was
 * last written is when it was last used. A folder is filled under another name and renamed, so there are no half ones.
 *
 * Nothing is deleted while a project that holds it could still ask for it: see `sweep`.
 */

const FILES = /^[0-9a-f]{32}$/;
/** What lies in a folder and may be given out. */
const PICTURE = /^\d{6}(\.small)?\.(jpg|png)$|^\d{6}\.exr$/;
const NOTE = 'movie.json';
/** Environment variable by which the render processes learn of the folders (like PATH: several with `:`). */
const ROOTS = 'RENDER_MOVIE_DIRS';

export const movieFolder = (root: string, files: string): string => {
  if (!FILES.test(files)) throw new Error(`'${files}' names no moving picture`);
  return path.join(root, files.slice(0, 2), files);
};

const roots = (): string[] => (process.env[ROOTS] ?? '').split(path.delimiter).filter(Boolean);

/** The files read last: a render asks for the same one again and again, and knows a picture by its bytes' identity. */
const recent = new Map<string, Uint8Array>();
const RECENT = 24;

/** Reads a picture of a movie; null when there is none. */
function readMovieFile(movie: Pick<MovieData, 'files' | 'type' | 'width'>, n: number, file: MovieFile) {
  if (!FILES.test(movie.files) || !Number.isInteger(n) || n < 0) return null;
  const name = movieFileName(movie, n, file);
  const id = `${movie.files}/${name}`;
  let bytes = recent.get(id) ?? null;
  for (const root of bytes ? [] : roots())
    try {
      bytes = new Uint8Array(readFileSync(path.join(movieFolder(root, movie.files), name)));
      break;
    } catch {
      // not in this one
    }
  if (!bytes) return null;
  recent.delete(id);
  recent.set(id, bytes);
  if (recent.size > RECENT) recent.delete(recent.keys().next().value!);
  return bytes;
}

/** Gives every project of this process, and of the render processes it starts from now on, its moving pictures. */
export function readMoviesFrom(root?: string): void {
  if (root && !roots().includes(root)) process.env[ROOTS] = [root, ...roots()].join(path.delimiter);
  SceneDoc.movieFiles = readMovieFile;
}

/** What movie.json says. */
interface Note {
  projects: string[];
  frames: number;
  bytes: number;
}

export interface SweptMovies {
  kept: number;
  bytes: number;
  deleted: number;
  freed: number;
}

export class MovieStore {
  constructor(
    readonly root: string,
    readonly maxBytes: number,
  ) {
    readMoviesFrom(root);
  }

  /** A folder to fill; `keep` takes it in, and who does not keep it removes it. */
  async workshop(): Promise<string> {
    const dir = path.join(this.root, `.new-${randomBytes(8).toString('hex')}`);
    await mkdir(dir, { recursive: true });
    return dir;
  }

  /** Takes a filled folder in for a project; the name its pictures have from now on, and their bytes. */
  async keep(dir: string, project: string, frames: number): Promise<{ files: string; bytes: number }> {
    const hash = createHash('sha256');
    let bytes = 0;
    for (const name of (await readdir(dir)).sort()) {
      if (!PICTURE.test(name)) {
        await rm(path.join(dir, name), { recursive: true, force: true });
        continue;
      }
      const b = await readFile(path.join(dir, name));
      bytes += b.byteLength;
      hash.update(`${name} ${b.byteLength}\n`).update(b);
    }
    const files = hash.digest('hex').slice(0, 32);
    const to = movieFolder(this.root, files);
    if (await this.note(files)) await rm(dir, { recursive: true, force: true });
    else {
      await writeFile(
        path.join(dir, NOTE),
        JSON.stringify({ projects: [project], frames, bytes } satisfies Note),
      );
      await mkdir(path.dirname(to), { recursive: true });
      try {
        await rename(dir, to);
      } catch (err) {
        // somebody else brought the same one in meanwhile
        await rm(dir, { recursive: true, force: true });
        if (!(await this.note(files))) throw err;
      }
    }
    await this.use(files, project);
    return { files, bytes };
  }

  private async note(files: string): Promise<Note | null> {
    try {
      const n = JSON.parse(
        await readFile(path.join(movieFolder(this.root, files), NOTE), 'utf8'),
      ) as Partial<Note>;
      return {
        projects: Array.isArray(n.projects) ? n.projects.filter((p) => typeof p === 'string') : [],
        frames: Number(n.frames) || 0,
        bytes: Number(n.bytes) || 0,
      };
    } catch {
      return null;
    }
  }

  /** Writes down that a project uses a movie now; false when its files are not here. */
  async use(files: string, project: string): Promise<boolean> {
    if (!FILES.test(files)) return false;
    const note = await this.note(files);
    if (!note) return false;
    const file = path.join(movieFolder(this.root, files), NOTE);
    if (note.projects.includes(project)) {
      const now = new Date();
      await utimes(file, now, now).catch(() => undefined);
      return true;
    }
    const part = `${file}.${randomBytes(4).toString('hex')}`;
    await writeFile(part, JSON.stringify({ ...note, projects: [...note.projects, project].slice(-1000) }));
    await rename(part, file);
    return true;
  }

  /** The path of a file of a movie, when such a file may be given out. */
  file(files: string, name: string): string | null {
    return FILES.test(files) && PICTURE.test(name) ? path.join(movieFolder(this.root, files), name) : null;
  }

  private async folders(): Promise<{ files: string; note: Note; used: number }[]> {
    const out: { files: string; note: Note; used: number }[] = [];
    for (const two of await readdir(this.root).catch(() => [] as string[])) {
      if (!/^[0-9a-f]{2}$/.test(two)) continue;
      for (const files of await readdir(path.join(this.root, two)).catch(() => [] as string[])) {
        if (!FILES.test(files)) continue;
        const note = await this.note(files);
        const s = note && (await stat(path.join(movieFolder(this.root, files), NOTE)).catch(() => null));
        if (note && s) out.push({ files, note, used: s.mtimeMs });
      }
    }
    return out;
  }

  /** Bytes of all of them. */
  async bytes(): Promise<number> {
    return (await this.folders()).reduce((n, f) => n + f.note.bytes, 0);
  }

  /**
   * Deletes those nobody used for `unusedMs` that no project holds any more; `holds` says whether a stored project
   * still names the movie (an answer that cannot be had counts as yes). Folders left half filled go too.
   */
  async sweep(
    holds: (project: string, files: string) => Promise<boolean>,
    o: { now: number; unusedMs: number },
  ): Promise<SweptMovies> {
    const out: SweptMovies = { kept: 0, bytes: 0, deleted: 0, freed: 0 };
    for (const name of await readdir(this.root).catch(() => [] as string[])) {
      if (!name.startsWith('.new-')) continue;
      const dir = path.join(this.root, name);
      const s = await stat(dir).catch(() => null);
      if (s && o.now - s.mtimeMs > 24 * 3_600_000) await rm(dir, { recursive: true, force: true });
    }
    for (const { files, note, used } of await this.folders()) {
      let held = o.now - used < o.unusedMs;
      for (const p of note.projects) held ||= await holds(p, files).catch(() => true);
      if (held) {
        out.kept++;
        out.bytes += note.bytes;
        continue;
      }
      await rm(movieFolder(this.root, files), { recursive: true, force: true });
      out.deleted++;
      out.freed += note.bytes;
    }
    return out;
  }
}
