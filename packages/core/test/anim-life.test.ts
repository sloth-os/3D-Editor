import * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  chainsByName,
  createEditorState,
  createOperatorRegistry,
  flightSeconds,
  hopTimes,
  hopsAt,
  springStep,
  type EditorState,
  type ObjectData,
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
const undone = (id: string, params: unknown) => {
  const undo = new Y.UndoManager(doc.sharedTypes(), {
    trackedOrigins: new Set([doc.origin]),
    captureTimeout: 0,
  });
  const before = JSON.stringify(doc.toSnapshot());
  run(id, params);
  expect(JSON.stringify(doc.toSnapshot())).not.toBe(before);
  undo.undo();
  expect(JSON.stringify(doc.toSnapshot())).toBe(before);
};
const object = (name: string) => doc.resolveObject(name)!;
const shown = (name: string, frame: number): ObjectData =>
  new FrameState(doc, frame).get<ObjectData>('object', object(name).id)!;
const at = (name: string, bone: string, frame: number): Vec3 => {
  const m = new FrameState(doc, frame).boneMatrix(object(name).id, bone)!.matrix;
  return [m[12], m[13], m[14]];
};
const frames = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_v, i) => a + i);

beforeEach(() => {
  doc = SceneDoc.create({ empty: true });
  state = createEditorState();
});

describe('anim.jump', () => {
  beforeEach(() => void run('desk.actor_add', { kind: 'man', name: 'Tom', location: [0, 0, 0] }));
  const top = (a: number, b: number) =>
    Math.max(...frames(a, b).map((f) => at('Tom', 'hips', f)[2])) - at('Tom', 'hips', 1)[2];

  it('rises as high as asked, flies as long as gravity needs, and lands on the point', () => {
    const r = run('anim.jump', { actor: 'Tom', to: [1.2, 0], height: 0.4, frame: 1 });
    expect(top(r.takes_off, r.lands)).toBeCloseTo(0.4, 1);
    expect((r.lands - r.takes_off) / doc.getScene().fps).toBeCloseTo(flightSeconds(0.4), 1);
    expect(shown('Tom', r.frame_end).location[0]).toBeCloseTo(1.2, 3);
    // turned to where it jumps, on the ground until it takes off
    expect(shown('Tom', r.takes_off).rotation_euler[2]).toBeCloseTo(Math.PI / 2, 2);
    expect(shown('Tom', r.takes_off).location[0]).toBeCloseTo(0, 2);
  });

  it('goes up onto something and down from it', () => {
    const up = run('anim.jump', { actor: 'Tom', to: [1, 0, 0.5], height: 0.8, frame: 1 });
    expect(top(up.takes_off, up.lands)).toBeCloseTo(0.8, 1);
    expect(shown('Tom', up.frame_end).location[2]).toBeCloseTo(0.5, 3);
    const down = run('anim.jump', { actor: 'Tom', to: [2, 0, 0], height: 0.2, frame: up.frame_end });
    expect(down.lands - down.takes_off).toBeGreaterThan(flightSeconds(0.2) * doc.getScene().fps);
    expect(shown('Tom', down.frame_end).location[2]).toBeCloseTo(0, 3);
  });

  it('refuses what cannot be reached and undoes in one step', () => {
    expect(refused('anim.jump', { actor: 'Tom', to: [0, 1, 2], height: 0.5 })).toMatch(/raise 'height'/);
    undone('anim.jump', { actor: 'Tom', to: [0.5, 0], height: 0.3 });
  });
});

describe('anim.ground', () => {
  it('holds feet that slide and lifts feet that sink', () => {
    run('desk.actor_add', { kind: 'man', name: 'Tom', location: [0, 0, 0] });
    run('desk.actor_pose', { actor: 'Tom', pose: 'stand', frame: 1 });
    // the whole figure drifts and sinks while it stands
    const id = object('Tom').id;
    const line = (index: number, to: number) =>
      doc.setFCurve({
        target_type: 'object',
        target_id: id,
        path: 'location',
        index,
        keyframes: [
          { frame: 1, value: 0, interpolation: 'LINEAR' },
          { frame: 41, value: to, interpolation: 'LINEAR' },
        ],
        extrapolation: 'CONSTANT',
        mute: false,
      });
    line(0, 0.12);
    line(2, -0.04);
    const r = run('anim.ground', { actor: 'Tom', from: 1, to: 41, ground: 0 });
    expect(r.keys).toBeGreaterThan(0);
    for (const foot of r.feet) expect(foot.sunk).toBeGreaterThan(0.02);
    const start = at('Tom', 'foot.L', 1);
    for (const f of [10, 25, 41]) {
      const p = at('Tom', 'foot.L', f);
      expect(Math.hypot(p[0] - start[0], p[1] - start[1])).toBeLessThan(0.01);
      expect(p[2]).toBeGreaterThan(start[2] - 0.01);
    }
    expect(refused('anim.ground', { actor: 'Tom', from: 20, to: 10 })).toMatch(/after/);
  });
});

describe('anim.follow_through', () => {
  beforeEach(() => {
    run('desk.actor_add', { kind: 'dog', name: 'Rex', location: [0, 0, 0] });
    run('desk.actor_move', {
      actor: 'Rex',
      points: [
        [0, 0, 0],
        [3, 0, 0],
      ],
      frame_start: 1,
      gait: 'trot',
    });
  });

  it('solves a spring exactly: it swings with its own time and comes to rest', () => {
    const s = (2 * Math.PI * 2) ** 2;
    const [half] = springStep(1, 0, 0, s, 0, 0.25);
    expect(half).toBeCloseTo(-1, 9);
    // many small steps give the same as one
    let [x, v] = [1, 0];
    for (let i = 0; i < 50; i++) [x, v] = springStep(x, v, 0.3, s, 5, 0.01);
    expect(x).toBeCloseTo(springStep(1, 0, 0.3, s, 5, 0.5)[0], 9);
    for (const d of [5, 2 * Math.sqrt(s), 80]) expect(springStep(1, 0, 0.3, s, d, 20)[0]).toBeCloseTo(0.3, 4);
  });

  it('finds chains by their names', () => {
    const b = (name: string, parent: string | null) => ({ name, parent }) as never;
    const chains = chainsByName({
      bones: [
        b('head', null),
        b('Ponytail.01', 'head'),
        b('Ponytail.02', 'Ponytail.01'),
        b('ear_L', 'head'),
        b('beard', 'head'),
      ],
    });
    expect(chains.map((c) => c.bones)).toEqual([['Ponytail.01', 'Ponytail.02'], ['ear_L']]);
  });

  it('lets the tail lag behind on a track of its own, and replaces it when run again', () => {
    const before = at('Rex', 'tail.3', 40);
    const other = shown('Rex', 40).pose!.bones['neck'].rotation_euler;
    const r = run('anim.follow_through', { object: 'Rex', from: 1, to: 60 });
    expect(r.replaced).toBe(false);
    expect(r.chains[0].bones).toEqual(['tail.1', 'tail.2', 'tail.3']);
    expect(at('Rex', 'tail.3', 40)).not.toEqual(before);
    shown('Rex', 40).pose!.bones['neck'].rotation_euler.forEach((v, i) => expect(v).toBeCloseTo(other[i], 5));
    const first = frames(1, 60).map((f) => at('Rex', 'tail.3', f));
    const again = run('anim.follow_through', { object: 'Rex', from: 1, to: 60 });
    expect(again.replaced).toBe(true);
    frames(1, 60).forEach((f, i) =>
      at('Rex', 'tail.3', f).forEach((v, k) => expect(v).toBeCloseTo(first[i][k], 6)),
    );
    expect(object('Rex').nla_tracks!.filter((t) => t.name === r.track)).toHaveLength(1);
    expect(object('Rex').nla_tracks!.at(-1)!.strips).toHaveLength(1);
    expect(doc.listActions()).toHaveLength(2);
  });

  it('never turns a bone farther than its limit', () => {
    run('anim.follow_through', { object: 'Rex', from: 1, to: 60, limit: 10, wind: [0, 30, 0], gravity: 3 });
    const r = run('anim.follow_through', { object: 'Rex', from: 1, to: 60, limit: 10, wind: [0, 30, 0] });
    expect(r.widest_swing).toBeLessThanOrEqual(10);
  });

  it('takes chains from the follow property and refuses broken ones', () => {
    const id = object('Rex').id;
    const put = (v: string) =>
      doc.updateObject(id, { custom_props: { ...object('Rex').custom_props, follow: v } });
    put(JSON.stringify([{ name: 'tip', bones: ['tail.3'], stiffness: 4, damping: 0.1 }]));
    const r = run('anim.follow_through', { object: 'Rex', from: 1, to: 30 });
    expect(r.chains).toEqual([{ name: 'tip', bones: ['tail.3'], stiffness: 4, damping: 0.1 }]);
    put('nonsense');
    expect(refused('anim.follow_through', { object: 'Rex' })).toMatch(/follow.*list of chains/);
    put('');
    expect(refused('anim.follow_through', { object: 'Rex', bones: ['tail.1', 'tail.3'] })).toMatch(
      /root to its tip/,
    );
    expect(refused('anim.follow_through', { object: 'Rex', bones: ['wing'] })).toMatch(/no bone 'wing'/);
    expect(refused('anim.follow_through', { object: 'Rex', chains: ['ear'] })).toMatch(/no chain 'ear'/);
    run('desk.actor_add', { kind: 'man', name: 'Tom', location: [2, 2, 0] });
    expect(refused('anim.follow_through', { object: 'Tom' })).toMatch(/give 'bones'/);
  });

  it('is one undo step', () => undone('anim.follow_through', { object: 'Rex', from: 1, to: 40 }));
});

describe('anim.overlap', () => {
  it('moves the keys of each bone a little later than the one before it', () => {
    run('desk.actor_add', { kind: 'man', name: 'Tom', location: [0, 0, 0] });
    run('action.apply', { actor: 'Tom', clip: 'wave', frame: 1 });
    const keys = (b: string) =>
      doc
        .listFCurves(object('Tom').id)
        .find((c) => c.path.includes(`"${b}"`) && c.path.endsWith('rotation_euler'))!
        .keyframes.map((k) => k.frame);
    const [a, b, c] = ['upper_arm.R', 'forearm.R', 'hand.R'].map(keys);
    const r = run('anim.overlap', { object: 'Tom', bones: ['upper_arm.R', 'forearm.R', 'hand.R'], delay: 3 });
    expect(r.bones.map((x: { delay: number }) => x.delay)).toEqual([0, 3, 6]);
    expect(keys('upper_arm.R')).toEqual(a);
    expect(keys('forearm.R')).toEqual(b.map((f) => f + 3));
    expect(keys('hand.R')).toEqual(c.map((f) => f + 6));
    undone('anim.overlap', { object: 'Tom', bones: ['upper_arm.R', 'forearm.R'], delay: 2 });
    expect(refused('anim.overlap', { object: 'Tom', bones: ['tail'] })).toMatch(/no bone/);
    run('desk.actor_add', { kind: 'man', name: 'Still', location: [2, 0, 0] });
    expect(refused('anim.overlap', { object: 'Still', bones: ['head'] })).toMatch(/key them first/);
  });
});

describe('anim.motion', () => {
  const cube = (location: Vec3 = [0, 0, 0.5]) =>
    run('mesh.primitive_cube_add', { size: 1, location }) && object('Cube').name;
  const presets = 'bounce hop drop wobble pendulum float spin shake pop_in pop_out roll spring'.split(' ');

  it('keeps the volume, and ends each movement where the object stood', () => {
    for (const preset of presets) {
      doc = SceneDoc.create({ empty: true });
      cube();
      const to = preset === 'hop' || preset === 'roll' ? { to: [2, 0] } : {};
      const r = run('anim.motion', { object: 'Cube', preset, frame: 10, ...to });
      const end = shown('Cube', r.frame_end + 20);
      expect(end.location[0], preset).toBeCloseTo('to' in to ? 2 : 0, 3);
      expect(end.location[1], preset).toBeCloseTo(0, 3);
      expect(end.location[2], preset).toBeCloseTo(preset === 'pop_out' ? 0 : 0.5, 2);
      if (!/^pop/.test(preset))
        for (let f = r.frame_start; f <= r.frame_end; f++) {
          const [x, y, z] = shown('Cube', f).scale;
          expect(x * y * z, `${preset} ${f}`).toBeCloseTo(1, 1);
        }
      expect(shown('Cube', 1).scale[0], preset).toBeCloseTo(preset === 'pop_in' ? 0 : 1, 3);
    }
  });

  it('never goes through the ground, and hits it at the frames it returns', () => {
    for (const preset of ['bounce', 'hop', 'drop', 'wobble', 'spring']) {
      doc = SceneDoc.create({ empty: true });
      cube();
      const r = run('anim.motion', { object: 'Cube', preset, frame: 1 });
      const low = (f: number) => {
        const m = new FrameState(doc, f).world(object('Cube').id)!;
        let z = Infinity;
        for (const x of [-0.5, 0.5])
          for (const y of [-0.5, 0.5])
            for (const h of [-0.5, 0.5]) z = Math.min(z, m[2] * x + m[6] * y + m[10] * h + m[14]);
        return z;
      };
      for (let f = 1; f <= r.frame_end; f++) expect(low(f), `${preset} ${f}`).toBeGreaterThan(-0.012);
      for (const h of r.hits ?? []) expect(low(h.frame), `${preset} ${h.frame}`).toBeLessThan(0.12);
    }
  });

  it('falls as gravity has it and loses height at each bounce', () => {
    const h = hopTimes([1, 0.5], 0.1, 0, 0);
    expect(h.air[0]).toBeCloseTo(2 * Math.sqrt(2 / 9.81), 6);
    expect(hopsAt(h, h.air[0] / 2, 0).z).toBeCloseTo(1, 6);
    expect(hopsAt(h, h.air[0] + 0.1 + h.air[1] / 2, 0).z).toBeCloseTo(0.5, 6);
    expect(hopsAt(h, 0.2, 0).tall).toBe(1);
  });

  it('rolls without sliding, also along a curve', () => {
    run('mesh.primitive_uv_sphere_add', { radius: 0.25, location: [0, 0, 0.25] });
    const r = run('anim.motion', { object: 'Sphere', preset: 'roll', frame: 1, to: [0, Math.PI / 2] });
    const e = shown('Sphere', r.frame_end).rotation_euler;
    // the way of one turn: 2πr
    expect(Math.abs(e[0])).toBeCloseTo(2 * Math.PI, 1);
  });

  it('refuses in words and undoes in one step', () => {
    cube();
    expect(refused('anim.motion', { object: 'Cube', preset: 'roll' })).toMatch(/'to'.*'path'/);
    expect(refused('anim.motion', { object: 'Cube', preset: 'bounce', to: [1, 1] })).toMatch(
      /for hop and roll/,
    );
    expect(refused('anim.motion', { object: 'Cube', preset: 'roll', path: 'Cube' })).toMatch(/not a curve/);
    expect(refused('anim.motion', { object: 'Cube', preset: 'spin', axis: [0, 0, 0] })).toMatch(
      /no direction/,
    );
    undone('anim.motion', { object: 'Cube', preset: 'bounce' });
  });
});
