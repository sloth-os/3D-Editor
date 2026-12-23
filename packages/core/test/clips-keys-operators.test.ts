import * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  createEditorState,
  createOperatorRegistry,
  type EditorState,
  type FCurve,
  type ObjectData,
  type OperatorContext,
  type Vec3,
} from '../src';

const registry = createOperatorRegistry();
let doc: SceneDoc;
let state: EditorState;

function run<R = any>(id: string, params?: unknown): R {
  const ctx: OperatorContext = { doc, state, origin: doc.origin, source: 'test', report: () => {} };
  const r = registry.run<R>(ctx, id, params);
  if (!r.ok) throw new Error(`${id}: ${r.code}: ${r.error}`);
  return r.result as R;
}
const object = (name: string) => doc.resolveObject(name)!;
const shown = (name: string, frame: number): ObjectData =>
  new FrameState(doc, frame).get<ObjectData>('object', object(name).id)!;
const rot = (name: string, b: string, frame: number): Vec3 =>
  shown(name, frame).pose!.bones[b].rotation_euler;
const range = (a: number, b: number, step = 1) =>
  Array.from({ length: Math.floor((b - a) / step + 1e-9) + 1 }, (_, i) => a + i * step);
const near = (a: readonly number[], b: readonly number[], digits = 6) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));
const curve = (name: string, path: string, index: number): FCurve | undefined =>
  doc.listFCurves(object(name).id).find((c) => c.path === path && c.index === index);
const frames = (name: string, path = 'location', index = 2) =>
  curve(name, path, index)!.keyframes.map((k) => k.frame);

const key = (
  name: string,
  path: string,
  index: number,
  keys: [number, number][],
  more: Partial<FCurve> = {},
) =>
  doc.setFCurve({
    target_type: 'object',
    target_id: object(name).id,
    path,
    index,
    keyframes: keys.map(([frame, value]) => ({ frame, value, interpolation: 'BEZIER' })),
    extrapolation: 'CONSTANT',
    mute: false,
    ...more,
  });

beforeEach(() => {
  doc = SceneDoc.create({ empty: true });
  state = createEditorState();
  doc.updateScene({ frame_start: 1, frame_end: 100, fps: 24 });
  run('desk.actor_add', { kind: 'man', name: 'Ben' });
  run('mesh.primitive_cube_add', { name: 'Ball' });
  key('Ball', 'location', 2, [
    [1, 0],
    [10, 3],
    [20, 0],
  ]);
});

describe('anim.keyframes_edit', () => {
  it('moves, adds, changes and removes keys of several curves in one step', () => {
    const undo = new Y.UndoManager(doc.sharedTypes(), {
      trackedOrigins: new Set([doc.origin]),
      captureTimeout: 0,
    });
    const r = run('anim.keyframes_edit', {
      keys: [
        {
          curve: 'object:Ball:location:2',
          frame: 10,
          to_frame: 12,
          value: 4,
          interpolation: 'BACK',
          easing: 'EASE_OUT',
          back: 3,
        },
        { curve: 'object:Ball:location:2', frame: 20, remove: true },
        { curve: 'object:Ball:location:0', frame: 5, value: 1 },
      ],
    });
    expect(r).toMatchObject({ curves: 2, edited: 1, added: 1, removed: 1 });
    expect(curve('Ball', 'location', 2)!.keyframes[1]).toMatchObject({
      frame: 12,
      value: 4,
      interpolation: 'BACK',
      back: 3,
    });
    expect(frames('Ball', 'location', 0)).toEqual([5]);
    undo.undo();
    expect(frames('Ball')).toEqual([1, 10, 20]);
  });

  it('adds a key without a value where the curve is, trades keys, frees handles in place', () => {
    const before = range(1, 20, 0.5).map((f) => shown('Ball', f).location[2]);
    const edit = (...keys: object[]) => run('anim.keyframes_edit', { object: 'Ball', keys });
    edit({ curve: 'location:2', frame: 6 });
    edit({ curve: 'location:2', frame: 10, handle_left_type: 'FREE', handle_right_type: 'ALIGNED' });
    range(1, 20, 0.5).forEach((f, i) => expect(shown('Ball', f).location[2]).toBeCloseTo(before[i], 5));
    edit({ curve: 'location:2', frame: 1, to_frame: 20 }, { curve: 'location:2', frame: 20, to_frame: 1 });
    expect(frames('Ball')).toEqual([1, 6, 10, 20]);
    expect(() =>
      edit({ curve: 'location:2', frame: 1, to_frame: 10 }, { curve: 'location:2', frame: 6, to_frame: 10 }),
    ).toThrow(/Two keys/);
    expect(() => edit({ curve: 'location:2', frame: 3, remove: true })).toThrow(/No key/);
    expect(() => edit({ curve: 'name:0', frame: 3, value: 1 })).toThrow(/nothing to animate/);
  });

  it('edits the keys of a clip', () => {
    run('action.create_from', { object: 'Ball', from: 1, to: 20, name: 'hop' });
    run('anim.keyframes_edit', { action: 'hop', keys: [{ curve: 'location:2', frame: 10, value: 5 }] });
    expect(doc.listActions()[0].channels[0].keyframes[1].value).toBe(5);
    expect(
      run('anim.keyframes_edit', { action: 'hop', keys: [{ curve: 'location:2', frame: 40, value: 5 }] })
        .warnings[0],
    ).toMatch(/outside/);
  });
});

describe('interpolation of some keys', () => {
  it('sets a range and leaves the others', () => {
    run('anim.interpolation_type', { objects: ['Ball'], type: 'BOUNCE', from: 8, to: 12 });
    expect(curve('Ball', 'location', 2)!.keyframes.map((k) => k.interpolation)).toEqual([
      'BEZIER',
      'BOUNCE',
      'BEZIER',
    ]);
    state.selectedIds = [object('Ball').id];
    run('anim.interpolation_type', { type: 'LINEAR' });
    expect(curve('Ball', 'location', 2)!.keyframes.every((k) => k.interpolation === 'LINEAR')).toBe(true);
  });
});

describe('copying keys and poses', () => {
  beforeEach(() => {
    key('Ben', 'pose.bones["upper_arm.L"].rotation_euler', 2, [
      [1, 0],
      [6, 0.7],
      [13, 0],
    ]);
    key('Ben', 'pose.bones["head"].rotation_euler', 0, [
      [1, 0],
      [8, 0.2],
      [13, 0],
    ]);
  });

  it('gives the same motion later, mirrored and repeated', () => {
    const r = run('anim.keys_copy', { object: 'Ben', from: 1, to: 13, frame: 31, times: 3, mirror: true });
    expect(r).toMatchObject({ from: 31, to: 67 });
    for (const f of range(1, 12.5, 0.5))
      for (const n of [0, 1, 2]) {
        expect(rot('Ben', 'upper_arm.R', f + 30 + 12 * n)[2]).toBeCloseTo(
          -rot('Ben', 'upper_arm.L', f)[2],
          5,
        );
        expect(rot('Ben', 'head', f + 30 + 12 * n)[0]).toBeCloseTo(rot('Ben', 'head', f)[0], 5);
      }
  });

  it('copies to another body, backwards, and a part of a curve', () => {
    run('desk.actor_add', { kind: 'child', name: 'Kim' });
    run('anim.keys_copy', { object: 'Ben', from: 3, to: 9, frame: 3, to_objects: ['Kim'], reverse: true });
    for (const f of range(3, 9, 0.5))
      expect(rot('Kim', 'head', f)[0]).toBeCloseTo(rot('Ben', 'head', 12 - f)[0], 5);
  });

  it('goes on from where the object is', () => {
    key('Ball', 'location', 0, [
      [1, 0],
      [10, 2],
    ]);
    run('anim.keys_copy', {
      object: 'Ball',
      from: 1,
      to: 10,
      frame: 10,
      times: 3,
      offset: true,
      channels: ['location:0'],
    });
    expect([10, 19, 28, 37].map((f) => shown('Ball', f).location[0])).toEqual([2, 4, 6, 8]);
    expect(() => run('anim.keys_copy', { object: 'Ball', from: 1, to: 10 })).toThrow(/where the copy goes/);
  });

  it('lets a bone without keys leave the pose before, not stand in the copy from the start', () => {
    const arm = () => [1, 6, 9].map((f) => rot('Ben', 'upper_arm.R', f));
    const before = arm();
    expect(curve('Ben', 'pose.bones["upper_arm.R"].rotation_euler', 2)).toBeFalsy();
    run('pose.copy', { object: 'Ben', frame: 6, to_frame: 40, mirror: true });
    arm().forEach((v, i) => near(v, before[i]));
    near(rot('Ben', 'upper_arm.R', 40), [0, 0, -0.7]);
  });

  it('keys a pose on the other side, twice mirrored the same', () => {
    run('pose.copy', { object: 'Ben', frame: 6, to_frame: 40, mirror: true });
    near(rot('Ben', 'upper_arm.R', 40), [0, 0, -0.7]);
    run('pose.copy', { object: 'Ben', frame: 40, to_frame: 50, mirror: true });
    near(rot('Ben', 'upper_arm.L', 50), rot('Ben', 'upper_arm.L', 6));
    run('pose.copy', { object: 'Ben', frame: 6, to_frame: 60, blend: 0.5, bones: ['upper_arm.L'] });
    expect(curve('Ben', 'pose.bones["head"].rotation_euler', 0)!.keyframes.some((k) => k.frame === 60)).toBe(
      false,
    );
    expect(() => run('pose.copy', { object: 'Ben', frame: 6, to_frame: 60, bones: ['tail'] })).toThrow(
      /upper_arm/,
    );
  });
});

describe('anim.tween', () => {
  it('keys between, before and beyond the poses around it, turning the short way', () => {
    key('Ball', 'rotation_euler', 0, [
      [1, 0],
      [21, 1],
    ]);
    key('Ball', 'rotation_euler', 1, [
      [1, 0],
      [21, 0],
    ]);
    key('Ball', 'rotation_euler', 2, [
      [1, 0],
      [21, 1],
    ]);
    const r = run('anim.tween', { objects: ['Ball'], frame: 5, bias: 0.25, channels: ['rotation_euler'] });
    expect(r.objects[0]).toMatchObject({ keys: 3, between: [1, 21] });
    expect(shown('Ball', 5).rotation_euler[0]).toBeGreaterThan(0.2);
    run('anim.tween', { objects: ['Ball'], frame: 5, bias: 1.2, channels: ['location'] });
    expect(shown('Ball', 5).location[2]).toBeCloseTo(3.6);
    run('anim.tween', { objects: ['Ball'], frame: 15, bias: -0.1, channels: ['location'] });
    expect(shown('Ball', 15).location[2]).toBeCloseTo(3.3);
    expect(() => run('anim.tween', { objects: ['Ball'], frame: 50 })).toThrow(/both sides/);
  });

  it('keeps whole turns of a wheel', () => {
    for (const i of [0, 1, 2])
      key('Ball', 'rotation_euler', i, [
        [1, 0],
        [21, i === 1 ? 20 : 0],
      ]);
    run('anim.tween', { objects: ['Ball'], frame: 11, channels: ['rotation_euler'] });
    expect(shown('Ball', 11).rotation_euler[1]).toBeCloseTo(10);
  });
});

describe('anim.keys_retime', () => {
  it('stretches a part and moves the rest along, the motion the same', () => {
    key('Ball', 'location', 2, [
      [1, 0],
      [10, 3],
      [20, 0],
      [30, 2],
      [40, 0],
    ]);
    const before = range(1, 40, 0.5).map((f) => shown('Ball', f).location[2]);
    run('anim.keys_retime', { objects: ['Ball'], from: 10, to: 20, scale: 2, ripple: true });
    expect(frames('Ball')).toEqual([1, 10, 30, 40, 50]);
    range(1, 40, 0.5).forEach((f, i) => {
      const at = f <= 10 ? f : f <= 20 ? 10 + (f - 10) * 2 : f + 10;
      expect(shown('Ball', at).location[2]).toBeCloseTo(before[i], 5);
    });
  });

  it('refuses to run over later keys, and moves a stretch cut out of a segment', () => {
    expect(() => run('anim.keys_retime', { objects: ['Ball'], from: 1, to: 10, scale: 3 })).toThrow(/ripple/);
    expect(frames('Ball')).toEqual([1, 10, 20]);
    const v = shown('Ball', 5).location[2];
    run('anim.keys_retime', { objects: ['Ball'], from: 5, to: 20, new_from: 25, new_to: 40 });
    expect(shown('Ball', 25).location[2]).toBeCloseTo(v, 6);
    expect(frames('Ball')).toEqual([1, 25, 30, 40]);
  });

  it('takes bones, object and strips together', () => {
    key('Ben', 'pose.bones["head"].rotation_euler', 0, [
      [1, 0],
      [13, 0.4],
      [25, 0],
    ]);
    run('action.create_from', { object: 'Ben', from: 1, to: 25, name: 'nod' });
    run('nla.strip_add', { object: 'Ben', action: 'nod', frame: 30, own_keys: 'REMOVE' });
    key('Ben', 'location', 1, [
      [1, 0],
      [30, 0],
      [54, -2],
    ]);
    const before = range(30, 54).map((f) => shown('Ben', f));
    run('anim.keys_retime', { objects: ['Ben'], from: 30, to: 54, scale: 1.5 });
    range(30, 54).forEach((f, i) => {
      const now = shown('Ben', 30 + (f - 30) * 1.5);
      expect(now.location[1]).toBeCloseTo(before[i].location[1], 5);
      expect(now.pose!.bones.head.rotation_euler[0]).toBeCloseTo(
        before[i].pose!.bones.head.rotation_euler[0],
        5,
      );
    });
  });
});

describe('loops, steps and shakes', () => {
  it('repeats without a jolt', () => {
    key('Ball', 'location', 2, [
      [1, 0],
      [10, 3],
      [21, 0.5],
    ]);
    const r = run('anim.loop', { objects: ['Ball'] });
    expect(r.objects[0]).toMatchObject({ length: 20, closed_gap: 0.5 });
    const at = (f: number) => shown('Ball', f).location[2];
    for (const f of range(1, 20)) expect(at(f + 20)).toBeCloseTo(at(f), 6);
    expect(Math.abs(at(21.01) - at(21) - (at(21) - at(20.99)))).toBeLessThan(1e-3);
  });

  it('holds poses on twos and takes that away again', () => {
    const plain = JSON.stringify(object('Ball'));
    run('anim.step', { objects: ['Ball'], step: 2 });
    expect(shown('Ball', 7).location[2]).toBe(shown('Ball', 6).location[2]);
    run('anim.step', { objects: ['Ball'], step: 1 });
    expect(JSON.stringify(object('Ball'))).toBe(plain);
  });

  it('shakes in its range only, the same every time, and goes away', () => {
    const before = JSON.stringify(doc.listFCurves(object('Ball').id));
    const calm = range(1, 60).map((f) => shown('Ball', f).location[2]);
    const p = { objects: ['Ball'], preset: 'earthquake', from: 20, to: 44, channels: ['location'] };
    run('anim.noise', p);
    const first = range(1, 60).map((f) => shown('Ball', f).location[2]);
    range(1, 60).forEach((f, i) => {
      if (f <= 20 || f >= 44) expect(first[i]).toBeCloseTo(calm[i], 9);
    });
    expect(Math.max(...first.map((v, i) => Math.abs(v - calm[i])))).toBeGreaterThan(0.01);
    run('anim.noise', p);
    range(1, 60).forEach((f, i) => expect(shown('Ball', f).location[2]).toBe(first[i]));
    run('anim.noise', { ...p, seed: 4 });
    expect(shown('Ball', 32).location[2]).not.toBe(first[31]);
    run('anim.noise', { ...p, strength: 0 });
    expect(JSON.stringify(doc.listFCurves(object('Ball').id).filter((c) => c.index === 2))).toBe(before);
  });

  it('dies away after a blow', () => {
    key('Ball', 'location', 2, [[1, 0]]);
    run('anim.noise', { objects: ['Ball'], preset: 'impact', from: 10, to: 34 });
    const size = (a: number, b: number) =>
      Math.max(...range(a, b).map((f) => Math.abs(shown('Ball', f).location[2])));
    expect(size(10, 15)).toBeGreaterThan(2 * size(26, 34));
    expect(shown('Ball', 9).location[2]).toBeCloseTo(0, 9);
  });

  it('adds to strips instead of hiding them, and is replaced', () => {
    key('Ben', 'pose.bones["head"].rotation_euler', 0, [
      [1, 0],
      [13, 0.4],
      [25, 0],
    ]);
    run('action.create_from', { object: 'Ben', from: 1, to: 25, name: 'nod' });
    run('nla.strip_add', { object: 'Ben', action: 'nod', frame: 1, repeat: 3, own_keys: 'REMOVE' });
    const p = { objects: ['Ben'], preset: 'alive', from: 1, to: 73 };
    const r = run('anim.noise', p);
    expect(r.objects[0].strip).toBeDefined();
    expect(run('nla.describe', { object: 'Ben' }).hidden).toEqual([]);
    expect(Math.abs(rot('Ben', 'head', 13)[0] - 0.4)).toBeLessThan(0.1);
    run('anim.noise', p);
    expect(object('Ben').nla_tracks).toHaveLength(2);
    expect(doc.listActions()).toHaveLength(2);
    run('anim.noise', { ...p, strength: 0 });
    expect(object('Ben').nla_tracks).toHaveLength(1);
    expect(doc.listActions()).toHaveLength(1);
  });
});
