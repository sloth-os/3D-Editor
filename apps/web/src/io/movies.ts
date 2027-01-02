import { pictureRows, runImportCalls, type ImportCall } from '@3d-editor/core';
import { openDialog, session, toast } from '../app/store';
import { authHeaders, serverRoute } from '../app/server-config';
import { runResult } from '../editor/editor';
import { pageGuard } from '../editor/page-guard';
import { foldStep } from '../editor/runner';
import { crc32Update, zipBlob } from '../export/zip';
import { telemetry } from '../telemetry/telemetry';
import { MOVIE_EXTENSIONS } from './media-hook';

/*
 * Moving pictures on their way in (docs/film-editing.md "Moving pictures"): the server takes them apart, and answers
 * with the calls that bring them into the project. The page runs these, so that they are one step of its own history.
 */

/** What a person chose in the window (film/movies/ImportWindow.tsx). */
export interface MovieChoice {
  /** SHOTS: finished pictures of the film's shots, told by their names. */
  as: 'MOVIE' | 'SHOTS';
  name?: string;
  fps?: number;
  look?: 'DONE' | 'APPLY';
  sound?: boolean;
}

interface Answer {
  calls: ImportCall[];
  movies: { name: string; frames: number; fps: number; shot?: string }[];
  notes: string[];
  unknown?: string[];
  without?: string[];
}

export interface MoviesIn {
  /** Their ids in the project. */
  movies: string[];
  answer: Answer;
}

/** How far it is: sending (a share of the file), then taking apart on the server. */
export type MovieProgress = (step: 'SENDING' | 'TAKING_APART', share: number) => void;

const extension = (name: string): string => /\.([^./\\]+)$/.exec(name)?.[1].toLowerCase() ?? '';
/** Fewer pictures with numbers than this are pictures: two photographs are no film. */
const FEWEST = 5;
/** Largest archive the page makes of pictures dropped one by one; larger ones come as a ZIP of the person's own. */
const MOST_TOGETHER = 1024 * 1024 * 1024;

/** A GIF that says how often it repeats, or has two pictures with a delay each, moves. */
export async function gifMoves(file: Blob): Promise<boolean> {
  const b = new Uint8Array(await file.slice(0, 4 * 1024 * 1024).arrayBuffer());
  let delays = 0;
  for (let i = 0; i + 3 < b.length; i++)
    if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 4 && ++delays > 1) return true;
  return false;
}

/** Of files that came together: the films and archives, and the numbered pictures of one film. */
export async function sortMovies(files: readonly File[]): Promise<{ films: File[]; numbered: File[] }> {
  const films: File[] = [];
  for (const f of files) {
    const ext = extension(f.name);
    if ((MOVIE_EXTENSIONS as readonly string[]).includes(ext)) films.push(f);
    else if (ext === 'gif' && (await gifMoves(f))) films.push(f);
  }
  const rows = pictureRows(files.map((f) => f.name)).filter((r) => r.files.length >= FEWEST);
  const names = new Set(rows.flatMap((r) => r.files.map((x) => x.file)));
  return { films, numbered: files.filter((f) => names.has(f.name)) };
}

/** Pictures dropped one by one, as the archive the server takes. */
async function together(files: readonly File[]): Promise<Blob> {
  const size = files.reduce((n, f) => n + f.size, 0);
  if (size > MOST_TOGETHER)
    throw new Error(
      `These ${files.length} pictures have ${Math.round(size / 1048576)} MB together: put them into a ZIP archive and bring that in`,
    );
  const entries = [];
  for (const blob of files) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    entries.push({ name: blob.name, blob, size: blob.size, crc32: crc32Update(0, bytes) });
  }
  return zipBlob(entries);
}

function send(url: string, body: Blob, on: MovieProgress, signal?: AbortSignal): Promise<Answer> {
  // (fetch does not tell how much of a body has gone)
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', url);
    for (const [k, v] of Object.entries(authHeaders())) x.setRequestHeader(k, v);
    x.setRequestHeader('content-type', 'application/octet-stream');
    x.upload.onprogress = (e) => e.lengthComputable && on('SENDING', e.loaded / e.total);
    x.upload.onload = () => on('TAKING_APART', 1);
    x.onload = () => {
      let said: unknown;
      try {
        said = JSON.parse(x.responseText);
      } catch {
        said = null;
      }
      if (x.status === 200 && said) return resolve(said as Answer);
      const error = (said as { error?: unknown } | null)?.error;
      reject(
        new Error(
          typeof error === 'string'
            ? error
            : x.status === 404
              ? 'the server does not have this project yet: wait until it is saved there, then try again'
              : `the server answered ${x.status}`,
        ),
      );
    };
    x.onerror = () =>
      reject(
        new Error(
          'no editor server can be reached, and moving pictures are taken apart there. Numbered pictures, GIF and films all need it',
        ),
      );
    x.onabort = () => reject(new DOMException('stopped', 'AbortError'));
    signal?.addEventListener('abort', () => x.abort(), { once: true });
    x.send(body);
  });
}

/** Brings a film, an archive or numbered pictures into the project; one undo step. Throws with what to say. */
export async function bringMovies(
  files: readonly File[],
  choice: MovieChoice,
  o: { frame?: number; on?: MovieProgress; signal?: AbortSignal } = {},
): Promise<MoviesIn> {
  const s = session.peek();
  if (!s) throw new Error('no project is open');
  const refused = pageGuard.refusal('film.movie_add');
  if (refused !== null) throw new Error(refused);
  const single = files.length === 1 && !pictureRows([files[0].name]).length;
  const body = single ? files[0] : await together(files);
  const rows = single ? [] : pictureRows(files.map((f) => f.name));
  const q = new URLSearchParams({ as: choice.as });
  const name = choice.name ?? (single ? files[0].name : rows[0]?.name);
  if (name) q.set('name', name.slice(0, 200));
  if (choice.fps) q.set('fps', String(choice.fps));
  if (choice.look) q.set('look', choice.look);
  if (choice.sound === false) q.set('sound', 'false');
  const span = telemetry.startSpan('import movie', { 'file.size': body.size, 'movie.as': choice.as });
  try {
    const url = serverRoute(`/api/projects/${encodeURIComponent(s.id)}/movies?${q}`);
    const answer = await send(url, body, o.on ?? (() => undefined), o.signal);
    if (session.peek() !== s) throw new Error('the project was closed meanwhile');
    const before = s.undo.undoStack.length;
    const step = (operator: string, params: Record<string, unknown>): Record<string, unknown> => {
      const r = runResult(operator, params, 'ui');
      // (why it was refused is on the page already)
      if (!r?.ok) throw new Error('it could not be stored in the project');
      return (r.result ?? {}) as Record<string, unknown>;
    };
    const movies: string[] = [];
    try {
      const results = runImportCalls(answer.calls, step) as Record<string, unknown>[];
      answer.calls.forEach((c, i) => {
        if (c.operator === 'film.movie_add') movies.push(String(results[i].movie));
      });
      let at = o.frame;
      if (at !== undefined && choice.as === 'MOVIE')
        for (const movie of movies) {
          const with_sound = !!s.doc.getMovie(movie)?.sound;
          const r = step('film.strip_add', { type: 'CLIP', movie, frame_start: at, with_sound });
          at += s.doc.getStrip(String(r.strip))?.frame_length ?? 0;
        }
    } catch (e) {
      // all of it or nothing
      const redo = s.undo.redoStack.length;
      while (s.undo.undoStack.length > before) s.undo.undo();
      s.undo.redoStack.splice(redo);
      throw e;
    }
    // whatever it took is one step
    while (s.undo.undoStack.length > before + 1) {
      const [extra] = s.undo.undoStack.splice(-2, 1);
      foldStep(s.undo, s.undo.undoStack[s.undo.undoStack.length - 1], extra);
    }
    span.setOk();
    return { movies, answer };
  } catch (e) {
    span.setError(e instanceof Error ? e.message : String(e));
    throw e;
  } finally {
    span.end();
  }
}

/** What a person is told when it is in. */
export function saidOfMovies(r: MoviesIn): string {
  const { movies, unknown, without } = r.answer;
  const shots = movies.filter((m) => m.shot).length;
  const parts = shots
    ? [`${shots} shot${shots === 1 ? '' : 's'} show${shots === 1 ? 's' : ''} finished pictures`]
    : movies.map((m) => `${m.name} is in the project (${(m.frames / m.fps).toFixed(1)} s)`).slice(0, 3);
  if (unknown?.length) parts.push(`no shot is called ${unknown.slice(0, 5).join(', ')}`);
  if (shots && without?.length) parts.push(`without: ${without.slice(0, 5).join(', ')}`);
  return [...parts, ...r.answer.notes.slice(0, 2)].join('. ');
}

/** Lets the person choose several files. */
export function pickSeveral(accept: string, use: (files: File[]) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = accept;
  input.onchange = () => input.files?.length && use([...input.files]);
  input.click();
}

/**
 * Takes the moving pictures out of files that came together. Films go in at once; what is numbered or packed asks
 * first what it is (film/movies/ImportWindow.tsx). The files that are left are returned.
 */
export async function importMovies(files: File[], frame?: number): Promise<File[]> {
  const { films, numbered } = await sortMovies(files);
  const taken = new Set([...films, ...numbered]);
  const zip = films.find((f) => extension(f.name) === 'zip');
  for (const f of films) {
    if (extension(f.name) === 'zip') continue;
    toast(`Taking ${f.name} apart…`);
    try {
      toast(saidOfMovies(await bringMovies([f], { as: 'MOVIE' }, { frame })), 'info', 6000);
    } catch (e) {
      toast(`${f.name}: ${e instanceof Error ? e.message : String(e)}`, 'error', 8000);
    }
  }
  if (zip || numbered.length) openDialog('movies', { files: zip ? [zip] : numbered, frame });
  return files.filter((f) => !taken.has(f));
}
