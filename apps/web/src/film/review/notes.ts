import type { FilmTimeline, NoteStroke, ReviewNote, SceneDoc } from '@3d-editor/core';

/* The notes of a review in the film's order, and the lines drawn over the picture for one. */

export interface FilmNote {
  shot: { id: string; name: string };
  note: ReviewNote;
  /** The film frame it stands at: that of its shot's beginning when it is about the whole shot. */
  frame: number;
}

/** All notes of the shots in the film, in its order; those of the whole shot before those of its frames. */
export function filmNotes(doc: SceneDoc, film: FilmTimeline): FilmNote[] {
  const out: FilmNote[] = [];
  for (const x of film.shots) {
    const notes = doc.getShotFilm(x.shot.id).notes.map((note) => ({
      shot: { id: x.shot.id, name: x.shot.name },
      note,
      // (a shot cut shorter after the note was written)
      frame: x.start + Math.min(note.frame ?? 0, Math.max(0, x.length - 1)),
    }));
    out.push(...notes.sort((a, b) => (a.note.frame ?? -1) - (b.note.frame ?? -1)));
  }
  return out;
}

/** Decimals that are kept: a four thousandth of the picture is finer than any pen. */
const round = (v: number) => Math.round(v * 1e4) / 1e4;

/** Farther from a straight line than this (share of the picture's height), a point is kept. */
const BEND = 0.0016;
/** Numbers a stroke may have (film.note_set). */
const MOST = 2000;

/**
 * A drawn line with as few points as it needs to look the same. `aspect`: width / height of the picture,
 * since x and y are shares of different lengths.
 */
export function thinStroke(points: readonly number[], aspect: number): number[] {
  const n = points.length / 2;
  if (n < 3) return points.map(round);
  const keep = new Uint8Array(n);
  for (let bend = BEND; ; bend *= 1.6) {
    keep.fill(0);
    keep[0] = keep[n - 1] = 1;
    const todo: [number, number][] = [[0, n - 1]];
    while (todo.length) {
      const [a, b] = todo.pop()!;
      const [ax, ay] = [points[2 * a] * aspect, points[2 * a + 1]];
      const [dx, dy] = [points[2 * b] * aspect - ax, points[2 * b + 1] - ay];
      const long = dx * dx + dy * dy;
      let far = bend * bend;
      let at = -1;
      for (let i = a + 1; i < b; i++) {
        const [px, py] = [points[2 * i] * aspect - ax, points[2 * i + 1] - ay];
        const t = long ? Math.max(0, Math.min(1, (px * dx + py * dy) / long)) : 0;
        const d = (px - t * dx) ** 2 + (py - t * dy) ** 2;
        if (d > far) [far, at] = [d, i];
      }
      if (at > 0) {
        keep[at] = 1;
        todo.push([a, at], [at, b]);
      }
    }
    const out = points.filter((_, i) => keep[i >> 1]).map(round);
    if (out.length <= MOST) return out;
  }
}

/** The path of a stroke in a box `w` × `h`, round through its points (an SVG path). */
export function strokePath({ points }: Pick<NoteStroke, 'points'>, w: number, h: number): string {
  const x = (i: number) => (points[2 * i] * w).toFixed(1);
  const y = (i: number) => (points[2 * i + 1] * h).toFixed(1);
  const n = points.length / 2;
  if (n < 1) return '';
  // (a dot is a line of no length with round ends)
  if (n === 1) return `M${x(0)} ${y(0)}h0.01`;
  let d = `M${x(0)} ${y(0)}`;
  for (let i = 1; i < n - 1; i++) {
    const mx = ((points[2 * i] + points[2 * i + 2]) / 2) * w;
    const my = ((points[2 * i + 1] + points[2 * i + 3]) / 2) * h;
    d += `Q${x(i)} ${y(i)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  return `${d}L${x(n - 1)} ${y(n - 1)}`;
}
