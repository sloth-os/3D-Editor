import { z } from 'zod';
import { invert4 } from '../math/mat4';
import { normalize3, transformDirection3, transformPoint3 } from '../math/vec3';
import type { Vec2, Vec3 } from '../math/types';
import { OperatorError, type OperatorContext } from '../operators/context';
import { pollObjectMode } from '../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { hash01, streamKey } from '../instancing/random';
import { outcome, rewrite, thingFor } from './change-operators';
import { PlanGround, type DressLayer } from './extras';
import { findSet } from './operators';
import { modelsOf } from './own';
import { requestOf } from './request';
import { planFor } from './swap';
import {
  STREW_KINDS,
  STREW_MOST,
  STREW_STANDS,
  STROKE_MOST,
  StrewnOn,
  countCopies,
  packCopies,
  unpackCopies,
  type StrewnCopy,
} from './strew';

/*
 * set.strew: what a brush puts on a set, or takes away from it (sets/strew.ts).
 */

const KINDS = Object.keys(STREW_KINDS) as [string, ...string[]];
const from = (lo: number, hi: number) =>
  z
    .tuple([z.number().min(lo).max(hi), z.number().min(lo).max(hi)])
    .refine(([a, b]) => a <= b, 'from the smaller to the larger');

const strewSchema = z.object({
  set: z
    .string()
    .min(1)
    .max(200)
    .describe('The set it belongs to from then on: id of its collection or its root, or its name'),
  layer: z
    .string()
    .trim()
    .regex(/^[A-Za-z][A-Za-z0-9 _-]*$/, 'a name of letters, digits, spaces, - and _')
    .max(40)
    .default('strewn')
    .describe('Layer the copies go into, after those it has. With `erase`, left out: every strewn layer'),
  kind: z.enum(KINDS).optional().describe('What is strewn: things that go together'),
  things: z
    .array(z.string().trim().min(1).max(200))
    .min(1)
    .max(20)
    .optional()
    .describe(
      "In place of a kind: things in turn: objects or collections of the film's own by id or name, props of the catalogue",
    ),
  points: z
    .array(z.array(z.number().min(-1e5).max(1e5)).min(3).max(6))
    .min(1)
    .max(STROKE_MOST)
    .describe(
      'Where a copy stands each, in the scene (m): [x, y, z] on a surface, with the direction the surface faces after it: [x, y, z, nx, ny, nz]. With `erase`: places it goes over',
    ),
  stand: z
    .enum(STREW_STANDS)
    .optional()
    .describe(
      'UPRIGHT; SURFACE: turned with what it stands on; LYING: on its side. Default: the kind’s, else UPRIGHT',
    ),
  size: from(0.05, 20).optional().describe('Smallest and largest size; 1 is as it was modelled'),
  turn_deg: from(-360, 360).default([-180, 180]).describe('Turn about its upright, from and to (degrees)'),
  seed: z.number().int().min(0).max(1_000_000).default(1).describe('Another seed, other sizes and turns'),
  erase: z.boolean().default(false).describe('Take away what was strewn about `points`'),
  radius: z.number().min(0.005).max(100).default(0.25).describe('With `erase`: how far about them (m)'),
});

function strew(ctx: OperatorContext, p: z.output<typeof strewSchema>) {
  const { doc } = ctx;
  const set = findSet(doc, p.set);
  const extras = set.info.extras ?? {};
  const layers = extras.dress ?? [];
  const inverse = invert4(doc.worldMatrix(set.root));
  const places = p.points.map((q) => ({
    at: transformPoint3(inverse, q as unknown as Vec3),
    normal:
      q.length === 6 ? normalize3(transformDirection3(inverse, [q[3], q[4], q[5]])) : ([0, 0, 1] as Vec3),
  }));
  if (p.erase) return erase(ctx, p, places);

  if (!p.kind === !p.things)
    throw new OperatorError('Give one of `kind` and `things`: what is strewn', 'INVALID_PARAMS');
  const was = layers.find((l) => l.name === p.layer);
  if (was && was.where !== 'BRUSH')
    throw new OperatorError(
      `'${p.layer}' is a layer of set.dress: give the strewn ones another name as \`layer\``,
      'INVALID_PARAMS',
    );
  const kind = p.kind ? STREW_KINDS[p.kind] : null;
  const things = kind?.items ?? p.things!.map((name) => thingFor(ctx, name));
  const items = [...(was?.items ?? [])];
  // the same thing again is the same mesh
  const index = things.map((t) => {
    const same = (q: (typeof items)[number]): boolean =>
      q.model === t.model && JSON.stringify(q.params ?? {}) === JSON.stringify(t.params ?? {});
    const k = items.findIndex(same);
    return k >= 0 ? k : items.push(t) - 1;
  });
  const there = was ? countCopies(was) : 0;
  if (there + places.length > STREW_MOST)
    throw new OperatorError(
      `'${p.layer}' has ${there} copies, and one layer holds ${STREW_MOST}: strew the rest into another \`layer\``,
      'FAILED',
    );
  const plan = planFor(doc, requestOf(set), { ...extras, dress: [] });
  const on = new StrewnOn(plan, modelsOf(doc), new PlanGround(plan, true), places);
  const key = streamKey(p.seed, 0x57e3);
  const between = ([a, b]: Readonly<Vec2>, i: number, ch: number): number => a + (b - a) * hash01(key, i, ch);
  const copies = places.map((q, i): StrewnCopy => ({
    ...q,
    turn_deg: between(p.turn_deg, i, 0),
    size: between(p.size ?? kind?.size ?? [0.85, 1.15], i, 1),
    item: index[Math.min(index.length - 1, Math.floor(hash01(key, i, 2) * index.length))],
    stand: p.stand ?? kind?.stand ?? 'UPRIGHT',
    rest: on.restOf(q.at, q.normal),
  }));
  const layer: DressLayer = was
    ? { ...was, items, copies: [...(was.copies ?? []), ...packCopies(copies)] }
    : { ...EMPTY, name: p.layer, items, copies: packCopies(copies) };
  const dress = was ? layers.map((l) => (l === was ? layer : l)) : [...layers, layer];
  const r = rewrite(ctx, set, requestOf(set), { ...extras, dress });
  return {
    ...outcome(set, r),
    layer: p.layer,
    strewn: copies.length,
    copies: there + copies.length,
    layers: dress.map((l) => l.name),
  };
}

const EMPTY: DressLayer = {
  name: '',
  where: 'BRUSH',
  theme: null,
  model: null,
  params: {},
  at: null,
  radius: 0,
  line: [],
  offset: 0,
  top: null,
  spacing: null,
  density: 1,
  slope: 0,
  heights: null,
  clear: 0,
  size: 1,
  seed: 1,
};

/** Takes the strewn copies about some places away; a layer that has none left goes. */
function erase(ctx: OperatorContext, p: z.output<typeof strewSchema>, places: readonly { at: Vec3 }[]) {
  const set = findSet(ctx.doc, p.set);
  const extras = set.info.extras ?? {};
  const layers = extras.dress ?? [];
  const only = p.layer === 'strewn' ? null : p.layer;
  const strewn = layers.filter((l) => l.where === 'BRUSH');
  if (only && !strewn.some((l) => l.name === only))
    throw new OperatorError(
      `'${set.name}' has no strewn layer '${only}'. Strewn layers: ${strewn.map((l) => l.name).join(', ') || 'none'}`,
      'NOT_FOUND',
    );
  const m = ctx.doc.worldMatrix(set.root);
  const r = p.radius / Math.hypot(m[0], m[1], m[2]);
  const near = (at: Vec3): boolean =>
    places.some((q) => Math.hypot(q.at[0] - at[0], q.at[1] - at[1], q.at[2] - at[2]) < r);
  let gone = 0;
  const dress = layers.flatMap((l) => {
    if (l.where !== 'BRUSH' || (only && l.name !== only)) return [l];
    const all = unpackCopies(l.copies ?? []);
    const left = all.filter((c) => !near(c.at));
    gone += all.length - left.length;
    return left.length ? [{ ...l, copies: packCopies(left) }] : [];
  });
  if (!gone)
    throw new OperatorError(
      `Nothing strewn lies within ${p.radius} m of these places in '${set.name}'`,
      'NOT_FOUND',
    );
  const done = rewrite(ctx, set, requestOf(set), { ...extras, dress });
  return { ...outcome(set, done), erased: gone, layers: dress.map((l) => l.name) };
}

export function registerStrew(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'set.strew',
      label: 'Strew by Hand',
      description:
        "Put copies of small things exactly where they are wanted in a set: leaves, flowers, stones, papers, the film's " +
        'own models, on its ground, floors and tables or on anything else. What the brush of the Sets panel does; over a ' +
        'whole place or along a path, set.dress does it by itself. The copies go into a layer of the set, stay when the ' +
        'set is changed, and follow what they lie on. `erase` takes them away. Returns {layer, strewn, copies, layers, ' +
        'objects, faces, instances}, or {erased}.',
      category: 'Sets',
      redoable: true,
      schema: strewSchema,
      poll: pollObjectMode,
      execute: strew,
    }),
  );
}
