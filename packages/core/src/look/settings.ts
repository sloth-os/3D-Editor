import { defaultLook } from '../doc/film-defaults';
import type { LookCorrection, LookSettings } from '../doc/types';
import type { Vec3 } from '../math';
import { cleanCorrections } from './corrections';

/*
 * The fields of a look (doc/film-types.ts LookSettings) as one table: their part of the picture, their
 * range, what they mean in words, and whether they say how strong something is or how it is shaped.
 * The operators' parameters, the clean-up of stored values, the mixing of looks and the panels of an
 * interface all come from it.
 */

/** The parts of a look, in the order the picture goes through them. */
export const LOOK_PARTS = ['air', 'drawing', 'light', 'lens', 'grade', 'grain'] as const;
export type LookPart = (typeof LOOK_PARTS)[number];

/** NUMBER; INTEGER; CHANNELS (red, green, blue numbers); COLOR (linear rgb, 0…1); IMAGE (an image id). */
export type LookFieldKind = 'NUMBER' | 'INTEGER' | 'CHANNELS' | 'COLOR' | 'IMAGE';

export type LookFieldName = Exclude<keyof LookSettings, 'preset' | 'corrections'>;

export interface LookField {
  key: LookFieldName;
  part: LookPart;
  kind: LookFieldKind;
  /** Range of the value, or of each channel. */
  min: number;
  max: number;
  /**
   * True: how strong something is, its neutral value leaves the picture alone. False: how something
   * else is shaped (a colour, a radius, a threshold), without effect of its own.
   */
  strength: boolean;
  label: string;
  /** One sentence for the caller of an operator. */
  description: string;
}

const strength = (
  key: LookFieldName,
  part: LookPart,
  min: number,
  max: number,
  label: string,
  description: string,
  kind: LookFieldKind = 'NUMBER',
): LookField => ({ key, part, kind, min, max, strength: true, label, description });

const shape = (
  key: LookFieldName,
  part: LookPart,
  min: number,
  max: number,
  label: string,
  description: string,
  kind: LookFieldKind = 'NUMBER',
): LookField => ({ key, part, kind, min, max, strength: false, label, description });

/** Every field of a look but its preset's name. */
export const LOOK_FIELDS: readonly LookField[] = [
  strength(
    'exposure',
    'light',
    -8,
    8,
    'Exposure',
    'Brightness in stops, on top of the render settings: 1 doubles the light, -1 halves it.',
  ),
  strength(
    'temperature',
    'light',
    -1,
    1,
    'Temperature',
    'White balance from cool (-1) to warm (1); 0.1 to 0.4 either way is usual.',
  ),
  strength('tint', 'light', -1, 1, 'Tint', 'White balance from green (-1) to magenta (1).'),
  strength(
    'sky_shade',
    'light',
    0,
    1,
    'Sky shade',
    "How much of the light of sky, panorama or world colour the things in its way keep off: 1 as in life (dark under tables and in rooms, lit only through windows), 0 none (the sky's light is everywhere, flat).",
  ),
  strength(
    'contact_shade',
    'light',
    0,
    2,
    'Contact shade',
    'How far the small shade in folds and where things touch reaches, in metres (0 = none).',
  ),
  strength(
    'bloom',
    'lens',
    0,
    1,
    'Bloom',
    'Glow around bright areas (0 to 1): 0.2 to 0.4 for lamps, windows and fire, more for a dream.',
  ),
  shape(
    'bloom_threshold',
    'lens',
    0,
    50,
    'Bloom threshold',
    'Brightness the glow starts at; 1 is a white surface in full light, lamps and fire are above it.',
  ),
  shape(
    'bloom_radius',
    'lens',
    0.005,
    0.4,
    'Bloom radius',
    'How far the glow reaches, as a share of the picture height.',
  ),
  strength(
    'halation',
    'lens',
    0,
    1,
    'Halation',
    'Narrow red-orange glow around highlights, as photographic film has (0 to 1).',
  ),
  strength(
    'diffusion',
    'lens',
    0,
    1,
    'Diffusion',
    'Light scattered over the whole picture as by a mist filter: softer contrast, glowing lights (0 to 1).',
  ),
  strength(
    'vignette',
    'lens',
    0,
    1,
    'Vignette',
    'Darkening towards the corners (0 to 1; the corners lose three stops at 1).',
  ),
  shape(
    'vignette_softness',
    'lens',
    0,
    1,
    'Vignette softness',
    'How soft the darkening is: 0 only the corners with a visible edge, 1 from the middle outwards.',
  ),
  strength(
    'aberration',
    'lens',
    0,
    1,
    'Colour fringes',
    'Red and blue edges that grow towards the border, as of a cheap lens (0 to 1).',
  ),
  strength(
    'distortion',
    'lens',
    -1,
    1,
    'Distortion',
    'Barrel (above 0, straight lines bulge outwards) or pincushion (below 0) distortion.',
  ),
  strength('contrast', 'grade', 0.2, 3, 'Contrast', 'Contrast about middle grey (1 = unchanged).'),
  strength('saturation', 'grade', 0, 3, 'Saturation', 'Strength of all colours (1 = unchanged, 0 = grey).'),
  strength(
    'vibrance',
    'grade',
    -1,
    1,
    'Vibrance',
    'Strength of the paler colours only, skin less than others: safer than saturation (0 = unchanged).',
  ),
  strength(
    'lift',
    'grade',
    -0.5,
    0.5,
    'Lift',
    'Added to the blacks per channel [r, g, b] (0 = unchanged); below 0 they deepen without clipping.',
    'CHANNELS',
  ),
  strength(
    'gamma',
    'grade',
    0.2,
    5,
    'Gamma',
    'Midtones per channel [r, g, b]: above 1 brighter, below 1 darker (1 = unchanged).',
    'CHANNELS',
  ),
  strength(
    'gain',
    'grade',
    0,
    4,
    'Gain',
    'Factor of the whites per channel [r, g, b] (1 = unchanged); above 1 highlights roll off, not clip.',
    'CHANNELS',
  ),
  shape(
    'shadow_color',
    'grade',
    0,
    1,
    'Shadow colour',
    'Hue the shadows lean to, [r, g, b] (only its hue and saturation count).',
    'COLOR',
  ),
  strength('shadow_amount', 'grade', 0, 1, 'Shadow toning', 'How much the shadows lean to that hue.'),
  shape(
    'highlight_color',
    'grade',
    0,
    1,
    'Highlight colour',
    'Hue the highlights lean to, [r, g, b] (only its hue and saturation count).',
    'COLOR',
  ),
  strength(
    'highlight_amount',
    'grade',
    0,
    1,
    'Highlight toning',
    'How much the highlights lean to that hue.',
  ),
  strength(
    'fade',
    'grade',
    0,
    1,
    'Fade',
    'Lifts the blacks to a soft grey as an old print has them (0 to 1).',
  ),
  shape(
    'lut',
    'grade',
    0,
    0,
    'Look-up table',
    'Image id of a 3D look-up table (look.lut_import makes one from a .cube file); null for none.',
    'IMAGE',
  ),
  shape('lut_amount', 'grade', 0, 1, 'Table amount', 'How much of the look-up table is used (0 to 1).'),
  strength('sharpen', 'grade', 0, 1, 'Sharpen', 'Crisper edges (0 to 1); 0.2 to 0.4 is plenty.'),
  strength('grain', 'grain', 0, 1, 'Grain', 'Film grain (0 to 1): 0.15 is fine, 0.5 is coarse stock.'),
  shape(
    'grain_size',
    'grain',
    0.5,
    8,
    'Grain size',
    'Size of the grain in pixels of a picture 1080 lines high.',
  ),
  strength(
    'toon',
    'drawing',
    0,
    8,
    'Toon steps',
    'Steps of light of a cartoon shade: 0 smooth shading, 2 to 8 steps.',
    'INTEGER',
  ),
  shape('toon_softness', 'drawing', 0, 1, 'Toon softness', 'How soft the steps of light are.'),
  strength(
    'outline',
    'drawing',
    0,
    20,
    'Outline',
    'Width of ink lines in pixels of a picture 1080 lines high (0 = none).',
  ),
  shape('outline_color', 'drawing', 0, 1, 'Outline colour', 'Colour of the ink lines, [r, g, b].', 'COLOR'),
  shape(
    'outline_inner',
    'drawing',
    0,
    1,
    'Inner lines',
    'How strong lines inside a shape are against its outline.',
  ),
  strength(
    'shafts',
    'air',
    0,
    1,
    'Light shafts',
    'Visible beams of the lights that cast shadows, in the mist of the scene (0 to 1).',
  ),
];

const FIELD_BY_KEY = new Map<string, LookField>(LOOK_FIELDS.map((f) => [f.key, f]));

export function lookField(key: string): LookField | undefined {
  return FIELD_BY_KEY.get(key);
}

const NEUTRAL: LookSettings = Object.freeze(defaultLook());

const within = (v: number, f: LookField) => Math.min(f.max, Math.max(f.min, v));

/** A value brought into its field's range, undefined when it is none of the field's kind. */
export function cleanLookValue(f: LookField, value: unknown): LookSettings[LookFieldName] | undefined {
  if (f.kind === 'IMAGE') return value === null || typeof value === 'string' ? value || null : undefined;
  if (f.kind === 'CHANNELS' || f.kind === 'COLOR') {
    if (!Array.isArray(value) || value.length < 3) return undefined;
    const v = value.slice(0, 3).map(Number);
    return v.every(Number.isFinite) ? (v.map((c) => within(c, f)) as Vec3) : undefined;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (f.kind !== 'INTEGER') return within(value, f);
  // one step of light would be no light at all: the fewest are two
  const n = Math.round(value);
  return f.key === 'toon' && n === 1 ? 2 : within(n, f);
}

/** A whole look from any part of one: what is missing or no value of its field is neutral, the rest in range. */
export function completeLook(look: Partial<LookSettings> | null | undefined): LookSettings {
  const out = defaultLook();
  if (!look) return out;
  if (typeof look.preset === 'string') out.preset = look.preset;
  for (const f of LOOK_FIELDS) {
    if (look[f.key] === undefined) continue;
    const v = cleanLookValue(f, look[f.key]);
    if (v !== undefined) (out as unknown as Record<string, unknown>)[f.key] = v;
  }
  if (look.corrections?.length) {
    const corrections = cleanCorrections(look.corrections);
    if (corrections.length) out.corrections = corrections;
  }
  return out;
}

/** The neutral value of a field: the one that leaves the picture alone (a copy). */
export function neutralLookValue(key: LookFieldName): LookSettings[LookFieldName] {
  const v = NEUTRAL[key];
  return Array.isArray(v) ? ([...v] as Vec3) : v;
}

const same = (a: unknown, b: unknown) =>
  Array.isArray(a) && Array.isArray(b) ? a.every((v, i) => v === b[i]) : a === b;

/** Whether a field of a complete look leaves the picture alone. */
export function isNeutralField(look: LookSettings, f: LookField): boolean {
  if (f.key === 'lut') return !look.lut || look.lut_amount === 0;
  return !f.strength || same(look[f.key], NEUTRAL[f.key]);
}

/** Whether a look leaves the picture alone in all, or in the given, parts. */
export function isNeutralLook(look: LookSettings, parts: readonly LookPart[] = LOOK_PARTS): boolean {
  if (parts === LOOK_PARTS && look.corrections?.some((c) => c.amount > 0)) return false;
  return LOOK_FIELDS.every((f) => !parts.includes(f.part) || isNeutralField(look, f));
}

const mixed = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * The look `t` of the way from `a` to `b` (0…1). Strengths move in a straight line. A shape (colour,
 * radius, threshold) moves with them when both looks use it, and is that of the look which does when only
 * one has the effect it shapes. Toon steps and a look-up table cannot be mixed: `b` gives them, a table
 * with the share `t`.
 */
export function mixLooks(a: LookSettings, b: LookSettings, t: number): LookSettings {
  if (t <= 0) return completeLook(a);
  if (t >= 1) return completeLook(b);
  const out: Record<string, unknown> = { ...completeLook(b) };
  for (const f of LOOK_FIELDS) {
    const from = a[f.key];
    const to = b[f.key];
    if (f.kind === 'IMAGE' || f.kind === 'INTEGER' || same(from, to)) continue;
    if (!f.strength) {
      const owner = SHAPES[f.key];
      if (owner && isNeutralField(b, owner)) {
        out[f.key] = from;
        continue;
      }
      if (owner && isNeutralField(a, owner)) continue;
    }
    if (typeof from === 'number' && typeof to === 'number') out[f.key] = mixed(from, to, t);
    else if (Array.isArray(from) && Array.isArray(to)) out[f.key] = from.map((v, i) => mixed(v, to[i], t));
  }
  // a table fades in with the mix, or out when only the first look has one
  if (b.lut) out.lut_amount = a.lut === b.lut ? mixed(a.lut_amount, b.lut_amount, t) : b.lut_amount * t;
  else if (a.lut) Object.assign(out, { lut: a.lut, lut_amount: a.lut_amount * (1 - t) });
  // corrections come and go with their looks
  const share = (list: LookCorrection[] | undefined, by: number) =>
    (list ?? []).map((c) => ({ ...c, amount: c.amount * by }));
  delete out.corrections;
  const corrections =
    JSON.stringify(a.corrections) === JSON.stringify(b.corrections)
      ? b.corrections
      : [...share(a.corrections, 1 - t), ...share(b.corrections, t)];
  if (corrections?.length) out.corrections = corrections;
  return completeLook(out as Partial<LookSettings>);
}

/** The strength each shape belongs to. */
const SHAPES: Partial<Record<LookFieldName, LookField>> = Object.fromEntries(
  (
    [
      ['bloom_threshold', 'bloom'],
      ['bloom_radius', 'bloom'],
      ['vignette_softness', 'vignette'],
      ['shadow_color', 'shadow_amount'],
      ['highlight_color', 'highlight_amount'],
      ['grain_size', 'grain'],
      ['toon_softness', 'toon'],
      ['outline_color', 'outline'],
      ['outline_inner', 'outline'],
    ] as const
  ).map(([key, owner]) => [key, FIELD_BY_KEY.get(owner)!]),
);

/** The strength a shape field belongs to ('bloom_radius' → 'bloom'), undefined for the others. */
export function lookFieldOwner(key: LookFieldName): LookFieldName | undefined {
  return SHAPES[key]?.key;
}
