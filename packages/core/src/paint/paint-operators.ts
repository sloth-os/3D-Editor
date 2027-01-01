import { z } from 'zod';
import type { ObjectData } from '../doc/types';
import { transformPoint3 } from '../math/vec3';
import type { Mat4, Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import { OperatorError, type OperatorContext } from '../operators/context';
import { evaluatedMesh } from '../operators/object';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { srgbToLinear } from '../render/color';
import { REACH, fieldAt, surfaceField, type FieldKind } from './bake';
import { fromSide } from './decal-operators';
import { anyMask, maskOf, type Mask } from './masks';
import {
  MAX_KEPT_STROKES,
  beginPaint,
  flattenPaint,
  paintSizeFor,
  relayPaint,
  repaint,
  sameFaces,
  type MeshPaint,
} from './mesh-paint';
import { PAINT_BLENDS, blendTexel, type PaintBlend } from './pixels';
import { STROKE_POINT, packStrokePoints, strokeCoverage, type PaintStroke, type StrokePoint } from './stroke';
import { nearestOnSurface, surfaceAtlas, type SurfaceAtlas } from './surface';
import { sequence } from './tile';

/*
 * The operators of painting on a mesh: brush strokes, fills through masks, gradients. Places are given as
 * they are seen (in the world, posed); paint is kept on the mesh at rest.
 */

/** Most points a stroke is made of, also once it follows the surface. */
export const MAX_STROKE_POINTS = 4000;

const SIDES = ['FRONT', 'BACK', 'LEFT', 'RIGHT', 'TOP', 'BOTTOM'] as const;

const round = (v: number, d = 3) => Number(v.toFixed(d));
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/, "a colour is written '#rrggbb'");
const vec = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

export const paintObjectParam = z
  .string()
  .min(1)
  .optional()
  .describe('Mesh object, by id or name (default: the active object).');
export const paintSizeParam = z
  .union([z.literal(256), z.literal(512), z.literal(1024), z.literal(2048)])
  .optional()
  .describe(
    'Pixels a side of the painting. Default: what it has, else 1024 (2048 for things over 2.5 m). Another size than it has brings what is painted over to that.',
  );
const amountParam = z
  .number()
  .min(0)
  .max(1)
  .default(1)
  .describe('How strongly it covers, 0 … 1 (default 1).');
const flatBlendParam = z
  .enum(['MIX', 'MULTIPLY', 'LIGHTEN', 'ERASE'])
  .default('MIX')
  .describe(
    'MIX covers what is there; MULTIPLY tints it and lets the picture below show (dirt, shade, blush); LIGHTEN lays light on it; ERASE takes paint off again.',
  );
const sideParam = z
  .enum(SIDES)
  .default('FRONT')
  .describe('The side of the object that `place` is seen from: FRONT is its −Y, the face of a character.');

const placeShape = {
  co: vec.optional().describe('Point in the world (metres), on or near the surface as it is posed now.'),
  uv: z
    .tuple([z.number().min(0).max(1), z.number().min(0).max(1)])
    .optional()
    .describe('Or a place on the map of the painting (u right, v up).'),
  place: z
    .tuple([z.number().min(-1).max(1), z.number().min(-1).max(1)])
    .optional()
    .describe('Or [across, up] from −1 to 1 of the object as seen from `side`: what is hit there.'),
};

const maskParam = z.object({
  faces: z
    .array(z.number().int().min(0))
    .max(200_000)
    .optional()
    .describe('Only these faces, by index (mesh.select_* and mesh reports give them).'),
  material: z.string().min(1).optional().describe('Only faces whose material has this in its name.'),
  above: z
    .number()
    .optional()
    .describe('Only higher than this, in metres over the lowest point of the object.'),
  below: z
    .number()
    .optional()
    .describe('Only lower than this, in metres over the lowest point of the object.'),
  soft: z
    .number()
    .min(0)
    .max(100)
    .optional()
    .describe('Width in metres over which `above` and `below` fade (default: a tenth of the height).'),
  facing: z
    .enum(['UP', 'DOWN', 'FRONT', 'BACK', 'LEFT', 'RIGHT'])
    .optional()
    .describe('Only what looks that way: UP for snow, dust and sun bleaching.'),
  near: z
    .object({ ...placeShape, radius: z.number().positive().max(1000).describe('How far, in metres.') })
    .optional()
    .describe('Only round a place, fading with the distance.'),
  hollows: z
    .number()
    .min(0)
    .max(4)
    .optional()
    .describe(
      'Only in hollows, corners and folds, where dirt gathers: 1 the deep ones, 3 the shallow ones too.',
    ),
  edges: z
    .number()
    .min(0)
    .max(4)
    .optional()
    .describe('Only along outer edges and corners, where paint wears off: 1 the sharpest, 3 all.'),
  reach: z
    .number()
    .positive()
    .max(100)
    .optional()
    .describe('How far `hollows` and `edges` reach in metres (default: 4 % and 1.5 % of the object’s size).'),
  noise: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('How ragged and patchy it is: 0 even, 0.5 natural, 1 only patches.'),
  noise_size: z
    .number()
    .positive()
    .max(100)
    .optional()
    .describe('Size of the patches in metres (default: 6 % of the object’s size).'),
  seed: z.number().int().min(0).max(1e6).default(1).describe('Another seed, other patches (default 1).'),
});
type MaskParam = z.infer<typeof maskParam>;

const whereParam = z
  .union([maskParam, z.array(maskParam).min(1).max(8)])
  .default({ seed: 1 })
  .describe(
    'Where: every condition given must hold (below 0.2 and noise 0.5: ragged dirt along the lower edge); a list of such: any of them. Default: everywhere.',
  );

/** '#rrggbb' as linear light. */
export const linearOf = (hex: string): Vec3 =>
  [1, 3, 5].map((i) => srgbToLinear(parseInt(hex.slice(i, i + 2), 16) / 255)) as Vec3;

export interface PaintTarget {
  object: ObjectData;
  /** Mesh datablock. */
  id: string;
  mesh: MeshData;
  world: Mat4;
}

export function paintTarget(ctx: OperatorContext, name: string | undefined): PaintTarget {
  const { doc } = ctx;
  const o = name ? doc.resolveObject(name) : ctx.state.activeId ? doc.getObject(ctx.state.activeId) : null;
  if (!o)
    throw new OperatorError(
      name ? `Object '${name}' not found` : 'There is no active object: name one with `object`',
      name ? 'NOT_FOUND' : 'INVALID_PARAMS',
    );
  const mesh = o.type === 'MESH' && o.data ? doc.getMesh(o.data) : null;
  if (!mesh || !o.data) {
    const parts = doc
      .listObjects()
      .filter((x) => x.type === 'MESH' && isBelow(ctx, x, o.id))
      .map((x) => `'${x.name}'`);
    throw new OperatorError(
      `'${o.name}' is ${o.type}: paint goes on a mesh${parts.length ? `, such as ${parts.slice(0, 12).join(', ')}` : ''}`,
      'INVALID_PARAMS',
    );
  }
  if (!mesh.faces.length) throw new OperatorError(`'${o.name}' has no faces to paint on`, 'INVALID_PARAMS');
  return { object: o, id: o.data, mesh, world: [...doc.worldMatrix(o.id)] as Mat4 };
}

function isBelow(ctx: OperatorContext, o: ObjectData, root: string): boolean {
  for (let p = o.parent, n = 0; p && n < 100; n++) {
    if (p === root) return true;
    p = ctx.doc.getObject(p)?.parent ?? null;
  }
  return false;
}

/** Lengths of a matrix's axes: an object's size in the world. */
export function sizeOf(m: Mat4): Vec3 {
  return [0, 4, 8].map((k) => Math.sqrt(m[k]! ** 2 + m[k + 1]! ** 2 + m[k + 2]! ** 2) || 1) as Vec3;
}

/** The painting of a mesh, begun, unwrapped or laid out anew where that is needed. */
export function readyPaint(
  ctx: OperatorContext,
  t: PaintTarget,
  size: number | undefined,
): { paint: MeshPaint; begun: boolean } {
  const { doc } = ctx;
  const had = doc.getMeshPaint(t.id);
  if (!had) {
    const scale = sizeOf(t.world);
    doc.setMeshPaint(t.id, beginPaint(t.mesh, scale, size ?? paintSizeFor(t.mesh, scale)));
  } else if ((size && size !== had.size) || had.hasGaps())
    doc.setMeshPaint(t.id, relayPaint(had, t.mesh, size ? { size } : {}));
  return { paint: doc.getMeshPaint(t.id)!, begun: !had };
}

/** What every painting operator says about the painting. */
export function paintReport(ctx: OperatorContext, t: PaintTarget, paint: MeshPaint, begun: boolean) {
  const others = ctx.doc.listObjects().filter((o) => o.data === t.id && o.id !== t.object.id);
  const atlas = paint.atlas();
  const up = upOf(t.world);
  const [low, high] = extent(atlas, up);
  const warnings: string[] = [];
  if (others.length)
    warnings.push(
      `${others.length} other object${others.length > 1 ? 's' : ''} (${others
        .slice(0, 4)
        .map((o) => `'${o.name}'`)
        .join(', ')}) show the same mesh and get the same paint: object.make_single_user parts them`,
    );
  return {
    object: t.object.name,
    size: paint.size,
    texels_per_metre: Math.round(1 / atlas.texel),
    height: round(high - low),
    begun,
    strokes: paint.strokes.length,
    warnings,
  };
}

/** World up in a painting's space. */
function upOf(world: Mat4): Vec3 {
  const s = sizeOf(world);
  // (the columns of the world matrix are the object's axes: their z shares are up as the object sees it)
  const v: Vec3 = [world[2]! / s[0], world[6]! / s[1], world[10]! / s[2]];
  const l = Math.sqrt(v[0] ** 2 + v[1] ** 2 + v[2] ** 2) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** Lowest and highest place of a surface along a direction. */
function extent(atlas: SurfaceAtlas, d: readonly number[]): [number, number] {
  let low = Infinity;
  let high = -Infinity;
  const C = atlas.corners;
  for (let i = 0; i < C.length; i += 3) {
    const h = C[i]! * d[0]! + C[i + 1]! * d[1]! + C[i + 2]! * d[2]!;
    if (h < low) low = h;
    if (h > high) high = h;
  }
  return [low, high];
}

const diagonal = (a: SurfaceAtlas) => Math.hypot(...[0, 1, 2].map((k) => a.max[k]! - a.min[k]!));

/** Finds places of the posed object on its surface at rest, in the painting's space. */
export class PlaceFinder {
  private posed: { atlas: SurfaceAtlas; mesh: MeshData; same: boolean } | null = null;
  /** Texel → its number in the atlas's lists, for meshes whose modifiers change the faces. */
  private index: Int32Array | null = null;

  constructor(
    private readonly ctx: OperatorContext,
    private readonly t: PaintTarget,
    private readonly paint: MeshPaint,
    private readonly side: (typeof SIDES)[number],
  ) {}

  find(p: { co?: Vec3; uv?: [number, number]; place?: [number, number] }): {
    at: Vec3;
    normal: Vec3;
    off: number;
  } {
    const given = [p.co, p.uv, p.place].filter(Boolean).length;
    if (given !== 1)
      throw new OperatorError('A place needs exactly one of `co`, `uv` and `place`', 'INVALID_PARAMS');
    if (p.uv) return { ...this.onMap(p.uv), off: 0 };
    if (p.place) {
      const { mesh } = this.pose();
      const surface = { object: this.t.object, mesh, world: this.t.world, low: 0, top: 0, high: 1, wide: 1 };
      const hit = fromSide(this.ctx, this.t.object.id, [surface], this.side, p.place);
      return this.atRest(hit.at, hit.normal);
    }
    return this.atRest(p.co!);
  }

  private pose() {
    if (this.posed) return this.posed;
    const mesh = evaluatedMesh(this.ctx, this.t.object.id) ?? this.t.mesh;
    const P = mesh.positions;
    const positions = new Array<number>(P.length);
    for (let i = 0; i < P.length; i += 3) {
      const q = transformPoint3(this.t.world, [P[i]!, P[i + 1]!, P[i + 2]!]);
      positions[i] = q[0];
      positions[i + 1] = q[1];
      positions[i + 2] = q[2];
    }
    const same = sameFaces(mesh, this.t.mesh);
    const uvs = mesh.paint?.uvs ?? (same ? this.paint.uvs : null);
    if (!uvs)
      throw new OperatorError(
        `The modifiers of '${this.t.object.name}' make new faces that have no place on a painting: apply them first (object.modifier_apply), or give places as \`uv\``,
      );
    // (no texels: only triangles are wanted)
    this.posed = { mesh, same, atlas: surfaceAtlas({ ...mesh, positions }, uvs, 1) };
    return this.posed;
  }

  private atRest(at: Vec3, facing?: Vec3): { at: Vec3; normal: Vec3; off: number } {
    const { atlas, same } = this.pose();
    const hit = nearestOnSurface(atlas, at, facing) ?? nearestOnSurface(atlas, at);
    if (!hit) throw new OperatorError('There is no surface to paint on');
    const w = hit.weights;
    if (same) {
      const s = this.paint.record.scale;
      const P = this.t.mesh.positions;
      const c = [0, 1, 2].map((k) => {
        const v = atlas.vertices[hit.tri * 3 + k]! * 3;
        return [P[v]! * s[0], P[v + 1]! * s[1], P[v + 2]! * s[2]] as Vec3;
      });
      return {
        at: [0, 1, 2].map((d) => w[0] * c[0]![d]! + w[1] * c[1]![d]! + w[2] * c[2]![d]!) as Vec3,
        normal: normalOf(c[0]!, c[1]!, c[2]!),
        off: hit.distance,
      };
    }
    const o = hit.tri * 6;
    const uv = [0, 1].map((k) => [0, 1, 2].reduce((n, i) => n + w[i]! * atlas.uv[o + i * 2 + k]!, 0));
    return { ...this.nearTexel(uv[0]!, uv[1]!), off: hit.distance };
  }

  private nearTexel(u: number, v: number): { at: Vec3; normal: Vec3 } {
    const a = this.paint.atlas();
    const n = a.size;
    if (!this.index) {
      this.index = new Int32Array(n * n).fill(-1);
      a.texels.forEach((t, i) => (this.index![t] = i));
    }
    const x = Math.min(n - 1, Math.max(0, Math.floor(u * n)));
    const y = Math.min(n - 1, Math.max(0, Math.floor((1 - v) * n)));
    for (let r = 0; r <= 8; r++)
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          if (x + dx < 0 || y + dy < 0 || x + dx >= n || y + dy >= n) continue;
          const k = this.index[(y + dy) * n + x + dx]!;
          if (k >= 0)
            return {
              at: [a.position[k * 3]!, a.position[k * 3 + 1]!, a.position[k * 3 + 2]!],
              normal: [a.normal[k * 3]! / 127, a.normal[k * 3 + 1]! / 127, a.normal[k * 3 + 2]! / 127],
            };
        }
    throw new OperatorError(
      `There is no surface at [${round(u)}, ${round(v)}] of the painting's map: texture.paint_describe tells where its islands are`,
      'INVALID_PARAMS',
    );
  }

  private onMap(uv: [number, number]) {
    return this.nearTexel(uv[0], uv[1]);
  }
}

function normalOf(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const e = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const g = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = [e[1]! * g[2]! - e[2]! * g[1]!, e[2]! * g[0]! - e[0]! * g[2]!, e[0]! * g[1]! - e[1]! * g[0]!];
  const l = Math.sqrt(n[0]! ** 2 + n[1]! ** 2 + n[2]! ** 2) || 1;
  return [n[0]! / l, n[1]! / l, n[2]! / l];
}

/** The way between points laid on the surface, so that a stroke follows it round a cheek or a hull. */
export function followSurface(atlas: SurfaceAtlas, points: readonly StrokePoint[]): StrokePoint[] {
  const out: StrokePoint[] = [];
  points.forEach((p, i) => {
    out.push(p);
    const q = points[i + 1];
    if (!q) return;
    const d = Math.hypot(...[0, 1, 2].map((k) => q.at[k]! - p.at[k]!));
    const step = Math.max(1e-6, Math.min(p.radius, q.radius) * 0.6);
    const n = Math.min(64, Math.ceil(d / step), Math.floor(MAX_STROKE_POINTS / points.length));
    for (let j = 1; j < n; j++) {
      const t = j / n;
      const mix = (a: readonly number[], b: readonly number[]) => a.map((x, k) => x + (b[k]! - x) * t);
      const normal = mix(p.normal, q.normal);
      const hit = nearestOnSurface(atlas, mix(p.at, q.at), normal);
      if (!hit) continue;
      out.push({
        at: hit.point,
        normal: hit.normal,
        radius: p.radius + (q.radius - p.radius) * t,
        strength: p.strength + (q.strength - p.strength) * t,
      });
    }
  });
  return out;
}

/** Dabs strewn round the way of a brush, each a little different. */
export function scatterDabs(
  atlas: SurfaceAtlas,
  points: readonly StrokePoint[],
  o: { count: number; spread: number; seed: number },
): StrokePoint[] {
  const next = sequence(o.seed);
  const out: StrokePoint[] = [];
  for (let i = 0; i < o.count; i++) {
    const p = points[Math.min(points.length - 1, Math.floor(next() * points.length))]!;
    let x = 0;
    let y = 0;
    // (thicker towards the middle)
    do {
      x = next() * 2 - 1;
      y = next() * 2 - 1;
    } while (x * x + y * y > 1);
    const n = p.normal;
    const s = n[2]! >= 0 ? 1 : -1;
    const a = -1 / (s + n[2]!);
    const b = n[0]! * n[1]! * a;
    const u = [1 + s * n[0]! * n[0]! * a, s * b, -s * n[0]!];
    const v = [b, s + n[1]! * n[1]! * a, -n[1]!];
    const at = [0, 1, 2].map((k) => p.at[k]! + (u[k]! * x + v[k]! * y) * o.spread);
    const size = 0.45 + 0.75 * next() * next();
    const strength = p.strength * (0.55 + 0.45 * next());
    const hit = nearestOnSurface(atlas, at, n);
    if (hit) out.push({ at: hit.point, normal: hit.normal, radius: p.radius * size, strength });
  }
  return out;
}

const fields = new WeakMap<MeshData, Map<string, { size: number; field: Float32Array }>>();
/** Rays per texel for masks. */
const MASK_RAYS = 24;

function fieldOf(t: PaintTarget, paint: MeshPaint, kind: FieldKind, distance: number) {
  let of = fields.get(t.mesh);
  if (!of) fields.set(t.mesh, (of = new Map()));
  const size = Math.min(512, paint.size);
  const key = `${kind}:${distance}:${size}:${paint.record.scale.join()}:${paint.record.uvs.byteLength}`;
  let had = of.get(key);
  if (!had) {
    const atlas = surfaceAtlas(t.mesh, paint.uvs, size, paint.record.scale);
    of.set(key, (had = { size, field: surfaceField(atlas, t.mesh, kind, { samples: MASK_RAYS, distance }) }));
  }
  const { field } = had;
  return (texel: number) => fieldAt(field, size, texel, paint.size);
}

/** How much every texel takes, by the masks of an operator's parameters. */
export function paintMask(
  ctx: OperatorContext,
  t: PaintTarget,
  paint: MeshPaint,
  where: MaskParam | MaskParam[],
  side: (typeof SIDES)[number],
): Float32Array {
  const atlas = paint.atlas();
  const up = upOf(t.world);
  const [low, high] = extent(atlas, up);
  const wide = diagonal(atlas);
  const list = (Array.isArray(where) ? where : [where]).map((w) => {
    const m: Mask = { up, soft: w.soft ?? (high - low) * 0.1 };
    if (w.above !== undefined) m.above = low + w.above;
    if (w.below !== undefined) m.below = low + w.below;
    if (w.faces || w.material !== undefined) {
      const bad = w.faces?.find((f) => f >= t.mesh.faces.length);
      if (bad !== undefined)
        throw new OperatorError(
          `'${t.object.name}' has no face ${bad}: its faces are 0 … ${t.mesh.faces.length - 1}`,
          'INVALID_PARAMS',
        );
      m.faces = new Set(w.faces ?? t.mesh.faces.keys());
      if (w.material !== undefined) m.faces = facesOf(ctx, t, w.material, m.faces);
    }
    if (w.facing) {
      const turn = w.facing === 'DOWN' ? -1 : 1;
      const own: Record<string, Vec3> = {
        ...{ FRONT: [0, -1, 0], BACK: [0, 1, 0], LEFT: [1, 0, 0], RIGHT: [-1, 0, 0] },
      };
      m.facing = { direction: own[w.facing] ?? up.map((x) => x * turn), spread: 0.25 };
    }
    if (w.near)
      m.near = {
        at: new PlaceFinder(ctx, t, paint, side).find(w.near).at,
        radius: w.near.radius,
      };
    if (w.hollows)
      m.hollows = {
        at: fieldOf(t, paint, 'HOLLOWS', w.reach ?? wide * REACH.HOLLOWS),
        gain: w.hollows * 1.4,
      };
    if (w.edges)
      m.edges = { at: fieldOf(t, paint, 'EDGES', w.reach ?? wide * REACH.EDGES), gain: w.edges * 2.6 };
    if (w.noise) m.noise = { size: w.noise_size ?? wide * 0.06, amount: w.noise, seed: w.seed };
    return maskOf(atlas, m);
  });
  return anyMask(list);
}

function facesOf(
  ctx: OperatorContext,
  t: PaintTarget,
  words: string,
  from: ReadonlySet<number>,
): Set<number> {
  const names = t.object.material_slots.map((id) => (id ? (ctx.doc.getMaterial(id)?.name ?? '') : ''));
  const right = names.map((n) => n.toLowerCase().includes(words.toLowerCase()));
  if (!right.some(Boolean))
    throw new OperatorError(
      `No material of '${t.object.name}' has '${words}' in its name: it has ${names.filter(Boolean).join(', ') || 'none'}`,
      'NOT_FOUND',
    );
  return new Set([...from].filter((f) => right[t.mesh.faceMaterials[f] ?? 0]));
}

/** The share of the surface that a mask covers. */
const shareOf = (m: Float32Array) => {
  let sum = 0;
  for (const v of m) sum += v;
  return m.length ? sum / m.length : 0;
};

const nothingHit = 'nothing of the surface lies in the mask: nothing was painted';

export function registerSurfacePaintOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'texture.paint_stroke',
      label: 'Paint Stroke',
      description:
        'Paints on a mesh with a brush, over whatever its material shows: a line through points, a single dab (one point), or dabs strewn about (freckles, spatter). Distances are metres on the surface: a stroke runs across seams and round corners, follows the surface between its points, and paints only what faces the brush. The mesh needs no UV map. MIX covers, MULTIPLY tints and lets the picture below show (blush, dirt), LIGHTEN lays light on, ERASE takes paint off, SOFTEN blurs, SMEAR drags colours along. Every call is one step to undo. Film, viewport and path tracer show the paint alike; it stays on the mesh when it is posed, moved or unwrapped anew. Returns { object, size, texels_per_metre, strokes, painted_area, warnings, … }.',
      category: 'Material',
      schema: z.object({
        object: paintObjectParam,
        points: z
          .array(
            z.object({
              ...placeShape,
              rest: vec
                .optional()
                .describe(
                  'Or a place on the surface at rest as a viewport’s brush found it (object space × its scale), with `normal`. A stroke of such points goes straight from one to the next.',
                ),
              normal: vec.optional().describe('With `rest`: the way the surface faces there.'),
              radius: z
                .number()
                .min(0)
                .max(100)
                .optional()
                .describe('Radius here (default: `radius`; 0 with `rest`: the brush is lifted).'),
              strength: z.number().min(0).max(1).optional().describe('Strength here (default: `strength`).'),
            }),
          )
          .min(1)
          .max(MAX_STROKE_POINTS)
          .describe('The way of the brush. Every point has one of `co`, `uv` and `place` (or `rest`).'),
        side: sideParam,
        radius: z
          .number()
          .positive()
          .max(100)
          .optional()
          .describe('Radius of the brush in metres (default: 3 % of the object’s size).'),
        strength: z.number().min(0).max(1).default(1).describe('How strongly it covers, 0 … 1 (default 1).'),
        color: colour
          .default('#c0392b')
          .describe("The colour, '#rrggbb'. SOFTEN, SMEAR and ERASE need none."),
        blend: z
          .enum(PAINT_BLENDS as unknown as [PaintBlend, ...PaintBlend[]])
          .default('MIX')
          .describe('What the brush does: MIX, MULTIPLY, LIGHTEN, ERASE, SOFTEN or SMEAR.'),
        hardness: z
          .number()
          .min(0)
          .max(1)
          .default(0.5)
          .describe('1 a sharp edge, 0 soft from the middle on (default 0.5).'),
        grain: z
          .number()
          .min(0)
          .max(1)
          .default(0)
          .describe('Uneven like chalk or a dry brush, 0 … 1 (default 0).'),
        cell: z
          .number()
          .positive()
          .max(100)
          .optional()
          .describe('Size of the grain in metres (default: by the mean radius).'),
        dots: z.boolean().default(false).describe('Every point is a dab by itself, not joined to the next.'),
        scatter: z
          .object({
            count: z.number().int().min(1).max(1000).describe('How many dabs.'),
            spread: z.number().positive().max(100).describe('How far they lie from the way, in metres.'),
            seed: z
              .number()
              .int()
              .min(0)
              .max(1e6)
              .default(1)
              .describe('Another seed, other places (default 1).'),
          })
          .optional()
          .describe(
            'Dabs of about `radius` strewn round the points instead of a line: freckles, spatter, petals.',
          ),
        mirror: z.boolean().default(false).describe('Also on the other side of the object’s middle (x = 0).'),
        size: paintSizeParam,
      }),
      execute: (ctx, p) => {
        const t = paintTarget(ctx, p.object);
        const { paint, begun } = readyPaint(ctx, t, p.size);
        const atlas = paint.atlas();
        const finder = new PlaceFinder(ctx, t, paint, p.side);
        const radius = p.radius ?? diagonal(atlas) * 0.03;
        // a painting begun at another size of the object measures in that one
        const now = sizeOf(t.world);
        const measure = Math.cbrt(
          (paint.record.scale[0] * paint.record.scale[1] * paint.record.scale[2]) /
            (now[0] * now[1] * now[2]),
        );
        const far: number[] = [];
        const drawn = p.points.some((q) => q.rest);
        if (drawn && !p.points.every((q) => q.rest && q.normal && !q.co && !q.uv && !q.place))
          throw new OperatorError(
            'With `rest` every point needs `rest` and `normal`, and no other place',
            'INVALID_PARAMS',
          );
        if (!drawn && p.points.some((q) => q.radius === 0))
          throw new OperatorError('`radius` of a point must be greater than 0', 'INVALID_PARAMS');
        let points: StrokePoint[] = p.points.map((q, i) => {
          if (q.rest)
            return {
              at: q.rest,
              normal: q.normal!,
              radius: q.radius ?? radius * measure,
              strength: q.strength ?? p.strength,
            };
          const f = finder.find(q as Parameters<PlaceFinder['find']>[0]);
          const r = q.radius ?? radius;
          if (f.off > Math.max(r, diagonal(atlas) * 0.02)) far.push(i);
          return { at: f.at, normal: f.normal, radius: r * measure, strength: q.strength ?? p.strength };
        });
        const joined = !p.dots && !p.scatter;
        if (p.scatter) {
          const way = p.dots ? points : followSurface(atlas, points);
          points = scatterDabs(atlas, way, { ...p.scatter, spread: p.scatter.spread * measure });
        } else if (joined && !drawn) points = followSurface(atlas, points);
        const stroke: PaintStroke = {
          blend: p.blend,
          color: linearOf(p.color),
          hardness: p.hardness,
          ...(p.grain ? { grain: p.grain } : {}),
          ...(p.grain && p.cell ? { cell: p.cell } : {}),
          ...(joined ? {} : { dots: true }),
          ...(p.mirror ? { mirror: true } : {}),
          points: packStrokePoints(points),
        };
        const c = strokeCoverage(atlas, new Float32Array(stroke.points.slice().buffer), stroke);
        const report = paintReport(ctx, t, paint, begun);
        if (far.length)
          report.warnings.push(
            `point${far.length > 1 ? 's' : ''} ${far.slice(0, 8).join(', ')} lie${far.length > 1 ? '' : 's'} off the surface: the nearest place was painted`,
          );
        if (!c.index.length)
          throw new OperatorError(
            `The brush touches nothing of '${t.object.name}': its radius (${round(radius, 4)} m) is smaller than a texel (${round(atlas.texel, 4)} m); give a larger \`radius\` or \`size\``,
          );
        if (paint.strokes.length + 1 > MAX_KEPT_STROKES) ctx.doc.setMeshPaint(t.id, flattenPaint(paint));
        ctx.doc.addPaintStrokes(t.id, [stroke]);
        const area = c.amount.reduce((n, a) => n + a, 0) * atlas.texel * atlas.texel;
        return {
          ...report,
          strokes: ctx.doc.getMeshPaint(t.id)!.strokes.length,
          points: stroke.points.byteLength / (STROKE_POINT * 4),
          radius: round(radius, 4),
          painted_area: round((area / measure ** 2) * (p.mirror ? 2 : 1), 5),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'texture.paint_fill',
      label: 'Paint Fill',
      description:
        'Paints a whole mesh, or the part of it that `where` describes: only some faces or a material, above or below a height, what looks up, hollows, edges, round a place, in patches, and any mixture of them. Dirt along the lower edge: {below: 0.3, noise: 0.5} with MULTIPLY; worn corners: {edges: 2, noise: 0.4} with the bare colour; dust: {facing: UP}; moss in the joints: {hollows: 2, noise: 0.5}. `hollows` and `edges` look round with rays: a second or two the first time. One step to undo. Returns { object, size, covered (share of the surface), height, warnings, … }.',
      category: 'Material',
      schema: z.object({
        object: paintObjectParam,
        color: colour.default('#c0392b').describe("The colour, '#rrggbb'."),
        amount: amountParam,
        blend: flatBlendParam,
        where: whereParam,
        side: sideParam,
        size: paintSizeParam,
      }),
      execute: (ctx, p) => {
        const t = paintTarget(ctx, p.object);
        const { paint, begun } = readyPaint(ctx, t, p.size);
        const mask = paintMask(ctx, t, paint, p.where, p.side);
        const report = paintReport(ctx, t, paint, begun);
        const covered = shareOf(mask);
        if (!(covered > 0)) throw new OperatorError(`On '${t.object.name}' ${nothingHit}`);
        const [r, g, b] = linearOf(p.color);
        const record = repaint(paint, (px, atlas) => {
          for (let k = 0; k < mask.length; k++)
            blendTexel(px, atlas.texels[k]!, p.blend, r, g, b, mask[k]! * p.amount);
        });
        ctx.doc.setMeshPaint(t.id, record);
        return { ...report, strokes: 0, covered: round(covered, 4) };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'texture.paint_gradient',
      label: 'Paint Gradient',
      description:
        'Paints a mesh from one colour to another along a direction: a sky on a backdrop, a boat darker at the water, hair lighter at the tips. `start` and `end` are shares of the object’s extent along it. `where` as in texture.paint_fill. One step to undo. Returns { object, size, covered, warnings, … }.',
      category: 'Material',
      schema: z.object({
        object: paintObjectParam,
        from: colour.describe("Colour at the start, '#rrggbb'."),
        to: colour.describe("Colour at the end, '#rrggbb'."),
        direction: z
          .enum(['UP', 'DOWN', 'FRONT', 'BACK', 'LEFT', 'RIGHT'])
          .default('UP')
          .describe('Which way it runs: UP from the lowest point to the highest (default UP).'),
        start: z
          .number()
          .min(-10)
          .max(10)
          .default(0)
          .describe('Where it begins, as a share of the extent (default 0).'),
        end: z
          .number()
          .min(-10)
          .max(10)
          .default(1)
          .describe('Where it ends, as a share of the extent (default 1).'),
        amount: amountParam,
        blend: flatBlendParam,
        where: whereParam,
        side: sideParam,
        size: paintSizeParam,
      }),
      execute: (ctx, p) => {
        if (p.start === p.end)
          throw new OperatorError(
            '`start` and `end` are the same: there is no room for a gradient',
            'INVALID_PARAMS',
          );
        const t = paintTarget(ctx, p.object);
        const { paint, begun } = readyPaint(ctx, t, p.size);
        const mask = paintMask(ctx, t, paint, p.where, p.side);
        const covered = shareOf(mask);
        if (!(covered > 0)) throw new OperatorError(`On '${t.object.name}' ${nothingHit}`);
        const report = paintReport(ctx, t, paint, begun);
        const up = upOf(t.world);
        const ways: Record<string, Vec3> = {
          ...{ UP: up, DOWN: [-up[0], -up[1], -up[2]] },
          ...{ FRONT: [0, -1, 0], BACK: [0, 1, 0], LEFT: [1, 0, 0], RIGHT: [-1, 0, 0] },
        };
        const d = ways[p.direction]!;
        const [low, high] = extent(paint.atlas(), d);
        const a = linearOf(p.from);
        const b = linearOf(p.to);
        const record = repaint(paint, (px, atlas) => {
          const P = atlas.position;
          for (let k = 0; k < mask.length; k++) {
            const h = P[k * 3]! * d[0] + P[k * 3 + 1]! * d[1] + P[k * 3 + 2]! * d[2];
            const s = ((h - low) / Math.max(1e-9, high - low) - p.start) / (p.end - p.start);
            const f = s <= 0 ? 0 : s >= 1 ? 1 : s;
            const c = (i: number) => a[i]! + (b[i]! - a[i]!) * f;
            blendTexel(px, atlas.texels[k]!, p.blend, c(0), c(1), c(2), mask[k]! * p.amount);
          }
        });
        ctx.doc.setMeshPaint(t.id, record);
        return { ...report, strokes: 0, covered: round(covered, 4) };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'texture.paint_clear',
      label: 'Clear Paint',
      description:
        'Takes all paint off a mesh: it looks as its materials say again. To take off a part, paint with blend ERASE. Returns { object, cleared }.',
      category: 'Material',
      schema: z.object({ object: paintObjectParam }),
      execute: (ctx, p) => {
        const t = paintTarget(ctx, p.object);
        const had = !!ctx.doc.getMeshPaint(t.id);
        if (had) ctx.doc.setMeshPaint(t.id, null);
        else ctx.report('INFO', `'${t.object.name}' has no paint`);
        return { object: t.object.name, cleared: had };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'texture.paint_describe',
      label: 'Describe Paint',
      description:
        'What is painted on a mesh: size of the painting, texels per metre, how much of the surface has paint, its mean colour, the strokes kept as such. Changes nothing. Returns { object, painted, size, texels_per_metre, height, covered, mean_color, strokes, stored_bytes, warnings }.',
      category: 'Material',
      undo: false,
      schema: z.object({ object: paintObjectParam }),
      execute: (ctx, p) => {
        const t = paintTarget(ctx, p.object);
        const paint = ctx.doc.getMeshPaint(t.id);
        if (!paint) return { object: t.object.name, painted: false };
        const { keep, add } = paint.pixels();
        const { texels } = paint.atlas();
        const sum = [0, 0, 0];
        let covered = 0;
        for (const x of texels) {
          const o = x * 3;
          const c = 1 - (keep[o]! + keep[o + 1]! + keep[o + 2]!) / (3 * 65535);
          covered += c;
          for (let k = 0; k < 3; k++) sum[k]! += add[o + k]! / 65535;
        }
        const mean = sum.map((x) => x / Math.max(1e-9, covered));
        const { uvs, base } = paint.record;
        const report = paintReport(ctx, t, paint, false);
        if (paint.hasGaps())
          report.warnings.push(
            'some faces were made after the painting and have no place on it: the next stroke lays it out anew',
          );
        return {
          ...report,
          painted: true,
          covered: round(covered / Math.max(1, texels.length), 4),
          mean_color: covered > 0 ? hexOf(mean) : null,
          stored_bytes:
            uvs.byteLength +
            (base?.byteLength ?? 0) +
            paint.strokes.reduce((n, s) => n + s.points.byteLength + 100, 0),
        };
      },
    }),
  );
}

/** Linear light as '#rrggbb'. */
export const hexOf = (c: readonly number[]): string =>
  `#${c
    .map((x) => {
      const v = Math.min(1, Math.max(0, x));
      const s = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
      return Math.round(s * 255)
        .toString(16)
        .padStart(2, '0');
    })
    .join('')}`;
