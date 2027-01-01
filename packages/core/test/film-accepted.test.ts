import { describe, expect, it } from 'vitest';
import { SceneDoc, filmChecks, getShots, markAccepted, setShots, type FilmFinding } from '../src';
import { MAX_ACCEPTED, acceptFindings, saysTheSame } from '../src/film/accepted';
import { filmEditor, type FilmEditor } from './film-script-fixture';

/** Shots A, B, C of two seconds each, without cameras, being animated: each lacks a camera. */
function cut(): FilmEditor {
  const e = filmEditor();
  e.doc.updateScene({ fps: 24 });
  for (const [i, name] of ['A', 'B', 'C'].entries())
    e.ok('desk.shot_add', { name, frame_start: 1 + i * 48, frame_end: 48 + i * 48 });
  setShots(
    e.doc,
    getShots(e.doc).map((s) => ({ ...s, camera: null })),
  );
  e.ok('film.shot', { shot: ['A', 'B', 'C'], status: 'ANIMATION' });
  return e;
}
const id = (doc: SceneDoc, name: string): string => getShots(doc).find((s) => s.name === name)!.id;
const codes = (doc: SceneDoc, code: string, accepted = false): FilmFinding[] =>
  filmChecks(doc, { accepted }).filter((f) => f.code === code);

describe('a finding that says the same as before', () => {
  it.each([
    ["Shot 'A' lasts 14.0 s", "Shot 'A' lasts 14.9 s", true],
    ["Shot 'A' lasts 14.0 s", "Shot 'A' lasts 20.0 s", false],
    ["Shot 'A' lasts 14.0 s", "Shot 'B' lasts 14.0 s", false],
    // the numbers of a name are no measures
    ['between Mira.001 and Bram: they swap', 'between Mira.002 and Bram: they swap', false],
    ['in shot 2-030 than in shot 2-031', 'in shot 2-030 than in shot 2-032', false],
    ['Ends 1.2 s before OTTO has said it', 'Ends 1.25 s before OTTO has said it', true],
    ['−16 LUFS, 3 dB from −19', '−16.2 LUFS, 3.1 dB from −19', true],
    ['Two subtitles at 12', 'Two subtitles at 12 and 14', false],
  ])('%s | %s: %s', (a, b, same) => {
    expect(saysTheSame(a, b)).toBe(same);
    expect(saysTheSame(b, a)).toBe(same);
  });
});

describe('film.finding_accept', () => {
  it('accepts what a check finds at a shot: it is no longer told, but counted, and told on request', () => {
    const e = cut();
    expect(codes(e.doc, 'no_camera')).toHaveLength(3);
    const r = e.ok('film.finding_accept', {
      code: 'no_camera',
      shot: 'B',
      why: 'Black: we only hear the storm',
      by: 'Ada',
    });
    expect(r).toMatchObject({
      accepted: [{ code: 'no_camera', shot: 'B', strip: null }],
      why: 'Black: we only hear the storm',
    });
    expect(codes(e.doc, 'no_camera').map((f) => f.shot)).toEqual([id(e.doc, 'A'), id(e.doc, 'C')]);

    const told = e.ok('film.check', { min_severity: 'error' });
    expect(told).toMatchObject({ errors: 2, accepted: 1 });
    expect(told.text).toMatch(/1 finding is accepted as meant\.$/);
    const all = e.ok('film.check', { min_severity: 'error', accepted: true });
    expect(all).toMatchObject({ errors: 2, accepted: 1 });
    // after what is wrong
    expect(all.findings.at(-1)).toMatchObject({
      shot_name: 'B',
      accepted: { why: 'Black: we only hear the storm', by: 'Ada' },
    });
    expect(all.text).toMatch(/\nMEANT SO: ERROR no_camera @ 00:00:02:00: .* Black: we only hear the storm$/);
  });

  it('is told again when it says something else, and as long as it does', () => {
    const e = cut();
    const long = () => codes(e.doc, 'shot_too_long').length;
    e.ok('desk.shot_update', { shot: 'C', frame_end: 97 + 24 * 20 });
    expect(long()).toBe(1);
    e.ok('film.finding_accept', { code: 'shot_too_long', shot: 'C', why: 'Nothing may interrupt her' });
    expect(long()).toBe(0);
    e.ok('desk.shot_update', { shot: 'C', frame_end: 97 + 24 * 21 });
    expect(long()).toBe(0);
    e.ok('desk.shot_update', { shot: 'C', frame_end: 97 + 24 * 30 });
    expect(long()).toBe(1);
    e.ok('desk.shot_update', { shot: 'C', frame_end: 97 + 24 * 20 });
    expect(long()).toBe(0);
  });

  it('accepts every finding of a code in a scene, or in the film', () => {
    const e = cut();
    e.ok('film.shot', { shot: ['A', 'B'], scene: '1' });
    const r = e.ok('film.finding_accept', { code: 'no_camera', scene: 1, why: 'Radio play' });
    expect(r.accepted.map((a: { shot: string }) => a.shot)).toEqual(['A', 'B']);
    expect(codes(e.doc, 'no_camera').map((f) => f.shot)).toEqual([id(e.doc, 'C')]);
    e.ok('film.finding_accept', { code: 'no_camera', why: 'Radio play' });
    expect(codes(e.doc, 'no_camera')).toEqual([]);
    expect(codes(e.doc, 'no_camera', true).map((f) => f.accepted?.why)).toEqual(Array(3).fill('Radio play'));
    // what belongs to no shot is kept with the film
    expect(codes(e.doc, 'no_sound')).toHaveLength(1);
    e.ok('film.finding_accept', { code: 'no_sound', why: 'A silent film' });
    expect(codes(e.doc, 'no_sound')).toEqual([]);
    expect(e.doc.getFilm().accepted).toMatchObject([{ code: 'no_sound', why: 'A silent film' }]);
  });

  it('accepts what is about a strip, for this strip only', () => {
    const e = cut();
    for (const [name, text] of [
      ['One', 'A long title with many words'],
      ['Two', 'A long title with many others'],
    ])
      e.ok('film.strip_add', { type: 'TITLE', name, text, frame_length: 12 });
    expect(codes(e.doc, 'title_too_short')).toHaveLength(2);
    e.ok('film.finding_accept', { code: 'title_too_short', strip: 'One', why: 'It only flashes' });
    const [left, ...more] = codes(e.doc, 'title_too_short');
    expect(more).toEqual([]);
    expect(e.doc.getStrip(left!.strip!)!.name).toBe('Two');
    expect(e.no('film.finding_accept', { code: 'title_too_short', strip: 'Three', why: 'x' })).toMatch(
      /Strip 'Three' not found/,
    );
  });

  it('accepts what only the picture, the sound or the movement shows by what it says', () => {
    const e = cut();
    const dark: FilmFinding = {
      code: 'face_dark',
      severity: 'warning',
      shot: id(e.doc, 'A'),
      strip: null,
      frame: 24,
      message: "Mira's face is at 4 % of white",
      fix: 'Light it',
    };
    expect(e.no('film.finding_accept', { code: 'face_dark', shot: 'A', why: 'Night' })).toMatch(
      /finds no face_dark at shot A.*message as says/s,
    );
    e.ok('film.finding_accept', { code: 'face_dark', shot: 'A', why: 'Night', says: dark.message });
    expect(markAccepted(e.doc, [dark])).toEqual([{ ...dark, accepted: { why: 'Night' } }]);
    const darker = { ...dark, message: "Mira's face is at 2 % of white" };
    expect(markAccepted(e.doc, [darker, { ...dark, shot: id(e.doc, 'B') }]).some((f) => f.accepted)).toBe(
      false,
    );
    // marks of an earlier look are not believed
    expect(markAccepted(e.doc, [{ ...darker, accepted: { why: 'old' } }])).toEqual([darker]);
  });

  it('tells it again on request: one, those of a shot, or all of a code', () => {
    const e = cut();
    e.ok('film.finding_accept', { code: 'no_camera', why: 'Radio play' });
    expect(e.ok('film.finding_accept', { code: 'no_camera', shot: 'A', remove: true })).toEqual({
      told_again: 1,
    });
    expect(codes(e.doc, 'no_camera')).toHaveLength(1);
    expect(e.ok('film.finding_accept', { code: 'no_camera', remove: true })).toEqual({ told_again: 2 });
    expect(codes(e.doc, 'no_camera')).toHaveLength(3);
    expect(e.no('film.finding_accept', { code: 'no_camera', remove: true })).toMatch(
      /No no_camera is accepted/,
    );
  });

  it('wants a reason and one place', () => {
    const e = cut();
    expect(e.no('film.finding_accept', { code: 'no_camera' })).toMatch(/Say why/);
    expect(e.no('film.finding_accept', { code: 'no_camera', why: '  ' })).toMatch(/why/);
    expect(e.no('film.finding_accept', { code: 'no_camera', shot: 'A', scene: 1, why: 'x' })).toMatch(
      /a scene, or a shot or strip/,
    );
    expect(e.no('film.finding_accept', { code: 'no_camera', scene: 7, why: 'x' })).toMatch(
      /Scene 7 has no shots/,
    );
    expect(e.no('film.finding_accept', { code: 'jump_cut', why: 'x' })).toMatch(/finds no jump_cut/);
    expect(codes(e.doc, 'no_camera')).toHaveLength(3);
  });

  it('replaces an older reason, and keeps no more than a few hundred at a place', () => {
    const e = cut();
    for (const why of ['First', 'Better']) e.ok('film.finding_accept', { code: 'no_camera', shot: 'A', why });
    const a = id(e.doc, 'A');
    expect(e.doc.getShotFilm(a).accepted).toMatchObject([{ why: 'Better' }]);
    const many = Array.from({ length: MAX_ACCEPTED }, (_, i) => ({
      code: 'no_camera' as const,
      shot: a,
      strip: null,
      message: `x${i}x`,
    }));
    expect(acceptFindings(e.doc, many, { why: 'x' })).toHaveLength(1);
    expect(e.doc.getShotFilm(a).accepted).toHaveLength(MAX_ACCEPTED);
  });

  it('is kept in the document, and in none that has nothing accepted', () => {
    const e = cut();
    expect('accepted' in e.doc.getShotFilm(id(e.doc, 'A'))).toBe(false);
    expect('accepted' in e.doc.getFilm()).toBe(false);
    e.ok('film.finding_accept', { code: 'no_camera', shot: 'A', why: 'Black' });
    e.ok('film.finding_accept', { code: 'no_sound', why: 'A silent film' });
    for (const copy of [
      SceneDoc.fromUpdate(e.doc.encodeState()),
      SceneDoc.fromSnapshot(JSON.parse(JSON.stringify(e.doc.toSnapshot()))),
    ]) {
      expect(codes(copy, 'no_camera')).toHaveLength(2);
      expect(codes(copy, 'no_sound')).toEqual([]);
    }
  });
});
