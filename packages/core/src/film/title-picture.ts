import type { TitleStyle } from '../doc/types';
import type { Layer } from './compose';
import { BUILT_IN_FACES, type Typeface } from './fonts/face';
import { blurMask, emptyMask, fillBox, fillOutline, strokeOutline, type Mask } from './raster';
import { MAX_TITLE_TEXT, layoutTitle, type TitleLayout, type TitlePicture } from './title-layout';

/*
 * A title as a picture: the letters where layoutTitle puts them, moved by the title's animation, with
 * its box, shadow and outline under them. A title is a function of its strip and of the frame, so any
 * frame can be drawn alone.
 */

/** A title and where its strip is in time (film frames; `at` may be fractional). */
export interface TitleShow {
  text: string;
  style: TitleStyle;
  face: Typeface;
  picture: TitlePicture;
  /** Frames into the strip, frames it lasts, and frames a second. */
  at: number;
  length: number;
  fade_in: number;
  fps: number;
}

/** How the letters stand at a frame: what differs from the finished title. */
export interface TitlePose {
  /** Every frame alike from here on: what a cache may go by. */
  still: boolean;
  /** Letter spacing less than the title's own (ems). */
  tighter: number;
  /** Heights of the picture the whole text is lower (ROLL: whole pixels when drawn). */
  lower: number;
  /** For each line: how far it has come, 0…1. */
  line(i: number): number;
  /** For each letter of the text in reading order: how much of it is there, 0…1. */
  letter(i: number): number;
}

const clamp = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const arrive = (t: number): number => 1 - (1 - clamp(t)) ** 3;

/** Letters a second a typed title takes, the most of its time it may, and frames for one letter to come. */
const TYPE_SPEED = 16;
const TYPE_SHARE = 0.55;
const TYPE_FRAMES = 2;
/** Ems the letters of a TRACK title part by over its time. */
const TRACK_WAY = 0.07;
/** Strength of the left column of two: what someone did stands back behind the name. */
const ASIDE = 0.66;
/** Of the frames a RISE takes, the share by which the last line comes later than the first. */
const RISE_LATE = 0.4;

/** Whether a strip of this animation fades in as a whole; RISE brings its lines in one by one. */
export const fadesInWhole = (style: TitleStyle): boolean => style.animation !== 'RISE';

/** Frames until a title typed letter by letter is whole. */
function typedFrames(letters: number, length: number, fps: number): number {
  return Math.min((letters / TYPE_SPEED) * fps, length * TYPE_SHARE);
}

export function titlePose(s: TitleShow, l: TitleLayout): TitlePose {
  const pose: TitlePose = { still: true, tighter: 0, lower: 0, line: () => 1, letter: () => 1 };
  switch (s.style.animation) {
    case 'TRACK': {
      const t = clamp(s.at / Math.max(1, s.length - 1));
      // never closer than the letters stand by themselves, or they would touch
      const way = Math.max(0, Math.min(TRACK_WAY, s.style.tracking + 0.012));
      return { ...pose, still: way === 0, tighter: way * (1 - t * (1.4 - 0.4 * t)) };
    }
    case 'RISE': {
      const frames = s.fade_in + 1;
      if (s.at + 1 >= frames) return pose;
      const lines = Math.max(1, l.lines - 1);
      return {
        ...pose,
        still: false,
        line: (i) => arrive(((s.at + 1) / frames - (RISE_LATE * i) / lines) / (1 - RISE_LATE)),
      };
    }
    case 'TYPE': {
      const n = l.runs.reduce((k, r) => k + Array.from(r.text).length, 0);
      const frames = typedFrames(n, s.length, s.fps);
      if (s.at >= frames + TYPE_FRAMES) return pose;
      return {
        ...pose,
        still: false,
        letter: (i) => clamp((s.at + 1 - (i / Math.max(1, n)) * frames) / TYPE_FRAMES),
      };
    }
    default:
      return pose;
  }
}

/**
 * Pixels a roll has gone up at a frame. Its way is from below the picture until its last line is out
 * at the top. It goes by whole pixels, the same number each frame when that ends it in time to within
 * a fiftieth: anything else would shiver.
 */
export function rollPixels(way: number, length: number, at: number): number {
  const step = Math.ceil(way / Math.max(1, length) - 1e-6);
  const even = step * length - way <= way / 50;
  return Math.round((even ? step : way / Math.max(1, length)) * at);
}

/** A letter of a title at a pose: its place and size in pixels. */
interface Letters {
  char: string;
  face: Typeface;
  x: number;
  y: number;
  size: number;
  alpha: number;
}

function placeLetters(s: TitleShow, l: TitleLayout, pose: TitlePose, height: number, up: number): Letters[] {
  const out: Letters[] = [];
  let n = 0;
  for (const r of l.runs) {
    const face = (r.face && BUILT_IN_FACES[r.face]) || s.face;
    const chars = Array.from(r.text);
    const come = pose.line(r.line);
    const y = r.y * height + (1 - come) * 0.5 * r.size * height + up;
    const reach = r.size * height * 1.6;
    // a roll is much higher than the picture: lines out of sight cost nothing
    if (y < -reach || y > height + reach) {
      n += chars.length;
      continue;
    }
    const tracking = r.tracking - pose.tighter;
    const shorter = (chars.length - 1) * pose.tighter * r.size;
    let x = r.x + Math.max(0, shorter) * r.anchor;
    let before = '';
    for (const ch of chars) {
      if (before && face.kern) x += (face.kern(before, ch) / face.units_per_em) * r.size;
      const alpha = come * pose.letter(n++) * (r.aside ? ASIDE : 1);
      if (alpha > 0 && ch.trim())
        out.push({ char: ch, face, x: x * height, y, size: r.size * height, alpha });
      x += (face.advance(ch) / face.units_per_em + tracking) * r.size;
      before = ch;
    }
  }
  return out;
}

const byteOf = (v: number): number => Math.min(255, Math.max(0, Math.round(v * 255)));

/** Lays a colour through a mask over a layer. */
function ink(layer: Layer, mask: Mask, color: readonly number[], strength = 1): void {
  const a = byteOf((color[3] ?? 1) * strength);
  if (!a) return;
  const [r, g, b] = [byteOf(color[0]), byteOf(color[1]), byteOf(color[2])];
  const d = layer.data;
  for (let i = 0, p = 0; i < mask.data.length; i++, p += 4) {
    const m = mask.data[i];
    if (!m) continue;
    const c = ((m * a + 127) / 255) | 0;
    const rest = 255 - c;
    d[p] = ((r * c + d[p] * rest + 127) / 255) | 0;
    d[p + 1] = ((g * c + d[p + 1] * rest + 127) / 255) | 0;
    d[p + 2] = ((b * c + d[p + 2] * rest + 127) / 255) | 0;
    d[p + 3] = ((255 * c + d[p + 3] * rest + 127) / 255) | 0;
  }
}

/** The shadow of a title: a dark edge close under the letters, and a wide soft one around them. */
const NEAR = { sigma: 0.55, down: 0.55, strength: 0.6 };
const WIDE = { sigma: 3.2, down: 0.9, strength: 0.5 };

/** Lays a title out as it is drawn: the same for its picture, its checks and its times. */
export const titleLayoutOf = (s: Pick<TitleShow, 'text' | 'style' | 'picture' | 'face'>): TitleLayout =>
  layoutTitle(s.text.slice(0, MAX_TITLE_TEXT), s.style, s.picture, s.face);

/**
 * Draws a title in a frame `width` × `height`: a layer, or null when nothing of it shows. The strip's
 * opacity and its fades as a whole are not in it.
 */
export function drawTitle(
  s: TitleShow,
  width: number,
  height: number,
  layout: TitleLayout = titleLayoutOf(s),
): Layer | null {
  if (!layout.box) return null;
  const { style } = s;
  const pose = titlePose(s, layout);
  let up = 0;
  if (style.animation === 'ROLL') {
    const tall = (layout.box.y1 - layout.box.y0) * height;
    up = Math.round(height - layout.box.y0 * height) - rollPixels(height + tall, s.length, s.at);
  }
  const letters = placeLetters(s, layout, pose, height, up);
  const largest = letters.reduce((m, c) => Math.max(m, c.size), 0);
  const boxed = style.background[3] > 0 && style.animation !== 'ROLL';
  if (!letters.length && !boxed) return null;

  // room for the letters with everything around them
  const em = style.size * height;
  const outline = Math.max(0, style.outline) * largest;
  const soft = Math.max(0, style.shadow) * largest;
  const around = Math.ceil(outline + (soft ? soft * (WIDE.sigma * 2.6 + WIDE.down) : 0) + 2);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const c of letters) {
    // letters may lean out of their width, as italics do
    x0 = Math.min(x0, c.x - c.size * 0.4);
    x1 = Math.max(x1, c.x + c.size * 1.6);
    y0 = Math.min(y0, c.y - c.size * 1.25);
    y1 = Math.max(y1, c.y + c.size * 0.55);
  }
  const b = layout.box;
  const box = {
    x0: b.x0 * height - em * 0.42,
    x1: b.x1 * height + em * 0.42,
    y0: b.y0 * height - em * 0.16,
    y1: b.y1 * height + em * 0.08,
  };
  x0 -= around;
  y0 -= around;
  x1 += around;
  y1 += around;
  if (boxed) {
    x0 = Math.min(x0, box.x0 - 1);
    y0 = Math.min(y0, box.y0 - 1);
    x1 = Math.max(x1, box.x1 + 1);
    y1 = Math.max(y1, box.y1 + 1);
  }
  const X = Math.max(0, Math.floor(x0));
  const Y = Math.max(0, Math.floor(y0));
  const W = Math.min(width, Math.ceil(x1)) - X;
  const H = Math.min(height, Math.ceil(y1)) - Y;
  if (!(W > 0 && H > 0)) return null;
  const layer: Layer = { x: X, y: Y, w: W, h: H, data: new Uint8ClampedArray(W * H * 4) };

  if (boxed) {
    const m = emptyMask(X, Y, W, H);
    fillBox(m, box.x0, box.y0, box.x1, box.y1, em * 0.14);
    ink(layer, m, style.background);
  }
  const fill = emptyMask(X, Y, W, H);
  for (const c of letters)
    fillOutline(fill, c.face.outline(c.char), c.x, c.y, c.size / c.face.units_per_em, c.alpha);
  let edge: Mask | null = null;
  if (outline > 0.2) {
    edge = emptyMask(X, Y, W, H);
    for (const c of letters)
      strokeOutline(
        edge,
        c.face.outline(c.char),
        c.x,
        c.y,
        c.size / c.face.units_per_em,
        style.outline * c.size,
        c.alpha,
      );
    // under the letters too, or a light seam would show between the two
    for (let i = 0; i < edge.data.length; i++) if (fill.data[i] > edge.data[i]) edge.data[i] = fill.data[i];
  }
  if (soft > 0.2) {
    const from = edge ?? fill;
    for (const part of [WIDE, NEAR]) {
      const m = emptyMask(X, Y, W, H);
      const down = Math.round(part.down * soft);
      if (down < H) m.data.set(from.data.subarray(0, (H - down) * W), down * W);
      blurMask(m, part.sigma * soft);
      ink(layer, m, [0, 0, 0, 1], part.strength * (style.color[3] ?? 1));
    }
  }
  if (edge) ink(layer, edge, style.outline_color);
  ink(layer, fill, style.color);
  return layer;
}
