import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEditorState,
  createOperatorRegistry,
  readImageInfo,
  type FilmFinding,
  type SceneDoc,
} from '@3d-editor/core';
import { FilmService, MAX_SINGLE_LOOKS, SHEET_WIDTH } from '../../src/film/service';
import { ServerMetrics } from '../../src/observability/metrics';
import type { RenderRequest } from '../../src/render/pool';
import { INTERRUPTED_PREFIX } from '../../src/render/protocol';
import type { ServiceContext } from '../../src/services';
import { clearFfmpegChecks } from '../../src/video/ffmpeg';
import {
  exportScene,
  fakeContext,
  makeFakeRenderer,
  type FakeRenderer,
} from '../helpers/video-fake-renderer';

/*
 * The film service (docs/mcp.md, "Film") against a renderer that answers at once: which pictures a call
 * asks for, what it does when time runs out or a render process dies, what is remembered of a listening,
 * and how findings of three kinds become one answer. Without ffmpeg, so pictures come as PNG.
 */

type Asked = RenderRequest & Record<string, any>;

let renderer: FakeRenderer;
let film: FilmService;
let asked: Asked[];
let doc: SceneDoc;
let version: number;
const dirs: string[] = [];

/** What the render processes answer (tests change parts of it). */
let answers: Record<string, (req: Asked, thread: number) => unknown>;

const picture = (width: number, height: number) => ({
  width,
  height,
  data: new Uint8ClampedArray(width * height * 4).fill(200),
});

async function open(scene: SceneDoc): Promise<void> {
  doc = scene;
  asked = [];
  version = 1;
  renderer = makeFakeRenderer({ threads: 3 });
  answers = {
    'film-frame': (r) => ({ ...picture(r.options.width, r.options.height), drawn: 1, kept: 0 }),
    'film-sheet': () => picture(8, 6),
    'film-ask': (r) => (r.question.ask === 'listen' ? heard() : []),
  };
  renderer.other = (req, thread) => {
    asked.push(req as Asked);
    return answers[req.type](req as Asked, thread);
  };
  const dir = await mkdtemp(path.join(tmpdir(), 'film-service-'));
  dirs.push(dir);
  const base = fakeContext({
    exportDir: dir,
    ffmpegPath: '/nonexistent/ffmpeg',
    renderer: renderer.renderer,
  });
  // the state of the project the render processes read: a new one after every change
  Object.assign(renderer.renderer, {
    docRef: (project: string) => ({ key: project, version: version, update: null }),
  });
  film = new FilmService({
    ...base,
    config: { ...base.config, filmCacheDir: '', filmCacheMaxBytes: 0 },
    metrics: new ServerMetrics({ defaultMetrics: false }),
    services: { ...base.services, renderStore: { put: () => 'render1' } },
  } as unknown as ServiceContext);
}

const heard = () => ({
  image: picture(16, 9),
  measurement: { loudness: -20 },
  samples: 4800,
  from: 0,
  to: 36,
  findings: [] as FilmFinding[],
});

const frames = () => asked.filter((r) => r.type === 'film-frame').map((r) => r.frame as number);
const target = () => ({ id: 'p1', scene: doc });

beforeEach(async () => {
  clearFfmpegChecks();
  await open(exportScene({ shots: 3, frames: 12 }).doc);
});
afterEach(async () => {
  vi.restoreAllMocks();
  film.close();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe('pictures of the film', () => {
  it('are the middle of every shot on a sheet of drafts', async () => {
    const seen = await film.look(target());
    expect(frames().sort((a, b) => a - b)).toEqual([6, 18, 30]);
    const [first] = asked;
    expect(first.options).toMatchObject({ quality: 'draft', plain: true, boards: 'MISSING' });
    // three beside each other fill the width of a sheet
    expect(first.options.width * 3).toBeLessThanOrEqual(SHEET_WIDTH);
    expect(first.options.width * 3).toBeGreaterThan(SHEET_WIDTH * 0.95);
    const sheet = asked.find((r) => r.type === 'film-sheet')!;
    expect(sheet.labels.map((l: { name: string }) => l.name)).toEqual(['1  Wide', '2  Shot 2', '3  Shot 3']);
    expect(seen).toMatchObject({ sheet: true, of: 3, next: null, drawn: 3, kept: 0, unknown: [] });
    expect(seen.lines).toHaveLength(3);
    expect(seen.images.map((i) => i.mime)).toEqual(['image/png']);
    expect(readImageInfo(seen.images[0].data)).toMatchObject({ width: 8, height: 6 });
  });

  it('are large and finished alone, and at most so many', async () => {
    const one = await film.look(target(), { shots: ['Shot 2'] });
    expect(one).toMatchObject({ sheet: false, of: 1, next: null });
    expect(asked[0]).toMatchObject({ frame: 18, options: { width: 960, quality: 'standard' } });
    expect(asked[0].options.plain).toBeUndefined();

    asked = [];
    const many = await film.look(target(), { per_shot: 4, sheet: false, width: 64, limit: 40 });
    expect(many.images).toHaveLength(MAX_SINGLE_LOOKS);
    expect(many).toMatchObject({ of: 12, next: MAX_SINGLE_LOOKS });
    // the next call goes on there
    const rest = await film.look(target(), { per_shot: 4, sheet: false, width: 64, skip: 8 });
    expect(rest).toMatchObject({ of: 12, next: null });
    expect(rest.lines[0]).toMatch(/^\s*9\b/);
  });

  it('leave titles out, or colours, when told to', async () => {
    await film.look(target(), { frames: [0], strips: false, grey: true, width: 64 });
    expect(asked[0].options).toMatchObject({ strips: false, subtitles: false });
  });

  it('stop in time, and the answer says where to go on', async () => {
    let clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    answers['film-frame'] = (r) => {
      clock += 15_000;
      return { ...picture(r.options.width, r.options.height), drawn: 1, kept: 0 };
    };
    const seen = await film.look(target(), { per_shot: 8, width: 64 });
    // nothing is started after 40 s, what is being drawn is finished
    expect(seen.looks.length).toBeGreaterThanOrEqual(3);
    expect(seen.looks.length).toBeLessThan(10);
    expect(seen.next).toBe(seen.looks.length);
    expect(seen.of).toBe(24);
  });

  it('go on in another render process when one ends for a reason of its own', async () => {
    let died = false;
    renderer.kill = (req) => {
      if (died || req.type !== 'film-frame') return false;
      died = true;
      return new Error(`${INTERRUPTED_PREFIX} another render`);
    };
    const seen = await film.look(target());
    expect(seen.looks).toHaveLength(3);
    expect(renderer.stats).toMatchObject({ deaths: 1 });
  });

  it('that are not there are said so', async () => {
    await expect(film.look(target(), { shots: ['Shot 9'], scenes: ['4'] })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: expect.stringMatching(/^The film has no .*Shot 9/),
    });
    await expect(film.look(target(), { skip: 3 })).rejects.toThrow(
      'There are 3 pictures: skip 3 leaves none.',
    );
    const partly = await film.look(target(), { shots: ['Wide', 'Shot 9'] });
    expect(partly.looks).toHaveLength(1);
    expect(partly.unknown).toEqual([expect.stringContaining('Shot 9')]);
    await open(exportScene({ shots: 0 }).doc);
    await expect(film.look(target())).rejects.toThrow(/no shots yet: film\.shots_from_script/);
    expect(asked).toEqual([]);
  });
});

describe('listening', () => {
  it('hands on what was measured until the film changes', async () => {
    const first = await film.listen(target(), { file: 'NONE' });
    expect(first.file).toBeNull();
    expect(first.heard).toEqual({ samples: 4800, from: 0, to: 36, findings: [] });
    await film.listen(target(), { from: 12, picture: false, file: 'NONE' });
    version = 2;
    await film.listen(target(), { file: 'NONE' });
    const what = asked.map((r) => r.question.what);
    expect(what.map((w) => w.measured)).toEqual([undefined, { loudness: -20 }, undefined]);
    expect(what.map((w) => w.width)).toEqual([SHEET_WIDTH, 0, SHEET_WIDTH]);
    expect(what[1].from).toBe(12);
  });

  it('says what is ready when the time was too short, and hands on what was measured', async () => {
    answers['film-ask'] = () => ({ ready: 0.4, measurement: null });
    const t = Date.now();
    const some = await film.listen(target());
    expect(some).toMatchObject({ heard: null, ready: 0.4, image: null, file: null });
    expect(asked[0].question.what.until).toBeGreaterThan(t + 30_000);
    expect(asked[0].question.what.until).toBeLessThan(t + 55_000);
    answers['film-ask'] = (r) =>
      r.question.ask === 'listen' ? { ready: 1, measurement: { loudness: -20 } } : [];
    expect(await film.check(target(), { sound: true })).toMatchObject({ listened: false, sound_ready: 1 });
    asked = [];
    answers['film-ask'] = heard;
    expect((await film.listen(target(), { file: 'NONE' })).ready).toBe(1);
    expect(asked[0].question.what.measured).toEqual({ loudness: -20 });
  });

  it('needs shots', async () => {
    await open(exportScene({ shots: 0 }).doc);
    await expect(film.listen(target())).rejects.toThrow(/nothing to hear/);
  });
});

describe('the check', () => {
  const finding = (severity: FilmFinding['severity'], code: string, shot: string | null = null) =>
    ({ severity, code, shot, message: code, fix: '', film_frame: null }) as unknown as FilmFinding;

  beforeEach(() => {
    answers['film-ask'] = (r) => {
      if (r.question.ask === 'check') return [finding('info', 'no_title'), finding('error', 'shot_empty')];
      if (r.question.ask === 'look') return [finding('warning', 'face_dark', r.question.what.shot)];
      return { ...heard(), findings: [finding('warning', 'line_buried')] };
    };
  });
  const topics = () => asked.map((r) => r.question.ask as string).sort();

  it('looks and listens only when asked', async () => {
    const plain = await film.check(target());
    expect(topics()).toEqual(['check']);
    expect(plain).toMatchObject({ errors: 1, warnings: 0, infos: 1, looked: 0, listened: false });
    asked = [];
    const all = await film.check(target(), { pictures: true, sound: true });
    expect(topics()).toEqual(['check', 'listen', 'look', 'look', 'look']);
    expect(all).toMatchObject({ errors: 1, warnings: 4, looked: 3, not_looked: [], listened: true });
    expect(all.findings[0].code).toBe('shot_empty');
  });

  it('watches the people of every shot move only when asked, after the pictures', async () => {
    const ask = answers['film-ask'];
    answers['film-ask'] = (r, thread) =>
      r.question.ask === 'watch' ? [finding('warning', 'foot_slides', r.question.what.shot)] : ask(r, thread);
    const all = await film.check(target(), { pictures: true, motion: true });
    expect(asked.map((r) => r.question.ask)).toEqual([
      'check',
      ...Array(3).fill('look'),
      ...Array(3).fill('watch'),
    ]);
    expect(all).toMatchObject({ warnings: 6, looked: 3, watched: 3, not_looked: [] });
    asked = [];
    expect((await film.check(target(), { motion: true, shots: ['Shot 2'] })).watched).toBe(1);
    expect(topics()).toEqual(['check', 'watch']);
  });

  it('leaves out what is less bad, and says how much', async () => {
    const r = await film.check(target(), { pictures: true, min_severity: 'warning' });
    expect(r.findings.map((f) => f.severity)).toEqual(['error', 'warning', 'warning', 'warning']);
    expect(r.left_out).toBe(1);
  });

  it('is about the shots asked for', async () => {
    await film.check(target(), { shots: ['Shot 2'], pictures: true });
    const id = asked.find((r) => r.question.ask === 'look')!.question.what.shot;
    expect(asked.find((r) => r.question.ask === 'check')!.question.what.shots).toEqual([id]);
    expect(topics()).toEqual(['check', 'look']);
    await expect(film.check(target(), { shots: ['Nope'] })).rejects.toThrow(/The film has no .*Nope/);
  });
});

describe('how far the film is', () => {
  it('knows the scenes there are', async () => {
    await expect(film.overview(target(), { scene: '2' })).rejects.toThrow(
      'The film has no scene 2: it has no script yet (film.script_set).',
    );
    const ctx = { doc, state: createEditorState(), origin: doc.origin, source: 'mcp', report() {} };
    const r = createOperatorRegistry().run(ctx as never, 'film.script_set', {
      text: 'INT. HALL - DAY\n\nA clock.\n\nEXT. YARD - DAY\n\nRain.\n',
    } as never);
    expect(r.ok, r.error).toBe(true);
    await expect(film.overview(target(), { scene: '7' })).rejects.toThrow(
      'The film has no scene 7: it has 1, 2.',
    );
    answers['film-ask'] = (q) => q.question;
    expect(await film.overview(target(), { scene: '2', step: 'music' })).toEqual({
      ask: 'overview',
      what: { scene: '2', step: 'music' },
    });
  });
});
