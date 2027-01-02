import { z } from 'zod';
import { CHARACTER_FRAME_LIMIT } from './costs';
import type { HumanoidKind } from '../desk/characters/mannequin';
import { HUMAN_POSES, HUMANOID_KINDS } from '../desk/characters/types';
import { DESK_PROPS, FILM_CHARACTER_PROP } from '../desk/props';
import { getShots } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import type { Vec3 } from '../math/types';
import { OperatorError, type OperatorContext } from '../operators/context';
import { pollObjectMode, setSelection, vec3 } from '../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import {
  createCharacter,
  dressActor,
  requireCharacter,
  requireFigure,
  shapeHands,
  updateCharacter,
  type CharacterObjects,
} from './character';
import { describedCharacterSpec } from './described';
import { EXPRESSIONS, EXPRESSION_NAMES, FACE_CONTROLS, FACE_CONTROL_NAMES } from './face-controls';
import { faceEvents } from './face-curves';
import { registerFaceOperators } from './face-operators';
import { registerTears } from './tears';
import { eventEnd, type FaceEvent } from './face-track';
import { HAND_SHAPE_NAMES } from './hand-shape';
import { READY_OUTFITS } from './ready-outfits';
import { characterFromModel, modelFigures } from './model';
import { faceCan } from './model-face';
import { habitSchema } from './habit-spec';
import { readModelRecord } from './model-record';
import { characterParts } from './parts';
import { CHARACTER_PRESETS, CHARACTER_PRESET_NAMES, type CharacterPresetName } from './presets';
import { randomCharacterSpec } from './random';
import {
  changeOutfits,
  clothesNamed,
  dropOutfit,
  meantToWear,
  outfitNamed,
  renameOutfit,
  requireOutfit,
  setOutfit,
} from './outfits';
import { whereWorn } from './wears';
import {
  characterOutfitSchema,
  characterSpecSchema,
  mergeCharacterSpec,
  outfitKey,
  outfitNameSchema,
  resolveCharacter,
  type CharacterClothes,
  type CharacterSpec,
} from './spec';
import { outfitsOf, showOutfit, shownOutfit, USUAL_OUTFIT } from './worn';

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
function specOf(
  p: Record<string, unknown> & { preset?: CharacterPresetName; about?: string; name?: string; seed?: number },
): CharacterSpec {
  const own = Object.fromEntries(
    SPEC_KEYS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]),
  ) as CharacterSpec;
  const base = p.preset && CHARACTER_PRESETS[p.preset].spec;
  if (p.about)
    return mergeCharacterSpec(
      describedCharacterSpec(p.about, { kind: own.kind, name: p.name, seed: p.seed, base }),
      own,
    );
  return base ? mergeCharacterSpec(base, own) : own;
}

const round = (v: number, digits = 3): number => Math.round(v * 10 ** digits) / 10 ** digits;

/** Who a character is, for a caller who does not see it. */
function facts(doc: SceneDoc, id: string) {
  const { meta, shape } = requireFigure(doc, id);
  const d = shape.design;
  const model = readModelRecord(meta.film);
  const spec = outfitsOf(doc, meta.id).length ? requireCharacter(doc, id).spec : null;
  return {
    character: meta.id,
    name: meta.name,
    kind: d.kind,
    height_m: round(d.height),
    head_m: round(shape.skeleton.marks.headH),
    location: doc.getObject(meta.id)!.location.map((x) => round(x)) as Vec3,
    ...(model ? { model: model.of } : { wears: d.clothes.map((c) => `${c.item} ${c.color}`) }),
    ...(spec && {
      outfits: wardrobeFacts(doc, meta.id, spec).slice(1),
      in_the_scene: shownOutfit(doc, meta.id),
    }),
  };
}

/** Of the outfits of a character one alone: what garments may go over. */
const only = (spec: CharacterSpec, name: string): CharacterSpec['outfits'] =>
  spec.outfits?.[name] ? { [name]: spec.outfits[name] } : undefined;

const pieces = (clothes: readonly CharacterClothes[]): string[] =>
  clothes.map((c) => [c.item, c.color, c.pattern !== 'plain' && c.pattern].filter(Boolean).join(' '));

/** What a character has to wear, and where the film shows which. */
function wardrobeFacts(doc: SceneDoc, id: string, spec: CharacterSpec) {
  const outfit = (name: string) => {
    const at = whereWorn(doc, id, name);
    return {
      outfit: name,
      wears: pieces(name === USUAL_OUTFIT ? resolveCharacter(spec).clothes : clothesNamed(spec, name)),
      ...(spec.outfits?.[name]?.hair ? { hair: spec.outfits[name].hair } : {}),
      ...(at.scenes.length ? { in_scenes: at.scenes } : {}),
      ...(at.shots.length ? { in_shots: at.shots.map((s) => shotName(doc, s)) } : {}),
    };
  };
  return [USUAL_OUTFIT, ...Object.keys(spec.outfits ?? {})].map(outfit);
}
const shotName = (doc: SceneDoc, id: string): string => getShots(doc).find((s) => s.id === id)?.name ?? id;

/** What an event of a face is, in a line. */
function eventFacts(doc: SceneDoc, e: FaceEvent) {
  const end = eventEnd(e);
  const base = {
    kind: e.type,
    frame: e.frame,
    ...(Number.isFinite(end) && end > e.frame ? { to: end } : {}),
  };
  switch (e.type) {
    case 'expression':
      return { ...base, expression: e.name, amount: e.amount };
    case 'key':
      return { ...base, controls: e.values };
    case 'speech':
      return {
        ...base,
        shapes: e.cues.length,
        ...(e.sound ? { sound: doc.getSound(e.sound)?.name ?? e.sound } : {}),
      };
    case 'idle':
      return { ...base, seed: e.seed };
    default:
      return base;
  }
}

/** The most events character.describe lists. */
const LISTED_EVENTS = 200;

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
        about: z
          .string()
          .max(400)
          .optional()
          .describe(
            'Who it is, as a script says it: "a bearded man in a thick grey coat". Age, build, hair, beard, trade, ' +
              'clothes and their colours are read from it; what it leaves open is chosen by the name, always the ' +
              'same for the same one, with each `seed` another one. The other fields count over it',
          ),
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
      id: 'character.random',
      label: 'Random Character',
      description:
        'Make a film character left to chance: build, face, hair and clothes that go together, for passers-by, a ' +
        'crowd or an idea to begin with. The same seed and kind give the same person. Returns the id, the name and ' +
        'the spec, which character.update changes and character.create takes.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        seed: z
          .number()
          .int()
          .min(0)
          .max(999_999_999)
          .default(1)
          .describe('Which person: every seed another one'),
        kind: spec.kind.describe('Age and sex (default: by chance)'),
        detail: spec.detail,
        name: z.string().min(1).max(64).optional().describe('Name (default: the kind)'),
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
        const chosen = randomCharacterSpec(p.seed, p.kind);
        if (p.detail !== undefined) chosen.detail = p.detail;
        const r = createCharacter(ctx.doc, chosen, {
          name: p.name,
          location: (p.location ?? ctx.state.cursorLocation) as Vec3,
          facing_deg: p.facing_deg,
          pose: p.pose,
        });
        return { ...made(ctx, r), spec: chosen };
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
        'field, clothes as a whole list, outfits by their names, null takes one away). Its animation, its ids and ' +
        'what was done to its meshes and materials by hand stay.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        character: characterField,
        ...spec,
        outfits: z
          .record(outfitNameSchema, characterOutfitSchema.nullable())
          .optional()
          .describe('Outfits to change or to add, by their names; null takes one away. The others stay'),
      }),
      execute(ctx, { outfits, ...p }) {
        const changes = specOf(p);
        if (!Object.keys(changes).length && !outfits)
          throw new OperatorError(
            `Nothing to change: give at least one of ${SPEC_KEYS.join(', ')}`,
            'INVALID_PARAMS',
          );
        return made(
          ctx,
          outfits
            ? changeOutfits(ctx.doc, p.character, outfits, changes)
            : updateCharacter(ctx.doc, p.character, changes),
        );
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'character.outfit',
      label: 'Outfit',
      description:
        'Give a film character another outfit beside the clothes it wears as a rule, from words as a script has them ' +
        'or piece by piece: pyjamas for the night, a coat for the storm. It stays one person with one face, one ' +
        'skeleton and one set of keys; film.costume says in which scenes and shots it is worn (and makes outfits ' +
        'from words itself). The same name again changes an outfit. Only with the character: what it has to wear, and where.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        character: characterField,
        name: outfitNameSchema
          .optional()
          .describe(
            `What scenes call the outfit (default: its words). '${USUAL_OUTFIT}' are the clothes it wears as a rule, which ` +
              'character.update changes',
          ),
        words: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .optional()
          .describe(
            'The outfit as a script says it: "striped pyjamas", "a red coat and boots", "without her hat". Whole ones: ' +
              `${READY_OUTFITS.map((o) => o.name).join(', ')}, or the clothes of a trade ("a sailor"). Single garments ` +
              'go over `over`',
          ),
        over: outfitNameSchema
          .default(USUAL_OUTFIT)
          .describe('What the single garments of `words` go over: an outfit it has, or the usual clothes'),
        clothes: characterOutfitSchema.shape.clothes
          .optional()
          .describe('Instead of words: everything that is worn, one item for each part of the body'),
        hair: characterOutfitSchema.shape.hair,
        show: z
          .boolean()
          .default(false)
          .describe(
            'Have it on in the scene itself too, to see it there; shots of the film go by film.costume',
          ),
        rename: outfitNameSchema.optional().describe('Another name for the outfit `name`'),
        remove: z
          .boolean()
          .default(false)
          .describe('Take the outfit `name` away: where it was worn it is the usual clothes again'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const { meta, spec: was } = requireCharacter(doc, p.character);
        const told = (r?: { warnings: string[] }, outfit?: string) => {
          for (const w of r?.warnings ?? []) ctx.report('WARNING', w);
          const { spec: now } = requireCharacter(doc, meta.id);
          return {
            character: meta.id,
            name: meta.name,
            ...(outfit === undefined ? {} : { outfit }),
            outfits: wardrobeFacts(doc, meta.id, now),
            in_the_scene: shownOutfit(doc, meta.id),
            ...(r?.warnings.length ? { warnings: r.warnings } : {}),
          };
        };
        const makes = p.words !== undefined || p.clothes !== undefined || p.hair !== undefined;
        if (p.words !== undefined && p.clothes)
          throw new OperatorError('Give words or clothes, not both', 'INVALID_PARAMS');
        if ([makes, p.remove, p.rename !== undefined].filter(Boolean).length > 1)
          throw new OperatorError(
            'One thing at a time: a new outfit (words or clothes), `rename` or `remove`',
            'INVALID_PARAMS',
          );
        const usual = p.name !== undefined && outfitKey(p.name) === USUAL_OUTFIT;
        if (usual && (makes || p.remove || p.rename !== undefined))
          throw new OperatorError(
            `'${USUAL_OUTFIT}' are the clothes '${meta.name}' wears as a rule: character.update {clothes} changes them`,
            'INVALID_PARAMS',
          );
        if (p.rename !== undefined || p.remove) {
          if (p.name === undefined)
            throw new OperatorError('Say which outfit: give its `name`', 'INVALID_PARAMS');
          return p.remove
            ? told(dropOutfit(doc, meta.id, p.name))
            : told(renameOutfit(doc, meta.id, p.name, p.rename!), p.rename!);
        }
        if (!makes) {
          if (p.name === undefined) return told();
          const name = usual ? USUAL_OUTFIT : requireOutfit(was, meta.name, p.name);
          if (p.show) showOutfit(doc, meta.id, name);
          return told(undefined, name);
        }
        const over =
          outfitKey(p.over) === USUAL_OUTFIT ? USUAL_OUTFIT : requireOutfit(was, meta.name, p.over);
        // (words that mean an outfit it has already are read anew when they are to change one)
        const others = p.name === undefined ? was : { ...was, outfits: only(was, over) };
        const meant = p.words === undefined ? null : meantToWear(others, meta.name, p.words, over);
        const has = p.name === undefined ? null : outfitNamed(was, p.name);
        const from = meant?.name ?? has ?? USUAL_OUTFIT;
        const made = meant?.make ?? {
          clothes: p.clothes ?? clothesNamed(was, from),
          hair: was.outfits?.[from]?.hair,
        };
        const name = has ?? p.name ?? meant?.name;
        if (name === undefined)
          throw new OperatorError('Give the outfit a `name`: what scenes call it', 'INVALID_PARAMS');
        const hair = p.hair ?? made.hair;
        if (meant?.lacks.length)
          ctx.report('WARNING', `Left out, the wardrobe has none: ${meant.lacks.join(', ')}`);
        if (p.name === undefined && meant && !meant.make) {
          if (p.show) showOutfit(doc, meta.id, meant.name);
          return told(undefined, meant.name);
        }
        const r = setOutfit(doc, meta.id, name, { clothes: made.clothes, ...(hair && { hair }) });
        if (p.show) showOutfit(doc, meta.id, name);
        setSelection(ctx, [meta.id]);
        return told(r, name);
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
        const { meta } = requireFigure(ctx.doc, p.character);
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
      id: 'character.from_model',
      label: 'Character from Model',
      description:
        'Let a figure modelled and rigged in another program act in the film: an imported armature with its meshes ' +
        "(import_model with rigs: true, or any FBX) gets the film's skeleton, laid through its own joints, and " +
        'becomes an actor like every other: it walks, sits, looks, holds, plays clips and the script, smiles and ' +
        'talks. Its meshes, materials and textures stay. Bones and blend shapes are known by the names of Mixamo, ' +
        'Ready Player Me, VRM, VRoid, Character Creator, Unreal, Unity, Biped and ARKit; name others with `bones` ' +
        'and `face`. With `actor` it takes the place of an actor that is blocked already, whose keys and shots ' +
        'stay. Returns the character, its height, the bones of its own that swing, and what its face can and ' +
        'cannot do.',
      category: 'Film',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        model: z
          .string()
          .min(1)
          .describe('The imported model: its armature, one of its meshes, or the object they hang under'),
        actor: z
          .string()
          .min(1)
          .optional()
          .describe(
            'An actor of the scene, mannequin or character, that becomes this model and keeps its keys, walks, ' +
              'holds and shots (default: a new actor)',
          ),
        name: z.string().min(1).max(64).optional().describe("Name of the character (default: the model's)"),
        kind: z
          .enum(HUMANOID_KINDS as unknown as [HumanoidKind, ...HumanoidKind[]])
          .optional()
          .describe('Whose postures it has (default: by its height)'),
        height: z
          .number()
          .min(0.2)
          .max(10)
          .optional()
          .describe(
            "Height in metres (default: the model's own, or that of the actor it takes the place of)",
          ),
        bones: z
          .record(z.string(), z.string())
          .optional()
          .describe(
            'Bones whose names say nothing, slot → bone: {"hips": "Root_M", "hand.L": "Wrist_L"}. Slots: hips, ' +
              'spine, chest, neck, head, and with .L or .R shoulder, upper_arm, forearm, hand, thigh, shin, foot, ' +
              'toe, and of the fingers thumb.1.L … pinky.3.R',
          ),
        face: z
          .record(z.string(), z.string())
          .optional()
          .describe(
            'The same for blend shapes, control → shape: {"blink.L": "shape_07", "jawOpen": "shape_12"}. ' +
              "character.describe lists the controls; ARKit's names do as well ('eyeLookUpLeft')",
          ),
        location: vec3
          .optional()
          .describe('Where the feet stand, in metres (default: where the model stands)'),
        facing_deg: z
          .number()
          .min(-3600)
          .max(3600)
          .optional()
          .describe(
            'Heading in degrees about +Z: 0 faces the front (−Y), 90 faces +X (default: as the model stands)',
          ),
        pose: z.enum(HUMAN_POSES).default('stand').describe('Pose to start in'),
        habit: habitSchema.optional(),
      }),
      execute(ctx, p) {
        const r = characterFromModel(ctx.doc, { ...p, location: p.location as Vec3 | undefined });
        return {
          ...made(ctx, r),
          ...(r.own_bones.length ? { own_bones: r.own_bones } : {}),
          ...(r.swings.length ? { swings: r.swings } : {}),
          face: r.face,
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
        'bones, what its face does over time, the expressions and the controls of a face. Without a character: the film characters of the scene, the actors that are still mannequins, the ' +
        'imported figures that character.from_model can make actors of, and the presets.',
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
            models: modelFigures(doc).map(({ id, name, lacks }) => ({
              model: id,
              name,
              ...(lacks.length ? { bones_not_found: lacks } : {}),
            })),
            presets: CHARACTER_PRESET_NAMES.map((n) => ({
              preset: n,
              name: CHARACTER_PRESETS[n].label,
              about: CHARACTER_PRESETS[n].about,
            })),
          };
        }
        const { meta, shape } = requireFigure(doc, p.character);
        const model = readModelRecord(meta.film);
        const events = faceEvents(doc.getObject(meta.id)).sort((a, b) => a.frame - b.frame);
        const materials = new Map<string, string>();
        const parts = [...characterParts(doc, meta.id)].map(([part, id]) => {
          const o = doc.getObject(id)!;
          for (const m of o.material_slots) if (m) materials.set(m, doc.getMaterial(m)?.name ?? '');
          return { part, id, vertices: doc.meshCounts(o.data ?? '')?.vertices ?? 0 };
        });
        const madeOf = () => {
          const { spec: s } = requireCharacter(doc, meta.id);
          const design = resolveCharacter(s);
          const { build, skin, hair, eyes, face, clothes, detail } = design;
          return { spec: s, resolved: { build, skin, hair, eyes, face, clothes, detail } };
        };
        return {
          ...facts(doc, meta.id),
          ...(model ? {} : madeOf()),
          parts,
          materials: [...materials].map(([id, name]) => ({ id, name })),
          bones: doc.getArmature(meta.armature)?.bones.map((b) => b.name) ?? [],
          poses: [...HUMAN_POSES],
          hand_shapes: HAND_SHAPE_NAMES,
          face: {
            events: events.slice(0, LISTED_EVENTS).map((e) => eventFacts(doc, e)),
            ...(events.length > LISTED_EVENTS ? { more_events: events.length - LISTED_EVENTS } : {}),
            expressions: Object.fromEntries(EXPRESSION_NAMES.map((n) => [n, EXPRESSIONS[n].about])),
            controls: Object.fromEntries(FACE_CONTROL_NAMES.map((n) => [n, FACE_CONTROLS[n].about])),
            ...(model ? { lacks: faceCan(shape.skeleton.face, model.face).lacks } : {}),
          },
        };
      },
    }),
  );
  registerFaceOperators(reg);
  registerTears(reg);
}
