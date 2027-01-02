import { beforeAll, describe, expect, it } from 'vitest';
import type { SceneDoc } from '../src/doc/scene-doc';
import { originOf, packProjectFile, thingsAround } from '../src/library';
import { createOperatorRegistry } from '../src/operators';
import { readSet, skyOfSet } from '../src/sets';
import {
  apart,
  drawn,
  family,
  filmEditor,
  idOf,
  lendingFilm,
  lent,
  undoManager,
  type LendingFilm,
} from './library-fixture';

/* Things of one project in another (docs/library.md): library.things and library.append. */

let film: LendingFilm;
let data: string;
beforeAll(() => {
  film = lendingFilm();
  data = lent(film.doc);
}, 120_000);

const curvesOf = (doc: SceneDoc, ids: ReadonlySet<string>) =>
  doc.listFCurves().filter((c) => ids.has(c.target_id));

/** The objects of another project a document still names, but for where its things say they are from. */
function dangling(doc: SceneDoc, known: SceneDoc): string[] {
  const text = JSON.stringify(doc.toSnapshot(), (k, v) => (k === 'library' ? undefined : v));
  return known
    .listObjects()
    .map((o) => o.id)
    .filter((id) => text.includes(id));
}

describe('what an object belongs to', () => {
  const around = (name: string) =>
    thingsAround(film.doc, idOf(film.doc, name)).map((t) => `${t.kind}:${t.name}`);

  it('is the whole figure, the thing it hangs from, or the place it was made with', () => {
    const part = film.doc
      .listObjects()
      .find((o) => o.id !== film.mila && family(film.doc, film.mila).has(o.id))!;
    expect(around(part.name)[0]).toBe('CHARACTER:Mila');
    expect(around('Mila')[0]).toBe('CHARACTER:Mila');
    expect(around('Boat Wheel')).toEqual(['OBJECT:Boat']);
    const piece = film.doc.listObjects().find((o) => o.custom_props.set_key && o.type === 'MESH')!;
    expect(around(piece.name)[0]).toBe('SET:Workshop');
    expect(thingsAround(film.doc, film.room.root).map((t) => t.kind)).toEqual(['SET']);
    expect(thingsAround(film.doc, 'nobody')).toEqual([]);
  });
});

describe('a file the host hands over', () => {
  it('is read in the place of `data`; without either the refusal says what to do', () => {
    const e = filmEditor();
    const params = { things: ['Boat'], at: [0, 0, 0] };
    expect(e.no('library.append', params)).toMatch(/library_add/);
    const r = createOperatorRegistry().run<any>(
      { ...e.ctx, attached: packProjectFile(film.doc.encodeState(), { name: 'The Red Boat' }) },
      'library.append',
      params,
    );
    expect(r.ok).toBe(true);
    expect(r.result.things).toMatchObject([{ kind: 'OBJECT', name: 'Boat', objects: 2 }]);
  });
});

describe('library.things', () => {
  it('lists people, places and things by kind, and counts surfaces, clips and sounds', () => {
    const r = film.ok('library.things');
    const names = (kind: string) => r.things.filter((t: any) => t.kind === kind).map((t: any) => t.name);
    expect(names('CHARACTER')).toEqual(['Mila', 'Otto']);
    expect(names('SET')).toEqual(['Workshop']);
    expect(names('OBJECT')).toEqual(['Boat']);
    expect(names('MATERIAL')).toEqual([]);
    expect(r.counts.MATERIAL).toBeGreaterThan(10);
    const mila = r.things.find((t: any) => t.name === 'Mila');
    expect(mila.about).toMatch(/role MILA/);
    expect(r.things.find((t: any) => t.name === 'Boat')).toMatchObject({ objects: 2, id: film.boat });
  });

  it('finds what is asked for', () => {
    expect(film.ok('library.things', { kinds: ['MATERIAL'] }).things.map((t: any) => t.name)).toContain(
      'Boat Red',
    );
    expect(film.ok('library.things', { query: 'red' }).things.map((t: any) => t.name)).toContain('Boat Red');
    const one = film.ok('library.things', { kinds: ['MATERIAL'], limit: 1 });
    expect(one.things).toHaveLength(1);
    expect(one.more).toBe(one.counts.MATERIAL - 1);
  });
});

describe('library.append', () => {
  it('brings a character at rest, whole, with the role it had', () => {
    const e = filmEditor();
    const r = e.ok('library.append', { data, things: ['Mila'], at: [4, -2, 1], rotation_deg: 90 });
    const [t] = r.things;
    expect(t).toMatchObject({ kind: 'CHARACTER', name: 'Mila', was: 'Mila', role: 'MILA', set: null });
    const mine = family(e.doc, t.id);
    expect(mine.size).toBe(family(film.doc, film.mila).size);
    // no walk, no look, no face of the other film; the twist of the wrists is her own
    expect(curvesOf(e.doc, mine)).toEqual([]);
    expect(e.doc.listFCurves()).toEqual([]);
    const o = e.doc.getObject(t.id)!;
    expect(o.custom_props.film_face).toBeUndefined();
    const targets = Object.values(o.pose.bones).flatMap((b) => b.constraints?.map((c) => c.target) ?? []);
    expect(new Set(targets.filter(Boolean))).toEqual(new Set([t.id]));
    expect(o.location).toEqual([4, -2, 1]);
    expect(o.rotation_euler[2]).toBeCloseTo(
      Math.PI / 2 + film.doc.getObject(film.mila)!.rotation_euler[2],
      9,
    );
    // the parts are the parts of this one
    for (const id of mine) if (id !== t.id) expect(e.doc.getObject(id)!.custom_props.desk_actor).toBe(t.id);
    expect(e.doc.getFilm().cast).toHaveLength(1);
    expect(e.doc.getFilm().cast[0]).toMatchObject({
      name: 'MILA',
      actor: t.id,
      notes: 'Paints everything red',
    });
    expect(e.doc.getFilm().cast[0].voice).toEqual(
      film.doc.getFilm().cast.find((c) => c.name === 'MILA')!.voice,
    );
    // and can act here
    e.ok('desk.actor_move', { actor: 'Mila', points: [[6, -2, 1]], frame_start: 1 });
    expect(curvesOf(e.doc, new Set([t.id])).length).toBeGreaterThan(10);
    expect(dangling(e.doc, film.doc)).toEqual([]);
    expect(e.ctx.state.selectedIds).toEqual([t.id]);
  });

  it('draws a character as it stands at rest in its own film, also when it sits there', () => {
    const e = filmEditor();
    const home = filmEditor();
    const there = filmEditor();
    there.ok('character.create', { preset: 'mila', name: 'Mila', location: [3, 0, 0.45] });
    there.ok('desk.actor_pose', { actor: 'Mila', pose: 'sit' });
    there.ok('character.expression', { character: 'Mila', expression: 'joy', frame: 1 });
    const data = lent(there.doc);
    // the same preset at rest, never in a film
    home.ok('character.create', { preset: 'mila', name: 'Mila', location: [0, 0, 0] });
    const id = e.ok('library.append', { data, things: ['Mila'], at: [0, 0, 0] }).things[0].id;
    const a = drawn(home.doc, family(home.doc, idOf(home.doc, 'Mila')), 1);
    expect(apart(a, drawn(e.doc, family(e.doc, id), 1))).toBeLessThan(1e-6);
  });

  it('casts a character in the role of its name when nobody plays it, or in another one', () => {
    const e = filmEditor();
    e.ok('film.script_set', {
      text: 'INT. HALL - DAY\n\nMILA sings.\n\nMILA\nLa.\n\nNORA listens.\n\nNORA\nOh.\n',
    });
    e.ok('film.script_breakdown', { apply: true });
    const cast = () => Object.fromEntries(e.doc.getFilm().cast.map((r) => [r.name, r.actor]));
    expect(cast()).toMatchObject({ MILA: null, NORA: null });
    const a = e.ok('library.append', { data, things: ['Mila'] });
    expect(a.things[0].role).toBe('MILA');
    const b = e.ok('library.append', { data, things: ['Mila'], role: 'Nora', name: 'Nora' });
    expect(b.things[0]).toMatchObject({ role: 'NORA', name: 'Nora' });
    expect(cast()).toEqual({ MILA: a.things[0].id, NORA: b.things[0].id });
    // the role is taken: she comes without one, and it says so
    const c = e.ok('library.append', { data, things: ['Mila'] });
    expect(c.things[0].role).toBeUndefined();
    expect(c.warnings.join()).toMatch(/MILA is played by 'Mila' already/);
    expect(c.things[0].name).toBe('Mila.001');
    const d = e.ok('library.append', { data, things: ['Mila'], role: null });
    expect(d.things[0].role).toBeUndefined();
    expect(d.warnings).toEqual([]);
    expect(e.doc.listObjects().filter((o) => o.name.startsWith('Nora')).length).toBe(
      family(e.doc, b.things[0].id).size,
    );
  }, 60_000);

  it('brings an object with its parts: they go on moving, its own way stays behind', () => {
    const e = filmEditor();
    const { things, warnings } = e.ok('library.append', { data, things: ['Boat'], at: [0, 0, 2] });
    expect(warnings).toEqual([]);
    const o = e.doc.getObject(things[0].id)!;
    // its lowest point is where it was put
    expect(o.location).toEqual([0, 0, 2.25]);
    expect(e.doc.listFCurves(o.id)).toEqual([]);
    const wheel = e.doc.listObjects().find((x) => x.name === 'Boat Wheel')!;
    expect(wheel.parent).toBe(o.id);
    expect(e.doc.listFCurves(wheel.id)).toHaveLength(1);
    expect(e.doc.getMaterial(o.material_slots[0]!)!.name).toBe('Boat Red');
    const from = originOf(o)!;
    expect(from).toMatchObject({ kind: 'OBJECT', name: 'Boat', project: 'The Red Boat' });
    expect(from.ids).toContain(film.wheel);
  });

  it('leaves the marks behind that others look at on it', () => {
    const a = lendingFilm();
    const before = new Set(a.doc.listObjects().map((o) => o.id));
    a.ok('object.empty_add');
    const id = a.doc.listObjects().find((o) => !before.has(o.id))!.id;
    a.doc.updateObject(id, { parent: idOf(a.doc, 'Boat'), custom_props: { look_point: a.mila } });
    const e = filmEditor();
    const r = e.ok('library.append', { data: lent(a.doc), things: ['Boat'], at: [0, 0, 0] });
    expect(r.things[0].objects).toBe(2);
    expect(dangling(e.doc, a.doc)).toEqual([]);
  });

  it('keeps the height of a thing above the ground when it is asked to', () => {
    const a = filmEditor();
    a.ok('object.light_add', { type: 'POINT' });
    a.doc.updateObject(a.doc.listObjects().find((o) => o.type === 'LIGHT')!.id, {
      name: 'Lamp',
      location: [1, 2, 3],
    });
    const lamp = lent(a.doc);
    const heights = [{}, { keep_height: true }].map((more) => {
      const e = filmEditor();
      e.ok('library.append', { data: lamp, things: ['Lamp'], at: [5, 6, 0], ...more });
      return e.doc.getObject(idOf(e.doc, 'Lamp'))!.location;
    });
    expect(heights).toEqual([
      [5, 6, 0],
      [5, 6, 3],
    ]);
  });

  it('keeps ways and places when they are asked for', () => {
    const e = filmEditor();
    const r = e.ok('library.append', { data, things: ['Mila', 'Otto', 'Boat'], motion: true });
    const [mila, otto, boat] = r.things;
    for (const frame of [1, 35, 80]) {
      const a = drawn(
        film.doc,
        new Set([...family(film.doc, film.mila), ...family(film.doc, film.boat)]),
        frame,
      );
      const b = drawn(e.doc, new Set([...family(e.doc, mila.id), ...family(e.doc, boat.id)]), frame);
      expect(apart(a, b), `frame ${frame}`).toBeLessThan(1e-6);
    }
    // she looks at him here
    const looks = Object.values(e.doc.getObject(mila.id)!.pose.bones).flatMap((b) => b.constraints ?? []);
    expect(looks.some((c) => c.target === otto.id)).toBe(true);
    // put elsewhere, all of the way goes along; it cannot be turned
    const c = e.ok('library.append', { data, things: ['Boat'], motion: true, at: [0, 0, 0] }).things[0];
    const x = e.doc.listFCurves(c.id).find((k) => k.path === 'location' && k.index === 0)!;
    expect(x.keyframes.map((k) => k.value)).toEqual([0, 3]);
    expect(
      e.no('library.append', { data, things: ['Boat'], motion: true, at: [0, 0, 0], rotation_deg: 20 }),
    ).toMatch(/not be turned/);
  }, 60_000);

  it('takes corrections along with the motion they lie on, and leaves them behind without it', () => {
    const a = lendingFilm();
    a.ok('anim.fix', { object: 'Mila', frame: 35, from: 20, until: 90, turn: { chest: [12, 0, 0] } });
    a.ok('anim.fix_surface', {
      object: 'Mila',
      part: 'Body',
      frame: 35,
      from: 20,
      until: 90,
      at: ['hand.R'],
      push: 0.02,
    });
    const mila = new Set(family(a.doc, a.mila));
    const surfaces = (doc: SceneDoc, of: string) =>
      [...family(doc, of)].filter((x) => 'surfaces' in doc.getObject(x)!).length;
    expect(surfaces(a.doc, a.mila)).toBe(1);
    const bring = (motion: boolean) => {
      const e = filmEditor();
      const r = e.ok('library.append', { data: lent(a.doc), things: ['Mila', 'Otto', 'Boat'], motion });
      return { e, id: r.things[0].id as string };
    };
    const along = bring(true);
    for (const frame of [1, 35, 80]) {
      const b = drawn(along.e.doc, new Set(family(along.e.doc, along.id)), frame);
      expect(apart(drawn(a.doc, mila, frame), b), `frame ${frame}`).toBeLessThan(1e-6);
    }
    expect(surfaces(along.e.doc, along.id)).toBe(1);
    const bare = bring(false);
    expect('fixes' in bare.e.doc.getObject(bare.id)!.pose).toBe(false);
    expect(surfaces(bare.e.doc, bare.id)).toBe(0);
  }, 60_000);

  it('brings a set with its light and sky, entered in the film and played in by the scene', () => {
    const e = filmEditor();
    e.ok('film.script_set', {
      text: 'INT. OLD SHED - DAY\n\nNobody is here.\n\nEXT. YARD - DAY\n\nA cat.\n',
    });
    const { things, warnings } = e.ok('library.append', { data, things: ['Workshop'], scene: '1' });
    expect(warnings).toEqual([]);
    const [t] = things;
    expect(t).toMatchObject({ kind: 'SET', name: 'Workshop' });
    const f = e.doc.getFilm();
    expect(f.sets).toEqual([t.id]);
    expect(f.scenes['1'].set).toBe(t.id);
    const set = readSet(e.doc, t.id)!;
    expect(f.scenes['1'].world).toEqual(skyOfSet(e.doc, set));
    const was = readSet(film.doc, film.room.collection)!;
    expect(set.info).toEqual(was.info);
    expect(set.spots).toEqual(was.spots);
    // nobody who acted there came along, and the materials of its palette are its own
    expect(e.doc.listObjects().some((o) => o.type === 'ARMATURE')).toBe(false);
    for (const id of Object.values(set.materials)) expect(e.doc.getMaterial(id)).not.toBeNull();
    const a = drawn(film.doc, new Set(film.doc.listObjects().map((o) => o.id)), 1);
    const b = drawn(e.doc, new Set(e.doc.listObjects().map((o) => o.id)), 1);
    expect(b.size).toBeGreaterThan(10);
    for (const name of a.keys()) if (!b.has(name)) a.delete(name);
    expect(apart(a, b)).toBeLessThan(1e-6);
    // it can still be changed as a set
    e.ok('set.describe', { set: 'Workshop' });
    // a second one gets a name of its own, with its parts
    const second = e.ok('library.append', { data, things: ['SET:Workshop'], scene: '2' });
    expect(second.things[0].name).toBe('Workshop 2');
    expect(e.doc.listCollections().filter((c) => c.name.startsWith('Workshop 2 ')).length).toBeGreaterThan(2);
    expect(e.doc.getFilm().scenes['2'].set).toBe(second.things[0].id);
  }, 60_000);

  it('puts what it brings into the set it stands in, or the one named', () => {
    const e = filmEditor();
    const room = e.ok('set.create', { kind: 'INTERIOR', variant: 'KITCHEN', name: 'Kitchen', density: 0.2 });
    const boat = e.ok('library.append', { data, things: ['Boat'], at: [0, 0, 0] }).things[0];
    expect(boat.set).toBe('Kitchen');
    expect(e.doc.getObject(boat.id)!.collection).toBe(room.collection);
    const wheel = e.doc.listObjects().find((x) => x.name === 'Boat Wheel')!;
    expect(wheel.collection).toBe(room.collection);
    const free = e.ok('library.append', { data, things: ['Boat'], at: [0, 0, 0], set: null }).things[0];
    expect(free.set).toBeNull();
    expect(e.no('library.append', { data, things: ['Boat'], set: 'Cellar' })).toMatch(
      /no set 'Cellar'.*'Kitchen'/,
    );
  }, 60_000);

  it('is one step to undo, and leaves nothing behind', () => {
    const e = filmEditor();
    const undo = undoManager(e.doc);
    const before = JSON.stringify(e.doc.listObjects());
    e.ok('library.append', { data, things: ['Mila', 'Boat'] });
    expect(e.doc.listObjects().length).toBeGreaterThan(5);
    undo.undo();
    expect(JSON.stringify(e.doc.listObjects())).toBe(before);
    expect(e.doc.listMaterials()).toEqual([]);
    expect(undo.canUndo()).toBe(false);
  });

  it('says what there is when it cannot find a thing, and refuses what is no project', () => {
    const e = filmEditor();
    expect(e.no('library.append', { data, things: ['Milla'] })).toMatch(
      /no thing 'Milla' \(did you mean .*Mila/,
    );
    expect(e.no('library.append', { data })).toMatch(/Say in `things`.*CHARACTER:Mila/);
    expect(e.no('library.append', { data: 'bm90IGEgcHJvamVjdA==', things: ['x'] })).toMatch(
      /neither a project file/,
    );
    expect(e.no('library.append', { data, things: ['Mila', 'Boat'], name: 'Nora' })).toMatch(/for one thing/);
    expect(e.doc.listObjects()).toEqual([]);
  });
});
