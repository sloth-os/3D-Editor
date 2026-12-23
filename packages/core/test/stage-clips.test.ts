import * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  SceneEvaluator,
  createEditorState,
  createFCurve,
  createOperatorRegistry,
  driveStretches,
  fcurveKey,
  insertKeyframe,
  knownPoses,
  movedTracks,
  objectCurves,
  retimedStrip,
  tracksOf,
  type OperatorContext,
} from '../src';

/* What the Clip editor and recording need of the core: strips dragged, previewed and stored; steered walks. */

const reg = createOperatorRegistry();
let ctx: OperatorContext;
const run = (id: string, params: unknown): Record<string, unknown> => {
  const r = reg.run<Record<string, unknown>>(ctx, id, params);
  if (!r.ok) throw new Error(`${id}: ${r.error}`);
  return r.result ?? {};
};
const fails = (id: string, params: unknown): string => {
  const r = reg.run(ctx, id, params);
  expect(r.ok).toBe(false);
  return String(r.error);
};
const steps = (f: () => void): number => {
  const undo = new Y.UndoManager(ctx.doc.sharedTypes(), {
    trackedOrigins: new Set([ctx.doc.origin]),
    captureTimeout: 0,
  });
  f();
  const n = undo.undoStack.length;
  undo.destroy();
  return n;
};

beforeEach(() => {
  const doc = new SceneDoc();
  ctx = { doc, state: createEditorState(), origin: doc.origin, source: 'test', report: () => {} };
});

describe('strips dragged in the Clip editor', () => {
  let cube: string;
  const tracks = () => tracksOf(ctx.doc.getObject(cube)!);
  const strip = (name: string) =>
    tracks()
      .flatMap((t) => t.strips)
      .find((x) => x.name === name)!;
  const x = (frame: number, more = {}) =>
    new SceneEvaluator(ctx.doc).evaluate(frame, more).byId.get(cube)!.worldMatrix[12];

  beforeEach(() => {
    run('mesh.primitive_cube_add', {});
    cube = ctx.doc.objectIds()[0];
    let fc = createFCurve({ target_type: 'object', target_id: cube, path: 'location', index: 0 });
    fc = insertKeyframe(insertKeyframe(fc, 1, 0, 'LINEAR'), 21, 10, 'LINEAR');
    ctx.doc.setFCurve(fc);
    run('action.create_from', { object: cube, from: 1, to: 21, name: 'Slide' });
    ctx.doc.removeFCurve(fcurveKey(fc));
    run('nla.strip_add', { object: cube, action: 'Slide', frame: 10 });
  });

  it('show the same before and after they are stored', () => {
    const s = strip('Slide');
    const shown = tracks().map((t) => ({ ...t, strips: [retimedStrip(s, { frame: 30, scale: 2 })] }));
    const before = x(40, { preview: { tracks: new Map([[cube, shown]]) } });
    expect(before).toBeCloseTo(2.5, 4);
    expect(x(40)).not.toBeCloseTo(before, 1);
    run('nla.strip_update', { object: cube, strip: 'Slide', frame: 30, scale: 2 });
    expect(x(40)).toBeCloseTo(before, 6);
    expect(strip('Slide')).toMatchObject({ frame_start: 30, frame_end: 70 });
  });

  it('are trimmed from the left with their start in one step', () => {
    const n = steps(() =>
      run('nla.strip_update', { object: cube, strip: 'Slide', frame: 15, action_from: 6, until: 30 }),
    );
    expect(n).toBe(1);
    expect(strip('Slide')).toMatchObject({ frame_start: 15, frame_end: 30, action_frame_start: 6 });
    // the rest plays when it played before
    expect(x(20)).toBeCloseTo(5, 4);
  });

  it('go onto a new track on top', () => {
    run('nla.strip_add', { object: cube, action: 'Slide', frame: 60, name: 'Again' });
    const [again] = [strip('Again')];
    const moved = movedTracks(
      [...tracks(), { ...tracks()[0], id: 'x', strips: [] }],
      new Set([again.id]),
      -45,
      'x',
    );
    expect(moved[1].strips.map((k) => k.frame_start)).toEqual([15]);
    run('nla.strip_move', { object: cube, strips: ['Again'], delta: -45, new_track: true });
    expect(tracks().map((t) => t.strips.map((k) => [k.name, k.frame_start]))).toEqual([
      [['Slide', 10]],
      [['Again', 15]],
    ]);
    expect(tracks()[1].name).toBe('Again');
    expect(fails('nla.strip_move', { object: cube, strips: ['Again'], new_track: true, track: 0 })).toMatch(
      /track/,
    );
  });

  it('put keys that would hide them below the track they go on', () => {
    run('nla.track_add', { object: cube, name: 'Top' });
    let fc = createFCurve({ target_type: 'object', target_id: cube, path: 'location', index: 0 });
    fc = insertKeyframe(insertKeyframe(fc, 1, -5), 50, -5);
    ctx.doc.setFCurve(fc);
    run('nla.strip_add', { object: cube, action: 'Slide', frame: 100, track: 'Top', own_keys: 'PUSH_DOWN' });
    expect(tracks().at(-1)!.name).toBe('Top');
    expect(tracks()).toHaveLength(3);
    expect(x(110)).toBeCloseTo(5, 4);
  });
});

describe('extrapolation of single curves', () => {
  it('changes those named, and says which are not there', () => {
    run('mesh.primitive_cube_add', {});
    const [id] = ctx.doc.objectIds();
    const keys = [0, 1].map((index) => {
      const fc = insertKeyframe(
        createFCurve({ target_type: 'object', target_id: id, path: 'location', index }),
        1,
        0,
      );
      ctx.doc.setFCurve(fc);
      return fcurveKey(fc);
    });
    run('anim.extrapolation_set', { type: 'LINEAR', curves: [keys[1]] });
    expect(keys.map((k) => ctx.doc.getFCurve(k)!.extrapolation)).toEqual(['CONSTANT', 'LINEAR']);
    expect(fails('anim.extrapolation_set', { type: 'LINEAR', curves: ['no such'] })).toMatch(/no such/);
    expect(fails('anim.extrapolation_set', { type: 'LINEAR', curves: [keys[0]], objects: ['Cube'] })).toMatch(
      /curves/,
    );
  });
});

describe('a steered walk', () => {
  const fps = 24;
  /** A second standing, two seconds along +X, a second standing, one second along +Y. */
  const way = (): [number, number][] => {
    let [x, y] = [0, 0];
    return Array.from({ length: 5 * fps + 1 }, (_, i) => {
      if (i > fps && i <= 3 * fps) x += 1.3 / fps;
      if (i > 4 * fps) y += 1.3 / fps;
      return [x, y];
    });
  };

  it('is cut where it rests, and straight ways take two places', () => {
    const cut = driveStretches(way(), fps);
    expect(cut).toHaveLength(2);
    expect(Math.abs(cut[0].start - fps)).toBeLessThan(6);
    expect(Math.abs(cut[0].end - 3 * fps)).toBeLessThan(6);
    expect(cut[0].points).toHaveLength(1);
    expect(cut[0].points[0][0]).toBeCloseTo(2.6, 1);
    expect(driveStretches([[0, 0]], fps)).toEqual([]);
    expect(driveStretches(Array(50).fill([1, 1]), fps)).toEqual([]);
  });

  it('is walked by an actor in one step, and ends where it was led', () => {
    run('character.create', { name: 'Ann', detail: 0 });
    const ann = ctx.doc.listObjects().find((o) => o.type === 'ARMATURE')!.id;
    let r: Record<string, unknown> = {};
    expect(steps(() => (r = run('anim.drive', { actor: 'Ann', from: 1, path: way() })))).toBe(1);
    expect(r.moves).toBe(2);
    expect(r.length_m as number).toBeCloseTo(3.9, 0);
    const at = (f: number) => new FrameState(ctx.doc, f).world(ann)!;
    expect(at(1)[12]).toBeCloseTo(0, 3);
    expect(at(85)[12]).toBeCloseTo(2.6, 1);
    expect(at(140)[13]).toBeCloseTo(1.3, 1);
    // the legs move while it goes
    const bones = objectCurves(ctx.doc, ctx.doc.getObject(ann)!).filter((c) => /thigh/.test(c.path));
    expect(bones.length).toBeGreaterThan(0);
  });

  it('is refused where nothing can walk, or goes nowhere', () => {
    run('mesh.primitive_cube_add', {});
    expect(fails('anim.drive', { actor: ctx.doc.objectIds()[0], from: 1, path: way() })).toMatch(
      /anim\.record/,
    );
    run('character.create', { name: 'Ann', detail: 0 });
    const still = Array(30).fill([0, 0]);
    expect(fails('anim.drive', { actor: 'Ann', from: 1, path: still })).toMatch(/nowhere/);
  });
});

describe('known poses', () => {
  it('are those of the body and of the hands of an actor, and none of other objects', () => {
    run('character.create', { name: 'Ann', detail: 0 });
    const ann = ctx.doc.listObjects().find((o) => o.type === 'ARMATURE')!.id;
    const poses = knownPoses(ctx.doc, ann);
    expect(poses.filter((p) => p.part === 'BODY').map((p) => p.name)).toEqual(
      expect.arrayContaining(['stand', 'wave', 'walk']),
    );
    expect(poses.some((p) => p.part === 'HANDS' && p.name === 'fist')).toBe(true);
    run('mesh.primitive_cube_add', {});
    const cube = ctx.doc.listObjects().find((o) => o.name === 'Cube')!.id;
    expect(knownPoses(ctx.doc, cube)).toEqual([]);
  });
});
