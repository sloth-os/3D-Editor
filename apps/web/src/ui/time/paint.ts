import type { TimeMap } from './time-canvas';
import { formatFrame, frameToX, lowerBound, ticks, type FrameRange, type TimeCount } from './time-view';

/*
 * What the time editors draw alike: the ruler with the shots of the cut and the markers, the lines of
 * the grid, keys, the current frame. Everything takes frames and draws only what the view shows.
 * The colours are those of the editor (ui/styles.css), written out because a canvas knows no variables.
 */

export const TIME_COLORS = {
  background: '#2b2b2b',
  ruler: '#232323',
  outside: 'rgba(0,0,0,0.25)',
  line: '#383838',
  lineSmall: '#313131',
  tick: '#5a5a5a',
  text: '#a0a0a0',
  playhead: '#4772b3',
  key: '#d8d8d8',
  keyAtFrame: '#ffd24a',
  selected: '#ffa040',
  partly: '#b98a5a',
  keyEdge: '#151515',
  hold: 'rgba(255,255,255,0.14)',
  box: 'rgba(120,160,220,0.16)',
  boxEdge: '#8fb0dd',
  shots: ['#3b5a84', '#4f6d3f'],
} as const;

const FONT = '10px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** A shot of the cut on the ruler, in the panel's frames; `end` is its last frame. */
export interface RulerShot {
  id: string;
  name: string;
  start: number;
  end: number;
  /** Shots that overlap in time stand in rows under each other. */
  lane: number;
}

export interface RulerMarker {
  id: string;
  name: string;
  frame: number;
  color: string;
}

export interface RulerMarks {
  shots: readonly RulerShot[];
  /** In frame order. */
  markers: readonly RulerMarker[];
  /** Frames with an open note of a review: a dot at the lower edge of the numbers. */
  notes?: readonly number[];
}

export const NOTE_COLOR = '#ff8f6b';

export const NO_MARKS: RulerMarks = { shots: [], markers: [] };

/** Heights in pixels: the numbers, a row of shots, the markers' names. */
export const NUMBERS_H = 16;
export const SHOT_H = 13;
export const MARKER_H = 13;

const lanesOf = (marks: RulerMarks) => marks.shots.reduce((n, s) => Math.max(n, s.lane + 1), 0);

export const rulerHeight = (marks: RulerMarks): number =>
  NUMBERS_H + lanesOf(marks) * SHOT_H + (marks.markers.length ? MARKER_H : 0);

/** The shot on the ruler at a place, if any. */
export function shotOnRuler(marks: RulerMarks, m: TimeMap, x: number, y: number): RulerShot | null {
  const lane = Math.floor((y - NUMBERS_H) / SHOT_H);
  const frame = m.toFrame(x);
  return marks.shots.find((s) => s.lane === lane && frame >= s.start && frame < s.end + 1) ?? null;
}

/** Cuts a text to a width, with an ellipsis; nothing when not even three letters fit. */
function fitText(g: CanvasRenderingContext2D, text: string, width: number): string {
  if (width < 14) return '';
  if (g.measureText(text).width <= width) return text;
  let n = Math.floor((text.length * width) / g.measureText(text).width);
  while (n > 0 && g.measureText(`${text.slice(0, n)}…`).width > width) n--;
  return n >= 2 ? `${text.slice(0, n)}…` : '';
}

/** The background with the lines of the grid, under the ruler. */
export function paintGround(
  g: CanvasRenderingContext2D,
  m: TimeMap,
  count: TimeCount,
  /** Without it the background is drawn too (rows drawn before keep theirs). */
  linesOnly = false,
): void {
  if (!linesOnly) {
    g.fillStyle = TIME_COLORS.background;
    g.fillRect(0, m.top, m.width, m.height - m.top);
  }
  for (const t of ticks(m.view, m.width, count)) {
    g.fillStyle = t.label === null ? TIME_COLORS.lineSmall : TIME_COLORS.line;
    g.fillRect(Math.round(m.toX(t.frame)), m.top, 1, m.height - m.top);
  }
}

/** Darkens what lies outside the range. */
export function paintOutside(g: CanvasRenderingContext2D, m: TimeMap, range: FrameRange): void {
  const from = Math.max(0, Math.min(m.width, m.toX(range.start)));
  const to = Math.max(0, Math.min(m.width, m.toX(range.end)));
  g.fillStyle = TIME_COLORS.outside;
  g.fillRect(0, 0, from, m.height);
  g.fillRect(to, 0, m.width - to, m.height);
}

export function paintRuler(
  g: CanvasRenderingContext2D,
  m: TimeMap,
  count: TimeCount,
  marks: RulerMarks,
): void {
  g.fillStyle = TIME_COLORS.ruler;
  g.fillRect(0, 0, m.width, m.top);
  g.font = FONT;
  g.textBaseline = 'middle';
  g.textAlign = 'center';
  for (const t of ticks(m.view, m.width, count)) {
    const x = Math.round(m.toX(t.frame));
    if (t.label === null) {
      g.fillStyle = TIME_COLORS.tick;
      g.fillRect(x, NUMBERS_H - 3, 1, 3);
    } else {
      g.fillStyle = TIME_COLORS.text;
      g.fillText(t.label, x, NUMBERS_H / 2);
    }
  }
  g.textAlign = 'left';
  marks.shots.forEach((s, i) => {
    const x0 = Math.max(-4, m.toX(s.start));
    const x1 = Math.min(m.width + 4, m.toX(s.end + 1));
    if (x1 <= 0 || x0 >= m.width) return;
    const y = NUMBERS_H + s.lane * SHOT_H;
    const w = Math.max(1.5, x1 - x0 - 1);
    g.fillStyle = TIME_COLORS.shots[i % 2];
    g.beginPath();
    g.roundRect(x0, y + 1, w, SHOT_H - 2, Math.min(2.5, w / 2));
    g.fill();
    g.fillStyle = '#eef2f8';
    const at = Math.max(4, x0 + 4);
    g.fillText(fitText(g, s.name, x1 - at - 4), at, y + SHOT_H / 2 + 0.5);
  });
  if (marks.markers.length) paintMarkers(g, m, marks);
  g.fillStyle = NOTE_COLOR;
  for (const frame of marks.notes ?? []) {
    g.beginPath();
    g.arc(m.toX(frame), NUMBERS_H - 1, 3, 0, Math.PI * 2);
    g.fill();
  }
}

function paintMarkers(g: CanvasRenderingContext2D, m: TimeMap, marks: RulerMarks): void {
  const y = m.top - MARKER_H;
  const xs = marks.markers.map((k) => m.toX(k.frame));
  marks.markers.forEach((k, i) => {
    const x = xs[i];
    if (x < -200 || x > m.width + 8) return;
    g.fillStyle = k.color;
    // a line through the rows, so that keys can be set to it by eye
    g.globalAlpha = 0.35;
    g.fillRect(Math.round(x), m.top, 1, m.height - m.top);
    g.globalAlpha = 1;
    g.beginPath();
    g.moveTo(x - 4, y + 2);
    g.lineTo(x + 4, y + 2);
    g.lineTo(x + 4, y + 7);
    g.lineTo(x, y + 11);
    g.lineTo(x - 4, y + 7);
    g.closePath();
    g.fill();
    g.fillStyle = TIME_COLORS.text;
    const next = xs[i + 1] ?? Infinity;
    g.fillText(fitText(g, k.name, Math.min(160, next - x - 14)), x + 7, y + MARKER_H / 2);
  });
}

/** A key: a diamond about (x, y). */
export function paintKey(g: CanvasRenderingContext2D, x: number, y: number, r = 4.5): void {
  g.beginPath();
  g.moveTo(x, y - r);
  g.lineTo(x + r, y);
  g.lineTo(x, y + r);
  g.lineTo(x - r, y);
  g.closePath();
  g.fill();
  g.stroke();
}

/**
 * Keys at `frames` (ascending) in a row about `y`: diamonds, and bars where they lie closer than they
 * can be told apart.
 */
export function paintKeys(
  g: CanvasRenderingContext2D,
  m: TimeMap,
  frames: ArrayLike<number>,
  y: number,
  color: string,
  r = 4.5,
): void {
  g.fillStyle = color;
  g.strokeStyle = TIME_COLORS.keyEdge;
  g.lineWidth = 1;
  const { view } = m;
  let i = lowerBound(frames, m.toFrame(-r - 2));
  const last = m.toFrame(m.width + r + 2);
  while (i < frames.length && frames[i] <= last) {
    let j = i;
    const x0 = frameToX(view, frames[i]);
    let x1 = x0;
    while (j + 1 < frames.length && frameToX(view, frames[j + 1]) - x1 < 5 && x1 < m.width + r)
      x1 = frameToX(view, frames[++j]);
    if (j - i >= 3) {
      g.beginPath();
      g.roundRect(x0 - 2, y - 3, x1 - x0 + 4, 6, 3);
      g.fill();
      g.stroke();
      i = j + 1;
    } else {
      paintKey(g, x0, y, r);
      i++;
    }
  }
}

/** The line of the current frame, with its name on the ruler. */
export function paintPlayhead(
  g: CanvasRenderingContext2D,
  m: TimeMap,
  frame: number,
  count: TimeCount,
): void {
  const x = m.toX(frame);
  if (x < -40 || x > m.width + 40) return;
  g.fillStyle = TIME_COLORS.playhead;
  g.fillRect(x - 1, NUMBERS_H - 2, 2, m.height);
  g.font = FONT;
  const label = formatFrame(frame, count);
  const w = Math.ceil(g.measureText(label).width) + 10;
  // the name stays readable at the edges
  const at = Math.min(m.width - w, Math.max(0, x - w / 2));
  g.beginPath();
  g.roundRect(at, 0, w, NUMBERS_H - 1, 3);
  g.fill();
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, at + w / 2, (NUMBERS_H - 1) / 2 + 0.5);
  g.textAlign = 'left';
}
