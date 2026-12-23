/*
 * The mapping between frames and pixels of a time editor (docs/film-interface.md, "A time editor"):
 * pure functions, frames may be fractional, x counts from the left edge of the time canvas.
 */

/** What part of the time shows: the frame at the left edge and how many pixels a frame takes. */
export interface TimeView {
  t0: number;
  ppf: number;
}

export interface FrameRange {
  start: number;
  end: number;
}

/** Closest and widest zoom: a frame is 120 pixels wide, or an hour at 60 fps fits a phone. */
export const MAX_PPF = 120;
export const MIN_PPF = 0.0015;

export const frameToX = (v: TimeView, frame: number): number => (frame - v.t0) * v.ppf;
export const xToFrame = (v: TimeView, x: number): number => v.t0 + x / v.ppf;

const clampPpf = (ppf: number): number => Math.min(MAX_PPF, Math.max(MIN_PPF, ppf));

/** The view that shows `range` over `width` pixels, with `pad` frames more at both ends. */
export function fitRange(range: FrameRange, width: number, pad = 5): TimeView {
  const start = Math.min(range.start, range.end) - pad;
  const frames = Math.abs(range.end - range.start) + 2 * pad;
  const ppf = clampPpf(Math.max(1, width) / Math.max(1e-6, frames));
  // (a range too short to fill the width at the closest zoom stands in the middle)
  return { t0: start - Math.max(0, width / ppf - frames) / 2, ppf };
}

/** Zooms by `k` (more than 1: closer) and keeps the frame under `x` where it is. */
export function zoomAt(v: TimeView, x: number, k: number): TimeView {
  const ppf = clampPpf(v.ppf * k);
  return { t0: xToFrame(v, x) - x / ppf, ppf };
}

/** Moves the view so that what it shows goes `dx` pixels to the right. */
export const panBy = (v: TimeView, dx: number): TimeView => ({ t0: v.t0 - dx / v.ppf, ppf: v.ppf });

/** Keeps a part of `extent`, a tenth of the width at least, in the picture. */
export function clampView(v: TimeView, extent: FrameRange, width: number): TimeView {
  const span = width / v.ppf;
  const t0 = Math.min(extent.end - span * 0.1, Math.max(extent.start - span * 0.9, v.t0));
  return t0 === v.t0 ? v : { t0, ppf: v.ppf };
}

/** Whether `frame` lies in the picture. */
export function showsFrame(v: TimeView, frame: number, width: number): boolean {
  const x = frameToX(v, frame);
  return x >= 0 && x <= width;
}

/** Turns the page: the view with `frame` a tenth of the width from the left. */
export const pageTo = (v: TimeView, frame: number, width: number): TimeView => ({
  t0: frame - (width * 0.1) / v.ppf,
  ppf: v.ppf,
});

// ------------------------------------------------------------------ units

export const TIME_UNITS = ['frames', 'seconds', 'timecode'] as const;
export type TimeUnit = (typeof TIME_UNITS)[number];

/** How a ruler counts: `origin` is the frame called zero in seconds and timecode. */
export interface TimeCount {
  unit: TimeUnit;
  fps: number;
  origin: number;
}

/** Frames a second counts, a whole number: 23.976 fps count 24, as a timecode does. */
const nominal = (fps: number): number => Math.max(1, Math.round(fps) || 24);
const two = (n: number) => String(n).padStart(2, '0');

/** A frame as the ruler names it: '48', '0:02' or '0:02+06', '00:02:06'. */
export function formatFrame(frame: number, c: TimeCount): string {
  const whole = Math.round(frame);
  if (c.unit === 'frames') return String(whole);
  const rate = nominal(c.fps);
  const n = whole - Math.round(c.origin);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const ff = abs % rate;
  const total = Math.floor(abs / rate);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = two(total % 60);
  if (c.unit === 'timecode')
    return `${sign}${hours ? `${two(hours)}:` : ''}${two(minutes)}:${seconds}:${two(ff)}`;
  const clock = hours ? `${hours}:${two(minutes)}:${seconds}` : `${minutes}:${seconds}`;
  return `${sign}${clock}${ff ? `+${two(ff)}` : ''}`;
}

// ------------------------------------------------------------------ ticks

export interface Tick {
  frame: number;
  /** A named line; the others are small ones between them. */
  label: string | null;
}

/** Steps of a ruler in frames, from fine to coarse; each step's small lines divide it evenly. */
function steps(c: TimeCount): { step: number; minor: number }[] {
  const out: { step: number; minor: number }[] = [];
  if (c.unit === 'frames') {
    for (let d = 1; d < 1e9; d *= 10)
      out.push({ step: d, minor: d === 1 ? 1 : d / 5 }, { step: 2 * d, minor: d }, { step: 5 * d, minor: d });
    return out;
  }
  const rate = nominal(c.fps);
  // parts of a second that are whole frames: for 24 fps 1, 2, 3, 4, 6, 8, 12
  const parts = [];
  for (let f = 1; f < rate; f++) if (rate % f === 0) parts.push(f);
  for (const f of parts)
    out.push({ step: f, minor: [...parts].reverse().find((p) => p < f && f % p === 0) ?? 1 });
  const seconds: [number, number][] = [
    [1, 0.5],
    [2, 1],
    [5, 1],
    [10, 5],
    [15, 5],
    [30, 10],
    [60, 10],
    [120, 60],
    [300, 60],
    [600, 60],
    [900, 300],
    [1800, 600],
    [3600, 600],
    [7200, 3600],
    [18_000, 3600],
    [36_000, 3600],
  ];
  for (const [s, m] of seconds) {
    const minor = m * rate;
    out.push({ step: s * rate, minor: Number.isInteger(minor) ? minor : 1 });
  }
  return out;
}

/** Pixels a label of the unit needs, with the gap to the next one. */
const LABEL_ROOM: Readonly<Record<TimeUnit, number>> = { frames: 24, seconds: 40, timecode: 62 };

/** The lines of a ruler over `width` pixels, in frame order. */
export function ticks(v: TimeView, width: number, c: TimeCount): Tick[] {
  const last = xToFrame(v, width);
  const digits = String(Math.ceil(Math.max(Math.abs(v.t0), Math.abs(last)))).length;
  const room = c.unit === 'frames' ? LABEL_ROOM.frames + 6 * digits : LABEL_ROOM[c.unit];
  const list = steps(c);
  const { step, minor } = list.find((s) => s.step * v.ppf >= room) ?? list[list.length - 1];
  const every = minor * v.ppf >= 5 ? minor : step;
  // (the lines of seconds stand on the origin's grid)
  const zero = c.unit === 'frames' ? 0 : Math.round(c.origin);
  const out: Tick[] = [];
  for (let i = Math.ceil((v.t0 - zero) / every); zero + i * every <= last; i++) {
    const frame = zero + i * every;
    out.push({ frame, label: (i * every) % step === 0 ? formatFrame(frame, c) : null });
  }
  return out;
}

// ------------------------------------------------------------------ snapping, searching

/** The index of the first of the ascending `list` that is at least `value` (its length: none). */
export function lowerBound(list: ArrayLike<number>, value: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The value of the ascending `list` nearest to `value`, null when none is within `reach`. */
export function nearest(list: ArrayLike<number>, value: number, reach: number): number | null {
  const i = lowerBound(list, value);
  let best: number | null = null;
  for (const j of [i - 1, i]) {
    if (j < 0 || j >= list.length) continue;
    const d = Math.abs(list[j] - value);
    if (d <= reach && (best === null || d < Math.abs(best - value))) best = list[j];
  }
  return best;
}

/** Ascending, each once. */
export function sortedFrames(frames: Iterable<number>): number[] {
  return [...new Set(frames)].sort((a, b) => a - b);
}

/** Pixels within which a dragged frame goes to a target. */
export const SNAP_PIXELS = 8;

/**
 * Where a dragged frame lands: on the nearest of `targets` (ascending) within SNAP_PIXELS, else on the
 * nearest whole frame. `snapped` names the target it went to.
 */
export function snapFrame(
  frame: number,
  targets: ArrayLike<number>,
  ppf: number,
): { frame: number; snapped: number | null } {
  const t = nearest(targets, frame, SNAP_PIXELS / ppf);
  return t === null ? { frame: Math.round(frame), snapped: null } : { frame: t, snapped: t };
}
