import { beforeAll, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  createEditorState,
  createOperatorRegistry,
  pinBone,
  type OperatorContext,
} from '@3d-editor/core';
import { dragged, partOfBone, pinBars, pinWords, thingsNear } from '../src/ui/time/pins';

/* Pins as bars over the time (docs/film-interface.md, "Pins"). */

const registry = createOperatorRegistry();
const doc = SceneDoc.create({ empty: true });
const run = (id: string, params: unknown) => {
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: () => {},
  };
  const r = registry.run(ctx, id, params);
  if (!r.ok) throw new Error(r.error);
};

describe('pins over the time', () => {
  beforeAll(() => {
    run('desk.actor_add', { kind: 'woman', name: 'Ann' });
    run('mesh.primitive_cube_add', { size: 1, location: [0, -0.6, 0.4] });
    run('anim.pin', { actor: 'Ann', parts: ['hand.L', 'hand.R'], from: 10, until: 30 });
    run('anim.pin', { actor: 'Ann', parts: ['foot.L'], from: 40, until: 60, object: 'Cube' });
  });

  it('packs the bars of a figure into few rows, whichever part of it is chosen', () => {
    const ann = doc.resolveObject('Ann')!.id;
    const part = doc.listObjects().find((o) => o.type === 'MESH' && o.parent === ann)!.id;
    const bars = pinBars(doc, [part, ann]);
    expect(bars.map((b) => [b.words, b.pin.from, b.pin.until, b.lane])).toEqual([
      ['Left hand', 10, 30, 0],
      ['Right hand', 10, 30, 1],
      ['Left foot on Cube', 40, 60, 0],
    ]);
    expect(pinBars(doc, [doc.resolveObject('Cube')!.id])).toEqual([]);
    expect(pinWords(doc, { ...bars[2].pin, object: 'gone' })).toBe('Left foot on something that is gone');
  });

  it('moves a bar whole or by an end, and never turns it round', () => {
    const p = { from: 10, until: 30 };
    expect(dragged(p, 'both', 4.4)).toEqual({ from: 14, until: 34 });
    expect(dragged(p, 'from', -3)).toEqual({ from: 7, until: 30 });
    expect(dragged(p, 'from', 50)).toEqual({ from: 30, until: 30 });
    expect(dragged(p, 'until', -50)).toEqual({ from: 10, until: 10 });
  });

  it('offers what is near a hand to hold on to, and none of its own body', () => {
    const arm = doc.resolveObject('Ann')!.id;
    const fs = new FrameState(doc, 1);
    const m = fs.boneMatrix(arm, pinBone('hand.R'))!.matrix;
    run('mesh.primitive_cube_add', { size: 0.1, location: [m[12], m[13], m[14] - 0.15] });
    const [thing, ...more] = thingsNear(doc, arm, 'hand.R', 1).filter((t) => t.name !== 'Cube');
    expect(more).toEqual([]);
    expect(thing.far).toBeCloseTo(0.1, 3);
    run('anim.pin', { actor: arm, parts: ['hand.R'], from: 70, until: 80, object: thing.id });
    expect(pinBars(doc, [arm]).at(-1)!.words).toBe(`Right hand on ${thing.name}`);
  });

  it('knows the part a bone belongs to', () => {
    expect(['hand.L', 'thumb_01.R', 'toe.L', 'shin.R', 'forearm.L', 'hips', 'head'].map(partOfBone)).toEqual([
      'hand.L',
      'hand.R',
      'foot.L',
      'knee.R',
      'elbow.L',
      'hips',
      null,
    ]);
  });
});
