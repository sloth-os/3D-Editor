import { describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  createFModifier,
  curveValue,
  getPathValue,
  mapModifierValues,
  mirrorChannel,
  mirrorKeys,
  mirroredName,
  poseBonePath,
  unmirroredBones,
  type KeyedCurve,
  type Keyframe,
  type PoseBone,
  type Vec3,
} from '../src';
import { createActor } from '../src/desk/characters';
import { BUILT_KINDS } from '../src/desk/characters/kinds';
import { hash32 } from '../src/generate/random';

/*
 * Mirrored animation (anim/mirror.ts): the names, the signs, and that a mirrored pose of the actors
 * really is the pose seen in a mirror.
 */

const rnd = (k: number) => hash32(k * 7919) / 2 ** 32;

describe('names of the other side', () => {
  it.each([
    ['thigh.L', 'thigh.R'],
    ['hand_r', 'hand_l'],
    ['upper_leg.FL', 'upper_leg.FR'],
    ['shin.BR', 'shin.BL'],
    ['wheel.RR', 'wheel.RL'],
    ['finger.L.003', 'finger.R.003'],
    ['L_arm', 'R_arm'],
    ['LeftArm', 'RightArm'],
    ['mixamorig:RightFoot', 'mixamorig:LeftFoot'],
    ['arm_left', 'arm_right'],
    ['ARM-LEFT', 'ARM-RIGHT'],
    ['blink.L', 'blink.R'],
  ])('%s is %s', (a, b) => {
    expect(mirroredName(a)).toBe(b);
    expect(mirroredName(b)).toBe(a);
  });
  it.each(['spine', 'head', 'tail.2', 'brightness', 'upright', 'Bell', 'lower', 'eye.er'])(
    '%s has none',
    (n) => {
      expect(mirroredName(n)).toBe(n);
    },
  );
});

describe('channels in the mirror', () => {
  it('trade sides and turn over about y and z', () => {
    const rot = poseBonePath('hand.L', 'rotation_euler');
    expect([0, 1, 2].map((i) => mirrorChannel(rot, i))).toEqual([
      { path: poseBonePath('hand.R', 'rotation_euler'), factor: 1 },
      { path: poseBonePath('hand.R', 'rotation_euler'), factor: -1 },
      { path: poseBonePath('hand.R', 'rotation_euler'), factor: -1 },
    ]);
    expect([0, 1, 2].map((i) => mirrorChannel(poseBonePath('hips', 'location'), i).factor)).toEqual([
      -1, 1, 1,
    ]);
    expect(mirrorChannel(poseBonePath('hand.L', 'scale'), 0).factor).toBe(1);
    expect(mirrorChannel('custom_props["blink.L"]', 0)).toEqual({
      path: 'custom_props["blink.R"]',
      factor: 1,
    });
    expect(mirrorChannel('pose.bones["hand.L"].constraints["IK"].influence', 0)).toEqual({
      path: 'pose.bones["hand.R"].constraints["IK"].influence',
      factor: 1,
    });
    // where the object stands and faces is not the body's
    expect(mirrorChannel('location', 0)).toEqual({ path: 'location', factor: 1 });
    expect(mirrorChannel('rotation_euler', 2)).toEqual({ path: 'rotation_euler', factor: 1 });
  });

  it('keys, handles and modifiers turn over; twice gives the first again', () => {
    const keyframes: Keyframe[] = [
      { frame: 1, value: 0.2, interpolation: 'BEZIER', handle_right_type: 'FREE', handle_right: [3, 0.4] },
      { frame: 9, value: 1, interpolation: 'BACK', back: 2 },
      { frame: 20, value: -0.5, interpolation: 'BEZIER' },
    ];
    const ch = {
      path: poseBonePath('hand.L', 'rotation_euler'),
      index: 2,
      extrapolation: 'CONSTANT' as const,
      keyframes,
      modifiers: [createFModifier('NOISE', { scale: 3, strength: 0.3 })],
    };
    const m = mirrorKeys(ch);
    expect(m.path).toBe(poseBonePath('hand.R', 'rotation_euler'));
    for (let f = -2; f < 24; f += 0.5) expect(curveValue(m, f)).toBeCloseTo(-curveValue(ch, f)!, 9);
    expect(mirrorKeys(m)).toEqual(ch);
  });

  it.each([
    createFModifier('NOISE', { scale: 5, strength: 0.7, blend_type: 'ADD' }),
    createFModifier('NOISE', { scale: 5, strength: 0.7, blend_type: 'MULTIPLY' }),
    createFModifier('LIMITS', { use_min_y: true, min_y: -0.2, use_max_y: true, max_y: 0.6 }),
    createFModifier('GENERATOR', { coefficients: [1, 0.2, -0.01], use_additive: true }),
    createFModifier('GENERATOR', { mode: 'POLYNOMIAL_FACTORISED', coefficients: [1, 0.2, -0.1, 3] }),
    createFModifier('ENVELOPE', {
      reference_value: 0.3,
      default_min: -0.5,
      default_max: 2,
      control_points: [
        { frame: 2, min: -1, max: 0.4 },
        { frame: 15, min: 0.1, max: 3 },
      ],
    }),
  ])('$type gives the values multiplied', (mod) => {
    const keyframes: Keyframe[] = [
      { frame: 1, value: -0.9, interpolation: 'BEZIER' },
      { frame: 20, value: 1.4, interpolation: 'LINEAR' },
    ];
    const c: KeyedCurve = { keyframes, extrapolation: 'CONSTANT', modifiers: [mod] };
    for (const factor of [-1, 0.6, -2.5]) {
      const scaled: KeyedCurve = {
        ...c,
        keyframes: keyframes.map((k) => ({ ...k, value: k.value * factor })),
        modifiers: [mapModifierValues(mod, factor)],
      };
      for (let f = 0; f < 22; f += 0.5)
        expect(curveValue(scaled, f)).toBeCloseTo(curveValue(c, f)! * factor, 9);
    }
  });
});

describe('a mirrored pose', () => {
  it.each([...BUILT_KINDS])('of a %s is the pose seen in a mirror', (kind) => {
    const doc = SceneDoc.create({ empty: true });
    // facing along +y the actor's middle plane is x = 0
    const { actor } = createActor(doc, { kind, facing_deg: 0 });
    const o = doc.getObject(actor)!;
    const arm = doc.getArmature(o.data!)!;
    expect(unmirroredBones(arm)).toEqual([]);
    const pose: Record<string, PoseBone> = {};
    const mirrored: Record<string, PoseBone> = {};
    const names = Object.keys(o.pose.bones);
    names.forEach((name, i) => {
      const r = (k: number) => rnd(100 * i + k) - 0.5;
      const b: PoseBone = {
        location: name === 'hips' ? [r(1) * 0.2, r(2) * 0.2, r(3) * 0.2] : [0, 0, 0],
        rotation_euler: [r(4) * 2, r(5) * 2, r(6) * 2],
        scale: [1, 1, 1],
      };
      pose[name] = b;
      const image: PoseBone = { location: [0, 0, 0], rotation_euler: [0, 0, 0], scale: [1, 1, 1] };
      for (const channel of ['location', 'rotation_euler', 'scale'] as const)
        for (const k of [0, 1, 2])
          (image[channel] as Vec3)[k] =
            (b[channel] as Vec3)[k] * mirrorChannel(poseBonePath(name, channel), k).factor;
      mirrored[mirroredName(name)] = image;
    });
    const positions = (bones: Record<string, PoseBone>) => {
      doc.updateObject(actor, { pose: { bones }, location: [0, 0, 0], rotation_euler: [0, 0, 0] });
      const p = new FrameState(doc, 1).pose(actor)!;
      return new Map([...p.bones].map(([n, b]) => [n, b.tail]));
    };
    const a = positions(pose);
    const b = positions(mirrored);
    for (const name of names) {
      const [x, y, z] = a.get(name)!;
      const q = b.get(mirroredName(name))!;
      expect(Math.hypot(q[0] + x, q[1] - y, q[2] - z), name).toBeLessThan(1e-6);
    }
  });

  it('names bones that have no image on the other side', () => {
    const doc = SceneDoc.create({ empty: true });
    const { actor } = createActor(doc, { kind: 'man' });
    const arm = doc.getArmature(doc.getObject(actor)!.data!)!;
    const crooked = {
      bones: arm.bones.map((b) => (b.name === 'hand.L' ? { ...b, roll: b.roll + 0.8 } : b)),
    };
    expect(unmirroredBones(crooked)).toEqual(['hand.L', 'hand.R']);
    expect(unmirroredBones({ bones: arm.bones.filter((b) => b.name !== 'foot.R') })).toEqual(['foot.L']);
    expect(getPathValue(doc.getObject(actor)!, 'pose.bones["hand.L"]')).toBeDefined();
  });
});
