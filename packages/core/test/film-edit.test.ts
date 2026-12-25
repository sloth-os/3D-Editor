import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  filmChecks,
  SUBTITLE_RULES,
  TITLE_PRESETS,
  getShots,
  TITLE_SAFE,
  breakLines,
  envelopeAt,
  filmFrameShape,
  filmStrips,
  filmTimeline,
  layoutTitle,
  makeSubtitles,
  presetTitle,
  splitForSubtitles,
  subtitleLetters,
  titleReadSeconds,
  titleWidth,
  type SceneDoc,
} from '../src';
import { defaultTitleStyle } from '../src/doc/film-defaults';
import { filmEditor, harbourFilm, undoManager, type FilmEditor } from './film-script-fixture';

const FPS = 24;

/** Shots A, B, C of 48 frames each. */
function cut(): FilmEditor {
  const e = filmEditor();
  e.doc.updateScene({ fps: FPS });
  for (const [i, name] of ['A', 'B', 'C'].entries())
    e.ok('desk.shot_add', { name, frame_start: 1 + i * 48, frame_end: 48 + i * 48 });
  return e;
}
const sound = (doc: SceneDoc, name: string, duration: number, more: object = {}) =>
  doc.addSound({ name, duration, ...more } as never);
const at = (doc: SceneDoc, id: string) => {
  const s = filmStrips(doc, filmTimeline(doc), { muted: true }).find((x) => x.strip.id === id)!;
  return [s.start, s.length];
};

describe('strips', () => {
  it('are laid on a free track of their kind and move with their shot', () => {
    const { doc, ok } = cut();
    const wind = sound(doc, 'Wind', 10);
    const a = ok('film.strip_add', { type: 'SOUND', sound: 'Wind' });
    const b = ok('film.strip_add', {
      type: 'SOUND',
      sound: wind,
      frame_start: 24,
      bus: 'EFFECTS',
      gain_db: -6,
    });
    const t = ok('film.strip_add', { type: 'TITLE', text: 'Later', shot: 'B', frame_start: 6 });
    expect([a.channel, b.channel, t.channel]).toEqual([1, 2, 3]);
    expect(t).toMatchObject({ film_frames: [54, 101], frames: 48, shot: 'B', timecode: '00:00:02:06' });
    // sounds run to their end
    expect(at(doc, a.strip)).toEqual([0, 240]);
    ok('desk.shot_update', { shot: 'A', frame_end: 24 });
    expect(at(doc, t.strip)[0]).toBe(30);
    expect(at(doc, b.strip)[0]).toBe(24);
  });

  it('change only in the fields given, and set fields back', () => {
    const { doc, ok, no } = cut();
    const { strip } = ok('film.strip_add', {
      type: 'TITLE',
      text: 'One',
      style: { color: [1, 0, 0], size: 0.1 },
      fade_in: 5,
    });
    ok('film.strip_update', { strip, style: { y: 0.2 }, opacity: 0.5 });
    expect(doc.getStrip(strip)).toMatchObject({ opacity: 0.5, text: 'One', fade_in: 5 });
    expect(doc.getStrip(strip)!.style).toMatchObject({ y: 0.2, size: 0.1, color: [1, 0, 0, 1] });
    ok('film.strip_update', { strip, clear: ['style', 'fades'], lock: true });
    expect(doc.getStrip(strip)).toMatchObject({ fade_in: 0, style: defaultTitleStyle('TITLE') });
    expect(no('film.strip_update', { strip, text: 'x' })).toMatch(/locked: .*"lock": false/);
    expect(no('film.strip_remove', { strip })).toMatch(/locked/);
    ok('film.strip_update', { strip, lock: false, text: 'Two' });
    expect(doc.getStrip(strip)!.text).toBe('Two');
  });

  it('move together, onto a shot, or off it without leaving their place', () => {
    const { doc, ok, no } = cut();
    const a = ok('film.strip_add', {
      type: 'COLOR',
      color: [0, 0, 0],
      frame_start: 10,
      frame_length: 5,
    }).strip;
    const b = ok('film.strip_add', {
      type: 'COLOR',
      color: [1, 1, 1],
      frame_start: 20,
      frame_length: 5,
    }).strip;
    ok('film.strip_move', { strip: [a, b], to: 60 });
    expect([at(doc, a)[0], at(doc, b)[0]]).toEqual([60, 70]);
    ok('film.strip_move', { strip: [a, b], shot: 'AT' });
    expect(doc.getStrip(a)).toMatchObject({ frame_start: 12 });
    expect(doc.getStrip(a)!.shot).toBe(filmTimeline(doc).shots[1].shot.id);
    expect(at(doc, a)[0]).toBe(60);
    ok('film.strip_move', { strip: a, shot: null, by: -10 });
    expect(doc.getStrip(a)).toMatchObject({ shot: null, frame_start: 50 });
    expect(no('film.strip_move', { strip: a })).toMatch(/Give to, by, shot or channel/);
    expect(no('film.strip_move', { strip: a, to: 1, by: 1 })).toMatch(/either to or by/);
  });

  it('split without a sound or a picture noticing', () => {
    const { doc, ok, no } = cut();
    sound(doc, 'Sea', 6);
    const { strip } = ok('film.strip_add', {
      type: 'SOUND',
      sound: 'Sea',
      frame_start: 12,
      offset: 0.5,
      speed: 2,
      fade_in: 10,
      fade_out: 8,
      envelope: [
        [0, -12],
        [40, 0],
      ],
    });
    const [start, length] = at(doc, strip);
    const old = doc.getStrip(strip)!;
    const second = ok('film.strip_split', { strip, frame: 32 }).strips[1].strip;
    const [x, y] = [doc.getStrip(strip)!, doc.getStrip(second)!];
    expect(at(doc, strip)).toEqual([start, 20]);
    expect(at(doc, second)[0]).toBe(32);
    expect(at(doc, second)[0] + at(doc, second)[1]).toBeCloseTo(start + length, 6);
    // the second part reads on in the sound where the first one stops, at the same level
    expect(y.offset).toBeCloseTo(0.5 + (20 / FPS) * 2, 9);
    expect([x.fade_in, x.fade_out, y.fade_in, y.fade_out]).toEqual([10, 0, 0, 8]);
    for (const f of [0, 7, 19]) expect(envelopeAt(x.envelope, f)).toBeCloseTo(envelopeAt(old.envelope, f), 9);
    for (const f of [20, 33, 45])
      expect(envelopeAt(y.envelope, f - 20)).toBeCloseTo(envelopeAt(old.envelope, f), 9);
    expect(no('film.strip_split', { strip, frame: 12 })).toMatch(/not inside strip/);
  });

  it('refuse what they have no use for, with what to do instead', () => {
    const { ok, no, reports } = cut();
    expect(no('film.strip_add', { type: 'SOUND' })).toMatch(/sound is missing/);
    expect(no('film.strip_add', { type: 'SOUND', sound: 'Rain' })).toMatch(/sound\.generate/);
    expect(no('film.strip_add', { type: 'TITLE', text: 'x', gain_db: 3 })).toMatch(
      /TITLE strip has no gain_db/,
    );
    expect(no('film.strip_add', { type: 'TITLE', text: 'x', shot: 'Z' })).toMatch(/Z/);
    expect(no('film.strip_add', { type: 'COLOR', frame_length: 0 })).toMatch(/at least 1/);
    expect(no('film.strip_remove', { strip: 'nothing' })).toMatch(/not found/);
    ok('film.strip_add', { type: 'COLOR', frame_start: 500 });
    expect(reports.join()).toMatch(/begins at film frame 500; the film ends at 144/);
  });

  it('are one undo step each', () => {
    const { doc, ok } = cut();
    const um = undoManager(doc);
    const { strip } = ok('film.strip_add', { type: 'TITLE', text: 'x', frame_length: 40 });
    ok('film.strip_split', { strip, frame: 20 });
    expect(doc.listStrips()).toHaveLength(2);
    um.undo();
    expect(doc.listStrips()).toHaveLength(1);
    expect(doc.getStrip(strip)!.frame_length).toBe(40);
    um.undo();
    expect(doc.listStrips()).toHaveLength(0);
  });
});

describe('the layout of a title', () => {
  const style = defaultTitleStyle('TITLE');
  it('grows with the picture, wraps inside the safe area and leaves no word alone', () => {
    const text = 'The boat that carried a letter to the end of the sea and came back again';
    for (const aspect of [16 / 9, 2.39, 9 / 16]) {
      const l = layoutTitle(text, { ...style, size: 0.09 }, aspect);
      expect(l.wrapped).toBe(true);
      expect(l.runs.map((r) => r.text).join(' ')).toBe(text);
      expect(l.box!.x0).toBeGreaterThanOrEqual(TITLE_SAFE * aspect - 1e-9);
      expect(l.box!.x1).toBeLessThanOrEqual((1 - TITLE_SAFE) * aspect + 1e-9);
      const w = l.runs.map((r) => r.width);
      expect(w[w.length - 1]).toBeGreaterThan(Math.max(...w) * 0.3);
    }
  });

  it('puts its ends where x, y and align say', () => {
    const one = (o: object) => layoutTitle('Mila', { ...style, size: 0.1, ...o }, 2).box!;
    expect(one({ align: 'LEFT', x: 0.1 }).x0).toBeCloseTo(0.2, 9);
    expect(one({ align: 'RIGHT', x: 0.9 }).x1).toBeCloseTo(1.8, 9);
    const c = one({ align: 'CENTER', x: 0.5, y: 0.5 });
    expect(c.x0 + c.x1).toBeCloseTo(2, 9);
    expect(c.y0 + c.y1).toBeCloseTo(1, 9);
    expect(one({ y: 0 }).y0).toBeCloseTo(0, 9);
    expect(one({ y: 1 }).y1).toBeCloseTo(1, 9);
    expect(titleWidth('Mila', 0.1)).toBeGreaterThan(titleWidth('Mila'));
  });

  it('reads the marks for smaller lines and for two columns', () => {
    const l = layoutTitle('Big\n{0.5}small\nMila\tA. Berg', { ...style, size: 0.1 }, 16 / 9);
    expect(l.runs.map((r) => [r.text, r.size, r.line])).toEqual([
      ['Big', 0.1, 0],
      ['small', 0.05, 1],
      ['Mila', 0.1, 2],
      ['A. Berg', 0.1, 2],
    ]);
    const [left, right] = l.runs.slice(2);
    expect(left.x + left.width).toBeLessThan((16 / 9) * 0.5);
    expect(right.x).toBeGreaterThan((16 / 9) * 0.5);
  });

  it('fits every preset into the picture inside the bars, in any shape', () => {
    for (const shape of [undefined, 2.39, 1, 0.5625]) {
      const { doc } = filmEditor();
      if (shape) doc.updateFilm({ aspect: shape });
      const frame = filmFrameShape(doc);
      for (const preset of TITLE_PRESETS)
        for (const text of ['Fin', 'The Lighthouse Keeper’s Extraordinary Daughter']) {
          const t = presetTitle(preset, text, { second: 'a film by M. Lindqvist', frame, fps: FPS });
          const box = layoutTitle(t.text, t.style, frame).box!;
          const name = `${preset} ${shape} ${text}`;
          expect(box.x0 / frame.aspect, name).toBeGreaterThanOrEqual(frame.x0);
          expect(box.x1 / frame.aspect, name).toBeLessThanOrEqual(frame.x1);
          expect(box.y0, name).toBeGreaterThanOrEqual(frame.y0);
          expect(box.y1, name).toBeLessThanOrEqual(frame.y1);
          expect(t.frame_length, name).toBeGreaterThanOrEqual(titleReadSeconds(text) * FPS - 1);
        }
    }
  });
});

describe('titles and credits', () => {
  it('make the opening from the film’s own title, over its first picture', () => {
    const { doc, ok, no } = cut();
    expect(no('film.title', { preset: 'OPENING' })).toMatch(/film\.settings/);
    ok('film.settings', { title: 'Paper', author: 'Ida Holm' });
    const r = ok('film.title', { preset: 'OPENING' });
    expect(r).toMatchObject({ text: 'Paper\nby Ida Holm', shot: 'A', film_frames: [18, 113] });
    expect(doc.getStrip(r.strip)!.style.animation).toBe('TRACK');
    expect(no('film.title', { preset: 'BIG_WORD', text: 'Boom' })).toMatch(/shot or frame/);
  });

  it('end with their shot where it is long enough to read them', () => {
    const { ok } = cut();
    ok('film.settings', { title: 'Paper' });
    const over = (length: number, p: object = {}) => {
      ok('desk.shot_update', { shot: 'A', frame_end: length });
      return ok('film.title', { preset: 'OPENING', shot: 'A', ...p }).film_frames;
    };
    // time enough: as long as such a title stands
    expect(over(200)).toEqual([18, 113]);
    expect(over(90)).toEqual([18, 89]);
    // it begins sooner to be read
    const [from, to] = over(60);
    expect(to).toBe(59);
    expect(from).toBeLessThan(18);
    // no time to read it in the shot: it stays over the next one
    expect(over(40)).toEqual([18, 113]);
    // what the caller says holds
    expect(over(90, { length: 96 })).toEqual([18, 113]);
    expect(over(90, { frame: 30 })).toEqual([30, 89]);
  });

  it('make room for a card before its shot', () => {
    const { doc, ok } = cut();
    const r = ok('film.title', { preset: 'CARD', text: 'One winter later', shot: 'B', card: true });
    const film = filmTimeline(doc);
    expect(film.shots[1].gap).toBe(r.frames);
    expect(film.length).toBe(144 + r.frames);
    // over black, and gone when the picture comes
    expect(r.film_frames).toEqual([48, 48 + r.frames - 1]);
    expect(film.shots[1].start).toBe(48 + r.frames);
  });

  it('put The End before the credits, whichever is made first', () => {
    for (const order of [
      ['THE_END', 'CREDITS'],
      ['CREDITS', 'THE_END'],
    ]) {
      const { doc, ok } = cut();
      ok('film.settings', { title: 'Paper', author: 'Ida Holm' });
      for (const what of order)
        if (what === 'CREDITS') ok('film.credits', { style: 'CARDS' });
        else ok('film.title', { preset: 'THE_END' });
      const strips = filmStrips(doc, filmTimeline(doc)).sort((a, b) => a.start - b.start);
      expect(strips[0].strip.text).toBe('The End');
      expect(strips[0].start).toBe(144);
      expect(strips[1].start).toBe(strips[0].start + strips[0].length);
      expect(filmTimeline(doc).length).toBe(Math.max(...strips.map((s) => s.start + s.length)));
    }
  });

  it('credit the maker, the characters and what others made, and replace themselves', () => {
    const { doc, ok, no } = cut();
    expect(no('film.credits')).toMatch(/nothing to credit/);
    ok('film.settings', { title: 'Paper', author: 'Ida Holm' });
    ok('film.role', { name: 'MRS. O’NEILL' });
    sound(doc, 'Sea', 4, { credit: 'Waves by K. Strand (CC BY 4.0)' });
    const sections = [
      { heading: 'Voices', entries: [{ role: 'Mila', names: ['A. Berg'] }] },
      { heading: 'Animation', entries: [{ names: Array.from({ length: 12 }, (_x, i) => `Animator ${i}`) }] },
    ];
    const r = ok('film.credits', { sections });
    expect(r.style).toBe('ROLL');
    expect(r.strips).toHaveLength(1);
    const text = doc.getStrip(r.strips[0].strip)!.text;
    expect(text).toMatch(/Mila\tA\. Berg/);
    for (const t of ['Ida Holm', 'Mrs. O’Neill', 'Waves by K. Strand (CC BY 4.0)']) expect(text).toContain(t);
    // it rolls slowly enough to be read
    expect(r.seconds).toBeGreaterThan(10);
    expect(doc.getFilm().tail).toBe(r.frames);
    const again = ok('film.credits', { sections, auto: false, style: 'CARDS' });
    expect(doc.listStrips()).toHaveLength(again.strips.length);
    expect(again.text).not.toContain('Ida Holm');
    expect(doc.getFilm().tail).toBe(again.frames);
  });
});

describe('subtitles', () => {
  it('break where a sentence breathes', () => {
    expect(breakLines('He said he’d be back before the snow, but it is snowing.', 42, 2)).toEqual([
      'He said he’d be back before the snow,',
      'but it is snowing.',
    ]);
    const text =
      'It can carry anything you can say in one page. Not more than that, because the wind takes what is heavy, ' +
      'and the sea takes the rest. So think well.';
    const parts = splitForSubtitles(text, SUBTITLE_RULES);
    expect(parts.flat().join(' ')).toBe(text);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(2);
      for (const l of p) expect(subtitleLetters(l)).toBeLessThanOrEqual(42);
    }
    expect(splitForSubtitles('a'.repeat(100), SUBTITLE_RULES).flat().join('')).toBe('a'.repeat(100));
  });

  it('stand long enough, apart from each other, and share a picture when two speak at once', () => {
    const cues = makeSubtitles(
      [
        { start: 10, length: 6, speaker: 'A', text: 'No.' },
        { start: 40, length: 30, speaker: 'B', text: 'But why would anybody do such a thing?' },
        { start: 70, length: 20, speaker: 'A', text: 'Because.' },
        { start: 200, length: 30, speaker: 'A', text: 'Stay here!' },
        { start: 202, length: 28, speaker: 'B', text: 'I am going.' },
      ],
      FPS,
    );
    for (let i = 1; i < cues.length; i++)
      expect(cues[i].start).toBeGreaterThanOrEqual(cues[i - 1].start + cues[i - 1].length + 2);
    for (const c of cues) expect(c.length).toBeGreaterThanOrEqual(Math.floor((FPS * 5) / 6) - 1);
    expect(cues[cues.length - 1].text).toBe('– Stay here!\n– I am going.');
  });

  it('come from the script at the frames its lines are heard, and move with their shots', () => {
    const { doc, ok, no } = harbourFilm();
    expect(no('film.subtitles')).toMatch(/no shots yet/);
    ok('film.shots_from_script', { cameras: 'NONE' });
    const um = undoManager(doc);
    const r = ok('film.subtitles', {});
    const said = r.cues.map((c: { text: string }) => c.text.replace(/\s+/g, ' ')).join(' ');
    for (const t of ['That won’t get far.'.replace('’', "'"), 'Come.', 'Otto! OTTO!'])
      expect(said).toContain(t);
    expect(
      ok('film.check', { min_severity: 'warning' }).findings.filter((f: any) => /subtitle/.test(f.code)),
    ).toEqual([]);
    const last = doc
      .listStrips()
      .filter((s) => s.type === 'SUBTITLE')
      .pop()!;
    const before = at(doc, last.id)[0];
    ok('film.shot', { shot: '1-010', hold: 10 });
    expect(at(doc, last.id)[0]).toBe(before + 10);
    // made again they replace themselves; undone they are gone in one step
    const count = doc.listStrips().length;
    ok('film.subtitles', {});
    expect(doc.listStrips()).toHaveLength(count);
    for (let i = 0; i < 3; i++) um.undo();
    expect(doc.listStrips().filter((s) => s.type === 'SUBTITLE')).toHaveLength(0);
  });

  it('have shorter lines in an upright picture, so that they stay inside it', () => {
    const { doc, ok } = cut();
    doc.updateRender({ resolution_x: 1080, resolution_y: 1920 });
    const text = 'It can carry anything you can say in one page, but no more.';
    ok('film.subtitles', { from: 'CUES', cues: [{ from: 0.5, to: 5, text }] });
    const aspect = 1080 / 1920;
    for (const s of doc.listStrips()) {
      const l = layoutTitle(s.text, s.style, aspect);
      expect(l.wrapped).toBe(false);
      expect(l.lines).toBeLessThanOrEqual(2);
      expect(l.box!.x0).toBeGreaterThan(0);
      expect(l.box!.x1).toBeLessThan(aspect);
    }
  });

  it('come from spoken sounds by their words, and from cues', () => {
    const { doc, ok, no } = cut();
    expect(no('film.subtitles', { from: 'SOUNDS' })).toMatch(/SCRIPT/);
    sound(doc, 'Line', 2, {
      speech: {
        text: 'Go on, little one.',
        speaker: 'MILA',
        words: [
          { text: 'Go', start: 0.2, end: 0.4 },
          { text: 'on,', start: 0.4, end: 0.7 },
          { text: 'little', start: 0.9, end: 1.2 },
          { text: 'one.', start: 1.2, end: 1.6 },
        ],
        visemes: [],
      },
    });
    ok('film.strip_add', { type: 'SOUND', sound: 'Line', bus: 'DIALOGUE', frame_start: 48 });
    const r = ok('film.subtitles', { from: 'SOUNDS' });
    expect(r.cues).toHaveLength(1);
    expect(r.cues[0]).toMatchObject({ speaker: 'MILA', text: 'Go on, little one.' });
    expect(Math.abs(r.cues[0].from - 48 - 0.2 * FPS)).toBeLessThanOrEqual(4);
    expect(no('film.subtitles', { from: 'CUES', cues: [{ from: 2, to: 1, text: 'x' }] })).toMatch(
      /ends before/,
    );
    const c = ok('film.subtitles', { from: 'CUES', cues: [{ from: 1, to: 3, text: 'Hello' }] });
    expect(c.cues[0].from).toBe(24);
    expect(doc.listStrips().filter((s) => s.type === 'SUBTITLE')).toHaveLength(1);
  });
});

describe('what the film adds to shots', () => {
  it('sets transitions, and says when the shots leave no room', () => {
    const { doc, ok, reports } = cut();
    const r = ok('film.transition', { shot: 'B', type: 'WIPE', angle_deg: 90, length: 12 });
    expect(r.shots[0]).toMatchObject({ shot: 'B', length: 12, film_frames: [42, 53] });
    expect(r.shots[0].transition.angle).toBeCloseTo(Math.PI / 2, 9);
    ok('film.transition', { shot: ['B', 'C'], type: 'DISSOLVE', length: 400 });
    expect(reports.join()).toMatch(/WARNING/);
    ok('film.transition', { shot: 'B', type: 'CUT' });
    expect(doc.getShotFilm(filmTimeline(doc).shots[1].shot.id).transition).toBeNull();
    expect(filmTimeline(doc).length).toBe(144);
  });

  it('ends a shot, and says when that does not show', () => {
    const { doc, ok, reports } = cut();
    const [a, b] = filmTimeline(doc).shots;
    ok('film.transition', { shot: 'A', end: true, type: 'DIP', length: 10 });
    expect(doc.getShotFilm(a.shot.id)).toMatchObject({
      transition: null,
      transition_out: { type: 'DIP', length: 10 },
    });
    expect(reports).toHaveLength(0);
    ok('film.transition', { shot: 'B', type: 'DISSOLVE', length: 10 });
    expect(filmChecks(doc, { desk: false }).map((f) => f.code)).toContain('transition_too_long');
    // both show once there are frames between them
    ok('film.shot', { shot: 'B', gap: 12 });
    expect(filmChecks(doc, { desk: false }).map((f) => f.code)).not.toContain('transition_too_long');
    ok('film.transition', { shot: 'A', end: true, type: 'CUT' });
    expect(doc.getShotFilm(a.shot.id).transition_out).toBeNull();
    expect(doc.getShotFilm(b.shot.id).transition?.type).toBe('DISSOLVE');
  });

  it('sets status, speed, light and look, and clears them', () => {
    const { doc, ok, no } = cut();
    ok('object.light_add', { type: 'SUN' });
    const sun = doc.listObjects().find((o) => o.type === 'LIGHT')!;
    ok('film.shot', {
      shot: ['A', 'B'],
      status: 'LIGHTING',
      speed: 0.5,
      look: { exposure: -1 },
      lights: { [sun.name]: { gain: 0.5 } },
    });
    const [a, b, c] = filmTimeline(doc).shots;
    expect([a.length, b.length, c.length]).toEqual([96, 96, 48]);
    expect(doc.getShotFilm(b.shot.id)).toMatchObject({ status: 'LIGHTING', look: { exposure: -1 } });
    expect(Object.keys(doc.getShotFilm(a.shot.id).lights)).toEqual([sun.id]);
    ok('film.shot', { shot: 'A', clear: ['speed', 'lights', 'look', 'status'] });
    expect(filmTimeline(doc).shots[0].length).toBe(48);
    expect(doc.getShotFilm(a.shot.id)).toMatchObject({ lights: {}, look: {}, status: 'PLANNED' });
    expect(no('film.shot', { shot: 'A', lines: [1] })).toMatch(/no scene of the script/);
    expect(no('film.shot', { shot: 'A', sets: ['Moon'] })).toMatch(/Moon/);
  });

  it('names frames, and keeps notes until they are settled', () => {
    const { doc, ok, no, reports } = cut();
    const m = ok('film.marker_set', { name: 'Drop', frame: 60, color: '#ff0000' });
    expect(m).toMatchObject({ film_frame: 60, shot: 'B', timecode: '00:00:02:12' });
    const s = ok('film.marker_set', { name: 'Step', frame: 97, space: 'SCENE' });
    expect(s).toMatchObject({ film_frame: 96, shot: 'C' });
    ok('film.marker_set', { marker: 'Drop', frame: 61 });
    expect(doc.getMarker(m.marker)).toMatchObject({ frame: 61, name: 'Drop', color: '#ff0000' });
    expect(no('film.marker_set', { name: 'x' })).toMatch(/name and frame/);
    expect(ok('film.marker_remove', { marker: ['Drop', 'Step'] })).toEqual({ removed: 2, left: 0 });

    const n = ok('film.note_set', { shot: 'B', text: 'Slower here', author: 'Ida', frame: 10 });
    expect(n).toMatchObject({ film_frame: 58, open: 1 });
    ok('film.note_set', { shot: 'B', text: 'Too dark', frame: 100 });
    expect(reports.join()).toMatch(/after its end/);
    ok('film.note_set', { shot: 'B', note: n.note.id, resolved: true });
    expect(ok('film.note_remove', { shot: 'B' })).toMatchObject({ removed: 1, left: 1 });
    expect(no('film.note_set', { shot: 'B', note: 'none', text: 'x' })).toMatch(/has no note/);
    expect(no('film.note_set', { shot: 'B' })).toMatch(/text is missing/);
  });

  it('keeps lines drawn over the picture with a note', () => {
    const { doc, ok, no } = cut();
    const line = { color: '#ff5a4a', width: 0.006, points: [0.1, 0.2, 0.5, 0.5] };
    const n = ok('film.note_set', { shot: 'B', frame: 10, drawing: [line] });
    expect(n.note).toMatchObject({ text: '', drawing: [line] });
    const id = n.note.id as string;
    ok('film.note_set', { shot: 'B', note: id, text: 'Look here' });
    const notes = () => getShots(doc).map((x) => doc.getShotFilm(x.id).notes)[1];
    expect(notes()).toMatchObject([{ text: 'Look here', drawing: [line] }]);
    const refused = [
      { ...line, points: [0.1, 0.2, 0.3] },
      { ...line, points: [0.1, 9] },
      { ...line, color: 'red' },
      { ...line, width: 1 },
    ];
    for (const bad of refused) expect(no('film.note_set', { shot: 'B', drawing: [bad] })).toBeTruthy();
    expect(no('film.note_set', { shot: 'B', drawing: Array(61).fill(line) })).toBeTruthy();
    ok('film.note_set', { shot: 'B', note: id, drawing: [] });
    expect(notes()[0]).not.toHaveProperty('drawing');
  });

  it('sets the film as a whole', () => {
    const { doc, ok } = cut();
    ok('film.settings', { aspect: '2.39:1', fade_in: 12, tail: 24, burn_subtitles: true });
    expect(doc.getFilm()).toMatchObject({ aspect: 2.39, fade_in: 12, tail: 24, burn_subtitles: true });
    expect(filmTimeline(doc).length).toBe(168);
    const f = filmFrameShape(doc);
    expect((f.aspect * (f.x1 - f.x0)) / (f.y1 - f.y0)).toBeCloseTo(2.39, 6);
    ok('film.settings', { aspect: null });
    expect(doc.getFilm().aspect).toBeNull();
  });

  it('reads without writing', () => {
    const { doc, ok } = cut();
    const before = Y.encodeStateAsUpdate(doc.ydoc);
    const d = ok('film.describe', {});
    expect(d.text).toMatch(/A/);
    ok('film.check', {});
    expect(Y.encodeStateAsUpdate(doc.ydoc)).toEqual(before);
  });
});
