import { z } from 'zod';
import type { Vec3 } from '../../math/types';
import { invert4, multiply4 } from '../../math/mat4';
import { transformPoint3 } from '../../math/vec3';
import type { FloatData, ObjectData } from '../../doc/types';
import type { SceneDoc } from '../../doc/scene-doc';
import { ROOT_COLLECTION_ID } from '../../doc/types';
import { OperatorError, type OperatorContext } from '../../operators/context';
import { setSelection, vec3 } from '../../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { listSets, readSet, type SetRecord } from '../../sets/write';
import { FrameState } from '../../eval/frame-state';
import { tieAboard } from '../../film/aboard';
import { homeOf, setAround } from '../home';
import { oceanOf, floatWater } from './float';
import { waterCells } from './mesh';
import {
  WATER_PROP,
  addWater,
  fineAreas,
  groundOf,
  kindParams,
  setWaters,
  shoreArea,
  waterRecord,
  type WaterRecord,
} from './place';
import { WATER_KINDS, WATER_KIND_NAMES, type WaterKindName } from './presets';
import type { OceanParams } from './settings';

/*
 * Operators of moving water:
 *
 *   fx.ocean_add      a sea, lake, pond or river, in place of a set's still water or anywhere
 *   fx.ocean_update   changes one: other waves, foam, colours, what stands in it now
 *   fx.float          lets a boat or a barrel ride the waves, with its wake
 */

const kindList = WATER_KIND_NAMES.map((n) => `${n} (${WATER_KINDS[n].description})`).join('; ');
const colour = z.tuple([z.number().min(0).max(4), z.number().min(0).max(4), z.number().min(0).max(4)]);

const waterFields = {
  height: z.number().min(0).max(20).optional().describe('Height of the higher waves, trough to crest (m)'),
  length: z.number().min(0.5).max(400).optional().describe('From crest to crest of the main waves (m)'),
  heading: z
    .number()
    .optional()
    .describe(
      'Where the waves run to, degrees from +X towards +Y (90: +Y); default: with the wind if there is one',
    ),
  chop: z.number().min(0).max(1).optional().describe('0 round … 1 sharp crests'),
  ripples: z.number().min(0).max(1).optional().describe('Small ripples: 0 glass … 1 a stiff wind'),
  foam: z.number().min(0).max(1).optional().describe('White crests: 0 none … 1 everywhere'),
  surf: z.number().min(0).max(4).optional().describe('Height of the surf that runs onto shores (m)'),
  flow: z
    .tuple([z.number().min(-10).max(10), z.number().min(-10).max(10)])
    .optional()
    .describe('Stream in m/s along x and y, for rivers and tides'),
  deep: colour.optional().describe('Colour of the deep water, scene-linear rgb (dark: [0.006, 0.028, 0.04])'),
  shallow: colour.optional().describe('Colour over shallow ground and of light through crests, scene-linear'),
  clarity: z
    .number()
    .min(0.05)
    .max(40)
    .optional()
    .describe('Depth at which the ground is no longer seen (m)'),
  speed: z.number().min(0).max(5).optional().describe('1 as in nature; 0.7 makes the water look larger'),
  seed: z.number().int().min(0).max(1e6).optional(),
};

type WaterFields = { [K in keyof typeof waterFields]?: z.infer<(typeof waterFields)[K]> };

function changes(p: WaterFields): Partial<OceanParams> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(waterFields)) {
    const v = (p as Record<string, unknown>)[k];
    if (v === undefined) continue;
    if (k === 'flow') [out.flow_x, out.flow_y] = v as [number, number];
    else out[k] = v;
  }
  return out as Partial<OceanParams>;
}

/** Where the wind of the scene blows to (degrees), null without wind. */
function windHeading(doc: SceneDoc): number | null {
  const o = doc.listObjects().find((x) => x.force_field?.type === 'WIND' && x.force_field.strength > 0);
  if (!o) return null;
  const m = doc.worldMatrix(o.id);
  return Math.hypot(m[8], m[9]) > 1e-3 ? (Math.atan2(m[9], m[8]) * 180) / Math.PI : null;
}

const r2 = (v: number): number => Math.round(v * 100) / 100;

function requireWater(doc: SceneDoc, ref: string | undefined): ObjectData {
  const waters = doc.listObjects().filter((o) => oceanOf(o));
  if (!ref) {
    if (waters.length === 1) return waters[0];
    throw new OperatorError(
      waters.length
        ? `There are several waters: name one of ${waters.map((o) => `'${o.name}'`).join(', ')}`
        : 'There is no moving water: add one with fx.ocean_add',
      'INVALID_PARAMS',
    );
  }
  const o = doc.resolveObject(ref);
  if (!o) throw new OperatorError(`There is no object '${ref}'`, 'NOT_FOUND');
  if (!oceanOf(o))
    throw new OperatorError(
      `'${o.name}' is no moving water` +
        (waters.length ? ` (waters: ${waters.map((w) => `'${w.name}'`).join(', ')})` : ': fx.ocean_add'),
      'INVALID_PARAMS',
    );
  return o;
}

function report(doc: SceneDoc, id: string, warnings: string[]) {
  const o = doc.getObject(id)!;
  const p = oceanOf(o)!.params;
  const m = doc.worldMatrix(id);
  const seconds = Math.sqrt((2 * Math.PI * p.length) / 9.81);
  return {
    water: id,
    name: o.name,
    kind: waterRecord(o)?.kind ?? null,
    level: r2(m[14]),
    waves: {
      height: p.height,
      length: p.length,
      seconds_from_crest_to_crest: r2(seconds),
      heading: r2(p.heading),
    },
    foam: p.foam,
    surf: p.surf,
    shape: p.shape,
    ...(p.shape === 'OPEN' && {
      reach: p.reach,
      fine_areas: p.areas.map(([x, y, hx, hy]) => ({ x: r2(x + m[12]), y: r2(y + m[13]), half: [hx, hy] })),
      cells: waterCells(p.areas as [number, number, number, number][], p.cell, p.reach),
    }),
    shores: p.ground.length,
    floating: doc
      .listObjects()
      .filter((x) => x.float?.water === id)
      .map((x) => x.name),
    keyable: `modifiers["Ocean"].height, .foam, .ripples, .surf`,
    warnings,
  };
}

/** Size of a floating thing along its own x and y axes, its children included, and its largest mesh: the hull. */
function hullOf(doc: SceneDoc, o: ObjectData): { x: number; y: number; mesh: string } | null {
  const inv = invert4(doc.worldMatrix(o.id));
  if (!inv) return null;
  const all = doc.listObjects();
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  let mesh = '';
  let largest = -1;
  const visit = (id: string, depth: number): void => {
    const t = doc.getObject(id);
    if (!t || depth > 8 || t.type === 'ARMATURE') return;
    const p = t.type === 'MESH' && t.data ? (doc.getMesh(t.data)?.positions ?? []) : [];
    if (p.length) {
      const m = multiply4(inv, doc.worldMatrix(id));
      let [a0, b0, a1, b1] = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = 0; i < p.length; i += 3) {
        const q = transformPoint3(m, [p[i], p[i + 1], p[i + 2]]);
        a0 = Math.min(a0, q[0]);
        a1 = Math.max(a1, q[0]);
        b0 = Math.min(b0, q[1]);
        b1 = Math.max(b1, q[1]);
      }
      const size = (a1 - a0) * (b1 - b0);
      if (size > largest) [largest, mesh] = [size, id];
      [x0, y0, x1, y1] = [Math.min(x0, a0), Math.min(y0, b0), Math.max(x1, a1), Math.max(y1, b1)];
    }
    for (const child of all) if (child.parent === id) visit(child.id, depth + 1);
  };
  visit(o.id, 0);
  const m = doc.worldMatrix(o.id);
  const [sx, sy] = [Math.hypot(m[0], m[1], m[2]), Math.hypot(m[4], m[5], m[6])];
  return x0 <= x1 ? { x: (x1 - x0) * sx, y: (y1 - y0) * sy, mesh } : null;
}

/** Puts an object on a water and notes its wake there. */
export function floatObject(
  doc: SceneDoc,
  o: ObjectData,
  water: ObjectData,
  p: { length?: number; width?: number; tilt?: number; drift?: number; wake?: boolean },
): FloatData {
  const hull = hullOf(doc, o);
  const known = o.float ?? null;
  const along: 'X' | 'Y' = hull ? (hull.x > hull.y * 1.05 ? 'X' : 'Y') : (known?.along ?? 'Y');
  const [long, wide] = hull ? [Math.max(hull.x, hull.y), Math.min(hull.x, hull.y)] : [1, 1];
  const float: FloatData = {
    water: water.id,
    length: r2(p.length ?? known?.length ?? Math.max(0.1, long)),
    width: r2(p.width ?? known?.width ?? Math.max(0.1, wide)),
    along,
    tilt: p.tilt ?? known?.tilt ?? 0.85,
    drift: p.drift ?? known?.drift ?? 0.35,
  };
  doc.updateObject(o.id, { float });
  setWake(doc, water, o.id, p.wake ?? true, [float.length, float.width], hull?.mesh ?? null);
  return float;
}

/** What the water knows of a floating thing: the wake it leaves, and the hull that keeps the water out. */
function setWake(
  doc: SceneDoc,
  water: ObjectData,
  id: string,
  wake: boolean,
  size: [number, number],
  hull: string | null,
): void {
  const w = doc.getObject(water.id)!;
  const { modifier, params } = oceanOf(w)!;
  const pairs = params.wakes.map((x, i) => [x, params.wake_sizes[i] ?? [4, 1.6]] as const);
  const rest = pairs.filter(([x]) => x !== id);
  if (wake && rest.length < 12) rest.push([id, size]);
  // (the hull of a thing is itself or one of its children)
  const own = (x: string | null, depth = 0): boolean =>
    !!x && depth < 10 && (x === id || own(doc.getObject(x)?.parent ?? null, depth + 1));
  const hulls = params.hulls.filter((h) => doc.getObject(h) && !own(h));
  if (hull && hulls.length < 12) hulls.push(hull);
  const next = { wakes: rest.map((x) => x[0]), wake_sizes: rest.map((x) => x[1]), hulls };
  doc.updateObject(water.id, {
    modifiers: w.modifiers.map((m) =>
      m.id === modifier.id ? { ...m, params: { ...m.params, ...next } } : m,
    ),
  });
}

/** Ends the floating of an object, and its wake. */
export function endFloat(doc: SceneDoc, o: ObjectData): void {
  const water = o.float && doc.getObject(o.float.water);
  if (water && oceanOf(water)) setWake(doc, water, o.id, false, [1, 1], null);
  doc.updateObject(o.id, { float: null });
}

/** Removes a water: the still plane it stood for is seen again, and what floated on it stands still. */
export function removeWater(doc: SceneDoc, id: string): number {
  const o = doc.getObject(id);
  if (!o || !oceanOf(o)) return 0;
  const record = waterRecord(o);
  for (const f of doc.listObjects()) if (f.float?.water === id) doc.updateObject(f.id, { float: null });
  if (record?.replaces && doc.getObject(record.replaces))
    doc.updateObject(record.replaces, { hide_render: false, hide_viewport: false });
  const material = o.material_slots[0];
  doc.removeObjects([id]);
  if (material && !doc.listObjects().some((x) => x.material_slots.includes(material)))
    doc.removeMaterial(material);
  return 1;
}

/** Things to float, each found or refused. */
function thingsOf(ctx: OperatorContext, refs: readonly string[]): ObjectData[] {
  return refs.map((r) => {
    const o = ctx.doc.resolveObject(r);
    if (!o) throw new OperatorError(`There is no object '${r}'`, 'NOT_FOUND');
    if (oceanOf(o)) throw new OperatorError(`'${o.name}' is a water itself`, 'INVALID_PARAMS');
    return o;
  });
}

export function registerWaterOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'fx.ocean_add',
      label: 'Add Moving Water',
      description:
        `Adds water that moves by itself: ${kindList}. ` +
        'With `set` it takes the place of the still water of a set (its level, its shores, rocks and posts: the ' +
        'waves lie down towards them and break into foam); with `surface` it moves an object you made (a pond, a ' +
        'river); else it is open water to the horizon at `level`. Boats ride it with fx.float (or `floats`). It ' +
        'is a mesh object with the modifier OCEAN, whose height, foam, ripples and surf can be keyed (a storm that ' +
        'grows). Returns its id, level, waves, fine areas and warnings.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        kind: z
          .enum(WATER_KIND_NAMES)
          .default('BREEZE')
          .describe('What water it is; the numbers below change it'),
        name: z.string().min(1).max(100).optional(),
        set: z
          .string()
          .optional()
          .describe('Set (id of its collection or root, or its name) whose still water it replaces'),
        surface: z
          .string()
          .optional()
          .describe(
            'Object whose own surface becomes the water, with its outline (a flat, finely divided mesh)',
          ),
        level: z
          .number()
          .min(-1e4)
          .max(1e4)
          .optional()
          .describe('Height of the still water (default 0, or the set’s)'),
        location: vec3
          .optional()
          .describe('Middle of an open water, where it is finest (default: where things stand in it)'),
        focus: z
          .array(z.string())
          .max(5)
          .default([])
          .describe('More places where it has to be fine: cameras, boats (names), e.g. a boat far out'),
        floats: z
          .array(z.string())
          .max(12)
          .default([])
          .describe('Objects that ride it from now on (fx.float)'),
        ...waterFields,
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const warnings: string[] = [];
        const kind: WaterKindName = p.kind;
        const own = changes(p);
        const wind = own.heading === undefined ? windHeading(doc) : null;
        if (wind !== null) own.heading = Math.round(wind);
        const floats = thingsOf(ctx, p.floats);
        let set: SetRecord | null = null;
        let level = p.level ?? p.location?.[2] ?? 0;
        let replaces: ObjectData | null = null;
        if (p.set) {
          set = readSet(doc, p.set) ?? listSets(doc).find((s) => s.name === p.set) ?? null;
          if (!set)
            throw new OperatorError(
              `There is no set '${p.set}' (sets: ${
                listSets(doc)
                  .map((s) => `'${s.name}'`)
                  .join(', ') || 'none'
              })`,
              'NOT_FOUND',
            );
          const waters = setWaters(doc, set);
          if (!waters.length)
            throw new OperatorError(
              `The set '${set.name}' has no open water; give \`level\` instead of \`set\` to add one`,
              'INVALID_PARAMS',
            );
          const taken = doc.listObjects().find((o) => waterRecord(o)?.replaces === waters[0].object.id);
          if (taken)
            throw new OperatorError(
              `'${taken.name}' is already the water of '${set.name}': change it with fx.ocean_update`,
              'INVALID_PARAMS',
            );
          replaces = waters[0].object;
          level = p.level ?? waters[0].level + doc.worldMatrix(set.root)[14];
        }
        if (p.surface) {
          const o = doc.resolveObject(p.surface);
          if (!o) throw new OperatorError(`There is no object '${p.surface}'`, 'NOT_FOUND');
          if (o.type !== 'MESH' || !o.data)
            throw new OperatorError(`'${o.name}' is no mesh`, 'INVALID_PARAMS');
          if (oceanOf(o)) throw new OperatorError(`'${o.name}' already is a moving water`, 'INVALID_PARAMS');
          const faces = doc.getMesh(o.data)?.faces.length ?? 0;
          if (faces < 60)
            warnings.push(
              `'${o.name}' has ${faces} faces: its waves are drawn as light and shade only; subdivide it for real ones`,
            );
          const record: WaterRecord = { kind, set: null, replaces: o.id };
          const id = addWater(doc, {
            name: p.name ?? `${o.name} Water`,
            location: [0, 0, 0],
            parent: o.id,
            collection: o.collection,
            record,
            params: kindParams(kind, { ...own, shape: 'MESH' }),
            mesh: o.data,
          });
          doc.updateObject(o.id, { hide_render: true, hide_viewport: true });
          for (const f of floats) floatObject(doc, f, doc.getObject(id)!, {});
          if (floats.length) tieAboard(doc);
          setSelection(ctx, [id], id);
          return report(doc, id, warnings);
        }
        const floating = new Set(floats.map((f) => f.id));
        const home = homeOf(doc, set?.collection, { at: p.location ?? null, frame: ctx.state.frame });
        const ground = groundOf(
          doc,
          level,
          new Set([...floating, ...(replaces ? [replaces.id] : [])]),
          p.location ? { x: p.location[0], y: p.location[1], r: 90 } : null,
          home.collection ?? null,
        );
        if (ground.left)
          warnings.push(`${ground.left} small things that stand in it are not known to it (no foam at them)`);
        warnings.push(...home.warnings);
        const at: Vec3 = [p.location?.[0] ?? 0, p.location?.[1] ?? 0, level];
        const parent = set ? set.root : null;
        const local = parent
          ? transformPoint3(invert4(doc.worldMatrix(parent)) ?? doc.worldMatrix(parent), [
              doc.worldMatrix(parent)[12],
              doc.worldMatrix(parent)[13],
              level,
            ])
          : at;
        const id = addWater(doc, {
          name: p.name ?? (set ? `${set.name} ${WATER_KINDS[kind].label}` : WATER_KINDS[kind].label),
          location: local,
          parent,
          collection: replaces?.collection ?? home.collection ?? ROOT_COLLECTION_ID,
          record: { kind, set: set?.root ?? null, replaces: replaces?.id ?? null },
          params: kindParams(kind, own),
        });
        if (replaces) doc.updateObject(replaces.id, { hide_render: true, hide_viewport: true });
        const inv = invert4(doc.worldMatrix(id)) ?? doc.worldMatrix(id);
        const places = [
          ...p.focus.map((f) => {
            const o = doc.resolveObject(f);
            if (!o) throw new OperatorError(`There is no object '${f}'`, 'NOT_FOUND');
            return o;
          }),
          ...floats,
        ].map((o) => {
          const m = doc.worldMatrix(o.id);
          const q = transformPoint3(inv, [m[12], m[13], m[14]]);
          return { x: q[0], y: q[1], r: 28 };
        });
        const shore = shoreArea(doc, ground.ids, doc.worldMatrix(id));
        const fine = fineAreas(p.location && !shore ? [0, 0, 40, 40] : shore, places);
        const o = doc.getObject(id)!;
        const { modifier } = oceanOf(o)!;
        doc.updateObject(id, {
          modifiers: [{ ...modifier, params: { ...modifier.params, ...fine, ground: ground.ids } }],
        });
        for (const f of floats) floatObject(doc, f, doc.getObject(id)!, {});
        if (floats.length) tieAboard(doc);
        setSelection(ctx, [id], id);
        return report(doc, id, warnings);
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'fx.ocean_update',
      label: 'Change Moving Water',
      description:
        'Changes a water of fx.ocean_add: another `kind`, or single numbers of it. `refresh` looks again for what ' +
        'lies under it and stands in it, after the shore, a pier or rocks were changed. fx.remove takes it away ' +
        'and shows the still water again. Returns what fx.ocean_add returns.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        water: z.string().optional().describe('The water (id or name); not needed when there is only one'),
        kind: z.enum(WATER_KIND_NAMES).optional().describe('Make it another water; numbers given here stay'),
        refresh: z.boolean().default(false).describe('Look again for shores, rocks and posts'),
        focus: z
          .array(z.string())
          .max(5)
          .optional()
          .describe('Places where it has to be fine besides the shore'),
        ...waterFields,
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = requireWater(doc, p.water);
        const { modifier, params } = oceanOf(o)!;
        const record = waterRecord(o);
        const own = changes(p);
        const kept = {
          shape: params.shape,
          heading: params.heading,
          seed: params.seed,
          areas: params.areas,
          cell: params.cell,
          ground: params.ground,
          wakes: params.wakes,
          wake_sizes: params.wake_sizes,
          hulls: params.hulls,
        };
        let next: OceanParams = p.kind
          ? kindParams(p.kind, { ...kept, ...own })
          : kindParams(record?.kind ?? 'BREEZE', { ...params, ...own });
        const warnings: string[] = [];
        if ((p.refresh || p.focus) && next.shape === 'OPEN') {
          const world = doc.worldMatrix(o.id);
          const inv = invert4(world) ?? world;
          const ground = groundOf(
            doc,
            world[14],
            new Set([o.id, ...(record?.replaces ? [record.replaces] : [])]),
            null,
            setAround(doc, o.collection),
          );
          const places = (p.focus ?? []).map((f) => {
            const t = doc.resolveObject(f);
            if (!t) throw new OperatorError(`There is no object '${f}'`, 'NOT_FOUND');
            const m = doc.worldMatrix(t.id);
            const q = transformPoint3(inv, [m[12], m[13], m[14]]);
            return { x: q[0], y: q[1], r: 28 };
          });
          const fine = fineAreas(shoreArea(doc, ground.ids, world), places);
          next = { ...next, ...fine, ground: ground.ids };
        }
        if (p.kind && record)
          doc.updateObject(o.id, {
            custom_props: { ...o.custom_props, [WATER_PROP]: JSON.stringify({ ...record, kind: p.kind }) },
          });
        doc.updateObject(o.id, {
          modifiers: o.modifiers.map((m) =>
            m.id === modifier.id ? { ...m, params: next as unknown as Record<string, unknown> } : m,
          ),
        });
        const keyed = doc.listFCurves(o.id).filter((c) => c.path.startsWith('modifiers["Ocean"]'));
        if (keyed.length)
          warnings.push(
            `Keyframes of ${[...new Set(keyed.map((c) => c.path))].join(', ')} go over these numbers`,
          );
        return report(doc, o.id, warnings);
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'fx.float',
      label: 'Float on Water',
      description:
        'Lets objects ride the waves of a moving water: boats, buoys, barrels, a message in a bottle. Their own ' +
        'place and keys still say where on the water they are and where they head; height, roll and pitch come ' +
        'from the waves, and whoever stands on them in a scene (film.stage) or is parented to them comes along. Put ' +
        'them on the still water first, as deep ' +
        'as they swim. A thing that moves leaves a wake. Returns for each its size and how far it goes up and ' +
        'down and tilts over the scene.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        objects: z
          .array(z.string())
          .min(1)
          .max(12)
          .describe('What floats (ids or names; for a boat its root)'),
        water: z.string().optional().describe('The water; not needed when there is only one'),
        length: z.number().min(0.05).max(500).optional().describe('Length of the hull (m), default measured'),
        width: z.number().min(0.05).max(200).optional().describe('Width of the hull (m), default measured'),
        tilt: z
          .number()
          .min(0)
          .max(1.5)
          .optional()
          .describe(
            'How far it follows the slope of the waves: 0 stays level, 0.85 (default), 1 like a leaf',
          ),
        drift: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe('How far the water carries it to and fro: 0 anchored fast … 1 free (default 0.35)'),
        wake: z.boolean().optional().describe('Whether it leaves a wake where it moves (default true)'),
        remove: z
          .boolean()
          .default(false)
          .describe('Take it off the water again: it stands where its keys say'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const things = thingsOf(ctx, p.objects);
        if (p.remove) {
          for (const o of things) endFloat(doc, o);
          tieAboard(doc);
          return { floating: [], removed: things.map((o) => o.name) };
        }
        const water = requireWater(doc, p.water);
        const level = doc.worldMatrix(water.id)[14];
        const warnings: string[] = [];
        for (const o of things) {
          if (o.rigid_body?.enabled)
            throw new OperatorError(
              `'${o.name}' is a rigid body: it cannot float too. Remove its rigid body first`,
              'INVALID_PARAMS',
            );
          floatObject(doc, o, water, p);
          const z = doc.worldMatrix(o.id)[14];
          if (Math.abs(z - level) > 3)
            warnings.push(`'${o.name}' is ${r2(z - level)} m from the level of the water and stays so`);
        }
        tieAboard(doc);
        const { frame_start: a, frame_end: b, fps } = doc.getScene();
        return {
          water: water.name,
          floating: things.map((t) => {
            const o = doc.getObject(t.id)!;
            const seen = rides(doc, o.id, a, b, fps);
            return {
              object: o.id,
              name: o.name,
              length: o.float!.length,
              width: o.float!.width,
              along: o.float!.along,
              ...seen,
            };
          }),
          warnings,
        };
      },
    }),
  );
}

/** How a floating thing moves over some seconds: height above the still water, and tilt in degrees. */
function rides(doc: SceneDoc, id: string, from: number, to: number, fps: number) {
  let [low, high, tilt] = [Infinity, -Infinity, 0];
  const step = Math.max(1, Math.round(fps / 3));
  const rest = doc.worldMatrix(id)[14];
  for (let f = from, n = 0; f <= to && n < 60; f += step, n++) {
    const m = new FrameState(doc, f).world(id);
    if (!m) continue;
    low = Math.min(low, m[14] - rest);
    high = Math.max(high, m[14] - rest);
    const l = Math.hypot(m[8], m[9], m[10]) || 1;
    tilt = Math.max(tilt, (Math.acos(Math.min(1, m[10] / l)) * 180) / Math.PI);
  }
  return { up_and_down: [r2(low), r2(high)], most_tilt_degrees: Math.round(tilt * 10) / 10 };
}

/** Height of a water of the document over (x, y) of the world at a frame; null when `id` is no water. */
export function waterHeightAt(doc: SceneDoc, id: string, x: number, y: number, frame: number): number | null {
  const fs = new FrameState(doc, frame);
  const w = floatWater(
    {
      frame,
      fps: doc.getScene().fps || 24,
      object: (o) => fs.byId.get(o),
      world: (o) => fs.world(o),
      mesh: (o) => (o.data ? doc.getMesh(o.data) : null),
    },
    id,
  );
  if (!w) return null;
  const inv = invert4(w.world);
  if (!inv) return null;
  const q = transformPoint3(inv, [x, y, w.world[14]]);
  const z = w.water.heightAt(q[0], q[1]);
  return w.world[14] + z * (Math.hypot(w.world[8], w.world[9], w.world[10]) || 1);
}
