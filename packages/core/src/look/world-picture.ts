import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import type { WorldSettings } from '../doc/types';
import { readImageInfo } from '../io/image-info';
import { isOpenEXR, radianceFromOpenEXR } from '../io/openexr-read';
import { RADIANCE_MIME, decodeRadiance, encodeRadiance } from '../io/radiance';
import { OperatorError } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { MAX_IMAGE_FILE_BYTES, MAX_IMAGE_PIXELS, readImagePixels } from '../paint/decode';
import { keepImage } from '../paint/generated';
import { environmentIrradiance, environmentLighting } from '../render/env-light';
import { panoramaSun, resizePanorama } from '../render/panorama';
import { TextureCache } from '../render/textures';
import { base64Decode } from '../util/json';

/*
 * The light of a place from a round picture of it (docs/film-look.md, "Light from a picture of a place"):
 * brings the picture in, turns it to where the sun is wanted, and says what light it gives.
 */

/** Bytes of a picture that is brought in: it is made smaller before it is kept. */
const MAX_PANORAMA_FILE_BYTES = 128 * 1024 * 1024;
const TURN = 2 * Math.PI;

const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;
const refuse = (message: string, code: 'INVALID_PARAMS' | 'NOT_FOUND' = 'INVALID_PARAMS'): never => {
  throw new OperatorError(message, code);
};
const turned = (a: number) => ((a % TURN) + TURN) % TURN;

/** Azimuth of a direction as `world.sky_set` counts it: from +Y, counter-clockwise from above. */
const azimuth = (d: readonly number[]) => turned(Math.atan2(d[1]!, d[0]!) - Math.PI / 2);

/** The image a name or id means. */
function pictureNamed(doc: SceneDoc, ref: string): string {
  if (doc.getImage(ref)) return ref;
  const found = doc.listImages().filter((i) => i.name === ref);
  if (found.length > 1)
    refuse(`${found.length} images are called '${ref}': give the id (${found.map((i) => i.id).join(', ')})`);
  if (!found.length)
    refuse(`Image '${ref}' not found: give the file itself as data_base64, or the name of one`, 'NOT_FOUND');
  return found[0]!.id;
}

/** Brings the file into the project; one with the full range of light and wider than `most` is reduced to that. */
function bringIn(doc: SceneDoc, data: string, name: string, most: number) {
  let bytes: Uint8Array;
  try {
    bytes = base64Decode(data.trim());
  } catch {
    return refuse('data_base64 is not valid base64');
  }
  if (!bytes.length) refuse('data_base64 holds no file');
  const mb = (n: number) => `${round(n / 1048576, 1)} MB`;
  if (bytes.length > MAX_PANORAMA_FILE_BYTES)
    refuse(`The file has ${mb(bytes.length)}; pictures of a place may have ${mb(MAX_PANORAMA_FILE_BYTES)}`);
  const info = readImageInfo(bytes);
  const exr = isOpenEXR(bytes);
  const full = exr || info?.mime === RADIANCE_MIME;
  let file = { mime: '', width: 0, height: 0, bytes };
  let from: [number, number] | null = null;
  try {
    if (full) {
      const img = (exr ? radianceFromOpenEXR : decodeRadiance)(bytes, MAX_IMAGE_PIXELS);
      const { width, height } = img;
      file = { mime: RADIANCE_MIME, width, height, bytes };
      if (width > most) {
        const small = resizePanorama(img, most, Math.max(1, Math.round((height * most) / width)));
        from = [width, height];
        file = { ...file, width: small.width, height: small.height, bytes: encodeRadiance(small) };
      } else if (exr) file.bytes = encodeRadiance(img);
    } else {
      const img = readImagePixels(bytes);
      file = { mime: info!.mime, width: img.width, height: img.height, bytes };
    }
  } catch (e) {
    refuse(`The picture cannot be read: ${(e as Error).message}`);
  }
  if (file.bytes.length > MAX_IMAGE_FILE_BYTES)
    refuse(
      `The picture takes ${mb(file.bytes.length)} in the project, more than the ${mb(MAX_IMAGE_FILE_BYTES)} an image may have: ${full ? 'give a smaller max_width, 2048 for example' : 'save it smaller, or as JPEG'}`,
    );
  const { id, there } = keepImage(doc, name, file);
  return { id, there, from };
}

/** Film scenes and shots whose own world shows something else than this picture. */
function ownSkies(doc: SceneDoc, image: string): string[] {
  const other = (w: Partial<WorldSettings> | null) =>
    !!w &&
    ((w.environment !== undefined && w.environment !== 'IMAGE') ||
      (!!w.environment_image && w.environment_image !== image));
  return Object.entries(doc.getFilm().scenes)
    .filter(([, s]) => other(s.world))
    .map(([n]) => n);
}

export function registerWorldPictureOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'world.environment_set',
      label: 'Set Environment Picture',
      description:
        'Light the world with a round picture of a place (an equirectangular panorama, twice as wide as high; "HDRI") and show it behind the scene: a Radiance .hdr or OpenEXR .exr file with the full range of light, whose sun then shines as a lamp with shadows, or a PNG or JPEG, which lights evenly. Give the file (data_base64) or an image of the project; without either only the settings of the present picture change. Returns { image, name, width, height, mime, already_there, reduced_from, high_dynamic_range, environment_rotation, environment_strength, show_environment_background, sun: { sun_elevation, sun_rotation, irradiance, angular_diameter, lamp } | null, light_on_ground: { sky, sun } in W/m² }: compare light_on_ground of two pictures to make them equally bright with `strength`.',
      category: 'World',
      schema: z.object({
        data_base64: z
          .string()
          .min(1)
          .optional()
          .describe(
            'The file as base64 (a data: URI works too): .hdr (Radiance), .exr (OpenEXR; kept as .hdr), PNG or JPEG. At most 128 MB; what is kept in the project has 32 MB at most.',
          ),
        image: z
          .string()
          .min(1)
          .optional()
          .describe('Instead of a file: id or exact name of an image of the project.'),
        name: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .default('Environment')
          .describe('Name of the new image (default Environment).'),
        max_width: z
          .number()
          .int()
          .min(64)
          .max(8192)
          .default(4096)
          .describe(
            'An .hdr or .exr wider than this is reduced to it before it is kept (default 4096, some 25 MB; 2048, some 6 MB, is plenty for light and a blurred background).',
          ),
        rotation: z
          .number()
          .min(-1000)
          .max(1000)
          .optional()
          .describe(
            'Turn of the picture in radians, counter-clockwise from above (default unchanged; at 0 its middle lies towards +X).',
          ),
        sun_rotation: z
          .number()
          .min(-1000)
          .max(1000)
          .optional()
          .describe(
            'Instead of rotation: turn the picture so that its sun stands at this azimuth in radians, counted like that of world.sky_set (0 → sun towards +Y, π/2 → −X, π → −Y, 3π/2 → +X).',
          ),
        strength: z
          .number()
          .min(0)
          .max(1e5)
          .optional()
          .describe(
            'Factor of its light and brightness (environment_strength; default 1 for a new picture, else unchanged).',
          ),
        sun: z
          .boolean()
          .optional()
          .describe(
            'true: the sun of an .hdr picture shines as a lamp with shadows (what it does unless told otherwise). false: it lights softly with the rest. The path tracer samples the picture itself either way.',
          ),
        show_background: z
          .boolean()
          .optional()
          .describe('Show the picture behind the scene (default true for a new picture, else unchanged).'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const before = doc.getWorld();
        if (p.data_base64 && p.image) refuse('Give either data_base64 or image, not both');
        if (p.rotation !== undefined && p.sun_rotation !== undefined)
          refuse('Give either rotation or sun_rotation, not both');
        const file = p.data_base64 ? bringIn(doc, p.data_base64, p.name, p.max_width) : null;
        const image = file?.id ?? (p.image ? pictureNamed(doc, p.image) : before.environment_image);
        if (!image || !doc.getImage(image))
          return refuse(
            'The world has no picture yet: give the file as data_base64, or the name of an image of the project',
          );
        const img = new TextureCache(doc).panorama(image);
        const about = doc.getImage(image)!;
        if (!img) return refuse(`The picture '${about.name}' cannot be read: .hdr, PNG and JPEG are`);
        const fresh = before.environment !== 'IMAGE' || before.environment_image !== image;

        const own = panoramaSun(img);
        let rotation = p.rotation;
        if (p.sun_rotation !== undefined) {
          if (!own)
            return refuse(
              `The picture '${about.name}' has no sun that stands out${img.encoding ? '' : ' (only .hdr pictures can)'}: turn it with rotation`,
            );
          rotation = turned(p.sun_rotation - azimuth(own.direction));
        }
        const patch: Partial<WorldSettings> = { environment: 'IMAGE', environment_image: image };
        if (rotation !== undefined) patch.environment_rotation = rotation;
        if (p.strength !== undefined) patch.environment_strength = p.strength;
        else if (fresh) patch.environment_strength = 1;
        if (p.show_background !== undefined) patch.show_environment_background = p.show_background;
        else if (fresh) patch.show_environment_background = true;
        // (written only when it says something: the picture's sun is a lamp by itself)
        if (p.sun !== undefined && (p.sun === false || before.environment_sun !== undefined))
          patch.environment_sun = p.sun;
        doc.updateWorld(patch);

        const w = doc.getWorld();
        const light = environmentLighting(w, img);
        const up = new Float64Array(3);
        if (light) environmentIrradiance(light, 0, 0, 1, up);
        const lum = (c: ArrayLike<number>) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
        const lamp = light?.sun ?? null;
        // where the sun is and how strong, also when it is left in the soft light
        const all = own && environmentLighting({ ...w, environment_sun: true }, img)?.sun;

        if (Math.abs(img.width / img.height - 2) > 0.05)
          ctx.report(
            'WARNING',
            `'${about.name}' has ${img.width} × ${img.height} pixels. A round picture of a place is twice as wide as high: this one is stretched around the scene`,
          );
        if (!img.encoding && fresh)
          ctx.report(
            'INFO',
            `'${about.name}' is an ordinary picture, in which white is the brightest there is: it lights softly, without a sun. The same place as .hdr file lights as it was`,
          );
        const others = ownSkies(doc, image);
        if (others.length)
          ctx.report(
            'INFO',
            `${others.length === 1 ? `Scene ${others[0]} has` : `Scenes ${others.slice(0, 8).join(', ')} have`} a sky of their own and do not show it: film.scene {scene, world: {environment: "IMAGE", environment_image: "${image}"}} gives it to one`,
          );
        return {
          image,
          name: about.name,
          width: img.width,
          height: img.height,
          mime: about.mime,
          ...(file ? { already_there: file.there } : {}),
          ...(file?.from ? { reduced_from: file.from } : {}),
          high_dynamic_range: !!img.encoding,
          environment_rotation: round(w.environment_rotation),
          environment_strength: w.environment_strength,
          show_environment_background: w.show_environment_background,
          sun: all
            ? {
                sun_elevation: round(Math.asin(Math.max(-1, Math.min(1, all.direction[2])))),
                sun_rotation: round(azimuth(all.direction)),
                irradiance: all.irradiance.map((v) => round(v, 3)),
                angular_diameter: round(all.angularRadius * 2),
                lamp: !!lamp,
              }
            : null,
          light_on_ground: {
            sky: round(lum(up) * Math.PI, 3),
            sun: lamp ? round(lum(lamp.irradiance) * Math.max(0, lamp.direction[2]), 3) : 0,
          },
        };
      },
    }),
  );
}
