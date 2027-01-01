import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  createEditorState,
  createOperatorRegistry,
  followStrips,
  runThrough,
  SceneDoc,
  staleSwings,
  type OperatorContext,
} from '@3d-editor/core';
import { SwingKeeper } from '../src/film/swing-keeper';

/* Hair and scarves are made to fit a changed movement once the hand has rested. */

const reg = createOperatorRegistry();
function girl() {
  const doc = SceneDoc.create({ empty: true });
  const ctx = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'ui',
    report: () => undefined,
  } as OperatorContext;
  const ok = (id: string, p: Record<string, unknown>) => {
    const r = reg.run(ctx, id, p);
    if (!r.ok) throw new Error(r.error);
  };
  ok('character.create', { preset: 'mira', name: 'Mira' });
  ok('desk.actor_move', {
    actor: 'Mira',
    points: [
      [0, 0, 0],
      [0, -2, 0],
    ],
    frame_start: 1,
  });
  ok('anim.follow_through', { object: 'Mira', from: 1, to: 30 });
  const undo = new Y.UndoManager(doc.sharedTypes(), {
    trackedOrigins: new Set([doc.origin]),
    captureTimeout: 0,
  });
  const stale = () => runThrough(staleSwings(doc)).length;
  /** She goes farther than she did. */
  const change = () => {
    const o = doc.listObjects().find((x) => x.name === 'Mira')!;
    const c = doc.listFCurves(o.id).find((x) => x.path === 'location' && x.index === 1)!;
    doc.setFCurve({ ...c, keyframes: c.keyframes.map((k) => ({ ...k, value: k.value * 1.5 })) });
  };
  return { doc, undo, stale, change };
}

describe('SwingKeeper', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('waits for a second of rest, and adds no step to Undo', async () => {
    const { doc, undo, stale, change } = girl();
    const keeper = new SwingKeeper(doc);
    const was = followStrips(doc)[0];
    doc.transact(change, doc.origin);
    expect(undo.undoStack).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(900);
    expect(stale()).toBe(1);
    doc.transact(change, doc.origin);
    await vi.advanceTimersByTimeAsync(900);
    expect(stale()).toBe(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(stale()).toBe(0);
    expect(undo.undoStack).toHaveLength(2);
    expect(followStrips(doc)[0].strip).toEqual(was.strip);
    // the movement as it was has what swung after it then
    undo.undo();
    undo.undo();
    await vi.advanceTimersByTimeAsync(4000);
    expect(stale()).toBe(0);
    expect(followStrips(doc)[0].action.channels).toEqual(was.action.channels);
    keeper.dispose();
  });

  it('leaves it while the film plays, to others what they change, and after it was closed', async () => {
    const { doc, stale, change } = girl();
    let plays = true;
    const keeper = new SwingKeeper(doc, () => plays);
    doc.transact(change, doc.origin);
    await vi.advanceTimersByTimeAsync(5000);
    expect(stale()).toBe(1);
    plays = false;
    await vi.advanceTimersByTimeAsync(4000);
    expect(stale()).toBe(0);
    keeper.dispose();
    doc.transact(change, doc.origin);
    await vi.advanceTimersByTimeAsync(4000);
    expect(stale()).toBe(1);

    const other = SceneDoc.fromUpdate(doc.encodeState());
    const theirs = new SwingKeeper(other);
    doc.transact(change, doc.origin);
    other.applyUpdate(doc.encodeState(), 'remote');
    await vi.advanceTimersByTimeAsync(4000);
    expect(runThrough(staleSwings(other))).toHaveLength(1);
    theirs.dispose();
  });
});
