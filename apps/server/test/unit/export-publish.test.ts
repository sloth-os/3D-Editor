import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PUBLISHED, VideoExports, type ExportJob } from '../../src/video';
import { clearFfmpegChecks } from '../../src/video/ffmpeg';
import { cleanupSelection } from '../../src/video/jobs';
import { videoExportParamsSchema } from '../../src/video/params';
import { makeFakeFfmpeg, type FakeFfmpeg } from '../helpers/video-fake-ffmpeg';
import {
  exportScene,
  fakeContext,
  makeFakeRenderer,
  type FakeRenderer,
} from '../helpers/video-fake-renderer';

/*
 * Published exports (docs/film-export.md, "Publishing"): finished ones that are kept under a name and a
 * version, against a fake renderer and a fake ffmpeg.
 */

let fake: FakeFfmpeg;
let exports: VideoExports;
let renderer: FakeRenderer;
let dir: string;

beforeAll(async () => {
  fake = await makeFakeFfmpeg();
});
beforeEach(async () => {
  clearFfmpegChecks();
  dir = await mkdtemp(path.join(tmpdir(), 'export-publish-'));
  open();
});
afterEach(() => exports.close());

/** The service as a server that starts on this folder has it. */
function open(o: { ttlMs?: number; maxBytes?: number; gone?: string } = {}): void {
  const { doc } = exportScene({ shots: 1, frames: 2 });
  const projects = { p1: doc, p2: exportScene({ shots: 1, frames: 2 }).doc };
  renderer = makeFakeRenderer();
  exports = new VideoExports(
    fakeContext({
      exportDir: dir,
      ffmpegPath: fake.path,
      renderer: renderer.renderer,
      projects: Object.fromEntries(Object.entries(projects).filter(([id]) => id !== o.gone)),
      exportTtlMs: o.ttlMs,
      exportMaxBytes: o.maxBytes,
    }),
    { memory: () => ({ available: 2 ** 40, source: 'meminfo' }) },
  );
}

const PARAMS = videoExportParamsSchema.parse({ width: 32, height: 18, quality: 'draft', label: 'First cut' });

async function finished(project = 'p1'): Promise<ExportJob> {
  let job = await exports.start(project, PARAMS);
  for (let i = 0; i < 40 && !['done', 'failed', 'cancelled'].includes(job.status); i++)
    job = await exports.status(job.id, { waitS: 5 });
  expect(job.status, job.error ?? '').toBe('done');
  return job;
}

// every export spawns fake ffmpeg processes (Node scripts): slow on a busy machine
describe('publishing an export', { timeout: 60_000 }, () => {
  it('gives it a name, and each next one of that name the next version', async () => {
    const [a, b, c] = [await finished(), await finished(), await finished()];
    expect((await exports.publish(a.id)).published).toMatchObject({
      name: 'First cut',
      version: 1,
      note: '',
    });
    expect((await exports.publish(b.id, { note: 'New ending' })).published).toMatchObject({
      name: 'First cut',
      version: 2,
      note: 'New ending',
    });
    expect((await exports.publish(c.id, { name: 'Trailer' })).published).toMatchObject({
      name: 'Trailer',
      version: 1,
    });
    // again: the same version, what is not said stays
    const at = (await exports.status(b.id)).published!.at;
    expect((await exports.publish(b.id, { note: 'With music' })).published).toEqual({
      name: 'First cut',
      version: 2,
      note: 'With music',
      at,
    });
    await expect(exports.publish(c.id, { name: 'First cut', version: 2 })).rejects.toMatchObject({
      message: "'First cut' version 2 is another export: version 3 is free.",
      code: 'POLL_FAILED',
    });
    // it is on the disk, and there after the next start
    expect(JSON.parse(await readFile(path.join(dir, 'p1', c.id, 'job.json'), 'utf8')).published.name).toBe(
      'Trailer',
    );
    await exports.close();
    open();
    expect((await exports.status(b.id)).published?.version).toBe(2);
  });

  it('is for finished ones', async () => {
    renderer.delayMs = 200;
    const job = await exports.start('p1', PARAMS);
    await expect(exports.publish(job.id)).rejects.toThrow(
      /Only a finished export can be published: this one/,
    );
    await expect(exports.publish('nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // through the route of a project only its own
    await expect(exports.publish(job.id, { project: 'p2' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps it from being deleted, by hand or for its age, until it is taken back', async () => {
    const [a, b] = [await finished(), await finished()];
    await exports.publish(a.id);
    await expect(exports.cancel(a.id, { deleteFiles: true })).rejects.toThrow(
      /published as 'First cut' version 1: take it back first \(film_publish with publish: false\)/,
    );
    await exports.close();
    // a server that deletes everything older than a moment
    open({ ttlMs: 1 });
    await new Promise((r) => setTimeout(r, 20));
    expect((await exports.list('p1')).map((j) => j.id)).toEqual([a.id]);
    await expect(exports.status(b.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const back = await exports.publish(a.id, { publish: false });
    expect(back.published).toBeUndefined();
    // its time begins when it is taken back
    expect(Date.parse(back.finished_at!)).toBeGreaterThan(Date.parse(a.finished_at!));
    expect((await exports.publish(a.id, { publish: false })).published).toBeUndefined();
    await exports.cancel(a.id, { deleteFiles: true });
    await expect(exports.status(a.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('ends with the project', async () => {
    const [a, b] = [await finished('p1'), await finished('p2')];
    await exports.publish(a.id);
    await exports.publish(b.id);
    await exports.close();
    // the next clean-up, after p1 was deleted
    open({ gone: 'p1' });
    await vi.waitFor(async () => expect((await exports.status(a.id)).published).toBeUndefined());
    expect((await exports.status(b.id)).published?.version).toBe(1);
  });

  it('has room for so many in a project', async () => {
    const job = await finished();
    const jobs = (exports as unknown as { jobs: Map<string, ExportJob> }).jobs;
    for (let i = 0; i < MAX_PUBLISHED; i++) {
      const id = `copy${i}`;
      const at = new Date(Date.UTC(2030, 0, 1, 0, i)).toISOString();
      jobs.set(id, { ...job, id, published: { name: 'Old', version: i + 1, note: '', at } });
    }
    await expect(exports.publish(job.id)).rejects.toThrow(
      `This project has ${MAX_PUBLISHED} published films, the most it may have: take one back first (the oldest: 'Old' version 1, export copy0).`,
    );
    for (let i = 0; i < MAX_PUBLISHED; i++) jobs.delete(`copy${i}`);
    expect((await exports.publish(job.id)).published?.version).toBe(1);
  });
});

describe('the clean-up', () => {
  it('leaves published exports alone and does not count their size', () => {
    const now = Date.UTC(2030, 0, 10);
    const old = new Date(Date.UTC(2030, 0, 1)).toISOString();
    const job = (id: string, bytes: number, kept = false) => ({
      id,
      status: 'done' as const,
      finished_at: old,
      bytes,
      kept,
    });
    const jobs = [job('film', 900, true), job('try', 100)];
    const o = { now, maxBytes: 200, totalBytes: 1000 };
    expect(cleanupSelection(jobs, { ...o, ttlMs: 1 })).toEqual(['try']);
    // 100 of 200 bytes are used: the published film is no reason to delete the other
    expect(cleanupSelection(jobs, { ...o, ttlMs: 1e12 })).toEqual([]);
    expect(cleanupSelection(jobs, { ...o, ttlMs: 1e12, maxBytes: 50 })).toEqual(['try']);
  });
});
