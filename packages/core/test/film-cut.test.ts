import { describe, expect, it } from 'vitest';
import {
  anchorAt,
  createFilmMixer,
  filmStrips,
  filmTimeline,
  getShots,
  renderRecipe,
  trimStripEnd,
  trimStripStart,
  type SceneDoc,
  type ShotPlan,
} from '../src';
import { defaultStrip } from '../src/doc/film-defaults';
import { filmEditor, undoManager, type FilmEditor } from './film-script-fixture';

/* Trimming and parting shots, the ends of strips, copies of strips (docs/film-editing.md). */

const FPS = 24;

/** Shots A, B, C of 48 frames each, one after the other in the scene. */
function cut(): FilmEditor {
  const e = filmEditor();
  e.doc.updateScene({ fps: FPS });
  for (const [i, name] of ['A', 'B', 'C'].entries())
    e.ok('desk.shot_add', { name, frame_start: 1 + i * 48, frame_end: 48 + i * 48 });
  return e;
}
const sceneOf = (doc: SceneDoc) => getShots(doc).map((s) => [s.frame_start, s.frame_end]);
const filmOf = (doc: SceneDoc) => filmTimeline(doc).shots.map((s) => [s.start, s.length]);
const startOf = (doc: SceneDoc, id: string) =>
  filmStrips(doc, filmTimeline(doc), { muted: true }).find((x) => x.strip.id === id)!.start;

describe('film.trim', () => {
  it('makes a shot shorter, what follows moves along, one step of the undo', () => {
    const { doc, ok } = cut();
    const undo = undoManager(doc);
    const r = ok('film.trim', { shot: 'B', start_by: 6, end_by: -10 });
    expect(r).toMatchObject({ start_by: 6, end_by: -10, film_frames: 128 });
    expect(sceneOf(doc)[1]).toEqual([55, 86]);
    expect(filmOf(doc)).toEqual([
      [0, 48],
      [48, 32],
      [80, 48],
    ]);
    undo.undo();
    expect(sceneOf(doc)[1]).toEqual([49, 96]);
  });

  it('rolls a cut: the film keeps its length', () => {
    const { doc, ok, no } = cut();
    ok('film.trim', { shot: 'B', end_by: 12, mode: 'ROLL' });
    expect(sceneOf(doc)).toEqual([
      [1, 48],
      [49, 108],
      [109, 144],
    ]);
    ok('film.trim', { shot: 'B', start_by: -8, mode: 'ROLL' });
    expect(sceneOf(doc)[0]).toEqual([1, 40]);
    expect(filmTimeline(doc).length).toBe(144);
    // one frame is left of the neighbour
    expect(ok('film.trim', { shot: 'B', end_by: 500, mode: 'ROLL' }).end_by).toBe(35);
    expect(no('film.trim', { shot: 'A', start_by: 4, mode: 'ROLL' })).toMatch(/no neighbour/);
  });

  it('says when a shot shows what another one shows, but not of a cut that is rolled', () => {
    const { ok, reports } = cut();
    ok('film.trim', { shot: 'B', end_by: 12, mode: 'ROLL' });
    ok('film.trim', { shot: 'B', start_by: -8, mode: 'ROLL' });
    expect(reports.join()).not.toMatch(/seen twice/);
    ok('film.trim', { shot: 'B', end_by: 5 });
    expect(reports.join()).toMatch(/shot C shows too: the action is seen twice/);
  });

  it('counts film frames, also of a shot in slow motion', () => {
    const { doc, ok } = cut();
    ok('film.shot', { shot: 'B', speed: 0.5 });
    ok('film.trim', { shot: 'B', end_by: -20 });
    expect(sceneOf(doc)[1]).toEqual([49, 86]);
    expect(filmOf(doc)[1]).toEqual([48, 76]);
  });

  it('leaves lines and effects on their action, titles and music at their place', () => {
    const { doc, ok } = cut();
    doc.addSound({ name: 'Step', duration: 0.5 } as never);
    const add = (p: object) => ok('film.strip_add', { shot: 'B', frame_start: 20, ...p }).strip as string;
    const step = add({ type: 'SOUND', sound: 'Step', bus: 'EFFECTS' });
    const music = add({ type: 'SOUND', sound: 'Step', bus: 'MUSIC' });
    const words = add({ type: 'SUBTITLE', text: 'Look!' });
    const title = add({ type: 'TITLE', text: 'Later' });
    ok('film.trim', { shot: 'B', start_by: 6 });
    expect([step, music, words, title].map((id) => startOf(doc, id))).toEqual([62, 68, 62, 68]);
    ok('film.trim', { shot: 'B', start_by: -6, mode: 'SLIP' });
    expect(startOf(doc, step)).toBe(68);
    expect(sceneOf(doc)[1]).toEqual([49, 90]);
  });

  it('refuses what leaves nothing, and says how far it went', () => {
    const { doc, ok, no } = cut();
    expect(no('film.trim', { shot: 'B' })).toMatch(/start_by or end_by/);
    expect(ok('film.trim', { shot: 'B', end_by: -100 })).toMatchObject({ end_by: -47 });
    expect(filmOf(doc)[1][1]).toBe(1);
    expect(no('film.trim', { shot: 'Z', end_by: 1 })).toMatch(/Z/);
  });

  it('makes the scene longer when a shot runs past its end', () => {
    const { doc, ok } = cut();
    const end = doc.getScene().frame_end;
    ok('film.trim', { shot: 'C', end_by: end });
    expect(doc.getScene().frame_end).toBe(getShots(doc)[2].frame_end);
  });
});

describe('film.shot_split', () => {
  it('parts a shot into halves that play on, with what lies on them', () => {
    const { doc, ok, no } = cut();
    ok('film.shot', { shot: 'B', gap: 12, hold: 5 });
    ok('film.transition', { shot: 'B', type: 'DISSOLVE', length: 8 });
    ok('film.transition', { shot: 'B', end: true, type: 'IRIS', length: 8 });
    const late = ok('film.strip_add', { type: 'TITLE', text: 'Late', shot: 'B', frame_start: 30 }).strip;
    const early = ok('film.strip_add', { type: 'TITLE', text: 'Early', shot: 'B', frame_start: 2 }).strip;
    const before = [startOf(doc, late), startOf(doc, early), filmTimeline(doc).length];
    const r = ok('film.shot_split', { frame: 80 });
    expect(r.shots.map((s: { name: string }) => s.name)).toEqual(['B', 'B (2)']);
    expect(sceneOf(doc).slice(1, 3)).toEqual([
      [49, 68],
      [69, 96],
    ]);
    const film = filmTimeline(doc).shots;
    expect(film.map((s) => [s.gap, s.hold, !!s.transition])).toEqual([
      [0, 0, false],
      [12, 0, true],
      [0, 5, false],
      [0, 0, false],
    ]);
    // it still ends as it did
    expect(film.map((s) => s.ending?.type ?? null)).toEqual([null, null, 'IRIS', null]);
    expect([startOf(doc, late), startOf(doc, early), filmTimeline(doc).length]).toEqual(before);
    expect(doc.getStrip(late)!.shot).toBe(film[2].shot.id);
    expect(film[2].shot.camera).toBe(film[1].shot.camera);
    expect(no('film.shot_split', { frame: 0 })).toMatch(/already begins/);
    expect(no('film.shot_split', { frame: 9999 })).toMatch(/No shot shows/);
  });

  it('keeps the length of a slow shot', () => {
    const { doc, ok } = cut();
    ok('film.shot', { shot: 'A', speed: 0.5 });
    const length = filmTimeline(doc).length;
    ok('film.shot_split', { frame: 40 });
    expect(filmTimeline(doc).length).toBe(length);
  });

  it('cuts so many seconds into a shot, as the film counts them', () => {
    const { doc, ok, no } = cut();
    ok('film.shot', { shot: 'A', speed: 0.5 });
    // (A lasts four seconds now, B begins at frame 96)
    ok('film.shot_split', { shot: 'A', time: 1.5 });
    ok('film.shot_split', { shot: 'B', time: 0.5, name: 'B on' });
    expect(filmOf(doc).slice(0, 4)).toEqual([
      [0, 36],
      [36, 60],
      [96, 12],
      [108, 36],
    ]);
    expect(sceneOf(doc)[1]).toEqual([19, 48]);
    expect(no('film.shot_split', { shot: 'C', time: 2 })).toBe('Shot C lasts 2.00 s: cut it before that');
    expect(no('film.shot_split', { time: 1 })).toMatch(/say which one with shot/);
    expect(no('film.shot_split', { shot: 'C', frame: 20 })).toBe(
      'Film frame 20 is not in shot C, which has 144 to 191',
    );
    expect(no('film.shot_split', {})).toMatch(/^Say in one way where the shot is cut/);
    expect(no('film.shot_split', { frame: 20, on: 'rain' })).toMatch(/^Say in one way/);
    ok('desk.shot_update', { shot: 'C', enabled: false });
    expect(no('film.shot_split', { shot: 'C', time: 1 })).toMatch(/switched off/);
  });

  it('cuts at words: where they are heard, or where something is done', () => {
    const { doc, ok, no } = cut();
    const [a, b, c] = getShots(doc).map((s) => s.id);
    // the line begins a quarter of a second into B and is as long as it is spoken
    const line = 'Here we are. And now it rains.';
    const { strip, sound } = ok('sound.speak', { voice: 'GIRL', text: line, shot: 'B', frame: 6 });
    const { speech, duration } = doc.getSound(sound)!;
    const from = startOf(doc, strip) + speech!.words.find((w) => w.text === 'And')!.start * FPS;
    const plan = (text: string, more: Partial<ShotPlan> = {}): ShotPlan => ({
      ...{ purpose: 'SINGLE', who: ['ANNA'], what: '', text, lines: [] },
      beats: [{ beat: 1, text, frame: 24, length: 20 }],
      ...more,
    });
    const heard = { line: 1, speaker: 'ANNA', frame: 6, length: duration * FPS, skip: 0, text: line };
    for (const id of [a, c]) doc.updateShotFilm(id, { plan: plan('Anna looks up.') });
    doc.updateShotFilm(b, { plan: plan('She waits.', { lines: [heard] }) });

    ok('film.shot_split', { on: 'and now', name: 'B rain' });
    const film = filmTimeline(doc).shots;
    expect(film.map((s) => s.shot.name)).toEqual(['A', 'B', 'B rain', 'C']);
    expect(Math.abs(film[2].start - from)).toBeLessThanOrEqual(0.5);
    // and each half knows its words, so the next cut finds them in one shot only
    expect(no('film.shot_split', { shot: 'B', on: 'it rains' })).toMatch(
      /^Nobody says or does “it rains” in shot B; there is /,
    );

    // something done: in two shots, so it wants the name of one
    expect(no('film.shot_split', { on: 'looks up' })).toBe(
      '“looks up” comes in shots A, C: say which one with shot',
    );
    ok('film.shot_split', { shot: 'C', on: 'looks up' });
    expect(filmTimeline(doc).shots.map((s) => s.shot.name)).toEqual(['A', 'B', 'B rain', 'C', 'C (2)']);
    expect(no('film.shot_split', { on: 'thunder' })).toMatch(/^Nobody says or does “thunder” in the film/);
  });

  describe('of what the script has in it', () => {
    /** Shot B has the sentence and the line of its plan; `at`: the scene frames after which it is parted. */
    function halves(at: number, line: { frame: number; length: number; text: string }, skip = 0) {
      const { doc, ok } = cut();
      const shot = getShots(doc)[1].id;
      const plan: ShotPlan = {
        purpose: 'SINGLE',
        who: ['ANNA'],
        what: '',
        text: 'Anna looks up.',
        lines: [{ line: 2, speaker: 'ANNA', skip, ...line }],
        beats: [{ beat: 1, text: 'Anna looks up.', frame: 0, length: 20 }],
        caption: 'Autumn',
      };
      doc.updateShotFilm(shot, { plan });
      ok('film.shot_split', { frame: 48 + at });
      return [1, 2].map((i) => doc.getShotFilm(getShots(doc)[i].id).plan!);
    }
    const said = (p: ShotPlan) => p.lines.map((l) => [l.text, l.frame, l.length, l.skip]);

    it('gives each half the words that are heard in it', () => {
      const line = { frame: 10, length: 36, text: 'Well, here we are. And now it rains.' };
      const [a, b] = halves(28, line);
      expect(said(a)).toEqual([['Well, here we are.', 10, 18, 0]]);
      expect(said(b)).toEqual([['And now it rains.', 0, 18, 18]]);
      // one that began in the shot before goes on counting from there
      expect(said(halves(28, line, 50)[1])[0][3]).toBe(68);
    });

    it('leaves a line in one half where only its edge is over the cut', () => {
      const line = { frame: 10, length: 20, text: 'Here we are.' };
      expect(halves(28, line).map(said)).toEqual([[['Here we are.', 10, 18, 0]], []]);
      expect(halves(12, line).map(said)).toEqual([[], [['Here we are.', 0, 18, 2]]]);
      expect(halves(8, line).map(said)).toEqual([[], [['Here we are.', 2, 20, 0]]]);
    });

    it('has both halves show what goes on over the cut, and the first what is written on it', () => {
      const line = { frame: 30, length: 10, text: 'Oh.' };
      const beats = (p: ShotPlan) => p.beats!.map((b) => [b.beat, b.frame, b.length]);
      expect(halves(12, line).map(beats)).toEqual([[[1, 0, 12]], [[1, 0, 8]]]);
      expect(halves(24, line).map(beats)).toEqual([[[1, 0, 20]], []]);
      expect(halves(12, line).map((p) => p.caption)).toEqual(['Autumn', undefined]);
    });
  });
});

describe('strips', () => {
  const strip = (more: object) => ({ ...defaultStrip('SOUND', 's', 'Sound'), ...more });

  it('are trimmed at their beginning without moving what is heard', () => {
    const s = strip({
      frame_start: 10,
      offset: 1,
      speed: 2,
      envelope: [
        [0, 0],
        [20, -10],
      ],
    });
    const r = trimStripStart(s, 6, 100, { fps: FPS });
    expect(r.patch).toMatchObject({ frame_start: 16, offset: 1.5 });
    expect(r.patch.envelope).toEqual([
      [0, -3],
      [14, -10],
    ]);
    // not before the beginning of the sound: one second at double speed is 12 frames
    expect(trimStripStart(s, -40, 100, { fps: FPS })).toMatchObject({ by: -12, patch: { offset: 0 } });
    expect(trimStripStart(strip({ frame_length: 20 }), 90, 20, { fps: FPS }).by).toBe(19);
  });

  it('are trimmed at their end, a sound to its own end at most', () => {
    const s = strip({ offset: 0.5, fade_out: 10 });
    expect(trimStripEnd(s, -8, 36, { fps: FPS, sound_seconds: 2 }).patch).toEqual({ frame_length: 28 });
    expect(trimStripEnd(s, -30, 36, { fps: FPS, sound_seconds: 2 }).patch).toMatchObject({
      frame_length: 6,
      fade_out: 6,
    });
    expect(trimStripEnd({ ...s, frame_length: 20 }, 500, 20, { fps: FPS, sound_seconds: 2 }).patch).toEqual({
      frame_length: 0,
    });
    expect(trimStripEnd({ ...s, loop: true, frame_length: 20 }, 500, 20, { fps: FPS }).by).toBe(500);
  });

  it('are copied with their distances onto the shot they come to lie on', () => {
    const { doc, ok, no } = cut();
    const a = ok('film.strip_add', {
      type: 'TITLE',
      text: 'One',
      shot: 'A',
      frame_start: 4,
      frame_length: 20,
    });
    const b = ok('film.strip_add', { type: 'TITLE', text: 'Two', frame_start: 30, frame_length: 20 });
    const r = ok('film.strip_copy', { strip: [a.strip, b.strip], to: 52 });
    expect(r.strips.map((s: { film_frame: number }) => s.film_frame)).toEqual([52, 78]);
    expect(doc.getStrip(r.strips[0].strip)!.shot).toBe(getShots(doc)[1].id);
    expect(doc.getStrip(r.strips[1].strip)!.shot).toBeNull();
    // a copy over the original gets a track of its own
    expect(ok('film.strip_copy', { strip: b.strip, by: 5 }).strips[0].channel).not.toBe(b.channel);
    expect(no('film.strip_copy', { strip: b.strip })).toMatch(/to or by/);
  });

  it('move by tracks together', () => {
    const { doc, ok } = cut();
    const a = ok('film.strip_add', { type: 'TITLE', text: 'One', channel: 2 }).strip;
    const b = ok('film.strip_add', { type: 'TITLE', text: 'Two', channel: 4 }).strip;
    ok('film.strip_move', { strip: [a, b], by: 3, channel_by: 1 });
    expect([a, b].map((id) => doc.getStrip(id)!.channel)).toEqual([3, 5]);
  });

  it('stay with their shot as long as they touch it', () => {
    const { doc } = cut();
    const film = filmTimeline(doc);
    const [a, b] = film.shots.map((s) => s.shot.id);
    expect(anchorAt(film, a, 40, 20)).toBe(a);
    expect(anchorAt(film, b, 40, 20)).toBe(b);
    expect(anchorAt(film, a, 60, 20)).toBe(b);
    expect(anchorAt(film, null, 60, 20)).toBeNull();
  });
});

describe('the mixer of a host that plays', () => {
  it('goes on with levels measured elsewhere, and with sounds it is given', async () => {
    const { doc, ok } = cut();
    ok('sound.place', { generator: 'sfx.bell', frame: 10 });
    const one = createFilmMixer(doc);
    await one.prepare();
    let made = 0;
    const two = createFilmMixer(doc, { render: (r) => (made++, renderRecipe(r)) });
    await two.prepare({ measured: one.measurement! });
    expect(two.mixBlock(20_000, 5000)).toEqual(one.mixBlock(20_000, 5000));
    expect(made).toBe(1);
  });
});
