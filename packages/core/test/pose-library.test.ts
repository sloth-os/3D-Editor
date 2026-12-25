import * as Y from 'yjs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  bonesOfPart,
  createEditorState,
  createOperatorRegistry,
  type EditorState,
  type ObjectData,
  type OperatorContext,
  type Vec3,
} from '../src';

const registry = createOperatorRegistry();
let doc: SceneDoc;
let state: EditorState;

function attempt(id: string, params: unknown) {
  const ctx: OperatorContext = { doc, state, origin: doc.origin, source: 'test', report: () => {} };
  return registry.run<any>(ctx, id, params);
}
function run(id: string, params: unknown): any {
  const r = attempt(id, params);
  if (!r.ok) throw new Error(`${id}: ${r.error}`);
  return r.result;
}
/** What poses can change; the meshes of the characters are large. */
const snap = () => JSON.stringify([doc.listObjects(), doc.listActions(), doc.listFCurves()]);
const refused = (id: string, params: unknown): string => {
  const before = snap();
  const r = attempt(id, params);
  expect(r.ok).toBe(false);
  expect(snap()).toBe(before);
  return r.ok ? '' : (r.error ?? '');
};
const turn = (name: string, bone: string, frame: number): Vec3 =>
  new FrameState(doc, frame).get<ObjectData>('object', doc.resolveObject(name)!.id)!.pose.bones[bone]
    .rotation_euler;
const high = (name: string, bone: string, frame: number): number =>
  new FrameState(doc, frame).boneMatrix(doc.resolveObject(name)!.id, bone)!.matrix[14];
const close = (a: Vec3, b: Vec3, digits = 6) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));

/** Building a character takes a second: the two are made once. */
let cast: Uint8Array;
beforeAll(() => {
  doc = SceneDoc.create({ empty: true });
  state = createEditorState();
  run('character.create', { preset: 'amara', name: 'Ann', location: [0, 0, 0] });
  run('character.create', { preset: 'otto', name: 'Otto', location: [2, 0, 0] });
  cast = doc.encodeState();
});
beforeEach(() => {
  doc = SceneDoc.fromUpdate(cast);
  state = createEditorState();
});

describe('the pose library', () => {
  it('lists what a figure knows and what is saved', () => {
    const r = run('pose.library', { object: 'Ann' });
    expect(r.saved).toEqual([]);
    expect(r.body).toEqual(expect.arrayContaining(['stand', 'sit', 'wave']));
    expect(r.hands).toEqual(expect.arrayContaining(['fist', 'point']));
    run('desk.actor_pose', { actor: 'Ann', pose: 'wave', frame: 10 });
    const s = run('pose.library_save', { object: 'Ann', name: 'Hello', frame: 20, part: 'upper', tags: ['greeting'] }); // prettier-ignore
    expect(run('pose.library', { search: 'greet' }).saved).toEqual([
      { pose: 'Hello', id: s.id, bones: s.bones, tags: ['greeting'] },
    ]);
    expect(run('pose.library', { search: 'kneel', object: 'Ann' }).body).toEqual(['kneel']);
    // the browser's panel finds it by this tag
    expect(doc.getAction(s.id)!.tags).toContain('pose');
  });

  it('puts a saved pose on somebody of another size, coming in and staying', () => {
    run('desk.actor_pose', { actor: 'Ann', pose: 'sit', frame: 10 });
    run('pose.library_save', { object: 'Ann', name: 'Mine', frame: 20 });
    const r = run('pose.library_apply', { object: 'Otto', pose: 'mine', frame: 40, hold_frames: 10 });
    expect(r).toMatchObject({ pose: 'Mine', from: 'project', frame_start: 34, frame: 40, frame_end: 50 });
    for (const f of [40, 45, 50]) close(turn('Otto', 'thigh.L', f), turn('Ann', 'thigh.L', 20), 4);
    close(turn('Otto', 'thigh.L', 34), turn('Otto', 'thigh.L', 1));
    // the hips come down by the smaller size
    const drop = (n: string, a: number, b: number) => high(n, 'hips', a) - high(n, 'hips', b);
    const [ann, otto] = [drop('Ann', 1, 20), drop('Otto', 1, 40)];
    expect(otto / ann).toBeCloseTo(high('Otto', 'hips', 1) / high('Ann', 'hips', 1), 1);
  });

  it('takes a part, a share and the other side of it', () => {
    run('pose.library_apply', { object: 'Ann', pose: 'fist', part: 'left_hand', frame: 10 });
    expect(Math.abs(turn('Ann', 'index.2.L', 10)[0])).toBeGreaterThan(1);
    expect(turn('Ann', 'index.2.R', 10)[0]).toBeCloseTo(0, 6);
    run('pose.library_apply', { object: 'Ann', pose: 'fist', part: 'right_hand', frame: 10, amount: 0.5 });
    expect(turn('Ann', 'index.2.R', 10)[0]).toBeCloseTo(turn('Ann', 'index.2.L', 10)[0] / 2, 4);
    // 'wave' is done with the right arm
    const thigh = turn('Ann', 'thigh.L', 30);
    run('pose.library_apply', { object: 'Ann', pose: 'wave', part: 'left_arm', mirror: true, frame: 30 });
    expect(high('Ann', 'hand.L', 30)).toBeGreaterThan(high('Ann', 'hand.R', 30) + 0.4);
    close(turn('Ann', 'thigh.L', 30), thigh);
  });

  it('takes a frame of a clip', () => {
    run('action.apply', { actor: 'Ann', clip: 'bow', frame: 1 });
    run('action.create_from', { object: 'Ann', from: 1, to: 60, name: 'Deep bow' });
    run('pose.library_apply', { object: 'Otto', pose: 'Deep bow', clip_frame: 25, part: 'upper', frame: 5 });
    close(turn('Otto', 'spine', 5), turn('Ann', 'spine', 25), 3);
  });

  it('knows the parts of skeletons by their names', () => {
    const arm = doc.getArmature(doc.resolveObject('Ann')!.data!)!;
    const upper = bonesOfPart(arm, 'upper')!;
    expect(upper.has('forearm.R') && upper.has('head')).toBe(true);
    expect(upper.has('hips') || upper.has('shin.L')).toBe(false);
    expect([...bonesOfPart(arm, 'lower')!].filter((b) => upper.has(b))).toEqual([]);
    expect(bonesOfPart({ bones: [] }, 'arms')).toBeNull();
  });

  it('is one step to undo, and refuses in words', () => {
    const undo = new Y.UndoManager([...doc.ydoc.share.values()], { trackedOrigins: new Set([doc.origin]) });
    const before = snap();
    run('pose.library_apply', { object: 'Ann', pose: 'sit', frame: 10 });
    expect(undo.undoStack).toHaveLength(1);
    undo.undo();
    expect(snap()).toBe(before);
    run('pose.library_save', { object: 'Ann', name: 'A' });
    expect(refused('pose.library_save', { object: 'Ann', name: 'a' })).toMatch(/replace/);
    const id = doc.listActions()[0].id;
    expect(run('pose.library_save', { object: 'Ann', name: 'A', replace: true, part: 'hands' }).id).toBe(id);
    expect(doc.listActions()).toHaveLength(1);
    expect(refused('pose.library_apply', { object: 'Ann', pose: 'fly' })).toMatch(/knows/);
    expect(refused('pose.library_apply', { object: 'Ann', pose: 'sit', bones: ['tail'] })).toMatch(/no bone/);
    run('mesh.primitive_cube_add', {});
    expect(refused('pose.library_apply', { object: 'Cube', pose: 'sit' })).toMatch(/no armature/);
  });
});
