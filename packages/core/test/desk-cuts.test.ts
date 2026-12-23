import { describe, expect, it } from 'vitest';
import {
  DeskScene,
  createFCurve,
  evaluateFCurve,
  fcurveKey,
  insertKeyframe,
  type FCurve,
  type Interpolation,
  type Vec3,
} from '../src';
import { cutActor, uncutActor } from '../src/desk/characters/cut';
import { cutChannel, KeyWriter, uncutChannel } from '../src/desk/characters/keys';
import { filmEditor } from './film-script-fixture';

const X = { path: 'location', index: 0 } as const;

/** A document with one cube, and what its x is at a frame. */
function one(keys: readonly [number, number][] = []) {
  const { doc, ok } = filmEditor();
  ok('mesh.primitive_cube_add', { size: 1 });
  const { id } = doc.listObjects()[0];
  if (keys.length) {
    let fc: FCurve = createFCurve({ target_type: 'object', target_id: id, ...X });
    for (const [f, v] of keys) fc = insertKeyframe(fc, f, v);
    doc.setFCurve(fc);
  }
  const curve = () => doc.getFCurve(fcurveKey({ target_type: 'object', target_id: id, ...X }));
  const x = (f: number) => (curve() ? evaluateFCurve(curve()!, f)! : 0);
  const cut = (frame: number, value: number) =>
    cutChannel(doc, id, X.path, X.index, { frame, value, stored: 0 });
  const uncut = (frame: number) => uncutChannel(doc, id, X.path, X.index, { frame, stored: 0 });
  /** What a walk keys: two places, one after the other. */
  const walk = (
    from: readonly [number, number],
    to: readonly [number, number],
    leads: Interpolation = 'LINEAR',
  ) => {
    const w = new KeyWriter();
    w.clear(id, X.path, X.index, from[0] - 1, to[0]);
    for (const [frame, value] of [from, to]) w.key(id, X.path, X.index, frame, value, leads);
    w.commit(doc);
  };
  return { doc, id, curve, x, cut, uncut, walk };
}

describe('a channel cut to another scene', () => {
  it('jumps at the frame, and is what it was before', () => {
    const c = one();
    expect(c.cut(50, 4)).toBe(true);
    expect([1, 49, 50, 200].map(c.x)).toEqual([0, 0, 4, 4]);
    expect(c.cut(120, -2)).toBe(true);
    expect([49, 50, 119, 120, 400].map(c.x)).toEqual([0, 4, 4, -2, -2]);
  });

  it('needs no key where nothing changes', () => {
    const c = one();
    expect(c.cut(50, 0)).toBe(false);
    expect(c.curve()).toBeNull();
  });

  it('leaves a move before it, and one that goes on over it, as they were at every frame up to the cut', () => {
    const frames = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    const c = one([
      [10, 0],
      [40, 3],
    ]);
    const was = frames(99).map(c.x);
    c.cut(100, 9);
    frames(99).forEach((f, i) => expect(c.x(f), `frame ${f}`).toBeCloseTo(was[i], 9));
    expect(c.x(100)).toBe(9);
    for (const easing of ['BEZIER', 'LINEAR', 'SINE', 'ELASTIC'] as const) {
      const over = one([
        [10, 0],
        [30, 2],
        [110, 10],
        [140, 30],
      ]);
      const fc = over.curve()!;
      over.doc.setFCurve({ ...fc, keyframes: fc.keyframes.map((k) => ({ ...k, interpolation: easing })) });
      const before = frames(160).map(over.x);
      over.cut(100, -5);
      frames(160).forEach((f, i) => {
        const wanted = f < 100 ? before[i] : f < 110 ? -5 : before[i];
        expect(over.x(f), `${easing} at frame ${f}`).toBeCloseTo(wanted, 5);
      });
    }
  });

  it('is not glided to from a walk animated afterwards in the scene before', () => {
    const c = one();
    c.cut(100, 9);
    c.walk([20, 0], [60, 3]);
    expect([1, 20, 60, 80, 99, 100].map(c.x)).toEqual([0, 0, 3, 3, 3, 9]);
    // and it ends as gently as if no other scene came after it
    const alone = one();
    alone.walk([20, 0], [60, 3], 'BEZIER');
    const eased = one();
    eased.cut(100, 9);
    eased.walk([20, 0], [60, 3], 'BEZIER');
    for (let f = 20; f < 100; f++) expect(eased.x(f), `frame ${f}`).toBeCloseTo(alone.x(f), 9);
    // nor does a walk after the cut reach back over it
    c.walk([130, 9], [160, 12]);
    expect([99, 100, 130, 160, 300].map(c.x)).toEqual([3, 9, 9, 12, 12]);
  });

  it('goes with its key, and the curve with the last one', () => {
    const c = one();
    c.cut(50, 4);
    c.cut(100, 7);
    expect(c.uncut(50)).toBe(true);
    expect([60, 100].map(c.x)).toEqual([0, 7]);
    expect(c.uncut(50)).toBe(false);
    expect(c.uncut(100)).toBe(true);
    expect(c.curve()).toBeNull();
  });
});

describe('an actor cut to another scene', () => {
  const stage = (character: boolean) => {
    const e = filmEditor();
    if (character) e.ok('character.create', { preset: 'amara', name: 'Mira', location: [0, 0, 0] });
    else e.ok('desk.actor_add', { kind: 'woman', name: 'Mira' });
    const id = e.doc.listObjects().find((o) => o.name === 'Mira')!.id;
    const at = (f: number) => {
      const scene = new DeskScene(e.doc);
      const s = scene.hidden(id, f) ? null : scene.subject(id, f)!;
      return (
        s && {
          feet: s.feet.map((v) => +v.toFixed(3) + 0) as Vec3,
          head: +s.head[2].toFixed(2),
          sits: !!scene.seat(id, f),
        }
      );
    };
    return { ...e, id, at };
  };

  it.each([
    ['of the desk', false],
    ['of a film', true],
  ])('%s is elsewhere, in another pose and back again', (_what, character) => {
    const { doc, id, at } = stage(character);
    const first = at(1)!;
    cutActor(doc, id, { frame: 50, at: [2, 3, 0], yaw: Math.PI / 2, pose: 'sit_ground', shown: true });
    cutActor(doc, id, { frame: 100, shown: false });
    cutActor(doc, id, { frame: 150, at: [-1, 0, 0], yaw: 0, pose: 'stand', shown: true });
    expect(at(49)).toEqual(first);
    expect(at(50)!.feet[0]).toBeCloseTo(2, 0);
    expect(at(50)!.head).toBeLessThan(first.head * 0.65);
    expect(at(50)!.sits).toBe(true);
    expect(at(99)).toEqual(at(50));
    expect(at(100)).toBeNull();
    expect(at(150)).toMatchObject({ feet: [-1, 0, 0], sits: false });
    expect(Math.abs(at(150)!.head - first.head)).toBeLessThan(0.03);
    // no key of a helper bone: a rig of a film works them out itself
    const bones = doc.listFCurves(id).map((f) => /bones\[["'](.+?)["']\]/.exec(f.path)?.[1]);
    expect(bones.filter((b) => b && /twist|helper|corrective/i.test(b))).toEqual([]);
    for (const f of [50, 100, 150]) expect(uncutActor(doc, id, f)).toBeGreaterThan(0);
    expect(doc.listFCurves(id)).toEqual([]);
    expect(at(150)).toEqual(first);
  });

  it('stays as large as they are, however often they are put away', () => {
    const { doc, id } = stage(false);
    doc.updateObject(id, { scale: [1.2, 1.2, 1.2] });
    for (const f of [10, 30, 50]) {
      cutActor(doc, id, { frame: f, shown: false });
      cutActor(doc, id, { frame: f + 10, shown: true });
    }
    const z = (f: number) =>
      evaluateFCurve(
        doc.getFCurve(fcurveKey({ target_type: 'object', target_id: id, path: 'scale', index: 2 }))!,
        f,
      )!;
    expect([1, 25, 45, 65].map(z)).toEqual([1.2, 1.2, 1.2, 1.2]);
    for (const f of [10, 30, 50]) expect(z(f)).toBeLessThan(0.01);
  });

  it('is put in its place in the world, whatever carries it', () => {
    const { doc, ok, id } = stage(false);
    const before = new Set(doc.listObjects().map((o) => o.id));
    ok('object.empty_add', {});
    const cart = doc.listObjects().find((o) => !before.has(o.id))!.id;
    doc.updateObject(cart, { location: [5, 5, 1], rotation_euler: [0, 0, Math.PI / 2], scale: [1, 1, 1] });
    doc.updateObject(id, { parent: cart });
    cutActor(doc, id, { frame: 20, at: [1, 2, 0], yaw: 0 });
    const s = new DeskScene(doc).subject(id, 20)!;
    expect(s.feet[0]).toBeCloseTo(1, 1);
    expect(s.feet[1]).toBeCloseTo(2, 1);
    // she looks to the audience, along −Y
    expect(s.facing[1]).toBeCloseTo(-1, 2);
  });
});
