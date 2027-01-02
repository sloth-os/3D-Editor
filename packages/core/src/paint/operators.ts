import { z } from 'zod';
import type { MaterialData, MaterialMapChannel, TextureSlot } from '../doc/types';
import { sniffImageMime } from '../io/image-info';
import { movingOf, movingParam } from '../film/moving-param';
import { isOpenEXR, radianceFromOpenEXR } from '../io/openexr-read';
import { RADIANCE_MIME, decodeRadiance, encodeRadiance, type RadianceImage } from '../io/radiance';
import { OperatorError, type OperatorContext } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import type { PNGImage } from '../render/png';
import { sunPictures, worldPictures } from '../render/textures';
import { base64Decode } from '../util/json';
import {
  MAP_CHANNEL_READS,
  MATERIAL_MAP_CHANNELS,
  ordinaryPicture,
  hasUVMap,
  materialUsers,
  metresPerUV,
  textureProblems,
  textureUses,
} from './assign';
import { registerBakeOperators } from './bake-operators';
import { registerDecalOperators } from './decal-operators';
import { readImagePixels, MAX_IMAGE_FILE_BYTES, MAX_IMAGE_PIXELS } from './decode';
import { keepImage } from './generated';
import { TEXTURE_KINDS, TEXTURE_LIBRARY } from './library';
import { LEAF_KINDS, LEAF_SPECIES } from './leaves';
import { registerLibraryOperators } from './library-operators';
import { registerSurfacePaintOperators } from './paint-operators';
import { registerUVOperators } from './uv-operators';
import {
  materialNamed,
  materialParam,
  objectParam,
  ownMaterial,
  singleUserParam,
  slotParam,
  targetMaterial,
  targetObject,
} from './target';

/*
 * The operators of images on surfaces: texture.image_import, texture.assign, texture.remove,
 * texture.describe; those that make textures are in library-operators.ts.
 */

/** Side from which on a picture is larger than a film's surfaces need. */
const LARGE_SIDE = 4096;

const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;
const listChannels = MATERIAL_MAP_CHANNELS.join(', ');

/** What a picture holds, for a caller who cannot see it. */
function pictureFacts(img: PNGImage) {
  const d = img.data;
  let clear = 0;
  let grey = true;
  const sum = [0, 0, 0];
  const n = img.width * img.height;
  const step = Math.max(1, Math.floor(n / 262144));
  let count = 0;
  for (let i = 0; i < n; i += step, count++) {
    const o = i * 4;
    if (d[o + 3]! < 250) clear++;
    if (Math.abs(d[o]! - d[o + 1]!) > 3 || Math.abs(d[o + 1]! - d[o + 2]!) > 3) grey = false;
    for (let k = 0; k < 3; k++) sum[k]! += d[o + k]!;
  }
  const mean = sum.map((v) => Math.round(v / count));
  return {
    average_color: `#${mean.map((v) => v.toString(16).padStart(2, '0')).join('')}`,
    grey,
    transparent_part: round(clear / count, 3),
    looks_like_normal_map: mean[2]! > 200 && Math.abs(mean[0]! - 128) < 24 && Math.abs(mean[1]! - 128) < 24,
  };
}

/** An .hdr or .exr picture: it is for the light of the world, no surface can show it. */
function keepPanorama(ctx: OperatorContext, name: string, file: Uint8Array) {
  let img: RadianceImage;
  let bytes = file;
  try {
    if (isOpenEXR(file)) bytes = encodeRadiance((img = radianceFromOpenEXR(file, MAX_IMAGE_PIXELS)));
    else img = decodeRadiance(file, MAX_IMAGE_PIXELS);
  } catch (e) {
    throw new OperatorError(`The picture cannot be read: ${(e as Error).message}`, 'INVALID_PARAMS');
  }
  const { width, height } = img;
  if (bytes.length > MAX_IMAGE_FILE_BYTES)
    throw new OperatorError(
      `The picture takes ${round(bytes.length / 1048576, 1)} MB in the project, more than the 32 MB an image may have: world.environment_set brings it in smaller (max_width)`,
      'INVALID_PARAMS',
    );
  const { id, there } = keepImage(ctx.doc, name, { mime: RADIANCE_MIME, width, height, bytes });
  ctx.report(
    'INFO',
    `An ${isOpenEXR(file) ? '.exr' : '.hdr'} picture is for the light of the world, not for surfaces: world.environment_set {image: "${id}"} lights the scene with it`,
  );
  return {
    image: id,
    name: ctx.doc.getImage(id)!.name,
    width,
    height,
    mime: RADIANCE_MIME,
    file_bytes: bytes.length,
    already_there: there,
    high_dynamic_range: true,
  };
}

function resolveImage(ctx: OperatorContext, ref: string): string {
  if (ctx.doc.getImage(ref)) return ref;
  const found = ctx.doc.listImages().filter((i) => i.name === ref);
  if (found.length > 1)
    throw new OperatorError(
      `${found.length} images are called '${ref}': give the id (${found.map((i) => i.id).join(', ')})`,
      'INVALID_PARAMS',
    );
  if (!found.length)
    throw new OperatorError(
      `Image '${ref}' not found: texture.image_import brings one in, texture.describe lists them`,
      'NOT_FOUND',
    );
  return found[0]!.id;
}

export function registerPaintOperators(reg: OperatorRegistry): void {
  registerUVOperators(reg);
  registerSurfacePaintOperators(reg);
  registerBakeOperators(reg);
  reg.register(
    defineOperator({
      id: 'texture.image_import',
      label: 'Import Image',
      description:
        'Bring a PNG or JPEG picture into the project as an image that materials, the world and the edit can use. The file is kept as given and saved with the project. The same file again gives the image that is already there. Returns { image, name, width, height, mime, file_bytes, already_there, average_color, grey, transparent_part, looks_like_normal_map }; put it on a surface with texture.assign.',
      category: 'Material',
      schema: z.object({
        data_base64: z
          .string()
          .min(1)
          .describe(
            'The file as base64 (a data: URI works too): PNG, or JPEG (baseline or progressive, not CMYK); .hdr and .exr are kept for the light of the world. At most 32 MB and 8192 × 8192 pixels; 1024–2048 pixels a side are plenty for most surfaces.',
          ),
        name: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .default('Image')
          .describe('Name of the image (default Image).'),
      }),
      execute(ctx, p) {
        let bytes: Uint8Array;
        try {
          bytes = base64Decode(p.data_base64.trim());
        } catch {
          throw new OperatorError('data_base64 is not valid base64', 'INVALID_PARAMS');
        }
        if (!bytes.length) throw new OperatorError('data_base64 holds no file', 'INVALID_PARAMS');
        if (bytes.length > MAX_IMAGE_FILE_BYTES)
          throw new OperatorError(
            `The file has ${round(bytes.length / 1048576, 1)} MB; images may have 32 MB: save it smaller (1024–2048 pixels a side are plenty) or as JPEG`,
            'INVALID_PARAMS',
          );
        const name = p.name;
        if (isOpenEXR(bytes) || sniffImageMime(bytes) === RADIANCE_MIME)
          return keepPanorama(ctx, name, bytes);
        let img: PNGImage;
        try {
          img = readImagePixels(bytes);
        } catch (e) {
          throw new OperatorError(`The picture cannot be read: ${(e as Error).message}`, 'INVALID_PARAMS');
        }
        const mime = sniffImageMime(bytes)!;
        const { id, there } = keepImage(ctx.doc, name, {
          ...{ mime, width: img.width, height: img.height, bytes },
        });
        if (Math.max(img.width, img.height) > LARGE_SIDE)
          ctx.report(
            'WARNING',
            `The picture has ${img.width} × ${img.height} pixels, more than a film shows of one surface: it takes ${Math.round((img.width * img.height * 16) / 3 / 1048576)} MB while rendering. Half the size looks the same`,
          );
        return {
          image: id,
          name: ctx.doc.getImage(id)!.name,
          width: img.width,
          height: img.height,
          mime,
          file_bytes: bytes.length,
          already_there: there,
          ...pictureFacts(img),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'texture.assign',
      label: 'Assign Texture',
      description: `Put an image on a material's channel (${listChannels}), laid by the mesh's UV map or, for things without one, by BOX projection: from the three sides of the object, in metres, sticking to it when it moves and bends. A picture multiplies the material's own value, so that value is set to 1 (white) unless keep_value is true; emission_strength 0 becomes 1, and an alpha picture turns blend_method OPAQUE into CLIP. Give several channels for one picture that packs them (occlusion in red, roughness in green, metallic in blue). A procedural texture in the channel is replaced. An object without a material gets one. Every renderer draws it: film, stills, path tracer. Returns { material, created, channels, metres_per_repeat, changed, objects }.`,
      category: 'Material',
      schema: z.object({
        image: z
          .string()
          .min(1)
          .optional()
          .describe('Image id or exact name (texture.image_import, texture.describe).'),
        moving: movingParam.optional(),
        channel: z
          .union([
            z.enum(MATERIAL_MAP_CHANNELS),
            z.array(z.enum(MATERIAL_MAP_CHANNELS)).min(1).max(MATERIAL_MAP_CHANNELS.length),
          ])
          .default('base_color')
          .describe(
            `What the picture drives, one channel or a list: ${MATERIAL_MAP_CHANNELS.map((c) => `${c} (${MAP_CHANNEL_READS[c]})`).join('; ')}. Default base_color.`,
          ),
        material: materialParam,
        object: objectParam,
        slot: slotParam,
        single_user: singleUserParam,
        projection: z
          .enum(['UV', 'BOX'])
          .optional()
          .describe(
            'UV: by the mesh’s UV map. BOX: from the three axes of the object, for things without a (good) UV map: walls, rocks, terrain, props. Default: UV when every object with the material has a UV map, else BOX.',
          ),
        size: z
          .number()
          .positive()
          .max(1e5)
          .optional()
          .describe(
            'Metres that one repeat of the picture covers on the surface (e.g. 2 for a picture of a wall two metres wide); an alternative to `scale`. With UV it follows the average size of the UV map on `object` or the first object with the material.',
          ),
        scale: z
          .union([z.number(), z.tuple([z.number(), z.number()])])
          .optional()
          .describe(
            'Repeats of the picture per UV unit, or with BOX per metre: one number or [across, up] (default 1).',
          ),
        rotation: z
          .number()
          .min(-1000)
          .max(1000)
          .default(0)
          .describe('Turns the picture counter-clockwise on the surface, in radians (default 0).'),
        offset: z
          .tuple([z.number(), z.number()])
          .default([0, 0])
          .describe('Shifts the picture, in parts of its size: [across, up] (default [0, 0]).'),
        strength: z
          .number()
          .min(0)
          .max(10)
          .default(1)
          .describe(
            'How much of the picture counts: 0 leaves the plain value, 1 (default) the full picture; for a normal map how high its bumps are, up to 10.',
          ),
        blend: z
          .number()
          .min(0)
          .max(1)
          .default(0.25)
          .describe(
            'BOX: how softly the three sides run into each other, 0 (hard edges) to 1; boxes look right at any value, round things need 0.2–0.5 (default 0.25).',
          ),
        keep_value: z
          .boolean()
          .default(false)
          .describe(
            'Leave the material’s own values as they are, so that they tint or weaken the picture (default false: they are set to 1).',
          ),
      }),
      execute(ctx, p) {
        const channels: MaterialMapChannel[] = [
          ...new Set(Array.isArray(p.channel) ? p.channel : [p.channel]),
        ];
        if ((p.image === undefined) === (p.moving === undefined))
          throw new OperatorError('Give either image or moving: what the surface shows', 'INVALID_PARAMS');
        const image =
          p.image === undefined ? '' : ordinaryPicture(ctx.doc, resolveImage(ctx, p.image), 'Surfaces');
        const moving = p.moving && movingOf(ctx.doc, p.moving);
        if (p.size !== undefined && p.scale !== undefined)
          throw new OperatorError('Give either size (metres) or scale (repeats), not both', 'INVALID_PARAMS');
        const scale =
          p.scale === undefined ? null : typeof p.scale === 'number' ? [p.scale, p.scale] : p.scale;
        if (scale?.some((s) => !(Math.abs(s) > 1e-6 && Math.abs(s) <= 1e6)))
          throw new OperatorError('scale must be between 0.000001 and 1000000', 'INVALID_PARAMS');
        if (p.strength > 1 && channels.some((c) => c !== 'normal'))
          throw new OperatorError(
            'strength goes to 1; only a normal map can be stronger than its picture',
            'INVALID_PARAMS',
          );

        const { material, object, created } = ownMaterial(ctx, p);
        const users = materialUsers(ctx.doc, material.id);
        const guide = object ?? users[0] ?? null;

        const projection =
          p.projection ?? (users.length && !users.every((o) => hasUVMap(ctx.doc, o)) ? 'BOX' : 'UV');
        const unit = projection === 'BOX' ? 1 : guide ? metresPerUV(ctx.doc, guide) : null;
        let repeat: [number, number] = scale ? [scale[0]!, scale[1]!] : [1, 1];
        if (p.size !== undefined) {
          if (unit === null)
            throw new OperatorError(
              `size needs ${guide ? `a UV map on '${guide.name}'` : 'an object with the material'}: use projection BOX, or scale`,
            );
          repeat = [round(unit / p.size, 6), round(unit / p.size, 6)];
        }
        const slot: TextureSlot = {
          image,
          scale: repeat,
          offset: [p.offset[0], p.offset[1]],
          projection,
          ...(p.rotation ? { rotation: p.rotation } : {}),
          ...(p.strength !== 1 ? { strength: p.strength } : {}),
          ...(projection === 'BOX' ? { blend: p.blend } : {}),
          ...(moving && { moving }),
        };
        const textures: MaterialData['textures'] = { ...material.textures };
        for (const c of channels) {
          if (textures[c]?.procedural)
            ctx.report('INFO', `The procedural texture of ${c} on '${material.name}' is replaced`);
          textures[c] = { ...slot, scale: [...slot.scale], offset: [...slot.offset] };
        }
        const patch: Partial<MaterialData> = {};
        const has = (c: MaterialMapChannel) => channels.includes(c);
        if (!p.keep_value) {
          const a = material.base_color[3] ?? 1;
          if (has('base_color') && material.base_color.slice(0, 3).some((v) => v !== 1))
            patch.base_color = [1, 1, 1, a];
          if (has('roughness') && material.roughness !== 1) patch.roughness = 1;
          if (has('metallic') && material.metallic !== 1) patch.metallic = 1;
          if (has('emission') && material.emission_color.some((v) => v !== 1))
            patch.emission_color = [1, 1, 1];
          if (has('emission') && !(material.emission_strength > 0)) patch.emission_strength = 1;
          if (has('normal') && !(material.normal_strength > 0)) patch.normal_strength = 1;
          if (has('alpha') && material.blend_method === 'OPAQUE') patch.blend_method = 'CLIP';
        }
        ctx.doc.updateMaterial(material.id, { ...patch, textures });

        const now = ctx.doc.getMaterial(material.id)!;
        for (const problem of textureProblems(ctx.doc, now, users))
          ctx.report('WARNING', `Material '${now.name}': ${problem}`);
        if (!users.length) ctx.report('WARNING', `No object has the material '${now.name}' yet`);
        return {
          material: { id: now.id, name: now.name },
          created,
          channels: textureUses(ctx.doc, now).filter((u) => has(u.channel)),
          metres_per_repeat: unit === null ? null : repeat.map((s) => round(unit / Math.abs(s))),
          changed: patch,
          objects: users.map((o) => o.name),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'texture.remove',
      label: 'Remove Texture',
      description:
        'Take images off a material: one channel, a list, or all of them. The images stay in the project, and procedural textures stay on the material. The values that multiplied the pictures stay as they are (often 1): set them with material.update. Returns { material, removed, objects }.',
      category: 'Material',
      schema: z.object({
        channel: z
          .union([
            z.enum(MATERIAL_MAP_CHANNELS),
            z.array(z.enum(MATERIAL_MAP_CHANNELS)).min(1).max(MATERIAL_MAP_CHANNELS.length),
          ])
          .optional()
          .describe(`Channel or list of channels: ${listChannels} (default: all).`),
        material: materialParam,
        object: objectParam,
        slot: slotParam,
      }),
      execute(ctx, p) {
        const { material, object } = targetMaterial(ctx, p);
        if (!material)
          throw new OperatorError(`'${object!.name}' has no material in slot ${p.slot}`, 'NOT_FOUND');
        const wanted: readonly MaterialMapChannel[] =
          p.channel === undefined
            ? MATERIAL_MAP_CHANNELS
            : Array.isArray(p.channel)
              ? p.channel
              : [p.channel];
        const removed = textureUses(ctx.doc, material).filter((u) => wanted.includes(u.channel));
        if (!removed.length)
          throw new OperatorError(
            `Material '${material.name}' has no image on ${p.channel === undefined ? 'any channel' : wanted.join(', ')}`,
            'NOT_FOUND',
          );
        const textures: MaterialData['textures'] = { ...material.textures };
        for (const u of removed) delete textures[u.channel];
        ctx.doc.updateMaterial(material.id, { textures });
        return {
          material: { id: material.id, name: material.name },
          removed: removed.map((u) => ({ channel: u.channel, image: u.image, image_name: u.image_name })),
          objects: materialUsers(ctx.doc, material.id).map((o) => o.name),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'texture.describe',
      label: 'Describe Textures',
      description:
        'Which images the project has, where they are used, and how they lie on materials; with `material` or `object` only that material. Names what keeps a picture from showing (no UV map, a value of 0, OPAQUE with an alpha picture). `library: true` lists the textures that texture.generate makes, with their size and colours, instead. Returns { images: [{ id, name, width, height, mime, file_bytes, render_bytes, used_by }], materials: [{ id, name, objects, textures, problems }], totals }.',
      category: 'Material',
      undo: false,
      schema: z.object({
        material: z.string().optional().describe('Only this material (id or exact name).'),
        object: z.string().optional().describe('Only the materials of this object (id or name).'),
        library: z
          .boolean()
          .default(false)
          .describe('List the material library of texture.generate instead (default false).'),
      }),
      execute(ctx, p) {
        if (p.library)
          return {
            leaves: LEAF_SPECIES.map((species) => {
              const k = LEAF_KINDS[species];
              return {
                species,
                what: k.note,
                twig_metres: k.twig,
                evergreen: !!k.evergreen,
                colors: k.colors,
              };
            }),
            library: TEXTURE_KINDS.map((kind) => {
              const r = TEXTURE_LIBRARY[kind];
              return {
                kind,
                what: r.note,
                group: r.group,
                metres_per_repeat: r.size,
                colors: r.colors.map((c) => ({ for: c.name, painted: c.painted, natural: c.natural })),
              };
            }),
          };
        const all = ctx.doc.listMaterials();
        let shown = all.filter((m) => textureUses(ctx.doc, m).length);
        if (p.material) shown = [materialNamed(ctx, p.material)];
        else if (p.object) {
          const slots = new Set(targetObject(ctx, p.object).material_slots);
          shown = all.filter((m) => slots.has(m.id));
        }
        const only = p.material !== undefined || p.object !== undefined;
        const usedBy = new Map<string, string[]>();
        const use = (image: string | null | undefined, what: string) => {
          if (image) usedBy.set(image, [...(usedBy.get(image) ?? []), what]);
        };
        for (const m of only ? shown : all)
          for (const u of textureUses(ctx.doc, m)) use(u.image, `${m.name}: ${u.channel}`);
        if (!only) {
          const own = ctx.doc.getWorld().environment_image;
          for (const image of worldPictures(ctx.doc))
            use(image, image === own ? 'world: environment' : 'world of a film scene or shot');
          // (a picture the world would show again)
          if (own && !usedBy.has(own)) use(own, 'world: environment');
          for (const l of ctx.doc.listLights())
            if (l.pattern?.kind === 'IMAGE') use(l.pattern.image, `${l.name}: thrown by the light`);
          for (const image of sunPictures(ctx.doc)) use(image, 'world: what its sun shines through');
        }
        const images = ctx.doc
          .listImages()
          .filter((i) => !only || usedBy.has(i.id))
          .map((i) => ({
            id: i.id,
            name: i.name,
            width: i.width,
            height: i.height,
            mime: i.mime,
            file_bytes: ctx.doc.getImageBytes(i.id)?.length ?? 0,
            render_bytes: Math.round((i.width * i.height * (i.mime === RADIANCE_MIME ? 12 : 16)) / 3),
            used_by: usedBy.get(i.id) ?? [],
          }));
        return {
          images,
          materials: shown.map((m) => {
            const users = materialUsers(ctx.doc, m.id);
            return {
              id: m.id,
              name: m.name,
              objects: users.map((o) => o.name),
              textures: textureUses(ctx.doc, m),
              problems: textureProblems(ctx.doc, m, users),
            };
          }),
          totals: {
            images: images.length,
            file_bytes: images.reduce((n, i) => n + i.file_bytes, 0),
            render_bytes: images.reduce((n, i) => n + (i.used_by.length ? i.render_bytes : 0), 0),
          },
        };
      },
    }),
  );

  registerLibraryOperators(reg);
  registerDecalOperators(reg);
}
