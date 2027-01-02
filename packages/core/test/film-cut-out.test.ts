import { describe, expect, it } from 'vitest';
import { filmStrips, filmTimeline, getShots, type SceneDoc } from '../src';
import { HARBOUR, filmEditor, undoManager, type FilmEditor } from './film-script-fixture';

/*
 * Shots that go out of the film (docs/film-editing.md, "Shots that go"): what belongs to their pictures goes with them,
 * the score, the sound of a room, the opening title and the credits stay.
 */

const GULL = 'Grey water. Fishing boats knock against the pier. A gull sits on a post.\n\n';
const END = 'Mila stands up.\n\nMILA\nOtto! OTTO!\n\n';

function film(): FilmEditor {
  const e = filmEditor();
  e.ok('film.script_set', { text: HARBOUR });
  e.ok('film.shots_from_script', { cameras: 'NONE', stage: 'NONE' });
  e.doc.addSound({ name: 'Tune', duration: 90 } as never);
  e.doc.addSound({ name: 'Sea', duration: 300 } as never);
  e.doc.addSound({ name: 'Gull', duration: 1 } as never);
  return e;
}
const shotOf = (doc: SceneDoc, name: string) => filmTimeline(doc).shots.find((s) => s.shot.name === name)!;
const named = (doc: SceneDoc, name: string) => {
  const s = filmStrips(doc, filmTimeline(doc), { muted: true }).find((x) => x.strip.name.startsWith(name));
  return (
    s && { on: getShots(doc).find((x) => x.id === s.strip.shot)?.name, start: s.start, length: s.length }
  );
};
const without = (e: FilmEditor, ...parts: string[]) =>
  e.ok('film.script_set', { text: parts.reduce((t, p) => t.replace(p, ''), e.doc.getScript()) });

/** Music over the film, the sea under scene 1 and a gull on its first picture, title and credits. */
function dressed(): FilmEditor {
  const e = film();
  const scene = filmTimeline(e.doc).shots.filter((s) => s.film.scene === '1');
  const length = scene.reduce((n, s) => n + s.length, 0);
  const on = { type: 'SOUND', shot: '1-010', frame_start: 0 };
  e.ok('film.strip_add', { ...on, name: 'Tune', sound: 'Tune', bus: 'MUSIC' });
  e.ok('film.strip_add', { ...on, name: 'Sea', sound: 'Sea', bus: 'AMBIENCE', frame_length: length });
  e.ok('film.strip_add', { ...on, name: 'Gull', sound: 'Gull', bus: 'EFFECTS', frame_start: 20 });
  e.ok('film.title', { preset: 'OPENING', shot: '1-010', text: 'The Paper Boat' });
  e.ok('film.credits', {});
  e.reports.length = 0;
  return e;
}

describe('shots that go', () => {
  it('film.conform leaves score, sea, opening title, credits and fade in the film', () => {
    const e = dressed();
    const { doc } = e;
    const [was, sea, title, credits] = [
      filmTimeline(doc),
      named(doc, 'Sea')!,
      named(doc, 'Opening')!,
      named(doc, 'Credits')!,
    ];
    const opening = was.shots[0].film.transition;
    expect(opening).toBeTruthy();
    without(e, GULL, END);
    expect(e.ok('film.conform', { remove: true }).went_with_shots).toEqual([
      { strip: 'Gull', shot: '1-010' },
    ]);
    const r = e.ok('film.conform', { apply: true, remove: true });
    const removed = r.scenes.flatMap((s: { removed: string[] }) => s.removed);
    expect(removed).toContain('1-010');
    expect(removed).toContain('3-080');
    expect(r.went_with_shots).toEqual([{ strip: 'Gull', shot: '1-010' }]);
    expect(r.to_do.join()).toMatch(/Tune/);
    const now = filmTimeline(doc);
    const first = now.shots[0];
    const end = now.length - now.tail;
    const last = now.shots[now.shots.length - 1];
    const less = was.shots.filter((s) => s.film.scene === '1' && removed.includes(s.shot.name));
    expect(named(doc, 'Tune')).toEqual({ on: first.shot.name, start: 0, length: 90 * 24 });
    expect(named(doc, 'Sea')).toEqual({
      on: first.shot.name,
      start: 0,
      length: sea.length - less.reduce((n, s) => n + s.length, 0),
    });
    expect(named(doc, 'Opening')).toEqual({ ...title, on: first.shot.name });
    expect(named(doc, 'Credits')).toEqual({ ...credits, on: last.shot.name, start: end });
    expect(now.tail).toBe(was.tail);
    expect(first.film.transition).toEqual(opening);
    expect(named(doc, 'Gull')).toBeUndefined();
  });

  it('desk.shot_remove does the same in one step, and tells it', () => {
    const e = dressed();
    const { doc } = e;
    const undo = undoManager(doc);
    const before = JSON.stringify(doc.toSnapshot());
    const r = e.ok('desk.shot_remove', { shots: ['1-010'] });
    expect(r.removed_strips).toEqual(['Gull']);
    expect(r.passed_on).toHaveLength(3);
    const first = filmTimeline(doc).shots[0].shot.name;
    expect([named(doc, 'Tune')?.on, named(doc, 'Opening')?.on]).toEqual([first, first]);
    expect(doc.listStrips().every((s) => !s.shot || getShots(doc).some((x) => x.id === s.shot))).toBe(true);
    undo.undo();
    expect(JSON.stringify(doc.toSnapshot())).toBe(before);
  });

  it('shortens what lies over a shot in the middle, and moves what comes after it', () => {
    const e = dressed();
    const { doc } = e;
    const [sea, shot, later] = [named(doc, 'Sea')!, shotOf(doc, '1-060'), shotOf(doc, '2-010')];
    e.ok('film.marker_set', { space: 'FILM', frame: later.start + 5, name: 'Here' });
    e.ok('desk.shot_remove', { shots: ['1-060'] });
    expect(named(doc, 'Sea')!.length).toBe(sea.length - shot.length);
    expect(doc.listMarkers().find((m) => m.name === 'Here')!.frame).toBe(later.start + 5 - shot.length);
    expect(named(doc, 'Tune')!.start).toBe(0);
  });

  it('gives a scene that is covered anew what its old shots carried', () => {
    const e = dressed();
    const { doc } = e;
    const [title, credits] = [named(doc, 'Opening')!, named(doc, 'Credits')!];
    e.ok('film.shots_from_script', { replace: true, style: 'LYRICAL', cameras: 'NONE', stage: 'NONE' });
    const now = filmTimeline(doc);
    const scene = now.shots.filter((s) => s.film.scene === '1');
    const end = scene[scene.length - 1].start + scene[scene.length - 1].length;
    expect(named(doc, 'Tune')).toMatchObject({ on: '1-010', start: 0 });
    expect(named(doc, 'Opening')).toEqual(title);
    expect(named(doc, 'Credits')).toMatchObject({ start: now.length - now.tail, length: credits.length });
    expect(end).toBeGreaterThan(0);
  });

  it('a scene in the middle that is covered anew keeps the bed of the whole film over it', () => {
    const e = film();
    const { doc } = e;
    const { length } = filmTimeline(doc);
    const bed = { type: 'SOUND', shot: '1-010', frame_start: 0, name: 'Sea', sound: 'Sea' };
    e.ok('film.strip_add', { ...bed, bus: 'AMBIENCE', frame_length: length });
    e.ok('film.shots_from_script', { scene: '2', replace: true, pace: 2, cameras: 'NONE', stage: 'NONE' });
    const now = filmTimeline(doc);
    expect(now.length).not.toBe(length);
    expect(named(doc, 'Sea')).toEqual({ on: '1-010', start: 0, length: now.length });
  });
});
