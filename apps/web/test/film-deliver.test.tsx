import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import {
  SceneDoc,
  createExportRenderDocument,
  createFilmMixer,
  filmTimeline,
  getShots,
  renderFilmFrame,
} from '@3d-editor/core';
import { serverConfig, session as sessionSignal } from '../src/app/store';
import { run } from '../src/editor/editor';
import type { VideoEncoderFactory, VideoFrameFactory } from '../src/export/encode';
import { MemoryStore } from '../src/export/store';
import { toI420 } from '../src/export/yuv';
import { FilmCancelled, drawingThreads, makeBrowserFilm } from '../src/film/deliver/browser-film';
import { ExportPanel, deliverParams } from '../src/film/deliver/ExportPanel';
import { FilmsPage, filmGroups } from '../src/film/deliver/FilmsPage';
import { FilmJobs } from '../src/film/deliver/jobs';
import type { FrameRequest } from '../src/film/frames/protocol';
import { serveFrames } from '../src/film/frames/engine';
import type { ExportJob } from '../src/io/store-client';
import { pageWorker, type Answer } from '../src/playback/doc-thread';
import { pageSoundWorker } from '../src/playback/sound-thread';
import { filmSession } from './film-session';
import { mp4Info } from './export-files';

/*
 * The film's file: made in the browser, in process, with a stand-in for the browser's encoder, and the
 * list of those the server makes.
 */

const AVCC = Uint8Array.from(
  '01640c0cffe1001267640c0cac18d051af24d40404041e1108d401000468ce3c80fdf8f800'
    .match(/../g)!
    .map((h) => parseInt(h, 16)),
);

/** An encoder that keeps the pictures it is given and answers each with a short packet. */
function encoder(onFrame?: (n: number) => void) {
  const got: { data: Uint8Array; key: boolean }[] = [];
  let closed = 0;
  const factory = ((init: VideoEncoderInit) => ({
    encodeQueueSize: 0,
    state: 'configured',
    configure() {},
    encode(frame: VideoFrame, options?: VideoEncoderEncodeOptions) {
      const f = frame as unknown as { data: Uint8Array; timestamp: number };
      const key = !!options?.keyFrame;
      got.push({ data: f.data.slice(), key });
      const payload = new Uint8Array([0, 0, 0, 2, key ? 0x65 : 0x41, got.length & 0xff]);
      init.output(
        {
          type: key ? 'key' : 'delta',
          timestamp: f.timestamp,
          byteLength: payload.length,
          copyTo: (to: Uint8Array) => to.set(payload),
        } as unknown as EncodedVideoChunk,
        (got.length === 1
          ? {
              decoderConfig: { codec: 'avc1.64000c', codedWidth: 160, codedHeight: 90, description: AVCC },
            }
          : undefined) as EncodedVideoChunkMetadata,
      );
      onFrame?.(got.length);
    },
    flush: async () => undefined,
    close: () => void closed++,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as VideoEncoderFactory;
  const frame = ((data: Uint8Array, init: VideoFrameBufferInit) => ({
    ...init,
    data,
    close() {},
  })) as unknown as VideoFrameFactory;
  return { got, factory, frame, closed: () => closed };
}

function film(): SceneDoc {
  const s = filmSession(SceneDoc.create());
  sessionSignal.value = s;
  const ok = (id: string, p: Record<string, unknown>) => expect(run(id, p, 'ui'), id).toBeTruthy();
  s.doc.updateScene({ fps: 24 });
  s.doc.updateRender({ resolution_x: 160, resolution_y: 90, resolution_percentage: 100 });
  ok('mesh.primitive_cube_add', {});
  ok('object.camera_add', { location: [6, -6, 4], rotation: [1.1, 0, 0.785] });
  const camera = s.doc.listObjects().find((o) => o.type === 'CAMERA')!.id;
  for (const [i, name] of ['A', 'B'].entries())
    ok('desk.shot_add', { name, camera, frame_start: 1 + i * 5, frame_end: 5 + i * 5 });
  ok('film.strip_add', { type: 'TITLE', text: 'The Kite', frame_start: 0, frame_length: 6 });
  ok('film.strip_add', { type: 'SUBTITLE', text: 'Look!', shot: 'B', frame_start: 0, frame_length: 5 });
  ok('sound.place', { generator: 'sfx.bell', frame: 2 });
  return s.doc;
}

const parts = (e: ReturnType<typeof encoder>, store = new MemoryStore()) => ({
  probe: async (c: VideoEncoderConfig) => c.codec.startsWith('avc1'),
  encoder: e.factory,
  frame: e.frame,
  soundCodec: async () => null,
  sound: pageSoundWorker,
  frames: {
    threads: 2,
    worker: () => pageWorker<FrameRequest, Answer>((post) => serveFrames((r) => post(r))),
  },
  store,
});
const bytesOf = async (f: { blob(): Promise<Blob> }) => new Uint8Array(await (await f.blob()).arrayBuffer());

beforeEach(() => void localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionSignal.value = null;
  serverConfig.value = null;
});

describe('the film made in the browser', () => {
  it('gives the encoder the frames the server draws, byte for byte, and the same mix', async () => {
    const doc = film();
    const e = encoder();
    const seen: number[] = [];
    const out = await makeBrowserFilm(
      doc,
      { quality: 'draft', codec: 'h264', files: ['mix', 'shot_list', 'stems'] },
      { parts: parts(e), onProgress: (p) => p.stage === 'pictures' && seen.push(p.done) },
    );
    const { plan } = out;
    expect(plan.frames).toBe(filmTimeline(doc).length);
    expect(e.got).toHaveLength(plan.frames);
    expect(seen).toEqual(Array.from({ length: plan.frames }, (_, i) => i + 1));
    const entry = createExportRenderDocument(doc);
    for (const [i, x] of e.got.entries()) {
      const { data } = renderFilmFrame(entry, plan.from + i, plan.options);
      const rgba = new Uint8ClampedArray(data);
      expect(Buffer.compare(x.data, toI420(rgba, 'rgba', plan.width, plan.height)), `frame ${i}`).toBe(0);
    }
    // every shot begins with a whole picture
    for (const x of plan.shots) expect(e.got[x.start].key).toBe(true);

    const info = mp4Info(await bytesOf(out.files[0]));
    expect(info).toMatchObject({ samples: plan.frames, codec: 'avc1' });
    expect(info.colr).toMatchObject({ primaries: 1, transfer: 1, matrix: 1, fullRange: false });

    const ends = out.files.slice(1).map((f) => /[^.]+$/.exec(f.name)![0]);
    expect(ends).toEqual(['srt', 'vtt', 'wav', 'csv']);
    expect(new TextDecoder().decode(await bytesOf(out.files[1]))).toContain('Look!');
    expect(out.warnings.join()).toMatch(/silent/);
    expect(out.warnings.join()).toMatch(/Only the server makes the stems/);

    // the mix in the file is the mix of the film
    const wav = new DataView((await bytesOf(out.files[3])).buffer);
    const mixer = createFilmMixer(doc);
    await mixer.prepare();
    const [left] = mixer.mixBlock(plan.sampleFrom, plan.samples);
    const loud = left.reduce((best, v, i) => (Math.abs(v) > Math.abs(left[best]) ? i : best), 0);
    expect(Math.abs(left[loud])).toBeGreaterThan(0.01);
    const depth = wav.getUint16(34, true) / 8;
    const at = wav.byteLength - plan.samples * 2 * depth + loud * 2 * depth;
    const value =
      depth === 2
        ? wav.getInt16(at, true) / 2 ** 15
        : ((wav.getUint8(at) | (wav.getUint8(at + 1) << 8) | (wav.getInt8(at + 2) << 16)) as number) /
          2 ** 23;
    expect(value).toBeCloseTo(left[loud], 2);
    await out.dispose();
  }, 60_000);

  it('stops when it is cancelled, and leaves nothing behind', async () => {
    const doc = film();
    const ctrl = new AbortController();
    const e = encoder((n) => n === 3 && ctrl.abort());
    const store = new MemoryStore();
    const gone = vi.spyOn(store, 'dispose');
    await expect(
      makeBrowserFilm(doc, { quality: 'draft' }, { parts: parts(e, store), signal: ctrl.signal }),
    ).rejects.toBeInstanceOf(FilmCancelled);
    expect(e.got).toHaveLength(3);
    expect(gone).toHaveBeenCalled();
    expect(e.closed()).toBeGreaterThan(0);
  }, 60_000);

  it('is a film for browsers, whatever was asked for', async () => {
    const out = await makeBrowserFilm(
      film(),
      { quality: 'draft', codec: 'prores', layers: ['LIGHT'], range: { from: 0, to: 1 }, files: [] },
      { parts: parts(encoder()) },
    );
    expect(out.files[0].name).toMatch(/\.mp4$/);
    expect(out.warnings).toContain('Only the server makes masters: the film is mp4');
    expect(out.warnings).toContain('Only the server makes the layers');
    await out.dispose();
  }, 60_000);

  it('says so when nothing can be encoded, and draws with what the computer has', async () => {
    const none = { ...parts(encoder()), probe: async () => false };
    await expect(makeBrowserFilm(film(), {}, { parts: none })).rejects.toThrow(/cannot encode/);
    expect(drawingThreads(0, { hardwareConcurrency: 1 })).toBe(1);
    expect(drawingThreads(0, { hardwareConcurrency: 16 })).toBe(5);
    expect(drawingThreads(0, { hardwareConcurrency: 8, deviceMemory: 2 })).toBe(1);
    // a large picture leaves room for fewer
    expect(drawingThreads(1.5 * 2 ** 30, { hardwareConcurrency: 16 })).toBe(2);
    expect(drawingThreads(9 * 2 ** 30, { hardwareConcurrency: 16 })).toBe(1);
  });
});

const job = (id: string, o: Partial<ExportJob> = {}): ExportJob =>
  ({ id, status: 'done', files: [], warnings: [], film: {}, ...o }) as unknown as ExportJob;
const published = (name: string, version: number) => ({
  published: { name, version, note: '', at: '2026-01-01T00:00:00Z' },
});

describe('the films of the server', () => {
  it('puts the versions of a name together, the newest first', () => {
    const list = [job('x'), job('a1', published('Trailer', 1)), job('a2', published('Trailer', 2))];
    expect(filmGroups(list).map((g) => [g.title, g.jobs.map((j) => j.id)])).toEqual([
      ['Trailer', ['a2', 'a1']],
      ['Not published', ['x']],
    ]);
    expect(filmGroups([job('x')])[0].title).toBe('Exports');
  });

  it('asks for what was chosen', () => {
    const c = {
      size: 'own',
      quality: 'draft',
      codec: 'vp9',
      video_quality: 'small',
      subtitles: 'own',
      part: 'RANGE',
      files: ['poster'],
      layers: [],
    } as const;
    expect(deliverParams({ ...c, files: [...c.files], layers: [] }, [10, 20])).toEqual({
      quality: 'draft',
      codec: 'vp9',
      video_quality: 'small',
      files: ['poster'],
      range: { from: 10, to: 19 },
    });
    const all = deliverParams({ ...c, files: [], layers: ['DEPTH', 'MATTES'], part: 'ALL' }, [10, 20]);
    expect(all).not.toHaveProperty('range');
    expect(all.layers).toEqual(['DEPTH', 'MATTES']);
  });

  it('makes masters and layers for other programs, which no browser plays', async () => {
    const s = filmSession(SceneDoc.create());
    Object.assign(s, { id: 'film-master', provider: { enabled: true } });
    sessionSignal.value = s;
    serverConfig.value = { features: { videoExport: true } } as never;
    act(() => void run('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 24 }, 'ui'));
    const sent: { codec: string; layers?: string[] }[] = [];
    const master = job('m', {
      ...{ created_at: '2026-01-01T00:00:00Z', progress: { fraction: 1 } as never },
      film: {
        width: 160,
        height: 90,
        frames: 24,
        fps: 24,
        shots: 1,
        duration_s: 1,
        title: 'The Kite',
      } as never,
      files: [
        { name: 'the-kite.mov', kind: 'film', bytes: 1000, url: '/m/the-kite.mov', sha256: '' },
        { name: 'layers-a.zip', kind: 'layers', bytes: 1000, url: '/m/layers-a.zip', sha256: '' },
      ],
    });
    vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
      const post = init?.method === 'POST';
      if (post) sent.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(post ? master : { exports: sent.length ? [master] : [] }), {
        status: post ? 202 : 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const ui = render(<ExportPanel s={s} />);
    const here = () => ui.getByTestId('film-export-here') as HTMLButtonElement;
    expect(here().disabled).toBe(false);
    fireEvent.click(ui.getByTestId('film-export-preset-master'));
    expect(ui.getByTestId('film-export-codec-prores').getAttribute('aria-pressed')).toBe('true');
    expect(ui.getByTestId('film-export-video-quality').textContent).toBe('422422 HQ4444');
    expect([here().disabled, here().title]).toEqual([true, 'Masters and layers are made by the server']);
    fireEvent.click(ui.getByText('Layers for compositing'));
    for (const id of ['MATTES', 'LIGHT']) {
      const box = ui.getByTestId(`film-export-layer-${id}`);
      fireEvent.click(box.querySelector('input') ?? box);
    }
    expect(ui.getByTestId('film-export-preset-master').getAttribute('aria-pressed')).toBe('false');
    expect(ui.getByTestId('film-export-sum').textContent).toMatch(/; the layers take about [\d.]+ MB$/);
    fireEvent.click(ui.getByTestId('film-export-start'));
    await vi.waitFor(() => expect(ui.getByTestId('film-export-job').dataset.status).toBe('done'));
    expect(sent).toEqual([expect.objectContaining({ codec: 'prores', layers: ['LIGHT', 'MATTES'] })]);
    expect(ui.queryByTestId('film-export-video')).toBeNull();
    expect(ui.getByTestId('film-export-job').textContent).toMatch(/browsers do not play it.*layers-a\.zip/s);
    expect(ui.queryByTestId('film-export-open')).toBeNull();
    // MP4 with layers is still the server's
    fireEvent.click(ui.getByTestId('film-export-codec-h264'));
    expect(here().disabled).toBe(true);
    fireEvent.click(ui.getByTestId('film-export-preset-web'));
    expect(here().disabled).toBe(false);
    fireEvent.click(ui.getByTestId('film-export-codec-prores'));
    ui.unmount();

    const page = render(<FilmsPage s={s} />);
    expect(page.getByTestId('films-stage').textContent).toContain('A master for other programs');
    expect(page.queryByTestId('films-video')).toBeNull();
    expect(page.queryByTestId('films-publish')).toBeNull();
    expect(page.getByText(/^Download \(/).getAttribute('href')).toContain('the-kite.mov');
    page.unmount();

    // what was chosen for the server is no choice without one
    serverConfig.value = null;
    const alone = render(<ExportPanel s={s} />);
    expect(alone.queryByTestId('film-export-preset-master')).toBeNull();
    expect(alone.queryByTestId('film-export-codec-prores')).toBeNull();
    expect(alone.queryByText('Layers for compositing')).toBeNull();
    expect(alone.getByTestId('film-export-codec-h264').getAttribute('aria-pressed')).toBe('true');
  });

  it('watches while a panel is open, publishes, and does not bring back what was deleted', async () => {
    const answers: Record<string, unknown> = {};
    let list = [job('b', { status: 'running' }), job('a')];
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const what = `${init?.method ?? 'GET'} ${String(url).replace(/^.*video-exports/, '')}`;
      calls.push(what);
      const body = what.startsWith('GET')
        ? { exports: list }
        : what.endsWith('/publish')
          ? job('a', published('Trailer', 1))
          : answers;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const films = new FilmJobs('p');
    const end = films.watch();
    await vi.waitFor(() => expect(films.list.value).toHaveLength(2));
    // the one being made is what one wants to see
    expect(films.shown.value).toBe('b');
    expect(await films.publish('a', { name: 'Trailer' })).toBe(true);
    expect(films.list.value.find((j) => j.id === 'a')?.published?.name).toBe('Trailer');
    expect(await films.drop('b')).toBe(true);
    expect(films.list.value.map((j) => j.id)).toEqual(['a']);
    expect(films.shown.value).toBe('a');
    list = [...list];
    end();
    expect(calls).toContain('POST /a/publish');
    expect(calls).toContain('DELETE /b');
  });

  it('offers the browser where there is no server', () => {
    const s = filmSession(SceneDoc.create());
    sessionSignal.value = s;
    act(() => void run('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 24 }, 'ui'));
    expect(getShots(s.doc)).toHaveLength(1);
    const ui = render(<ExportPanel s={s} />);
    expect(ui.getByTestId('film-export-unavailable').textContent).toContain('This browser');
    expect(ui.getByTestId('film-export-here').className).toContain('primary');
    expect(ui.queryByTestId('film-export-start')).toBeNull();
  });

  it('saves the cut for other programs', async () => {
    const s = filmSession(SceneDoc.create());
    sessionSignal.value = s;
    act(() => void run('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 24 }, 'ui'));
    const saved: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => (saved.push(b as Blob), 'blob:film'));
    const ui = render(<ExportPanel s={s} />);
    act(() => ui.getByText('For other programs').click());
    act(() => ui.getByTestId('film-text-save').click());
    expect(await saved[0].text()).toMatch(/^TITLE: .*\nFCM: NON-DROP FRAME/);
    act(
      () => void fireEvent.change(ui.getByTestId('film-text-kind'), { target: { value: 'SHOT_LIST_CSV' } }),
    );
    act(() => ui.getByTestId('film-text-save').click());
    expect(await saved[1].text()).toContain(',');
  });
});
