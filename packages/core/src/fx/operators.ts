import { z } from 'zod';
import type { Vec3 } from '../math/types';
import type { ObjectData, ParticleSystemData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { FALLING } from '../eval/ground';
import { letFall } from '../sets/weather';
import { isFilm } from '../sets/space';
import { SceneEvaluator } from '../eval/evaluate';
import { ownScenes } from '../eval/shot-scene';
import { OperatorError, type OperatorContext } from '../operators/context';
import { setSelection, vec3 } from '../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { newId } from '../util/id';
import {
  EFFECT_OPTION_DEFAULTS,
  effectOptions,
  effectPreset,
  planParticles,
  removeEffect,
  topOf,
  turnTowards,
  writeEffect,
  type EffectOptions,
  type WrittenEffect,
} from './effects';
import { matrixScale } from './emitter';
import {
  firstFrameOf,
  homeOf,
  keepToScenes,
  moveHome,
  sceneField,
  scenesNamed,
  setAround,
  setField,
} from './home';
import { effectBounds } from './seen';
import { EFFECT_PRESETS, EFFECT_PRESET_NAMES, type EffectPreset, type EffectPresetName } from './presets';
import { EMITTER_DEFAULTS, EmitterPatchSchema, emitterChanges, type EmitterPatch } from './settings';
import { emittersOf, storedEmitterSettings } from './tracks';
import { oceanOf } from './water/float';
import { isEnergy, registerEnergyOperators, removeEnergy } from './energy/operators';
import { describeCrowd, registerCrowdOperator, removeCrowd } from './crowd/operators';
import { crowdOf } from './crowd/data';
import { registerClothOperators, removeCloth } from './cloth/operators';
import { registerRopeOperators } from './cloth/rope-operators';
import { piecesOf, registerShatterOperator, removeShatter } from './shatter/operators';
import { registerWaterOperators, removeWater } from './water/operators';
import { describeSwarm, registerSwarmOperator, removeSwarm } from './swarm-operator';
import { registerFootprints } from './footprints';
import { registerPaneDrops } from './pane-drops';
import { registerWindOperator } from './wind-operator';
import { MAX_EMITTER_PARTICLES, MAX_SCENE_PARTICLES } from './types';

/*
 * Operators of effects:
 *
 *   fx.add        an effect by name (rain, campfire, explosion …) at a place or on an object
 *   fx.update     changes an effect: when, how much, which colour, where, single settings of its emitters
 *   fx.remove     removes effects with their lights
 *   fx.describe   the presets, the effects of the scene, or what one shows at a frame (read-only)
 *   fx.emitter    an emitter of one's own on any object
 */

const presetList = EFFECT_PRESET_NAMES.map((n) => `${n} (${EFFECT_PRESETS[n].kind})`).join(', ');

const colour = z
  .tuple([z.number().min(0).max(10), z.number().min(0).max(10), z.number().min(0).max(10)])
  .describe(
    'Scene-linear rgb instead of its own colour: of the flames and their light, the smoke, the glints, the drops',
  );

const emitterPatches = z
  .record(z.string().min(1).max(100), EmitterPatchSchema.nullable())
  .describe(
    "Single settings of its emitters by the emitter's name, over the preset's (fx.describe lists both), e.g. " +
      '{"Flames": {"size": 0.3}}; null takes back what was changed; a new name adds an emitter',
  );

/** What fx.add and fx.update have in common. */
const optionFields = {
  frame: z
    .number()
    .min(-1e6)
    .max(1e6)
    .nullable()
    .optional()
    .describe(
      'Scene frame at which it starts or, for ONCE effects, happens (default: the current frame). null: effects ' +
        'ON and AROUND have always been running, so that smoke is in the air at once (their default)',
    ),
  length: z
    .number()
    .min(1)
    .max(1e6)
    .nullable()
    .optional()
    .describe('Frames it goes on for, from `frame` (null: without end). ONCE effects end by themselves'),
  intensity: z
    .number()
    .min(0.1)
    .max(5)
    .optional()
    .describe('How much of it: 0.3 a drizzle, 1 as described, 3 very dense. The size is `scale`'),
  color: colour.nullable().optional(),
  seed: z.number().int().min(-1e9).max(1e9).optional().describe('Another seed, another variation'),
  area: z
    .tuple([z.number().min(0.05).max(500), z.number().min(0.05).max(500)])
    .nullable()
    .optional()
    .describe('Width and depth in metres, for the presets that cover an area (fire, waterfall_mist)'),
  wind: vec3
    .nullable()
    .optional()
    .describe('Wind in m/s, world axes: [3, 0, 0] slants rain and bends smoke to +X; 10 is a storm'),
  light: z.boolean().optional().describe('Whether it brings its light along, if it has one (default true)'),
  direction: vec3
    .optional()
    .describe(
      "Where it points (thruster, exhaust, sparks, portal, speed_lines), world axes, or the object's when it is " +
        'attached to one',
    ),
  emitters: emitterPatches.optional(),
};

const effectRef = z.string().min(1).max(200).describe('The effect: id or name of the object that carries it');

function resolveEffect(ctx: OperatorContext, ref: string): ObjectData {
  const o = ctx.doc.resolveObject(ref);
  if (!o) {
    const names = ctx.doc.listObjects().filter((x) => x.effect);
    throw new OperatorError(
      `There is no object '${ref}' (effects: ${names.map((x) => `'${x.name}'`).join(', ') || 'none'})`,
      'NOT_FOUND',
    );
  }
  if (!o.effect)
    throw new OperatorError(
      `'${o.name}' is not an effect made by fx.add` +
        (emittersOf(o).length ? '; change its emitters with fx.emitter' : ''),
      'INVALID_PARAMS',
    );
  return o;
}

const rounded = (v: readonly number[]): number[] => v.map((x) => Math.round(x * 1000) / 1000);

const setNameOf = (doc: SceneDoc, o: ObjectData): string | null => {
  const id = setAround(doc, o.collection);
  return id && (doc.getCollection(id)?.name ?? null);
};

/** What an operator says of an effect it made. */
function report(doc: SceneDoc, id: string, preset: EffectPreset, w: WrittenEffect, warnings: string[]) {
  const o = doc.getObject(id)!;
  const M = doc.worldMatrix(id);
  const n = planParticles(w.plan.emitters);
  if (n > MAX_SCENE_PARTICLES)
    warnings.push(
      `It asks for ${n} particles at once; a scene draws ${MAX_SCENE_PARTICLES} at most: lower intensity`,
    );
  else if (n > 60_000)
    warnings.push(`It has up to ${n} particles at once: every frame takes noticeably longer`);
  return {
    effect: id,
    name: o.name,
    preset: o.effect!.preset,
    kind: preset.kind,
    ...(preset.kind !== 'AROUND' && { location: rounded([M[12], M[13], M[14]]) }),
    scale: rounded([w.plan.scale])[0],
    size: preset.size + (Math.abs(w.plan.scale - 1) > 0.01 ? ` (times ${rounded([w.plan.scale])[0]})` : ''),
    set: setNameOf(doc, o),
    ...(ownScenes(o) && { scenes: ownScenes(o) }),
    frames: w.plan.frames,
    emitters: w.systems.map((s) => s.name),
    most_particles: n,
    ...(w.light && { light: w.light }),
    warnings,
  };
}

function notes(ctx: OperatorContext, preset: EffectPreset, name: string, o: EffectOptions): string[] {
  const out: string[] = [];
  const scene = ctx.doc.getScene();
  if (o.area && !preset.area) out.push(`'${name}' has no area: use scale`);
  if (preset.kind === 'ONCE') {
    if (o.length !== null) out.push(`'${name}' happens once: length changes nothing`);
    if (o.frame !== null && (o.frame < scene.frame_start || o.frame > scene.frame_end))
      out.push(`Frame ${o.frame} lies outside the scene's frames ${scene.frame_start} to ${scene.frame_end}`);
  }
  if (ctx.doc.getRender().engine === 'PATHTRACER')
    out.push('The path tracer does not draw soft particles: render with the engine RASTER');
  return out;
}

/** The way speed lines come by themselves: towards the camera. */
function towardsCamera(ctx: OperatorContext, ref: string | undefined): Vec3 | undefined {
  const id = ref ?? ctx.doc.getScene().camera;
  const camera = id ? ctx.doc.resolveObject(id) : null;
  if (ref && camera?.type !== 'CAMERA') throw new OperatorError(`There is no camera '${ref}'`, 'NOT_FOUND');
  if (!camera) return undefined;
  const M = ctx.doc.worldMatrix(camera.id);
  return [M[8], M[9], M[10]];
}

/** Points an effect AROUND: its drift itself turns, the object that carries it does not matter. */
function aim(
  name: EffectPresetName,
  emitters: Record<string, Record<string, unknown>>,
  direction: Vec3,
): Record<string, Record<string, unknown>> {
  const l = Math.hypot(...direction) || 1;
  const out = { ...emitters };
  const { emitters: own } = EFFECT_PRESETS[name].build({
    frame: null,
    length: null,
    fps: 24,
    slow: 1,
    intensity: 1,
    color: null,
    area: [1, 1],
    ground: 0,
  });
  for (const [k, e] of Object.entries(own)) {
    const speed = Math.hypot(...(e.velocity ?? [0, 0, 0]));
    if (speed > 0) out[k] = { ...out[k], velocity: rounded(direction.map((d) => (d / l) * speed)) };
  }
  return out;
}

/** `changed` with the settings of `patches` laid over it. */
function mergeEmitters(
  changed: Record<string, Record<string, unknown>>,
  patches: Record<string, EmitterPatch | null> | undefined,
): Record<string, Record<string, unknown>> {
  const out = { ...changed };
  for (const [name, patch] of Object.entries(patches ?? {})) {
    if (patch === null) delete out[name];
    else out[name] = { ...out[name], ...patch };
  }
  return out;
}

/** World boxes and numbers of what the emitters of `id` show at a frame. */
function seenAt(doc: SceneDoc, id: string, frame: number) {
  const scene = new SceneEvaluator(doc).evaluate(frame, { forRender: true });
  const drawn: Record<string, number> = {};
  const nameOf = new Map(emittersOf(doc.getObject(id)!).map((p) => [`${id}:${p.id}`, p.name]));
  for (const b of scene.sprites) {
    if (b.ownerId !== id) continue;
    drawn[nameOf.get(b.id) ?? b.id] = b.count;
  }
  for (const i of scene.instances) {
    if (i.ownerId !== id || !i.particle) continue;
    const name = nameOf.get(i.id.slice(0, i.id.lastIndexOf(':'))) ?? 'objects';
    drawn[name] = (drawn[name] ?? 0) + 1;
  }
  const all = effectBounds(scene, id);
  return {
    frame,
    particles: drawn,
    bounds: all && { min: rounded(all.min), max: rounded(all.max) },
    problems: scene.errors.filter((e) => e.source === `fx:${id}`).map((e) => e.message),
  };
}

export function registerFxOperators(reg: OperatorRegistry): void {
  registerWaterOperators(reg);
  registerClothOperators(reg);
  registerRopeOperators(reg);
  registerShatterOperator(reg);
  registerWindOperator(reg);
  registerPaneDrops(reg);
  registerFootprints(reg);
  registerSwarmOperator(reg);
  registerCrowdOperator(reg);
  registerEnergyOperators(reg);
  reg.register(
    defineOperator({
      id: 'fx.add',
      label: 'Add Effect',
      description:
        'Adds an effect that plays by itself: ' +
        `${presetList}. ` +
        'ONCE happens at `frame`; ON runs always, or from `frame` for `length`; AROUND fills the air wherever a ' +
        'camera is, and keeps out of roofs and rooms (rain, snow); `scene` keeps it to one scene of the film. It is an empty with emitters ' +
        '(fx.describe {preset} tells its size and emitters), with a flickering light where light belongs to it: ' +
        'move, animate, parent and hide it like any object. Seen in the renderer RASTER and in the viewport. ' +
        'Returns its id, place, size, first and last frame, emitters, light and warnings.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        preset: z.enum(EFFECT_PRESET_NAMES).describe('Which effect'),
        name: z.string().min(1).max(100).optional().describe('Name of the object that carries it'),
        location: vec3
          .optional()
          .describe(
            'Where, world metres (default the origin; no meaning for AROUND). With `object`: metres from the ' +
              "anchor, along the object's axes",
          ),
        object: z
          .string()
          .optional()
          .describe('Object it is attached to and moves with (id or name): a torch, a car, a cup'),
        bone: z
          .string()
          .optional()
          .describe('With `object` an armature: the bone it is attached to, at its tail'),
        anchor: z
          .enum(['AUTO', 'ORIGIN', 'TOP'])
          .default('AUTO')
          .describe("With `object`: at its origin or on top of its mesh (AUTO: what suits, a chimney's top)"),
        surface: z
          .boolean()
          .default(false)
          .describe(
            'With `object`: from its whole surface, also a moving character’s (fire, campfire, steam, magic_sparkles)',
          ),
        camera: z
          .string()
          .optional()
          .describe(
            'speed_lines: the camera they rush towards (default: the active one); or give `direction`',
          ),
        scale: z
          .number()
          .min(0.01)
          .max(200)
          .default(1)
          .describe('Size: 3 is three times as large and slower, as large things are; 1 as described'),
        set: setField,
        scene: sceneField,
        wets: z
          .boolean()
          .default(true)
          .describe(
            'rain, downpour, snow, blizzard in a film: what stands under the open sky gets wet, or is snowed in, with the time (world.ground_set)',
          ),
        ...optionFields,
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const preset: EffectPreset = EFFECT_PRESETS[p.preset];
        const warnings: string[] = [];
        const scenes = scenesNamed(doc, p.scene);
        const now = Math.round(firstFrameOf(doc, scenes) ?? ctx.state.frame);
        const parent = p.object ? doc.resolveObject(p.object) : null;
        if (p.object && !parent) throw new OperatorError(`There is no object '${p.object}'`, 'NOT_FOUND');
        if ((p.bone || p.surface) && !parent)
          throw new OperatorError(`${p.bone ? 'bone' : 'surface'} needs \`object\``, 'INVALID_PARAMS');
        if (p.bone) {
          const bones = parent!.type === 'ARMATURE' ? (doc.getArmature(parent!.data!)?.bones ?? []) : [];
          if (!bones.some((b) => b.name === p.bone))
            throw new OperatorError(
              `'${parent!.name}' has no bone '${p.bone}'` +
                (bones.length
                  ? ` (${bones
                      .slice(0, 40)
                      .map((b) => b.name)
                      .join(', ')})`
                  : ': it is no armature'),
              'NOT_FOUND',
            );
        }
        if (p.surface) {
          if (!preset.surface)
            throw new OperatorError(
              `'${p.preset}' cannot cover a surface; these can: ` +
                EFFECT_PRESET_NAMES.filter((n) => 'surface' in EFFECT_PRESETS[n]).join(', '),
              'INVALID_PARAMS',
            );
          if (parent!.type !== 'MESH' || !parent!.data)
            throw new OperatorError(`'${parent!.name}' has no mesh to cover`, 'INVALID_PARAMS');
        }
        if (parent && preset.kind === 'AROUND')
          warnings.push(`'${p.preset}' is all around the camera: attaching it changes nothing`);

        const o: EffectOptions = {
          ...EFFECT_OPTION_DEFAULTS,
          frame: p.frame !== undefined ? p.frame : preset.kind === 'ONCE' || p.length ? now : null,
          length: p.length ?? null,
          intensity: p.intensity ?? 1,
          color: p.color ?? null,
          seed: p.seed ?? 0,
          area: p.area ?? null,
          wind: p.wind ?? null,
          light: p.light ?? true,
          surface: p.surface ? parent!.id : null,
        };
        if (preset.kind === 'ONCE' || o.length !== null) o.frame ??= now;

        let changed = mergeEmitters({}, p.emitters);
        const direction =
          p.direction ?? (p.preset === 'speed_lines' ? towardsCamera(ctx, p.camera) : preset.direction);
        if (preset.kind === 'AROUND' && direction)
          changed = mergeEmitters(aim(p.preset, {}, direction), p.emitters);
        // under a scaled object it keeps the size asked for
        const s = parent ? matrixScale(doc.worldMatrix(parent.id)) || 1 : 1;
        const at = p.location ?? [0, 0, 0];
        const top =
          parent && !p.surface && (p.anchor === 'TOP' || (p.anchor === 'AUTO' && preset.anchor === 'TOP'))
            ? topOf(doc, parent.id)
            : [0, 0, 0];
        const home = homeOf(doc, p.set, {
          at: preset.kind === 'AROUND' ? null : at,
          frame: o.frame ?? now,
          object: parent,
          scenes,
        });
        warnings.push(...home.warnings);
        const root = doc.addObject({
          type: 'EMPTY',
          name: p.name ?? preset.label,
          ...(home.collection && { collection: home.collection }),
          ...(parent && {
            parent: parent.id,
            ...(p.bone && { parent_type: 'BONE' as const, parent_bone: p.bone }),
          }),
          location: [top[0] + at[0] / s, top[1] + at[1] / s, top[2] + at[2] / s],
          rotation_euler: direction && preset.kind !== 'AROUND' ? turnTowards(direction) : [0, 0, 0],
          scale: [p.scale / s, p.scale / s, p.scale / s],
          empty_display_type: 'SPHERE',
          empty_display_size: 0.2,
        });
        keepToScenes(doc, root, scenes);
        const w = writeEffect(doc, root, { preset: p.preset, options: { ...o }, emitters: changed });
        if (p.wets && Object.hasOwn(FALLING, p.preset) && isFilm(doc)) letFall(doc, scenes, true);
        setSelection(ctx, [root]);
        warnings.push(...notes(ctx, preset, p.preset, o));
        return report(doc, root, preset, w, warnings);
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'fx.update',
      label: 'Change Effect',
      description:
        'Changes an effect made by fx.add; what is not given stays. Its emitters and its light are made again from ' +
        'the preset, with the settings changed by `emitters` on top. Move it with the object operators or `location`.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        effect: effectRef,
        preset: z.enum(EFFECT_PRESET_NAMES).optional().describe('Another effect in its place'),
        location: vec3.optional().describe('New place, in the space of what it is attached to'),
        scale: z.number().min(0.01).max(200).optional().describe('New size in the world'),
        set: setField,
        scene: sceneField,
        ...optionFields,
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = resolveEffect(ctx, p.effect);
        const name = (p.preset ?? o.effect!.preset) as EffectPresetName;
        const preset: EffectPreset | null = effectPreset({ preset: name });
        if (!preset) throw new OperatorError(`This version does not know the effect '${name}'`, 'FAILED');
        const options = effectOptions(o.effect);
        for (const k of ['frame', 'length', 'intensity', 'color', 'seed', 'area', 'wind', 'light'] as const)
          if (p[k] !== undefined) (options as unknown as Record<string, unknown>)[k] = p[k];
        if (preset.kind === 'ONCE' || options.length !== null) options.frame ??= Math.round(ctx.state.frame);
        const place: Partial<ObjectData> = {};
        if (p.location) place.location = p.location;
        if (p.scale !== undefined) {
          const now = matrixScale(doc.worldMatrix(o.id)) || 1;
          const k = p.scale / now;
          place.scale = [o.scale[0] * k, o.scale[1] * k, o.scale[2] * k];
        }
        let changed = p.preset && p.preset !== o.effect!.preset ? {} : o.effect!.emitters;
        if (p.direction) {
          if (preset.kind === 'AROUND') changed = aim(name, changed, p.direction);
          else place.rotation_euler = turnTowards(p.direction);
        }
        if (Object.keys(place).length) doc.updateObject(o.id, place);
        if (p.scene !== undefined) keepToScenes(doc, o.id, scenesNamed(doc, p.scene));
        if (p.set !== undefined) moveHome(doc, o.id, p.set);
        const w = writeEffect(doc, o.id, {
          preset: name,
          options: { ...options },
          emitters: mergeEmitters(changed, p.emitters),
        });
        return report(doc, o.id, preset, w, notes(ctx, preset, name, options));
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'fx.remove',
      label: 'Remove Effect',
      description:
        'Removes effects made by fx.add, with their lights and hidden pieces, cloths of fx.cloth_add, swarms of fx.swarm, crowds of fx.crowd, bolts and trails, and moving waters of fx.ocean_add ' +
        '(the still water they stood for is seen again, what floated on them stands still). What fx.shatter broke or fx.dissolve burnt is whole again.',
      category: 'Effects',
      schema: z.object({
        effects: z.array(effectRef).min(1).max(500).describe('The effects: ids or names of their objects'),
      }),
      execute(ctx, p) {
        const list = p.effects.map((ref) => {
          const o = ctx.doc.resolveObject(ref);
          const broken = o && piecesOf(ctx.doc, o);
          if (broken) return broken;
          return o &&
            (o.swarm ||
              crowdOf(o) ||
              isEnergy(ctx.doc, o) ||
              oceanOf(o) ||
              o.modifiers.some((m) => m.type === 'CLOTH'))
            ? o
            : resolveEffect(ctx, ref);
        });
        const names = [...new Set(list.map((o) => o.name))];
        const ids = new Set(list.map((o) => o.id));
        let removed = 0;
        for (const id of ids)
          removed +=
            removeWater(ctx.doc, id) ||
            removeCloth(ctx.doc, id) ||
            removeShatter(ctx.doc, id) ||
            removeSwarm(ctx.doc, id) ||
            removeCrowd(ctx.doc, id) ||
            removeEnergy(ctx.doc, id) ||
            removeEffect(ctx.doc, id);
        const left = ctx.state.selectedIds.filter((id) => ctx.doc.getObject(id));
        const active = ctx.state.activeId;
        setSelection(ctx, left, active && ctx.doc.getObject(active) ? active : null);
        return { removed: names, objects: removed };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'fx.describe',
      label: 'Describe Effects',
      description:
        'Read-only. Without parameters: every preset with what it shows, its size and kind, and the effects of the ' +
        'scene. With `preset`: the settings of its emitters. With `effect` (or any object with emitters): how it is ' +
        'set, how many particles it has at `frame` and the box in the world they fill.',
      category: 'Effects',
      undo: false,
      schema: z.object({
        effect: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe('An effect, or an object with emitters: id or name'),
        preset: z.enum(EFFECT_PRESET_NAMES).optional().describe('A preset to look into'),
        frame: z
          .number()
          .min(-1e6)
          .max(1e6)
          .optional()
          .describe('With `effect`: the frame to look at (default: the current one)'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        if (p.effect) {
          const o = doc.resolveObject(p.effect);
          if (!o) throw new OperatorError(`There is no object '${p.effect}'`, 'NOT_FOUND');
          if (o.swarm)
            return { ...describeSwarm(doc, o), seen: seenAt(doc, o.id, p.frame ?? ctx.state.frame) };
          if (crowdOf(o)) return describeCrowd(doc, o);
          const systems = emittersOf(o);
          if (!systems.length) throw new OperatorError(`'${o.name}' has no emitters`, 'INVALID_PARAMS');
          return {
            object: o.id,
            name: o.name,
            ...(o.effect && {
              preset: o.effect.preset,
              options: o.effect.options,
              changed: o.effect.emitters,
              light: o.effect.light,
            }),
            emitters: Object.fromEntries(systems.map((s) => [s.name, s.emitter ?? {}])),
            seen: seenAt(doc, o.id, p.frame ?? ctx.state.frame),
          };
        }
        if (p.preset) {
          const d: EffectPreset = EFFECT_PRESETS[p.preset];
          const { emitters, light } = d.build({
            frame: d.kind === 'ONCE' ? 1 : null,
            length: null,
            fps: doc.getScene().fps || 24,
            slow: 1,
            intensity: 1,
            color: null,
            area: d.area ?? [1, 1],
            ground: 0,
          });
          return {
            preset: p.preset,
            kind: d.kind,
            description: d.description,
            size: d.size,
            ...(d.seconds && { seconds: d.seconds }),
            ...(d.surface && { surface: d.surface }),
            emitters: Object.fromEntries(Object.entries(emitters).map(([k, e]) => [k, emitterChanges(e)])),
            defaults: EMITTER_DEFAULTS,
            light: light ? { watts: light.watts, color: light.color, at: light.at } : null,
          };
        }
        return {
          presets: EFFECT_PRESET_NAMES.map((n) => {
            const d: EffectPreset = EFFECT_PRESETS[n];
            return { preset: n, kind: d.kind, description: d.description, size: d.size };
          }),
          effects: doc
            .listObjects()
            .filter((o) => emittersOf(o).length || o.swarm || crowdOf(o))
            .map((o) => ({
              effect: o.id,
              name: o.name,
              preset: o.swarm ? 'fx.swarm' : crowdOf(o) ? 'fx.crowd' : (o.effect?.preset ?? null),
              set: setNameOf(doc, o),
              ...(o.effect && { options: o.effect.options }),
              emitters: emittersOf(o).map((s) => s.name),
            })),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'fx.emitter',
      label: 'Set Emitter',
      description:
        'Adds an emitter of one’s own to any object, or changes one: where particles are born (a point, a disc, the ' +
        "object's surface, all around the camera), how they start, fly, fall, bounce and fade, and whether they are " +
        'drawn as soft sprites or as copies of objects (coins, leaves, pebbles). Only what differs from the defaults ' +
        'needs to be said; fx.describe {preset} shows worked examples. Its settings can be keyframed: path ' +
        'particle_systems["<emitter>"].rate. On an effect of fx.add it changes that effect’s emitter for good.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        object: z.string().min(1).max(200).describe('Object that carries it: id or name'),
        emitter: z
          .string()
          .min(1)
          .max(100)
          .default('Emitter')
          .describe('Name of the emitter, new or existing'),
        settings: EmitterPatchSchema.default({}).describe('Settings to change'),
        reset: z.boolean().default(false).describe('Start from the defaults instead of its settings so far'),
        remove: z.boolean().default(false).describe('Remove the emitter'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = doc.resolveObject(p.object);
        if (!o) throw new OperatorError(`There is no object '${p.object}'`, 'NOT_FOUND');
        const list = o.particle_systems ?? [];
        const at = list.findIndex((s) => s.name === p.emitter);
        const old = at >= 0 ? list[at] : null;
        if (old && old.type !== 'EMITTER')
          throw new OperatorError(
            `'${p.emitter}' of '${o.name}' scatters objects over the surface: give the emitter another name`,
            'INVALID_PARAMS',
          );
        if (p.remove) {
          if (!old)
            throw new OperatorError(
              `'${o.name}' has no emitter '${p.emitter}' (${
                emittersOf(o)
                  .map((s) => s.name)
                  .join(', ') || 'none'
              })`,
              'NOT_FOUND',
            );
          const effect = o.effect && {
            ...o.effect,
            emitters: { ...o.effect.emitters, [p.emitter]: { rate: 0, bursts: [], count: 0, draw: 'NONE' } },
          };
          doc.updateObject(o.id, {
            particle_systems: list.filter((s) => s !== old),
            ...(effect && { effect }),
          });
          return { object: o.id, removed: p.emitter };
        }
        const patch = p.settings as EmitterPatch;
        const before = old && !p.reset ? storedEmitterSettings(old).settings : EMITTER_DEFAULTS;
        const settings = { ...before, ...patch };
        const system: ParticleSystemData = {
          id: old?.id ?? newId(),
          name: p.emitter,
          type: 'EMITTER',
          show_viewport: old?.show_viewport ?? true,
          show_render: old?.show_render ?? true,
          settings: { instance_type: 'NONE' },
          emitter: emitterChanges(settings),
        };
        doc.updateObject(o.id, {
          particle_systems: old ? list.map((s) => (s === old ? system : s)) : [...list, system],
          ...(o.effect && {
            effect: { ...o.effect, emitters: mergeEmitters(o.effect.emitters, { [p.emitter]: patch }) },
          }),
        });
        const warnings: string[] = [];
        const around = settings.emit_from === 'VIEW' || settings.emit_from === 'SKY';
        if (!around && !settings.source && !(settings.rate > 0) && !settings.bursts.length)
          warnings.push('Nothing is born yet: set `rate` (per second) or `bursts`');
        const most = planParticles({ [p.emitter]: { ...settings, source: null } });
        if (!settings.source && most > MAX_EMITTER_PARTICLES)
          warnings.push(`It asks for ${most} particles at once: ${MAX_EMITTER_PARTICLES} are drawn at most`);
        return {
          object: o.id,
          emitter: p.emitter,
          id: system.id,
          settings: system.emitter,
          ...(!settings.source && { most_particles: most }),
          seen: seenAt(doc, o.id, ctx.state.frame),
          warnings,
        };
      },
    }),
  );
}
