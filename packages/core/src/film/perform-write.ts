import { applyPose, cutActor, faceTo, lookAt, refreshAttached } from '../desk/characters';
import { isHumanoidKind } from '../desk/characters/kinds';
import { carriedBeside, hangingOf, hasHandle } from '../desk/characters/handles';
import { moveActor } from '../desk/characters/locomotion';
import { requireActor, type ActorMeta } from '../desk/characters/rig';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { FrameState } from '../eval/frame-state';
import { cutCurve, withKeysAt } from '../anim/keys';
import { expressFace, idleFace, lipsyncStrip, lipsyncText, lookFace } from '../character/face-actions';
import { applyAnimalClip } from '../clips/act/animals';
import { applyClip, type AppliedClip, type ApplyClipOptions } from '../clips/act/apply';
import type { ReachFor } from '../clips/act/goals';
import { applyClipAt, reachWithHand } from '../clips/act/hands';
import type { HumanClip } from '../clips/act/types';
import { animalClip, libraryClip } from '../clips/library';
import { idleClip, INTO, OUT_OF, poseOf } from './perform-clips';
import type { Act, ActType, BodyStance, Performer } from './perform-stage';
import { writeThings, type ThingAct } from './perform-things';
import type { SceneSpan } from './scene-keys';
import type { SceneTimes } from './scene-times';
import type { SceneTouch } from '../doc/film-types';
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
/** Seconds in which an arm that goes for something is there (`perform-clips.ts`), and nearer than this it has it (m). */
const REACHES_S = 0.5;
const HAS_IT_M = 0.08;
/** What a cut ends: the way somebody goes and how their bones move, not whom they look at or what they hold. */
const MOVES = /^(?:location|rotation_euler|pose\.bones\[.+\]\.(?:location|rotation_euler))$/;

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
  /** What was heard of what they did. */
  readonly touches: SceneTouch[] = [];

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
      while (person && shown && to - free >= (sudden ? 2 : IDLE_S * times.fps)) {
        const clip = idleClip(stance, round++);
        if (!clip) return;
        const { frames } = applyClip(doc, id, clip, {
          frame: free,
          until: to,
          face: false,
          ...(sudden ? { blend_in: 0 } : {}),
          ...(stance === 'sit' && seat ? { seat } : {}),
        });
        if (sudden && p.floor !== null && free === (p.frame ?? span.from)) this.restAt(p, free);
        sudden = false;
        // one that does not go round is over sooner
        free = clip.loop ? to : Math.max(free + 1, frames[1]);
      }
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
            this.turn(id, a.yaw, a.from, a.to);
            free = Math.max(free, a.to);
            break;
          case 'STANCE':
            free = this.stance(id, a, person, seat);
            stance = a.stance;
            seat = a.stance === 'sit' ? a.at[2] - a.floor : undefined;
            break;
          case 'CLIP':
            free = this.clip(meta, a, person, stance);
            stance = (person && libraryClip(a.clip)?.to) || stance;
            break;
        }
        sudden = false;
      });
    }
    if (!waits) idle(span.to);
    for (const a of acts)
      if (a.type === 'CLIP' && a.upper)
        this.tried(p, a, () => this.clip(meta, a, person, this.stanceAt(p, acts, a)));
  }

  /** Turns somebody on the spot. The feet may still close the last step of a walk: from here on they face this way. */
  private turn(id: string, yaw: number, from: number, to: number): void {
    faceTo(this.doc, id, { facing_deg: degrees(yaw), frame: to, turn_frames: to - from });
    const key = fcurveKey({ target_type: 'object', target_id: id, path: 'rotation_euler', index: 2 });
    const c = this.doc.getFCurve(key);
    if (c?.keyframes.some((k) => k.frame > to + 1e-3))
      this.doc.setFCurve({ ...c, keyframes: c.keyframes.filter((k) => k.frame <= to + 1e-3) });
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
    const { doc, span, times, warnings } = this;
    const tried = (p: Performer, a: Act, f: () => void) => void this.tried(p, a, f);
    writeThings({ doc, span, fps: times.fps, acts, warnings, tried }, list);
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
    if (object) return this.doc.getObject(object) ? { object } : null;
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
    const r = applyClipAt(this.doc, id, clip, o, { ...to, look: 0 });
    this.short(a, r.reach.hands);
    return r;
  }

  /** An arm goes to something and stays there, or comes back. */
  private reaches(id: string, a: ActOfType<'CLIP'>, to: ReachFor): number {
    const { fps } = this.times;
    const come = Math.max(4, Math.round((REACHES_S * fps) / a.speed));
    const there = a.from + come;
    const until = a.at?.back ? there + 2 : Math.max(there + 2, a.to - come);
    const { hands } = reachWithHand(this.doc, id, {
      ...to,
      hand: a.at?.hand ?? 'right',
      frame: there,
      until,
      come,
      go: a.at?.back ? Math.max(4, a.to - until) : come,
      look: 0,
      ...(a.at?.back && to.object ? { takes: this.carried(id, to.object, there) } : {}),
    });
    this.short(a, hands);
    return Math.max(a.to, until + 4);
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
      this.warnings.push(
        `${a.who} at frame ${a.from} (${a.text}): the hand stays ${worst.toFixed(2)} m short of ${a.at!.what}; stand them nearer to it with film.stage`,
      );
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
    for (const c of this.doc.listFCurves(id)) {
      if (c.target_type !== 'object' || c.path !== 'location' || c.index > 1) continue;
      const keyframes = withKeysAt(c.keyframes, at).map((k) => {
        if (k.frame <= from) return k;
        const t = Math.min(1, (k.frame - from) / Math.max(1, 0.6 * (to - from)));
        return { ...k, value: k.value + by[c.index] * t * t * (3 - 2 * t) };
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
      ...(target.type === 'POINT' ? { point: target.at, along: p.aboard } : { target: id! }),
      head: a.head,
      from,
      ...(to === null ? {} : { to }),
      ...(already ? { blink: false } : {}),
    });
  }
}
