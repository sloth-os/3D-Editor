import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import {
  createEditorState,
  createOperatorRegistry,
  decodeOpenEXR,
  filmStrips,
  filmTimeline,
  getShots,
  wavHeader,
  wavSamples,
  type SceneDoc,
} from '@3d-editor/core';
import type { ExportJob } from '../../src/video/index';
import { defaultFfmpegPath, hasFfmpeg } from '../../src/video/ffmpeg';
import { api, eventually, startServer, type TestServer } from '../helpers/app';

/*
 * Film exports with the real ffmpeg (docs/film-export.md), over REST: a film of three shots with a
 * dissolve, a title, subtitles, a click and a compressed tone. The file is decoded again: its frames,
 * the sample the click is heard at, its subtitles. A second export draws nothing, a changed shot only
 * that shot; an export that the end of the server interrupts goes on at the next start with the pictures
 * it has. A master for other programs, and the layers of its shots, are read as those programs read them.
 * Skipped without ffmpeg unless FFMPEG_REQUIRED=1.
 */

process.env.RENDER_WORKERS = '2';

const run = (await hasFfmpeg(defaultFfmpegPath())) || process.env.FFMPEG_REQUIRED === '1';
const execFileP = promisify(execFile);
const ffmpeg = async (args: string[]) =>
  (
    await execFileP(defaultFfmpegPath(), ['-v', 'error', ...args], {
      encoding: 'buffer',
      maxBuffer: 256 * 1024 * 1024,
    })
  ).stdout as unknown as Buffer;

/** Shots of 12, 16 and 10 frames; what they show moves in the second only. */
const FRAMES = 38;
const RATE = 48000;
/** Samples per film frame at 24 fps. */
const PER_FRAME = 2000;
/** Film frame the click is heard at. */
const CLICK = 21;

let server: TestServer;
let dataDir = '';
let scratch = '';
let projectId = '';

const env = () => ({
  DATA_DIR: dataDir,
  SYNC_PERSISTENCE: '',
  // pictures left by the tests before stay
  FILM_CACHE_MB: '200',
});

function tools(doc: SceneDoc) {
  const reg = createOperatorRegistry();
  const ctx = { doc, state: createEditorState(), origin: doc.origin, source: 'mcp', report() {} };
  return (id: string, p: object = {}) => {
    const r = reg.run<unknown>(ctx as never, id, p as never);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result;
  };
}

const scene = async () => (await server.handle.rooms.open(projectId))!.scene;

/** One sample at full height after `at` samples of silence. */
function click(at: number, samples: number): Uint8Array {
  const wave = new Float32Array(samples);
  wave[at] = 0.9;
  const head = wavHeader('S16', RATE, 1, samples);
  const body = wavSamples([wave], 'S16', 0, 0, samples);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

async function start(body: object, project = projectId): Promise<ExportJob> {
  const r = await api<ExportJob>(server.url, `/api/projects/${project}/film-exports`, {
    method: 'POST',
    json: body,
  });
  if (r.status !== 202) throw new Error(`${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

async function finished(id: string): Promise<ExportJob> {
  for (let i = 0; i < 60; i++) {
    const { body } = await api<ExportJob>(
      server.url,
      `/api/projects/${projectId}/video-exports/${id}?wait=5`,
    );
    if (body.status === 'done') return body;
    if (['failed', 'cancelled'].includes(body.status)) throw new Error(`${body.status}: ${body.error}`);
  }
  throw new Error(`export ${id} did not finish`);
}

async function exported(body: object): Promise<ExportJob> {
  return finished((await start(body)).id);
}

async function download(job: ExportJob, name: string): Promise<string> {
  const f = job.files.find((x) => x.name === name);
  if (!f) throw new Error(`no ${name} in ${job.files.map((x) => x.name).join(', ')}`);
  const res = await fetch(`${server.url}${f.url}`);
  expect(res.status).toBe(200);
  const bytes = Buffer.from(await res.arrayBuffer());
  expect(bytes.length).toBe(f.bytes);
  const file = path.join(scratch, `${job.id}-${name}`);
  await writeFile(file, bytes);
  return file;
}

/** The MD5 of every decoded frame. */
const framemd5 = async (file: string): Promise<string[]> =>
  (await ffmpeg(['-i', file, '-map', '0:v:0', '-f', 'framemd5', '-']))
    .toString()
    .split('\n')
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split(',').pop()!.trim());

/** The left channel of a file's sound, decoded at 48 kHz. */
async function samples(file: string): Promise<Float32Array> {
  const b = await ffmpeg(['-i', file, '-map', '0:a:0', '-f', 'f32le', '-ac', '2', '-ar', String(RATE), '-']);
  const all = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  return all.filter((_, i) => i % 2 === 0);
}

/** What ffprobe says of a file. */
async function probe(file: string, args: string[]) {
  const own = defaultFfmpegPath();
  const ffprobe = /[\\/]/.test(own) ? path.join(path.dirname(own), 'ffprobe') : 'ffprobe';
  const { stdout } = await execFileP(ffprobe, ['-v', 'error', ...args, '-of', 'json', file]);
  return JSON.parse(stdout);
}

/** Where the sound track of an MP4 begins and how long it is, in samples. */
const soundTrack = async (file: string): Promise<{ start_pts: number; duration_ts: number }> =>
  (await probe(file, ['-select_streams', 'a:0', '-show_entries', 'stream=start_pts,duration_ts'])).streams[0];

const loudest = (s: Float32Array) => s.reduce((m, v, i) => (Math.abs(v) > Math.abs(s[m]) ? i : m), 0);

const SMALL = { width: 160, height: 90, quality: 'draft' };

describe.runIf(run)('film export', () => {
  beforeAll(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), 'film-export-files-'));
    dataDir = path.join(scratch, 'data');
    server = await startServer(env());
    const made = await api(server.url, '/api/projects', { method: 'POST', json: { name: 'Film' } });
    projectId = made.body.id;
    const doc = await scene();
    const ok = tools(doc);
    doc.updateScene({ fps: 24 });
    const camera = doc.listObjects().find((o) => o.type === 'CAMERA')!.id;
    for (const [name, a, b] of [
      ['A', 1, 12],
      ['B', 13, 28],
      ['C', 29, 38],
    ] as const)
      ok('desk.shot_add', { name, frame_start: a, frame_end: b, camera });
    const cube = doc.listObjects().find((o) => o.type === 'MESH')!.id;
    const move = (frame: number, value: number) => ({ frame, value, interpolation: 'LINEAR' });
    doc.setFCurve({
      target_type: 'object',
      target_id: cube,
      mute: false,
      path: 'location',
      index: 0,
      keyframes: [move(13, 0), move(28, 1.5)],
      extrapolation: 'CONSTANT',
    } as never);
    ok('film.settings', { title: 'Tiny Film', burn_subtitles: false });
    ok('film.transition', { shot: 'B', type: 'DISSOLVE', length: 4 });
    ok('film.title', { preset: 'CAPTION', text: 'One day', frame: 6 });
    const line = { type: 'SUBTITLE', frame_length: 8 } as const;
    doc.addStrip({ ...line, text: 'Hello.', frame_start: 14, speaker: 'Cube' } as never);
    // a click 1000 samples into its file; and a tone as MP3, far quieter
    const sound = (name: string, bytes: Uint8Array) =>
      ok('sound.import', { name, seconds: 1.5, data_base64: Buffer.from(bytes).toString('base64') }) as {
        sound: string;
      };
    const { sound: clicking } = sound('Click', click(0, 4800));
    const mp3 = path.join(scratch, 'tone.mp3');
    await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=330:duration=1.5', '-y', mp3]);
    const { sound: tone } = sound('Tone', new Uint8Array(await readFile(mp3)));
    ok('sound.place', { sound: clicking, frame: CLICK, gain_db: 0 });
    ok('sound.place', { sound: tone, frame: 0, gain_db: -30 });
    expect(filmTimeline(doc).length).toBe(FRAMES);
    expect(filmStrips(doc, filmTimeline(doc))).toHaveLength(4);
  }, 60_000);

  afterAll(async () => {
    await server?.close();
    await rm(scratch, { recursive: true, force: true });
  });

  let first: ExportJob;

  it('writes one file with picture, sound and subtitles in step', async () => {
    first = await exported({
      ...SMALL,
      subtitles: 'SOFT',
      label: 'first',
      files: ['poster', 'contact_sheet', 'mix', 'stems', 'shot_list', 'credits'],
    });
    expect(first.label).toBe('first');
    expect(first.warnings).toEqual([]);
    expect(first.files.map((f) => f.name).sort()).toEqual([
      'contact-sheet.png',
      'credits.txt',
      'mix.wav',
      'poster.jpg',
      'poster.png',
      'shots.csv',
      'stem-effects.wav',
      'subtitles.srt',
      'subtitles.vtt',
      'tiny-film.mp4',
    ]);
    const info = first.film!;
    expect(info).toMatchObject({ frames: FRAMES, fps: 24, width: 160, height: 90, shots: 3 });
    expect(info.check).toMatchObject({ frames: FRAMES, subtitles: expect.stringMatching(/mov_text/) });
    // a click and a far tone are quiet, and it says so; nothing else is to be found
    expect(info.check!.findings).toEqual([expect.stringMatching(/^the film is quiet: -\d+\.\d LUFS/)]);
    // shots A and C hold still: one picture each; B moves
    expect(info.pictures.drawn).toBeLessThanOrEqual(2 * 2 + 18);
    expect(info.pictures.drawn).toBeGreaterThanOrEqual(16);

    const film = await download(first, 'tiny-film.mp4');
    const frames = await framemd5(film);
    expect(frames).toHaveLength(FRAMES);
    // the sound is as long as the picture and the click where the mix has it
    const mix = await samples(await download(first, 'mix.wav'));
    expect(mix.length).toBe(FRAMES * PER_FRAME);
    expect(loudest(mix)).toBe(CLICK * PER_FRAME);
    const heard = await samples(film);
    // the track is as long as the picture to the sample; a decoder gives the last block of 1024 whole
    expect(await soundTrack(film)).toEqual({ start_pts: 0, duration_ts: FRAMES * PER_FRAME });
    expect(heard.length - FRAMES * PER_FRAME).toBeGreaterThanOrEqual(0);
    expect(heard.length - FRAMES * PER_FRAME).toBeLessThan(1024);
    expect(Math.abs(loudest(heard) - CLICK * PER_FRAME)).toBeLessThanOrEqual(2);
    // the tone was decoded: it sounds before the click
    expect(Math.max(...mix.subarray(4000, 20000).map(Math.abs))).toBeGreaterThan(0.002);
    const srt = (await ffmpeg(['-i', film, '-map', '0:s:0', '-f', 'srt', '-'])).toString();
    expect(srt).toMatch(/00:00:00,583 --> 00:00:00,917\s+Hello\./);
    expect(await readFile(await download(first, 'subtitles.srt'), 'utf8')).toMatch(/00:00:00,583/);
    expect(await readFile(await download(first, 'subtitles.vtt'), 'utf8')).toMatch(
      /^WEBVTT[^]*<v Cube>Hello\./,
    );
    expect(await readFile(await download(first, 'credits.txt'), 'utf8')).toMatch(/^Tiny Film\n/);
    // parts are served, with their type
    const part = await fetch(`${server.url}${first.files.find((f) => f.name === 'mix.wav')!.url}`, {
      headers: { range: 'bytes=0-3' },
    });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-type')).toBe('audio/wav');
    expect(await part.text()).toBe('RIFF');
  }, 120_000);

  it('draws nothing twice, and after a change only the shot it touches', async () => {
    const again = await exported(SMALL);
    expect(again.film!.pictures.drawn).toBe(0);
    const film = await download(again, 'tiny-film.mp4');
    const before = await framemd5(await download(first, 'tiny-film.mp4'));
    expect(await framemd5(film)).toEqual(before);
    expect(again.files.map((f) => f.name)).not.toContain('mix.wav');
    // another title and another order of the shots
    const doc = await scene();
    const ok = tools(doc);
    ok('film.title', { preset: 'THE_END' });
    expect((await exported(SMALL)).film!.pictures.drawn).toBe(0);
    // shot C alone gets a darker look
    doc.updateShotFilm(getShots(doc)[2].id, { look: { exposure: -1 } } as never);
    const changed = await exported(SMALL);
    // (each of the two processes may finish the held picture before the other has kept it)
    expect(changed.film!.pictures).toMatchObject({ drawn: 0 });
    expect(changed.film!.pictures.regraded).toBeGreaterThan(0);
    expect(changed.film!.pictures.regraded).toBeLessThanOrEqual(2);
    // lines are drawn with the scene
    doc.updateShotFilm(getShots(doc)[2].id, { look: { outline: 2 } } as never);
    const lined = await exported(SMALL);
    expect(lined.film!.pictures).toMatchObject({ regraded: 0 });
    expect(lined.film!.pictures.drawn).toBeGreaterThan(0);
    expect(lined.film!.pictures.drawn).toBeLessThanOrEqual(2);
    // kept pictures can be left aside
    const anew = await exported({ ...SMALL, reuse: false, range: { shots: ['C'] } });
    expect(anew.film).toMatchObject({ from: 28, frames: 10 });
    expect(anew.film!.pictures).toMatchObject({ kept: 0 });
    expect(anew.film!.pictures.drawn).toBeGreaterThan(0);
  }, 180_000);

  it('exports a part as WebM, its sound from the first frame of the part on', async () => {
    const job = await exported({
      ...SMALL,
      codec: 'vp9',
      video_quality: 'small',
      subtitles: 'SOFT',
      range: { from: 20, to: 31 },
      files: ['mix'],
    });
    const film = await download(job, 'tiny-film.webm');
    expect(await framemd5(film)).toHaveLength(12);
    expect(job.film!.check).toMatchObject({
      audio: expect.stringMatching(/^opus/),
      subtitles: expect.stringMatching(/^webvtt/),
      findings: [],
    });
    expect(loudest(await samples(await download(job, 'mix.wav')))).toBe((CLICK - 20) * PER_FRAME);
    expect(Math.abs(loudest(await samples(film)) - (CLICK - 20) * PER_FRAME)).toBeLessThanOrEqual(8);
    const silent = await exported({ ...SMALL, audio: false, range: { from: 0, to: 5 }, files: [] });
    expect(silent.files.map((f) => f.name)).toEqual(['tiny-film.mp4']);
    expect(silent.film!.check!.audio).toBeNull();
  }, 180_000);

  it('writes a master and the layers of its shots, for further work in other programs', async () => {
    const layers = ['LIGHT', 'SHARP', 'DEPTH', 'NORMAL', 'MOTION', 'MATTES'];
    const body = { ...SMALL, codec: 'prores', layers, range: { shots: ['B'] }, files: ['mix'] };
    const asked = await start(body);
    // (it knows of the two frames of the dissolve when it runs)
    expect(asked.progress.frames_total).toBe(32);
    expect(asked.warnings).toEqual([]);
    const job = await finished(asked.id);
    expect(job.warnings).toEqual([]);
    // the first two frames of B still show A: its layers are there too
    expect(job.files.map((f) => [f.name, f.kind, f.frames])).toEqual([
      ['tiny-film.mov', 'film', 16],
      ['subtitles.srt', 'subtitles', undefined],
      ['subtitles.vtt', 'subtitles', undefined],
      ['mix.wav', 'sound', undefined],
      ['layers-a.zip', 'layers', 2],
      ['layers-b.zip', 'layers', 16],
    ]);
    expect(job.progress).toMatchObject({ frames_done: 34, frames_total: 34, fraction: 1 });
    expect(job.film!.check).toMatchObject({ frames: 16, video: expect.stringMatching(/^prores \(HQ\)/) });

    const film = await download(job, 'tiny-film.mov');
    const about = await probe(film, ['-show_streams']);
    const of = (type: string) => about.streams.find((s: { codec_type: string }) => s.codec_type === type);
    expect(of('video')).toMatchObject({
      ...{ codec_name: 'prores', profile: 'HQ', pix_fmt: 'yuv422p10le', width: 160, height: 90 },
      ...{ color_space: 'bt709', color_transfer: 'bt709', color_primaries: 'bt709' },
      ...{ r_frame_rate: '24/1', nb_frames: '16' },
    });
    // the timecode of the film: B begins with its frame 12
    expect(of('data')).toMatchObject({ codec_tag_string: 'tmcd', tags: { timecode: '00:00:00:12' } });
    // the sound as it was mixed, not packed
    expect(of('audio')).toMatchObject({ codec_name: 'pcm_s24le', channels: 2, duration_ts: 16 * PER_FRAME });
    const [mix, heard] = [await samples(await download(job, 'mix.wav')), await samples(film)];
    expect(heard).toEqual(mix);
    expect(loudest(mix)).toBe((CLICK - 12) * PER_FRAME);

    const read = async (name: string) => unzipSync(new Uint8Array(await readFile(await download(job, name))));
    const [a, b] = [await read('layers-a.zip'), await read('layers-b.zip')];
    // A is over: its last two frames, as it goes on under the dissolve
    expect(Object.keys(a)).toEqual(['a.1013.exr', 'a.1014.exr', 'shot.json']);
    const numbers = Array.from({ length: 16 }, (_, i) => `b.${1003 + i}.exr`);
    expect(Object.keys(b)).toEqual([...numbers, 'shot.json']);
    const shot = JSON.parse(Buffer.from(b['shot.json']).toString('utf8'));
    expect(shot).toMatchObject({ film: 'Tiny Film', shot: 'B', fps: 24, width: 160, height: 90, layers });
    expect(shot.frames[0]).toMatchObject({
      ...{ file: 'b.1003.exr', film_frame: 12, scene_frame: 13 },
      ...{ lens_mm: expect.any(Number), sensor_mm: 36, focus_m: null, f_stop: null },
    });
    // the cube goes to the right: so does its matte, and its motion says how far
    const cube = (file: Uint8Array) => {
      const image = decodeOpenEXR(file);
      expect([image.width, image.height]).toEqual([160, 90]);
      const channel = (name: string) => image.channels[name];
      const manifest = Object.entries(image.attributes).find(([k]) => k.endsWith('/manifest'))!;
      expect(String(manifest[1])).toContain('Cube');
      const [depth, right, up] = ['Z', 'forward.u', 'forward.v'].map(channel);
      let [n, x, u, v] = [0, 0, 0, 0];
      depth.forEach((z, i) => {
        if (Math.hypot(right[i], up[i]) < 0.05 || z > 1e6) return;
        n++;
        x += i % 160;
        u += right[i];
        v += up[i];
      });
      return { n, x: x / n, u: u / n, v: v / n };
    };
    const [from, to] = [cube(b['b.1005.exr']), cube(b['b.1015.exr'])];
    expect(from.n).toBeGreaterThan(50);
    expect(Math.abs(to.x - from.x)).toBeGreaterThan(3);
    // half a frame's way, ten frames apart
    expect((to.x - from.x) / 10 / ((from.u + to.u) / 2)).toBeCloseTo(2, 0);

    // it is no film for a browser
    const publish = await api(server.url, `/api/projects/${projectId}/video-exports/${job.id}/publish`, {
      method: 'POST',
      json: {},
    });
    expect(publish.status).toBe(409);
    expect(JSON.stringify(publish.body)).toMatch(/master \(ProRes\).*MP4/);
  }, 180_000);

  it('refuses what cannot be exported, with the codes of the other routes', async () => {
    const post = (body: object, project = projectId) =>
      api(server.url, `/api/projects/${project}/film-exports`, { method: 'POST', json: body });
    expect((await post({ fps: 30 })).status).toBe(400);
    expect((await post({ range: { from: 999 } })).status).toBe(400);
    expect((await post({ range: { shots: ['Nowhere'] } })).status).toBe(404);
    expect((await post({ layers: ['BEAUTY'] })).status).toBe(400);
    expect((await post({ codec: 'dnxhr' })).status).toBe(400);
    expect((await post({}, 'no-such-project')).status).toBe(404);
  });

  it('stops when it is cancelled, and leaves no files', async () => {
    const doc = await scene();
    doc.updateWorld({ strength: 0.8 });
    const job = await start({ width: 960, height: 540, files: [] });
    const at = `/api/projects/${projectId}/video-exports/${job.id}`;
    await eventually(
      async () => (await api<ExportJob>(server.url, at)).body.status === 'running',
      30_000,
      'the export to run',
    );
    const gone = await api<ExportJob>(server.url, at, { method: 'DELETE' });
    expect(gone.status).toBe(200);
    expect(gone.body.status).toBe('cancelled');
    expect((await api(server.url, at)).status).toBe(404);
    expect(await readdir(path.join(dataDir, 'exports', projectId))).not.toContain(job.id);
  }, 60_000);

  it('goes on where it stopped when the server is started again', async () => {
    const doc = await scene();
    doc.updateWorld({ strength: 0.7 });
    // larger, so that it is still at work when the server ends
    const body = { width: 960, height: 540, quality: 'standard', files: [] };
    const job = await start(body);
    const status = async () =>
      (await api<ExportJob>(server.url, `/api/projects/${projectId}/video-exports/${job.id}`)).body;
    await eventually(async () => ((await status()).film?.pictures.drawn ?? 0) >= 3, 60_000, 'three pictures');
    await server.close();
    const dir = path.join(dataDir, 'exports', projectId, job.id);
    const saved = JSON.parse(await readFile(path.join(dir, 'job.json'), 'utf8')) as ExportJob;
    expect(saved.status).toBe('queued');
    expect((await readdir(dir)).sort()).toEqual(['job.json', 'snapshot.ybin']);
    // as a server that was killed leaves it
    await writeFile(path.join(dir, 'job.json'), JSON.stringify({ ...saved, status: 'running' }));
    await writeFile(path.join(dir, '.picture.mp4'), 'half');
    server = await startServer(env());
    await api(server.url, `/api/projects/${projectId}/video-exports`);
    const done = await finished(job.id);
    expect(done.film!.resumed).toBe(2);
    expect(done.film!.pictures.kept).toBeGreaterThanOrEqual(3);
    expect(await framemd5(await download(done, 'tiny-film.mp4'))).toHaveLength(done.film!.frames);
  }, 180_000);

  it('keeps no pictures of a project that was deleted', async () => {
    const kept = async () => (await readdir(path.join(dataDir, 'film-cache'))).includes(projectId);
    expect(await kept()).toBe(true);
    const r = await api(server.url, `/api/projects/${projectId}`, { method: 'DELETE' });
    expect(r.status).toBeLessThan(300);
    // the clean-up runs when a server starts, and every quarter of an hour
    await server.close();
    server = await startServer(env());
    await eventually(async () => !(await kept()), 20_000, 'its pictures to go');
  }, 60_000);
});
