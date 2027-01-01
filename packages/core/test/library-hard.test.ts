import { describe, expect, it } from 'vitest';
import type { ObjectData } from '../src/doc/types';
import { hiddenAt } from '../src/fx/hiding';
import { exportScene } from '../src';
import { importGLTF } from '../src/io/gltf-import';
import { originOf } from '../src/library';
import { foreignFigure } from './model-fixture';
import { apart, box, drawn, family, filmEditor, idOf, key, lent, type FilmEditor } from './library-fixture';

/* What is easily lost or misplaced when things move between projects (docs/library.md). */

const modifier = (type: string, params: object) =>
  ({
    modifiers: [
      {
        id: 'm1',
        name: type,
        type,
        show_viewport: true,
        show_render: true,
        show_in_editmode: true,
        show_expanded: true,
        params,
      },
    ],
  }) as never;

const shifted = (drawing: ReadonlyMap<string, number[]>, by: readonly number[]) =>
  new Map([...drawing].map(([name, v]) => [name, v.map((x, i) => x + by[i % 3])]));

/** A block with a hole cut into it by a second one that hangs from nothing. */
function cutBlock(): FilmEditor & { hull: string; cutter: string } {
  const a = filmEditor();
  const hull = box(a, 'Hull', [0, 0, 1], [1, 1, 1]);
  const cutter = box(a, 'Cutter', [0.5, 0.2, 1.3], [0.4, 0.4, 0.4]);
  a.doc.updateObject(hull, modifier('BOOLEAN', { operation: 'DIFFERENCE', object: cutter }));
  return { ...a, hull, cutter };
}

/** A boat with a mast. */
function boatYard(): FilmEditor {
  const a = filmEditor();
  const boat = box(a, 'Boat', [0, 0, 1], [1, 1, 1]);
  box(a, 'Boat Mast', [0, 0, 1], [0.1, 0.1, 2], boat);
  return a;
}

const tree = (e: FilmEditor): string[] =>
  e.doc
    .listObjects()
    .map((o) => `${o.name}${o.parent ? ` on ${e.doc.getObject(o.parent)!.name}` : ''}`)
    .sort();

describe('a thing that is made with another object', () => {
  it.each([
    ['BOOLEAN', 'object', { operation: 'DIFFERENCE' }],
    ['MIRROR', 'mirror_object', {}],
    ['ARRAY', 'offset_object', { use_object_offset: true, use_relative_offset: false, count: 3 }],
  ])('looks the same wherever it is put: %s', (type, param, more) => {
    const a = filmEditor();
    const hull = box(a, 'Hull', [0, 0, 1], [1, 1, 1]);
    const other = box(a, 'Other', [0.5, 0.2, 1.3], [0.4, 0.4, 0.4]);
    a.doc.updateObject(hull, modifier(type, { ...more, [param]: other }));
    const b = filmEditor();
    const [t] = b.ok('library.append', { data: lent(a.doc), things: ['Hull'], at: [5, 3, 0.5] }).things;
    expect(
      apart(shifted(drawn(a.doc, new Set([hull]), 1), [5, 3, 0]), drawn(b.doc, new Set([t.id]), 1)),
    ).toBeLessThan(1e-5);
  });

  it('keeps the hole where it was when it is turned, and when a new version comes', () => {
    const a = cutBlock();
    const b = filmEditor();
    const [t] = b.ok('library.append', {
      data: lent(a.doc),
      things: ['Hull'],
      at: [5, 3, 0],
      rotation_deg: 90,
    }).things;
    const cutter = () => b.doc.getObject(idOf(b.doc, 'Cutter'))!;
    const near = (o: ObjectData, at: number[]) =>
      o.location.forEach((x, i) => expect(x).toBeCloseTo(at[i], 5));
    near(cutter(), [4.8, 3.5, 0.8]);
    // the film carries it somewhere else, and the hole with it
    b.doc.updateObject(t.id, { location: [0, 0, 0.5], rotation_euler: [0, 0, 0] });
    a.doc.updateObject(a.cutter, { location: [0.5, 0, 1] });
    b.ok('library.update', { object: t.id, data: lent(a.doc), thing: 'Hull' });
    near(cutter(), [0.5, 0, 0.5]);
    expect(b.doc.listObjects()).toHaveLength(2);
  });

  it('goes along the path it is on, with the path', () => {
    const a = filmEditor();
    const cart = box(a, 'Cart', [0, 0, 0], [1, 1, 1]);
    a.ok('curve.add_from_points', {
      points: [
        [2, 0, 0.5],
        [8, 0, 0.5],
      ],
      name: 'Track',
    });
    a.ok('object.constraint_add', { object: 'Cart', type: 'FOLLOW_PATH', target: 'Track' });
    const b = filmEditor();
    const r = b.ok('library.append', { data: lent(a.doc), things: ['Cart'], motion: true, at: [0, 9, 0] });
    const from = drawn(a.doc, new Set([cart]), 1);
    const to = drawn(b.doc, new Set([r.things[0].id]), 1);
    expect(apart(shifted(from, [-2, 9, 0]), to)).toBeLessThan(1e-5);
    // without its ways it is not tied to a path any more
    const c = filmEditor();
    c.ok('library.append', { data: lent(a.doc), things: ['Cart'] });
    expect(tree(c)).toEqual(['Cart']);
  });
});

describe('where a thing stands that comes with its way', () => {
  it('is where it is at the current frame', () => {
    const a = filmEditor();
    const cart = box(a, 'Cart', [40, 40, 0.5], [1, 1, 1]);
    for (const [i, v] of [3, 1, 0.5].entries()) key(a.doc, cart, 'location', i, [[1, v]]);
    const b = filmEditor();
    const [t] = b.ok('library.append', {
      data: lent(a.doc),
      things: ['Cart'],
      motion: true,
      at: [0, 0, 0],
    }).things;
    const points = [...drawn(b.doc, new Set([t.id]), 1).values()][0];
    expect(Math.min(...points.filter((_, i) => i % 3 === 0))).toBeCloseTo(-0.5, 5);
    expect(Math.max(...points.filter((_, i) => i % 3 === 1))).toBeCloseTo(0.5, 5);
  });
});

describe('two of one thing', () => {
  it('can be taken on together, and a place with two of them in it', () => {
    const yard = boatYard();
    const b = filmEditor();
    for (const x of [0, 4]) b.ok('library.append', { data: lent(yard.doc), things: ['Boat'], at: [x, 0, 0] });
    const c = filmEditor();
    c.ok('library.append', { data: lent(b.doc), things: ['Boat', 'Boat.001'], at: [0, 0, 0] });
    expect(tree(c)).toEqual(['Boat', 'Boat Mast on Boat', 'Boat Mast.001 on Boat.001', 'Boat.001']);
    const [p, q] = ['Boat', 'Boat.001'].map((n) => c.doc.getObject(idOf(c.doc, n))!.location);
    expect(q[0] - p[0]).toBeCloseTo(4, 6);
  });

  it('bringing a duplicate up to date leaves the first one alone', () => {
    const yard = boatYard();
    const b = filmEditor();
    const [t] = b.ok('library.append', { data: lent(yard.doc), things: ['Boat'], at: [0, 0, 0] }).things;
    b.ok('object.select', { objects: b.doc.listObjects().map((o) => o.id) });
    b.ok('object.duplicate', { offset: [4, 0, 0] });
    const copy = b.doc.listObjects().find((o) => !o.parent && o.id !== t.id)!;
    expect(originOf(copy)).toBeTruthy();
    const before = b.doc.readRecord('objects', t.id);
    box(yard, 'Boat Flag', [0, 0, 2], [0.3, 0.1, 0.1], idOf(yard.doc, 'Boat'));
    for (let i = 0; i < 2; i++) {
      const r = b.ok('library.update', { object: copy.id, data: lent(yard.doc), thing: 'Boat' });
      expect(r.removed).toEqual([]);
    }
    expect(tree(b)).toEqual([
      'Boat',
      'Boat Mast on Boat',
      'Boat Mast.001 on Boat.001',
      'Boat.001',
      'Boat.001 Flag on Boat.001',
    ]);
    expect(b.doc.readRecord('objects', t.id)).toEqual(before);
  });
});

describe('things that came together', () => {
  it('are brought up to date one by one: a lamp never takes the person it lights with it', () => {
    const a = filmEditor();
    a.ok('desk.actor_add', { kind: 'adult', name: 'Ann' });
    a.ok('light_rig.add', { rig: 'THREE_POINT', subject: 'Ann', name: 'Portrait', figure_only: true });
    const data = lent(a.doc);
    const b = filmEditor();
    const r = b.ok('library.append', { data, things: ['Ann', 'Portrait'], at: [0, 0, 0] });
    const people = () => b.doc.listObjects().filter((o) => !o.name.startsWith('Portrait')).length;
    const before = people();
    expect(b.ok('library.update', { object: r.things[1].id, data, thing: 'Portrait' }).removed).toEqual([]);
    expect(people()).toBe(before);
    expect(b.ok('library.update', { object: r.things[0].id, data, thing: 'Ann' }).removed).toEqual([]);
    expect(b.doc.listObjects()).toHaveLength(a.doc.listObjects().length);
  });

  it('leaves what one no longer needs to the other that does', () => {
    const a = cutBlock();
    const other = box(a, 'Other Hull', [3, 0, 1], [1, 1, 1]);
    const cut = (cutter: string) => modifier('BOOLEAN', { operation: 'DIFFERENCE', object: cutter });
    a.doc.updateObject(other, cut(a.cutter));
    const b = filmEditor();
    const [hull, second] = b.ok('library.append', {
      data: lent(a.doc),
      things: ['Hull', 'Other Hull'],
      at: [0, 0, 0],
    }).things;
    for (const id of [a.hull, other]) a.doc.updateObject(id, { modifiers: [] });
    const update = (id: string, thing: string) =>
      b.ok('library.update', { object: id, data: lent(a.doc), thing }).removed;
    expect(update(hull.id, 'Hull')).toEqual([]);
    expect(update(second.id, 'Other Hull')).toEqual(['Cutter']);
    expect(tree(b)).toEqual(['Hull', 'Other Hull']);
  });
});

describe('what goes from place to place', () => {
  it('belongs to no set: people, and a thing the script has in several', () => {
    const a = filmEditor();
    a.ok('desk.actor_add', { kind: 'child', name: 'Ida' });
    box(a, 'Lantern', [1, 0, 0], [0.2, 0.2, 0.3]);
    box(a, 'Oar', [1, 1, 0], [0.1, 2, 0.1]);
    const b = filmEditor();
    b.ok('film.script_set', {
      text: 'EXT. MEADOW - DAY\n\nIda holds the lantern and an oar.\n\nINT. ROOM - NIGHT\n\nIda puts the LANTERN down.\n',
    });
    b.ok('set.create', { kind: 'MEADOW', name: 'Meadow', scene: '1', density: 0 });
    b.ok('set.create', { kind: 'INTERIOR', name: 'Room', scene: '2', density: 0 });
    const data = lent(a.doc);
    const add = (p: object) =>
      b.ok('library.append', { data, at: [12, 12, 0], ...p }).things.map((t: any) => t.set);
    expect(add({ things: ['Ida', 'Lantern', 'Oar'] })).toEqual([null, null, 'Meadow']);
    // (unless it is said)
    expect(add({ things: ['Ida', 'Lantern'], set: 'Room' })).toEqual(['Room', 'Room']);
    expect(add({ things: ['Ida'], scene: '2' })).toEqual(['Room']);
  });
});

describe('what is asked for and cannot be', () => {
  it('a role is for one character', () => {
    const a = filmEditor();
    a.ok('desk.actor_add', { kind: 'adult', name: 'Ann' });
    a.ok('desk.actor_add', { kind: 'adult', name: 'Bob', location: [2, 0, 0] });
    box(a, 'Crate', [0, 3, 0], [1, 1, 1]);
    const b = filmEditor();
    const data = lent(a.doc);
    expect(b.no('library.append', { data, things: ['Ann', 'Bob'], role: 'King' })).toMatch(/one character/);
    expect(b.no('library.append', { data, things: ['Crate'], role: 'King' })).toMatch(/no character/);
    expect(b.doc.listObjects()).toEqual([]);
  });

  it('says whom a movement had to do with when they stay behind', () => {
    const a = filmEditor();
    a.ok('desk.actor_add', { kind: 'adult', name: 'Ann' });
    a.ok('desk.actor_add', { kind: 'adult', name: 'Bob', location: [2, 0, 0] });
    a.ok('desk.actor_look_at', { actor: 'Ann', target: 'Bob', frame: 10 });
    const data = lent(a.doc);
    const said = (p: object) => filmEditor().ok('library.append', { data, ...p }).warnings;
    expect(said({ things: ['Ann'], motion: true })).toEqual([
      expect.stringMatching(/movement of 'Ann' has to do with 'Bob'/),
    ]);
    expect(said({ things: ['Ann', 'Bob'], motion: true })).toEqual([]);
    expect(said({ things: ['Ann'] })).toEqual([]);
  });
});

describe('effects that are more than one object', () => {
  const block = (ok: (e: FilmEditor) => void) => {
    const a = filmEditor();
    box(a, 'X', [0, 0, 1], [1, 1, 1]);
    ok(a);
    return a;
  };

  it('a flag comes with its pole, which lies beside it, and is brought up to date with it', () => {
    const a = filmEditor();
    a.ok('fx.cloth_add', { preset: 'FLAG', name: 'Flag' });
    const pole = a.doc.listObjects().find((o) => o.name !== 'Flag')!;
    expect(pole.parent).toBeNull();
    const b = filmEditor();
    // the cloth shares its name with its surface: the flag is meant
    const r = b.ok('library.append', { data: lent(a.doc), things: ['Flag'], at: [5, 2, 0] });
    expect(r.things).toMatchObject([{ kind: 'OBJECT', name: 'Flag', objects: 2 }]);
    const gap = (e: FilmEditor) => {
      const [x, y] = ['Flag', pole.name].map((n) => e.doc.worldMatrix(idOf(e.doc, n)));
      return [12, 13, 14].map((k) => x[k] - y[k]);
    };
    gap(b).forEach((v, k) => expect(v).toBeCloseTo(gap(a)[k], 6));
    const data = lent(a.doc);
    b.ok('library.update', { object: 'Flag', data });
    gap(b).forEach((v, k) => expect(v).toBeCloseTo(gap(a)[k], 6));
    expect(b.doc.listObjects()).toHaveLength(2);
  }, 60_000);

  it('what breaks is whole until then and gone afterwards, and has its dust', () => {
    const a = block((e) => e.ok('fx.shatter', { object: 'X', frame: 10 }));
    for (const motion of [false, true]) {
      const b = filmEditor();
      const data = lent(a.doc);
      b.ok('library.append', { data, things: ['OBJECT:X'], motion, keep_place: true });
      expect(tree(b)).toEqual(tree(a));
      expect([1, 9, 10, 30].map((f) => hiddenAt(b.doc, idOf(b.doc, 'X'), f))).toEqual([
        false,
        false,
        true,
        true,
      ]);
    }
  }, 60_000);

  it('a rope keeps hold of what comes with it, and says what it was tied to otherwise', () => {
    const a = filmEditor();
    box(a, 'P', [0, 0, 1], [0.1, 0.1, 2]);
    box(a, 'Q', [2, 0, 1], [0.1, 0.1, 2]);
    const end = (object: string) => ({ object, at: [0, 0, 1] });
    a.ok('fx.rope_add', { name: 'Rope', from: end('P'), to: end('Q') });
    const tied = (things: string[]) => {
      const b = filmEditor();
      const r = b.ok('library.append', { data: lent(a.doc), things, at: [5, 2, 0] });
      const rope = b.doc.getObject(idOf(b.doc, 'Rope'))!;
      const ends = rope.modifiers[0].params.follow as { object: string }[];
      return { ends: ends.map((f) => b.doc.getObject(f.object)?.name), said: r.warnings.join() };
    };
    expect(tied(['OBJECT:Rope', 'P', 'Q'])).toEqual({ ends: ['P', 'Q'], said: '' });
    const one = tied(['OBJECT:Rope', 'P']);
    expect(one.ends).toEqual(['P']);
    expect(one.said).toContain("'Rope' was tied to 'Q'");
    expect(tied(['Rope']).ends).toEqual([]);
  }, 60_000);
});

describe('a figure from another program', () => {
  const anna = (height?: number) => {
    const file = exportScene(foreignFigure().there.doc, 'glb', {});
    const a = filmEditor();
    const { objects } = importGLTF(a.doc, file.data, { rigs: true });
    const model = objects.find((id) => a.doc.getObject(id)!.type === 'ARMATURE')!;
    a.ok('character.from_model', { model, name: 'Anna', location: [0, 0, 0], ...(height ? { height } : {}) });
    return a;
  };
  const acts = (e: FilmEditor) => {
    e.ok('desk.actor_move', { actor: 'Anna', points: [[3, 1, 0]], frame_start: 10 });
    e.ok('character.expression', { character: 'Anna', expression: 'joy', frame: 30 });
  };
  const all = (e: FilmEditor, frame: number) => drawn(e.doc, family(e.doc, idOf(e.doc, 'Anna')), frame);

  it('comes as it is, and a changed one takes its place and acts as it did', () => {
    const studio = anna();
    const film = filmEditor();
    film.ok('library.append', { data: lent(studio.doc), things: ['Anna'], keep_place: true });
    expect(apart(all(film, 1), all(studio, 1))).toBeLessThan(1e-5);
    acts(film);

    // as tall as another one, and in red
    const next = anna(1.4);
    const skin = next.doc.listMaterials()[0];
    next.doc.updateMaterial(skin.id, { base_color: [1, 0, 0] } as never);
    const r = film.ok('library.update', { object: 'Anna', data: lent(next.doc), thing: 'Anna' });
    expect(r.added).toEqual([]);
    expect(r.removed).toEqual([]);
    expect(r.warnings.join()).toMatch(/legs are \d+% longer/);
    acts(next);
    // (the walk is as long as before: compared where both stand)
    const same = film.doc.listFCurves(idOf(film.doc, 'Anna')).length;
    expect(same).toBe(next.doc.listFCurves(idOf(next.doc, 'Anna')).length);
    expect(film.doc.listMaterials().filter((m) => m.base_color.join() === '1,0,0')).toHaveLength(1);
    const tall = (e: FilmEditor) => {
      const y = [...all(e, 1).values()].flatMap((v) => v.filter((_, i) => i % 3 === 2));
      return y.reduce((a, b) => Math.max(a, b));
    };
    expect(tall(film)).toBeCloseTo(tall(next), 2);
  }, 120_000);

  it('gives way to one of the film’s own people, and does not take the place of one', () => {
    const film = anna();
    acts(film);
    const own = filmEditor();
    own.ok('character.create', { preset: 'mila', name: 'Anna' });
    expect(() => own.ok('library.update', { object: 'Anna', data: lent(film.doc), thing: 'Anna' })).toThrow(
      /own characters and 'Anna' is a figure from another program/,
    );
    film.ok('library.update', { object: 'Anna', data: lent(own.doc), thing: 'Anna' });
    // nothing is left of the face it had
    const there = new Set([
      ...film.doc.listObjects().flatMap((o) => [o.id, o.data]),
      ...film.doc.listMaterials().map((m) => m.id),
    ]);
    const animated = [...film.doc.listFCurves(), ...film.doc.listDrivers()];
    expect(animated.filter((c) => !there.has(c.target_id))).toEqual([]);
  }, 120_000);
});
