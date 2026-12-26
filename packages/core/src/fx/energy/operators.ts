import { z } from 'zod';
import type { Vec3 } from '../../math/types';
import { invert4 } from '../../math/mat4';
import { transformPoint3 } from '../../math/vec3';
import type { FCurve, Keyframe, ModifierData, ObjectData } from '../../doc/types';
import { fcurveKey, type SceneDoc } from '../../doc/scene-doc';
import { createFCurve } from '../../anim/fcurve';
import { SceneEvaluator } from '../../eval/evaluate';
import { FrameState } from '../../eval/frame-state';
import { meshBounds, createMesh } from '../../mesh/types';
import { OperatorError, type OperatorContext } from '../../operators/context';
import { setSelection, vec3 } from '../../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { modifier } from '../cloth/operators';
import { firstFrameOf, homeOf, keepToScenes, sceneField, scenesNamed, setField } from '../home';
import { BOLT_KINDS, STROKE_SECONDS, boltLight, boltSchema, strikeFrames, type BoltParams } from './bolt';
import { DISSOLVE_WAYS } from './dissolve';
import { skyStrike } from './sky';

/*
 * Operators of energy: fx.bolt (lightning, arcs, beams with their light), fx.trail (light behind what moves),
 * fx.dissolve (things and people that burn away or appear).
 */

/** Custom property of an object made by one of these: which. */
const ENERGY_PROP = 'fx_energy';
/** Custom property of a thing with a DISSOLVE: the effect of sparks that belongs to it. */
const SPARKS_PROP = 'fx_dissolve_sparks';

const rgb = z.tuple([z.number().min(0).max(10), z.number().min(0).max(10), z.number().min(0).max(10)]);
const wrong = (text: string) => new OperatorError(text, 'INVALID_PARAMS');
const round = (v: readonly number[], d = 3): number[] => v.map((x) => Math.round(x * 10 ** d) / 10 ** d);

function named(doc: SceneDoc, ref: string): ObjectData {
  const o = doc.resolveObject(ref);
  if (!o) throw new OperatorError(`There is no object '${ref}'`, 'NOT_FOUND');
  return o;
}

/** The materials of a line of light: a core that is all but white, and its glow. */
function lightMaterials(doc: SceneDoc, name: string, color: Vec3, strength: number): string[] {
  const most = Math.max(...color, 1e-6);
  const pure = color.map((c) => c / most) as Vec3;
  const pale = pure.map((c) => c + (1 - c) * 0.65) as Vec3;
  const base = {
    base_color: [0, 0, 0, 1] as [number, number, number, number],
    metallic: 0,
    roughness: 1,
    // (a material at alpha 1 is drawn solid, whatever its colours' alpha)
    alpha: 0.98,
    blend_method: 'BLEND' as const,
  };
  return [
    doc.addMaterial({
      ...base,
      name: `${name} Core`,
      emission_color: pale,
      emission_strength: strength * most,
    }),
    doc.addMaterial({
      ...base,
      name: `${name} Glow`,
      // (paler where it is brightest anyway)
      emission_color: pure.map((c) => c ** 1.6) as Vec3,
      emission_strength: strength * 0.35 * most,
    }),
  ];
}

const ENERGY = { target_type: 'light', path: 'energy', index: 0 } as const;

function keyLamp(doc: SceneDoc, light: string, keys: [number, number][]): void {
  const keyframes: Keyframe[] = keys.map(([frame, value]) => ({
    frame,
    value: Math.round(value * 1000) / 1000,
    interpolation: 'LINEAR',
  }));
  const curve: FCurve = {
    ...createFCurve({ ...ENERGY, target_id: light }),
    keyframes,
    extrapolation: 'CONSTANT',
  };
  doc.setFCurve(curve);
}

/** Frames of a bolt at which its light differs, with its strength. */
function lampKeys(p: BoltParams, fps: number, last: number): { keys: [number, number][]; cut: boolean } {
  const most = 1500;
  const from = Math.floor(p.frame) - 1;
  const at: number[] = [];
  if (p.kind === 'LIGHTNING')
    for (const f of strikeFrames(p, fps))
      for (let k = -1; k <= Math.ceil(STROKE_SECONDS * fps) + 1; k++) at.push(f + k);
  else {
    const end = p.length === null ? last : p.frame + p.length + 1;
    if (p.kind === 'BEAM') at.push(from, p.frame, p.frame + 2, end - 5, end - 3, end - 1, end);
    else for (let f = from; f <= end; f++) at.push(f);
  }
  const frames = [...new Set(at.map(Math.round))].sort((a, b) => a - b);
  return {
    keys: frames.slice(0, most).map((f) => [f, boltLight(p, f, fps)]),
    cut: frames.length > most,
  };
}

/** Everything one of these operators made round an object, with the materials nobody else has. */
function removeWith(doc: SceneDoc, id: string): number {
  const under = (x: string): string[] =>
    doc
      .childrenOf(x)
      .flatMap((c) => (c.custom_props[ENERGY_PROP] !== undefined ? [c.id, ...under(c.id)] : []));
  const ids = [id, ...under(id)];
  const own = new Set(ids.flatMap((x) => doc.getObject(x)?.material_slots ?? []));
  const lights = ids.flatMap((x) => (doc.getObject(x)?.type === 'LIGHT' ? [doc.getObject(x)!.data!] : []));
  doc.removeObjects(ids);
  for (const l of lights) if (!doc.getLight(l)) doc.removeFCurve(fcurveKey({ ...ENERGY, target_id: l }));
  const used = new Set(doc.listObjects().flatMap((x) => x.material_slots ?? []));
  for (const m of own) if (m && !used.has(m)) doc.removeMaterial(m);
  return ids.length;
}

const dissolveOf = (o: ObjectData): ModifierData | undefined =>
  o.modifiers.find((m) => m.type === 'DISSOLVE');

/** The meshes that dissolve with an object: itself, or the parts of a character or a group. */
function partsOf(doc: SceneDoc, o: ObjectData): ObjectData[] {
  if (o.type === 'MESH') return [o];
  const out: ObjectData[] = [];
  const walk = (id: string) => {
    for (const c of doc.childrenOf(id)) {
      if (c.type === 'MESH' && !c.hide_render) out.push(c);
      walk(c.id);
    }
  };
  walk(o.id);
  return out;
}

/** The thing fx.remove was pointed at, when it is one of these. */
export const isEnergy = (doc: SceneDoc, o: ObjectData): boolean =>
  o.custom_props[ENERGY_PROP] !== undefined ||
  typeof o.custom_props[SPARKS_PROP] === 'string' ||
  partsOf(doc, o).some(dissolveOf);

/** Removes a bolt or a trail, or gives back what dissolves; the number of objects taken away or given back. */
export function removeEnergy(doc: SceneDoc, id: string): number {
  const o = doc.getObject(id);
  if (!o || !isEnergy(doc, o)) return 0;
  if (o.custom_props[ENERGY_PROP] !== undefined) return removeWith(doc, id);
  return undissolve(doc, o);
}

function undissolve(doc: SceneDoc, o: ObjectData): number {
  let n = 0;
  for (const part of partsOf(doc, o)) {
    const m = dissolveOf(part);
    if (!m) continue;
    const slot = Number(m.params.slot);
    const glow = part.material_slots[slot];
    doc.updateObject(part.id, {
      modifiers: part.modifiers.filter((x) => x !== m),
      material_slots: part.material_slots.slice(
        0,
        slot === part.material_slots.length - 1 ? slot : undefined,
      ),
    });
    if (glow && !doc.listObjects().some((x) => x.material_slots?.includes(glow))) doc.removeMaterial(glow);
    n++;
  }
  const { [SPARKS_PROP]: sparks, ...props } = doc.getObject(o.id)!.custom_props;
  if (typeof sparks === 'string') {
    for (const x of sparks.split(' ')) if (doc.getObject(x)) n += removeWith(doc, x);
    doc.updateObject(o.id, { custom_props: props });
  }
  return n;
}

const placeField = (what: string) =>
  z
    .union([vec3, z.string().min(1).max(200)])
    .describe(`${what}: a place in the world, or an object it stays on`);

const BOLT_LOOKS = {
  LIGHTNING: { color: [0.62, 0.72, 1] as Vec3, strength: 40, radius: 0.0013, watts: 60 },
  ARC: { color: [0.35, 0.6, 1] as Vec3, strength: 22, radius: 0.0022, watts: 40 },
  BEAM: { color: [0.15, 0.75, 1] as Vec3, strength: 12, radius: 0.007, watts: 60 },
};

export function registerEnergyOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'fx.bolt',
      label: 'Lightning, Arc or Beam',
      description:
        'Light that leaps from one place to another. LIGHTNING strikes at `frame`: it runs down a jagged, ' +
        'branching channel, flares and flares up again, and the sky lights the scene with it; `strikes` over ' +
        '`length` make a storm. ARC: electricity that crackles between two things for `length` frames. BEAM: a ' +
        'steady ray (a laser, a spell). Both ends follow the objects they are given. Lamps with keys light ' +
        'what is around. It glows with the bloom of the look. LIGHTNING without `from` and `to` strikes far off in ' +
        'the sky of a shot, the one of `scene` that speaks of it. fx.remove takes it away.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        kind: z
          .enum(BOLT_KINDS)
          .default('LIGHTNING')
          .describe('LIGHTNING from the sky, an ARC between two things, a steady BEAM'),
        from: placeField('Where it begins').optional(),
        from_bone: z
          .string()
          .min(1)
          .max(100)
          .optional()
          .describe('With an armature as `from`: the bone, a hand'),
        to: placeField('Where it goes').optional(),
        to_offset: vec3
          .default([0, 0, 0])
          .describe('Metres from the middle of the object `to`, along the axes of the world'),
        frame: z
          .number()
          .min(-1e6)
          .max(1e6)
          .optional()
          .describe('Frame it begins (default: where its scene does, without a scene the current one)'),
        length: z
          .number()
          .min(1)
          .max(100_000)
          .nullable()
          .optional()
          .describe(
            'Frames it lasts (ARC and BEAM: default 48, null for good; LIGHTNING: over which the strikes come)',
          ),
        strikes: z
          .number()
          .int()
          .min(1)
          .max(60)
          .default(1)
          .describe('LIGHTNING: how many, one after another'),
        scatter: z
          .number()
          .min(0)
          .max(5000)
          .default(0)
          .describe('LIGHTNING: metres the later strikes land beside the first'),
        color: rgb.optional().describe('Scene-linear rgb of its glow; the core is nearly white'),
        brightness: z
          .number()
          .min(0)
          .max(500)
          .optional()
          .describe('Emission (default lightning 40, arc 22, beam 12)'),
        width: z
          .number()
          .min(0.001)
          .max(40)
          .optional()
          .describe('Radius of the core in metres (default by its length)'),
        jag: z.number().min(0).max(4).default(1).describe('How crooked it is (0: straight)'),
        branches: z
          .number()
          .int()
          .min(0)
          .max(24)
          .optional()
          .describe('Side branches (default lightning 12, arc 2)'),
        strands: z.number().int().min(1).max(8).default(2).describe('ARC: lines at once'),
        light: z.number().min(0).max(100).default(1).describe('Strength of its lamps (0: none)'),
        name: z.string().min(1).max(100).optional().describe('Name of the object'),
        seed: z.number().int().min(-1e9).max(1e9).default(1).describe('Another seed, another variation'),
        set: setField,
        scene: sceneField,
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const scenes = scenesNamed(doc, p.scene);
        const fps = doc.getScene().fps || 24;
        const sky = p.from === undefined && p.to === undefined && p.kind === 'LIGHTNING';
        const strike = sky ? skyStrike(doc, scenes, p.frame) : null;
        if (sky && !strike)
          throw wrong(
            `No shot with a camera shows ${p.frame === undefined ? 'its scene' : `frame ${p.frame}`}: say where it strikes with \`from\` and \`to\``,
          );
        const [begins, ends] = strike ? [strike.from, strike.to] : [p.from, p.to];
        if (begins === undefined || ends === undefined)
          throw wrong('It needs `from` and `to`: places in the world [x, y, z], or objects');
        const frame = p.frame ?? strike?.frame ?? firstFrameOf(doc, scenes) ?? Math.round(ctx.state.frame);
        const from = typeof begins === 'string' ? named(doc, begins) : null;
        const target = typeof ends === 'string' ? named(doc, ends) : null;
        if (p.from_bone && from?.type !== 'ARMATURE') throw wrong('`from_bone` needs an armature as `from`');
        if (from && target && from.id === target.id) throw wrong('It goes from an object to itself');
        const fs = new FrameState(doc, frame);
        const placeOf = (o: ObjectData, bone?: string): Vec3 => {
          const m = bone ? fs.boneMatrix(o.id, bone)?.matrix : fs.world(o.id);
          if (!m)
            throw new OperatorError(
              bone ? `'${o.name}' has no bone '${bone}'` : `'${o.name}' has no place`,
              'NOT_FOUND',
            );
          return [m[12], m[13], m[14]];
        };
        const a = from ? placeOf(from, p.from_bone) : ([...(begins as Vec3)] as Vec3);
        // (the feet of a person are no aim: its breast is)
        const lift: Vec3 = target ? [...(p.to_offset as Vec3)] : [0, 0, 0];
        if (target?.type === 'ARMATURE' && lift.every((v) => v === 0)) lift[2] = 1.1;
        const b = target
          ? (placeOf(target).map((v, i) => v + lift[i]) as Vec3)
          : ((ends as Vec3).map((v, i) => v + (p.to_offset as Vec3)[i]) as Vec3);
        const long = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        if (!(long > 0.01)) throw wrong('`from` and `to` are the same place');

        const look = BOLT_LOOKS[p.kind];
        const color = (p.color ?? look.color) as Vec3;
        const home = homeOf(doc, p.set, { at: b, frame, object: from, scenes });
        const name = p.name ?? { LIGHTNING: 'Lightning', ARC: 'Arc', BEAM: 'Beam' }[p.kind];
        const root = doc.addObject({
          type: 'MESH',
          name,
          data: doc.addMesh(name, createMesh()),
          material_slots: lightMaterials(doc, name, color, p.brightness ?? look.strength),
          ...(home.collection && { collection: home.collection }),
          ...(from
            ? {
                parent: from.id,
                ...(p.from_bone && { parent_type: 'BONE' as const, parent_bone: p.from_bone }),
              }
            : { location: a }),
          custom_props: { [ENERGY_PROP]: p.kind },
        });
        keepToScenes(doc, root, scenes);
        const at = doc.worldMatrix(root);
        const inv = invert4(at);
        if (!inv) throw wrong(`'${from!.name}' is squeezed flat`);
        const params = boltSchema.parse({
          kind: p.kind,
          to: round(target ? lift : transformPoint3(inv, b), 5),
          target: target?.id ?? null,
          frame,
          length:
            p.length === undefined ? (p.kind === 'LIGHTNING' ? (p.strikes > 1 ? 120 : null) : 48) : p.length,
          strikes: p.strikes,
          scatter: p.scatter,
          radius: Math.max(
            0.0005,
            p.width ?? Math.max(p.kind === 'LIGHTNING' ? 0.012 : 0.006, long * look.radius),
          ),
          glow: p.kind === 'BEAM' ? 7 : p.kind === 'ARC' ? 16 : 26,
          jag: p.jag,
          branches: p.branches ?? (p.kind === 'LIGHTNING' ? 12 : 2),
          strands: p.strands,
          seed: p.seed,
        } satisfies Record<string, unknown>);
        doc.updateObject(root, { modifiers: [modifier('BOLT', 'Bolt', params)] });

        const warnings = [...home.warnings];
        if (strike && !strike.sky)
          warnings.push(
            `Every shot there looks down, ${strike.shot} too: it may show the light and not the bolt`,
          );
        const lamps: string[] = [];
        if (p.light > 0) {
          const { keys, cut } = lampKeys(params, fps, doc.getScene().frame_end + 1);
          if (cut) warnings.push('Its lamp follows it for the first 1500 frames only: give a `length`');
          const most = Math.max(...color, 1e-6);
          const lamp = (type: 'POINT' | 'SUN', label: string, energy: number, place: Partial<ObjectData>) => {
            const data = doc.addLight({
              type,
              name: `${name} ${label}`,
              color: color.map((c) => 0.35 + (0.65 * c) / most) as Vec3,
              shadow_soft_size: Math.max(0.1, long * 0.03),
              ...(type === 'SUN' && { angle: 0.03 }),
            } as never);
            keyLamp(
              doc,
              data,
              keys.map(([f, v]) => [f, v * energy]),
            );
            lamps.push(
              doc.addObject({
                type: 'LIGHT',
                name: `${name} ${label}`,
                data,
                parent: root,
                collection: doc.getObject(root)!.collection,
                custom_props: { [ENERGY_PROP]: 'LAMP' },
                ...place,
              }),
            );
          };
          const inside = (k: number): Vec3 =>
            transformPoint3(inv, [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * k) as Vec3);
          if (p.kind === 'LIGHTNING' && long > 12) {
            // the whole sky lights up: a sun from where it comes
            const d = [0, 1, 2].map((i) => b[i] - a[i]);
            const tilt = Math.atan2(Math.hypot(d[0], d[1]) + long * 0.35, -d[2]);
            lamp('SUN', 'Flash', 9 * p.light, {
              rotation_euler: [Math.min(1.2, tilt), 0, 0.6 + (p.seed % 6)],
            });
            lamp('POINT', 'Light', 1.6 * long * long * p.light, { location: inside(0.9) });
          } else
            lamp('POINT', 'Light', look.watts * Math.max(0.3, long) ** 1.2 * p.light, {
              location: inside(p.kind === 'LIGHTNING' ? 0.85 : 0.6),
            });
        }
        setSelection(ctx, [root], root);
        const strikes = p.kind === 'LIGHTNING' ? strikeFrames(params, fps) : [];
        return {
          bolt: root,
          name: doc.getObject(root)!.name,
          kind: p.kind,
          ...(strike && { shot: strike.shot }),
          from: round(a),
          to: round(b),
          length_m: round([long], 2)[0],
          width: round([params.radius], 4)[0],
          frames:
            p.kind === 'LIGHTNING'
              ? [strikes[0], strikes[strikes.length - 1] + Math.ceil(STROKE_SECONDS * fps)]
              : [frame, params.length === null ? null : frame + params.length],
          ...(strikes.length && {
            strikes,
            brightest: strikes.map((f) => f + Math.max(1, Math.round(0.05 * fps))),
            thunder: 'Thunder follows after 3 seconds for each kilometre it is away (sound.generate)',
          }),
          lamps,
          set: home.set,
          warnings,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'fx.trail',
      label: 'Trail of Light',
      description:
        'A trail behind something that moves: the sweep of a sword (`blade`: the two ends of its edge), the light ' +
        'of a wand, a comet, a racing car (a round line). It follows from the way the object really goes, so it ' +
        'needs no keys, and is gone when the object rests. fx.remove takes it away.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        object: z.string().min(1).max(200).describe('What moves: id or name'),
        bone: z.string().min(1).max(100).optional().describe('With an armature: the bone, a hand'),
        at: vec3.default([0, 0, 0]).describe("Where on it the trail begins, in the object's own space"),
        blade: z
          .tuple([vec3, vec3])
          .optional()
          .describe("The ends of an edge in the object's own space, the grip first: a band"),
        seconds: z
          .number()
          .min(0.04)
          .max(8)
          .optional()
          .describe('How long the light stays (default blade 0.22, else 0.6)'),
        width: z.number().min(0.001).max(50).default(0.05).describe('Radius of a round trail (m)'),
        color: rgb.default([1, 0.62, 0.22]).describe('Scene-linear rgb'),
        brightness: z.number().min(0).max(500).default(8).describe('Emission'),
        frame: z.number().min(-1e6).max(1e6).optional().describe('Frame it begins (default: always there)'),
        end: z.number().min(-1e6).max(1e6).optional().describe('Frame from which on it fades'),
        name: z.string().min(1).max(100).optional().describe('Name of the object'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = named(doc, p.object);
        if (p.bone && o.type !== 'ARMATURE') throw wrong('`bone` needs an armature');
        if (p.bone && !doc.getArmature(o.data!)?.bones.some((b) => b.name === p.bone))
          throw new OperatorError(`'${o.name}' has no bone '${p.bone}'`, 'NOT_FOUND');
        const name = p.name ?? `${o.name} Trail`;
        const seconds = p.seconds ?? (p.blade ? 0.22 : 0.6);
        const [from, to] = p.blade ?? [p.at, p.at];
        const reach = p.blade ? Math.hypot(...[0, 1, 2].map((i) => to[i] - from[i])) : 0;
        if (p.blade && reach < 1e-3) throw wrong('The two ends of `blade` are the same place');
        const id = doc.addObject({
          type: 'MESH',
          name,
          data: doc.addMesh(name, createMesh()),
          material_slots: lightMaterials(doc, name, p.color as Vec3, p.brightness),
          parent: o.id,
          ...(p.bone && { parent_type: 'BONE' as const, parent_bone: p.bone }),
          collection: o.collection,
          custom_props: { [ENERGY_PROP]: 'TRAIL' },
          modifiers: [
            modifier('TRAIL', 'Trail', {
              shape: p.blade ? 'BLADE' : 'ROUND',
              from: [...from],
              to: [...to],
              width: p.blade ? Math.max(0.02, reach * 0.1) : p.width,
              seconds,
              frame: p.frame ?? null,
              end: p.end ?? null,
            }),
          ],
        });
        setSelection(ctx, [id], id);
        const fps = doc.getScene().fps || 24;
        const { frame_start, frame_end } = doc.getScene();
        // where it is longest, for whoever wants to see it
        const step = Math.max(1, Math.ceil((frame_end - frame_start) / 120));
        let best = { frame: frame_start, long: 0 };
        let was: Vec3 | null = null;
        for (let f = frame_start; f <= frame_end; f += step) {
          const m = new FrameState(doc, f).world(id);
          if (!m) break;
          const at = transformPoint3(m, [...to] as Vec3);
          const long = was ? Math.hypot(at[0] - was[0], at[1] - was[1], at[2] - was[2]) / step : 0;
          if (
            long > best.long &&
            (p.frame === undefined || f > p.frame) &&
            (p.end === undefined || f <= p.end)
          )
            best = { frame: f, long };
          was = at;
        }
        const longest = best.long * seconds * fps;
        return {
          trail: id,
          name,
          behind: o.name,
          seconds,
          longest_m: round([longest], 2)[0],
          longest_at: best.frame,
          warnings:
            longest < 0.05
              ? [`'${o.name}' does not move in the frames of the scene: nothing is seen yet`]
              : [],
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'fx.dissolve',
      label: 'Dissolve',
      description:
        'A thing or a whole character burns away (or appears, `appear`) along an uneven glowing front, with ' +
        'sparks that rise from it. SPOTS: holes that grow everywhere; UP and DOWN: a front that climbs or sinks; ' +
        'FROM: outwards from a place (where a spell hits it). `look` BURN: embers and scorched edges, MAGIC: ' +
        'clean light. The material stays as it is. Calling it again changes it; fx.remove gives the thing back.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        object: z
          .string()
          .min(1)
          .max(200)
          .describe('A mesh, a character or a group: all its parts dissolve together'),
        frame: z
          .number()
          .min(-1e6)
          .max(1e6)
          .optional()
          .describe('Frame it begins (default: the current one)'),
        length: z.number().min(2).max(10_000).default(48).describe('Frames until it is gone, or all there'),
        appear: z.boolean().default(false).describe('It comes into being instead of going'),
        way: z
          .enum(DISSOLVE_WAYS)
          .default('SPOTS')
          .describe(
            'SPOTS: holes that grow everywhere; UP, DOWN: a front that climbs or sinks; FROM: outwards from a place',
          ),
        from: vec3.optional().describe('FROM: the place in the world where it begins'),
        look: z
          .enum(['BURN', 'MAGIC'])
          .default('BURN')
          .describe('BURN: embers and scorched edges; MAGIC: clean light'),
        color: rgb.optional().describe('Scene-linear rgb of the front (default BURN orange, MAGIC blue)'),
        brightness: z.number().min(0).max(500).default(9).describe('Emission of the front'),
        spots: z
          .number()
          .min(0.002)
          .max(100)
          .optional()
          .describe('Size of the spots (m; default a sixth of the thing)'),
        edge: z
          .number()
          .min(0)
          .max(5)
          .optional()
          .describe('Width of the glowing front (m; default by its size)'),
        rough: z.number().min(0).max(1).default(0.35).describe('UP, DOWN, FROM: how uneven the front is'),
        sparks: z.number().min(0).max(10).default(1).describe('How many sparks come from it (0: none)'),
        seed: z.number().int().min(-1e9).max(1e9).default(1).describe('Another seed, another variation'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = named(doc, p.object);
        let parts = partsOf(doc, o);
        if (!parts.length) throw wrong(`'${o.name}' has no mesh that could dissolve`);
        if (parts.length > 200)
          throw wrong(`'${o.name}' has ${parts.length} meshes: 200 dissolve at most; name one of them`);
        if (p.way === 'FROM' && !p.from) throw wrong('`way` FROM needs `from`: the place where it begins');
        undissolve(doc, o);
        parts = partsOf(doc, doc.getObject(o.id)!);
        const frame = p.frame ?? Math.round(ctx.state.frame);
        const seen = new SceneEvaluator(doc).evaluate(frame, { forRender: true });
        // all parts run through one front: their stored meshes in the space of the first
        const min: Vec3 = [Infinity, Infinity, Infinity];
        const max: Vec3 = [-Infinity, -Infinity, -Infinity];
        const own = parts.map((x) => {
          const mesh = doc.getMesh(x.data!);
          return {
            x,
            box: mesh && meshBounds(mesh),
            m: seen.byId.get(x.id)?.worldMatrix ?? doc.worldMatrix(x.id),
          };
        });
        const corners = (b: { min: Vec3; max: Vec3 }): Vec3[] =>
          Array.from(
            { length: 8 },
            (_, k) => [0, 1, 2].map((a) => ((k >> a) & 1 ? b.max[a] : b.min[a])) as Vec3,
          );
        for (const { box, m } of own)
          for (const c of box ? corners(box as { min: Vec3; max: Vec3 }) : []) {
            const w = transformPoint3(m, c);
            for (let a = 0; a < 3; a++) {
              min[a] = Math.min(min[a], w[a]);
              max[a] = Math.max(max[a], w[a]);
            }
          }
        if (!(min[0] <= max[0])) throw wrong(`'${o.name}' has no faces`);
        const size = Math.hypot(...[0, 1, 2].map((a) => max[a] - min[a]));
        const burn = p.look === 'BURN';
        const color = (p.color ?? (burn ? [1, 0.3, 0.04] : [0.25, 0.65, 1])) as Vec3;
        const glow = doc.addMaterial({
          name: `${o.name} Front`,
          base_color: [0.02, 0.02, 0.02, 1],
          metallic: 0,
          roughness: 1,
          emission_color: color,
          emission_strength: p.brightness,
        });
        let faces = 0;
        for (const { x, m } of own) {
          const inv = invert4(m);
          if (!inv) continue;
          const k = Math.hypot(m[0], m[1], m[2]) || 1;
          const box = corners({ min, max }).map((c) => transformPoint3(inv, c));
          const lo = [0, 1, 2].map((a) => Math.min(...box.map((c) => c[a])));
          const hi = [0, 1, 2].map((a) => Math.max(...box.map((c) => c[a])));
          // (a slot of its own: a mesh without materials wears the first one)
          const slots = x.material_slots.length ? [...x.material_slots] : [null];
          doc.updateObject(x.id, {
            material_slots: [...slots, glow],
            modifiers: [
              ...x.modifiers,
              modifier('DISSOLVE', 'Dissolve', {
                appear: p.appear,
                frame,
                length: p.length,
                way: p.way,
                from: p.from ? round(transformPoint3(inv, p.from as Vec3), 5) : [0, 0, 0],
                min: round(lo, 5),
                max: round(hi, 5),
                size: Math.max(0.001, (p.spots ?? size / 6) / k),
                rough: p.rough,
                edge: (p.edge ?? Math.min(0.06, size * (burn ? 0.008 : 0.012))) / k,
                slot: slots.length,
                char: burn ? 0.85 : 0,
                seed: p.seed,
              }),
            ],
          });
          faces += doc.getMesh(x.data!)?.faces.length ?? 0;
        }
        const effects = p.sparks > 0 ? addSparks(ctx, o, parts, { ...p, frame, color, size, burn }) : [];
        doc.updateObject(o.id, {
          custom_props: { ...doc.getObject(o.id)!.custom_props, [SPARKS_PROP]: effects.join(' ') },
        });
        setSelection(ctx, [o.id], o.id);
        return {
          object: o.id,
          name: o.name,
          parts: parts.map((x) => x.name),
          faces,
          [p.appear ? 'appears' : 'vanishes']: [frame, frame + p.length],
          half_way: Math.round(frame + p.length / 2),
          sparks: effects,
          warnings: parts.some((x) => x.modifiers.some((m) => m.type === 'CLOTH'))
            ? ['The cloth on it goes on being simulated while it dissolves']
            : [],
        };
      },
    }),
  );
}

/** Sparks born on what is still there of the largest parts. */
function addSparks(
  ctx: OperatorContext,
  o: ObjectData,
  parts: readonly ObjectData[],
  p: {
    frame: number;
    length: number;
    color: Vec3;
    size: number;
    burn: boolean;
    sparks: number;
    seed: number;
  },
): string[] {
  const { doc } = ctx;
  const most = [...parts]
    .sort((a, b) => (doc.getMesh(b.data!)?.faces.length ?? 0) - (doc.getMesh(a.data!)?.faces.length ?? 0))
    .slice(0, 3);
  const root = doc.addObject({
    type: 'EMPTY',
    name: `${o.name} Sparks`,
    parent: o.id,
    collection: o.collection,
    empty_display_size: 0.1,
    custom_props: { [ENERGY_PROP]: 'SPARKS' },
  });
  const rate = (90 * p.sparks) / most.length;
  const emitter = (x: ObjectData, i: number) => ({
    emit_from: 'SURFACE',
    mesh_of: x.id,
    frame_start: p.frame,
    frame_end: p.frame + p.length * 0.95,
    rate,
    lifetime: p.burn ? 1.3 : 1.1,
    lifetime_random: 0.6,
    velocity: [0, 0, p.size * 0.22],
    spread: 0.7,
    speed_random: 0.7,
    gravity: p.burn ? -0.04 : -0.02,
    turbulence: p.size * 0.22,
    turbulence_size: p.size * 0.4,
    shape: 'SPARK',
    size: Math.max(0.003, Math.min(0.05, p.size * 0.0045)),
    size_random: 0.7,
    stretch: 0.02,
    colors: [p.color],
    opacity_over_life: [0, 1, 0.8, 0],
    emission: 7,
    lit: 0,
    blend: 'ADD',
    softness: 0,
    twinkle: 0.5,
    twinkle_rate: 4,
    seed: p.seed + i,
  });
  doc.updateObject(root, {
    particle_systems: most.map((x, i) => ({
      id: `s${i}`,
      name: `Sparks ${i + 1}`,
      type: 'EMITTER',
      show_viewport: true,
      show_render: true,
      settings: { instance_type: 'NONE' },
      emitter: emitter(x, i),
    })) as never,
  });
  return [root];
}
