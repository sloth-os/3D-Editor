import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import {
  SceneDoc,
  channelsOf,
  createFCurve,
  fcurveKey,
  insertKeyframe,
  tracksOf,
  type AnimChannel,
  type ChannelGroup,
} from '@3d-editor/core';
import { session as sessionSignal } from '../src/app/store';
import { run } from '../src/editor/editor';
import type { ProjectSession } from '../src/project/session';
import { chosenShapeAt, nearestMiddle, nearestShape, shapesInRect } from '../src/stage/bone-shapes';
import { ClipEditor } from '../src/stage/clips/ClipEditor';
import { clipRows, dragEnd, dragFade, keysOverClip, moveStrips, stripText } from '../src/stage/clips/model';
import { clipStateOf } from '../src/stage/clips/state';
import { GraphEditor } from '../src/stage/graph/GraphEditor';
import {
  changeEdits,
  editedCurves,
  fitValues,
  fromScale,
  isAngle,
  normOf,
  toScale,
  valueTicks,
  type GraphCurve,
} from '../src/stage/graph/model';
import { MotionPanel } from '../src/stage/MotionPanel';
import { ActorMover, CameraMover, ObjectMover, RESTING } from '../src/stage/record/movers';
import { filmSession } from './film-session';

/*
 * The Graph Editor, the Clip editor, the Motion panel and what a recorded take does, in a page without a
 * picture: real pointer and key events, one operator and one undo step for each.
 */

const W = 1040;
let s: ProjectSession;
let id: string;
let key: string;

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: W,
    bottom: 300,
    width: W,
    height: 300,
    toJSON: () => ({}),
  } as DOMRect);
  const doc = SceneDoc.create();
  doc.updateScene({ frame_start: 1, frame_end: 95 });
  id = doc.objectIds()[0];
  let fc = createFCurve({ target_type: 'object', target_id: id, path: 'location', index: 0 });
  for (const f of [10, 20, 40]) fc = insertKeyframe(fc, f, f / 10);
  doc.setFCurve(fc);
  key = fcurveKey(fc);
  s = filmSession(doc);
  s.state.selectedIds = [id];
  s.state.activeId = id;
  sessionSignal.value = s;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionSignal.value = null;
});

const channelsIn = (groups: readonly ChannelGroup[]): AnimChannel[] =>
  groups.flatMap((g) => [...g.channels, ...channelsIn(g.groups)]);
const curves = (): GraphCurve[] =>
  channelsIn(channelsOf(s.doc, [id])).map((channel) => ({
    channel,
    fc: channel.curve!,
    color: '#ffffff',
    norm: { scale: 1, offset: 0 },
    locked: false,
  }));
const tracks = () => tracksOf(s.doc.getObject(id)!);
const strips = () => tracks().flatMap((t) => t.strips.map((x) => [x.name, x.frame_start, x.frame_end]));

describe('curves on the graph', () => {
  it('move and scale by whole frames about a pivot, and leave locked ones', () => {
    const list = curves();
    const sel = new Map([[key, new Set([20, 40])]]);
    const edits = changeEdits(list, sel, { delta: [3.2, 0.5] });
    expect(edits.map((e) => [e.to_frame, e.value])).toEqual([
      [23, 2.5],
      [43, 4.5],
    ]);
    const shown = editedCurves(list, edits).get(key)!;
    expect(shown.keyframes.map((k) => k.frame)).toEqual([10, 23, 43]);
    const half = changeEdits(list, sel, { scale: [0.5, 1], pivot: [20, 0] });
    expect(half.find((e) => e.frame === 40)!.to_frame).toBe(30);
    expect(changeEdits([{ ...list[0], locked: true }], sel, { delta: [1, 0] })).toEqual([]);
  });

  it('are shown on one scale when normalised, and give their own values back', () => {
    const n = normOf(s.doc.getFCurve(key)!);
    expect([1, 4].map((v) => +toScale(n, v).toFixed(4))).toEqual([-1, 1]);
    expect(fromScale(n, toScale(n, 2.7))).toBeCloseTo(2.7, 9);
    expect(isAngle('rotation_euler')).toBe(true);
    expect(isAngle('location')).toBe(false);
    const view = fitValues(curves(), 200);
    expect(valueTicks(view, 200, false).length).toBeGreaterThan(2);
  });

  it('take interpolation and a delete for the chosen keys in one step each', async () => {
    const r = render(<GraphEditor s={s} />);
    const root = r.getByTestId('graph-editor');
    await act(() => void fireEvent.keyDown(root, { key: 'a' }));
    const before = s.undo.undoStack.length;
    await act(
      () => void fireEvent.change(r.getByTestId('graph-interpolation'), { target: { value: 'BACK' } }),
    );
    expect(s.doc.getFCurve(key)!.keyframes.map((k) => k.interpolation)).toEqual(['BACK', 'BACK', 'BACK']);
    expect(s.undo.undoStack.length).toBe(before + 1);
    await act(() => void fireEvent.keyDown(root, { key: 'x' }));
    expect(s.doc.getFCurve(key)?.keyframes ?? []).toHaveLength(0);
  });
});

describe('a bone under the pointer', () => {
  const at = (x: number, y: number) => ({ x, y, z: 0 });
  const shape = (name: string, a: [number, number], b: [number, number]) => ({
    name,
    lines: [{ closed: false, points: [at(...a), at(...b)] }],
    head: at(...a),
    tail: at(...b),
  });
  const arm = [shape('forearm.L', [0, 0], [100, 0]), shape('hand.L', [100, 0], [130, 0])];

  it('is the chosen one where bones meet, and the nearest elsewhere', () => {
    expect(chosenShapeAt(arm, ['hand.L'], 96, 2, 7)).toBe('hand.L');
    expect(chosenShapeAt(arm, ['hand.L'], 50, 0, 7)).toBeNull();
    expect(chosenShapeAt(arm, [], 100, 0, 7)).toBeNull();
    expect(nearestShape(arm, 50, 3, 7)?.name).toBe('forearm.L');
    // (inside a shape far from its lines, where no body is under it)
    expect(nearestMiddle(arm, 50, 3, 7)).toBe('forearm.L');
    expect(nearestMiddle(arm, 50, 30, 7)).toBeNull();
    expect(shapesInRect(arm, { x0: 105, y0: -5, x1: 140, y1: 5 })).toEqual(['hand.L']);
  });
});

describe('the Clip editor', () => {
  beforeEach(() => {
    run('action.create_from', { object: id, from: 10, to: 30, name: 'Slide' });
    run('nla.strip_add', { object: id, action: 'Slide', frame: 40, own_keys: 'KEEP' });
  });

  it('says which strips lie under keys, and puts the keys below them', async () => {
    const o = s.doc.getObject(id)!;
    expect(keysOverClip(s.doc, o, s.doc.listActions()[0])).toBe(true);
    const [head, row] = clipRows(s.doc, [o]);
    expect(head).toMatchObject({ kind: 'object', keys: [10, 20, 40] });
    expect(row.kind === 'track' && row.over(row.track.strips[0].id)).toBe('ALL');
    const r = render(<ClipEditor s={s} />);
    expect(r.getByTestId('clips-hidden').textContent).toMatch(/lie over a clip/);
    await act(() => void fireEvent.click(r.getByTestId('clips-keys-below')));
    expect(r.queryByTestId('clips-hidden')).toBeNull();
    expect(tracks()).toHaveLength(2);
    expect(tracks()[1].strips[0].name).toBe('Slide');
  });

  it('chooses, moves, trims, cuts and removes a strip', async () => {
    const r = render(<ClipEditor s={s} />);
    const area = r.getByTestId('clips');
    const canvas = area.querySelector('canvas')!;
    const at = (frame: number) => {
      const view = { ppf: (W - 32) / 94, start: 1 };
      return 16 + (frame - view.start) * view.ppf;
    };
    // (rows: the ruler, the object, its track)
    const y = 16 + 28 + 14;
    const send = (type: string, x: number, more = {}) =>
      (canvas.parentElement ?? area).dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: 'mouse',
          clientX: x,
          clientY: y,
          buttons: type === 'pointerup' ? 0 : 1,
          ...more,
        }),
      );
    await act(() => {
      send('pointerdown', at(50));
      send('pointerup', at(50));
    });
    expect(clipStateOf(s).chosen.value?.ids).toEqual([tracks()[0].strips[0].id]);
    const steps = s.undo.undoStack.length;
    await act(() => {
      send('pointerdown', at(50));
      send('pointermove', at(53));
      send('pointermove', at(62));
      send('pointerup', at(62));
    });
    const [[, start, end]] = strips();
    expect(start).toBeGreaterThan(45);
    expect((end as number) - (start as number)).toBe(20);
    expect(s.undo.undoStack.length).toBe(steps + 1);
    s.state.frame = (start as number) + 8;
    await act(() => void fireEvent.click(r.getByTestId('clips-split')));
    expect(strips()).toHaveLength(2);
    await act(() => void fireEvent.keyDown(r.getByTestId('clip-editor'), { key: 'x' }));
    expect(strips()).toHaveLength(1);
  });

  it('mutes and plays tracks solo', async () => {
    const r = render(<ClipEditor s={s} />);
    const { name } = tracks()[0];
    await act(() => void fireEvent.click(r.getByTestId(`clip-mute-${name}`)));
    expect(tracks()[0].mute).toBe(true);
    await act(() => void fireEvent.click(r.getByTestId(`clip-solo-${name}`)));
    expect(tracks()[0].solo).toBe(true);
  });

  it('knows what an end, a fade and a move of a strip stand for', () => {
    const [strip] = tracks()[0].strips;
    const clip = s.doc.listActions()[0];
    expect(dragEnd(strip, clip, 'right', 80, false)).toEqual({ until: 80 });
    expect(dragEnd(strip, clip, 'right', 80, true)).toEqual({ scale: 2 });
    expect(dragEnd(strip, clip, 'left', 45, false)).toEqual({
      frame: 45,
      action_from: strip.action_frame_start + 5,
      until: 60,
    });
    // it cannot give back more than was cut
    expect(dragEnd(strip, clip, 'left', 20, false)).toMatchObject({ frame: 40 });
    expect(dragFade({ ...strip, blend_out: 5 }, 'left', 100)).toEqual({ blend_in: 15 });
    expect(stripText({ ...strip, repeat: 2.5, scale: 0.5 })).toBe('Slide ×2.5 200 %');
    const inside = { ...strip, id: 'b', name: 'B', frame_start: 65, frame_end: 70 };
    const two = [{ ...tracks()[0], strips: [strip, inside] }];
    expect(moveStrips(two, new Set(['b']), -15, null).blocked?.name).toBe('Slide');
    expect(moveStrips(two, new Set(['b']), 3, null).blocked).toBeNull();
  });
});

describe('the Motion panel', () => {
  it('saves motion as a clip and plays a clip from the current frame on', async () => {
    const r = render(<MotionPanel s={s} />);
    await act(() => void fireEvent.input(r.getByTestId('clip-save-name'), { target: { value: 'Hop' } }));
    await act(() => void fireEvent.click(r.getByTestId('clip-save')));
    expect(s.doc.listActions().map((a) => a.name)).toEqual(['Hop']);
    s.state.frame = 50;
    await act(() => void fireEvent.click(r.getByTestId('clip-card-Hop').querySelector('button')!));
    // the keys it came from would hide it: they are a clip below it now
    expect(strips()).toEqual(expect.arrayContaining([['Hop', 50, 80]]));
    expect(tracks().at(-1)!.strips.at(-1)!.name).toBe('Hop');
    expect(s.doc.getFCurve(key)).toBeNull();
  });

  it('runs a tool for the character or object that is selected', async () => {
    const r = render(<MotionPanel s={s} />);
    await act(() => void fireEvent.click(r.getByTestId('motion-anim.step')));
    await act(() => void fireEvent.click(r.getByTestId('motion-apply-anim.step')));
    expect(s.doc.getObject(id)!.anim_step).toBe(2);
  });
});

describe('what a hand does while the film plays', () => {
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as never;
  const placed = {
    id: 'o',
    location: [1, 2, 3] as [number, number, number],
    rotation_euler: [Math.PI / 2, 0, 0] as [number, number, number],
    scale: [1, 1, 1] as [number, number, number],
  };
  const during = (m: { step: ObjectMover['step'] }, seconds: number, input: object) => {
    for (let i = 0; i < seconds * 50; i++) m.step(0.02, { ...RESTING, ...input });
  };

  it('an object goes where the pointer holds it', () => {
    const m = new ObjectMover(placed, identity, 1);
    during(m, 0.1, {});
    expect(m.values()).toEqual([1, 2, 3]);
    during(m, 0.02, { point: [4, 5, 6] });
    expect(m.values()).toEqual([4, 5, 6]);
    expect(m.store(7, [[0, 0, 0]], 2).params).toMatchObject({ object: 'o', from: 7, smooth: 2 });
  });

  it('a camera walks where it looks, with weight, and turns by its own picture', () => {
    const m = new CameraMover(placed, 0.8);
    during(m, 0.06, { move: [0, 1] });
    const slow = m.values()[1] - 2;
    during(m, 1, { move: [0, 1] });
    expect(slow).toBeLessThan(0.05);
    // it looks along +Y
    expect(m.values()[0]).toBeCloseTo(1, 6);
    expect(m.values()[1]).toBeGreaterThan(3);
    m.step(0.02, { ...RESTING, look: [-0.5, 0] });
    during(m, 1, {});
    expect(m.values()[5]).toBeCloseTo(0.4, 2);
    expect(m.values()[2]).toBeCloseTo(3, 6);
  });

  it('a character walks the way it is sent, turned that way, with moving legs', () => {
    run('character.create', { name: 'Ann', detail: 0 });
    const ann = s.doc.listObjects().find((o) => o.type === 'ARMATURE')!;
    const m = new ActorMover(s.doc, ann, 1, () => 0, 1.7);
    during(m, 2, { move: [1, 0] });
    const [x, y] = m.values();
    expect(x).toBeGreaterThan(2);
    expect(Math.abs(y)).toBeLessThan(0.01);
    const shown = m.preview();
    expect(shown.channels!.get(ann.id)!.rotation_euler[2]).toBeCloseTo(Math.PI / 2, 1);
    expect(Object.keys(shown.poses!.get(ann.id)!)).toContain('thigh.L');
    expect(m.store(1, [m.values()])).toMatchObject({ id: 'anim.drive', params: { actor: ann.id } });
  }, 30_000);
});
