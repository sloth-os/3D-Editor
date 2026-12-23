import { applyPose, cutActor, faceTo, lookAt, refreshAttached } from '../desk/characters';
import { holdObject } from '../desk/characters/attach';
import { isHumanoidKind } from '../desk/characters/kinds';
import { moveActor } from '../desk/characters/locomotion';
import type { ActorMeta } from '../desk/characters/rig';
import { DeskScene } from '../desk/layout';
import type { SceneDoc } from '../doc/scene-doc';
import { FrameState } from '../eval/frame-state';
import { cutCurve, withKeysAt } from '../anim/keys';
import { createFCurve } from '../anim/fcurve';
import { matrixToCompatibleEuler } from '../constraints/math';
import { fcurveKey } from '../doc/scene-doc';
import type { Keyframe } from '../doc/types';
import { invert4, multiply4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { expressFace, idleFace, lipsyncStrip, lipsyncText, lookFace } from '../character/face-actions';
import { applyAnimalClip } from '../clips/act/animals';
import { applyClip } from '../clips/act/apply';
import { animalClip, libraryClip } from '../clips/library';
import { idleClip, INTO, OUT_OF, poseOf } from './perform-clips';
import type { Act, ActType, BodyStance, Performer } from './perform-stage';
import type { SceneSpan } from './scene-keys';
import type { SceneTimes } from './scene-times';
import { roleActor } from './stage-shots';

/*
 * Writes what the people of a scene do as keys on their characters, with the tools anybody uses by hand: walks,
 * cuts and holds of the desk, clips of the library, looks, expressions and lip-sync of film characters.
 */

/** Gaps shorter than this between two things somebody does are left as they are (s). */
const IDLE_S = 0.8;
/** How much heads and backs sway by themselves, while the clip of doing nothing moves the body (1 = alone). */
const SWAY = 0.3;
/** Frames at 24 fps in which a look has come: one that begins with the picture is there already. */
const LOOKED = 16;
/** What a cut ends: the way somebody goes and how their bones move, not whom they look at or what they hold. */
const MOVES = /^(?:location|rotation_euler|pose\.bones\[.+\]\.(?:location|rotation_euler))$/;
const G = 9.81;
/** Turns a second of what is thrown. */
const SPINS = 0.9;

type ActOfType<T extends ActType> = Extract<Act, { type: T }>;
/** What takes the whole body, one after the other. */
const WHOLE: ReadonlySet<ActType> = new Set(['WALK', 'CUT', 'TURN', 'STANCE']);

const degrees = (yaw: number): number => (yaw * 180) / Math.PI;

const seedOf = (name: string): number => {
  let h = 7;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h;
};

/** The sound strip that says a line of the scene, null while nobody has spoken it. */
export type SpokenLine = (line: number) => string | null;

export class PerformWriter {
  private readonly k: number;

  constructor(
    private readonly doc: SceneDoc,
    private readonly times: SceneTimes,
    private readonly span: SceneSpan,
    private readonly spoken: SpokenLine,
    private readonly warnings: string[],
  ) {
    this.k = times.fps / 24;
  }

  /** Does a thing that may fail with a reason: the reason is told, the rest goes on. */
  private tried<T>(p: Performer, a: Act, f: () => T): T | null {
    try {
      return f();
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.warnings.push(`${p.who} at frame ${a.from}${a.text ? ` (${a.text})` : ''}: ${why}`);
      return null;
    }
  }

  // ------------------------------------------------------------------------------------- the body

  /** What a body does, in the order of time, with life in between; then what the arms do over it. */
  body(p: Performer, meta: ActorMeta, acts: readonly Act[]): void {
    const { doc, span, times } = this;
    const id = p.actor;
    const person = isHumanoidKind(meta.kind);
    const { stance: begins } = p;
    let stance: BodyStance = begins;
    let seat = p.floor === null || begins === 'lie' ? undefined : p.at[2] - p.floor;
    let free = p.frame ?? span.from;
    let shown = true;
    /** They are here since a cut: what they do then begins with it. */
    let sudden = true;
    let round = seedOf(p.who);

    this.enter(p, person);
    const idle = (to: number): void => {
      const clip = person && shown ? idleClip(stance, round++) : undefined;
      if (!clip || to - free < (sudden ? 2 : IDLE_S * times.fps)) return;
      applyClip(doc, id, clip, {
        frame: free,
        until: to,
        face: false,
        ...(sudden ? { blend_in: 0 } : {}),
        ...(stance === 'sit' && seat ? { seat } : {}),
      });
      if (sudden && p.floor !== null && free === (p.frame ?? span.from)) this.restAt(p, free);
      sudden = false;
    };
    // a pose they were given to begin in lasts until they do something
    let waits = !!p.pose;
    for (const a of acts) {
      if (!WHOLE.has(a.type) && (a.type !== 'CLIP' || a.upper)) continue;
      const from = Math.max(free, a.from);
      this.tried(p, a, () => {
        if (!waits) idle(from);
        waits = false;
        switch (a.type) {
          case 'WALK': {
            const r = moveActor(doc, id, a.points, {
              frame_start: from,
              frame_end: Math.max(from + 4, a.to),
              gait: person && !a.backwards ? a.gait : 'auto',
              end_pose: 'stand',
              ...(a.backwards ? { face_path: false } : {}),
            });
            refreshAttached(doc, id);
            free = Math.ceil(r.frame_settled);
            stance = 'stand';
            break;
          }
          case 'CUT':
            // the picture is cut here: what they were doing goes on up to it
            if (free > a.from) this.endAt(id, a.from);
            cutActor(doc, id, {
              frame: a.from,
              shown: a.shown,
              ...(a.shown ? { at: a.at, yaw: a.yaw, pose: poseOf(person, a.stance) } : {}),
            });
            shown = a.shown;
            stance = a.stance;
            free = a.from;
            sudden = true;
            return;
          case 'TURN':
            faceTo(doc, id, { facing_deg: degrees(a.yaw), frame: a.to, turn_frames: a.to - a.from });
            free = a.to;
            break;
          case 'STANCE':
            free = this.stance(id, a, person, seat);
            stance = a.stance;
            seat = a.stance === 'sit' ? a.at[2] - a.floor : undefined;
            break;
          case 'CLIP':
            free = this.clip(meta, a, person);
            stance = (person && libraryClip(a.clip)?.to) || stance;
            break;
        }
        sudden = false;
      });
    }
    if (!waits) idle(span.to);
    for (const a of acts)
      if (a.type === 'CLIP' && a.upper) this.tried(p, a, () => this.clip(meta, a, person));
  }

  /** Ends what somebody does at a frame that another act begins at with a cut. */
  private endAt(id: string, frame: number): void {
    for (const c of this.doc.listFCurves(id)) {
      if (c.target_type !== 'object' || !MOVES.test(c.path) || c.extrapolation === 'CYCLIC') continue;
      if (!c.keyframes.some((k) => k.frame >= frame)) continue;
      const { keyframes } = cutCurve(c, Math.min(frame - 1, c.keyframes[0].frame), frame - 1);
      if (keyframes.length) this.doc.setFCurve({ ...c, keyframes });
      else this.doc.removeFCurve(fcurveKey(c));
    }
  }

  // --------------------------------------------------------------------------------- what they hold

  /** Things in the order of time: taken, let go, put down, thrown, caught by somebody else. */
  things(acts: readonly { p: Performer; a: ActOfType<'HOLD' | 'FLY'> }[]): void {
    const { doc } = this;
    /** How each lies before anybody takes it. */
    const lay = new Map<string, Mat4 | null>();
    for (const { p, a } of acts) {
      if (!lay.has(a.thing)) lay.set(a.thing, new FrameState(doc, this.span.from).world(a.thing) ?? null);
      this.tried(p, a, () => {
        if (a.type === 'FLY') return this.fly(a, lay.get(a.thing)!);
        const release = a.let_go === null ? {} : { release_frame: Math.max(a.from + 1, a.let_go) };
        const r = holdObject(doc, p.actor, a.thing, { hand: 'right', frame: a.from, ...release });
        refreshAttached(doc, p.actor);
        // from the start of a scene it is in the hand: nobody sees it come there
        if (a.from > (p.frame ?? this.span.from) + 1) this.warnings.push(...r.warnings);
      });
    }
  }

  /** Has something that nobody holds go through the air, or down to where it is put. */
  private fly(a: ActOfType<'FLY'>, lay: Mat4 | null): void {
    const { doc, times } = this;
    const o = doc.getObject(a.thing);
    if (!o || !lay) return;
    const state = new FrameState(doc, a.from);
    const parent = invert4(state.parent(a.thing));
    const now = state.world(a.thing) ?? lay;
    // where its origin is from its middle, as it lies
    const box = thingBoxAt(doc, a.thing, this.span.from);
    const off = [0, 1, 2].map((i) => lay[12 + i] - (box ? box[i] : lay[12 + i]));
    const end = [0, 1, 2].map((i) => a.at[i] + off[i]) as Vec3;
    const begin: Vec3 = [now[12], now[13], now[14]];
    const span = Math.max(1, a.to - a.from);
    const seconds = span / times.fps;
    const local = (q: Readonly<Vec3>): Vec3 => transformPoint3(parent, q);
    const [p0, p1] = [local(begin), local(end)];
    // up and down it goes as things fall: a parabola is one Bézier piece, whose handles its slopes give
    const rise = a.arc ? (0.5 * G * seconds * seconds) / 3 : 0;
    const up = local([begin[0], begin[1], begin[2] + rise]).map((v, i) => v - p0[i]);
    for (let i = 0; i < 3; i++) {
      const third = (p1[i] - p0[i]) / 3;
      const slope = a.arc ? [third + up[i], third - up[i]] : [third * 0.3, third * 0.3];
      this.piece(a.thing, 'location', i, [
        {
          frame: a.from,
          value: p0[i],
          interpolation: 'BEZIER',
          handle_left: [a.from - span / 3, p0[i]],
          handle_right: [a.from + span / 3, p0[i] + slope[0]],
        },
        {
          frame: a.to,
          value: p1[i],
          interpolation: 'CONSTANT',
          handle_left: [a.to - span / 3, p1[i] - slope[1]],
          handle_right: [a.to + span / 3, p1[i]],
        },
      ]);
    }
    const turned = matrixToCompatibleEuler(multiply4(parent, now), o.rotation_euler);
    const flat = matrixToCompatibleEuler(multiply4(parent, lay), turned);
    const spins = a.arc && seconds > 0.3 ? SPINS * seconds * 2 * Math.PI : 0;
    for (let i = 0; i < 3; i++)
      this.piece(a.thing, 'rotation_euler', i, [
        { frame: a.from, value: turned[i], interpolation: 'LINEAR' },
        { frame: a.to, value: (a.arc ? turned : flat)[i] + (i === 0 ? spins : 0), interpolation: 'CONSTANT' },
      ]);
  }

  /** Puts keys into a channel in place of those from the first one on. */
  private piece(id: string, path: string, index: number, keys: Keyframe[]): void {
    const base = { target_type: 'object' as const, target_id: id, path, index };
    const c = this.doc.getFCurve(fcurveKey(base)) ?? createFCurve(base);
    const before = c.keyframes.filter((k) => k.frame < keys[0].frame - 1e-3);
    this.doc.setFCurve({ ...c, keyframes: [...before, ...keys], extrapolation: 'CONSTANT' });
  }

  /** Where and how the scene finds them. */
  private enter(p: Performer, person: boolean): void {
    const { doc, span } = this;
    // who sits has the feet on the floor, who lies lies on it
    const z = p.floor === null || p.stance === 'lie' ? p.at[2] : p.floor;
    cutActor(doc, p.actor, {
      frame: span.from,
      at: [p.at[0], p.at[1], z],
      yaw: p.yaw,
      pose: p.pose || poseOf(person, p.stance),
      shown: p.frame === null,
    });
    if (p.frame !== null) cutActor(doc, p.actor, { frame: p.frame, shown: true });
  }

  /** Moves somebody who sits or lies so that their hips are where the seat is. */
  private restAt(p: Performer, frame: number): void {
    const hips = new FrameState(this.doc, frame).boneMatrix(p.actor, 'hips')?.matrix;
    if (!hips) return;
    const by = [p.at[0] - hips[12], p.at[1] - hips[13]];
    if (Math.hypot(...by) < 0.01) return;
    for (const c of this.doc.listFCurves(p.actor))
      if (c.target_type === 'object' && c.path === 'location' && c.index < 2)
        this.doc.setFCurve({ ...c, keyframes: c.keyframes.map((k) => movedKey(k, by[c.index])) });
  }

  /** Plays a clip, or a pose of the desk; the answer: the frame it is over at. */
  private clip(meta: ActorMeta, a: ActOfType<'CLIP'>, person: boolean): number {
    const { doc } = this;
    if (a.clip.startsWith('pose:')) {
      const blend = Math.max(4, Math.round(0.35 * this.times.fps));
      applyPose(doc, meta.id, a.clip.slice(5), {
        frame: a.from + blend,
        blend_frames: blend,
        hold_frames: Math.max(2, a.to - a.from - 2 * blend),
        layer: 'auto',
      });
      return a.to;
    }
    const o = {
      frame: a.from,
      speed: a.speed,
      ...(a.until === null ? {} : { until: a.until }),
      ...(a.hold ? { hold: a.hold } : {}),
    };
    if (!person) {
      const clip = animalClip(a.clip);
      return clip ? applyAnimalClip(doc, meta, clip, o).frames[1] : a.to;
    }
    const clip = libraryClip(a.clip);
    if (!clip) return a.to;
    return applyClip(doc, meta.id, clip, {
      ...o,
      layer: a.upper ? 'upper' : 'auto',
      strength: a.strength,
      face: false,
    }).frames[1];
  }

  /** Sits somebody down, on their seat to the centimetre, or gets them up again. */
  private stance(id: string, a: ActOfType<'STANCE'>, person: boolean, sat: number | undefined): number {
    const { doc } = this;
    if (a.turned > a.from)
      faceTo(doc, id, { facing_deg: degrees(a.yaw), frame: a.turned, turn_frames: a.turned - a.from });
    const clip = person ? libraryClip((a.stance === 'stand' ? OUT_OF[a.was] : INTO[a.stance]) ?? '') : null;
    if (!clip) {
      applyPose(doc, id, poseOf(person, a.stance), {
        frame: a.to,
        blend_frames: Math.max(4, a.to - a.turned),
        hold_frames: 0,
      });
      return a.to;
    }
    const seat = a.stance === 'sit' ? a.at[2] - a.floor : a.was === 'sit' ? sat : undefined;
    const own = clip.seconds * this.times.fps;
    const r = applyClip(doc, id, clip, {
      frame: a.turned,
      speed: Math.max(0.8, Math.min(1.6, own / Math.max(1, a.to - a.turned))),
      layer: 'full',
      face: false,
      ...(seat && seat > 0.1 ? { seat } : {}),
    });
    // the clip knows how far a body goes back to sit; the seat is where it is
    const end = r.frames[1];
    const state = new FrameState(doc, end);
    const at = a.stance === 'stand' ? state.world(id) : state.boneMatrix(id, 'hips')?.matrix;
    if (at) this.shift(id, a.turned, end, [a.at[0] - at[12], a.at[1] - at[13]]);
    return end;
  }

  /** Moves the way of somebody's location from a frame on so that it ends `by` farther at another. */
  private shift(id: string, from: number, to: number, by: readonly [number, number]): void {
    if (Math.hypot(...by) < 0.004) return;
    const at = Array.from({ length: 7 }, (_x, i) => from + ((to - from) * i) / 6);
    for (const c of this.doc.listFCurves(id)) {
      if (c.target_type !== 'object' || c.path !== 'location' || c.index > 1) continue;
      const keyframes = withKeysAt(c.keyframes, at).map((k) => {
        if (k.frame <= from) return k;
        const t = Math.min(1, (k.frame - from) / Math.max(1, 0.6 * (to - from)));
        return movedKey(k, by[c.index] * t * t * (3 - 2 * t));
      });
      this.doc.setFCurve({ ...c, keyframes });
    }
  }

  // ------------------------------------------------------------------------------------- the face

  /** Looks, expressions and speech; a mannequin only turns its head. */
  face(p: Performer, acts: readonly Act[]): void {
    const { doc, span, times, k } = this;
    const begins = p.frame ?? times.start;
    const looks = acts.filter((a) => a.type === 'LOOK');
    looks.forEach((a, i) => {
      const next = looks[i + 1];
      if (next && next.from - a.from < 3) return;
      // straight from one thing to the next, not over the front
      const lets = a.to < times.end && (!next || next.from - a.to > 14 * k);
      const first = a.from <= begins + 1;
      const from = first ? Math.min(a.from, p.frame ?? span.from) - Math.round(LOOKED * k) : a.from;
      this.tried(p, a, () => this.look(p, a, from, lets ? Math.max(a.to, a.from + 4) : null, first));
    });
    if (!p.face) return;
    const faces = acts.filter((a) => a.type === 'FACE');
    faces.forEach((a, i) => {
      const next = faces[i + 1];
      const first = a.from <= begins + 2;
      const from = first ? (p.frame ?? span.from) : a.from;
      const [comes, goes] = [first ? 0 : Math.round(6 * k), Math.round(10 * k)];
      const to = Math.min(a.to, next ? next.from + Math.round(6 * k) : Infinity);
      this.tried(p, a, () =>
        expressFace(doc, p.actor, a.expression, {
          amount: a.amount,
          frame: from,
          in: comes,
          hold: Math.max(0, to - from - comes - goes),
          out: goes,
        }),
      );
    });
    for (const a of acts)
      if (a.type === 'SPEAK')
        this.tried(p, a, () => {
          const strip = this.spoken(a.line);
          if (strip) lipsyncStrip(doc, p.actor, strip);
          else lipsyncText(doc, p.actor, a.text, a.from, { seconds: (a.to - a.from) / times.fps });
        });
    idleFace(doc, p.actor, { from: p.frame ?? span.from, to: span.to, sway: SWAY });
  }

  private look(p: Performer, a: ActOfType<'LOOK'>, from: number, to: number | null, already: boolean): void {
    const { doc } = this;
    const { target } = a;
    const id =
      target.type === 'WHO' ? roleActor(doc, target.who) : target.type === 'OBJECT' ? target.id : null;
    if (!p.face) {
      if (!id) return;
      lookAt(doc, p.actor, id, { frame: from });
      if (to !== null) lookAt(doc, p.actor, null, { frame: to });
      return;
    }
    lookFace(doc, p.actor, {
      ...(target.type === 'POINT' ? { point: target.at } : { target: id! }),
      from,
      ...(to === null ? {} : { to }),
      ...(already ? { blink: false } : {}),
    });
  }
}

/** A key with its handles, higher by so much. */
function movedKey<
  K extends { value: number; handle_left?: [number, number]; handle_right?: [number, number] },
>(k: K, by: number): K {
  return {
    ...k,
    value: k.value + by,
    ...(k.handle_left ? { handle_left: [k.handle_left[0], k.handle_left[1] + by] } : {}),
    ...(k.handle_right ? { handle_right: [k.handle_right[0], k.handle_right[1] + by] } : {}),
  };
}

/** The middle of a thing at a frame, null for one without a surface. */
function thingBoxAt(doc: SceneDoc, id: string, frame: number): Vec3 | null {
  const b = new DeskScene(doc, { physics: false }).bounds(id, frame);
  return b.min.every(Number.isFinite) ? (b.min.map((v, i) => (v + b.max[i]) / 2) as Vec3) : null;
}
