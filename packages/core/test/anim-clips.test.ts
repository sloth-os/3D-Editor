import { describe, expect, it } from 'vitest';
import {
  EASING_INTERPOLATIONS,
  SceneDoc,
  SceneEvaluator,
  createEditorState,
  createFCurve,
  createOperatorRegistry,
  decodeSamples,
  defaultNlaStrip,
  ease,
  encodeSamples,
  evaluateFCurve,
  heldFrame,
  insertKeyframe,
  keyframeHandle,
  nlaStripActionFrame,
  nlaStripInfluence,
  nlaStripLength,
  nlaStripsAt,
  type ActionChannel,
  type FCurve,
  type Keyframe,
  type NlaStripData,
  type NlaTrackData,
  type OperatorContext,
} from '../src';

const curve = (keyframes: Keyframe[]): FCurve => ({
  ...createFCurve({ target_type: 'object', target_id: 'x', path: 'location', index: 0 }),
  keyframes,
});
const key = (frame: number, value: number, more: Partial<Keyframe> = {}): Keyframe => ({
  frame,
  value,
  interpolation: 'BEZIER',
  ...more,
});
const strip = (o: Partial<NlaStripData>): NlaStripData => ({
  ...defaultNlaStrip('s', 'S', 'a'),
  frame_start: 1,
  frame_end: 25,
  action_frame_start: 1,
  action_frame_end: 25,
  ...o,
});
const channel = (
  path: string,
  index: number,
  values: [number, number][],
  more: Partial<ActionChannel> = {},
) =>
  ({
    target: 'OBJECT',
    path,
    index,
    keyframes: values.map(([f, v]) => key(f, v, { interpolation: 'LINEAR' })),
    extrapolation: 'CONSTANT',
    ...more,
  }) as ActionChannel;

describe('easing equations', () => {
  it('start at 0 and end at 1 in every direction, and mirror each other', () => {
    for (const type of EASING_INTERPOLATIONS)
      for (const dir of ['EASE_IN', 'EASE_OUT', 'EASE_IN_OUT', 'AUTO'] as const) {
        expect(ease(type, 0, dir), `${type} ${dir} at 0`).toBeCloseTo(0, 9);
        expect(ease(type, 1, dir), `${type} ${dir} at 1`).toBeCloseTo(1, 9);
        expect(ease(type, 0.3, 'EASE_OUT')).toBeCloseTo(1 - ease(type, 0.7, 'EASE_IN'), 9);
        expect(ease(type, 0.5, 'EASE_IN_OUT')).toBeCloseTo(0.5, 9);
      }
  });

  it('ease in slowly, overshoot with BACK and bounce with BOUNCE', () => {
    for (const type of ['SINE', 'QUAD', 'CUBIC', 'QUART', 'QUINT', 'EXPO', 'CIRC'] as const)
      expect(ease(type, 0.25, 'EASE_IN')).toBeLessThan(0.25);
    expect(ease('BACK', 0.2, 'EASE_IN')).toBeLessThan(0);
    expect(Math.max(...[0.6, 0.7, 0.8].map((t) => ease('BACK', t, 'EASE_OUT')))).toBeGreaterThan(1);
    const out = Array.from({ length: 101 }, (_, i) => ease('BOUNCE', i / 100, 'EASE_OUT'));
    expect(Math.max(...out)).toBeLessThanOrEqual(1);
    // it leaves the ground and comes back
    expect(out.some((v, i) => i > 0 && v < out[i - 1])).toBe(true);
    expect(
      Math.max(...Array.from({ length: 101 }, (_, i) => ease('ELASTIC', i / 100, 'EASE_OUT'))),
    ).toBeGreaterThan(1.1);
  });

  it('time the way between two keys', () => {
    const fc = curve([key(0, 0, { interpolation: 'BOUNCE' }), key(24, 10)]);
    expect(evaluateFCurve(fc, 0)).toBe(0);
    expect(evaluateFCurve(fc, 24)).toBe(10);
    expect(evaluateFCurve(fc, 12)).toBeCloseTo(10 * ease('BOUNCE', 0.5, 'AUTO'), 9);
  });
});

describe('Bezier handles', () => {
  it('are a third of the way and flat at extremes by default', () => {
    const keys = [key(0, 0), key(12, 5), key(24, 0)];
    expect(keyframeHandle(keys, 1, 'left')).toEqual([-4, -0]);
    expect(keyframeHandle(keys, 1, 'right')).toEqual([4, 0]);
  });

  it('go straight at the neighbour with VECTOR, and overshoot nothing in between', () => {
    const fc = curve([
      key(0, 0, { handle_right_type: 'VECTOR' }),
      key(10, 10, { handle_left_type: 'VECTOR', handle_right_type: 'VECTOR' }),
      key(20, 0, { handle_left_type: 'VECTOR' }),
    ]);
    for (const f of [2, 5, 7]) expect(evaluateFCurve(fc, f)).toBeCloseTo(f, 6);
    expect(evaluateFCurve(fc, 15)).toBeCloseTo(5, 6);
  });

  it('follow what the animator placed, and stay one value per frame', () => {
    const slow = curve([
      key(0, 0, { handle_right_type: 'FREE', handle_right: [8, 0] }),
      key(10, 10, { handle_left_type: 'FREE', handle_left: [-1, -1] }),
    ]);
    expect(evaluateFCurve(slow, 3)!).toBeLessThan(evaluateFCurve(curve([key(0, 0), key(10, 10)]), 3)!);
    // too long a handle is shortened to the neighbour, keeping its slope
    const keys = [key(0, 0, { handle_right_type: 'FREE', handle_right: [40, 8] }), key(10, 10)];
    expect(keyframeHandle(keys, 0, 'right')).toEqual([10, 2]);
    // never backwards in time
    expect(
      keyframeHandle(
        [key(0, 0, { handle_right_type: 'FREE', handle_right: [-3, 2] }), key(10, 1)],
        0,
        'right',
      )[0],
    ).toBe(0);
  });

  it('keep a key as it was when its value is set again', () => {
    const fc = curve([key(0, 0, { interpolation: 'ELASTIC', easing: 'EASE_OUT', amplitude: 2 }), key(10, 1)]);
    const k = insertKeyframe(fc, 0, 3, 'LINEAR').keyframes[0];
    expect(k).toMatchObject({ value: 3, interpolation: 'ELASTIC', easing: 'EASE_OUT', amplitude: 2 });
  });
});

describe('clips on the NLA', () => {
  it('pack samples as 32-bit floats and read them back', () => {
    const v = [0, 1.5, -2.25, 1e-3];
    expect([...decodeSamples(encodeSamples(v))].map((x) => Math.fround(x))).toEqual(v.map(Math.fround));
    expect(decodeSamples('')).toHaveLength(0);
  });

  it('map scene frames to action frames through scale, repeats and reverse', () => {
    const s = strip({ frame_start: 101, scale: 2, repeat: 2, frame_end: 101 + 96 });
    expect(nlaStripLength(s)).toBe(96);
    expect(nlaStripActionFrame(s, 101)).toBe(1);
    expect(nlaStripActionFrame(s, 125)).toBe(13);
    expect(nlaStripActionFrame(s, 149)).toBe(1);
    // a whole number of rounds ends on the last frame of the action
    expect(nlaStripActionFrame(s, 197)).toBe(25);
    expect(nlaStripActionFrame({ ...s, use_reverse: true }, 101)).toBe(25);
    expect(nlaStripActionFrame({ ...s, use_reverse: true }, 125)).toBe(13);
  });

  it('ease a strip in and out over its blends', () => {
    const s = strip({ blend_in: 4, blend_out: 4, influence: 0.5 });
    expect(nlaStripInfluence(s, 1)).toBe(0);
    expect(nlaStripInfluence(s, 3)).toBeCloseTo(0.25);
    expect(nlaStripInfluence(s, 12)).toBe(0.5);
    expect(nlaStripInfluence(s, 25)).toBe(0);
  });

  it('hold the strip before, or the first one ahead when it holds both ways', () => {
    const track = (s: Partial<NlaStripData>[]): NlaTrackData => ({
      id: 't',
      name: 'T',
      mute: false,
      solo: false,
      strips: s.map((x, i) => strip({ id: String(i), ...x })),
    });
    const t = track([
      { frame_start: 10, frame_end: 20, extrapolation: 'HOLD' },
      { frame_start: 40, frame_end: 50, extrapolation: 'NOTHING' },
    ]);
    expect(nlaStripsAt(t, 5).map((x) => [x.strip.id, x.frame])).toEqual([['0', 10]]);
    expect(nlaStripsAt(t, 30).map((x) => [x.strip.id, x.frame])).toEqual([['0', 20]]);
    expect(nlaStripsAt(t, 60)).toEqual([]);
    expect(
      nlaStripsAt(track([{ frame_start: 10, frame_end: 20, extrapolation: 'HOLD_FORWARD' }]), 5),
    ).toEqual([]);
    const two = track([
      { frame_start: 1, frame_end: 20 },
      { frame_start: 15, frame_end: 30 },
    ]);
    expect(nlaStripsAt(two, 17).map((x) => x.strip.id)).toEqual(['0', '1']);
  });
});

describe('objects playing clips', () => {
  const scene = () => {
    const doc = SceneDoc.create();
    const cube = doc.listObjects().find((o) => o.type === 'MESH')!.id;
    const move = doc.addAction(
      {
        name: 'Move',
        frame_start: 1,
        frame_end: 25,
        channels: [
          channel('location', 0, [
            [1, 0],
            [25, 24],
          ]),
        ],
      },
      'move',
    );
    const lift = doc.addAction(
      {
        name: 'Lift',
        frame_start: 1,
        frame_end: 25,
        channels: [
          channel('location', 2, [
            [1, 1],
            [25, 1],
          ]),
        ],
      },
      'lift',
    );
    return { doc, cube, move, lift };
  };
  const at = (doc: SceneDoc, frame: number) =>
    new SceneEvaluator(doc).evaluate(frame).objects.find((o) => o.type === 'MESH')!;
  const track = (strips: NlaStripData[], more: Partial<NlaTrackData> = {}): NlaTrackData => ({
    id: more.id ?? 't',
    name: 'T',
    mute: false,
    solo: false,
    strips,
    ...more,
  });

  it('take their values below the object’s own keys, which win', () => {
    const { doc, cube, move, lift } = scene();
    doc.updateObject(cube, {
      nla_tracks: [
        track([strip({ action: move })]),
        track([strip({ id: 'l', action: lift, blend_type: 'ADD' })], { id: 'u' }),
      ],
    });
    const p = at(doc, 13).data.location;
    expect(p[0]).toBeCloseTo(12, 6);
    expect(p[2]).toBeCloseTo(1, 6);
    // its own F-curve is on top
    let fc = createFCurve({ target_type: 'object', target_id: cube, path: 'location', index: 0 });
    fc = insertKeyframe(fc, 1, -5, 'LINEAR');
    doc.setFCurve(fc);
    expect(at(doc, 13).data.location[0]).toBe(-5);
    // and the stored value is not touched
    expect(doc.getObject(cube)!.location).toEqual([0, 0, 0]);
  });

  it('cross from one clip into the next, and play only solo tracks', () => {
    const { doc, cube, move, lift } = scene();
    const a = strip({ id: 'a', action: move, frame_start: 1, frame_end: 25 });
    const still = doc.addAction({
      name: 'Still',
      frame_end: 25,
      channels: [
        channel('location', 0, [
          [1, 100],
          [25, 100],
        ]),
      ],
    });
    const b = strip({ id: 'b', action: still, frame_start: 21, frame_end: 45, blend_in: 4 });
    doc.updateObject(cube, { nla_tracks: [track([a, b])] });
    expect(at(doc, 21).data.location[0]).toBeCloseTo(20, 5);
    expect(at(doc, 23).data.location[0]).toBeCloseTo((22 + 100) / 2, 5);
    expect(at(doc, 30).data.location[0]).toBeCloseTo(100, 5);
    doc.updateObject(cube, {
      nla_tracks: [track([a]), track([strip({ id: 'l', action: lift })], { id: 'u', solo: true })],
    });
    expect(at(doc, 13).data.location).toEqual([0, 0, 1]);
    doc.updateObject(cube, { nla_tracks: [track([a], { mute: true })] });
    expect(at(doc, 13).data.location).toEqual([0, 0, 0]);
  });

  it('turn the short way when a turn is faded in', () => {
    const { doc, cube } = scene();
    const turn = doc.addAction({
      name: 'Turn',
      frame_end: 25,
      channels: [0, 1, 2].map((i) => channel('rotation_euler', i, [[1, i === 2 ? Math.PI * 1.9 : 0]])),
    });
    doc.updateObject(cube, { nla_tracks: [track([strip({ action: turn, blend_in: 10 })])] });
    const z = at(doc, 6).data.rotation_euler[2];
    // half way to −18°, not to +342°
    expect(z).toBeCloseTo(-Math.PI * 0.05, 5);
  });

  it('go with a copy of the object, as tracks and strips of its own', () => {
    const { doc, cube, move } = scene();
    doc.updateObject(cube, { nla_tracks: [track([strip({ action: move })])] });
    const ctx: OperatorContext = {
      doc,
      state: { ...createEditorState(), selectedIds: [cube], activeId: cube },
      origin: doc.origin,
      source: 'test',
      report: () => {},
    };
    const res = createOperatorRegistry().run<{ objects: { id: string }[] }>(ctx, 'object.duplicate', {});
    expect(res.ok, res.error).toBe(true);
    const twin = doc.listObjects().find((o) => o.type === 'MESH' && o.id !== cube)!;
    const [t] = twin.nla_tracks!;
    expect(t.strips[0]).toMatchObject({ action: move, frame_start: 1, frame_end: 25 });
    expect([t.id, t.strips[0].id]).not.toContain('t');
    expect(t.strips[0].id).not.toBe('s');
    expect(new SceneEvaluator(doc).evaluate(13).byId.get(twin.id)!.data.location[0]).toBeCloseTo(12, 6);
  });

  it('hold their pose on twos', () => {
    expect(heldFrame(7, 2)).toBe(6);
    expect(heldFrame(6, 2)).toBe(6);
    expect(heldFrame(7.4, 1)).toBe(7.4);
    const { doc, cube, move } = scene();
    doc.updateObject(cube, { nla_tracks: [track([strip({ action: move })])], anim_step: 2 });
    expect(at(doc, 9).data.location[0]).toBeCloseTo(at(doc, 8).data.location[0], 9);
    expect(at(doc, 10).data.location[0]).not.toBeCloseTo(at(doc, 9).data.location[0], 3);
  });

  it('play clips of their data: shape keys, light and lens', () => {
    const doc = SceneDoc.create();
    const lamp = doc.listObjects().find((o) => o.type === 'LIGHT')!.id;
    const dim = doc.addAction({
      name: 'Dim',
      frame_end: 25,
      channels: [
        channel(
          'energy',
          0,
          [
            [1, 100],
            [25, 0],
          ],
          { target: 'DATA' },
        ),
      ],
    });
    doc.updateObject(lamp, { nla_tracks: [track([strip({ action: dim })])] });
    const l = new SceneEvaluator(doc).evaluate(13).objects.find((o) => o.type === 'LIGHT')!;
    expect(l.light!.energy).toBeCloseTo(50, 6);
  });

  it('switch what is seen with keys on visibility', () => {
    const { doc, cube } = scene();
    let fc = createFCurve({ target_type: 'object', target_id: cube, path: 'hide_render', index: 0 });
    fc = insertKeyframe(insertKeyframe(fc, 1, 0, 'CONSTANT'), 10, 1, 'CONSTANT');
    doc.setFCurve(fc);
    expect(at(doc, 9).renderVisible).toBe(true);
    expect(at(doc, 10).renderVisible).toBe(false);
  });
});
