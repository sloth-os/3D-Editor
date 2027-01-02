import type { Mat4, Vec3 } from '../math/types';
import { eulerFromRotation, invert4, multiply4 } from '../math/mat4';
import { length3, sub3, transformDirection3, transformPoint3 } from '../math/vec3';
import { normalizedAxes } from '../constraints/math';
import { rotateAbout, rotationBetween } from '../armature/bone-math';
import { PIN_PARTS, pinBone, pinPlace, pinWeight } from '../armature/pins';
import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData, PosePin } from '../doc/types';
import { FrameState } from '../eval/frame-state';
import { readBy } from '../eval/reads';
import { filmShape } from '../character/blueprint';
import { handRotations, type HandShape } from '../character/hand-shape';
import { requireActor, type ActorMeta, type Side } from '../desk/characters/rig';
import { isHumanoidKind } from '../desk/characters/kinds';
import { DESK_PROPS } from '../desk/props';
import { getShots } from '../desk/shots';
import { OperatorError } from '../operators/context';

/*
 * Contacts that last, as the document keeps them: `pose.pins` of an armature (docs/film-animation.md, "Contacts").
 * What they do to a pose is in armature/pins.ts; here they are made, moved and taken out again.
 */

export type PinPart = (typeof PIN_PARTS)[number];

export const isPinPart = (x: string): x is PinPart => (PIN_PARTS as readonly string[]).includes(x);

const SIDE_WORDS = { L: 'left', R: 'right' } as const;

/** A part in words: `left hand`, `hips`. */
export function partWords(part: string): string {
  const m = /^(.+)\.([LR])$/.exec(part);
  return m ? `${SIDE_WORDS[m[2] as Side]} ${m[1].replace('_', ' ')}` : part;
}

export const pinsOf = (o: Pick<ObjectData, 'pose'> | null | undefined): readonly PosePin[] =>
  o?.pose?.pins ?? [];

/** Whether an object is somebody whose hands and feet can be pinned: a person of the desk or a character. */
export const canBePinned = (doc: SceneDoc, id: string): boolean =>
  doc.getObject(id)?.custom_props[DESK_PROPS.role] === 'actor' && isHumanoidKind(requireActor(doc, id).kind);

/** What a part is pinned to: an object, a bone of an armature object, or the world. */
export interface PinOn {
  object: string | null;
  bone: string | null;
}

export const IN_WORLD: Readonly<PinOn> = { object: null, bone: null };

/** Frames a part takes to its place, and away from it, unless somebody says otherwise. */
export const PIN_EASE = 5;

const metaOf = (doc: SceneDoc, id: string): ActorMeta | null =>
  doc.getObject(id)?.custom_props[DESK_PROPS.role] === 'actor' ? requireActor(doc, id) : null;

/** What of a part touches, in the space of its bone: the middle of the palm, the ball of the foot, the joint itself. */
export function contactPoint(doc: SceneDoc, arm: string, part: string): Vec3 {
  const o = doc.getObject(arm);
  const bones = (o?.data && doc.getArmature(o.data)?.bones) || [];
  const b = bones.find((x) => x.name === pinBone(part));
  if (!b) return [0, 0, 0];
  const long = length3(sub3(b.tail, b.head));
  if (part.startsWith('hand.')) {
    const size = metaOf(doc, arm)?.height || 9 * long;
    return [(part.endsWith('L') ? -1 : 1) * 0.012 * size, 0.55 * long, 0];
  }
  return part.startsWith('foot.') ? [0, long, 0] : [0, 0, 0];
}

/** Where a part is at a frame, in the space of something, as a pin keeps it. */
export function placeOn(
  fs: FrameState,
  arm: string,
  part: string,
  on: PinOn,
  point: Readonly<Vec3>,
): Pick<PosePin, 'place' | 'turn'> | null {
  const bone = fs.boneMatrix(arm, pinBone(part))?.matrix;
  const to = fs.pinTarget(on);
  if (!bone || !to) return null;
  return {
    place: transformPoint3(invert4(to), transformPoint3(bone, point)),
    turn: turnIn(to, bone),
  };
}

/** How something is turned, in the space of something else. */
export const turnIn = (to: Readonly<Mat4>, m: Readonly<Mat4>): Vec3 =>
  eulerFromRotation(multiply4(invert4(normalizedAxes(to, false)), normalizedAxes(m, false)));

/** A bone turned the shortest way so that a palm faces down, or a sole lies level. */
export function laidFlat(doc: SceneDoc, arm: string, part: string, m: Readonly<Mat4>): Mat4 {
  const at: Vec3 = [m[12], m[13], m[14]];
  if (part.startsWith('hand.')) {
    const palm = transformDirection3(normalizedAxes(m), [part.endsWith('L') ? -1 : 1, 0, 0]);
    return rotateAbout(m, rotationBetween(palm, [0, 0, -1]), at);
  }
  const rest = new FrameState(doc, 0, null, { within: new Set([arm]), preview: { rest: new Set([arm]) } });
  const r = rest.boneMatrix(arm, pinBone(part))?.matrix;
  const own = rest.world(arm);
  if (!r || !own) return [...m] as Mat4;
  // what points up in the bone when the body stands at rest
  const up = transformDirection3(
    invert4(normalizedAxes(r, false)),
    transformDirection3(normalizedAxes(own), [0, 0, 1]),
  );
  return rotateAbout(m, rotationBetween(transformDirection3(normalizedAxes(m), up), [0, 0, 1]), at);
}

/** Fingers as a hand shape has them, for a pin; undefined: this body has none. */
export function fingersOf(
  doc: SceneDoc,
  arm: string,
  part: string,
  shape: HandShape,
): Record<string, Vec3> | undefined {
  const film = metaOf(doc, arm)?.film;
  const sk = film && filmShape(film)?.skeleton;
  return sk && part.startsWith('hand.')
    ? handRotations(sk, part.endsWith('L') ? 'L' : 'R', shape)
    : undefined;
}

export interface NewPin extends Omit<PosePin, 'id'> {
  id?: string;
}

/** A name for a pin that tells what it is, and that no other of the body has. */
function pinId(part: string, from: number, taken: ReadonlySet<string>): string {
  const plain = `${part}@${Math.round(from)}`;
  let id = plain;
  for (let n = 2; taken.has(id); n++) id = `${plain}-${n}`;
  return id;
}

/** Stores the pins of a body; none leaves no trace. */
export function setPins(doc: SceneDoc, arm: string, pins: readonly PosePin[]): void {
  const o = doc.getObject(arm);
  if (!o) return;
  const { pins: _old, ...pose } = o.pose;
  doc.updateObject(arm, {
    pose: pins.length
      ? { ...pose, pins: [...pins].sort((a, b) => a.from - b.from || (a.id < b.id ? -1 : 1)) }
      : pose,
  });
}

/**
 * Adds pins to a body. A part is at one place at a time: older pins of the same part end before a new one begins,
 * begin after it, or go.
 */
export function addPins(doc: SceneDoc, arm: string, add: readonly NewPin[]): PosePin[] {
  const made: PosePin[] = [];
  let all = [...pinsOf(doc.getObject(arm))];
  for (const p of add) {
    all = all.flatMap((x) => (x.part === p.part ? without(x, p.from, p.until) : [x]));
    const taken = new Set(all.map((x) => x.id));
    const pin: PosePin = { ...p, id: p.id && !taken.has(p.id) ? p.id : pinId(p.part, p.from, taken) };
    all.push(pin);
    made.push(pin);
  }
  // (two halves of one pin keep different names)
  const seen = new Set<string>();
  all = all.map((x) => {
    const id = seen.has(x.id) ? pinId(x.part, x.from, seen) : x.id;
    seen.add(id);
    return id === x.id ? x : { ...x, id };
  });
  setPins(doc, arm, all);
  return made;
}

/** What is left of a pin when some frames are taken from it. */
function without(x: PosePin, from: number, until: number): PosePin[] {
  if (x.until < from || x.from > until) return [x];
  const out: PosePin[] = [];
  if (x.from < from - 1) out.push({ ...x, until: from - 1, ease_out: Math.min(x.ease_out, PIN_EASE) });
  if (x.until > until + 1) out.push({ ...x, from: until + 1, ease_in: Math.min(x.ease_in, PIN_EASE) });
  return out;
}

/** Takes the pins of a body out between two frames, or cuts them off there. */
export function clearPins(doc: SceneDoc, arm: string, from: number, until: number): number {
  const pins = pinsOf(doc.getObject(arm));
  const left = pins.flatMap((x) => without(x, from, until));
  if (left.length === pins.length && left.every((x, i) => x === pins[i])) return 0;
  setPins(doc, arm, left);
  return pins.length - left.length;
}

/** Ends the pins of one part between two frames. */
export function letGoOf(doc: SceneDoc, arm: string, part: string, from: number, until: number): void {
  const pins = pinsOf(doc.getObject(arm));
  if (pins.some((x) => x.part === part && x.from <= until && x.until >= from))
    setPins(
      doc,
      arm,
      pins.flatMap((x) => (x.part === part ? without(x, from, until) : [x])),
    );
}

/** The pins of a body whose times went through a change of time; a pin whose frames are all gone goes too. */
export function movedPins(pins: readonly PosePin[], move: (frame: number) => number): PosePin[] {
  return pins.flatMap((p) => {
    const [from, until] = [move(p.from), move(p.until)];
    if (from === p.from && until === p.until) return [p];
    return until <= from && p.until > p.from ? [] : [{ ...p, from, until: Math.max(from, until) }];
  });
}

// ------------------------------------------------------------------ who hangs on whom

const ARM_OF: Readonly<Record<string, readonly string[]>> = {
  hand: ['upper_arm', 'forearm', 'hand'],
  elbow: ['upper_arm', 'forearm', 'hand'],
  foot: ['thigh', 'shin', 'foot'],
  knee: ['thigh', 'shin', 'foot'],
};

/** The topmost bone a pinned part moves. */
const firstMoved = (part: string): string => {
  const m = /^(.+)\.([LR])$/.exec(part);
  return m && ARM_OF[m[1]] ? `${ARM_OF[m[1]][0]}.${m[2]}` : part;
};

/** The bones a bone hangs on, itself first. */
function upwards(doc: SceneDoc, arm: string, bone: string): string[] {
  const o = doc.getObject(arm);
  const parents = new Map(
    ((o?.data && doc.getArmature(o.data)?.bones) || []).map((b) => [b.name, b.parent ?? null]),
  );
  const out: string[] = [];
  for (let n: string | null = bone; n && !out.includes(n); n = parents.get(n) ?? null) out.push(n);
  return out;
}

/**
 * What a pinned part would hang on itself by: a chain of names, null when there is none. Somebody's hand on a broom
 * that hangs from that very hand, two hands that hold each other.
 */
export function pinCircle(doc: SceneDoc, arm: string, part: string, on: PinOn): string[] | null {
  const moved = firstMoved(part);
  const name = (id: string) => doc.getObject(id)?.name ?? id;
  const seen = new Set<string>();
  const walk = (object: string, bone: string | null, way: string[]): string[] | null => {
    const key = `${object} ${bone ?? ''}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const o = doc.getObject(object);
    if (!o) return null;
    const next: PinOn[] = [];
    if (bone) {
      const up = upwards(doc, object, bone);
      if (object === arm && up.includes(moved)) return [...way, `${name(object)}'s ${partWords(bone)}`];
      for (const p of pinsOf(o)) if (up.includes(firstMoved(p.part))) next.push(p);
      for (const b of up)
        for (const c of o.pose?.bones[b]?.constraints ?? [])
          if (c.target) next.push({ object: c.target, bone: c.subtarget || null });
    }
    if (o.parent) next.push({ object: o.parent, bone: o.parent_type === 'BONE' ? o.parent_bone : null });
    for (const c of o.constraints)
      if (c.target && !c.mute) next.push({ object: c.target, bone: c.subtarget || null });
    for (const n of next) {
      if (!n.object) continue;
      const found = walk(n.object, n.bone, [
        ...way,
        bone ? `${name(object)}'s ${partWords(bone)}` : name(object),
      ]);
      if (found) return found;
    }
    return null;
  };
  return on.object ? walk(on.object, on.bone, []) : null;
}

/** Refuses a pin that would hang on itself. */
export function refuseCircle(doc: SceneDoc, arm: string, part: string, on: PinOn): void {
  const way = pinCircle(doc, arm, part, on);
  if (way)
    throw new OperatorError(
      `${doc.getObject(arm)?.name}'s ${partWords(part)} cannot hold on to ${way[0]}, which hangs on it itself (${way.join(' → ')}): pin the other hand, or the one who follows to the one who leads`,
      'INVALID_PARAMS',
    );
}

// ------------------------------------------------------------------ what comes of them

export interface PinMiss {
  /** The farthest the part is from its place while the pin holds (metres), and at which frame. */
  metres: number;
  frame: number;
  /** The frames in which it is farther off than `from` metres. */
  frames: [number, number] | null;
}

/** Nearer than this a part is where it is pinned to (m). */
export const PIN_NEAR = 0.01;

/** How far a part is from where a pin has it at a frame; null: what it is pinned to is gone. */
export function missAt(fs: FrameState, arm: string, pin: PosePin): number | null {
  const bone = fs.boneMatrix(arm, pinBone(pin.part))?.matrix;
  const to = pin.object && !fs.doc.getObject(pin.object) ? null : fs.pinTarget(pin);
  if (!bone || !to) return null;
  return length3(sub3(transformPoint3(bone, pin.point), pinPlace(pin, to).at));
}

/** How far parts of a body are from their pins, looked at now and then while these hold; null: the target is gone. */
export function pinMisses(
  doc: SceneDoc,
  arm: string,
  pins: readonly PosePin[] = pinsOf(doc.getObject(arm)),
  looks = 12,
): Map<string, PinMiss | null> {
  const within = readBy(doc, [arm]);
  const states = new Map<number, FrameState>();
  const at = (f: number): FrameState => {
    let fs = states.get(f);
    if (!fs) states.set(f, (fs = new FrameState(doc, f, null, { within })));
    return fs;
  };
  return new Map(
    pins.map((p) => {
      const n = Math.min(looks, Math.max(1, Math.round(p.until - p.from)));
      let worst: PinMiss = { metres: 0, frame: p.from, frames: null };
      for (let i = 0; i <= n; i++) {
        const f = Math.round(p.from + ((p.until - p.from) * i) / n);
        const m = missAt(at(f), arm, p);
        if (m === null) return [p.id, null];
        if (m > worst.metres) worst = { ...worst, metres: m, frame: f };
        if (m > PIN_NEAR) worst.frames = worst.frames ? [worst.frames[0], f] : [f, f];
      }
      return [p.id, worst];
    }),
  );
}

/** The last frame something that begins at a frame stays by itself: the end of its shot, else two seconds on. */
export function pinsUntil(doc: SceneDoc, from: number): number {
  const shot = getShots(doc).find((s) => from >= s.frame_start && from <= s.frame_end);
  return shot ? shot.frame_end : from + Math.round(2 * (doc.getScene().fps || 24));
}

export interface Contact {
  part: PinPart;
  on: PinOn;
  from: number;
  until: number;
  ease_in?: number;
  ease_out?: number;
  /** Held at its point, turned as the movement has it. */
  free?: boolean;
  /** Fingers as they are, or by a shape. */
  below?: Record<string, Vec3>;
}

/** A part that goes farther than this from where it is half-way through does not rest there (m). */
const RESTS = 0.02;
/** What touches for fewer frames than this (two hands that clap) does not last. */
const LASTS = 4;

/**
 * Keeps what somebody was made to touch: pins each part where it is, for the frames in which it rests against what it
 * is on. A hand that pats or slides is left alone, and so is one that would hold on to itself.
 */
export function pinContacts(doc: SceneDoc, arm: string, contacts: readonly Contact[]): PosePin[] {
  const within = readBy(doc, [arm, ...contacts.flatMap((c) => c.on.object ?? [])]);
  const states = new Map<number, FrameState>();
  const state = (f: number): FrameState => {
    let fs = states.get(f);
    if (!fs) states.set(f, (fs = new FrameState(doc, f, null, { within })));
    return fs;
  };
  const made = contacts.flatMap((c): NewPin[] => {
    if (c.until - c.from < LASTS || pinCircle(doc, arm, c.part, c.on)) return [];
    const point = contactPoint(doc, arm, c.part);
    const at = (f: number) => placeOn(state(f), arm, c.part, c.on, point);
    const mid = Math.round((c.from + c.until) / 2);
    const rest = at(mid);
    if (!rest) return [];
    const near = (f: number): boolean => {
      const [p, to] = [at(f), state(f).pinTarget(c.on)];
      return !!p && !!to && length3(transformDirection3(to, sub3(p.place, rest.place))) < RESTS;
    };
    const step = Math.max(1, Math.round((c.until - c.from) / 24));
    let [from, until] = [mid, mid];
    while (from > c.from && near(Math.max(c.from, from - step))) from = Math.max(c.from, from - step);
    while (until < c.until && near(Math.min(c.until, until + step))) until = Math.min(c.until, until + step);
    if (until - from < 0.6 * (c.until - c.from)) return [];
    return [
      {
        part: c.part,
        ...c.on,
        ...rest,
        ...(c.free ? { turn: null } : {}),
        point,
        from,
        until,
        ease_in: c.ease_in ?? PIN_EASE,
        ease_out: c.ease_out ?? PIN_EASE,
        ...(c.below ? { below: c.below } : {}),
      },
    ];
  });
  return made.length ? addPins(doc, arm, made) : [];
}

/** A hand that stays farther from its goal than this does not touch it (m). */
const SHORT = 0.05;

/** What hands touch, as the functions that reach tell it; `hands`: how far each of them stayed from it. */
export const handContacts = (
  list: readonly { hand: Side; from: number; to: number; on?: PinOn }[],
  hands: readonly { hand: 'left' | 'right'; misses_m: number }[] = [],
): Contact[] =>
  list.flatMap((c) =>
    c.on && !hands.some((h) => h.hand === SIDE_WORDS[c.hand] && h.misses_m > SHORT)
      ? [{ part: `hand.${c.hand}` as const, on: c.on, from: Math.ceil(c.from), until: Math.floor(c.to) }]
      : [],
  );

/**
 * Lets go of what somebody who walks away leaves behind, from the frame the walk begins: feet, knees and hips, and
 * hands that hold on to what does not come along.
 */
export function letGoToWalk(doc: SceneDoc, arm: string, from: number, until: number): string[] {
  const pins = pinsOf(doc.getObject(arm));
  const now = pins.filter((p) => p.until > from && p.from < until);
  if (!now.length) return [];
  // (looked at without them: one that stays behind would drag the body, and with it the others)
  setPins(doc, arm, []);
  const gone = now.filter(
    (p) =>
      !p.object ||
      !/^(?:hand|elbow)/.test(p.part) ||
      staysBehind(doc, arm, p, Math.max(from, p.from), Math.min(until, p.until)),
  );
  const ids = new Set(gone.map((p) => p.id));
  setPins(
    doc,
    arm,
    // (and not again when they have arrived)
    pins.flatMap((p) => (ids.has(p.id) ? without(p, from, Infinity) : [p])),
  );
  return gone.map((p) => p.part);
}

/** Whether somebody gets away from what a hand of theirs is pinned to, between two frames. */
function staysBehind(doc: SceneDoc, arm: string, pin: PosePin, from: number, until: number): boolean {
  const within = readBy(doc, [arm]);
  const at = (f: number): Vec3 | null => {
    const fs = new FrameState(doc, f, null, { within });
    const [to, own] = [fs.pinTarget(pin), fs.world(arm)];
    return to && own && transformPoint3(invert4(own), transformPoint3(to, pin.place));
  };
  const a = at(from);
  return [0.25, 0.5, 0.75, 1].some((k) => {
    const b = a && at(from + (until - from) * k);
    return !b || length3(sub3(b, a)) > ALONG;
  });
}
/** A hand's place that moves less than this in the space of who walks comes along (m). */
const ALONG = 0.35;

/** Whether contacts are pinned at once, or told to somebody who pins them when everything else is done. */
export type PinWay = boolean | ((arm: string, contacts: readonly Contact[]) => void);

/** Pins what rests, or tells it; the names of the pins that were made. */
export function keepContacts(
  doc: SceneDoc,
  arm: string,
  contacts: readonly Contact[],
  way: PinWay | undefined,
): string[] {
  if (way === true) return pinContacts(doc, arm, contacts).map((p) => p.id);
  if (way && contacts.length) way(arm, contacts);
  return [];
}

/**
 * Lets go of what a part cannot hold on to any more, since it hangs on that very part now: the hand that took hold of
 * a lantern has it in the hand from `frame` on.
 */
export function letGoOfCircles(doc: SceneDoc, arm: string, frame: number): void {
  for (const p of pinsOf(doc.getObject(arm)))
    if (p.until >= frame && pinCircle(doc, arm, p.part, p)) letGoOf(doc, arm, p.part, frame, p.until);
}

/** The stands of feet that walk: on the ball, the heel free to come up. */
export const footContacts = (
  legs: readonly { foot: string; stands: readonly [number, number][] }[],
): Contact[] =>
  legs.flatMap(({ foot, stands }) =>
    isPinPart(foot)
      ? stands.map(([from, until]) => ({
          part: foot,
          on: IN_WORLD,
          from,
          until,
          ease_in: 1,
          ease_out: 2,
          free: true,
        }))
      : [],
  );

/** Where seat and feet stay once a clip has somebody sit, kneel or stand, until the shot ends. */
export const restContacts = (doc: SceneDoc, frame: number, seated: boolean): Contact[] =>
  ([...(seated ? ['hips' as const] : []), 'foot.L', 'foot.R'] as const).map((part) => ({
    part,
    on: IN_WORLD,
    from: frame,
    until: pinsUntil(doc, frame),
  }));

/** The pins of a body that hold at a frame. */
export const pinsAt = (o: Pick<ObjectData, 'pose'> | null, frame: number): PosePin[] =>
  pinsOf(o).filter((p) => pinWeight(p, frame) > 0);
