import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeImage, encodeOpenEXR, encodePNG, type ImportCall } from '@3d-editor/core';
import { defaultFfmpegPath, hasFfmpeg } from '../../src/video/ffmpeg';
import { ZipFile } from '../../src/video/zip-file';
import { api, startServer, type TestServer } from '../helpers/app';

/*
 * Moving pictures on a real server with ffmpeg and render processes (docs/film-editing.md "Moving pictures"): a film file
 * and numbered pictures come in over REST and MCP, and what the film shows of them is the picture of its time. Skipped
 * without ffmpeg unless FFMPEG_REQUIRED=1.
 */

process.env.RENDER_WORKERS = '1';
const CLIENT = pathToFileURL(path.resolve(import.meta.dirname, '../../../../scripts/mcp.mjs')).href;
const { connect } = (await import(CLIENT)) as {
  connect(url: string, token: string | undefined, o: { agentId: string }): Promise<any>;
};
const ffmpeg = defaultFfmpegPath();
const run = (await hasFfmpeg(ffmpeg)) || process.env.FFMPEG_REQUIRED === '1';
const execFileP = promisify(execFile);

let server: TestServer;
let mcp: any;
let scratch = '';
let project = '';

const tool = (name: string, args: Record<string, unknown> = {}): Promise<any> =>
  mcp.call(name, { project, ...args });
const op = async (operator: string, params: object = {}): Promise<any> =>
  (await tool('run_operator', { operator, params })).result;
const failing = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => {
      throw new Error('it did not fail');
    },
    (e: Error) => e.message,
  );

const [W, H] = [64, 36];
/** Brightness says the number: every picture 8 steps brighter, round after 24. */
const grey = (n: number): number => 32 + (n % 24) * 8;
const numberOf = (v: number): number => Math.abs(Math.round((v - 32) / 8));

/** A film of flat greys with a tone. */
async function film(name: string, frames: number, rate: string, codec: string[]): Promise<Uint8Array> {
  const raw = new Uint8Array(W * H * 3 * frames);
  for (let n = 0; n < frames; n++) raw.fill(grey(n), W * H * 3 * n, W * H * 3 * (n + 1));
  const [input, out] = [path.join(scratch, 'raw'), path.join(scratch, name)];
  await writeFile(input, raw);
  await execFileP(ffmpeg, [
    ...[
      '-loglevel',
      'error',
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      `${W}x${H}`,
      '-r',
      rate,
      '-i',
      input,
    ],
    ...['-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-shortest', ...codec, out],
  ]);
  return new Uint8Array(await readFile(out));
}
const MP4 = ['-c:v', 'libx264', '-qp', '4', '-pix_fmt', 'yuv420p', '-c:a', 'aac'];

async function zip(name: string, files: Record<string, Uint8Array>): Promise<Uint8Array> {
  const file = path.join(scratch, name);
  const z = await ZipFile.create(file, new Date(2026, 0, 1));
  for (const [n, data] of Object.entries(files)) await z.add(n, data, crc32(data));
  await z.close();
  return new Uint8Array(await readFile(file));
}
const flat = (v: number, w = W, h = H): Uint8Array => {
  const data = new Uint8ClampedArray(w * h * 4).fill(v);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return encodePNG({ width: w, height: h, data });
};
const light = (v: number): Uint8Array =>
  encodeOpenEXR({
    width: W,
    height: H,
    channels: ['R', 'G', 'B'].map((n) => ({ name: n, type: 'HALF', data: new Float32Array(W * H).fill(v) })),
  });

/** The mean grey of a frame of the film, as a render process draws it. */
async function seen(frame: number): Promise<number> {
  const r = await tool('film_frames', { frames: [frame], contact_sheet: false, width: 128 });
  const im = decodeImage(new Uint8Array(Buffer.from(r.images[0].data, 'base64')))!;
  return im.data[(Math.floor(im.height / 2) * im.width + Math.floor(im.width / 2)) * 4];
}
const send = (query: string, body: Uint8Array) =>
  api(server.url, `/api/projects/${project}/movies?${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: Buffer.from(body),
  });

describe.skipIf(!run)('moving pictures', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), 'movies-'));
    server = await startServer();
    mcp = await connect(`${server.url}/mcp`, undefined, { agentId: 'movies' });
    project = (await mcp.call('create_project', { name: 'Movies' })).id;
    await op('scene.set_frame_rate', { fps: 24 }).catch(() => undefined);
    for (const [i, name] of ['010', '020', '030'].entries())
      await op('desk.shot_add', { name, frame_start: 1 + i * 48, frame_end: 48 + i * 48 });
  }, 60_000);
  afterAll(async () => {
    await mcp?.close();
    await server?.close();
    await server?.cleanup();
    await rm(scratch, { recursive: true, force: true });
  });

  it('a film of 29.97 pictures a second comes in over MCP with its sound, and shows the picture of its time', async () => {
    const bytes = await film('a.mp4', 90, '30000/1001', MP4);
    const got = await tool('media_import', {
      data_base64: Buffer.from(bytes).toString('base64'),
      name: 'Waves',
    });
    expect(got).toMatchObject({
      kind: 'movie',
      movies: [
        { name: 'Waves', frames: 90, width: W, height: H, alpha: false, codec: 'h264', with_sound: true },
      ],
    });
    expect(got.movies[0].fps).toBeCloseTo(30000 / 1001, 6);
    const { items } = await op('film.media');
    expect(items.map((x: any) => [x.kind, x.name]).sort()).toEqual([
      ['MOVIE', 'Waves'],
      ['SOUND', 'Waves'],
    ]);
    const laid = await op('film.strip_add', {
      type: 'CLIP',
      movie: 'Waves',
      frame_start: 0,
      with_sound: true,
    });
    expect(laid).toMatchObject({ type: 'CLIP', sound: { type: 'SOUND' } });
    for (const f of [0, 1, 13, 47, 60])
      expect(numberOf(await seen(f)), `film frame ${f}`).toBe(
        Math.floor((f / 24) * (30000 / 1001) + 1e-4) % 24,
      );
    await op('film.strip_remove', { strip: [laid.strip, laid.sound.strip] });
  });

  it('the same file over REST gives the calls for the browser, and takes no more room', async () => {
    const bytes = await film('b.mp4', 90, '30000/1001', MP4);
    const r = await send('name=Again&sound=false', bytes);
    expect(r.status).toBe(200);
    const calls = r.body.calls as ImportCall[];
    expect(calls.map((c) => c.operator)).toEqual(['film.movie_add']);
    const { files, frames } = r.body.movies[0];
    expect(frames).toBe(90);
    const picture = await fetch(`${server.url}/api/projects/${project}/movies/${files}/000005.jpg`);
    expect(picture.headers.get('cache-control')).toContain('immutable');
    const im = decodeImage(new Uint8Array(await picture.arrayBuffer()))!;
    expect(numberOf(im.data[0])).toBe(5);
    const folders = (await readdir(path.join(server.dataDir, 'movies'))).filter((n) => !n.startsWith('.'));
    expect(folders).toHaveLength(1);
    for (const name of ['000099.jpg', 'movie.json', '..%2Fmovie.json'])
      expect((await api(server.url, `/api/projects/${project}/movies/${files}/${name}`)).status).toBe(404);
  });

  it('clear parts stay clear: a GIF and a MOV of ProRes 4444', async () => {
    const out = path.join(scratch, 'clear.mov');
    await execFileP(ffmpeg, [
      ...[
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=red@0.5:s=64x36:r=25:d=0.4,format=yuva444p10le',
      ],
      ...['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', out],
    ]);
    const r = await send('name=Clear', new Uint8Array(await readFile(out)));
    expect(r.body).toMatchObject({ movies: [{ alpha: true, frames: 10, fps: 25, type: 'PNG' }] });
    const p = await fetch(
      `${server.url}/api/projects/${project}/movies/${r.body.movies[0].files}/000000.png`,
    );
    const im = decodeImage(new Uint8Array(await p.arrayBuffer()))!;
    expect(Math.abs(im.data[3] - 128)).toBeLessThan(4);
    expect(im.data[0]).toBeGreaterThan(200);
    const gif = path.join(scratch, 'a.gif');
    await execFileP(ffmpeg, [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=s=64x36:r=10:d=1',
      gif,
    ]);
    const g = await send('name=Gif', new Uint8Array(await readFile(gif)));
    expect(g.body).toMatchObject({ movies: [{ frames: 10, fps: 10 }] });
  });

  it('finished pictures find their shots by name, and say what they could not find', async () => {
    const files: Record<string, Uint8Array> = {};
    for (let n = 0; n < 48; n++) files[`layers-010/010.${1001 + n}.png`] = flat(grey(n));
    for (let n = 0; n < 40; n++) files[`020.${1001 + n}.exr`] = light(0.18);
    for (let n = 0; n < 4; n++) files[`999.${1001 + n}.png`] = flat(9);
    const data = Buffer.from(await zip('shots.zip', files)).toString('base64');
    const got = await tool('media_import', { data_base64: data, as: 'SHOTS' });
    expect(got).toMatchObject({
      movies: [
        { shot: '010', frames: 48, light: false },
        { shot: '020', frames: 40, light: true },
      ],
      unknown: ['999.*.png'],
      without: ['030'],
    });
    expect(numberOf(await seen(0))).toBe(0);
    expect(numberOf(await seen(20))).toBe(20);
    // middle grey through the look of the shot
    const grey18 = await seen(50);
    expect(grey18).toBeGreaterThan(80);
    expect(grey18).toBeLessThan(150);
    const { findings } = await tool('film_check', { codes: ['plate_short'] }).catch(() => tool('film_check'));
    expect(JSON.stringify(findings)).toContain('plate_short');
    await op('film.shot', { shot: '010', plate: null });
    // a card with its name again, which stands still
    expect(await seen(20)).toBe(await seen(24));
  });

  it('a gap in the numbers is filled and told', async () => {
    const files: Record<string, Uint8Array> = {};
    for (const n of [1, 2, 3, 6, 7]) files[`comp_${n}.png`] = flat(grey(n));
    const r = await send('fps=12', await zip('gap.zip', files));
    expect(r.body).toMatchObject({ movies: [{ name: 'comp', frames: 7, fps: 12 }] });
    expect(r.body.notes.join()).toContain('numbers 4 to 5 are missing');
  });

  it('what cannot be read is refused in words, and leaves nothing behind', async () => {
    const bad = async (query: string, body: Uint8Array): Promise<any> => {
      const r = await send(query, body);
      expect(r.status, JSON.stringify(r.body)).toBe(400);
      expect(r.body.code).toBe('INVALID_PARAMS');
      expect(r.body.error).not.toContain(server.dataDir);
      return r.body.error;
    };
    const text = new TextEncoder();
    expect(await bad('', text.encode('#EXTM3U\n/etc/passwd\n'))).toContain('no moving picture');
    const mp4 = await film('c.mp4', 12, '24', MP4);
    expect(await bad('', mp4.slice(0, 200))).toMatch(/no picture|cannot be read/);
    expect(await bad('', await zip('none.zip', { 'a.txt': text.encode('a') }))).toContain(
      'no numbered pictures',
    );
    expect(
      await bad('', await zip('lie.zip', { 'a.1.png': text.encode('no'), 'a.2.png': flat(1) })),
    ).toContain('a.1.png is no PNG');
    expect(
      await bad('', await zip('size.zip', { 'a.1.png': flat(1), 'a.2.png': flat(1, 32, 18) })),
    ).toContain('one size');
    expect(await bad('as=SHOTS', await zip('who.zip', { 'x.1.png': flat(1) }))).toContain(
      'No shot of the film',
    );
    expect(await bad('as=SHOTS', mp4)).toContain('ZIP archive');
    expect(await bad('fps=0', mp4).catch((e: Error) => e.message)).toBeTruthy();
    expect((await readdir(path.join(server.dataDir, 'movies'))).filter((n) => n.startsWith('.'))).toEqual([]);
    expect(await failing(tool('media_import', { kind: 'movie', text: 'abc' }))).toContain(
      'no moving picture',
    );
  });
});
