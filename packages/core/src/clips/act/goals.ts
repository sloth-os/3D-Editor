import type { Mat4, Vec3 } from '../../math/types';
import { invert4, multiply4 } from '../../math/mat4';
import {
  anyPerpendicular3,
  cross3,
  dot3,
  length3,
  normalize3,
  transformDirection3,
  transformPoint3,
} from '../../math/vec3';
import type { SceneDoc } from '../../doc/scene-doc';
import type { ObjectData } from '../../doc/types';
import { matrixToCompatibleEuler, normalizedAxes } from '../../constraints/math';
import { FrameState } from '../../eval/frame-state';
import { OperatorError } from '../../operators/context';
import { hangingOf, hasHandle } from '../../desk/characters/handles';
import { requireActor, rotEuler, sideSign, vadd, vscale, vsub, type Side } from '../../desk/characters/rig';
import { DEG, UP, deltaOf, girthAt, type ActBody } from './body';
import { posedBody } from './perform';
import { writeValues, type ClipTouch } from './apply';
import {
  THING_PLACES,
  carryPlace,
  namedPlace,
  nearestOn,
  gripOnThing,
  placeOnThing,
  ringOf,
  thingSoup,
  type HandPlaceOn,
  type Ring,
  type Soup,
  type ThingPlace,
} from './grip';
import { figureOf, handAt, shoulderAt, type Figure, type HandContact, type HandGoal } from './reach';

/*
 * What hands reach for, made into places at every frame: things that may move, points, parts of somebody
 * else's body, and wheels that turn under the hands.
 */

/** Parts of a body somebody else's hand goes to; of two, the nearer one unless a side is named. */
export const BODY_PARTS = [
  'shoulder',
  'upper_arm',
  'elbow',
  'hand',
  'back',
  'low_back',
  'neck',
  'head',
  'cheek',
  'chest',
] as const;
export type BodyPart = (typeof BODY_PARTS)[number];

export interface ReachFor {
  /** A thing, by name or id. */
  object?: string;
  /** Somebody, and the part of them the hand goes to. */
  actor?: string;
  part?: BodyPart;
  /** Of two the one meant, as that body has it. */
  side?: 'left' | 'right';
  /** A place in the world, or in the object's own space when an object is named. */
  point?: Readonly<Vec3>;
  /** Which part of the thing, as whoever reaches sees it; 'near' where the hand comes to. */
  at?: ThingPlace;
  /** On its panes, when it has some. */
  glass?: boolean;
}

/** A place on a body at rest, on the bone that carries it. */
interface BodySpot {
  bone: string;
  point: Vec3;
  normal: Vec3;
  /** What a hand closes round. */
  axis?: Vec3;
  radius?: number;
}

export function bodySpot(b: ActBody, part: BodyPart, S: Side): BodySpot {
  const h = b.height;
  const s = sideSign(S);
  const [sh, el, wr] = ['upper_arm', 'forearm', 'hand'].map((x) => b.joint(`${x}.${S}`));
  const T = sh[2] - b.hipZ;
  const trunk = (z: number, x: number, back: boolean): BodySpot => {
    const g = girthAt(b.girth, z);
    const side = Math.min(0.9, Math.abs(x) / Math.max(1e-6, g.half));
    const y = Math.sqrt(1 - side * side) * (back ? g.back : -g.front);
    const bone = z > b.joint('chest')[2] ? 'chest' : 'spine';
    return { bone, point: [x, y, z], normal: normalize3([0.4 * Math.sign(x) * side, back ? 1 : -1, 0]) };
  };
  /** The skin of a limb beside its bone at a share of its length. */
  const limb = (bone: string, a: Vec3, z: Vec3, share: number, way: Vec3): BodySpot => {
    const at = vadd(a, vscale(vsub(z, a), share));
    const axis = normalize3(vsub(z, a));
    const p = b.surface.get(bone) ?? [];
    let r = 0;
    for (let i = 0; i + 2 < p.length; i += 3) {
      const d = vsub([p[i], p[i + 1], p[i + 2]], at);
      const along = dot3(d, axis);
      if (Math.abs(along) < 0.02 * h) r = Math.max(r, length3(vsub(d, vscale(axis, along))));
    }
    r = r || 0.024 * h;
    const n = normalize3(vsub(way, vscale(axis, dot3(way, axis))));
    return { bone, point: vadd(at, vscale(n, r)), normal: n };
  };
  switch (part) {
    case 'shoulder':
      return {
        bone: 'chest',
        point: [sh[0] * 0.94, sh[1] + 0.004 * h, sh[2] + topOver(b, sh)],
        normal: normalize3([0.28 * s, 0, 1]),
      };
    case 'upper_arm':
      return limb(`upper_arm.${S}`, sh, el, 0.55, [s, 0, 0]);
    case 'elbow':
      return limb(`forearm.${S}`, el, wr, 0.12, [s, 0.4, 0]);
    case 'hand': {
      const axis = normalize3(vsub(wr, el));
      return { bone: `hand.${S}`, point: vadd(wr, vscale(axis, 0.5 * b.handLen)), normal: [-s, 0, 0] };
    }
    case 'back':
      return trunk(b.hipZ + 0.72 * T, 0.03 * h * s, true);
    case 'low_back':
      return trunk(b.hipZ + 0.3 * T, 0.025 * h * s, true);
    case 'chest':
      return trunk(b.hipZ + 0.72 * T, 0.03 * h * s, false);
    case 'neck': {
      const n = b.joint('neck');
      return {
        bone: 'neck',
        point: [0.024 * h * s, n[1] + 0.045 * h, n[2] + 0.03 * h],
        normal: [0.3 * s, 1, 0],
      };
    }
    case 'head': {
      const { at, r } = b.skull;
      return { bone: 'head', point: [at[0], at[1], at[2] + r[2]], normal: [0, 0, 1] };
    }
    case 'cheek': {
      const p = b.places.get(`cheek.${S}`)!;
      return { bone: 'head', point: p.point, normal: normalize3([s, -0.35, 0]) };
    }
  }
}

/** How far clothes and flesh stand over the shoulder joint. */
function topOver(b: ActBody, sh: Vec3): number {
  let top = 0;
  for (const bone of ['chest', `upper_arm.${sh[0] > 0 ? 'L' : 'R'}`, `shoulder.${sh[0] > 0 ? 'L' : 'R'}`]) {
    const p = b.surface.get(bone) ?? [];
    for (let i = 0; i + 2 < p.length; i += 3)
      if (Math.abs(p[i] - 0.94 * sh[0]) < 0.018 * b.height && Math.abs(p[i + 1] - sh[1]) < 0.03 * b.height)
        top = Math.max(top, p[i + 2] - sh[2]);
  }
  return top > 0 ? Math.min(top, 0.06 * b.height) : 0.03 * b.height;
}

/** A spot of a figure at a frame, in the world. */
export function spotAt(f: Figure, spot: BodySpot, frame: number): HandGoal {
  const m = multiply4(f.world(frame), deltaOf(f.body, posedBody(f.body, f.under.shown(frame)), spot.bone));
  const dir = (d: Readonly<Vec3>) => normalize3(transformDirection3(m, d));
  return {
    point: transformPoint3(m, spot.point),
    normal: dir(spot.normal),
    ...(spot.axis ? { axis: dir(spot.axis), radius: (spot.radius ?? 0) * f.size(frame) } : {}),
  };
}

/** Whether an object goes with an actor: it hangs from it, or a constraint holds it there. */
function goesWith(doc: SceneDoc, o: ObjectData, actor: string): boolean {
  let at: ObjectData | null = o;
  for (let i = 0; at && i < 64; i++) {
    if (at.id === actor) return true;
    if (at.constraints?.some((c) => (c as { target?: string }).target === actor)) return true;
    at = at.parent ? doc.getObject(at.parent) : null;
  }
  return false;
}

/** A thing hands reach for: its surface in its own space, and its place by frame. */
export class ReachedThing {
  readonly soup: Soup;
  readonly id: string;
  readonly name: string;
  private readonly places = new Map<number, Mat4>();
  /** Things in the hand that reaches are taken where they were before it came. */
  private readonly held: boolean;

  constructor(
    private readonly doc: SceneDoc,
    ref: string,
    who: string,
    frame: number,
    glass = false,
  ) {
    const o = doc.getObject(ref) ?? doc.resolveObject(ref);
    if (!o) throw new OperatorError(`There is no object '${ref}' to reach for`, 'NOT_FOUND');
    [this.id, this.name] = [o.id, o.name];
    this.held = goesWith(doc, o, who);
    this.soup = thingSoup(doc, o.id, new FrameState(doc, frame), glass);
  }

  world(frame: number, contact: number): Mat4 {
    const at = this.held ? contact - 1 : frame;
    let m = this.places.get(at);
    if (!m) this.places.set(at, (m = new FrameState(this.doc, at).world(this.id)!));
    return m;
  }
}

/** Hands on one bar one over the other, on one surface side by side. */
function apart(f: Figure, frame: number, L: HandPlaceOn, R: HandPlaceOn, m: Mat4, k: number): void {
  const h = f.body.height * f.size(frame);
  const right = normalize3(transformDirection3(f.world(frame), [-1, 0, 0]));
  const back = invert4(m);
  if (L.bar && R.bar) {
    const gap = (0.056 * h) / k;
    const d = vsub(R.bar.centre, L.bar.centre);
    if (length3(d) >= gap) return;
    const up = transformDirection3(back, UP);
    const axis = L.bar.axis;
    const along = dot3(axis, up);
    // the right hand on top, or on its own side of a level bar
    const way =
      Math.abs(along) > 0.35 * length3(up)
        ? Math.sign(along)
        : Math.sign(dot3(axis, transformDirection3(back, right))) || 1;
    const [r, l] = way > 0 ? [L.bar.ahead, L.bar.behind] : [L.bar.behind, L.bar.ahead];
    // both on the bar: what one side lacks the other gives
    const room = 0.4 * gap;
    let a = gap / 2;
    let b = gap / 2;
    if (r - room < a) [a, b] = [Math.max(0, r - room), gap - Math.max(0, r - room)];
    else if (l - room < b) [b, a] = [Math.max(0, l - room), gap - Math.max(0, l - room)];
    const mid = L.bar.centre;
    for (const [p, by] of [
      [R, way * a],
      [L, -way * b],
    ] as const) {
      const was = p.bar!;
      p.bar = { ...was, axis, radius: L.bar.radius, centre: vadd(mid, vscale(axis, by)) };
      p.point = vadd(p.point, vsub(p.bar.centre, was.centre));
    }
    return;
  }
  const side = transformDirection3(back, right);
  const n = normalize3(L.normal);
  const flat = vsub(side, vscale(n, dot3(side, n)));
  if (length3(flat) < 1e-4) return;
  const x = normalize3(flat);
  const half = (0.075 * h) / k;
  const off = dot3(vsub(R.point, L.point), x);
  if (off >= 1.2 * half) return;
  const mid = vscale(vadd(L.point, R.point), 0.5);
  R.point = vadd(mid, vscale(x, half));
  L.point = vadd(mid, vscale(x, -half));
}

/** What moments at which hands touch something become with the thing itself named. */
export function contactsOn(
  doc: SceneDoc,
  f: Figure,
  to: ReachFor,
  touches: readonly (ClipTouch & { elbow?: number })[],
): HandContact[] {
  const named = [to.object, to.actor, to.object ? undefined : to.point].filter((x) => x !== undefined);
  if (named.length !== 1)
    throw new OperatorError("Say what to reach for: one of 'object', 'who' and 'point'", 'INVALID_PARAMS');
  if (to.actor !== undefined) {
    const other = figureOf(doc, to.actor);
    if (other.meta.id === f.meta.id)
      throw new OperatorError(
        `${f.meta.name} reaches for somebody else: a hand to the own body is a gesture (action.library)`,
        'INVALID_PARAMS',
      );
    const part = to.part ?? 'shoulder';
    return touches.map((t) => {
      let side: Side = to.side === 'left' ? 'L' : 'R';
      if (!to.side) {
        const root = shoulderAt(f, t.hand, t.from);
        const far = (S: Side) =>
          length3(vsub(spotAt(other, bodySpot(other.body, part, S), t.from).point, root));
        side = far('L') < far('R') ? 'L' : 'R';
      }
      const spot = bodySpot(other.body, part, side);
      return {
        ...t,
        how: t.how === 'tip' ? 'tip' : 'palm',
        on: { object: other.meta.id, bone: spot.bone },
        goal: (frame: number) => spotAt(other, spot, frame),
      };
    });
  }
  if (to.object === undefined) {
    const point = [...to.point!] as Vec3;
    return touches.map((t) => ({
      ...t,
      how: t.how ?? 'palm',
      on: { object: null, bone: null },
      goal: () => ({ point }),
    }));
  }
  const thing = new ReachedThing(doc, to.object, f.meta.id, touches[0].from, to.glass);
  const anywhere = !to.point && (to.at ?? 'near') === 'near';
  // a lantern, a bucket, a bag is taken by its handle
  const hangs =
    anywhere && hasHandle(thing.name) ? hangingOf(doc, new FrameState(doc, touches[0].from), thing.id) : null;
  const places = touches.map((t) => {
    const m = thing.world(t.from, t.from);
    const back = invert4(m);
    const k = length3(transformDirection3(m, [0, 0, 1])) || 1;
    const eye = transformPoint3(back, shoulderAt(f, t.hand, t.from));
    let near = to.point
      ? ([...to.point] as Vec3)
      : transformPoint3(back, handAt(f, t.hand, t.from, t.touch ?? 0.5));
    if (!thing.soup.length)
      return {
        t,
        m,
        k,
        place: { point: to.point ? near : [0, 0, 0], normal: normalize3(vsub(eye, near)) } as HandPlaceOn,
      };
    if (hangs && t.how === 'grip')
      near = transformPoint3(back, transformPoint3(normalizedAxes(m), hangs.handle));
    else if (!to.point && to.at && to.at !== 'near')
      near = namedPlace(thing.soup, to.at, eye, transformDirection3(back, UP));
    const hand = (f.body.handLen * f.size(t.from)) / k;
    // a handle, a rod before a flat side, unless a place is named
    const free = t.how === 'grip' && anywhere;
    const place =
      (free ? gripOnThing(thing.soup, near, eye, hand) : null) ?? placeOnThing(thing.soup, near, eye, hand)!;
    return { t, m, k, place };
  });
  // two hands at a time do not lie on one another
  for (const a of places.filter((p) => p.t.hand === 'L'))
    for (const b of places.filter((p) => p.t.hand === 'R'))
      if (a.t.from <= b.t.to && b.t.from <= a.t.to && a.t.to > a.t.from)
        apart(f, a.t.from, a.place, b.place, a.m, a.k);
  return places.map(({ t, place }) => {
    const grip = t.how === 'grip' && !!place.bar;
    return {
      ...t,
      how: t.how === 'tip' ? 'tip' : grip ? 'grip' : 'palm',
      on: { object: thing.id, bone: null },
      clear: (at, floor, height) => {
        const m = thing.world(t.from, t.from);
        const k = length3(transformDirection3(m, [0, 0, 1])) || 1;
        return [0.12, 0.45].every((h) => {
          const p = transformPoint3(invert4(m), [at[0], at[1], floor + h * height]);
          const near = nearestOn(thing.soup, p);
          // beside it and not in it
          return !near || (near.far * k > 0.13 * height && dot3(vsub(p, near.point), near.normal) >= 0);
        });
      },
      nearest: (at, frame) => {
        const m = thing.world(frame, t.from);
        const near = nearestOn(thing.soup, transformPoint3(invert4(m), at));
        return near && transformPoint3(m, near.point);
      },
      goal: (frame: number): HandGoal => {
        const p = carryPlace(thing.world(frame, t.from), place);
        return grip
          ? { point: p.bar!.centre, normal: p.normal, axis: p.bar!.axis, radius: p.bar!.radius }
          : { point: p.point, normal: p.normal };
      },
    };
  });
}

// ------------------------------------------------------------------ wheels

export interface WheelTurn {
  /** Degrees to each side it is turned, first to the steering hand's left. */
  degrees: number;
  /** Frames of one turn over and back. */
  period: number;
}

/**
 * Degrees round the rim (0 the right, 90 the top, as who steers sees it) between which a hand holds on, and where it
 * takes hold: at a wheel before the chest, and at a low one, whose lower half the arms do not reach upright.
 */
const HOLDS = {
  L: { chest: [98, 212, 150], low: [84, 156, 122] },
  R: { chest: [-32, 82, 30], low: [24, 96, 58] },
} as const satisfies Record<Side, Record<'chest' | 'low', readonly [number, number, number]>>;
/** Frames a hand needs to take hold anew, at 24 a second. */
const REGRIP_S = 0.36;

/**
 * Where hands are on a wheel whose turn by frame is known: they go with it, and take hold anew in turn. `low`: 0 a wheel
 * before the chest … 1 one far below it.
 */
export function wheelHands(
  turns: readonly number[],
  fps: number,
  low = 0,
): Record<Side, { deg: number; off: number }[]> {
  const out: Record<Side, { deg: number; off: number }[]> = { L: [], R: [] };
  const hold = (S: Side) => HOLDS[S].chest.map((v, i) => v + (HOLDS[S].low[i] - v) * low);
  const holds = { L: hold('L'), R: hold('R') };
  const grip: Record<Side, number> = { L: holds.L[2] - turns[0], R: holds.R[2] - turns[0] };
  const moving: Record<Side, { from: number; to: number; at: number } | null> = { L: null, R: null };
  const span = Math.max(2, Math.round(REGRIP_S * fps));
  turns.forEach((turn, i) => {
    const speed = (turns[Math.min(turns.length - 1, i + 1)] ?? turn) - turn;
    for (const S of ['R', 'L'] as const) {
      const other = S === 'L' ? 'R' : 'L';
      const [lo, hi] = holds[S];
      const go = moving[S];
      if (go) {
        const u = Math.min(1, (i - go.at) / span);
        const e = u * u * (3 - 2 * u);
        const deg = go.from + (go.to + turn - go.from) * e;
        out[S].push({ deg, off: Math.sin(Math.PI * u) });
        if (u >= 1) {
          grip[S] = go.to;
          moving[S] = null;
        }
        continue;
      }
      const deg = grip[S] + turn;
      const beyond = (deg > hi && speed > 0) || (deg < lo && speed < 0);
      if (beyond && !moving[other]) {
        // back against the turn, to where it can go with it longest
        const to = speed > 0 ? lo + 0.2 * (hi - lo) : hi - 0.2 * (hi - lo);
        moving[S] = { from: deg, to: to - turn, at: i };
      }
      out[S].push({ deg, off: 0 });
    }
  });
  return out;
}

/** Hands at a wheel; a wheel that nothing turns is turned by them. */
export function wheelContacts(
  doc: SceneDoc,
  f: Figure,
  ref: string,
  touches: readonly ClipTouch[],
  o: WheelTurn & { first: number; last: number },
): { contacts: HandContact[]; turned: boolean } | null {
  const thing = new ReachedThing(doc, ref, f.meta.id, o.first);
  const ring = ringOf(thing.soup);
  if (!ring) return null;
  const obj = doc.getObject(thing.id)!;
  const m0 = thing.world(o.first, o.first);
  const eye = shoulderAt(f, 'R', o.first);
  const eyeOwn = transformPoint3(invert4(f.world(o.first)), eye);
  // both may be on a boat that rolls
  const eyeAt = (frame: number) => transformPoint3(f.world(frame), eyeOwn);
  // the axis towards who steers, up and right on the wheel as they see it
  const seen = basis(ring, m0, eye);
  const own = doc.listFCurves(thing.id).some((c) => c.path === 'rotation_euler' && !c.mute);
  const count = Math.max(2, o.last - o.first + 1);
  const fps = doc.getScene().fps;
  let turns: number[];
  if (own) {
    // how far its spokes have gone round since the start
    let last = 0;
    turns = Array.from({ length: count }, (_v, i) => {
      const m = thing.world(o.first + i, o.first);
      const spoke = normalize3(transformDirection3(m, seen.localRight));
      const now = basis(ring, m, eyeAt(o.first + i));
      const a = Math.atan2(dot3(spoke, now.up), dot3(spoke, now.right)) / DEG;
      last += ((((a - last + 180) % 360) + 360) % 360) - 180;
      return last;
    });
    const start = turns[0];
    turns = turns.map((t) => t - start);
  } else {
    turns = Array.from({ length: count }, (_v, i) => {
      const ease = Math.min(1, i / (0.4 * fps), (count - 1 - i) / (0.4 * fps));
      return o.degrees * Math.sin((2 * Math.PI * i) / o.period) * Math.max(0, ease);
    });
    const sign = dot3(normalize3(transformDirection3(m0, ring.axis)), seen.towards) > 0 ? 1 : -1;
    const base = rotEuler(obj.rotation_euler as Vec3);
    let near = obj.rotation_euler as Vec3;
    const local = turns.map((t) => {
      const a = sign * t * DEG;
      const spin = rotEuler(ring.axis.map((x) => x * a) as Vec3);
      near = matrixToCompatibleEuler(multiply4(base, spin), near) as Vec3;
      return near;
    });
    for (let i = 0; i < 3; i++) {
      const v = local.map((x) => x[i]);
      if (v.some((x) => Math.abs(x - v[0]) > 1e-7))
        writeValues(doc, { target_id: thing.id, path: 'rotation_euler', index: i }, o.first, v, 0.002);
    }
  }
  const arm = f.body.armLen * f.size(o.first);
  const below = (eye[2] - seen.centre[2]) / arm;
  const hands = wheelHands(turns, fps, Math.max(0, Math.min(1, (below - 0.45) / 0.45)));
  const contacts = touches.map((t): HandContact => ({
    ...t,
    how: 'grip',
    nearest: (at, frame) => {
      const m = thing.world(frame, frame);
      const near = nearestOn(thing.soup, transformPoint3(invert4(m), at));
      return near && transformPoint3(m, near.point);
    },
    goal: (frame) => {
      const m = thing.world(frame, frame);
      const b = basis(ring, m, eyeAt(frame));
      const i = Math.max(0, Math.min(count - 1, Math.round(frame - o.first)));
      const { deg, off } = hands[t.hand][i];
      const a = deg * DEG;
      const out = vadd(vscale(b.right, Math.cos(a)), vscale(b.up, Math.sin(a)));
      return {
        point: vadd(b.centre, vscale(out, ring.radius * b.k)),
        // over the rim from outside, and towards the body while it lets go
        normal: normalize3(vadd(vscale(b.towards, 1), vscale(out, 0.6))),
        axis: vadd(vscale(b.right, -Math.sin(a)), vscale(b.up, Math.cos(a))),
        radius: ring.thick * b.k,
        off: off * 0.055 * f.body.height * f.size(frame),
      };
    },
  }));
  return { contacts, turned: !own };
}

function basis(ring: Ring, m: Readonly<Mat4>, eye: Readonly<Vec3>) {
  const centre = transformPoint3(m, ring.centre);
  const raw = transformDirection3(m, ring.axis);
  const k = length3(raw) || 1;
  let towards = vscale(raw, 1 / k);
  if (dot3(towards, vsub(eye, centre)) < 0) towards = vscale(towards, -1);
  let up = vsub(UP, vscale(towards, dot3(UP, towards)));
  // a wheel that lies: away from who holds it is up
  if (length3(up) < 0.2) {
    const away = vsub(centre, eye);
    up = vsub(away, vscale(towards, dot3(away, towards)));
  }
  up = length3(up) > 1e-6 ? normalize3(up) : anyPerpendicular3(towards);
  const right = cross3(up, towards);
  const localRight = normalize3(transformDirection3(invert4(m), right));
  return { centre, towards, up, right, k, localRight };
}

export { THING_PLACES };
/** The actor a name stands for, as a figure that can reach. */
export const reacher = (doc: SceneDoc, ref: string): Figure => figureOf(doc, requireActor(doc, ref).id);
