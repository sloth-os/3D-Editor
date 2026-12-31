import { describe, expect, it } from 'vitest';
import { filmPacing, filmTimeline, getShots, paceNumbers, reordered } from '../src/index';
import { filmEditor, undoManager } from './film-script-fixture';

/** Shots of so many frames one after the other, two scenes. */
function cut(lengths: number[], second = lengths.length) {
  const e = filmEditor();
  let at = 1;
  lengths.forEach((n, i) => {
    const name = String((i + 1) * 10).padStart(3, '0');
    e.ok('desk.shot_add', { name, frame_start: at, frame_end: at + n - 1 });
    e.ok('film.shot', { shot: name, scene: i < second ? '1' : '2' });
    at += n;
  });
  return e;
}
const names = (e: ReturnType<typeof cut>) => getShots(e.doc).map((s) => s.name);

describe('pacing', () => {
  it('tells how fast the film is cut and where it stands still', () => {
    expect(paceNumbers([1, 2, 3])).toMatchObject({ shots: 3, mean: 2, median: 2 });
    const e = cut([72, 72, 72, 72, 72, 72, 480]);
    // a shot of the script in which nobody says or does anything
    const last = getShots(e.doc)[6];
    e.ok('desk.shot_update', { shot: '070', framing: 'medium' });
    e.doc.updateShotFilm(last.id, {
      plan: { purpose: 'REACTION', who: [], what: '', text: '', lines: [] },
    });
    const r = e.ok('film.pacing');
    expect(r.film.shots).toBe(7);
    expect(r.shot_seconds[6]).toEqual(['070', 20]);
    const codes = r.hints.map((h: { code: string }) => h.code);
    expect(codes).toContain('even_beat');
    expect(codes).toContain('long_and_empty');
    for (const h of filmPacing(e.doc).hints) expect(h.do?.operator ?? 'film.shot_time').toMatch(/^film\./);
    expect(filmEditor().no('film.pacing')).toMatch(/no shots/);
  });
});

describe('film.reorder', () => {
  it('puts shots and scenes at another place', () => {
    expect(reordered(['a', 'b', 'c', 'd'], new Set(['a', 'c']), { after: 'd' })).toEqual([
      'b',
      'd',
      'a',
      'c',
    ]);
    const e = cut([24, 48, 24, 48], 2);
    const undo = undoManager(e.doc);
    e.ok('film.reorder', { scene: '2', before: '1' });
    expect(names(e)).toEqual(['030', '040', '010', '020']);
    e.ok('film.reorder', { shots: ['010'], after: '030' });
    expect(names(e)).toEqual(['030', '010', '040', '020']);
    expect(filmTimeline(e.doc).length).toBe(144);
    undo.undo();
    undo.undo();
    expect(names(e)).toEqual(['010', '020', '030', '040']);
    expect(e.no('film.reorder', { shots: '010' })).toMatch(/before or after/);
  });

  it('names the music and the sound of a place that lie under other shots than they were made for', () => {
    const e = cut([24, 48, 24, 48], 2);
    e.doc.addSound({ name: 'Hum', duration: 60 } as never);
    const strip = (name: string, bus: string, shot: string, frame_length: number) =>
      e.ok('film.strip_add', { type: 'SOUND', sound: 'Hum', name, bus, shot, frame_length });
    strip('Room', 'AMBIENCE', '010', 72);
    strip('Score', 'MUSIC', '010', 144);
    strip('Step', 'EFFECTS', '030', 10);
    // the last two change places: the room is under the first two still
    const { to_do } = e.ok('film.reorder', { shots: ['040'], before: '030' }) as { to_do: string[] };
    expect(to_do).toHaveLength(1);
    expect(to_do[0]).toMatch(/sound\.score .*Score/);
    const { to_do: both } = e.ok('film.reorder', { scene: '2', before: '020' }) as { to_do: string[] };
    expect(both.join(' ')).toMatch(/Room.*Score/);
  });
});
