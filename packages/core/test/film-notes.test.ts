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
let no: FilmEditor['no'];

beforeEach(() => {
  ({ doc, ok, no } = filmEditor());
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

  it('are for somebody, answered, done by one and settled by another', () => {
    const id = note('1-010', 'Nearer to the door', { author: 'Ana', for: 'staging', frame: 4 });
    const other = note('1-020', 'Slower', { author: 'Ana' });
    const answer = (more: object) =>
      ok('film.note_answer', { shot: '1-010', note: id, ...more }) as { state: string; note: object };
    expect(noteWords(notes()[0]!)).toBe('note 1, Ana for staging: "Nearer to the door"');
    expect(answer({ text: 'How near?', author: 'Ben' }).state).toBe('TO_DO');
    expect(answer({ text: 'At arm\u2019s length', author: 'Ana' }).state).toBe('TO_DO');
    expect(answer({ text: 'She stands 40 cm nearer', author: 'Ben', done: true }).state).toBe('DONE');
    const said =
      'note 1, Ana for staging: "Nearer to the door"; Ben: "How near?"; Ana: "At arm\u2019s length"; ' +
      'Ben: "She stands 40 cm nearer"; done by Ben, to be looked at';
    expect(noteWords(notes()[0]!)).toBe(said);
    const film = ok('film.describe', {}) as { text: string; shots: { notes?: object[] }[] };
    expect(film.text).toMatch(
      /to do [^\n]*:\n[^\n]*note 2, Ana: "Slower", id \S+\n\nNotes that are done[^\n]*:\n[^\n]*note 1/,
    );
    expect(film.shots[0]!.notes).toMatchObject([
      { for: 'staging', done_by: 'Ben', answers: [{ author: 'Ben', text: 'How near?' }, {}, {}] },
    ]);
    const open = () =>
      (
        ok('film.check', { continuity: false }) as {
          findings: { code: string; message: string; fix: string }[];
        }
      ).findings
        .filter((f) => f.code === 'notes_open')
        .map((f) => `${f.message} | ${f.fix}`);
    expect(open()).toEqual([
      expect.stringMatching(
        /^Shot 1-010, note of Ana for staging: .*; done by Ben \| Look whether it is good/,
      ),
      expect.stringMatching(/^Shot 1-020, note of Ana: .*\| Do what it asks for, then film\.note_answer/),
    ]);
    // somebody who works sees what is to do, somebody who decides what was done
    const seen = (which: true | 'TO_DO' | 'DONE') =>
      filmLooks(doc, { notes: which }).looks.map((l) => l.frame);
    expect([seen(true), seen('TO_DO'), seen('DONE')]).toEqual([[4, 48], [48], [4]]);

    // not good yet, done once more, settled; opened again it is to do
    expect(answer({ text: 'Still too far', author: 'Ana', done: false }).state).toBe('TO_DO');
    expect(answer({ done: true }).note).toMatchObject({ done: { by: '' } });
    ok('film.note_set', { shot: '1-010', note: id, resolved: true });
    expect(open()).toHaveLength(1);
    expect(noteWords(notes()[0]!)).not.toContain('looked at');
    ok('film.note_set', { shot: '1-010', note: id, resolved: false });
    expect(notes()[0]!.note).not.toHaveProperty('done');
    // what it says is another thing now: what was done does not count
    answer({ done: true });
    ok('film.note_set', { shot: '1-010', note: id, for: '', frame: 6 });
    expect(notes()[0]!.note).toHaveProperty('done');
    expect(notes()[0]!.note).not.toHaveProperty('for');
    ok('film.note_set', { shot: '1-010', note: id, text: 'Nearer, and to the left' });
    expect(notes()[0]!.note).not.toHaveProperty('done');

    expect(no('film.note_answer', { shot: '1-010', note: other, text: 'Yes' })).toMatch(/has no note/);
    expect(no('film.note_answer', { shot: '1-020', note: other })).toMatch(/Give text, done, or both/);
    for (let i = 0; i < 50; i++) ok('film.note_answer', { shot: '1-020', note: other, text: `${i}` });
    expect(no('film.note_answer', { shot: '1-020', note: other, text: '50' })).toMatch(/at most 50 answers/);
    expect(noteWords(notes()[1]!)).toBe(
      'note 2, Ana: "Slower"; 46 earlier answers; answer: "46"; answer: "47"; answer: "48"; answer: "49"',
    );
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
