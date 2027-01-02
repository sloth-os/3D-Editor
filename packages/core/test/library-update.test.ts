import { beforeAll, describe, expect, it } from 'vitest';
import { originOf } from '../src/library';
import {
  apart,
  box,
  drawn,
  family,
  filmEditor,
  idOf,
  key,
  lent,
  undoManager,
  type FilmEditor,
} from './library-fixture';

/* library.update (docs/library.md "Bringing it up to date"). */

describe('an object', () => {
  let studio: FilmEditor;
  let film: FilmEditor;
  let boat: string;
  beforeAll(() => {
    studio = filmEditor();
    const hull = box(studio, 'Boat', [0, 0, 0.5], [1, 0.4, 0.5]);
    box(studio, 'Boat Mast', [0, 0, 1], [0.1, 0.1, 2], hull);
    const red = studio.doc.addMaterial({ name: 'Boat Red', base_color: [0.8, 0.05, 0.03, 1] });
    studio.doc.updateObject(hull, { material_slots: [red] });
    film = filmEditor();
    boat = film.ok('library.append', {
      data: lent(studio.doc, 'Boat Studio'),
      things: ['Boat'],
      at: [5, 5, 0],
    }).things[0].id;
    // what the film does with it
    film.doc.updateObject(boat, { name: 'The Mary' });
    key(film.doc, boat, 'location', 0, [
      [1, 5],
      [40, 9],
    ]);
    const lamp = box(film, 'Lantern', [0, 0, 1.5], [0.2, 0.2, 0.2], boat);
    expect(film.doc.getObject(lamp)!.parent).toBe(boat);
  });

  it('gets the new shape, parts and surfaces, and keeps its place, name, way and what hangs on it', () => {
    // the studio goes on working: longer, blue, with an anchor and without the mast
    const hull = idOf(studio.doc, 'Boat');
    studio.doc.updateObject(hull, { scale: [2, 0.4, 0.5] });
    const mesh = studio.doc.getMesh(studio.doc.getObject(hull)!.data!)!;
    studio.doc.setMesh(studio.doc.getObject(hull)!.data!, {
      ...mesh,
      positions: mesh.positions.map((v, i) => (i % 3 === 0 ? v * 1.5 : v)),
    } as never);
    const red = studio.doc.getObject(hull)!.material_slots[0]!;
    studio.doc.updateMaterial(red, { name: 'Boat Blue', base_color: [0.02, 0.1, 0.7, 1] });
    studio.doc.removeObject(idOf(studio.doc, 'Boat Mast'));
    box(studio, 'Boat Anchor', [1, 0, 0], [0.2, 0.1, 0.3], hull);

    const undo = undoManager(film.doc);
    const before = JSON.stringify(film.doc.toSnapshot());
    const materials = film.doc.listMaterials().length;
    const r = film.ok('library.update', { object: 'The Mary', data: lent(studio.doc, 'Boat Studio') });
    expect(r).toMatchObject({
      ...{ id: boat, name: 'The Mary', added: ['The Mary Anchor'], removed: ['Boat Mast'], warnings: [] },
      changed: expect.arrayContaining(['The Mary', 'Boat Red']),
    });
    const o = film.doc.getObject(boat)!;
    expect(o.location).toEqual([5, 5, 0.25]);
    expect(film.doc.listFCurves(boat)).toHaveLength(1);
    expect(film.doc.getMesh(o.data!)!.positions).toEqual(
      studio.doc.getMesh(studio.doc.getObject(hull)!.data!)!.positions,
    );
    expect(film.doc.listMaterials()).toHaveLength(materials);
    expect(film.doc.getMaterial(o.material_slots[0]!)!.base_color).toEqual([0.02, 0.1, 0.7, 1]);
    const under = film.doc.listObjects().filter((x) => x.parent === boat);
    expect(under.map((x) => x.name).sort()).toEqual(['Lantern', 'The Mary Anchor']);
    expect(originOf(o)!.ids).toContain(idOf(studio.doc, 'Boat Anchor'));
    undo.undo();
    expect(JSON.stringify(film.doc.toSnapshot())).toBe(before);
    undo.redo();

    // once more with the same version: nothing is changed, nothing added
    const again = film.ok('library.update', { object: 'The Mary', data: lent(studio.doc, 'Boat Studio') });
    expect(again).toMatchObject({ changed: [], added: [], removed: [] });
  });

  it('refuses another kind of thing', () => {
    const other = filmEditor();
    other.ok('desk.actor_add', { kind: 'adult', name: 'Ann', location: [0, 0, 0] });
    expect(film.no('library.update', { object: 'The Mary', data: lent(other.doc), thing: 'Ann' })).toMatch(
      /cannot take each other's place/,
    );
    expect(film.no('library.update', { object: 'Nobody', data: lent(other.doc) })).toMatch(/not found/);
  });
});

describe('a character', () => {
  it('gets the new clothes and body and goes on acting as it did', () => {
    const studio = filmEditor();
    studio.ok('character.create', { preset: 'mila', name: 'Mila', location: [0, 0, 0] });
    const film = filmEditor();
    const data = () => lent(studio.doc, 'Cast');
    const id = film.ok('library.append', { data: data(), things: ['Mila'], at: [1, 2, 0] }).things[0].id;
    film.ok('desk.actor_add', { kind: 'elder', name: 'Otto', location: [4, 2, 0] });
    film.ok('desk.actor_move', { actor: 'Mila', points: [[2.5, 1, 0]], frame_start: 10 });
    film.ok('desk.actor_look_at', { actor: 'Mila', target: 'Otto', frame: 60 });
    film.ok('character.expression', { character: 'Mila', expression: 'joy', frame: 30 });
    const parts = family(film.doc, id).size;
    const curves = film.doc.listFCurves().length;

    // the studio gives her a coat of another colour and longer hair
    studio.ok('character.dress', {
      actor: 'Mila',
      hair: { style: 'long' },
      clothes: [
        { item: 'coat', color: '#1144aa' },
        { item: 'trousers', color: '#333333' },
        { item: 'boots', color: '#883322' },
      ],
    });
    const r = film.ok('library.update', { object: 'Mila', data: data() });
    expect(r.id).toBe(id);
    expect(r.added).toContain('Mila.Coat');
    expect(r.removed).toContain('Mila.Shorts');
    expect(r.changed).toContain('Mila.Hair');
    const spec = (e: FilmEditor, o: string) =>
      JSON.parse(String(e.doc.getObject(o)!.custom_props.film_character));
    expect(spec(film, id)).toEqual(spec(studio, idOf(studio.doc, 'Mila')));
    // the same acting: her walk, her look and her smile
    expect(film.doc.listFCurves().length).toBe(curves);
    expect(film.doc.getObject(id)!.custom_props.film_face).toBeDefined();
    const looks = Object.values(film.doc.getObject(id)!.pose.bones).flatMap((b) => b.constraints ?? []);
    expect(looks.some((c) => c.target === idOf(film.doc, 'Otto'))).toBe(true);
    expect(Math.abs(family(film.doc, id).size - parts)).toBeLessThan(4);

    // it looks exactly as if she had come in the new clothes from the start and acted the same
    const fresh = filmEditor();
    const other = fresh.ok('library.append', { data: data(), things: ['Mila'], at: [1, 2, 0] }).things[0].id;
    fresh.ok('desk.actor_add', { kind: 'elder', name: 'Otto', location: [4, 2, 0] });
    fresh.ok('desk.actor_move', { actor: 'Mila', points: [[2.5, 1, 0]], frame_start: 10 });
    fresh.ok('desk.actor_look_at', { actor: 'Mila', target: 'Otto', frame: 60 });
    fresh.ok('character.expression', { character: 'Mila', expression: 'joy', frame: 30 });
    for (const frame of [1, 30, 45, 90])
      expect(
        apart(
          drawn(fresh.doc, family(fresh.doc, other), frame),
          drawn(film.doc, family(film.doc, id), frame),
        ),
        `frame ${frame}`,
      ).toBeLessThan(1e-5);

    // nothing but a colour: that part alone
    studio.ok('character.dress', {
      actor: 'Mila',
      clothes: [
        { item: 'coat', color: '#aa4411' },
        { item: 'trousers', color: '#333333' },
        { item: 'boots', color: '#883322' },
      ],
      hair: { style: 'long' },
    });
    const again = film.ok('library.update', { object: 'Mila', data: data() });
    expect(again.changed).toEqual(expect.arrayContaining(['Mila.Coat']));
    expect(again.changed).not.toContain('Mila.Boots');
    expect([...again.added, ...again.removed]).toEqual([]);
  }, 120_000);

  it('keeps what was laid over its acting: contacts, corrections of bones and of surfaces', () => {
    const studio = filmEditor();
    studio.ok('character.create', { preset: 'mila', name: 'Mila', detail: 0, location: [0, 0, 0] });
    const film = filmEditor();
    const data = () => lent(studio.doc, 'Cast');
    const id = film.ok('library.append', { data: data(), things: ['Mila'], at: [1, 2, 0] }).things[0].id;
    film.ok('desk.actor_move', { actor: 'Mila', points: [[2.5, 1, 0]], frame_start: 10 });
    film.ok('anim.fix', { object: 'Mila', name: 'Chin', frame: 30, turn: { head: [9, 0, 0] } });
    film.ok('anim.pin', { actor: 'Mila', parts: ['hand.L'], from: 60, until: 70 });
    film.ok('anim.fix_surface', {
      object: 'Mila',
      name: 'Cheek',
      part: 'Head',
      frame: 30,
      at: ['head'],
      push: 0.01,
    });
    const laid = () => {
      const { pins, fixes } = film.doc.getObject(id)!.pose;
      const head = film.doc.listObjects().find((o) => o.parent === id && o.surfaces);
      return structuredClone({ pins, fixes, head: head?.custom_props.character_part, of: head?.surfaces });
    };
    const before = laid();
    // (one on what the new version does not wear any more goes with it, and that is told)
    film.ok('anim.fix_surface', {
      object: 'Mila',
      name: 'Strap',
      part: 'Tank Top',
      frame: 30,
      at: ['chest'],
      push: 0.01,
    });
    expect(before.pins).toHaveLength(1);
    expect(before.fixes).toHaveLength(2);
    expect(before.head).toBe('Head');
    studio.ok('character.dress', { actor: 'Mila', clothes: [{ item: 'dress', color: '#aa4411' }] });
    const now = film.ok('library.update', { object: 'Mila', data: data() });
    expect(now.added).toContain('Mila.Dress');
    expect(now.warnings.join(' ')).toMatch(/'Strap' was about a surface Mila no longer has/);
    expect(laid()).toEqual(before);
  }, 120_000);
});
