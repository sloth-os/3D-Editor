import { z } from 'zod';
import type { Mat4, Vec3 } from '../../math/types';
import { invert4, multiply4 } from '../../math/mat4';
import { transformPoint3 } from '../../math/vec3';
import type { SceneDoc } from '../../doc/scene-doc';
import type { ObjectData, ParticleSystemData } from '../../doc/types';
import { newId } from '../../util/id';
import { SceneEvaluator, type EvaluatedObject } from '../../eval/evaluate';
import { createMesh, type MeshData } from '../../mesh/types';
import { OperatorError } from '../../operators/context';
import { setSelection, vec3 } from '../../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { modifier, meshesOf, objectOf } from '../cloth/operators';
import { heightsAt } from '../cover';
import { brokenStone } from '../effects';
import { hiddenAt, showAgain, showUntil } from '../hiding';
import { emitterChanges, normalizeEmitterSettings } from '../settings';
import { fracture, type ShatterPattern } from './cut';
import { CRUMBLE_ORDERS, SHATTER_WAYS, shatterSchema, type ShatterParams } from './simulate';

/*
 * fx.shatter: something breaks. The thing itself is seen up to that frame; from there on an object that hangs
 * from it and holds its pieces takes its place, with dust, splinters and small stones.
 */

/** Custom property of the pieces' object: the ids of what it took the place of. */
export const SHATTER_PROP = 'fx_shatter';
/** And what it is made of: a key of SHATTER_KINDS. */
export const SHATTER_KIND_PROP = 'fx_shatter_kind';
const PART_PROP = 'fx_shatter_part';
/** On the pieces: the effect of the dust they throw up. */
export const DUST_PROP = 'fx_shatter_dust';

interface Kind {
  what: string;
  pattern: ShatterPattern;
  pieces: number;
  density: number;
  friction: number;
  bounce: number;
  rough: number;
  /** Colour of the inner faces, as a factor on the surface's or of its own. */
  inside: { factor?: number; color?: Vec3; roughness: number };
  /** How much dust it makes, and what small stuff flies. */
  dust: number;
  grit: 'STONES' | 'SHARDS' | 'SPLINTERS';
  /** How far from the impact the blow is felt, as a share of its size. */
  reach?: number;
}

export const SHATTER_KINDS = {
  STONE: {
    what: 'rock, concrete, plaster: uneven lumps, dust',
    pattern: 'CHUNKS',
    pieces: 45,
    density: 2300,
    friction: 0.8,
    bounce: 0.08,
    rough: 0.16,
    inside: { factor: 0.8, roughness: 0.95 },
    dust: 1,
    grit: 'STONES',
  },
  BRICK: {
    what: 'a wall that falls into its stones',
    pattern: 'BRICKS',
    pieces: 120,
    density: 1900,
    friction: 0.75,
    bounce: 0.1,
    rough: 0.05,
    inside: { factor: 0.75, roughness: 0.95 },
    dust: 0.8,
    grit: 'STONES',
  },
  GLASS: {
    what: 'a pane: long shards round the impact, glitter',
    pattern: 'RADIAL',
    pieces: 90,
    density: 2500,
    friction: 0.6,
    reach: 0.2,
    bounce: 0.15,
    rough: 0,
    inside: { color: [0.45, 0.72, 0.66], roughness: 0.08 },
    dust: 0,
    grit: 'SHARDS',
  },
  CERAMIC: {
    what: 'vases, cups, tiles: clean shards, pale inside',
    pattern: 'CHUNKS',
    pieces: 32,
    density: 2100,
    friction: 0.5,
    bounce: 0.18,
    rough: 0,
    inside: { color: [0.62, 0.52, 0.42], roughness: 0.85 },
    dust: 0.25,
    grit: 'SHARDS',
  },
  WOOD: {
    what: 'doors, crates, planks: long splinters',
    pattern: 'SPLINTERS',
    pieces: 45,
    density: 600,
    friction: 0.6,
    bounce: 0.15,
    rough: 0.06,
    inside: { color: [0.55, 0.36, 0.18], roughness: 0.9 },
    dust: 0.2,
    grit: 'SPLINTERS',
  },
  ICE: {
    what: 'ice and crystal: clear lumps, glitter',
    pattern: 'CHUNKS',
    pieces: 40,
    density: 920,
    friction: 0.12,
    bounce: 0.2,
    rough: 0.05,
    inside: { color: [0.6, 0.8, 0.9], roughness: 0.15 },
    dust: 0.15,
    grit: 'SHARDS',
  },
} as const satisfies Record<string, Kind>;
export type ShatterKind = keyof typeof SHATTER_KINDS;
const KINDS = Object.keys(SHATTER_KINDS) as [ShatterKind, ...ShatterKind[]];

const round = (v: readonly number[]): number[] => v.map((x) => Math.round(x * 1000) / 1000);

interface Box {
  min: Vec3;
  max: Vec3;
}

function grow(b: Box, m: Readonly<Mat4>, p: readonly number[]): void {
  for (let i = 0; i < p.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const v = m[k] * p[i] + m[4 + k] * p[i + 1] + m[8 + k] * p[i + 2] + m[12 + k];
      if (v < b.min[k]) b.min[k] = v;
      if (v > b.max[k]) b.max[k] = v;
    }
}
const nothing = (): Box => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });

/** The pieces' object of a broken thing: `o` itself or the one that hangs from it. */
export function piecesOf(doc: SceneDoc, o: ObjectData): ObjectData | null {
  if (typeof o.custom_props[SHATTER_PROP] === 'string') return o;
  return (
    doc.listObjects().find((x) => x.parent === o.id && typeof x.custom_props[SHATTER_PROP] === 'string') ??
    null
  );
}

/** Makes a broken thing whole again; the number of objects it took away. */
export function removeShatter(doc: SceneDoc, id: string): number {
  const o = doc.getObject(id);
  const taken = o?.custom_props[SHATTER_PROP];
  if (!o || typeof taken !== 'string') return 0;
  for (const x of taken.split(' ')) showAgain(doc, x);
  const under = (p: string): string[] =>
    doc.childrenOf(p).flatMap((c) => (c.custom_props[PART_PROP] !== undefined ? [c.id, ...under(c.id)] : []));
  const dust = o.custom_props[DUST_PROP];
  const ids = [id, ...(typeof dust === 'string' && doc.getObject(dust) ? [dust, ...under(dust)] : [])];
  const own = new Set(ids.flatMap((x) => doc.getObject(x)?.material_slots ?? []));
  doc.removeObjects(ids);
  const used = new Set(doc.listObjects().flatMap((x) => x.material_slots ?? []));
  for (const m of own) if (m && !used.has(m)) doc.removeMaterial(m);
  return ids.length;
}

/** What stands under and beside a box: the pieces fall on it. */
function around(
  objects: readonly EvaluatedObject[],
  own: ReadonlySet<string>,
  b: Box,
  far: number,
): string[] {
  const out: { id: string; d: number }[] = [];
  for (const o of objects) {
    if (own.has(o.id) || !o.mesh?.faces.length || !o.renderVisible || o.mesh.faces.length > 120_000) continue;
    if (o.data.display_type === 'WIRE') continue;
    // (cloth, water and people give way)
    if (
      o.data.modifiers.some((m) => ['ARMATURE', 'CLOTH', 'OCEAN', 'SHATTER', 'THROWN_WATER'].includes(m.type))
    )
      continue;
    const c = nothing();
    grow(c, o.worldMatrix, o.mesh.positions);
    if (c.min[2] > b.max[2] || c.max[2] < b.min[2] - 40) continue;
    const gap = Math.max(...[0, 1].map((k) => Math.max(c.min[k] - b.max[k], b.min[k] - c.max[k], 0)));
    if (gap > far) continue;
    out.push({ id: o.id, d: gap });
  }
  return out
    .sort((x, y) => x.d - y.d)
    .slice(0, 40)
    .map((x) => x.id);
}

export function registerShatterOperator(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'fx.shatter',
      label: 'Shatter',
      description:
        'Breaks an object at a frame: up to there it is seen whole, from there on its pieces fly, fall on what stands ' +
        `around and come to rest, with dust and splinters. ${KINDS.map((k) => `${k} (${SHATTER_KINDS[k].what})`).join('; ')}. ` +
        'way BURST: everything comes loose at the blow; CRUMBLE: it falls apart bit by bit within `seconds`. `hold` ' +
        'knocks a hole and leaves the rest standing. What moves when it breaks (a vase that falls, keyed) flies on that way. ' +
        'The same at every frame, whichever is asked for first, and no dearer late in a film. A second call on the same ' +
        'object does it again; fx.remove makes it whole. Returns the pieces, what they fall on and when they lie still.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        object: z.string().describe('Mesh object, or a group or figure with all its meshes'),
        kind: z.enum(KINDS).default('STONE').describe('What it is made of'),
        frame: z.number().int().optional().describe('Frame it breaks at (default: the current frame)'),
        pieces: z
          .number()
          .int()
          .min(2)
          .max(400)
          .optional()
          .describe('About how many pieces (default: by kind, 32 to 120)'),
        impact: vec3
          .optional()
          .describe(
            'Where it is hit, world metres: smaller pieces there, thrown away from it (default: its middle)',
          ),
        by: z
          .string()
          .optional()
          .describe(
            'Object that breaks it, e.g. a keyed ball: gives impact, direction and force by its motion',
          ),
        direction: vec3
          .optional()
          .describe('Where the blow goes, world axes; without it the pieces fly away from the impact'),
        force: z
          .number()
          .min(0)
          .max(200)
          .optional()
          .describe('Speed of the pieces next to the impact (m/s): 1 it drops apart, 5 a hammer, 20 a blast'),
        reach: z
          .number()
          .min(0.01)
          .max(1000)
          .optional()
          .describe('How far from the impact the blow is felt (m)'),
        way: z
          .enum(SHATTER_WAYS)
          .default('BURST')
          .describe('BURST: all at once; CRUMBLE: piece by piece over `seconds`'),
        seconds: z
          .number()
          .min(0)
          .max(120)
          .default(2)
          .describe('CRUMBLE: until the last piece has come loose'),
        order: z.enum(CRUMBLE_ORDERS).default('BOTTOM').describe('CRUMBLE: which pieces come loose first'),
        hold: z
          .number()
          .min(0)
          .optional()
          .describe('Metres: what is farther from the impact stays standing: a hole in a wall'),
        inside: vec3.optional().describe('Colour of the broken faces, scene-linear rgb'),
        dust: z.number().min(0).max(5).default(1).describe('Factor on dust and splinters; 0: none'),
        touches: z
          .array(z.string())
          .max(40)
          .optional()
          .describe('What the pieces fall on (default: what stands under and beside it)'),
        floor: z
          .number()
          .optional()
          .describe('Height of a floor they fall on (world z), if nothing is there'),
        thickness: z.number().min(0.0005).max(10).optional().describe('Of a mesh that is no closed body (m)'),
        gravity: z
          .number()
          .min(-2)
          .max(4)
          .default(1)
          .describe('Factor: 0.3 slow and heavy as in a dream, 0 in space'),
        seed: z.number().int().default(1).describe('Another seed, other cracks'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const kind: Kind = SHATTER_KINDS[p.kind];
        const warnings: string[] = [];
        let root = objectOf(doc, p.object);
        // breaking it again starts from the whole thing
        const before = piecesOf(doc, root);
        if (before) {
          root = doc.getObject(before.parent ?? '') ?? root;
          removeShatter(doc, before.id);
          if (!doc.getObject(root.id))
            throw new OperatorError(`'${p.object}' is nothing but pieces`, 'INVALID_PARAMS');
        }
        const frame = p.frame ?? Math.round(ctx.state.frame);
        const { frame_start, frame_end, fps } = doc.getScene();
        if (frame < frame_start || frame > frame_end)
          warnings.push(`Frame ${frame} lies outside the scene's frames ${frame_start} to ${frame_end}`);
        const ids = meshesOf(doc, [root.id]).filter((id) => !hiddenAt(doc, id, frame));
        if (!ids.length)
          throw new OperatorError(`Nothing of '${root.name}' is seen at frame ${frame}`, 'INVALID_PARAMS');

        // the thing as it is at that frame, in one mesh
        const evaluator = new SceneEvaluator(doc);
        const scene = evaluator.evaluate(frame, { forRender: true });
        const rootNow = scene.objects.find((o) => o.id === root.id)!;
        const inv = invert4(rootNow.worldMatrix);
        if (!inv) throw new OperatorError(`'${root.name}' has no size at frame ${frame}`, 'INVALID_PARAMS');
        const whole = createMesh();
        const materials: (string | null)[] = [];
        const b = nothing();
        const hasUv = ids.every((id) => scene.objects.find((o) => o.id === id)?.mesh?.uvs);
        const painted = ids.some((id) => scene.objects.find((o) => o.id === id)?.mesh?.colors);
        if (hasUv) whole.uvs = [];
        if (painted) whole.colors = [];
        for (const id of ids) {
          const o = scene.objects.find((x) => x.id === id);
          if (!o?.mesh?.faces.length) continue;
          if (o.simulated)
            throw new OperatorError(
              `'${o.name}' is moved by the rigid body simulation: rigidbody.bake_to_keyframes makes keys of it, then it can break`,
              'INVALID_PARAMS',
            );
          grow(b, o.worldMatrix, o.mesh.positions);
          join(whole, o.mesh, multiply4(inv, o.worldMatrix), materials.length);
          const slots = doc.getObject(id)!.material_slots;
          for (let i = 0; i < Math.max(1, slots.length); i++) materials.push(slots[i] ?? null);
        }
        if (!whole.faces.length) throw new OperatorError(`'${root.name}' has no faces`, 'INVALID_PARAMS');
        if (whole.faces.length > 60_000)
          throw new OperatorError(
            `'${root.name}' has ${whole.faces.length} faces: at most 60,000 can break; decimate it first`,
            'INVALID_PARAMS',
          );
        const dims = [0, 1, 2].map((k) => b.max[k] - b.min[k]);
        const size = Math.hypot(...dims);
        // (it is broken at its true size: a wall is often a cube drawn out)
        const M = rootNow.worldMatrix;
        const scale = [0, 1, 2].map((k) => Math.hypot(M[k * 4], M[k * 4 + 1], M[k * 4 + 2]) || 1);
        const sized = (v: readonly number[], up: boolean) =>
          v.map((x, i) => (up ? x * scale[i % 3] : x / scale[i % 3]));

        // the blow
        let hit = p.impact ? ([...p.impact] as Vec3) : null;
        let direction = p.direction && Math.hypot(...p.direction) > 1e-9 ? ([...p.direction] as Vec3) : null;
        let force = p.force ?? null;
        const mover = p.by ? objectOf(doc, p.by) : null;
        if (mover) {
          const m1 = scene.objects.find((o) => o.id === mover.id)!.worldMatrix;
          const m0 = evaluator
            .evaluate(frame - 1, { forRender: true })
            .objects.find((o) => o.id === mover.id)!.worldMatrix;
          const v = [12, 13, 14].map((k) => (m1[k] - m0[k]) * fps) as Vec3;
          const speed = Math.hypot(...v);
          hit ??= [0, 1, 2].map((k) => Math.min(b.max[k], Math.max(b.min[k], m1[12 + k]))) as Vec3;
          if (speed > 0.05) direction ??= v;
          else warnings.push(`'${mover.name}' does not move at frame ${frame}: give direction and force`);
          force ??= Math.min(60, speed * 0.7);
          const away = Math.hypot(...[0, 1, 2].map((k) => m1[12 + k] - hit![k]));
          if (away > size * 0.5 + 1)
            warnings.push(`'${mover.name}' is ${away.toFixed(1)} m away from it at frame ${frame}`);
        }
        hit ??= [0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2) as Vec3;
        force ??= p.way === 'CRUMBLE' ? 0 : Math.min(14, 2.4 * Math.sqrt(size));
        const reach =
          p.reach ??
          (p.hold !== undefined ? Math.max(0.05, p.hold * 0.9) : Math.max(0.05, size * (kind.reach ?? 0.45)));

        // the pieces, each with the outside it had and new faces inside
        const insideSlot = materials.length;
        const broken = fracture(
          { ...whole, positions: sized(whole.positions, true) },
          {
            pattern: kind.pattern,
            pieces: p.pieces ?? kind.pieces,
            seed: p.seed,
            impact: sized(transformPoint3(inv, hit), true) as Vec3,
            rough: kind.rough,
            inside: insideSlot,
            thickness: p.thickness ?? Math.max(0.003, size * 0.012),
          },
        );
        if (!broken || broken.starts.length < 2)
          throw new OperatorError(`'${root.name}' has no body that could break`, 'INVALID_PARAMS');
        broken.mesh.positions = sized(broken.mesh.positions, false);
        const first = doc.getMaterial(materials.find((m) => m) ?? '');
        const surface = first?.base_color ?? [0.6, 0.6, 0.6, 1];
        const clear = (first?.alpha ?? 1) < 0.95 || (first?.transmission ?? 0) > 0.1;
        const color = (p.inside ??
          kind.inside.color ??
          surface.slice(0, 3).map((v) => v * (kind.inside.factor ?? 1))) as Vec3;
        const name = `${root.name} Pieces`;
        const inner = doc.addMaterial({
          // (the edges of glass are as clear as the pane, only greener)
          ...(clear && first ? { ...first, id: undefined, name: undefined } : {}),
          name: `${root.name} Inside`,
          base_color: [...color, 1],
          roughness: kind.inside.roughness,
          metallic: 0,
        } as Partial<NonNullable<ReturnType<SceneDoc['getMaterial']>>>);

        const own = new Set([...ids, root.id, ...doc.childrenOf(root.id).map((c) => c.id)]);
        const found = p.touches
          ? meshesOf(doc, p.touches)
          : around(scene.objects, own, b, 1 + size + force * (p.way === 'CRUMBLE' ? 0.3 : 0.6));
        if (mover?.type === 'MESH' && !found.includes(mover.id)) found.push(mover.id);
        const below = found.some((id) => id !== mover?.id);
        const floor = p.floor ?? (below ? null : Math.min(0, b.min[2]));
        if (floor !== null && p.floor === undefined)
          warnings.push(`Nothing stands under it: the pieces fall on a floor at height ${round([floor])[0]}`);

        const middle = [0, 1].map((k) => (b.min[k] + b.max[k]) / 2);
        const items = scene.objects.flatMap((o) =>
          found.includes(o.id) && o.id !== mover?.id && o.mesh
            ? [{ mesh: o.mesh, matrix: o.worldMatrix }]
            : [],
        );
        const sunk =
          Math.max(b.min[2], ...heightsAt(items, middle[0], middle[1]).filter((z) => z < b.max[2])) -
          b.min[2];
        if (sunk > 0.02 + dims[2] * 0.05)
          warnings.push(
            `At frame ${frame} it reaches ${round([sunk])[0]} m into what it stands on: its pieces start above that; key it higher`,
          );

        const params: ShatterParams = shatterSchema.parse({
          frame,
          starts: broken.starts,
          impact: transformPoint3(inv, hit),
          force,
          reach,
          direction,
          way: p.way,
          seconds: p.way === 'CRUMBLE' ? p.seconds : 0,
          order: p.order,
          hold: p.hold ?? null,
          density: kind.density,
          friction: kind.friction,
          bounce: kind.bounce,
          gravity: p.gravity,
          touches: found,
          floor,
          seed: p.seed,
        });
        const id = doc.addObject({
          type: 'MESH',
          name,
          data: doc.addMesh(name, broken.mesh),
          parent: root.id,
          collection: root.collection,
          material_slots: [...materials, inner],
          modifiers: [modifier('SHATTER', 'Shatter', params)],
          custom_props: { [SHATTER_PROP]: ids.join(' '), [SHATTER_KIND_PROP]: p.kind },
        });
        showUntil(doc, id, frame, true);
        for (const x of ids) showUntil(doc, x, frame);
        if (p.dust > 0)
          addDust(doc, id, {
            kind,
            amount: p.dust,
            box: b,
            hit,
            reach: p.hold !== undefined ? Math.min(reach, size) : size,
            frame,
            seconds: params.seconds,
            force,
            color,
            fps,
            inner,
            gravity: p.gravity,
          });

        const after = new SceneEvaluator(doc);
        const seen = after.evaluate(frame + Math.round(fps * 6), { forRender: true });
        const lies = seen.objects.find((o) => o.id === id)!;
        for (const e of lies.modifierErrors) warnings.push(e.message);
        const end = nothing();
        if (lies.mesh) grow(end, lies.worldMatrix, lies.mesh.positions);
        if (end.min[2] < b.min[2] - 30)
          warnings.push(
            'Some pieces fall past everything: name what they should land on with `touches` or `floor`',
          );
        setSelection(ctx, [id], id);
        return {
          pieces_object: id,
          name,
          pieces: broken.starts.length - 1,
          faces: broken.mesh.faces.length,
          broken: ids.map((x) => doc.getObject(x)!.name),
          frame,
          impact: round(hit),
          force: round([force])[0],
          reach: round([reach])[0],
          falls_on: found.map((x) => doc.getObject(x)?.name ?? x),
          floor,
          box_after_6_seconds: { min: round(end.min), max: round(end.max) },
          warnings,
        };
      },
    }),
  );
}

const det = (m: Readonly<Mat4>): number =>
  m[0] * (m[5] * m[10] - m[6] * m[9]) -
  m[4] * (m[1] * m[10] - m[2] * m[9]) +
  m[8] * (m[1] * m[6] - m[2] * m[5]);

/** Adds a mesh, moved by `m`, to another. */
function join(out: MeshData, mesh: MeshData, m: Readonly<Mat4>, firstMaterial: number): void {
  const first = out.positions.length / 3;
  for (let i = 0; i < mesh.positions.length; i += 3)
    out.positions.push(
      ...transformPoint3(m as Mat4, [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]),
    );
  if (out.colors)
    for (let i = 0; i < (mesh.positions.length / 3) * 4; i++)
      out.colors.push(mesh.colors ? mesh.colors[i] : 1);
  const mirrored = det(m) < 0;
  mesh.faces.forEach((f, i) => {
    const face = f.map((v) => v + first);
    const uv = out.uvs && mesh.uvs ? mesh.uvs[i] : null;
    out.faces.push(mirrored ? face.reverse() : face);
    if (out.uvs && uv)
      out.uvs.push(
        mirrored ? f.flatMap((_, k) => uv.slice((f.length - 1 - k) * 2, (f.length - k) * 2)) : uv.slice(),
      );
    out.faceMaterials.push(firstMaterial + (mesh.faceMaterials[i] ?? 0));
    out.faceSmooth.push(mesh.faceSmooth[i]);
  });
}

interface Dusting {
  kind: Kind;
  amount: number;
  box: Box;
  hit: Vec3;
  reach: number;
  frame: number;
  seconds: number;
  force: number;
  color: Vec3;
  fps: number;
  inner: string;
  gravity: number;
}

/** Dust, small stones, splinters and glitter where something breaks. */
function addDust(doc: SceneDoc, pieces: string, d: Dusting): void {
  // where it breaks: the box of the thing, or of the hole in it
  const min = d.box.min.map((v, k) => Math.max(v, d.hit[k] - d.reach)) as Vec3;
  const max = d.box.max.map((v, k) => Math.min(v, d.hit[k] + d.reach)) as Vec3;
  const middle = min.map((v, k) => (v + max[k]) / 2) as Vec3;
  const extent = min.map((v, k) => Math.max(0.01, (max[k] - v) / 2));
  const size = Math.max(0.05, Math.hypot(...extent) * 2);
  const slow = Math.sqrt(size);
  const over = d.seconds > 0;
  const { kind, amount } = d;
  const births = (count: number): Record<string, unknown> =>
    over
      ? { rate: count / d.seconds, frame_start: d.frame, frame_end: Math.round(d.frame + d.seconds * d.fps) }
      : { bursts: [{ frame: d.frame, count: Math.round(count), repeat: 1, every: 1 }] };
  const pale = d.color.map((v) => Math.min(0.8, v * 0.7 + 0.22)) as Vec3;
  const speed = Math.max(0.5, d.force * 0.55);
  const systems: Record<string, Record<string, unknown>> = {};
  if (kind.dust > 0)
    systems.Dust = {
      ...births(95 * kind.dust * amount),
      lifetime: 1.6 + 0.9 * slow,
      lifetime_random: 0.45,
      emit_from: 'BOX',
      extent,
      speed: speed * 0.8,
      speed_random: 0.7,
      drag: 3.2 / slow,
      gravity: 0.02,
      turbulence: 0.25 * slow,
      turbulence_size: size * 0.6,
      shape: 'SMOKE',
      size: size * 0.24,
      size_random: 0.5,
      size_over_life: [0.35, 0.8, 1.1, 1.3, 1.45],
      colors: [pale],
      color_random: 0.15,
      opacity: 0.3 * Math.min(1, 0.5 + 0.5 * kind.dust),
      opacity_over_life: [0.4, 1, 0.6, 0.28, 0.08, 0],
      ragged: 0.6,
      softness: size * 0.12,
      spin: 0.4,
    };
  if (kind.dust >= 0.8) {
    // what comes down drives the dust out along the ground
    const falls = d.gravity > 0 ? Math.sqrt((extent[2] * 2) / (9.8 * d.gravity)) * d.fps : 0;
    const from = Math.round(d.frame + falls * 0.8);
    systems['Ground Dust'] = {
      ...systems.Dust,
      ...(over
        ? {
            rate: (120 * kind.dust * amount) / d.seconds,
            frame_start: from,
            frame_end: Math.round(from + d.seconds * d.fps),
          }
        : { bursts: [{ frame: from, count: Math.round(90 * kind.dust * amount), repeat: 1, every: 1 }] }),
      emit_from: 'DISC',
      extent: [extent[0] + size * 0.08, extent[1] + size * 0.08, 0.02],
      offset: [0, 0, size * 0.05 - extent[2]],
      velocity: [0, 0, 0.12 * slow],
      speed: 1.9 * slow,
      size: size * 0.2,
      opacity: 0.55,
    };
  }
  const stones = kind.grit === 'STONES';
  const flying = {
    lifetime: 6,
    lifetime_random: 0,
    emit_from: 'BOX',
    extent,
    velocity: [0, 0, d.force * 0.35],
    spread: 0.8,
    speed: Math.max(0.4, d.force * 0.8),
    speed_random: 0.8,
    gravity: d.gravity,
    drag: 0.1,
    collide: 'SCENE',
    bounce: 0.25,
    friction: 0.5,
    opacity_over_life: [1, 1, 1, 1, 1, 1, 0],
  };
  if (stones || kind.grit === 'SPLINTERS')
    systems[stones ? 'Grit' : 'Splinters'] = {
      ...births(70 * amount),
      ...flying,
      draw: 'OBJECTS',
      size: stones ? size * 0.12 : size * 0.13,
      size_random: 0.85,
      size_over_life: [1, 1, 1, 1, 1, 1, 0],
      tumble: 9,
      settle: true,
    };
  else
    systems.Shards = {
      ...births(150 * amount),
      ...flying,
      draw: 'OBJECTS',
      size: size * 0.1,
      size_random: 0.85,
      size_over_life: [1, 1, 1, 1, 1, 1, 0],
      tumble: 14,
      settle: true,
    };
  const collection = doc.getObject(pieces)!.collection;
  const label = doc.getObject(pieces)!.name.replace(/ Pieces$/, ' Dust');
  // it stays where the thing broke, wherever that is moved to later
  const root = doc.addObject({
    type: 'EMPTY',
    name: label,
    location: middle,
    collection,
    custom_props: { [PART_PROP]: 'DUST' },
  });
  // small copies fly: hidden seeds they are made from
  const seeds = [0, 1, 2].map((i) => {
    const mesh = stones ? brokenStone(i + 3) : kind.grit === 'SPLINTERS' ? sliver(i, 1) : shard(i);
    return doc.addObject({
      type: 'MESH',
      name: `${label} Bit ${i + 1}`,
      data: doc.addMesh(`${label} Bit ${i + 1}`, mesh),
      parent: root,
      collection,
      material_slots: [d.inner],
      hide_viewport: true,
      hide_render: true,
      hide_select: true,
      custom_props: { [PART_PROP]: 'BIT' },
    });
  });
  doc.updateObject(root, {
    particle_systems: Object.entries(systems).map(([name, patch]): ParticleSystemData => ({
      id: newId(),
      name,
      type: 'EMITTER',
      show_viewport: true,
      show_render: true,
      settings: { instance_type: 'NONE' },
      emitter: emitterChanges(
        normalizeEmitterSettings(patch.draw === 'OBJECTS' ? { ...patch, objects: seeds } : patch).settings,
      ),
    })),
  });
  doc.updateObject(pieces, { custom_props: { ...doc.getObject(pieces)!.custom_props, [DUST_PROP]: root } });
}

/** A flat splinter of glass. */
function shard(seed: number): MeshData {
  const a = [0, 2.1 + 0.3 * seed, 4.4 - 0.25 * seed];
  const r = [0.13, 0.08 + 0.02 * seed, 0.1];
  const ring = a.map((t, i) => [Math.cos(t) * r[i], Math.sin(t) * r[i]]);
  return createMesh({
    positions: [...ring.flatMap(([x, y]) => [x, y, -0.008]), ...ring.flatMap(([x, y]) => [x, y, 0.008])],
    faces: [
      [2, 1, 0],
      [3, 4, 5],
      [0, 1, 4, 3],
      [1, 2, 5, 4],
      [2, 0, 3, 5],
    ],
  });
}

/** A splinter of wood: long and pointed. */
function sliver(seed: number, length: number): MeshData {
  const [w, h] = [0.05 + 0.012 * seed, 0.022];
  const l = (length * (0.3 + 0.09 * seed)) / 2;
  return createMesh({
    positions: [
      -l,
      -w,
      -h,
      l * 0.6,
      -w * 0.7,
      -h,
      l,
      w * 0.2,
      0,
      l * 0.5,
      w,
      -h,
      -l * 0.8,
      w * 0.8,
      -h,
      -l * 0.9,
      0,
      h,
      l * 0.5,
      0,
      h,
    ],
    faces: [
      [4, 3, 2, 1, 0],
      [0, 1, 6, 5],
      [1, 2, 6],
      [2, 3, 6],
      [3, 4, 5, 6],
      [4, 0, 5],
    ],
  });
}
