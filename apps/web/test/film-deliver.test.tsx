import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/preact';
import {
  SceneDoc,
  createExportRenderDocument,
  createFilmMixer,
  filmTimeline,
  getShots,
  renderFilmFrame,
} from '@3d-editor/core';
import { session as sessionSignal } from '../src/app/store';
import { run } from '../src/editor/editor';
import type { VideoEncoderFactory, VideoFrameFactory } from '../src/export/encode';
import { MemoryStore } from '../src/export/store';
import { toI420 } from '../src/export/yuv';
import { FilmCancelled, drawingThreads, makeBrowserFilm } from '../src/film/deliver/browser-film';
import { ExportPanel, deliverParams } from '../src/film/deliver/ExportPanel';
import { filmGroups } from '../src/film/deliver/FilmsPage';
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

  it('says so when nothing can be encoded, and draws with what the computer has', async () => {
    const none = { ...parts(encoder()), probe: async () => false };
    await expect(makeBrowserFilm(film(), {}, { parts: none })).rejects.toThrow(/cannot encode/);
    expect(drawingThreads({ hardwareConcurrency: 1 })).toBe(1);
    expect(drawingThreads({ hardwareConcurrency: 16 })).toBe(5);
    expect(drawingThreads({ hardwareConcurrency: 8, deviceMemory: 2 })).toBe(1);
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
    } as const;
    expect(deliverParams({ ...c, files: [...c.files] }, [10, 20])).toEqual({
      quality: 'draft',
      codec: 'vp9',
      video_quality: 'small',
      files: ['poster'],
      range: { from: 10, to: 19 },
    });
    expect(deliverParams({ ...c, files: [], part: 'ALL' }, [10, 20])).not.toHaveProperty('range');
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
});
