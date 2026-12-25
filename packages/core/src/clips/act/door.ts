import type { Mat4, Vec3 } from '../../math/types';
import { cross3, dot3, length3, normalize3, transformDirection3 } from '../../math/vec3';
import type { SceneDoc } from '../../doc/scene-doc';
import { multiply4, rotationFromEuler } from '../../math/mat4';
import { fcurveKey } from '../../doc/scene-doc';
import { evaluateFCurve } from '../../anim/fcurve';
import { FrameState } from '../../eval/frame-state';
import { OperatorError } from '../../operators/context';
import { faceTo, moveAlongPath } from '../../desk/characters';
import { vadd, vscale, vsub, type Side } from '../../desk/characters/rig';
import { writeValues } from './apply';
import { DEG, UP } from './body';
import { contactsOn, reacher } from './goals';
import { thingSoup } from './grip';
import { plainReach } from './hands';
import { shoulderAt, standFor, type Figure, type HandContact, type ReachResult } from './reach';

/*
 * Doors, gates and lids of cupboards that hang on their own Z axis: a hand takes them along as far as the arm
 * goes, then they swing on by themselves.
 */

export interface DoorOptions {
  frame: number;
  /** 'closed' takes it back to where its keys begin. */
  to: 'open' | 'closed';
  /** Degrees from closed. */
  angle: number;
  /** Away from who opens it, or towards them. */
  swing: 'push' | 'pull';
  hand?: 'left' | 'right';
  goThere: boolean;
  /** How long it swings (s). */
  seconds: number;
  /** Its angle when it is shut (radians); without it where its keys begin. */
  shut?: number;
}

export interface DoorResult {
  door: string;
  opens_deg: [from: number, to: number];
  /** Frames between which it moves. */
  frames: [number, number];
  stand: { at: [number, number]; facing_deg: number; walked_m: number };
  /** The middle of the way through, one step behind the door. */
  through: [number, number];
  reach: ReachResult;
  warnings: string[];
}

interface Leaf {
  /** From the hinge along the leaf, in its own space. */
  along: Vec3;
  width: number;
  z0: number;
  z1: number;
  /** How far it reaches to both sides of its middle plane. */
  thick: [number, number];
}

/** The leaf of a door in its own space: from the Z axis out to one side. */
function leafOf(soup: ReturnType<typeof thingSoup>, name: string): Leaf {
  let far = 0;
  let along: Vec3 = [1, 0, 0];
  let [z0, z1] = [Infinity, -Infinity];
  for (let i = 0; i + 2 < soup.length; i += 3) {
    const r = Math.hypot(soup[i], soup[i + 1]);
    if (r > far) [far, along] = [r, [soup[i], soup[i + 1], 0]];
    z0 = Math.min(z0, soup[i + 2]);
    z1 = Math.max(z1, soup[i + 2]);
  }
  if (far < 1e-6)
    throw new OperatorError(
      `'${name}' has no leaf to open: name the mesh of the door itself (the prop door_leaf is one)`,
      'INVALID_PARAMS',
    );
  // doors lie along an axis of their own
  along =
    Math.abs(along[0]) >= Math.abs(along[1]) ? [Math.sign(along[0]), 0, 0] : [0, Math.sign(along[1]), 0];
  const across = cross3(UP, along);
  let [back, out, thick]: [number, number, [number, number]] = [0, 0, [0, 0]];
  for (let i = 0; i + 2 < soup.length; i += 3) {
    const p: Vec3 = [soup[i], soup[i + 1], 0];
    back = Math.min(back, dot3(p, along));
    out = Math.max(out, dot3(p, along));
    const s = dot3(p, across);
    thick = [Math.min(thick[0], s), Math.max(thick[1], s)];
  }
  if (-back > 0.2 * out || thick[1] - thick[0] > 0.6 * out)
    throw new OperatorError(
      `'${name}' does not hang on its origin: a door turns about its own Z axis, so its origin belongs on the hinge, at an edge of the leaf (set the origin there, leave the frame out, or put the prop door_leaf)`,
      'INVALID_PARAMS',
    );
  return { along, width: out, z0, z1, thick };
}

/** How far a door has come at a share of its time: it starts slowly and runs out. */
export const swingOf = (u: number): number => {
  const x = Math.max(0, Math.min(1, u));
  // speed: up within the first third, then falling to nothing
  const a = 0.32;
  const total = a / 2 + (1 - a) / 3;
  if (x < a) return (x * x) / (2 * a) / total;
  const k = (x - a) / (1 - a);
  return (a / 2 + ((1 - a) * (1 - (1 - k) ** 3)) / 3) / total;
};

/** Where somebody stands to a door they open or close, and what they do with it there. */
interface DoorWork {
  leaf: Leaf;
  /** The hinge, along the leaf and away from it on their side; the middle of the hand's place. */
  hinge: Vec3;
  u: Vec3;
  n: Vec3;
  grab: Vec3;
  width: number;
  /** Which side of the leaf's own middle plane they are on. */
  side: number;
  floor: number;
  /** The angle it goes to, and by how much (radians). */
  target: number;
  turns: number;
  pushes: boolean;
  S: Side;
  arm: number;
  stand: { at: [number, number]; facing_deg: number };
}

/** Works out how somebody at `me` works a door that is at the angle `now`; `m`: the door in the world as it is. */
function doorWork(
  f: Figure,
  leaf: Leaf,
  m: Readonly<Mat4>,
  me: Readonly<Vec3>,
  frame: number,
  angles: { now: number; shut: number },
  o: Pick<DoorOptions, 'to' | 'angle' | 'swing' | 'hand' | 'goThere'>,
): DoorWork {
  const hinge: Vec3 = [m[12], m[13], m[14]];
  const k = length3(transformDirection3(m, UP));
  const u = normalize3(transformDirection3(m, leaf.along));
  const w = leaf.width * length3(transformDirection3(m, leaf.along));
  const n0 = normalize3(cross3(UP, u));
  // the side they are on, and the one the leaf goes to
  const side = dot3(vsub(me, hinge), n0) >= 0 ? 1 : -1;
  const sweep = (o.swing === 'push' ? -1 : 1) * side;
  const target = o.to === 'closed' ? angles.shut : angles.shut + sweep * o.angle * DEG;
  const turns = target - angles.now;
  // the side of the leaf that is before the hand: a push goes ahead of it
  const pushes = Math.sign(turns) === -side;

  // the steps before a door are gone up
  const sill = hinge[2] + leaf.z0 * k;
  const floor = o.goThere && sill - me[2] > -0.4 && sill - me[2] < 0.9 ? sill : me[2];
  const size = f.body.height * f.size(frame);
  const low = hinge[2] + (leaf.z0 + 0.12 * (leaf.z1 - leaf.z0)) * k;
  const high = hinge[2] + (leaf.z0 + 0.9 * (leaf.z1 - leaf.z0)) * k;
  const z = Math.max(low, Math.min(high, floor + Math.min(1.02, 0.62 * size)));
  const n = vscale(n0, side);
  const grab = vadd(vadd(hinge, vscale(u, 0.88 * w)), [0, 0, z - hinge[2]]);

  // where they stand
  const half = f.body.joint('upper_arm.L')[0] * f.size(frame);
  const arm = (f.body.armLen + 0.4 * f.body.handLen) * f.size(frame);
  // whoever faces −n has its right at n × up
  const right = cross3(vscale(n, -1), UP);
  const freeEdge: Side = dot3(right, u) > 0 ? 'R' : 'L';
  const other: Side = freeEdge === 'R' ? 'L' : 'R';
  const chosen: Side | undefined = o.hand === 'left' ? 'L' : o.hand === 'right' ? 'R' : undefined;
  let stand: DoorWork['stand'];
  let S: Side;
  if (pushes) {
    S = chosen ?? freeEdge;
    const at = vadd(vadd(grab, vscale(u, S === freeEdge ? -half : half)), vscale(n, 0.66 * arm));
    stand = { at: [at[0], at[1]], facing_deg: Math.atan2(-n[0], n[1]) / DEG };
  } else if (o.to === 'open') {
    // beside the way of the leaf
    S = chosen ?? other;
    const room = w + 0.13 * size;
    const out = 0.5 * arm;
    const x = Math.max(0.88 * w + half, Math.sqrt(Math.max(0, room * room - out * out)));
    const at = vadd(vadd(hinge, vscale(u, x)), vscale(n, out));
    const d = vsub(grab, at);
    const straight = Math.atan2(-n[0], n[1]);
    const to = Math.atan2(d[0], -d[1]);
    // turned halfway to the handle
    const off = Math.atan2(Math.sin(to - straight), Math.cos(to - straight));
    stand = { at: [at[0], at[1]], facing_deg: (straight + 0.5 * off) / DEG };
  } else {
    S = chosen ?? freeEdge;
    stand = standFor(f, { point: grab, normal: n }, frame, S);
  }
  return { leaf, hinge, u, n, grab, width: w, side, floor, target, turns, pushes, S, arm, stand };
}

/** The middle of the way through a door, a step behind it for whoever is on the side `n`. */
const throughDoor = (w: Pick<DoorWork, 'hinge' | 'u' | 'n' | 'width'>): Vec3 =>
  vadd(w.hinge, vadd(vscale(w.u, 0.5 * w.width), vscale(w.n, -0.9)));

export interface DoorPlace {
  /** Where to stand, and the way to face there (radians, 0 towards −Y). */
  at: Vec3;
  yaw: number;
  /** A step behind the door, on the floor. */
  through: Vec3;
  /** The angle of the door about its Z axis when it is shut, and when it is open (radians). */
  shut: number;
  open: number;
}

/**
 * Where somebody who comes from `me` stands to open or close a door that is still as the scene begins, `was` as it
 * is by then; null for what is no door that turns on its hinge.
 */
export function doorPlace(
  doc: SceneDoc,
  actor: string,
  id: string,
  frame: number,
  me: Readonly<Vec3>,
  o: Pick<DoorOptions, 'to' | 'angle' | 'swing'> & { was: 'open' | 'closed' },
): DoorPlace | null {
  const door = doc.getObject(id);
  const state = new FrameState(doc, frame);
  const m = state.world(id);
  if (!door || !m) return null;
  let leaf: Leaf;
  try {
    leaf = leafOf(thingSoup(doc, id, state), door.name);
  } catch (e) {
    if (e instanceof OperatorError) return null;
    throw e;
  }
  const f = reacher(doc, actor);
  const shut = door.rotation_euler[2];
  const how = { ...o, goThere: true };
  const opened = doorWork(f, leaf, m, me, frame, { now: shut, shut }, { ...how, to: 'open' });
  const open = opened.target;
  const now = o.was === 'open' ? open : shut;
  const turned = now === shut ? m : multiply4(m, rotationFromEuler([0, 0, now - shut]));
  const w = o.to === 'open' ? opened : doorWork(f, leaf, turned, me, frame, { now, shut }, how);
  const [x, y] = throughDoor(opened);
  return {
    at: [w.stand.at[0], w.stand.at[1], w.floor],
    yaw: w.stand.facing_deg * DEG,
    through: [x, y, w.floor],
    shut,
    open,
  };
}

/** Somebody opens or closes a door with a hand. */
export function openDoor(doc: SceneDoc, actor: string, ref: string, asked: DoorOptions): DoorResult {
  const o = { ...asked };
  const fps = doc.getScene().fps;
  let f = reacher(doc, actor);
  const door = doc.getObject(ref) ?? doc.resolveObject(ref);
  if (!door) throw new OperatorError(`There is no object '${ref}'`, 'NOT_FOUND');
  const key = fcurveKey({ target_type: 'object', target_id: door.id, path: 'rotation_euler', index: 2 });
  const curve = doc.getFCurve(key);
  // a door that still swings is waited for
  if (curve) {
    const at = (x: number) => evaluateFCurve(curve, x) ?? 0;
    const last = Math.max(...curve.keyframes.map((x) => x.frame));
    while (o.frame < last && Math.abs(at(o.frame + 1) - at(o.frame)) > 0.05 * DEG) o.frame++;
  }
  const now = curve ? (evaluateFCurve(curve, o.frame) ?? door.rotation_euler[2]) : door.rotation_euler[2];
  const sorted = [...(curve?.keyframes ?? [])].sort((a, b) => a.frame - b.frame);
  const shut = o.shut ?? sorted[0]?.value ?? door.rotation_euler[2];
  if (o.to === 'closed' && Math.abs(now - shut) < 2 * DEG)
    throw new OperatorError(
      `'${door.name}' is closed at frame ${o.frame}: closed is where its keys begin, open it first`,
      'INVALID_PARAMS',
    );
  const state = new FrameState(doc, o.frame);
  const m = state.world(door.id)!;
  const at0 = f.world(o.frame);
  const me: Vec3 = [at0[12], at0[13], at0[14]];
  const soup = thingSoup(doc, door.id, state);
  const work = doorWork(f, leafOf(soup, door.name), m, me, o.frame, { now, shut }, o);
  const { leaf, hinge, n, grab, side, floor, target, turns, pushes, S, arm, stand } = work;
  if (Math.abs(turns) < 2 * DEG)
    throw new OperatorError(`'${door.name}' is already open that far at frame ${o.frame}`, 'INVALID_PARAMS');
  const far = Math.hypot(stand.at[0] - me[0], stand.at[1] - me[1]);
  let frame = o.frame;
  const settled = (from: number) =>
    Math.max(
      Math.ceil(from),
      ...doc
        .listFCurves(f.meta.id)
        .filter((c) => /\["(?:thigh|shin)\./.test(c.path))
        .flatMap((c) => c.keyframes.map((x) => x.frame))
        .filter((x) => x > from && x < from + fps)
        .map(Math.ceil),
    );
  if (o.goThere) {
    if (far > 0.08 || Math.abs(floor - me[2]) > 0.02)
      frame = settled(
        moveAlongPath(doc, f.meta.id, [[stand.at[0], stand.at[1], floor]], { frame_start: frame }).frame_end,
      );
    const off = reacher(doc, actor).yaw(frame) / DEG - stand.facing_deg;
    if (Math.abs(((((off + 180) % 360) + 360) % 360) - 180) > 6) {
      const spin = Math.round(0.35 * fps);
      frame += spin;
      faceTo(doc, f.meta.id, { facing_deg: stand.facing_deg, frame, turn_frames: spin });
      frame = settled(frame);
    }
    f = reacher(doc, actor);
  }

  // the hand gets there, the door gives, then swings on
  const come = Math.round(0.5 * fps);
  const from = frame + come + Math.round(0.14 * fps);
  const long = Math.max(4, Math.round(o.seconds * fps));
  const angles = Array.from({ length: long + 1 }, (_, i) => now + turns * swingOf(i / long));
  writeValues(doc, { target_id: door.id, path: 'rotation_euler', index: 2 }, from, angles, 0.001);

  const touch = frame + come;
  // on the leaf's own side towards them
  const across = cross3(UP, leaf.along);
  const own = Math.sign(dot3(transformDirection3(m, across), n) || side);
  const point = vadd(
    vadd(vscale(leaf.along, 0.88 * leaf.width), vscale(across, own > 0 ? leaf.thick[1] : leaf.thick[0])),
    [0, 0, (grab[2] - hinge[2]) / length3(transformDirection3(m, UP))],
  );
  const [c] = contactsOn(doc, f, { object: door.id, point }, [
    { hand: S, from: touch, to: touch + 1, how: pushes ? 'palm' : 'grip' },
  ]);
  // it lets go when the arm is out or the hand would have to bend too far
  const first = c.goal(touch).normal;
  let until = from + 2;
  for (let i = from + 1; i <= from + Math.round(0.85 * long); i++) {
    const g = c.goal(i);
    const root = shoulderAt(f, S, i);
    if (length3(vsub(g.point, root)) > 1.12 * arm) break;
    if (first && g.normal && dot3(first, g.normal) < Math.cos(56 * DEG)) break;
    until = i;
  }
  const contact: HandContact = { ...c, to: until, elbow: 38 };
  const r = plainReach(doc, f, [contact], {
    come,
    go: Math.round(0.5 * fps),
    lean: 0.8,
    look: 0.5,
    label: 'door',
  });
  const mid = throughDoor(work);
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const place = f.world(frame);
  return {
    door: door.name,
    opens_deg: [Math.round((now - shut) / DEG), Math.round((target - shut) / DEG)],
    frames: [from, from + long],
    stand: {
      at: [round(place[12]), round(place[13])],
      facing_deg: Math.round(f.yaw(frame) / DEG),
      walked_m: o.goThere && far > 0.08 ? round(far) : 0,
    },
    through: [round(mid[0]), round(mid[1])],
    reach: r,
    warnings: [...r.warnings],
  };
}
