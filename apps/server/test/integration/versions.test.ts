import path from 'node:path';
import { readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MSG_CONTROL, applyPatch, encodeJsonFrame, getShots, readPatch } from '@3d-editor/core';
import { api, eventually, startServer, type TestServer } from '../helpers/app';
import { SyncTestClient } from '../helpers/sync-client';
import { mkcolPath, startWebDAV, type TestWebDAV } from '../helpers/webdav';

/*
 * Versions of a project (docs/storage-and-sync.md "Versions") over MCP, HTTP and the sync connection of browsers, on
 * a server with a render process: an agent's accident is seen in a comparison, a shot and a person are taken back, and
 * all of it is restored while two browsers are connected.
 */

process.env.RENDER_WORKERS = '1';

interface Mcp {
  client: Client;
  call(name: string, args?: Record<string, unknown>): Promise<any>;
  close(): Promise<void>;
}
const CLIENT = pathToFileURL(path.resolve(import.meta.dirname, '../../../../scripts/mcp.mjs')).href;
const { connect } = (await import(CLIENT)) as {
  connect(url: string, token: string | undefined, o: { agentId: string }): Promise<Mcp>;
};

const SCRIPT = `INT. KITCHEN - DAY

ANA and BEN stand at the table.

ANA
Did you hear that?

EXT. YARD - NIGHT

Ana walks to the gate.
`;

const refused = (p: Promise<unknown>): Promise<string> =>
  p.then(
    (r) => {
      throw new Error(`it did not fail: ${JSON.stringify(r)}`);
    },
    (err: Error) => err.message,
  );

let dav: TestWebDAV;
beforeAll(async () => {
  dav = await startWebDAV();
  await mkcolPath(dav, '/files/alice');
});
afterAll(async () => {
  await dav?.stop();
});

describe.each([
  ['a folder', () => ({ SYNC_PERSISTENCE: 'disk' })],
  [
    'WebDAV',
    () => ({
      WEBDAV_URL: `${dav.origin}/files/alice`,
      WEBDAV_USERNAME: dav.username,
      WEBDAV_PASSWORD: dav.password,
      WEBDAV_BASE_PATH: '/3d-editor',
    }),
  ],
  ['memory', () => ({})],
])('versions in %s', (kind, env) => {
  let server: TestServer;
  let mcp: Mcp;
  let id = '';
  let people: SyncTestClient[] = [];

  const op = async (operator: string, params: object = {}): Promise<any> =>
    (await mcp.call('run_operator', { project: id, operator, params })).result;
  const history = (args: object): Promise<any> => mcp.call('project_history', { project: id, ...args });
  const list = async (): Promise<any[]> => (await history({ do: 'list' })).states;
  const room = () => server.handle.rooms.get(id)!;
  const shots = () => getShots(room().scene).map((s) => s.name);
  const actor = (name: string) =>
    room()
      .scene.listObjects()
      .some((o) => o.name === name && o.type === 'ARMATURE');

  beforeAll(async () => {
    server = await startServer(env());
    mcp = await connect(`${server.url}/mcp`, undefined, { agentId: 'Otto' });
    id = (await mcp.call('create_project', { name: `Film ${kind}`, empty: true })).id;
    await op('film.script_set', { text: SCRIPT });
    await op('film.script_breakdown', { apply: true });
    for (const [name, x] of [
      ['ANA', 0],
      ['BEN', 1.4],
    ] as const) {
      const a = await op('desk.actor_add', { kind: 'woman', name, location: [x, 0, 0] });
      await op('film.role', { name, actor: a.actor });
    }
    for (const [name, from, to, scene] of [
      ['1-010', 1, 48, '1'],
      ['1-020', 49, 96, '1'],
      ['2-010', 97, 168, '2'],
    ] as const) {
      await op('desk.shot_add', {
        name,
        from_view: { position: [0.7, -4, 1.5], target: [0.7, 0, 1.3], lens_mm: 35 },
        frame_start: from,
        frame_end: to,
        solve: false,
      });
      await op('film.shot', { shot: name, scene });
    }
    people = ['Ana P.', 'Ben Q.'].map(
      (name) => new SyncTestClient({ baseUrl: server.url, projectId: id, name }),
    );
    for (const p of people) await p.connect();
  }, 120_000);

  afterAll(async () => {
    for (const p of people) await p.destroy();
    await mcp?.close();
    await server?.close();
    await server?.cleanup();
  });

  it('keeps one under a name, and the same again not twice', async () => {
    const { kept } = await history({ do: 'save', name: 'Before the accident' });
    expect(kept).toMatchObject({ name: 'Before the accident', why: 'named', shots: 3, seconds: 7 });
    expect(kept.who[0]).toMatch(/agent|Otto/);
    const again = await history({ do: 'save', name: 'Good one' });
    expect(again.kept).toMatchObject({ name: 'Good one' });
    const third = await history({ do: 'save', name: 'Good one' });
    expect(third.kept.state).toBe(again.kept.state);
    expect((await list()).filter((s) => s.name)).toHaveLength(2);
    expect(await refused(history({ do: 'save' }))).toMatch(/needs a `name`/);
    if (kind === 'a folder') {
      const files = await readdir(path.join(server.dataDir, 'projects', id, 'history'));
      expect(files).toContain('index.json');
      expect(files.length).toBeGreaterThan(1);
    }
  });

  it('keeps what was there before an operator that deletes much, and shows what is otherwise', async () => {
    await op('film.shots_from_script', { scene: '1', replace: true });
    await op('object.delete', { objects: ['BEN'] });
    const why = (await list()).map((s) => s.why);
    // (right before the first one the project was as the named one is)
    expect(why.slice(0, 2)).toEqual(['before object.delete', 'named']);
    const c = await history({ do: 'compare', state: 'Good one' });
    expect(c.to).toBe('now');
    expect(c.things_gone).toEqual(['BEN']);
    expect(c.otherwise).toContain('1-010');
    expect(c.differences.join('\n')).toMatch(/No longer in the project: BEN/);
  });

  it('brings a person and a shot back, one step that undo takes away', async () => {
    const r = await history({ do: 'take', state: 'Good one', things: ['BEN'] });
    expect(r).toMatchObject({ taken_back: ['BEN'], changed: true });
    expect(actor('BEN')).toBe(true);
    await mcp.call('undo', { project: id });
    expect(actor('BEN')).toBe(false);
    await mcp.call('redo', { project: id });
    expect(actor('BEN')).toBe(true);
    const s = await history({ do: 'take', state: 'Good one', shots: ['1-020'] });
    expect(s.taken_back).toEqual(['shot 1-020']);
    expect(shots()).toContain('1-020');
    await eventually(() => getShots(people[1]!.scene).some((x) => x.name === '1-020'));
    expect(await refused(history({ do: 'take', state: 'Good one', shots: ['9-990'] }))).toMatch(
      /has no shot '9-990'.*1-010/,
    );
    expect(await refused(history({ do: 'take', state: 'nothing like it', shots: ['1-020'] }))).toMatch(
      /no version 'nothing like it'.*'Good one'/,
    );
  });

  it('gives a browser the change to write itself', async () => {
    const res = await fetch(`${server.url}/api/projects/${id}/history/Good%20one/restore`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ patch: true, who: 'Ana P.' }),
    });
    expect(res.status).toBe(200);
    const { patch, told } = readPatch(new Uint8Array(await res.arrayBuffer()), id);
    expect(told).toMatchObject({ approved: [] });
    applyPatch(people[0]!.scene, patch, people[0]!.scene.origin);
    // in the other browser and on the server, one change
    await eventually(() => getShots(people[1]!.scene).length === 3);
    const c = await api(server.url, `/api/projects/${id}/history/Good%20one/compare`);
    expect(c.body).toMatchObject({ same: 3, changed: [], gone: [], added: [] });
    expect((await list())[0]).toMatchObject({ why: 'before restore' });
  });

  it('restores all of it over HTTP, for everybody who is connected', async () => {
    await op('film.shot_time', { shot: '2-010', by: 1 });
    await op('film.script_set', { text: 'INT. NOWHERE - DAY\n' });
    const r = await api(server.url, `/api/projects/${id}/history/Good%20one/restore`, {
      method: 'POST',
      json: { who: 'Ben Q.' },
    });
    expect(r.status).toBe(200);
    expect(r.body.changed.written).toBeGreaterThan(0);
    for (const p of people) await eventually(() => p.scene.getScript().includes('KITCHEN'));
    expect(shots()).toEqual(['1-010', '1-020', '2-010']);
    const back = await history({ do: 'restore', state: r.body.before });
    expect(back.changed).toBe(true);
    expect(room().scene.getScript()).toMatch(/NOWHERE/);
    await history({ do: 'restore', state: 'Good one' });
  });

  it('keeps one at an approval, and refuses to take something into an approved shot', async () => {
    await op('film.approve', { shots: ['1-010'], by: 'Ana' });
    await eventually(async () => (await list()).some((s) => s.why === 'approved 1-010'));
    expect(await refused(history({ do: 'take', state: 'Good one', shots: ['1-010'] }))).toMatch(/approved/);
  });

  it('keeps one when a browser says that it is about to replace much', async () => {
    const [ana] = people;
    ana!.scene.setScript('INT. ATTIC - DAY\n');
    ana!.send(encodeJsonFrame(MSG_CONTROL, { kind: 'keep', why: 'before film.reorder' }));
    ana!.send(encodeJsonFrame(MSG_CONTROL, { kind: 'keep', why: 'published nothing' }));
    await eventually(async () => (await list()).some((s) => s.why === 'before film.reorder'));
    const all = await list();
    expect(all.find((s) => s.why === 'before film.reorder')!.who).toContain('Ana P.');
    expect(all.some((s) => s.why === 'published nothing')).toBe(false);
  });

  it('opens one as a project of its own', async () => {
    const o = await history({ do: 'open', state: 'Good one' });
    expect(o.name).toBe(`Film ${kind}, Good one`);
    expect(o.project).not.toBe(id);
    const info = await mcp.call('get_project', { project: o.project });
    expect(info.id ?? info.project?.id).toBe(o.project);
    await mcp.call('delete_project', { project: o.project, confirm: true });
  });

  it('names, finds and removes them over HTTP', async () => {
    const base = `/api/projects/${id}/history`;
    const { body } = await api(server.url, `${base}?limit=1`);
    expect(body.total).toBeGreaterThan(3);
    const s = body.states[0];
    expect(
      (await api(server.url, `${base}/${s.id}`, { method: 'PATCH', json: { name: 'Later' } })).body,
    ).toMatchObject({
      id: s.id,
      name: 'Later',
      passing: false,
    });
    expect((await api(server.url, `${base}?query=later`)).body.total).toBe(1);
    expect((await api(server.url, `${base}/Later`, { method: 'DELETE' })).status).toBe(200);
    expect((await api(server.url, `${base}?query=later`)).body.total).toBe(0);
    expect((await api(server.url, `${base}/Later/compare`)).status).toBe(404);
    expect((await api(server.url, `${base}`, { method: 'POST', json: {} })).status).toBe(400);
  });
});

describe('a server that keeps no versions', () => {
  it('says so, and works as ever', async () => {
    const server = await startServer({ HISTORY: 'off', SYNC_PERSISTENCE: 'disk' });
    try {
      const { body } = await api(server.url, '/api/projects', { method: 'POST', json: { name: 'Plain' } });
      const r = await api(server.url, `/api/projects/${body.id}/history`);
      expect(r).toMatchObject({ status: 503, body: { code: 'UNAVAILABLE' } });
      expect(r.body.error).toMatch(/HISTORY=off/);
      expect(await readdir(path.join(server.dataDir, 'projects', body.id))).not.toContain('history');
    } finally {
      await server.close();
      await server.cleanup();
    }
  });
});
