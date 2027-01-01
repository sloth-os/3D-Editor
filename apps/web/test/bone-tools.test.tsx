import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { SceneDoc, type BoneData, type Vec3 } from '@3d-editor/core';
import { session as sessionSignal } from '../src/app/store';
import { run } from '../src/editor/editor';
import type { ProjectSession } from '../src/project/session';
import { BoneBar } from '../src/stage/bones/BoneBar';
import {
  addBone,
  choose,
  chooseMany,
  parentToActive,
  removeBones,
  rename,
  setRoll,
  subdivide,
} from '../src/stage/bones/bone-actions';
import { BoneTransform, type Make } from '../src/stage/bones/bone-modal';
import { boneAt, flatten, jointAt } from '../src/stage/bones/bone-paint';
import {
  boneEditStateOf,
  bonesIn,
  endKey,
  endsIn,
  rigOfActive,
  wholeJoints,
} from '../src/stage/bones/bone-state';
import type { ModalKind } from '../src/viewport/modal-transform';
import { filmSession } from './film-session';
import { frontView } from './hand-engine';

/* Armature Edit Mode without a picture (docs/film-interface.md): what is shown is what is stored. */

let s: ProjectSession;
const engine = frontView();
const bones = () => rigOfActive(s)!.arm.bones;
const bone = (name: string) => bones().find((b) => b.name === name)!;
const near = (a: readonly number[], b: readonly number[]) =>
  a.forEach((v, k) => expect(v, `${a.join()} is not ${b.join()}`).toBeCloseTo(b[k], 5));

/** A gesture from the chosen ends by so many pixels, or with keys; the bones it showed last. */
function gesture(
  kind: ModalKind,
  by: [number, number],
  o: { make?: Make; roll?: boolean; keys?: string } = {},
) {
  const { ends, live } = boneEditStateOf(s);
  const from = { x: 200, y: 200 };
  const t = new BoneTransform(engine, s, rigOfActive(s)!, endsIn(ends.peek()), kind, from, o.make, o.roll);
  t.update({ x: from.x + by[0], y: from.y + by[1] }, { ctrl: false, shift: false });
  for (const k of o.keys ?? '') {
    if (/[XYZ]/.test(k)) t.setAxis(k as 'X', false);
    else t.typeKey(k);
  }
  const shown = live.peek() as BoneData[];
  const r = t.finish(true)!;
  expect(run(r.operator, r.params)).toBe(true);
  expect(live.peek()).toBeNull();
  const stored = bones();
  expect(stored.map((b) => b.name)).toEqual(shown.map((b) => b.name));
  shown.forEach((b, i) => {
    near(stored[i].head, b.head);
    near(stored[i].tail, b.tail);
    expect(Math.cos(stored[i].roll - b.roll), `roll of ${b.name}`).toBeCloseTo(1, 5);
    expect(stored[i].parent).toBe(b.parent);
    expect(stored[i].use_connect).toBe(b.use_connect);
  });
  return shown;
}
const take = (...keys: string[]) => (boneEditStateOf(s).ends.value = wholeJoints(bones(), keys));

beforeEach(() => {
  s = filmSession(SceneDoc.create({ empty: true }));
  sessionSignal.value = s;
  run('object.armature_add', { name: 'Rig' });
  expect(run('object.mode_set', { mode: 'EDIT' })).toBe(true);
  expect(s.state.mode).toBe('EDIT_ARMATURE');
});
afterEach(() => {
  cleanup();
  sessionSignal.value = null;
});

describe('drawing a skeleton', () => {
  it('a chain grows out of the tip, joint by joint, one undo step each', () => {
    take(endKey('Bone', 'TAIL'));
    gesture('translate', [50, -50], { make: 'GROWN' });
    near(bone('Bone.001').tail, [0.5, 0, 1.5]);
    expect(bone('Bone.001')).toMatchObject({ parent: 'Bone', use_connect: true });
    // the new tip is what one goes on with
    expect(boneEditStateOf(s).active.peek()).toBe('Bone.001');
    gesture('translate', [50, 0], { make: 'GROWN' });
    near(bone('Bone.002').tail, [1, 0, 1.5]);
    s.undo.undo();
    expect(bones().map((b) => b.name)).toEqual(['Bone', 'Bone.001']);
  });

  it('out of the middle grows a pair with Mirror X, and one side draws the other', () => {
    boneEditStateOf(s).mirror.value = true;
    take(endKey('Bone', 'TAIL'));
    gesture('translate', [60, 0], { make: 'GROWN' });
    expect(bones().map((b) => b.name)).toEqual(['Bone', 'Bone.L', 'Bone.R']);
    near(bone('Bone.R').tail, [-0.6, 0, 1]);
    take(endKey('Bone.L', 'TAIL'));
    gesture('translate', [0, 40]);
    near(bone('Bone.L').tail, [0.6, 0, 0.6]);
    near(bone('Bone.R').tail, [-0.6, 0, 0.6]);
    gesture('translate', [40, 0], { make: 'GROWN' });
    expect(bones()).toHaveLength(5);
    // straight up out of the middle there is only one
    take(endKey('Bone', 'TAIL'));
    gesture('translate', [2, -50], { make: 'GROWN' });
    expect(bones()).toHaveLength(6);
    expect(bones().at(-1)!.tail[0]).toBe(0);
  });

  it('copies hang where their pattern hangs', () => {
    take(endKey('Bone', 'TAIL'));
    gesture('translate', [0, -50], { make: 'GROWN' });
    choose(s, ['Bone', 'Bone.001']);
    gesture('translate', [100, 0], { make: 'COPIES' });
    expect(bones()).toHaveLength(4);
    const [, , a, b] = bones();
    near(a.head, [1, 0, 0]);
    expect(a.parent).toBeNull();
    expect(b).toMatchObject({ parent: a.name, use_connect: true });
  });
});

describe('changing a skeleton', () => {
  beforeEach(() => {
    take(endKey('Bone', 'TAIL'));
    gesture('translate', [0, -100], { make: 'GROWN' });
  });

  it('a joint takes both bones along; numbers, axes and turning', () => {
    take(endKey('Bone', 'TAIL'));
    gesture('translate', [30, 10]);
    near(bone('Bone.001').head, [0.3, 0, 0.9]);
    gesture('translate', [0, 0], { keys: 'Z.5' });
    near(bone('Bone').tail, [0.3, 0, 1.4]);
    choose(s, ['Bone.001']);
    const l = (b: BoneData) => Math.hypot(...b.tail.map((v, k) => v - b.head[k]));
    const before = l(bone('Bone.001'));
    gesture('rotate', [0, 0], { keys: 'Y90' });
    expect(l(bone('Bone.001'))).toBeCloseTo(before, 5);
    gesture('resize', [0, 0], { keys: '2' });
    expect(l(bone('Bone.001'))).toBeCloseTo(before * 2, 5);
  });

  it('rolls with the hand, by a number and to a side', () => {
    choose(s, ['Bone']);
    gesture('rotate', [0, 0], { roll: true, keys: '45' });
    expect(bone('Bone').roll).toBeCloseTo(Math.PI / 4, 5);
    setRoll(s, { roll: 0 });
    expect(bone('Bone').roll).toBeCloseTo(0, 6);
    setRoll(s, { towards: [1, 0, 0] as Vec3 });
    expect(Math.abs(bone('Bone').roll)).toBeCloseTo(Math.PI / 2, 5);
  });

  it('divides, names both sides, hangs one on another, deletes', () => {
    choose(s, ['Bone']);
    subdivide(s);
    expect(bones()).toHaveLength(3);
    expect(bonesIn(bones(), boneEditStateOf(s).ends.peek())).toHaveLength(2);
    rename(s, 'Bone.001', 'neck');
    expect(bone('neck')).toBeDefined();
    addBone(s);
    const made = boneEditStateOf(s).active.peek()!;
    choose(s, [made, 'neck'], 'neck');
    parentToActive(s, false);
    expect(bone(made).parent).toBe('neck');
    choose(s, [made]);
    removeBones(s, 'DELETE');
    expect(bones()).toHaveLength(3);
    chooseMany(s, 'ALL');
    removeBones(s, 'DELETE');
    expect(bones(), 'one bone stays').toHaveLength(3);
  });

  it('chooses parents, children, chains and the other side', () => {
    const now = () => bonesIn(bones(), boneEditStateOf(s).ends.peek());
    choose(s, ['Bone']);
    chooseMany(s, 'CHILD');
    expect(now()).toEqual(['Bone.001']);
    chooseMany(s, 'PARENT');
    expect(now()).toEqual(['Bone']);
    chooseMany(s, 'CHAIN');
    expect(now()).toEqual(['Bone', 'Bone.001']);
    chooseMany(s, 'NONE');
    expect(now()).toEqual([]);
  });

  it('finds joints and bones under the pointer', () => {
    const flat = flatten(bones(), rigWorld(), (p) => engine.project(p));
    expect(jointAt(flat, 203, 201, 9)!.ends).toHaveLength(2);
    expect(jointAt(flat, 203, 250, 9)).toBeNull();
    expect(boneAt(flat, 202, 250, 3)).toBe('Bone');
    expect(boneAt(flat, 240, 250, 3)).toBeNull();
  });
});

const rigWorld = () => s.doc.worldMatrix(rigOfActive(s)!.object.id) as never;

describe('the bar', () => {
  it('names a bone, gives it a parent and turns it', async () => {
    run('armature.bone_add', { object: 'Rig', name: 'Arm.L', head: [0.2, 0, 1], tail: [0.6, 0, 1] });
    run('armature.bone_add', { object: 'Rig', name: 'Arm.R', head: [-0.2, 0, 1], tail: [-0.6, 0, 1] });
    const r = render(<BoneBar s={s} />);
    expect(r.getByTestId('bone-hint')).toBeDefined();
    await act(() => choose(s, ['Arm.L']));
    const name = r.getByTestId('bone-bar-name') as HTMLInputElement;
    await act(() => {
      fireEvent.input(name, { target: { value: 'Wing.L' } });
      fireEvent.keyDown(name, { key: 'Enter' });
      fireEvent.blur(name);
    });
    expect(bones().map((b) => b.name)).toEqual(['Bone', 'Wing.L', 'Wing.R']);
    await act(() => void fireEvent.change(r.getByTestId('bone-bar-parent'), { target: { value: 'Bone' } }));
    expect(bone('Wing.L').parent).toBe('Bone');
    const roll = r.getByTestId('bone-bar-roll') as HTMLInputElement;
    await act(() => void fireEvent.input(roll, { target: { value: '30' } }));
    expect(
      boneEditStateOf(s)
        .live.peek()!
        .find((b) => b.name === 'Wing.R')!.roll,
    ).toBeCloseTo(-Math.PI / 6, 5);
    await act(() => void fireEvent.change(roll, { target: { value: '30' } }));
    expect(bone('Wing.L').roll).toBeCloseTo(Math.PI / 6, 5);
    expect(bone('Wing.R').roll).toBeCloseTo(-Math.PI / 6, 5);
  });
});
