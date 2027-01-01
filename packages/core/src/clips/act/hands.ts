import { FrameState } from '../../eval/frame-state';
import { readBy } from '../../eval/reads';
import type { Vec3 } from '../../math/types';
import { invert4 } from '../../math/mat4';
import { length3, transformDirection3, transformPoint3 } from '../../math/vec3';
import type { SceneDoc } from '../../doc/scene-doc';
import { faceTo, moveAlongPath } from '../../desk/characters';
import { firstTurnTime } from '../../desk/characters/gait';
import type { HandShape } from '../../character/hand-shape';
import { OperatorError } from '../../operators/context';
import { sideSign, vscale, vsub, type Side } from '../../desk/characters/rig';
import { applyClip, type AppliedClip, type ApplyClipOptions, type ClipTouch } from './apply';
import { DEG, deltaOf, headOf } from './body';
import { contactsOn, reacher, wheelContacts, type ReachFor } from './goals';
import { reachContacts, standFor, type Figure, type HandContact, type ReachResult } from './reach';
import type { ArmKey, HandKey, HumanClip } from './types';
import {
  addPins,
  contactPoint,
  fingersOf,
  handContacts,
  keepContacts,
  letGoOf,
  PIN_EASE,
  pinMisses,
  placeOn,
  type PinWay,
} from '../pins';

/*
 * The two ways to have a hand at a thing: a clip whose hands find what it is about (a lever that is shaken,
 * a pane that is tapped), and a plain reach made for the place.
 */

export type WhichHand = 'left' | 'right' | 'both' | 'auto';

export interface HandReachOptions extends ReachFor {
  hand?: WhichHand;
  /** Frame at which the hand is there, and until when it stays (default: 0.6 s). */
  frame: number;
  until?: number;
  /** Frames for the way there and back; by default what the distance takes. `go: null`: it stays there. */
  come?: number;
  go?: number;
  touch?: 'auto' | 'palm' | 'grip' | 'fingertips';
  shape?: HandShape;
  lean?: number;
  look?: number;
  /** What it closes round comes along: lifted off first, then to where it is carried, before the body or beside the leg. */
  takes?: 'before' | 'beside';
  /** Pins the hand to what it touches as long as it rests there. */
  pin?: PinWay;
}

/** Where a hand has what is carried before the body, in arm lengths from the shoulder: out, forward, up. */
const CARRIES: Vec3 = [0.1, 0.6, -0.36];
/** How far what is taken is lifted off first (arm lengths). */
const LIFTS_OFF = 0.17;
/** An arm that goes across the body to this far (arm lengths) keeps its elbow low, and the chest turns with it (°). */
const ACROSS = 0.4;
const TURNS_ALONG = 32;
/** An arm goes no further than this (arm lengths). */
const STRETCHED = 0.97;

const FULL_TURN = 4.8;

/** Has a hand (or both) of a figure be at a thing, a point or somebody between two frames. */
export function reachWithHand(
  doc: SceneDoc,
  actor: string,
  o: HandReachOptions,
): ReachResult & { contacts: { hand: 'left' | 'right'; from: number; to: number }[]; pins?: string[] } {
  const fps = doc.getScene().fps;
  const f = reacher(doc, actor);
  const from = Math.round(o.frame);
  const to = Math.round(o.until ?? from + 0.6 * fps);
  if (to < from) throw new OperatorError(`'until' (${to}) lies before 'frame' (${from})`, 'INVALID_PARAMS');
  const which = o.hand ?? 'auto';
  const how: ClipTouch['how'] = o.touch === 'palm' ? 'palm' : o.touch === 'fingertips' ? 'tip' : 'grip';
  const tip = o.touch === 'fingertips';
  const touch = tip ? 1 : undefined;
  const hands: Side[] = which === 'both' ? ['L', 'R'] : which === 'left' ? ['L'] : ['R'];
  const touches = (sides: Side[]): ClipTouch[] => sides.map((hand) => ({ hand, from, to, touch, how }));
  let contacts = contactsOn(doc, f, o, touches(hands));
  if (which === 'auto') {
    // the hand on the side of the thing
    const g = contacts[0].goal(from).point;
    const p = transformPoint3(invert4(f.world(from)), g);
    if (p[0] > 0.02 * f.body.height) contacts = contactsOn(doc, f, o, touches(['L']));
  }
  // (an older pin would hold it elsewhere)
  for (const c of contacts) if (o.pin === true) letGoOf(doc, f.meta.id, `hand.${c.hand}`, from, to);
  const r = plainReach(doc, f, contacts, o);
  const pins = keepContacts(doc, f.meta.id, handContacts(contacts, r.hands), o.pin);
  return { ...r, contacts: contacts.map(contactFrames), ...(pins.length ? { pins } : {}) };
}

/** The other hand takes hold of what somebody has in one hand, and stays on it: a pin, since the thing goes with the body. */
export function holdToo(
  doc: SceneDoc,
  actor: string,
  object: string,
  o: { hand: 'left' | 'right'; frame: number; until: number },
): { pin: string; misses: number; frame: number } {
  const S: Side = o.hand === 'left' ? 'L' : 'R';
  const part = `hand.${S}` as const;
  const from = Math.round(o.frame);
  const until = Math.max(from + 1, Math.round(o.until));
  letGoOf(doc, actor, part, from, until);
  reachWithHand(doc, actor, { object, hand: o.hand, frame: from, until: from + 2, look: 0, lean: 0 });
  const on = { object, bone: null };
  const point = contactPoint(doc, actor, part);
  const fs = new FrameState(doc, from + 1, null, { within: readBy(doc, [actor, object]) });
  const at = placeOn(fs, actor, part, on, point)!;
  const below = fingersOf(doc, actor, part, 'grip');
  const ease = { ease_in: PIN_EASE, ease_out: PIN_EASE };
  const [pin] = addPins(doc, actor, [
    { part, ...on, ...at, point, from, until, ...ease, ...(below ? { below } : {}) },
  ]);
  const miss = pinMisses(doc, actor, [pin]).get(pin.id);
  return { pin: pin.id, misses: miss?.metres ?? 0, frame: miss?.frame ?? from };
}

export const contactFrames = (c: Pick<HandContact, 'hand' | 'from' | 'to'>) => ({
  hand: c.hand === 'L' ? ('left' as const) : ('right' as const),
  from: c.from,
  to: c.to,
});

export interface WentTo {
  /** Frame from which somebody stands there, and where. */
  frame: number;
  at: [number, number];
  facing_deg: number;
  walked_m: number;
}

/** An angle between −180° and 180°. */
const wrapDeg = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;

/** Nearer than this to the best place nobody takes a step (m). */
const NEAR_M = 0.1;

/**
 * Has somebody go, from `frame` on, to where a thing is easily in reach of a hand (or of both), and turn to it. Null
 * when they stand well already.
 */
export function goToReach(
  doc: SceneDoc,
  actor: string,
  to: ReachFor,
  o: { frame: number; hand?: WhichHand; grip?: boolean },
): WentTo | null {
  const f = reacher(doc, actor);
  const both = o.hand === 'both';
  const hand: Side = o.hand === 'left' ? 'L' : 'R';
  const [c] = contactsOn(doc, f, to, [
    { hand, from: o.frame, to: o.frame + 1, how: o.grip ? 'grip' : 'palm' },
  ]);
  const g = c.goal(o.frame);
  const spot = standFor(f, g, o.frame, both || (o.hand ?? 'auto') === 'auto' ? null : hand, c.clear);
  const m = f.world(o.frame);
  const far = Math.hypot(spot.at[0] - m[12], spot.at[1] - m[13]);
  const off = f.yaw(o.frame) / DEG - spot.facing_deg;
  const turn = Math.abs(wrapDeg(off));
  if (far < NEAR_M && turn < 12) return null;
  let frame = o.frame;
  if (far >= NEAR_M)
    // (the turn begins once both feet are down: one in the air cannot step round as well)
    frame = Math.ceil(
      moveAlongPath(doc, f.meta.id, [[spot.at[0], spot.at[1], m[14]]], { frame_start: o.frame }).frame_closed,
    );
  const left = Math.abs(wrapDeg(f.yaw(frame) / DEG - spot.facing_deg));
  const turns = Math.round(
    Math.max(0.3, firstTurnTime('humanoid', f.meta.height, left * DEG)) * doc.getScene().fps,
  );
  faceTo(doc, f.meta.id, { facing_deg: spot.facing_deg, frame: frame + turns, turn_frames: turns });
  // the last step is over when the legs stand still
  const settles = doc
    .listFCurves(f.meta.id)
    .filter((c) => /\["(?:thigh|shin)\./.test(c.path))
    .flatMap((c) => c.keyframes.map((k) => k.frame))
    .filter((k) => k > frame && k < frame + doc.getScene().fps);
  const still = Math.max(frame + turns, ...settles.map(Math.ceil));
  return { frame: still, ...spot, walked_m: Math.round(far * 1000) / 1000 };
}

/** Acts out the way of hands to where they shall be and back, then has them be there. */
export function plainReach(
  doc: SceneDoc,
  f: Figure,
  contacts: readonly HandContact[],
  o: Pick<HandReachOptions, 'come' | 'go' | 'shape' | 'lean' | 'look' | 'takes'> & { label?: string },
): ReachResult {
  const fps = doc.getScene().fps;
  const b = f.body;
  const first = Math.min(...contacts.map((c) => c.from));
  const last = Math.max(...contacts.map((c) => c.to));
  // how far each hand goes gives the time it takes
  let far = 0;
  const aims = contacts.map((c) => {
    const back = invert4(f.world(c.from));
    const g = c.goal(c.from);
    const point = transformPoint3(back, g.point);
    const posed = f.posed(c.from);
    const chest = invert4(deltaOf(b, posed, 'chest'));
    const root = headOf(posed.get(`upper_arm.${c.hand}`)!);
    far = Math.max(far, length3(vsub(point, headOf(posed.get(`hand.${c.hand}`)!))));
    const way = transformDirection3(chest, vsub(point, root));
    // the wrist stays behind the fingers
    const r = length3(way);
    const arm = Math.max(0.3 * b.armLen, Math.min(0.96 * b.armLen, r - 0.5 * b.handLen));
    const k = arm / Math.max(1e-6, r) / b.armLen;
    const s = sideSign(c.hand);
    const eye = headOf(posed.get('head')!);
    const to: Vec3 = [s * way[0] * k, -way[1] * k, way[2] * k];
    return { c, g, to, seen: vsub(point, eye) };
  });
  const auto = Math.round((0.34 + 0.42 * Math.min(1.5, far / b.armLen)) * fps);
  const come = Math.max(2, Math.round(o.come ?? auto));
  const go = Math.max(2, Math.round(o.go ?? auto));
  const at = (frame: number) => (frame - first + come) / fps;
  const seconds = (last - first + come + go) / fps;
  const clip: HumanClip = {
    id: 'reach',
    family: 'humanoid',
    about: 'Reaches for something.',
    group: 'action',
    verbs: [],
    tags: [],
    seconds,
    life: 0,
  };
  const look = o.look ?? 0.7;
  /** How much of an arm goes across the body, 0 to 1. */
  const across = (to: Vec3): number => Math.max(0, Math.min(1, -to[0] / ACROSS));
  for (const { c, to } of aims) {
    const elbow = 34 - 28 * across(to);
    const [t0, t1] = [at(c.from), at(c.to)];
    const lead = Math.max(0, t0 - come / fps);
    const w = come / fps;
    const mid = (k: number, out: number, up: number): Vec3 => [
      0.16 + (to[0] - 0.16) * k + out,
      0.1 + (to[1] - 0.1) * k,
      -0.86 + (to[2] + 0.86) * k + up,
    ];
    const tip = c.how === 'tip';
    const palm: ArmKey['palm'] = tip ? [-0.25, 0, -1] : 'in';
    const up: Vec3 = [to[0], 0.94 * to[1], to[2] + LIFTS_OFF];
    const lifted = vscale(up, Math.min(1, STRETCHED / length3(up)));
    const ends: ArmKey['to'] = o.takes === 'before' ? CARRIES : 'hang';
    const half: Vec3 =
      o.takes === 'before'
        ? ([0, 1, 2].map((i) => 0.4 * lifted[i] + 0.6 * CARRIES[i]) as Vec3)
        : mid(0.5, 0.05, 0.08);
    const after: ArmKey[] = o.takes
      ? [
          { t: t1 + (0.28 * go) / fps, to: lifted, elbow, palm, bend: 0 },
          { t: t1 + (0.66 * go) / fps, to: half, elbow: 30, palm, bend: 0 },
        ]
      : [{ t: t1 + (0.5 * go) / fps, to: mid(0.42, 0.03, 0), elbow: 30, bend: 6 }];
    const keys: ArmKey[] = [
      { t: lead, to: 'hang', bend: 0 },
      // up first and then out, the elbow ahead of the hand
      { t: lead + 0.45 * w, to: mid(0.4, 0.05, 0.06), elbow, bend: 12 },
      { t: t0, to, elbow, palm, bend: 0 },
      { t: Math.max(t0 + 1 / fps, t1), to, elbow, palm, bend: 0 },
      ...after,
      { t: t1 + go / fps, to: ends, bend: 0 },
    ];
    const name = c.hand === 'L' ? 'armL' : 'armR';
    clip[name] = [...(clip[name] ?? []), ...keys];
    if (tip) {
      const shape: HandKey['shape'] = o.shape ?? 'point';
      const f0 = c.hand === 'L' ? 'handL' : 'handR';
      clip[f0] = [
        ...(clip[f0] ?? []),
        { t: lead + 0.2 * w, shape: 'relaxed' },
        { t: lead + 0.8 * w, shape },
        { t: t1 + (0.1 * go) / fps, shape },
        { t: t1 + (0.7 * go) / fps, shape: 'relaxed' },
      ];
    }
  }
  // (x is out on the left side)
  const along = aims.reduce((n, { c, to }) => n - sideSign(c.hand) * TURNS_ALONG * across(to), 0);
  if (look > 0) {
    // the eyes are there before the hand
    let [turn, nod] = [0, 0];
    for (const { seen } of aims) {
      turn += Math.atan2(seen[0], -seen[1]) / DEG / aims.length;
      nod += Math.atan2(-seen[2], Math.hypot(seen[0], seen[1])) / DEG / aims.length;
    }
    turn = Math.max(-58, Math.min(58, turn)) * look;
    nod = Math.max(-24, Math.min(38, nod)) * look;
    const [t0, t1] = [at(first), at(last)];
    const stays = Math.min(t1, t0 + 1.4);
    clip.head = [
      { t: 0, turn: 0, nod: 0 },
      { t: Math.max(0.12, 0.55 * (come / fps)), turn, nod },
      { t: stays, turn: 0.9 * turn, nod: 0.9 * nod },
      { t: Math.min(seconds, stays + 0.5), turn: 0, nod: 0 },
    ].filter((k, i, all) => !i || k.t > all[i - 1].t);
    clip.chest = [
      { t: 0, turn: 0, lean: 0 },
      { t: t0, turn: 0.22 * turn + along, lean: 3 },
      { t: Math.max(t1, t0 + 0.05), turn: 0.2 * turn + along, lean: 3 },
      { t: seconds, turn: 0, lean: 0 },
    ];
  } else if (along) {
    const [t0, t1] = [at(first), at(last)];
    clip.chest = [
      { t: 0, turn: 0 },
      { t: t0, turn: along },
      { t: Math.max(t1, t0 + 0.05), turn: along },
      { t: seconds, turn: 0 },
    ];
  }
  applyClip(doc, f.meta.id, clip, {
    frame: first - come,
    as: f.under.strips ? 'strip' : 'keys',
    face: false,
  });
  // read again: the figure moves otherwise now
  return reachContacts(doc, reacher(doc, f.meta.id), {
    contacts,
    come: Math.min(come, Math.round(0.6 * fps)),
    go: Math.min(go, Math.round(0.6 * fps)),
    lean: o.lean,
    // head and chest were turned by the clip
    look: 0,
    shape: contacts.every((c) => c.how === 'tip') ? undefined : o.shape,
    label: o.label,
  });
}

export interface ClipReach extends ReachFor {
  /** Which of the clip's hands go there; the others act on as they do. */
  hand?: WhichHand;
  lean?: number;
  look?: number;
  /** Wheels: degrees to each side, for one that nothing turns. */
  turn?: number;
  /** Pins hands that rest on what they touch. */
  pin?: PinWay;
}

/** Has a figure act a clip with its hands where the thing is that the clip is about. */
export function applyClipAt(
  doc: SceneDoc,
  actor: string,
  clip: HumanClip,
  opts: ApplyClipOptions,
  to: ClipReach,
): AppliedClip & { reach: ReachResult; turned?: boolean; pins?: string[] } {
  if (!clip.contacts?.length)
    throw new OperatorError(
      `The hands of '${clip.id}' take hold of nothing: 'reach' is for clips that do (contacts in action.library), anim.reach brings a hand to a thing during any other`,
      'INVALID_PARAMS',
    );
  const r = applyClip(doc, actor, clip, opts);
  const f = reacher(doc, actor);
  const fps = doc.getScene().fps;
  const want = to.hand ?? 'auto';
  const touches = r.contacts.filter(
    (c) => want === 'auto' || want === 'both' || c.hand === (want === 'left' ? 'L' : 'R'),
  );
  if (!touches.length)
    throw new OperatorError(
      `The ${want} hand takes hold of nothing in '${clip.id}'${opts.mirror ? ' mirrored' : ''}: leave 'hand' out`,
      'INVALID_PARAMS',
    );
  let contacts: HandContact[] | null = null;
  let turned: boolean | undefined;
  if (clip.id === 'turn_wheel' && to.object !== undefined && !to.at && !to.point) {
    const w = wheelContacts(doc, f, to.object, touches, {
      first: r.frames[0],
      last: r.frames[1],
      degrees: (to.turn ?? 62) * (opts.mirror ? -1 : 1),
      period: Math.round((FULL_TURN * fps) / (opts.speed ?? 1)),
    });
    if (w) [contacts, turned] = [w.contacts, w.turned];
  } else if (to.turn !== undefined)
    throw new OperatorError("'turn' is for the wheel of 'turn_wheel'", 'INVALID_PARAMS');
  contacts ??= contactsOn(doc, f, { ...to, glass: clip.tags.includes('glass') && !to.at }, touches);
  const come = Math.round((0.5 * fps) / (opts.speed ?? 1));
  // a clip that goes on where another one ended has its hands there already
  const reach = reachContacts(doc, f, {
    contacts,
    come,
    go: come,
    lean: to.lean,
    look: to.look,
    label: `${clip.id} at it`,
  });
  r.warnings.push(...reach.warnings);
  const pins = keepContacts(doc, f.meta.id, handContacts(contacts, reach.hands), to.pin);
  return { ...r, reach, ...(turned === undefined ? {} : { turned }), ...(pins.length ? { pins } : {}) };
}
