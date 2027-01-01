import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  VOICES,
  actionVerbs,
  filmBreakdown,
  parseFountain,
  parseHeading,
  renameInScript,
  scriptBreakdown,
  sceneNumbers,
  scriptLinePlaces,
  scriptScenes,
  speechSeconds,
  verbObject,
} from '../src';
import { HARBOUR, filmEditor, harbourFilm, undoManager } from './film-script-fixture';

const scenes = (text: string) => scriptScenes(parseFountain(text));
const objectOf = (s: string) => {
  const v = actionVerbs(s);
  return v.length ? verbObject(s, v[0]) : null;
};

describe('the scenes of a script', () => {
  it('reads place, area and time of a heading, in several languages', () => {
    expect(parseHeading("INT. OTTO'S SHED - BACK ROOM - NIGHT")).toMatchObject({
      int_ext: 'INT',
      place: "OTTO'S SHED",
      area: 'BACK ROOM',
      time: 'NIGHT',
    });
    expect(scenes('EXT. HAFEN - TAG\n\nMöwen.\n')[0]).toMatchObject({ place: 'HAFEN', daytime: 'DAY' });
  });

  it('counts scenes on from the numbers that stand there', () => {
    expect(sceneNumbers([null, null, null])).toEqual(['1', '2', '3']);
    const n = sceneNumbers(['4', null, '5']);
    expect(n).toEqual(['4', '4A', '5']);
    expect(new Set(sceneNumbers(['1', null, null, '1', null, '2'])).size).toBeGreaterThan(3);
  });

  it('finds who is there, who speaks and what is done', () => {
    const [harbour, shed, last] = scenes(HARBOUR);
    expect(harbour.characters).toEqual(expect.arrayContaining(['MILA', 'OTTO']));
    expect(harbour.lines.map((l) => l.speaker)).toEqual(['OTTO', 'MILA', 'OTTO', 'MILA', 'OTTO']);
    expect(harbour.lines[1]).toMatchObject({ parenthetical: 'without looking up', off: false });
    // CONTINUOUS takes the hour of the scene before
    expect(shed).toMatchObject({ int_ext: 'INT', daytime: 'DAWN' });
    expect(shed.synopsis).toBe('Otto shows her the red boat.');
    expect(last.seconds).toBeGreaterThan(10);
    for (const s of [harbour, shed, last]) expect(HARBOUR.slice(s.from, s.heading_to)).toContain(s.heading);
  });

  it('knows what a verb acts on, and what is no thing', () => {
    expect(objectOf('He looks at the paper boat.')).toBe('the paper boat');
    expect(objectOf('She looks at the toast behind his back.')).toBe('the toast');
    expect(objectOf('She pushes the door open.')).toBe('the door open');
    expect(objectOf('The door slides open.')).toBe('');
    expect(objectOf('He looks at her.')).toBe('');
  });

  it('may begin with somebody who speaks, before any heading', () => {
    const [first, room] = scenes('ANNA\nHello?\n\nINT. ROOM - DAY\n\nBEN sits.\n');
    expect(first).toMatchObject({ heading: '', characters: ['ANNA'] });
    expect(first.lines).toMatchObject([{ speaker: 'ANNA', text: 'Hello?', off: false }]);
    expect(room).toMatchObject({ number: '1', lines: [], characters: ['BEN'] });
  });

  it('has every text on the picture, also where several stand together', () => {
    const texts = (action: string) =>
      scenes(`EXT. YARD - DAY\n\n${action}`)[0].beats.map((b) => [b.text, b.super]);
    expect(texts('ANNA waves.\nSUPER: London\nSUPER: Autumn\n\nBEN sits.')).toEqual([
      ['ANNA waves.', 'London'],
      ['SUPER: Autumn', 'Autumn'],
      ['BEN sits.', ''],
    ]);
    expect(texts('SUPER: London\n\nSUPER: Autumn\n\nBEN sits.')).toEqual([
      ['SUPER: London', 'London'],
      ['SUPER: Autumn', 'Autumn'],
      ['BEN sits.', ''],
    ]);
  });

  it('keeps how somebody is brought in: the age, who they are, what they wear', () => {
    const who = (action: string) =>
      Object.fromEntries(
        scriptBreakdown(parseFountain(`EXT. SQUARE - DAY\n\n${action}`)).cast.map((r) => [
          r.name,
          [r.description, r.kind],
        ]),
      );
    expect(who('TOVE, 8, a girl in a red scarf, walks across the square.')).toEqual({
      TOVE: ['8, a girl in a red scarf', 'child'],
    });
    expect(who('MIRA (10), in an oversized yellow coat, climbs the stairs.')).toEqual({
      MIRA: ['10, in an oversized yellow coat', 'child'],
    });
    expect(
      who('OTTO, a keeper, sits. BEN, in the doorway, waves. ANNA, 30, runs, the lamp in her hand.'),
    ).toEqual({ OTTO: ['a keeper', 'man'], BEN: ['', 'man'], ANNA: ['30', expect.any(String)] });
  });

  it('gives a line the time it takes to say', () => {
    expect(speechSeconds('Go.')).toBeLessThan(1.2);
    const long = 'It can carry anything you can say in one page.';
    expect(speechSeconds(long)).toBeGreaterThan(2);
    expect(speechSeconds(long)).toBeLessThan(4.5);
    expect(speechSeconds(long, 80)).toBeGreaterThan(speechSeconds(long, 160) * 1.5);
  });
});

describe('film.script_set', () => {
  it('replaces a piece, a stretch, or adds at the end, in one undo step each', () => {
    const { doc, ok } = filmEditor();
    const um = undoManager(doc);
    const r = ok('film.script_set', { text: HARBOUR });
    expect(r.scenes.map((s: { number: string }) => s.number)).toEqual(['1', '2', '3']);
    um.stopCapturing();
    const c = ok('film.script_set', { find: 'Go on.', text: 'Go on, little one.' });
    expect(c.changed_scenes).toEqual(['3']);
    expect(doc.getScript()).toContain('Go on, little one.');
    um.undo();
    expect(doc.getScript()).toBe(HARBOUR);
    const at = HARBOUR.indexOf('OTTO (70)');
    ok('film.script_set', { from: at, to: at + 9, text: 'OTTO (72)' });
    expect(doc.getScript()).toBe(HARBOUR.replace('OTTO (70)', 'OTTO (72)'));
    ok('film.script_set', { append: true, text: 'INT. SHED - NIGHT\n\nDark.\n' });
    expect(filmBreakdown(doc).scenes).toHaveLength(4);
  });

  it('says why a piece cannot be replaced', () => {
    const { ok, no, doc } = filmEditor();
    ok('film.script_set', { text: HARBOUR });
    expect(no('film.script_set', { find: 'Go away.', text: 'x' })).toMatch(/has no "Go away\."/);
    expect(no('film.script_set', { find: 'OTTO\n', text: 'x' })).toMatch(/times: give more of it/);
    expect(no('film.script_set', { find: 'a', append: true, text: 'x' })).toMatch(/one of find/);
    expect(no('film.script_set', { to: 5, text: 'x' })).toMatch(/needs from/);
    expect(doc.getScript()).toBe(HARBOUR);
  });

  it('names the shots whose scene is gone', () => {
    const { ok, reports } = harbourFilm();
    ok('film.shots_from_script', { scene: '2', cameras: 'NONE' });
    const r = ok('film.script_set', { find: '#2#', text: '#7#' });
    expect(r.removed_scenes).toEqual(['2']);
    expect(r.shots_without_scene).toContain('2-010');
    expect(reports.join()).toMatch(/belong to scene 2/);
  });
});

describe('the breakdown kept in the film', () => {
  it('numbers the headings, casts the actors of the same name and leaves what is there', () => {
    const { doc, ok, mila, otto } = harbourFilm();
    const f = doc.getFilm();
    expect(f).toMatchObject({ title: 'The Paper Boat', author: 'M. Lindqvist' });
    expect(f.cast.map((r) => [r.name, r.actor])).toEqual([
      ['OTTO', otto],
      ['MILA', mila],
    ]);
    expect(f.cast[0].voice).not.toEqual(f.cast[1].voice);
    expect(doc.getScript()).toContain('EXT. HARBOUR - DAWN #1#');
    ok('film.role', { name: 'Mila', notes: 'Waits for her father.', voice: { pitch: 250 } });
    ok('film.settings', { title: 'Paper' });
    const before = Y.encodeStateAsUpdate(doc.ydoc);
    ok('film.script_breakdown', { apply: true });
    expect(Y.encodeStateAsUpdate(doc.ydoc)).toEqual(before);
  });

  it('gives a role a ready voice by its name, whole or changed in single things', () => {
    const { doc, ok, no } = harbourFilm();
    const voiceOf = (name: string) => doc.getFilm().cast.find((r) => r.name === name)!.voice;
    ok('film.role', { name: 'OTTO', voice: 'OLD_MAN' });
    expect(voiceOf('OTTO')).toEqual(VOICES.OLD_MAN);
    ok('film.role', { name: 'OTTO', voice: { rate: 90 } });
    expect(voiceOf('OTTO')).toEqual({ ...VOICES.OLD_MAN, rate: 90 });
    ok('film.role', { name: 'OTTO', voice: { like: 'GIANT', rough: 0.9 } });
    expect(voiceOf('OTTO')).toEqual({ ...VOICES.GIANT, rough: 0.9 });
    expect(no('film.role', { name: 'OTTO', voice: 'WIZARD' })).toMatch(/voice/);
    expect(voiceOf('OTTO')).toEqual({ ...VOICES.GIANT, rough: 0.9 });
  });

  it('only reads without apply', () => {
    const { doc, ok, no } = filmEditor();
    expect(no('film.script_breakdown')).toMatch(/film\.script_set/);
    ok('film.script_set', { text: HARBOUR });
    const before = Y.encodeStateAsUpdate(doc.ydoc);
    const r = ok('film.script_breakdown', { scene: '2' });
    expect(r.scenes[0].spoken[0]).toMatchObject({ speaker: 'MILA', text: 'Did you make it?', line: 1 });
    expect(Y.encodeStateAsUpdate(doc.ydoc)).toEqual(before);
    expect(no('film.script_breakdown', { scene: '9' })).toMatch(/no scene 9; its scenes are 1, 2, 3/);
  });

  it('renames a character in cues, action, cast and planned shots, not in words that only look alike', () => {
    expect(renameInScript('WILL\nI will. Will looks up. Willow.', 'WILL', 'TOM')).toEqual({
      text: 'TOM\nI will. Tom looks up. Willow.',
      count: 2,
    });
    const { doc, ok, no } = harbourFilm();
    ok('film.shots_from_script', { scene: '1', cameras: 'NONE' });
    ok('film.role', { name: 'MILA', rename: 'Ida' });
    expect(doc.getScript()).not.toMatch(/mila/i);
    expect(doc.getScript()).toContain('IDA (9) runs');
    expect(doc.getFilm().cast.map((r) => r.name)).toEqual(['OTTO', 'IDA']);
    const who = doc.shotFilmIds().flatMap((id) => doc.getShotFilm(id).plan?.who ?? []);
    expect(who).toContain('IDA');
    expect(who).not.toContain('MILA');
    expect(no('film.role', { name: 'IDA', rename: 'otto' })).toMatch(/has a OTTO already/);
    expect(no('film.role', { name: 'IDA', actor: 'Nobody' })).toMatch(/desk\.actor_add/);
  });

  it('holds what is true of a scene, and hides a set in the others', () => {
    const { doc, ok, no } = harbourFilm();
    const set = doc.addCollection({ name: 'Pier' } as never);
    const r = ok('film.scene', { number: '1', set: 'Pier', mood: 'cold', palette: ['#203040'] });
    expect(r).toMatchObject({ set, set_name: 'Pier', mood: 'cold', heading: 'EXT. HARBOUR - DAWN' });
    expect(doc.getFilm().sets).toContain(set);
    ok('film.scene', { number: '1', clear: ['mood'] });
    expect(doc.getFilm().scenes['1']).toMatchObject({ mood: '', set });
    expect(no('film.scene', { number: '12' })).toMatch(/no scene 12/);
  });
});

describe('where the lines are heard', () => {
  it('follows the shots made from the script, and lays the rest out in order', () => {
    const { doc, ok } = harbourFilm();
    ok('film.shots_from_script', { cameras: 'NONE' });
    const planned = scriptLinePlaces(doc);
    expect(planned.length).toBeGreaterThan(9);
    expect(planned.every((l) => l.planned)).toBe(true);
    for (let i = 1; i < planned.length; i++) expect(planned[i].start).toBeGreaterThan(planned[i - 1].start);
    for (const id of doc.shotFilmIds()) ok('film.shot', { shot: id, clear: ['lines'] });
    const guessed = scriptLinePlaces(doc);
    expect(guessed.length).toBe(planned.length);
    expect(guessed.every((l) => !l.planned)).toBe(true);
  });
});
