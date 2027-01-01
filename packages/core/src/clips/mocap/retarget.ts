import type { Quat, Vec3 } from '../../math/types';
import type { ActionChannel, ActionData, ClipBone } from '../../doc/film-types';
import type { ObjectData } from '../../doc/types';
import { SceneDoc } from '../../doc/scene-doc';
import { multiplyQuat, quatFromEuler, rotateVec3ByQuat } from '../../math/quat';
import { add3, length3, scale3, sub3, transformDirection3 } from '../../math/vec3';
import { quatFromRotationMatrix, rotationPart } from '../../armature/bone-math';
import { poseBoneOfPath, poseBonePath } from '../../armature/edit';
import { actionChannelValue, encodeSamples, nearestEuler } from '../../anim/nla';
import { FrameState } from '../../eval/frame-state';
import { OperatorError } from '../../operators/context';
import { nameList } from '../../operators/datablocks';
import { createActor, isActor, refreshAttached } from '../../desk/characters';
import { HUMANOID_KINDS, type ActorKind } from '../../desk/characters/types';
import type { GaitName } from '../../desk/characters/gait';
import { moveActor } from '../../desk/characters/locomotion';
import { requireActor } from '../../desk/characters/rig';
import { actBody, clearFace, clearHead, clearThighs, clearTrunk, type ActBody } from '../act/body';
import {
  ANGLE_TOLERANCE,
  applyClip,
  LEG_TOLERANCE,
  MAX_CLIP_FRAMES,
  mixPoses,
  PoseUnder,
  writeValues,
} from '../act/apply';
import { posedBody, type BodyPose } from '../act/perform';
import { mixEuler, rigKind, rigSize } from '../action';
import { libraryClip } from '../library';
import { placeStrip } from '../place';
import {
  bonesOf,
  carryOver,
  clearHands,
  closeMotion,
  cutMotion,
  cutWay,
  findLoop,
  mirrorMotion,
  motionRig,
  plantFeet,
  readMotion,
  repeatMotion,
  retimeMotion,
  smoothMotion,
  splitWay,
  type BodyMotion,
  type FeetReport,
  type FigureWay,
  type MotionRig,
} from './carry';
import { missingSlots, type Slot } from './slots';

/*
 * A recorded motion on a figure of the film (mocap.retarget): read from a clip with a skeleton of its own, from
 * what an armature does, or from a clip of the library; carried over to the target's body, its feet
 * set down, and written as keys or as a clip on a track, the figure's own place and heading going along.
 */

const inv = (q: Readonly<Quat>): Quat => [-q[0], -q[1], -q[2], q[3]];

// ------------------------------------------------------------------ sources

export interface MotionSource {
  name: string;
  kind: 'clip' | 'armature' | 'library';
  rig: MotionRig;
  /** First and last frame there is, and how frames in between are read. */
  from: number;
  to: number;
  read(from: number, frames: number): BodyMotion;
}

const parentsFirst = (bones: readonly ClipBone[]): ClipBone[] => {
  const by = new Map(bones.map((b) => [b.name, b]));
  const out = new Map<string, ClipBone>();
  const add = (b: ClipBone, depth = 0) => {
    if (out.has(b.name) || depth > 500) return;
    const p = b.parent ? by.get(b.parent) : undefined;
    if (p) add(p, depth + 1);
    out.set(b.name, b);
  };
  bones.forEach((b) => add(b));
  return [...out.values()];
};

/** What a clip shows on the skeleton it was made on. */
export function clipSource(
  a: ActionData,
  skeleton: readonly ClipBone[],
  map?: Readonly<Record<string, string>>,
): MotionSource {
  const rig = motionRig(parentsFirst(skeleton), map);
  const channels = new Map<string, { rot: ActionChannel[]; loc: ActionChannel[] }>();
  for (const c of a.channels) {
    const bone = c.target === 'OBJECT' ? poseBoneOfPath(c.path) : null;
    if (!bone) continue;
    const of = channels.get(bone) ?? { rot: [], loc: [] };
    if (c.path.endsWith('.rotation_euler')) of.rot.push(c);
    else if (c.path.endsWith('.location')) of.loc.push(c);
    channels.set(bone, of);
  }
  const vec = (list: readonly ActionChannel[] | undefined, frame: number): Vec3 => {
    const v: Vec3 = [0, 0, 0];
    for (const c of list ?? []) v[c.index] = actionChannelValue(a, c, frame) ?? 0;
    return v;
  };
  return {
    name: a.name,
    kind: 'clip',
    rig,
    from: a.frame_start,
    to: a.frame_end,
    read: (from, frames) =>
      readMotion(rig, frames, (i) => {
        const q = new Map<string, Quat>();
        const at = new Map<string, Vec3>();
        for (const b of rig.bones) {
          const own = channels.get(b.name);
          const rest = rig.rest.get(b.name)!.q;
          const p = b.parent && rig.by.has(b.parent) ? b.parent : null;
          const carried: Quat = p ? multiplyQuat(q.get(p)!, inv(rig.rest.get(p)!.q)) : [0, 0, 0, 1];
          const frame = multiplyQuat(carried, rest);
          const head = p
            ? add3(at.get(p)!, rotateVec3ByQuat(carried, sub3(b.head, rig.by.get(p)!.head)))
            : ([...b.head] as Vec3);
          at.set(
            b.name,
            own?.loc.length ? add3(head, rotateVec3ByQuat(frame, vec(own.loc, from + i))) : head,
          );
          q.set(b.name, own?.rot.length ? multiplyQuat(frame, quatFromEuler(vec(own.rot, from + i))) : frame);
        }
        return { q: (b) => q.get(b)!, at: (b) => at.get(b)! };
      }),
  };
}

export const skeletonOf = (doc: SceneDoc, o: ObjectData): ClipBone[] => {
  const arm = o.type === 'ARMATURE' && o.data ? doc.getArmature(o.data) : null;
  if (!arm) throw new OperatorError(`'${o.name}' is no armature`, 'INVALID_PARAMS');
  return parentsFirst(
    arm.bones.map((b) => ({
      name: b.name,
      parent: b.parent ?? null,
      head: [...b.head] as Vec3,
      tail: [...b.tail] as Vec3,
      roll: b.roll,
    })),
  );
};

/** What an armature of the scene does: its keys, strips and where it goes. */
export function armatureSource(
  doc: SceneDoc,
  o: ObjectData,
  map?: Readonly<Record<string, string>>,
): MotionSource {
  const rig = motionRig(skeletonOf(doc, o), map);
  const scene = doc.getScene();
  const used = [...new Set([...rig.slots.values(), rig.bones[0].name])];
  return {
    name: o.name,
    kind: 'armature',
    rig,
    from: scene.frame_start,
    to: scene.frame_end,
    read: (from, frames) =>
      readMotion(rig, frames, (i) => {
        const state = new FrameState(doc, from + i);
        const world = state.world(o.id)!;
        const size = Math.hypot(world[0], world[1], world[2]) || 1;
        const q = new Map<string, Quat>();
        const at = new Map<string, Vec3>();
        for (const b of used) {
          const m = state.boneMatrix(o.id, b)!.matrix;
          q.set(b, quatFromRotationMatrix(rotationPart(m)));
          at.set(b, [m[12] / size, m[13] / size, m[14] / size]);
        }
        return { q: (b) => q.get(b)!, at: (b) => at.get(b)! };
      }),
  };
}

/** Ways to go that are a source too, beside the clips of the library: metres of it for a figure of ordinary build. */
export const GOING = { walk: 7, run: 14 } as const;

/** A clip of the motion library, or a walk or run straight ahead, acted by a figure of ordinary build. */
export function librarySource(id: string, fps: number): MotionSource | null {
  const metres = Object.hasOwn(GOING, id) ? GOING[id as keyof typeof GOING] : null;
  const clip = metres ? null : libraryClip(id);
  if (!clip && !metres) return null;
  const doc = SceneDoc.create({ empty: true });
  doc.updateScene({ fps });
  const { actor } = createActor(doc, { kind: 'man', name: 'Model' });
  if (!clip) {
    const way = moveActor(doc, actor, [[0, -metres!, 0]], { frame_start: 1, gait: id as GaitName });
    const s = armatureSource(doc, doc.getObject(requireActor(doc, actor).id)!);
    return { ...s, name: id, kind: 'library', from: 1, to: way.frame_settled };
  }
  const done = applyClip(doc, actor, clip, { frame: 1, blend_in: 0, blend_out: 0, face: false });
  const s = armatureSource(doc, doc.getObject(requireActor(doc, actor).id)!);
  return { ...s, name: clip.id, kind: 'library', from: done.frames[0], to: done.frames[1] };
}

/** The motion meant by a name: a clip of the project, an armature, or a clip of the library. */
export function motionSource(doc: SceneDoc, ref: string, map?: Record<string, string>): MotionSource {
  const all = doc.listActions();
  const lower = ref.toLowerCase();
  const a =
    doc.getAction(ref) ?? all.find((x) => x.name === ref) ?? all.find((x) => x.name.toLowerCase() === lower);
  if (a) return clipSource(a, a.skeleton ?? skeletonFor(doc, a), map);
  const o = doc.resolveObject(ref);
  if (o) return armatureSource(doc, o, map);
  const id = lower.trim().replace(/[\s-]+/g, '_');
  const s = librarySource(libraryClip(id)?.id ?? id, doc.getScene().fps);
  if (s) return s;
  const takes = all.filter((x) => x.skeleton).map((x) => x.name);
  throw new OperatorError(
    `No clip, armature or library clip '${ref}'${takes.length ? `. Recordings here: ${nameList(takes)}` : ' (mocap.import brings a recording in)'}`,
    'NOT_FOUND',
  );
}

/** The skeleton of a clip that has none of its own: an armature of the scene with its bones. */
function skeletonFor(doc: SceneDoc, a: ActionData) {
  const bones = new Set(a.channels.flatMap((c) => poseBoneOfPath(c.path) ?? []));
  if (bones.size)
    for (const o of doc.listObjects()) {
      const arm = o.type === 'ARMATURE' && o.data ? doc.getArmature(o.data) : null;
      if (!arm) continue;
      const names = new Set(arm.bones.map((b) => b.name));
      if ([...bones].every((b) => names.has(b)))
        return arm.bones.map((b) => ({ ...b, parent: b.parent ?? null }));
    }
  throw new OperatorError(
    `'${a.name}' does not say what skeleton it was made on, and no armature here has its bones${bones.size ? ` (${nameList([...bones], 8)})` : ''}`,
    'INVALID_PARAMS',
  );
}

// ------------------------------------------------------------------ onto a figure

export interface RetargetOptions {
  /** Scene frame at which it begins. */
  frame: number;
  /** Part of the source, in its frames. */
  from?: number;
  to?: number;
  layer?: 'full' | 'upper';
  mirror?: boolean;
  speed?: number;
  /** The figure stays where it is; the feet go under it. */
  in_place?: boolean;
  /** Round after round of the stretch that repeats best (or of from … to, when both are given). */
  loop?: boolean;
  repeat?: number;
  until?: number;
  as?: 'keys' | 'strip';
  /** Frames on both sides over which trembling is evened out. */
  smooth?: number;
  /** Hold feet that stand and set them on the ground. */
  feet?: boolean;
  blend_in?: number;
  blend_out?: number;
  /** Bones of the target by hand: 'thigh.L' → its name. */
  map?: Readonly<Record<string, string>>;
}

export interface Retargeted {
  frames: [number, number];
  /** What of the body moves, and what the source has no motion for. */
  moved: Slot[];
  still: Slot[];
  keys: number;
  strip?: { track: string; strip: string; action: string };
  /** The stretch of the source it repeats. */
  loop?: { from: number; to: number; gap: number };
  feet: FeetReport | null;
  /** Where the figure stands in the end, and what it turned by (radians). */
  at: Vec3;
  turned: number;
  travelled: number;
  warnings: string[];
}

const UPPER = /^(spine|chest|neck|head|shoulder|upper_arm|forearm|hand|thumb|index|middle|ring|pinky)/;
const LEGS = /^(hips|thigh|shin|foot|toe)/;
const smooth01 = (u: number) => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

export function retargetMotion(
  doc: SceneDoc,
  source: MotionSource,
  target: ObjectData,
  o: RetargetOptions,
): Retargeted {
  const warnings: string[] = [];
  const fps = doc.getScene().fps;
  const arm = doc.getArmature(target.data ?? '');
  const rig = motionRig(skeletonOf(doc, target), o.map);
  const lacking = (r: MotionRig, name: string, how: string) => {
    const missing = missingSlots(r.slots);
    if (missing.length)
      throw new OperatorError(
        `Nothing on '${name}' was recognised as ${nameList(missing)}; its bones are ${nameList(
          r.bones.map((b) => b.name),
          40,
        )}. ${how}`,
        'INVALID_PARAMS',
      );
  };
  lacking(source.rig, source.name, "Say in 'source_map' which bone is which");
  lacking(rig, target.name, "Say in 'map' which bone is which");

  let from = o.from ?? source.from;
  let to = o.to ?? source.to;
  if (source.kind !== 'armature') {
    from = Math.max(source.from, from);
    to = Math.min(source.to, to);
  }
  if (to - from < 2)
    throw new OperatorError(
      `'${source.name}' goes from frame ${source.from} to ${source.to}: nothing is left between ${from} and ${to}`,
      'INVALID_PARAMS',
    );
  if (to - from > MAX_CLIP_FRAMES)
    throw new OperatorError(
      `${to - from} frames are more than one call fills (${MAX_CLIP_FRAMES}): take a part with 'from' and 'to'`,
      'INVALID_PARAMS',
    );

  let m = carryOver(source.read(from, Math.round(to - from) + 1), source.rig, rig);
  if (o.mirror) m = mirrorMotion(m);
  if (o.smooth) m = smoothMotion(m, o.smooth);
  let loop: Retargeted['loop'];
  const upper = o.layer === 'upper';
  let round = 0;
  let margin = 0;
  if (o.loop) {
    let [a, b, gap] = [0, m.frames - 1, 0];
    if (o.from === undefined || o.to === undefined) {
      const found = findLoop(m, Math.max(4, Math.round(0.5 * fps)));
      if (!found)
        throw new OperatorError(
          `'${source.name}' is too short to find a stretch that repeats: give 'from' and 'to'`,
          'INVALID_PARAMS',
        );
      ({ from: a, to: b, gap } = found);
    }
    loop = { from: from + a, to: from + b, gap };
    m = cutMotion(m, a, b);
  }
  const speed = o.speed ?? 1;
  if (speed !== 1) m = retimeMotion(m, Math.max(3, Math.round((m.frames - 1) / speed) + 1));
  let total = m.frames - 1;
  const strip = o.as === 'strip';
  if (o.loop) {
    round = total;
    const closed = closeMotion(m);
    total =
      o.until !== undefined
        ? Math.round(o.until - o.frame)
        : Math.max(1, Math.round(round * (o.repeat ?? (strip ? 1 : 2))));
    if (total < 1)
      throw new OperatorError(`'until' (${o.until}) must lie after 'frame' (${o.frame})`, 'INVALID_PARAMS');
    if (total > MAX_CLIP_FRAMES)
      throw new OperatorError(
        `${total} frames are more than one call fills (${MAX_CLIP_FRAMES})`,
        'INVALID_PARAMS',
      );
    // rounds before and after it, so that feet and way are the same in every round
    margin = round * Math.ceil((1.5 * fps) / round);
    m = repeatMotion(closed, total + 1 + 2 * margin);
  } else if (o.until !== undefined || (o.repeat ?? 1) !== 1)
    warnings.push("'repeat' and 'until' are for loops: say loop: true");

  const feet = !upper && (o.feet ?? true) ? plantFeet(m, rig, fps, { lift: true }) : null;
  if (margin && feet)
    for (const S of ['L', 'R'] as const)
      feet.stands[S] = feet.stands[S].flatMap(([a, b]): [number, number][] =>
        b < margin || a > margin + total ? [] : [[Math.max(0, a - margin), Math.min(total, b - margin)]],
      );
  if (feet && !feet.stands.L.length && !feet.stands.R.length)
    warnings.push('no foot stands still long enough to be held: the feet were left as they came');

  const meta = isActor(doc, target.id) ? requireActor(doc, target.id) : null;
  const person: ActBody | null =
    meta && arm && HUMANOID_KINDS.includes(meta.kind as ActorKind) ? actBody(meta, arm) : null;
  if (person)
    clearHands(m, rig, (S, posed, points) => {
      const face = clearFace(person, posed, points);
      if (face) return face;
      const head = clearHead(person, posed, S, points);
      if (length3(head) > 0) return head;
      let most: Vec3 = [0, 0, 0];
      for (const p of points.slice(0, 3)) {
        const gap = 0.012 * person.height;
        const out = sub3(clearThighs(person, posed, clearTrunk(person, posed, p, gap), gap), p);
        if (length3(out) > length3(most)) most = out;
      }
      return most;
    });

  // ---------------------------------------------------------------- the figure's way

  const now = new FrameState(doc, o.frame).get<ObjectData>('object', target.id) ?? target;
  let way: FigureWay | null = upper ? null : splitWay(m, rig, fps);
  if (margin) {
    m = cutMotion(m, margin, margin + total);
    if (way) way = cutWay(way, margin, margin + total);
  }
  if (way && o.in_place) {
    // on the spot the hips still turn, the figure does not; a loop does not wind itself up
    const about = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];
    const { turn } = way;
    if (!o.loop) {
      for (const list of m.turns.values())
        list.forEach((q, i) => (list[i] = multiplyQuat(about(turn[i]), q)));
      m.mid.forEach((p, i) => {
        const d = rotateVec3ByQuat(about(turn[i]), [p[0] - rig.mid[0], p[1] - rig.mid[1], 0]);
        m.mid[i] = [rig.mid[0] + d[0], rig.mid[1] + d[1], p[2]];
      });
    }
    way = null;
  }
  way ??= { at: m.mid.map((): Vec3 => [0, 0, 0]), turn: new Float64Array(m.frames) };
  const bones = bonesOf(m, rig);
  if (upper)
    for (const bone of [...bones.rot.keys()]) {
      const slot = [...rig.slots].find(([, b]) => b === bone)![0];
      if (!UPPER.test(slot)) bones.rot.delete(bone);
    }
  const slotOf = new Map([...rig.slots].map(([s, b]) => [b, s]));

  // ---------------------------------------------------------------- from the pose before, and back

  const end = o.frame + total;
  const quarter = Math.round(fps / 4);
  const blendIn = Math.min(total, Math.round(o.blend_in ?? (strip ? 0 : Math.min(quarter, total / 3))));
  const blendOut = Math.min(
    total - blendIn,
    Math.round(o.blend_out ?? (upper && !strip ? Math.min(quarter, total / 3) : 0)),
  );
  const shown = {
    rot: new Map([...bones.rot].map(([b, v]) => [b, v.map((e) => [...e] as Vec3)])),
    location: bones.location.map((v) => [...v] as Vec3),
  };
  if (!strip && (blendIn > 0 || blendOut > 0)) {
    const weight = (i: number) =>
      Math.min(blendIn ? smooth01(i / blendIn) : 1, blendOut ? smooth01((total - i) / blendOut) : 1);
    const under = person ? new PoseUnder(doc, person, target) : null;
    const rest = person?.rest.get('hips');
    for (let i = 0; i <= total; i++) {
      const w = weight(i);
      if (w >= 1) continue;
      if (person && under && rest) {
        // feet step from where they are to where the take has them
        const b: BodyPose = {
          rot: Object.fromEntries([...bones.rot].map(([n, v]) => [n, v[i]])),
          hips: transformDirection3(rest, bones.location[i]),
        };
        const mixer = { body: person, posedOf: (p: BodyPose) => posedBody(person, p) };
        const mixed = mixPoses(mixer, under.at(o.frame + i), b, w, !upper);
        for (const [n, v] of shown.rot) v[i] = mixed.rot[n] ?? v[i];
        shown.location[i] = transformDirection3(person.inv.get('hips')!, mixed.hips);
      } else {
        const pose = new FrameState(doc, o.frame + i).get<ObjectData>('object', target.id)?.pose?.bones ?? {};
        for (const [n, v] of shown.rot)
          v[i] = mixEuler((pose[n]?.rotation_euler ?? [0, 0, 0]) as Vec3, v[i], w);
        const l = (pose[bones.hips]?.location ?? [0, 0, 0]) as Vec3;
        shown.location[i] = add3(scale3(l, 1 - w), scale3(shown.location[i], w));
      }
    }
  }

  // ---------------------------------------------------------------- writing

  const before = now.pose?.bones ?? {};
  let keys = 0;
  let placed: Retargeted['strip'];
  if (strip) {
    const n = o.loop ? round : total;
    const cut = <T>(v: readonly T[]): T[] => v.slice(0, n + 1);
    const channels: ActionChannel[] = [];
    const add = (bone: string, prop: 'rotation_euler' | 'location', v: readonly Vec3[]) => {
      for (let index = 0; index < 3; index++)
        channels.push({
          target: 'OBJECT',
          path: poseBonePath(bone, prop),
          index,
          keyframes: [],
          extrapolation: 'CONSTANT',
          samples: encodeSamples(v.map((x) => x[index])),
        });
    };
    if (o.loop && total < n)
      throw new OperatorError(
        `One round has ${n} frames: 'until' or 'repeat' must leave room for at least one`,
        'INVALID_PARAMS',
      );
    for (const [bone, v] of shown.rot) add(bone, 'rotation_euler', evenly(cut(v)));
    if (!upper) add(bones.hips, 'location', cut(shown.location));
    const action = doc.getAction(
      doc.addAction({
        name: `${source.name}${o.mirror ? ' mirrored' : ''} (${target.name})`,
        channels,
        frame_start: 1,
        frame_end: n + 1,
        use_cyclic: !!o.loop,
        rig: rigKind(arm),
        rig_size: rigSize(arm),
        tags: ['mocap'],
        description: `'${source.name}' carried over to ${target.name}`,
      }),
    )!;
    const p = placeStrip(doc, doc.getObject(target.id)!, action, {
      frame: o.frame,
      repeat: o.loop ? total / n : 1,
      blend_in: o.blend_in ?? 0,
      blend_out: o.blend_out ?? 0,
      own_keys: 'PUSH_DOWN',
    });
    warnings.push(...p.warnings);
    placed = { track: p.track.name, strip: p.strip.name, action: action.name };
  } else {
    const put = (bone: string, prop: 'rotation_euler' | 'location', v: readonly Vec3[], tol: number) => {
      for (let index = 0; index < 3; index++)
        keys += writeValues(
          doc,
          { target_id: target.id, path: poseBonePath(bone, prop), index },
          o.frame,
          v.map((x) => x[index]),
          tol,
        );
    };
    for (const [bone, v] of shown.rot)
      put(
        bone,
        'rotation_euler',
        evenly(v, before[bone]?.rotation_euler as Vec3 | undefined),
        LEGS.test(slotOf.get(bone)!) ? LEG_TOLERANCE : ANGLE_TOLERANCE,
      );
    if (!upper) put(bones.hips, 'location', shown.location, 0.0006 * rig.height);
  }

  const last = way.at.length - 1;
  const yaw = now.rotation_euler[2];
  const size = now.scale[0];
  const [c, s] = [Math.cos(yaw) * size, Math.sin(yaw) * size];
  const places = way.at.map((p): Vec3 => [p[0] * c - p[1] * s, p[0] * s + p[1] * c, 0]);
  const goes = Math.max(...way.at.map((p) => Math.hypot(p[0], p[1]))) * size;
  const turns = Math.max(...way.turn.map((x) => Math.abs(x)));
  const later = (path: string) =>
    doc.listFCurves(target.id).some((f) => f.path === path && f.keyframes.some((k) => k.frame > end + 1e-3));
  if (goes > 0.01 * rig.height * size) {
    const more = later('location');
    for (let i = 0; i < 2; i++)
      keys += writeValues(
        doc,
        { target_id: target.id, path: 'location', index: i },
        o.frame,
        places.map((p) => now.location[i] + p[i]),
        0.0006 * rig.height,
      );
    if (more)
      warnings.push(
        `the take carries ${target.name} ${goes.toFixed(2)} m; its location has keys after frame ${end}, to which it glides from there`,
      );
  }
  if (turns > 0.02)
    keys += writeValues(
      doc,
      { target_id: target.id, path: 'rotation_euler', index: 2 },
      o.frame,
      Array.from(way.turn, (t) => yaw + t),
      0.002,
    );
  if (meta) refreshAttached(doc, target.id);
  const moved = [...rig.slots].filter(([, b]) => shown.rot.has(b)).map(([x]) => x);
  return {
    frames: [o.frame, end],
    moved,
    still: [...rig.slots.keys()].filter((x) => !moved.includes(x) && (!upper || UPPER.test(x))),
    keys,
    ...(placed ? { strip: placed } : {}),
    ...(loop ? { loop } : {}),
    feet: feet && { ...feet, slid: feet.slid * size, sunk: feet.sunk * size },
    at: add3(now.location as Vec3, places[last]),
    turned: way.turn[last],
    travelled: goes,
    warnings,
  };
}

/** Angles that go on without a jump from one frame to the next. */
function evenly(v: readonly Vec3[], near: Readonly<Vec3> = [0, 0, 0]): Vec3[] {
  let last: readonly number[] = near;
  return v.map((e) => (last = nearestEuler(e, last)) as Vec3);
}
