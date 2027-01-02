import { idleOf } from '../../desk/characters/gait-styles';
import { stancesOf } from './posture';
import type { Mat4, Vec3 } from '../../math/types';
import { length3, normalize3, transformDirection3 } from '../../math/vec3';
import type { ActionChannel, ActionData, FCurve, Keyframe, ObjectData } from '../../doc/types';
import { fcurveKey, type SceneDoc } from '../../doc/scene-doc';
import { newId } from '../../util/id';
import { evaluateFCurve, keyframeHandle } from '../../anim/fcurve';
import { fitKeys, keyIndexAt, withKeysAt } from '../../anim/keys';
import { encodeSamples, nearestEuler } from '../../anim/nla';
import { FrameState, withoutFixes } from '../../eval/frame-state';
import { OperatorError } from '../../operators/context';
import { poseBonePath } from '../../armature/edit';
import { refreshAttached } from '../../desk/characters';
import { freeHeldArm, steadyHead, type HeadSpans } from '../../desk/characters/attach';
import { legFrame, solveLeg } from '../../desk/characters/gait';
import { SIDES, requireActor, vadd, vscale, vsub, type ActorMeta } from '../../desk/characters/rig';
import { addFaceEvents } from '../../character/face-actions';
import { blinkAt, type FaceEvent } from '../../character/face-track';
import { rigKind, rigSize, emptyCurve, mixEuler, tracksOf } from '../action';
import { placeStrip } from '../place';
import { actBody, headOf, placeBone, type ActBody } from './body';
import { easeSnaps } from './ease';
import { Performance, type BodyPose, type TableBefore } from './perform';
import type { ArmKey, FaceAct, HumanClip } from './types';

/*
 * Putting a clip of the library on a figure: it is acted out by the body the figure has, from the pose
 * it is in and, for a gesture, back to it, and becomes keys (or a strip that plays a clip made for it).
 * Where the clip carries the body away from where it stood, the figure's own location goes along.
 */

export interface ApplyClipOptions {
  /** Scene frame at which it begins. */
  frame: number;
  speed?: number;
  /** For clips that loop: how many times, or up to which frame. */
  repeat?: number;
  until?: number;
  /**
   * 'full': all the clip moves; 'upper': back, head and arms over what hips and legs do; 'lower': hips and legs
   * under what the rest does; 'auto' chooses between the first two.
   */
  layer?: 'auto' | 'full' | 'upper' | 'lower';
  mirror?: boolean;
  /** Frames in which it comes in from the pose before, and goes back at the end. */
  blend_in?: number;
  blend_out?: number;
  as?: 'keys' | 'strip';
  /** Size of what back, head and hips do: 1 as written. */
  strength?: number;
  /** Act with the face too, where there is one. */
  face?: boolean;
  /** Height of the seat (metres) for clips that sit. */
  seat?: number;
  /** Frames it is held longer at its height, for clips that can be (HumanClip.holdAt). */
  hold?: number;
  /** Metres the clip carries the figure, for clips that travel. */
  travel?: number;
  /** What is before the figure that hands lie on and do not go through. */
  table?: TableBefore;
  /** Seconds into a clip that goes round at which it begins (standing about: by the name, no two are in step). */
  start?: number;
}

export interface AppliedClip {
  clip: string;
  actor: string;
  /** First and last frame. */
  frames: [number, number];
  layer: 'full' | 'upper' | 'lower';
  as: 'keys' | 'strip';
  /** Bones it moves. */
  bones: string[];
  keys: number;
  strip?: { track: string; strip: string; action: string };
  /** Where the figure's location ends when the clip carries it, scene units. */
  carried?: Vec3;
  hits: { frame: number; what: string }[];
  /** When its hands have hold of what the clip is about. */
  contacts: ClipTouch[];
  face: boolean;
  warnings: string[];
}

/** A contact of a clip (ClipContact) at the frames of the scene. */
export interface ClipTouch {
  hand: 'L' | 'R';
  from: number;
  to: number;
  touch?: number;
  how?: 'grip' | 'palm' | 'tip';
}

/** A clip seen in the mirror. */
export function mirrorClip(c: HumanClip): HumanClip {
  const flip = <T extends object>(keys: T[] | undefined, names: string[]): T[] | undefined =>
    keys?.map((k) => {
      const out = { ...k } as Record<string, unknown>;
      for (const n of names) if (typeof out[n] === 'number') out[n] = -(out[n] as number);
      return out as T;
    });
  const swapped = <T extends { L?: number; R?: number; on?: string }>(keys: T[] | undefined) =>
    keys?.map((k) => {
      const { L, R, ...rest } = k;
      return { ...rest, ...(R === undefined ? {} : { L: R }), ...(L === undefined ? {} : { R: L }) } as T;
    });
  const other = (n: string) =>
    n.endsWith('.L') ? `${n.slice(0, -2)}.R` : n.endsWith('.R') ? `${n.slice(0, -2)}.L` : n;
  const signed = new Set(['eyesX', 'mouthSide', 'jawSide']);
  const face = c.face?.map((f) =>
    f.controls
      ? {
          ...f,
          controls: Object.fromEntries(
            Object.entries(f.controls).map(([n, v]) => [other(n), signed.has(n) ? -v : v]),
          ),
        }
      : f,
  );
  return {
    ...c,
    hips: flip(c.hips, ['x', 'turn', 'roll'])?.map((k) =>
      k.on === 'kneeL' ? { ...k, on: 'kneeR' } : k.on === 'kneeR' ? { ...k, on: 'kneeL' } : k,
    ),
    chest: flip(c.chest, ['side', 'turn']),
    head: flip(c.head, ['turn', 'tilt']),
    shoulders: swapped(c.shoulders),
    armL: c.armR,
    armR: c.armL,
    footL: c.footR,
    footR: c.footL,
    contacts: c.contacts?.map((k) => ({ ...k, hand: k.hand === 'L' ? 'R' : 'L' })),
    handL: c.handR,
    handR: c.handL,
    face,
  };
}

/** The clip with its way ahead or back made longer or shorter. */
function stretchTravel(c: HumanClip, k: number): HumanClip {
  if (k === 1) return c;
  const y = <T extends { y?: number }>(keys?: T[]) =>
    keys?.map((o) => (o.y === undefined ? o : { ...o, y: o.y * k }));
  return { ...c, hips: y(c.hips), footL: y(c.footL), footR: y(c.footR) };
}

/** A clip whose every place on the ground is moved by [x, y] leg lengths. */
function shiftClip(c: HumanClip, x: number, y: number): HumanClip {
  const both = <T extends { t: number; x?: number; y?: number }>(keys: T[] | undefined, s: number): T[] => {
    const out = (keys ?? []).map((k) => ({
      ...k,
      ...(k.x === undefined ? {} : { x: k.x + s * x }),
      ...(k.y === undefined ? {} : { y: k.y + y }),
    }));
    const first = { t: 0 } as T;
    if (!out.some((k) => k.x !== undefined)) first.x = s * x;
    if (!out.some((k) => k.y !== undefined)) first.y = y;
    return first.x === undefined && first.y === undefined ? out : [first, ...out];
  };
  return {
    ...c,
    hips: both(c.hips, 1),
    footL: both(c.footL, 1),
    footR: both(c.footR, -1),
    armL: c.armL?.map((k): ArmKey =>
      k.ground ? { ...k, ground: [k.ground[0] + x, k.ground[1] + y, k.ground[2]] } : k,
    ),
    armR: c.armR?.map((k): ArmKey =>
      k.ground ? { ...k, ground: [k.ground[0] - x, k.ground[1] + y, k.ground[2]] } : k,
    ),
  };
}

// ------------------------------------------------------------------ the pose under the clip

/** What an actor's pose is at a frame, without the noise that lies on top of its curves. */
export class PoseUnder {
  private readonly still: BodyPose;
  private readonly curves = new Map<string, FCurve[]>();
  readonly strips: boolean;
  private readonly cache = new Map<number, BodyPose>();
  private readonly seen = new Map<number, BodyPose>();
  private readonly hipsRest: Mat4;

  constructor(
    private readonly doc: SceneDoc,
    private readonly body: ActBody,
    private readonly o: ObjectData,
  ) {
    this.hipsRest = body.rest.get('hips')!;
    this.strips = tracksOf(o).some((t) => !t.mute && t.strips.length > 0);
    this.still = this.fromBones(o.pose.bones);
    if (this.strips) return;
    for (const fc of doc.listFCurves(o.id)) {
      const m = /^pose\.bones\["(.+)"\]\.(rotation_euler|location)$/.exec(fc.path);
      if (!m || fc.mute || !fc.keyframes.length) continue;
      const plain = { ...fc, modifiers: fc.modifiers?.filter((x) => x.type !== 'NOISE') };
      const key = `${m[1]}|${m[2]}`;
      this.curves.set(key, [...(this.curves.get(key) ?? []), plain]);
    }
  }

  private fromBones(bones: ObjectData['pose']['bones']): BodyPose {
    const rot: Record<string, Vec3> = {};
    for (const b of this.body.arm.bones) {
      const p = bones[b.name];
      if (p) rot[b.name] = [...p.rotation_euler] as Vec3;
    }
    const loc = (bones.hips?.location ?? [0, 0, 0]) as Vec3;
    return { rot, hips: transformDirection3(this.hipsRest, loc) };
  }

  get moves(): boolean {
    return this.strips || this.curves.size > 0;
  }

  at(frame: number): BodyPose {
    if (!this.moves) return this.still;
    let p = this.cache.get(frame);
    if (p) return p;
    if (this.strips) {
      const o = new FrameState(this.doc, frame).get<ObjectData>('object', this.o.id);
      p = this.fromBones(o?.pose.bones ?? this.o.pose.bones);
    } else {
      const rot = { ...this.still.rot };
      let hips = this.still.hips;
      for (const [key, curves] of this.curves) {
        const [bone, what] = key.split('|');
        const v = (
          what === 'location'
            ? [...(this.o.pose.bones[bone]?.location ?? [0, 0, 0])]
            : [...(rot[bone] ?? [0, 0, 0])]
        ) as Vec3;
        for (const c of curves) v[c.index] = evaluateFCurve(c, frame) ?? v[c.index];
        if (what === 'rotation_euler') rot[bone] = v;
        else if (bone === 'hips') hips = transformDirection3(this.hipsRest, v);
      }
      p = { rot, hips };
    }
    this.cache.set(frame, p);
    return p;
  }

  /** As the body is seen, with its hands, feet and hips where pins hold them; but for corrections, which lie on all keys. */
  shown(frame: number): BodyPose {
    const pins = this.o.pose.pins;
    if (!pins?.some((p) => frame > p.from - p.ease_in && frame < p.until + p.ease_out)) return this.at(frame);
    let p = this.seen.get(frame);
    if (!p) {
      const state = new FrameState(this.doc, frame, null, { preview: withoutFixes(this.o.id) });
      this.seen.set(frame, (p = this.fromBones(state.posedBones(this.o.id))));
    }
    return p;
  }
}

const smooth = (u: number) => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

/** Between two poses: joints by their angles, feet by where they stand; a foot that has to move is lifted. */
export function mixPoses(
  perf: Pick<Performance, 'body' | 'posedOf'>,
  a: BodyPose,
  b: BodyPose,
  w: number,
  legs: boolean,
): BodyPose {
  if (w <= 0) return a;
  if (w >= 1) return b;
  const rot: Record<string, Vec3> = { ...a.rot };
  // a limb whose curve has gone round once in a clip before does not turn back: it goes the short way
  for (const [bone, r] of Object.entries(b.rot)) {
    const was = a.rot[bone] ?? [0, 0, 0];
    rot[bone] = mixEuler(was, nearestEuler(r, was), w);
  }
  const hips = vadd(vscale(a.hips, 1 - w), vscale(b.hips, w));
  if (!legs) return { rot, hips: a.hips };
  const body = perf.body;
  const [pa, pb] = [perf.posedOf(a), perf.posedOf(b)];
  const posed = new Map<string, Mat4>();
  for (const [bone, p] of body.parent) if (!p) posed.set(bone, body.rest.get(bone)!);
  placeBone(body, posed, 'hips', rot.hips, transformDirection3(body.inv.get('hips')!, hips));
  const long = 0.09 * body.height;
  const gaps = SIDES.map((S) => {
    const [x, y] = [pa.get(`foot.${S}`)!, pb.get(`foot.${S}`)!];
    const ankle = Math.hypot(x[12] - y[12], x[13] - y[13]);
    // (the ball goes round the ankle of a foot that turns)
    const ball = Math.hypot(
      x[12] + x[4] * long - y[12] - y[4] * long,
      x[13] + x[5] * long - y[13] - y[5] * long,
    );
    return Math.max(ankle, ball);
  });
  const both = gaps.every((g) => g > 0.012 * body.height);
  SIDES.forEach((S, i) => {
    const leg = body.legs[S];
    // one foot after the other when both have to step
    const u = both ? smooth(i === 0 ? w / 0.56 : (w - 0.44) / 0.56) : w;
    const up =
      gaps[i] > 0.012 * body.height
        ? Math.min(0.055 * body.height, Math.max(0.016 * body.height, 0.4 * gaps[i]))
        : 0;
    const mix = (x: Vec3, y: Vec3) => vadd(vscale(x, 1 - u), vscale(y, u));
    const end = mix(headOf(pa.get(leg.foot)!), headOf(pb.get(leg.foot)!));
    end[2] += up * Math.sin(Math.PI * u);
    const along = (m: ReadonlyMap<string, Mat4>, bone: string): Vec3 => {
      const x = m.get(bone)!;
      return [x[4], x[5], x[6]];
    };
    // where the knee points on the ground: square to its axis, also with the thigh level
    const knee = (m: ReadonlyMap<string, Mat4>): Vec3 => {
      const x = m.get(leg.upper)!;
      return [x[1], -x[0], 0];
    };
    const s = solveLeg(
      leg,
      legFrame(leg, posed.get('hips')!),
      end,
      normalize3(mix(along(pa, leg.foot), along(pb, leg.foot))),
      normalize3(mix(knee(pa), knee(pb))),
      leg.toe ? normalize3(mix(along(pa, leg.toe), along(pb, leg.toe))) : null,
    );
    rot[leg.upper] = s.upper;
    rot[leg.lower] = s.lower;
    rot[leg.foot] = s.foot;
    if (leg.toe) rot[leg.toe] = s.toe;
  });
  return { rot, hips };
}

// ------------------------------------------------------------------ writing

const TURN = 2 * Math.PI;

/** Puts values, one a frame from `from` on, on a channel of an object in place of its keys there. */
export function writeValues(
  doc: SceneDoc,
  target: Pick<FCurve, 'target_id' | 'path' | 'index'>,
  from: number,
  values: ArrayLike<number>,
  tolerance: number,
): number {
  const ref = { target_type: 'object' as const, ...target };
  const old = doc.getFCurve(fcurveKey(ref));
  const to = from + values.length - 1;
  const fresh = fitKeys(values, from, tolerance);
  let keys: Keyframe[] = fresh;
  if (old?.keyframes.length) {
    const sorted = [...old.keyframes].sort((a, b) => a.frame - b.frame);
    const cut = withKeysAt(sorted, [from, to]);
    const [a, b] = [keyIndexAt(cut, from), keyIndexAt(cut, to)];
    const last = fresh.length - 1;
    // what leads into the range and out of it stays as it was
    if (a > 0 && last > 0) {
      fresh[0] = {
        ...fresh[0],
        handle_left: keyframeHandle(cut, a, 'left'),
        handle_left_type: 'FREE',
        handle_right: keyframeHandle(fresh, 0, 'right'),
        handle_right_type: 'FREE',
      };
    }
    if (b >= 0 && b < cut.length - 1 && last > 0) {
      fresh[last] = {
        ...cut[b],
        value: fresh[last].value,
        handle_left: keyframeHandle(fresh, last, 'left'),
        handle_left_type: 'FREE',
        handle_right: keyframeHandle(cut, b, 'right'),
        handle_right_type: 'FREE',
      };
    }
    const later = cut.filter((k) => k.frame > to + 1e-3);
    // the angles of a limb may end a whole turn from where they were: what follows goes on from there
    const turn =
      later.length && /^pose\.bones\[.*rotation_euler$/.test(target.path)
        ? TURN * Math.round((values[values.length - 1] - later[0].value) / TURN)
        : 0;
    keys = [
      ...cut.filter((k) => k.frame < from - 1e-3),
      ...fresh,
      ...(turn ? later.map((k) => ({ ...k, value: k.value + turn })) : later),
    ];
  }
  doc.setFCurve({
    ...(old ?? emptyCurve(ref)),
    keyframes: keys,
    extrapolation: old?.extrapolation ?? 'CONSTANT',
  });
  return fresh.length;
}

export const ANGLE_TOLERANCE = 0.0022;
export const LEG_TOLERANCE = 0.0014;

/** Angles that go on without a jump from one frame to the next. */
export function continuous(poses: readonly BodyPose[], bone: string, near: Readonly<Vec3>): Vec3[] {
  let last: readonly number[] = near;
  return poses.map((p) => {
    const e = nearestEuler(p.rot[bone] ?? ([...near] as Vec3), last);
    last = e;
    return e;
  });
}

// ------------------------------------------------------------------ face

function faceEventsOf(
  clip: HumanClip,
  at: (t: number) => number,
  last: number,
  fps: number,
  k: number,
): FaceEvent[] {
  const list = [...(clip.face ?? [])].sort((a, b) => a.t - b.t);
  const frames = (s: number) => Math.max(1, Math.round((s * fps) / k));
  const out: FaceEvent[] = [];
  const end = at(clip.seconds);
  list.forEach((f: FaceAct, i) => {
    const frame = Math.round(at(f.t));
    if (f.blink !== undefined) out.push({ ...blinkAt(frame, fps), shut: f.blink > 0 ? frames(f.blink) : 0 });
    if (f.controls) out.push({ type: 'key', frame, values: f.controls, blend: frames(f.in ?? 0.2) });
    if (!f.expression) return;
    const inn = frames(f.in ?? 0.25);
    const next = list.slice(i + 1).find((x) => x.expression);
    const stop = next ? at(next.t) : end;
    const outs = frames(f.out ?? 0.45);
    const hold =
      f.hold === null
        ? null
        : f.hold !== undefined
          ? frames(f.hold)
          : next
            ? null
            : Math.max(1, Math.round(Math.min(stop, last) - frame - inn - outs));
    out.push({
      type: 'expression',
      frame,
      name: f.expression,
      amount: f.amount ?? 1,
      in: inn,
      hold,
      out: outs,
    });
  });
  return out;
}

// ------------------------------------------------------------------ the clip on the figure

/** Whether a body stands: its hips near where legs that stand carry them, its pelvis upright, a thigh under it. */
export function stands(body: ActBody, p: BodyPose): boolean {
  const tip = p.rot.hips ?? [0, 0, 0];
  if (p.hips[2] <= -0.1 * body.legLen || Math.abs(tip[0]) >= 0.6 || Math.abs(tip[2]) >= 0.6) return false;
  // a child on a chair has the hips as high as on its feet
  const posed = new Map<string, Mat4>();
  for (const [bone, parent] of body.parent) if (!parent) posed.set(bone, body.rest.get(bone)!);
  placeBone(body, posed, 'hips', tip, transformDirection3(body.inv.get('hips')!, p.hips));
  return SIDES.some((S) => {
    const thigh = placeBone(body, posed, body.legs[S].upper, p.rot[body.legs[S].upper] ?? [0, 0, 0]);
    return thigh[6] < -0.5;
  });
}

export function legsMove(under: PoseUnder, from: number, to: number): boolean {
  if (!under.moves) return false;
  const a = under.at(from);
  const n = 6;
  for (let i = 1; i <= n; i++) {
    const b = under.at(from + ((to - from) * i) / n);
    for (const S of SIDES)
      for (const bone of [`thigh.${S}`, `shin.${S}`])
        if ((a.rot[bone] ?? []).some((v, j) => Math.abs(v - (b.rot[bone]?.[j] ?? v)) > 0.12)) return true;
  }
  return false;
}

const seedOf = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h / 4294967296;
};

/** Most frames one call fills. */
export const MAX_CLIP_FRAMES = 14_400;

/** The gestures: clips that leave the figure as it was. */
export const returns = (c: HumanClip): boolean =>
  !c.loop && !c.keeps && (c.from ?? 'stand') === 'stand' && (c.to ?? 'stand') === 'stand';

/** What the lower body alone leaves out. */
const NO_UPPER: Partial<HumanClip> = {
  chest: undefined,
  head: undefined,
  shoulders: undefined,
  armL: undefined,
  armR: undefined,
  handL: undefined,
  handR: undefined,
};

/** Has an actor act a clip out. */
export function applyClip(
  doc: SceneDoc,
  actor: string,
  clip: HumanClip,
  opts: ApplyClipOptions,
): AppliedClip {
  const meta: ActorMeta = requireActor(doc, actor);
  const arm = doc.getArmature(meta.armature);
  if (!arm) throw new OperatorError(`Actor '${meta.name}' has no armature data`, 'FAILED');
  const body = actBody(meta, arm);
  const o = doc.getObject(meta.id)!;
  const fps = doc.getScene().fps;
  const stances = stancesOf(doc, meta);
  const about = clip.group === 'idle' && stances ? idleOf(stances(opts.frame)) : null;
  const speed = (opts.speed ?? 1) * (about?.pace ?? 1);
  const warnings: string[] = [];
  const from = opts.frame;
  const one = Math.max(2, Math.round((clip.seconds * fps) / speed));
  const k = (clip.seconds * fps) / one;
  let total = one;
  if (clip.loop) {
    if (opts.until !== undefined) total = Math.round(opts.until - from);
    else total = Math.round(one * (opts.repeat ?? 1));
    if (total < 2)
      throw new OperatorError(`'until' (${opts.until}) must lie after 'frame' (${from})`, 'INVALID_PARAMS');
  } else if ((opts.repeat ?? 1) !== 1 || opts.until !== undefined)
    warnings.push(
      `'${clip.id}' has a beginning and an end: it is played once ('repeat' and 'until' are for loops)`,
    );
  if (total > MAX_CLIP_FRAMES)
    throw new OperatorError(
      `${total} frames are more than one call fills (${MAX_CLIP_FRAMES})`,
      'INVALID_PARAMS',
    );
  const held = Math.max(0, Math.round(opts.hold ?? 0));
  if (held && clip.holdAt === undefined)
    throw new OperatorError(
      `'${clip.id}' cannot be held: ${clip.loop ? "it is a loop ('until' or 'repeat' make it longer)" : 'play it slower, or let another clip follow'}`,
      'INVALID_PARAMS',
    );
  const holdFrame = held ? Math.round((clip.holdAt! * fps) / k) : Infinity;
  total += held;
  const end = from + total;
  /** Frame from the start at which a second of the clip is shown. */
  const frameOf = (t: number): number => {
    const f = (t * fps) / k;
    return f > holdFrame ? f + held : f;
  };

  const under = new PoseUnder(doc, body, o);
  const before = under.at(from);
  const upright = stands(body, before);
  const stance = clip.from ?? 'stand';
  if (opts.layer === 'lower' && !(clip.hips || clip.footL || clip.footR))
    throw new OperatorError(
      `'${clip.id}' moves only the upper body: it has nothing for the legs`,
      'INVALID_PARAMS',
    );
  const partial = !!(clip.chest || clip.head || clip.armL || clip.armR || clip.shoulders);
  const legs = !!(clip.hips || clip.footL || clip.footR);
  const own = !legs || (stance === 'stand' && (clip.to ?? 'stand') === 'stand');
  let layer = opts.layer ?? 'auto';
  if (layer === 'auto')
    layer =
      legs && own && partial && clip.group !== 'move' && (!upright || legsMove(under, from, end))
        ? 'upper'
        : 'full';
  if (layer === 'upper' && !partial)
    throw new OperatorError(
      `'${clip.id}' moves hips and legs only: it has no upper body to layer`,
      'INVALID_PARAMS',
    );
  const lower = layer !== 'upper' && legs;
  if (lower && stance !== 'stand' && upright)
    warnings.push(
      `'${clip.id}' begins ${stance === 'lie' ? 'lying' : stance === 'sit' ? 'seated' : stance === 'kneel' ? 'kneeling' : 'crouching'} and ${meta.name} stands at frame ${from}: bring it there first (sit_down, kneel …)`,
    );
  if (lower && stance === 'stand' && !upright && !clip.loop)
    warnings.push(`${meta.name} does not stand at frame ${from}: '${clip.id}' begins standing`);

  let def = opts.mirror ? mirrorClip(clip) : clip;
  if (opts.travel !== undefined) {
    if (!clip.travel)
      throw new OperatorError(
        `'${clip.id}' stays where it is: 'travel' is for clips that go somewhere`,
        'INVALID_PARAMS',
      );
    def = stretchTravel(def, Math.abs(opts.travel) / body.legLen / Math.abs(clip.travel));
  }
  if (opts.layer === 'lower') def = { ...def, ...NO_UPPER };
  const gesture = returns(clip) || (layer === 'upper' && !clip.loop);
  const phase = seedOf(meta.name);
  const waits = clip.group === 'idle' && !!clip.loop && !clip.hits && !clip.contacts && !clip.face;
  const start = clip.loop
    ? (opts.start ?? (waits ? clip.seconds * ((phase * 7.3 + 0.113 * from) % 1) : 0))
    : 0;
  // (what is underneath stays as its last key has it)
  const lastUnder = stances ? lastBodyKey(doc, meta.id) : 0;
  const make = (c: HumanClip, based: boolean) =>
    new Performance(body, c, {
      seat: opts.seat,
      strength: (opts.strength ?? 1) * (about?.size ?? 1),
      ...(stances ? { posture: (t: number) => stances(from + (strip ? 0 : frameOf(t - start))) } : {}),
      upper: layer === 'upper',
      phase,
      ...(opts.table ? { table: opts.table } : {}),
      ...(based ? { base: (t: number) => under.at(from + frameOf(t - start)) } : {}),
      ...(based && stances
        ? { underneath: (t: number) => stances(Math.min(lastUnder, from + frameOf(t - start))) }
        : {}),
    });
  const strip = opts.as === 'strip';
  const based = !strip && (gesture || layer === 'upper' || !legs || clip.group !== 'idle');
  // a clip that begins low begins where the feet are now
  if (lower && stance !== 'stand' && !upright) {
    const p = make(def, false);
    const [now, first] = [p.posedOf(before), p.at(0).posed];
    const mid = (m: ReadonlyMap<string, Mat4>): Vec3 =>
      vscale(vadd(headOf(m.get('foot.L')!), headOf(m.get('foot.R')!)), 0.5);
    const d = vsub(mid(now), mid(first));
    def = shiftClip(def, d[0] / body.legLen, -d[1] / body.legLen);
  }
  const perf = make(def, based);
  // seconds of the clip at each frame
  const times = Array.from({ length: total + 1 }, (_v, i) =>
    Math.min(
      clip.loop ? Infinity : clip.seconds,
      ((i <= holdFrame ? i : Math.max(holdFrame, i - held)) * k) / fps + start,
    ),
  );
  const poses = perf.sample(times, 1 / fps);

  const list = perf.bones();
  const bones = [...list.body, ...list.fingers];
  if (!bones.length) throw new OperatorError(`'${clip.id}' moves nothing of '${meta.name}'`, 'FAILED');

  // where the body ends when the clip carries it
  let carried: Vec3 = [0, 0, 0];
  if (lower && !clip.loop) {
    const last = poses[total];
    const posed = perf.posedOf(last);
    if ((clip.to ?? 'stand') === 'stand') {
      const rest = vscale(vadd(body.joint('foot.L'), body.joint('foot.R')), 0.5);
      const now = vscale(vadd(headOf(posed.get('foot.L')!), headOf(posed.get('foot.R')!)), 0.5);
      carried = [now[0] - rest[0], now[1] - rest[1], 0];
    } else carried = [last.hips[0], last.hips[1], 0];
    if (length3(carried) < 0.02 * body.height) carried = [0, 0, 0];
  }
  const far = length3(carried);
  const along = poses.map((p, i) => {
    if (!far) return 0;
    if (i === total) return 1;
    const share = (p.hips[0] * carried[0] + p.hips[1] * carried[1]) / (far * far);
    return Math.max(0, Math.min(1, share));
  });
  if (far) for (let i = 1; i <= total; i++) along[i] = Math.max(along[i], along[i - 1]);
  const local = (p: BodyPose, i: number): BodyPose =>
    far ? { rot: p.rot, hips: vsub(p.hips, vscale(carried, along[i])) } : p;

  const quarter = Math.round(fps / 4);
  const blendIn = Math.min(total, Math.max(0, Math.round(opts.blend_in ?? Math.min(quarter, total / 3))));
  const goesBack = !lower ? true : gesture || (!!clip.loop && clip.group !== 'idle');
  const blendOut = goesBack
    ? Math.min(total - blendIn, Math.max(0, Math.round(opts.blend_out ?? Math.min(quarter, total / 3))))
    : 0;

  let keys = 0;
  let placed: AppliedClip['strip'];
  let name = clip.id;
  if (opts.mirror) name += ' mirrored';
  if (strip) {
    const cycle = clip.loop ? one : total;
    const poses1 =
      poses.length > cycle
        ? poses.slice(0, cycle + 1)
        : perf.sample(
            Array.from({ length: cycle + 1 }, (_v, i) => (i * k) / fps + start),
            1 / fps,
          );
    const channels: ActionChannel[] = [];
    const channel = (bone: string, prop: string, index: number, v: number[]): ActionChannel => ({
      target: 'OBJECT',
      path: poseBonePath(bone, prop as 'location'),
      index,
      keyframes: [],
      extrapolation: 'CONSTANT',
      samples: encodeSamples(v),
    });
    const shown = poses1.map(local);
    easeSnaps(shown, 1 / fps);
    for (const bone of bones) {
      const v = continuous(shown, bone, before.rot[bone] ?? [0, 0, 0]);
      for (let i = 0; i < 3; i++)
        channels.push(
          channel(
            bone,
            'rotation_euler',
            i,
            v.map((x) => x[i]),
          ),
        );
    }
    if (bones.includes('hips')) {
      const v = shown.map((p) => transformDirection3(body.inv.get('hips')!, p.hips));
      for (let i = 0; i < 3; i++)
        channels.push(
          channel(
            'hips',
            'location',
            i,
            v.map((x) => x[i]),
          ),
        );
    }
    const made: ActionData = {
      id: newId(),
      name: `${name} (${meta.name})`,
      channels,
      frame_start: 1,
      frame_end: cycle + 1,
      use_cyclic: !!clip.loop,
      rig: rigKind(arm),
      rig_size: rigSize(arm),
      tags: ['library', clip.id, ...clip.tags],
      description: clip.about,
    };
    // the same clip made for the same figure is one action, however often it is played
    const same = doc
      .listActions()
      .find((a) => a.name === made.name && JSON.stringify(a.channels) === JSON.stringify(channels));
    const action = same ?? doc.getAction(doc.addAction(made, made.id))!;
    const p = placeStrip(doc, doc.getObject(meta.id)!, action, {
      frame: from,
      repeat: clip.loop ? total / one : 1,
      blend_in: opts.blend_in ?? 0,
      blend_out: opts.blend_out ?? 0,
      own_keys: 'PUSH_DOWN',
    });
    warnings.push(...p.warnings);
    placed = { track: p.track.name, strip: p.strip.name, action: action.name };
  } else {
    const shown = poses.map((p, i) => {
      const w = Math.min(blendIn ? smooth(i / blendIn) : 1, blendOut ? smooth((total - i) / blendOut) : 1);
      const q = local(p, i);
      // (a copy: poses are kept for the frames they are at)
      return w >= 1 ? { ...q, rot: { ...q.rot } } : mixPoses(perf, under.at(from + i), q, w, lower);
    });
    easeSnaps(shown, 1 / fps);
    const legBone = /^(?:hips|thigh|shin|foot|toe)/;
    for (const bone of bones) {
      const v = continuous(shown, bone, before.rot[bone] ?? [0, 0, 0]);
      const tol = legBone.test(bone) ? LEG_TOLERANCE : ANGLE_TOLERANCE;
      for (let i = 0; i < 3; i++)
        keys += writeValues(
          doc,
          { target_id: meta.id, path: poseBonePath(bone, 'rotation_euler'), index: i },
          from,
          v.map((x) => x[i]),
          tol,
        );
    }
    if (bones.includes('hips')) {
      const v = shown.map((p) => transformDirection3(body.inv.get('hips')!, p.hips));
      for (let i = 0; i < 3; i++)
        keys += writeValues(
          doc,
          { target_id: meta.id, path: poseBonePath('hips', 'location'), index: i },
          from,
          v.map((x) => x[i]),
          0.0006 * body.height,
        );
    }
  }

  const out: AppliedClip = {
    clip: clip.id,
    actor: meta.name,
    frames: [from, end],
    layer,
    as: strip ? 'strip' : 'keys',
    bones,
    keys,
    ...(placed ? { strip: placed } : {}),
    hits: [],
    contacts: [],
    face: false,
    warnings,
  };
  if (far) {
    const now = new FrameState(doc, from).get<ObjectData>('object', meta.id) ?? o;
    const yaw = now.rotation_euler[2];
    const scale = now.scale[0];
    const [c, s] = [Math.cos(yaw) * scale, Math.sin(yaw) * scale];
    const way: Vec3 = [carried[0] * c - carried[1] * s, carried[0] * s + carried[1] * c, 0];
    for (let i = 0; i < 2; i++)
      keys += writeValues(
        doc,
        { target_id: meta.id, path: 'location', index: i },
        from,
        along.map((u) => now.location[i] + way[i] * u),
        0.0006 * body.height,
      );
    out.keys = keys;
    out.carried = vadd(now.location as Vec3, way);
    const later = doc
      .listFCurves(meta.id)
      .some((f) => f.path === 'location' && f.keyframes.some((x) => x.frame > end + 1e-3));
    if (later)
      warnings.push(
        `the clip carries ${meta.name} ${far.toFixed(2)} m; its location has keys after frame ${end}, to which it glides from there`,
      );
  }
  const cycles = Math.ceil(total / one - 1e-6);
  for (let c = 0; c < cycles; c++)
    for (const h of clip.hits ?? []) {
      const frame = Math.round(from + c * one + frameOf(h.t));
      if (frame <= end) out.hits.push({ frame, what: h.what });
    }
  if (layer !== 'lower')
    for (let c = 0; c < cycles; c++)
      for (const k of def.contacts ?? []) {
        const at = (t: number) => Math.round(from + c * one + frameOf(t));
        const [a, z] = [at(k.t), at(k.to ?? k.t)];
        if (a > end) continue;
        const { hand, touch, how } = k;
        const same = out.contacts.findLast((x) => x.hand === hand);
        // a hold that goes on over the seam of a loop is one
        if (same && k.to !== undefined && same.to >= a - 1) same.to = Math.min(end, z);
        else out.contacts.push({ hand, from: a, to: Math.min(end, z), touch, how });
      }
  if (meta.film && clip.face?.length && (opts.face ?? true)) {
    const events: FaceEvent[] = [];
    for (let c = 0; c < cycles; c++)
      events.push(
        ...faceEventsOf(def, (t) => from + c * one + frameOf(t), end, fps, k).filter((e) => e.frame < end),
      );
    // what goes round ends with the last round, and so does its face; who sleeps goes on
    const rest = events.findLast((e) => e.type === 'expression');
    if (clip.loop && (clip.to ?? 'stand') === 'stand' && rest?.type === 'expression' && rest.hold === null)
      rest.hold = Math.max(1, end - rest.frame - rest.in);
    const w = addFaceEvents(doc, meta.id, events);
    if (w) out.face = true;
  }
  // a cup that is drunk from, a telephone: the arm that has it leaves its carrying posture for the clip
  if (layer !== 'lower' && clip.tags.includes('prop'))
    for (const S of SIDES) if (clip[`arm${S}`]) freeHeldArm(doc, meta.id, S, from, end);
  if (layer !== 'lower')
    steadyHead(
      doc,
      meta.id,
      onTheHead(body, def, cycles, (c, t) => Math.min(end, from + c * one + frameOf(t))),
    );
  refreshAttached(doc, meta.id);
  return out;
}

/** When a clip has hands on the head, in frames. */
function onTheHead(
  body: ActBody,
  clip: HumanClip,
  cycles: number,
  frame: (cycle: number, t: number) => number,
): HeadSpans {
  const spans: [number, number][] = [];
  for (const S of SIDES) {
    const keys = clip[`arm${S}`] ?? [];
    const on = keys.map((k) => body.places.get(`${k.to}.${S}`)?.bone === 'head');
    for (let i = 0; i < keys.length; i++) {
      if (!on[i]) continue;
      const a = i;
      while (on[i + 1]) i++;
      const ends = i + 1 < keys.length ? keys[i].t : clip.seconds;
      for (let c = 0; c < cycles; c++) spans.push([frame(c, keys[a].t), frame(c, ends)]);
    }
  }
  return spans;
}

/** The last frame at which a key or a strip moves the body of a figure. */
export function lastBodyKey(doc: SceneDoc, id: string): number {
  let last = -Infinity;
  for (const c of doc.listFCurves(id))
    if (c.target_type === 'object' && /^pose\.bones\["(?:hips|spine|chest|thigh|upper_arm)/.test(c.path))
      last = Math.max(last, c.keyframes.at(-1)?.frame ?? -Infinity);
  for (const t of doc.getObject(id)?.nla_tracks ?? [])
    for (const s of t.strips) last = Math.max(last, s.frame_end);
  return last;
}

/** Frames of a clip at a frame rate. */
export const clipFrames = (c: Pick<HumanClip, 'seconds'>, fps: number, speed = 1): number =>
  Math.max(2, Math.round((c.seconds * fps) / speed));
