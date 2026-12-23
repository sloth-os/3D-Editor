import type { SceneDoc } from '../doc/scene-doc';
import type { ExportRenderDocument } from '../export/document';
import type { RenderedImage } from '../render';
import { MAX_SHEET_PIXELS } from '../render/animation';
import { blendLayer, flatPicture, type FilmImage } from './compose';
import { SANS_FACE } from './fonts/face';
import { filmFramePlan, renderFilmFrame, type FilmFrameOptions } from './frame';
import { filmTimecode, filmTimeline } from './timeline';
import { drawTitle } from './title-picture';
import { frameShape } from './titles';

/*
 * The whole film at a glance, as its director looks at it: a sheet of labelled frames, and the colour
 * script, which shows how the colours of the shots follow each other in time. Both come in two steps,
 * what frames are needed and what is made of them, so that others can draw the frames in parallel.
 */

/** A picture of the sheet: which frame of the film it is and what stands under it. */
export interface SheetFrame {
  frame: number;
  shot: string;
  name: string;
  timecode: string;
}

/** Most pictures on one sheet. */
export const MAX_SHEET_FRAMES = 400;

/**
 * The frames that show a film: `per_shot` from every shot, evenly inside it (one: its middle), or the
 * frames given.
 */
export function filmSheetFrames(
  doc: SceneDoc,
  o: { per_shot?: number; shots?: readonly string[]; frames?: readonly number[] } = {},
): SheetFrame[] {
  const film = filmTimeline(doc);
  const at = (frame: number, s: (typeof film.shots)[number] | undefined): SheetFrame => ({
    frame,
    shot: s?.shot.id ?? '',
    name: s?.shot.name ?? '',
    timecode: filmTimecode(frame, film.fps),
  });
  if (o.frames)
    return o.frames.slice(0, MAX_SHEET_FRAMES).map((f) =>
      at(
        f,
        film.shots.find((s) => f >= s.start && f < s.start + s.length),
      ),
    );
  const each = Math.max(1, Math.min(24, Math.floor(o.per_shot ?? 1)));
  const out: SheetFrame[] = [];
  for (const s of film.shots) {
    if (o.shots && !o.shots.includes(s.shot.id) && !o.shots.includes(s.shot.name)) continue;
    const n = Math.min(each, s.length);
    for (let i = 0; i < n; i++) out.push(at(s.start + Math.floor(((i + 0.5) / n) * s.length), s));
  }
  return out.slice(0, MAX_SHEET_FRAMES);
}

export interface SheetLayoutOptions {
  /** Pictures in a row (default: as many as make the sheet about 3 : 2). */
  columns?: number;
  /** The shot's name and the timecode under every picture (default true). */
  labels?: boolean;
  /** Without colour: whether the pictures read by light and dark alone. */
  grey?: boolean;
}

const PAPER = [0.11, 0.11, 0.12];

/** Lays pictures of one size out as a sheet with their labels. */
export function layFilmSheet(
  pictures: readonly FilmImage[],
  frames: readonly Pick<SheetFrame, 'name' | 'timecode'>[],
  o: SheetLayoutOptions = {},
): RenderedImage {
  const n = pictures.length;
  if (!n) throw new Error('A contact sheet needs at least one picture');
  const { width: w, height: h } = pictures[0];
  if (pictures.some((p) => p.width !== w || p.height !== h))
    throw new Error('The pictures of a contact sheet must be of one size');
  const line = o.labels === false ? 0 : Math.max(14, Math.round(w * 0.075));
  const gap = Math.max(4, Math.round(w * 0.025));
  const auto = Math.round(Math.sqrt((1.5 * n * (h + line + gap)) / (w + gap)));
  const columns = Math.max(1, Math.min(n, Math.floor(o.columns ?? auto) || 1));
  const rows = Math.ceil(n / columns);
  const W = columns * (w + gap) + gap;
  const H = rows * (h + line + gap) + gap;
  if (W * H > MAX_SHEET_PIXELS)
    throw new Error(`A contact sheet of ${W} × ${H} pixels is too large: take fewer or smaller pictures`);
  const sheet = flatPicture(W, H, PAPER);
  pictures.forEach((p, i) => {
    const x = gap + (i % columns) * (w + gap);
    const y = gap + Math.floor(i / columns) * (h + line + gap);
    for (let r = 0; r < h; r++)
      sheet.data.set(p.data.subarray(r * w * 4, (r + 1) * w * 4), ((y + r) * W + x) * 4);
    if (!line || !frames[i]) return;
    const label = (text: string, align: 'LEFT' | 'RIGHT', v: number): void => {
      const layer = drawTitle(
        {
          text,
          style: {
            font: null,
            size: 0.66,
            color: [v, v, v, 1],
            align,
            x: align === 'LEFT' ? 0.012 : 0.988,
            y: 0.55,
            tracking: 0.01,
            leading: 1,
            outline: 0,
            outline_color: [0, 0, 0, 1],
            shadow: 0,
            background: [0, 0, 0, 0],
            animation: 'NONE',
          },
          face: SANS_FACE,
          // safe edges are for screens, not for a line under a picture
          picture: { aspect: w / line, x0: -0.06, x1: 1.06 },
          at: 0,
          length: 1,
          fade_in: 0,
          fps: 24,
        },
        w,
        line,
      );
      if (layer) blendLayer(sheet, { ...layer, x: layer.x + x, y: layer.y + y + h }, 256);
    };
    label(frames[i].name.slice(0, 40), 'LEFT', 0.92);
    // timecodes are for the wide ones; the name is what a sheet is read by
    if (w >= 150) label(frames[i].timecode, 'RIGHT', 0.55);
  });
  if (o.grey) toGrey(sheet);
  return sheet;
}

function toGrey(p: FilmImage): void {
  const d = p.data;
  for (let i = 0; i < d.length; i += 4) {
    const v = (d[i] * 54 + d[i + 1] * 183 + d[i + 2] * 19 + 128) >> 8;
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
  }
}

/** The size of a small picture of the film `width` wide. */
function smallSize(doc: SceneDoc, width: number): { width: number; height: number } {
  const r = doc.getRender();
  return { width, height: Math.max(8, Math.round((width * r.resolution_y) / r.resolution_x)) };
}

export type ContactSheetFilmOptions = SheetLayoutOptions &
  Pick<FilmFrameOptions, 'quality' | 'boards' | 'strips' | 'subtitles' | 'plain'> & {
    per_shot?: number;
    /** Ids or names of the shots shown (default all), or single film frames. */
    shots?: readonly string[];
    frames?: readonly number[];
    /** Width of one picture in pixels (default 320). */
    width?: number;
  };

/** One picture of the whole film: frames of every shot with their names and timecodes. */
export function filmContactSheet(
  entry: ExportRenderDocument,
  o: ContactSheetFilmOptions = {},
): RenderedImage {
  const { doc } = entry;
  const frames = filmSheetFrames(doc, o);
  if (!frames.length) throw new Error('The film has no shots to show');
  const size = smallSize(doc, Math.max(48, Math.min(1920, Math.round(o.width ?? 320))));
  const { quality = 'draft', boards, strips, subtitles, plain } = o;
  return layFilmSheet(
    frames.map((f) =>
      renderFilmFrame(entry, f.frame, { ...size, quality, boards, strips, subtitles, plain }),
    ),
    frames,
    o,
  );
}

// ---------------------------------------------------------------------------- the colour script

export interface Swatch {
  /** '#rrggbb' and its share of the picture. */
  color: string;
  share: number;
  /** Where it lies on average: 0 at the top … 1 at the bottom. */
  height: number;
}

/** The few colours a picture is made of, from the top of the picture to its bottom. */
export function pictureSwatches(p: FilmImage, most = 5): Swatch[] {
  interface Box {
    pixels: number[];
    mean: [number, number, number];
    spread: number;
    axis: number;
  }
  const d = p.data;
  const boxOf = (pixels: number[]): Box => {
    const sum = [0, 0, 0];
    const sq = [0, 0, 0];
    for (const i of pixels)
      for (let k = 0; k < 3; k++) {
        const v = d[i * 4 + k];
        sum[k] += v;
        sq[k] += v * v;
      }
    const n = Math.max(1, pixels.length);
    // the eye tells greens apart best and blues least
    const spread = [0.6, 1, 0.4].map((e, k) => (sq[k] - (sum[k] * sum[k]) / n) * e);
    const axis = spread[0] >= spread[1] && spread[0] >= spread[2] ? 0 : spread[1] >= spread[2] ? 1 : 2;
    return {
      pixels,
      mean: [sum[0] / n, sum[1] / n, sum[2] / n],
      spread: spread[axis],
      axis,
    };
  };
  // every n-th pixel each way is enough
  const every = Math.max(1, Math.floor(p.width / 96));
  const all: number[] = [];
  for (let y = every >> 1; y < p.height; y += every)
    for (let x = every >> 1; x < p.width; x += every) all.push(y * p.width + x);
  const count = all.length;
  let boxes = [boxOf(all)];
  while (boxes.length < most) {
    const worst = boxes.reduce((a, b) => (b.spread > a.spread ? b : a));
    // what is left is noise: no colour of its own
    if (worst.spread < count * 4) break;
    const cut = worst.mean[worst.axis];
    const parts = [
      worst.pixels.filter((i) => d[i * 4 + worst.axis] <= cut),
      worst.pixels.filter((i) => d[i * 4 + worst.axis] > cut),
    ].filter((x) => x.length);
    if (parts.length < 2) break;
    boxes = [...boxes.filter((b) => b !== worst), ...parts.map(boxOf)];
  }
  // each pixel to the colour nearest to it, a few times: cuts leave halves of one colour apart
  let means = boxes.map((b) => b.mean);
  let sums: number[][] = [];
  for (let round = 0; round < 4; round++) {
    sums = means.map(() => [0, 0, 0, 0, 0]);
    for (const i of all) {
      const [r, g, b] = [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]];
      let best = 0;
      let least = Infinity;
      means.forEach((m, k) => {
        const e = 0.6 * (r - m[0]) ** 2 + (g - m[1]) ** 2 + 0.4 * (b - m[2]) ** 2;
        if (e < least) [least, best] = [e, k];
      });
      const s = sums[best];
      s[0] += r;
      s[1] += g;
      s[2] += b;
      s[3] += 1;
      s[4] += Math.floor(i / p.width) + 0.5;
    }
    // two that nobody tells apart are one
    sums = sums.filter((s) => s[3] > 0);
    for (let i = 0; i < sums.length; i++)
      for (let k = sums.length - 1; k > i; k--)
        if ([0, 1, 2].every((c) => Math.abs(sums[i][c] / sums[i][3] - sums[k][c] / sums[k][3]) < 10)) {
          sums[k].forEach((v, c) => (sums[i][c] += v));
          sums.splice(k, 1);
        }
    means = sums.map((s) => [s[0] / s[3], s[1] / s[3], s[2] / s[3]]);
  }
  const hex = (v: number): string => Math.round(v).toString(16).padStart(2, '0');
  return sums
    .map((s, i) => ({
      color: `#${means[i].map(hex).join('')}`,
      share: Math.round((s[3] / count) * 1000) / 1000,
      height: Math.round((s[4] / s[3] / p.height) * 1000) / 1000,
    }))
    .sort((a, b) => a.height - b.height || (a.color < b.color ? -1 : 1));
}

export interface ColorScript {
  image: RenderedImage;
  shots: { shot: string; name: string; start: number; length: number; colors: Swatch[] }[];
}

/**
 * The film's colours in film time: over a bar of the small pictures, a bar of each shot's few colours,
 * stacked as they lie in the picture, both as wide as the shot is long.
 */
export function colorScript(
  entry: ExportRenderDocument,
  o: {
    width?: number;
    height?: number;
    quality?: FilmFrameOptions['quality'];
    boards?: FilmFrameOptions['boards'];
  } = {},
): ColorScript {
  const { doc } = entry;
  const film = filmTimeline(doc);
  if (!film.shots.length) throw new Error('The film has no shots to show');
  const W = Math.max(64, Math.min(8192, Math.round(o.width ?? 1600)));
  const H = Math.max(32, Math.min(2048, Math.round(o.height ?? 240)));
  const image = flatPicture(W, H, [0, 0, 0]);
  const r = doc.getRender();
  const upper = Math.round(H * 0.42);
  // as large as it is shown: the swatches read a few thousand of its pixels
  const small = smallSize(
    doc,
    Math.max(64, Math.min(640, Math.round((upper * r.resolution_x) / r.resolution_y))),
  );
  const shape = frameShape(small.width, small.height, r.resolution_x / r.resolution_y, doc.getFilm().aspect);
  const colored = H - upper - Math.max(1, Math.round(H / 80));
  const shots: ColorScript['shots'] = [];
  for (const s of film.shots) {
    const frame = s.start + Math.floor(s.length / 2);
    const whole = renderFilmFrame(entry, frame, {
      ...small,
      quality: o.quality ?? 'draft',
      boards: o.boards,
      strips: false,
      subtitles: false,
      plain: true,
    });
    const p = inside(whole, shape);
    // a card for a shot that is not made yet has no colours to tell of
    const made = filmFramePlan(doc, frame, { boards: o.boards }).shots.some((x) => x.source !== 'SLATE');
    const colors = made ? pictureSwatches(p) : [];
    shots.push({ shot: s.shot.id, name: s.shot.name, start: s.start, length: s.length, colors });
    const x0 = Math.round((s.start / film.length) * W);
    const x1 = Math.max(
      x0 + 1,
      Math.round(((s.start + s.length) / film.length) * W) - (s.length * W > film.length * 6 ? 1 : 0),
    );
    const put = (x: number, y: number, i: number): void => {
      const q = (y * W + x) * 4;
      image.data[q] = p.data[i];
      image.data[q + 1] = p.data[i + 1];
      image.data[q + 2] = p.data[i + 2];
    };
    // as much of the picture's middle as fits, never squeezed
    const k = Math.min(p.height / upper, p.width / (x1 - x0));
    for (let y = 0; y < upper; y++)
      for (let x = x0; x < Math.min(W, x1); x++) {
        const px = Math.floor(p.width / 2 + (x + 0.5 - (x0 + x1) / 2) * k);
        const py = Math.floor(p.height / 2 + (y + 0.5 - upper / 2) * k);
        put(
          x,
          y,
          (Math.min(p.height - 1, Math.max(0, py)) * p.width + Math.min(p.width - 1, Math.max(0, px))) * 4,
        );
      }
    let share = 0;
    let y = H - colored;
    for (const c of colors) {
      share += c.share;
      const end =
        c === colors[colors.length - 1] ? H : Math.min(H, H - colored + Math.round(share * colored));
      const rgb = [1, 3, 5].map((i) => parseInt(c.color.slice(i, i + 2), 16));
      for (; y < end; y++) for (let x = x0; x < Math.min(W, x1); x++) image.data.set(rgb, (y * W + x) * 4);
    }
  }
  return { image, shots };
}

/** The picture without the bars of its shape. */
function inside(p: FilmImage, shape: { x0: number; y0: number }): FilmImage {
  const [mx, my] = [Math.round(shape.x0 * p.width), Math.round(shape.y0 * p.height)];
  const [w, h] = [p.width - 2 * mx, p.height - 2 * my];
  if (w === p.width && h === p.height) return p;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((y + my) * p.width + mx) * 4;
    data.set(p.data.subarray(from, from + w * 4), y * w * 4);
  }
  return { width: w, height: h, data };
}
