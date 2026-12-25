import * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  HUMAN_CLIPS,
  SceneDoc,
  createEditorState,
  createOperatorRegistry,
  mirrorClip,
  transformPoint3,
  type EditorState,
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
  try {
    run(id, params);
  } catch (e) {
    text = (e as Error).message;
  }
  expect(text).not.toBe('');
  expect(JSON.stringify(doc.toSnapshot())).toBe(before);
  return text;
};
const object = (name: string) => doc.resolveObject(name)!;
const apart = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
/** A place along the hand bone in the world, as the scene is evaluated: 0 the wrist, 1 its end. */
const hand = (name: string, S: 'L' | 'R', frame: number, along = 0.5): Vec3 => {
  const b = new FrameState(doc, frame).boneMatrix(object(name).id, `hand.${S}`)!;
  const [m, l] = [b.matrix, b.length * along];
  return [m[12] + m[4] * l, m[13] + m[5] * l, m[14] + m[6] * l];
};
const world = (name: string, frame: number) => new FrameState(doc, frame).world(object(name).id)!;
const person = (kind: string, name: string, at: number[] = [0, 0, 0], facing_deg = 0) =>
  run('desk.actor_add', { kind, name, location: at, facing_deg });
const named = (id: string, params: object, name: string) => {
  const had = new Set(doc.listObjects().map((o) => o.id));
  run(id, params);
  const o = doc.listObjects().find((x) => !had.has(x.id))!;
  doc.updateObject(o.id, { name });
};
const box = (name: string, at: number[], scale: number[]) =>
  named('mesh.primitive_cube_add', { size: 1, location: at, scale }, name);
const rod = (name: string, at: number[], radius = 0.02, depth = 0.6) =>
  named('mesh.primitive_cylinder_add', { radius, depth, location: at }, name);

beforeEach(() => {
  doc = SceneDoc.create({ empty: true });
  state = createEditorState();
});

describe('anim.reach', () => {
  it('has a hand on a place, keeps it there and takes it back', () => {
    person('man', 'Ann');
    const r = run('anim.reach', {
      actor: 'Ann',
      point: [-0.25, -0.45, 1.15],
      hand: 'right',
      frame: 30,
      until: 40,
    });
    expect(r.hands).toHaveLength(1);
    expect(r.hands[0].misses_m).toBeLessThan(0.01);
    for (const f of [30, 35, 40]) expect(apart(hand('Ann', 'R', f), [-0.25, -0.45, 1.15])).toBeLessThan(0.05);
    // the other arm hangs, and the hand is back at the end
    expect(hand('Ann', 'L', 35)[2]).toBeLessThan(0.95);
    expect(apart(hand('Ann', 'R', r.frame_end + 1), hand('Ann', 'R', 1))).toBeLessThan(0.02);
  });

  it('closes round a bar from the side the hand comes from', () => {
    person('woman', 'Ann');
    rod('Bar', [-0.2, -0.45, 1.05], 0.015, 0.7);
    run('anim.reach', { actor: 'Ann', object: 'Bar', frame: 25, until: 35 });
    const h = hand('Ann', 'R', 30);
    // the palm on the rod: its middle is a hand's thickness off the axis
    expect(Math.hypot(h[0] + 0.2, h[1] + 0.45)).toBeLessThan(0.065);
    // across it: a level hand on an upright bar
    const [a, b] = [hand('Ann', 'R', 30, 0), hand('Ann', 'R', 30, 1)];
    expect(Math.abs(b[2] - a[2]) / apart(a, b)).toBeLessThan(0.75);
  });

  it('takes by its handle what has one', () => {
    person('man', 'Ann');
    const at = [-0.25, -0.5, 1.1];
    for (const name of ['Lantern', 'Parcel']) box(name, at, [0.12, 0.12, 0.3]);
    run('anim.reach', { actor: 'Ann', object: 'Lantern', hand: 'right', frame: 30, until: 40 });
    const high = hand('Ann', 'R', 35)[2];
    expect(Math.abs(high - 1.25)).toBeLessThan(0.05);
    run('anim.reach', { actor: 'Ann', object: 'Parcel', hand: 'right', frame: 90, until: 100 });
    expect(hand('Ann', 'R', 95)[2]).toBeLessThan(high - 0.05);
  });

  it('goes along with what moves', () => {
    person('man', 'Ann');
    box('Tray', [-0.2, -0.5, 1], [0.3, 0.2, 0.05]);
    doc.setFCurve({
      target_type: 'object',
      target_id: object('Tray').id,
      path: 'location',
      index: 2,
      extrapolation: 'CONSTANT',
      keyframes: [
        { frame: 20, value: 1, interpolation: 'LINEAR' },
        { frame: 50, value: 1.25, interpolation: 'LINEAR' },
      ],
    } as any);
    run('anim.reach', { actor: 'Ann', object: 'Tray', hand: 'right', frame: 25, until: 48 });
    const [a, b] = [hand('Ann', 'R', 25), hand('Ann', 'R', 48)];
    expect(b[2] - a[2]).toBeCloseTo((0.25 * 23) / 30, 1);
  });

  it('bends the back for what is low and says where to stand for what is far', () => {
    person('man', 'Ann');
    const low = run('anim.reach', { actor: 'Ann', point: [-0.15, -0.5, 0.55], hand: 'right', frame: 30 });
    expect(low.leans_deg).toBeGreaterThan(10);
    expect(low.hands[0].misses_m).toBeLessThan(0.03);
    // the feet stay where they are
    for (const S of ['L', 'R']) {
      const foot = (f: number) => {
        const m = new FrameState(doc, f).boneMatrix(object('Ann').id, `foot.${S}`)!.matrix;
        return [m[12], m[13], m[14]];
      };
      expect(apart(foot(30), foot(1))).toBeLessThan(0.02);
    }
    const far = run('anim.reach', { actor: 'Ann', point: [2, -2, 1], frame: 90 });
    expect(far.hands[0].misses_m).toBeGreaterThan(1);
    expect(far.warnings.join(' ')).toMatch(/stays \d+ cm short.*desk\.actor_move/);
    expect(apart(far.stand_at, [2, -2])).toBeLessThan(0.8);
  });

  it('walks there when asked to', () => {
    person('woman', 'Ann');
    box('Table', [1.5, -2, 0.4], [0.8, 0.6, 0.8]);
    const r = run('anim.reach', { actor: 'Ann', object: 'Table', at: 'top', frame: 1, go_there: true });
    expect(r.hands[0].misses_m).toBeLessThan(0.03);
    const [from] = r.hands[0].frames;
    expect(from).toBeGreaterThan(30);
    expect(hand('Ann', r.hands[0].hand === 'left' ? 'L' : 'R', from)[2]).toBeGreaterThan(0.78);
    // before the table, not in it
    const m = world('Ann', from);
    expect(Math.abs(m[12] - 1.5) > 0.45 || Math.abs(m[13] + 2) > 0.35).toBe(true);
  });

  it('keeps two hands apart on one thing', () => {
    person('man', 'Ann');
    rod('Bar', [0, -0.42, 1.1], 0.015, 0.9);
    run('anim.reach', { actor: 'Ann', object: 'Bar', hand: 'both', frame: 25, until: 35 });
    expect(apart(hand('Ann', 'L', 30), hand('Ann', 'R', 30))).toBeGreaterThan(0.06);
  });

  it('touches somebody', () => {
    person('man', 'Ann');
    person('child', 'Bo', [-0.1, -0.5, 0], 180);
    run('anim.reach', { actor: 'Ann', who: 'Bo', part: 'shoulder', frame: 30, until: 40 });
    const near = ['L', 'R'].map((S) => {
      const m = new FrameState(doc, 35).boneMatrix(object('Bo').id, `upper_arm.${S}`)!.matrix;
      return Math.min(...(['L', 'R'] as const).map((H) => apart(hand('Ann', H, 35), [m[12], m[13], m[14]])));
    });
    expect(Math.min(...near)).toBeLessThan(0.13);
  });

  it('is one step to undo, comes out the same twice and is refused in words', () => {
    person('man', 'Ann');
    const undo = new Y.UndoManager([...doc.ydoc.share.values()] as any, {
      trackedOrigins: new Set([doc.origin]),
    });
    const before = JSON.stringify(doc.toSnapshot());
    const p = { actor: 'Ann', point: [-0.3, -0.4, 1.2], frame: 20 };
    run('anim.reach', p);
    const first = JSON.stringify(doc.listFCurves(object('Ann').id).map((c) => c.keyframes));
    undo.undo();
    expect(JSON.stringify(doc.toSnapshot())).toBe(before);
    run('anim.reach', p);
    expect(JSON.stringify(doc.listFCurves(object('Ann').id).map((c) => c.keyframes))).toBe(first);
    expect(refused('anim.reach', { actor: 'Ann', frame: 20 })).toMatch(/what to reach for/);
    expect(refused('anim.reach', { actor: 'Ann', object: 'Nothing', frame: 20 })).toMatch(
      /no object 'Nothing'/,
    );
    expect(refused('anim.reach', { actor: 'Ann', who: 'Ann', frame: 20 })).toMatch(/gesture/);
    person('dog', 'Rex', [3, 0, 0]);
    expect(refused('anim.reach', { actor: 'Rex', point: [0, 0, 1], frame: 20 })).toMatch(/no hands/);
  });
});

describe('clips whose hands have a place', () => {
  it('say when a hand has hold of the thing, inside their length and on both sides mirrored', () => {
    const withHands = HUMAN_CLIPS.filter((c) => c.contacts?.length);
    expect(withHands.map((c) => c.id)).toEqual(
      expect.arrayContaining([
        'tap_glass',
        'shake_lever',
        'turn_wheel',
        'push',
        'pull',
        'pick_up',
        'put_down',
      ]),
    );
    for (const c of withHands) {
      for (const x of c.contacts!) {
        expect(x.t, c.id).toBeGreaterThanOrEqual(0);
        expect(x.to ?? x.t, c.id).toBeGreaterThanOrEqual(x.t);
        expect(x.to ?? x.t, c.id).toBeLessThanOrEqual(c.seconds);
      }
      const back = mirrorClip(mirrorClip(c));
      expect(back.contacts).toEqual(c.contacts);
    }
  });

  it('shake a lever with the hand on it', () => {
    person('child', 'Mia');
    rod('Lever', [-0.12, -0.36, 0.72], 0.014, 0.4);
    const r = run('action.apply', {
      actor: 'Mia',
      clip: 'shake_lever',
      frame: 1,
      reach: { object: 'Lever' },
    });
    const { from, to } = r.reach.hands?.[0]?.frames
      ? { from: r.reach.hands[0].frames[0], to: r.reach.hands[0].frames[1] }
      : { from: 0, to: 0 };
    expect(to).toBeGreaterThan(from);
    const S = r.reach.hands[0].hand === 'left' ? 'L' : 'R';
    for (let f = from; f <= to; f += 3) {
      const h = hand('Mia', S, f);
      expect(Math.hypot(h[0] + 0.12, h[1] + 0.36), `frame ${f}`).toBeLessThan(0.07);
    }
  });

  it('turn a wheel with the hands on its rim', () => {
    person('man', 'Walt');
    run('set.prop', {
      model: 'ship_wheel',
      location: [0, -0.45, 1.05],
      rotation_z: 0,
      params: { radius: 0.3 },
    });
    const w = doc.listObjects().find((o) => /wheel/i.test(o.name))!;
    const r = run('action.apply', { actor: 'Walt', clip: 'turn_wheel', frame: 1, reach: { object: w.id } });
    expect(Math.max(...r.reach.hands.map((h: any) => h.misses_m))).toBeLessThan(0.03);
    expect(doc.listFCurves(w.id).some((c) => c.path === 'rotation_euler' && c.keyframes.length > 2)).toBe(
      true,
    );
    const back = (f: number, S: 'L' | 'R') => {
      const m = world(w.name, f);
      const h = hand('Walt', S, f);
      return apart(h, [m[12], m[13], m[14]]);
    };
    // at least one hand has the rim at any time
    for (let f = 40; f < 80; f += 4)
      expect(
        Math.min(...(['L', 'R'] as const).map((S) => Math.abs(back(f, S) - 0.3))),
        `frame ${f}`,
      ).toBeLessThan(0.08);
  });
});

describe('action.door', () => {
  const door = () => {
    run('set.prop', { model: 'door_leaf', location: [-0.5, 0, 0], params: { width: 0.95 } });
    return doc.listObjects().find((o) => /Door/.test(o.name))!;
  };
  const turned = (id: string, f: number) =>
    (new FrameState(doc, f).get<any>('object', id).rotation_euler[2] * 180) / Math.PI;

  it('opens a door away from who pushes it, the hand on the leaf', () => {
    const d = door();
    person('woman', 'Ann', [0.2, -1.6, 0], 180);
    const r = run('action.door', { actor: 'Ann', door: d.id, frame: 1, angle: 70 });
    expect(r.to_deg).toBe(70);
    expect(turned(d.id, r.door_start)).toBeCloseTo(0, 3);
    expect(turned(d.id, r.door_end)).toBeCloseTo(70, 1);
    const S = r.hands[0].hand === 'left' ? 'L' : 'R';
    for (let f = r.hands[0].frames[0]; f <= r.hands[0].frames[1]; f += 2) {
      const h = hand('Ann', S, f);
      const m = new FrameState(doc, f).world(d.id)!;
      const own = [h[0] - m[12], h[1] - m[13]];
      // off the plane of the leaf by the thickness of leaf and hand
      const off = Math.abs(own[0] * m[4] + own[1] * m[5]);
      expect(off, `frame ${f}`).toBeLessThan(0.11);
    }
    // behind it is the other side
    expect(r.behind_it[1]).toBeGreaterThan(0.5);
  });

  it('pulls it from beside its way, and closes it again', () => {
    const d = door();
    person('man', 'Ben', [0.2, -1.6, 0], 180);
    const r = run('action.door', { actor: 'Ben', door: d.id, frame: 1, swing: 'pull', angle: 80 });
    expect(turned(d.id, r.door_end)).toBeCloseTo(-80, 1);
    // the leaf does not go through who opens it
    const m = world('Ben', r.door_end);
    expect(Math.hypot(m[12] + 0.5, m[13])).toBeGreaterThan(1.05);
    const c = run('action.door', { actor: 'Ben', door: d.id, to: 'closed', frame: r.door_end + 5 });
    expect(turned(d.id, c.door_end)).toBeCloseTo(0, 1);
    expect(refused('action.door', { actor: 'Ben', door: d.id, to: 'closed', frame: c.door_end + 5 })).toMatch(
      /is closed/,
    );
  });

  it('refuses what does not hang on its origin', () => {
    person('man', 'Ben');
    box('Crate', [0, -1, 0.5], [1, 0.1, 1]);
    expect(refused('action.door', { actor: 'Ben', door: 'Crate', frame: 1 })).toMatch(
      /origin belongs on the hinge/,
    );
  });
});

describe('action.together', () => {
  const two = (a = 'man', b = 'child', gap = 1.4) => {
    person(a, 'Ann', [-gap, 0, 0], 90);
    person(b, 'Bo', [0, 0, 0], 0);
  };
  const bone = (name: string, b: string, f: number): Vec3 => {
    const m = new FrameState(doc, f).boneMatrix(object(name).id, b)!.matrix;
    return [m[12], m[13], m[14]];
  };

  it('hugs a child on the knees and somebody of the same size standing', () => {
    two();
    const r = run('action.together', { who: ['Ann', 'Bo'], what: 'hug', frame: 1 });
    expect(r.kneels).toBe('Ann');
    expect(Math.max(...r.hands.map((h: any) => h.misses_m))).toBeLessThan(0.04);
    const f = Math.round((r.touch_start + r.touch_end) / 2);
    // all four hands are behind the back of the other one, whose chest is between
    for (const [who, other] of [
      ['Ann', 'Bo'],
      ['Bo', 'Ann'],
    ])
      for (const S of ['L', 'R'] as const) {
        const [mine, its] = [bone(who, 'chest', f), bone(other, 'chest', f)];
        const h = hand(who, S, f);
        expect(apart(h.slice(0, 2), mine.slice(0, 2))).toBeGreaterThan(
          0.6 * apart(its.slice(0, 2), mine.slice(0, 2)),
        );
      }
    // up again at the end
    expect(bone('Ann', 'hips', r.frame_end)[2]).toBeCloseTo(bone('Ann', 'hips', 1)[2], 1);
    doc = SceneDoc.create({ empty: true });
    two('man', 'woman');
    expect(run('action.together', { who: ['Ann', 'Bo'], what: 'hug', frame: 1 }).kneels).toBeUndefined();
  });

  it('brings hands together whatever the heights', () => {
    for (const what of ['handshake', 'high_five', 'hand_in_hand'])
      for (const [a, b] of [
        ['man', 'child'],
        ['woman', 'man'],
      ]) {
        doc = SceneDoc.create({ empty: true });
        two(a, b);
        const r = run('action.together', { who: ['Ann', 'Bo'], what, frame: 1 });
        const S = (who: string) => (r.hands.find((h: any) => h.who === who).hand === 'left' ? 'L' : 'R');
        const f = r.touch_start + 1;
        const gap = apart(hand('Ann', S('Ann'), f, 0.55), hand('Bo', S('Bo'), f, 0.55));
        expect(gap, `${what} ${a} ${b}`).toBeLessThan(0.09);
      }
  });

  it('goes on hand in hand while both walk', () => {
    person('man', 'Ann', [-0.45, 0, 0], 0);
    person('child', 'Bo', [0, 0, 0], 0);
    for (const [name, x] of [
      ['Ann', -0.45],
      ['Bo', 0],
    ] as const)
      run('desk.actor_move', { actor: name, points: [[x, -3, 0]], frame_start: 1, frame_end: 90 });
    const r = run('action.together', {
      who: ['Ann', 'Bo'],
      what: 'hand_in_hand',
      frame: 5,
      until: 80,
      approach: 'none',
    });
    for (let f = r.touch_start; f <= 80; f += 8)
      expect(apart(hand('Ann', 'L', f, 0.55), hand('Bo', 'R', f, 0.55)), `frame ${f}`).toBeLessThan(0.1);
    expect(world('Bo', 80)[13]).toBeLessThan(-2);
  });

  it('gives a thing from hand to hand', () => {
    two('child', 'man');
    named('mesh.primitive_uv_sphere_add', { radius: 0.06, location: [-1.2, -0.3, 0.7] }, 'Ball');
    run('desk.actor_hold', { actor: 'Ann', prop: 'Ball', frame: 1 });
    const r = run('action.together', { who: ['Ann', 'Bo'], what: 'give', object: 'Ball', frame: 10 });
    const at = (f: number): Vec3 => transformPoint3(world('Ball', f), [0, 0, 0]);
    // both hands are at it for a moment, then it goes with the other one
    const mid = r.touch_end - 6;
    expect(apart(at(mid), hand('Ann', 'R', mid))).toBeLessThan(0.13);
    expect(apart(at(mid), hand('Bo', 'R', mid))).toBeLessThan(0.13);
    expect(apart(at(r.frame_end + 10), hand('Bo', 'R', r.frame_end + 10))).toBeLessThan(0.13);
    expect(apart(at(r.frame_end + 10), hand('Ann', 'R', r.frame_end + 10))).toBeGreaterThan(0.2);
    // it does not jump
    for (let f = r.touch_start - 10; f < r.frame_end; f++)
      expect(apart(at(f), at(f + 1)), `${f}`).toBeLessThan(0.09);
    expect(
      refused('action.together', {
        who: ['Ann', 'Bo'],
        what: 'give',
        object: 'Ball',
        frame: r.frame_end + 5,
      }),
    ).toMatch(/in the hand of somebody else/);
  });

  it('lays a hand on a shoulder and an arm round somebody', () => {
    for (const what of ['shoulder', 'arm_around']) {
      doc = SceneDoc.create({ empty: true });
      two('man', what === 'shoulder' ? 'child' : 'woman');
      const r = run('action.together', { who: ['Ann', 'Bo'], what, frame: 1 });
      expect(r.hands).toHaveLength(1);
      expect(r.hands[0].misses_m, what).toBeLessThan(0.05);
    }
  });

  it('refuses one person twice and a thing that nobody gives', () => {
    two();
    expect(refused('action.together', { who: ['Ann', 'Ann'], what: 'hug', frame: 1 })).toMatch(/different/);
    expect(refused('action.together', { who: ['Ann', 'Bo'], what: 'give', frame: 1 })).toMatch(/object/);
  });
});
