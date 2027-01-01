import type { SceneDoc } from '../doc/scene-doc';
import type { MaterialData, MaterialMapChannel, MovingPicture, ObjectData, TextureSlot } from '../doc/types';
import { movingName } from '../doc/moving';
import { RADIANCE_MIME } from '../io/radiance';
import type { Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import { OperatorError } from '../operators/context';

/*
 * Putting images on materials: which channels there are, how large a picture lies on an object, and what
 * a material's image slots say in words.
 */

/** The channels an image may drive, in the order they are shown. */
export const MATERIAL_MAP_CHANNELS = [
  'base_color',
  'roughness',
  'metallic',
  'normal',
  'emission',
  'alpha',
  'occlusion',
] as const satisfies readonly MaterialMapChannel[];

/** What a channel reads of a picture. */
export const MAP_CHANNEL_READS: Readonly<Record<MaterialMapChannel, string>> = {
  base_color: 'colour (sRGB) × base colour, its alpha × alpha',
  roughness: 'green × roughness',
  metallic: 'blue × metallic',
  normal: 'tangent-space normal map (green up, OpenGL)',
  emission: 'colour (sRGB) × emission colour',
  alpha: 'green × alpha',
  occlusion: 'red darkens ambient light',
};

/** Object types that show materials. */
export const MATERIAL_OBJECTS: ReadonlySet<string> = new Set(['MESH', 'CURVE', 'FONT']);

/** Objects with a material in one of their slots. */
export function materialUsers(doc: SceneDoc, material: string): ObjectData[] {
  return doc.listObjects().filter((o) => o.material_slots.includes(material));
}

/** The base mesh of an object, or null (curves, text, empties). */
function meshOf(doc: SceneDoc, o: ObjectData): MeshData | null {
  return o.type === 'MESH' && o.data ? doc.getMesh(o.data) : null;
}

/**
 * The image `id`, refused when it is an .hdr picture: that holds more light than a surface, a drawing or a
 * strip of the edit can show (`what`: "Surfaces").
 */
export function ordinaryPicture(doc: SceneDoc, id: string, what: string): string {
  const image = doc.getImage(id);
  if (image?.mime === RADIANCE_MIME)
    throw new OperatorError(
      `'${image.name}' is an .hdr picture, which lights the world (world.environment_set). ${what} take PNG and JPEG pictures`,
      'INVALID_PARAMS',
    );
  return id;
}

/** Whether a mesh object has a UV map that covers something. */
export function hasUVMap(doc: SceneDoc, o: ObjectData): boolean {
  return metresPerUV(doc, o) !== null;
}

/**
 * How many metres one unit of the UV map covers on an object, on average (√(surface / UV area), with the
 * object's own scale), or null when it has no UV map or an empty one.
 */
export function metresPerUV(doc: SceneDoc, o: ObjectData): number | null {
  const m = meshOf(doc, o);
  if (!m?.uvs) return null;
  const s = o.scale;
  const p = m.positions;
  let surface = 0;
  let chart = 0;
  m.faces.forEach((f, fi) => {
    const uv = m.uvs![fi];
    if (!uv || uv.length < f.length * 2) return;
    for (let i = 1; i + 1 < f.length; i++) {
      const at = (k: number): Vec3 => [p[k * 3]! * s[0], p[k * 3 + 1]! * s[1], p[k * 3 + 2]! * s[2]];
      const a = at(f[0]!);
      const b = at(f[i]!);
      const c = at(f[i + 1]!);
      const ux = b[0] - a[0];
      const uy = b[1] - a[1];
      const uz = b[2] - a[2];
      const vx = c[0] - a[0];
      const vy = c[1] - a[1];
      const vz = c[2] - a[2];
      surface += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      chart += Math.abs(
        (uv[i * 2]! - uv[0]!) * (uv[i * 2 + 3]! - uv[1]!) -
          (uv[i * 2 + 2]! - uv[0]!) * (uv[i * 2 + 1]! - uv[1]!),
      );
    }
  });
  return chart > 1e-12 && surface > 0 ? Math.sqrt(surface / chart) : null;
}

/** A material's image slot in plain data. */
export interface TextureUse {
  channel: MaterialMapChannel;
  image: string;
  image_name: string;
  projection: 'UV' | 'BOX';
  scale: [number, number];
  rotation: number;
  offset: [number, number];
  strength: number;
  blend?: number;
  moving?: MovingPicture;
}

/** The image slots of a material (procedural ones left out). */
export function textureUses(doc: SceneDoc, m: Pick<MaterialData, 'textures'>): TextureUse[] {
  const out: TextureUse[] = [];
  for (const channel of MATERIAL_MAP_CHANNELS) {
    const s: TextureSlot | null | undefined = m.textures?.[channel];
    if (!(s?.image || s?.moving) || s.procedural) continue;
    const box = s.projection === 'BOX';
    out.push({
      channel,
      image: s.image,
      image_name: s.moving
        ? (movingName(doc, s.moving) ?? '(missing)')
        : (doc.getImage(s.image)?.name ?? '(missing)'),
      ...(s.moving && { moving: s.moving }),
      projection: box ? 'BOX' : 'UV',
      scale: [s.scale?.[0] ?? 1, s.scale?.[1] ?? 1],
      rotation: s.rotation ?? 0,
      offset: [s.offset?.[0] ?? 0, s.offset?.[1] ?? 0],
      strength: s.strength ?? 1,
      ...(box ? { blend: s.blend ?? 0.25 } : {}),
    });
  }
  return out;
}

/** What keeps a material's image maps from showing, in words. */
export function textureProblems(doc: SceneDoc, m: MaterialData, users: readonly ObjectData[]): string[] {
  const out: string[] = [];
  const uses = textureUses(doc, m);
  for (const u of uses)
    if (u.image_name === '(missing)') out.push(`${u.channel}: its image is not in the project`);
  const on = (ch: MaterialMapChannel) => uses.some((u) => u.channel === ch);
  if (on('metallic') && !(m.metallic > 0)) out.push('metallic: the picture multiplies metallic, which is 0');
  if (on('roughness') && !(m.roughness > 0))
    out.push('roughness: the picture multiplies roughness, which is 0');
  if (on('normal') && !(m.normal_strength > 0)) out.push('normal: normal_strength is 0');
  if (on('emission') && !(m.emission_strength > 0)) out.push('emission: emission_strength is 0');
  if (on('alpha') && m.blend_method === 'OPAQUE')
    out.push('alpha: blend_method OPAQUE ignores alpha (material.update: CLIP or BLEND)');
  if (uses.some((u) => u.projection === 'UV')) {
    const bare = users.filter((o) => !hasUVMap(doc, o)).map((o) => o.name);
    if (bare.length)
      out.push(
        `no UV map on ${bare.slice(0, 8).join(', ')}${bare.length > 8 ? ' …' : ''}: pictures laid by UV do not show there (uv.smart_project makes one, or projection BOX needs none)`,
      );
  }
  return out;
}
