import { describe, expect, it } from 'vitest';
import {
  DeskScene,
  filmSteps,
  getShots,
  parseFountain,
  projectPoint,
  scriptScenes,
  type SceneDoc,
} from '../src';
import { heldThings } from '../src/film/held';
import { stageMarks } from '../src/film/set-marks';
import { nameBook } from '../src/film/beats';
import { FrameState } from '../src/eval/frame-state';
import { skyStrike } from '../src/fx/energy/sky';
import { filmEditor } from './film-script-fixture';

const SCRIPT = `Title: All of Them

INT. WORKSHOP - NIGHT

HALDA, 70, an old woman, sits at the workbench and mends a paper lantern.

PIM, 9, a boy in a yellow coat, comes in.

She gives the lantern to Pim. He takes a breath and a step.

EXT. HARBOUR - NIGHT

Lightning over the sea. Pim walks along the pier with the lantern in his hand.
`;
const things = (text: string) => heldThings(scriptScenes(parseFountain(text)));
const step = (doc: SceneDoc, id: string) => filmSteps(doc).find((s) => s.id === id)!;

describe('what the script puts into hands', () => {
  it('is each thing once, in its fullest words, with its scenes and who has it first', () => {
    expect(things(SCRIPT)).toEqual([
      { what: 'paper lantern', noun: 'lantern', scenes: ['1', '2'], who: 'HALDA' },
    ]);
  });

  it('is nothing that cannot be held', () => {
    expect(
      things(
        'EXT. HILL - DAY\n\nANNA takes her time. She puts on her coat, takes a bow and opens the door. She raises a hand.\n',
      ),
    ).toEqual([]);
  });

  it('is what they go about with, when there is such a thing', () => {
    expect(things('EXT. HILL - DAY\n\nANNA walks up the hill with a LANTERN.\n')).toMatchObject([
      { noun: 'lantern', scenes: ['1'], who: 'ANNA' },
    ]);
    expect(things('EXT. HILL - DAY\n\nANNA comes down with a limp. BEN walks with the others.\n')).toEqual(
      [],
    );
  });

  it('tells he from she by how somebody is introduced', () => {
    const { called } = nameBook(parseFountain(SCRIPT).elements, ['HALDA', 'PIM']);
    expect(Object.fromEntries(called)).toEqual({ HALDA: 'she', PIM: 'he' });
  });

  it(
    'is made by the calls of its step, on the bench before whoever has it first',
    { timeout: 90_000 },
    () => {
      const e = filmEditor();
      e.ok('film.script_set', { text: SCRIPT });
      e.ok('film.script_breakdown', { apply: true });
      for (const c of [...step(e.doc, 'cast').calls, ...step(e.doc, 'sets').calls])
        e.ok(c.operator, c.params);
      const open = step(e.doc, 'things');
      expect(open).toMatchObject({ state: 'open' });
      expect(open.about).toContain('paper lantern (scene 1, 2)');
      for (const c of open.calls) e.ok(c.operator, c.params);
      expect(step(e.doc, 'things')).toMatchObject({ state: 'done', calls: [] });
      // it stands on something, and is seen in its scenes alone
      const o = e.doc.listObjects().find((x) => x.name === 'Paper Lantern')!;
      const at = new FrameState(e.doc, e.doc.getScene().frame_start).world(o.id)!;
      expect(at[14]).toBeGreaterThan(0.4);
      // whoever has it takes it from there
      e.ok('film.shots_from_script');
      const done = e.ok('film.perform');
      expect(JSON.stringify(done.scenes.map((s: any) => s.not_acted ?? []))).not.toMatch(/lantern/i);
    },
  );
});

describe('a thing that stands somewhere until it is taken', () => {
  const KITCHEN = `INT. KITCHEN - DAY

ODA stands at the stove. FINN stands at the window. A box of flour stands by the door.

The telephone rings.

She takes the box.

She gives him the box.

Finn picks up the phone.
`;

  it('is there once, where it is said to be, and goes from hand to hand', { timeout: 120_000 }, () => {
    const e = filmEditor();
    e.ok('film.script_set', { text: KITCHEN });
    for (const [name, kind] of [
      ['Oda', 'woman'],
      ['Finn', 'man'],
    ])
      e.ok('desk.actor_add', { name, kind });
    e.ok('film.script_breakdown', { apply: true });
    e.ok('set.create', { kind: 'INTERIOR', variant: 'KITCHEN', scene: '1' });
    for (const c of step(e.doc, 'things').calls) e.ok(c.operator, c.params);
    expect(step(e.doc, 'things')).toMatchObject({ state: 'done', calls: [] });
    const made = e.doc.listObjects().filter((o) => /\bbox\b/i.test(o.name) && !o.parent);
    expect(made.map((o) => o.name)).toEqual(['Box']);
    // on the floor by the door, not before the stove
    const set = e.doc.getFilm().scenes['1'].set!;
    const door = stageMarks(e.doc, set).find((m) => /door/.test(m.name))!;
    const at = new FrameState(e.doc, 1).world(made[0].id)!;
    expect(Math.hypot(at[12] - door.at[0], at[13] - door.at[1])).toBeLessThan(1);
    expect(at[14]).toBeLessThan(0.3);

    e.ok('film.shots_from_script');
    const [done] = e.ok('film.perform').scenes;
    expect(done.not_acted).toEqual([]);
    // nobody stands on the counter, and the hands get to what they take
    for (const p of done.acts.flatMap((x: { does: string }) => /at \[(.*?)\] from/.exec(x.does)?.[1] ?? []))
      expect(Math.abs(Number(p.split(', ')[2]))).toBeLessThan(0.1);
    expect(e.reports.filter((r) => /short of Box/.test(r))).toEqual([]);
    // a telephone is the phone: no shot is to show what is not there
    expect(e.ok('film.check').findings.map((f: { code: string }) => f.code)).not.toContain('missing_thing');
    // the camera goes along with who fetches it from the other end of the room
    const fetch = getShots(e.doc).find((s) => /takes the box/.test(e.doc.getShotFilm(s.id).plan!.text))!;
    const scene = new DeskScene(e.doc);
    const last = scene.subject(fetch.subjects[0], fetch.frame_end)!;
    const seen = projectPoint(scene.camera(fetch.camera!, fetch.frame_end)!, last.chest);
    expect(Math.max(Math.abs(seen.x), Math.abs(seen.y))).toBeLessThan(0.9);
  });

  it(
    'is not the lamp post of the set, and no fault when it is in the hand from the cut on',
    { timeout: 120_000 },
    () => {
      const e = filmEditor();
      e.ok('film.script_set', {
        text: 'EXT. HILL - DAY\n\nODA stands there.\n\nEXT. SNOWFIELD - DAWN\n\nODA walks through the snow with the lantern.\n',
      });
      e.ok('desk.actor_add', { name: 'Oda', kind: 'woman' });
      e.ok('film.script_breakdown', { apply: true });
      e.ok('set.create', { kind: 'SNOWFIELD', scene: '2' });
      expect(e.doc.listObjects().some((o) => o.name === 'Lantern')).toBe(true);
      const { object } = e.ok('set.prop', {
        model: 'thing',
        params: { item: 'LANTERN' },
        name: 'Lantern',
        location: [9, 9, 0],
      });
      e.ok('film.shots_from_script');
      e.ok('film.perform');
      expect(e.doc.getObject(object)!.constraints).toHaveLength(1);
      expect(e.reports.filter((r) => /beyond its reach/.test(r))).toEqual([]);
    },
  );

  it('is told of when nobody made it, and what somebody wears is not it', { timeout: 120_000 }, () => {
    const e = filmEditor();
    e.ok('film.script_set', { text: 'INT. HALL - DAY\n\nODA throws FINN an apron.\n' });
    e.ok('character.create', { name: 'Oda', about: 'a baker in an apron', detail: 0 });
    e.ok('desk.actor_add', { kind: 'man', name: 'Finn', location: [2, 0, 0] });
    e.ok('film.script_breakdown', { apply: true });
    e.ok('film.shots_from_script');
    const [done] = e.ok('film.perform').scenes;
    expect(done.not_acted).toMatchObject([{ why: "there is no 'apron'" }]);
    expect(e.ok('film.check').findings.map((f: { code: string }) => f.code)).toContain('not_acted');
  });
});

describe('lightning without a place', () => {
  it('strikes in the picture of the shot that speaks of it', { timeout: 90_000 }, () => {
    const e = filmEditor();
    e.ok('film.script_set', { text: SCRIPT });
    e.ok('set.create', { kind: 'COAST', scene: '2' });
    expect(e.no('fx.bolt', { scene: '2' })).toMatch(/`from` and `to`/);
    e.ok('film.shots_from_script', { scene: '2' });
    const r = e.ok('fx.bolt', { scene: '2' });
    const shot = getShots(e.doc).find((s) => s.name === r.shot)!;
    expect(r.frames?.[0] ?? r.strikes?.[0] ?? shot.frame_start).toBeGreaterThanOrEqual(shot.frame_start);
    const { from, to } = skyStrike(e.doc, ['2'])!;
    expect(from[2]).toBeGreaterThan(30);
    expect(to[2]).toBe(0);
    expect(e.no('fx.bolt', { from: [0, 0, 5] })).toMatch(/`from` and `to`/);
    expect(e.no('fx.bolt', { kind: 'ARC' })).toMatch(/`from` and `to`/);
  });
});
