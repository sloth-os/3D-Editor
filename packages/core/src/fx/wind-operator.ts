import { z } from 'zod';
import type { Vec3 } from '../math/types';
import { createFCurve, evaluateFCurve } from '../anim/fcurve';
import type { FCurve, ForceFieldData, ObjectData } from '../doc/types';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { OperatorError } from '../operators/context';
import { vec3 } from '../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { listSets } from '../sets/write';
import { setNamed } from './home';
import { emittersOf, storedEmitterSettings } from './tracks';

/*
 * fx.wind: the wind of a scene, and the other fields that push in it (fx/fields.ts).
 */

/** Winds by name: metres per second, and how gusty they are. */
export const WINDS = {
  CALM: { speed: 0.6, gusts: 0.5, sway: 0.08 },
  BREEZE: { speed: 3, gusts: 0.5, sway: 0.3 },
  WIND: { speed: 7, gusts: 0.45, sway: 0.6 },
  STORM: { speed: 15, gusts: 0.4, sway: 1 },
} as const;

/** The empty that carries the wind of the whole scene. */
const isSceneWind = (o: ObjectData): boolean =>
  o.force_field?.type === 'WIND' && o.custom_props.scene_wind === true;

/** Turn (XYZ Euler angles) that brings +Z to a direction. */
function towards(d: Readonly<Vec3>): Vec3 {
  const yaw = Math.atan2(d[1], d[0]);
  const pitch = Math.atan2(Math.hypot(d[0], d[1]), d[2]);
  // first about Y down from the zenith, then about Z
  return [0, pitch, yaw];
}

/** Keys a number of an object: from `frame` on it is `value`, before that what it was. */
function changeFrom(
  doc: SceneDoc,
  id: string,
  path: string,
  index: number,
  before: number,
  value: number,
  frame: number,
  over: number,
): void {
  const base = { target_type: 'object' as const, target_id: id, path, index };
  const first = Math.min(frame - 1, doc.getScene().frame_start);
  const curve: FCurve = doc.getFCurve(fcurveKey(base)) ?? {
    ...createFCurve(base),
    keyframes: [{ frame: first, value: before, interpolation: 'CONSTANT' }],
  };
  const now = evaluateFCurve(curve, frame - 1e-3) ?? before;
  let to = value;
  // the short way round
  if (path === 'rotation_euler') to -= 2 * Math.PI * Math.round((to - now) / (2 * Math.PI));
  const early = curve.keyframes.filter((k) => k.frame < frame - 1e-3);
  const late = curve.keyframes.filter((k) => k.frame > frame + over + 1e-3);
  const held = early.pop();
  doc.setFCurve({
    ...curve,
    keyframes: [
      ...early,
      ...(held ? [{ ...held, interpolation: 'CONSTANT' as const }] : []),
      ...(over > 0 ? [{ frame, value: now, interpolation: 'LINEAR' as const }] : []),
      { frame: frame + over, value: to, interpolation: 'CONSTANT' },
      ...late,
    ],
    extrapolation: 'CONSTANT',
  });
}

/** What of a scene the wind moves, by name. */
function movedBy(doc: SceneDoc): string[] {
  return doc
    .listObjects()
    .filter(
      (o) =>
        o.modifiers.some((m) => m.type === 'CLOTH') ||
        emittersOf(o).some((p) => {
          const { settings: s } = storedEmitterSettings(p);
          return s.drag > 0 || (s.emit_from === 'VIEW' && !s.on_ground);
        }),
    )
    .map((o) => o.name);
}

export function registerWindOperator(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'fx.wind',
      label: 'Wind',
      description:
        'Sets the wind of the scene (one for all of it; a second call changes it): cloth, ropes, smoke, snow, ' +
        'leaves and rigid bodies go with it, the plants of sets sway in it, waters made afterwards run with it. ' +
        `Winds: ${Object.entries(WINDS)
          .map(([n, w]) => `${n} ${w.speed} m/s`)
          .join(
            ', ',
          )}. With \`field\` it adds something else that pushes at a place: FORCE away from it (negative ` +
        'strength: towards it), VORTEX round it, TURBULENCE, DRAG, or a WIND of its own such as a fan. Speed and ' +
        'direction can be keyed on the returned object (force_field.strength, rotation_euler).',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        wind: z
          .enum(Object.keys(WINDS) as [keyof typeof WINDS, ...(keyof typeof WINDS)[]])
          .default('BREEZE')
          .describe('How strong it is; `speed` and `gusts` change it'),
        heading: z
          .number()
          .default(0)
          .describe('Where it blows to: degrees from +X towards +Y (90: +Y, 180: −X)'),
        rise: z.number().min(-90).max(90).default(0).describe('Degrees upwards'),
        speed: z.number().min(0).max(80).optional().describe('Metres per second'),
        gusts: z.number().min(0).max(1).optional().describe('0 even … 1 it comes and goes'),
        gust_size: z.number().min(0.1).max(200).default(9).describe('Size of the gusts (m)'),
        seed: z.number().int().min(0).max(1e6).default(0),
        sets: z
          .union([z.boolean(), z.array(z.string()).max(50)])
          .default(true)
          .describe('Sets whose plants sway in it too: true all, false none, or their names'),
        frame: z
          .number()
          .min(-1e6)
          .max(1e6)
          .optional()
          .describe(
            'Frame from which it blows so (keyed); before it the wind stays as it was. For a storm in one scene and ' +
              'a calm in the next, name the `sets` of each',
          ),
        over: z
          .number()
          .min(0)
          .max(1e5)
          .default(0)
          .describe('With `frame`: frames in which it changes; 0 at once (a cut)'),
        field: z
          .enum(['FORCE', 'VORTEX', 'TURBULENCE', 'DRAG', 'WIND'])
          .optional()
          .describe('Add a field at `location` in place of the wind of the scene'),
        location: vec3.optional().describe('With `field`: where it is'),
        strength: z
          .number()
          .min(-1000)
          .max(1000)
          .optional()
          .describe('With `field`: push in m/s² (DRAG: 1/s, WIND: m/s); default 10 (DRAG 2)'),
        reach: z
          .number()
          .min(0)
          .max(1e4)
          .default(5)
          .describe('With `field`: metres to where it ends (0: endless)'),
        parent: z.string().optional().describe('With `field`: object it goes along with'),
        name: z.string().min(1).max(100).optional(),
        remove: z.boolean().default(false).describe('Take the wind of the scene away'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const known = doc.listObjects().find(isSceneWind);
        const setWinds = (strength: number, yaw: number) => {
          if (!p.sets) return [];
          const named = Array.isArray(p.sets) ? p.sets.map((n) => setNamed(doc, n).root) : null;
          return listSets(doc)
            .filter((s) => !named || named.includes(s.root))
            .map((s) => {
              const root = doc.getObject(s.root)!;
              doc.updateObject(s.root, {
                custom_props: { ...root.custom_props, wind: strength, wind_yaw: yaw },
              });
              return s.name;
            });
        };
        if (p.remove) {
          if (!known) throw new OperatorError('The scene has no wind to remove', 'NOT_FOUND');
          doc.removeObjects([known.id]);
          return { removed: known.name, sets: setWinds(0, 0) };
        }
        const w = WINDS[p.wind];
        const a = (p.heading * Math.PI) / 180;
        const up = (p.rise * Math.PI) / 180;
        const d: Vec3 = [Math.cos(a) * Math.cos(up), Math.sin(a) * Math.cos(up), Math.sin(up)];
        if (p.field) {
          const parent = p.parent ? doc.resolveObject(p.parent) : null;
          if (p.parent && !parent) throw new OperatorError(`There is no object '${p.parent}'`, 'NOT_FOUND');
          const data: ForceFieldData = {
            type: p.field,
            strength: p.strength ?? (p.field === 'DRAG' ? 2 : p.field === 'WIND' ? (p.speed ?? w.speed) : 10),
            distance_max: p.reach,
            falloff_power: p.field === 'FORCE' || p.field === 'VORTEX' ? 1 : 0,
            size: p.field === 'TURBULENCE' ? Math.min(2, p.gust_size) : p.gust_size,
            flow: 0.5,
            noise: p.gusts ?? w.gusts,
            seed: p.seed,
          };
          const id = doc.addObject({
            type: 'EMPTY',
            name: p.name ?? `${p.field[0]}${p.field.slice(1).toLowerCase()} Field`,
            location: p.location ?? [0, 0, 0],
            rotation_euler: p.field === 'WIND' ? towards(d) : [0, 0, 0],
            parent: parent?.id ?? null,
            force_field: data,
            empty_display_type: p.field === 'WIND' ? 'SINGLE_ARROW' : 'SPHERE',
            empty_display_size: 1,
          });
          return { object: id, name: doc.getObject(id)!.name, field: data, moves: movedBy(doc) };
        }
        const speed = p.speed ?? w.speed;
        const data: ForceFieldData = {
          type: 'WIND',
          strength: speed,
          distance_max: 0,
          falloff_power: 0,
          size: p.gust_size,
          flow: 0,
          noise: p.gusts ?? w.gusts,
          seed: p.seed,
        };
        const patch = { rotation_euler: towards(d), force_field: data };
        const { frame } = p;
        if (known && frame !== undefined) {
          const was = known.force_field!;
          const turn = patch.rotation_euler;
          const at = (path: string, index: number, before: number, value: number) =>
            changeFrom(doc, known.id, path, index, before, value, frame, p.over);
          at('force_field.strength', 0, was.strength, data.strength);
          at('force_field.noise', 0, was.noise, data.noise);
          for (let i = 0; i < 3; i++) at('rotation_euler', i, known.rotation_euler[i], turn[i]);
        }
        let id = known?.id;
        if (id && frame === undefined) doc.updateObject(id, { ...patch, ...(p.name && { name: p.name }) });
        else if (!id)
          id = doc.addObject({
            type: 'EMPTY',
            name: p.name ?? 'Wind',
            location: [0, 0, 3],
            ...patch,
            empty_display_type: 'SINGLE_ARROW',
            empty_display_size: 2,
            custom_props: { scene_wind: true },
          });
        if (!known && frame !== undefined)
          changeFrom(doc, id, 'force_field.strength', 0, 0, data.strength, frame, p.over);
        // (how plants lean: the share for this speed)
        const sway = Math.min(1, p.speed === undefined ? w.sway : Math.pow(speed / 15, 0.75));
        const sets = setWinds(Math.round(sway * 100) / 100, Math.round(a * 1e4) / 1e4);
        const keyed =
          frame === undefined && doc.listFCurves(id).some((c) => /^(force_field|rotation)/.test(c.path));
        return {
          object: id,
          name: doc.getObject(id)!.name,
          speed,
          gusts: data.noise,
          heading: p.heading,
          sets,
          moves: movedBy(doc),
          keyable: 'force_field.strength, force_field.noise, rotation_euler',
          ...(frame !== undefined && { from_frame: frame }),
          warnings: keyed
            ? ['Keyframes of this wind go over these numbers: say from which `frame` it blows so']
            : [],
        };
      },
    }),
  );
}
