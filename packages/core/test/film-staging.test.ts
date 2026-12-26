import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import {
  DeskScene,
  filmTimeline,
  getShots,
  outdatedStagings,
  setShots,
  type SceneDoc,
  type SceneStaging,
  type Vec3,
} from '../src';
import { undoManager } from './film-script-fixture';
import { apart, yardFilm, type Yard } from './film-yard-fixture';

const SCRIPT = `INT. YARD - DAY

ANNA planes a board at the bench. BEN waits by the gate.

ANNA
Is it cold out there?

BEN
It was. Then it rained.

EXT. YARD - NIGHT

BEN stands at the gate, alone.

BEN
She is late again.

EXT. YARD - MORNING

ANNA and BEN stand in the middle of the yard.

ANNA
Look at it.

BEN
I am looking.
`;

const GATE: Vec3 = [-6, -2, 0];
const BENCH: Vec3 = [5, 2, 0];

/** Three scenes in one yard with a bench, a gate and an open middle. */
function yard(): Yard {
  const y = yardFilm(SCRIPT, ['1', '2', '3']);
  y.box('Bench', [5, 3, 0.45], [2, 0.7, 0.9]);
  y.mark('Gate', GATE, 90);
  y.mark('Bench', BENCH, 180);
  y.mark('Middle', [0, 0, 0]);
  y.actor('Anna', 'woman');
  y.actor('Ben');
  return y;
}
const staging = (doc: SceneDoc, scene: string): SceneStaging => doc.getFilm().scenes[scene]!.staging!;
const feet = (doc: SceneDoc, id: string, frame: number): Vec3 => {
  const m = new DeskScene(doc).world(id, frame);
  return [m[12], m[13], m[14]];
};
const hidden = (doc: SceneDoc, id: string, frame: number): boolean => new DeskScene(doc).hidden(id, frame);
const scenesShots = (doc: SceneDoc, scene: string) =>
  getShots(doc).filter((s) => doc.getShotFilm(s.id).scene === scene);
const placeOf = (r: any, who: string) => r.places.find((p: any) => p.who === who);

/** Shots without cameras, and everybody at their places in the scenes `numbers`. */
function shoot({ ok }: Yard, numbers: readonly string[], params: object = {}): void {
  ok('film.shots_from_script', { cameras: 'NONE', ...params });
  for (const scene of numbers) ok('film.stage', { scene });
}

describe('film.stage', () => {
  it('puts everybody where the action says, on the ground of the set', () => {
    const { ok, reports } = yard();
    const r = ok('film.stage', { scene: '1' });
    expect(placeOf(r, 'ANNA')).toMatchObject({ mark: 'Bench', facing_deg: 180, pose: 'stand', at: BENCH });
    expect(placeOf(r, 'BEN')).toMatchObject({ mark: 'Gate', at: GATE });
    expect(r.marks.find((m: any) => m.name === 'Gate').taken_by).toEqual(['BEN']);
    expect(r).toMatchObject({ frame: null, left: [], away: [], not_cast: [] });
    expect(reports.join()).toContain('no shots yet');
  });

  it('changes nothing with apply: false, and forgets with clear', () => {
    const { doc, ok } = yard();
    ok('film.shots_from_script', { stage: 'NONE', cameras: 'NONE' });
    const before = Y.encodeStateAsUpdate(doc.ydoc);
    const r = ok('film.stage', { scene: '1', apply: false });
    expect(r.places).toHaveLength(2);
    expect(r.frame).not.toBeNull();
    expect(doc.getFilm().scenes['1'].staging).toBeUndefined();
    expect(Y.encodeStateAsUpdate(doc.ydoc)).toEqual(before);
    ok('film.stage', { scene: '1' });
    expect(staging(doc, '1').places).toHaveLength(2);
    expect(ok('film.stage', { scene: '1', clear: true }).cleared.sort()).toEqual(['ANNA', 'BEN']);
    expect(doc.getFilm().scenes['1'].staging).toBeUndefined();
  });

  it('keeps places by hand, and finds the rest', () => {
    const { ok } = yard();
    ok('film.stage', { scene: '3', places: [{ who: 'Anna', at: [3, -4], facing: 'BEN', pose: 'kneel' }] });
    const again = ok('film.stage', { scene: '3' });
    expect(placeOf(again, 'ANNA')).toMatchObject({
      at: [3, -4, 0],
      pose: 'kneel',
      why: 'has this place already',
    });
    const anew = ok('film.stage', { scene: '3', keep: false });
    expect(placeOf(anew, 'ANNA').at).not.toEqual([3, -4, 0]);
    expect(placeOf(anew, 'ANNA').mark).toBe('Middle');
  });

  it('faces a mark, a thing, a point and degrees', () => {
    const { ok } = yard();
    const facing = (f: unknown) =>
      placeOf(ok('film.stage', { scene: '2', places: [{ who: 'BEN', at: [0, 0], facing: f }] }), 'BEN')
        .facing_deg;
    expect(facing(45)).toBe(45);
    expect(facing([0, 8])).toBe(180);
    expect(facing('gate')).toBeCloseTo(-71.6, 1);
    expect(facing('the bench')).toBeCloseTo(120.96, 0);
  });

  it('says what is wrong with what it is told', () => {
    const { ok, no, reports } = yard();
    expect(no('film.stage', { scene: '9' })).toContain('its scenes are');
    expect(no('film.stage', { scene: '1', mark: 'Gaet' })).toContain("did you mean 'Gate'");
    expect(no('film.stage', { scene: '1', places: [{ who: 'ANN', mark: 'Gate' }] })).toContain(
      "did you mean 'ANNA'",
    );
    expect(no('film.stage', { scene: '1', places: [{ who: 'ANNA', mark: 'Gate', at: [0, 0] }] })).toContain(
      'one place',
    );
    expect(no('film.stage', { scene: '1', places: [{ who: 'ANNA', beside: 'ANNA' }] })).toContain(
      'beside themselves',
    );
    expect(no('film.stage', { scene: '1', places: [{ who: 'ANNA', facing: 'moon' }] })).toContain(
      "cannot face 'moon'",
    );
    expect(no('film.stage', { scene: '1', places: [{ who: 'ANNA', pose: 'swim' }] })).toBeTruthy();
    const twice = [
      { who: 'ANNA', mark: 'Gate' },
      { who: 'Anna', mark: 'Bench' },
    ];
    expect(no('film.stage', { scene: '1', places: twice })).toContain('two places');
    reports.length = 0;
    ok('film.stage', { scene: '1', places: [{ who: 'ANNA', at: [5, 3] }] });
    expect(reports.join()).toContain('ANNA: Bench is in the way there');
  });

  it('is undone in one step', () => {
    const { doc, ok, id } = yard();
    ok('film.shots_from_script', { stage: 'NONE', cameras: 'NONE' });
    const undo = undoManager(doc);
    const keys = doc.listFCurves(id('Ben')).length;
    ok('film.stage', { scene: '1' });
    expect(doc.listFCurves(id('Ben')).length).toBeGreaterThan(keys);
    undo.undo();
    expect(doc.listFCurves(id('Ben'))).toHaveLength(keys);
    expect(doc.getFilm().scenes['1'].staging).toBeUndefined();
  });
});

describe('places as cuts between scenes', () => {
  it('has everybody at their places through each scene, and nobody glide between them', () => {
    const y = yard();
    const { doc, id } = y;
    shoot(y, ['1', '2', '3']);
    const [anna, ben] = [id('Anna'), id('Ben')];
    for (const scene of ['1', '2', '3']) {
      const shots = scenesShots(doc, scene);
      const [first, last] = [shots[0].frame_start, shots[shots.length - 1].frame_end];
      const s = staging(doc, scene);
      expect(s.start).toBe(first);
      expect(s.frame!).toBeLessThanOrEqual(first);
      for (const p of s.places)
        for (const f of [s.frame!, first, Math.round((first + last) / 2), last]) {
          const at = feet(doc, p.actor, f);
          expect(apart(at, p.at), `${p.who} at ${f}`).toBeLessThan(1e-3);
          expect(hidden(doc, p.actor, f)).toBe(false);
        }
    }
    // scene 2 has only Ben in it: Anna is away, and back in scene 3
    const two = staging(doc, '2');
    expect(two.away).toEqual([anna]);
    expect(two.places.map((p) => p.actor)).toEqual([ben]);
    expect(hidden(doc, anna, two.start!)).toBe(true);
    expect(hidden(doc, anna, staging(doc, '3').start!)).toBe(false);
  });

  it('keys them in the free frames between two scenes, where a dissolve finds them', () => {
    const y = yard();
    const { doc, id } = y;
    shoot(y, ['1', '2'], { handles: 20 });
    const last = scenesShots(doc, '1').pop()!.frame_end;
    const s = staging(doc, '2');
    expect(s.start! - last - 1).toBe(20);
    expect(s.frame! - last).toBeGreaterThanOrEqual(10);
    expect(s.start! - s.frame!).toBeGreaterThanOrEqual(10);
    // the last picture of scene 1 goes on until then, that of scene 2 begins there
    const ben = id('Ben');
    expect(
      apart(feet(doc, ben, s.frame! - 1), staging(doc, '1').places.find((p) => p.who === 'BEN')!.at),
    ).toBeLessThan(1e-3);
    // no shot shows frames past a cut
    const shots = filmTimeline(doc).shots;
    const end = shots.filter((f) => f.film.scene === '1').pop()!;
    const begin = shots.find((f) => f.film.scene === '2')!;
    expect(end.free[1]).toBe(s.frame! - 1);
    expect(begin.free[0]).toBe(s.frame);
  });

  it('leaves a walk of one scene alone in the next, whichever is animated first', () => {
    const y = yard();
    const { doc, ok, id } = y;
    shoot(y, ['1', '2']);
    const ben = id('Ben');
    const [one, two] = [scenesShots(doc, '1'), staging(doc, '2')];
    const from = one[0].frame_start + 5;
    // after the places of all scenes are keyed
    ok('desk.actor_move', { actor: 'Ben', points: [GATE, [-2, -4, 0]], frame_start: from, speed_mps: 1.4 });
    const end = one[one.length - 1].frame_end;
    expect(apart(feet(doc, ben, end), [-2, -4, 0])).toBeLessThan(0.05);
    expect(apart(feet(doc, ben, two.frame! - 1), [-2, -4, 0])).toBeLessThan(0.05);
    expect(apart(feet(doc, ben, two.frame!), two.places[0].at)).toBeLessThan(1e-3);
    // staged again, who walks in it is left there; the others keep their places
    const r = ok('film.stage', { scene: '1', keep: true });
    expect(placeOf(r, 'BEN').why).toBe('has this place already');
    expect(outdatedStagings(doc)).toEqual([]);
  });

  it('places everybody in every scene in one go, wherever they stood before', () => {
    const y = yard();
    for (const name of ['Anna', 'Ben']) y.doc.updateObject(y.id(name), { location: [8, 8, 0] });
    y.ok('film.shots_from_script', {});
    const [anna, ben] = [y.id('Anna'), y.id('Ben')];
    for (const n of ['1', '2', '3'])
      expect(
        staging(y.doc, n).places.map((p) => p.who),
        n,
      ).toContain('BEN');
    const start = (n: string) => staging(y.doc, n).start!;
    expect(apart(feet(y.doc, ben, start('2')), GATE)).toBeLessThan(0.3);
    // she is not in the second scene, and is in the third
    expect(['1', '2', '3'].map((n) => hidden(y.doc, anna, start(n)))).toEqual([false, true, false]);
  });

  it('puts away who was placed before, also where the others are animated by hand', () => {
    const y = yard();
    y.ok('film.shots_from_script', { cameras: 'NONE' });
    const [anna, ben] = [y.id('Anna'), y.id('Ben')];
    const from = scenesShots(y.doc, '2')[0].frame_start;
    y.ok('desk.actor_move', { actor: 'Ben', points: [[3, -3, 0]], frame_start: from + 4 });
    y.ok('film.stage', { scene: '1' });
    // nobody was given a place in the second scene
    expect(staging(y.doc, '2').places).toEqual([]);
    expect(hidden(y.doc, anna, from)).toBe(true);
    expect(hidden(y.doc, ben, from)).toBe(false);
    expect(hidden(y.doc, anna, scenesShots(y.doc, '3')[0].frame_start)).toBe(false);
    expect(outdatedStagings(y.doc)).toEqual([]);
    // … and she is back everywhere when the first scene's places are forgotten
    y.ok('film.stage', { scene: '1', clear: true });
    for (const n of ['1', '2', '3']) expect(y.doc.getFilm().scenes[n].staging, n).toBeUndefined();
    expect(hidden(y.doc, anna, from)).toBe(false);
  });

  it('leaves who is animated in a scene already, or was put there by hand', () => {
    const { doc, ok, id } = yard();
    ok('film.shots_from_script', { cameras: 'NONE', stage: 'NONE' });
    const first = scenesShots(doc, '2')[0].frame_start;
    ok('desk.actor_move', {
      actor: 'Ben',
      points: [
        [2, 2, 0],
        [4, 5, 0],
      ],
      frame_start: first,
    });
    const walk = () => [0, 20, 40, 60].map((f) => feet(doc, id('Ben'), first + f));
    const before = walk();
    const r = ok('film.stage', { scene: '2' });
    expect(r.left.map((x: any) => x.who)).toEqual(['BEN']);
    expect(r.places).toEqual([]);
    expect(walk()).toEqual(before);
  });

  it('tells when shots were moved after it, and keys the places anew', () => {
    const y = yard();
    const { doc, ok } = y;
    shoot(y, ['1', '2', '3']);
    expect(outdatedStagings(doc)).toEqual([]);
    const later = new Set(scenesShots(doc, '3').map((s) => s.id));
    setShots(
      doc,
      getShots(doc).map((s) =>
        later.has(s.id) ? { ...s, frame_start: s.frame_start + 100, frame_end: s.frame_end + 100 } : s,
      ),
    );
    expect(outdatedStagings(doc)).toEqual(['3']);
    const codes = () => ok('film.check', { continuity: false }).findings.map((f: any) => f.code);
    expect(codes()).toContain('places_outdated');
    ok('film.stage', { scene: '3' });
    const s = staging(doc, '3');
    expect(s.start).toBe(scenesShots(doc, '3')[0].frame_start);
    for (const p of s.places) expect(apart(feet(doc, p.actor, s.start!), p.at)).toBeLessThan(1e-3);
    expect(codes()).not.toContain('places_outdated');
  });

  it('takes its keys out again', () => {
    const { doc, ok, id } = yard();
    ok('film.shots_from_script', { cameras: 'NONE', stage: 'NONE' });
    const curves = () => JSON.stringify(['Anna', 'Ben'].map((n) => doc.listFCurves(id(n))));
    const before = curves();
    for (const scene of ['1', '2', '3']) ok('film.stage', { scene });
    expect(curves()).not.toBe(before);
    for (const scene of ['2', '1', '3']) ok('film.stage', { scene, clear: true });
    expect(curves()).toBe(before);
  });
});

describe('who enters', () => {
  const ENTRANCE = `INT. YARD - DAY

ANNA planes a board at the bench.

ANNA
Nearly done.

Rain on the roof. She blows the dust away.

BEN enters, wet to the bone.

BEN
You were right.
`;

  it('comes in with the first shot that shows them, wherever that goes', () => {
    const y = yardFilm(ENTRANCE);
    y.mark('Gate', GATE, 90);
    y.mark('Bench', BENCH, 180);
    y.actor('Anna', 'woman');
    y.actor('Ben');
    const { doc, ok, id } = y;
    shoot(y, ['1']);
    const ben = id('Ben');
    const place = () => staging(doc, '1').places.find((p) => p.who === 'BEN')!;
    const shot = getShots(doc).find((s) => s.id === place().shot)!;
    expect(doc.getShotFilm(shot.id).plan!.who).toContain('BEN');
    expect(place().mark).toBe('Gate');
    expect(shot.frame_start).toBeGreaterThan(getShots(doc)[0].frame_start);
    expect(hidden(doc, ben, shot.frame_start - 1)).toBe(true);
    expect(hidden(doc, ben, shot.frame_start)).toBe(false);
    // the shots before it are made longer: he comes later
    const at = getShots(doc).findIndex((s) => s.id === shot.id);
    setShots(
      doc,
      getShots(doc).map((s, i) => ({
        ...s,
        frame_start: s.frame_start + (i >= at ? 30 : 0),
        frame_end: s.frame_end + (i >= at - 1 ? 30 : 0),
      })),
    );
    ok('film.stage', { scene: '1' });
    expect(hidden(doc, ben, shot.frame_start + 29)).toBe(true);
    expect(hidden(doc, ben, shot.frame_start + 30)).toBe(false);
  });

  it('comes in when it is told to', () => {
    const y = yard();
    shoot(y, []);
    y.ok('film.stage', { scene: '3', places: [{ who: 'BEN', mark: 'Gate', from: 1.5 }] });
    const s = staging(y.doc, '3');
    expect(hidden(y.doc, y.id('Ben'), s.start! + 35)).toBe(true);
    expect(hidden(y.doc, y.id('Ben'), s.start! + 36)).toBe(false);
  });
});

describe('sitting and lying', () => {
  it('rests who sits on the edge of a thing, with the feet on the ground', () => {
    const y = yardFilm('EXT. YARD - DAY\n\nANNA sits on the crate.\n');
    y.mark('Middle', [0, 0, 0]);
    y.box('Crate', [2, 1, 0.22], [1.2, 0.9, 0.44]);
    y.box('Barrel', [-3, 1, 0.5], [0.6, 0.6, 1]);
    y.actor('Anna', 'woman');
    const { doc, id } = y;
    shoot(y, ['1']);
    const [p] = staging(doc, '1').places;
    expect(p.pose).toBe('sit');
    expect(p.floor).toBeCloseTo(0, 3);
    expect(p.at[2]).toBeCloseTo(0.44, 3);
    const s = new DeskScene(doc).subject(id('Anna'), staging(doc, '1').start!)!;
    // over the crate, her face to the audience
    expect(Math.abs(s.chest[0] - 2)).toBeLessThan(0.7);
    expect(s.feet[2]).toBeGreaterThan(-0.02);
    expect(s.feet[2]).toBeLessThan(0.2);
    expect(s.facing[1]).toBeLessThan(-0.6);
    expect(s.chest[2]).toBeGreaterThan(0.6);
    expect(s.chest[2]).toBeLessThan(1.1);
  });

  it('seats two on one bench', () => {
    const y = yardFilm('EXT. YARD - DAY\n\nANNA and BEN sit on the bench.\n');
    y.mark('Middle', [0, 0, 0]);
    y.mark('Bench Seat', [4, 2, 0.45]);
    y.box('Bench', [4, 2.05, 0.225], [1.8, 0.5, 0.45]);
    y.actor('Anna', 'woman');
    y.actor('Ben');
    const { doc } = y;
    shoot(y, ['1']);
    const [a, b] = staging(doc, '1').places;
    expect([a.mark, b.mark]).toEqual(['Bench Seat', 'Bench Seat']);
    expect((a.at[0] + b.at[0]) / 2).toBeCloseTo(4, 1);
    expect(apart(a.at, b.at)).toBeGreaterThan(0.5);
    for (const p of [a, b]) expect(p.floor).toBeCloseTo(0, 3);
  });

  it('lays who sleeps on the bed of a room, head to the pillow', () => {
    const y = yardFilm('INT. BEDROOM - NIGHT\n\nANNA is asleep in the bed.\n', []);
    y.actor('Anna', 'woman');
    const { doc, ok, id } = y;
    const { collection } = ok('set.create', { kind: 'INTERIOR', variant: 'BEDROOM', scene: '1' });
    expect(doc.getFilm().scenes['1'].set).toBe(collection);
    shoot(y, ['1']);
    const [p] = staging(doc, '1').places;
    expect(p.pose).toBe('lie');
    const scene = new DeskScene(doc);
    const s = scene.subject(id('Anna'), staging(doc, '1').start!)!;
    const bed = scene.setSpace(1, [collection])!.pieces((l) => /\bbed$/i.test(l))[0];
    for (const at of [s.head, s.chest])
      for (const i of [0, 1]) {
        expect(at[i]).toBeGreaterThan(bed.min[i] - 0.05);
        expect(at[i]).toBeLessThan(bed.max[i] + 0.05);
      }
    expect(Math.abs(s.head[2] - s.chest[2])).toBeLessThan(0.35);
    expect(ok('film.check', { min_severity: 'warning' }).findings.map((f: any) => f.code)).not.toContain(
      'off_ground',
    );
  });
});

describe('things of the set', () => {
  it('stands behind one, before one, and two by one where both are seen', () => {
    const y = yardFilm(
      'EXT. YARD - DAY\n\nANNA hides behind the crates. BEN stands in front of the barrel.\n\nEXT. YARD - NIGHT\n\nANNA and BEN stand by the barrel.\n',
      ['1', '2'],
    );
    y.mark('Middle', [0, 0, 0]);
    y.box('Crate', [3, 1, 0.5], [1.4, 0.8, 1]);
    y.box('Barrel', [-3, 1, 0.5], [0.7, 0.7, 1]);
    y.actor('Anna', 'woman');
    y.actor('Ben');
    const { ok } = y;
    const one = ok('film.stage', { scene: '1' });
    const [anna, ben] = [placeOf(one, 'ANNA'), placeOf(one, 'BEN')];
    expect(anna.at[1]).toBeGreaterThan(1.4);
    expect(apart(anna.at, [3, 1, 0])).toBeLessThan(1.6);
    expect(ben.at[1]).toBeLessThan(0.6);
    expect(apart(ben.at, [-3, 1, 0])).toBeLessThan(1.6);
    const two = ok('film.stage', { scene: '2' }).places;
    for (const p of two) expect(apart(p.at, [-3, 1, 0])).toBeLessThan(2.6);
    expect(apart(two[0].at, two[1].at)).toBeGreaterThan(0.6);
  });

  it('lies beside what is on a table, not on the table', () => {
    const y = yardFilm('INT. YARD - NIGHT\n\nANNA lies on a mat and reads a book.\n', ['1']);
    y.mark('Middle', [0, 0, 0]);
    y.box('Low Table', [1, 1, 0.2], [1.2, 0.7, 0.4]);
    y.box('Open Book', [1, 1, 0.42], [0.3, 0.2, 0.04]);
    y.actor('Anna', 'woman');
    const anna = placeOf(y.ok('film.stage', { scene: '1' }), 'ANNA');
    expect(anna).toMatchObject({ pose: 'lie' });
    expect(anna.at[2]).toBeCloseTo(0, 2);
    expect(apart(anna.at, [1, 1, 0])).toBeLessThan(2);
  });
});
