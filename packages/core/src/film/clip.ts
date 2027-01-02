import type { ClipKey, ClipWindow, StripClip, StripData } from '../doc/types';
import type { Layer, PixelRect } from './compose';
import { smooth } from './compose';
import { imageLayer, type ImageLevels, type ImagePlace } from './image-layer';

/*
 * A CLIP strip at a frame: a moving picture, or another shot of the film, laid over the picture like an image, and
 * the window it shows in: a rectangle, an ellipse, or the side of a line (split screens). What its keys say goes
 * softly from one to the next. Everything follows from the frame alone.
 */

/** Where a clip stands at a frame. */
export interface ClipPlace {
  scale: number;
  shift: [number, number];
  turn: number;
  opacity: number;
  window: ClipWindow | null;
}

type Numbers = Exclude<keyof ClipKey, 'frame' | 'shift'>;

/** What the keys give for one value at a frame; `plain` where none of them says it. */
function keyed<T>(
  keys: readonly ClipKey[],
  of: (k: ClipKey) => T | undefined,
  at: number,
  plain: T,
  mix: (a: T, b: T, t: number) => T,
): T {
  let before: [number, T] | null = null;
  for (const k of keys) {
    const v = of(k);
    if (v === undefined) continue;
    if (k.frame >= at) {
      if (!before) return v;
      const w = (at - before[0]) / (k.frame - before[0]);
      // (on a grid, for the same place on every machine)
      return mix(before[1], v, Math.round(smooth(w) * 1e6) / 1e6);
    }
    before = [k.frame, v];
  }
  return before ? before[1] : plain;
}

const line = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Where the clip of a strip stands `at` frames after the strip's start. */
export function clipAt(s: Pick<StripData, 'scale' | 'shift' | 'clip'>, at: number): ClipPlace {
  const c = s.clip;
  const keys = [...(c?.keys ?? [])].sort((a, b) => a.frame - b.frame);
  const n = (k: Numbers, plain: number): number => keyed(keys, (x) => x[k], at, plain, line);
  const w = c?.window;
  return {
    scale: n('scale', s.scale),
    shift: keyed(
      keys,
      (x) => x.shift,
      at,
      s.shift,
      (a, b, t) => [line(a[0], b[0], t), line(a[1], b[1], t)],
    ),
    turn: n('turn', c?.turn ?? 0),
    opacity: n('opacity', 1),
    window: w
      ? {
          ...w,
          x: n('x', w.x),
          y: n('y', w.y),
          width: n('width', w.width),
          height: n('height', w.height),
          angle: n('angle', w.angle),
        }
      : null,
  };
}

/** Whether a clip stands elsewhere at another frame, whatever it shows. */
export const clipMoves = (c: StripClip | undefined): boolean => (c?.keys?.length ?? 0) > 1;

/** Cosine and sine of an angle in degrees, the same on every machine. */
function direction(degrees: number): [number, number] {
  const a = (degrees * Math.PI) / 180;
  const even = (v: number) => Math.round(v * 1e7) / 1e7;
  return [even(Math.cos(a)), even(Math.sin(a))];
}

/** How far a pixel is inside a window (negative: outside), in pixels. */
function depthIn(w: ClipWindow, r: PixelRect): (x: number, y: number) => number {
  const [W, H] = [r.x1 - r.x0, r.y1 - r.y0];
  const [cx, cy] = [r.x0 + w.x * W, r.y0 + w.y * H];
  const [c, s] = direction(w.angle);
  // (angles count counter-clockwise, rows go down)
  const along = (x: number, y: number) => (x - cx) * c - (y - cy) * s;
  if (w.shape === 'LINE') return along;
  const across = (x: number, y: number) => (x - cx) * s + (y - cy) * c;
  const [a, b] = [Math.max(0.5, (w.width * W) / 2), Math.max(0.5, (w.height * H) / 2)];
  if (w.shape === 'RECTANGLE')
    return (x, y) => {
      const [dx, dy] = [Math.abs(along(x, y)) - a, Math.abs(across(x, y)) - b];
      return dx > 0 && dy > 0 ? -Math.sqrt(dx * dx + dy * dy) : -Math.max(dx, dy);
    };
  return (x, y) => {
    const [u, v] = [along(x, y) / a, across(x, y) / b];
    const k = Math.sqrt(u * u + v * v);
    if (k < 1e-6) return Math.min(a, b);
    // distance along the slope of the ellipse: even enough for an edge and a line
    return ((1 - k) * k) / Math.sqrt((u / a) * (u / a) + (v / b) * (v / b));
  };
}

const share = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : v);

/** Cuts a layer to a window, in place. */
function cut(l: Layer, depth: (x: number, y: number) => number, soft: number): void {
  const { data } = l;
  for (let y = 0, p = 0; y < l.h; y++)
    for (let x = 0; x < l.w; x++, p += 4) {
      if (!data[p + 3]) continue;
      const d = depth(l.x + x + 0.5, l.y + y + 0.5);
      const w = Math.round((soft > 1 ? smooth(d / soft + 0.5) : share(d + 0.5)) * 256);
      if (w >= 256) continue;
      for (let k = 0; k < 4; k++) data[p + k] = (data[p + k] * w + 128) >> 8;
    }
}

/** The line along the edge of a window. */
function edge(w: ClipWindow, depth: (x: number, y: number) => number, r: PixelRect, height: number): Layer {
  const half = Math.max(0.5, (w.line * height) / 2);
  const [W, H] = [r.x1 - r.x0, r.y1 - r.y0];
  const data = new Uint8ClampedArray(W * H * 4);
  const c = w.line_color;
  for (let y = 0, p = 0; y < H; y++)
    for (let x = 0; x < W; x++, p += 4) {
      const a = share(half - Math.abs(depth(r.x0 + x + 0.5, r.y0 + y + 0.5)) + 0.5) * c[3];
      if (!a) continue;
      for (let k = 0; k < 3; k++) data[p + k] = Math.round(c[k] * a * 255);
      data[p + 3] = Math.round(a * 255);
    }
  return { x: r.x0, y: r.y0, w: W, h: H, data };
}

/** An image turned about its middle, which lies where `at` puts it in `box`; cut to `rect`. */
function turnedLayer(
  im: ImageLevels,
  at: ImagePlace,
  turn: number,
  rect: PixelRect,
  height: number,
  box: PixelRect,
): Layer | null {
  // drawn upright in a place of its own first, so that it is as finely resampled as one that is not turned
  const [W, H] = [box.x1 - box.x0, box.y1 - box.y0];
  const k =
    at.fit === 'STRETCH'
      ? null
      : at.fit === 'COVER'
        ? Math.max(W / im.width, H / im.height)
        : Math.min(W / im.width, H / im.height);
  const w = Math.max(1, Math.round((k === null ? W : im.width * k) * at.scale));
  const h = Math.max(1, Math.round((k === null ? H : im.height * k) * at.scale));
  const most = 4 * Math.max(rect.x1 - rect.x0, rect.y1 - rect.y0);
  const down = Math.min(1, most / Math.max(w, h));
  const own = { x0: 0, y0: 0, x1: Math.max(1, Math.round(w * down)), y1: Math.max(1, Math.round(h * down)) };
  const up = imageLayer(im, { fit: 'STRETCH', scale: 1, shift: [0, 0] }, own, own.y1);
  if (!up) return null;
  const [c, s] = direction(turn);
  const cx = (box.x0 + box.x1) / 2 + at.shift[0] * height;
  const cy = (box.y0 + box.y1) / 2 - at.shift[1] * height;
  const rx = (Math.abs(w * c) + Math.abs(h * s)) / 2 + 1;
  const ry = (Math.abs(w * s) + Math.abs(h * c)) / 2 + 1;
  const x0 = Math.max(rect.x0, Math.floor(cx - rx));
  const y0 = Math.max(rect.y0, Math.floor(cy - ry));
  const x1 = Math.min(rect.x1, Math.ceil(cx + rx));
  const y1 = Math.min(rect.y1, Math.ceil(cy + ry));
  if (!(x1 > x0 && y1 > y0)) return null;
  const data = new Uint8ClampedArray((x1 - x0) * (y1 - y0) * 4);
  const src = up.data;
  const at4 = (x: number, y: number, j: number): number =>
    x < 0 || y < 0 || x >= up.w || y >= up.h ? 0 : src[(y * up.w + x) * 4 + j];
  for (let y = y0, p = 0; y < y1; y++)
    for (let x = x0; x < x1; x++, p += 4) {
      const [dx, dy] = [x + 0.5 - cx, y + 0.5 - cy];
      const u = (dx * c - dy * s + w / 2) * (up.w / w) - 0.5;
      const v = (dx * s + dy * c + h / 2) * (up.h / h) - 0.5;
      if (u <= -1 || v <= -1 || u >= up.w || v >= up.h) continue;
      const [iu, iv] = [Math.floor(u), Math.floor(v)];
      const [fu, fv] = [Math.round((u - iu) * 256), Math.round((v - iv) * 256)];
      for (let j = 0; j < 4; j++)
        data[p + j] =
          ((at4(iu, iv, j) * (256 - fu) + at4(iu + 1, iv, j) * fu) * (256 - fv) +
            (at4(iu, iv + 1, j) * (256 - fu) + at4(iu + 1, iv + 1, j) * fu) * fv +
            32768) >>
          16;
    }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, data };
}

/**
 * The layers of a clip whose picture is `im`: the picture in its window, and the line along its edge. In a rectangle
 * or an ellipse the picture is fitted into the window and goes with it, else into the whole frame.
 */
export function clipLayers(
  im: ImageLevels,
  place: ClipPlace,
  fit: StripData['fit'],
  rect: PixelRect,
  height: number,
): Layer[] {
  const { window: w, turn } = place;
  const own = w && w.shape !== 'LINE';
  const [W, H] = [rect.x1 - rect.x0, rect.y1 - rect.y0];
  const box: PixelRect = own
    ? {
        x0: rect.x0 + (w.x - w.width / 2) * W,
        y0: rect.y0 + (w.y - w.height / 2) * H,
        x1: rect.x0 + (w.x + w.width / 2) * W,
        y1: rect.y0 + (w.y + w.height / 2) * H,
      }
    : rect;
  const at: ImagePlace = { fit, scale: place.scale, shift: place.shift };
  const picture = turn ? turnedLayer(im, at, turn, rect, height, box) : imageLayer(im, at, rect, height, box);
  const out: Layer[] = [];
  const depth = w && depthIn(w, rect);
  if (picture) {
    if (w && depth) cut(picture, depth, w.soft * height);
    out.push(picture);
  }
  if (w && depth && w.line > 0) out.push(edge(w, depth, rect, height));
  return out;
}
