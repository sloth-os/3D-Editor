import { z } from 'zod';
import { THING_KINDS, type LibraryItem, type PutThing, type UpdateResult } from '@3d-editor/core';
import type { Brought } from '../library/service';
import { ToolError, type AgentProject } from './agent';
import { imageBlock, textBlock, working } from './film-tools';
import {
  DESTRUCTIVE,
  EDIT,
  READ_ONLY,
  objectArg,
  projectArg,
  vec3,
  type ToolContext,
  type ToolRegistrar,
} from './tool-kit';

/*
 * The library's tools (docs/library.md): what there is, in the library or in another project, and bringing it into a
 * film. The operators library.append and library.update do the work, one undo step of the agent; the service reads
 * the item or the other project and hands them the file.
 */

/** Names of changed parts an answer lists. */
const PARTS = 12;

const card = (i: LibraryItem) => ({
  item: i.id,
  kind: i.kind,
  name: i.name,
  about: i.about,
  ...(i.tags.length ? { tags: i.tags } : {}),
  objects: i.objects,
  ...(i.from ? { from: i.from } : {}),
  saved_at: i.saved_at,
  revision: i.revision,
});

const some = (names: readonly string[]) =>
  names.length > PARTS ? [...names.slice(0, PARTS), `and ${names.length - PARTS} more`] : names;

function run<T>(
  p: AgentProject,
  operator: string,
  b: Brought,
  params: Record<string, unknown>,
): T & { warnings: string[] } {
  const given = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined));
  const res = p.run<T & { warnings: string[] }>(operator, { ...given, ...b.params }, b.file);
  if (!res.ok) throw new ToolError(res.error ?? `${operator} failed`, res.code);
  const warnings = [...new Set([...b.warnings, ...res.result!.warnings])];
  return { ...res.result!, warnings };
}

export function registerLibraryTools(tool: ToolRegistrar, ctx: ToolContext): void {
  tool(
    'library_list',
    {
      title: 'What can be reused',
      description:
        'What was made before and can be used again: the items of the library (characters, sets, props, effects, lamps, materials, clips, sounds, looks that somebody kept), or with `project` what another project offers. Look here before you build a character, a place or a prop anew. library_add brings one into a film; library_save keeps one.',
      annotations: READ_ONLY,
    },
    {
      project: projectArg
        .optional()
        .describe('List the things of this project (id or name) instead of the library'),
      query: z.string().max(200).optional().describe('Words in the name, the kind, the tags or what it is'),
      kind: z.enum(THING_KINDS).optional().describe('Only this kind'),
      limit: z.number().int().min(1).max(500).default(50).describe('Most entries'),
    },
    async ({ project, query, kind, limit }, extra) => {
      if (project) {
        const p = await ctx.agent.project(project);
        const listed = await working(extra, 'Listing the things', (call) =>
          ctx.library.things(p, { kinds: kind ? [kind] : undefined, query, limit }, call.signal),
        );
        return {
          project: { id: p.id, name: p.scene.name },
          ...listed,
          next: `library_add {project: <the film>, from: '${p.id}', things: [<name or KIND:name>]} brings some of them in`,
        };
      }
      const { items, total, more } = await ctx.library.list({ query, kind, limit });
      return {
        items: items.map(card),
        ...(more ? { more } : {}),
        in_library: total,
        next: items.length
          ? 'library_add {project, item} brings one in'
          : total
            ? 'Nothing fits: try other words, or look into a project (library_list {project})'
            : 'The library is empty: library_save keeps a thing of a project, library_list {project} lists what a project has',
      };
    },
  );

  tool(
    'library_add',
    {
      title: 'Bring a thing in',
      description:
        "Bring an item of the library (`item`), or things of another project (`from` with `things`), into a project as one undo step. What a thing needs comes along; it stands at `at`, without its acting. A character with the name of a role nobody plays yet is cast in it; a set is entered in the film's sets. Then place, stage and animate it like anything made here. With `update` the newer version takes the place of something that was brought in before, which keeps its place and acting. Answers with ids and names; look at the picture afterwards (render_image, film_frames).",
      annotations: EDIT,
    },
    {
      project: projectArg,
      item: z
        .string()
        .trim()
        .min(1)
        .max(400)
        .optional()
        .describe('Item of the library: id, name or KIND:name'),
      from: projectArg.optional().describe('Project to take from (id or name), instead of `item`'),
      things: z
        .array(z.string().trim().min(1).max(400))
        .min(1)
        .max(100)
        .optional()
        .describe('With `from`: names, ids or KIND:name of the things (library_list {project} lists them)'),
      at: vec3
        .optional()
        .describe('Where it comes to stand (default: the 3D cursor; sets stay where they stood)'),
      rotation_deg: z.number().min(-3600).max(3600).optional().describe('Turn about Z in degrees'),
      keep_place: z.boolean().optional().describe('Leave it where it stood in its project'),
      set: z.string().nullable().optional().describe('Set it belongs to (name or id; null: none)'),
      scene: z
        .union([z.string(), z.number(), z.array(z.union([z.string(), z.number()]))])
        .nullable()
        .optional()
        .describe('Script scene(s) it is seen in alone; for a set: the scene that plays in it'),
      role: z
        .string()
        .nullable()
        .optional()
        .describe('Role a character plays (default: the one of its name; null: none)'),
      name: z.string().trim().min(1).max(200).optional().describe('Another name, for one thing'),
      motion: z.boolean().optional().describe('With its acting, at the frames it had there'),
      world: z
        .enum(['AUTO', 'KEEP', 'SCENE', 'PROJECT'])
        .optional()
        .describe("Whose sky a set's sky becomes: the scene's, the project's, nobody's (KEEP)"),
      update: objectArg
        .optional()
        .describe(
          'Bring this object up to date instead of adding: from where it was brought in, or from `item` / `from`',
        ),
    },
    async ({ project, item, from, things, update, motion, scene: scenes, ...rest }, extra) => {
      const scene = Array.isArray(scenes) ? scenes.map(String) : (scenes?.toString() ?? scenes);
      const place = { ...rest, scene };
      if (item && from)
        throw new ToolError('Give `item` (the library) or `from` (a project), not both.', 'INVALID_PARAMS');
      const source = from ? await ctx.agent.project(from) : undefined;
      if (update !== undefined) {
        const extraGiven = Object.entries({ motion, ...place }).filter(([, v]) => v !== undefined);
        if (extraGiven.length)
          throw new ToolError(
            `With \`update\` a thing keeps its place and acting: leave out ${extraGiven.map(([k]) => k).join(', ')}.`,
            'INVALID_PARAMS',
          );
        const target = (await ctx.agent.project(project)).scene;
        const { object, ...b } = await working(extra, 'Reading the new version', (call) =>
          ctx.library.bringUpdate(
            target,
            update,
            { item, from: source, openFrom: (ref) => ctx.agent.project(ref), thing: things?.[0] },
            call.signal,
          ),
        );
        const p = await ctx.agent.project(project);
        const r = run<UpdateResult>(p, 'library.update', b, { object });
        return {
          updated: { id: r.id, name: r.name },
          changed: some(r.changed),
          added: some(r.added),
          removed: some(r.removed),
          ...(r.warnings.length ? { warnings: r.warnings } : {}),
        };
      }
      if (!item && !source)
        throw new ToolError(
          'Say what to bring: `item` of the library (library_list), or `from` a project with `things`.',
          'INVALID_PARAMS',
        );
      await ctx.agent.project(project); // an unknown project is said before anything is read
      const b = await working(extra, 'Reading the things', (call) =>
        source
          ? ctx.library.bringThings(source, { things: things ?? [], motion }, call.signal)
          : ctx.library.bringItem(item!),
      );
      const p = await ctx.agent.project(project);
      const r = run<{ things: PutThing[] }>(p, 'library.append', b, { motion, ...place });
      return { added: r.things, ...(r.warnings.length ? { warnings: r.warnings } : {}) };
    },
  );

  tool(
    'library_save',
    {
      title: 'Keep a thing',
      description:
        'Keep a character, a set, a prop, an effect, a lamp, a material, a clip, a sound or the look of a project in the library, for every film to come, with all that belongs to it. Answers with its card and its picture: look whether it is what you meant. Saving again under the same name needs `replace: true` and makes the next version of the item; films that took it bring theirs up to date with library_add {update}.',
      annotations: { ...EDIT, idempotentHint: false },
    },
    {
      project: projectArg,
      thing: z.string().trim().min(1).max(400).describe('Name, id or KIND:name (library_list {project})'),
      name: z.string().trim().min(1).max(200).optional().describe('Name in the library (default: its own)'),
      tags: z.array(z.string().max(60)).max(30).optional().describe('Words to find it by'),
      replace: z.boolean().optional().describe('Replace the item of this kind and name'),
    },
    async ({ project, ...a }, extra) => {
      const p = await ctx.agent.project(project);
      const { item, picture, warnings } = await working(extra, 'Saving the thing', (call) =>
        ctx.library.save(p, a, call.signal),
      );
      const text = JSON.stringify({
        saved: card(item),
        bytes: item.bytes,
        ...(warnings.length ? { warnings } : {}),
      });
      return {
        content: [...(picture ? [imageBlock({ data: picture, mime: 'image/png' })] : []), textBlock(text)],
      };
    },
  );

  tool(
    'library_remove',
    {
      title: 'Throw an item away',
      description:
        'Remove an item from the library for everybody. Films that took it keep what they have. This cannot be undone. Requires confirm=true.',
      annotations: DESTRUCTIVE,
    },
    {
      item: z.string().trim().min(1).max(400).describe('Item: id, name or KIND:name (library_list)'),
      confirm: z.literal(true).describe('Must be true to confirm'),
    },
    async ({ item }) => {
      const gone = await ctx.library.remove(item);
      return { removed: { item: gone.id, kind: gone.kind, name: gone.name } };
    },
  );
}
