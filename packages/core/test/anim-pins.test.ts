import * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  createEditorState,
  createFCurve,
  createOperatorRegistry,
  exportScene,
  movedPins,
  renameBone,
  type EditorState,
  type OperatorContext,
  type Vec3,
} from '../src';

/* Contacts that last (docs/film-animation.md, "Contacts"): what is pinned stays, whatever is changed about a body. */

const registry = createOperatorRegistry();
let doc: SceneDoc;
let state: EditorState;
let reports: string[];

function run<R = any>(id: string, params?: unknown): R {
  const ctx: OperatorContext = {
    doc,
    state,
    origin: doc.origin,
    source: 'test',
    report: (_level, text) => void reports.push(text),
  };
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
const pins = (name: string) => object(name).pose.pins ?? [];
const apart = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
const person = (name: string, at: number[] = [0, 0, 0], facing_deg = 0) =>
  run('character.create', { preset: 'amara', name, location: at, facing_deg });
const named = (id: string, params: object, name: string) => {
  const had = new Set(doc.listObjects().map((o) => o.id));
  run(id, params);
  doc.updateObject(doc.listObjects().find((x) => !had.has(x.id))!.id, { name });
};
const box = (name: string, at: number[], scale: number[]) =>
  named('mesh.primitive_cube_add', { size: 1, location: at, scale }, name);
const keys = (name: string, path: string, index: number, at: [number, number][]) =>
  doc.setFCurve({
    ...createFCurve({ target_type: 'object', target_id: object(name).id, path, index }),
    keyframes: at.map(([frame, value]) => ({ frame, value, interpolation: 'LINEAR' as const })),
  } as never);
/** Where a bone is at a frame, in the world: 0 its head, 1 its end; or in the space of an object. */
const bone = (name: string, b: string, frame: number, along = 0.5, fs = new FrameState(doc, frame)): Vec3 => {
  const { matrix: m, length } = fs.boneMatrix(object(name).id, b)!;
  const l = length * along;
  return [m[12] + m[4] * l, m[13] + m[5] * l, m[14] + m[6] * l];
};
/** The farthest a bone goes between some frames (m). */
const swims = (name: string, b: string, frames: readonly number[], along = 0.5): number => {
  const at = frames.map((f) => bone(name, b, f, along));
  return Math.max(...at.map((p) => apart(p, at[0])));
};
/** The hips go about by 4 cm, as somebody who polishes the acting has them. */
const sway = (name: string, by = 0.04) => {
  const had = doc.listFCurves(object(name).id).filter((c) => c.path === 'pose.bones["hips"].location');
  const base = (i: number, f: number) => {
    const c = had.find((x) => x.index === i);
    return c?.keyframes.find((k) => k.frame >= f)?.value ?? c?.keyframes.at(-1)?.value ?? 0;
  };
  for (const i of [0, 1, 2])
    keys(name, 'pose.bones["hips"].location', i, [
      [1, base(i, 1)],
      [30, base(i, 30)],
      [40, base(i, 40) + by],
      [50, base(i, 50) - by],
      [60, base(i, 60) + (i === 1 ? -by : 0)],
      [70, base(i, 70)],
    ]);
};
const HELD = [30, 35, 40, 45, 50, 55, 60, 65, 70];

beforeEach(() => {
  doc = SceneDoc.create({ empty: true });
  doc.updateScene({ fps: 24 });
  state = createEditorState();
  reports = [];
});

describe('anim.pin', () => {
  it('keeps hands and feet within 2 mm while the hips move, which swim without it', () => {
    person('Ann');
    box('Table', [0, -0.68, 0.76], [1.3, 0.8, 0.05]);
    for (const [hand, x] of [
      ['left', 0.17],
      ['right', -0.17],
    ] as const)
      run('anim.reach', { actor: 'Ann', hand, object: 'Table', point: [x, 0.38, 0.5], frame: 30, until: 70 });
    expect(pins('Ann')).toEqual([]);
    const bare = doc.toSnapshot();
    sway('Ann');
    expect(swims('Ann', 'hand.L', HELD)).toBeGreaterThan(0.03);
    expect(swims('Ann', 'foot.L', HELD, 1)).toBeGreaterThan(0.03);

    doc = SceneDoc.fromSnapshot(bare);
    const r = run('anim.pin', {
      actor: 'Ann',
      parts: ['hand.L', 'hand.R'],
      object: 'Table',
      from: 30,
      until: 70,
    });
    run('anim.pin', { actor: 'Ann', parts: ['foot.L', 'foot.R'], from: 30, until: 70 });
    expect(r.pins.map((p: any) => [p.part, p.on, p.from, p.until])).toEqual([
      ['hand.L', 'Table', 30, 70],
      ['hand.R', 'Table', 30, 70],
    ]);
    sway('Ann');
    for (const S of ['L', 'R']) {
      expect(swims('Ann', `hand.${S}`, HELD)).toBeLessThan(0.002);
      expect(swims('Ann', `foot.${S}`, HELD, 1)).toBeLessThan(0.002);
    }
    // the hips did move, and no limb was stretched
    expect(swims('Ann', 'hips', HELD, 0)).toBeGreaterThan(0.03);
    for (const [a, b] of [
      ['upper_arm.L', 'forearm.L'],
      ['thigh.R', 'shin.R'],
    ])
      expect(apart(bone('Ann', a, 50, 1), bone('Ann', b, 50, 0))).toBeLessThan(1e-4);
  }, 60_000);

  it('goes along with what it is pinned to, on keys it gets later', () => {
    person('Ann');
    box('Crate', [-0.25, -0.45, 1], [0.2, 0.2, 0.2]);
    run('anim.reach', { actor: 'Ann', hand: 'right', object: 'Crate', frame: 30, until: 70, pin: true });
    const rest = apart(bone('Ann', 'hand.R', 50), [-0.25, -0.45, 1]);
    keys('Crate', 'location', 0, [
      [30, -0.25],
      [50, -0.15],
      [70, -0.25],
    ]);
    expect(apart(bone('Ann', 'hand.R', 50), [-0.15, -0.45, 1])).toBeCloseTo(rest, 3);
  }, 60_000);

  it('comes and goes over the frames it is given, and is silent outside', () => {
    person('Ann');
    const plain = [10, 15, 20, 40, 60, 65, 70].map((f) => bone('Ann', 'hand.L', f));
    run('anim.pin', {
      actor: 'Ann',
      parts: ['hand.L'],
      point: [0.3, -0.3, 1.1],
      from: 20,
      until: 60,
      ease_in: 8,
      ease_out: 6,
    });
    const now = [10, 15, 20, 40, 60, 65, 70].map((f) => bone('Ann', 'hand.L', f));
    expect(apart(now[0], plain[0])).toBeLessThan(1e-9);
    expect(apart(now[6], plain[6])).toBeLessThan(1e-9);
    expect(apart(now[2], now[3])).toBeLessThan(0.002);
    expect(apart(now[2], now[4])).toBeLessThan(0.002);
    // on the way in between
    for (const i of [1, 5]) {
      expect(apart(now[i], plain[i])).toBeGreaterThan(0.01);
      expect(apart(now[i], now[3])).toBeGreaterThan(0.01);
    }
  });

  it('has back and hips come along with what an arm is too short for, and says what stays short', () => {
    person('Ann');
    const far = { actor: 'Ann', parts: ['hand.R'], point: [-0.25, -0.55, 0.95], from: 10, until: 40 };
    const reached = run('anim.pin', far);
    expect(reached.pins[0].misses_m).toBeLessThan(0.002);
    expect(reached.warnings).toBeUndefined();
    const stiff = run('anim.pin', { ...far, give: 0 });
    expect(stiff.pins[0].misses_m).toBeGreaterThan(0.05);
    expect(stiff.warnings[0]).toMatch(/Ann's right hand stays \d+ cm short of its place .*frames 10 to 40/);
    const gone = run('anim.pin', { ...far, point: [-0.3, -3, 1] });
    expect(gone.pins[0].misses_m).toBeGreaterThan(1);
    expect(gone.pins[0].misses_frames).toEqual([10, 40]);
  });

  it('leans an elbow on a bar and a knee on the ground, and the hand goes on with what it does', () => {
    person('Ann');
    keys('Ann', 'pose.bones["forearm.R"].rotation_euler', 0, [
      [10, -0.6],
      [20, -1.6],
      [30, -0.6],
    ]);
    const r = run('anim.pin', {
      actor: 'Ann',
      parts: ['elbow.R'],
      point: [-0.3, -0.3, 1],
      from: 10,
      until: 30,
    });
    expect(r.pins[0]).toMatchObject({ turn: 'free', misses_m: 0 });
    for (const f of [10, 15, 20, 30])
      expect(apart(bone('Ann', 'forearm.R', f, 0), [-0.3, -0.3, 1])).toBeLessThan(0.002);
    expect(apart(bone('Ann', 'hand.R', 10), bone('Ann', 'hand.R', 20))).toBeGreaterThan(0.1);
    // a hand that is pinned too goes where it can with the elbow there
    run('anim.pin', { actor: 'Ann', parts: ['hand.R'], point: [-0.25, -0.35, 1.25], from: 10, until: 30 });
    expect(apart(bone('Ann', 'forearm.R', 15, 0), [-0.3, -0.3, 1])).toBeLessThan(0.002);
    expect(swims('Ann', 'hand.R', [10, 15, 20, 25, 30])).toBeLessThan(0.002);
  });

  it('gives a part one place at a time', () => {
    person('Ann');
    run('anim.pin', { actor: 'Ann', parts: ['foot.L'], from: 1, until: 60 });
    run('anim.pin', { actor: 'Ann', parts: ['foot.L'], from: 20, until: 30 });
    expect(pins('Ann').map((p) => [p.from, p.until])).toEqual([
      [1, 19],
      [20, 30],
      [31, 60],
    ]);
    expect(new Set(pins('Ann').map((p) => p.id)).size).toBe(3);
  });

  it('holds a broom in both hands: the second one follows the first', () => {
    person('Ann');
    named('mesh.primitive_cylinder_add', { radius: 0.014, depth: 1.3, location: [-0.1, -0.3, 0.8] }, 'Broom');
    run('anim.reach', { actor: 'Ann', hand: 'right', object: 'Broom', point: [0, 0, 0.35], frame: 20 });
    const r = run('desk.actor_hold', {
      actor: 'Ann',
      prop: 'Broom',
      hand: 'right',
      frame: 20,
      release_frame: 80,
      hang: false,
      both_hands: true,
    });
    expect(r.pins).toHaveLength(1);
    expect(pins('Ann')[0]).toMatchObject({ part: 'hand.L', object: object('Broom').id });
    const along = (f: number) => {
      const fs = new FrameState(doc, f);
      const m = fs.world(object('Broom').id)!;
      return apart(bone('Ann', 'hand.L', f, 0.5, fs), [m[12], m[13], m[14]]);
    };
    const was = along(50);
    // the arm that leads moves, the other one stays on the handle
    keys('Ann', 'pose.bones["upper_arm.R"].rotation_euler', 0, [
      [30, -0.4],
      [50, -0.8],
      [75, -0.4],
    ]);
    const spread = [35, 45, 55, 65].map(along);
    for (const d of spread) expect(Math.abs(d - was)).toBeLessThan(0.002);
  }, 60_000);

  it('lets two hold both hands while the ground turns under them', () => {
    person('Ann', [0, 0.36, 0]);
    person('Bea', [0, -0.36, 0], 180);
    for (const [hand, x] of [
      ['right', -0.2],
      ['left', 0.2],
    ] as const)
      run('anim.pin', {
        actor: 'Ann',
        parts: [`hand.${hand === 'left' ? 'L' : 'R'}`],
        point: [x, 0, 1.05],
        from: 20,
        until: 70,
      });
    run('anim.pin', {
      actor: 'Bea',
      parts: ['hand.L'],
      who: 'Ann',
      bone: 'hand.R',
      point: [0, 0.06, 0],
      from: 20,
      until: 70,
    });
    run('anim.pin', {
      actor: 'Bea',
      parts: ['hand.R'],
      who: 'Ann',
      bone: 'hand.L',
      point: [0, 0.06, 0],
      from: 20,
      until: 70,
    });
    sway('Bea');
    const gap = (f: number) => {
      const fs = new FrameState(doc, f);
      return [
        apart(bone('Ann', 'hand.R', f, 0.5, fs), bone('Bea', 'hand.L', f, 0.5, fs)),
        apart(bone('Ann', 'hand.L', f, 0.5, fs), bone('Bea', 'hand.R', f, 0.5, fs)),
      ];
    };
    const at = gap(30);
    for (const f of [40, 50, 60]) gap(f).forEach((d, i) => expect(Math.abs(d - at[i])).toBeLessThan(0.002));
  }, 60_000);

  it('refuses a hand that would hold on to itself, and names the way round', () => {
    person('Ann');
    person('Bea', [0, -0.8, 0], 180);
    box('Cup', [-0.3, -0.3, 1], [0.1, 0.1, 0.1]);
    run('desk.actor_hold', { actor: 'Ann', prop: 'Cup', hand: 'right', frame: 10 });
    expect(refused('anim.pin', { actor: 'Ann', parts: ['hand.R'], object: 'Cup', from: 20 })).toMatch(
      /right hand cannot hold on to Cup, which hangs on it itself \(Cup → Ann's right hand\)/,
    );
    run('anim.pin', { actor: 'Ann', parts: ['hand.L'], who: 'Bea', bone: 'hand.R', from: 20 });
    expect(
      refused('anim.pin', { actor: 'Bea', parts: ['hand.R'], who: 'Ann', bone: 'hand.L', from: 20 }),
    ).toMatch(/hangs on it itself/);
    // what was pinned to a thing before the hand takes it, lets go there
    person('Cal', [2, 0, 0]);
    box('Mug', [1.75, -0.4, 1], [0.1, 0.1, 0.1]);
    run('anim.reach', { actor: 'Cal', hand: 'right', object: 'Mug', frame: 20, until: 60, pin: true });
    run('desk.actor_hold', { actor: 'Cal', prop: 'Mug', hand: 'right', frame: 30 });
    expect(pins('Cal').map((p) => p.until)).toEqual([29]);
    for (const f of [25, 29, 30, 45]) expect(new FrameState(doc, f).pose(object('Cal').id)).not.toBeNull();
  }, 60_000);

  it('is the same whatever is asked first', () => {
    person('Ann');
    box('Crate', [-0.25, -0.45, 1], [0.2, 0.2, 0.2]);
    run('anim.reach', { actor: 'Ann', hand: 'right', object: 'Crate', frame: 30, until: 70, pin: true });
    sway('Ann');
    const a = new FrameState(doc, 47);
    const first = bone('Ann', 'chest', 47, 1, a);
    const hand = bone('Ann', 'hand.R', 47, 1, a);
    const b = new FrameState(doc, 47);
    expect(bone('Ann', 'hand.R', 47, 1, b)).toEqual(hand);
    b.world(object('Crate').id);
    expect(bone('Ann', 'chest', 47, 1, b)).toEqual(first);
  }, 60_000);
});

describe('what else pins are for', () => {
  it('leaves somebody without pins as they are, and a document without a word of them', () => {
    person('Ann');
    run('anim.reach', { actor: 'Ann', hand: 'right', point: [-0.25, -0.45, 1.1], frame: 20 });
    expect('pins' in object('Ann').pose).toBe(false);
    const before = JSON.stringify(doc.toSnapshot());
    const made = run('anim.pin', { actor: 'Ann', parts: ['foot.L'], from: 5 });
    run('anim.pin_remove', { actor: 'Ann', pins: [made.pins[0].id] });
    expect(JSON.stringify(doc.toSnapshot())).toBe(before);
  });

  it('is shown elsewhere while somebody drags it, just as it is stored after', () => {
    person('Ann');
    run('anim.pin', { actor: 'Ann', parts: ['hand.R'], from: 1, until: 40 });
    const [pin] = pins('Ann');
    const place = pin.place.map((v, i) => v + [0.03, -0.08, 0.1][i]) as Vec3;
    const before = JSON.stringify(doc.toSnapshot());
    const dragged = new FrameState(doc, 20, null, {
      preview: { pins: new Map([[object('Ann').id, [{ ...pin, place }]]]) },
    });
    const shown = bone('Ann', 'hand.R', 20, 0, dragged);
    expect(apart(shown, bone('Ann', 'hand.R', 20, 0))).toBeGreaterThan(0.1);
    expect(JSON.stringify(doc.toSnapshot())).toBe(before);
    run('anim.pin_update', { actor: 'Ann', pins: [pin.id], point: place });
    expect(apart(shown, bone('Ann', 'hand.R', 20, 0))).toBeLessThan(1e-9);
  });

  it('is undone in one step', () => {
    person('Ann');
    const before = JSON.stringify(doc.toSnapshot());
    const undo = new Y.UndoManager([...doc.ydoc.share.values()] as any, {
      trackedOrigins: new Set([doc.origin]),
      captureTimeout: 0,
    });
    run('anim.pin', { actor: 'Ann', parts: ['foot.L', 'foot.R', 'hips'], from: 5, until: 30 });
    expect(undo.undoStack).toHaveLength(1);
    undo.undo();
    expect(JSON.stringify(doc.toSnapshot())).toBe(before);
  });

  it('is changed, listed and taken out', () => {
    person('Ann');
    box('Crate', [0.3, -0.35, 0.9], [0.2, 0.2, 0.2]);
    const id = run('anim.pin', {
      actor: 'Ann',
      parts: ['hand.L'],
      point: [0.3, -0.35, 1.05],
      from: 10,
      until: 40,
    }).pins[0].id;
    const u = run('anim.pin_update', {
      actor: 'Ann',
      pins: [id],
      until: 50,
      move: [0, 0, 0.1],
      object: 'Crate',
    });
    expect(u.pins[0]).toMatchObject({ on: 'Crate', from: 10, until: 50, at: [0.3, -0.35, 1.15] });
    expect(run('anim.pin_list', {}).people[0]).toMatchObject({ actor: 'Ann' });
    expect(refused('anim.pin_update', { actor: 'Ann', pins: ['nope'] })).toMatch(/there are hand\.L@10/);
    expect(refused('anim.pin_update', { actor: 'Ann', pins: [id], from: 60 })).toMatch(/before it begins/);
    // what it held on to is gone: told, and no harm done
    doc.removeObject(object('Crate').id);
    expect(run('anim.pin_list', { actor: 'Ann' }).people[0].pins[0]).toMatchObject({ misses_m: null });
    expect(new FrameState(doc, 20).pose(object('Ann').id)).not.toBeNull();
    run('anim.pin_remove', { actor: 'Ann', frame: 20 });
    expect(pins('Ann')).toEqual([]);
  });

  it('goes along into a copy, a clip of a glTF file and a renamed bone', () => {
    person('Ann');
    run('anim.pin', { actor: 'Ann', parts: ['hand.R'], who: 'Ann', bone: 'chest', from: 10, until: 40 });
    run('anim.pin', { actor: 'Ann', parts: ['foot.L'], point: [0.2, -0.25, 0.1], from: 10, until: 40 });
    run('object.select', { objects: ['Ann'] });
    run('object.duplicate', { offset: [1, 0, 0] });
    const copy = object('Ann.001');
    expect(copy.pose.pins!.map((p) => p.object)).toEqual([null, copy.id]);
    doc.updateScene({ frame_start: 1, frame_end: 45 });
    const { data } = exportScene(doc, 'gltf', {});
    const json = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data as Uint8Array));
    expect(json.animations?.length).toBeGreaterThan(0);
    renameBone(doc, copy.data!, 'chest', 'breast');
    expect(object('Ann.001').pose.pins!.map((p) => p.bone)).toEqual([null, 'breast']);
    expect(pins('Ann').map((p) => p.bone)).toEqual([null, 'chest']);
  }, 60_000);

  it('moves in time with the keys of a shot', () => {
    person('Ann');
    run('anim.pin', { actor: 'Ann', parts: ['foot.L'], from: 10, until: 40 });
    run('anim.pin', { actor: 'Ann', parts: ['foot.R'], from: 50, until: 60 });
    const at = (pin: { from: number; until: number }[]) => pin.map((p) => [p.from, p.until]);
    expect(at(movedPins(pins('Ann'), (f) => (f > 45 ? f + 12 : f)))).toEqual([
      [10, 40],
      [62, 72],
    ]);
    // the frames from 45 to 65 are cut
    expect(at(movedPins(pins('Ann'), (f) => (f > 65 ? f - 20 : Math.min(f, 45))))).toEqual([[10, 40]]);
  });

  it('bakes what is held into a clip', () => {
    person('Ann');
    run('anim.pin', { actor: 'Ann', parts: ['hand.L'], point: [0.3, -0.35, 1.05], from: 10, until: 40 });
    const held = bone('Ann', 'hand.L', 25);
    run('action.create_from', { object: 'Ann', from: 1, to: 50, name: 'hold', bake: true });
    run('anim.pin_remove', { actor: 'Ann' });
    expect(apart(bone('Ann', 'hand.L', 25), held)).toBeGreaterThan(0.1);
    run('nla.strip_add', { object: 'Ann', action: 'hold', frame: 1 });
    expect(apart(bone('Ann', 'hand.L', 25), held)).toBeLessThan(0.01);
  }, 60_000);

  it('lets go of the ground when somebody walks off, and keeps what comes along', () => {
    person('Ann');
    run('anim.pin', { actor: 'Ann', parts: ['foot.L', 'foot.R', 'hips'], from: 1, until: 200 });
    run('anim.pin', { actor: 'Ann', parts: ['hand.L'], point: [0.3, -0.35, 1.05], from: 1, until: 200 });
    run('anim.pin', { actor: 'Ann', parts: ['hand.R'], who: 'Ann', bone: 'chest', from: 1, until: 200 });
    run('desk.actor_move', { actor: 'Ann', points: [[0, -3, 0]], frame_start: 40 });
    expect(reports.join()).toMatch(/The walk lets go of what was pinned from frame 40 on: .*left foot/);
    expect(Object.fromEntries(pins('Ann').map((p) => [p.part, p.until]))).toEqual({
      'foot.L': 39,
      'foot.R': 39,
      hips: 39,
      'hand.L': 39,
      'hand.R': 200,
    });
  }, 60_000);

  it('holds the hands of a hug on the other one, and those of a hand in hand', () => {
    person('Ann', [0, 0.5, 0]);
    person('Bea', [0, -0.5, 0], 180);
    const r = run('action.together', { who: ['Ann', 'Bea'], what: 'hug', frame: 10, pin: true });
    expect(r.pins.length).toBeGreaterThanOrEqual(2);
    for (const p of [...pins('Ann'), ...pins('Bea')]) expect(p.bone).toBeTruthy();
    const p = pins('Ann')[0];
    const f = [0.1, 0.5, 0.9].map((k) => Math.round(p.from + k * (p.until - p.from)));
    const on = (frame: number) => {
      const fs = new FrameState(doc, frame);
      return apart(bone('Ann', p.part, frame, 0.55, fs), bone('Bea', p.bone!, frame, 0, fs));
    };
    for (const x of f) expect(Math.abs(on(x) - on(f[0]))).toBeLessThan(0.006);
  }, 60_000);
});
