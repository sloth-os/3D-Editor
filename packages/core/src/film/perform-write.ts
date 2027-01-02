import { applyPose, cutActor, faceTo, lookAt, refreshAttached } from '../desk/characters';
import { isHumanoidKind } from '../desk/characters/kinds';
import { firstTurnTime } from '../desk/characters/gait';
import { handsOnHead, steadyHead } from '../desk/characters/attach';
import { carriedBeside, hangingOf, hasHandle } from '../desk/characters/handles';
import { moveActor } from '../desk/characters/locomotion';
import { requireActor, type ActorMeta } from '../desk/characters/rig';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { FrameState } from '../eval/frame-state';
import { readBy } from '../eval/reads';
import { insertKeyframe } from '../anim/fcurve';
import { curveValue, cutCurve, withKeysAt } from '../anim/keys';
import {
  bearingOf,
  expressFace,
  idleFace,
  lipsyncStrip,
  lipsyncText,
  lookFace,
} from '../character/face-actions';
import { applyAnimalClip } from '../clips/act/animals';
import { pinContacts, type Contact } from '../clips/pins';
import { applyClip, writeValues, type AppliedClip, type ApplyClipOptions } from '../clips/act/apply';
import { setStanceEvents, STANCE_LIMIT, stanceEvents, type StanceEvent } from '../clips/act/posture';
import type { StyleMix } from '../desk/characters/gait-styles';
import { habitOf } from '../desk/characters/habit';
import { openDoor } from '../clips/act/door';
import { actTogether } from '../clips/act/together';
import type { ReachFor } from '../clips/act/goals';
import { applyClipAt, reachWithHand } from '../clips/act/hands';
import type { HumanClip } from '../clips/act/types';
import { animalClip, libraryClip } from '../clips/library';
import { actBody, type ActBody } from '../clips/act/body';
import { speechClip, strokeOf, tableClip } from '../clips/speech';
import { invert4 } from '../math/mat4';
import { transformPoint3 } from '../math/vec3';
import { groundFeet } from '../clips/ground';
import { underFoot, type SolidCaster } from '../sets/space';
import { idleClip, INTO, OUT_OF, poseOf } from './perform-clips';
import { tableBefore, tableHeights } from './perform-table';
import {
  flat,
  wrap,
  yawTo,
  type Act,
  type ActType,
  type BodyStance,
  type Performer,
  type StrokeBeat,
} from './perform-stage';
import { writeThings, type ThingAct } from './perform-things';
import type { SceneSpan } from './scene-keys';
import type { SceneTimes } from './scene-times';
import type { ActingFault, SceneTouch } from '../doc/film-types';
import type { FCurve } from '../doc/types';
import type { Vec3 } from '../math/types';
import { roleActor } from './stage-shots';

/*
 * Writes what the people of a scene do as keys on their characters, with the tools anybody uses by hand: walks,
 * cuts and holds of the desk, clips of the library, looks, expressions and lip-sync of film characters.
 */

/** Gaps shorter than this between two things somebody does are left as they are (s). */
const IDLE_S = 0.8;
/** How much heads and backs sway by themselves, while the clip of doing nothing moves the body (1 = alone). */
const SWAY = 0.3;
/** So soon after the picture begins a feeling is there from its first frame on (s). */
const AT_ONCE_S = 0.6;
/** Frames at 24 fps in which a look has come: one that begins with the picture is there already. */
const LOOKED = 16;
/** So far round (degrees) a head follows what goes behind somebody, and frames at 24 fps in which it looks away. */
const FOLLOWS_DEG = 125;
const TURNS_BACK = 11;
/** Seconds in which an arm that goes for something is there (`perform-clips.ts`), and nearer than this it has it (m). */
const REACHES_S = 0.5;
const COMES_UP_S = 0.55;
/** Seconds from where a body has arrived until both feet are down. */
const CLOSES_S = 0.5;
const BRISK_MPS = 1.3;
const HAS_IT_M = 0.08;
const BONES_MOVE = /^pose\.bones\[.+\]\.(?:location|rotation_euler)$/;
/** What a cut ends: the way somebody goes and how their bones move, not whom they look at or what they hold. */
const MOVES = /^(?:location|rotation_euler|pose\.bones\[.+\]\.(?:location|rotation_euler))$/;

type ActOfType<T extends ActType> = Extract<Act, { type: T }>;
/** What takes the whole body, one after the other. */
const WHOLE: ReadonlySet<ActType> = new Set(['WALK', 'CUT', 'TURN', 'STANCE', 'CLIP', 'DOOR', 'TOGETHER']);

/** Strokes of two lines nearer than this are one movement (s). */
const RUNS_ON_S = 0.8;
const NOTHING: Act = { type: 'TURN', who: '', from: 0, to: 0, text: '', yaw: 0 };

const degrees = (yaw: number): number => (yaw * 180) / Math.PI;

const seedOf = (name: string): number => {
  let h = 7;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h;
};

/** The sound strip that says a line of the scene, null while nobody has spoken it. */
export type SpokenLine = (line: number) => string | null;

/** How far a door is opened (degrees), and how long it swings (s). */
export const DOOR_DEG = 82;
const DOOR_SWINGS_S = 1.4;
/** So long after somebody has arrived a hand sets off (s). */
const ARRIVES_S = 0.15;
/** Who is late for a walk goes so much faster, and is there later for the rest of it. */
const CATCHES_UP = 1.25;

/** Somebody's body as far as it is written. */
class BodyRun {
  readonly person: boolean;
  stance: BodyStance;
  /** How high they sit over the floor. */
  seat: number | undefined;
  free: number;
  /** From here on their hands are free: after a walk the feet still close the last step. */
  hands: number;
  /** The frame from which they can turn, after a walk: both feet are down. */
  down: number | null = null;
  shown = true;
  /** They are here since a cut: what they do then begins with it. */
  sudden = true;
  round: number;
  /** They cannot stand still. */
  readonly restless: boolean;
  /** A pose they were given to begin in lasts until they do something. */
  waits: boolean;

  constructor(
    readonly p: Performer,
    readonly meta: ActorMeta,
    span: SceneSpan,
  ) {
    this.person = isHumanoidKind(meta.kind);
    this.stance = p.stance;
    this.restless = (habitOf(meta).stance.child ?? 0) >= 0.5;
    this.seat = p.floor === null || p.stance === 'lie' ? undefined : p.at[2] - p.floor;
    this.free = this.hands = p.frame ?? span.from;
    this.round = seedOf(p.who);
    this.waits = !!p.pose;
  }
}

export class PerformWriter {
  private readonly k: number;
  /** What was heard of what they did. */
  readonly touches: SceneTouch[] = [];
  private acts: readonly Act[] = [];
  /** What hands rest on, by whose they are. */
  private readonly contacts = new Map<string, Contact[]>();
  private readonly rests = (arm: string, list: readonly Contact[]): void => {
    this.contacts.set(arm, [...(this.contacts.get(arm) ?? []), ...list]);
  };

  constructor(
    private readonly doc: SceneDoc,
    private readonly times: SceneTimes,
    private readonly span: SceneSpan,
    private readonly spoken: SpokenLine,
    private readonly faults: ActingFault[],
    /** The scene, and what its mood gives every body. */
    private readonly number: string,
    private readonly mood: StyleMix = {},
    /** The solid things round them at a frame. */
    private readonly room: ((frame: number) => Pick<SolidCaster, 'cast'>) | null = null,
  ) {
    this.k = times.fps / 24;
  }

  /** Does a thing that may fail with a reason: the reason is told, the rest goes on. */
  private tried<T>(p: Performer, a: Act, f: () => T): T | null {
    try {
      return f();
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.faults.push({ frame: a.from, text: a.text, who: p.who, why });
      return null;
    }
  }

  private touched(
    who: string,
    object: string,
    a: Act,
    clip: string,
    hits: readonly { frame: number; what: string }[],
    thing?: string,
  ): void {
    for (const { frame, what } of hits)
      this.touches.push({ who, object, frame, what, clip, ...(thing ? { thing } : {}), text: a.text });
  }

  /** Pins what rests on something, once everybody and everything is where it is: what came after may have moved it. */
  pin(): void {
    for (const [arm, list] of this.contacts) pinContacts(this.doc, arm, list);
  }

  // ------------------------------------------------------------------------------------- the body

  /**
   * What bodies do, in the order of time, with life in between; then what the arms do over it. Everybody goes on
   * together: when two do something with each other, both are where they are by then.
   */
  bodies(cast: readonly { p: Performer; meta: ActorMeta }[], acts: readonly Act[]): void {
    this.acts = acts;
    for (const { p, meta } of cast) if (isHumanoidKind(meta.kind)) this.carry(p, acts);
    const runs = new Map(cast.map(({ p, meta }) => [p.who, new BodyRun(p, meta, this.span)]));
    for (const run of runs.values()) this.enter(run.p, run.person);
    for (const a of acts) {
      const run = runs.get(a.who);
      if (!run || !WHOLE.has(a.type) || (a.type === 'CLIP' && a.upper)) continue;
      if (a.type === 'TOGETHER') this.together(run, runs.get(a.with), a);
      else this.whole(run, a);
      if (a.type !== 'CUT') this.rest(run.p.actor, run.free);
    }
    for (const run of runs.values()) {
      if (!run.waits) this.idle(run, this.span.to);
      const own = acts.filter((a) => a.who === run.p.who);
      if (run.person) this.atTable(run, own);
      for (const a of own)
        if (a.type === 'CLIP' && a.upper)
          this.tried(run.p, a, () => this.clip(run.meta, a, run.person, this.stanceAt(run.p, own, a)));
      if (run.person) this.speech(run, own);
    }
  }

  // ---------------------------------------------------------------------------------- hands that speak

  /** What is before somebody at a frame that hands lie on, in their own space. */
  private tableOf(meta: ActorMeta, frame: number, sits: boolean): ReturnType<typeof tableBefore> {
    const { doc, room } = this;
    if (!room) return null;
    const state = new FrameState(doc, frame);
    const [m, hips, arm] = [
      state.world(meta.id),
      state.boneMatrix(meta.id, 'hips')?.matrix,
      doc.getArmature(meta.armature),
    ];
    if (!m || !hips || !arm) return null;
    const body = actBody(meta, arm);
    const low = tableHeights([0, 0, sits ? hips[14] - 0.05 * body.height : m[14]], body.height, sits);
    // (who sat down has the hips behind the place they stood at)
    const own = transformPoint3(invert4(m), [hips[12], hips[13], hips[14]]);
    const t = tableBefore(room(frame), {
      at: [hips[12], hips[13], m[14]],
      yaw: Math.atan2(m[1], m[0]),
      ...low,
      height: body.height,
      shoulder: body.joint('upper_arm.L')[0],
      arm: body.armLen,
    });
    if (!t) return null;
    const here = ([x, ahead]: readonly [number, number]): [number, number] => [x + own[0], ahead - own[1]];
    return {
      ...t,
      top: t.top - m[14],
      edge: t.edge - own[1],
      right: t.right + own[0],
      left: t.left + own[0],
      lies: { L: here(t.lies.L), R: here(t.lies.R) },
    };
  }

  /** Whoever sits at a table has the hands on it, where they lie whenever they do nothing else. */
  private atTable(r: BodyRun, own: readonly Act[]): void {
    const { span, times } = this;
    const { p } = r;
    /** From when to when they sit, and whether the picture begins with it. */
    const sits: { from: number; to: number; cut: boolean }[] = [];
    let since: { from: number; cut: boolean } | null =
      p.stance === 'sit' ? { from: p.frame ?? span.from, cut: true } : null;
    const ends = (frame: number): void => {
      if (since && frame - since.from > times.fps) sits.push({ ...since, to: frame });
      since = null;
    };
    for (const a of own) {
      if (a.type === 'WALK' || a.type === 'CUT' || a.type === 'STANCE') {
        if (since) ends(Math.round(a.from));
        if (a.type !== 'WALK' && a.stance === 'sit')
          since =
            a.type === 'CUT'
              ? { from: Math.round(a.from), cut: true }
              : { from: Math.round(a.to) + 4, cut: false };
      }
    }
    ends(span.to);
    for (const [i, s] of sits.entries()) {
      // what somebody has in the hand stays where it is
      if (own.some((a) => a.type === 'HOLD' && a.from < s.to && (a.let_go ?? Infinity) > s.from)) continue;
      const table = this.tableOf(r.meta, s.from + 1, true);
      if (!table) continue;
      this.tried(p, own[0] ?? NOTHING, () => {
        const clip = tableClip((s.to - s.from) / times.fps, seedOf(p.who) + i, table.lean);
        applyClip(this.doc, p.actor, clip, {
          frame: s.from,
          layer: 'upper',
          face: false,
          table,
          blend_in: s.cut ? 0 : Math.round(0.7 * times.fps),
          blend_out: s.to >= span.to ? 0 : Math.round(0.35 * times.fps),
        });
      });
    }
  }

  /** The strokes on what is said and heard, those that follow one another as one movement. */
  private speech(r: BodyRun, own: readonly Act[]): void {
    const { doc, span, times } = this;
    const { fps } = times;
    const { p, meta } = r;
    const list = own.filter((a) => a.type === 'STROKES').sort((a, b) => a.from - b.from);
    const runs: ActOfType<'STROKES'>[][] = [];
    for (const a of list) {
      const last = runs.at(-1);
      if (last && a.from - Math.max(...last.map((x) => x.to)) < RUNS_ON_S * fps) last.push(a);
      else runs.push([a]);
    }
    const arm = doc.getArmature(meta.armature);
    if (!arm) return;
    const body = actBody(meta, arm);
    for (const acts of runs) {
      const from = Math.max(span.from, Math.floor(Math.min(...acts.map((a) => a.from))) - 2);
      const to = Math.min(span.to, Math.ceil(Math.max(...acts.map((a) => a.to))) + 2);
      if (to - from < 6) continue;
      const stance = this.stanceAt(p, own, acts[0]);
      const beats = acts.flatMap((a) => a.beats);
      const hands = beats.filter((b) => strokeOf(b.stroke)?.lead);
      const table = hands.length || stance === 'sit' ? this.tableOf(meta, from + 1, stance === 'sit') : null;
      this.tried(p, acts[0], () => {
        const clip = speechClip(
          beats.map((b) => ({
            stroke: b.stroke,
            t: (b.at - from) / fps,
            hand: b.hand,
            size: b.size,
            tempo: b.tempo,
            ...(b.stays === null ? {} : { stays: b.stays / fps }),
            ...(b.count ? { count: b.count } : {}),
            ...this.wayTo(p, body, b),
          })),
          {
            seconds: (to - from) / fps,
            table: !!table,
            rest: stance === 'sit' ? (table ? 'soft' : 'flat') : 'relaxed',
            reach: hands.length ? this.roomAhead(p, body, Math.round(hands[0].at)) : undefined,
          },
        );
        applyClip(doc, p.actor, clip, {
          frame: from,
          layer: 'upper',
          face: false,
          blend_in: 2,
          blend_out: 2,
          ...(table ? { table } : {}),
        });
        if (table)
          for (const a of acts) {
            const hits = a.beats.filter((b) => b.stroke === 'flat_down' || b.stroke === 'fist_beat');
            this.touched(
              p.who,
              p.actor,
              a,
              'speech',
              hits.filter((b) => b.size >= 0.8).map((b) => ({ frame: Math.round(b.at), what: 'slap' })),
            );
          }
      });
    }
  }

  /** The way from a shoulder to what a stroke points at. */
  private wayTo(p: Performer, body: ActBody, b: StrokeBeat): { way?: Vec3 } {
    const { target } = b;
    if (!target) return {};
    const state = new FrameState(this.doc, Math.round(b.at));
    const id =
      target.type === 'WHO' ? roleActor(this.doc, target.who) : target.type === 'OBJECT' ? target.id : null;
    const bone = target.type === 'WHO' && id ? state.boneMatrix(id, 'chest')?.matrix : null;
    const to: Vec3 | null = bone ? [bone[12], bone[13], bone[14]] : target.type === 'WHO' ? null : target.at;
    const [m, chest] = [state.world(p.actor), state.boneMatrix(p.actor, 'chest')?.matrix];
    if (!to || !m || !chest) return {};
    const q = transformPoint3(invert4(m), to);
    const c = transformPoint3(invert4(m), [chest[12], chest[13], chest[14]]);
    const side = b.hand === 'L' ? 1 : -1;
    const rest = body.joint('chest');
    const shoulder = body.joint(`upper_arm.${b.hand}`).map((v, i) => v - rest[i] + c[i]);
    const d = q.map((v, i) => v - shoulder[i]);
    return { way: [side * d[0], -d[1], d[2]] };
  }

  /** How far the hands of somebody may go ahead (arm lengths) before they are at somebody, or in a wall. */
  private roomAhead(p: Performer, body: ActBody, frame: number): number | undefined {
    const state = new FrameState(this.doc, frame);
    const [m, chest] = [state.world(p.actor), state.boneMatrix(p.actor, 'chest')?.matrix];
    if (!m || !chest) return undefined;
    const at: Vec3 = [chest[12], chest[13], chest[14]];
    const back = invert4(m);
    let far = Infinity;
    for (const x of new Set(this.acts.map((a) => a.who))) {
      const id = x === p.who ? null : roleActor(this.doc, x);
      const o = id ? state.boneMatrix(id, 'chest')?.matrix : null;
      if (!o) continue;
      const q = transformPoint3(back, [o[12], o[13], o[14]]);
      const own = transformPoint3(back, at);
      // (half a body, and a hand's breadth)
      if (Math.abs(q[0] - own[0]) < 0.5 && q[1] < own[1]) far = Math.min(far, own[1] - q[1] - 0.24);
    }
    const ahead: Vec3 = [-m[4], -m[5], 0];
    const long = Math.hypot(...ahead) || 1;
    const hit = this.room?.(frame)?.cast(at, ahead.map((v) => v / long) as Vec3, 1.2);
    if (hit) far = Math.min(far, hit.distance - 0.05);
    const reach = (far - body.handLen) / body.armLen;
    return reach < 0.96 ? Math.max(0.42, reach) : undefined;
  }

  /**
   * How they carry themselves through the scene, as the script says they feel: whatever poses them from here on goes
   * over it. Who was given a stance by hand that counts in the scene keeps it.
   */
  private carry(p: Performer, acts: readonly Act[]): void {
    const { doc, span, times } = this;
    const had = stanceEvents(doc.getObject(p.actor));
    const others = had.filter((e) => e.scene === undefined || e.scene !== this.number);
    const hand = others.filter((e) => e.scene === undefined && e.frame <= span.to);
    const holds = hand.some((e) => e.frame >= span.from) || Object.keys(hand.at(-1)?.mix ?? {}).length > 0;
    const until = span.to + 1;
    const fresh: StanceEvent[] = [];
    if (!holds) {
      const { mood } = this;
      if (Object.keys(mood).length)
        fresh.push({ frame: span.from, mix: mood, blend: 0, until, scene: this.number });
      for (const a of acts) {
        if (a.type !== 'CARRY' || a.who !== p.who) continue;
        // what they feel as the picture begins they have felt before
        const first = a.from <= (p.frame ?? span.from) + AT_ONCE_S * times.fps;
        const frame = first ? span.from : Math.round(a.from);
        const blend = first ? 0 : Math.round(times.fps);
        fresh.push({ frame, mix: a.styles, blend, until, scene: this.number });
      }
    }
    setStanceEvents(doc, p.actor, [...others, ...fresh].slice(-STANCE_LIMIT));
  }

  /** Fills the time up to a frame with breathing and shifting weight. */
  private idle(r: BodyRun, to: number): void {
    const { doc, span, times } = this;
    const { p } = r;
    while (r.person && r.shown && to - r.free >= (r.sudden ? 2 : IDLE_S * times.fps)) {
      const clip = idleClip(r.stance, r.round++);
      if (!clip) return;
      // a child does not stand in one way for long
      const until = r.restless ? Math.min(to, r.free + Math.round((3 + (r.round % 3)) * times.fps)) : to;
      const { frames } = applyClip(doc, p.actor, clip, {
        frame: r.free,
        until,
        face: false,
        ...(r.sudden ? { blend_in: 0 } : {}),
        ...(r.stance === 'sit' && r.seat ? { seat: r.seat } : {}),
      });
      if (r.sudden && p.floor !== null && r.free === (p.frame ?? span.from)) this.restAt(p, r.free);
      r.sudden = false;
      // one that does not go round is over sooner
      const from = r.free;
      r.free = clip.loop ? until : Math.max(r.free + 1, frames[1]);
      if (r.stance === 'stand') this.standsOn(r, from, r.free);
    }
  }

  /** Sets the feet of somebody who stands on what is there: a slope, two treads of a stair. */
  private standsOn(r: BodyRun, from: number, to: number): void {
    if (!this.room || !r.person) return;
    const [a, b] = [Math.ceil(from), Math.floor(Math.min(to, this.span.to))];
    if (b - a < 2) return;
    const under = underFoot(this.room(a));
    const state = new FrameState(this.doc, a);
    const z = state.world(r.p.actor)![14];
    const flat = ['L', 'R'].every((S) => {
      const m = state.boneMatrix(r.p.actor, `foot.${S}`)?.matrix;
      return [0, 0.6 * 0.15 * r.p.height].every((k) => {
        const h = m && under(m[12] + m[4] * k, m[13] + m[5] * k, z);
        return h === undefined || h === null || Math.abs(h - z) < 0.006;
      });
    });
    if (flat) return;
    groundFeet(this.doc, r.meta, { from: a, to: b, under, uneven: true, hold: true, slide: 0.9, ease: 4 });
  }

  /** Something that takes somebody's whole body. */
  private whole(r: BodyRun, a: Act): void {
    const { doc, times } = this;
    const { p, person } = r;
    const id = p.actor;
    const free = a.type === 'DOOR' ? r.hands : a.type === 'TURN' ? (r.down ?? r.free) : r.free;
    const from = Math.max(free, a.from);
    r.down = null;
    this.tried(p, a, () => {
      if (!r.waits) this.idle(r, from);
      r.waits = false;
      switch (a.type) {
        case 'WALK': {
          const to = from > a.from ? Math.max(a.to, from + Math.round((a.to - a.from) / CATCHES_UP)) : a.to;
          const sets = person && !a.backwards ? this.turnsFirst(p, a.points, from, to) : from;
          const w = moveActor(doc, id, a.points, {
            frame_start: sets,
            frame_end: Math.max(sets + 4, this.turnsThen(a) ? to - this.hurry(id, a.points, sets, to) : to),
            gait: person && !a.backwards ? a.gait : 'auto',
            end_pose: 'stand',
            ...(a.style ? { style: a.style } : {}),
            ...(a.backwards ? { face_path: false } : {}),
            ...(this.room ? { ground: underFoot(this.room(sets)) } : {}),
          });
          refreshAttached(doc, id);
          r.free = Math.ceil(w.frame_settled);
          r.down = Math.ceil(w.frame_closed);
          r.stance = 'stand';
          r.hands = Math.min(r.free, Math.ceil(w.frame_end) + Math.round(ARRIVES_S * times.fps));
          r.sudden = false;
          return;
        }
        case 'CUT':
          // the picture is cut here: what they were doing goes on up to it
          if (r.free > a.from) this.endAt(id, a.from);
          cutActor(doc, id, {
            frame: a.from,
            shown: a.shown,
            ...(a.shown ? { at: a.at, yaw: a.yaw, pose: poseOf(person, a.stance) } : {}),
          });
          r.shown = a.shown;
          r.stance = a.stance;
          r.free = r.hands = a.from;
          r.sudden = true;
          return;
        case 'TURN': {
          // once the last step of a walk is made: a foot in the air cannot step round as well
          const to = from + (a.to - a.from);
          // (the body need not come upright from the walk before: no steps are laid over a pose that is under way)
          this.rest(id, from);
          this.turn(id, a.yaw, from, to);
          r.free = r.hands = to;
          r.sudden = false;
          return;
        }
        case 'STANCE':
          r.free = this.stance(id, a, person, r.seat);
          r.stance = a.stance;
          r.seat = a.stance === 'sit' ? a.at[2] - a.floor : undefined;
          break;
        case 'CLIP':
          r.free = this.clip(r.meta, a, person, r.stance);
          if (r.stance === 'stand' && (libraryClip(a.clip)?.to ?? 'stand') === 'stand')
            this.standsOn(r, from, r.free);
          r.stance = (person && libraryClip(a.clip)?.to) || r.stance;
          break;
        case 'DOOR':
          r.free = this.door(id, a, from);
          break;
      }
      r.sudden = false;
      r.hands = r.free;
    });
  }

  /**
   * Turns somebody into a short way step by step before they set off; the answer: the frame they do. A walk gives its
   * first turn a third of its time at most, in which nobody gets half round.
   */
  private turnsFirst(p: Performer, points: readonly Vec3[], from: number, to: number): number {
    const { fps } = this.times;
    const m = new FrameState(this.doc, from).world(p.actor)!;
    const at: Vec3 = [m[12], m[13], m[14]];
    const first = points.find((q) => flat(q, at) > 0.05);
    if (!first) return from;
    const yaw = yawTo(at, first);
    const seconds = firstTurnTime('humanoid', p.height, Math.abs(wrap(yaw - Math.atan2(m[1], m[0]))));
    const total = (to - from) / fps;
    if (seconds <= total / 3) return from;
    const sets = from + Math.round(Math.min(seconds, 0.6 * total) * fps);
    this.turn(p.actor, yaw, from, sets);
    return sets;
  }

  /** Whether somebody turns to something where a walk ends. */
  private turnsThen(walk: Act): boolean {
    const next = this.acts.find(
      (a) => a !== walk && a.who === walk.who && WHOLE.has(a.type) && a.from >= walk.to,
    );
    return next?.type === 'TURN' && next.from <= walk.to + CLOSES_S * this.times.fps;
  }

  /** Frames somebody comes earlier to have closed their last step when they turn, without having to rush. */
  private hurry(id: string, points: readonly Vec3[], from: number, to: number): number {
    const { fps } = this.times;
    const m = new FrameState(this.doc, from).world(id)!;
    const way = [[m[12], m[13]], ...points];
    const metres = way.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - way[i][0], p[1] - way[i][1]), 0);
    const seconds = (to - from) / fps;
    const least = metres / Math.max(BRISK_MPS, (1.2 * metres) / seconds);
    return Math.round(Math.max(0, Math.min(CLOSES_S, seconds - least)) * fps);
  }

  /** Two do something with each other. */
  private together(r: BodyRun, other: BodyRun | undefined, a: ActOfType<'TOGETHER'>): void {
    if (!other) return;
    const both = [r, other];
    const from = Math.max(a.from, ...both.map((x) => x.hands));
    this.tried(r.p, a, () => {
      for (const x of both) {
        if (!x.waits) this.idle(x, from);
        x.waits = false;
      }
      const done = actTogether(this.doc, r.p.actor, other.p.actor, {
        what: a.what,
        frame: from,
        approach: 'first',
        kneel: 'auto',
        pin: this.rests,
        ...(a.what === 'hug' ? { until: from + Math.round(a.seconds * this.times.fps) } : {}),
      });
      const [begins, ends] = done.touch;
      this.touched(a.who, r.p.actor, a, a.what, [
        { frame: begins, what: 'touch' },
        { frame: ends, what: 'part' },
      ]);
      for (const x of both) {
        x.free = x.hands = Math.max(x.free, Math.ceil(done.frames[1]));
        x.stance = 'stand';
        x.sudden = false;
      }
      for (const why of done.warnings)
        this.faults.push({ frame: from, text: a.text, who: a.who, why: `with ${a.with}: ${why}` });
    });
  }

  /** A hand opens or closes a door; the answer: the frame its hand is free again at. */
  private door(id: string, a: ActOfType<'DOOR'>, from: number): number {
    const { doc, span, times } = this;
    if (a.stood_open)
      writeValues(doc, { target_id: a.door, path: 'rotation_euler', index: 2 }, span.from, [a.open], 0.001);
    const done = openDoor(doc, id, a.door, {
      frame: from,
      to: a.does,
      angle: DOOR_DEG,
      swing: a.swing,
      goThere: true,
      seconds: DOOR_SWINGS_S,
      shut: a.shut,
    });
    const what = a.does === 'open' ? 'open' : 'close';
    const hits = [{ frame: done.frames[a.does === 'open' ? 0 : 1], what }];
    this.touched(a.who, id, a, 'door', hits, a.door);
    const lets = Math.max(from, ...done.reach.hands.map((h) => h.frames[1]));
    return Math.min(Math.max(a.to, lets), a.to + Math.round(0.5 * times.fps));
  }

  /** Turns somebody on the spot; from here on they face this way. */
  private turn(id: string, yaw: number, from: number, to: number): void {
    faceTo(this.doc, id, { facing_deg: degrees(yaw), frame: to, turn_frames: to - from });
    const key = fcurveKey({ target_type: 'object', target_id: id, path: 'rotation_euler', index: 2 });
    const c = this.doc.getFCurve(key);
    if (c?.keyframes.some((k) => k.frame > to + 1e-3))
      this.doc.setFCurve({ ...c, keyframes: c.keyframes.filter((k) => k.frame <= to + 1e-3) });
  }

  /**
   * Has bones stay as they are at a frame: what was done before an act and would have gone on after it (half of a
   * shrug, a turned foot) is over, and what comes next does not blend out of it.
   */
  private rest(id: string, frame: number): void {
    for (const c of this.doc.listFCurves(id)) {
      if (c.target_type !== 'object' || !BONES_MOVE.test(c.path) || c.extrapolation === 'CYCLIC') continue;
      const over = (k: { frame: number }): boolean => k.frame > frame + 1e-3 && k.frame <= this.span.to;
      if (!c.keyframes.some(over)) continue;
      const before = cutCurve(c, Math.min(frame - 1, c.keyframes[0].frame), frame).keyframes;
      if (!before.length) continue;
      // (a key before the next scene's holds its value up to there)
      const held = before.map((k, i) =>
        i === before.length - 1 ? { ...k, interpolation: 'CONSTANT' as const } : k,
      );
      this.doc.setFCurve({
        ...c,
        keyframes: [...held, ...c.keyframes.filter((k) => k.frame > this.span.to)],
      });
    }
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

  /** Who has which thing when, and where it goes in between, once all bodies are written. */
  things(list: readonly ThingAct[], acts: readonly Act[]): void {
    const { doc, span, times, faults } = this;
    const tried = (p: Performer, a: Act, f: () => void) => void this.tried(p, a, f);
    writeThings({ doc, span, start: times.start, fps: times.fps, acts, faults, tried }, list);
    for (const { p, a } of list) {
      if (a.type === 'FLY') this.touched(p.who, p.actor, a, '', [{ frame: a.to, what: 'land' }], a.thing);
      else {
        const hits = [{ frame: a.from, what: 'take' }];
        if (a.let_go !== null) hits.push({ frame: a.let_go, what: 'let go' });
        this.touched(p.who, p.actor, a, '', hits, a.thing);
      }
    }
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
        this.doc.setFCurve({
          ...c,
          keyframes: c.keyframes.map((k) => ({ ...k, value: k.value + by[c.index] })),
        });
  }

  /** How somebody is held as an act of theirs begins. */
  private stanceAt(p: Performer, acts: readonly Act[], a: Act): BodyStance {
    let stance = p.stance;
    for (const x of acts) {
      if (x.from >= a.from) break;
      if (x.type === 'STANCE' || (x.type === 'CUT' && x.shown)) stance = x.stance;
      else if (x.type === 'WALK') stance = 'stand';
      else if (x.type === 'CLIP' && !x.upper) stance = libraryClip(x.clip)?.to ?? stance;
    }
    return stance;
  }

  /** Plays a clip, or a pose of the desk; the answer: the frame it is over at. */
  private clip(meta: ActorMeta, a: ActOfType<'CLIP'>, person: boolean, stance: BodyStance): number {
    const { doc } = this;
    const to = person ? this.handsAt(a) : null;
    if (to && a.clip === 'pose:reach') return this.reaches(meta.id, a, to);
    if (a.clip.startsWith('pose:')) {
      const blend = Math.max(4, Math.round(0.35 * this.times.fps));
      const top = Math.max(a.from + blend + 2, a.to - blend);
      applyPose(doc, meta.id, a.clip.slice(5), {
        frame: a.from + blend,
        blend_frames: blend,
        hold_frames: top - a.from - blend,
        layer: 'auto',
      });
      // and the arms down again
      applyPose(doc, meta.id, poseOf(person, stance), {
        frame: top + blend,
        blend_frames: blend,
        hold_frames: 0,
        layer: 'upper',
      });
      return Math.max(a.to, top + blend);
    }
    const o = {
      frame: a.from,
      speed: a.speed,
      ...(a.until === null ? {} : { until: a.until }),
      ...(a.hold ? { hold: a.hold } : {}),
    };
    if (!person) {
      const clip = animalClip(a.clip);
      if (!clip) return a.to;
      const r = applyAnimalClip(doc, meta, clip, o);
      this.played(meta.id, a, { ...r, clip: clip.id });
      return r.frames[1];
    }
    const clip = libraryClip(a.clip);
    if (!clip) return a.to;
    const r = this.acted(meta.id, a, clip, to, {
      ...o,
      layer: a.upper ? 'upper' : 'auto',
      strength: a.strength,
      face: false,
    });
    this.played(meta.id, a, r);
    return r.frames[1];
  }

  /** What the hands of an act go to, null when they go to nothing that is there. */
  private handsAt(a: ActOfType<'CLIP'>): ReachFor | null {
    const { object, who, point } = a.at ?? {};
    if (object) {
      if (!this.doc.getObject(object)) return null;
      // what somebody holds out is in their hand by then: things are given their ways after the bodies
      const holds = this.acts.find(
        (x) =>
          x.type === 'HOLD' &&
          x.thing === object &&
          x.who !== a.who &&
          x.from <= a.from &&
          (x.let_go ?? x.to) > a.from,
      );
      const holder = holds ? roleActor(this.doc, holds.who) : null;
      return holder ? { actor: holder, part: 'hand' } : { object };
    }
    if (point) return { point };
    const other = who ? roleActor(this.doc, who) : null;
    return other ? { actor: other, part: 'shoulder' } : null;
  }

  /** Plays a clip; its hands are at the thing while they have hold of it. The eyes are led by the looks of the scene. */
  private acted(
    id: string,
    a: ActOfType<'CLIP'>,
    clip: HumanClip,
    to: ReachFor | null,
    o: ApplyClipOptions,
  ): AppliedClip {
    // a hug knows where the arms go
    if (!to || !clip.contacts?.length || to.actor) return applyClip(this.doc, id, clip, o);
    const r = applyClipAt(this.doc, id, clip, o, { ...to, look: 0, pin: this.rests });
    this.short(a, r.reach.hands);
    return r;
  }

  /** An arm goes to something and stays there, or comes back. */
  private reaches(id: string, a: ActOfType<'CLIP'>, to: ReachFor): number {
    const { fps } = this.times;
    const come = Math.max(4, Math.round((REACHES_S * fps) / a.speed));
    const there = a.from + come;
    // (a back that bent for it, and an arm that reached high, take their time to come back)
    const go = a.at?.back ? Math.max(Math.round(COMES_UP_S * fps), a.to - there - 2) : come;
    const until = a.at?.back ? there + 2 : Math.max(there + 2, a.to - come);
    const { hands } = reachWithHand(this.doc, id, {
      ...to,
      hand: a.at?.hand ?? 'right',
      frame: there,
      until,
      come,
      go,
      look: 0,
      pin: this.rests,
      ...(a.at?.back && to.object ? { takes: this.carried(id, to.object, there) } : {}),
    });
    this.short(a, hands);
    return Math.max(a.to, until + (a.at?.back ? go : 4));
  }

  /** Where somebody carries a thing they take. */
  private carried(actor: string, thing: string, frame: number): 'before' | 'beside' {
    const { doc } = this;
    const named = hasHandle(doc.getObject(thing)?.name ?? '');
    const hangs = named ? hangingOf(doc, new FrameState(doc, frame), thing) : null;
    return hangs && carriedBeside(hangs, requireActor(doc, actor).height) ? 'beside' : 'before';
  }

  /** Tells of hands that did not get to where they go. */
  private short(a: ActOfType<'CLIP'>, hands: readonly { hand: string; misses_m: number }[]): void {
    const worst = Math.max(0, ...hands.map((h) => h.misses_m));
    if (worst > HAS_IT_M)
      this.faults.push({
        frame: a.from,
        text: a.text,
        who: a.who,
        why: `the hand stays ${worst.toFixed(2)} m short of ${a.at!.what}; stand them nearer to it with film.stage`,
      });
  }

  private played(
    object: string,
    a: Act,
    r: { clip: string; frames: readonly [number, number]; hits: readonly { frame: number; what: string }[] },
  ): void {
    const [from, to] = r.frames;
    this.touched(a.who, object, a, r.clip, [
      { frame: from, what: 'begin' },
      ...r.hits,
      { frame: to, what: 'end' },
    ]);
  }

  /** Sits somebody down, on their seat to the centimetre, or gets them up again. */
  private stance(id: string, a: ActOfType<'STANCE'>, person: boolean, sat: number | undefined): number {
    const { doc } = this;
    if (a.turned > a.from) this.turn(id, a.yaw, a.from, a.turned);
    const up = a.sudden && a.was === 'sit' ? 'jump_up' : OUT_OF[a.was];
    const clip = person ? libraryClip((a.stance === 'stand' ? up : INTO[a.stance]) ?? '') : null;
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
    this.played(id, a, r);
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
    for (const index of [0, 1] as const) {
      const curve = { target_type: 'object', target_id: id, path: 'location', index } as const;
      let was: FCurve = this.doc.getFCurve(fcurveKey(curve)) ?? {
        ...curve,
        keyframes: [],
        extrapolation: 'CONSTANT',
        mute: false,
      };
      // who came straight from the front has no keys to the side from then on: the way lies between two keys
      for (const f of [from, to]) {
        const keys = was.keyframes;
        if (keys.some((k) => k.frame <= f) && keys.some((k) => k.frame >= f)) continue;
        was = insertKeyframe(was, f, curveValue(was, f) ?? this.doc.getObject(id)!.location[index]);
      }
      const keyframes = withKeysAt(was.keyframes, at).map((k) => {
        if (k.frame <= from) return k;
        const t = Math.min(1, (k.frame - from) / Math.max(1, 0.6 * (to - from)));
        return { ...k, value: k.value + by[index] * t * t * (3 - 2 * t) };
      });
      this.doc.setFCurve({ ...was, keyframes });
    }
  }

  // ------------------------------------------------------------------------------------- the face

  /** Looks, expressions and speech; a mannequin only turns its head. */
  face(p: Performer, acts: readonly Act[]): void {
    const { doc, span, times, k } = this;
    const begins = p.frame ?? times.start;
    const looks = acts.filter((a) => a.type === 'LOOK');
    // (once all looks are there: one that has not ended yet would come up again after the hands)
    const held = p.face
      ? looks.flatMap((a) => handsOnHead(doc, p.actor, Math.round(a.from), Math.min(a.to, span.to)))
      : [];
    looks.forEach((a, i) => {
      const next = looks[i + 1];
      if (next && next.from - a.from < 3) return;
      // straight from one thing to the next, not over the front
      const lets = a.to < times.end && (!next || next.from - a.to > 14 * k);
      const first = a.from <= begins + 1;
      const from = first ? Math.min(a.from, p.frame ?? span.from) - Math.round(LOOKED * k) : a.from;
      const to = lets ? Math.max(a.to, a.from + 4) : null;
      const until = to ?? Math.min(next?.from ?? times.end, times.end);
      this.tried(p, a, () => {
        this.glances(p, a, from, until).forEach(([f, t], n) =>
          this.look(p, a, f, t < until ? t : to, first && !n),
        );
      });
    });
    if (!p.face) return;
    steadyHead(doc, p.actor, held);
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

  /**
   * The times of a look at which a head can follow it. What passes behind somebody's back they lose on one side and
   * find again on the other: a head that stayed on it would be round the other way from one frame to the next.
   */
  private glances(p: Performer, a: ActOfType<'LOOK'>, from: number, until: number): [number, number][] {
    const { doc, k } = this;
    const to = a.target;
    const id = to.type === 'WHO' ? roleActor(doc, to.who) : to.type === 'OBJECT' ? to.id : null;
    // (a place on something that goes along is before them as they sit there)
    if (to.type === 'POINT' ? p.aboard : !id) return [[from, until]];
    const bones = id ? doc.getArmature(doc.getObject(id)?.data ?? '')?.bones : undefined;
    const head = bones?.some((b) => b.name === 'head') ? { bone: 'head' } : {};
    const target = to.type === 'POINT' ? { at: to.at } : { id: id!, ...head };
    const within = readBy(doc, id ? [p.actor, id] : [p.actor]);
    const step = Math.max(1, Math.round(3 * k));
    const ways: { f: number; way: number }[] = [];
    for (let f = Math.max(from, this.span.from); f <= until; f += step) {
      const way = bearingOf(new FrameState(doc, f, null, { within }), p.actor, target);
      if (way !== null) ways.push({ f, way });
    }
    const out: [number, number][] = [];
    let begin = from;
    for (let i = 1; i < ways.length; i++) {
      if (Math.abs(ways[i].way - ways[i - 1].way) < 180) continue;
      let [lost, found] = [i - 1, i];
      while (lost > 0 && Math.abs(ways[lost].way) > FOLLOWS_DEG) lost--;
      while (found < ways.length && Math.abs(ways[found].way) > FOLLOWS_DEG) found++;
      const ends = Math.min(ways[lost].f, ways[i].f - Math.round(TURNS_BACK * k));
      if (ends - begin >= TURNS_BACK * k) out.push([begin, ends]);
      begin = ways[found]?.f ?? Infinity;
      i = Math.max(i, found);
    }
    if (until - begin >= TURNS_BACK * k || !ways.length) out.push([begin, until]);
    return out;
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
      ...(target.type === 'POINT' ? { point: target.at, along: p.aboard } : { target: id! }),
      head: a.head,
      steady: false,
      from,
      ...(to === null ? {} : { to }),
      ...(already ? { blink: false } : {}),
    });
  }
}
