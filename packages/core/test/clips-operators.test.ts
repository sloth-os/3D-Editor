import * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  actionFromFCurves,
  bakeAction,
  clipSeam,
  createEditorState,
  createOperatorRegistry,
  mirrorAction,
  reverseAction,
  scaleAction,
  actionChannelValue,
  type EditorState,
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
const refused = (id: string, params: unknown): string => {
  const before = JSON.stringify(doc.toSnapshot());
  let text = '';
  expect(() => {
    try {
      run(id, params);
    } catch (e) {
      text = (e as Error).message;
      throw e;
    }
  }).toThrow();
  expect(JSON.stringify(doc.toSnapshot())).toBe(before);
  return text;
};
const object = (name: string) => doc.resolveObject(name)!;
const shown = (name: string, frame: number): ObjectData =>
  new FrameState(doc, frame).get<ObjectData>('object', object(name).id)!;
const bone = (name: string, b: string, frame: number): Vec3 =>
  shown(name, frame).pose!.bones[b].rotation_euler;
const range = (a: number, b: number, step = 1) =>
  Array.from({ length: Math.floor((b - a) / step + 1e-9) + 1 }, (_, i) => a + i * step);
const near = (a: readonly number[], b: readonly number[], digits = 6) =>
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));

/** A swing of both arms and the head, with a travel of the object. */
function swing(name: string, from = 1): void {
  const id = object(name).id;
  const key = (path: string, index: number, keys: [number, number][]) =>
    doc.setFCurve({
      target_type: 'object',
      target_id: id,
      path,
      index,
      keyframes: keys.map(([f, value]) => ({ frame: from - 1 + f, value, interpolation: 'BEZIER' })),
      extrapolation: 'CONSTANT',
      mute: false,
    });
  key('pose.bones["upper_arm.L"].rotation_euler', 0, [
    [1, 0],
    [9, 0.8],
    [25, 0],
  ]);
  key('pose.bones["upper_arm.L"].rotation_euler', 2, [
    [1, 0.1],
    [13, 0.5],
    [25, 0.1],
  ]);
  key('pose.bones["head"].rotation_euler', 1, [
    [1, -0.2],
    [12, 0.3],
    [25, -0.2],
  ]);
  key('location', 1, [
    [1, 0],
    [25, -2],
  ]);
}

beforeEach(() => {
  doc = SceneDoc.create({ empty: true });
  state = createEditorState();
  doc.updateScene({ frame_start: 1, frame_end: 100 });
  run('desk.actor_add', { kind: 'woman', name: 'Anna' });
  run('mesh.primitive_cube_add', { name: 'Box' });
});

describe('clips from what an object does', () => {
  it('cuts a range out of the keys, exact at every frame, the pose without the travel', () => {
    swing('Anna', 10);
    const a = actionFromFCurves(doc, 'Anna', 14, 30);
    expect(a.channels.map((c) => c.path)).not.toContain('location');
    expect(a).toMatchObject({ frame_start: 1, frame_end: 17, rig: 'humanoid' });
    const arm = a.channels.find((c) => c.path.includes('upper_arm.L') && c.index === 0)!;
    for (const f of range(14, 30, 0.5))
      expect(actionChannelValue(a, arm, f - 13)).toBeCloseTo(bone('Anna', 'upper_arm.L', f)[0], 6);
  });

  it('samples strips and drivers too, and keeps a pose nobody keyed when it is named', () => {
    swing('Anna');
    run('action.create_from', { object: 'Anna', from: 1, to: 25, name: 'swing' });
    run('nla.strip_add', { object: 'Anna', action: 'swing', frame: 40, own_keys: 'REMOVE' });
    const b = bakeAction(doc, 'Anna', 40, 64);
    // the angles the clip lacks are kept too: rotations fade as a whole
    expect(b.channels).toHaveLength(6);
    const head = b.channels.find((c) => c.path.includes('head'))!;
    for (const f of range(40, 64))
      expect(actionChannelValue(b, head, f - 39)).toBeCloseTo(bone('Anna', 'head', f)[1], 5);
    expect(() => bakeAction(doc, 'Box', 1, 10)).toThrow(/channels/);
    const box = bakeAction(doc, 'Box', 1, 1, { channels: ['location'] });
    expect(box.channels).toHaveLength(3);
  });

  it('mirrors, reverses and stretches a clip', () => {
    swing('Anna');
    const a = actionFromFCurves(doc, 'Anna', 1, 25);
    const value = (x: typeof a, b: string, i: number, f: number) =>
      actionChannelValue(
        x,
        x.channels.find((c) => c.path.includes(`"${b}"`) && c.index === i)!,
        f,
      )!;
    const m = mirrorAction(a);
    expect(value(m, 'upper_arm.R', 0, 9)).toBeCloseTo(0.8, 9);
    expect(value(m, 'upper_arm.R', 2, 13)).toBeCloseTo(-0.5, 9);
    expect(value(m, 'head', 1, 12)).toBeCloseTo(-0.3, 9);
    expect(mirrorAction(m)).toEqual(a);
    const r = reverseAction(a);
    const s = scaleAction(a, 2);
    expect(s.frame_end).toBe(49);
    for (const f of range(1, 25, 0.5)) {
      expect(value(r, 'head', 1, 26 - f)).toBeCloseTo(value(a, 'head', 1, f), 6);
      expect(value(s, 'head', 1, 1 + (f - 1) * 2)).toBeCloseTo(value(a, 'head', 1, f), 6);
    }
  });

  it('takes channels as data, lists them, and refuses what is no channel', () => {
    const r = run('action.add', {
      name: 'nod',
      loop: true,
      tags: ['gesture'],
      channels: [
        {
          bone: 'head',
          path: 'rotation_euler',
          keys: [
            { frame: 1, value: [0, 0, 0] },
            { frame: 7, value: [0.3, 0, 0] },
            { frame: 13, value: [0, 0, 0] },
          ],
        },
        { path: 'custom_props["mood"]', samples: [0, 1, 0] },
      ],
    });
    expect(r).toMatchObject({ action: 'nod', length: 12, channels: 4 });
    expect(run('action.list', { tag: 'gesture' }).actions).toHaveLength(1);
    expect(run('action.list', { search: 'walk' }).actions).toHaveLength(0);
    const d = run('action.describe', { action: 'nod', keys: true });
    expect(d.moves[0]).toMatchObject({ on: 'custom_props["mood"]', sampled: true, high: 1 });
    expect(
      refused('action.add', { name: 'x', channels: [{ path: 'name', keys: [{ frame: 1, value: 1 }] }] }),
    ).toMatch(/cannot be animated/);
    expect(refused('action.add', { name: 'x', channels: [{ path: 'location' }] })).toMatch(/keys/);
    expect(refused('action.describe', { action: 'jump' })).toMatch(/nod/);
  });

  it('changes, copies and removes clips, and keeps one that is played', () => {
    swing('Anna');
    run('action.create_from', { object: 'Anna', from: 1, to: 25, name: 'swing' });
    const m = run('action.duplicate', {
      action: 'swing',
      mirror: true,
      channels: ['upper_arm.L'],
      scale: 0.5,
    });
    expect(m).toMatchObject({ action: 'swing mirrored', length: 12, channels: 2 });
    run('action.update', { action: 'swing', name: 'sway', remove_channels: ['head'], loop: true });
    expect(run('action.describe', { action: 'sway' })).toMatchObject({ channels: 2, loop: true });
    run('nla.strip_add', { object: 'Anna', action: 'sway', frame: 50 });
    expect(refused('action.remove', { actions: ['sway'] })).toMatch(/Anna/);
    expect(run('action.remove', { actions: ['sway'], remove_strips: true }).removed_strips).toBe(1);
    expect(object('Anna').nla_tracks).toBeUndefined();
  });
});

describe('strips on tracks', () => {
  beforeEach(() => {
    swing('Anna');
    run('action.create_from', { object: 'Anna', from: 1, to: 25, name: 'swing' });
  });

  it('says when keys hide a strip, and shows it once they are pushed down', () => {
    const before = range(1, 100).map((f) => bone('Anna', 'head', f));
    const r = run('nla.strip_add', { object: 'Anna', action: 'swing', frame: 60 });
    expect(r.warnings.join()).toMatch(/hide.*push_down/);
    expect(run('nla.describe', { object: 'Anna' }).hidden).toHaveLength(1);
    range(1, 100).forEach((f, i) => near(bone('Anna', 'head', f), before[i]));
    run('nla.push_down', { object: 'Anna', channels: ['pose'], index: 0 });
    expect(run('nla.describe', { object: 'Anna', frame: 70 })).toMatchObject({ hidden: [] });
    for (const f of range(1, 25)) near(bone('Anna', 'head', f), before[f - 1]);
    for (const f of range(60, 84)) near(bone('Anna', 'head', f), before[f - 60]);
    expect(doc.listFCurves(object('Anna').id).map((c) => c.path)).toEqual(['location']);
  });

  it('pushes keys down without changing the picture, also when they repeat or shake', () => {
    run('anim.loop', { objects: ['Anna'], channels: ['head'] });
    run('anim.noise', { objects: ['Anna'], preset: 'alive', channels: ['upper_arm.L'] });
    const before = range(-10, 130, 7.5).map((f) => shown('Anna', f).pose!.bones);
    run('nla.push_down', { object: 'Anna' });
    expect(doc.listFCurves(object('Anna').id)).toHaveLength(0);
    range(-10, 130, 7.5).forEach((f, i) => {
      for (const b of ['head', 'upper_arm.L'])
        near(shown('Anna', f).pose!.bones[b].rotation_euler, before[i][b].rotation_euler);
    });
  });

  it('puts strips side by side on one track and on a new one when there is no room', () => {
    const add = (p: object) =>
      run('nla.strip_add', { object: 'Anna', action: 'swing', own_keys: 'REMOVE', ...p });
    const a = add({ frame: 1 });
    const b = add({ frame: 30 });
    const c = add({ frame: 10, repeat: 2 });
    expect(b.track).toBe(a.track);
    expect(c.track).not.toBe(a.track);
    expect([a.extrapolation, c.extrapolation]).toEqual(['HOLD', 'NOTHING']);
    expect(b.strip).not.toBe(a.strip);
    expect(add({ frame: 60, until: 96 }).repeat).toBeCloseTo(1.5);
    expect(
      refused('nla.strip_add', { object: 'Anna', action: 'swing', frame: 5, track: a.track, repeat: 0.2 }),
    ).toMatch(/taken/);
    expect(refused('nla.strip_add', { object: 'Box', action: 'swing' })).toMatch(/none/);
  });

  it('fades into the strip before when the poses differ, not when they meet', () => {
    run('action.create_from', { object: 'Anna', from: 9, to: 25, name: 'late' });
    const add = (action: string, frame: number) =>
      run('nla.strip_add', { object: 'Anna', action, frame, own_keys: 'REMOVE' });
    add('swing', 1);
    expect(add('swing', 25).blend_in).toBeUndefined();
    expect(add('late', 49).blend_in).toBeGreaterThan(3);
    const steps = range(45, 60).map((f) => bone('Anna', 'upper_arm.L', f)[0]);
    for (let i = 1; i < steps.length; i++) expect(Math.abs(steps[i] - steps[i - 1])).toBeLessThan(0.25);
  });

  it('changes, moves, splits and removes strips', () => {
    run('nla.strip_add', { object: 'Anna', action: 'swing', frame: 1, repeat: 2, own_keys: 'REMOVE' });
    const before = range(1, 60).map((f) => bone('Anna', 'head', f));
    const cut = run('nla.strip_split', { object: 'Anna', strip: 'swing', frame: 10 });
    expect(cut.strips).toHaveLength(3);
    range(1, 60).forEach((f, i) => near(bone('Anna', 'head', f), before[i], 5));
    const last = cut.strips[2].strip_id;
    run('nla.strip_move', { object: 'Anna', strips: [last], frame: 70 });
    expect(refused('nla.strip_move', { object: 'Anna', strips: [last], frame: 10 })).toMatch(/taken/);
    expect(run('nla.strip_update', { object: 'Anna', strip: last, scale: 2, blend_in: 4 })).toMatchObject({
      frame_start: 70,
      frame_end: 118,
      blend_in: 4,
    });
    expect(refused('nla.strip_update', { object: 'Anna', strip: last, blend_in: 90 })).toMatch(/longer/);
    run('nla.strip_remove', {
      object: 'Anna',
      strips: cut.strips.map((s: { strip_id: string }) => s.strip_id),
    });
    expect(object('Anna').nla_tracks).toBeUndefined();
  });

  it('adds, orders, mutes and removes tracks', () => {
    run('nla.strip_add', { object: 'Anna', action: 'swing', frame: 1, own_keys: 'REMOVE' });
    run('nla.track_add', { object: 'Anna', name: 'Top' });
    expect(
      run('nla.track_update', { object: 'Anna', track: 'Top', index: 0, name: 'Bottom' }).tracks[0],
    ).toBe('Bottom');
    run('nla.track_update', { object: 'Anna', track: 'swing', mute: true });
    near(bone('Anna', 'head', 12), [0, 0, 0]);
    expect(refused('nla.track_remove', { object: 'Anna', track: 'Middle' })).toMatch(/Bottom/);
    expect(run('nla.track_remove', { object: 'Anna', track: -1 }).tracks).toEqual(['Bottom']);
  });

  it('bakes strips into few keys that follow them, and into a clip', () => {
    run('nla.strip_add', { object: 'Anna', action: 'swing', frame: 1, own_keys: 'REMOVE' });
    run('nla.strip_add', {
      object: 'Anna',
      action: 'swing',
      frame: 12,
      track: 'more',
      influence: 0.5,
      blend_in: 5,
      blend_out: 5,
    });
    const before = range(1, 36).map((f) => bone('Anna', 'upper_arm.L', f));
    const r = run('nla.bake', { object: 'Anna', tolerance: 0.003 });
    expect(r).toMatchObject({ tracks: 'muted', from: 1, to: 36 });
    expect(r.keys).toBeLessThan((r.channels * 36) / 3);
    range(1, 36).forEach((f, i) =>
      bone('Anna', 'upper_arm.L', f).forEach((v, k) =>
        expect(Math.abs(v - before[i][k])).toBeLessThan(0.004),
      ),
    );
    const c = run('nla.bake', { object: 'Anna', into: 'CLIP', name: 'baked', tracks: 'REMOVE' });
    expect(c.action).toBe('baked');
    expect(object('Anna').nla_tracks).toHaveLength(1);
    range(1, 36).forEach((f, i) =>
      bone('Anna', 'upper_arm.L', f).forEach((v, k) =>
        expect(Math.abs(v - before[i][k])).toBeLessThan(0.004),
      ),
    );
  });

  it('is one undo step each, and gives the same when saved and opened again', () => {
    const undo = new Y.UndoManager(doc.sharedTypes(), {
      trackedOrigins: new Set([doc.origin]),
      captureTimeout: 0,
    });
    const before = JSON.stringify(doc.toSnapshot());
    run('nla.strip_add', { object: 'Anna', action: 'swing', frame: 40, own_keys: 'PUSH_DOWN' });
    const after = shown('Anna', 50).pose;
    const copy = SceneDoc.fromSnapshot(doc.toSnapshot());
    expect(new FrameState(copy, 50).get<ObjectData>('object', object('Anna').id)!.pose).toEqual(after);
    undo.undo();
    expect(JSON.stringify(doc.toSnapshot())).toBe(before);
  });

  it('scales the hips of a clip to the size of who plays it', () => {
    run('desk.actor_add', { kind: 'child', name: 'Kim' });
    run('action.add', {
      name: 'squat',
      rig: 'humanoid',
      channels: [{ bone: 'hips', path: 'location', keys: [{ frame: 1, value: [0, -0.4, 0] }] }],
    });
    run('action.create_from', { object: 'Anna', from: 1, to: 25, name: 'sized' });
    run('nla.strip_add', { object: 'Kim', action: 'sized', frame: 1 });
    run('nla.strip_add', { object: 'Kim', action: 'squat', frame: 1, track: 'b' });
    const [sized, plain] = object('Kim').nla_tracks!.map((t) => t.strips[0].location_scale);
    expect(sized).toBeLessThan(0.9);
    expect(plain).toBeUndefined();
  });

  it('plays the brightness of a light, and lets shared data keep its keys', () => {
    run('object.light_add', { type: 'POINT', name: 'Lamp' });
    const lamp = object('Lamp').data!;
    run('anim.keyframes_edit', {
      object: 'Lamp',
      keys: [
        { curve: 'data.energy:0', frame: 1, value: 10 },
        { curve: 'data.energy:0', frame: 11, value: 110, interpolation: 'LINEAR' },
      ],
    });
    const energy = (f: number) => new FrameState(doc, f).get<{ energy: number }>('light', lamp)!.energy;
    const at = energy(6);
    run('nla.push_down', { object: 'Lamp' });
    expect(doc.listFCurves(lamp)).toHaveLength(0);
    expect(energy(6)).toBeCloseTo(at, 9);
    expect(energy(11)).toBeCloseTo(110, 9);
  });
});

describe('a clip as a loop', () => {
  it('is told open or closed, and closes with anim.loop', () => {
    run('action.add', {
      name: 'bob',
      loop: true,
      channels: [
        {
          bone: 'head',
          path: 'rotation_euler',
          index: 0,
          keys: [
            { frame: 1, value: 0 },
            { frame: 8, value: 0.4 },
            { frame: 17, value: 0.15 },
          ],
        },
      ],
    });
    const get = () => clipSeam(doc.listActions()[0]);
    expect(get().closes).toBe(false);
    expect(run('anim.loop', { action: 'bob' }).closed_gap).toBeCloseTo(0.15);
    expect(get()).toMatchObject({ closes: true });
  });
});
