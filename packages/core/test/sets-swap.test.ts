import { describe, expect, it } from 'vitest';
import { SceneDoc } from '../src/doc/scene-doc';
import type { ObjectData } from '../src/doc/types';
import { evaluateScene } from '../src/eval/evaluate';
import { transformPoint3 } from '../src/math/vec3';
import { createMesh, type MeshData } from '../src/mesh/types';
import { createEditorState, createOperatorRegistry, type OperatorContext } from '../src/operators';
import { putThings } from '../src/library/put';
import { takeThings } from '../src/library/take';
import { findThing, Holdings } from '../src/library/things';
import { listSets, planSet, readSet } from '../src/sets';
import { listOwn } from '../src/sets/own';
import { planFor } from '../src/sets/swap';
import { requestOf } from '../src/sets/request';
import { pieceOf } from '../src/sets/write';

/* The film's own models in the place of those of the catalogue: set.swap (docs/film-sets.md). */

const registry = createOperatorRegistry();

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

/** A box from one corner to the other. */
function box(a: readonly number[], b: readonly number[]): MeshData {
  const at = (i: number): number[] => [i & 1 ? b[0] : a[0], i & 2 ? b[1] : a[1], i & 4 ? b[2] : a[2]];
  return createMesh({
    positions: [0, 1, 2, 3, 4, 5, 6, 7].flatMap(at),
    faces: [
      [0, 2, 3, 1],
      [4, 5, 7, 6],
      [0, 1, 5, 4],
      [1, 3, 7, 5],
      [3, 2, 6, 7],
      [2, 0, 4, 6],
    ],
  });
}

function model(
  doc: SceneDoc,
  name: string,
  parts: { a: number[]; b: number[]; material?: string }[],
  at: [number, number, number] = [50, 50, 0],
): string {
  const root = doc.addObject({ type: 'EMPTY', name, location: at });
  parts.forEach((p, i) =>
    doc.addObject({
      type: 'MESH',
      name: `${name} ${i}`,
      data: doc.addMesh(`${name} ${i}`, box(p.a, p.b)),
      material_slots: [p.material ?? null],
      parent: root,
    }),
  );
  return root;
}
/** A lamp 2 m high: a post with a glowing head that hangs half a metre to its right. */
function ownLamp(doc: SceneDoc): string {
  const glow = doc.addMaterial({ name: 'Glow', emission_color: [1, 0.7, 0.4], emission_strength: 3 });
  return model(doc, 'Own Lamp', [
    { a: [-0.05, -0.05, 0], b: [0.05, 0.05, 2] },
    { a: [0.4, -0.1, 1.6], b: [0.6, 0.1, 1.8], material: glow },
  ]);
}

const worldBox = (doc: SceneDoc, id: string) => {
  const e = evaluateScene(doc, 1).byId.get(id)!;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const P = e.mesh!.positions;
  for (let i = 0; i < P.length; i += 3)
    transformPoint3(e.worldMatrix, [P[i], P[i + 1], P[i + 2]]).forEach((v, k) => {
      min[k] = Math.min(min[k], v);
      max[k] = Math.max(max[k], v);
    });
  return { min, max, size: max.map((v, k) => v - min[k]) };
};
const piece = (doc: SceneDoc, set: string, key: string): ObjectData =>
  pieceOf(doc, readSet(doc, set)!.root, key)!;

const ROOM = { kind: 'INTERIOR', variant: 'LIVING_ROOM', light: 'DUSK', name: 'Parlour' };
const STREET = { kind: 'VILLAGE_STREET', light: 'NIGHT', size: 30, name: 'Lane' };

describe('the film’s own models in a set', () => {
  it('take the place of a lamp: same key, same place, as high, its light where its head is', () => {
    const { doc, run } = setup();
    const set = run('set.create', ROOM).collection as string;
    const was = piece(doc, set, 'floor_lamp');
    const before = worldBox(doc, was.id);
    const light = doc.worldMatrix(piece(doc, set, 'lamp_light').id);
    ownLamp(doc);
    const r = run('set.swap', { what: 'lamp/FLOOR', by: 'Own Lamp', set });
    expect(r.sets).toMatchObject([{ name: 'Parlour', pieces: 1, keys: ['floor_lamp'] }]);
    const now = piece(doc, set, 'floor_lamp');
    expect(now.id).toBe(was.id);
    expect(now.name).toBe(was.name);
    const after = worldBox(doc, now.id);
    expect(after.size[2]).toBeCloseTo(before.size[2], 2);
    expect(after.min[2]).toBeCloseTo(before.min[2], 2);
    // the light hangs in the head, half a metre to the right of the post, and burns as before
    const lamp = piece(doc, set, 'lamp_light');
    const m = doc.worldMatrix(lamp.id);
    expect(m[14] / before.size[2]).toBeCloseTo(0.85, 2);
    expect(Math.hypot(m[12] - light[12], m[13] - light[13])).toBeGreaterThan(0.1);
    expect(m[12]).toBeGreaterThan(after.min[0]);
    expect(m[12]).toBeLessThan(after.max[0]);
    // what it was taken from is put away
    expect(r.hidden).toEqual(['Own Lamp 0', 'Own Lamp 1']);
    expect(doc.listObjects().find((o) => o.name === 'Own Lamp 0')!.hide_render).toBe(true);
  });

  it('share one mesh, through an update, and come back with one step of undo', () => {
    const { doc, run } = setup();
    const set = run('set.create', STREET).collection as string;
    const lamps = () =>
      doc.listObjects().filter((o) => /^street_lamp(_\d+)?$/.test(String(o.custom_props.set_key)));
    const count = lamps().length;
    expect(count).toBeGreaterThan(2);
    const meshes = lamps().map((o) => o.data);
    ownLamp(doc);
    run('set.swap', { what: 'street_lamp', by: 'Own Lamp', set });
    const [own] = listOwn(doc);
    expect(new Set(lamps().map((o) => o.data))).toEqual(new Set([own.data]));
    expect(lamps()).toHaveLength(count);
    expect(doc.getMesh(meshes[0]!)).toBeNull();
    run('set.update', { set, density: 0.6 });
    expect(lamps().length).toBeGreaterThan(0);
    expect(new Set(lamps().map((o) => o.data))).toEqual(new Set([own.data]));
    run('set.swap', { set, remove: true, what: 'street_lamp' });
    expect(lamps().every((o) => o.data !== own.data)).toBe(true);
    expect(readSet(doc, set)!.info.extras?.swaps).toBeUndefined();
  });

  it('leaves what somebody moved or deleted as it is', () => {
    const { doc, run } = setup();
    const set = run('set.create', STREET).collection as string;
    const [a, b] = ['street_lamp', 'street_lamp_2'].map((k) => piece(doc, set, k));
    doc.updateObject(a.id, { location: [1, 2, 0.5] });
    doc.removeObjects([b.id]);
    ownLamp(doc);
    run('set.swap', { what: 'street_lamp', by: 'Own Lamp', set });
    expect(piece(doc, set, 'street_lamp').location).toEqual([1, 2, 0.5]);
    expect(piece(doc, set, 'street_lamp').data).toBe(listOwn(doc)[0].data);
    expect(piece(doc, set, 'street_lamp_2')).toBeUndefined();
  });

  it('a door fills its frame and hangs on its hinge', () => {
    const { doc, run } = setup();
    const set = run('set.create', { kind: 'INTERIOR', variant: 'KITCHEN' }).collection as string;
    const was = piece(doc, set, 'door');
    const before = worldBox(doc, was.id);
    model(doc, 'Own Door', [{ a: [-0.6, -0.03, 0], b: [0.6, 0.03, 3] }]);
    run('set.swap', { what: 'door', by: 'Own Door', set });
    const now = piece(doc, set, 'door');
    const after = worldBox(doc, now.id);
    expect(after.size[2]).toBeCloseTo(before.size[2], 1);
    expect(Math.max(after.size[0], after.size[1])).toBeCloseTo(Math.max(before.size[0], before.size[1]), 1);
    // its origin is at an edge of it, as action.door wants it
    const P = doc.getMesh(now.data!)!.positions;
    expect(Math.min(...P.filter((_, i) => i % 3 === 0))).toBeCloseTo(0, 4);
    const swung = { ...now, rotation_euler: [0, 0, now.rotation_euler[2] + 1] as [number, number, number] };
    doc.updateObject(now.id, { rotation_euler: swung.rotation_euler });
    const open = worldBox(doc, now.id);
    expect(open.size[2]).toBeCloseTo(after.size[2], 3);
  });

  it('carries what stands on a table to the height of the own one', () => {
    const { doc, run } = setup();
    const set = run('set.create', { kind: 'INTERIOR', variant: 'KITCHEN' }).collection as string;
    run('set.dress', { set, theme: 'TEA', object: 'table', layer: 'tea' });
    const things = () =>
      doc.listObjects().filter((o) => String(o.custom_props.set_key ?? '').startsWith('tea:'));
    const n = things().length;
    expect(n).toBeGreaterThan(2);
    model(doc, 'Own Table', [
      { a: [-0.7, -0.4, 0.5], b: [0.7, 0.4, 0.55] },
      { a: [-0.1, -0.1, 0], b: [0.1, 0.1, 0.5] },
    ]);
    run('set.swap', { what: 'key:table', by: 'Own Table', set, fit: 'AS_IS' });
    const top = worldBox(doc, piece(doc, set, 'table').id).max[2];
    expect(top).toBeCloseTo(0.55, 3);
    expect(things().length).toBeGreaterThan(2);
    for (const o of things()) expect(worldBox(doc, o.id).min[2]).toBeCloseTo(0.55, 1);
    // and a second dressing of the own table stays where it is when the set is planned again
    run('set.dress', { set, theme: 'DESK', object: 'table', layer: 'desk' });
    run('set.update', { set, age: 0.9 });
    for (const o of doc.listObjects().filter((q) => String(q.custom_props.set_key).startsWith('desk:')))
      expect(Math.abs(worldBox(doc, o.id).min[2] - 0.55), o.name).toBeLessThan(0.03);
  });

  it('people sit at the height of its seat', () => {
    const { doc, run } = setup();
    const set = run('set.create', ROOM).collection as string;
    const seat = () => readSet(doc, set)!.spots.find((s) => s.name === 'seat_sofa')!;
    expect(seat().at[2]).toBeCloseTo(0.5, 2);
    model(doc, 'Own Bench', [
      { a: [-1, -0.25, 0.34], b: [1, 0.25, 0.38] },
      { a: [-1, 0.2, 0.38], b: [1, 0.25, 0.9] },
      { a: [-0.9, -0.2, 0], b: [0.9, 0.2, 0.34] },
    ]);
    run('set.swap', { what: 'key:sofa', by: 'Own Bench', set, fit: 'AS_IS' });
    expect(seat().at[2]).toBeCloseTo(0.38, 2);
    expect(seat().note).toContain('0.38 m high');
    run('set.swap', { what: 'key:sofa', by: 'Own Bench', set, fit: 'AS_IS', seat: 0.42 });
    expect(seat().at[2]).toBeCloseTo(0.42, 2);
  });

  it('an own lamp is dark by day and burns at night, in the picture of a scene too', () => {
    const { doc, run } = setup();
    doc.setScript('EXT. LANE - DAY\n\nA dog.\n\nEXT. LANE - NIGHT\n\nA cat.');
    const set = run('set.create', { ...STREET, light: 'DAY', scene: '1' }).collection as string;
    ownLamp(doc);
    run('set.swap', { what: 'street_lamp', by: 'Own Lamp', set });
    const glowing = (id: string): boolean =>
      doc.getObject(id)!.material_slots.some((m) => m && (doc.getMaterial(m)!.emission_strength ?? 0) > 0);
    expect(glowing(piece(doc, set, 'street_lamp').id)).toBe(false);
    run('film.scene', { number: '2', set });
    run('set.time_of_day', { time: 'NIGHT', id: '2' });
    const at = doc.getFilm().scenes['2'];
    const lit = Object.entries(at.objects ?? {}).filter(
      ([id, o]) =>
        o.hide === false &&
        glowing(id) &&
        /^street_lamp(_\d+)?@/.test(String(doc.getObject(id)?.custom_props.set_hour)),
    );
    expect(lit.length).toBeGreaterThan(2);
    expect(lit.every(([id]) => doc.getObject(id)!.data === listOwn(doc)[0].data)).toBe(true);
  });
});

describe('a rule for the whole film', () => {
  it('holds in every set, in new ones, and not where a set says otherwise', () => {
    const { doc, run } = setup();
    const lane = run('set.create', STREET).collection as string;
    ownLamp(doc);
    const r = run('set.swap', { what: 'street_lamp', by: 'Own Lamp', film: true });
    expect(r.sets.map((s: { name: string }) => s.name)).toEqual(['Lane']);
    const own = listOwn(doc)[0].data;
    const other = run('set.create', { ...STREET, name: 'Square', seed: 3, world: 'NONE' })
      .collection as string;
    expect(piece(doc, other, 'street_lamp').data).toBe(own);
    run('set.swap', { what: 'street_lamp', set: lane, remove: true });
    expect(piece(doc, lane, 'street_lamp').data).not.toBe(own);
    expect(piece(doc, other, 'street_lamp').data).toBe(own);
    expect(run('set.describe', { set: lane }).swaps).toEqual([
      { what: 'street_lamp', by: 'Own Lamp', fit: 'HEIGHT', film: true },
      { what: 'street_lamp', by: 'the catalogue' },
    ]);
    run('set.swap', { film: true, remove: true });
    expect(piece(doc, other, 'street_lamp').data).not.toBe(own);
    expect(run('set.describe').own_models).toHaveLength(1);
  });

  it('takes a changed model again: with renew, and whenever a set is written', () => {
    const { doc, run } = setup();
    const set = run('set.create', STREET).collection as string;
    ownLamp(doc);
    run('set.swap', { what: 'street_lamp', by: 'Own Lamp', film: true });
    expect(run('set.swap', { renew: true })).toEqual({ renewed: [], sets: [] });
    const post = doc.listObjects().find((o) => o.name === 'Own Lamp 0')!;
    doc.updateObject(post.id, { scale: [3, 3, 1] });
    const mesh = listOwn(doc)[0].data;
    const width = () => {
      const P = doc.getMesh(mesh)!.positions;
      const xs = P.filter((_, i) => i % 3 === 0);
      return Math.max(...xs) - Math.min(...xs);
    };
    const was = width();
    expect(run('set.swap', { renew: true })).toMatchObject({ renewed: ['Own Lamp'], sets: [{ set }] });
    expect(width()).toBeGreaterThan(was + 0.05);
    expect(piece(doc, set, 'street_lamp').data).toBe(mesh);
  });

  it('goes along into another project with the set', () => {
    const { doc, run } = setup();
    const set = run('set.create', { ...ROOM }).collection as string;
    ownLamp(doc);
    run('set.swap', { what: 'lamp/FLOOR', by: 'Own Lamp', set });
    const taken = takeThings(doc, [findThing(doc, set, new Holdings(doc))], {});
    const there = setup();
    putThings(there.doc, taken.doc, taken.things, { at: null });
    const [moved] = listSets(there.doc);
    expect(listOwn(there.doc)).toHaveLength(1);
    there.run('set.update', { set: moved.collection, age: 0.9 });
    expect(piece(there.doc, moved.collection, 'floor_lamp').data).toBe(listOwn(there.doc)[0].data);
  });
});

describe('what is not touched, and what is refused', () => {
  it('a set without own models is planned as before', () => {
    const { doc, run } = setup();
    const set = run('set.create', STREET).collection as string;
    const record = readSet(doc, set)!;
    expect(planFor(doc, requestOf(record), undefined)).toEqual(planSet(requestOf(record)));
  });

  it('says what to do instead', () => {
    const { doc, run, fail } = setup();
    const set = run('set.create', ROOM).collection as string;
    ownLamp(doc);
    expect(fail('set.swap', { what: 'lamp', by: 'Own Lamp' })).toMatch(/film: true/);
    expect(fail('set.swap', { what: 'lamp', set })).toMatch(/`by`/);
    expect(fail('set.swap', { what: 'lamp', by: 'Nobody', set })).toMatch(/library_add/);
    expect(fail('set.swap', { what: 'street_lmap', by: 'Own Lamp', set })).toMatch(/street_lamp/);
    expect(fail('set.swap', { what: 'lamp/GAS', by: 'Own Lamp', set })).toMatch(/no choice/);
    expect(fail('set.swap', { what: 'door', by: 'Own Lamp', film: true })).toMatch(/need `set`/);
    expect(fail('set.swap', { set, remove: true })).toMatch(/Nothing is swapped/);
  });
});
