import { describe, expect, it } from 'vitest';
import { FrameState, ROOT_COLLECTION_ID, type Mat4, type SceneDoc, type Vec3 } from '../src';
import { renewHolds } from '../src/desk/characters/attach';
import { hasHandle, hasStick, heldUpright } from '../src/desk/characters/handles';
import { yardFilm, type Yard } from './film-yard-fixture';

/* Things with a handle: they hang upright from the hand that carries them. */

const SCRIPT = 'EXT. YARD - DAY\n\nANNA walks through the yard.\n';

/** A yard with somebody in it and a thing of the size of a lantern, 0.2 m wide and 0.3 m high, that stands on its foot. */
function carrying(name: string, script = SCRIPT, foot: Vec3 = [0.3, -0.5, 0]) {
  const e = yardFilm(script);
  const who = e.actor('Anna', 'woman');
  const thing = e.box(name, [foot[0], foot[1], foot[2] + 0.15], [0.2, 0.2, 0.3]);
  e.doc.updateObject(thing, { collection: ROOT_COLLECTION_ID });
  return { ...e, who, thing };
}

const world = (doc: SceneDoc, id: string, frame: number): Mat4 => new FrameState(doc, frame).world(id)!;
/** The middle of its top. */
const top = (m: Mat4): Vec3 => [m[12] + m[8] / 2, m[13] + m[9] / 2, m[14] + m[10] / 2];
const apart = (a: Vec3, b: Vec3): number => Math.hypot(...a.map((v, i) => v - b[i]));
/** How far a thing is tilted (degrees). */
const tilt = (m: Mat4): number =>
  (Math.acos(Math.min(1, m[10] / Math.hypot(m[8], m[9], m[10]))) * 180) / Math.PI;

/** Where a hand is: the middle of its bone. */
function hand(doc: SceneDoc, who: string, frame: number): Vec3 {
  const { matrix: m, length } = new FrameState(doc, frame).boneMatrix(who, 'hand.R')!;
  return [0, 1, 2].map((i) => m[12 + i] + 0.5 * length * m[4 + i]) as Vec3;
}

/** The forearm goes from hanging to straight up. */
function raise(e: Yard, who: string, from: number, to: number): void {
  e.ok('anim.keyframes_insert_many', {
    target_type: 'object',
    target: who,
    path: 'pose.bones["forearm.R"].rotation_euler',
    index: 0,
    frames: [from, to],
    values: [0, 2.6],
    replace: true,
  });
}

describe('what hangs from a hand', () => {
  it('knows things with a handle by their names', () => {
    for (const name of [
      'Lantern',
      'Hand Lamp',
      'Old Storm-Lamp.002',
      'Bucket',
      'Shopping Bag',
      'Watering Can',
      'Birdcage',
    ])
      expect(hasHandle(name), name).toBe(true);
    for (const name of [
      'Street Lamp',
      'Ball',
      'Sandbag Wall',
      'Log Book',
      'Oil Cans',
      'Teddy Bear',
      'Boat Lamp',
    ])
      expect(hasHandle(name), name).toBe(false);
  });

  it('knows things on a stick by their names', () => {
    for (const name of ['Umbrella', 'Red broom', 'Paper Flag.001', 'Torch', 'Walking Stick'])
      expect(hasStick(name) && heldUpright(name), name).toBe(true);
    for (const name of ['Bucket', 'Torchbearer Statue', 'Flagstone', 'Book'])
      expect(hasStick(name), name).toBe(false);
  });

  it('is held by its stick: an umbrella over the head, a long staff just off the ground', () => {
    const e = carrying('Umbrella');
    // a stick of 1 m under a roof 1 m wide
    const put = (name: string, at: Vec3, size: Vec3, parent?: string) => {
      const id = e.box(name, at, size);
      e.doc.updateObject(id, { collection: ROOT_COLLECTION_ID });
      if (parent) e.doc.setParent(id, parent);
      return id;
    };
    const umbrella = put('Umbrella B', [2, -0.5, 0.5], [0.03, 0.03, 1]);
    put('Roof', [2, -0.5, 1], [1, 1, 0.1], umbrella);
    const staff = put('Staff', [3, -0.5, 1], [0.04, 0.04, 2]);
    const held = (prop: string, hand: 'left' | 'right') => {
      e.ok('desk.actor_hold', { actor: e.who, prop, hand, frame: 20, hang: true });
      return world(e.doc, prop, 40);
    };
    const side = (m: Mat4, S: 'L' | 'R') => {
      const h = new FrameState(e.doc, 40).boneMatrix(e.who, `hand.${S}`)!;
      const p = [0, 1, 2].map((i) => h.matrix[12 + i] + 0.5 * h.length * h.matrix[4 + i]);
      return { off: Math.hypot(p[0] - m[12], p[1] - m[13]), along: p[2] - m[14] };
    };
    const u = held(umbrella, 'right');
    expect(tilt(u)).toBeLessThan(0.01);
    expect(side(u, 'R').off).toBeLessThan(0.08);
    // near the lower end of the stick, the roof over the head
    expect(side(u, 'R').along).toBeLessThan(-0.2);
    const head = new FrameState(e.doc, 40).boneMatrix(e.who, 'head')!;
    expect(u[14] + 0.45).toBeGreaterThan(head.matrix[14] + head.length * 0.8);
    const s = held(staff, 'left');
    expect(side(s, 'L').off).toBeLessThan(0.08);
    expect(s[14] - 1).toBeGreaterThan(-0.01);
    expect(s[14] - 1).toBeLessThan(0.2);
  });

  it('is upright at every frame, its top in the hand, however the hand turns', () => {
    const e = carrying('Lantern');
    e.ok('desk.actor_hold', { actor: e.who, prop: e.thing, frame: 20, hang: true });
    // the carrying posture off: the arm moves as it is keyed to
    for (const bone of ['upper_arm.R', 'forearm.R']) {
      const pose = e.doc.getObject(e.who)!.pose;
      const pb = pose.bones[bone];
      e.doc.updateObject(e.who, {
        pose: { ...pose, bones: { ...pose.bones, [bone]: { ...pb, constraints: [] } } },
      });
    }
    raise(e, e.who, 30, 60);
    const turned = [30, 40, 50, 60].map((f) => new FrameState(e.doc, f).boneMatrix(e.who, 'hand.R')!.matrix);
    expect(Math.abs(turned[0][6] - turned[3][6])).toBeGreaterThan(0.8);
    for (const f of [20, 30, 40, 50, 60, 90]) {
      const m = world(e.doc, e.thing, f);
      expect(tilt(m), `frame ${f}`).toBeLessThan(0.01);
      expect(apart(top(m), hand(e.doc, e.who, f)), `frame ${f}`).toBeLessThan(0.07);
    }
  });

  it('turns with the one who carries it, and stands where it is let go', () => {
    const e = carrying('Bucket');
    e.ok('desk.actor_hold', { actor: e.who, prop: e.thing, frame: 20, release_frame: 80 });
    e.ok('desk.actor_face', { actor: e.who, facing_deg: 90, frame: 40 });
    const yaw = (f: number) => {
      const m = world(e.doc, e.thing, f);
      return (Math.atan2(m[1], m[0]) * 180) / Math.PI;
    };
    expect(yaw(60) - yaw(25)).toBeCloseTo(90, 0);
    const [held, left, later] = [79.99, 80, 120].map((f) => world(e.doc, e.thing, f));
    expect(apart(top(held), top(left))).toBeLessThan(0.002);
    expect(apart(top(later), top(left))).toBeLessThan(1e-6);
    expect(tilt(left)).toBeLessThan(0.01);
  });

  it('keeps one thing upright that lay on its side before', () => {
    const e = carrying('Lantern');
    e.doc.updateObject(e.thing, { rotation_euler: [Math.PI / 2, 0, 0.6] });
    e.ok('desk.actor_hold', { actor: e.who, prop: e.thing, frame: 20 });
    const m = world(e.doc, e.thing, 30);
    expect(tilt(m)).toBeLessThan(0.01);
    expect(apart(top(m), hand(e.doc, e.who, 30))).toBeLessThan(0.07);
  });

  it('carries a bucket beside the leg and a lamp before the body', () => {
    const at = (name: string) => {
      const e = carrying(name);
      e.ok('desk.actor_hold', { actor: e.who, prop: e.thing, frame: 20 });
      const m = world(e.doc, e.thing, 40);
      return { height: top(m)[2], ahead: -m[13], foot: m[14] - 0.15 };
    };
    const [bucket, lamp] = [at('Bucket'), at('Lantern')];
    expect(bucket.height).toBeLessThan(lamp.height - 0.1);
    expect(bucket.ahead).toBeLessThan(lamp.ahead - 0.1);
    expect(bucket.foot).toBeGreaterThan(0.1);
  });

  it('is so by itself in a film only, for what has a handle; `hang` decides otherwise', () => {
    const hangs = (name: string, script: string, hang?: boolean) => {
      const e = carrying(name, script);
      if (!script)
        for (const c of e.doc.listCollections()) if (c.name === 'Yard') e.doc.removeCollection(c.id);
      e.ok('desk.actor_hold', {
        actor: e.who,
        prop: e.thing,
        frame: 20,
        ...(hang === undefined ? {} : { hang }),
      });
      return !!e.doc.getObject(e.thing)!.constraints[0].params.hang_at;
    };
    expect(hangs('Lantern', SCRIPT)).toBe(true);
    expect(hangs('Ball', SCRIPT)).toBe(false);
    expect(hangs('Lantern', SCRIPT, false)).toBe(false);
    expect(hangs('Ball', SCRIPT, true)).toBe(true);
  });

  it('stays so when the hand takes it anew, and goes back in one step', () => {
    const e = carrying('Lantern');
    const before = JSON.stringify(e.doc.getObject(e.thing));
    e.ok('desk.actor_hold', { actor: e.who, prop: e.thing, frame: 20 });
    const held = world(e.doc, e.thing, 40);
    renewHolds(e.doc, e.who);
    const c = e.doc.getObject(e.thing)!.constraints;
    expect(c).toHaveLength(1);
    expect(c[0].params.hang_at).toBeDefined();
    expect(apart(top(world(e.doc, e.thing, 40)), top(held))).toBeLessThan(1e-6);
    expect(before).not.toBe(JSON.stringify(e.doc.getObject(e.thing)));
  });

  it('is what "holds the lantern" and "lifts the lantern" of a script do', () => {
    const e = carrying(
      'Lantern',
      'EXT. YARD - NIGHT\n\nANNA stands by the wall.\n\nAnna picks up the lantern.\n\nAnna lifts the lantern.\n\nAnna looks at the wall.\n',
    );
    e.mark('Centre', [0, 0, 0]);
    e.box('Wall', [0, 4, 1], [4, 0.2, 2]);
    e.doc.updateObject(e.thing, { collection: e.yard });
    e.ok('film.shots_from_script', {});
    e.ok('film.perform', {});
    const hold = e.doc.getObject(e.thing)!.constraints[0];
    expect(hold.params.hang_at).toBeDefined();
    const last = e.doc.getScene().frame_end;
    const heights: number[] = [];
    for (let f = 1; f <= last; f += 6) {
      const m = world(e.doc, e.thing, f);
      expect(tilt(m), `frame ${f}`).toBeLessThan(0.5);
      heights.push(top(m)[2]);
    }
    expect(Math.max(...heights)).toBeGreaterThan(1.2);
  });
});
