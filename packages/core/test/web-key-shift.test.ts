import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SceneDoc,
  createEditorState,
  createFCurve,
  createOperatorRegistry,
  fcurveKey,
  shiftKeyframes,
  shiftedFrame,
  type Keyframe,
  type OperatorContext,
} from '../src';

/*
 * Moving and scaling keyframes in time: the maths the Dope Sheet previews with and the operator that
 * stores it (anim.keyframes_move).
 */

const key = (frame: number, value: number, more: Partial<Keyframe> = {}): Keyframe => ({
  frame,
  value,
  interpolation: 'BEZIER',
  ...more,
});
const at = (keys: readonly Keyframe[]) => keys.map((k) => [k.frame, k.value]);

describe('shiftKeyframes', () => {
  it('moves the chosen keys and leaves the others', () => {
    const r = shiftKeyframes([key(1, 0), key(10, 1), key(20, 2)], [10, 20], { delta: 5 });
    expect(at(r.keyframes)).toEqual([
      [1, 0],
      [15, 1],
      [25, 2],
    ]);
    expect(r).toMatchObject({ moved: 2, merged: 0 });
  });

  it('puts keys in frame order when they pass others, and replaces a key they land on', () => {
    const r = shiftKeyframes([key(1, 0), key(10, 1), key(20, 2)], [1], { delta: 19 });
    expect(at(r.keyframes)).toEqual([
      [10, 1],
      [20, 0],
    ]);
  });

  it('scales the time about the pivot, then shifts', () => {
    const keys = [key(10, 0), key(20, 1), key(40, 2)];
    expect(at(shiftKeyframes(keys, [10, 20, 40], { scale: 2, pivot: 10 }).keyframes)).toEqual([
      [10, 0],
      [30, 1],
      [70, 2],
    ]);
    expect(at(shiftKeyframes(keys, [10, 20, 40], { scale: 0.5, pivot: 40, delta: 1 }).keyframes)).toEqual([
      [26, 0],
      [31, 1],
      [41, 2],
    ]);
  });

  it('rounds to whole frames and makes one key of those that meet, with their mean value', () => {
    const r = shiftKeyframes([key(0, 0), key(1, 4), key(2, 8), key(30, 1)], [0, 1, 2], {
      scale: 0.4,
      pivot: 0,
      round: true,
    });
    // 0, 0.4 and 0.8 of a frame
    expect(at(r.keyframes)).toEqual([
      [0, 2],
      [1, 8],
      [30, 1],
    ]);
    expect(r).toMatchObject({ moved: 3, merged: 1 });
  });

  it('stretches handles set by hand with the time, not their values', () => {
    const free = key(20, 1, {
      handle_left_type: 'FREE',
      handle_right_type: 'FREE',
      handle_left: [-6, 0.5],
      handle_right: [3, -1],
    });
    const [, moved] = shiftKeyframes([key(0, 0), free], [0, 20], { scale: 2, pivot: 0 }).keyframes;
    expect(moved).toMatchObject({ frame: 40, handle_left: [-12, 0.5], handle_right: [6, -1] });
    // the keys it was given stay as they are
    expect(free.handle_left).toEqual([-6, 0.5]);
    expect(shiftKeyframes([free], [20], { delta: 3 }).keyframes[0].handle_left).toEqual([-6, 0.5]);
  });

  it('says where a frame lands exactly as the keys do', () => {
    for (const s of [{ delta: 0.1 }, { scale: 1.37, pivot: 12.5 }, { scale: 0.3, pivot: 7, round: true }]) {
      const [k] = shiftKeyframes([key(33.3, 0)], [33.3], s).keyframes;
      expect(k.frame).toBe(shiftedFrame(33.3, s));
    }
  });
});

describe('anim.keyframes_move', () => {
  function scene() {
    const doc = SceneDoc.create({ empty: true });
    const id = doc.addObject({ type: 'EMPTY', name: 'Ball' });
    const curve = (index: number, frames: number[]) => {
      const fc = {
        ...createFCurve({ target_type: 'object', target_id: id, path: 'location', index }),
        keyframes: frames.map((f) => key(f, f)),
      };
      doc.setFCurve(fc);
      return fcurveKey(fc);
    };
    const undo = new Y.UndoManager(doc.sharedTypes(), {
      trackedOrigins: new Set([doc.origin]),
      captureTimeout: 0,
    });
    const reg = createOperatorRegistry();
    const ctx: OperatorContext = {
      doc,
      state: createEditorState(),
      origin: doc.origin,
      source: 'test',
      report: () => {},
    };
    const run = (params: unknown) => reg.run(ctx, 'anim.keyframes_move', params);
    const frames = (k: string) => doc.getFCurve(k)!.keyframes.map((x) => x.frame);
    return { doc, curve, undo, run, frames };
  }

  it('scales keys of several curves about their first frame, in one undo step', () => {
    const { curve, undo, run, frames } = scene();
    const x = curve(0, [10, 20, 30]);
    const y = curve(1, [12, 40]);
    undo.clear();
    const keys = [
      { fcurve: x, frame: 10 },
      { fcurve: x, frame: 20 },
      { fcurve: x, frame: 30 },
      { fcurve: y, frame: 12 },
      { fcurve: y, frame: 40 },
    ];
    const r = run({ keys, scale: 0.5, round: true });
    expect(r.ok && r.result).toEqual({ moved: 5, merged: 0 });
    // about frame 10, the first of all of them: the curves stay in step
    expect(frames(x)).toEqual([10, 15, 20]);
    expect(frames(y)).toEqual([11, 25]);
    expect(undo.undoStack).toHaveLength(1);
    undo.undo();
    expect(frames(x)).toEqual([10, 20, 30]);
    expect(frames(y)).toEqual([12, 40]);
  });

  it('scales about the given frame', () => {
    const { curve, run, frames } = scene();
    const x = curve(0, [10, 20, 30]);
    const keys = [10, 20, 30].map((frame) => ({ fcurve: x, frame }));
    expect(run({ keys, scale: 2, pivot: 30 }).ok).toBe(true);
    expect(frames(x)).toEqual([-10, 10, 30]);
  });

  it('refuses a scale that would turn time around or fold it', () => {
    const { curve, run, frames } = scene();
    const x = curve(0, [10, 20]);
    for (const scale of [0, -1])
      expect(run({ keys: [{ fcurve: x, frame: 20 }], scale }), `scale ${scale}`).toMatchObject({
        ok: false,
        code: 'INVALID_PARAMS',
      });
    expect(frames(x)).toEqual([10, 20]);
  });
});
