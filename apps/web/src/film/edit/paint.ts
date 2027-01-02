import {
  dbToGain,
  envelopeAt,
  type FilmShot,
  type FilmStrip,
  type FilmTimeline,
  type StripData,
} from '@3d-editor/core';
import type { Peaks } from '../../playback/protocol';
import { TIME_COLORS } from '../../ui/time/paint';
import type { TimeMap } from '../../ui/time/time-canvas';
import {
  levelY,
  markPlaces,
  MARKS_FROM,
  MARKS_H,
  SHOT_BAR,
  TRANSITION_H,
  type EditRow,
  type MovedMark,
} from './model';

/* What the edit timeline draws: shots with their pictures, strips with their words and waveforms. */

const FONT = '11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const SMALL = '10px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

export const STRIP_COLORS = {
  TITLE: '#7d5ba6',
  SUBTITLE: '#56687c',
  IMAGE: '#3f7f7b',
  CLIP: '#2f6f93',
  COLOR: '#6b6b6b',
  ADJUSTMENT: '#96763a',
  DIALOGUE: '#3d6ea5',
  EFFECTS: '#a5613a',
  AMBIENCE: '#3f7d62',
  MUSIC: '#8a4f7d',
} as const;
const SHOT_FILL = '#34507a';
const SHOT_BAR_FILL = '#4a6da3';
const GAP_LINE = '#4a4a4a';
export const TRANSITION_COLOR = '#d8b24c';

export const stripColor = (s: Pick<StripData, 'type' | 'bus'>): string =>
  s.type === 'SOUND' ? STRIP_COLORS[s.bus] : STRIP_COLORS[s.type];

/** Cuts a text to a width, with an ellipsis; nothing where it would say nothing. */
const fitted = new Map<string, string>();
function fit(g: CanvasRenderingContext2D, text: string, width: number): string {
  if (width < 12 || !text) return '';
  const key = `${g.font}|${Math.floor(width)}|${text}`;
  let out = fitted.get(key);
  if (out !== undefined) return out;
  if (g.measureText(text).width <= width) out = text;
  else {
    let n = Math.floor((text.length * width) / g.measureText(text).width);
    while (n > 0 && g.measureText(`${text.slice(0, n)}…`).width > width) n--;
    out = n >= 2 ? `${text.slice(0, n)}…` : '';
  }
  if (fitted.size > 4000) fitted.clear();
  fitted.set(key, out);
  return out;
}

function box(g: CanvasRenderingContext2D, x0: number, y: number, x1: number, h: number, r = 3): void {
  g.beginPath();
  g.roundRect(x0, y, Math.max(1, x1 - x0), h, Math.min(r, Math.max(0.5, (x1 - x0) / 2)));
}

/** The visible part of something from frame `start`, `length` frames long; null when none of it is. */
function span(m: TimeMap, start: number, length: number): [number, number] | null {
  const x0 = m.toX(start);
  const x1 = Number.isFinite(length) ? m.toX(start + length) : m.width + 10;
  return x1 < 0 || x0 > m.width ? null : [x0, x1];
}

export interface ShotPaint {
  chosen: ReadonlySet<string>;
  /** The shot being dragged to another place. */
  lifted: string | null;
  transition: string | null;
  thumb(shot: FilmShot): CanvasImageSource | null;
  aspect: number;
  /** The shots that were changed since their finished pictures went out. */
  stale: ReadonlySet<string>;
  fades: { fade_in: number; fade_out: number };
  /** Draws the handles of what can be dragged. */
  hover: string | null;
  /** The chosen mark of the chosen shot's camera, and one that is being dragged. */
  mark: number | null;
  moved?: MovedMark;
}

/** What a mark is called among the things the pointer can be over. */
export const markId = (shot: string, mark: number): string => `${shot} ${mark}`;

export function paintShots(
  g: CanvasRenderingContext2D,
  m: TimeMap,
  film: FilmTimeline,
  y: number,
  height: number,
  o: ShotPaint,
): void {
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  const h = height - 4;
  for (const s of film.shots) {
    if (s.gap) paintGap(g, m, s, y + 2, h);
    const at = span(m, s.start, s.length);
    if (!at) continue;
    const [x0, x1] = at;
    const w = x1 - x0;
    const on = o.chosen.has(s.shot.id);
    g.save();
    if (o.lifted === s.shot.id) g.globalAlpha = 0.45;
    if (w < 3) {
      g.fillStyle = on ? TIME_COLORS.selected : SHOT_BAR_FILL;
      g.fillRect(x0, y + 2, Math.max(1, w - 0.5), h);
      g.restore();
      continue;
    }
    box(g, x0 + 0.5, y + 2, x1 - 0.5, h, 4);
    g.fillStyle = SHOT_FILL;
    g.fill();
    g.save();
    g.clip();
    const picture = w > 14 ? o.thumb(s) : null;
    const ph = h - SHOT_BAR;
    if (picture) {
      // the picture side by side over the shot, so that it can be seen wherever one looks
      const pw = Math.max(8, ph * o.aspect);
      const first = Math.max(0, Math.floor(-x0 / pw));
      for (let i = first; x0 + i * pw < Math.min(x1, m.width); i++)
        g.drawImage(picture, x0 + i * pw, y + 2 + SHOT_BAR, pw - 1, ph);
      g.fillStyle = 'rgba(20,28,42,0.12)';
      g.fillRect(x0, y + 2 + SHOT_BAR, w, ph);
    }
    if (s.hold) {
      const hx = m.toX(s.start + s.length - s.hold);
      g.fillStyle = 'rgba(10,12,16,0.5)';
      g.fillRect(hx, y + 2 + SHOT_BAR, x1 - hx, ph);
      g.strokeStyle = 'rgba(255,255,255,0.35)';
      g.lineWidth = 1;
      for (let x = Math.max(hx, -8) + 4; x < Math.min(x1, m.width) + ph; x += 7) {
        g.beginPath();
        g.moveTo(x, y + 2 + SHOT_BAR);
        g.lineTo(x - ph, y + 2 + h);
        g.stroke();
      }
    }
    g.fillStyle = on ? '#6b8fc9' : SHOT_BAR_FILL;
    g.fillRect(x0, y + 2, w, SHOT_BAR);
    if (w >= MARKS_FROM && s.film.camera_marks) paintMarks(g, m, s, y + 2 + SHOT_BAR, on, o);
    g.restore();
    const tx = Math.max(4, x0 + 6);
    let room = Math.min(x1, m.width) - tx - 5;
    if (s.speed !== 1) {
      g.font = SMALL;
      const badge = `${+s.speed.toFixed(2)}×`;
      const bw = g.measureText(badge).width + 8;
      if (room > bw + 24) {
        g.fillStyle = 'rgba(0,0,0,0.4)';
        box(g, tx + room - bw + 3, y + 4, tx + room + 3, SHOT_BAR - 4, 3);
        g.fill();
        g.fillStyle = '#ffe3a1';
        g.fillText(badge, tx + room - bw + 7, y + 2 + SHOT_BAR / 2);
        room -= bw + 4;
      }
    }
    if (s.film.approved && room > 40) {
      // a tick; only its outline while the cut alone is approved
      const cx = tx + room - 9;
      const cy = y + 2 + SHOT_BAR / 2;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + 3, cy + 3);
      g.lineTo(cx + 9, cy - 4);
      g.strokeStyle = s.film.approved.what === 'ALL' ? '#a5ebb0' : 'rgba(165,235,176,0.55)';
      g.lineWidth = s.film.approved.what === 'ALL' ? 2.2 : 1.2;
      g.stroke();
      room -= 14;
    }
    if (s.film.plate && room > 40) {
      // a little frame: finished pictures stand here; with an exclamation mark when the shot is another now
      const old = o.stale.has(s.shot.id);
      const [bx, by] = [tx + room - 11, y + 2 + SHOT_BAR / 2 - 4];
      g.strokeStyle = g.fillStyle = old ? '#ffb347' : '#9fd6ff';
      g.lineWidth = 1.4;
      g.strokeRect(bx, by, 10, 8);
      if (old) {
        g.fillRect(bx + 4.2, by + 1.6, 1.6, 2.8);
        g.fillRect(bx + 4.2, by + 5.2, 1.6, 1.4);
      } else g.fillRect(bx + 2, by + 2, 6, 4);
      room -= 16;
    }
    g.font = FONT;
    g.fillStyle = '#f3f6fb';
    g.fillText(fit(g, s.shot.name, room), tx, y + 2 + SHOT_BAR / 2 + 0.5);
    if (on) {
      // (with a mark of its camera chosen, that is what the keys are for)
      g.globalAlpha *= o.mark === null ? 1 : 0.5;
      g.strokeStyle = TIME_COLORS.selected;
      g.lineWidth = 2;
      box(g, x0 + 1.5, y + 3, x1 - 1.5, h - 2, 4);
      g.stroke();
    }
    g.restore();
  }
  paintFilmFades(g, m, film, y + 2, h, o);
  for (const s of film.shots) if (s.ending) paintEnding(g, m, s, y + 2, h);
  for (const s of film.shots)
    if (s.transition) paintTransition(g, m, s, y + height - TRANSITION_H - 3, o.transition === s.shot.id);
}

/** The marks a shot's camera goes through: a diamond where it is there, and a line for its way. */
function paintMarks(
  g: CanvasRenderingContext2D,
  m: TimeMap,
  s: FilmShot,
  y: number,
  on: boolean,
  o: ShotPaint,
): void {
  const places = markPlaces(s, o.moved);
  const [x0, x1] = [m.toX(s.start), m.toX(s.start + s.length)];
  const cy = y + MARKS_H / 2;
  g.fillStyle = 'rgba(12,15,21,0.58)';
  g.fillRect(x0, y, x1 - x0, MARKS_H);
  const r = 5;
  for (const [i, { mark, leaves, there }] of places.entries()) {
    const x = mark === 1 ? x0 + 1 : m.toX(there);
    const from = m.toX(leaves);
    if (x < -40 || Math.min(from, x) > m.width + 10) continue;
    const chosen = on && o.mark === mark;
    const over = o.hover === markId(s.shot.id, mark);
    const color = chosen ? TIME_COLORS.selected : over ? '#ffffff' : TIME_COLORS.key;
    g.strokeStyle = color;
    g.fillStyle = color;
    if (mark > 1 && x - from > r) {
      g.globalAlpha *= 0.8;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(from, cy);
      g.lineTo(x - r, cy);
      // where the camera sets off
      g.moveTo(from + 0.5, cy - 3.5);
      g.lineTo(from + 0.5, cy + 3.5);
      g.stroke();
      g.globalAlpha /= 0.8;
    }
    g.beginPath();
    g.moveTo(x, cy - r);
    g.lineTo(x + r, cy);
    g.lineTo(x, cy + r);
    // half of it at the shot's beginning
    if (mark > 1) g.lineTo(x - r, cy);
    g.closePath();
    g.fill();
    g.strokeStyle = TIME_COLORS.keyEdge;
    g.lineWidth = 1;
    g.stroke();
    // its number, where the next way leaves room for it
    const next = places[i + 1];
    const room = (next ? m.toX(next.leaves) : x1) - x - r;
    g.font = SMALL;
    const name = String(mark);
    if (room > g.measureText(name).width + 7) {
      g.fillStyle = color;
      g.fillText(name, x + r + 3, cy + 0.5);
    }
  }
}

function paintGap(g: CanvasRenderingContext2D, m: TimeMap, s: FilmShot, y: number, h: number): void {
  const at = span(m, s.start - s.gap, s.gap);
  if (!at) return;
  const [x0, x1] = at;
  g.strokeStyle = GAP_LINE;
  g.lineWidth = 1;
  g.setLineDash([4, 3]);
  box(g, x0 + 1.5, y + 0.5, x1 - 1.5, h - 1, 3);
  g.stroke();
  g.setLineDash([]);
  g.font = SMALL;
  g.fillStyle = '#8a8a8a';
  const label = `gap ${s.gap}`;
  if (x1 - x0 > g.measureText(label).width + 8) g.fillText(label, Math.max(4, x0 + 5), y + h / 2);
}

function paintTransition(g: CanvasRenderingContext2D, m: TimeMap, s: FilmShot, y: number, on: boolean): void {
  const t = s.transition!;
  // across a gap, and at the film's beginning, only the half on this side is this shot's
  const half = t.length / 2;
  const x = m.toX(s.start);
  const w = Math.max(5, half * m.view.ppf);
  if (x + w < 0 || x - w > m.width) return;
  g.fillStyle = on ? '#ffd874' : TRANSITION_COLOR;
  g.strokeStyle = 'rgba(0,0,0,0.55)';
  g.lineWidth = 1;
  box(g, x - w, y, x + w, TRANSITION_H, 4);
  g.fill();
  g.stroke();
  // one picture goes as the other comes
  g.strokeStyle = 'rgba(30,22,0,0.6)';
  g.beginPath();
  g.moveTo(x - w + 2, y + TRANSITION_H - 2);
  g.lineTo(x + w - 2, y + 2);
  g.stroke();
  g.font = SMALL;
  const name = t.type.charAt(0) + t.type.slice(1).toLowerCase();
  const tw = g.measureText(name).width;
  if (2 * w > tw + 12) {
    g.fillStyle = on ? '#ffd874' : TRANSITION_COLOR;
    g.fillRect(x - tw / 2 - 3, y + 2, tw + 6, TRANSITION_H - 4);
    g.fillStyle = '#2a2000';
    g.fillText(name, x - tw / 2, y + TRANSITION_H / 2 + 0.5);
  }
}

/** The last frames of a shot that go into a colour by themselves. */
function paintEnding(g: CanvasRenderingContext2D, m: TimeMap, s: FilmShot, y: number, h: number): void {
  const { length, color, type } = s.ending!;
  const end = s.start + s.length;
  const at = span(m, end - length, length);
  if (!at) return;
  const [x0, x1] = [m.toX(end - length), m.toX(end)];
  const top = y + SHOT_BAR;
  const [r, green, b] = color.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
  g.fillStyle = `rgba(${r},${green},${b},0.72)`;
  triangle(g, x1, top, x0, top, x1, y + h);
  g.strokeStyle = TRANSITION_COLOR;
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(x0, top);
  g.lineTo(x1, y + h);
  g.stroke();
  g.font = SMALL;
  const name = type === 'IRIS' ? 'Circle' : type === 'WIPE' ? 'Wipe' : 'Fade';
  const w = g.measureText(name).width;
  if (x1 - x0 < w + 12) return;
  g.fillStyle = TRANSITION_COLOR;
  box(g, x1 - w - 10, top + 3, x1 - 3, 14, 3);
  g.fill();
  g.fillStyle = '#2a2000';
  g.fillText(name, x1 - w - 6, top + 10.5);
}

function paintFilmFades(
  g: CanvasRenderingContext2D,
  m: TimeMap,
  film: FilmTimeline,
  y: number,
  h: number,
  o: ShotPaint,
): void {
  const first = film.shots[0];
  const last = film.shots[film.shots.length - 1];
  if (!first) return;
  const x0 = m.toX(first.start);
  const x1 = m.toX(last.start + last.length);
  const a = x0 + o.fades.fade_in * m.view.ppf;
  const b = x1 - o.fades.fade_out * m.view.ppf;
  // the name of the shot stays readable
  const top = y + SHOT_BAR;
  g.fillStyle = 'rgba(0,0,0,0.6)';
  if (a > x0) triangle(g, x0, top, a, top, x0, y + h);
  if (b < x1) triangle(g, x1, top, b, top, x1, y + h);
  if (m.view.ppf * last.length > 24) {
    dot(g, a, y + 5, o.hover === 'fade_in');
    dot(g, b, y + 5, o.hover === 'fade_out');
  }
}

function triangle(g: CanvasRenderingContext2D, ...p: number[]): void {
  g.beginPath();
  g.moveTo(p[0], p[1]);
  g.lineTo(p[2], p[3]);
  g.lineTo(p[4], p[5]);
  g.closePath();
  g.fill();
}

function dot(g: CanvasRenderingContext2D, x: number, y: number, big: boolean): void {
  g.beginPath();
  g.arc(x, y, big ? 5 : 3.5, 0, Math.PI * 2);
  g.fillStyle = '#f2f2f2';
  g.fill();
  g.strokeStyle = 'rgba(0,0,0,0.6)';
  g.lineWidth = 1;
  g.stroke();
}

export interface StripPaint {
  chosen: ReadonlySet<string>;
  /** The strip under the pointer: its handles show. */
  hover: string | null;
  fps: number;
  peaks(sound: string): Peaks | null;
  picture(strip: StripData): CanvasImageSource | null;
  /** What a clip shows so many frames after its beginning, and how wide that is for its height; null: not yet. */
  clipPicture(strip: StripData, at: number): { image: CanvasImageSource; aspect: number } | null;
}

export function paintStrip(
  g: CanvasRenderingContext2D,
  m: TimeMap,
  f: FilmStrip,
  row: Pick<EditRow, 'height'>,
  y: number,
  o: StripPaint,
): void {
  const at = span(m, f.start, f.length);
  if (!at) return;
  const [x0, x1] = at;
  const s = f.strip;
  const w = x1 - x0;
  const h = row.height - 4;
  const top = y + 2;
  const on = o.chosen.has(s.id);
  const color = stripColor(s);
  g.save();
  if (s.mute) g.globalAlpha = 0.35;
  if (w < 3) {
    g.fillStyle = on ? TIME_COLORS.selected : color;
    g.fillRect(x0, top, Math.max(1, w - 0.5), h);
    g.restore();
    return;
  }
  const tall = h > 28;
  box(g, x0 + 0.5, top, x1 - 0.5, h, 4);
  g.fillStyle = color;
  g.fill();
  g.save();
  g.clip();
  if (s.type === 'SOUND') {
    g.fillStyle = 'rgba(0,0,0,0.22)';
    g.fillRect(x0, top, w, h);
    paintWave(g, m, f, row, y, o);
  }
  if (s.type === 'COLOR') {
    g.fillStyle = `rgb(${s.color.slice(0, 3).map((v) => Math.round(v * 255))})`;
    g.fillRect(x0 + 4, top + 5, Math.min(14, w - 8), h - 10);
  }
  // what a fade takes away
  const fin = Math.min(w, s.fade_in * m.view.ppf);
  const fout = Math.min(w, s.fade_out * m.view.ppf);
  g.fillStyle = 'rgba(0,0,0,0.45)';
  if (fin > 0) triangle(g, x0, top, x0 + fin, top, x0, top + h);
  if (fout > 0 && Number.isFinite(f.length)) triangle(g, x1, top, x1 - fout, top, x1, top + h);
  g.restore();

  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.font = s.type === 'SOUND' ? SMALL : FONT;
  let tx = Math.max(4, x0 + 6);
  if (s.type === 'COLOR') tx += 16;
  if (s.type === 'CLIP' && w > 30) tx = paintClip(g, m, f, x0, x1, top + 2, h - 4, o.clipPicture) ?? tx;
  const picture = s.type === 'IMAGE' && w > 30 ? o.picture(s) : null;
  if (picture) {
    g.drawImage(picture, x0 + 3, top + 2, (h - 4) * 1.5, h - 4);
    tx = Math.max(tx, x0 + (h - 4) * 1.5 + 8);
  }
  const words =
    s.type === 'TITLE' || s.type === 'SUBTITLE' ? s.text.replace(/\{[^}]*\}|\s+/g, ' ').trim() : s.name;
  const label = fit(g, words || s.name, Math.min(x1, m.width) - tx - 5);
  if (label) {
    const ty = tall ? top + 7.5 : top + h / 2 + 0.5;
    if (s.type === 'SOUND') {
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(18,20,24,0.75)';
      g.strokeText(label, tx, ty);
    }
    g.fillStyle = '#fff';
    g.fillText(label, tx, ty);
  }
  if (s.lock) {
    g.font = SMALL;
    g.fillText('locked', x1 - 38, top + h - 7);
  }
  if (on) {
    g.strokeStyle = TIME_COLORS.selected;
    g.lineWidth = 2;
    box(g, x0 + 1.5, top + 1, x1 - 1.5, h - 2, 4);
    g.stroke();
  }
  if ((on || o.hover === s.id) && w > 30 && !s.lock) {
    dot(g, x0 + Math.max(4, fin), top + 5, o.hover === s.id);
    if (Number.isFinite(f.length)) dot(g, x1 - Math.max(4, fout), top + 5, o.hover === s.id);
  }
  g.restore();
}

/** Small pictures at the beginning and the end of a clip, as far as there is room; where its name begins. */
function paintClip(
  g: CanvasRenderingContext2D,
  m: TimeMap,
  f: FilmStrip,
  x0: number,
  x1: number,
  y: number,
  h: number,
  of: (strip: StripData, at: number) => { image: CanvasImageSource; aspect: number } | null,
): number | null {
  const first = of(f.strip, 0);
  if (!first) return null;
  const w = h * Math.min(2.4, Math.max(0.5, first.aspect));
  if (x1 - x0 < w + 8) return null;
  g.drawImage(first.image, x0 + 3, y, w, h);
  if (Number.isFinite(f.length) && x1 - x0 > 3 * w + 40 && x1 - w - 3 < m.width) {
    const last = of(f.strip, Math.max(0, Math.round(f.length) - 1));
    if (last) g.drawImage(last.image, x1 - w - 3, y, w, h);
  }
  return Math.max(4, x0 + w + 8);
}

/** The waveform as it will be heard: with the strip's level, its changes and its fades. */
function paintWave(
  g: CanvasRenderingContext2D,
  m: TimeMap,
  f: FilmStrip,
  row: Pick<EditRow, 'height'>,
  y: number,
  o: StripPaint,
): void {
  const s = f.strip;
  const peaks = s.sound ? o.peaks(s.sound) : null;
  const from = Math.max(0, Math.floor(m.toX(f.start)));
  const to = Math.min(m.width, Math.ceil(Number.isFinite(f.length) ? m.toX(f.start + f.length) : m.width));
  const mid = y + row.height / 2 + 2;
  const half = row.height / 2 - 5;
  const step = 1 / m.view.ppf;
  if (peaks?.top.length) {
    const n = peaks.top.length;
    const perFrame = (s.speed / o.fps) * peaks.rate;
    const begin = s.offset * peaks.rate;
    const tops = new Path2D();
    const bodies = new Path2D();
    const flat = s.envelope.length ? null : dbToGain(s.gain_db);
    for (let x = from; x < to; x++) {
      const frame = m.toFrame(x) - f.start;
      if (frame < 0) continue;
      const a = begin + frame * perFrame;
      const b = Math.max(a + 1, a + step * perFrame);
      let top = 0;
      let body = 0;
      // (never more columns than the sound has)
      for (let i = Math.floor(a), k = 0; i < b && k < n; i++, k++) {
        const j = s.loop ? i % n : i;
        if (j >= n) break;
        if (peaks.top[j] > top) top = peaks.top[j];
        if (peaks.body[j] > body) body = peaks.body[j];
      }
      if (!top) continue;
      let gain = flat ?? dbToGain(s.gain_db + envelopeAt(s.envelope, frame));
      if (s.fade_in > 0) gain *= Math.min(1, frame / s.fade_in);
      if (s.fade_out > 0 && Number.isFinite(f.length))
        gain *= Math.min(1, Math.max(0, f.length - frame) / s.fade_out);
      // quiet sounds stay to be seen: the root of the level
      const ht = Math.min(half, Math.sqrt((top / 255) * gain) * half);
      const hb = Math.min(half, Math.sqrt((body / 255) * gain) * half);
      if (ht > 0.4) tops.rect(x, mid - ht, 1, 2 * ht);
      if (hb > 0.4) bodies.rect(x, mid - hb, 1, 2 * hb);
    }
    g.fillStyle = 'rgba(255,255,255,0.30)';
    g.fill(tops);
    g.fillStyle = 'rgba(255,255,255,0.5)';
    g.fill(bodies);
  }
  if (row.height < 30 || (to - from < 30 && s.envelope.length === 0)) return;
  // the level: a line to drag, with its points
  g.strokeStyle = 'rgba(255,214,120,0.85)';
  g.lineWidth = 1.25;
  g.beginPath();
  const yOf = (db: number) => y + levelY(row, s.gain_db + db);
  if (!s.envelope.length) {
    g.moveTo(from, yOf(0));
    g.lineTo(to, yOf(0));
    g.stroke();
    return;
  }
  const xOf = (frame: number) => m.toX(f.start + frame);
  g.moveTo(from, yOf(s.envelope[0][1]));
  for (const [frame, db] of s.envelope) g.lineTo(Math.max(from, xOf(frame)), yOf(db));
  g.lineTo(to, yOf(s.envelope[s.envelope.length - 1][1]));
  g.stroke();
  g.fillStyle = '#ffd678';
  for (const [frame, db] of s.envelope) {
    const x = xOf(frame);
    if (x < -5 || x > m.width + 5) continue;
    g.beginPath();
    g.arc(x, yOf(db), 3.5, 0, Math.PI * 2);
    g.fill();
  }
}
