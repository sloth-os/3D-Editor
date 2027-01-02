import { z } from 'zod';
import type { Mat4, Vec3 } from '../../math/types';
import { invert4 } from '../../math/mat4';
import { transformPoint3 } from '../../math/vec3';
import type { ModifierData, ObjectData } from '../../doc/types';
import type { SceneDoc } from '../../doc/scene-doc';
import { characterParts } from '../../character/parts';
import { USUAL_OUTFIT, wornWith } from '../../character/worn';
import type { MeshData } from '../../mesh/types';
import { OperatorError, type OperatorContext } from '../../operators/context';
import { setSelection, vec3 } from '../../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { newId } from '../../util/id';
import { groundHeight, readSet } from '../../sets/write';
import { sceneAir } from '../fields';
import { homeOf, moveHome, setAround, setField } from '../home';
import { PIN_PLACES } from './body';
import { GARMENTS, cutGarment, type GarmentKind } from './garments';
import {
  WASHING,
  curtainSheet,
  flagSheet,
  flatSheet,
  groupOf,
  laundrySheet,
  lineSag,
  sailSheet,
  type Sheet,
  type Washing,
} from './shapes';
import { clothSchema, type ClothParams } from './simulate';

/*
 * Operators of cloth:
 *
 *   fx.cloth_add      a flag, a curtain, a tablecloth, a coat for a character … or an object made cloth
 *   fx.cloth_update   other cloth, other things it touches
 */

/** Custom properties of a cloth (its preset) and of what was made with it (the cloth's id). */
export const CLOTH_PROP = 'fx_cloth';
export const CLOTH_PART_PROP = 'fx_cloth_of';
/** Custom property of a rope: the objects whose copy hangs on it, hidden meanwhile. */
export const TAKEN_PROP = 'fx_rope_took';
export const PINS = 'Cloth Pins';

export const FABRICS = {
  SILK: { weight: 0.07, stiffness: 0.03, damping: 0.15, friction: 0.25 },
  COTTON: { weight: 0.17, stiffness: 0.16, damping: 0.2, friction: 0.5 },
  WOOL: { weight: 0.4, stiffness: 0.24, damping: 0.35, friction: 0.7 },
  CANVAS: { weight: 0.42, stiffness: 0.42, damping: 0.3, friction: 0.5 },
  LEATHER: { weight: 0.9, stiffness: 0.5, damping: 0.45, friction: 0.6 },
} as const;
type Fabric = keyof typeof FABRICS;

interface ClothPreset {
  what: string;
  fabric: Fabric;
  color: [number, number, number];
  /** Width and height (or depth) in metres; clothes: none. */
  size?: [number, number];
}

export const CLOTH_PRESETS = {
  FLAG: { what: 'a flag on a pole', fabric: 'COTTON', color: [0.62, 0.05, 0.05], size: [1.8, 1.15] },
  PENNANT: { what: 'a flag with two tails', fabric: 'SILK', color: [0.75, 0.42, 0.04], size: [2.2, 0.6] },
  BANNER: {
    what: 'a banner that hangs from its top',
    fabric: 'CANVAS',
    color: [0.1, 0.16, 0.4],
    size: [0.9, 2.2],
  },
  CURTAIN: { what: 'a curtain in folds', fabric: 'COTTON', color: [0.55, 0.42, 0.28], size: [1.2, 2.2] },
  TABLECLOTH: { what: 'a cloth over `on`', fabric: 'COTTON', color: [0.78, 0.76, 0.7] },
  BLANKET: {
    what: 'a blanket over `on`: a bed, a sofa, somebody asleep',
    fabric: 'WOOL',
    color: [0.35, 0.2, 0.3],
  },
  SAIL: { what: 'a square sail on a yard', fabric: 'CANVAS', color: [0.72, 0.66, 0.54], size: [3, 2.6] },
  JIB: {
    what: 'a three-cornered sail on a mast',
    fabric: 'CANVAS',
    color: [0.72, 0.66, 0.54],
    size: [2.2, 3.6],
  },
  LAUNDRY: { what: 'washing on a line', fabric: 'COTTON', color: [0.8, 0.8, 0.78], size: [4, 1] },
  COAT: { what: 'a wide coat for `wearer`', fabric: 'WOOL', color: [0.07, 0.1, 0.16] },
  CAPE: { what: 'a cape for `wearer`', fabric: 'WOOL', color: [0.4, 0.04, 0.05] },
  SKIRT: { what: 'a skirt for `wearer`', fabric: 'COTTON', color: [0.2, 0.3, 0.5] },
  SCARF: { what: 'a scarf for `wearer`', fabric: 'WOOL', color: [0.68, 0.1, 0.06] },
  CUSTOM: { what: '`object`, held where `pin` says', fabric: 'COTTON', color: [0.6, 0.6, 0.6] },
} as const satisfies Record<string, ClothPreset>;
type PresetName = keyof typeof CLOTH_PRESETS;
const PRESET_NAMES = Object.keys(CLOTH_PRESETS) as [PresetName, ...PresetName[]];

const isGarment = (p: PresetName): p is GarmentKind => (GARMENTS as readonly string[]).includes(p);

const LAUNDRY_COLOURS: Vec3[] = [
  [0.8, 0.8, 0.78],
  [0.16, 0.32, 0.6],
  [0.8, 0.45, 0.1],
  [0.09, 0.12, 0.26],
  [0.62, 0.12, 0.12],
  [0.35, 0.55, 0.35],
];

const share = z.number().min(0).max(1);
const clothFields = {
  fabric: z
    .enum(Object.keys(FABRICS) as [Fabric, ...Fabric[]])
    .optional()
    .describe('What it is made of: light and soft to heavy and stiff'),
  weight: z.number().min(0.01).max(20).optional().describe('kg for a square metre'),
  stiffness: share.optional().describe('Resistance to folding'),
  wind: z.number().min(0).max(5).optional().describe('How much of the wind it catches (default 1)'),
  loose: z
    .number()
    .min(0)
    .max(20)
    .optional()
    .describe('Farthest any point goes from where it would be without simulation (m); 0: anywhere'),
  thickness: z.number().min(0.0005).max(0.5).optional().describe('Distance it keeps from other things (m)'),
  floor: z.number().nullable().optional().describe('Height of a flat floor (world z); null: none'),
  self: z.boolean().optional().describe('Whether it keeps clear of itself (slower)'),
  steps: z
    .number()
    .int()
    .min(4)
    .max(60)
    .optional()
    .describe('Small steps a frame (default 12): more for fast action'),
  settle: z.number().min(0).max(20).optional().describe('Seconds it hangs before its first frame'),
  start: z
    .number()
    .nullable()
    .optional()
    .describe(
      'Frame it starts at (default: the first of the scene). A shot late in a long film is reached sooner so',
    ),
};
type ClothFields = { [K in keyof typeof clothFields]?: z.infer<(typeof clothFields)[K]> };

function chosen(p: ClothFields): Partial<ClothParams> {
  const { fabric, ...rest } = p;
  const out: Record<string, unknown> = fabric ? { ...FABRICS[fabric] } : {};
  for (const k of Object.keys(clothFields)) {
    const v = (rest as Record<string, unknown>)[k];
    if (k !== 'fabric' && v !== undefined) out[k] = v;
  }
  return out as Partial<ClothParams>;
}

export function objectOf(doc: SceneDoc, ref: string): ObjectData {
  const o = doc.resolveObject(ref);
  if (!o) throw new OperatorError(`There is no object '${ref}'`, 'NOT_FOUND');
  return o;
}

export function meshesOf(doc: SceneDoc, refs: readonly string[]): string[] {
  return refs.flatMap((r) => {
    const o = objectOf(doc, r);
    if (o.type === 'MESH') return [o.id];
    // a figure or a group stands for its meshes
    const all = doc.listObjects();
    const under = (id: string): string[] =>
      all
        .filter((x) => x.parent === id)
        .flatMap((x) => [...(x.type === 'MESH' ? [x.id] : []), ...under(x.id)]);
    const found = under(o.id).slice(0, 12);
    if (!found.length)
      throw new OperatorError(`'${o.name}' has no mesh a cloth could touch`, 'INVALID_PARAMS');
    return found;
  });
}

function boxOf(doc: SceneDoc, ids: readonly string[]): { min: Vec3; max: Vec3 } | null {
  const [min, max]: [Vec3, Vec3] = [
    [Infinity, Infinity, Infinity],
    [-Infinity, -Infinity, -Infinity],
  ];
  for (const id of ids) {
    const o = doc.getObject(id);
    const mesh = o?.data ? doc.getMesh(o.data) : null;
    if (!mesh) continue;
    const m = doc.worldMatrix(id);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const p = transformPoint3(m, [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]);
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p[k]);
        max[k] = Math.max(max[k], p[k]);
      }
    }
  }
  return min[0] <= max[0] ? { min, max } : null;
}

export const modifier = (type: string, name: string, params: Record<string, unknown>): ModifierData => ({
  id: newId(),
  name,
  type,
  show_viewport: true,
  show_render: true,
  show_in_editmode: true,
  show_expanded: true,
  params,
});

export const clothOf = (o: ObjectData): ModifierData | undefined =>
  o.modifiers.find((m) => m.type === 'CLOTH');

/** An upright rod of `length` along an axis from the origin. */
function rod(radius: number, length: number, along: 'X' | 'Z', sag = 0): MeshData {
  const sides = 10;
  const rows = sag > 0 ? 24 : 1;
  const positions: number[] = [];
  const faces: number[][] = [];
  for (let j = 0; j <= rows; j++)
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * 2 * Math.PI;
      const [c, s] = [Math.cos(a) * radius, Math.sin(a) * radius];
      const t = j / rows;
      if (along === 'Z') positions.push(c, s, t * length);
      else positions.push(t * length, c, s - (sag > 0 ? lineSag(length, t) : 0));
    }
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < sides; i++) {
      const k = (i + 1) % sides;
      const q = [j * sides + i, j * sides + k, (j + 1) * sides + k, (j + 1) * sides + i];
      faces.push(along === 'Z' ? q : q.reverse());
    }
  const ring = Array.from({ length: sides }, (_, i) => i);
  faces.push(
    along === 'Z' ? [...ring].reverse() : ring,
    along === 'Z' ? ring.map((i) => rows * sides + i) : [...ring].reverse().map((i) => rows * sides + i),
  );
  return {
    positions,
    faces,
    faceMaterials: faces.map(() => 0),
    faceSmooth: faces.map((f) => f.length === 4),
    uvs: null,
    colors: null,
    edgeAttrs: {},
    looseEdges: [],
  };
}

/** Removes a cloth that fx.cloth_add made with its pole or line; an object made cloth stays, without it. */
export function removeCloth(doc: SceneDoc, id: string): number {
  const o = doc.getObject(id);
  const c = o && clothOf(o);
  if (!o || !c) return 0;
  if (
    o.custom_props[CLOTH_PROP] === 'CUSTOM' ||
    o.custom_props[CLOTH_PROP] === 'SOFT' ||
    o.custom_props[CLOTH_PROP] === undefined
  ) {
    const { [CLOTH_PROP]: _gone, ...props } = o.custom_props;
    doc.updateObject(id, { modifiers: o.modifiers.filter((m) => m !== c), custom_props: props });
    return 1;
  }
  const parts = doc.listObjects().filter((x) => x.custom_props[CLOTH_PART_PROP] === id);
  // what hung on a rope is seen again
  const taken = o.custom_props[TAKEN_PROP];
  for (const x of typeof taken === 'string' ? taken.split(' ') : [])
    if (doc.getObject(x)) doc.updateObject(x, { hide_viewport: false, hide_render: false });
  const ids = [id, ...parts.map((x) => x.id)];
  doc.removeObjects(ids);
  return ids.length;
}

function report(ctx: OperatorContext, id: string, warnings: string[]) {
  const { doc } = ctx;
  const o = doc.getObject(id)!;
  const p = clothSchema.parse(clothOf(o)!.params ?? {});
  const names = (ids: readonly string[]) => ids.map((x) => doc.getObject(x)?.name ?? x);
  return {
    cloth: id,
    name: o.name,
    faces: o.data ? (doc.getMesh(o.data)?.faces.length ?? 0) : 0,
    weight: p.weight,
    stiffness: p.stiffness,
    touches: [...names(p.colliders), ...names(p.wearer)],
    set: doc.getCollection(setAround(doc, o.collection) ?? '')?.name ?? null,
    starts_at_frame: p.start ?? doc.getScene().frame_start,
    in_wind: sceneAir(doc) !== null,
    parts: doc
      .listObjects()
      .filter((x) => x.custom_props[CLOTH_PART_PROP] === id)
      .map((x) => x.name),
    warnings,
  };
}

export function registerClothOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'fx.cloth_add',
      label: 'Add Cloth',
      description:
        `Adds cloth that hangs, lies on things, swings with who wears it and flies in the wind of fx.wind: ${PRESET_NAMES.map(
          (n) => `${n} (${CLOTH_PRESETS[n].what})`,
        ).join(
          '; ',
        )}. The same at every frame, whichever is asked for first; it is worked out frame by frame ` +
        'from its start, so keep `start` near a shot that comes late. Clothes are cut for a character of ' +
        'character.create and follow its animation. Returns its id, what it touches and warnings.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        preset: z.enum(PRESET_NAMES).describe('What it is'),
        name: z.string().min(1).max(100).optional(),
        location: vec3
          .optional()
          .describe(
            'Where it is held: a flag the top of its pole, a curtain the middle of its rail, a jib the top of the mast, washing the left end of its line',
          ),
        facing: z.number().default(0).describe('Degrees it is turned about Z; at 0 its width runs along +X'),
        size: z
          .tuple([z.number().min(0.05).max(100), z.number().min(0.05).max(100)])
          .optional()
          .describe('Width and height (lying cloths: depth) in metres; LAUNDRY: length of the line, any'),
        to: vec3.optional().describe('LAUNDRY: the other end of the line, in place of facing and size'),
        pieces: z
          .array(z.enum(WASHING))
          .min(1)
          .max(16)
          .optional()
          .describe('LAUNDRY: what hangs there, from left to right'),
        pole: z
          .boolean()
          .default(true)
          .describe(
            'FLAG, PENNANT: add the pole down to the ground; LAUNDRY: the line; BANNER, SAIL: the rod on top',
          ),
        on: z.string().optional().describe('TABLECLOTH, BLANKET: the object it is laid over'),
        round: z.boolean().default(false).describe('TABLECLOTH: a round one'),
        wearer: z.string().optional().describe('COAT, CAPE, SKIRT, SCARF: the character'),
        length: share.optional().describe('Clothes: how long, 0 waist (cape: neck) … 1 ankles'),
        width: z
          .number()
          .min(0)
          .max(1.5)
          .optional()
          .describe('Clothes: how far the hem stands off the body (m)'),
        object: z.string().optional().describe('CUSTOM: mesh object that becomes cloth (finely divided)'),
        pin: z.enum(PIN_PLACES).default('TOP').describe('CUSTOM: which side or corners are held'),
        pin_group: z.string().optional().describe('CUSTOM: vertex group with how firmly each point is held'),
        parent: z
          .string()
          .optional()
          .describe('What it goes along with: a boat, a mast (it stays where it is put)'),
        set: setField,
        touches: z
          .array(z.string())
          .max(20)
          .default([])
          .describe('Objects it lies against besides: a mast, a sofa, a character'),
        color: vec3.optional().describe('Colour, scene-linear rgb'),
        fineness: z
          .number()
          .min(0.3)
          .max(3)
          .default(1)
          .describe('2: faces half as large, four times the work'),
        ...clothFields,
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const preset: ClothPreset = CLOTH_PRESETS[p.preset];
        const warnings: string[] = [];
        const fabric = FABRICS[p.fabric ?? preset.fabric];
        const base: Partial<ClothParams> = { pin: 'GROUP', pin_group: PINS, ...fabric };
        const touches = meshesOf(doc, p.touches);
        const colour: Vec3 = p.color ? [...p.color] : [...preset.color];
        const material = (name: string, c: Vec3, roughness = 0.85) =>
          doc.addMaterial({ name, base_color: [c[0], c[1], c[2], 1], roughness });
        const need = (key: 'on' | 'wearer' | 'object', what: string): ObjectData => {
          const ref = p[key];
          if (!ref) throw new OperatorError(`${p.preset} needs \`${key}\`: ${what}`, 'INVALID_PARAMS');
          return objectOf(doc, ref);
        };

        if (p.preset === 'CUSTOM') {
          const o = need('object', 'the mesh that becomes cloth');
          if (o.type !== 'MESH' || !o.data)
            throw new OperatorError(`'${o.name}' is no mesh`, 'INVALID_PARAMS');
          if (clothOf(o))
            throw new OperatorError(
              `'${o.name}' is cloth already: fx.cloth_update changes it`,
              'INVALID_PARAMS',
            );
          const mesh = doc.getMesh(o.data)!;
          if (mesh.faces.length < 50)
            warnings.push(
              `'${o.name}' has only ${mesh.faces.length} faces: it folds where its edges are; subdivide it`,
            );
          if (p.pin_group && !doc.getVertexGroups(o.data).some((g) => g.name === p.pin_group))
            throw new OperatorError(
              `'${o.name}' has no vertex group '${p.pin_group}' (${
                doc
                  .getVertexGroups(o.data)
                  .map((g) => g.name)
                  .join(', ') || 'none'
              })`,
              'NOT_FOUND',
            );
          const params = clothSchema.parse({
            ...fabric,
            pin: p.pin_group ? 'GROUP' : p.pin,
            pin_group: p.pin_group ?? '',
            colliders: touches.filter((t) => t !== o.id),
            ...chosen(p),
          });
          // after what poses it, before what refines it
          const list = [...o.modifiers];
          const late = list.findIndex((m) => ['SUBSURF', 'SOLIDIFY', 'BEVEL'].includes(m.type));
          list.splice(late < 0 ? list.length : late, 0, modifier('CLOTH', 'Cloth', params));
          doc.updateObject(o.id, {
            modifiers: list,
            custom_props: { ...o.custom_props, [CLOTH_PROP]: 'CUSTOM' },
          });
          return report(ctx, o.id, warnings);
        }

        const add = (
          name: string,
          made: Sheet,
          groups: Parameters<SceneDoc['setVertexGroups']>[1],
          place: { location: Vec3; turn: number; parent: string | null; collection?: string },
          materials: string[],
          modifiers: ModifierData[],
        ): string => {
          const data = doc.addMesh(name, made.mesh);
          doc.setVertexGroups(data, [...groups, groupOf(PINS, made.held)]);
          return doc.addObject({
            type: 'MESH',
            name,
            data,
            location: place.location,
            rotation_euler: [0, 0, place.turn],
            parent: place.parent,
            ...(place.collection && { collection: place.collection }),
            material_slots: materials,
            modifiers,
            custom_props: { [CLOTH_PROP]: p.preset },
          });
        };
        const label = p.name ?? `${p.preset[0]}${p.preset.slice(1).toLowerCase()}`;

        if (isGarment(p.preset)) {
          const who = need('wearer', 'the character who wears it');
          const actor =
            who.type === 'ARMATURE'
              ? who
              : (doc.getObject(String(who.custom_props.desk_actor ?? '')) ?? doc.getObject(who.parent ?? ''));
          const arm = actor?.type === 'ARMATURE' && actor.data ? doc.getArmature(actor.data) : null;
          if (!actor || !arm)
            throw new OperatorError(
              `'${who.name}' is no character: clothes need its bones`,
              'INVALID_PARAMS',
            );
          const known = characterParts(doc, actor.id);
          const skinned = known.size
            ? [...known]
                .filter(([k]) => !/^(Hair|Eyes|Head|Sneakers|Shoes|Boots)/i.test(k))
                .map(([, v]) => v)
                // (what it has on as a rule, not what it owns besides)
                .filter((v) => wornWith(doc.getObject(v)?.custom_props)?.includes(USUAL_OUTFIT) ?? true)
            : doc
                .listObjects()
                .filter((o) => o.modifiers.some((m) => m.type === 'ARMATURE' && m.params.object === actor.id))
                .map((o) => o.id);
          const bodies = skinned
            .map((id) => doc.getObject(id)!)
            .filter((o) => o.data && !clothOf(o) && (doc.getMesh(o.data)?.faces.length ?? 0) > 0);
          // a scarf goes over the collar of what is worn already, and lies on it
          const worn =
            p.preset === 'SCARF'
              ? doc
                  .listObjects()
                  .filter(
                    (o) =>
                      o.parent === actor.id && ['COAT', 'CAPE'].includes(String(o.custom_props[CLOTH_PROP])),
                  )
              : [];
          const cut = cutGarment(
            {
              bones: arm.bones,
              parts: [...bodies, ...worn].map((o) => ({
                mesh: doc.getMesh(o.data!)!,
                groups: doc.getVertexGroups(o.data!).filter((g) => g.name !== PINS),
              })),
            },
            {
              kind: p.preset,
              length: p.length ?? { COAT: 0.72, CAPE: 0.78, SKIRT: 0.5, SCARF: 0.45 }[p.preset],
              width: p.width ?? { COAT: 0.2, CAPE: 0.24, SKIRT: 0.16, SCARF: 0 }[p.preset],
              size: 0.034 / p.fineness,
              collar: p.preset === 'COAT' || p.preset === 'CAPE',
            },
          );
          if (!cut)
            throw new OperatorError(
              `'${actor.name}' has not the bones clothes need (hips, chest, neck, head, foot.L): character.create makes such figures`,
              'INVALID_PARAMS',
            );
          const params = clothSchema.parse({
            ...base,
            thickness: 0.016,
            settle: 1.5,
            // (the body before it takes most of the wind)
            wind: p.preset === 'CAPE' || p.preset === 'SCARF' ? 1 : 0.5,
            wearer: bodies.map((o) => o.id),
            colliders: [...touches, ...worn.map((o) => o.id)],
            ...chosen(p),
          });
          const id = add(
            p.name ?? `${actor.name}.${label}`,
            cut,
            cut.groups,
            { location: [0, 0, 0], turn: 0, parent: actor.id, collection: actor.collection },
            [material(`${actor.name} ${label}`, colour)],
            [modifier('ARMATURE', 'Armature', { object: actor.id }), modifier('CLOTH', 'Cloth', params)],
          );
          setSelection(ctx, [id], id);
          return report(ctx, id, warnings);
        }

        const parent = p.parent ? objectOf(doc, p.parent) : null;
        const inv: Mat4 | null = parent ? invert4(doc.worldMatrix(parent.id)) : null;
        const cell = 1 / p.fineness;
        let [w, h] = p.size ?? preset.size ?? [1, 1];
        let at: Vec3 = p.location ? [...p.location] : [0, 0, 2.2];
        let turn = (p.facing * Math.PI) / 180;
        let made: Sheet;
        let materials: string[] = [];
        const extra: Partial<ClothParams> = {};
        const rods: { name: string; mesh: MeshData; at: Vec3; turn: number; color: Vec3 }[] = [];
        const wood: Vec3 = [0.2, 0.12, 0.06];

        if (p.preset === 'TABLECLOTH' || p.preset === 'BLANKET') {
          const under = need('on', 'the object it is laid over');
          const ids = meshesOf(doc, [under.id]);
          const box = boxOf(doc, ids);
          if (!box) throw new OperatorError(`'${under.name}' has no size to cover`, 'INVALID_PARAMS');
          const drop = p.preset === 'TABLECLOTH' ? 0.3 : 0.22;
          if (!p.size) [w, h] = [box.max[0] - box.min[0] + 2 * drop, box.max[1] - box.min[1] + 2 * drop];
          at = p.location
            ? [p.location[0], p.location[1], Math.max(p.location[2], box.max[2] + 0.03)]
            : [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, box.max[2] + 0.03];
          made = flatSheet(w, h, Math.max(0.02, Math.min(0.07, Math.max(w, h) / 45)) * cell, p.round);
          extra.colliders = [...new Set([...ids, ...touches])];
          const around = setAround(doc, under.collection);
          const set = around ? readSet(doc, around) : null;
          const ground = set && groundHeight(doc, set, at[0], at[1]);
          extra.floor = Math.min(ground ?? 0, box.min[2]);
          extra.thickness = 0.015;
          extra.self = true;
          extra.settle = 3;
        } else if (p.preset === 'LAUNDRY') {
          let long = w;
          if (p.to) {
            const d = [p.to[0] - at[0], p.to[1] - at[1]];
            long = Math.hypot(d[0], d[1]);
            if (long < 0.5)
              throw new OperatorError('`to` lies less than half a metre from `location`', 'INVALID_PARAMS');
            turn = Math.atan2(d[1], d[0]);
            if (Math.abs(p.to[2] - at[2]) > 0.1 * long)
              warnings.push('The line is hung level, at the height of `location`');
          }
          const all: Washing[] = p.pieces ?? ['TOWEL', 'SHIRT', 'SHEET', 'TROUSERS', 'SHIRT', 'TOWEL'];
          const pieces: Washing[] = [];
          const wide: Record<Washing, number> = { SHEET: 1.6, TOWEL: 0.7, SHIRT: 0.95, TROUSERS: 0.54 };
          let left = long - 0.1;
          for (const k of all) if ((left -= wide[k]) >= 0 || p.pieces) pieces.push(k);
          if (left < 0 && p.pieces)
            warnings.push('The line is short for so much washing: the pieces lie over each other');
          if (!pieces.length) pieces.push('TOWEL');
          made = laundrySheet(long, pieces, 0.05 * cell);
          const paint = p.color ? [colour] : LAUNDRY_COLOURS;
          materials = pieces.map((_, i) => material(`${label} ${i + 1}`, paint[i % paint.length]));
          if (p.pole)
            rods.push({ name: 'Line', mesh: rod(0.004, long, 'X', 1), at, turn, color: [0.5, 0.48, 0.42] });
        } else {
          const size = Math.max(0.018, Math.min(0.12, Math.sqrt(w * h) / 32)) * cell;
          if (p.preset === 'FLAG' || p.preset === 'PENNANT') {
            made = flagSheet(w, h, size, p.preset === 'PENNANT');
            if (p.pole) {
              const long = Math.max(h + 0.3, at[2]);
              const r = Math.max(0.012, 0.012 * w);
              const back: Vec3 = [
                at[0] - Math.cos(turn) * r,
                at[1] - Math.sin(turn) * r,
                at[2] - long + 0.05,
              ];
              rods.push({ name: 'Pole', mesh: rod(r, long, 'Z'), at: back, turn, color: [0.55, 0.55, 0.52] });
            }
          } else if (p.preset === 'CURTAIN')
            made = curtainSheet(w, h, Math.min(0.09, size * 1.4), Math.max(3, Math.round(w * 6)), 1);
          else if (p.preset === 'BANNER') made = curtainSheet(w, h, size, 0, 0);
          else {
            made = sailSheet(w, h, size, p.preset === 'SAIL');
            extra.size = 1.04;
          }
          if (p.pole && (p.preset === 'BANNER' || p.preset === 'SAIL')) {
            const long = w * 1.12;
            const r = p.preset === 'SAIL' ? 0.018 * w : 0.014;
            const start: Vec3 = [
              at[0] - (Math.cos(turn) * long) / 2,
              at[1] - (Math.sin(turn) * long) / 2,
              at[2] + r,
            ];
            rods.push({ name: 'Rod', mesh: rod(r, long, 'X'), at: start, turn, color: wood });
          }
        }
        const home = homeOf(doc, p.set, {
          at,
          frame: ctx.state.frame,
          object: parent ?? (p.on ? doc.resolveObject(p.on) : null),
        });
        warnings.push(...home.warnings);
        const local = (v: Vec3): Vec3 => (inv ? transformPoint3(inv, v) : v);
        const lt = parent && inv ? turn + Math.atan2(inv[1], inv[0]) : turn;
        const params = clothSchema.parse({ ...base, colliders: touches, ...extra, ...chosen(p) });
        const id = add(
          label,
          made,
          [],
          { location: local(at), turn: lt, parent: parent?.id ?? null, collection: home.collection },
          materials.length ? materials : [material(label, colour)],
          [modifier('CLOTH', 'Cloth', params)],
        );
        for (const r of rods)
          doc.addObject({
            type: 'MESH',
            name: `${label} ${r.name}`,
            data: doc.addMesh(`${label} ${r.name}`, r.mesh),
            location: local(r.at),
            rotation_euler: [0, 0, parent && inv ? r.turn + Math.atan2(inv[1], inv[0]) : r.turn],
            parent: parent?.id ?? null,
            ...(home.collection && { collection: home.collection }),
            material_slots: [material(`${label} ${r.name}`, r.color, 0.6)],
            custom_props: { [CLOTH_PART_PROP]: id },
          });
        if (!sceneAir(doc) && ['FLAG', 'PENNANT', 'SAIL', 'JIB', 'LAUNDRY'].includes(p.preset))
          warnings.push('There is no wind: it hangs down until fx.wind sets one');
        setSelection(ctx, [id], id);
        return report(ctx, id, warnings);
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'fx.cloth_update',
      label: 'Change Cloth',
      description:
        'Changes a cloth, a rope or a soft body: what it is made of, what it touches (`touches` adds, `not_touches` takes away), where it ' +
        'starts. fx.remove takes it away (an object of your own stays, without cloth). Returns what fx.cloth_add returns.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        cloth: z.string().describe('The cloth (id or name)'),
        touches: z.array(z.string()).max(20).default([]).describe('Objects it touches from now on'),
        not_touches: z.array(z.string()).max(20).default([]).describe('Objects it passes through again'),
        wobble: z
          .number()
          .min(0.5)
          .max(25)
          .optional()
          .describe('Soft bodies: how often a second they swing to and fro'),
        squash: z.number().min(0).max(0.95).optional().describe('Soft bodies: how far they are pressed flat'),
        set: setField,
        ...clothFields,
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = objectOf(doc, p.cloth);
        const c = clothOf(o);
        if (!c)
          throw new OperatorError(
            `'${o.name}' is no cloth (cloths: ${
              doc
                .listObjects()
                .filter(clothOf)
                .map((x) => `'${x.name}'`)
                .join(', ') || 'none; fx.cloth_add makes one'
            })`,
            'INVALID_PARAMS',
          );
        const was = clothSchema.parse(c.params ?? {});
        const out = new Set(meshesOf(doc, p.not_touches));
        const colliders = [...new Set([...was.colliders, ...meshesOf(doc, p.touches)])].filter(
          (x) => !out.has(x) && x !== o.id && !was.wearer.includes(x),
        );
        if ((p.wobble !== undefined || p.squash !== undefined) && !was.soft)
          throw new OperatorError(
            `'${o.name}' is no soft body: \`wobble\` and \`squash\` belong to those of fx.soft_add`,
            'INVALID_PARAMS',
          );
        const params = clothSchema.parse({
          ...was,
          colliders,
          ...chosen(p),
          ...(p.wobble !== undefined && { soft: p.wobble }),
          ...(p.squash !== undefined && { squash: p.squash }),
        });
        doc.updateObject(o.id, { modifiers: o.modifiers.map((m) => (m === c ? { ...m, params } : m)) });
        if (p.set !== undefined)
          for (const x of [o, ...doc.listObjects().filter((x) => x.custom_props[CLOTH_PART_PROP] === o.id)])
            moveHome(doc, x.id, p.set);
        return report(ctx, o.id, []);
      },
    }),
  );
}
