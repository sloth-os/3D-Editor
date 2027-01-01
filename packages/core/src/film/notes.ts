import type { NoteStroke, ReviewNote } from '../doc/film-types';
import type { FilmImage } from './compose';
import { drawLabel } from './label';
import type { FilmTimeline } from './timeline';

/*
 * The notes of a review in the film's order, and what was drawn for them, laid over a picture of the film: for
 * somebody who works through the notes and sees them in pictures alone.
 */

export interface FilmNote {
  shot: { id: string; name: string };
  note: ReviewNote;
  /** The film frame it stands at: that of its shot's beginning when it is about the whole shot. */
  frame: number;
  /** Its number among the open notes of the film, from 1; null when it is resolved. */
  number: number | null;
}

/** All notes of the shots in the film, in its order; those of the whole shot before those of its frames. */
export function filmNotes(film: FilmTimeline): FilmNote[] {
  const out: FilmNote[] = [];
  let open = 0;
  for (const x of film.shots) {
    const notes = x.film.notes.map((note) => ({
      shot: { id: x.shot.id, name: x.shot.name },
      note,
      // (a shot cut shorter after the note was written)
      frame: x.start + Math.min(note.frame ?? 0, Math.max(0, x.length - 1)),
    }));
    notes.sort((a, b) => (a.note.frame ?? -1) - (b.note.frame ?? -1));
    for (const n of notes) out.push({ ...n, number: n.note.resolved ? null : ++open });
  }
  return out;
}

/** How far a note is: to do, done and waiting for a look of whoever decides, or settled. */
export type NoteState = 'TO_DO' | 'DONE' | 'SETTLED';

export const noteState = (n: Pick<ReviewNote, 'resolved' | 'done'>): NoteState =>
  n.resolved ? 'SETTLED' : n.done ? 'DONE' : 'TO_DO';

/** Which open notes are meant: all of them, those to do, or those that are done and wait for a look. */
export type OpenNotes = boolean | Exclude<NoteState, 'SETTLED'>;

/** Whether an open note is one of those meant. */
export const noteMeant = (n: FilmNote, which: OpenNotes): boolean =>
  n.number !== null && (which === true || which === noteState(n.note));

/** What was drawn for a note: how many lines, and the part of the picture they lie in, in shares of it. */
export interface NoteDrawn {
  lines: number;
  /** Left, top, right, bottom. */
  box: [number, number, number, number];
  /** The same in words: "upper left", "middle". */
  where: string;
}

const share = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;

/** Where on its picture something was drawn for a note; null: nothing was. */
export function noteDrawn(note: Pick<ReviewNote, 'drawing'>): NoteDrawn | null {
  const lines = note.drawing?.filter((d) => d.points.length >= 2) ?? [];
  if (!lines.length) return null;
  const box: NoteDrawn['box'] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { points } of lines)
    for (let i = 0; i + 1 < points.length; i += 2) {
      box[0] = Math.min(box[0], points[i]!);
      box[1] = Math.min(box[1], points[i + 1]!);
      box[2] = Math.max(box[2], points[i]!);
      box[3] = Math.max(box[3], points[i + 1]!);
    }
  const third = (a: number, b: number, words: readonly [string, string, string]): string =>
    words[Math.min(2, Math.max(0, Math.floor(((a + b) / 2) * 3)))]!;
  const down = third(box[1], box[3], ['upper', '', 'lower']);
  const across = third(box[0], box[2], ['left', '', 'right']);
  const where = [down, across].filter(Boolean).join(' ') + (down && !across ? ' middle' : '') || 'middle';
  return { lines: lines.length, box: box.map(share) as NoteDrawn['box'], where };
}

/** So many of the last answers to a note are told. */
const ANSWERS_TOLD = 4;
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * A note in words: its number, who says what to whom, where something is drawn for it, what was answered, and
 * whether somebody has done it.
 */
export function noteWords(n: FilmNote): string {
  const { note } = n;
  const drawn = noteDrawn(note);
  const text = oneLine(note.text);
  const answers = note.answers ?? [];
  const before = answers.length - ANSWERS_TOLD;
  return (
    `note ${n.number ?? '(settled)'}${note.author ? `, ${note.author}` : ''}${note.for ? ` for ${note.for}` : ''}: ` +
    (text ? `"${text}"` : 'a drawing') +
    (drawn ? ` (drawn ${drawn.where === 'middle' ? 'in the middle' : `at the ${drawn.where}`})` : '') +
    (before > 0 ? `; ${before} earlier ${before > 1 ? 'answers' : 'answer'}` : '') +
    answers
      .slice(-ANSWERS_TOLD)
      .map((a) => `; ${a.author || 'answer'}: "${oneLine(a.text)}"`)
      .join('') +
    (note.done && !note.resolved ? `; done${note.done.by ? ` by ${note.done.by}` : ''}, to be looked at` : '')
  );
}

// ---------------------------------------------------------------------------- drawing

const rgbOf = (hex: string): [number, number, number] => {
  const v = /^#[0-9a-f]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : 0xff4040;
  return [(v >> 16) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};

/** Lines thinner than this many pixels are gone in a small picture. */
const THIN = 1.6;

/**
 * A drawn line with round ends. Each of its pieces is looked at in its own surroundings alone, and the whole line
 * covers a pixel once: a hand draws hundreds of points, and back over its own line.
 */
function strokeNote(into: FilmImage, stroke: NoteStroke): void {
  const { width: W, height: H, data } = into;
  const r = Math.max(THIN, stroke.width * H) / 2;
  const n = stroke.points.length >> 1;
  const xs = Array.from({ length: n }, (_, i) => stroke.points[2 * i]! * W);
  const ys = Array.from({ length: n }, (_, i) => stroke.points[2 * i + 1]! * H);
  const clip = (v: number, most: number): number => Math.min(most, Math.max(0, v));
  const x0 = clip(Math.floor(Math.min(...xs) - r - 1), W);
  const y0 = clip(Math.floor(Math.min(...ys) - r - 1), H);
  const x1 = clip(Math.ceil(Math.max(...xs) + r + 1), W);
  const y1 = clip(Math.ceil(Math.max(...ys) + r + 1), H);
  const w = x1 - x0;
  if (w <= 0 || y1 <= y0) return;
  const cover = new Uint8Array(w * (y1 - y0));
  for (let i = 0; i < Math.max(1, n - 1); i++) {
    const [ax, ay] = [xs[i]!, ys[i]!];
    const [bx, by] = [xs[Math.min(n - 1, i + 1)]!, ys[Math.min(n - 1, i + 1)]!];
    const [dx, dy] = [bx - ax, by - ay];
    const long = dx * dx + dy * dy;
    const to = Math.min(y1, Math.ceil(Math.max(ay, by) + r + 1));
    // in a row only the pixels beside the line: one right across the picture has few of its box
    const beside = dy ? ((r + 1) * Math.sqrt(long)) / Math.abs(dy) : Infinity;
    for (let y = Math.max(y0, Math.floor(Math.min(ay, by) - r - 1)); y < to; y++) {
      const py = y + 0.5 - ay;
      const on = dy ? ax + (py * dx) / dy : ax;
      const left = Math.max(x0, Math.floor(Math.max(Math.min(ax, bx) - r - 1, on - beside)));
      const right = Math.min(x1, Math.ceil(Math.min(Math.max(ax, bx) + r + 1, on + beside)));
      for (let x = left; x < right; x++) {
        const px = x + 0.5 - ax;
        const t = long ? Math.min(1, Math.max(0, (px * dx + py * dy) / long)) : 0;
        const d = Math.sqrt((px - t * dx) ** 2 + (py - t * dy) ** 2);
        const c = Math.round(Math.min(1, Math.max(0, r + 0.5 - d)) * 255);
        const k = (y - y0) * w + x - x0;
        if (c > cover[k]!) cover[k] = c;
      }
    }
  }
  const color = rgbOf(stroke.color).map((v) => v * 255);
  for (let k = 0; k < cover.length; k++) {
    if (!cover[k]) continue;
    const q = (((k / w) | 0) + y0) * W * 4 + ((k % w) + x0) * 4;
    const a = cover[k]! / 255;
    for (let c = 0; c < 3; c++) data[q + c] = Math.round(data[q + c]! + (color[c]! - data[q + c]!) * a);
  }
}

/** Lays the lines of notes over a picture of the film, each with the number of its note. */
export function drawNotes(into: FilmImage, notes: readonly FilmNote[]): void {
  const { width: W, height: H } = into;
  const size = Math.round(Math.max(13, H * 0.05));
  const taken: { x: number; y: number }[] = [];
  for (const { note, number } of notes) {
    for (const d of note.drawing ?? []) strokeNote(into, d);
    if (number === null) continue;
    const text = String(number);
    const w = Math.round(size * (0.55 + 0.45 * text.length));
    const drawn = noteDrawn(note);
    // at the lines, or in the corner for what is about the whole picture; never on another number
    const at = drawn ? { x: drawn.box[0] * W - w, y: drawn.box[1] * H - size } : { x: size / 3, y: size / 3 };
    const x = Math.round(Math.min(W - w, Math.max(0, at.x)));
    let y = Math.round(Math.min(H - size, Math.max(0, at.y)));
    while (taken.some((t) => Math.abs(t.x - x) < w && Math.abs(t.y - y) < size) && y + 2 * size <= H)
      y += size;
    taken.push({ x, y });
    const [red, green, blue] = rgbOf(note.drawing?.[0]?.color ?? '#ffd24a');
    const ink = red * 0.3 + green * 0.6 + blue * 0.1 > 0.5 ? 0.05 : 1;
    fillBox(into, x, y, w, size, [red, green, blue]);
    drawLabel(into, text, { x, y, w, h: size }, { align: 'CENTER', color: [ink, ink, ink], size: 0.8 });
  }
}

function fillBox(into: FilmImage, x: number, y: number, w: number, h: number, c: readonly number[]): void {
  const row = new Uint8ClampedArray(w * 4);
  for (let i = 0; i < w; i++) row.set([c[0]! * 255, c[1]! * 255, c[2]! * 255, 255], i * 4);
  for (let r = Math.max(0, y); r < Math.min(into.height, y + h); r++)
    into.data.set(row.subarray(0, Math.min(w, into.width - x) * 4), (r * into.width + x) * 4);
}
