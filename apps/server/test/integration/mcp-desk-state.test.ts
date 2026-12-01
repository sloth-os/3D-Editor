import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  DESK_STATE_FORMAT,
  MAX_STATE_BYTES,
  SceneDoc,
  packDeskState,
  readLineage,
  readStateHeader,
  stageBrief,
  unpackDeskState,
} from '@3d-editor/core';
import { MCP_BODY_LIMIT } from '../../src/mcp/hub';
import { MAX_STATE_BASE64 } from '../../src/mcp/state-tools';
import { startServer, type TestServer } from '../helpers/app';

/*
 * A host's server staging and rendering over MCP (docs/embedding.md "Server calls"): desk_stage_brief
 * with the host's blocking (marks per shot and walks, reported by desk_shot_results; refused on an
 * update and when it does not match the brief, before any project is made), a new lineage per staging,
 * and the desk state tools: desk_state_export of a staged project, desk_state_import of that state into
 * a project of a new name (the same shot results, the same lineage), replacing a project of the same
 * scene and refusing one of another scene or not staged from a brief, a lineage written for a project
 * that had none, and states that do not read.
 */

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../../packages/core/test/fixtures/desk-embed/${name}`, import.meta.url),
      'utf8',
    ),
  );
const openScene = () => structuredClone(fixture('open.json').scene);

const MIRA = 'chr_0123456789mira';
const PIP = 'chr_0123456789pipd';
const SHOT_A = 'sht_0123456789aaaa';
const SHOT_B = 'sht_0123456789bbbb';

/** Mira runs from the left to the right in shot A while Pip waits, then sits on the ground in shot B. */
const BLOCKING = {
  actors: { [MIRA]: { x: -2, z: 0.5, facingDeg: 90 } },
  shots: {
    [SHOT_A]: {
      [MIRA]: { x: -2, z: 0.5, facingDeg: 90, pose: 'run', toX: 2.5, toZ: 1 },
      [PIP]: { x: 1.5, z: -1, facingDeg: 270, pose: 'stand' },
    },
    [SHOT_B]: { [MIRA]: { x: 2.5, z: 1, facingDeg: 0, pose: 'sit_ground' } },
  },
};

/** A brief of the example's scene under another id and name (another scene). */
function sceneOf(id: string, name: string) {
  const b = openScene();
  b.id = id;
  b.name = name;
  return b;
}

let server: TestServer;
let client: Client;

type ToolResult = { content: { type: string; text?: string }[]; isError?: boolean };

async function call(name: string, args: Record<string, unknown>) {
  const raw = (await client.callTool({ name, arguments: args }, undefined, {
    timeout: 120_000,
  })) as ToolResult;
  const text = raw.content.map((x) => x.text ?? '').join('\n');
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* an error text */
  }
  return { isError: !!raw.isError, text, json };
}

async function ok(name: string, args: Record<string, unknown>): Promise<any> {
  const r = await call(name, args);
  if (r.isError) throw new Error(`${name} failed: ${r.text}`);
  return r.json;
}

const projectNames = async () =>
  ((await ok('list_projects', {})).projects as { name: string }[]).map((p) => p.name);
const bytesOf = (state: { data: string }) => new Uint8Array(Buffer.from(state.data, 'base64'));

beforeAll(async () => {
  server = await startServer({ SYNC_PERSISTENCE: 'memory' });
  client = new Client({ name: 'host-server', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`)));
});

afterAll(async () => {
  await client?.close();
  await server?.close();
  await server?.cleanup();
});

describe('desk_stage_brief with a host blocking', () => {
  let staged: any;

  it("stages the host's marks and walks, solves every camera and names the staging by a new lineage", async () => {
    await ok('create_project', { name: 'rideo-prj1-clip1', empty: true });
    staged = await ok('desk_stage_brief', {
      project: 'rideo-prj1-clip1',
      brief: openScene(),
      blocking: BLOCKING,
    });
    expect(staged).toMatchObject({
      project: { name: 'rideo-prj1-clip1' },
      action: 'staged',
      scene_id: 'clp_0123456789abcdef',
      blocking: { actors: 1, shots: 2, marks: 3, walks: 1 },
      solved: [SHOT_A, SHOT_B],
    });
    expect(staged.lineage).toMatch(/^[0-9a-f]{32}$/);
    expect(readLineage(server.handle.rooms.get(staged.project.id)!.scene)).toBe(staged.lineage);
    // where everyone stands and who walks where, through each shot's camera
    const results = (await ok('desk_shot_results', { project: staged.project.id })).shots;
    expect(results.map((s: any) => s.shotId)).toEqual([SHOT_A, SHOT_B]);
    // (the results say "walks" for any gait, as the camera sees it)
    expect(results[0].moves).toMatch(/^Mira walks /);
    expect(results[1].moves).toBeNull();
    expect(results[0].line).toMatch(/Mira/);
    expect(results[0].line).toMatch(/Pip/);
  });

  it('gives every staging its own lineage, keeps it through an update, and refuses a blocking there', async () => {
    const other = await ok('desk_stage_brief', { brief: sceneOf('clp_lineage00000001', 'Lineage one') });
    expect(other.lineage).toMatch(/^[0-9a-f]{32}$/);
    expect(other.lineage).not.toBe(staged.lineage);
    expect(other.blocking).toBeNull();
    // an update of the same scene keeps the lineage (the same Yjs history), and takes no blocking
    const next = openScene();
    next.shots[1].durationSec = 3.5;
    const updated = await ok('desk_stage_brief', { project: staged.project.id, brief: next });
    expect(updated).toMatchObject({ action: 'updated', lineage: staged.lineage, blocking: null });
    const refused = await call('desk_stage_brief', {
      project: staged.project.id,
      brief: next,
      blocking: BLOCKING,
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/an update takes no blocking, so stage the blocking in a new project/);
    await ok('undo', { project: staged.project.id });
  });

  it('refuses a blocking that does not match its brief before making a project', async () => {
    const brief = sceneOf('clp_badblocking0001', 'Bad blocking');
    const unknown = await call('desk_stage_brief', {
      brief,
      blocking: { shots: { sht_nope: {} }, actors: { chr_nobody: { x: 0, z: 0 } } },
    });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toBe(
      "invalid blocking: actors.chr_nobody: no cast member 'chr_nobody'; shots.sht_nope: no shot 'sht_nope'",
    );
    const offShot = await call('desk_stage_brief', {
      brief,
      blocking: { shots: { [SHOT_B]: { [PIP]: { x: 0, z: 0 } } } },
    });
    expect(offShot.text).toMatch(/neither casts nor lays out 'chr_0123456789pipd'/);
    const range = await call('desk_stage_brief', {
      brief,
      blocking: { actors: { [MIRA]: { x: 900, z: 0 } } },
    });
    expect(range.text).toMatch(/^invalid blocking: actors\.chr_0123456789mira\.x: /);
    expect(await projectNames()).not.toContain('Bad blocking');
  });
});

describe('desk_state_export and desk_state_import', () => {
  let source: any;
  let exported: any;

  beforeAll(async () => {
    // the example's shots and cast under another scene id: the same blocking
    source = await ok('desk_stage_brief', {
      brief: sceneOf('clp_statetrip000001', 'State trip'),
      blocking: BLOCKING,
    });
    exported = await ok('desk_state_export', { project: source.project.id });
  });

  it("exports a staged project's desk state: the container, its header, the lineage", () => {
    expect(exported).toMatchObject({
      project: { id: source.project.id, name: 'State trip' },
      scene_id: 'clp_statetrip000001',
      lineage: source.lineage,
      shots: 2,
      state: { format: DESK_STATE_FORMAT, version: 1 },
    });
    const bytes = bytesOf(exported.state);
    expect(exported.bytes).toBe(bytes.length);
    const { header, codec } = readStateHeader(bytes);
    expect(header).toMatchObject({
      sceneId: 'clp_statetrip000001',
      lineage: source.lineage,
      shots: 2,
      deskVersion: server.handle.config.version,
    });
    expect(codec).toBe('gzip');
    // container version 1: no library units
    expect(bytes[8]).toBe(1);
    const read = unpackDeskState(bytes, { sceneId: 'clp_statetrip000001' });
    expect(read.lineage).toBe(source.lineage);
  });

  it('gives the same bytes for an unchanged project', async () => {
    const again = await ok('desk_state_export', { project: source.project.id });
    expect(again.state.data).toBe(exported.state.data);
  });

  it('imports it into a project of a new name: the same document, the same shot results', async () => {
    const r = await ok('desk_state_import', { project: 'rideo-prj1-clip2', state: exported.state });
    expect(r).toMatchObject({
      project: { name: 'rideo-prj1-clip2' },
      scene_id: 'clp_statetrip000001',
      lineage: source.lineage,
      shots: 2,
      replaced: false,
    });
    expect(r.project.id).not.toBe(source.project.id);
    const was = (await ok('desk_shot_results', { project: source.project.id })).shots;
    const now = (await ok('desk_shot_results', { project: r.project.id })).shots;
    expect(now).toEqual(was);
    // the imported project exports the very lineage (merges with the desk's copy of it)
    const back = await ok('desk_state_export', { project: r.project.id });
    expect(back.lineage).toBe(source.lineage);
    expect(back.project.name).toBe('rideo-prj1-clip2');
  });

  it('replaces a project of the same scene under that name, and refuses one of another scene or not staged', async () => {
    const first = await ok('desk_state_import', { project: 'rideo-prj1-clip3', state: exported.state });
    const second = await ok('desk_state_import', { project: 'rideo-prj1-clip3', state: exported.state });
    expect(second.replaced).toBe(true);
    expect(second.project.id).not.toBe(first.project.id);
    expect((await projectNames()).filter((n) => n === 'rideo-prj1-clip3')).toHaveLength(1);
    const gone = await call('get_project', { project: first.project.id });
    expect(gone.isError).toBe(true);
    // a project of another scene keeps its name
    const otherScene = await ok('desk_stage_brief', {
      brief: sceneOf('clp_otherscene00001', 'rideo-prj1-clip4'),
    });
    const refused = await call('desk_state_import', { project: 'rideo-prj1-clip4', state: exported.state });
    expect(refused.isError).toBe(true);
    expect(refused.text).toBe(
      `project 'rideo-prj1-clip4' (${otherScene.project.id}) is staged from scene 'clp_otherscene00001', not 'clp_statetrip000001': import the state under another name`,
    );
    // a project not staged from a brief, even one named the same in another letter case
    await ok('create_project', { name: 'Rideo-Prj1-Clip5', empty: true });
    const plain = await call('desk_state_import', { project: 'rideo-prj1-clip5', state: exported.state });
    expect(plain.isError).toBe(true);
    expect(plain.text).toMatch(/is not staged from a brief: import the state under another name/);
  });

  it('writes a lineage into a staged project that has none, outside the undo history', async () => {
    // a staging without a lineage (as stagings were before they wrote one), imported from a state
    const doc = SceneDoc.create({ empty: true });
    stageBrief(doc, sceneOf('clp_nolineage000001', 'No lineage'));
    expect(readLineage(doc)).toBeNull();
    const data = packDeskState(doc.encodeState(), {
      sceneId: 'clp_nolineage000001',
      lineage: 'none',
      shots: 2,
      deskVersion: 'test',
    });
    const imported = await ok('desk_state_import', {
      project: 'No lineage',
      state: { format: DESK_STATE_FORMAT, version: 1, data: Buffer.from(data).toString('base64') },
    });
    expect(imported.lineage).toBe('none');
    const x = await ok('desk_state_export', { project: imported.project.id });
    expect(x.lineage).toMatch(/^[0-9a-f]{32}$/);
    expect(readStateHeader(bytesOf(x.state)).header.lineage).toBe(x.lineage);
    // not the agent's undo step: undo leaves it
    await call('undo', { project: imported.project.id });
    expect((await ok('desk_state_export', { project: imported.project.id })).lineage).toBe(x.lineage);
  });

  it('refuses a project not staged from a brief, and states that do not read', async () => {
    const plain = await ok('create_project', { name: 'Not staged', empty: true });
    const notStaged = await call('desk_state_export', { project: plain.id });
    expect(notStaged.isError).toBe(true);
    expect(notStaged.text).toMatch(/is not staged from a brief: stage one with desk_stage_brief/);
    const unreadable = async (state: Record<string, unknown>, what: RegExp) => {
      const r = await call('desk_state_import', { project: 'Never made', state });
      expect(r.isError, JSON.stringify(state).slice(0, 80)).toBe(true);
      expect(r.text).toMatch(what);
    };
    const state = exported.state;
    await unreadable(
      { ...state, format: 'other.state' },
      /^the desk state does not read: the desk state's format is 'other.state'/,
    );
    await unreadable({ ...state, version: 2 }, /the desk state is version 2/);
    await unreadable({ ...state, data: 'not base64!' }, /^state\.data is not base64/);
    await unreadable(
      { ...state, data: Buffer.from('hello, desk').toString('base64') },
      /not one this desk wrote/,
    );
    // a header whose lineage is not its document's
    const read = unpackDeskState(bytesOf(state));
    const mismatch = packDeskState(read.update, { ...read.header, lineage: 'another' });
    await unreadable(
      { ...state, data: Buffer.from(mismatch).toString('base64') },
      /header does not match its scene/,
    );
    // a document holding no staging (an empty scene under the scene's id)
    const empty = packDeskState(SceneDoc.create({ empty: true }).encodeState(), { ...read.header });
    await unreadable(
      { ...state, data: Buffer.from(empty).toString('base64') },
      /holds no staging of this scene/,
    );
    // cut short
    const cut = bytesOf(state).subarray(0, bytesOf(state).length - 10);
    await unreadable({ ...state, data: Buffer.from(cut).toString('base64') }, /does not unpack|cut short/);
    expect(await projectNames()).not.toContain('Never made');
  });

  it('lists both tools with closed argument schemas, and desk_stage_brief with its blocking', async () => {
    const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
    const props = (name: string) => (tools.get(name)!.inputSchema as any).properties;
    expect(Object.keys(props('desk_state_export'))).toEqual(['project']);
    expect(Object.keys(props('desk_state_import'))).toEqual(['project', 'state']);
    expect(Object.keys(props('desk_state_import').state.properties)).toEqual(['format', 'version', 'data']);
    expect(tools.get('desk_state_import')!.annotations?.destructiveHint).toBe(true);
    expect(Object.keys(props('desk_stage_brief'))).toEqual(['project', 'brief', 'blocking']);
    expect(tools.get('desk_stage_brief')!.description).toContain('stage the blocking in a new project');
    // a misspelled field of the state is refused before anything runs
    const odd = await call('desk_state_import', {
      project: 'Never made',
      state: { ...exported.state, dta: 'x' },
    });
    expect(odd.isError).toBe(true);
    expect(odd.text).toMatch(/dta/);
  });

  it('takes states of up to 64 MiB within the endpoint body limit', () => {
    expect(MAX_STATE_BASE64).toBe(89_478_488);
    expect(MAX_STATE_BASE64).toBeGreaterThanOrEqual(Math.ceil(MAX_STATE_BYTES / 3) * 4);
    expect(MAX_STATE_BASE64 + 1024 * 1024).toBeLessThan(MCP_BODY_LIMIT);
  });
});
