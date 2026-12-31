import type { MaterialData, MaterialMapChannel } from '../../doc/types';
import type { Vec2, Vec3 } from '../../math/types';
import { srgbToLinear } from '../../render/color';
import { lookupFile } from '../bytes';
import { childOf, numbersOf, textOf } from './container';
import { numberProp, propOf, vectorProp, type FbxObject, type FbxScene } from './scene';

/*
 * Materials: Lambert and Phong, and the physical ones of 3ds Max, Maya (Stingray, Arnold's standard surface) and
 * Blender, which say what they are by the names of their properties.
 */

export interface FbxTextureRef {
  texture: FbxObject;
  scale: Vec2;
  offset: Vec2;
  rotation: number;
}

export interface FbxMaterial {
  props: Partial<MaterialData>;
  textures: Partial<Record<MaterialMapChannel, FbxTextureRef>>;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** The end of a property's name, in small letters without what divides words: 'Maya|TEX_color_map' → texcolormap. */
const bare = (name: string): string =>
  name
    .slice(name.lastIndexOf('|') + 1)
    .toLowerCase()
    .replace(/[^a-z\d]/g, '');

/** What a picture connected to a property is for. */
const CHANNELS: Readonly<Record<string, MaterialMapChannel | 'gloss' | 'bump'>> = {
  ...Object.fromEntries(
    'diffusecolor diffuse basecolor basecolormap texcolormap basemap colormap diffusemap diffusecolormap albedomap'
      .split(' ')
      .map((k) => [k, 'base_color' as const]),
  ),
  ...Object.fromEntries(
    'metalness metallic metalnessmap metallicmap texmetallicmap basemetalnessmap basemetalness reflectionfactor'
      .split(' ')
      .map((k) => [k, 'metallic' as const]),
  ),
  ...Object.fromEntries(
    'roughness roughnessmap texroughnessmap specularroughness specularroughnessmap specroughnessmap'
      .split(' ')
      .map((k) => [k, 'roughness' as const]),
  ),
  ...Object.fromEntries('glossiness glossinessmap'.split(' ').map((k) => [k, 'gloss' as const])),
  ...Object.fromEntries(
    'normalmap normal texnormalmap normalcamera normmap normalcameramap'
      .split(' ')
      .map((k) => [k, 'normal' as const]),
  ),
  bump: 'bump',
  bumpmap: 'bump',
  ...Object.fromEntries(
    'emissivecolor emissive emissivefactor emissioncolor emission emissionmap emitcolormap emissioncolormap texemissivemap emissivemap'
      .split(' ')
      .map((k) => [k, 'emission' as const]),
  ),
  ...Object.fromEntries(
    'transparentcolor transparencyfactor opacity opacitymap alphamap cutoutmap geometryopacitymap'
      .split(' ')
      .map((k) => [k, 'alpha' as const]),
  ),
  ...Object.fromEntries(
    'ambientocclusionmap aomap texaomap'.split(' ').map((k) => [k, 'occlusion' as const]),
  ),
};

/** The picture of a texture; of a texture made of layers the one at the bottom that has one. */
function pictureOf(s: FbxScene, o: FbxObject, depth = 0): FbxObject | null {
  if (o.kind === 'Texture') return o;
  if (depth > 8) return null;
  for (const { object } of s.under(o.id)) {
    if (object.kind !== 'Texture' && object.kind !== 'LayeredTexture') continue;
    const found = pictureOf(s, object, depth + 1);
    if (found) return found;
  }
  return null;
}

function refOf(o: FbxObject): FbxTextureRef {
  const pair = (name: string, fallback: Vec2): Vec2 => {
    const v = numbersOf(childOf(o.node, name));
    return v.length >= 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]) ? [v[0], v[1]] : fallback;
  };
  const t = vectorProp(o, 'Translation', [...pair('ModelUVTranslation', [0, 0]), 0]);
  const s = vectorProp(o, 'Scaling', [...pair('ModelUVScaling', [1, 1]), 1]);
  const r = vectorProp(o, 'Rotation', [0, 0, 0])[2];
  return {
    texture: o,
    scale: [s[0] || 1, s[1] || 1],
    offset: [t[0], t[1]],
    rotation: (r * Math.PI) / 180,
  };
}

/** Whether a picture for bumps is one of directions, as far as its name tells. */
const isNormalMap = (o: FbxObject): boolean =>
  /norm|nrm|nor[_.\d]|_n(\.|$|_)|_ddn/i.test(
    `${o.name} ${textOf(childOf(o.node, 'RelativeFilename'))} ${textOf(childOf(o.node, 'FileName'))}`,
  );

export function materialOf(s: FbxScene, o: FbxObject, warn: (m: string) => void): FbxMaterial {
  // physical materials by the ends of their names; the plain ones they carry for other readers are left alone then
  const vendor = [...o.own.keys()].filter((k) => /^(Maya|3dsMax)\|/.test(k));
  const own = new Map(vendor.map((k) => [bare(k), k]));
  const physical =
    ['basecolor', 'diffusecolor', 'metalness', 'metallic'].some((k) => own.has(k)) && own.size > 6;
  const textures: FbxMaterial['textures'] = {};
  const linked = s
    .under(o.id)
    .filter((l) => l.object.kind === 'Texture' || l.object.kind === 'LayeredTexture');
  const maps = linked.flatMap(({ object, prop }) => {
    const k = bare(prop);
    // (a map that is switched off: 'use_color_map' 0, 'base_color_map_on' 0)
    const off = ['use' + k.replace(/^tex/, ''), k + 'on'].some(
      (name) => own.has(name) && numberProp(o, own.get(name)!, 1) === 0,
    );
    const picture = off ? null : pictureOf(s, object);
    return picture && CHANNELS[k]
      ? [{ to: CHANNELS[k], ref: refOf(picture), vendor: prop.includes('|') }]
      : [];
  });
  // what the physical material says goes before its plain copy
  for (const m of [...maps.filter((x) => x.vendor), ...maps.filter((x) => !x.vendor)]) {
    let to = m.to;
    if (to === 'gloss') {
      warn('A picture of glossiness was left out: roughness is its opposite');
      continue;
    }
    if (to === 'bump') {
      if (!isNormalMap(m.ref.texture)) {
        warn(`The bump picture '${m.ref.texture.name}' holds heights, not directions, and was left out`);
        continue;
      }
      to = 'normal';
    }
    textures[to] ??= m.ref;
  }
  const props = physical ? physicalProps(o, own) : plainProps(s, o);
  props.name = o.name || 'Material';
  // a picture stands for the colour it is connected to
  if (textures.base_color) props.base_color = [1, 1, 1, 1];
  if (textures.emission) {
    if (!props.emission_strength) props.emission_strength = 1;
    props.emission_color = [1, 1, 1];
  }
  if (textures.metallic) props.metallic = 1;
  if (textures.roughness) props.roughness = 1;
  if (textures.alpha) {
    // the colour's own picture cuts by its alpha
    if (textures.alpha.texture === textures.base_color?.texture) delete textures.alpha;
    props.alpha = 1;
    props.blend_method = 'CLIP';
  } else if ((props.alpha ?? 1) < 1) props.blend_method = 'BLEND';
  return { props, textures };
}

function physicalProps(o: FbxObject, own: ReadonlyMap<string, string>): Partial<MaterialData> {
  const key = (names: string) => names.split(' ').find((n) => own.has(n));
  const num = (names: string, fallback: number) => {
    const k = key(names);
    return k ? numberProp(o, own.get(k)!, fallback) : fallback;
  };
  const color = (names: string, fallback: Vec3): Vec3 => {
    const k = key(names);
    return k
      ? (vectorProp(o, own.get(k)!, fallback).map((v) => Math.max(0, v)) as Vec3)
      : ([...fallback] as Vec3);
  };
  const base = color('basecolor diffusecolor', [0.8, 0.8, 0.8]);
  const weight = num('baseweight base', 1);
  const gloss = key('glossiness');
  let rough = gloss ? 1 - num('glossiness', 0.5) : num('roughness specularroughness', 0.5);
  if (num('roughnessinv', 0) || (num('useglossiness', 0) === 1 && !gloss)) rough = 1 - rough;
  const emission = color('emitcolor emissioncolor emissive', [0, 0, 0]);
  const strength =
    num('emission emissionweight', 1) *
    num('emissiveintensity', 1) *
    (own.has('emitluminance') ? num('emitluminance', 1500) / 1500 : 1);
  const opacity = own.has('opacity') ? color('opacity', [1, 1, 1]) : [1, 1, 1];
  const cut = num('alphamode', 0);
  return {
    base_color: [clamp01(base[0] * weight), clamp01(base[1] * weight), clamp01(base[2] * weight), 1],
    metallic: clamp01(num('metalness metallic basemetalness', 0)),
    roughness: clamp01(rough),
    ior: Math.min(4, Math.max(1, num('transior specularior', 1.5))),
    transmission: clamp01(num('transparency transmission transmissionweight', 0)),
    coat_weight:
      own.has('enableclearcoat') && !num('enableclearcoat', 0)
        ? 0
        : clamp01(num('coating coat clearcoat coatweight', 0)),
    coat_roughness: clamp01(num('coatroughness clearcoatroughness', 0.03)),
    sheen_weight: clamp01(num('sheen', 0)),
    ...(emission.some((v) => v > 0) && strength > 0
      ? { emission_color: emission, emission_strength: strength }
      : {}),
    alpha: clamp01((opacity[0] + opacity[1] + opacity[2]) / 3),
    ...(cut === 2
      ? { blend_method: 'CLIP' as const, alpha_threshold: clamp01(num('alphacutoff', 0.5)) }
      : {}),
  };
}

function plainProps(s: FbxScene, o: FbxObject): Partial<MaterialData> {
  // Blender writes linear colours, other programs what their colour fields show
  const blender = /blender/i.test(s.creator);
  const linear = (v: Vec3): Vec3 => (blender ? v : (v.map((x) => srgbToLinear(clamp01(x))) as Vec3));
  const color = (name: string, old: string, fallback: Vec3) =>
    linear(vectorProp(o, propOf(o, name) ? name : old, fallback).map((v) => Math.max(0, v)) as Vec3);
  const base = color('DiffuseColor', 'Diffuse', [0.8, 0.8, 0.8]);
  const share = numberProp(o, 'DiffuseFactor', 1);
  const model = textOf(childOf(o.node, 'ShadingModel')).toLowerCase();
  const phong = model !== 'lambert' && ['Shininess', 'ShininessExponent'].some((k) => propOf(o, k));
  const shine = numberProp(o, 'ShininessExponent', numberProp(o, 'Shininess', 20));
  let [roughness, metallic] = [0.9, 0];
  if (blender) {
    roughness = 1 - Math.sqrt(Math.max(0, shine)) / 10;
    metallic = numberProp(o, 'ReflectionFactor', 0);
  } else if (phong) {
    // the width of its shine, and none where it has no strength
    const spec = vectorProp(o, 'SpecularColor', [0.2, 0.2, 0.2]);
    const strong = clamp01(2.5 * Math.max(...spec) * numberProp(o, 'SpecularFactor', 1));
    roughness = 1 - (1 - Math.sqrt(2 / (Math.max(0, shine) + 2))) * strong;
  }
  const glow = color('EmissiveColor', 'Emissive', [0, 0, 0]);
  const strength = numberProp(o, 'EmissiveFactor', 1);
  const through = vectorProp(o, 'TransparentColor', [0, 0, 0]);
  const factor = numberProp(o, 'TransparencyFactor', 0);
  const said = o.own.get('Opacity')?.values[0];
  const amount = blender ? factor : (factor * (through[0] + through[1] + through[2])) / 3;
  let alpha = typeof said === 'number' ? said : 1 - amount;
  // (nothing is invisible altogether on purpose: some writers mix up opaque and transparent)
  if (!(alpha > 0)) alpha = 1 - clamp01(amount) || 1;
  return {
    base_color: [clamp01(base[0] * share), clamp01(base[1] * share), clamp01(base[2] * share), 1],
    metallic: clamp01(metallic),
    roughness: clamp01(roughness),
    alpha: clamp01(alpha),
    ...(glow.some((v) => v > 0) && strength > 0 ? { emission_color: glow, emission_strength: strength } : {}),
  };
}

/** The bytes of a texture's picture: inside the file, or one that came with it. */
export function pictureBytes(
  s: FbxScene,
  texture: FbxObject,
  files: Record<string, Uint8Array> | undefined,
): { name: string; bytes: Uint8Array | null } {
  const videos = s.under(texture.id).flatMap((l) => (l.object.kind === 'Video' ? [l.object] : []));
  const media = textOf(childOf(texture.node, 'Media')).replace(/^.*::/, '');
  if (!videos.length && media)
    videos.push(...[...s.objects.values()].filter((o) => o.kind === 'Video' && o.name === media));
  const names = [texture, ...videos].flatMap((o) =>
    ['RelativeFilename', 'RelativeFileName', 'FileName', 'Filename'].map((k) => textOf(childOf(o.node, k))),
  );
  const name =
    names
      .find((n) => n)
      ?.split(/[\\/]/)
      .pop() ||
    texture.name ||
    'Image';
  // (some writers connect the bytes to nothing: they are known by their file name)
  const last = (path: string) => path.split(/[\\/]/).pop()!.toLowerCase();
  const wanted = new Set(names.filter(Boolean).map(last));
  for (const o of s.objects.values())
    if (
      o.kind === 'Video' &&
      !videos.includes(o) &&
      ['RelativeFilename', 'FileName', 'Filename'].some((k) => {
        const n = textOf(childOf(o.node, k));
        return n && wanted.has(last(n));
      })
    )
      videos.push(o);
  for (const v of videos) {
    const [content] = childOf(v.node, 'Content')?.values ?? [];
    if (content instanceof Uint8Array && content.length > 16) return { name, bytes: content };
    const text = childOf(v.node, 'Content')
      ?.values.filter((x) => typeof x === 'string')
      .join('');
    if (text && text.length > 20) return { name, bytes: fromBase64(text) };
  }
  for (const n of names) {
    const found = n ? lookupFile(files, n) : null;
    if (found) return { name, bytes: found };
  }
  return { name, bytes: null };
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64 as text files hold pictures: in pieces, each perhaps closed with '='. */
function fromBase64(text: string): Uint8Array {
  const out = new Uint8Array(Math.ceil((text.length * 3) / 4));
  let [n, bits, have] = [0, 0, 0];
  for (let i = 0; i < text.length; i++) {
    const v = LETTERS.indexOf(text[i]);
    if (v < 0) {
      if (text[i] === '=') have = 0;
      continue;
    }
    bits = ((bits << 6) | v) & 0xffffff;
    have += 6;
    if (have >= 8) {
      have -= 8;
      out[n++] = (bits >> have) & 0xff;
    }
  }
  return out.slice(0, n);
}
