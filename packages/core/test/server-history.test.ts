import { beforeEach, describe, expect, it } from 'vitest';
import {
  CAREFUL_OPERATORS,
  FrameState,
  SceneDoc,
  SceneEvaluator,
  applyPatch,
  compareFilms,
  createFCurve,
  createOperatorRegistry,
  diffDocs,
  evaluateFCurve,
  getShots,
  insertKeyframe,
  packPatch,
  patchIsEmpty,
  readPatch,
  replacesMuch,
  restoreState,
  stateCounts,
  takeBack,
  type DocPatch,
  type TakeBack,
} from '../src';
import { FaceTimeline, type IdleEvent } from '../src/character/face-track';
import { shownParts } from '../src/film/shown';
import { spliceFaceEvents } from '../src/history/face';
import { filmEditor } from './film-script-fixture';

const SCRIPT = `INT. KITCHEN - DAY

ANA and BEN stand at the table.

ANA
Did you hear that?

BEN
It was only the wind.

EXT. YARD - NIGHT

Ana walks to the gate.
`;

let doc: SceneDoc;
let ok: ReturnType<typeof filmEditor>['ok'];
let ana: string;
let ben: string;
let lamp: string;

const open = (update: Uint8Array) => SceneDoc.fromUpdate(update);
const kept = () => open(doc.encodeState());
const shot = (name: string, of: SceneDoc = doc) => getShots(of).find((s) => s.name === name)!;
const take = (old: SceneDoc, what: TakeBack) => {
  const r = takeBack(doc, old, what, open);
  applyPatch(doc, r.patch);
  return r.told;
};
/** A key of somebody's place from left to right. */
const key = (id: string, frame: number, x: number) => {
  const have = doc.listFCurves(id).find((c) => c.path === 'location' && c.index === 0);
  const c = have ?? createFCurve({ target_type: 'object', target_id: id, path: 'location', index: 0 });
  doc.setFCurve(insertKeyframe(c, frame, x));
};
/** What is seen of a shot, and every curve at each of its frames. */
const seen = (name: string, of: SceneDoc = doc) => {
  const s = shot(name, of);
  const curves = of.listFCurves().map((c) => {
    const at: number[] = [];
    for (let f = s.frame_start; f <= s.frame_end; f++)
      at.push(Number((evaluateFCurve(c, f) ?? 0).toFixed(4)));
    return at.some((v) => v !== at[0]) ? `${c.target_id} ${c.path} ${c.index} ${at.join()}` : '';
  });
  return { parts: shownParts(of, s), moves: curves.filter(Boolean).sort() };
};

beforeEach(() => {
  ({ doc, ok } = filmEditor());
  ok('film.script_set', { text: SCRIPT });
  ok('film.script_breakdown', { apply: true });
  for (const [name, x] of [
    ['ANA', 0],
    ['BEN', 1.4],
  ] as const) {
    const a = ok('desk.actor_add', { kind: name === 'ANA' ? 'woman' : 'man', name, location: [x, 0, 0] }) as {
      actor: string;
    };
    ok('film.role', { name, actor: a.actor });
    if (name === 'ANA') ana = a.actor;
    else ben = a.actor;
  }
  lamp = (
    ok('object.light_add', { type: 'AREA', name: 'Window light', location: [2, -2, 3] }) as { object: string }
  ).object;
  for (const [name, from, to, scene] of [
    ['1-010', 1, 48, '1'],
    ['1-020', 49, 96, '1'],
    ['2-010', 97, 168, '2'],
  ] as const) {
    ok('desk.shot_add', {
      name,
      from_view: { position: [0.7, -4, 1.5], target: [0.7, 0, 1.3], lens_mm: 35 },
      frame_start: from,
      frame_end: to,
      solve: false,
    });
    ok('film.shot', { shot: name, scene });
  }
  // Ben walks over all three shots
  for (const [frame, x] of [
    [1, 1.4],
    [60, 2],
    [90, 3],
    [168, 0],
  ] as const)
    key(ben, frame, x);
});

describe('the difference between two states', () => {
  it('is nothing between a document and its copy, and survives being sent', () => {
    const old = kept();
    expect(patchIsEmpty(diffDocs(doc, old))).toBe(true);
    ok('light.properties_set', { object: lamp, energy: 900 });
    ok('film.script_set', { text: SCRIPT.replace('wind', 'cat') });
    ok('object.delete', { objects: [ana] });
    const patch = diffDocs(doc, old);
    expect(patchIsEmpty(patch)).toBe(false);
    const { patch: back, told } = readPatch(packPatch(patch, { taken: ['x'] }, 'p'), 'p');
    expect(told).toEqual({ taken: ['x'] });
    applyPatch(doc, back);
    expect(patchIsEmpty(diffDocs(doc, old))).toBe(true);
    expect(doc.toSnapshot()).toEqual(old.toSnapshot());
  });

  it('is not read when it is for another project, cut short, changed on the way or no such thing', () => {
    const old = kept();
    ok('light.properties_set', { object: lamp, energy: 900 });
    ok('film.settings', { fade_in: 9 });
    const bytes = packPatch(diffDocs(doc, old), null, 'p');
    expect(() => readPatch(bytes, 'q')).toThrow(/for another project/);
    for (let n = 0; n < bytes.length; n++) expect(() => readPatch(bytes.slice(0, n), 'p')).toThrow();
    for (let i = 0; i < bytes.length; i++) {
      const other = bytes.slice();
      other[i] = other[i]! ^ 5;
      expect(() => readPatch(other, 'p')).toThrow();
    }
    expect(() => readPatch(new TextEncoder().encode('<!doctype html>'), 'p')).toThrow(/load the page/);
    // whole, and yet nothing that can be written
    const wrong = [
      { keys: { film: { set: {} } }, blocks: {} },
      { keys: { nothing: { set: {}, clear: [] } }, blocks: {} },
      { keys: { meta: { set: { name: 'x' }, clear: [] } }, blocks: {} },
      { keys: {}, blocks: { objects: { a: 'gone' } } },
      { keys: {}, blocks: {}, script: 5 },
    ];
    for (const w of wrong)
      expect(() => readPatch(packPatch(w as unknown as DocPatch, null, 'p'), 'p')).toThrow(/arrive whole/);
  });

  it('counts a state', () => {
    expect(stateCounts(doc)).toEqual({ shots: 3, seconds: 7, objects: doc.map('objects').size });
  });
});

describe('going back to a state', () => {
  it('leaves an approval that was given since, of a shot that is the same', () => {
    const old = kept();
    ok('film.approve', { shots: ['1-010'], by: 'Ana' });
    ok('light.properties_set', { object: lamp, energy: 900 });
    applyPatch(doc, restoreState(doc, old).patch);
    expect(doc.approvedShots().size).toBe(1);
    expect(doc.getLight(doc.getObject(lamp)!.data!)!.energy).not.toBe(900);
  });

  it('is refused when an approved shot was otherwise, unless told that approvals may go', () => {
    const old = kept();
    ok('film.shot_time', { shot: '1-010', by: 1 });
    ok('film.approve', { shots: ['1-010'], by: 'Ana' });
    expect(() => restoreState(doc, old)).toThrow(/1-010 is approved and was otherwise/);
    const r = restoreState(doc, old, { approved: true });
    expect(r.told.approved).toEqual(['1-010']);
    applyPatch(doc, r.patch);
    expect(patchIsEmpty(diffDocs(doc, old))).toBe(true);
  });
});

describe('a sound that is in another shot by now', () => {
  const where = () =>
    doc
      .listStrips()
      .map((s) => `${s.name} in ${getShots(doc).find((x) => x.id === s.shot)?.name}`)
      .sort();
  const moved = (bus: 'EFFECTS' | 'DIALOGUE') => {
    const id = doc.addStrip({
      type: 'SOUND',
      name: 'Bell',
      bus,
      shot: getShots(doc)[1]!.id,
      frame_start: 5,
      frame_length: 20,
    });
    const old = kept();
    doc.updateStrip(id, { shot: getShots(doc)[2]!.id });
    return old;
  };

  it('stays there, and the shot has one of its own', () => {
    const old = moved('EFFECTS');
    const told = take(old, { shots: ['1-020'] });
    expect(where()).toEqual(['Bell in 2-010', 'Bell.001 in 1-020']);
    expect(told.left.join()).toMatch(/Bell is in shot 2-010 now and stays there: 1-020 has one of its own/);
    // once more: still one of each
    take(old, { shots: ['1-020'] });
    expect(where().map((w) => w.split(' in ')[1])).toEqual(['2-010', '1-020']);
  });

  it('goes back when both shots are taken back', () => {
    const old = moved('EFFECTS');
    expect(take(old, { shots: ['1-020', '2-010'] }).left).toEqual([]);
    expect(where()).toEqual(['Bell in 1-020']);
  });

  it('is not said twice when it is a line, and not taken out of an approved shot', () => {
    const old = moved('DIALOGUE');
    ok('film.approve', { shots: ['2-010'], by: 'Mara' });
    expect(() => take(old, { shots: ['1-020'] })).toThrow(/2-010 is approved by Mara.*Bell/);
    ok('film.approve', { shots: ['2-010'], remove: true });
    expect(take(old, { shots: ['1-020'] }).left.join()).toMatch(/Bell is no longer in shot 2-010/);
    expect(where()).toEqual(['Bell in 1-020']);
  });
});

describe('an approved shot', () => {
  it('holds a restore up when it shows something else in that state, also when its own record is the same', () => {
    const old = kept();
    key(ben, 60, 4);
    ok('film.approve', { shots: ['1-020'], by: 'Mara' });
    expect(() => restoreState(doc, old)).toThrow(/1-020 is approved/);
    const r = restoreState(doc, old, { approved: true });
    expect(r.told.approved).toEqual(['1-020']);
    applyPatch(doc, r.patch);
    expect(doc.approvedShots().size).toBe(0);
    // what only the timing was approved of may look otherwise
    key(ben, 60, 4);
    ok('film.approve', { shots: ['1-020'], what: 'TIMING' });
    expect(restoreState(doc, old).told.approved).toEqual([]);
  });

  it('refuses somebody back who is otherwise in it, and lets them into the other shots', () => {
    const old = kept();
    key(ben, 60, 4);
    key(ben, 150, 4);
    ok('film.approve', { shots: ['1-020'], by: 'Mara' });
    const before = doc.encodeState();
    expect(() => take(old, { things: ['BEN'] })).toThrow(/1-020 is approved by Mara.*BEN.*`shots`/);
    expect(patchIsEmpty(diffDocs(doc, open(before)))).toBe(true);
    const approved = seen('1-020');
    expect(take(old, { things: ['BEN'], shots: ['2-010'] }).taken).toEqual(['BEN in 2-010']);
    expect(seen('1-020')).toEqual(approved);
    expect(seen('2-010')).toEqual(seen('2-010', old));
    // what is the same in it may come back
    ok('light.properties_set', { object: lamp, energy: 900 });
    ok('film.approve', { shots: ['1-020'], by: 'Mara' });
    doc.addObject({ type: 'EMPTY', name: 'Mark' });
    const later = kept();
    ok('object.rename', { object: 'Mark', name: 'Sign' });
    expect(take(later, { things: ['Mark'] }).taken).toEqual(['Mark']);
  });

  it('refuses a shot back that shows the same frames', () => {
    ok('desk.shot_add', {
      name: '1-020 B',
      from_view: { position: [2, -4, 1.5], target: [0.7, 0, 1.3], lens_mm: 50 },
      frame_start: 49,
      frame_end: 96,
      solve: false,
    });
    const old = kept();
    key(ben, 60, 4);
    ok('film.approve', { shots: ['1-020'], by: 'Mara' });
    expect(() => take(old, { shots: ['1-020 B'] })).toThrow(/1-020 is approved by Mara/);
  });
});

describe('a shot taken back', () => {
  it('has its entry, camera, time and acting again, and its neighbours stay as they are', () => {
    const old = kept();
    const was = seen('1-020', old);
    ok('film.shot', { shot: '1-020', speed: 1, status: 'ANIMATION' });
    ok('object.transform_set', { objects: [shot('1-020').camera!], location: [5, 5, 5] });
    key(ben, 70, 9);
    const beside = [seen('1-010'), seen('2-010')];
    const others = doc.listObjects().filter((o) => o.id !== shot('1-020').camera);
    expect(seen('1-020')).not.toEqual(was);
    const told = take(old, { shots: ['1-020'] });
    expect(told).toMatchObject({ taken: ['shot 1-020'], left: [] });
    expect(seen('1-020')).toEqual(was);
    expect([seen('1-010'), seen('2-010')]).toEqual(beside);
    expect(doc.listObjects().filter((o) => o.id !== shot('1-020').camera)).toEqual(others);
    expect(doc.getShotFilm(shot('1-020').id)).toEqual(old.getShotFilm(shot('1-020').id));
  });

  it('comes back between its neighbours when it was deleted', () => {
    const old = kept();
    ok('desk.shot_remove', { shots: ['1-020'] });
    expect(getShots(doc).map((s) => s.name)).toEqual(['1-010', '2-010']);
    const beside = [seen('1-010'), seen('2-010')];
    take(old, { shots: ['1-020'] });
    expect(getShots(doc).map((s) => s.name)).toEqual(['1-010', '1-020', '2-010']);
    expect(seen('1-020').moves).toEqual(seen('1-020', old).moves);
    expect([seen('1-010'), seen('2-010')]).toEqual(beside);
  });

  it('gets its length again without moving what others show', () => {
    const old = kept();
    ok('film.shot_time', { shot: '1-020', by: -1 });
    const beside = [seen('1-010').moves, seen('2-010').moves];
    take(old, { shots: ['1-020'] });
    const s = shot('1-020');
    expect(s.frame_end - s.frame_start).toBe(47);
    expect([seen('1-010').moves, seen('2-010').moves]).toEqual(beside);
    const ranges = getShots(doc).map((x) => [x.frame_start, x.frame_end]);
    for (let i = 1; i < ranges.length; i++) expect(ranges[i]![0]).toBeGreaterThan(ranges[i - 1]![1]!);
  });

  it('has its pins and corrections again, and its neighbours keep theirs', () => {
    const fix = (name: string, frame: number, more: object = {}) =>
      ok('anim.fix', { object: 'BEN', name, frame, turn: { head: [9, 0, 0] }, ...more });
    const pin = (from: number, until: number) =>
      ok('anim.pin', { actor: 'BEN', parts: ['foot.L'], from, until });
    fix('In the first', 20);
    fix('In the second', 60, { from: 55, until: 70 });
    fix('All along', 60, { from: 40, until: 110, turn: { chest: [4, 0, 0] } });
    fix('The same', 60, { from: 30, until: 120, turn: { 'forearm.R': [4, 0, 0] } });
    pin(62, 75);
    const old = kept();
    const held = (of: SceneDoc, name: string) => {
      const s = shot(name, of);
      return [s.frame_start, s.frame_start + 15, s.frame_end].map((f) => {
        const fs = new FrameState(of, f);
        return ['head', 'chest', 'forearm.R', 'foot.L'].map((b) =>
          fs.boneMatrix(ben, b)!.matrix.map((v) => Math.round(v * 1e5)),
        );
      });
    };
    const was = held(old, '1-020');

    ok('anim.fix_update', { object: 'BEN', fixes: ['In the first'], amount: 0.5 });
    ok('anim.fix_remove', { object: 'BEN', fixes: ['In the second'] });
    ok('anim.fix_update', { object: 'BEN', fixes: ['All along'], amount: 2 });
    fix('Since then', 80, { from: 78, until: 82 });
    ok('anim.pin_remove', { actor: 'BEN' });
    ok('film.shot_time', { shot: '1-010', by: 1, at: 1.9 });
    const beside = ['1-010', '2-010'].map((n) => held(doc, n));
    expect(held(doc, '1-020')).not.toEqual(was);
    take(old, { shots: ['1-020'] });

    expect(held(doc, '1-020')).toEqual(was);
    expect(['1-010', '2-010'].map((n) => held(doc, n))).toEqual(beside);
    // what reached over the cuts was cut there, but for what is the same in both
    const list = doc.getObject(ben)!.pose.fixes!;
    expect(list.map((f) => [f.name, f.from, f.until, f.amount ?? 1]).sort()).toEqual([
      ['All along', 40, 72, 2],
      ['All along.001', 121, 134, 2],
      ['All along.002', 73, 120, 1],
      ['In the first', 1, 72, 0.5],
      ['In the second', 79, 94, 1],
      ['The same', 30, 144, 1],
    ]);
    expect(new Set(list.map((f) => f.id)).size).toBe(list.length);
    expect(doc.getObject(ben)!.pose.pins).toMatchObject([{ part: 'foot.L', from: 86, until: 99 }]);
  });

  it('has the surfaces again that were corrected in it, and its neighbours keep theirs', () => {
    const bump = (name: string, frame: number, by: number, more: object = {}) =>
      ok('anim.fix_surface', {
        object: 'BEN',
        part: 'BEN.hand.R',
        name,
        frame,
        at: ['hand.R'],
        push: by,
        ...more,
      });
    bump('In the first', 20, 0.01);
    bump('In the second', 60, 0.02, { from: 55, until: 70 });
    const old = kept();
    const part = doc.listObjects().find((o) => o.parent === ben && Object.keys(o.surfaces ?? {}).length)!;
    const skin = (of: SceneDoc, name: string) => {
      const s = shot(name, of);
      const ev = new SceneEvaluator(of);
      return [s.frame_start + 11, s.frame_start + 19].map((f) =>
        ev
          .evaluate(f, { forRender: true })
          .byId.get(part.id)!
          .mesh!.positions.map((v) => Math.round(v * 1e5)),
      );
    };
    const was = skin(old, '1-020');

    ok('anim.fix_remove', { object: 'BEN', fixes: ['In the second'] });
    bump('In the first', 20, 0.02);
    const beside = skin(doc, '1-010');
    expect(beside).not.toEqual(skin(old, '1-010'));
    expect(skin(doc, '1-020')).not.toEqual(was);
    take(old, { shots: ['1-020'] });
    expect(skin(doc, '1-020')).toEqual(was);
    expect(skin(doc, '1-010')).toEqual(beside);
    // and the whole figure as it was then, with no surface left that nobody asks for
    take(old, { things: ['BEN'] });
    expect(['1-010', '1-020'].map((n) => skin(doc, n))).toEqual(['1-010', '1-020'].map((n) => skin(old, n)));
    expect(Object.keys(doc.getObject(part.id)!.surfaces!).sort()).toEqual(
      Object.keys(old.getObject(part.id)!.surfaces!).sort(),
    );
  });

  it('shows its first frames as they were when the first key of somebody lies in the middle of a shot', () => {
    const at = (id: string, frame: number, of = doc) =>
      evaluateFCurve(
        of.listFCurves(id).find((c) => c.path === 'location' && c.index === 0)!,
        frame,
      );
    // she began to walk in the middle of 1-020, and walks in 1-010 since
    key(ana, 60, 0);
    key(ana, 90, 1);
    const old = kept();
    key(ana, 10, 0);
    key(ana, 40, 2);
    key(ana, 59, 2);
    expect(take(old, { shots: ['1-020'] })).toMatchObject({ left: [] });
    for (const f of [49, 55, 60, 75, 96]) expect(at(ana, f)).toBeCloseTo(at(ana, f, old)!, 6);
    expect(at(ana, 48)).toBeCloseTo(2, 6);
  });

  it('leaves the next shot as it is when somebody has their first key in the middle of that one', () => {
    key(ana, 60, 0);
    key(ana, 90, 2);
    const old = kept();
    const c = doc.listFCurves(ana)[0]!;
    doc.setFCurve({ ...c, keyframes: [] });
    key(ana, 120, 0);
    key(ana, 140, 1);
    const after = seen('2-010');
    take(old, { shots: ['1-020'] });
    expect(seen('1-020')).toEqual(seen('1-020', old));
    expect(seen('2-010')).toEqual(after);
  });

  it('is refused for an approved shot, and for a name that state does not know', () => {
    const old = kept();
    ok('film.approve', { shots: ['1-020'], by: 'Ana' });
    expect(() => take(old, { shots: ['1-020'] })).toThrow(/approved/);
    expect(() => take(old, { shots: ['1-02'] })).toThrow(/has no shot '1-02'.*1-010, 1-020, 2-010/);
    expect(() => take(old, {})).toThrow(/Say what to take back/);
  });

  it('brings only what one of them did in it when a thing is named too', () => {
    const old = kept();
    for (const id of [ana, ben]) key(id, 70, 9);
    take(old, { shots: ['1-020'], things: ['BEN'] });
    const at = (id: string, of: SceneDoc) =>
      evaluateFCurve(
        of.listFCurves(id).find((c) => c.path === 'location' && c.index === 0)!,
        70,
      );
    expect(at(ben, doc)).toBeCloseTo(at(ben, old)!, 5);
    expect(at(ana, doc)).toBe(9);
  });
});

describe('a thing taken back', () => {
  it('is there again with its acting, its role and its shots', () => {
    const old = kept();
    ok('object.delete', { objects: [ben] });
    expect(compareFilms(old, doc).things.gone).toEqual(['BEN']);
    ok('light.properties_set', { object: lamp, energy: 900 });
    const told = take(old, { things: ['BEN'] });
    expect(told).toMatchObject({ taken: ['BEN'], left: [] });
    expect(doc.listFCurves(ben)).toEqual(old.listFCurves(ben));
    expect(doc.getFilm().cast).toEqual(old.getFilm().cast);
    expect(doc.getLight(doc.getObject(lamp)!.data!)!.energy).toBe(900);
    expect(Object.keys(diffDocs(doc, old).blocks)).toEqual(['lights']);
  });

  it('wears in the scenes and shots what it wore, where nobody has said otherwise since', () => {
    ok('character.dress', { actor: 'ANA', preset: 'kara' });
    for (const n of ['1', '2']) ok('film.costume', { scene: n, who: 'ANA', wears: 'pyjamas' });
    ok('film.costume', { shots: '1-020', who: 'ANA', wears: 'a red coat' });
    const old = kept();
    const worn = (of: SceneDoc) => [
      ...['1', '2'].map((n) => of.getFilm().scenes[n].wears?.[ana]),
      of.getShotFilm(shot('1-020').id).wears?.[ana],
    ];
    const [night, , coat] = worn(old);
    expect([night, coat].every(Boolean)).toBe(true);
    ok('film.costume', { scene: '1', who: 'ANA', wears: 'usual' });
    ok('film.costume', { scene: '2', who: 'ANA', wears: null });
    ok('film.costume', { shots: '1-020', who: 'ANA', wears: null });
    ok('object.delete', { objects: [ana] });
    take(old, { things: ['ANA'] });
    expect(worn(doc)).toEqual(['usual', night, coat]);
  });

  it('takes the place of what it is now', () => {
    const old = kept();
    ok('object.transform_set', { objects: [lamp], location: [9, 9, 9] });
    take(old, { things: ['Window light'] });
    expect(doc.getObject(lamp)).toEqual(old.getObject(lamp));
    expect(() => take(old, { things: ['Nobody'] })).toThrow(/Nobody/);
  });
});

describe('comparing two states', () => {
  it('says which shots look, sound or last otherwise', () => {
    const old = kept();
    expect(compareFilms(old, doc)).toMatchObject({
      same: 3,
      changed: [],
      words: ['3 shots, 7 s; 3 are the same.'],
    });
    ok('film.shot_time', { shot: '2-010', by: 1 });
    ok('film.script_set', { text: doc.getScript().replace('gate', 'door') });
    const c = compareFilms(old, doc);
    expect(c.seconds).toEqual([7, 8]);
    expect(c.changed.at(-1)).toMatchObject({ shot: '2-010', seconds: [3, 4] });
    expect(c.script).toEqual([{ scene: '2', what: 'changed' }]);
    expect(c.words.join('\n')).toMatch(/2-010: .*lasts 4 s \(it was 3 s\)/);
    expect(c.words.at(-1)).toBe('Script: scene 2 reads otherwise.');
  });

  it('tells shots that came and went', () => {
    const old = kept();
    ok('desk.shot_remove', { shots: ['1-020'] });
    expect(compareFilms(old, doc)).toMatchObject({ gone: ['1-020'], added: [], shots: [3, 2] });
    expect(compareFilms(doc, old)).toMatchObject({ gone: [], added: ['1-020'] });
  });
});

describe('operators before which a state is kept', () => {
  it('are operators there are', () => {
    const known = new Set(
      createOperatorRegistry()
        .list()
        .map((o) => o.id),
    );
    expect(CAREFUL_OPERATORS.filter((id) => !known.has(id))).toEqual([]);
  });

  it('are those that replace much', () => {
    expect(replacesMuch('object.delete', { objects: [lamp] }, doc)).toBe(false);
    expect(replacesMuch('object.delete', { objects: [ben] }, doc)).toBe(true);
    expect(replacesMuch('object.delete', {}, doc, [ben])).toBe(true);
    expect(replacesMuch('film.shots_from_script', {}, doc)).toBe(false);
    expect(replacesMuch('film.shots_from_script', { replace: true }, doc)).toBe(true);
    expect(replacesMuch('film.script_breakdown', { apply: true }, doc)).toBe(true);
    expect(replacesMuch('object.delete', null, doc)).toBe(false);
    expect(replacesMuch('object.transform_set', {}, doc)).toBe(false);
  });
});

describe('a face over the seams of a stretch', () => {
  const idle = (seed: number, frame: number, end: number): IdleEvent => ({
    type: 'idle',
    frame,
    end,
    seed,
    fps: 24,
    blinks: 20,
    darts: 1,
    breath: 1,
  });
  const look = (t: FaceTimeline, from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) =>
      ['eyesX', 'eyesY', 'smile.L'].map((c) => Number(t.at(c, from + i).toFixed(6))),
    );

  it('idles and smiles in it as it did, and beside it as it does', () => {
    const have = [
      idle(1, 1, 400),
      { type: 'expression', frame: 80, name: 'joy', amount: 1, in: 6, hold: null, out: 6 },
    ] as const;
    const then = [
      idle(2, 50, 300),
      { type: 'expression', frame: 20, name: 'sad', amount: 1, in: 6, hold: null, out: 6 },
    ] as const;
    const s = { from: 100, to: 160, by: 0 };
    const next = spliceFaceEvents([...have], [...then], s)!;
    const [a, b, c] = [new FaceTimeline(have), new FaceTimeline(then), new FaceTimeline(next)];
    expect(look(c, 1, 99)).toEqual(look(a, 1, 99));
    expect(look(c, 100, 160)).toEqual(look(b, 100, 160));
    expect(look(c, 161, 400)).toEqual(look(a, 161, 400));
    expect(spliceFaceEvents(next, [...then], s)).toBeNull();
  });
});
