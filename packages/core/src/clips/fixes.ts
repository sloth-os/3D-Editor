import type { ArmatureData, BoneFix, FixKey, ObjectData, PoseFix, ShotData } from '../doc/types';
import type { Vec3 } from '../math/types';
import { multiplyQuat, quatFromEuler } from '../math/quat';
import { dot3, length3, scale3, sub3 } from '../math/vec3';
import type { SceneDoc } from '../doc/scene-doc';
import { getShots } from '../desk/shots';
import { FrameState, heldFrame } from '../eval/frame-state';
import { readBy } from '../eval/reads';
import {
  channelsOf,
  fixAt,
  fixedBones,
  fixShare,
  heldBones,
  offsetsAt,
  seenPose,
  shareOf,
  withOffsets,
} from '../armature/fixes';
import {
  NO_OFFSET,
  offsetBetween,
  offsetChannels,
  together,
  turnQuat,
  turnVector,
  undone,
  type BoneOffset,
} from '../armature/offset';
import { pinBone } from '../armature/pins';
import {
  bringBack,
  pullBone,
  stayingLimbs,
  type BoneChannels,
  type Limb,
  type PoseEdit,
} from '../armature/pose-transform';
import { OperatorError } from '../operators/context';
import { nameList } from '../operators/datablocks';
import { freeName } from './lookup';
import { partWords } from './pins';

/*
 * Corrections on top of finished motion, as data: made from what somebody wants to see at a frame, moved in time,
 * compared with the motion under them (docs/film-animation.md, "Corrections"). How they are laid on is
 * armature/fixes.ts.
 */

/** Most corrections an armature has, and most frames one is set at. */
export const MOST_FIXES = 200;
export const MOST_SET = 200;

/** Frames a correction takes to come and to go, where it does not begin or end at a cut. */
export const FIX_EASE = 5;

/** Two frames that are the same one. */
const NEAR = 1e-3;

export const fixesOf = (o: Pick<ObjectData, 'pose'> | null | undefined): readonly PoseFix[] =>
  o?.pose?.fixes ?? [];

/** Stores the corrections of an armature, in the order in which they lie on each other. */
export function setFixes(doc: SceneDoc, arm: string, fixes: readonly PoseFix[]): void {
  const o = doc.getObject(arm);
  if (!o) return;
  const { fixes: _old, ...pose } = o.pose;
  doc.updateObject(arm, { pose: fixes.length ? { ...pose, fixes: [...fixes] } : pose });
}

/** What was set at two frames that became one: for every bone and every mesh what was set last. */
function asOne(a: FixKey | undefined, b: FixKey): FixKey {
  if (!a) return b;
  const surfaces = [...(b.surfaces ?? []), ...(a.surfaces ?? [])];
  const over = { ...a.over, ...b.over };
  return {
    frame: b.frame,
    bones: { ...a.bones, ...b.bones },
    ...(surfaces.length ? { surfaces } : {}),
    ...(Object.keys(over).length ? { over } : {}),
  };
}

/** Corrections whose times went through a change of time; one whose frames are all gone goes too. */
export function movedFixes(fixes: readonly PoseFix[], move: (frame: number) => number): PoseFix[] {
  return fixes.flatMap((f) => {
    const [from, until] = [move(f.from), move(f.until)];
    if (from === f.from && until === f.until && f.keys.every((k) => move(k.frame) === k.frame)) return [f];
    if (until <= from && f.until > f.from) return [];
    const keys = new Map<number, FixKey>();
    for (const k of f.keys) {
      const frame = move(k.frame);
      keys.set(frame, asOne(keys.get(frame), { ...k, frame }));
    }
    return [{ ...f, from, until: Math.max(from, until), keys: [...keys.values()] }];
  });
}

/** More parts than this, and a correction is called a pose. */
const WHOLE = 8;

/** A free name for a correction, after the parts it is about: 'Left shoulder and right shoulder'. */
export function fixName(o: Pick<ObjectData, 'pose'>, parts: readonly string[]): string {
  const [first = 'correction', ...more] = parts.map(partWords);
  const all = more.length > 1 ? ` and ${more.length} more` : more.length ? ` and ${more[0]}` : '';
  const text = parts.length > WHOLE ? 'pose' : `${first}${all}`;
  return freeName(new Set(fixesOf(o).map((f) => f.name)), text[0].toUpperCase() + text.slice(1));
}

export type FixSpan = Pick<PoseFix, 'from' | 'until' | 'ease_in' | 'ease_out'>;

/** The shot that shows a frame. */
export function shotShowing(doc: SceneDoc, frame: number): ShotData | undefined {
  const shows = getShots(doc).filter((s) => frame >= s.frame_start && frame <= s.frame_end);
  return shows.find((s) => s.enabled) ?? shows[0];
}

/**
 * How long a correction takes to come and to go when nobody says: softly, but never over the cut into the picture before
 * or after it.
 */
export function usualEases(
  doc: SceneDoc,
  from: number,
  until: number,
): Pick<FixSpan, 'ease_in' | 'ease_out'> {
  const ease = (into: number) => (into < 1 ? 0 : Math.min(FIX_EASE, into + 1));
  return {
    ease_in: ease(from - (shotShowing(doc, from)?.frame_start ?? -Infinity)),
    ease_out: ease((shotShowing(doc, until)?.frame_end ?? Infinity) - until),
  };
}

/** The frames a correction is for when nobody says: the shot that shows the frame, else a moment round it. */
export function fixSpan(doc: SceneDoc, frame: number): FixSpan {
  const shot = shotShowing(doc, frame);
  return shot
    ? { from: shot.frame_start, until: shot.frame_end, ease_in: 0, ease_out: 0 }
    : momentOf(doc, frame);
}

/** Half a second to both sides of a frame, as far as its shot goes. */
export function momentOf(doc: SceneDoc, frame: number): FixSpan {
  const half = Math.round((doc.getScene().fps || 24) / 2);
  const at = Math.round(frame);
  const shot = shotShowing(doc, frame);
  const from = Math.max(at - half, shot?.frame_start ?? -Infinity);
  const until = Math.min(at + half, shot?.frame_end ?? Infinity);
  return { from, until, ...usualEases(doc, from, until) };
}

// ------------------------------------------------------------------ what is seen, and what lies under it

interface Shown {
  arm: ArmatureData;
  fs: FrameState;
  /** The pose as it is seen; its channels are what is to be seen of each bone. */
  edit: PoseEdit;
  /** What keys, clips and drivers give the bones. */
  plain: Readonly<Record<string, ObjectData['pose']['bones'][string]>>;
}

/** A body at a frame with these corrections, as it is before pins bring its hands and feet to their places. */
function shownWith(doc: SceneDoc, o: ObjectData, frame: number, fixes: readonly PoseFix[]): Shown {
  const arm = o.type === 'ARMATURE' && o.data ? doc.getArmature(o.data) : null;
  const fs = new FrameState(doc, frame, null, {
    within: readBy(doc, [o.id]),
    preview: { pins: new Map([[o.id, []]]), fixes: new Map([[o.id, fixes]]) },
  });
  const pose = arm && fs.pose(o.id);
  if (!arm || !pose) throw new OperatorError(`'${o.name}' has no pose at frame ${frame}`, 'FAILED');
  return {
    arm,
    fs,
    edit: seenPose(arm, pose, fs.posedBones(o.id)),
    plain: fs.get<ObjectData>('object', o.id)?.pose?.bones ?? {},
  };
}

/** The bones of a body at a frame, under its corrections and as those show them. */
export interface PoseLayers {
  /** What keys, clips and drivers give the bones. */
  motion: ObjectData['pose']['bones'];
  /** What is seen of them, but for what pins do. */
  seen: ObjectData['pose']['bones'];
  /** What is to be keyed so that a bone is seen like this. */
  under(bone: string, seen: Readonly<BoneChannels>): BoneChannels;
}

/** The pose of an armature at a frame with what its corrections do to it. */
export function poseLayers(doc: SceneDoc, o: ObjectData, frame: number): PoseLayers {
  const motion = new FrameState(doc, frame).get<ObjectData>('object', o.id)?.pose?.bones ?? {};
  const offsets = offsetsAt(fixesOf(o), frame, heldFrame(frame, o.anim_step));
  const arm = offsets && o.data ? doc.getArmature(o.data) : null;
  if (!arm) return { motion, seen: motion, under: (_bone, seen) => channelsOf(seen) };
  const held = heldBones(arm, motion);
  return {
    motion,
    seen: withOffsets(arm, motion, offsets!).bones,
    under(bone, seen) {
      const off = held.has(bone) ? undefined : offsets!.get(bone);
      return off ? offsetChannels(seen, undone(off)) : channelsOf(seen);
    },
  };
}

// ------------------------------------------------------------------ made from what is wanted

/** How somebody wants a body to be seen at a frame. */
export interface FixWish {
  /** Bones as they are to be seen: in the numbers of pose.transforms_set. */
  bones?: Readonly<Record<string, Partial<BoneChannels>>>;
  /** Shifts of parts from where they are seen (m, in the figure's own space). */
  move?: Readonly<Record<string, Readonly<Vec3>>>;
  /** Turns about the bones' own axes from how they are seen: an axis times its angle (radians). */
  turn?: Readonly<Record<string, Readonly<Vec3>>>;
  /** Hands and feet that stay meanwhile (default: the feet, when something is moved or turned). */
  stay?: readonly string[];
}

/** How far a part has come of what it was to (m, in the figure's own space). */
export interface PartMoved {
  part: string;
  by: Vec3;
  /** What is missing. */
  short: number;
}

const isJoint = (part: string): boolean => pinBone(part) !== part;
const FOOT = /^(?:foot|paw|hoof|ankle)(?![a-z])/i;

/** The limb whose elbow or knee a part is. */
function limbOfJoint(edit: PoseEdit, part: string): Limb | null {
  const lower = pinBone(part);
  return edit.limbs().find((l) => l.lower === lower) ?? null;
}

/** Refuses what names no part of a body, and says what there is. */
function requireParts(o: ObjectData, edit: PoseEdit, w: FixWish): void {
  const bones = [...edit.pose.bones.keys()];
  const has = (b: string) => edit.has(b);
  const unknown =
    [...Object.keys(w.bones ?? {}), ...Object.keys(w.turn ?? {})].find((b) => !has(b)) ??
    Object.keys(w.move ?? {}).find((p) => (isJoint(p) ? !limbOfJoint(edit, p) : !has(p)));
  if (unknown !== undefined)
    throw new OperatorError(
      `'${o.name}' has no '${unknown}'. It has ${nameList(bones, 60)}${edit.limbs().length ? '; to move there are elbow.L, elbow.R, knee.L and knee.R too' : ''}`,
      'NOT_FOUND',
    );
  const loose = w.stay?.find((n) => !edit.limb(n));
  if (loose !== undefined)
    throw new OperatorError(
      `'${loose}' is no hand or foot of '${o.name}' that could stay${
        edit.limbs().length
          ? `: ${nameList(
              edit.limbs().map((l) => l.end),
              12,
            )}`
          : ''
      }`,
      'INVALID_PARAMS',
    );
}

/** Brings a body to what is wanted, and tells how far its parts came. */
function wish(o: ObjectData, { edit, fs }: Shown, w: FixWish): PartMoved[] {
  requireParts(o, edit, w);
  const world = fs.world(o.id)!;
  const size = [0, 1, 2].map((i) => Math.hypot(world[4 * i], world[4 * i + 1], world[4 * i + 2]) || 1);
  const moves = Object.keys(w.move ?? {});
  const joints = moves.filter(isJoint);
  const pulled = edit.ordered(moves.filter((p) => !isJoint(p)));
  const turned = edit.ordered(Object.keys(w.turn ?? {}));
  const given = Object.keys(w.bones ?? {});
  const delta = (part: string): Vec3 => w.move![part].map((v, i) => v / size[i]) as Vec3;
  const placeOf = (part: string): Vec3 => {
    const bone = pinBone(part);
    return isJoint(part) || edit.movesFreely(bone) || edit.limb(bone) ? edit.head(bone) : edit.tail(bone);
  };
  const was = new Map(moves.map((p) => [p, placeOf(p)]));
  const feet =
    pulled.length || turned.length ? edit.limbs().flatMap((l) => (FOOT.test(l.end) ? l.end : [])) : [];
  const staying = stayingLimbs(edit, w.stay ?? feet, [...given, ...pulled, ...turned]);

  for (const name of given) {
    const c = edit.channels(name);
    const to = w.bones![name];
    edit.set(name, {
      ...channelsOf({ ...c, ...to }),
      ...(edit.connected(name) ? { location: c.location } : {}),
    });
  }
  for (const name of pulled) pullBone(edit, name, delta(name));
  for (const name of turned)
    edit.set(name, offsetChannels(edit.channels(name), { ...NO_OFFSET, turn: turnQuat(w.turn![name]) }));
  bringBack(edit, staying);
  for (const part of joints) edit.swing(limbOfJoint(edit, part)!, delta(part));

  return moves.map((part) => {
    const by = sub3(placeOf(part), was.get(part)!).map((v, i) => v * size[i]) as Vec3;
    const way = w.move![part];
    const far = length3(way);
    // (an elbow goes round its circle: what counts is how far it came in the direction it was to go)
    const short = isJoint(part) ? far - (far && dot3(by, way) / far) : length3(sub3(way, by));
    return { part, by, short: Math.max(0, short) };
  });
}

export const rounded = (v: Readonly<Vec3>): Vec3 => v.map((x) => Math.round(x * 1e7) / 1e7 || 0) as Vec3;

/** What gives an offset once a share of it counts. */
function inFull(o: Readonly<BoneOffset>, share: number, connected: boolean): BoneFix {
  const move = scale3(o.move, 1 / share);
  const turn = scale3(turnVector(o.turn), 1 / share);
  const size = o.size.map((v) => 1 + (v - 1) / share) as Vec3;
  return {
    ...(!connected && length3(move) > 1e-6 ? { move: rounded(move) } : {}),
    ...(length3(turn) > 1e-5 ? { turn: rounded(turn) } : {}),
    ...(size.some((v) => Math.abs(v - 1) > 1e-6) ? { size: rounded(size) } : {}),
  };
}

/** What some corrections give one bone together. */
const partOf = (fixes: readonly PoseFix[], bone: string, frame: number): BoneOffset =>
  fixes.reduce<BoneOffset>((t, f) => {
    const share = fixShare(f, frame);
    return share ? together(t, shareOf(fixAt(f, bone, frame), share)) : t;
  }, NO_OFFSET);

/** What was set at a frame without some bones. */
const keyWithout = ({ over, ...k }: FixKey, bones: ReadonlySet<string>): FixKey => ({
  ...k,
  bones: Object.fromEntries(Object.entries(k.bones).filter(([b]) => !bones.has(b))),
  ...(over ? { over: Object.fromEntries(Object.entries(over).filter(([b]) => !bones.has(b))) } : {}),
});

const without = (f: PoseFix, bones: ReadonlySet<string>): PoseFix => ({
  ...f,
  keys: f.keys.map((k) => keyWithout(k, bones)),
});

/** A correction set for a bone at a frame: as it is there from now on; at the other frames it was set at it stays as it was. */
function setAt(f: PoseFix, frame: number, bone: string, value: BoneFix): PoseFix {
  const fresh = !f.keys.some((k) => Object.hasOwn(k.bones, bone));
  const keys = f.keys.map((k) => (fresh ? { ...k, bones: { ...k.bones, [bone]: {} } } : k));
  const i = keys.findIndex((k) => Math.abs(k.frame - frame) < NEAR);
  if (i >= 0) keys[i] = { ...keys[i], bones: { ...keys[i].bones, [bone]: value } };
  else keys.push({ frame, bones: { [bone]: value } });
  return { ...f, keys: keys.sort((a, b) => a.frame - b.frame) };
}

/** A correction changed for a bone by as much at all frames it was set at as at this one. */
function setThroughout(f: PoseFix, frame: number, bone: string, value: BoneFix): PoseFix {
  if (!f.keys.some((k) => Object.hasOwn(k.bones, bone))) {
    // (set at one frame only it holds all through)
    if (!f.keys.length) return setAt(f, frame, bone, value);
    const near = f.keys.reduce((a, k) => (Math.abs(k.frame - frame) < Math.abs(a.frame - frame) ? k : a));
    return {
      ...f,
      keys: f.keys.map((k) => (k === near ? { ...k, bones: { ...k.bones, [bone]: value } } : k)),
    };
  }
  const change = together(undone(shareOf(fixAt(f, bone, frame), 1)), shareOf(value, 1));
  return {
    ...f,
    keys: f.keys.map((k) =>
      Object.hasOwn(k.bones, bone)
        ? {
            ...k,
            bones: { ...k.bones, [bone]: inFull(together(shareOf(k.bones[bone], 1), change), 1, false) },
          }
        : k,
    ),
  };
}

/** A correction without bones it does nothing to, and without frames at which it says nothing; null: nothing is left. */
export function tidyFix(f: PoseFix): PoseFix | null {
  const idle = fixedBones(f).filter((b) => f.keys.every((k) => !Object.keys(k.bones[b] ?? {}).length));
  const { keys } = idle.length ? without(f, new Set(idle)) : f;
  const left = keys.filter((k) => Object.keys(k.bones).length || k.surfaces?.length);
  return left.length ? { ...f, keys: left } : null;
}

/** A correction without some bones, or without what was set at a frame; with both: without these bones there. */
export function fixWithout(f: PoseFix, o: { bones?: readonly string[]; frame?: number }): PoseFix | null {
  const bones = o.bones && new Set(o.bones);
  const keys = f.keys.flatMap((k): FixKey[] => {
    if (o.frame !== undefined && Math.abs(k.frame - o.frame) >= NEAR) return [k];
    return bones ? [keyWithout(k, bones)] : o.frame === undefined ? [k] : [];
  });
  return tidyFix({ ...f, keys });
}

/** How the bones of a body are turned at a frame without any correction or pin. */
export const turnsUnder = (doc: SceneDoc, o: ObjectData, frame: number): ((bone: string) => Vec3) => {
  const { edit } = shownWith(doc, o, frame, []);
  return (bone) => edit.channels(bone).rotation_euler;
};

/**
 * Changes a correction (one that is stored, or a new one, which comes on top of the others) so that a body is seen at
 * a frame as it is wanted. `throughout`: by as much at all frames the correction was set at. Writes nothing.
 */
export function layFix(
  doc: SceneDoc,
  o: ObjectData,
  draft: PoseFix,
  frame: number,
  wanted: FixWish,
  throughout = false,
): { fix: PoseFix | null; moved: PartMoved[] } {
  const share = fixShare(draft, frame);
  if (!share) throw new OperatorError(`'${draft.name}' does not count at frame ${frame}`, 'INVALID_PARAMS');
  const stored = fixesOf(o);
  const at = stored.findIndex((f) => f.id === draft.id);
  const [below, above] = at < 0 ? [stored, []] : [stored.slice(0, at), stored.slice(at + 1)];
  const all = (f: PoseFix) => [...below, f, ...above];

  const shown = shownWith(doc, o, frame, all(draft));
  const { arm, edit, plain } = shown;
  const seen = new Map(edit.pose.order.map((n) => [n, channelsOf(edit.channels(n))]));
  const moved = wish(o, shown, wanted);
  const differs = (a: BoneChannels, b: BoneChannels) =>
    (['location', 'rotation_euler', 'scale'] as const).some((k) =>
      a[k].some((v, i) => Math.abs(v - b[k][i]) > 1e-6),
    );
  const changed = edit.ordered(
    [...edit.changed].flatMap(([name, c]) => (differs(c, seen.get(name)!) ? name : [])),
  );
  const held = heldBones(arm, plain);
  let fix = draft;
  for (const name of changed) {
    // (what a constraint gives depends on the bones above, which are right by now)
    const only = new Set([name]);
    const base = held.has(name)
      ? shownWith(
          doc,
          o,
          frame,
          all(fix).map((f) => without(f, only)),
        ).edit.channels(name)
      : channelsOf(Object.hasOwn(plain, name) ? plain[name] : undefined);
    const need = together(
      undone(partOf(below, name, frame)),
      together(offsetBetween(base, edit.channels(name)), undone(partOf(above, name, frame))),
    );
    const value = inFull(need, share, edit.connected(name));
    fix = throughout ? setThroughout(fix, frame, name, value) : setAt(fix, frame, name, value);
  }
  const touched = new Set(changed);
  const keys = fix.keys.map((k) => {
    const bones = Object.keys(k.bones).filter((b) => touched.has(b));
    if (!bones.length) return k;
    const under = turnsUnder(doc, o, k.frame);
    return { ...k, over: { ...k.over, ...Object.fromEntries(bones.map((b) => [b, rounded(under(b))])) } };
  });
  return { fix: tidyFix({ ...fix, keys }), moved };
}

/** A correction set for its bones at a frame too, as it is there: from then on it can be changed there by itself. */
export function setHere(doc: SceneDoc, o: ObjectData, f: PoseFix, frame: number): PoseFix {
  const i = f.keys.findIndex((k) => Math.abs(k.frame - frame) < NEAR);
  const had: FixKey = f.keys[i] ?? { frame, bones: {} };
  const all = fixedBones(f).filter((b) => !Object.hasOwn(had.bones, b));
  if (!all.length) return f;
  const under = turnsUnder(doc, o, frame);
  const key: FixKey = {
    ...had,
    bones: {
      ...had.bones,
      ...Object.fromEntries(all.map((b) => [b, inFull(shareOf(fixAt(f, b, frame), 1), 1, false)])),
    },
    over: { ...had.over, ...Object.fromEntries(all.map((b) => [b, rounded(under(b))])) },
  };
  return {
    ...f,
    keys: [...f.keys.filter((_, n) => n !== i), key].sort((a, b) => a.frame - b.frame),
  };
}

/** Notes at the frames a correction was set at how bones are turned there without any: strayOf goes by it. */
export function noteUnder(
  doc: SceneDoc,
  o: ObjectData,
  f: PoseFix,
  frames: readonly number[],
  bones: readonly string[],
): PoseFix {
  if (!bones.length) return f;
  return {
    ...f,
    keys: f.keys.map((k) => {
      if (!frames.some((x) => Math.abs(x - k.frame) < NEAR)) return k;
      const under = turnsUnder(doc, o, k.frame);
      return { ...k, over: { ...k.over, ...Object.fromEntries(bones.map((b) => [b, rounded(under(b))])) } };
    }),
  };
}

// ------------------------------------------------------------------ whether the motion under it is another one

/** From here on a bone goes another way than when a correction was made over it (degrees). */
export const ASTRAY_DEG = 25;

export interface Stray {
  bone: string;
  frame: number;
  /** How far the bone is turned from how it was. */
  degrees: number;
}

/** Where the motion under a correction differs most from the one it was made for; null: it is that one. */
export function strayOf(doc: SceneDoc, o: ObjectData, f: PoseFix): Stray | null {
  let worst: Stray | null = null;
  for (const k of f.keys) {
    const noted = Object.entries(k.over ?? {}).filter(([b]) =>
      Object.hasOwn(k.bones, b) ? Object.keys(k.bones[b]).length : k.surfaces?.length,
    );
    if (!noted.length) continue;
    const under = turnsUnder(doc, o, k.frame);
    for (const [bone, was] of noted) {
      const [x, y, z, w] = quatFromEuler(was);
      const by = turnVector(multiplyQuat([-x, -y, -z, w], quatFromEuler(under(bone))));
      const degrees = (length3(by) * 180) / Math.PI;
      if (degrees >= ASTRAY_DEG && degrees > (worst?.degrees ?? 0)) worst = { bone, frame: k.frame, degrees };
    }
  }
  return worst;
}
