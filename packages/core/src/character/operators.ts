import { z } from 'zod';
import { CHARACTER_FRAME_LIMIT } from './costs';
import { HUMAN_POSES } from '../desk/characters/types';
import { DESK_PROPS, FILM_CHARACTER_PROP } from '../desk/props';
import type { SceneDoc } from '../doc/scene-doc';
import type { Vec3 } from '../math/types';
import { OperatorError, type OperatorContext } from '../operators/context';
import { pollObjectMode, setSelection, vec3 } from '../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import {
  characterParts,
  createCharacter,
  dressActor,
  requireCharacter,
  shapeHands,
  updateCharacter,
  type CharacterObjects,
} from './character';
import { HAND_SHAPE_NAMES } from './hand-shape';
import { CHARACTER_PRESETS, CHARACTER_PRESET_NAMES, type CharacterPresetName } from './presets';
import { characterSpecSchema, mergeCharacterSpec, resolveCharacter, type CharacterSpec } from './spec';

/*
 * The operators of film characters: making one, casting one on an actor that is blocked already,
 * changing one, reading one, shaping its hands.
 */

const spec = characterSpecSchema.shape;
const presetField = z
  .enum(CHARACTER_PRESET_NAMES)
  .optional()
  .describe(
    'A person to start from; the other fields change it. ' +
      CHARACTER_PRESET_NAMES.map((n) => `${n}: ${CHARACTER_PRESETS[n].about}`).join(' '),
  );
const characterField = z
  .string()
  .min(1)
  .describe('The character: its name or id, or the id of one of its parts');

const SPEC_KEYS = Object.keys(spec) as (keyof CharacterSpec)[];

/** The spec fields of an operator's parameters over a preset's. */
function specOf(p: Record<string, unknown> & { preset?: CharacterPresetName }): CharacterSpec {
  const own = Object.fromEntries(
    SPEC_KEYS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]),
  ) as CharacterSpec;
  return p.preset ? mergeCharacterSpec(CHARACTER_PRESETS[p.preset].spec, own) : own;
}

const round = (v: number, digits = 3): number => Math.round(v * 10 ** digits) / 10 ** digits;

/** Who a character is, for a caller who does not see it. */
function facts(doc: SceneDoc, id: string) {
  const { meta, spec: s } = requireCharacter(doc, id);
  const d = resolveCharacter(s);
  const o = doc.getObject(meta.id)!;
  return {
    character: meta.id,
    name: meta.name,
    kind: d.kind,
    height_m: round(d.height),
    head_m: round(d.height / d.build.heads),
    location: o.location.map((x) => round(x)) as Vec3,
    wears: d.clothes.map((c) => `${c.item} ${c.color}`),
  };
}

function made(ctx: OperatorContext, r: CharacterObjects & { warnings?: string[] }) {
  setSelection(ctx, [r.character]);
  for (const w of r.warnings ?? []) ctx.report('WARNING', w);
  return {
    ...facts(ctx.doc, r.character),
    parts: r.parts,
    vertices: r.parts.reduce((a, p) => a + p.vertices, 0),
    ...(r.warnings?.length ? { warnings: r.warnings } : {}),
  };
}

export function registerCharacterOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'character.create',
      label: 'Create Character',
      description:
        'Make a film character: a person with a face, hands with fingers, hair and clothes, from a preset, from ' +
        'proportions and colours, or from both. It is an actor of the desk: desk.actor_pose, desk.actor_move, ' +
        'desk.actor_look_at, desk.actor_hold, blocking and shots work with it as with a mannequin. Returns the id, ' +
        'the name, the height and the parts.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        name: z.string().min(1).max(64).optional().describe('Name (default: the preset’s, or the kind)'),
        preset: presetField,
        ...spec,
        location: vec3.optional().describe('Where the feet stand, in metres (default: the 3D cursor)'),
        facing_deg: z
          .number()
          .min(-3600)
          .max(3600)
          .default(0)
          .describe('Heading in degrees about +Z: 0 faces the front (−Y), 90 faces +X'),
        pose: z.enum(HUMAN_POSES).default('stand').describe('Pose to start in'),
      }),
      execute(ctx, p) {
        const r = createCharacter(ctx.doc, specOf(p), {
          name: p.name ?? (p.preset ? CHARACTER_PRESETS[p.preset].label : undefined),
          location: (p.location ?? ctx.state.cursorLocation) as Vec3,
          facing_deg: p.facing_deg,
          pose: p.pose,
        });
        return made(ctx, r);
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'character.dress',
      label: 'Cast Character',
      description:
        'Turn an actor of the desk that is in the scene already into a film character: its mannequin goes, its ' +
        'object, keys, walks, looks, what it holds and the shots that name it stay. So a scene can be blocked with ' +
        'mannequins and cast later. Without a height it keeps the actor’s, and then every step still fits (a preset of ' +
        'another age than the actor brings its own height). On a film character: it becomes another one.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        actor: z.string().min(1).describe('The actor: its name or id, or the id of one of its parts'),
        preset: presetField,
        ...spec,
      }),
      execute(ctx, p) {
        return made(ctx, dressActor(ctx.doc, p.actor, specOf(p), p.height === undefined));
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'character.update',
      label: 'Change Character',
      description:
        'Change what a film character is made from: only the fields given change (build, hair and eyes field by ' +
        'field, clothes as a whole list). Its animation, its ids and what was changed on its materials by hand stay.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({ character: characterField, ...spec }),
      execute(ctx, p) {
        const changes = specOf(p);
        if (!Object.keys(changes).length)
          throw new OperatorError(
            `Nothing to change: give at least one of ${SPEC_KEYS.join(', ')}`,
            'INVALID_PARAMS',
          );
        return made(ctx, updateCharacter(ctx.doc, p.character, changes));
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'character.hands',
      label: 'Shape Hands',
      description:
        'Give the hands of a film character a shape: ' +
        `${HAND_SHAPE_NAMES.join(', ')}. With a frame it is keyed, blended in over blend_frames; without one it is ` +
        'the unkeyed pose. The poses of desk.actor_pose bring hand shapes of their own (point points, run makes ' +
        'fists): shape the hands after posing. A hand that holds a prop (desk.actor_hold) closes round it by itself.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        character: characterField,
        shape: z.enum(HAND_SHAPE_NAMES).describe('Shape of the hand'),
        side: z.enum(['left', 'right', 'both']).default('both').describe('Which hand'),
        amount: z.number().min(0).max(1).default(1).describe('0 relaxed … 1 the whole shape'),
        frame: z
          .number()
          .min(-CHARACTER_FRAME_LIMIT)
          .max(CHARACTER_FRAME_LIMIT)
          .optional()
          .describe('Scene frame at which the shape is reached (default: not keyed)'),
        blend_frames: z.number().int().min(0).max(1000).default(5).describe('Frames it takes to get there'),
        hold_frames: z
          .number()
          .int()
          .min(0)
          .max(100_000)
          .optional()
          .describe('Frames it is held before the keys that follow (default: until the next key)'),
      }),
      execute(ctx, p) {
        const r = shapeHands(ctx.doc, p.character, p.shape, p);
        for (const w of r.warnings) ctx.report('WARNING', w);
        const { meta } = requireCharacter(ctx.doc, p.character);
        return {
          character: meta.id,
          name: meta.name,
          shape: p.shape,
          side: p.side,
          frames: r.frames,
          ...(r.warnings.length ? { warnings: r.warnings } : {}),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'character.describe',
      label: 'Describe Character',
      description:
        'What a film character is made from (its spec), with every open field filled in, its parts, materials and ' +
        'bones. Without a character: the film characters of the scene, the actors that are still mannequins, and ' +
        'the presets.',
      category: 'Film',
      schema: z.object({
        character: characterField.optional().describe('The character (default: list what there is)'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        if (!p.character) {
          const actors = doc
            .listObjects()
            .filter((o) => o.type === 'ARMATURE' && o.custom_props?.[DESK_PROPS.role] === 'actor');
          const film = actors.filter((o) => typeof o.custom_props?.[FILM_CHARACTER_PROP] === 'string');
          return {
            characters: film.map((o) => facts(doc, o.id)),
            mannequins: actors
              .filter((o) => !film.includes(o))
              .map((o) => ({ actor: o.id, name: o.name, kind: String(o.custom_props?.[DESK_PROPS.kind]) })),
            presets: CHARACTER_PRESET_NAMES.map((n) => ({
              preset: n,
              name: CHARACTER_PRESETS[n].label,
              about: CHARACTER_PRESETS[n].about,
            })),
          };
        }
        const { meta, spec: s } = requireCharacter(doc, p.character);
        const design = resolveCharacter(s);
        const materials = new Map<string, string>();
        const parts = [...characterParts(doc, meta.id)].map(([part, id]) => {
          const o = doc.getObject(id)!;
          for (const m of o.material_slots) if (m) materials.set(m, doc.getMaterial(m)?.name ?? '');
          return { part, id, vertices: doc.meshCounts(o.data ?? '')?.vertices ?? 0 };
        });
        return {
          ...facts(doc, meta.id),
          spec: s,
          resolved: {
            build: design.build,
            skin: design.skin,
            hair: design.hair,
            eyes: design.eyes,
            clothes: design.clothes,
            detail: design.detail,
          },
          parts,
          materials: [...materials].map(([id, name]) => ({ id, name })),
          bones: doc.getArmature(meta.armature)?.bones.map((b) => b.name) ?? [],
          poses: [...HUMAN_POSES],
          hand_shapes: HAND_SHAPE_NAMES,
        };
      },
    }),
  );
}
