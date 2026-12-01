import { z } from 'zod';
import {
  DESK_STATE_FORMAT,
  DESK_STATE_VERSION,
  MAX_STATE_BYTES,
  SYSTEM_ORIGIN,
  StateTooLarge,
  StateUnreadable,
  briefRecord,
  checkStateFormat,
  docHasUnitInstances,
  getShots,
  newLineage,
  packDeskState,
  readLineage,
  unpackDeskState,
  writeLineage,
  type UnpackedDeskState,
} from '@3d-editor/core';
import { projectsNamed, withProjectNames } from '../sync/project-names';
import { ToolError } from './agent';
import {
  DESTRUCTIVE,
  EDIT,
  projectArg,
  strictArgObject,
  type ToolContext,
  type ToolRegistrar,
} from './tool-kit';

/*
 * The desk state tools (docs/embedding.md "The desk state", "Server calls"): a host's server that
 * stages its scenes over MCP (desk_stage_brief) and renders their references here (export_video
 * {preset: 'reference'}) hands its page the desk state of that very staging, so that the embedded desk
 * opens it; and when a person edits the staging in the desk, the host loads the desk's state into a
 * project here to render it.
 *
 * - desk_state_export packs a project staged from a brief into a desk state (core's packDeskState:
 *   gzip with fflate, the same document giving the same bytes), container version 2 exactly when the
 *   document holds instances of library units, `deskVersion` the server's version. A document without
 *   a lineage (staged before stagings wrote one) gets one first, outside the agent's undo history.
 * - desk_state_import reads a state as the desk reads one (core's unpackDeskState: bounded, its
 *   document a staging of the scene its header names, with that lineage) and makes the project of the
 *   given name hold exactly its document: a project of that name staged from the same scene is
 *   replaced (deleted, then made anew from the state), under withProjectNames so the name never goes
 *   to another caller; one of another scene is refused. Whether the server can hold the document is
 *   asked before anything is deleted (RoomManager.checkFits).
 *
 * The data travels as base64: a 64 MiB state is 89,478,488 characters, within the MCP endpoint's
 * 100 MiB body limit (hub.ts MCP_BODY_LIMIT). Handlers read ctx when they run (registration reads
 * nothing of it). Each call logs a line with the project, scene, lineage and bytes, and observes the
 * state's size (desk_state_bytes{op}).
 */

/** Characters of the base64 of a state's largest data (64 MiB): 4 per 3 bytes, padded. */
export const MAX_STATE_BASE64 = 4 * Math.ceil(MAX_STATE_BYTES / 3);

/** Standard base64 (RFC 4648 §4, padded, no line breaks): what desk_state_export and btoa write. */
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** A desk state as the tools take and give it: its data in base64. */
const StateArg = strictArgObject({
  format: z.string().max(200).describe(`'${DESK_STATE_FORMAT}'`),
  version: z.number().describe(`${DESK_STATE_VERSION}`),
  data: z.string().max(MAX_STATE_BASE64).describe("The state's data in base64 (at most 64 MiB decoded)"),
}).describe(
  "A desk state as desk_state_export returns it, or as the embedded desk's `state` message carries it, its data in base64",
);

/** A state's data from its base64 (INVALID_PARAMS for anything else). */
function stateData(data: string): Uint8Array {
  if (data.length % 4 !== 0 || !BASE64.test(data))
    throw new ToolError(
      'state.data is not base64 (standard alphabet, padded, no line breaks)',
      'INVALID_PARAMS',
    );
  const b = Buffer.from(data, 'base64');
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
}

export function registerStateTools(tool: ToolRegistrar, ctx: ToolContext): void {
  tool(
    'desk_state_export',
    {
      title: 'Export desk state',
      description:
        "The desk state of a project staged from a brief (desk_stage_brief): what a host stores for the scene and gives the embedded desk in `open` (docs/embedding.md; format '3d-editor.desk-state', version 1, at most 64 MiB), so that the desk opens exactly this staging: it replaces a browser's copy of another staging of the scene, and merges with a copy of this one (the same lineage). Returns project {id, name}, scene_id, lineage, shots, bytes and state {format, version, data: base64}. A project not staged from a brief is refused. Changes nothing, except that a project staged without a lineage (before stagings wrote one) gets one first (not an undo step).",
      annotations: EDIT,
    },
    { project: projectArg },
    async ({ project }) => {
      const p = await ctx.agent.project(project);
      const record = briefRecord(p.scene);
      if (!record)
        throw new ToolError(
          `project '${p.scene.name}' is not staged from a brief: stage one with desk_stage_brief`,
          'INVALID_PARAMS',
        );
      const t0 = performance.now();
      let lineage = readLineage(p.scene);
      if (!lineage) {
        const made = newLineage();
        // outside the agent's undo history: an undo never takes the staging's name away
        p.scene.transact(() => writeLineage(p.scene, made), SYSTEM_ORIGIN);
        lineage = made;
      }
      const update = p.scene.encodeState();
      const shots = getShots(p.scene).length;
      let data: Uint8Array;
      try {
        data = packDeskState(
          update,
          { sceneId: record.sceneId, lineage, shots, deskVersion: ctx.config.version },
          { units: docHasUnitInstances(p.scene) },
        );
      } catch (err) {
        if (err instanceof StateTooLarge)
          throw new ToolError(
            `${err.message}: no desk takes it (the embedded desk opens states of at most 64 MiB)`,
          );
        throw err;
      }
      ctx.metrics.deskStateBytes.observe(data.length, { op: 'export' });
      ctx.log.info(
        {
          project: p.id,
          scene: record.sceneId,
          lineage,
          shots,
          bytes: data.length,
          updateBytes: update.length,
          ms: Math.round(performance.now() - t0),
        },
        'desk state exported',
      );
      return {
        project: { id: p.id, name: p.scene.name },
        scene_id: record.sceneId,
        lineage,
        shots,
        bytes: data.length,
        state: {
          format: DESK_STATE_FORMAT,
          version: DESK_STATE_VERSION,
          data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64'),
        },
      };
    },
  );

  tool(
    'desk_state_import',
    {
      title: 'Import desk state',
      description:
        'Make a project of a desk state (desk_state_export\'s, or the one the embedded desk sent its host after a person edited the scene: format \'3d-editor.desk-state\', version 1, data in base64, at most 64 MiB), to render it with export_video. The state is read as the desk reads one: its document must hold a staging of the scene its header names, with its lineage (else INVALID_PARAMS saying why). The project named `project` then holds exactly the state\'s document: a project of that name staged from the same scene is replaced (deleted, then made anew from the state, with a new id); one of another scene or not staged from a brief is refused, and none of that name is made. A document the server cannot hold is refused with {"code": "OUT_OF_MEMORY"} before anything is deleted. Returns project {id, name}, scene_id, lineage, shots and replaced.',
      annotations: DESTRUCTIVE,
    },
    {
      project: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .describe(
          'Name of the project to make (a project of that name staged from the same scene is replaced)',
        ),
      state: StateArg,
    },
    async ({ project: name, state }) => {
      const t0 = performance.now();
      const read = (): UnpackedDeskState & { bytes: number } => {
        try {
          checkStateFormat(state);
          const data = stateData(state.data);
          // the scene its header names, which its document's brief record must have staged
          return { ...unpackDeskState(data), bytes: data.length };
        } catch (err) {
          if (err instanceof StateUnreadable)
            throw new ToolError(`the desk state does not read: ${err.message}`, 'INVALID_PARAMS');
          throw err;
        }
      };
      const { header, update, lineage, bytes } = read();
      const made = await withProjectNames(ctx.rooms, async () => {
        const holders = await projectsNamed(ctx.rooms, name);
        if (holders.length > 1)
          throw new ToolError(
            `several projects are named '${name}' (${holders.map((h) => h.id).join(', ')}): delete all but one, or import the state under another name`,
            'INVALID_PARAMS',
          );
        const old = holders[0] ?? null;
        let replaced = false;
        // (a project deleted meanwhile leaves its name free: nothing to replace)
        const held = old ? await ctx.rooms.open(old.id) : null;
        if (old && held) {
          const record = briefRecord(held.scene);
          if (!record || record.sceneId !== header.sceneId)
            throw new ToolError(
              `project '${old.name}' (${old.id}) is ${record ? `staged from scene '${record.sceneId}', not '${header.sceneId}'` : 'not staged from a brief'}: import the state under another name`,
              'INVALID_PARAMS',
            );
          // the new document fits before the old project goes
          ctx.rooms.checkFits(update, name);
          replaced = await ctx.rooms.deleteProject(old.id);
          ctx.agent.forget(old.id);
          ctx.renderStore.forgetProject(old.id);
        }
        const room = await ctx.rooms.createProject({ name, update });
        return { room, old: replaced ? old : null };
      });
      const { room, old } = made;
      const shots = getShots(room.scene).length;
      ctx.metrics.deskStateBytes.observe(bytes, { op: 'import' });
      ctx.log.info(
        {
          project: room.id,
          scene: header.sceneId,
          lineage,
          shots,
          bytes,
          updateBytes: update.length,
          ...(old ? { replaced: old.id } : {}),
          ms: Math.round(performance.now() - t0),
        },
        'desk state imported',
      );
      return {
        project: { id: room.id, name: room.scene.name },
        scene_id: header.sceneId,
        lineage,
        shots,
        replaced: !!old,
      };
    },
  );
}
