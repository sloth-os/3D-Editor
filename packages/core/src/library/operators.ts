import { z } from 'zod';
import type { Vec3 } from '../math/types';
import { sceneField, scenesNamed, setField } from '../fx/home';
import { OperatorError, type OperatorContext } from '../operators/context';
import { pollObjectMode, setSelection, vec3 } from '../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { base64Decode } from '../util/json';
import { openDocument } from './file';
import { THING_KINDS, type Thing, type ThingKind } from './kinds';
import { putThings } from './put';
import { takeThings } from './take';
import { findThing, Holdings, listThings } from './things';
import { originOf } from './origin';
import { broughtRoot, updateThing } from './update';

/*
 * What a project offers to others, and bringing things of another project in (docs/library.md). Where the other
 * project comes from is the business of who asks: the server reads it from its storage, the browser from a file.
 */

/** Base64 of the largest file: a string of this length can be held in every browser. */
const MAX_DATA = 400_000_000;

/** The file an operator reads: what the host handed over (OperatorContext.attached), else `data`. */
function fileOf(ctx: OperatorContext, data: string | undefined): Uint8Array {
  if (ctx.attached) return ctx.attached;
  if (data) return base64Decode(data);
  throw new OperatorError(
    'Give `data`, the base64 of a project file. Agents use the tool library_add, which reads it itself',
    'INVALID_PARAMS',
  );
}

/** Kinds that are only counted unless they are asked for: a set has a hundred materials. */
const COUNTED: ReadonlySet<ThingKind> = new Set(['MATERIAL', 'CLIP', 'SOUND']);

const kindParam = z.enum(THING_KINDS);

/** The things of a document an answer lists, and how many there are of each kind. */
export function thingsOf(
  all: readonly Thing[],
  o: { kinds?: readonly ThingKind[]; query?: string; limit: number },
): { counts: Partial<Record<ThingKind, number>>; things: Thing[]; more: number } {
  const counts: Partial<Record<ThingKind, number>> = {};
  for (const t of all) counts[t.kind] = (counts[t.kind] ?? 0) + 1;
  const asked = o.query?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  const fits = all.filter(
    (t) =>
      (o.kinds?.length ? o.kinds.includes(t.kind) : asked.length > 0 || !COUNTED.has(t.kind)) &&
      asked.every((w) => `${t.kind} ${t.name} ${t.about}`.toLowerCase().includes(w)),
  );
  return { counts, things: fits.slice(0, o.limit), more: Math.max(0, fits.length - o.limit) };
}

export function registerLibraryOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'library.things',
      label: 'List Things',
      description:
        'Read-only. What this project offers to others: its characters, sets, objects, effects, lamps and light rigs, ' +
        'collections, materials, clips, sounds and its look, each with what it is. Materials, clips and sounds are only ' +
        'counted unless `kinds` or `query` asks for them. Returns {counts, things: [{kind, id, name, about, objects}], more}.',
      category: 'Library',
      schema: z.object({
        kinds: z.array(kindParam).max(THING_KINDS.length).optional().describe('Only these kinds'),
        query: z
          .string()
          .max(200)
          .optional()
          .describe('Words that stand in the kind, the name or what it is'),
        limit: z.number().int().min(1).max(5000).default(200).describe('Most things listed'),
      }),
      execute: (ctx, p) => thingsOf(listThings(ctx.doc), p),
    }),
  );

  reg.register(
    defineOperator({
      id: 'library.append',
      label: 'Append',
      description:
        'Bring things of another project into this one, as one undo step: characters with their role and voice, whole ' +
        'sets with their light, props, effects, lamps, materials, clips, sounds, the look. What a thing needs comes ' +
        'along, what it only had to do with there does not; it comes without its acting unless `motion` is set. ' +
        'Agents use the tool library_add, which reads the other project or the item of the library itself. ' +
        'Returns {things: [{kind, id, name, was, objects, role, set}], warnings}.',
      category: 'Library',
      poll: pollObjectMode,
      schema: z.object({
        data: z
          .string()
          .min(1)
          .max(MAX_DATA)
          .optional()
          .describe(
            'Base64 of a project file (.3dproject), or of the stored state of a project (not needed when the program ' +
              'that calls hands the file over itself)',
          ),
        things: z
          .array(z.string().trim().min(1).max(400))
          .min(1)
          .max(100)
          .optional()
          .describe(
            "Names, ids or 'KIND:name' of the things (library.things in the other project lists them); left out: what " +
              'the file was saved for',
          ),
        at: vec3
          .optional()
          .describe(
            'Where it comes to stand: the feet of a character, the lowest point of an object, the origin of a lamp or an ' +
              'effect. Default: the 3D cursor (lamps and effects keep their height); sets stay where they stood',
          ),
        keep_height: z
          .boolean()
          .optional()
          .describe(
            'With `at`: only its place on the ground, the height stays as it was there. Default: with `at` left out, ' +
              'lamps and effects do so',
          ),
        rotation_deg: z
          .number()
          .min(-3600)
          .max(3600)
          .default(0)
          .describe('Turn about the vertical in degrees'),
        keep_place: z
          .boolean()
          .default(false)
          .describe('Leave everything where it stood in the other project'),
        name: z.string().trim().min(1).max(200).optional().describe('Another name, for one thing'),
        motion: z
          .boolean()
          .default(false)
          .describe(
            'With the acting, the ways and looks it has there, at the same frames; it stays where it stood unless `at` is given',
          ),
        set: setField,
        scene: sceneField,
        role: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .nullable()
          .optional()
          .describe(
            'Role of the cast a character plays; null: none. Default: the role it had, or the one named after it when ' +
              'nobody plays it yet',
          ),
        world: z
          .enum(['AUTO', 'KEEP', 'SCENE', 'PROJECT'])
          .default('AUTO')
          .describe(
            "The sky and light a set brings: for the script `scene` alone, for the whole project, or not at all (KEEP). AUTO: the scene's when `scene` is given, the project's when it is the first set",
          ),
        from: z.string().max(400).optional().describe('Name of the project or file it is from; kept with it'),
        item: z
          .string()
          .max(64)
          .optional()
          .describe('Id of the item of the library it is from; kept with it'),
        revision: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Which saving of that item it is: a later one can then be told from it'),
      }),
      execute(ctx, p) {
        const { doc: other, card } = openDocument(fileOf(ctx, p.data));
        try {
          const h = new Holdings(other);
          const all = listThings(other, h);
          const refs = p.things ?? card?.things?.map((t) => t.id);
          if (!refs?.length)
            throw new OperatorError(
              `Say in \`things\` what to bring in. The project has ${
                all
                  .filter((t) => !COUNTED.has(t.kind))
                  .slice(0, 20)
                  .map((t) => `${t.kind}:${t.name}`)
                  .join(', ') || 'nothing to offer'
              }`,
              'INVALID_PARAMS',
            );
          const things = [
            ...new Map(refs.map((r) => findThing(other, r, h, all)).map((t) => [t.id, t])).values(),
          ];
          const taken = takeThings(other, things, { motion: p.motion });
          try {
            const scenes = scenesNamed(ctx.doc, p.scene);
            const stays =
              p.keep_place || (p.motion && !p.at) || (!p.at && taken.things.every((t) => t.kind === 'SET'));
            const hangs =
              p.keep_height ??
              (!p.at && taken.things.every((t) => t.kind === 'LIGHT' || t.kind === 'EFFECT'));
            const put = putThings(ctx.doc, taken.doc, taken.things, {
              at: stays ? null : ((p.at ?? [...ctx.state.cursorLocation]) as Vec3),
              keepHeight: hangs,
              rotation: (p.rotation_deg * Math.PI) / 180,
              name: p.name,
              set: p.set,
              scenes,
              role: p.role,
              world: p.world,
              frame: ctx.state.frame,
              from: { project: p.from ?? card?.name, item: p.item, revision: p.revision },
            });
            const warnings = [...taken.warnings, ...put.warnings];
            for (const w of warnings) ctx.report('WARNING', w);
            if (put.roots.length) setSelection(ctx, put.roots, put.roots[0]);
            return { things: put.things, warnings };
          } finally {
            taken.doc.destroy();
          }
        } finally {
          other.destroy();
        }
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'library.update',
      label: 'Bring Up to Date',
      description:
        'Put a newer version of a character, an object, an effect or a lamp in the place of the one this project has: ' +
        'its shape, rig, clothes and surfaces become those of the new version, while its place, its acting, its looks ' +
        'and what it holds stay. What was changed here on the thing itself is replaced. Agents use library_add with ' +
        '`update`. Returns {id, name, changed, added, removed, warnings}.',
      category: 'Library',
      poll: pollObjectMode,
      schema: z.object({
        object: z.string().trim().min(1).max(400).describe('The thing here: id or name of its object'),
        data: z
          .string()
          .min(1)
          .max(MAX_DATA)
          .optional()
          .describe(
            'Base64 of a project file (.3dproject), or of the stored state of a project, with the new version (not ' +
              'needed when the program that calls hands the file over itself)',
          ),
        thing: z
          .string()
          .trim()
          .min(1)
          .max(400)
          .optional()
          .describe("Which thing of it: name, id or 'KIND:name' (default: the one it was brought in from)"),
        from: z.string().max(400).optional().describe('Name of the project or file it is from; kept with it'),
        item: z
          .string()
          .max(64)
          .optional()
          .describe('Id of the item of the library it is from; kept with it'),
        revision: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe('Which saving of that item it is: a later one can then be told from it'),
      }),
      execute(ctx, p) {
        const o = ctx.doc.resolveObject(p.object);
        if (!o) throw new OperatorError(`Object '${p.object}' not found`, 'NOT_FOUND');
        const id = broughtRoot(ctx.doc, o.id);
        const { doc: other, card } = openDocument(fileOf(ctx, p.data));
        try {
          const h = new Holdings(other);
          const was = originOf(ctx.doc.getObject(id));
          const only = card?.things?.length === 1 ? card.things[0].id : null;
          const ref = p.thing ?? only ?? was?.name ?? ctx.doc.getObject(id)!.name;
          const taken = takeThings(other, [findThing(other, ref, h)]);
          try {
            const out = updateThing(ctx.doc, id, taken.doc, taken.things[0], {
              project: p.from ?? card?.name,
              item: p.item,
              revision: p.revision,
            });
            const warnings = [...taken.warnings, ...out.warnings];
            for (const w of warnings) ctx.report('WARNING', w);
            setSelection(ctx, [id], id);
            return { ...out, warnings };
          } finally {
            taken.doc.destroy();
          }
        } finally {
          other.destroy();
        }
      },
    }),
  );
}
