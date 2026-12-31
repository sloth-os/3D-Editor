import { describe, expect, it } from 'vitest';
import { filmSteps, getShots, parseFountain, scriptScenes, type SceneDoc } from '../src';
import { heldThings } from '../src/film/held';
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
        'EXT. HILL - DAY\n\nANNA takes her time. She puts on her coat, takes a bow and opens the door.\n',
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
