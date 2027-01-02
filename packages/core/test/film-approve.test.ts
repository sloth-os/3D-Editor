import { beforeEach, describe, expect, it } from 'vitest';
import { getShots } from '../src/desk/shots';
import type { SceneDoc } from '../src/doc/scene-doc';
import { filmChecks } from '../src/film';
import { shownParts } from '../src/film/shown';
import { filmEditor } from './film-script-fixture';
import { NIGHT, wardrobe } from './outfit-fixture';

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
let no: ReturnType<typeof filmEditor>['no'];
let lamp: string;
let ben: string;

const shot = (name: string) => getShots(doc).find((s) => s.name === name)!;
const changed = () => filmChecks(doc).filter((f) => f.code === 'approved_changed');

beforeEach(() => {
  ({ doc, ok, no } = filmEditor());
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
    ben = a.actor;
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
});

const told = () => changed().map((f) => f.message.replace(/^.*no longer as it was: /, ''));
const stored = () => JSON.stringify(doc.toSnapshot());

describe('an approved shot', () => {
  it('names what has changed in it', () => {
    ok('film.approve', { shots: ['1-010'], by: 'Ana' });
    expect(changed()).toEqual([]);
    expect(shownParts(doc, shot('1-010')).map((p) => p[1])).toEqual(
      expect.arrayContaining(['the camera', 'the look', 'the sky', 'ANA', 'BEN', 'Window light']),
    );
    ok('light.properties_set', { object: lamp, energy: 900 });
    expect(changed()).toHaveLength(1);
    expect(changed()[0]!.message).toMatch(
      /^Shot 1-010, approved by Ana on \d{4}-\d\d-\d\d, is no longer as it was: changed: Window light$/,
    );
    ok('film.scene', { number: '1', world: { sun_intensity: 2, environment: 'SKY' } });
    ok('look.set', { target: 'film', contrast: 0.3 });
    ok('anim.keyframes_insert_many', {
      target_type: 'object',
      target: ben,
      path: 'location',
      index: 1,
      frames: [20],
      values: [0.5],
    });
    ok('mesh.primitive_cube_add', { name: 'Crate', location: [0, 2, 0.5] });
    expect(told()).toEqual(['changed: the look, the sky, BEN, Window light; new: Crate']);
    ok('film.approve', { shots: ['1-010'], by: 'Ana' });
    expect(changed()).toEqual([]);
    ok('object.delete', { objects: [lamp] });
    expect(told()).toEqual(['gone: Window light']);
  });

  it('is the same when what changes is not seen in it, or only comes at another time', () => {
    ok('film.approve', { shots: ['1-020'] });
    // somebody acts in another shot, a thing gets another name, the shot before gets longer
    ok('anim.keyframes_insert_many', {
      target_type: 'object',
      target: ben,
      path: 'rotation_euler',
      index: 2,
      frames: [5, 30, 49, 72, 96, 110, 140],
      values: [0, 1, 0.2, 0.6, 0.4, 0.4, 2],
    });
    ok('film.approve', { shots: ['1-020'] });
    ok('anim.keyframes_insert_many', {
      target_type: 'object',
      target: ben,
      path: 'rotation_euler',
      index: 2,
      frames: [140],
      values: [-1],
    });
    ok('object.rename', { object: lamp, name: 'Lamp by the window' });
    ok('film.shot_time', { shot: '1-010', by: 0.5 });
    expect(shot('1-020').frame_start).toBe(61);
    expect(changed()).toEqual([]);
    ok('film.shot', { shot: '2-010', look: { contrast: 0.5 } });
    ok('film.scene', { number: '2', world: { sun_intensity: 9 } });
    ok('film.note_set', { shot: '1-020', text: 'A little warmer next time' });
    expect(changed()).toEqual([]);
  });

  it('refuses what an operator is told to change, and nothing is changed then', () => {
    ok('light_rig.add', { rig: 'THREE_POINT', subject: 'ANA', shot: ['1-010'], name: 'Ana lit' });
    ok('film.approve', { shots: ['1-010', '1-020'], what: 'ALL', by: 'Ana' });
    const before = stored();
    const both = ['2-010', '1-010'];
    const refused: [string, Record<string, unknown>][] = [
      ['film.trim', { shot: '1-010', end_by: -4 }],
      ['film.trim', { shot: '1-010', start_by: 3, mode: 'SLIP' }],
      ['film.shot_split', { frame: 12 }],
      ['film.shot_time', { shot: '1-010', by: 0.5 }],
      ['film.shot_time', { scene: '1', by: 1 }],
      ['film.shot', { shot: both, gap: 12 }],
      ['film.shot', { shot: both, speed: 0.5 }],
      ['film.shot', { shot: both, look: { contrast: 0.5 } }],
      ['film.transition', { shot: both, type: 'DISSOLVE' }],
      ['film.transition', { shot: both, type: 'DIP', end: true }],
      ['film.reorder', { shots: ['1-020'], before: '1-010' }],
      ['film.camera', { shot: '1-010', who: 'ANA', framing: 'close_up' }],
      ['film.stage', { scene: '1', places: [{ who: 'ANA', at: [1, 1] }] }],
      ['film.perform', { scene: '1' }],
      ['film.shots_from_script', { scene: '1', replace: true }],
      ['desk.shot_remove', { shots: both }],
      ['desk.shot_update', { shot: '1-010', frame_end: 40 }],
      ['desk.shot_update', { shot: '1-010', frame_start: 3, frame_end: 50 }],
      ['desk.shot_update', { shot: '1-010', enabled: false }],
      ['desk.shot_update', { shot: '1-010', framing: 'wide' }],
      ['desk.shot_update', { shot: '1-010', resolve: true }],
      ['desk.shot_solve', { shots: both }],
      ['desk.camera_move', { shot: '1-010', move: 'push_in' }],
      ['desk.shot_move', { shot: '1-010', index: 1 }],
      ['light_rig.add', { rig: 'THREE_POINT', subject: 'ANA', shot: both }],
      ['light_rig.update', { name: 'Ana lit', intensity: 2 }],
      ['light_rig.remove', { name: 'Ana lit' }],
      ['light_rig.auto', { scene: ['1'] }],
      ['light_rig.shot_light', { light: 'Window light', shot: both, gain: 0.5 }],
      ['set.time_of_day', { target: 'shot', id: both, time: 'NIGHT' }],
      ['look.set', { target: 'shot', id: '1-010', contrast: 0.3 }],
    ];
    for (const [op, params] of refused) {
      expect
        .soft(no(op, params), op)
        .toMatch(/is approved by Ana \(\d{4}-\d\d-\d\d\): .* until the approval is taken back/);
      expect.soft(stored() === before, `${op} left the film as it was`).toBe(true);
    }
    ok('film.approve', { shots: ['1-010', '1-020'], remove: true });
    ok('film.trim', { shot: '1-010', end_by: -4 });
  });

  it('with its timing alone approved may look otherwise', () => {
    ok('film.approve', { scene: '1', what: 'TIMING', by: 'Ana' });
    expect(no('film.trim', { shot: '1-010', end_by: -4 })).toMatch(
      /^The timing of shot 1-010 is approved by Ana .*: its frames stay until/,
    );
    ok('film.shot', { shot: '1-010', look: { contrast: 0.4 } });
    ok('film.camera', { shot: '1-010', who: 'ANA', framing: 'close_up' });
    ok('light.properties_set', { object: lamp, energy: 900 });
    expect(changed()).toEqual([]);
    // a shot before it may get longer, and another may come between them
    ok('film.shot_time', { shot: '2-010', by: 0.5 });
    ok('desk.shot_add', { name: '1-015', frame_start: 300, frame_end: 320, index: 1, solve: false });
    expect(changed()).toEqual([]);
  });

  it('leaves the rest of the film to work on', () => {
    ok('film.approve', { shots: ['1-010'], by: 'Ana' });
    ok('film.perform', {});
    ok('desk.shot_solve', {});
    ok('light_rig.auto', {});
    ok('film.reorder', { shots: ['2-010'], before: '1-010' });
    expect(changed()).toEqual([]);
    expect(doc.getShotFilm(shot('1-010').id).approved).toMatchObject({ what: 'ALL', by: 'Ana', frames: 48 });
  });

  it('is told by who approved it, without the list of what it shows', () => {
    ok('film.approve', { shots: ['1-010'], by: 'Ana', note: 'Just so' });
    ok('film.approve', { shots: ['2-010'], what: 'TIMING' });
    const told = { what: 'ALL', by: 'Ana', at: expect.any(String), note: 'Just so' };
    const [answer] = (ok('film.shot', { shot: '1-010', status: 'FINAL' }) as { shots: object[] }).shots;
    expect(answer).toMatchObject({ approved: told });
    expect(answer).not.toHaveProperty('approved.shown');
    const film = ok('film.describe', {}) as { shots: { name: string }[]; text: string };
    expect(film.shots.find((s) => s.name === '1-010')).toMatchObject({ approved: told });
    expect(film.shots.find((s) => s.name === '1-020')).not.toHaveProperty('approved');
    expect(film.text).toMatch(/1-010 .*approved by Ana/);
    expect(film.text).toMatch(/2-010 .*timing approved/);
    expect(JSON.stringify(film)).not.toContain('"shown"');
    expect(ok('film.approve', { remove: true })).toEqual({ taken_back: ['1-010', '2-010'] });
    expect(no('film.approve', { remove: true })).toMatch(/none is approved/);
  });
});

describe('an approved shot of somebody with several outfits', () => {
  it('goes by what they wear in it', () => {
    const { doc, run, undo } = wardrobe();
    run('film.costume', { scene: '2', who: 'Mila', wears: 'winter' });
    run('film.approve', { shots: ['B'], by: 'Ada' });
    const news = (): string[] =>
      filmChecks(doc)
        .filter((f) => f.code === 'approved_changed')
        .map((f) => f.message.replace(/^.*no longer as it was: /, ''));
    expect(news()).toEqual([]);

    const u = undo();
    const after = (operator: string, params: object): string[] => {
      run(operator, { character: 'Mila', ...params });
      const told = news();
      u.undo();
      expect(news()).toEqual([]);
      return told;
    };
    // what she wears elsewhere, how an outfit is called, and what she has on in the scene itself
    expect(after('character.outfit', { name: 'night', words: 'a nightgown' })).toEqual([]);
    expect(after('character.outfit', { name: 'party', words: 'a red dress' })).toEqual([]);
    expect(after('character.outfit', { name: 'night', remove: true })).toEqual([]);
    expect(after('character.outfit', { name: 'winter', rename: 'snow' })).toEqual([]);
    expect(after('character.outfit', { name: 'night', show: true })).toEqual([]);
    expect(after('character.update', { clothes: [{ item: 'dress' }] })).toEqual([]);
    // what is seen in it
    expect(after('character.outfit', { name: 'winter', words: 'a green coat and boots' })).toEqual([
      'changed: Mila',
    ]);
    expect(after('character.update', { height: 1.3 })).toEqual(['changed: Mila']);

    const before = JSON.stringify(doc.toSnapshot());
    for (const refused of [
      () => run('character.outfit', { character: 'Mila', name: 'winter', remove: true }),
      () => run('character.update', { character: 'Mila', outfits: { winter: null, night: NIGHT } }),
    ])
      expect(refused).toThrow(/Shot B is approved by Ada .*'Mila' wears 'winter' in it/);
    expect(JSON.stringify(doc.toSnapshot())).toBe(before);
  });
});
