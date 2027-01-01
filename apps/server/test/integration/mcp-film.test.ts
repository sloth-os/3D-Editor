import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { base64Encode, encodePNG, readImageInfo, wavHeader, wavSamples } from '@3d-editor/core';
import { defaultFfmpegPath, hasFfmpeg } from '../../src/video/ffmpeg';
import { api, startServer, type TestServer } from '../helpers/app';

/*
 * A film made over MCP (docs/agent-guide.md, "Making an animated short") on a real server with render
 * processes and ffmpeg: the script comes in as a file, the steps lead from call to call, the film is looked
 * at, listened to, checked, exported and published, and the REST routes answer as the tools do. The shots
 * have no cameras but one, so most pictures are cards and quick to draw. Skipped without ffmpeg unless
 * FFMPEG_REQUIRED=1.
 */

process.env.RENDER_WORKERS = '2';

/** The client for scripts (plain JavaScript, so its types are said here). */
interface Mcp {
  client: Client;
  call(name: string, args?: Record<string, unknown>): Promise<any>;
  close(): Promise<void>;
}
const CLIENT = pathToFileURL(path.resolve(import.meta.dirname, '../../../../scripts/mcp.mjs')).href;
const { connect, fileArgs } = (await import(CLIENT)) as {
  connect(url: string, token: string | undefined, o: { agentId: string }): Promise<Mcp>;
  fileArgs(tool: string, file: string): Promise<Record<string, unknown>>;
};

const run = (await hasFfmpeg(defaultFfmpegPath())) || process.env.FFMPEG_REQUIRED === '1';
const execFileP = promisify(execFile);

const SCRIPT = `Title: The Lost Mitten

INT. HALL - DAY

An old clock ticks. PIP, 7, in a yellow raincoat, looks at the door.

PIP
Is somebody there?

EXT. YARD - DAY

It rains. A mitten lies on the step.
`;

let server: TestServer;
let mcp: Mcp;
let scratch = '';
let project = '';

const tool = (name: string, args: Record<string, unknown> = {}): Promise<any> =>
  mcp.call(name, { project, ...args });
const op = async (operator: string, params: object = {}): Promise<any> =>
  (await tool('run_operator', { operator, params })).result;
/** The film as a table, and the data after it. */
const overview = async (step?: string): Promise<any> => {
  const answer: string = await tool('film_overview', step ? { step } : {});
  const at = answer.lastIndexOf('\n{');
  return { text: answer.slice(0, at), ...JSON.parse(answer.slice(at)) };
};
const failing = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => {
      throw new Error('it did not fail');
    },
    (e: Error) => e.message,
  );

/** A second of a tone at 48 kHz, 16 bits. */
function tone(): Uint8Array {
  const wave = Float32Array.from(
    { length: 48000 },
    (_, i) => 0.3 * Math.sin((i * 2 * Math.PI * 330) / 48000),
  );
  const head = wavHeader('S16', 48000, 1, wave.length);
  const body = wavSamples([wave], 'S16', 0, 0, wave.length);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

describe.skipIf(!run)('a film made by an agent', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), 'mcp-film-'));
    server = await startServer({ FILM_CACHE_MB: '100' });
    mcp = await connect(`${server.url}/mcp`, undefined, { agentId: 'film-maker' });
    project = (await mcp.call('create_project', { name: 'The Lost Mitten' })).id;
  }, 60_000);
  afterAll(async () => {
    await mcp?.close();
    await server?.close();
    await server?.cleanup();
    await rm(scratch, { recursive: true, force: true });
  });

  it('starts with a script from a file, and is told what comes next', async () => {
    const before = await overview();
    expect(before.next).toMatchObject({ id: 'settings' });
    expect(before.steps.length).toBeGreaterThan(10);
    const file = path.join(scratch, 'mitten.fountain');
    await writeFile(file, SCRIPT);
    // what `scripts/mcp.mjs call media_import --in mitten.fountain` sends
    const sent = await fileArgs('media_import', file);
    expect(sent).toEqual({
      data_base64: base64Encode(new TextEncoder().encode(SCRIPT)),
      name: 'mitten.fountain',
    });
    const got = await tool('media_import', sent);
    expect(got).toMatchObject({ kind: 'script', operator: 'film.script_set' });
    expect(got.result.scenes.map((x: { heading: string }) => x.heading)).toEqual([
      'INT. HALL - DAY',
      'EXT. YARD - DAY',
    ]);

    // the calls of a step can be sent as they are
    const { next } = await overview('breakdown');
    expect(next.id).toBe('breakdown');
    const { results } = await tool('batch', { operations: next.calls });
    expect(JSON.stringify(results)).toMatch(/PIP/);
    await op('film.shots_from_script', { cameras: 'NONE' });
    const { text, steps } = await overview();
    expect(text).toMatch(/1-010/);
    expect(text).toMatch(/Is somebody there\?/);
    const state = Object.fromEntries(steps.map((x: { id: string; state: string }) => [x.id, x.state]));
    expect(state).toMatchObject({ script: 'done', breakdown: 'done', voices: 'open' });
  });

  it('is looked at: one sheet with a line for every picture, or single pictures', async () => {
    // the camera of the project's first scene, the one shot that is really drawn
    const { objects } = await tool('get_scene');
    const camera = objects.find((o: { type: string }) => o.type === 'CAMERA').name;
    await op('desk.shot_update', { shot: '1-010', camera });
    const sheet = await tool('film_frames', { width: 96, columns: 3 });
    expect(sheet.images).toHaveLength(1);
    expect(sheet.images[0].mimeType).toBe('image/jpeg');
    const info = readImageInfo(new Uint8Array(Buffer.from(sheet.images[0].data, 'base64')))!;
    expect(info.width).toBeGreaterThan(3 * 96);
    expect(info.width).toBeLessThan(400);
    expect(sheet.text).toMatch(/^Pictures 1 to \d+ of \d+ on one sheet/);
    expect(sheet.text).toMatch(/1-010/);

    const single = await tool('film_frames', { shots: ['1-010'], contact_sheet: false, width: 128 });
    expect(readImageInfo(new Uint8Array(Buffer.from(single.images[0].data, 'base64')))!.width).toBe(128);
    const wrong = await failing(tool('film_frames', { frames: ['soon'] }));
    expect(wrong).toMatch(/'soon' is no time/);
  });

  it('is reviewed: a note is listed and seen with what was drawn for it, an approved shot stays', async () => {
    expect(await failing(tool('film_frames', { notes: true }))).toMatch(/no open notes/);
    const line = { color: '#ff0000', width: 0.03, points: [0.2, 0.5, 0.8, 0.5] };
    const { note } = await op('film.note_set', {
      shot: '1-010',
      author: 'Ana',
      text: 'Nearer to the door',
      frame: 2,
      drawing: [line],
    });
    expect((await overview()).text).toContain(
      `note 1, Ana: "Nearer to the door" (drawn in the middle), id ${note.id}`,
    );
    const seen = await tool('film_frames', { notes: true, width: 128 });
    expect(seen.text).toMatch(/^Picture 1 of 1/);
    expect(seen.text).toContain('[note 1, Ana: "Nearer to the door"');
    const plain = await tool('film_frames', { frames: [2], width: 128 });
    expect(seen.images[0].data).not.toBe(plain.images[0].data);
    // whoever works says what was done; whoever decides looks at that
    await op('film.note_answer', {
      shot: '1-010',
      note: note.id,
      text: 'One step nearer',
      author: 'Ben',
      done: true,
    });
    expect((await overview()).text).toContain('Ben: "One step nearer"; done by Ben, to be looked at');
    expect(await failing(tool('film_frames', { notes: 'TO_DO' }))).toMatch(/no notes here that are to do/);
    const done = await tool('film_frames', { notes: 'DONE', width: 128 });
    expect(done.images[0].data).toBe(seen.images[0].data);
    await op('film.note_set', { shot: '1-010', note: note.id, resolved: true });
    expect((await overview()).text).not.toContain('Nearer to the door');

    await op('film.approve', { shots: ['1-010'], by: 'Ana' });
    expect((await overview()).text).toMatch(/1-010 .*approved by Ana/);
    const refused = await failing(op('film.trim', { shot: '1-010', end_by: -2 }));
    expect(refused).toMatch(/Shot 1-010 is approved by Ana \(\d{4}-\d\d-\d\d\): its frames stay/);
    await op('object.light_add', { type: 'POINT', location: [0, 0, 2], name: 'Night lamp' });
    const { findings } = await tool('film_check', { continuity: false });
    expect(findings.find((f: { code: string }) => f.code === 'approved_changed')).toMatchObject({
      shot: '1-010',
      message: expect.stringMatching(/new: Night lamp$/),
    });
    await op('object.delete', { objects: ['Night lamp'] });
    await op('film.approve', { shots: ['1-010'], remove: true });
  });

  it('is listened to, with a sound file to play', async () => {
    const wav = path.join(scratch, 'Bell.wav');
    await writeFile(wav, tone());
    const bell = await tool('media_import', {
      ...(await fileArgs('media_import', wav)),
      credit: 'Test tone',
    });
    expect(bell).toMatchObject({ kind: 'sound', file: { seconds: 1, sample_rate: 48000, channels: 1 } });
    await op('sound.place', {
      sound: bell.result.sound ?? bell.result.id,
      frame: 12,
      bus: 'EFFECTS',
      name: 'Bell',
    });

    const heard = await tool('film_listen', { from: 0, to: 48 });
    expect(heard.images).toHaveLength(1);
    const numbers = heard.text;
    expect(numbers.loudness.integrated).toBeGreaterThan(-60);
    expect(numbers).toMatchObject({ begins: '00:00:00:00', ends: '00:00:02:00' });
    const sound = await fetch(numbers.url);
    expect(sound.status).toBe(200);
    expect(sound.headers.get('content-type')).toMatch(/audio\/mp4/);
    expect(
      Buffer.from(await sound.arrayBuffer())
        .subarray(4, 8)
        .toString(),
    ).toBe('ftyp');
    const strip = await tool('film_listen', { strip: 'Bell', picture: false, file: 'NONE' });
    expect(strip.begins).toBe('00:00:00:12');
  });

  it('is checked with eyes and ears, and findings bring the call that mends them', async () => {
    const found = await tool('film_check', { pictures: true, sound: true });
    expect(found.looked_at).toBe('the pictures of 1 shot');
    expect(found.listened).toBe('to the whole mix');
    expect(found.findings.length).toBeGreaterThan(0);
    const order = found.findings.map((f: { severity: string }) =>
      ['error', 'warning', 'info'].indexOf(f.severity),
    );
    expect(order).toEqual([...order].sort());
    expect(found.movement).toBe('not watched (pass motion: true)');
    // what the render processes see of the people is what the operator sees
    const moves = await tool('film_check', { motion: true, continuity: false });
    expect(moves.movement).toBe('of the people in 1 shot');
    const same = await op('film.check', { motion: true, continuity: false });
    const codes = (list: { code: string }[]) => list.map((f) => f.code).sort();
    expect(codes(moves.findings)).toEqual(codes(same.findings));
    const only = await tool('film_check', { scenes: ['2'], min_severity: 'warning', continuity: false });
    expect(only.findings.every((f: { severity: string }) => f.severity !== 'info')).toBe(true);
  });

  it('is exported, published and kept until it is taken back', async () => {
    // two seconds of it, small
    const started = await tool('film_export', {
      width: 96,
      height: 54,
      quality: 'draft',
      range: { from: 0, to: 47 },
    });
    expect(started).toMatchObject({ frames_total: 48, size: '96x54', duration_s: 2 });
    let job: any;
    do job = await mcp.call('export_status', { export: started.export, wait_s: 20 });
    while (!['done', 'failed', 'cancelled'].includes(job.status));
    expect(job.status, job.error ?? '').toBe('done');
    expect(job.film.check).toBeTruthy();

    const published = await mcp.call('film_publish', { export: started.export, note: 'First cut' });
    expect(published.published).toMatchObject({ name: 'The Lost Mitten', version: 1, note: 'First cut' });
    const film = published.files.find((f: { name: string }) => f.name.endsWith('.mp4'));
    const file = path.join(scratch, 'film.mp4');
    await writeFile(file, Buffer.from(await (await fetch(film.url)).arrayBuffer()));
    const { stderr } = await execFileP(defaultFfmpegPath(), ['-hide_banner', '-i', file, '-f', 'null', '-']);
    expect(stderr).toMatch(/Video: h264.* 96x54/);
    expect(stderr).toMatch(/Audio: aac/);

    const kept = await failing(mcp.call('cancel_export', { export: started.export, delete_files: true }));
    expect(kept).toMatch(/published as 'The Lost Mitten' version 1: take it back first/);
    // over HTTP the same
    const route = `/api/projects/${project}/video-exports/${started.export}`;
    const back = await api(server.url, `${route}/publish`, { method: 'POST', json: { publish: false } });
    expect(back.status).toBe(200);
    expect(back.body.published ?? null).toBeNull();
    await mcp.call('cancel_export', { export: started.export, delete_files: true });
    expect((await api(server.url, route)).status).toBe(404);
  });

  it('answers over HTTP and as a resource as the tools do', async () => {
    const base = `/api/projects/${project}/film`;
    const film = await api(server.url, `${base}?step=music`);
    expect(film.status).toBe(200);
    expect(film.body).toMatchObject({ title: 'The Lost Mitten', next: { id: 'music' } });
    const { contents } = await mcp.client.readResource({ uri: `project://${project}/film` });
    expect((contents[0] as { text: string }).text).toContain(film.body.text);

    const check = await api(server.url, `${base}/check?scenes=1,2&continuity=false&min_severity=warning`);
    expect(check.status).toBe(200);
    expect(check.body.findings.every((f: { severity: string }) => f.severity !== 'info')).toBe(true);

    const sheet = await fetch(`${server.url}${base}/sheet?limit=2&width=80&columns=2`);
    expect(sheet.status).toBe(200);
    expect(sheet.headers.get('content-type')).toBe('image/jpeg');
    expect(sheet.headers.get('x-film-pictures')).toMatch(/^1-2\/\d+$/);
    expect(readImageInfo(new Uint8Array(await sheet.arrayBuffer()))!.width).toBeGreaterThan(160);

    const wrong = await api(server.url, `${base}/sheet?colums=2`);
    expect(wrong.status).toBe(400);
    expect(JSON.stringify(wrong.body)).toMatch(/did you mean 'columns'/);
    expect((await api(server.url, `${base}?scene=9`)).status).toBe(404);
    expect((await api(server.url, '/api/projects/none/film')).status).toBe(404);
  });

  it('takes pictures of other kinds, smaller when they are too large', async () => {
    const data = new Uint8ClampedArray(64 * 32 * 4).fill(180);
    const wall = await tool('media_import', {
      data_base64: base64Encode(encodePNG({ width: 64, height: 32, data })),
      name: 'Wall',
      max_side: 32,
    });
    expect(wall).toMatchObject({
      kind: 'image',
      operator: 'texture.image_import',
      file: { width: 64, height: 32 },
    });
    expect(JSON.stringify(wall.result)).toMatch(/"width":32/);
    expect(await failing(tool('media_import', { text: 'Only words.' }))).toMatch(/pass kind/);
  });
});
