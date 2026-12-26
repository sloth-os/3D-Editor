import { describe, expect, it } from 'vitest';
import { filmBreakdown, filmSteps, listSets } from '../src/index';
import { standingThings } from '../src/film/standing';
import { filmEditor } from './film-script-fixture';

const SCRIPT = `EXT. MEADOW - DUSK

Tall grass sways. A tent stands under a tree.

NURI, 11, kneels by the campfire. BO, 60, sits on a log.

NURI
Is she ready to fly?

EXT. MEADOW - NIGHT

Bo sleeps by the campfire. Nuri leans against the tree.
`;

function camp() {
  const e = filmEditor();
  e.ok('film.script_set', { text: SCRIPT });
  e.ok('character.create', { name: 'Nuri', kind: 'child', detail: 0 });
  e.ok('character.create', { name: 'Bo', kind: 'man', detail: 0 });
  e.ok('set.create', { kind: 'MEADOW', variant: 'LONE_TREE', scene: '1' });
  const set = listSets(e.doc)[0].collection;
  e.ok('film.scene', { number: '2', set });
  return { ...e, set, step: (id: string) => filmSteps(e.doc).find((s) => s.id === id)! };
}

describe('what the script has standing in a place', () => {
  it(
    'is what its set has not, each once, with a place on the ground clear of the others',
    { timeout: 120_000 },
    () => {
      const { doc, step, ok, set } = camp();
      const { scenes } = filmBreakdown(doc);
      // the tree is the set's own
      expect(standingThings(doc, scenes).map((t) => [t.noun, t.who, t.on, t.scenes, t.there])).toEqual([
        ['tent', '', false, ['1'], false],
        ['campfire', 'NURI', false, ['1', '2'], false],
        ['log', 'BO', true, ['1'], false],
      ]);
      const { calls, state } = step('things');
      expect(state).toBe('open');
      expect(calls.map((c) => [c.operator, c.params.model, c.params.set])).toEqual([
        ['set.prop', 'tent', set],
        ['set.prop', 'campfire', set],
        ['set.prop', 'log', set],
      ]);
      const at = calls.map((c) => c.params.location as [number, number]);
      for (const [i, p] of at.entries())
        for (const q of at.slice(i + 1)) expect(Math.hypot(p[0] - q[0], p[1] - q[1])).toBeGreaterThan(1.2);
      for (const c of calls) ok(c.operator, c.params);
      expect(step('things').state).toBe('done');

      // the flames are on the logs of the fire
      const fire = step('effects').calls.find((c) => c.params.preset === 'campfire')!;
      expect((fire.params.location as number[]).slice(0, 2)).toEqual(at[1]);

      // Bo sits on the log, Nuri kneels at the fire and not in it
      const { places } = ok('film.stage', { scene: '1' });
      const place = (who: string) => places.find((p: { who: string }) => p.who === who);
      expect(place('BO')).toMatchObject({ seated: true });
      const [x, y] = place('NURI').at;
      const off = Math.hypot(x - at[1][0], y - at[1][1]);
      expect(off).toBeGreaterThan(0.7);
      expect(off).toBeLessThan(2);
    },
  );

  it('is on the pavement in a street, not on the road', { timeout: 120_000 }, () => {
    const e = filmEditor();
    e.ok('film.script_set', { text: 'EXT. CITY STREET - NIGHT\n\nLEO, 19, waits on a bench.\n' });
    e.ok('character.create', { name: 'Leo', kind: 'man', detail: 0 });
    e.ok('set.create', { kind: 'CITY_STREET', variant: 'OLD_QUARTER', scene: '1' });
    const [bench] = filmSteps(e.doc).find((s) => s.id === 'things')!.calls;
    expect(bench.params.model).toBe('bench');
    // the pavement is a step over the road
    expect(e.ok(bench.operator, bench.params).location[2]).toBeGreaterThan(0.1);
    expect(e.ok('film.stage', { scene: '1' }).places[0]).toMatchObject({ seated: true });
  });

  it('is nothing for what belongs to every place or cannot be made', { timeout: 120_000 }, () => {
    const { doc, ok } = camp();
    ok('film.script_set', {
      text: 'EXT. MEADOW - DAY\n\nNURI stands by the road. BO leans against the wall. A zeppelin lies in the grass. An old radio stands on a shelf.\n',
    });
    expect(standingThings(doc, filmBreakdown(doc).scenes)).toEqual([]);
  });
});
