import { warningsHeader } from '../../src/api/library';
import path from 'node:path';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listThings, openDocument, readProjectCard } from '@3d-editor/core';
import { startServer, type TestServer } from '../helpers/app';

/*
 * The library and project files (docs/library.md) over HTTP and MCP, on a server with render processes that stores
 * to disk: a character and a prop of one film are kept, brought into another one, changed and brought up to date.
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

let server: TestServer;
let mcp: Mcp;
let dataDir = '';
let first = '';
let second = '';

const op = async (project: string, operator: string, params: object = {}): Promise<any> =>
  (await mcp.call('run_operator', { project, operator, params })).result;
const refused = (p: Promise<unknown>): Promise<string> =>
  p.then(
    (r) => {
      throw new Error(`it did not fail: ${JSON.stringify(r)}`);
    },
    (err: Error) => err.message,
  );
const raw = (name: string, args: Record<string, unknown>) =>
  mcp.client.callTool({ name, arguments: args }) as Promise<{
    isError?: boolean;
    content: { type: string; text?: string; data?: string }[];
  }>;
const http = (url: string, init: RequestInit = {}) => fetch(`${server.url}${url}`, init);
const json = async (url: string, init?: RequestInit): Promise<any> => (await http(url, init)).json();
const body = (method: string, value: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(value),
});

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'library-'));
  server = await startServer({ SYNC_PERSISTENCE: 'disk', DATA_DIR: dataDir });
  mcp = await connect(`${server.url}/mcp`, undefined, { agentId: 'librarian' });
  first = (await mcp.call('create_project', { name: 'The Red Boat', empty: true })).id;
  second = (await mcp.call('create_project', { name: 'The Blue Hill', empty: true })).id;
  await op(first, 'character.create', { preset: 'mila', name: 'Mila', location: [3, 2, 0] });
  await op(first, 'mesh.primitive_cube_add', { size: 0.4 });
  await op(first, 'object.rename', { name: 'Lantern' });
}, 120_000);

afterAll(async () => {
  await mcp?.close();
  await server?.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe('the library', () => {
  it('lists what a project offers, and says what to do when the library is empty', async () => {
    const empty = await mcp.call('library_list', {});
    expect(empty).toMatchObject({ items: [], in_library: 0 });
    expect(empty.next).toMatch(/library_save/);
    // the model store does not speak of a library with nothing in it
    const ids = async () => (await json('/api/store/providers')).providers.map((p: any) => p.id);
    expect(await ids()).not.toContain('library');
    const mine = await mcp.call('library_list', { project: 'The Red Boat' });
    expect(mine.things.map((t: any) => `${t.kind}:${t.name}`)).toEqual(
      expect.arrayContaining(['CHARACTER:Mila', 'OBJECT:Lantern']),
    );
    const rest = await json(`/api/projects/${first}/things?kinds=CHARACTER`);
    expect(rest.things.map((t: any) => t.name)).toEqual(['Mila']);
    expect((await http(`/api/projects/${first}/things?kind=CHARACTER`)).status).toBe(400);
    expect((await http('/api/projects/none/things')).status).toBe(404);
  });

  it('keeps a character, brings it into another project and up to date', async () => {
    const saved = await raw('library_save', { project: first, thing: 'Mila', tags: ['girl', 'Painter'] });
    expect(saved.content.map((c) => c.type)).toEqual(['image', 'text']);
    expect(Buffer.from(saved.content[0].data!, 'base64').subarray(1, 4).toString()).toBe('PNG');
    const { saved: item } = JSON.parse(saved.content[1].text!);
    expect(item).toMatchObject({ kind: 'CHARACTER', name: 'Mila', tags: ['girl', 'painter'], revision: 1 });
    // whole on the disk, beside the projects
    expect((await readdir(path.join(dataDir, 'library', item.item))).sort()).toEqual([
      'item.3dproject',
      'item.json',
      'picture.png',
    ]);
    expect(await refused(mcp.call('library_save', { project: first, thing: 'Mila' }))).toMatch(/already/);

    const added = await mcp.call('library_add', { project: second, item: 'Mila', at: [1, 0, 0] });
    expect(added.added).toMatchObject([{ kind: 'CHARACTER', name: 'Mila', was: 'Mila' }]);
    const id = added.added[0].id;
    expect(added.added[0].objects).toBeGreaterThan(3);
    const there = server.handle.rooms.get(second)!.scene;
    expect(there.getObject(id)!.location[0]).toBeCloseTo(1);
    // one undo step takes her away again, and gives her back
    await mcp.call('undo', { project: second });
    expect(there.listObjects()).toHaveLength(0);
    await mcp.call('redo', { project: second });
    expect(there.getObject(id)).toBeTruthy();

    // she grows in the first film; the second one gets that, and she stays where she is
    await op(first, 'character.update', { character: 'Mila', height: 1.5 });
    const before = there.getObject(id)!.location;
    expect(
      JSON.parse(
        (await raw('library_save', { project: first, thing: 'Mila', replace: true })).content[1].text!,
      ).saved,
    ).toMatchObject({ item: item.item, revision: 2 });
    const newer = await mcp.call('library_add', { project: second, update: 'Mila' });
    expect(newer.updated).toEqual({ id, name: 'Mila' });
    expect(newer.changed.length).toBeGreaterThan(0);
    expect(there.getObject(id)!.location).toEqual(before);
    expect(listThings(there).find((t) => t.id === id)!.about).toMatch(/1\.5 m/);
    expect(
      await refused(mcp.call('library_add', { project: second, update: 'Mila', at: [0, 0, 0] })),
    ).toMatch(/leave out at/);
  }, 120_000);

  it('brings things from another project directly', async () => {
    const r = await mcp.call('library_add', {
      project: second,
      from: first,
      things: ['Lantern'],
      at: [2, 2, 0],
    });
    expect(r.added).toMatchObject([{ kind: 'OBJECT', name: 'Lantern' }]);
    expect(await refused(mcp.call('library_add', { project: second, from: first }))).toMatch(
      /The project has CHARACTER:Mila, OBJECT:Lantern/,
    );
    expect(
      await refused(mcp.call('library_add', { project: second, from: first, things: ['Lanturn'] })),
    ).toMatch(/did you mean Lantern/);
    expect(await refused(mcp.call('library_add', { project: second }))).toMatch(/Say what to bring/);
  });

  it('gives items over HTTP, and lets two save at once without half an item', async () => {
    const save = (name: string) =>
      http('/api/library', body('POST', { project: first, thing: 'OBJECT:Lantern', name, tags: ['light'] }));
    const answers = await Promise.all([save('Lamp'), save('lamp')]);
    expect(answers.map((a) => a.status).sort()).toEqual([201, 409]);
    const list = await json('/api/library?query=light');
    expect(list).toMatchObject({ total: 2, items: [{ kind: 'OBJECT', from: 'The Red Boat' }] });
    const { id } = list.items[0];

    const file = await http(`/api/library/${id}/file`);
    expect(file.headers.get('content-disposition')).toMatch(/lamp\.3dproject/i);
    const { doc } = openDocument(new Uint8Array(await file.arrayBuffer()));
    expect(listThings(doc).map((t) => t.name)).toContain('Lantern');
    const picture = await http(`/api/library/${id}/picture`);
    expect(picture.headers.get('content-type')).toBe('image/png');
    const etag = picture.headers.get('etag')!;
    expect((await http(`/api/library/${id}/picture`, { headers: { 'if-none-match': etag } })).status).toBe(
      304,
    );

    const renamed = await json(`/api/library/${id}`, body('PATCH', { name: 'Old Lamp', tags: ['brass'] }));
    expect(renamed).toMatchObject({ id, name: 'Old Lamp', tags: ['brass'] });
    expect((await http(`/api/library/${id}`, body('PATCH', { title: 'x' }))).status).toBe(400);
    expect(await refused(mcp.call('library_remove', { item: 'Old Lamp' }))).toMatch(/confirm/);
    expect(await mcp.call('library_remove', { item: 'Old Lamp', confirm: true })).toMatchObject({
      removed: { item: id },
    });
    expect((await http(`/api/library/${id}`)).status).toBe(404);
  });

  it('is searched with the model store, and store_add brings its items in', async () => {
    const providers = ['builtin', 'library'];
    const r = await mcp.call('store_search', { query: 'mila painter', providers });
    expect(r.results[0]).toMatchObject({ provider: 'library', name: 'Mila', category: 'people' });
    expect((await http(new URL(r.results[0].thumbnail_url).pathname)).headers.get('content-type')).toBe(
      'image/png',
    );
    expect((await json(`/api/store/models/${r.results[0].id}`)).description).toMatch(/The Red Boat/);
    expect((await http(`/api/store/models/${r.results[0].id}/files/`)).status).toBe(400);
    const added = await mcp.call('store_add', {
      project: second,
      model: r.results[0].id,
      location: [-2, 0, 0],
      name: 'Nora',
      height_m: 3,
    });
    expect(added.result.things).toMatchObject([{ kind: 'CHARACTER', name: 'Nora', was: 'Mila' }]);
    expect(added.warnings.join()).toMatch(/keeps its size/);
    const rest = await json(`/api/projects/${second}/store`, body('POST', { model: r.results[0].id }));
    expect(rest.result.things[0].name).toBe('Mila.001');
  });

  it('saves a project as a file and opens it again', async () => {
    const file = await http(`/api/projects/${first}/file`);
    expect(file.headers.get('content-disposition')).toMatch(/The_Red_Boat\.3dproject/);
    const bytes = new Uint8Array(await file.arrayBuffer());
    expect(readProjectCard(bytes).card).toMatchObject({ name: 'The Red Boat' });
    const post = (query = '', data: Uint8Array = bytes) =>
      http(`/api/projects/file${query}`, { method: 'POST', body: data as BodyInit });
    const opened = await post();
    expect(opened.status).toBe(201);
    const made = (await opened.json()) as { id: string; name: string };
    expect(made.name).toBe('The Red Boat.001');
    const scene = server.handle.rooms.get(made.id)!.scene;
    expect(scene.listObjects().length).toBe(server.handle.rooms.get(first)!.scene.listObjects().length);
    expect((await post('?name=The%20Blue%20Hill')).status).toBe(409);
    const broken = bytes.slice();
    broken.fill(0, 60, 400);
    expect((await post('', broken)).status).toBe(400);
    expect((await post('', new TextEncoder().encode('{"a": 1}'))).status).toBe(400);
    expect((await http('/api/projects/file', { method: 'POST' })).status).toBe(400);
    // some of its things only
    const some = await http(`/api/projects/${first}/file?things=Lantern`);
    expect(readProjectCard(new Uint8Array(await some.arrayBuffer())).card.things).toMatchObject([
      { name: 'Lantern' },
    ]);
    const bare = await http(`/api/projects/${first}/file?things=Lantern&picture=0`);
    expect(readProjectCard(new Uint8Array(await bare.arrayBuffer())).picture).toBeNull();
  });

  it('says in a header what was left behind, whole sentences only', () => {
    const many = Array.from({ length: 100 }, (_, i) => `Die Bewegung von „Jürgen ${i}“`);
    const said = warningsHeader(many);
    expect(said.length).toBeLessThanOrEqual(4000);
    const back = JSON.parse(decodeURIComponent(said)) as string[];
    expect(back.length).toBeGreaterThan(10);
    expect(back).toEqual(many.slice(0, back.length));
  });
});
