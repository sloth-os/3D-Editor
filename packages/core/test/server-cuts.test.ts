import { beforeEach, describe, expect, it } from 'vitest';
import {
  SceneDoc,
  applyPatch,
  createEditorState,
  createOperatorRegistry,
  diffDocs,
  filmStrips,
  filmTimeline,
  getShots,
  presentCut,
  restoreState,
  savedCuts,
  setShots,
  takeBack,
  type OperatorContext,
} from '../src/index';

import { marksStand } from '../src/film/camera-mark';
import { yardFilm } from './film-yard-fixture';

/* Other cuts of a film over the same scene (docs/film-editing.md "Other cuts"). */

const registry = createOperatorRegistry();
let doc: SceneDoc;
let warned: string[] = [];

function tryRun(operator: string, params: object = {}) {
  return registry.run(
    {
      doc,
      state: createEditorState(),
      origin: doc.origin,
      source: 'mcp',
      report: (_level: string, message: string) => warned.push(message),
    } as unknown as OperatorContext,
    operator,
    params,
  );
}
function run<T = Record<string, unknown>>(operator: string, params: object = {}): T {
  const r = tryRun(operator, params);
  if (!r.ok) throw new Error(`${operator}: ${r.error}`);
  return r.result as T;
}
const order = (d = doc) => filmTimeline(d).shots.map((s) => `${s.shot.name} ${s.length}`);
/** Where the strips are heard and seen, in frames of the scene's shots. */
const laid = (d = doc) =>
  filmStrips(d, filmTimeline(d), { muted: true })
    .map((s) => `${s.strip.name} ${s.start}+${s.length}`)
    .sort();
/** All of the film but the cuts beside it. */
const film = () => ({
  shots: getShots(doc),
  kept: Object.fromEntries([...doc.map('shot_film').entries()].map(([k, v]) => [k, JSON.stringify(v)])),
  strips: doc.listStrips(),
  markers: doc.listMarkers(),
});

beforeEach(() => {
  warned = [];
  doc = SceneDoc.create({ name: 'Film', empty: true });
  for (const [name, from, to] of [
    ['1', 1, 48],
    ['2', 49, 96],
    ['3', 97, 144],
  ] as const)
    run('desk.shot_add', {
      name,
      from_view: { position: [0, -4, 1.5], target: [0, 0, 1], lens_mm: 35 },
      frame_start: from,
      frame_end: to,
      solve: false,
    });
  run('film.title', { preset: 'OPENING', text: 'THE GATE', frame: 0, length: 24 });
  doc.addStrip({
    type: 'SUBTITLE',
    name: 'line',
    text: 'Hello',
    shot: getShots(doc)[2]!.id,
    frame_start: 10,
    frame_length: 24,
  });
  doc.addMarker({ name: 'bell', frame: 100, space: 'FILM' });
});

describe('another cut', () => {
  it('is kept beside the film and comes back as it was, and so does the one it took the place of', () => {
    const main = film();
    expect(run('film.cut_save', { name: 'Short' })).toMatchObject({
      kept: { name: 'Short', shots: 3, seconds: 6 },
      present: 'Main',
    });
    run('film.cut_use', { name: 'Short' });
    expect(presentCut(doc)).toBe('Short');
    expect(film()).toEqual(main);
    run('film.reorder', { shots: ['3'], before: '1' });
    run('desk.shot_remove', { shots: ['2'] });
    run('film.title', { preset: 'CAPTION', text: 'A SHORT ONE', frame: 24, length: 24 });
    const short = film();
    expect(order()).toEqual(['3 48', '1 48']);

    run('film.cut_use', { name: 'Main' });
    expect(film()).toEqual(main);
    expect(order()).toEqual(['1 48', '2 48', '3 48']);
    expect(run('film.cuts')).toEqual({
      present: { name: 'Main', shots: 3, seconds: 6 },
      aside: [{ name: 'Short', shots: 2, seconds: 4 }],
    });
    run('film.cut_use', { name: 'short' });
    expect(film()).toEqual(short);
    expect(warned.filter((w) => /gone/.test(w))).toEqual([]);
  });

  it('keeps its approvals, which the other one does not have', () => {
    run('film.cut_save', { name: 'Free' });
    run('film.approve', { shots: ['1'], by: 'Ana' });
    run('film.cut_use', { name: 'Free', present_as: 'Approved' });
    expect(doc.approvedShots().size).toBe(0);
    run('desk.shot_remove', { shots: ['1'] });
    run('film.cut_use', { name: 'Approved' });
    expect([...doc.approvedShots().values()].map((a) => a.by)).toEqual(['Ana']);
    expect(tryRun('desk.shot_remove', { shots: ['1'] }).error).toMatch(/approved by Ana/);
  });

  it('goes along when the scene gets time or loses it', () => {
    run('film.cut_save', { name: 'Turned' });
    run('film.cut_use', { name: 'Turned' });
    run('film.reorder', { shots: ['2'], before: '1' });
    run('film.reorder', { shots: ['3'], before: '2' });
    expect(laid()).toEqual(['Opening: THE GATE 96+24', 'line 10+24']);
    run('film.cut_use', { name: 'Main' });
    run('film.shot_time', { shot: '2', by: 1 });
    expect(order()).toEqual(['1 48', '2 72', '3 48']);
    const [cut] = savedCuts(doc);
    const range = (name: string) => {
      const of = (list: { name: string; frame_start: number; frame_end: number }[]) => {
        const s = list.find((x) => x.name === name)!;
        return [s.frame_start, s.frame_end];
      };
      expect(of(cut!.shots)).toEqual(of(getShots(doc)));
      return of(cut!.shots);
    };
    expect(['1', '2', '3'].map(range)).toEqual([
      [1, 48],
      [49, 120],
      [121, 168],
    ]);
    expect(cut!.shots.every((s) => s.camera)).toBe(true);
    expect(cut!.seconds).toBe(7);
    run('film.cut_use', { name: 'Turned' });
    expect(order()).toEqual(['3 48', '2 72', '1 48']);
    // what belongs to a shot is where that is now
    expect(laid()).toEqual(['Opening: THE GATE 120+24', 'line 10+24']);
    run('film.shot_time', { shot: '2', by: -1 });
    run('film.cut_use', { name: 'Main' });
    expect(order()).toEqual(['1 48', '2 48', '3 48']);
  });

  it('is refused and removed in words', () => {
    run('film.cut_save', { name: 'Short' });
    const error = (operator: string, params: object) => tryRun(operator, params).error;
    expect(error('film.cut_save', { name: 'Main' })).toMatch(/is called 'Main' itself/);
    expect(error('film.cut_save', { name: 'short' })).toMatch(/already.*replace: true/);
    expect(error('film.cut_use', { name: 'Long' })).toMatch(/no cut 'Long'; there are 'Short'/);
    expect(error('film.cut_use', { name: 'main' })).toMatch(/in the film already/);
    expect(error('film.cut_use', { name: 'Short', present_as: 'SHORT' })).toMatch(/present_as/);
    expect(error('film.cut_remove', { name: 'Main' })).toMatch(/use another one first/);
    run('film.cut_save', { name: 'Short', replace: true });
    expect(run('film.cut_remove', { name: 'Short' })).toEqual({ removed: 'Short' });
    expect(savedCuts(doc)).toEqual([]);
    doc = SceneDoc.create({ empty: true });
    expect(error('film.cut_save', { name: 'Nothing' })).toMatch(/no shots/);
  });

  it('says whose camera is gone, and is not among the settings of the film', () => {
    run('film.cut_save', { name: 'Short' });
    doc.removeObject(getShots(doc)[1]!.camera!);
    expect(Object.keys(doc.getFilm()).some((k) => k.startsWith('cut:'))).toBe(false);
    run('film.cut_use', { name: 'Short' });
    expect(warned.join()).toMatch(/cameras of these shots are gone from the scene: 2/);
  });

  it('keeps the cameras it sees through when shots leave the film', () => {
    run('film.cut_save', { name: 'Short' });
    const { camera } = getShots(doc)[1]!;
    const gone = { shots: ['2'], delete_cameras: true };
    expect(run('desk.shot_remove', gone)).toMatchObject({ deleted_cameras: [] });
    run('film.cut_use', { name: 'Short' });
    expect(getShots(doc)[1]!.camera).toBe(camera);
    expect(warned.join()).not.toMatch(/gone/);
    run('film.cut_remove', { name: 'Main' });
    expect(run('desk.shot_remove', gone)).toMatchObject({ deleted_cameras: [camera] });
  });

  it('keeps the sounds, pictures and typefaces it uses, whoever takes out what nothing uses', () => {
    const { sound } = run<{ sound: string }>('sound.generate', { generator: 'sfx.bell', name: 'Bell' });
    const gun = run<{ sound: string }>('sound.generate', { generator: 'sfx.bell', name: 'Spare', seed: 9 });
    run('film.strip_add', { type: 'SOUND', sound, shot: '2' });
    const font = doc.addFont({ name: 'Hand', family: 'Hand' }, new Uint8Array([1, 2, 3]));
    const title = doc.listStrips().find((s) => s.type === 'TITLE')!;
    doc.updateStrip(title.id, { style: { ...title.style, font } });
    run('film.board', { shot: '2' });
    const panel = doc.getShotFilm(getShots(doc)[1]!.id).board!;
    expect(doc.getImage(panel)).toBeTruthy();
    run('film.cut_save', { name: 'Short' });

    for (const s of doc.listStrips()) doc.removeStrip(s.id);
    run('film.board', { shot: '2', pencil: false });
    expect(doc.getShotFilm(getShots(doc)[1]!.id).board).not.toBe(panel);
    const used = new Map(
      run<{ items: { id: string; used_by: string[] }[] }>('film.media').items.map((x) => [x.id, x.used_by]),
    );
    for (const id of [sound, font, panel]) expect(used.get(id)).toEqual(['cut Short']);
    expect(used.get(gun.sound)).toEqual([]);
    expect(run('sound.remove_unused')).toMatchObject({ names: ['Spare'] });
    run('film.media_set', { remove: true });
    expect([doc.getSound(sound), doc.getFont(font), doc.getImage(panel)].every(Boolean)).toBe(true);
    expect(run('film.font_remove', { font })).toMatchObject({
      titles_changed: [`${title.name} (cut Short)`],
    });

    run('film.cut_use', { name: 'Short' });
    expect(warned.join()).not.toMatch(/gone/);
    expect(doc.listStrips().find((s) => s.type === 'TITLE')!.style.font).toBeNull();
    expect(doc.listStrips().some((s) => s.sound === sound)).toBe(true);
  });

  it('is one change, and stays when the project is restored to what it was before', () => {
    const before = SceneDoc.fromUpdate(doc.encodeState());
    run('film.cut_save', { name: 'Short' });
    run('film.reorder', { shots: ['2'], before: '1' });
    run('film.reorder', { shots: ['3'], before: '2' });
    applyPatch(doc, restoreState(doc, before).patch);
    expect(order()).toEqual(['1 48', '2 48', '3 48']);
    expect(savedCuts(doc).map((c) => c.name)).toEqual(['Short']);
    expect(Object.keys(diffDocs(before, doc).keys.film?.set ?? {})).toEqual(['cut:short']);
  });

  it('has its cameras and sounds, and the scene at the time of its shots, after the project went back', () => {
    const before = SceneDoc.fromUpdate(doc.encodeState());
    run('film.shot_time', { shot: '1', by: 1 });
    run('desk.shot_add', {
      name: '4',
      from_view: { position: [0, -6, 2], target: [0, 0, 1], lens_mm: 50 },
      frame_start: 169,
      frame_end: 192,
      solve: false,
    });
    const camera = getShots(doc)[3]!.camera!;
    const { sound } = run<{ sound: string }>('sound.generate', { generator: 'sfx.bell', name: 'Bell' });
    run('film.strip_add', { type: 'SOUND', sound, shot: '4' });
    run('film.cut_save', { name: 'Long' });
    expect(order()).toEqual(['1 72', '2 48', '3 48', '4 24']);
    const r = restoreState(doc, before);
    expect(r.told.left).toEqual([]);
    applyPatch(doc, r.patch);
    expect(order()).toEqual(['1 48', '2 48', '3 48']);
    run('film.cut_use', { name: 'Long' });
    expect(warned.join()).not.toMatch(/gone/);
    expect(getShots(doc).map((s) => [s.frame_start, s.frame_end])).toEqual([
      [1, 48],
      [49, 96],
      [97, 144],
      [145, 168],
    ]);
    expect(doc.getObject(getShots(doc)[3]!.camera!)!.id).toBe(camera);
    expect(doc.listStrips().some((s) => s.sound === sound && doc.getSound(sound))).toBe(true);
  });

  it('says which shots and people it loses when the project goes back, and gets a name of its own', () => {
    run('film.cut_save', { name: 'Short' });
    const before = SceneDoc.fromUpdate(doc.encodeState());
    run('film.shot_time', { shot: '1', by: 1 });
    // a shot of the time that was put in, and somebody who was not there
    const { actor } = run<{ actor: string }>('desk.actor_add', { kind: 'woman', name: 'ANA' });
    run('film.trim', { shot: '1', end_by: -1 });
    run('desk.shot_add', {
      name: 'Insert',
      from_view: { position: [0, -6, 2], target: [0, 0, 1], lens_mm: 50 },
      frame_start: 49,
      frame_end: 72,
      solve: false,
    });
    setShots(
      doc,
      getShots(doc).map((s) => (s.name === '2' ? { ...s, subjects: [actor] } : s)),
    );
    run('film.cut_use', { name: 'Short' });
    const { patch, told } = restoreState(doc, before);
    applyPatch(doc, patch);
    expect(savedCuts(doc).map((c) => c.name)).toEqual(['Main (later)', 'Short']);
    expect(told.left.join()).toMatch(/Main has lost Insert.*Main shows ANA.*is called Main \(later\) now/);
    run('film.cut_use', { name: 'Main (later)' });
    expect(order()).toEqual(['1 48', '2 48', '3 48']);
  });

  it('keeps the marks of a camera in the cut aside, and in a shot that is taken back', () => {
    const y = yardFilm('EXT. YARD - DAY\n\nANNA stands at the gate. BEN waits by the bench.\n');
    for (const name of ['Anna', 'Ben']) y.actor(name);
    for (const [name, from, to] of [
      ['Before', 1, 48],
      ['Take', 49, 240],
    ] as const) {
      y.ok('desk.shot_add', {
        name,
        frame_start: from,
        frame_end: to,
        subjects: ['Anna'],
        from_view: { position: [0, -5, 1.5], target: [0, 0, 1.4], lens_mm: 35 },
      });
      y.ok('film.shot', { shot: name, scene: '1' });
    }
    y.ok('film.stage', {
      scene: '1',
      places: [
        { who: 'Anna', at: [0, 0, 0], facing: 0 },
        { who: 'Ben', at: [4, 0, 0], facing: 0 },
      ],
    });
    y.ok('film.camera', {
      shot: 'Take',
      marks: [
        { who: 'Anna', framing: 'medium' },
        { time: 3, travel: 1, who: 'Ben', framing: 'medium' },
      ],
    });
    const take = (d = y.doc) => getShots(d).find((s) => s.name === 'Take')!;
    const good = SceneDoc.fromUpdate(y.doc.encodeState());
    expect(marksStand(good, take(good))).toBe(true);
    y.ok('film.cut_save', { name: 'Other' });
    y.ok('film.shot_time', { shot: 'Before', by: 1 });
    expect(marksStand(y.doc, take())).toBe(true);
    y.ok('film.cut_use', { name: 'Other' });
    expect(take().frame_start).toBe(73);
    expect(marksStand(y.doc, take())).toBe(true);

    y.ok('desk.shot_remove', { shots: ['Take'] });
    y.doc.removeObject(take(good).camera!);
    applyPatch(y.doc, takeBack(y.doc, good, { shots: ['Take'] }, (u) => SceneDoc.fromUpdate(u)).patch);
    expect(marksStand(y.doc, take())).toBe(true);
  });
});

describe('two people who take two cuts into use at the same time', () => {
  it('leave one of them in the film and the other one aside', () => {
    for (const name of ['A', 'B']) run('film.cut_save', { name });
    run('film.cut_use', { name: 'A' });
    run('film.reorder', { shots: ['3'], before: '1' });
    const a = order();
    run('film.cut_use', { name: 'B' });
    run('desk.shot_remove', { shots: ['1'] });
    const b = order();
    run('film.cut_use', { name: 'Main' });
    const [one, two] = [doc.encodeState(), doc.encodeState()].map((u) => SceneDoc.fromUpdate(u));
    for (const [d, name] of [
      [one!, 'A'],
      [two!, 'B'],
    ] as const) {
      doc = d;
      run('film.cut_use', { name });
      expect(savedCuts(d).map((c) => c.name)).toEqual([name === 'A' ? 'B' : 'A', 'Main']);
    }
    const [u, v] = [one!.encodeState(), two!.encodeState()];
    one!.applyUpdate(v, 'other');
    two!.applyUpdate(u, 'other');
    for (const d of [one!, two!]) {
      const present = presentCut(d);
      expect(savedCuts(d).map((c) => c.name)).toEqual([present === 'A' ? 'B' : 'A', 'Main']);
      doc = d;
      run('film.cut_use', { name: present === 'A' ? 'B' : 'A' });
      expect(order()).toEqual(present === 'A' ? b : a);
    }
  });

  it('do not see the entry of the cut in the film, also when it gets another name', () => {
    run('film.cut_save', { name: 'A' });
    run('film.cut_use', { name: 'A' });
    expect(tryRun('film.cut_use', { name: 'a' }).error).toMatch(/in the film already/);
    expect(tryRun('film.cut_remove', { name: 'A' }).error).toMatch(/cut in the film/);
    run('film.cut_use', { name: 'Main', present_as: 'Long' });
    expect(savedCuts(doc).map((c) => c.name)).toEqual(['Long']);
    run('film.cut_use', { name: 'Long' });
    expect(savedCuts(doc).map((c) => c.name)).toEqual(['Main']);
  });
});
