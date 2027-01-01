import { z } from 'zod';
import type { ObjectData } from '../doc/types';
import { OperatorError, type OperatorContext } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { hasUVMap, materialUsers, metresPerUV } from './assign';
import { materialHex, planDressing } from './dress';
import { keepTexture, textureFiles, textureName, texturePatch, type TextureLay } from './generated';
import { keepLeaves, leafFiles, leafName, leafPatch } from './leaf-files';
import { BOUGH, LEAF_CELLS, LEAF_KINDS, LEAF_PARTS, LEAF_SEASONS, LEAF_SPECIES } from './leaves';
import { layMissing, layPieces, mayLayPieces } from './lay';
import { TEXTURE_KINDS, TEXTURE_LIBRARY, type TextureKind } from './library';
import type { PieceLay } from './piece-uv';
import { materialParam, objectParam, objectsNamed, ownMaterial, singleUserParam, slotParam } from './target';

/* The operators that make textures: texture.generate (one material), texture.dress (everything of a place). */

const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/, "a colour is written '#rrggbb'");

const styleParam = z
  .enum(['PAINTED', 'NATURAL'])
  .default('PAINTED')
  .describe(
    'PAINTED (default): the look of an animated film, brush strokes, clear forms, richer colours. NATURAL: fine grain and quiet colours, as photographed.',
  );
const wearParam = z.number().min(0).max(1);
const seedParam = z
  .number()
  .int()
  .min(0)
  .max(1e6)
  .default(1)
  .describe('Another seed, another wall of the same kind (default 1).');
const resolutionParam = z
  .union([z.literal(256), z.literal(512), z.literal(1024), z.literal(2048)])
  .default(1024)
  .describe(
    'Pixels a side of the pictures: 1024 (default) for what the camera comes near; 512 for backgrounds; 2048 only for close-ups of a large surface.',
  );
const bumpsParam = z.number().min(0).max(4);

const kindList = TEXTURE_KINDS.join(', ');
const leafList = LEAF_SPECIES.map((s) => `${s} (${LEAF_KINDS[s].note})`).join('; ');

export function registerLibraryOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'texture.generate',
      label: 'Generate Texture',
      description: `Make a tileable texture from the material library and lay it on a material: colour, bumps, shine and shade in the hollows, in true size. Kinds: ${kindList}; and LEAVES, twigs with clear parts for crowns, hedges, ivy and ferns (\`species\`, \`season\`), which lie by the UV map of cards; texture.describe {library: true} says what each looks like, its size and its colours. No UV map is needed: boards and trunks are laid along the longest side of every part of a mesh, rows of bricks and roof tiles run level round towers and up the slope of roofs, everything else is thrown on from the sides (BOX). The same settings give the same pictures, kept once. Without material and object only the images are made. For a whole set, a character or many objects at once: texture.dress. Returns { images: { color, normal, packed }, material, objects, lay, metres_per_repeat, average_color, added_bytes, … }.`,
      category: 'Material',
      schema: z.object({
        kind: z
          .enum([...TEXTURE_KINDS, 'LEAVES'])
          .describe(
            'What it is. WOOD is one board, PLANKS are boards side by side; STONE is the face of one stone, CUT_STONE, RUBBLE_WALL and COBBLES are many; LEAVES is no surface but twigs cut out of a clear picture.',
          ),
        species: z
          .enum(LEAF_SPECIES)
          .default('OAK')
          .describe(`For LEAVES, which (default OAK): ${leafList}.`),
        season: z
          .enum(LEAF_SEASONS)
          .default('SUMMER')
          .describe('For LEAVES: their colours, spots and how many there are (default SUMMER).'),
        part: z
          .enum(['ALL', ...LEAF_PARTS])
          .default('ALL')
          .describe(
            'For LEAVES: what the UV map shows from 0 to 1. ALL (default): the whole picture, with two twigs and a bough side by side. TWIG, TWIG_B, BOUGH: one of them, for a plane that is one card (twice as high as wide for a twig, square for a bough).',
          ),
        material: materialParam,
        object: objectParam,
        slot: slotParam,
        single_user: singleUserParam,
        style: styleParam,
        colors: z
          .array(colour.nullable())
          .max(4)
          .default([])
          .describe(
            "Its colours as '#rrggbb', in the order that texture.describe {library: true} gives (for BRICK: brick, mortar, burnt bricks). With the first alone the others follow it; null keeps one (default: the library's).",
          ),
        wear: wearParam
          .default(0.3)
          .describe('0 new … 1 old: chipped paint, rust, moss, stains, cracks, worn threads (default 0.3).'),
        size: z
          .number()
          .min(0.02)
          .max(200)
          .optional()
          .describe('Metres that one repeat covers. Default: its true size (BRICK 2 m, KNIT 0.24 m).'),
        lay: z
          .enum(['AUTO', 'BOX', 'GRAIN', 'LEVEL', 'UV'])
          .default('AUTO')
          .describe(
            'How it lies. AUTO (default) chooses: GRAIN (along the longest side of every connected part) for wood, bark and brushed metal, LEVEL (rows level, up the slope) for bricks, stones in rows, tiles and roofs, else BOX. GRAIN and LEVEL give the mesh a UV map in metres, unless it has one of its own: then BOX. UV: by the UV map the mesh has, `size` after its average.',
          ),
        rotation: z
          .number()
          .min(-7)
          .max(7)
          .default(0)
          .describe('Turns it counter-clockwise, in radians; π/2 stands boards upright (default 0).'),
        bumps: bumpsParam
          .default(1)
          .describe('Height of its bumps: 0 flat, 1 natural (default), 2 strong side light.'),
        seed: seedParam,
        resolution: resolutionParam,
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe("Name of the images (default: the kind's)."),
      }),
      execute(ctx, p) {
        if (p.kind === 'LEAVES') return generateLeaves(ctx, p);
        const recipe = TEXTURE_LIBRARY[p.kind];
        if (p.colors.length > recipe.colors.length)
          throw new OperatorError(
            `${p.kind} has ${recipe.colors.length} colours: ${recipe.colors.map((c) => c.name).join(', ')}`,
            'INVALID_PARAMS',
          );
        const files = textureFiles({
          ...{ kind: p.kind, style: p.style, seed: p.seed, resolution: p.resolution, wear: p.wear },
          colors: p.colors,
        });
        const { added, ...images } = keepTexture(
          ctx.doc,
          p.name ?? textureName(p.kind, p.style, false),
          files,
        );
        const facts = {
          images,
          average_color: files.average,
          roughness: files.roughness,
          metal: files.metal,
          added_bytes: added,
        };
        if (!p.material && !p.object)
          return { ...facts, material: null, objects: [], metres_per_repeat: p.size ?? recipe.size };

        const { material, object, created } = ownMaterial(ctx, p, recipe.label);
        const size = p.size ?? recipe.size;
        const users = materialUsers(ctx.doc, material.id);
        const lay = layOn(ctx, p.kind, material.id, users, p.lay, size);
        const now = ctx.doc.getMaterial(material.id)!;
        ctx.doc.updateMaterial(
          material.id,
          texturePatch(ctx.doc, now, {
            ...{ kind: p.kind, images, files, lay, size, rotation: p.rotation, bumps: p.bumps },
          }),
        );
        if (!users.length) ctx.report('WARNING', `No object has the material '${material.name}' yet`);
        return {
          ...facts,
          material: { id: material.id, name: material.name },
          created,
          object: object?.name ?? null,
          objects: users.map((o) => o.name),
          lay,
          metres_per_repeat: size,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'texture.dress',
      label: 'Dress with Textures',
      description:
        'Make a whole film set, a character, a collection or objects look made of something, in one step: every material gets the texture of the library that suits it (wood for beams and floors, plaster for walls, rock for cliffs, knitting for sweaters, oilskin for rain coats …), chosen by what it stands for in the set, by the garment, or by the words of its name. The colours stay the ones the materials have, so palettes, hours of the day and recolouring go on working, and materials of different colours share pictures. Glass, water, skin, lights and what has pictures already are left alone. Choose others by name with `materials`. Again with another style, wear or seed to change it (replace: true). Returns { dressed: [{ material, kind, metres_per_repeat, objects }], left_plain, had_pictures, images, added_bytes }.',
      category: 'Material',
      schema: z.object({
        on: z
          .union([z.string().min(1), z.array(z.string().min(1)).min(1).max(200)])
          .describe(
            "What to dress: a film set, a character, a collection or an object (id or name), a list of them, or 'ALL' for the whole project. Parts of what is named are included.",
          ),
        style: styleParam,
        materials: z
          .record(z.string(), z.enum(TEXTURE_KINDS).nullable())
          .default({})
          .describe(
            'Other choices, by material name, a word of it, or a set\'s token: {"wall": "BRICK", "floor": "TILES", "door": null}; null leaves one plain. Chosen this way, anything takes a texture.',
          ),
        wear: wearParam
          .optional()
          .describe('0 new … 1 old, for all of them (default: what suits each, mostly 0.3).'),
        strength: z
          .number()
          .min(0)
          .max(1)
          .default(1)
          .describe('How much the pictures show in the colours: 0.5 is a quiet look (default 1).'),
        bumps: bumpsParam.default(1).describe('Height of the bumps of all of them (default 1).'),
        scale: z
          .number()
          .min(0.1)
          .max(10)
          .default(1)
          .describe('Larger or finer patterns than in nature: 2 is twice as large (default 1).'),
        seed: seedParam,
        resolution: resolutionParam,
        replace: z
          .boolean()
          .default(false)
          .describe('Materials that have pictures or procedural textures get new ones (default false).'),
      }),
      execute(ctx, p) {
        const target = objectsNamed(ctx, Array.isArray(p.on) ? p.on : [p.on]);
        const { plans, plain, kept } = planDressing(ctx.doc, target.objects, target.sets, target.worn, {
          materials: p.materials,
          replace: p.replace,
        });
        if (!plans.length)
          throw new OperatorError(
            `Nothing to dress: ${kept.length} materials have pictures already (replace: true gives them new ones), ${plain.length} have none that suits them (name one in materials)`,
            'INVALID_PARAMS',
          );
        const images = new Set<string>();
        let added = 0;
        /** What each mesh object still has to be given: coordinates for its materials of boards. */
        const pieces = new Map<string, Map<string, { lay: PieceLay; repeat: number }>>();
        const dressed = plans.map(({ material, token, dressing, objects }, i) => {
          ctx.progress?.(
            `${ctx.doc.getMaterial(material)?.name ?? dressing.kind}, ${i + 1} of ${plans.length}`,
          );
          const m = ctx.doc.getMaterial(material)!;
          const { kind } = dressing;
          const own = !!dressing.own;
          const files = textureFiles({
            ...{ kind, style: p.style, seed: p.seed, resolution: p.resolution },
            wear: p.wear ?? dressing.wear ?? 0.3,
            colors: own ? [materialHex(m)] : [],
            tint: !own,
          });
          const made = keepTexture(
            ctx.doc,
            own ? `${TEXTURE_LIBRARY[kind].label} ${materialHex(m)}` : textureName(kind, p.style, true),
            files,
          );
          added += made.added;
          for (const id of [made.color, made.normal, made.packed]) images.add(id);
          const size = round((dressing.size ?? TEXTURE_LIBRARY[kind].size) * p.scale, 4);
          const users = materialUsers(ctx.doc, m.id);
          const lay = wantedLay(kind, users, (o) => mayLayPieces(ctx.doc, o));
          if (lay !== 'BOX')
            for (const o of users) {
              const list = pieces.get(o.id) ?? new Map();
              list.set(m.id, { lay, repeat: size });
              pieces.set(o.id, list);
            }
          ctx.doc.updateMaterial(
            m.id,
            texturePatch(ctx.doc, m, {
              ...{ kind, images: made, files, lay, size },
              bumps: (dressing.bumps ?? 1) * p.bumps,
              tint: !own,
              strength: (dressing.strength ?? 1) * p.strength,
            }),
          );
          return {
            material: m.name,
            ...(token ? { token } : {}),
            kind,
            metres_per_repeat: size,
            objects: objects.length,
          };
        });
        const seen = new Set<string>();
        for (const [id, lays] of pieces) {
          const o = ctx.doc.getObject(id)!;
          // objects that share a mesh share its coordinates
          if (seen.has(o.data!)) continue;
          seen.add(o.data!);
          layPieces(ctx.doc, o, lays);
        }
        layMissing(
          ctx.doc,
          target.objects.map((o) => o.id),
        );
        return { dressed, left_plain: plain, had_pictures: kept, images: images.size, added_bytes: added };
      },
    }),
  );
}

/** texture.generate for twigs: pictures with clear parts, laid by the UV map of cards. */
function generateLeaves(
  ctx: OperatorContext,
  p: {
    species: (typeof LEAF_SPECIES)[number];
    season: (typeof LEAF_SEASONS)[number];
    part: 'ALL' | (typeof LEAF_PARTS)[number];
    style: 'PAINTED' | 'NATURAL';
    colors: (string | null)[];
    seed: number;
    resolution: number;
    bumps: number;
    name?: string;
  } & Parameters<typeof ownMaterial>[1],
) {
  const def = LEAF_KINDS[p.species];
  if (p.colors.length > 1)
    throw new OperatorError('LEAVES have 1 colour: that of the leaves', 'INVALID_PARAMS');
  const o = { species: p.species, season: p.season, seed: p.seed, style: p.style };
  const files = leafFiles({ ...o, resolution: p.resolution / 2, color: p.colors[0] ?? def.colors[p.season] });
  const { added, ...images } = keepLeaves(ctx.doc, p.name ?? leafName(o, false), files);
  const facts = {
    images,
    average_color: files.average,
    cells: LEAF_PARTS.map((name, i) => ({
      name,
      u: [...LEAF_CELLS[i]!],
      metres: round(def.twig * (name === 'BOUGH' ? BOUGH : 1), 2),
      covered: round(files.covered[i]!, 2),
    })),
    added_bytes: added,
  };
  if (!p.material && !p.object) return { ...facts, material: null, objects: [] };
  const { material, object, created } = ownMaterial(ctx, p, def.label);
  const users = materialUsers(ctx.doc, material.id);
  const bare = users.filter((q) => !hasUVMap(ctx.doc, q)).map((q) => q.name);
  if (bare.length)
    throw new OperatorError(
      `Leaves lie by the UV map of cards, and ${bare.slice(0, 5).join(', ')} ${bare.length > 1 ? 'have' : 'has'} none: use a plane (mesh.primitive_plane_add has one), or unwrap it`,
    );
  const now = ctx.doc.getMaterial(material.id)!;
  ctx.doc.updateMaterial(material.id, {
    ...leafPatch(now, images, { bumps: p.bumps, ...(p.part === 'ALL' ? {} : { part: p.part }) }),
    base_color: [1, 1, 1, 1],
    metallic: 0,
    ...(now.translucency ? {} : { translucency: 0.6, subsurface_radius: 0.12 }),
  });
  if (!users.length) ctx.report('WARNING', `No object has the material '${material.name}' yet`);
  return {
    ...facts,
    material: { id: material.id, name: material.name },
    created,
    object: object?.name ?? null,
    objects: users.map((q) => q.name),
    lay: 'UV',
  };
}

/** How a kind is laid on all the objects of a material. */
function wantedLay(
  kind: TextureKind,
  users: readonly ObjectData[],
  may: (o: ObjectData) => boolean,
): 'BOX' | PieceLay {
  const recipe = TEXTURE_LIBRARY[kind];
  const want = recipe.grain ? 'GRAIN' : recipe.upright && recipe.group !== 'CLOTH' ? 'LEVEL' : null;
  return want && users.length && users.every(may) ? want : 'BOX';
}

/** Lays a kind on the objects of a material, and says how. */
function layOn(
  ctx: OperatorContext,
  kind: TextureKind,
  material: string,
  users: readonly ObjectData[],
  ask: 'AUTO' | TextureLay,
  size: number,
): TextureLay {
  const { doc } = ctx;
  if (ask === 'BOX') return 'BOX';
  if (ask === 'UV') {
    const bare = users.filter((o) => !hasUVMap(doc, o)).map((o) => o.name);
    if (bare.length || !users.length || metresPerUV(doc, users[0]!) === null)
      throw new OperatorError(
        `lay UV needs a UV map${bare.length ? ` on ${bare.slice(0, 5).join(', ')}` : ''}: AUTO needs none`,
      );
    return 'UV';
  }
  const lay = ask === 'AUTO' ? wantedLay(kind, users, (o) => mayLayPieces(doc, o)) : ask;
  if (lay === 'BOX') return 'BOX';
  const not = users.filter((o) => !mayLayPieces(doc, o));
  if (not.length)
    throw new OperatorError(
      `lay ${lay} writes a UV map, and ${not
        .slice(0, 5)
        .map((o) => `'${o.name}'`)
        .join(
          ', ',
        )} ${not.length > 1 ? 'have maps of their own or are no meshes' : 'has a map of its own or is no mesh'}: use BOX or UV`,
    );
  const done = new Set<string>();
  for (const o of users) {
    if (done.has(o.data!)) continue;
    done.add(o.data!);
    layPieces(doc, o, new Map([[material, { lay, repeat: size }]]));
  }
  return lay;
}
