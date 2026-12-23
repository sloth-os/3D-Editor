import { beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  animationInputsKey,
  createEditorState,
  createOperatorRegistry,
  removeBones,
  renameBone,
  type EditorState,
  type ObjectData,
  type OperatorContext,
} from '../src';
import { deleteSceneTime, insertSceneTime } from '../src/desk/brief/timeline';
import { exportGLTF } from '../src/io/gltf-export';

/* Whoever asks what moves in a scene must see clips as well as keys. */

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
const x = (name: string, frame: number) =>
  new FrameState(doc, frame).get<ObjectData>('object', object(name).id)!.location[0];
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

beforeEach(() => {
  doc = SceneDoc.create({ empty: true });
  state = createEditorState();
  doc.updateScene({ frame_start: 1, frame_end: 60, fps: 24 });
  run('mesh.primitive_cube_add', { name: 'Cart' });
  run('action.add', {
    name: 'roll',
    channels: [
      {
        path: 'location',
        index: 0,
        keys: [
          { frame: 1, value: 0, interpolation: 'LINEAR' },
          { frame: 21, value: 10 },
        ],
      },
    ],
  });
});

describe('time shifts of the desk', () => {
  beforeEach(() => run('nla.strip_add', { object: 'Cart', action: 'roll', frame: 10 }));

  it('move strips and hold them over inserted frames', () => {
    const before = range(1, 60).map((f) => x('Cart', f));
    insertSceneTime(doc, 18, 12);
    for (const f of range(1, 18)) expect(x('Cart', f)).toBeCloseTo(before[f - 1], 9);
    for (const f of range(19, 30)) expect(x('Cart', f)).toBeCloseTo(before[17], 9);
    for (const f of range(19, 60)) expect(x('Cart', f + 12)).toBeCloseTo(before[f - 1], 9);
    insertSceneTime(doc, 2, 5);
    expect(x('Cart', 5 + 12 + 25)).toBeCloseTo(before[24], 9);
  });

  it('cut the frames out that are deleted', () => {
    const before = range(1, 60).map((f) => x('Cart', f));
    deleteSceneTime(doc, 14, 20);
    for (const f of range(1, 13)) expect(x('Cart', f)).toBeCloseTo(before[f - 1], 9);
    for (const f of range(21, 60)) expect(x('Cart', f - 7)).toBeCloseTo(before[f - 1], 9);
    deleteSceneTime(doc, 1, 40);
    expect(object('Cart').nla_tracks![0].strips).toHaveLength(0);
  });
});

describe('physics', () => {
  it('re-reads a collider that a clip moves when the clip changes', () => {
    run('nla.strip_add', { object: 'Cart', action: 'roll', frame: 10 });
    const key = () => animationInputsKey(doc, [object('Cart').id]);
    const first = key();
    expect(key()).toBe(first);
    run('anim.keyframes_edit', { action: 'roll', keys: [{ curve: 'location:0', frame: 21, value: 12 }] });
    const second = key();
    expect(second).not.toBe(first);
    run('nla.strip_move', { object: 'Cart', strips: ['roll'], delta: 3 });
    expect(key()).not.toBe(second);
  });

  it('says of an object that a clip carries that it is moved as by keys', () => {
    const motion = () => run('rigidbody.describe', { objects: ['Cart'] });
    const still = JSON.stringify(motion());
    run('nla.strip_add', { object: 'Cart', action: 'roll', frame: 10 });
    expect(JSON.stringify(motion())).not.toBe(still);
  });
});

describe('glTF export', () => {
  const animations = () => {
    const { data } = exportGLTF(doc, {}, false);
    const text = new TextDecoder().decode(data);
    return (JSON.parse(text) as { animations?: unknown[] }).animations ?? [];
  };
  it('has what strips play, and nothing of clips no strip plays', () => {
    expect(animations()).toHaveLength(0);
    run('nla.strip_add', { object: 'Cart', action: 'roll', frame: 10 });
    expect(animations()).toHaveLength(1);
  });
});

describe('bones that change', () => {
  it('are renamed and removed in the clips a rig plays, not in those of another rig', () => {
    run('desk.actor_add', { kind: 'man', name: 'Ben' });
    run('desk.actor_add', { kind: 'man', name: 'Tom' });
    run('action.add', {
      name: 'nod',
      channels: ['head', 'neck'].map((bone) => ({
        bone,
        path: 'rotation_euler',
        index: 0,
        keys: [{ frame: 1, value: 0.3 }],
      })),
    });
    for (const n of ['Ben', 'Tom']) run('nla.strip_add', { object: n, action: 'nod', frame: 1 });
    const turn = (name: string, bone: string) =>
      new FrameState(doc, 5).get<ObjectData>('object', object(name).id)!.pose!.bones[bone].rotation_euler[0];
    renameBone(doc, object('Ben').data!, 'head', 'skull');
    expect([turn('Ben', 'skull'), turn('Tom', 'head')]).toEqual([0.3, 0.3]);
    // Tom's clip and Ben's copy of it, beside the cart's
    expect(doc.listActions()).toHaveLength(3);
    removeBones(doc, object('Ben').data!, ['neck']);
    expect(doc.getAction(object('Ben').nla_tracks![0].strips[0].action)!.channels).toHaveLength(1);
    expect(turn('Tom', 'neck')).toBe(0.3);
  });
});
