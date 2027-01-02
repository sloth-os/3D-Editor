import { describe, expect, it } from 'vitest';
import { SceneDoc } from '../src/doc/scene-doc';
import { createEditorState, createOperatorRegistry, type OperatorContext } from '../src/operators';
import { planSet, readSet } from '../src/sets';
import { applyExtras, livedLayer, type DressLayer } from '../src/sets/extras';
import { LIVED_THEMES } from '../src/sets/lived';
import { livedFromWords } from '../src/sets/lived-words';
import { buildProp } from '../src/sets/props';
import { PlanTouch, lowest, onItsBack } from '../src/sets/touch';
import type { SetPiece, SetPlan } from '../src/sets/types';
import { planFor } from '../src/sets/swap';
import { requestOf } from '../src/sets/request';
import { SET_PROPS_KEYS } from '../src/sets/write';

/* Places dressed as people live in them (docs/film-sets.md, "As people live there"). */

const registry = createOperatorRegistry();
const room = (variant: string, seed = 1): SetPlan => planSet({ kind: 'INTERIOR', variant, seed });
const layer = (theme: string, order: number, o: Partial<DressLayer> = {}): DressLayer => ({
  ...livedLayer({ theme, order, density: 1 }, 1),
  ...o,
});
const dressed = (plan: SetPlan, ...dress: DressLayer[]): SetPlan => applyExtras(plan, { dress });
const mine = (plan: SetPlan, theme: string): SetPiece[] =>
  plan.pieces.filter((p) => p.key.startsWith(`${theme.toLowerCase()}:`));
const itemOf = (p: SetPiece): string => String(p.params.item ?? p.model);

function setup() {
  const doc = SceneDoc.create({ empty: true });
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: { type: 'test' },
    source: 'test',
    report: () => {},
  };
  const run = (id: string, params: unknown = {}): any => {
    const r = registry.run(ctx, id, params);
    if (!r.ok) throw new Error(r.error);
    return r.result;
  };
  const fail = (id: string, params: unknown): string => {
    const r = registry.run(ctx, id, params);
    expect(r.ok, JSON.stringify(params)).toBe(false);
    return r.error!;
  };
  return { doc, run, fail };
}

describe('what people leave behind', () => {
  it('lies as gravity has it: on something, and in nothing', () => {
    const rooms = { KITCHEN: 1, LIVING_ROOM: 2, WORKSHOP: 1, BEDROOM: 3 };
    for (const [variant, seed] of Object.entries(rooms))
      for (const theme of Object.keys(LIVED_THEMES))
        for (const order of [1, 0]) {
          const plan = dressed(room(variant, seed), layer(theme, order));
          const touch = new PlanTouch(plan, buildProp, [0, 0], [plan.size[0] / 2, plan.size[1] / 2]);
          for (const p of mine(plan, theme)) {
            const said = `${variant} ${theme} ${order}: ${p.key}`;
            const b = buildProp(p.model, p.params);
            const me = new Set([p.key]);
            if (p.model === 'dust_sheet') continue;
            // (on a sheet of paper others may lie)
            const sheet = /^(PAPER|DRAWING)$/.test(itemOf(p));
            const under = touch.under(p.at[0], p.at[1], p.at[2] + (sheet ? 0.002 : 0.02), me);
            expect(under, said).not.toBeNull();
            // cloth and bears sink a little into a cushion
            const soft = /SHIRT|CLOTHES|TEDDY/.test(itemOf(p)) ? 0.09 : 0.006;
            expect(Math.abs(under! - p.at[2]), said).toBeLessThan(soft);
            // nothing floats: its lowest point is on its foot, or it hangs over an edge
            const low = lowest(b.mesh, p);
            if (p.params.over) expect(low, said).toBeLessThan(-0.5 * Number(p.params.over));
            else expect(Math.abs(low), said).toBeLessThan(0.004);
            // and nobody reaches through its middle (a mug may stand on a sheet of paper)
            if (sheet) continue;
            const scale = p.scale as number;
            expect(
              touch.free(p.at[0], p.at[1], 0.03, p.at[2] + soft + 0.01, p.at[2] + b.max[2] * scale, me),
              said,
            ).toBe(true);
          }
        }
  }, 120_000);

  it('is more, and lies worse, the less order there is', () => {
    for (const theme of ['DISHES', 'PAPERS', 'LAUNDRY', 'TOOLS', 'CHILD']) {
      const [neat, wild] = [1, 0].map((o) => mine(dressed(room('LIVING_ROOM'), layer(theme, o)), theme));
      expect(wild.length, theme).toBeGreaterThan(neat.length + 3);
      const mess = (l: SetPiece[]): number =>
        l.reduce((a, p) => a + Number(p.params.mess ?? 0), 0) / l.length;
      expect(mess(wild), theme).toBeGreaterThan(mess(neat));
    }
    const some = mine(dressed(room('KITCHEN'), layer('PAPERS', 0, { density: 0.4 })), 'PAPERS').length;
    const many = mine(dressed(room('KITCHEN'), layer('PAPERS', 0, { density: 1.6 })), 'PAPERS').length;
    expect(many).toBeGreaterThan(some * 2);
  });

  it('is the same each time, and another arrangement with another seed', () => {
    const [a, b, c] = [1, 1, 2].map((seed) => dressed(room('KITCHEN'), layer('DISHES', 0.3, { seed })));
    expect(a.pieces).toEqual(b.pieces);
    expect(c.pieces).not.toEqual(a.pieces);
  });

  it('eats from the laid plates and gets up from the chairs, but not from those of the staging', () => {
    const was = room('KITCHEN');
    const now = dressed(was, layer('DISHES', 0));
    const laid = (p: SetPlan): number => p.pieces.filter((q) => itemOf(q) === 'PLACE_SETTING').length;
    expect(laid(was)).toBeGreaterThan(2);
    expect(laid(now)).toBe(0);
    for (const p of was.pieces.filter((q) => itemOf(q) === 'PLACE_SETTING'))
      expect(itemOf(now.pieces.find((q) => q.key === p.key)!)).toBe('USED_PLATE');
    const chairs = was.pieces.filter((p) => p.model === 'chair');
    const seats = was.spots.filter((s) => s.kind === 'mark' && s.radius === 0);
    let [moved, fallen] = [0, 0];
    for (const p of chairs) {
      const q = now.pieces.find((w) => w.key === p.key)!;
      const sat = seats.some((s) => Math.hypot(s.at[0] - p.at[0], s.at[1] - p.at[1]) < 0.4);
      if (sat) expect(q).toEqual(p);
      else if (q.tilt) fallen++;
      else if (Math.hypot(q.at[0] - p.at[0], q.at[1] - p.at[1]) > 0.05) moved++;
      // standing or lying, it touches the floor
      expect(Math.abs(q.at[2] + lowest(buildProp(q.model, q.params).mesh, q))).toBeLessThan(0.01);
    }
    expect(fallen).toBeGreaterThan(0);
    expect(moved + fallen).toBeGreaterThan(1);
    expect(was.spots).toEqual(now.spots);
  });

  it('a chair on its back rests on its top and its legs', () => {
    const { mesh, max } = buildProp('chair', { style: 'WOOD' });
    const a = onItsBack(mesh);
    const z = (i: number): number =>
      mesh.positions[i + 1] * Math.sin(a) + mesh.positions[i + 2] * Math.cos(a);
    let [head, foot] = [Infinity, Infinity];
    for (let i = 0; i < mesh.positions.length; i += 3)
      if (mesh.positions[i + 2] > max[2] * 0.55) head = Math.min(head, z(i));
      else foot = Math.min(foot, z(i));
    expect(Math.abs(head - foot)).toBeLessThan(0.002);
  });

  it('sheets lie over all of a piece of furniture, and what stood on it is packed away', () => {
    const was = room('LIVING_ROOM');
    const now = dressed(was, layer('NEGLECT', 1));
    const sheets = mine(now, 'NEGLECT').filter((p) => p.model === 'dust_sheet');
    expect(sheets.length).toBeGreaterThan(3);
    expect(now.pieces.some((p) => p.key === 'teapot')).toBe(false);
    for (const s of sheets) {
      const under = now.pieces.find(
        (p) =>
          p !== s &&
          p.layer === 'dressing' &&
          Math.hypot(p.at[0] - s.at[0], p.at[1] - s.at[1]) < 0.2 &&
          p.model !== 'rug',
      )!;
      const top = new PlanTouch({ surfaces: [], pieces: [s] }, buildProp, [s.at[0], s.at[1]], [3, 3]);
      const { mesh } = buildProp(under.model, under.params);
      const [c, q] = [Math.cos(under.yaw), Math.sin(under.yaw)];
      let out = 0;
      for (let i = 0; i < mesh.positions.length; i += 3) {
        const [x, y, z] = [0, 1, 2].map((k) => mesh.positions[i + k]);
        const cloth = top.under(under.at[0] + x * c - y * q, under.at[1] + x * q + y * c, 9);
        if (cloth === null || cloth < under.at[2] + z - 0.002) out++;
      }
      expect(out / (mesh.positions.length / 3), `${s.key} over ${under.key}`).toBeLessThan(0.004);
    }
  });

  it('puts shoes beside the door and papers over the edge of a table', () => {
    const plan = dressed(room('LIVING_ROOM'), layer('SHOES', 1), layer('PAPERS', 0));
    const door = plan.pieces.find((p) => p.model === 'room_door')!;
    const shoes = mine(plan, 'SHOES');
    expect(shoes.length).toBeGreaterThan(1);
    for (const p of shoes) expect(Math.hypot(p.at[0] - door.at[0], p.at[1] - door.at[1])).toBeLessThan(2.4);
    expect(mine(plan, 'PAPERS').some((p) => p.params.over)).toBe(true);
  });

  it('also goes on one table, or about one place', () => {
    const { run, doc } = setup();
    const set = run('set.create', { kind: 'INTERIOR', variant: 'KITCHEN' });
    const on = run('set.dress', { set: set.collection, theme: 'PAPERS', object: 'dresser', order: 0.2 });
    expect(on.placed).toBeGreaterThan(0);
    const plan = (): SetPlan => {
      const s = readSet(doc, set.collection)!;
      return planFor(doc, requestOf(s), s.info.extras);
    };
    const dresser = plan().pieces.find((p) => p.key === 'dresser')!;
    for (const p of mine(plan(), 'PAPERS'))
      expect(Math.hypot(p.at[0] - dresser.at[0], p.at[1] - dresser.at[1])).toBeLessThan(0.8);
    run('set.dress', { set: set.collection, theme: 'CHILD', spot: 'front', radius: 1.2, order: 0 });
    const front = plan().spots.find((s) => s.name === 'front')!;
    const toys = mine(plan(), 'CHILD');
    expect(toys.length).toBeGreaterThan(0);
    for (const p of toys) expect(Math.hypot(p.at[0] - front.at[0], p.at[1] - front.at[1])).toBeLessThan(1.21);
  });
});

describe('set.dress with things and words', () => {
  it("strews the film's own models beside those of the catalogue, and keeps them through changes", () => {
    const { run, doc, fail } = setup();
    const set = run('set.create', { kind: 'INTERIOR', variant: 'LIVING_ROOM' });
    const toy = run('mesh.primitive_cube_add', { size: 0.12, name: 'Our Robot', location: [20, 0, 0] });
    const d = run('set.dress', {
      set: set.collection,
      things: ['Our Robot', 'crate'],
      where: 'ROOM',
      order: 0,
    });
    expect(d.things.length).toBeGreaterThan(2);
    const shown = (): string[] =>
      doc
        .listObjects()
        .filter((o) => String(o.custom_props[SET_PROPS_KEYS.key]).startsWith('things:'))
        .map((o) => o.data!);
    const counts = new Map<string, number>();
    for (const m of shown()) counts.set(m, (counts.get(m) ?? 0) + 1);
    // every robot is the same mesh, and it is not the one that was modelled
    expect(Math.max(...counts.values())).toBeGreaterThan(1);
    expect(shown()).not.toContain(doc.getObject(toy.object)!.data);
    // the model itself stays where somebody works on it
    expect(doc.getObject(toy.object)!.hide_viewport).toBe(false);
    const n = shown().length;
    run('set.update', { set: set.collection, palette: 'GOLDEN' });
    expect(shown()).toHaveLength(n);
    expect(fail('set.dress', { set: set.collection, things: ['Nobody'] })).toContain('library_add');
    expect(fail('set.dress', { set: set.collection, things: ['crate'], theme: 'PAPERS' })).toContain(
      'one of',
    );
  });

  it('reads how a place looks', () => {
    const themes = (text: string, place = ''): string[] => livedFromWords(text, place).map((q) => q.theme);
    expect(themes('a messy kitchen', 'KITCHEN')).toEqual(['DISHES', 'PAPERS']);
    expect(themes('Packed boxes everywhere.')).toEqual(['MOVING']);
    expect(livedFromWords('Packed boxes everywhere.')[0].density).toBeGreaterThan(1.3);
    expect(themes('Papers on the floor, a few shoes by the door.')).toEqual(['PAPERS', 'SHOES']);
    expect(themes('The kitchen after the argument.', 'KITCHEN')).toEqual(['DISHES', 'PAPERS']);
    expect(livedFromWords('The kitchen after the argument.', 'KITCHEN')[0].order).toBe(0);
    expect(livedFromWords('The table is laid. Everything is neat.')).toEqual([
      { theme: 'MEAL', order: 0.95, density: 1 },
    ]);
    expect(themes('White sheets over the furniture, empty bottles.')).toEqual(['NEGLECT']);
    // what a person holds or does is no mess, nor is a tidy room
    for (const t of [
      'Mara opens a book and reads.',
      'A tidy room.',
      'He puts on his shoes and takes the papers.',
      'A box stands on the table.',
      'The party leaves the village.',
      'No longer a mess.',
    ])
      expect(themes(t, 'KITCHEN'), t).toEqual([]);
    for (const q of livedFromWords('a mess')) expect(LIVED_THEMES[q.theme]).toBeDefined();
  });

  it('dresses a set by words, a layer for each thing said', () => {
    const { run, fail } = setup();
    const set = run('set.create', { kind: 'INTERIOR', variant: 'KITCHEN' });
    const d = run('set.dress', {
      set: set.collection,
      words: 'Dirty dishes everywhere, cables on the floor',
    });
    expect(d.layers).toEqual(['dishes', 'cables']);
    expect(d.dressed[0]).toMatchObject({ theme: 'DISHES', density: 1.6 });
    expect(fail('set.dress', { set: set.collection, words: 'a fine kitchen' })).toContain('piles of books');
  });

  it('a room made for a scene looks as the scene says, unless one says no', () => {
    const script =
      'INT. KITCHEN - DAY\n\nA messy kitchen, dirty dishes everywhere.\n\nINT. BEDROOM - NIGHT\n\nA bed and a lamp.\n';
    const { run } = setup();
    run('film.script_set', { text: script });
    const one = run('set.create', { kind: 'INTERIOR', variant: 'KITCHEN', scene: '1' });
    expect(one.dressed).toEqual([{ theme: 'DISHES', order: 0.2, density: 1.6 }]);
    expect(run('set.describe', { set: one.collection }).dressing).toMatchObject([
      { layer: 'dishes', order: 0.2 },
    ]);
    expect(run('set.create', { kind: 'INTERIOR', variant: 'BEDROOM', scene: '2' }).dressed).toBeUndefined();
    const two = run('set.create', { kind: 'INTERIOR', variant: 'KITCHEN', scene: '1', words: false });
    expect(two.dressed).toBeUndefined();
    expect(two.objects).toBeLessThan(one.objects);
  });

  it('is there in one scene alone when asked: the kitchen after the argument', () => {
    const { run, doc } = setup();
    run('film.script_set', { text: 'INT. KITCHEN - DAY\n\nOne.\n\nINT. KITCHEN - LATER\n\nTwo.\n' });
    const set = run('set.create', { kind: 'INTERIOR', variant: 'KITCHEN', scene: '1' });
    run('film.scene', { number: '2', set: set.collection });
    const before = doc.listObjects().length;
    const d = run('set.dress', { set: set.collection, theme: 'DISHES', order: 0, scene: '2' });
    expect(d.things.every((t: any) => t.object)).toBe(true);
    expect(doc.listObjects().length).toBeGreaterThan(before);
  });
});
