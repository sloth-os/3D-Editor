import { beforeEach, describe, expect, it } from 'vitest';
import {
  SceneDoc,
  applyPatch,
  createFCurve,
  insertKeyframe,
  takeBack,
  type TakeBack,
  type Vec3,
} from '../src';
import { filmEditor } from './film-script-fixture';

/* Single things taken back from an older state: what comes with them, and what stays as it is. */

let editor: ReturnType<typeof filmEditor>;
let doc: SceneDoc;
let ok: ReturnType<typeof filmEditor>['ok'];
let ana: string;

const open = (update: Uint8Array) => SceneDoc.fromUpdate(update);
const kept = () => open(doc.encodeState());
const take = (old: SceneDoc, what: TakeBack) => {
  const r = takeBack(doc, old, what, open);
  applyPatch(doc, r.patch);
  return r.told;
};
const key = (id: string, frame: number, x: number, index = 0) => {
  const have = doc.listFCurves(id).find((c) => c.path === 'location' && c.index === index);
  const c = have ?? createFCurve({ target_type: 'object', target_id: id, path: 'location', index });
  doc.setFCurve(insertKeyframe(c, frame, x));
};
const box = (name: string, location: Vec3): string => {
  const before = new Set(doc.objectIds());
  ok('mesh.primitive_cube_add', { size: 0.2 });
  const id = doc.objectIds().find((x) => !before.has(x))!;
  ok('object.rename', { object: id, name });
  doc.updateObject(id, { location });
  return id;
};
const hang = (child: string, parent: string, bone?: string) => {
  Object.assign(editor.ctx.state, { selectedIds: [child, parent], activeId: parent });
  ok('object.parent_set', bone ? { type: 'BONE', bone } : {});
};
const place = (id: string) => doc.getObject(id)!.location;

beforeEach(() => {
  editor = filmEditor();
  ({ doc, ok } = editor);
  ({ actor: ana } = ok('desk.actor_add', { kind: 'woman', name: 'ANA', location: [0, 0, 0] }) as {
    actor: string;
  });
  for (const [name, from, to] of [
    ['1', 1, 48],
    ['2', 49, 96],
    ['3', 97, 144],
  ] as const)
    ok('desk.shot_add', {
      name,
      from_view: { position: [0.7, -4, 1.5], target: [0.7, 0, 1.3], lens_mm: 35 },
      frame_start: from,
      frame_end: to,
      solve: false,
    });
});

describe('a thing that hangs from another', () => {
  it('comes back alone: a person keeps what she does since, in the film and in a shot', () => {
    const hat = box('Hat', [0, 0, 1.7]);
    hang(hat, ana, 'head');
    const old = kept();
    for (const [f, x] of [
      [1, 0],
      [60, 1],
      [90, 2],
    ] as const)
      key(ana, f, x);
    doc.updateObject(ana, { scale: [1.1, 1.1, 1.1] });
    doc.updateObject(hat, { scale: [3, 3, 3] });
    const [record, curves] = [doc.getObject(ana), doc.listFCurves(ana)];
    expect(take(old, { things: ['Hat'], shots: ['2'] }).taken).toEqual(['Hat in 2']);
    expect(doc.listFCurves(ana)).toEqual(curves);
    expect(take(old, { things: ['Hat'] })).toMatchObject({ taken: ['Hat'], removed: [], left: [] });
    expect(doc.getObject(hat)).toEqual(old.getObject(hat));
    expect(doc.getObject(ana)).toEqual(record);
    expect(doc.listFCurves(ana)).toEqual(curves);
  });

  it('brings back what it hung from only when that is gone', () => {
    const table = box('Table', [0, 2, 0.4]);
    const cup = box('Cup', [0, 2, 0.9]);
    hang(cup, table);
    const old = kept();
    doc.updateObject(table, { location: [3, 3, 0.4] });
    doc.updateObject(cup, { scale: [2, 2, 2] });
    take(old, { things: ['Cup'] });
    expect(place(table)).toEqual([3, 3, 0.4]);
    expect(doc.getObject(cup)).toEqual(old.getObject(cup));
    ok('object.delete', { objects: [table, cup] });
    take(old, { things: ['Cup'] });
    expect(doc.getObject(table)).toEqual(old.getObject(table));
    expect(doc.getObject(cup)!.parent).toBe(table);
  });

  it('leaves the empty it hangs from, and the collection it lies in, as they are', () => {
    const stand = doc.addObject({ type: 'EMPTY', name: 'Stand', location: [1, 0, 0] });
    const bulb = box('Bulb', [0, 0, 1]);
    hang(bulb, stand);
    const lamps = doc.addCollection({ name: 'Lights' });
    doc.updateObject(bulb, { collection: lamps });
    const old = kept();
    doc.updateObject(stand, { location: [5, 0, 0] });
    doc.updateCollection(lamps, { name: 'Lamps' });
    doc.updateObject(bulb, { scale: [2, 2, 2] });
    take(old, { things: ['Bulb'] });
    expect(place(stand)).toEqual([5, 0, 0]);
    expect(doc.getCollection(lamps)!.name).toBe('Lamps');
    expect(doc.getObject(bulb)!.scale).toEqual([1, 1, 1]);
  });

  it('comes with somebody who is gone, who is there whole then', () => {
    const hat = box('Hat', [0, 0, 1.7]);
    hang(hat, ana, 'head');
    const old = kept();
    ok('object.delete', { objects: [hat, ana] });
    const told = take(old, { things: ['Hat'] });
    expect(told.taken).toEqual(['ANA', 'Hat']);
    expect(doc.objectIds().sort()).toEqual(old.objectIds().sort());
  });
});

describe('a thing others hang from', () => {
  it('leaves those on board as they are, whether they were there then or came since', () => {
    const boat = box('Boat', [0, 0, 0]);
    const { actor: ben } = ok('desk.actor_add', { kind: 'man', name: 'BEN', location: [1, 0, 0] }) as {
      actor: string;
    };
    hang(ana, boat);
    const old = kept();
    key(ana, 1, 0);
    key(ana, 40, 2);
    hang(ben, boat);
    const crate = box('Crate', [0, 1, 0]);
    hang(crate, boat);
    doc.updateObject(boat, { location: [4, 0, 0] });
    const [hers, his] = [doc.listFCurves(ana), doc.getObject(ben)];
    take(old, { things: ['Boat'] });
    expect(place(boat)).toEqual([0, 0, 0]);
    expect(doc.listFCurves(ana)).toEqual(hers);
    expect(doc.getObject(ben)).toEqual(his);
  });

  it('keeps what stood elsewhere then and was put on it since', () => {
    const table = box('Table', [0, 2, 0.4]);
    const cup = box('Cup', [5, 5, 0]);
    const old = kept();
    doc.updateObject(table, { scale: [2, 2, 2] });
    hang(cup, table);
    const told = take(old, { things: ['Table'] });
    expect(doc.getObject(cup)!.parent).toBe(table);
    expect(told).toMatchObject({ removed: [], left: ['Cup came to Table since and stays'] });
  });
});
