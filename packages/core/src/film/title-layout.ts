import type { TitleStyle } from '../doc/types';
import { SANS_FACE, type TitleMetrics } from './fonts/face';

/*
 * Where the words of a title stand in the picture. Everything that draws, checks or times a title uses
 * this one function, so what a check calls outside the safe area is what the picture shows there.
 *
 * Lengths are shares of the picture's height, x from its left edge (a picture is `aspect` wide), y from
 * its top. A title's text can hold, besides plain lines that wrap:
 *
 *   {0.5}text      a line at half (0.05 … 8 times) the style's size: the author under the title
 *   left<TAB>right a line in two columns: the left one ends, the right one begins beside the middle
 */

/** The share of the picture left free at every edge: some screens cut off what stands there. */
export const TITLE_SAFE = 0.05;
/** Longest text of a title. */
export const MAX_TITLE_TEXT = 20_000;
/** Free width between the two columns of a line, in ems of the line. */
const GUTTER = 0.9;

/**
 * The picture a title stands in: the frame's shape (width / height), and the part of its width the
 * film's picture takes (shares from the left) when bars beside it cover the rest.
 */
export interface TitlePicture {
  aspect: number;
  x0: number;
  x1: number;
}

/** A piece of a line that is set in one go: the line, or one of its two columns. */
export interface TitleRun {
  text: string;
  /** Left end of its baseline. */
  x: number;
  y: number;
  width: number;
  /** Size of its em. */
  size: number;
  /** Line it belongs to, from 0. */
  line: number;
  /** The end of it that stands still when its letters part: 0 left, 0.5 middle, 1 right. */
  anchor: number;
  /** The left of two columns: what is told apart from the names beside it. */
  aside: boolean;
}

export interface TitleLayout {
  runs: TitleRun[];
  lines: number;
  /** What the text takes up: left, top, right, bottom. Null when there is none. */
  box: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Whether lines had to be broken, and whether a single word is wider than the room there is. */
  wrapped: boolean;
  too_wide: boolean;
}

const SCALE = /^\{(\d*\.?\d+)\}/;

/** A title's text without the marks for size and columns: what is read. */
export function titlePlain(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(SCALE, '').replace(/\t+/g, ' '))
    .join('\n');
}

/** Width of a text in ems. */
export function titleWidth(text: string, tracking = 0, font: TitleMetrics = SANS_FACE): number {
  let w = 0;
  let before = '';
  let n = 0;
  for (const ch of text) {
    if (before && font.kern) w += font.kern(before, ch);
    w += font.advance(ch);
    before = ch;
    n++;
  }
  return w / font.units_per_em + Math.max(0, n - 1) * tracking;
}

/** Breaks a text into lines of at most `max` ems, as even as they get without more lines than needed. */
function wrapLine(text: string, max: number, measure: (t: string) => number): string[] {
  const words = text.split(/ +/).filter(Boolean);
  if (words.length < 2 || measure(text) <= max) return [text.trim()];
  const fill = (limit: number): string[] => {
    const out: string[] = [];
    let line = '';
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (line && measure(next) > limit) {
        out.push(line);
        line = w;
      } else line = next;
    }
    return line ? [...out, line] : out;
  };
  const best = fill(max);
  // the narrowest measure that needs no more lines: no word left alone on the last one
  let lo = max / best.length / 2;
  let hi = max;
  let out = best;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    const t = fill(mid);
    if (t.length === best.length && t.every((l) => measure(l) <= max)) {
      out = t;
      hi = mid;
    } else lo = mid;
  }
  return out;
}

/**
 * Lays a title out in a picture: its shape (width / height), or a frame with the picture inside it.
 * `font` is the face it is set in (fonts/face.ts titleFace).
 */
export function layoutTitle(
  text: string,
  style: TitleStyle,
  picture: number | TitlePicture,
  font: TitleMetrics = SANS_FACE,
): TitleLayout {
  const { aspect, x0, x1 } = typeof picture === 'number' ? { aspect: picture, x0: 0, x1: 1 } : picture;
  const inner = (x1 - x0) * aspect;
  const ax = style.x * aspect;
  const [safeL, safeR] = [x0 * aspect + TITLE_SAFE * inner, x1 * aspect - TITLE_SAFE * inner];
  const room =
    style.align === 'LEFT'
      ? safeR - ax
      : style.align === 'RIGHT'
        ? ax - safeL
        : 2 * Math.min(ax - safeL, safeR - ax);
  const width = Math.max(inner * 0.2, room);
  const up = font.ascent / font.units_per_em;
  const down = font.descent / font.units_per_em;

  interface Row {
    size: number;
    cells: string[];
  }
  const rows: Row[] = [];
  let wrapped = false;
  let tooWide = false;
  const source = text.slice(0, MAX_TITLE_TEXT).replace(/\r\n?/g, '\n').split('\n');
  for (const raw of source) {
    const m = SCALE.exec(raw);
    const size = style.size * (m ? Math.min(8, Math.max(0.05, Number(m[1]))) : 1);
    const body = m ? raw.slice(m[0].length) : raw;
    const measure = (t: string) => titleWidth(t, style.tracking, font);
    const tab = body.indexOf('\t');
    if (tab >= 0) {
      const half = (width / size - GUTTER) / 2;
      const left = wrapLine(body.slice(0, tab).trim(), half, measure);
      const right = wrapLine(body.slice(tab).replace(/\t+/g, ' ').trim(), half, measure);
      if (left.length > 1 || right.length > 1) wrapped = true;
      if ([...left, ...right].some((t) => measure(t) > half)) tooWide = true;
      for (let i = 0; i < Math.max(left.length, right.length); i++)
        rows.push({ size, cells: [left[i] ?? '', right[i] ?? ''] });
      continue;
    }
    const lines = wrapLine(body, width / size, measure);
    if (lines.length > 1) wrapped = true;
    if (lines.some((t) => measure(t) > width / size + 1e-9)) tooWide = true;
    for (const t of lines) rows.push({ size, cells: [t] });
  }

  // from the top of the first line's letters to the bottom of the last one's
  const base: number[] = [];
  let y = 0;
  rows.forEach((r, i) => {
    if (i) {
      const before = rows[i - 1];
      y += ((before.size * down + r.size * up) / (up + down)) * style.leading;
    } else y = r.size * up;
    base.push(y);
  });
  const lastRow = rows[rows.length - 1];
  const height = lastRow ? y + lastRow.size * down : 0;
  const top = style.y * (1 - height);

  const runs: TitleRun[] = [];
  let box: TitleLayout['box'] = null;
  rows.forEach((r, i) => {
    r.cells.forEach((t, c) => {
      if (!t) return;
      const w = titleWidth(t, style.tracking, font) * r.size;
      const x =
        r.cells.length === 2
          ? middle(style.align, ax, width) + (c ? (GUTTER / 2) * r.size : (-GUTTER / 2) * r.size - w)
          : style.align === 'LEFT'
            ? ax
            : style.align === 'RIGHT'
              ? ax - w
              : ax - w / 2;
      const by = top + base[i];
      const anchor =
        r.cells.length === 2 ? 1 - c : style.align === 'LEFT' ? 0 : style.align === 'RIGHT' ? 1 : 0.5;
      runs.push({ text: t, x, y: by, width: w, size: r.size, line: i, anchor, aside: r.cells.length === 2 && !c });
      const b = { x0: x, y0: by - up * r.size, x1: x + w, y1: by + down * r.size };
      box = box
        ? {
            x0: Math.min(box.x0, b.x0),
            y0: Math.min(box.y0, b.y0),
            x1: Math.max(box.x1, b.x1),
            y1: Math.max(box.y1, b.y1),
          }
        : b;
    });
  });
  return { runs, lines: rows.length, box, wrapped, too_wide: tooWide };
}

/** The middle of the room a title has: where its two columns meet. */
const middle = (align: TitleStyle['align'], ax: number, width: number): number =>
  align === 'LEFT' ? ax + width / 2 : align === 'RIGHT' ? ax - width / 2 : ax;

/** Seconds a title needs to be read: finding it, and its letters at an easy pace. */
export function titleReadSeconds(text: string): number {
  const letters = titlePlain(text).replace(/\s+/g, ' ').trim().length;
  return letters ? Math.max(1.5, 0.8 + letters / 15) : 0;
}
