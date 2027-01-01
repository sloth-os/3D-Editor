import { beforeEach, describe, expect, it } from 'vitest';
import { filmFrameKey, filmLooks, filmTimeline, lookLine } from '../src';
import type { SceneDoc } from '../src/doc/scene-doc';
import { renderFilmFrame } from '../src/film/frame';
import { drawNotes, filmNotes, noteDrawn, noteWords } from '../src/film/notes';
import { createExportRenderDocument } from '../src/export/document';
import { filmEditor, type FilmEditor } from './film-script-fixture';

/* Review notes for somebody who works through them: in order, in words, in pictures (film/notes.ts). */

let doc: SceneDoc;
let ok: FilmEditor['ok'];

beforeEach(() => {
  ({ doc, ok } = filmEditor());
  [1, 49, 97].forEach((from, i) =>
    ok('desk.shot_add', { name: `1-0${i + 1}0`, frame_start: from, frame_end: from + 47, solve: false }),
  );
});

const note = (shot: string, text: string, more: object = {}): string =>
  (ok('film.note_set', { shot, text, ...more }) as { note: { id: string } }).note.id;
const circle = {
  color: '#ff2020',
  width: 0.01,
  points: Array.from({ length: 41 }, (_, i) => [
    0.25 + 0.1 * Math.cos((i / 20) * Math.PI),
    0.3 + 0.15 * Math.sin((i / 20) * Math.PI),
  ]).flat(),
};
const notes = () => filmNotes(filmTimeline(doc));

describe('the notes of a review', () => {
  it('stand in the order of the film, the open ones numbered', () => {
    note('1-030', 'The last one');
    const settled = note('1-020', 'Done already', { frame: 3, resolved: true });
    note('1-020', 'Later in it', { frame: 30 });
    note('1-020', 'All of it');
    note('1-010', 'After its end', { frame: 400 });
    expect(notes().map((n) => [n.shot.name, n.frame, n.number, n.note.text])).toEqual([
      ['1-010', 47, 1, 'After its end'],
      ['1-020', 48, 2, 'All of it'],
      ['1-020', 51, null, 'Done already'],
      ['1-020', 78, 3, 'Later in it'],
      ['1-030', 96, 4, 'The last one'],
    ]);
    expect(notes()[2]!.note.id).toBe(settled);
  });

  it('are told with where something was drawn', () => {
    note('1-010', 'Too dark\n here', { author: 'Ana', drawing: [circle], frame: 4 });
    note('1-020', 'Slower');
    const [a, b] = notes();
    expect(noteDrawn(a!.note)).toEqual({ lines: 1, box: [0.15, 0.15, 0.35, 0.45], where: 'upper left' });
    expect(noteDrawn(b!.note)).toBeNull();
    expect(noteWords(a!)).toBe('note 1, Ana: "Too dark here" (drawn at the upper left)');
    expect(noteWords(b!)).toBe('note 2: "Slower"');
    const middle = { points: [0.45, 0.5, 0.55, 0.5], color: '#ffffff', width: 0.01 };
    expect(noteDrawn({ drawing: [middle] })!.where).toBe('middle');
    expect(noteDrawn({ drawing: [{ ...middle, points: [0.4, 0.9] }] })!.where).toBe('lower middle');

    const film = ok('film.describe', {}) as { text: string; shots: { notes?: object[] }[] };
    expect(film.text).toContain(`4  00:00:00:04  1-010  ${noteWords(a!)}, id ${a!.note.id}`);
    expect(film.text).toContain('1-020  note 2: "Slower"');
    expect(film.shots[0]!.notes).toEqual([
      {
        id: a!.note.id,
        author: 'Ana',
        text: 'Too dark\n here',
        frame: 4,
        resolved: false,
        number: 1,
        drawn: { lines: 1, box: [0.15, 0.15, 0.35, 0.45], where: 'upper left' },
      },
    ]);
    ok('film.note_set', { shot: '1-010', note: a!.note.id, resolved: true });
    expect((ok('film.describe', {}) as { text: string }).text).toContain('1-020  note 1: "Slower"');
  });

  it('say which pictures to look at', () => {
    note('1-010', 'Here', { frame: 4 });
    note('1-010', 'And here', { frame: 4 });
    note('1-030', 'There', { frame: 10 });
    note('1-020', 'Settled', { resolved: true });
    const all = filmLooks(doc, { notes: true }).looks;
    expect(all.map((l) => [l.frame, l.notes?.map((n) => n.number)])).toEqual([
      [4, [1, 2]],
      [106, [3]],
    ]);
    expect(lookLine(all[0]!, 1)).toMatch(/\[note 1: "Here", id \S+\] \[note 2: "And here", id \S+\]$/);
    expect(filmLooks(doc, { notes: true, shots: ['1-030'] }).looks.map((l) => l.frame)).toEqual([106]);
    expect(filmLooks(doc, { notes: true, shots: ['1-020'] }).looks).toEqual([]);
    expect(filmLooks(doc, { shots: ['1-010'] }).looks[0]).not.toHaveProperty('notes');
  });

  it('lie in the picture of their frame when they are asked for', () => {
    note('1-010', 'Too dark', { frame: 4, drawing: [circle] });
    const entry = createExportRenderDocument(doc);
    const draw = (frame: number, on: boolean) =>
      renderFilmFrame(entry, frame, { width: 320, height: 180, quality: 'draft', notes: on });
    const [plain, drawn, other] = [draw(4, false), draw(4, true), draw(5, true)];
    const red = (p: typeof plain, x: number, y: number) => {
      const q = (Math.round(y * 180) * 320 + Math.round(x * 320)) * 4;
      return p.data[q]! - p.data[q + 1]!;
    };
    // on the line, inside the circle, and its number at the upper left of it
    expect(red(drawn, 0.35, 0.3)).toBeGreaterThan(150);
    expect(red(plain, 0.35, 0.3)).toBeLessThan(30);
    expect(red(drawn, 0.25, 0.3)).toBe(red(plain, 0.25, 0.3));
    expect(red(drawn, 0.145, 0.085)).toBeGreaterThan(150);
    expect(other.data).toEqual(draw(5, false).data);
    // the picture is another one for whoever keeps pictures
    expect(filmFrameKey(doc, 4, { notes: true })).not.toBe(filmFrameKey(doc, 4));
    expect(filmFrameKey(doc, 5, { notes: true })).toBe(filmFrameKey(doc, 5));
  });

  it('with much drawn are drawn quickly, and never outside the picture', () => {
    const wild = {
      color: '#20ff20',
      width: 0.05,
      points: Array.from({ length: 2000 }, (_, i) => (Math.sin(i * 0.37) + 1) * 0.7 - 0.2),
    };
    const into = { width: 1280, height: 720, data: new Uint8ClampedArray(1280 * 720 * 4).fill(255) };
    const many = Array.from({ length: 12 }, (_, i) => ({
      shot: { id: 's', name: 's' },
      frame: 0,
      number: i + 1,
      note: { id: `${i}`, author: '', text: '', frame: 0, resolved: false, created_at: '', drawing: [wild] },
    }));
    const t0 = performance.now();
    drawNotes(into, many);
    expect(performance.now() - t0).toBeLessThan(8000);
    expect(into.data).toHaveLength(1280 * 720 * 4);
  });
});
