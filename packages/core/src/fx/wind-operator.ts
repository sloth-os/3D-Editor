import { z } from 'zod';
import type { Vec3 } from '../math/types';
import type { ForceFieldData, ObjectData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { OperatorError } from '../operators/context';
import { vec3 } from '../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { listSets } from '../sets/write';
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
        sets: z.boolean().default(true).describe('Whether the plants of all sets sway in it too'),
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
          return listSets(doc).map((s) => {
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
        let id = known?.id;
        if (id) doc.updateObject(id, { ...patch, ...(p.name && { name: p.name }) });
        else
          id = doc.addObject({
            type: 'EMPTY',
            name: p.name ?? 'Wind',
            location: [0, 0, 3],
            ...patch,
            empty_display_type: 'SINGLE_ARROW',
            empty_display_size: 2,
            custom_props: { scene_wind: true },
          });
        // (how plants lean: the share for this speed)
        const sway = Math.min(1, p.speed === undefined ? w.sway : Math.pow(speed / 15, 0.75));
        const sets = setWinds(Math.round(sway * 100) / 100, Math.round(a * 1e4) / 1e4);
        const keyed = doc.listFCurves(id).filter((c) => /^(force_field|rotation)/.test(c.path));
        return {
          object: id,
          name: doc.getObject(id)!.name,
          speed,
          gusts: data.noise,
          heading: p.heading,
          sets,
          moves: movedBy(doc),
          keyable: 'force_field.strength, force_field.noise, rotation_euler',
          warnings: keyed.length ? ['Keyframes of this wind go over these numbers'] : [],
        };
      },
    }),
  );
}
