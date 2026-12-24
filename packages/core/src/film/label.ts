import { blendLayer, colorBytes, type FilmImage } from './compose';
import { SANS_FACE } from './fonts/face';
import { titleWidth } from './title-layout';
import { drawTitle } from './title-picture';

/*
 * Small words on pictures made to be read by a director or an agent: the names under a contact sheet, the
 * scales of a sound picture. In the built-in face, so that they look alike everywhere.
 */

/** A box on a picture, in pixels. */
export interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LabelStyle {
  align?: 'LEFT' | 'CENTER' | 'RIGHT';
  /** Display values 0…1. */
  color?: readonly [number, number, number];
  /** Height of the letters' line, a share of the box. */
  size?: number;
}

const TRACKING = 0.01;

/** The text, cut off with an ellipsis where it would not fit into `width` pixels at a line `height` high. */
export function fitLabel(text: string, width: number, height: number, size = 0.66): string {
  const ems = width / (height * size);
  const line = text.replace(/\s+/g, ' ').trim();
  if (titleWidth(line, TRACKING) <= ems) return line;
  const letters = Array.from(line);
  let lo = 0;
  let hi = letters.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (titleWidth(`${letters.slice(0, mid).join('').trimEnd()}…`, TRACKING) <= ems) lo = mid;
    else hi = mid - 1;
  }
  return lo ? `${letters.slice(0, lo).join('').trimEnd()}…` : '';
}

/** Writes one line of text into a box of a picture. */
export function drawLabel(into: FilmImage, text: string, box: LabelBox, o: LabelStyle = {}): void {
  const { align = 'LEFT', color = [0.92, 0.92, 0.92], size = 0.66 } = o;
  if (!text) return;
  const layer = drawTitle(
    {
      text,
      style: {
        font: null,
        size,
        color: [...color, 1],
        align,
        x: align === 'LEFT' ? 0.012 : align === 'RIGHT' ? 0.988 : 0.5,
        y: 0.55,
        tracking: TRACKING,
        leading: 1,
        outline: 0,
        outline_color: [0, 0, 0, 1],
        shadow: 0,
        background: [0, 0, 0, 0],
        animation: 'NONE',
      },
      face: SANS_FACE,
      // safe edges are for screens, not for a line under a picture
      picture: { aspect: box.w / box.h, x0: -0.06, x1: 1.06 },
      at: 0,
      length: 1,
      fade_in: 0,
      fps: 24,
    },
    box.w,
    box.h,
  );
  if (layer) blendLayer(into, { ...layer, x: layer.x + box.x, y: layer.y + box.y }, 256);
}

/** Fills a box of a picture with a colour, at a weight of 0…1 over what is there. */
export function fillRect(into: FilmImage, box: LabelBox, color: readonly number[], share = 1): void {
  const [r, g, b] = colorBytes(color);
  const x0 = Math.max(0, Math.round(box.x));
  const y0 = Math.max(0, Math.round(box.y));
  const x1 = Math.min(into.width, Math.round(box.x + box.w));
  const y1 = Math.min(into.height, Math.round(box.y + box.h));
  const d = into.data;
  for (let y = y0; y < y1; y++)
    for (let x = x0, i = (y * into.width + x0) * 4; x < x1; x++, i += 4) {
      d[i] += (r - d[i]) * share;
      d[i + 1] += (g - d[i + 1]) * share;
      d[i + 2] += (b - d[i + 2]) * share;
    }
}
