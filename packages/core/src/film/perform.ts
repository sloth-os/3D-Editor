import { applyPose, cutActor, faceTo, holdProp, isActor, lookAt, refreshAttached } from '../desk/characters';
import { isHumanoidKind } from '../desk/characters/kinds';
import { moveActor } from '../desk/characters/locomotion';
import { requireActor, type ActorMeta } from '../desk/characters/rig';
import { DeskScene } from '../desk/layout';
import type { SceneDoc } from '../doc/scene-doc';
import { FrameState } from '../eval/frame-state';
import type { Vec3 } from '../math/types';
import { withKeysAt } from '../anim/keys';
import { expressFace, idleFace, lipsyncStrip, lipsyncText, lookFace } from '../character/face-actions';
import type { ExpressionName } from '../character/face-controls';
import { applyAnimalClip } from '../clips/act/animals';
import { applyClip } from '../clips/act/apply';
import { animalClip, animalClipsForVerb, clipsForVerb, libraryClip } from '../clips/library';
import { planPerformance } from './perform-plan';
import type { Act, ActClip, BodyStance, NotActed, Performer, PerformThing } from './perform-stage';
import type { ScriptLine, ScriptScene } from './scenes';
import { sceneTimes, type SceneTimes } from './scene-times';
import { isCalled, mainMark } from './stage-marks';
import { stageRoom } from './stage-room';
import { roleActor } from './stage-shots';
import { stageMarks, sceneCast, sceneFrames, stageBody } from './staging';

/*
 * Has the people of a script scene act it: what perform-plan.ts plans becomes walks, clips, looks, expressions and
 * lip-sync on the characters, as keys anybody can change afterwards. Whoever is animated in the scene already keeps
 * what they do.
 */

/** Clips by the words after a verb, before the library is asked for the verb alone; '' has none. */
const BY_WORDS: readonly [verb: RegExp, rest: RegExp, clip: string][] = [
  [/^shake$/, /\bhead\b/i, 'shake_head'],
  [/^shake$/, /\b(?:hands?|fist)\b/i, 'talk_firm'],
  [/^(?:tap|knock|rap)$/, /./, 'tap_glass'],
  [/^(?:lift|raise|hold)$/, /\b(?:lamps?|lanterns?|lights?|torch|candle)\b/i, 'lift_lamp'],
  [/^(?:lift|raise)$/, /\bhead\b/i, 'raise_head'],
  [/^(?:lift|raise|hold)$/, /\b(?:hands?|arms?|finger)\b/i, 'halt'],
  [/^(?:open|spread)$/, /\b(?:hands?|arms?|palms?)\b/i, 'open_hands'],
  [/^(?:fold|cross)$/, /\barms\b/i, 'pose:arms_crossed'],
  [/^(?:give|hand|offer|pass|hold|show)$/, /./, 'pose:offer_hand'],
  [/^(?:reach|stretch)$/, /\b(?:for|out|to|towards?)\b/i, 'pose:reach'],
  [/^(?:put|set|lay|place)$/, /\bhand\b/i, 'pose:reach'],
  [/^(?:touch|stroke|pat)$/, /./, 'pose:reach'],
  [/^(?:put|set|lay|place|hang)$/, /./, 'put_down'],
  [/^(?:turn|steer)$/, /\b(?:wheel|crank|handle)\b/i, 'turn_wheel'],
  [/^(?:clutch|hug|embrace|cuddle)$/, /./, 'hug'],
  // no movement of the hands shows these
  [/^(?:sigh|hold|freeze|stop|write|open|close|shut|smile|grin|drop|stretch)$/, /^\s*(?!out\b)/, ''],
];
/** The clip for doing nothing, by how one is. */
const IDLES: Readonly<Partial<Record<BodyStance, string>>> = {
  stand: 'idle',
  sit: 'sit_idle',
  kneel: 'kneel_idle',
  lie: '',
};
/** The clip that leads into a stance from standing, and out of it. */
const INTO: Readonly<Partial<Record<BodyStance, string>>> = {
  sit: 'sit_down',
  kneel: 'kneel',
  lie: 'lie_down',
};
const OUT_OF: Readonly<Partial<Record<BodyStance, string>>> = {
  sit: 'stand_up',
  kneel: 'rise',
  lie: 'wake_up',
  ground: 'stand_from_ground',
};
/** The desk's poses for what has no clip. */
const POSES: Readonly<Record<BodyStance, string>> = {
  stand: 'stand',
  sit: 'sit',
  ground: 'sit_ground',
  kneel: 'kneel',
  crouch: 'crouch',
  lie: 'lie',
};
const STANCE_OF: Readonly<Record<string, BodyStance>> = {
  sit: 'sit',
  sit_ground: 'ground',
  kneel: 'kneel',
  crouch: 'crouch',
  half_crouch: 'crouch',
  lie: 'lie',
};
/** Seconds a pose of the desk takes and stays. */
const POSE_S = 1.6;
/** Gaps shorter than this between two things somebody does are left as they are (s). */
const IDLE_S = 0.8;
/** A thing larger than this is not taken into a hand (m). */
const IN_HAND_M = 0.6;

/** How the scene is acted. */
export interface PerformOptions {
  /** Whoever acts in the scene already does so anew. */
  replace: boolean;
  /** Only these people, by the script's names. */
  who?: readonly string[];
  /** false: nothing is written. */
  apply: boolean;
}

export interface PerformedScene {
  number: string;
  start: number;
  end: number;
  acts: Act[];
  not: NotActed[];
  /** Who was left as they are, and why. */
  left: { who: string; why: string }[];
  warnings: string[];
}

/** The clip for a verb and what follows it. */
function clipFor(person: boolean, verb: string, rest: string, stance: BodyStance): ActClip | null {
  if (!person) {
    const c = animalClipsForVerb(verb)[0];
    return c
      ? {
          id: c.id,
          seconds: c.seconds,
          from: 'stand',
          to: 'stand',
          reach: null,
          holds: false,
          loops: !!c.loop,
        }
      : null;
  }
  const words = BY_WORDS.find(([v, r]) => v.test(verb) && r.test(rest))?.[2];
  if (words === '') return null;
  if (words?.startsWith('pose:'))
    return { id: words, seconds: POSE_S, from: 'stand', to: 'stand', reach: 0.5, holds: true, loops: false };
  const [particle] = rest.trim().split(/\s+/);
  const clip = words
    ? libraryClip(words)
    : (clipsForVerb(`${verb} ${particle}`, stanceOfClip(stance))[0] ??
      clipsForVerb(verb, stanceOfClip(stance))[0]);
  return clip ? asAct(clip) : null;
}

const stanceOfClip = (s: BodyStance) => (s === 'crouch' ? 'kneel' : s);

function asAct(c: NonNullable<ReturnType<typeof libraryClip>>): ActClip {
  const touch = c.hits?.find((h) => /grab|put down|let go|catch|tap|rattle/.test(h.what));
  return {
    id: c.id,
    seconds: c.seconds,
    from: c.from ?? 'stand',
    to: c.to ?? c.from ?? 'stand',
    reach: touch?.t ?? null,
    holds: c.holdAt !== undefined,
    loops: !!c.loop,
  };
}

/** How somebody's hands talk. */
function talkClip(l: ScriptLine, mood: ExpressionName | null): ActClip | null {
  const how = l.parenthetical;
  const id = /\bwhisper/i.test(how)
    ? 'whisper'
    : mood === 'anger' || mood === 'rage' || mood === 'determined'
      ? 'talk_firm'
      : /!/.test(l.text) || mood === 'joy' || mood === 'laugh'
        ? 'talk_excited'
        : 'talk';
  const clip = libraryClip(id);
  return clip ? asAct(clip) : null;
}

/** Plans, and unless told otherwise writes, how a scene is acted; null while it has no shots. */
export function performScene(doc: SceneDoc, scene: ScriptScene, o: PerformOptions): PerformedScene | null {
  const times = sceneTimes(doc, scene);
  const frames = sceneFrames(doc, scene.number);
  if (!times || !frames) return null;
  const out: PerformedScene = {
    number: scene.number,
    start: times.start,
    end: times.end,
    acts: [],
    not: [],
    left: [],
    warnings: [],
  };
  const info = doc.getFilm().scenes[scene.number];
  const set = info?.set ?? null;
  const desk = new DeskScene(doc, { physics: false });
  const marks = stageMarks(doc, set);
  const people: Performer[] = [];
  const metas = new Map<string, ActorMeta>();
  for (const { who, actor } of sceneCast(doc, scene)) {
    if (!actor) out.left.push({ who, why: 'nobody plays them' });
    else if (!isActor(doc, actor)) out.left.push({ who, why: 'is played by a thing, not an actor' });
    else {
      const meta = requireActor(doc, actor);
      const place = info?.staging?.places.find((p) => p.actor === actor);
      const m = desk.world(actor, times.start);
      metas.set(who, meta);
      people.push({
        ...stageBody(doc, desk, who, actor, times.start),
        face: !!meta.film,
        at: place ? [...place.at] : [m[12], m[13], m[14]],
        yaw: place?.yaw ?? Math.atan2(-m[4], m[5]),
        floor: place?.floor ?? null,
        stance: place ? (STANCE_OF[place.pose] ?? 'stand') : 'stand',
        frame: place && place.from > 0 ? times.start + Math.round(place.from * times.fps) : null,
      });
    }
  }
  const room = stageRoom(doc, desk, set, times.start, mainMark(scene, marks)?.at ?? null);
  const plan = planPerformance({
    scene,
    times,
    people,
    marks,
    room,
    things: (word, near) => {
      const objects = doc
        .listObjects()
        .filter((x) => x.type === 'MESH' && !x.hide_render && isCalled(x.name, word) === 2);
      return (room.things?.(word) ?? [])
        .map((t): PerformThing => {
          const size = Math.max(...[0, 1, 2].map((i) => t.max[i] - t.min[i]));
          const own = size < IN_HAND_M ? objects.find((x) => x.name === t.label) : undefined;
          return { ...t, id: own?.id ?? null, small: size < IN_HAND_M };
        })
        .sort((a, b) => far(a, near) - far(b, near));
    },
    clip: (verb, rest, stance) => clipFor(true, verb, rest, stance),
    talk: (l, _stance, mood) => talkClip(l, mood),
  });
  out.acts = plan.acts;
  out.not = plan.not;
  if (!o.apply) return out;
  doc.transact(() => {
    for (const p of people) writeBody(doc, p, metas.get(p.who)!, out, frames.frame, times);
    // eyes and faces once everybody is where they are
    for (const p of people) writeFace(doc, p, scene, out, frames.frame, times);
  });
  return out;
}

const far = (t: PerformThing, p: Readonly<Vec3>): number =>
  Math.hypot((t.min[0] + t.max[0]) / 2 - p[0], (t.min[1] + t.max[1]) / 2 - p[1]);

const degrees = (yaw: number): number => (yaw * 180) / Math.PI;

/** What a body does, in the order of time: from place to place and stance to stance, then what the arms do over it. */
function writeBody(
  doc: SceneDoc,
  p: Performer,
  meta: ActorMeta,
  out: PerformedScene,
  first: number,
  times: SceneTimes,
): void {
  const id = p.actor;
  const person = isHumanoidKind(meta.kind);
  const mine = out.acts.filter((a) => a.who === p.who);
  const warn = (e: unknown, a: Act): void => {
    out.warnings.push(
      `${p.who} at frame ${a.from} (${a.text}): ${e instanceof Error ? e.message : String(e)}`,
    );
  };
  let stance = p.stance;
  let seat = p.floor === null ? undefined : p.at[2] - p.floor;
  let free = first + 1;
  const idle = (to: number): void => {
    const clip = libraryClip(IDLES[stance] ?? '');
    if (!person || !clip || to - free < IDLE_S * times.fps) return;
    applyClip(doc, id, clip, {
      frame: free,
      until: to,
      face: false,
      ...(stance === 'sit' && seat ? { seat } : {}),
    });
  };
  for (const a of mine) {
    if (a.type !== 'WALK' && a.type !== 'CUT' && a.type !== 'TURN' && a.type !== 'STANCE') {
      if (a.type !== 'CLIP' || a.upper) continue;
    }
    try {
      idle(Math.max(free, a.from));
      switch (a.type) {
        case 'WALK': {
          const r = moveActor(doc, id, a.points, {
            frame_start: a.from,
            frame_end: a.to,
            gait: person ? a.gait : 'auto',
            end_pose: 'stand',
          });
          refreshAttached(doc, id);
          free = Math.ceil(r.frame_settled);
          break;
        }
        case 'CUT':
          cutActor(doc, id, {
            frame: a.from,
            shown: a.shown,
            ...(a.shown ? { at: a.at, yaw: a.yaw, pose: POSES[a.stance] } : {}),
          });
          stance = a.stance;
          free = a.from + 1;
          break;
        case 'TURN':
          faceTo(doc, id, { facing_deg: degrees(a.yaw), frame: a.to, turn_frames: a.to - a.from });
          free = a.to;
          break;
        case 'STANCE':
          free = writeStance(doc, id, a, person);
          stance = a.stance;
          seat = a.stance === 'sit' ? a.at[2] - a.floor : undefined;
          break;
        case 'CLIP':
          free = playClip(doc, meta, a, person);
          stance = libraryClip(a.clip)?.to ?? stance;
          break;
      }
    } catch (e) {
      warn(e, a);
    }
  }
  idle(times.end + 1);
  for (const a of mine)
    try {
      if (a.type === 'CLIP' && a.upper) playClip(doc, meta, a, person);
      else if (a.type === 'HOLD')
        holdProp(doc, id, a.thing, {
          hand: 'right',
          frame: a.from,
          ...(a.let_go === null ? {} : { release_frame: Math.max(a.from + 1, a.let_go) }),
        });
    } catch (e) {
      warn(e, a);
    }
}

/** Plays a clip, or a pose of the desk; the answer: the frame it is over at. */
function playClip(
  doc: SceneDoc,
  meta: ActorMeta,
  a: Extract<Act, { type: 'CLIP' }>,
  person: boolean,
): number {
  if (a.clip.startsWith('pose:')) {
    const blend = Math.max(4, Math.round(0.35 * doc.getScene().fps));
    const stays = Math.max(2, a.to - a.from - 2 * blend);
    applyPose(doc, meta.id, a.clip.slice(5), {
      frame: a.from + blend,
      blend_frames: blend,
      hold_frames: stays,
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

/** Sits somebody down, on their seat to the centimetre, and gets them up again. */
function writeStance(
  doc: SceneDoc,
  id: string,
  a: Extract<Act, { type: 'STANCE' }>,
  person: boolean,
): number {
  if (a.turned > a.from)
    faceTo(doc, id, { facing_deg: degrees(a.yaw), frame: a.turned, turn_frames: a.turned - a.from });
  const clip = person
    ? libraryClip((a.stance === 'stand' ? OUT_OF[a.was] : INTO[a.stance]) ?? '')
    : undefined;
  if (!clip) {
    const blend = Math.max(4, a.to - a.turned);
    applyPose(doc, id, POSES[a.stance], { frame: a.to, blend_frames: blend, hold_frames: 0 });
    return a.to;
  }
  const own = clip.seconds * doc.getScene().fps;
  const seat = a.stance === 'sit' ? a.at[2] - a.floor : a.was === 'sit' ? undefined : undefined;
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
  if (at) shift(doc, id, a.turned, end, [a.at[0] - at[12], a.at[1] - at[13]]);
  return end;
}

/** Moves the way of somebody's location between two frames so that it ends `by` farther. */
function shift(doc: SceneDoc, id: string, from: number, to: number, by: readonly [number, number]): void {
  if (Math.hypot(...by) < 0.004) return;
  for (const c of doc.listFCurves(id)) {
    if (c.target_type !== 'object' || c.path !== 'location' || c.index > 1) continue;
    const keyframes = withKeysAt(
      c.keyframes,
      Array.from({ length: 7 }, (_x, i) => from + ((to - from) * i) / 6),
    );
    doc.setFCurve({
      ...c,
      keyframes: keyframes.map((k) => {
        if (k.frame <= from) return k;
        const t = Math.min(1, (k.frame - from) / Math.max(1, 0.6 * (to - from)));
        const d = by[c.index] * t * t * (3 - 2 * t);
        return {
          ...k,
          value: k.value + d,
          ...(k.handle_left ? { handle_left: [k.handle_left[0], k.handle_left[1] + d] } : {}),
          ...(k.handle_right ? { handle_right: [k.handle_right[0], k.handle_right[1] + d] } : {}),
        };
      }),
    });
  }
}

/** Looks, expressions and speech; a mannequin only turns its head. */
function writeFace(
  doc: SceneDoc,
  p: Performer,
  scene: ScriptScene,
  out: PerformedScene,
  first: number,
  times: SceneTimes,
): void {
  const mine = out.acts.filter((a) => a.who === p.who);
  const looks = mine.filter((a) => a.type === 'LOOK');
  const k = times.fps / 24;
  const tried = (a: Act, f: () => void): void => {
    try {
      f();
    } catch (e) {
      out.warnings.push(
        `${p.who} at frame ${a.from} (${a.text}): ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };
  looks.forEach((a, i) => {
    const next = looks[i + 1];
    // straight from one thing to the next, not over the front
    const lets = !next || next.from - a.to > 14 * k;
    if (next && next.from - a.from < 3) return;
    const { target } = a;
    tried(a, () => {
      const to = Math.min(a.to, times.end);
      if (!p.face) {
        const id =
          target.type === 'WHO' ? actorOf(doc, target.who) : target.type === 'OBJECT' ? target.id : null;
        if (!id) return;
        lookAt(doc, p.actor, id, { frame: a.from });
        if (lets && to < times.end) lookAt(doc, p.actor, null, { frame: to });
        return;
      }
      const at =
        target.type === 'POINT'
          ? { point: target.at }
          : { target: target.type === 'WHO' ? actorOf(doc, target.who)! : target.id };
      lookFace(doc, p.actor, {
        ...at,
        from: a.from,
        ...(lets && to < times.end ? { to: Math.max(to, a.from + 4) } : {}),
      });
    });
  });
  if (!p.face) return;
  const faces = mine.filter((a) => a.type === 'FACE');
  faces.forEach((a, i) => {
    const next = faces[i + 1];
    const [comes, goes] = [Math.round(6 * k), Math.round(10 * k)];
    const to = Math.min(a.to, next ? next.from + comes : Infinity);
    tried(a, () =>
      expressFace(doc, p.actor, a.expression, {
        amount: a.amount,
        frame: a.from,
        in: comes,
        hold: Math.max(0, to - a.from - comes - goes),
        out: goes,
      }),
    );
  });
  for (const a of mine)
    if (a.type === 'SPEAK')
      tried(a, () => {
        const strip = spokenBy(doc, scene.number, a.line);
        if (strip) lipsyncStrip(doc, p.actor, strip);
        else lipsyncText(doc, p.actor, a.text, a.from, { seconds: (a.to - a.from) / times.fps });
      });
  idleFace(doc, p.actor, { from: first, to: times.end });
}

const actorOf = (doc: SceneDoc, who: string): string | null => roleActor(doc, who);

/** The strip in which a line of a scene is heard, null when nobody has spoken it yet. */
function spokenBy(_doc: SceneDoc, _scene: string, _line: number): string | null {
  return null;
}
