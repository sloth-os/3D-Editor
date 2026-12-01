import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readStateHeader } from '@3d-editor/core';
import { defaultFfmpegPath, hasFfmpeg } from '../../src/video/ffmpeg';
import { startServer, type TestServer } from '../helpers/app';

/*
 * A host's server making a scene's clay previz over MCP, end to end, as rideo's does (docs/embedding.md
 * "Server calls"): behind AUTH_TOKEN, desk_stage_brief with the host's blocking, export_video {preset:
 * 'reference', passes: ['beauty'], look: 'clay', quality: 'draft', outputs: {clips, posters}} followed
 * with export_status until done, each clip carrying the host's shot id (external_shot) and downloadable
 * with the token (not without it), and desk_state_export of the staging that rendered them. Skipped
 * without ffmpeg unless FFMPEG_REQUIRED=1 (CI installs it). It logs the staging's and the export's
 * times.
 */

process.env.RENDER_WORKERS = '2';

const run = (await hasFfmpeg(defaultFfmpegPath())) || process.env.FFMPEG_REQUIRED === '1';
const TOKEN = 'previz-secret-token';

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../../packages/core/test/fixtures/desk-embed/${name}`, import.meta.url),
      'utf8',
    ),
  );

const MIRA = 'chr_0123456789mira';
const PIP = 'chr_0123456789pipd';
const SHOT_A = 'sht_0123456789aaaa';
const SHOT_B = 'sht_0123456789bbbb';

/** The example brief, small and short: 320 × 180, shots of 1 s and 0.5 s at 24 fps. */
function smallScene() {
  const b = structuredClone(fixture('open.json').scene);
  b.id = 'clp_previz000000001';
  b.name = 'rideo-prj9-clip1';
  b.width = 320;
  b.height = 180;
  b.shots[0].durationSec = 1;
  b.shots[1].durationSec = 0.5;
  return b;
}

const BLOCKING = {
  shots: {
    [SHOT_A]: {
      [MIRA]: { x: -1.5, z: 0, facingDeg: 90, pose: 'walk', toX: 1, toZ: 0.5 },
      [PIP]: { x: 1.5, z: -0.5, facingDeg: 270, pose: 'stand' },
    },
    [SHOT_B]: { [MIRA]: { x: 1, z: 0.5, facingDeg: 0, pose: 'wave' } },
  },
};

let server: TestServer;
let client: Client;

type ToolResult = { content: { type: string; text?: string }[]; isError?: boolean };

async function ok(name: string, args: Record<string, unknown>): Promise<any> {
  const r = (await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 })) as ToolResult;
  const text = r.content.find((c) => c.type === 'text')?.text ?? '';
  if (r.isError) throw new Error(`${name} failed: ${text}`);
  return JSON.parse(text);
}

describe.skipIf(!run)(
  'a host server: staging with its blocking, the reference clips, the desk state',
  { timeout: 300_000 },
  () => {
    beforeAll(async () => {
      server = await startServer({ SYNC_PERSISTENCE: 'memory', AUTH_TOKEN: TOKEN });
      client = new Client({ name: 'rideo-previz', version: '1.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${server.url}/mcp`), {
          requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
        }),
      );
    }, 60_000);

    afterAll(async () => {
      await client?.close();
      await server?.close();
      await server?.cleanup();
    });

    it('stages the blocking, renders a draft clay reference per shot named by the host, and exports the state', async () => {
      const t0 = performance.now();
      const staged = await ok('desk_stage_brief', { brief: smallScene(), blocking: BLOCKING });
      const stageMs = performance.now() - t0;
      expect(staged).toMatchObject({ action: 'staged', blocking: { shots: 2, marks: 3, walks: 1 } });
      const project = staged.project.id;

      const t1 = performance.now();
      const start = await ok('export_video', {
        project,
        preset: 'reference',
        passes: ['beauty'],
        look: 'clay',
        quality: 'draft',
        outputs: { clips: true, posters: true },
      });
      expect(start.status).toMatch(/queued|running/);
      let job: any;
      for (let i = 0; i < 30; i++) {
        job = await ok('export_status', { export: start.export, wait_s: 20 });
        if (['done', 'failed', 'cancelled'].includes(job.status)) break;
      }
      const exportMs = performance.now() - t1;
      expect(job.status, job.error ?? '').toBe('done');

      // a clip per shot, named by the host's shot id, and a poster each
      const clips = job.files.filter((f: any) => f.kind === 'clip');
      expect(clips.map((f: any) => f.external_shot).sort()).toEqual([SHOT_A, SHOT_B]);
      expect(clips.every((f: any) => f.pass === 'beauty')).toBe(true);
      const frames = Object.fromEntries(clips.map((f: any) => [f.external_shot, f.frames]));
      expect(frames).toEqual({ [SHOT_A]: 24, [SHOT_B]: 12 });
      expect(job.files.filter((f: any) => f.kind === 'poster').length).toBeGreaterThanOrEqual(2);
      // the files download with the token, and not without it
      for (const f of clips) {
        expect(f.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/projects\//);
        const res = await fetch(f.url, { headers: { Authorization: `Bearer ${TOKEN}` } });
        expect(res.status, f.name).toBe(200);
        const bytes = new Uint8Array(await res.arrayBuffer());
        expect(bytes.length).toBe(f.bytes);
        // an MP4: 'ftyp' at byte 4
        expect(Buffer.from(bytes.subarray(4, 8)).toString('latin1')).toBe('ftyp');
        expect((await fetch(f.url)).status).toBe(401);
      }

      // the state of the staging that rendered them, for the desk's `open`
      const state = await ok('desk_state_export', { project });
      expect(state.lineage).toBe(staged.lineage);
      const { header } = readStateHeader(new Uint8Array(Buffer.from(state.state.data, 'base64')));
      expect(header).toMatchObject({ sceneId: 'clp_previz000000001', lineage: staged.lineage, shots: 2 });
      console.log(
        `[previz] staging 2 shots with a blocking: ${Math.round(stageMs)} ms; draft clay reference export ` +
          `(beauty, clips and posters, 320×180, 36 frames): ${Math.round(exportMs)} ms ` +
          `(${Math.round(exportMs / 2)} ms per shot); desk state ${state.bytes} bytes`,
      );
    });

    it("stages the host's set pieces and beats, and refuses a beat past its shot before making a project", async () => {
      const blocking = {
        pieces: [
          {
            id: 'bridge',
            label: 'footbridge',
            model: 'footbridge',
            x: 0,
            z: 0,
            width: 6.12,
            depth: 1.52,
            height: 1.9,
          },
        ],
        shots: {
          [SHOT_A]: {
            [MIRA]: { x: -0.5, z: 0, facingDeg: 90, beats: [{ atSec: 0.5, faceTo: PIP, lookAt: PIP }] },
            [PIP]: { x: 1.5, z: 0.2, facingDeg: 270, pose: 'stand' },
          },
          [SHOT_B]: { [MIRA]: { x: -0.5, z: 0, facingDeg: 0, pose: 'wave' } },
        },
      };
      const brief = { ...smallScene(), id: 'clp_previz000000002', name: 'rideo-prj9-clip2' };
      const staged = await ok('desk_stage_brief', { brief, blocking });
      expect(staged).toMatchObject({
        action: 'staged',
        blocking: { shots: 2, marks: 3, beats: 1, pieces: 1 },
      });
      // both stand on the footbridge's deck: nobody is inside it
      const results = await ok('desk_shot_results', { project: staged.project.id });
      const issues = results.shots.flatMap((r: any) => r.issues.map((i: any) => i.code));
      expect(issues).not.toContain('stands_inside');
      // a beat at the shot's end (shot A lasts 1 s) is refused, and no project is left
      const late = structuredClone(blocking);
      late.shots[SHOT_A][MIRA].beats = [{ atSec: 1, faceTo: PIP, lookAt: PIP }];
      const r = (await client.callTool({
        name: 'desk_stage_brief',
        arguments: {
          brief: { ...brief, id: 'clp_previz000000003', name: 'rideo-prj9-clip3' },
          blocking: late,
        },
      })) as ToolResult;
      expect(r.isError).toBe(true);
      expect(r.content.find((c) => c.type === 'text')?.text).toMatch(/at 1 s, past the shot's 1 s/);
      const projects = await ok('list_projects', {});
      expect(JSON.stringify(projects)).not.toContain('rideo-prj9-clip3');
    });
  },
);
