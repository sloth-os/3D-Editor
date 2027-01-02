import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createEditorState, createOperatorRegistry, type SceneDoc } from '@3d-editor/core';
import { NotFoundError, ToolError } from '../../src/mcp/agent';
import { registerFilmResource } from '../../src/mcp/film-tools';
import { registerTools, type ToolContext } from '../../src/mcp/tools';
import { ServerMetrics } from '../../src/observability/metrics';
import { silentLog } from '../../src/observability/log';
import { exportScene } from '../helpers/video-fake-renderer';

/*
 * The film tools through an in-memory MCP client (docs/mcp.md, "Film"), over a service that answers at
 * once: what each hands on, and how its answer reads. The service has its own tests (film-service.test.ts).
 */

const TOOLS = [
  'film_overview',
  'film_frames',
  'film_listen',
  'film_check',
  'film_library',
  'media_import',
  'film_export',
  'film_publish',
];

let client: Client;
let server: McpServer;
let doc: SceneDoc;
/** What the service was asked: method and arguments. */
let asked: [string, ...unknown[]][];
let answers: Record<string, (...a: any[]) => unknown>;

beforeEach(async () => {
  ({ doc } = exportScene({ shots: 2, frames: 24 }));
  asked = [];
  const registry = createOperatorRegistry();
  const service = (names: string[]) =>
    Object.fromEntries(
      names.map((n) => [
        n,
        (...a: unknown[]) => {
          asked.push([n, ...a]);
          return Promise.resolve().then(() => answers[n](...a));
        },
      ]),
    );
  const project = {
    id: 'p1',
    scene: doc,
    runOrThrow(op: string, params: object) {
      const ctx = { doc, state: createEditorState(), origin: doc.origin, source: 'mcp', report() {} };
      const r = registry.run(ctx as never, op, params as never);
      if (!r.ok) throw new ToolError(`${op}: ${r.error}`);
      return r;
    },
  };
  const known = (ref: string) => {
    if (ref !== 'p1' && ref !== 'Demo') throw new NotFoundError(`Project not found: ${ref}`);
  };
  const ctx = {
    historyLimits: { maxSteps: 10, maxBytes: 1 << 20 },
    metrics: new ServerMetrics({ defaultMetrics: false }),
    log: silentLog,
    registry,
    config: {},
    film: service(['overview', 'look', 'listen', 'check', 'received', 'media', 'movie']),
    exports: service(['startFilm', 'publish']),
    rooms: { listProjects: async () => [{ id: 'p1', name: 'Demo' }] },
    agent: {
      id: 'agent-1',
      project: async (ref: string) => (known(ref), project),
      resolveProjectId: async (ref: string) => (known(ref), 'p1'),
    },
  } as unknown as ToolContext;
  answers = {};
  server = new McpServer({ name: 'film-tools', version: '0' });
  registerTools(server, ctx);
  registerFilmResource(server, ctx);
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'film-tools', version: '0' });
  await server.connect(serverSide);
  await client.connect(clientSide);
});
afterEach(async () => {
  await client.close();
  await server.close();
});

type Block = { type: string; text?: string; data?: string; mimeType?: string };
async function call(name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Block[] };
  const text = r.content.filter((c) => c.type === 'text').map((c) => c.text!);
  const last = text.at(-1) ?? '';
  let body: any = null;
  try {
    body = JSON.parse(last);
  } catch {
    // plain text
  }
  return { isError: !!r.isError, content: r.content, text: text.join('\n'), body };
}

describe('the film tools', () => {
  it('are described shortly enough to be read, and say what they change', async () => {
    const { tools } = await client.listTools();
    const mine = tools.filter((t) => TOOLS.includes(t.name));
    expect(mine.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    for (const t of mine) {
      expect(t.description!.length, t.name).toBeLessThanOrEqual(700);
      expect((t.inputSchema as any).additionalProperties, t.name).toBe(false);
    }
    const changes = mine.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name);
    expect(changes.sort()).toEqual(['film_export', 'film_publish', 'media_import']);
    expect(mine.filter((t) => t.annotations?.destructiveHint)).toEqual([]);
  });

  it('name a misspelled argument, and a project there is not', async () => {
    const typo = await call('film_frames', { project: 'p1', scene: '2' });
    expect(typo.isError).toBe(true);
    expect(typo.text).toMatch(/unknown argument 'scene' \(did you mean 'scenes'\?\)/);
    expect((await call('film_check', { project: 'Nope' })).text).toMatch(/Project not found: Nope/);
    expect(asked).toEqual([]);
  });
});

describe('film_overview', () => {
  it('is the table, then the steps and the next one as data', async () => {
    answers.overview = () => ({
      text: 'THE FILM',
      title: 'Snow',
      steps: [],
      next: { id: 'music', calls: [] },
    });
    const r = await call('film_overview', { project: 'Demo', scene: '2' });
    expect(r.content.map((c) => c.type)).toEqual(['text', 'text']);
    expect(r.content[0].text).toBe('THE FILM');
    expect(r.body).toEqual({ title: 'Snow', steps: [], next: { id: 'music', calls: [] } });
    expect(asked[0][2]).toEqual({ scene: '2', detail: false });
  });

  it('is also a resource, with how far the film is', async () => {
    answers.overview = () => ({
      text: 'THE FILM',
      steps: [{ id: 'music', label: 'Music', state: 'open', about: 'no score yet' }],
    });
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain('project://p1/film');
    const { contents } = await client.readResource({ uri: 'project://p1/film' });
    expect((contents[0] as { text: string }).text).toBe(
      'THE FILM\n\nHow far it is:\n  open     Music: no score yet',
    );
  });
});

describe('film_frames', () => {
  const image = { data: Uint8Array.from([1, 2, 3]), mime: 'image/jpeg', width: 4, height: 3 };
  const seen = {
    images: [image],
    sheet: true,
    looks: [{}, {}],
    lines: [' 1  Wide', ' 2  Shot 2'],
    unknown: [],
    of: 2,
    next: null,
    drawn: 2,
    kept: 0,
    seconds: 1.5,
    warnings: [],
  };

  it('gives the pictures and a line for each', async () => {
    answers.look = () => seen;
    const r = await call('film_frames', { project: 'p1', from: '0:01' });
    expect(r.content[0]).toEqual({ type: 'image', data: 'AQID', mimeType: 'image/jpeg' });
    expect(r.text).toBe('Pictures 1 to 2 of 2 on one sheet, left to right, 1.5 s.\n\n 1  Wide\n 2  Shot 2');
    // the time was made a film frame
    expect(asked[0][2]).toMatchObject({ range: { from: 24, to: 47 }, skip: 0, per_shot: 1 });
  });

  it('shows the notes of a review, of all shots or of some, but picks the frames itself', async () => {
    answers.look = () => seen;
    await call('film_frames', { project: 'p1', notes: true, shots: ['1-010'] });
    expect(asked[0][2]).toMatchObject({ notes: true, shots: ['1-010'] });
    await call('film_frames', { project: 'p1', notes: 'DONE' });
    expect(asked[1][2]).toMatchObject({ notes: 'DONE' });
    await call('film_frames', { project: 'p1' });
    expect(asked[2][2]).not.toHaveProperty('notes');
    const both = await call('film_frames', { project: 'p1', notes: true, frames: [3] });
    expect(both.text).toMatch(/notes picks the frames itself/);
  });

  it('says how to go on, what there is not, and what else happened', async () => {
    answers.look = () => ({
      ...seen,
      of: 9,
      next: 5,
      looks: [{}],
      sheet: false,
      unknown: ["shot 'X'"],
      warnings: ['the disk is full'],
    });
    const r = await call('film_frames', { project: 'p1', skip: 4 });
    expect(r.text.split('\n').slice(0, 4)).toEqual([
      'Picture 5 of 9, 1.5 s.',
      'More: the same call with skip: 5.',
      "The film has no shot 'X'.",
      'the disk is full',
    ]);
  });
});

describe('film_listen', () => {
  it('gives the picture, the numbers and a link to the sound', async () => {
    answers.listen = () => ({
      heard: { from: 0, to: 48, samples: 9, loudness: { integrated: -16.2 }, findings: [] },
      image: { data: Uint8Array.from([9]), mime: 'image/png', width: 1, height: 1 },
      file: { render: 'r1', name: 'film.m4a', mime: 'audio/mp4', bytes: 77 },
      seconds: 2,
      warnings: [],
    });
    const r = await call('film_listen', { project: 'p1' });
    expect(r.content.map((c) => c.type)).toEqual(['image', 'text']);
    expect(r.body).toEqual({
      begins: '00:00:00:00',
      ends: '00:00:02:00',
      from: 0,
      to: 48,
      loudness: { integrated: -16.2 },
      findings: [],
      url: '/api/projects/p1/renders/r1/film.m4a',
      bytes: 77,
    });
    expect(asked[0][2]).toMatchObject({ picture: true, file: 'M4A' });
  });
});

describe('film_listen, when its time was too short', () => {
  it('says how far it is and that the same call goes on', async () => {
    answers.listen = () => ({
      heard: null,
      ready: 0.416,
      image: null,
      file: null,
      seconds: 40,
      warnings: [],
    });
    const r = await call('film_listen', { project: 'p1' });
    expect(r.body).toMatchObject({ ready: 0.42, more: expect.stringContaining('The same call') });
  });
});

describe('film_check', () => {
  const finding = (n: number) => ({
    severity: 'warning',
    code: 'face_dark',
    message: `finding ${n}`,
    fix: 'Light it',
    shot: 'id',
    shot_name: `Shot ${n}`,
    frame: n,
    timecode: '00:00:00:01',
    strip: null,
    call: n === 1 ? { operator: 'film.scene', params: { number: '1' } } : null,
  });

  it('tells each finding with the call that mends it, the first ones when there are many', async () => {
    answers.check = () => ({
      errors: 0,
      warnings: 3,
      infos: 0,
      findings: [1, 2, 3].map(finding),
      looked: 2,
      not_looked: ['Shot 3'],
      listened: false,
      left_out: 4,
      seconds: 1,
    });
    const { body } = await call('film_check', { project: 'p1', pictures: true, limit: 2 });
    expect(body).toMatchObject({
      warnings: 3,
      less_bad_left_out: 4,
      looked_at: 'the pictures of 2 shots',
      no_time_for: ['Shot 3'],
      listened: 'no (pass sound: true)',
      more: 1,
    });
    expect(body.findings).toHaveLength(2);
    expect(body.findings[0]).toEqual({
      severity: 'warning',
      code: 'face_dark',
      shot: 'Shot 1',
      frame: 1,
      timecode: '00:00:00:01',
      message: 'finding 1',
      fix: 'Light it',
      call: { operator: 'film.scene', params: { number: '1' } },
    });
    expect(body.findings[1].call).toBeUndefined();
    // the limit is a matter of the answer, not of the check
    expect(asked[0][2]).toEqual({
      pictures: true,
      sound: false,
      continuity: true,
      min_severity: 'info',
      accepted: false,
    });
  });

  it('counts what is accepted as meant, and tells why when it is asked for', async () => {
    answers.check = () => ({
      errors: 0,
      warnings: 0,
      infos: 0,
      accepted: 1,
      findings: [{ ...finding(1), accepted: { why: 'Night', by: 'Ada' } }],
      looked: 0,
      not_looked: [],
      listened: false,
      left_out: 0,
      seconds: 1,
    });
    const { body } = await call('film_check', { project: 'p1', accepted: true });
    expect(body).toMatchObject({
      accepted_as_meant: 1,
      findings: [{ code: 'face_dark', accepted: { why: 'Night', by: 'Ada' } }],
    });
    expect(asked[0][2]).toMatchObject({ accepted: true });
  });
});

describe('film_library', () => {
  it('finds ready-made things and operators by plain words, without a project', async () => {
    const { body } = await call('film_library', { search: 'she waves', limit: 3 });
    expect(body.matches[0]).toMatchObject({ id: 'wave', use: { operator: 'action.apply' } });
    expect(body.matches.length).toBeLessThanOrEqual(3);
    for (const o of body.operators ?? []) expect(o.id).not.toBe('action.apply');
  });

  it('tells the kinds, the entries of one, and when there is nothing', async () => {
    const kinds = (await call('film_library')).body.kinds;
    expect(Object.keys(kinds).length).toBeGreaterThan(10);
    const looks = (await call('film_library', { kind: 'look', limit: 100 })).body;
    expect(looks.matches.every((m: { kind: string }) => m.kind === 'look')).toBe(true);
    const none = (await call('film_library', { search: 'qwxz' })).body;
    expect(none).toMatchObject({ found: 0, matches: [], hint: expect.stringMatching(/Nothing ready-made/) });
  });
});

describe('media_import', () => {
  it('runs the operator the file ends in, with what the caller adds', async () => {
    answers.received = () => ({ bytes: new TextEncoder().encode('INT. HALL - DAY'), file: '' });
    answers.media = () => ({
      kind: 'script',
      operator: 'film.script_set',
      params: { text: 'INT. HALL - DAY\n\nA clock.\n' },
      file: { bytes: 26 },
      notes: [],
    });
    const { body } = await call('media_import', { project: 'p1', text: 'INT. HALL - DAY\n\nA clock.\n' });
    expect(body).toMatchObject({
      kind: 'script',
      file: { bytes: 26 },
      operator: 'film.script_set',
      use: expect.stringMatching(/film_overview/),
    });
    expect(doc.getScript()).toContain('A clock.');
    // the project is no matter of the file, which is fetched before it is told what it is
    expect(asked[0][1]).toEqual({ text: 'INT. HALL - DAY\n\nA clock.\n' });
  });

  it('fails with the code of what went wrong', async () => {
    answers.received = () => {
      throw new ToolError('Could not download it', 'NOT_DOWNLOADABLE');
    };
    const r = await call('media_import', { project: 'p1', url: 'https://files.example/a.png' });
    expect(r.isError).toBe(true);
    expect(r.text.split('\n')[0]).toBe('Could not download it');
    expect(r.body ?? JSON.parse(r.text.split('\n').slice(1).join('\n'))).toEqual({
      code: 'NOT_DOWNLOADABLE',
    });
  });
});

describe('film_export and film_publish', () => {
  it('start an export and answer at once', async () => {
    answers.startFilm = () => ({
      id: 'e1',
      status: 'queued',
      progress: { frames_total: 48, eta_s: 9 },
      film: { duration_s: 2, width: 1280, height: 720 },
      warnings: ['no sound'],
    });
    const { body } = await call('film_export', { project: 'Demo', size: '720p' });
    expect(body).toEqual({
      export: 'e1',
      status: 'queued',
      frames_total: 48,
      estimate_s: 9,
      duration_s: 2,
      size: '1280x720',
      warnings: ['no sound'],
    });
    expect(asked[0]).toMatchObject(['startFilm', 'p1', { size: '720p' }]);
    expect((await call('film_export', { project: 'Demo', size: '4k' })).isError).toBe(true);
  });

  it('keep a finished one, with links to its files', async () => {
    const published = { name: 'Snow', version: 2, note: '', at: '2030-01-01T00:00:00.000Z' };
    answers.publish = () => ({
      id: 'e1',
      published,
      files: [
        { name: 'snow.mp4', kind: 'film', bytes: 5, url: '/api/projects/p1/video-exports/e1/files/snow.mp4' },
      ],
    });
    const { body } = await call('film_publish', { export: 'e1', note: 'Louder' });
    expect(body).toEqual({
      export: 'e1',
      published,
      files: [
        { name: 'snow.mp4', kind: 'film', bytes: 5, url: '/api/projects/p1/video-exports/e1/files/snow.mp4' },
      ],
    });
    expect(asked[0]).toEqual(['publish', 'e1', { publish: true, note: 'Louder' }]);
    answers.publish = () => ({ id: 'e1', files: [] });
    expect((await call('film_publish', { export: 'e1', publish: false })).body.published).toBeNull();
  });
});
