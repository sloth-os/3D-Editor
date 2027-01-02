import { cleanup, fireEvent, render } from '@testing-library/preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { base64Encode, encodePNG, filmTimeline, getShots, type FilmFinding } from '@3d-editor/core';
import { session as sessionSignal, toasts } from '../src/app/store';
import { registry, runResult } from '../src/editor/editor';
import { FilmComposer } from '../src/film/composer';
import { serveFrames } from '../src/film/frames/engine';
import type { Answer } from '../src/playback/doc-thread';
import type { Picture } from '../src/film/frames/protocol';
import { ClipPanel } from '../src/film/movies/ClipPanel';
import { ImportWindow } from '../src/film/movies/ImportWindow';
import { InsideFrames } from '../src/film/movies/inside-frames';
import { pageMoviesOf } from '../src/film/movies/page-files';
import { PictureAway, PictureFiles, drawWithMovies } from '../src/film/movies/picture-files';
import { PlatePanel } from '../src/film/movies/PlatePanel';
import { bringMovies, gifMoves, importMovies, sortMovies } from '../src/io/movies';
import { registerLibraryUi } from '../src/library/ui-operators';
import type { ProjectSession } from '../src/project/session';
import { TextureCache, movieKey } from '../src/viewport/materials';
import { filmSession } from './film-session';

/* Moving pictures in the browser (docs/film-interface.md, "Moving pictures"). */

const FILES = 'ab'.repeat(16);
const colour = (n: number): [number, number, number] => [n * 16, 90, 200];
const png = (n: number): Uint8Array => {
  const data = new Uint8ClampedArray(32 * 18 * 4);
  for (let i = 0; i < 32 * 18; i++) data.set([...colour(n), 255], i * 4);
  return encodePNG({ width: 32, height: 18, data });
};
const numberIn = (url: string): number => Number(/(\d{6})\.png/.exec(url)![1]);
const answer = (bytes: Uint8Array | null, status = 200): Response =>
  new Response(bytes as BodyInit | null, { status: bytes ? status : status === 200 ? 404 : status });
const facts = (frames: number): Record<string, unknown> => {
  const means = new Uint8Array(frames * 3);
  for (let n = 0; n < frames; n++) means.set(colour(n), n * 3);
  return { files: FILES, frames, fps: 24, width: 32, height: 18, type: 'PNG', means: base64Encode(means) };
};
/** The id of a shot by its name. */
const shotId = (name: string): string => getShots(s.doc).find((x) => x.name === name)!.id;

let s: ProjectSession;
const ok = (id: string, params: Record<string, unknown>): Record<string, unknown> => {
  const r = runResult(id, params, 'ui');
  if (!r?.ok) throw new Error(`${id}: ${r?.error}`);
  return r.result as Record<string, unknown>;
};
const addMovie = (frames = 12): string =>
  ok('film.movie_add', { ...facts(frames), name: 'Comp' }).movie as string;

beforeEach(() => {
  s = filmSession();
  sessionSignal.value = s;
  toasts.value = [];
  ok('desk.shot_add', { name: '1-010', frame_start: 1, frame_end: 24 });
  ok('desk.shot_add', { name: '1-020', frame_start: 25, frame_end: 48 });
  s.doc.updateRender({ resolution_x: 64, resolution_y: 36 });
  s.undo.clear();
});
afterEach(() => {
  cleanup();
  sessionSignal.value = null;
  vi.unstubAllGlobals();
});

describe('the files of moving pictures', () => {
  const at = { base: 'http://x/movies/', query: '?token=t' };

  it('are fetched once, kept as long as there is room, and known to be missing', async () => {
    const get = vi.fn(async (url: string) => answer(url.includes('/000009') ? null : new Uint8Array(40)));
    const f = new PictureFiles(at, 100, get);
    expect(f.have('a/000001.png')).toBeUndefined();
    const two = await Promise.all([f.fetch('a/000001.png'), f.fetch('a/000001.png')]);
    expect(two[0]).toBe(two[1]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('http://x/movies/a/000001.png?token=t');
    await f.fetch('a/000002.png');
    f.have('a/000001.png');
    await f.fetch('a/000003.png');
    // the one longest unused made room
    expect(f.have('a/000002.png')).toBeUndefined();
    expect(f.have('a/000001.png')?.length).toBe(40);
    expect(await f.fetch('a/000009.png')).toBeNull();
    expect(f.have('a/000009.png')).toBeNull();
    f.again();
    expect(f.have('a/000009.png')).toBeUndefined();
  });

  it('are asked for again when the server fails once', async () => {
    let n = 0;
    const f = new PictureFiles(at, 100, async () => answer(new Uint8Array(4), n++ ? 200 : 503));
    expect((await f.fetch('a/000001.png'))?.length).toBe(4);
  });

  it('are fetched on the way of a drawing, which begins again each time', async () => {
    const f = new PictureFiles(at, 1000, async () => answer(new Uint8Array(4)));
    let began = 0;
    const r = await drawWithMovies(f, () => {
      began++;
      for (const name of ['a', 'b']) if (!f.have(name)) throw new PictureAway(name);
      return 'drawn';
    });
    expect([r, began]).toEqual(['drawn', 3]);
    // pictures that throw each other out would never end
    const small = new PictureFiles(at, 4, async () => answer(new Uint8Array(4)));
    await expect(
      drawWithMovies(small, () => {
        for (const name of ['a', 'b']) if (!small.have(name)) throw new PictureAway(name);
      }),
    ).rejects.toThrow('too large');
  });

  it('come to a worker that draws a frame, and their lack is a finding', async () => {
    ok('film.strip_add', { type: 'CLIP', movie: addMovie(), frame_start: 0 });
    let there = true;
    const get = vi.fn(async (url: string) => answer(there ? png(numberIn(url)) : null));
    vi.stubGlobal('fetch', get);
    const answers: Answer[] = [];
    const serve = serveFrames((a) => answers.push(a));
    await serve({
      id: 1,
      type: 'doc',
      doc: { kind: 'full', key: 'a', update: Y.encodeStateAsUpdate(s.doc.ydoc) },
    } as never);
    const wish = { frame: 5, width: 64, height: 36, quality: 'draft' as const };
    await serve({ id: 2, type: 'picture', wish, movies: at });
    const drawn = answers[1] as Answer & { ok: boolean; result: Picture; error?: string };
    expect(drawn.error).toBeUndefined();
    const i = (18 * 64 + 32) * 4;
    expect([...drawn.result.data!.slice(i, i + 3)]).toEqual(colour(5));
    expect(get).toHaveBeenCalledWith(`http://x/movies/${FILES}/000005.png?token=t`);
    there = false;
    await serve({ id: 3, type: 'checks', movies: { ...at, base: 'http://y/' } });
    const found = (answers[2] as unknown as { result: FilmFinding[] }).result.map((f) => f.code);
    expect(found).toContain('movie_missing');
  });

  it('come to the page in small, a few ahead, and it is told once for those that came together', async () => {
    vi.useFakeTimers();
    try {
      const get = vi.fn(async (url: string) => answer(png(numberIn(url))));
      vi.stubGlobal('fetch', get);
      const id = addMovie(40);
      const movies = pageMoviesOf(s);
      expect(s.doc.getImageBytes(`movie:${id}:3`)).toBeNull();
      expect(movies.missed).toBe(true);
      expect(get.mock.calls.length).toBe(13);
      await vi.runAllTimersAsync();
      expect(movies.revision.value).toBe(1);
      expect(s.doc.getImageBytes(`movie:${id}:3`)).toEqual(png(3));
      expect(s.doc.getImageBytes(`movie:${id}:9`)).toEqual(png(9));
    } finally {
      vi.useRealTimers();
    }
  });
});

type ComposeOptions = Parameters<FilmComposer['compose']>[1];

describe('the picture of the film', () => {
  const options = (over: Partial<ComposeOptions> = {}): ComposeOptions =>
    ({
      ...{ width: 64, height: 36, drawn: null, revision: 1, film: 1, playing: false },
      grab: () => null,
      ...over,
    }) as ComposeOptions;
  const at = (frame: number) => ({ frame, mix: null, edge: null }) as never;
  const inside = { get: vi.fn(() => null), leave: vi.fn() };

  it('shows the finished pictures of a shot without the viewport, and waits for one that is on its way', () => {
    const movie = addMovie(24);
    ok('film.shot', { shot: '1-010', plate: { movie } });
    let here = false;
    const movies = { revision: { peek: () => Number(here) }, missed: false };
    s.doc.movieFiles = (_m, n) => {
      if (here) return png(n);
      movies.missed = true;
      return undefined;
    };
    const c = new FilmComposer(s.doc, { movies, inside });
    expect(c.compose(at(4), options()).image).toBeNull();
    here = true;
    const got = c.compose(at(4), options());
    expect(got.whole).toBe(true);
    const i = (18 * 64 + 32) * 4;
    expect([...got.image!.data.slice(i, i + 3)]).toEqual(colour(4));
  });

  it('has the workers put the look over finished pictures in light, and shows small copies until then', () => {
    const movie = addMovie(24);
    s.doc.updateMovie(movie, { light: true });
    ok('film.shot', { shot: '1-010', plate: { movie, look: 'APPLY' } });
    s.doc.movieFiles = (_m, n, file) => (file === 'LIGHT' ? null : png(n));
    const drawn = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
    const get = vi.fn((): typeof drawn | null => null);
    const c = new FilmComposer(s.doc, {
      movies: { revision: { peek: () => 0 }, missed: false },
      inside: { get, leave: vi.fn() } as never,
    });
    const i = (18 * 64 + 32) * 4;
    expect([...c.compose(at(4), options()).image!.data.slice(i, i + 3)]).toEqual(colour(4));
    get.mockReturnValue(drawn);
    expect(c.compose(at(4), options()).image).toBe(drawn);
    get.mockClear();
    c.compose(at(4), options({ playing: true }));
    expect(get).not.toHaveBeenCalled();
  });

  it('has the workers draw a frame that shows another shot, which playing ahead keeps too', async () => {
    ok('film.strip_add', { type: 'CLIP', source_shot: '1-020', frame_start: 0, scale: 0.5 });
    const image = { width: 2, height: 2, data: new Uint8ClampedArray(16) };
    const draw = vi.fn(async () => image);
    const come = vi.fn();
    const frames = new InsideFrames({ draw } as never, come);
    const c = new FilmComposer(s.doc, {
      movies: { revision: { peek: () => 0 }, missed: false },
      inside: frames,
    });
    expect(c.compose(at(3), options()).image).toBeNull();
    expect(frames.drawing.value).toBe(true);
    c.compose(at(4), options());
    c.compose(at(5), options());
    await vi.waitFor(() => expect(draw).toHaveBeenCalledTimes(2));
    // not every frame between, but the one that is wanted now
    expect((draw.mock.calls as unknown as [{ frame: number }][]).map((x) => x[0].frame)).toEqual([3, 5]);
    await vi.waitFor(() => expect(c.compose(at(5), options()).image).toEqual(image));
    expect(frames.drawing.value).toBe(false);
    c.compose(at(30), options());
    expect(frames.drawing.value).toBe(false);
  });
});

describe('a moving picture on a surface', () => {
  it('has its material built anew when its picture came, and shows the one before until then', async () => {
    const material = (image: string) =>
      ({ textures: { emission: { image, moving: { movie: 'm', end: 'HOLD' } } } }) as never;
    const here = new Set<string>();
    const doc = {
      getImageBytes: (id: string) => (here.has(id) ? png(1) : null),
      getImage: () => ({ mime: 'image/png' }),
    } as never;
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1 }));
    const loaded = vi.fn();
    const textures = new TextureCache(loaded);
    const key = (n: number) => movieKey(doc, material(`movie:m:${n}`), textures.movingRevision);
    const away = key(1);
    expect(textures.get(doc, 'movie:m:1', true)).toBeNull();
    here.add('movie:m:1');
    const came = key(1);
    expect(came).not.toBe(away);
    const first = textures.get(doc, 'movie:m:1', true);
    await vi.waitFor(() => expect(loaded).toHaveBeenCalled());
    expect(key(1)).not.toBe(came);
    expect(textures.get(doc, 'movie:m:2', true)).toBe(first);
    expect(movieKey(doc, { textures: {} } as never, 3)).toBe('');
  });
});

describe('bringing moving pictures in', () => {
  const file = (name: string, bytes: Uint8Array = new Uint8Array(8)): File =>
    new File([bytes as never], name);
  const gif = (pictures: number): Uint8Array =>
    Uint8Array.from([
      ...[0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
      ...Array.from({ length: pictures }, () => [0x21, 0xf9, 4, 0, 5, 0, 0, 0]).flat(),
    ]);
  /** The server's answer, and what it was sent. */
  const server = (status: number, body: unknown) => {
    const sent: { url: string; size: number }[] = [];
    class Request {
      status = status;
      responseText = JSON.stringify(body);
      upload: Record<string, (() => void) | null> = {};
      onload: (() => void) | null = null;
      private url = '';
      open(_m: string, url: string) {
        this.url = url;
      }
      setRequestHeader() {}
      abort() {}
      send(b: Blob) {
        sent.push({ url: this.url, size: b.size });
        queueMicrotask(() => {
          this.upload.onload?.();
          this.onload?.();
        });
      }
    }
    vi.stubGlobal('XMLHttpRequest', Request);
    return sent;
  };
  const calls = (sound = false) => [
    { operator: 'film.movie_add', as: 'movie', id: 'movie', params: { ...facts(12), name: 'Sea' } },
    ...(sound ? [{ operator: 'film.movie_update', params: { movie: '$movie', name: 'Sea 2' } }] : []),
  ];

  it('tells films, GIF that move and numbered pictures from pictures', async () => {
    expect(await gifMoves(file('a.gif', gif(1)))).toBe(false);
    expect(await gifMoves(file('a.gif', gif(3)))).toBe(true);
    const row = Array.from({ length: 6 }, (_, i) => file(`comp.${String(i).padStart(4, '0')}.png`));
    const two = [file('beach 1.jpg'), file('beach 2.jpg')];
    const { films, numbered } = await sortMovies([
      file('a.mp4'),
      file('b.gif', gif(2)),
      file('c.gif', gif(1)),
      ...two,
      ...row,
    ]);
    expect(films.map((f) => f.name)).toEqual(['a.mp4', 'b.gif']);
    expect(numbered).toEqual(row);
  });

  it('runs what the server answers as one undo step, with a clip where it was dropped', async () => {
    const sent = server(200, {
      calls: calls(true),
      movies: [{ name: 'Sea', frames: 12, fps: 24 }],
      notes: [],
    });
    expect(await importMovies([file('sea.mp4')], 7)).toEqual([]);
    expect(sent[0].url).toContain('/api/projects/film-test/movies?as=MOVIE&name=sea.mp4');
    expect(s.doc.listMovies().map((m) => m.name)).toEqual(['Sea 2']);
    expect(s.doc.listStrips().map((x) => [x.type, x.frame_start, x.frame_length])).toEqual([['CLIP', 7, 12]]);
    expect(s.undo.undoStack).toHaveLength(1);
    s.undo.undo();
    expect([s.doc.listMovies(), s.doc.listStrips()]).toEqual([[], []]);
  });

  it('leaves nothing of an import that fails, and says why', async () => {
    server(200, {
      calls: [...calls(), { operator: 'film.shot', params: { shot: 'none', plate: null } }],
      movies: [],
      notes: [],
    });
    await expect(bringMovies([file('sea.mp4')], { as: 'MOVIE' })).rejects.toThrow('could not be stored');
    expect([s.doc.listMovies(), s.undo.undoStack, s.undo.redoStack]).toEqual([[], [], []]);
    server(507, { error: 'The moving pictures of this server have no room' });
    await importMovies([file('sea.mp4')]);
    expect(toasts.value.at(-1)?.message).toContain('no room');
  });

  it('asks of numbered pictures what they are, and sends them as one archive', async () => {
    const row = Array.from({ length: 6 }, (_, i) => file(`1-010.${1001 + i}.png`));
    const sent = server(200, {
      calls: calls(),
      movies: [{ name: 'Sea', frames: 12, fps: 24, shot: '1-010' }],
      notes: [],
    });
    const w = render(<ImportWindow files={row} frame={3} />);
    expect(w.getByTestId('movies-about').textContent).toContain('1-010: 6, from 1001');
    fireEvent.click(w.getByText('Finished shots'));
    expect(w.container.ownerDocument.body.textContent).toContain('1-010, 1-020');
    fireEvent.click(w.getByTestId('movies-start'));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].url).toContain('as=SHOTS');
    expect(sent[0].size).toBeGreaterThan(6 * 30);
    await vi.waitFor(() => expect(toasts.value.at(-1)?.message).toContain('1 shot shows finished pictures'));
    // a finished shot is no clip
    expect(s.doc.listStrips()).toEqual([]);
  });
});

describe('a project saved as a file', () => {
  it('says that the pictures of its films are not in it', () => {
    if (!registry.has('wm.save_copy')) registerLibraryUi(registry);
    const saved = () => toasts.value.filter((t) => t.level === 'warning').length;
    expect(runResult('wm.save_copy', {}, 'ui')?.ok).toBe(true);
    expect(saved()).toBe(0);
    addMovie();
    runResult('wm.save_copy', {}, 'ui');
    expect(toasts.value.some((t) => t.message.includes('are not in the file'))).toBe(true);
  });
});

describe('the inspector', () => {
  it('changes what a clip shows, and keys its place once it moves', () => {
    const movie = addMovie();
    const { strip } = ok('film.strip_add', { type: 'CLIP', movie, frame_start: 0 });
    const set = (p: Record<string, unknown>) => void ok('film.strip_update', { strip, ...p });
    const panel = (at: number) => (
      <ClipPanel s={s} strip={s.doc.getStrip(strip as string)!} at={at} set={set} />
    );
    const p = render(panel(0));
    const source = p.getByTestId('clip-source') as HTMLSelectElement;
    fireEvent.change(source, { target: { value: `shot:${shotId('1-020')}` } });
    expect(s.doc.getStrip(strip as string)!.clip).toMatchObject({ shot: shotId('1-020') });
    fireEvent.click(p.getByText('Again'));
    expect(s.doc.getStrip(strip as string)!.clip!.end).toBe('LOOP');
    fireEvent.click(p.getByTestId('clip-key'));
    p.rerender(panel(6));
    fireEvent.click(p.getByTestId('clip-key'));
    expect(s.doc.getStrip(strip as string)!.clip!.keys!.map((k) => k.frame)).toEqual([0, 6]);
    p.rerender(panel(6));
    fireEvent.click(p.getByTestId('clip-still'));
    expect(s.doc.getStrip(strip as string)!.clip!.keys).toEqual([]);
  });

  it('gives a shot finished pictures, says when it was changed since, and draws it again', () => {
    const movie = addMovie();
    const shot = () => filmTimeline(s.doc).shots[0];
    const p = render(<PlatePanel s={s} shot={shot()} />);
    fireEvent.click(p.getByText('Finished picture'));
    fireEvent.change(p.getByTestId('plate-movie'), { target: { value: movie } });
    expect(s.doc.getShotFilm(shotId('1-010')).plate?.movie).toBe(movie);
    p.rerender(<PlatePanel s={s} shot={shot()} />);
    expect(p.getByTestId('plate-short').textContent).toContain('12 frames shorter');
    expect(p.queryByTestId('plate-stale')).toBeNull();
    const camera = shot().shot.camera!;
    s.doc.updateObject(camera, { location: [3, -9, 4] });
    p.rerender(<PlatePanel s={s} shot={shot()} />);
    expect(p.getByTestId('plate-stale').textContent).toContain('changed: ');
    fireEvent.click(p.getByTestId('plate-keep'));
    p.rerender(<PlatePanel s={s} shot={shot()} />);
    expect(p.queryByTestId('plate-stale')).toBeNull();
    fireEvent.click(p.getByTestId('plate-back'));
    expect(s.doc.getShotFilm(shotId('1-010')).plate ?? null).toBeNull();
  });
});
