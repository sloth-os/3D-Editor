import { z } from 'zod';
import type { MaterialData, ObjectData, TextureSlot, VertexGroupData } from '../doc/types';
import { BUILT_IN_FACES, titleFace } from '../film/fonts/face';
import type { Vec3 } from '../math/types';
import { encodeFloat32, vertexGroupWeights } from '../mesh/shape-keys';
import type { MeshData } from '../mesh/types';
import { OperatorError, type OperatorContext } from '../operators/context';
import { evaluatedMesh } from '../operators/object';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { encodePNG, type PNGImage } from '../render/png';
import { hexRgb } from '../sets/palette';
import { ordinaryPicture } from './assign';
import { MAX_NEW_DECAL_FACES } from './costs';
import {
  DECAL_SHAPES,
  DECAL_STAINS,
  shapePicture,
  stainPicture,
  textAspect,
  textPicture,
  type DecalShape,
  type DecalStain,
} from './decal-pictures';
import {
  cutDecal,
  nearestOnMesh,
  rayOnMesh,
  unitOf,
  worldDirection,
  type DecalCut,
  type DecalMesh,
} from './decal-shape';
import { keepImage } from './generated';
import { objectsNamed } from './target';

/* texture.decal: letters, stripes, posters, dirt, rust and snow on what is there. */

const STAINS = Object.keys(DECAL_STAINS) as [DecalStain, ...DecalStain[]];
const MARKS = ['TEXT', 'IMAGE', ...DECAL_SHAPES, ...STAINS] as const;
type Mark = (typeof MARKS)[number];
type Where = 'PATCH' | 'LOWER_EDGE' | 'UPPER_EDGE' | 'TOP';

const isStain = (m: Mark): m is DecalStain => m in DECAL_STAINS;
const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
const roundVec = (v: Readonly<Vec3>): Vec3 => [round(v[0]), round(v[1]), round(v[2])];

/** On an object: this is a decal (what it shows). Decals are laid over one another in their order. */
export const DECAL_PROP = 'texture_decal';

/** Width over height of the shapes when only their height is given. */
const SHAPE_ASPECT: Record<DecalShape, number> = {
  STRIPE: 5,
  CIRCLE: 1,
  RING: 1,
  STAR: 1,
  HEART: 1,
  ARROW: 1.7,
  CROSS: 1,
};
/** Those with firm edges are cut out; the others let what is under them through. */
const SOFT: ReadonlySet<Mark> = new Set<Mark>([
  'GRIME',
  'DAMP',
  'RUST_RUNS',
  'SOOT',
  'STAIN',
  'SCRATCHES',
  'DUST',
]);
const ROUGH: Partial<Record<Mark, number>> = {
  DAMP: 0.3,
  SNOW: 0.6,
  SPLASH: 0.35,
  IMAGE: 0.75,
  LEAVES: 0.75,
};

const SIDES: Record<string, Vec3> = {
  FRONT: [0, -1, 0],
  BACK: [0, 1, 0],
  LEFT: [-1, 0, 0],
  RIGHT: [1, 0, 0],
  TOP: [0, 0, 1],
  BOTTOM: [0, 0, -1],
};

const stainList = STAINS.map((k) => `${k} (${DECAL_STAINS[k].note})`).join(', ');
const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

export function registerDecalOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'texture.decal',
      label: 'Decal',
      description: `Put a picture on part of a surface, without a UV map: letters (TEXT: the name of a boat), an image (a poster, a label), a painted shape (${DECAL_SHAPES.join(', ')}), or what time and weather leave: ${stainList}. Letters, shapes and patches are thrown on where you say: a \`side\` of the object and a \`place\` on it, or a point \`at\`. Dirt and moss rise from the lower edge all round, rust runs down from the upper edge, snow, dust and leaves lie on all that looks up; for these \`on\` may be a whole film set. Each decal is a thin skin that follows the surface, a child of its object: it moves, bends with a character and is deleted (object.delete) like any object. Returns { decals: [{ object, on, at?, normal?, size?, area }], material, image, covers }.`,
      category: 'Material',
      schema: z.object({
        on: z
          .union([z.string().min(1), z.array(z.string().min(1)).min(1).max(100)])
          .describe(
            'The object, character, collection or film set (id or name), or a list. A patch goes on the part that is hit; dirt, rust, moss and snow on every mesh of it.',
          ),
        mark: z.enum(MARKS).describe('What is put on it.'),
        text: z.string().trim().min(1).max(120).optional().describe('TEXT: the letters; \\n begins a line.'),
        font: z
          .string()
          .optional()
          .describe(
            `TEXT: ${Object.keys(BUILT_IN_FACES).join(' or ')}, or the id of an imported font (default ROUNDED).`,
          ),
        image: z
          .string()
          .optional()
          .describe(
            'IMAGE: image id or exact name (texture.image_import); its transparent parts stay clear.',
          ),
        side: z
          .enum(['FRONT', 'BACK', 'LEFT', 'RIGHT', 'TOP', 'BOTTOM'])
          .default('FRONT')
          .describe(
            "Which side of the object a patch goes on, seen with the object's own axes: FRONT is its −Y, the face of a character (default FRONT).",
          ),
        place: z
          .tuple([z.number().min(-1).max(1), z.number().min(-1).max(1)])
          .default([0, 0])
          .describe(
            'Where on that side, seen from there: [across, up] from −1 to 1 of the object (default [0, 0]: the middle).',
          ),
        at: point
          .optional()
          .describe(
            'Instead of side and place: a point in the world; the nearest place of the surface is taken.',
          ),
        normal: point
          .optional()
          .describe('With `at`: the way the picture looks (default: away from the surface there).'),
        size: z
          .union([
            z.number().min(0.002).max(500),
            z.tuple([z.number().min(0.002).max(500), z.number().min(0.002).max(500)]),
          ])
          .optional()
          .describe(
            'Height in metres, or [width, height]. With the height alone letters, images and shapes keep their shape. For dirt, rust and moss round an edge: how far they reach. Default: what suits the mark, and a third of the object for letters, images and shapes.',
          ),
        rotation: z
          .number()
          .min(-7)
          .max(7)
          .default(0)
          .describe('Turns a patch counter-clockwise, in radians (default 0: upright).'),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/, "a colour is written '#rrggbb'")
          .optional()
          .describe("Its colour, '#rrggbb' (default: white paint; the stain's own)."),
        amount: z
          .number()
          .min(0)
          .max(1)
          .default(0.5)
          .describe('How much of it: 0 a trace, 1 thick or covering all (default 0.5).'),
        wear: z
          .number()
          .min(0)
          .max(1)
          .default(0)
          .describe('Letters and shapes: 0 fresh paint (default) … 1 mostly gone. 0.35 looks old.'),
        opacity: z.number().min(0.05).max(1).default(1).describe('How opaque it is (default 1).'),
        where: z
          .enum(['AUTO', 'PATCH', 'LOWER_EDGE', 'UPPER_EDGE', 'TOP'])
          .default('AUTO')
          .describe(
            'What it covers, when not what suits the mark (AUTO): moss on TOP of a wall, soot at an UPPER_EDGE.',
          ),
        level: z
          .number()
          .finite()
          .optional()
          .describe(
            'Round an edge: the height in the world where it begins (default: the lowest or highest point of each object). Rust under a balcony begins at the balcony.',
          ),
        only: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Only on faces whose material has this in its name, e.g. "Plaster".'),
        seed: z
          .number()
          .int()
          .min(0)
          .max(1e6)
          .default(1)
          .describe('Another seed, another stain (default 1).'),
        name: z.string().trim().min(1).max(100).optional().describe('Name of the decal.'),
      }),
      execute(ctx, p) {
        const mark: Mark = p.mark;
        const stain = isStain(mark) ? DECAL_STAINS[mark] : null;
        const where: Where = p.where === 'AUTO' ? (stain?.where ?? 'PATCH') : p.where;
        if (mark === 'TEXT' && !p.text)
          throw new OperatorError('TEXT needs `text`: the letters', 'INVALID_PARAMS');
        if (mark === 'IMAGE' && !p.image)
          throw new OperatorError(
            'IMAGE needs `image`: an id or name from texture.describe',
            'INVALID_PARAMS',
          );
        if (where !== 'PATCH' && !stain)
          throw new OperatorError(
            `${mark} is put on as a PATCH; only stains go round edges`,
            'INVALID_PARAMS',
          );

        const targets = objectsNamed(ctx, Array.isArray(p.on) ? p.on : [p.on]).objects.filter(
          (o) => o.type === 'MESH' && o.data && o.custom_props[DECAL_PROP] === undefined,
        );
        if (!targets.length) throw new OperatorError('Decals go on meshes, and there is none here');
        const surfaces = targets.flatMap((o) => surfaceOf(ctx, o));

        const color = hexRgb(p.color ?? stain?.color ?? '#f4efe4');
        const name = p.name ?? (mark === 'TEXT' ? `Letters ${p.text!.split('\n')[0]}` : title(mark));

        // the picture's shape
        const picture = mark === 'IMAGE' ? imageNamed(ctx, p.image!) : null;
        const face = titleFace(ctx.doc, { font: p.font ?? 'ROUNDED' });
        const aspect =
          mark === 'TEXT'
            ? textAspect(p.text!, face)
            : picture
              ? picture.width / picture.height
              : stain
                ? mark === 'SOOT'
                  ? 0.8
                  : mark === 'CRACK'
                    ? 0.6
                    : 1
                : SHAPE_ASPECT[mark as DecalShape];
        const pair = Array.isArray(p.size) ? p.size : null;
        const given = pair ? pair[1] : (p.size as number | undefined);

        const cuts: { surface: Surface; cut: DecalCut; at?: Vec3; normal?: Vec3 }[] = [];
        let size: [number, number];
        if (where === 'PATCH') {
          const hit = p.at
            ? nearestOf(surfaces, p.at, p.normal)
            : fromSide(ctx, p.on, surfaces, p.side, p.place);
          const reach = hit.surface.high;
          const height = given ?? stain?.height ?? Math.min(reach / 3, (hit.surface.wide * 0.7) / aspect);
          size = [pair ? pair[0] : height * aspect, height];
          const normal = unitOf(p.normal ?? hit.normal);
          cuts.push({
            surface: hit.surface,
            at: hit.at,
            normal,
            cut: {
              by: 'PATCH',
              ...{ at: hit.at, normal, up: upright(normal, p.rotation) },
              ...{ width: size[0], height: size[1], depth: Math.max(size[0], size[1]) * 0.5 },
            },
          });
        } else {
          const height = given ?? (stain!.height || 0.5);
          size = where === 'TOP' ? [3, 3] : [Math.min(8, Math.max(1.5, pair ? pair[0] : height * 4)), height];
          for (const surface of surfaces) {
            const { low, top } = surface;
            if (where === 'TOP') {
              const [from, to] = [Math.max(low, p.level ?? -Infinity) - 1, top + 1];
              const [least, full] = mark === 'LEAVES' ? [0.8, 0.95] : [0.55, 0.85];
              cuts.push({ surface, cut: { by: 'TOP', repeat: size[0], from, to, least, full } });
            } else {
              const from = where === 'LOWER_EDGE' ? (p.level ?? low) : (p.level ?? top) - height;
              if (from >= top || from + height <= low) continue;
              cuts.push({ surface, cut: { by: 'BAND', from, to: from + height, repeat: size[0] } });
            }
          }
        }

        const made: { surface: Surface; skin: DecalMesh; at?: Vec3; normal?: Vec3 }[] = [];
        let faces = 0;
        for (const c of cuts) {
          const skip = p.only ? wrongMaterial(ctx, c.surface, p.only) : undefined;
          let skin: DecalMesh | null;
          try {
            skin = cutDecal(
              {
                mesh: c.surface.mesh,
                world: c.surface.world,
                lift: liftOf(ctx, c.surface.object, size[1], mark),
                skip,
              },
              c.cut,
            );
          } catch (e) {
            if (!(e instanceof RangeError)) throw e;
            throw new OperatorError(
              `The surface of '${c.surface.object.name}' there has too many faces for a decal`,
            );
          }
          if (!skin) continue;
          faces += skin.mesh.faces.length;
          if (faces > MAX_NEW_DECAL_FACES)
            throw new OperatorError(
              `That would add more than ${MAX_NEW_DECAL_FACES} faces: name fewer objects, or limit it with \`only\``,
            );
          made.push({ surface: c.surface, skin, at: c.at, normal: c.normal });
        }
        if (!made.length)
          throw new OperatorError(
            p.only
              ? `Nothing there has a material with '${p.only}' in its name`
              : where === 'PATCH'
                ? 'The picture misses the surface: choose another side, place or a larger size'
                : 'Nothing of the surface lies there',
          );

        // the picture itself
        let image: string;
        if (picture) image = picture.id;
        else {
          const px = 512;
          const o = { color, seed: p.seed };
          let img: PNGImage;
          if (isStain(mark)) img = stainPicture(mark, { ...o, amount: p.amount, size, resolution: px });
          else if (mark === 'TEXT')
            img = textPicture(p.text!, face, {
              ...{ ...o, wear: p.wear },
              height: textAspect(p.text!, face) > 4 ? 256 : px,
            });
          else {
            const k = Math.min(1, 2048 / (px * (size[0] / size[1])));
            const height = Math.max(32, Math.round(px * k));
            const width = Math.max(32, Math.round(height * (size[0] / size[1])));
            img = shapePicture(mark as DecalShape, {
              ...o,
              wear: p.wear,
              width: Math.min(2048, width),
              height,
            });
          }
          image = keepImage(ctx.doc, name, {
            ...{ mime: 'image/png', width: img.width, height: img.height },
            bytes: encodePNG(img),
          }).id;
        }

        const soft = SOFT.has(mark) || p.opacity < 1 || (picture !== null && picture.mime === 'image/png');
        const slot: TextureSlot = { image, scale: [1, 1], offset: [0, 0], projection: 'UV' };
        const materials = new Map<string, string>();
        const materialFor = (under: MaterialData | null): string => {
          const bumps = where === 'TOP' ? null : bumpsUnder(under);
          const key = JSON.stringify(bumps);
          let id = materials.get(key);
          if (!id) {
            id = ctx.doc.addMaterial({
              name,
              base_color: [1, 1, 1, 1],
              alpha: p.opacity,
              roughness: ROUGH[mark] ?? (stain ? 0.92 : 0.55),
              blend_method: soft ? 'BLEND' : 'CLIP',
              alpha_threshold: 0.5,
              textures: { base_color: slot, ...(bumps ? { normal: bumps.slot } : {}) },
              ...(bumps ? { normal_strength: bumps.strength } : {}),
            });
            materials.set(key, id);
          }
          return id;
        };

        const decals = made.map(({ surface, skin, at, normal }) => {
          const { object } = surface;
          const mesh = ctx.doc.addMesh(name, skin.mesh);
          const bends = object.modifiers.filter((x) => x.type === 'ARMATURE');
          const groups = bends.length ? weightsOn(ctx, object, surface.mesh, skin) : [];
          if (groups.length) ctx.doc.setVertexGroups(mesh, groups);
          const id = ctx.doc.addObject({
            ...{ type: 'MESH', name, data: mesh, parent: object.id, collection: object.collection },
            material_slots: [materialFor(mainMaterial(ctx, object))],
            ...(groups.length ? { modifiers: bends.map((x) => ({ ...x, id: `${x.id}d` })) } : {}),
            hide_render: object.hide_render,
            custom_props: { [DECAL_PROP]: mark },
          });
          return {
            ...{ object: id, name: ctx.doc.getObject(id)!.name, on: object.name },
            ...(at ? { at: roundVec(at), normal: roundVec(normal!) } : {}),
            area: round(skin.area),
          };
        });
        const material = ctx.doc.getMaterial([...materials.values()][0]!)!;
        return {
          decals,
          material: { id: material.id, name: material.name },
          image,
          covers: where,
          size: where === 'TOP' ? null : [round(size[0]), round(size[1])],
          faces,
        };
      },
    }),
  );
}

const title = (m: string) => m[0] + m.slice(1).toLowerCase().replace(/_/g, ' ');

export interface Surface {
  object: ObjectData;
  mesh: MeshData;
  world: number[];
  low: number;
  top: number;
  high: number;
  wide: number;
}

/** The surface of an object a decal is cut from: at rest where bones move it, else as it is drawn. */
function surfaceOf(ctx: OperatorContext, object: ObjectData): Surface[] {
  const others = object.modifiers.filter((m) => m.type !== 'ARMATURE' && m.show_render);
  const boned = object.modifiers.some((m) => m.type === 'ARMATURE');
  if (boned && others.length)
    ctx.report(
      'WARNING',
      `'${object.name}' has ${others.map((m) => m.name).join(', ')} besides its bones: the decal follows the mesh before them`,
    );
  const mesh = !boned && others.length ? evaluatedMesh(ctx, object.id) : ctx.doc.getMesh(object.data!);
  if (!mesh?.faces.length) return [];
  const world = [...ctx.doc.worldMatrix(object.id)];
  const m = world;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  const P = mesh.positions;
  for (let i = 0; i < P.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const v = m[k]! * P[i]! + m[k + 4]! * P[i + 1]! + m[k + 8]! * P[i + 2]! + m[k + 12]!;
      if (v < lo[k]!) lo[k] = v;
      if (v > hi[k]!) hi[k] = v;
    }
  return [
    {
      ...{ object, mesh, world, low: lo[2]!, top: hi[2]! },
      high: Math.max(0.01, hi[2]! - lo[2]!),
      wide: Math.max(0.01, hi[0]! - lo[0]!, hi[1]! - lo[1]!),
    },
  ];
}

/** The up of a picture that looks along `normal`: the world's, or north on what lies flat; turned. */
function upright(normal: Readonly<Vec3>, rotation: number): Vec3 {
  const base: Vec3 = Math.abs(normal[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
  const d = base[0] * normal[0] + base[1] * normal[1] + base[2] * normal[2];
  const up = unitOf([base[0] - normal[0] * d, base[1] - normal[1] * d, base[2] - normal[2] * d]);
  const right: Vec3 = [
    up[1] * normal[2] - up[2] * normal[1],
    up[2] * normal[0] - up[0] * normal[2],
    up[0] * normal[1] - up[1] * normal[0],
  ];
  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  return [up[0] * c - right[0] * s, up[1] * c - right[1] * s, up[2] * c - right[2] * s];
}

type Hit = { surface: Surface; at: Vec3; normal: Vec3 };

function nearestOf(surfaces: readonly Surface[], at: Vec3, normal: Vec3 | undefined): Hit {
  let best: (Hit & { distance: number }) | null = null;
  for (const surface of surfaces) {
    const n = normal ? unitOf(normal) : null;
    // with a direction the surface is looked for against it, first of all
    const start: Vec3 | null = n && [at[0] + n[0] * 0.5, at[1] + n[1] * 0.5, at[2] + n[2] * 0.5];
    const ray = start && rayOnMesh(surface.mesh, surface.world, start, [-n![0], -n![1], -n![2]]);
    const hit = ray
      ? { ...ray, distance: Math.abs(ray.distance - 0.5) }
      : nearestOnMesh(surface.mesh, surface.world, at);
    if (hit && (!best || hit.distance < best.distance)) best = { surface, ...hit };
  }
  if (!best) throw new OperatorError('There is no surface to put it on');
  return best;
}

/** What is seen at a place of a side of everything that is meant. */
export function fromSide(
  ctx: OperatorContext,
  on: string | string[],
  surfaces: readonly Surface[],
  side: string,
  place: readonly [number, number],
): Hit {
  // the axes of what was named: a character's armature, a set's root; else those of the object itself
  const named = typeof on === 'string' ? ctx.doc.resolveObject(on) : null;
  const m = named ? ctx.doc.worldMatrix(named.id) : surfaces[0]!.world;
  const out = worldDirection(m, SIDES[side]!);
  const flat = side === 'TOP' || side === 'BOTTOM';
  const up = worldDirection(m, flat ? [0, 1, 0] : [0, 0, 1]);
  const right: Vec3 = [
    up[1] * out[2] - up[2] * out[1],
    up[2] * out[0] - up[0] * out[2],
    up[0] * out[1] - up[1] * out[0],
  ];
  const axes = [right, up, out];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const s of surfaces) {
    const P = s.mesh.positions;
    const w = s.world;
    for (let i = 0; i < P.length; i += 3) {
      const p = [0, 1, 2].map(
        (k) => w[k]! * P[i]! + w[k + 4]! * P[i + 1]! + w[k + 8]! * P[i + 2]! + w[k + 12]!,
      );
      axes.forEach((a, k) => {
        const v = a[0] * p[0]! + a[1] * p[1]! + a[2] * p[2]!;
        if (v < lo[k]!) lo[k] = v;
        if (v > hi[k]!) hi[k] = v;
      });
    }
  }
  const reach = hi[2]! + 1;
  const seenAt = (px: number, py: number): Hit | null => {
    const x = (lo[0]! + hi[0]!) / 2 + (px * (hi[0]! - lo[0]!)) / 2;
    const y = (lo[1]! + hi[1]!) / 2 + (py * (hi[1]! - lo[1]!)) / 2;
    const start = [0, 1, 2].map((k) => right[k]! * x + up[k]! * y + out[k]! * reach) as Vec3;
    let best: (Hit & { distance: number }) | null = null;
    for (const surface of surfaces) {
      const hit = rayOnMesh(surface.mesh, surface.world, start, [-out[0], -out[1], -out[2]]);
      if (hit && (!best || hit.distance < best.distance)) best = { surface, ...hit };
    }
    return best;
  };
  const found = seenAt(place[0], place[1]);
  if (found) return found;
  // the nearest place that would do, to say so
  const others: [number, number][] = [];
  for (let i = -4; i <= 4; i++) for (let k = -4; k <= 4; k++) others.push([i / 5, k / 5]);
  const far = (p: readonly number[]) => Math.hypot(p[0]! - place[0], p[1]! - place[1]);
  const near = others.sort((a, b) => far(a) - far(b)).find((p) => seenAt(p[0], p[1]));
  throw new OperatorError(
    `There is nothing at ${JSON.stringify(place)} of the side ${side}: ${near ? `the nearest place with a surface is ${JSON.stringify(near)}` : 'choose another side'}, or give a point \`at\``,
  );
}

/** How far a skin stands off: enough not to flicker, more with every decal below it. */
function liftOf(ctx: OperatorContext, o: ObjectData, height: number, mark: Mark): number {
  const under = ctx.doc.childIds(o.id).filter((id) => ctx.doc.getObject(id)?.custom_props[DECAL_PROP]).length;
  const base = Math.min(0.004, Math.max(0.0006, height * 0.003));
  return (mark === 'SNOW' ? 0.012 : base) + under * 0.0008;
}

function wrongMaterial(ctx: OperatorContext, s: Surface, words: string): (face: number) => boolean {
  const want = words.toLowerCase();
  const right = s.object.material_slots.map(
    (id) => !!id && !!ctx.doc.getMaterial(id)?.name.toLowerCase().includes(want),
  );
  return (face) => !right[s.mesh.faceMaterials[face] ?? 0];
}

/** The material that covers most of an object's slots: the first that is there. */
function mainMaterial(ctx: OperatorContext, o: ObjectData): MaterialData | null {
  const id = o.material_slots.find((x) => x);
  return id ? ctx.doc.getMaterial(id) : null;
}

/** The bumps of the surface below show through paint and dirt, where they lie by BOX. */
function bumpsUnder(m: MaterialData | null): { slot: TextureSlot; strength: number } | null {
  const slot = m?.textures.normal;
  if (!slot || slot.procedural || slot.projection !== 'BOX') return null;
  return { slot: { ...slot }, strength: m!.normal_strength };
}

function weightsOn(ctx: OperatorContext, o: ObjectData, mesh: MeshData, skin: DecalMesh): VertexGroupData[] {
  const count = mesh.positions.length / 3;
  return ctx.doc.getVertexGroups(o.data!).flatMap((g) => {
    const w = vertexGroupWeights(g, count);
    let any = false;
    const out = new Float32Array(skin.from.length);
    skin.from.forEach((c, i) => {
      out[i] = w[c.v[0]]! * c.w[0] + w[c.v[1]]! * c.w[1] + w[c.v[2]]! * c.w[2];
      if (out[i]! > 0) any = true;
    });
    return any ? [{ name: g.name, weights: encodeFloat32(out) }] : [];
  });
}

function imageNamed(ctx: OperatorContext, ref: string) {
  const found = ctx.doc.getImage(ref) ?? ctx.doc.listImages().find((i) => i.name === ref);
  if (!found)
    throw new OperatorError(
      `Image '${ref}' not found: texture.image_import brings one in, texture.describe lists them`,
      'NOT_FOUND',
    );
  ordinaryPicture(ctx.doc, found.id, 'Decals');
  return found;
}
