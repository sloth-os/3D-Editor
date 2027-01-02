import { describe, expect, it } from 'vitest';
import {
  FILM_ISSUE_SEVERITY,
  base64Encode,
  createFCurve,
  describeFilm,
  filmChecks,
  filmTimeline,
  getShots,
  setShots,
  type FilmFinding,
  type FilmIssueCode,
  type SceneDoc,
} from '../src';
import { filmEditor, harbourFilm, type FilmEditor } from './film-script-fixture';
import { yardFilm } from './film-yard-fixture';

const SCRIPT = `INT. MILL - DAY #1#

PIP
Hello there, is anybody at home in this old mill tonight?

EXT. SEA - NIGHT #2#

Waves.
`;

/** Shots A, B, C of 48 frames each, planned, at 24 frames a second. */
function cut(): FilmEditor {
  const e = filmEditor();
  e.doc.updateScene({ fps: 24 });
  for (const [i, name] of ['A', 'B', 'C'].entries())
    e.ok('desk.shot_add', { name, frame_start: 1 + i * 48, frame_end: 48 + i * 48 });
  setShots(
    e.doc,
    getShots(e.doc).map((s) => ({ ...s, camera: null })),
  );
  return e;
}
const shot = (doc: SceneDoc, i: number) => filmTimeline(doc).shots[i].shot.id;
const strip = (doc: SceneDoc, o: object) => doc.addStrip({ name: 'S', ...o } as never);

/** Pip acts a sentence, with a small lantern somewhere. */
function acted(e: FilmEditor, says: string, at: number[]): void {
  e.ok('film.script_set', { text: `INT. MILL - DAY #1#\n\n${says}\n` });
  e.ok('desk.actor_add', { kind: 'child', name: 'Pip', location: [0, 0, 0] });
  e.ok('mesh.primitive_cube_add', { size: 0.2, location: at });
  const cube = e.doc.listObjects().find((o) => o.name.startsWith('Cube'))!;
  e.doc.updateObject(cube.id, { name: 'Lantern' });
  e.ok('film.shot', { shot: ['A', 'B', 'C'], scene: '1' });
  e.ok('film.perform', { scene: '1' });
}

/** The scenes have shots made from the script when it is changed. */
function rewritten(e: FilmEditor, change: (text: string) => string): void {
  e.ok('film.script_set', { text: SCRIPT });
  e.ok('film.shots_from_script', { cameras: 'NONE' });
  e.ok('film.script_set', { text: change(SCRIPT) });
}

/** Pip has a scarf and is in the three shots. */
function sways(e: FilmEditor): void {
  e.ok('film.script_set', { text: SCRIPT });
  e.ok('character.create', { preset: 'mira', name: 'Pip' });
  e.ok('film.shot', { shot: ['A', 'B', 'C'], scene: '1' });
}

/** A moving picture of so many pictures, whose files nobody has. */
const movie = (e: FilmEditor, frames: number): string =>
  e.ok('film.movie_add', {
    name: 'Comp',
    files: 'ab'.repeat(16),
    frames,
    fps: 24,
    width: 64,
    height: 36,
    type: 'PNG',
    means: base64Encode(new Uint8Array(frames * 3)),
  }).movie;

/** What puts each finding into a film of three planned shots. */
const CASES: Record<FilmIssueCode, (e: FilmEditor) => void> = {
  no_script: () => {},
  no_shots: (e) => {
    e.ok('desk.shot_remove', { shots: ['A', 'B', 'C'] });
    e.ok('film.script_set', { text: SCRIPT });
  },
  scene_without_shots: (e) => e.ok('film.script_set', { text: SCRIPT }),
  line_without_shot: (e) => rewritten(e, (text) => `${text}\nPIP\nOr is there?\n`),
  scene_rewritten: (e) => rewritten(e, (text) => text.replace('Waves.', 'Waves as high as houses.')),
  scene_number_twice: (e) => e.ok('film.script_set', { text: SCRIPT.replace('#2#', '#1#') }),
  role_not_cast: (e) => e.ok('film.script_set', { text: SCRIPT }),
  no_scene: (e) => e.ok('film.script_set', { text: SCRIPT }),
  unknown_scene: (e) => {
    e.ok('film.script_set', { text: SCRIPT });
    e.ok('film.shot', { shot: 'A', scene: '9' });
  },
  no_camera: (e) => e.ok('film.shot', { shot: 'A', status: 'ANIMATION' }),
  missing_thing: (e) => {
    e.ok('film.script_set', {
      text: 'INT. LIVING ROOM - DAY\n\nThe room is dark.\n\nA PAPER BOAT lies on the floor.\n',
    });
    e.ok('set.create', { kind: 'INTERIOR', variant: 'LIVING_ROOM', scene: '1' });
    e.ok('film.shots_from_script', { style: 'SUSPENSE' });
  },
  swing_outdated: (e) => {
    sways(e);
    e.ok('film.perform', { scene: '1' });
    const pip = e.doc.listObjects().find((o) => o.name === 'Pip')!;
    e.doc.updateObject(pip.id, { scale: [1, 1, 1.4] });
  },
  swing_missing: (e) => {
    sways(e);
    e.ok('film.perform', { scene: '1', swing: false });
  },
  fix_astray: (e) => {
    e.ok('desk.actor_add', { kind: 'child', name: 'Pip' });
    const at = (x: number) =>
      e.ok('pose.transforms_set', {
        object: 'Pip',
        bones: { 'forearm.L': { rotation_euler: [x, 0, 0] } },
        keyframe: true,
        frame: 20,
      });
    at(0.3);
    e.ok('anim.fix', { object: 'Pip', name: 'Elbow', frame: 20, turn: { 'forearm.L': [8, 0, 0] } });
    at(1.2);
  },
  own_model_outdated: (e) => {
    const box = e.ok('mesh.primitive_cube_add', { size: 0.5, name: 'Our Lamp' }).object;
    const set = e.ok('set.create', { kind: 'INTERIOR', variant: 'LIVING_ROOM' }).collection;
    e.ok('set.swap', { what: 'lamp', by: 'Our Lamp', set });
    e.doc.updateObject(box, { scale: [1, 1, 2] });
  },
  not_final: () => {},
  set_missing: ({ doc }) => doc.updateShotFilm(shot(doc, 0), { sets: ['gone'] }),
  scene_without_set: (e) => {
    e.ok('film.script_set', { text: SCRIPT });
    e.ok('film.shot', { shot: ['A', 'B', 'C'], scene: '1' });
    e.ok('set.create', { kind: 'INTERIOR', scene: '2' });
  },
  places_outdated: (e) => {
    e.ok('film.script_set', { text: SCRIPT });
    e.ok('desk.actor_add', { kind: 'child', name: 'Pip' });
    e.ok('film.shot', { shot: 'A', scene: '2' });
    e.ok('film.shot', { shot: ['B', 'C'], scene: '1' });
    e.ok('film.stage', { scene: '1', places: [{ who: 'PIP', at: [1, 1] }] });
    // the scene before goes on over the frame they were keyed at
    setShots(
      e.doc,
      getShots(e.doc).map((s, i) => ({
        ...s,
        frame_start: s.frame_start + (i ? 40 : 0),
        frame_end: s.frame_end + 40,
      })),
    );
  },
  marks_outdated: (e) => {
    e.ok('desk.actor_add', { kind: 'child', name: 'Pip' });
    e.ok('film.camera', {
      shot: 'A',
      marks: [{ who: 'Pip', framing: 'full' }, { framing: 'close_up' }],
    });
    e.doc.updateObject(e.doc.listObjects().find((o) => o.name === 'Pip')!.id, { location: [2, 1, 0] });
  },
  head_cut: (e) => {
    e.ok('film.script_set', { text: SCRIPT });
    for (const [name, x] of [
      ['Pip', 0],
      ['Nan', 0.75],
    ] as const)
      e.ok('desk.actor_add', { kind: 'adult', name, location: [x, 0, 0] });
    e.ok('film.camera', { shot: 'A', at: [0.1, -1.8, 1.55], look: [0.1, 0, 1.55], lens_mm: 50 });
  },
  acting_outdated: (e) => {
    e.ok('film.script_set', { text: SCRIPT });
    e.ok('desk.actor_add', { kind: 'child', name: 'Pip' });
    e.ok('film.shot', { shot: ['A', 'B', 'C'], scene: '1' });
    e.ok('film.perform', { scene: '1' });
    e.ok('film.script_set', { text: SCRIPT.replace('PIP\n', 'Pip sits down.\n\nPIP\n') });
  },
  acting_fault: (e) => {
    acted(e, 'PIP takes the lantern.', [0.4, -0.4, 5]);
  },
  not_acted: (e) => {
    acted(e, 'PIP takes the sword.', [0.4, -0.4, 0]);
  },
  costume_missing: (e) => {
    e.ok('film.script_set', { text: 'INT. ROOM - NIGHT #1#\n\nPIP (8), in striped pyjamas, yawns.\n' });
    e.ok('character.create', { name: 'Pip', kind: 'child', detail: 0 });
    e.ok('film.shot', { shot: ['A', 'B', 'C'], scene: '1' });
  },
  left_behind: (e) => {
    e.ok('film.script_set', { text: SCRIPT });
    e.ok('desk.actor_add', { kind: 'child', name: 'Pip' });
    e.ok('film.shot', { shot: ['A', 'B', 'C'], scene: '1' });
    e.ok('mesh.primitive_cube_add', { size: 2, location: [1, 1, 1] });
    const cart = e.doc.listObjects().find((o) => o.type === 'MESH' && o.name.startsWith('Cube'))!;
    e.ok('film.stage', { scene: '1', places: [{ who: 'PIP', at: [1, 1, 2] }] });
    e.doc.setFCurve({
      ...createFCurve({ target_type: 'object', target_id: cart.id, path: 'location', index: 0 }),
      keyframes: [
        { frame: 1, value: 1, interpolation: 'LINEAR' },
        { frame: 100, value: 9, interpolation: 'LINEAR' },
      ],
    });
  },
  nobody_acts: (e) => {
    e.ok('film.script_set', { text: SCRIPT });
    e.ok('desk.actor_add', { kind: 'child', name: 'Pip' });
    e.ok('film.shot', { shot: ['A', 'B', 'C'], scene: '1' });
  },
  image_missing: ({ doc }) => doc.updateShotFilm(shot(doc, 0), { board: 'gone' }),
  movie_missing: (e) => {
    e.doc.updateShotFilm(shot(e.doc, 0), { plate: { movie: 'gone', from: 0, step: 1, look: 'DONE' } });
  },
  plate_stale: (e) => {
    e.ok('film.shot', { shot: 'A', plate: { movie: movie(e, 2000) } });
    e.ok('mesh.primitive_cube_add', { location: [0, 0, 1] });
  },
  plate_short: (e) => e.ok('film.shot', { shot: 'A', plate: { movie: movie(e, 3) } }),
  sound_missing: ({ doc }) => strip(doc, { type: 'SOUND', frame_length: 10 }),
  font_missing: ({ doc, ok }) => {
    const { strip: id } = ok('film.strip_add', { type: 'TITLE', text: 'Title' });
    doc.updateStrip(id, { style: { ...doc.getStrip(id)!.style, font: 'gone' } });
  },
  shot_too_short: (e) => e.ok('desk.shot_update', { shot: 'A', frame_end: 6 }),
  shot_too_long: (e) => e.ok('desk.shot_update', { shot: 'C', frame_end: 97 + 24 * 20 }),
  line_cut_off: (e) => {
    e.ok('film.script_set', { text: SCRIPT });
    e.ok('film.shot', { shot: 'A', scene: '1', lines: [1] });
  },
  same_framing: (e) => {
    setShots(
      e.doc,
      getShots(e.doc).map((s) => ({ ...s, framing: 'medium' as const })),
    );
    for (const i of [0, 1])
      e.doc.updateShotFilm(shot(e.doc, i), {
        plan: { purpose: '', who: ['PIP'], what: '', text: '', lines: [] },
      });
  },
  transition_too_long: (e) => e.ok('film.transition', { shot: 'B', length: 400 }),
  transition_no_handles: (e) => e.ok('film.transition', { shot: 'B', length: 12 }),
  enters_or_leaves: (e) => {
    e.ok('desk.actor_add', { kind: 'child', name: 'Pip', location: [0, 0, 0] });
    e.ok('desk.shot_add', {
      name: 'D',
      frame_start: 200,
      frame_end: 300,
      subjects: ['Pip'],
      from_view: { position: [0, -6, 1], target: [0, 0, 0.7], lens_mm: 35 },
    });
    e.ok('desk.actor_move', { actor: 'Pip', points: [[7, 0, 0]], frame_start: 240, frame_end: 300 });
  },
  strip_lost: (e) => {
    e.ok('film.strip_add', { type: 'TITLE', text: 'Title', shot: 'B' });
    e.ok('desk.shot_update', { shot: 'B', enabled: false });
  },
  strip_empty: ({ doc }) => strip(doc, { type: 'TITLE', text: ' ', frame_length: 40 }),
  strip_outside: (e) => e.ok('film.strip_add', { type: 'COLOR', frame_start: 130 }),
  strip_in_gap: (e) => {
    e.ok('film.shot', { shot: 'B', gap: 60 });
    e.ok('film.strip_add', { type: 'SUBTITLE', text: 'Hello', frame_start: 55, frame_length: 40 });
  },
  title_too_short: (e) =>
    e.ok('film.strip_add', { type: 'TITLE', text: 'A long title with many words', frame_length: 12 }),
  title_outside: (e) => e.ok('film.strip_add', { type: 'TITLE', text: 'Title', style: { x: 0.02 } }),
  titles_overlap: (e) => {
    e.ok('film.strip_add', { type: 'TITLE', text: 'One' });
    e.ok('film.strip_add', { type: 'TITLE', text: 'Two' });
  },
  subtitle_too_fast: (e) =>
    e.ok('film.strip_add', { type: 'SUBTITLE', text: 'So many words in so little time', frame_length: 24 }),
  subtitle_too_long: (e) => e.ok('film.strip_add', { type: 'SUBTITLE', text: 'word '.repeat(12).trim() }),
  subtitle_length: (e) => e.ok('film.strip_add', { type: 'SUBTITLE', text: 'No.', frame_length: 8 }),
  subtitles_overlap: (e) => {
    e.ok('film.strip_add', { type: 'SUBTITLE', text: 'One' });
    e.ok('film.strip_add', { type: 'SUBTITLE', text: 'Two', frame_start: 10 });
  },
  dialogue_overlap: (e) => {
    e.doc.addSound({ name: 'Line', duration: 3 } as never);
    for (const f of [0, 40])
      e.ok('film.strip_add', { type: 'SOUND', sound: 'Line', bus: 'DIALOGUE', frame_start: f });
  },
  no_sound: () => {},
  uncredited: (e) => {
    e.doc.addSound({ name: 'Sea', duration: 3, credit: 'Waves by K. Strand' } as never);
    e.ok('film.strip_add', { type: 'SOUND', sound: 'Sea' });
  },
  no_title: () => {},
  no_credits: () => {},
  length_off: (e) => {
    e.ok('film.script_set', { text: SCRIPT });
    e.ok('film.shot', { shot: 'A', scene: '1' });
    e.ok('film.shot', { shot: ['B', 'C'], scene: '2' });
    e.ok('desk.shot_update', { shot: 'C', frame_end: 97 + 24 * 60 });
  },
  notes_open: (e) => e.ok('film.note_set', { shot: 'A', text: 'Slower' }),
  approved_changed: (e) => {
    e.ok('film.approve', { shots: ['B'], by: 'Ana' });
    e.ok('object.light_add', { type: 'POINT', location: [0, 0, 3], name: 'Lamp' });
  },
};

const codes = (f: readonly FilmFinding[]) => new Set(f.map((x) => x.code));

describe('film.check', () => {
  it('finds each fault where it is, with what to do, and not in a film without it', () => {
    const clean = codes(filmChecks(cut().doc));
    expect([...clean].sort()).toEqual([
      'no_camera',
      'no_credits',
      'no_script',
      'no_sound',
      'no_title',
      'not_final',
    ]);
    for (const [code, make] of Object.entries(CASES) as [FilmIssueCode, (e: FilmEditor) => void][]) {
      const e = cut();
      make(e);
      const found = filmChecks(e.doc).filter((f) => f.code === code);
      expect(found.length, code).toBeGreaterThan(0);
      const planned = code === 'no_camera' ? 'error' : FILM_ISSUE_SEVERITY[code];
      expect(found[0].severity, code).toBe(planned);
      expect(found[0].message.length, code).toBeGreaterThan(10);
      expect(found[0].fix.length, code).toBeGreaterThan(5);
    }
  });

  it('gives calls that can be sent as they are and mend what was found', () => {
    /** Codes whose findings come without a call: somebody has to decide something first. */
    const asks: FilmIssueCode[] = [];
    for (const [code, make] of Object.entries(CASES) as [FilmIssueCode, (e: FilmEditor) => void][]) {
      const e = cut();
      e.ok('film.settings', { title: 'The Mill' });
      make(e);
      const left = () => filmChecks(e.doc, { desk: false }).filter((f) => f.code === code && f.call);
      let found = left();
      if (!found.length) {
        asks.push(code);
        continue;
      }
      // one call mends one finding: the next round tells of the others
      for (let round = 0; found.length && round < 8; round++) {
        const { operator, params } = found[0].call!;
        expect(JSON.stringify(params), code).not.toContain('<');
        e.ok(operator, params);
        found = left();
      }
      expect(found, code).toEqual([]);
    }
    expect(asks).toEqual([
      'no_script',
      'scene_number_twice',
      'no_scene',
      'unknown_scene',
      'no_camera',
      'missing_thing',
      'swing_outdated',
      'swing_missing',
      'fix_astray',
      'own_model_outdated',
      'not_final',
      'head_cut',
      'acting_fault',
      'not_acted',
      'plate_stale',
      'plate_short',
      'shot_too_long',
      'same_framing',
      'transition_no_handles',
      'enters_or_leaves',
      'strip_in_gap',
      'titles_overlap',
      'subtitles_overlap',
      'no_credits',
      'length_off',
      'notes_open',
      'approved_changed',
    ]);
  });

  it('tells who comes into a shot or leaves it from who is out of its picture', () => {
    const y = yardFilm('EXT. YARD - DAY\n\nPIP stands in the yard.\n', ['1']);
    y.box('Wall', [-3, -1.5, 1], [2, 1, 2]);
    y.ok('desk.actor_add', { kind: 'child', name: 'Pip', location: [-4, 0, 0] });
    const shoot = (name: string, from: number, to: number) =>
      y.ok('desk.shot_add', {
        name,
        frame_start: from,
        frame_end: to,
        subjects: ['Pip'],
        from_view: { position: [0, -6, 1], target: [0, 0, 0.7], lens_mm: 24 },
      });
    shoot('Behind the wall', 1, 97);
    shoot('Gone', 201, 297);
    y.ok('desk.actor_move', { actor: 'Pip', points: [[0, 0, 0]], frame_start: 1, frame_end: 80 });
    y.ok('desk.actor_move', { actor: 'Pip', points: [[9, 0, 0]], frame_start: 190, frame_end: 240 });
    const said = (y.ok('film.check', {}).findings as FilmFinding[]).flatMap((f) =>
      /subject_|enters/.test(f.code) ? [`${f.severity} ${f.code}: ${f.message}`] : [],
    );
    expect(said).toEqual([
      expect.stringMatching(/^error subject_out_of_frame: Pip is not in the frame of shot 'Gone'/),
      'info enters_or_leaves: Pip comes into the picture of shot Behind the wall',
    ]);
  });

  it('lets a line go on under the next picture, and says where its end is heard nowhere', () => {
    const e = cut();
    const text = 'Here we are. And now it rains.';
    const a = shot(e.doc, 0);
    const { strip: line, sound } = e.ok('sound.speak', { voice: 'GIRL', text, shot: 'A', frame: 10 });
    const length = e.doc.getSound(sound)!.duration * 24;
    expect(length).toBeGreaterThan(45);
    const plan = { purpose: 'SINGLE', who: ['ANNA'], what: '', text: '' };
    const lines = [{ line: 1, speaker: 'ANNA', text, frame: 10, length, skip: 0 }];
    e.doc.updateShotFilm(a, { plan: { ...plan, lines } });
    const told = () => filmChecks(e.doc).filter((f) => f.code === 'line_cut_off' && f.shot === a);
    expect(told()).toEqual([]);
    // its sound ends with the shot, is not heard, or the film is over then
    const set = (patch: object) => e.doc.updateStrip(line, patch);
    set({ frame_length: 38 });
    expect(told()).toHaveLength(1);
    set({ frame_length: 0 });
    expect(told()).toEqual([]);
    set({ mute: true });
    expect(told()).toHaveLength(1);
    set({ mute: false });
    e.ok('desk.shot_remove', { shots: ['B', 'C'] });
    expect(told()).toHaveLength(1);
  });

  it('says the worst first, and only what is asked for', () => {
    const { doc, ok, no } = cut();
    ok('film.shot', { shot: 'C', status: 'ANIMATION' });
    ok('film.note_set', { shot: 'A', text: 'Slower' });
    const all = ok('film.check', {});
    expect(all.findings[0]).toMatchObject({ code: 'no_camera', severity: 'error', shot_name: 'C' });
    expect(all.text.split('\n')[0]).toMatch(/^ERROR no_camera @ 00:00:04:00: Shot C has no camera\. /);
    expect(all.errors).toBe(1);
    expect(ok('film.check', { min_severity: 'warning' }).infos).toBe(0);
    // a scene there is not is no scene without faults
    expect(no('film.check', { scene: '77' })).toMatch(/no scene 77/);
    const a = ok('film.check', { shots: ['A'] });
    expect(new Set(a.findings.map((f: { shot: string }) => f.shot))).toEqual(new Set([shot(doc, 0)]));
  });

  it('has nothing against a film whose credits name everybody', () => {
    const e = cut();
    CASES.uncredited(e);
    e.ok('film.credits', {});
    expect(codes(filmChecks(e.doc))).not.toContain('uncredited');
    expect(codes(filmChecks(e.doc))).not.toContain('no_credits');
  });

  it('finds no fault in a film made with the operators alone', () => {
    const { doc, ok } = harbourFilm();
    ok('film.shots_from_script', {});
    ok('film.title', { preset: 'OPENING' });
    ok('film.title', { preset: 'THE_END' });
    ok('film.credits', {});
    ok('film.subtitles', {});
    const found = filmChecks(doc).filter((f) => f.severity !== 'info');
    expect(found.filter((f) => f.severity === 'error')).toEqual([]);
    expect([...codes(found)].filter((c) => c !== 'absent_in_frame')).toEqual(['no_sound']);
    const gull = filmChecks(doc).find((f) => f.code === 'no_camera')!;
    expect(gull.fix).toMatch(/^Make an object called 'a gull'/);
    // the same words every time
    expect(filmChecks(doc)).toEqual(filmChecks(doc));
  });
});

describe('film.describe', () => {
  it('tells scenes, shots, strips and what is missing, whole or one scene', () => {
    const { doc, ok } = harbourFilm();
    ok('film.shots_from_script', { cameras: 'NONE' });
    ok('film.title', { preset: 'OPENING' });
    const d = describeFilm(doc);
    for (const t of ['The Paper Boat', '1-010', '3-010', 'EXT. HARBOUR - DAWN']) expect(d.text).toContain(t);
    const one = ok('film.describe', { scene: '2' });
    expect(one.text).toContain('2-010');
    expect(one.text).not.toContain('1-010');
    expect(ok('film.describe', { detail: false }).text.length).toBeLessThan(d.text.length);
    expect(describeFilm(filmEditor().doc).text.length).toBeGreaterThan(0);
  });

  it('names who plays a part, also the figure that has only the name of the character', () => {
    const { doc, ok } = filmEditor();
    ok('film.script_set', { text: 'INT. MILL - DAY\n\nPIP\nHello?\n\nTOVE\nHello!\n' });
    ok('film.script_breakdown', { apply: true });
    expect(describeFilm(doc).text).toContain('Cast: PIP (not cast), TOVE (not cast).');
    ok('desk.actor_add', { name: 'Tove', kind: 'child' });
    const d = describeFilm(doc);
    expect(d.text).toContain('Cast: PIP (not cast), TOVE (played by Tove).');
    expect(d.cast.map((r) => r.actor)).toEqual([null, 'Tove']);
  });
});
