import type {
  CorrectionAdjust,
  CorrectionColour,
  CorrectionKey,
  CorrectionPlace,
  CorrectionShape,
  CorrectionTie,
  LookCorrection,
  ViewTransform,
} from '../doc/types';
import { CORRECTION_SHAPES, CORRECTION_TIES } from '../doc/film-types';
import type { Vec3 } from '../math';
import { pooledFloat32 } from '../render/buffers';
import { filmToDisplayValues } from '../render/pathtrace/display';
import { whiteBalanceMatrix } from './balance';
import { MATTE_RANKS, type KeptLight } from './shot-light';

/** What corrections read of a picture besides its light. */
export type CorrectedPicture = Pick<KeptLight, 'width' | 'height' | 'depth' | 'things'>;

/*
 * Corrections with a place: changes of the light in one part of a shot's picture (docs/film-look.md
 * "Corrections with a place"). They are worked out on the scene-linear picture before everything else of
 * the finish, so lifted light glows and is graded as if it had been there.
 *
 * Two kinds of masks are kept apart. A cover (people and things, depth) says how much of a pixel belongs
 * to it: the pixel becomes a mix of its light as it is and as it is changed. A strength (shape, colours,
 * amount) says how much is changed: half of it is half the stops, which makes an even run.
 */

// ---------------------------------------------------------------------------- data

/** A number of an adjustment: its range, its neutral value and what it says. */
export interface AdjustField {
  key: keyof CorrectionAdjust;
  kind: 'NUMBER' | 'CHANNELS';
  min: number;
  max: number;
  neutral: number;
  label: string;
  description: string;
}

const adjust = (
  key: keyof CorrectionAdjust,
  kind: AdjustField['kind'],
  min: number,
  max: number,
  neutral: number,
  label: string,
  description: string,
): AdjustField => ({ key, kind, min, max, neutral, label, description });

export const ADJUST_FIELDS: readonly AdjustField[] = [
  adjust('exposure', 'NUMBER', -6, 6, 0, 'Exposure', 'Brighter or darker, in stops (1 = twice the light).'),
  adjust('temperature', 'NUMBER', -1, 1, 0, 'Temperature', 'Cooler (−1) or warmer (1).'),
  adjust('tint', 'NUMBER', -1, 1, 0, 'Tint', 'Greener (−1) or more magenta (1).'),
  adjust('contrast', 'NUMBER', 0, 3, 1, 'Contrast', 'Contrast about middle grey (1 = as it is).'),
  adjust('saturation', 'NUMBER', 0, 3, 1, 'Saturation', 'Strength of the colours (1 = as it is, 0 = grey).'),
  adjust(
    'shadows',
    'CHANNELS',
    0.1,
    5,
    1,
    'Shadows',
    'Factors of red, green and blue in what is darker than a stop under middle grey: [1, 1, 1] changes nothing.',
  ),
  adjust(
    'midtones',
    'CHANNELS',
    0.1,
    5,
    1,
    'Midtones',
    'Factors of red, green and blue in what is about middle grey.',
  ),
  adjust(
    'highlights',
    'CHANNELS',
    0.1,
    5,
    1,
    'Highlights',
    'Factors of red, green and blue in what is brighter than a stop over middle grey.',
  ),
  adjust(
    'blur',
    'NUMBER',
    0,
    100,
    0,
    'Blur',
    'Softens it: a radius in pixels of a picture 1080 lines high. What is outside does not run in.',
  ),
  adjust('sharpen', 'NUMBER', 0, 1, 0, 'Sharpen', 'Sharpens fine detail (0 to 1).'),
];

/** Corrections a film, a scene or a shot holds at most; corners of an outline; keys of a shape. */
export const MAX_CORRECTIONS = 32;
export const MAX_OUTLINE_POINTS = 64;
export const MAX_SHAPE_KEYS = 200;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** An adjustment without what changes nothing, everything else in its range. */
export function cleanAdjust(
  a: Partial<Record<keyof CorrectionAdjust, unknown>> | null | undefined,
): CorrectionAdjust {
  const out: Record<string, number | Vec3> = {};
  for (const f of ADJUST_FIELDS) {
    const v = a?.[f.key];
    if (f.kind === 'NUMBER') {
      if (finite(v) && v !== f.neutral) out[f.key] = clamp(v, f.min, f.max);
    } else if (Array.isArray(v) && v.length >= 3 && v.every(finite) && v.some((c) => c !== f.neutral))
      out[f.key] = v.slice(0, 3).map((c: number) => clamp(c, f.min, f.max)) as Vec3;
  }
  return out as CorrectionAdjust;
}

const range = (v: unknown): [number, number] | undefined =>
  Array.isArray(v) && v.length === 2 && v.every(finite)
    ? [clamp(Math.min(v[0], v[1]), 0, 1), clamp(Math.max(v[0], v[1]), 0, 1)]
    : undefined;

function cleanShape(s: CorrectionShape | undefined): CorrectionShape | undefined {
  if (!s || !CORRECTION_SHAPES.includes(s.kind) || !Array.isArray(s.keys)) return undefined;
  const keys = s.keys
    .filter((k) => k && [k.frame, k.x, k.y, k.width, k.height].every(finite))
    .map((k) => ({ ...k, angle: finite(k.angle) ? k.angle : 0 }))
    .sort((a, b) => a.frame - b.frame)
    .slice(0, MAX_SHAPE_KEYS);
  const points = (s.points ?? [])
    .filter((p) => Array.isArray(p) && p.every(finite))
    .slice(0, MAX_OUTLINE_POINTS);
  if (!keys.length || (s.kind === 'OUTLINE' && points.length < 3)) return undefined;
  return {
    kind: s.kind,
    ...(s.kind === 'OUTLINE' && { points }),
    soft: clamp(finite(s.soft) ? s.soft : 0.5, 0, 1),
    ...(typeof s.follow === 'string' && s.follow && { follow: s.follow }),
    keys,
  };
}

function cleanColour(c: CorrectionColour | undefined): CorrectionColour | undefined {
  if (!c) return undefined;
  const saturation = range(c.saturation);
  const brightness = range(c.brightness);
  if (!finite(c.hue) && !saturation && !brightness) return undefined;
  return {
    ...(finite(c.hue) && {
      hue: ((c.hue % 360) + 360) % 360,
      hue_range: clamp(finite(c.hue_range) ? c.hue_range : 30, 1, 180),
    }),
    ...(saturation && { saturation }),
    ...(brightness && { brightness }),
    soft: clamp(finite(c.soft) ? c.soft : 0.1, 0, 1),
  };
}

/** A correction whole and in range, null when it is none. */
export function cleanCorrection(c: LookCorrection | null | undefined): LookCorrection | null {
  if (!c || typeof c.name !== 'string' || !c.name) return null;
  const w: Partial<CorrectionPlace> = c.where ?? {};
  const who = Array.isArray(w.who) ? w.who.filter((x) => typeof x === 'string' && x) : [];
  const d = w.depth;
  const depth =
    d && (finite(d.from) || finite(d.to))
      ? {
          ...(finite(d.from) && { from: Math.max(0, d.from) }),
          ...(finite(d.to) && { to: Math.max(0, d.to) }),
          soft: Math.max(0, finite(d.soft) ? d.soft : 0),
        }
      : undefined;
  const shape = cleanShape(w.shape);
  const colour = cleanColour(w.colour);
  const where: CorrectionPlace = {
    ...(who.length && { who }),
    ...(depth && { depth }),
    ...(shape && { shape }),
    ...(colour && { colour }),
  };
  const not = CORRECTION_TIES.filter((t) => Array.isArray(w.not) && w.not.includes(t) && where[t]);
  return {
    name: c.name,
    where: { ...where, ...(not.length && { not }) },
    adjust: cleanAdjust(c.adjust),
    amount: clamp(finite(c.amount) ? c.amount : 1, 0, 1),
    ...(finite(c.from) && { from: c.from }),
    ...(finite(c.to) && { to: c.to }),
    ...(finite(c.fade) && c.fade > 0 && { fade: c.fade }),
  };
}

export const cleanCorrections = (list: unknown): LookCorrection[] =>
  Array.isArray(list)
    ? list.flatMap((c) => cleanCorrection(c as LookCorrection) ?? []).slice(0, MAX_CORRECTIONS)
    : [];

// ---------------------------------------------------------------------------- at one frame

/** A shape on the picture: shares of its width and height, all of its size. */
export interface PlacedShape {
  kind: CorrectionShape['kind'];
  points?: readonly (readonly [number, number])[];
  soft: number;
  x: number;
  y: number;
  /** In shares of the picture's height, both. */
  width: number;
  height: number;
  angle: number;
}

/** A correction at one frame, in numbers that hold without the scene. */
export interface PlacedCorrection {
  name: string;
  adjust: CorrectionAdjust;
  /** With its coming and going. */
  amount: number;
  /** Names of the objects it is tied to, sorted; they are those of `KeptLight.things`. */
  who?: readonly string[];
  depth?: CorrectionPlace['depth'];
  /** Null: what it follows is not in front of the camera. */
  shape?: PlacedShape | null;
  colour?: CorrectionColour;
  not: readonly CorrectionTie[];
}

/** Whether corrections need the distances and things that are kept with a picture's light. */
export const needsPasses = (list: readonly LookCorrection[] | undefined): boolean =>
  !!list?.some((c) => c.amount > 0 && (c.where.who || c.where.depth));

/** How much of a correction there is at a scene frame (0…1). */
export function correctionAmount(c: LookCorrection, frame: number): number {
  const fade = c.fade ?? 0;
  let a = c.amount;
  if (c.from !== undefined)
    a *= frame < c.from ? 0 : fade > 0 ? smooth((frame - c.from + 1) / (fade + 1)) : 1;
  // (the last frame holds as long as the others)
  if (c.to !== undefined) a *= frame >= c.to + 1 ? 0 : fade > 0 ? smooth((c.to + 1 - frame) / (fade + 1)) : 1;
  return a;
}

/** A shape's place at a frame: between two keys it moves evenly, before and after them it stands. */
export function shapeAt(s: CorrectionShape, frame: number): CorrectionKey {
  const { keys } = s;
  const i = keys.findIndex((k) => k.frame > frame);
  if (i < 0) return keys[keys.length - 1];
  if (i === 0) return keys[0];
  const [a, b] = [keys[i - 1], keys[i]];
  const t = (frame - a.frame) / (b.frame - a.frame);
  const at = (k: 'x' | 'y' | 'width' | 'height' | 'angle') => a[k] + (b[k] - a[k]) * t;
  return { frame, x: at('x'), y: at('y'), width: at('width'), height: at('height'), angle: at('angle') };
}

// ---------------------------------------------------------------------------- masks

function smooth(t: number): number {
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
}

/** How far an edge in the picture is at most from the edge of what is drawn there, in pixels of 1080 lines. */
const EDGE_REACH = 5;

/** The share of every pixel that belongs to things of these names. */
function coverOf(names: readonly string[], light: CorrectedPicture, out: Float32Array): void {
  const { things } = light;
  if (!things) return;
  const wanted = new Set(names);
  const mine = Uint8Array.from(things.names, (n) => (n && wanted.has(n) ? 1 : 0));
  if (!mine.includes(1)) return;
  const { thing, count, samples } = things;
  for (let i = 0, p = 0; i < out.length; i++, p += MATTE_RANKS) {
    if (!count[p + 1]) {
      // (nearly all pixels show one thing)
      if (mine[thing[p]]) out[i] = count[p] / samples;
      continue;
    }
    let n = 0;
    for (let r = 0; r < MATTE_RANKS; r++) if (mine[thing[p + r]]) n += count[p + r];
    out[i] = n / samples;
  }
}

/** 1 between `from` and `to` metres, with edges `soft` metres wide in the middle of which they lie. */
function depthMask(
  d: NonNullable<CorrectionPlace['depth']>,
  light: CorrectedPicture,
  out: Float32Array,
): void {
  const { depth } = light;
  if (!depth) return;
  const half = Math.max(0.001, d.soft) / 2;
  const at = new Float32Array(65536);
  for (let c = 0; c < at.length; c++) {
    const z = c ? (Math.pow(2, (c - 1) / 256) - 1) / 64 : Infinity;
    const near = d.from === undefined ? 1 : smooth((z - d.from + half) / (2 * half));
    const far = d.to === undefined ? 1 : z === Infinity ? 0 : 1 - smooth((z - d.to + half) / (2 * half));
    at[c] = near * far;
  }
  for (let i = 0; i < out.length; i++) out[i] = at[depth[i]];
}

/** Pixels between the places an outline's distance is measured at. */
const OUTLINE_STEP = 4;

/** Multiplies a strength by a shape, or by what is outside it. */
function byShape(s: PlacedShape, width: number, height: number, outside: boolean, mask: Float32Array): void {
  const cx = s.x * width;
  const cy = s.y * height;
  const rx = Math.max(0.5, (s.width * height) / 2);
  const ry = Math.max(0.5, (s.height * height) / 2);
  const a = (s.angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(a), Math.sin(a)];
  // an edge is never harder than a pixel and a half
  const soft = Math.max(s.soft, 1.5 / Math.min(rx, ry));
  const put = (i: number, inside: number) => (mask[i] *= outside ? 1 - inside : inside);
  if (s.kind === 'OUTLINE') return byOutline(s, cx, cy, rx, ry, cos, sin, width, height, put);
  for (let y = 0, i = 0; y < height; y++) {
    const dy = y + 0.5 - cy;
    for (let x = 0; x < width; x++, i++) {
      if (!mask[i]) continue;
      const dx = x + 0.5 - cx;
      const u = (dx * cos + dy * sin) / rx;
      const v = (-dx * sin + dy * cos) / ry;
      if (s.kind === 'ELLIPSE') {
        const d2 = u * u + v * v;
        const far = 1 + soft;
        put(i, d2 >= far * far ? 0 : smooth((far - Math.sqrt(d2)) / (2 * soft)));
      } else {
        // the same width of edge on all sides, in pixels
        const e = soft * Math.min(rx, ry);
        const du = (1 - Math.abs(u)) * rx;
        const dv = (1 - Math.abs(v)) * ry;
        put(i, smooth((du + e) / (2 * e)) * smooth((dv + e) / (2 * e)));
      }
    }
  }
}

function byOutline(
  s: PlacedShape,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  cos: number,
  sin: number,
  width: number,
  height: number,
  put: (i: number, inside: number) => void,
): void {
  const pts = (s.points ?? []).map(([u, v]) => [
    cx + u * rx * cos - v * ry * sin,
    cy + u * rx * sin + v * ry * cos,
  ]);
  const edge = Math.max(0.75, s.soft * Math.min(rx, ry));
  // the distance to the edge (inside: above 0) on a coarse grid, for it changes evenly
  const gw = Math.ceil(width / OUTLINE_STEP) + 1;
  const gh = Math.ceil(height / OUTLINE_STEP) + 1;
  const grid = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++)
    for (let gx = 0; gx < gw; gx++) {
      const [x, y] = [gx * OUTLINE_STEP, gy * OUTLINE_STEP];
      let best = Infinity;
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [ax, ay] = pts[j];
        const [bx, by] = pts[i];
        const [ex, ey] = [bx - ax, by - ay];
        const t = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1), 0, 1);
        const [qx, qy] = [x - ax - t * ex, y - ay - t * ey];
        best = Math.min(best, qx * qx + qy * qy);
        if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * ex) inside = !inside;
      }
      grid[gy * gw + gx] = (inside ? 1 : -1) * Math.sqrt(best);
    }
  for (let y = 0, i = 0; y < height; y++) {
    const fy = (y + 0.5) / OUTLINE_STEP;
    const gy = Math.floor(fy);
    for (let x = 0; x < width; x++, i++) {
      const fx = (x + 0.5) / OUTLINE_STEP;
      const g = gy * gw + Math.floor(fx);
      const tx = fx - Math.floor(fx);
      const top = grid[g] + (grid[g + 1] - grid[g]) * tx;
      const low = grid[g + gw] + (grid[g + gw + 1] - grid[g + gw]) * tx;
      const d = top + (low - top) * (fy - gy);
      put(i, smooth((d + edge) / (2 * edge)));
    }
  }
}

/** Multiplies a strength by how well the colours of a picture (display values, 4 a pixel) fit a range. */
function byColour(c: CorrectionColour, shown: Float32Array, outside: boolean, mask: Float32Array): void {
  const soft = Math.max(0.01, c.soft);
  const fits = (v: number, [lo, hi]: readonly [number, number]) =>
    smooth((v - lo + soft) / soft) * smooth((hi + soft - v) / soft);
  const reach = c.hue_range ?? 180;
  const turn = Math.max(4, soft * 90);
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    if (!mask[i]) continue;
    const [r, g, b] = [shown[p], shown[p + 1], shown[p + 2]];
    const hi = Math.max(r, g, b);
    const lo = Math.min(r, g, b);
    const chroma = hi - lo;
    let m = 1;
    if (c.brightness) m *= fits(0.2126 * r + 0.7152 * g + 0.0722 * b, c.brightness);
    if (c.saturation) m *= fits(hi > 0 ? chroma / hi : 0, c.saturation);
    if (c.hue !== undefined && m > 0) {
      if (chroma <= 0) m = 0;
      else {
        const sector = hi === r ? (g - b) / chroma : hi === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma;
        const off = Math.abs(((((sector * 60 - c.hue) % 360) + 540) % 360) - 180);
        // what has hardly a colour has hardly a hue
        m *= smooth((reach + turn - off) / turn) * smooth(chroma / hi / 0.12);
      }
    }
    mask[i] *= outside ? 1 - m : m;
  }
}

// ---------------------------------------------------------------------------- changes

const MIDDLE_GREY = 0.18;
const NEUTRAL: Vec3 = [1, 1, 1];

/** Three box filters after another along one line of `channels` numbers a place: nearly a bell curve. */
function blurLines(
  src: Float32Array,
  count: number,
  length: number,
  stride: number,
  next: number,
  channels: number,
  radius: number,
): void {
  const line = new Float32Array(length);
  const sum = 1 / (2 * radius + 1);
  for (let pass = 0; pass < 3; pass++)
    for (let l = 0; l < count; l++)
      for (let c = 0; c < channels; c++) {
        const at = l * next + c;
        for (let i = 0; i < length; i++) line[i] = src[at + i * stride];
        let s = line[0] * (radius + 1);
        for (let i = 1; i <= radius; i++) s += line[Math.min(length - 1, i)];
        for (let i = 0; i < length; i++) {
          src[at + i * stride] = s * sum;
          s += line[Math.min(length - 1, i + radius + 1)] - line[Math.max(0, i - radius)];
        }
      }
}

/** Blurs an image of `channels` numbers a pixel in place; the radius is that of the eye: the bell's width. */
function blurImage(px: Float32Array, width: number, height: number, channels: number, radius: number): void {
  const r = Math.round(radius);
  if (r < 1) return;
  blurLines(px, height, width, channels, width * channels, channels, r);
  blurLines(px, width, height, width * channels, channels, channels, r);
}

/**
 * Moves the edges of a cover to where they are in the picture: what is blurred there by its motion or by the lens
 * has a soft edge that the drawn surfaces do not have. Near its edges the cover is what the brightness of the
 * picture says it is (a guided filter: in every small window a straight function of the brightness).
 */
function fitEdges(cover: Float32Array, film: Float32Array, width: number, height: number): void {
  const n = width * height;
  const r = Math.max(1, Math.round((EDGE_REACH * height) / 1080));
  // mean brightness, cover, brightness squared, brightness times cover
  const m = pooledFloat32('correct edges', n * 4);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const y = 0.2126 * film[p] + 0.7152 * film[p + 1] + 0.0722 * film[p + 2];
    const g = y / (y + MIDDLE_GREY);
    const c = cover[i];
    m[p] = g;
    m[p + 1] = c;
    m[p + 2] = g * g;
    m[p + 3] = g * c;
  }
  blurImage(m, width, height, 4, r);
  for (let p = 0; p < n * 4; p += 4) {
    const varied = m[p + 2] - m[p] * m[p];
    const slope = (m[p + 3] - m[p] * m[p + 1]) / (varied + 1e-4);
    m[p + 2] = slope;
    m[p + 3] = m[p + 1] - slope * m[p];
  }
  blurImage(m, width, height, 4, r);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const edge = m[p + 1];
    if (edge <= 0.002 || edge >= 0.998) continue;
    const y = 0.2126 * film[p] + 0.7152 * film[p + 1] + 0.0722 * film[p + 2];
    cover[i] = clamp(m[p + 2] * (y / (y + MIDDLE_GREY)) + m[p + 3], 0, 1);
  }
}

/**
 * Changes the film (premultiplied, four values a pixel) at `strength` × `cover`. `exposure` is what the look
 * will expose it by: what is dark and what is bright goes by the picture as it will be seen.
 */
function change(
  film: Float32Array,
  width: number,
  height: number,
  a: CorrectionAdjust,
  strength: Float32Array,
  cover: Float32Array | null,
  exposure: number,
): void {
  const n = width * height;
  const M = whiteBalanceMatrix(a.temperature ?? 0, a.tint ?? 0);
  const stops = a.exposure ?? 0;
  const contrast = (a.contrast ?? 1) - 1;
  const saturation = (a.saturation ?? 1) - 1;
  const wheels = a.shadows || a.midtones || a.highlights;
  const log = (v: Vec3 | undefined) => (v ?? NEUTRAL).map((x) => Math.log2(x));
  const [low, mid, high] = [log(a.shadows), log(a.midtones), log(a.highlights)];
  const even = !wheels;
  let soft: Float32Array | null = null;
  const blur = ((a.blur ?? 0) * height) / 1080;
  const sharpen = a.sharpen ?? 0;
  if (blur >= 0.5 || sharpen > 0) {
    // blurred with its own share, so that nothing from outside runs in
    soft = pooledFloat32('correct soft', n * 4);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const w = cover ? cover[i] : 1;
      soft[p] = film[p] * w;
      soft[p + 1] = film[p + 1] * w;
      soft[p + 2] = film[p + 2] * w;
      soft[p + 3] = w;
    }
    blurImage(soft, width, height, 4, blur >= 0.5 ? Math.max(1, blur / 1.7) : Math.max(1, height / 720));
  }
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const s = strength[i];
    const k = cover ? cover[i] : 1;
    if (!(s > 0 && k > 0)) continue;
    const [r0, g0, b0] = [film[p], film[p + 1], film[p + 2]];
    let [r, g, b] = [r0, g0, b0];
    if (soft && soft[p + 3] > 0) {
      const w = 1 / soft[p + 3];
      if (blur >= 0.5) {
        r += (soft[p] * w - r) * s;
        g += (soft[p + 1] * w - g) * s;
        b += (soft[p + 2] * w - b) * s;
      } else {
        const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const ys = (0.2126 * soft[p] + 0.7152 * soft[p + 1] + 0.0722 * soft[p + 2]) * w;
        const f = ys > 0 ? clamp(1 + 1.5 * sharpen * s * (y / ys - 1), 0.5, 2) : 1;
        r *= f;
        g *= f;
        b *= f;
      }
    }
    if (M) {
      const [x, y, z] = [r, g, b];
      r += (M[0] * x + M[1] * y + M[2] * z - x) * s;
      g += (M[3] * x + M[4] * y + M[5] * z - y) * s;
      b += (M[6] * x + M[7] * y + M[8] * z - z) * s;
    }
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (y > 0) {
      const level = Math.log2((y * exposure) / MIDDLE_GREY);
      // (the last stops of a contrast bend, so that black does not fall away and lamps stay)
      const bent = level < -4 ? -4 + (level + 4) / 3 : level > 3 ? 3 + (level - 3) / 3 : level;
      const e = (stops + contrast * bent) * s;
      if (even) {
        const f = Math.pow(2, e);
        r *= f;
        g *= f;
        b *= f;
      } else {
        const dark = smooth((-0.5 - level) / 2);
        const bright = smooth((level - 0.5) / 2);
        const between = 1 - dark - bright;
        r *= Math.pow(2, e + s * (dark * low[0] + between * mid[0] + bright * high[0]));
        g *= Math.pow(2, e + s * (dark * low[1] + between * mid[1] + bright * high[1]));
        b *= Math.pow(2, e + s * (dark * low[2] + between * mid[2] + bright * high[2]));
      }
      if (saturation) {
        const grey = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const q = 1 + saturation * s;
        r = Math.max(0, grey + (r - grey) * q);
        g = Math.max(0, grey + (g - grey) * q);
        b = Math.max(0, grey + (b - grey) * q);
      }
    }
    film[p] = r0 + (r - r0) * k;
    film[p + 1] = g0 + (g - g0) * k;
    film[p + 2] = b0 + (b - b0) * k;
  }
}

/** How the picture will be shown, for what goes by its brightness and colours. */
export interface CorrectionView {
  exposure: number;
  view: ViewTransform;
}

/**
 * The masks of a correction over a picture: `strength`, and `cover` (null: all of every pixel). Both are buffers
 * that the next call writes over. Null: it is nowhere in the picture.
 */
function masksOf(
  c: PlacedCorrection,
  film: Float32Array,
  light: CorrectedPicture,
  shown: () => Float32Array,
): { strength: Float32Array; cover: Float32Array | null } | null {
  const { width, height } = light;
  const n = width * height;
  const not = (t: CorrectionTie) => c.not.includes(t);
  if (!(c.amount > 0) || (c.shape === null && !not('shape'))) return null;
  let cover: Float32Array | null = null;
  const covers = (role: string, tie: CorrectionTie, fill: (out: Float32Array) => void) => {
    const m = pooledFloat32(role, n);
    fill(m);
    if (not(tie)) for (let i = 0; i < n; i++) m[i] = 1 - m[i];
    if (cover) for (let i = 0; i < n; i++) cover[i] *= m[i];
    else cover = m;
  };
  if (c.who) covers('correct who', 'who', (m) => coverOf(c.who!, light, m));
  if (c.depth) covers('correct depth', 'depth', (m) => depthMask(c.depth!, light, m));
  if (cover) fitEdges(cover, film, width, height);
  const strength = pooledFloat32('correct strength', n).fill(c.amount);
  if (c.shape) byShape(c.shape, width, height, not('shape'), strength);
  if (c.colour) byColour(c.colour, shown(), not('colour'), strength);
  return { strength, cover };
}

/** The film's colours as display values before the grade. */
function displayOf(film: Float32Array, { exposure, view }: CorrectionView): Float32Array {
  const shown = pooledFloat32('correct shown', film.length);
  for (let p = 0; p < film.length; p++) shown[p] = (p & 3) === 3 ? film[p] : film[p] * exposure;
  filmToDisplayValues(shown, film.length / 4, view);
  return shown;
}

/**
 * Lays corrections over a film (`filmOfLight(light)`), in place, one after the other. Ranges of colour go by the
 * picture as it came.
 */
export function correctLight(
  film: Float32Array,
  light: CorrectedPicture,
  corrections: readonly PlacedCorrection[],
  seen: CorrectionView,
): void {
  const active = corrections.filter((c) => c.amount > 0 && Object.keys(c.adjust).length);
  if (!active.length) return;
  const shown = active.some((c) => c.colour) ? displayOf(film, seen) : null;
  for (const c of active) {
    const m = masksOf(c, film, light, () => shown!);
    if (m) change(film, light.width, light.height, c.adjust, m.strength, m.cover, seen.exposure);
  }
}

/** Where a correction is in a picture: 0…1 a pixel, to show it. */
export function correctionMask(
  c: PlacedCorrection,
  film: Float32Array,
  light: CorrectedPicture,
  seen: CorrectionView,
): Float32Array {
  const out = new Float32Array(light.width * light.height);
  const m = masksOf({ ...c, amount: 1 }, film, light, () => displayOf(film, seen));
  if (m) for (let i = 0; i < out.length; i++) out[i] = m.strength[i] * (m.cover ? m.cover[i] : 1);
  return out;
}

/** Bytes of the buffers corrections work in. */
export function correctionBytes(
  list: readonly LookCorrection[] | undefined,
  width: number,
  height: number,
): number {
  if (!list?.length) return 0;
  const covers = needsPasses(list);
  const soft = list.some((c) => c.adjust.blur || c.adjust.sharpen);
  const colour = list.some((c) => c.where.colour);
  return width * height * (4 + (covers ? 24 : 0) + (soft ? 16 : 0) + (colour ? 16 : 0));
}
