import { beforeEach, describe, expect, it } from 'vitest';
import {
  SceneDoc,
  applyPatch,
  createFCurve,
  evaluateFCurve,
  fcurveKey,
  getShots,
  insertKeyframe,
  setShots,
  takeBack,
  type TakeBack,
  type Vec3,
} from '../src';
import { faceEvents } from '../src/character/face-curves';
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

describe('a person taken back', () => {
  const at = (of: SceneDoc, id: string, frame: number) =>
    evaluateFCurve(
      of.listFCurves(id).find((c) => c.path === 'location' && c.index === 0)!,
      frame,
    )!;

  it('does in each shot what she did in it when the scene has got time since', () => {
    ok('character.dress', { actor: 'ANA', preset: 'kara', detail: 0 });
    for (const [f, x] of [
      [49, 0],
      [60, 1],
      [90, 3],
      [110, 3],
      [140, 5],
    ] as const)
      key(ana, f, x);
    ok('character.expression', { character: 'ANA', expression: 'anger', frame: 100 });
    const old = kept();
    ok('film.shot_time', { shot: '1', by: 1 });
    doc.updateObject(ana, { scale: [1.1, 1.1, 1.1] });
    ok('film.trim', { shot: '3', start_by: 6 });
    const told = take(old, { things: ['ANA'] });
    expect(told).toMatchObject({ taken: ['ANA'], left: [] });
    expect(doc.getObject(ana)!.scale).toEqual([1, 1, 1]);
    // (the third shot begins later in the same scene)
    expect(getShots(doc).map((s) => s.frame_start)).toEqual([1, 73, 127]);
    for (const f of [49, 55, 75, 90, 100, 125, 144])
      expect(at(doc, ana, f + 24)).toBeCloseTo(at(old, ana, f), 6);
    const frames = (d: SceneDoc) => faceEvents(d.getObject(ana)!).map((e) => e.frame);
    expect(frames(doc)).toEqual(frames(old).map((f) => f + 24));
  });

  it('does in a shot what she did at that moment of the scene, wherever the shot begins by now', () => {
    for (const [f, x] of [
      [49, 0],
      [90, 3],
    ] as const)
      key(ana, f, x);
    const old = kept();
    ok('film.shot_time', { shot: '1', by: 1 });
    ok('film.trim', { shot: '2', start_by: 6 });
    key(ana, 90, 8);
    const before = [60, 76, 78, 130].map((f) => at(doc, ana, f));
    take(old, { things: ['ANA'], shots: ['2'] });
    for (const f of [79, 90, 100, 120]) expect(at(doc, ana, f)).toBeCloseTo(at(old, ana, f - 24), 6);
    [60, 76, 78, 130].forEach((f, i) => expect(at(doc, ana, f)).toBeCloseTo(before[i]!, 6));
  });

  it('says so when the shots do not tell where the time went', () => {
    key(ana, 60, 1);
    const old = kept();
    setShots(
      doc,
      getShots(doc).map((s, i) => ({ ...s, frame_start: 200 - i * 50, frame_end: 240 - i * 50 })),
    );
    expect(take(old, { things: ['ANA'] }).left.join()).toMatch(/what ANA does is at the frames it had/);
  });

  it('is back where she stood when what she hung from is gone, and the answer says so', () => {
    const boat = box('Boat', [3, 0, 0]);
    hang(ana, boat);
    key(ana, 60, 0, 2);
    const old = kept();
    const world = old.worldMatrix(ana);
    ok('object.delete', { objects: [boat] });
    for (const c of doc.listFCurves(ana)) doc.removeFCurve(fcurveKey(c));
    doc.updateObject(ana, { location: [9, 9, 0] });
    const told = take(old, { things: ['ANA'] });
    expect(told.left.join()).toMatch(/^Boat, which ANA hung from, is gone: ANA is back where/);
    expect(doc.getObject(ana)!.parent).toBeNull();
    expect(doc.worldMatrix(ana)[12]).toBeCloseTo(world[12], 6);
    expect(doc.listFCurves(ana)).toEqual(old.listFCurves(ana));
    // and the same for somebody who was deleted as well
    ok('object.delete', { objects: [ana] });
    take(old, { things: ['ANA'] });
    expect(doc.getObject(ana)!.parent).toBeNull();
    expect(doc.worldMatrix(ana)[12]).toBeCloseTo(world[12], 6);
  });

  it('stays on what she has come on board of since', () => {
    const [boat, cart] = [box('Boat', [3, 0, 0]), box('Cart', [6, 0, 0])];
    hang(ana, boat);
    const old = kept();
    ok('object.delete', { objects: [boat] });
    hang(ana, cart);
    doc.updateObject(ana, { scale: [2, 2, 2], location: [0, 1, 0] });
    const told = take(old, { things: ['ANA'] });
    expect(doc.getObject(ana)).toMatchObject({ parent: cart, location: [0, 1, 0] });
    expect(told.left.join()).toMatch(/ANA stays on Cart/);
  });
});

describe('what things are made of', () => {
  const red = (...ids: string[]) => {
    const material = doc.addMaterial({ name: 'Red', base_color: [1, 0, 0, 1] });
    for (const id of ids) doc.updateObject(id, { material_slots: [material] });
    return material;
  };

  it('comes back when all who share it are taken back together', () => {
    const [a, b] = [box('Cup', [0, 0, 1]), box('Mug', [1, 0, 1])];
    const material = red(a, b);
    const old = kept();
    doc.updateMaterial(material, { base_color: [0, 0, 1, 1] });
    expect(take(old, { things: ['Cup'] }).left.join()).toMatch(/Red is used by others too/);
    expect(doc.getMaterial(material)!.base_color).toEqual([0, 0, 1, 1]);
    expect(take(old, { things: ['Cup', 'Mug'] }).left).toEqual([]);
    expect(doc.getMaterial(material)!.base_color).toEqual([1, 0, 0, 1]);
  });

  it('does not stay when it was made since and nothing uses it any more', () => {
    const cup = box('Cup', [0, 0, 1]);
    const old = kept();
    const count = () => [doc.listMaterials().length, doc.map('meshes').size, doc.listImages().length];
    const before = count();
    const image = doc.addImage({
      name: 'Stripes',
      mime: 'image/png',
      width: 1,
      height: 1,
      data: new Uint8Array([1, 2, 3]),
    });
    const striped = doc.addMaterial({ name: 'Striped' });
    const material = doc.getMaterial(striped)!;
    doc.updateMaterial(striped, {
      textures: { ...material.textures, base_color: { image, scale: [1, 1], offset: [0, 0] } },
    });
    doc.updateObject(cup, { material_slots: [striped] });
    const shared = box('Mug', [1, 0, 1]);
    const plain = doc.addMaterial({ name: 'Plain' });
    doc.updateObject(shared, { material_slots: [plain, striped] });
    take(old, { things: ['Cup'] });
    expect(doc.getMaterial(striped)).toBeTruthy();
    expect(doc.getImage(image)).toBeTruthy();
    doc.updateObject(cup, { material_slots: [striped] });
    doc.removeObject(shared);
    take(old, { things: ['Cup'] });
    expect(doc.getMaterial(striped)).toBeNull();
    expect(doc.getImage(image)).toBeNull();
    // (the surface of the mug was never the cup's)
    expect(count()).toEqual([before[0]! + 1, before[1], before[2]]);
  });
});

describe('somebody who was made again since', () => {
  it('is told by the name they have now, and who has the role', () => {
    ok('film.role', { name: 'ANA', actor: ana });
    const old = kept();
    ok('object.delete', { objects: [ana] });
    const { actor } = ok('desk.actor_add', { kind: 'woman', name: 'ANA' }) as { actor: string };
    ok('film.role', { name: 'ANA', actor });
    const told = take(old, { things: ['ANA'] });
    const { name } = doc.getObject(ana)!;
    expect(name).not.toBe('ANA');
    expect(told.taken).toEqual([name]);
    expect(told.left).toEqual([
      `ANA is back beside another ANA that was made since, and is called ${name}; the role ANA is played by ANA`,
    ]);
  });
});
