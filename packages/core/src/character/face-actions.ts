import { createFCurve } from '../anim/fcurve';
import { createConstraint } from '../constraints/catalogue';
import { DESK_PROPS } from '../desk/props';
import { FACE_TURNS, handsOnHead, lookAtObject, steadyHead } from '../desk/characters/attach';
import { KeyWriter, bonePath } from '../desk/characters/keys';
import { SIDES, type ActorMeta } from '../desk/characters/rig';
import { cameraForFrame } from '../desk/shots';
import type { SpeechCue } from '../doc/film-types';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { ConstraintData, FModifierData, ObjectData, PoseBone } from '../doc/types';
import { FrameState } from '../eval/frame-state';
import { swarmLamp, swarmOf } from '../fx/swarm';
import { filmPictureAt, filmTimeline, stripLength, stripStart } from '../film/timeline';
import { invert4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { OperatorError } from '../operators/context';
import { shakeModifiers } from '../clips/shake';
import { requireFigure } from './character';
import { faceEvents, moveFace, writeFace, type CurveTarget, type FaceWritten } from './face-curves';
import {
  FACE_CONTROL_NAMES,
  expressionValues,
  parseControl,
  type ExpressionName,
  type FaceValues,
} from './face-controls';
import { EYES_TURN, type FaceMeasures } from './face-measures';
import { blinkAt, eventEnd, idleRange, speechFrames, type FaceEvent, type SpeechEvent } from './face-track';
import { faceCan } from './model-face';
import { speechCues } from './speech-text';

/*
 * Acting with a character's face in a document: each adds events to the list the face keeps
 * (face-curves.ts) and has its curves made from it.
 */

const smallest = (f: number): number => Math.round(f * 1000) / 1000;

/** With less of an expression than this nobody reads it (share of what its controls do). */
const SHOWS = 0.1;

/** What a face is to do that the model it came with has nothing for, in words; empty for the film's own faces. */
function cannotShow(name: string, face: FaceMeasures, events: readonly FaceEvent[]): string[] {
  if (!face.only) return [];
  const lacks = new Set<string>(faceCan(face, [...face.only]).lacks);
  const no = new Set<string>();
  const little = new Set<string>();
  for (const e of events) {
    const controls =
      e.type === 'key'
        ? Object.keys(e.values)
        : e.type === 'expression'
          ? [...expressionValues(e.name, 1).keys()]
          : e.type === 'blink'
            ? ['blink']
            : e.type === 'speech'
              ? ['jawOpen', 'stretch', 'mouthO', 'pucker', 'press']
              : [];
    const asked = controls.map((c) => c.replace(/\.[LR]$/, ''));
    const missing = asked.filter((c) => lacks.has(c));
    if (e.type === 'key') missing.forEach((c) => no.add(c));
    else if (asked.length && missing.length === asked.length)
      no.add(e.type === 'expression' ? e.name : e.type === 'blink' ? 'a blink' : 'speech');
    else if (e.type === 'expression') {
      let [all, shown] = [0, 0];
      for (const [control, v] of expressionValues(e.name, 1)) {
        all += Math.abs(v);
        if (!lacks.has(control.replace(/\.[LR]$/, ''))) shown += Math.abs(v);
      }
      if (shown < SHOWS * all) little.add(e.name);
    }
  }
  const why = 'its model has no blend shapes and no bones for';
  return [
    ...(no.size
      ? [
          `${name}'s face cannot show ${[...no].join(', ')}: ${why} that (character.describe says what it can do)`,
        ]
      : []),
    ...(little.size
      ? [
          `${name}'s face shows hardly anything of ${[...little].join(', ')}: ${why} the rest. Let the body say it: ` +
            'character.stance, action.apply',
        ]
      : []),
  ];
}

/** Adds events to a face; `replaces` says which of those it has go. */
function act(
  doc: SceneDoc,
  character: string,
  added: readonly FaceEvent[],
  replaces: (e: FaceEvent) => boolean,
): FaceWritten & { meta: ActorMeta } {
  const { meta, shape } = requireFigure(doc, character);
  const { face } = shape.skeleton;
  return doc.transact(() => {
    const kept = faceEvents(doc.getObject(meta.id)).filter((e) => !replaces(e));
    const written = writeFace(doc, meta, face, [...kept, ...added]);
    return { meta, ...written, warnings: [...written.warnings, ...cannotShow(meta.name, face, added)] };
  });
}

/** Adds events to a character's face in one go, in place of those of their kinds that begin within them. */
export function addFaceEvents(doc: SceneDoc, character: string, events: readonly FaceEvent[]) {
  if (!events.length) return null;
  const from = Math.min(...events.map((e) => e.frame));
  const to = Math.max(...events.map((e) => e.frame));
  const kinds = new Set(events.map((e) => e.type));
  return act(doc, character, events, (x) => kinds.has(x.type) && x.frame > from - 0.5 && x.frame < to + 0.5);
}

const at = (a: number, b: number): boolean => Math.abs(a - b) < 0.5;

export interface ExpressionOptions {
  amount?: number;
  /** Frame it begins at. */
  frame: number;
  in?: number;
  hold?: number | null;
  out?: number;
}

/** Gives a character's face an expression from a frame on. */
export function expressFace(doc: SceneDoc, character: string, name: ExpressionName, o: ExpressionOptions) {
  const k = doc.getScene().fps / 24;
  const e: FaceEvent = {
    type: 'expression',
    frame: smallest(o.frame),
    name,
    amount: o.amount ?? 1,
    in: o.in ?? Math.round(6 * k),
    hold: o.hold ?? null,
    out: o.out ?? Math.round(10 * k),
  };
  return act(doc, character, [e], (x) => x.type === 'expression' && at(x.frame, e.frame));
}

/** Checks the names and values of controls. */
export function checkFaceValues(values: FaceValues): void {
  const names = Object.keys(values);
  if (!names.length) throw new OperatorError('Give at least one control', 'INVALID_PARAMS');
  for (const n of names)
    if (!parseControl(n))
      throw new OperatorError(
        `There is no control '${n}': choose from ${FACE_CONTROL_NAMES.join(', ')} (those of both sides also as 'smile.L', 'smile.R')`,
        'INVALID_PARAMS',
      );
}

/** Keys controls of a character's face at a frame. */
export function keyFace(doc: SceneDoc, character: string, values: FaceValues, frame: number, blend?: number) {
  checkFaceValues(values);
  const { meta } = requireFigure(doc, character);
  const f = smallest(frame);
  const was = faceEvents(doc.getObject(meta.id)).filter((e) => e.type === 'key' && at(e.frame, f));
  const e: FaceEvent = {
    type: 'key',
    frame: f,
    values: Object.assign({}, ...was.map((x) => (x.type === 'key' ? x.values : {})), values),
    blend: blend ?? Math.round((6 * doc.getScene().fps) / 24),
  };
  return act(doc, character, [e], (x) =>
    was.some((w) => w.type === 'key' && x.type === 'key' && at(x.frame, w.frame)),
  );
}

/** Has a character blink at each of the frames. */
export function blinkFace(
  doc: SceneDoc,
  character: string,
  frames: readonly number[],
  o: { shut?: number; slow?: number; side?: 'L' | 'R' } = {},
) {
  const { fps } = doc.getScene();
  const events = frames.map((f) => ({
    ...blinkAt(smallest(f), fps, 0, o.slow ?? 1),
    shut: o.shut ?? 0,
    ...(o.side ? { side: o.side } : {}),
  }));
  return act(
    doc,
    character,
    events,
    (x) => x.type === 'blink' && x.side === o.side && frames.some((f) => Math.abs(x.frame - f) <= 2),
  );
}

/** Takes the events of a face that begin in a stretch of frames away (all of them without one). */
export function clearFace(
  doc: SceneDoc,
  character: string,
  o: { from?: number; to?: number; types?: readonly FaceEvent['type'][] } = {},
) {
  const [a, b] = [o.from ?? -Infinity, o.to ?? Infinity];
  let removed = 0;
  const r = act(doc, character, [], (e) => {
    const goes = e.frame >= a - 1e-6 && e.frame <= b + 1e-6 && (!o.types || o.types.includes(e.type));
    if (goes) removed++;
    return goes;
  });
  return { ...r, removed };
}

// ------------------------------------------------------------------ speech

export interface LipsyncOptions {
  /** Frames the mouth is ahead of the sound. */
  lead?: number;
  brows?: number;
}

/** Writes lines of speech in the place of those that lie over the same frames. */
function speak(doc: SceneDoc, character: string, lines: SpeechEvent[]) {
  const over = (e: SpeechEvent) => lines.some((l) => e.frame < l.end && e.end > l.frame);
  return act(doc, character, lines, (e) => e.type === 'speech' && over(e));
}

function lineOf(
  cues: readonly SpeechCue[],
  duration: number,
  start: number,
  fps: number,
  o: LipsyncOptions,
  sound?: string,
): SpeechEvent {
  const lead = o.lead ?? (1.5 * fps) / 24;
  const frames = speechFrames(cues, { start, fps, lead });
  return {
    type: 'speech',
    frame: frames[0]?.[0] ?? Math.round(start),
    end: Math.round(start + duration * fps - lead),
    cues: frames,
    brows: o.brows ?? 1,
    ...(sound ? { sound } : {}),
  };
}

/** Moves a character's mouth to a sound's cues, the sound starting at a scene frame. */
export function lipsyncSound(
  doc: SceneDoc,
  character: string,
  ref: string,
  frame: number,
  o: LipsyncOptions = {},
) {
  const sound = soundWithCues(doc, ref);
  const { fps } = doc.getScene();
  const line = lineOf(sound.speech!.cues, sound.duration, frame, fps, o, sound.id);
  return { ...speak(doc, character, [line]), lines: [line], sound };
}

function soundWithCues(doc: SceneDoc, ref: string) {
  const sound = doc.getSound(ref) ?? doc.listSounds().find((s) => s.name === ref);
  if (!sound)
    throw new OperatorError(
      `There is no sound '${ref}'. Sounds: ${
        doc
          .listSounds()
          .slice(0, 12)
          .map((s) => s.name)
          .join(', ') || 'none yet'
      }`,
      'NOT_FOUND',
    );
  if (!sound.speech?.cues.length)
    throw new OperatorError(
      `Nothing is known of the speech in '${sound.name}' (no mouth cues): give the words that are said as 'text' instead, with the frame they start at`,
      'INVALID_PARAMS',
    );
  return sound;
}

/** Moves a character's mouth to a sound strip of the film, wherever in the scene the shots under it play. */
export function lipsyncStrip(doc: SceneDoc, character: string, ref: string, o: LipsyncOptions = {}) {
  const strips = doc.listStrips();
  const strip = doc.getStrip(ref) ?? strips.find((s) => s.type === 'SOUND' && s.name === ref);
  if (!strip || strip.type !== 'SOUND' || !strip.sound)
    throw new OperatorError(
      `There is no sound strip '${ref}'. Sound strips: ${
        strips
          .filter((s) => s.type === 'SOUND')
          .slice(0, 12)
          .map((s) => s.name)
          .join(', ') || 'none yet'
      }`,
      'NOT_FOUND',
    );
  const sound = soundWithCues(doc, strip.sound);
  const film = filmTimeline(doc);
  const start = stripStart(film, strip);
  if (start === null)
    throw new OperatorError(`The shot of the strip '${strip.name}' is not in the film`, 'INVALID_PARAMS');
  const { fps } = doc.getScene();
  const speed = strip.speed > 0 ? strip.speed : 1;
  const length = stripLength(film, strip, sound.duration);
  const lead = o.lead ?? (1.5 * fps) / 24;
  // each cue where the picture is when it is heard; a cut to another place in time begins a new piece
  const pieces: { offset: number; to: number; cues: SpeechCue[] }[] = [];
  let hidden = 0;
  for (const c of sound.speech!.cues) {
    const f = ((c.time - strip.offset) * fps) / speed;
    if (f < -1e-6 || f > length + 1e-6) continue;
    const view = filmPictureAt(film, start + f)?.view;
    if (!view) {
      hidden++;
      continue;
    }
    const last = pieces[pieces.length - 1];
    if (!last || Math.abs(view.sceneFrame - f - last.offset) > 1.5)
      pieces.push({ offset: view.sceneFrame - f, to: f, cues: [{ ...c, time: f / fps }] });
    else {
      last.cues.push({ ...c, time: f / fps });
      last.to = f;
    }
  }
  if (!pieces.length)
    throw new OperatorError(
      `No picture is shown while '${strip.name}' speaks: put shots under it first, or give 'sound' and the 'frame' it starts at`,
      'INVALID_PARAMS',
    );
  const lines = pieces.map((p, i): SpeechEvent => {
    const frames = speechFrames(p.cues, { start: p.offset, fps, lead });
    const end =
      i === pieces.length - 1 ? Math.min(length, ((sound.duration - strip.offset) * fps) / speed) : p.to + 2;
    return {
      type: 'speech',
      frame: frames[0][0],
      end: Math.round(p.offset + Math.max(end, p.to + 2) - lead),
      cues: frames,
      brows: o.brows ?? 1,
      sound: sound.id,
    };
  });
  const r = speak(doc, character, lines);
  if (hidden) r.warnings.push(`${hidden} mouth shape(s) fall where the film shows no shot and were left out`);
  return { ...r, lines, sound };
}

/** Moves a character's mouth to words nobody has recorded. */
export function lipsyncText(
  doc: SceneDoc,
  character: string,
  text: string,
  frame: number,
  o: LipsyncOptions & { seconds?: number } = {},
) {
  const { cues, duration } = speechCues(text, o.seconds);
  if (cues.every((c) => c.viseme === 'REST'))
    throw new OperatorError('The text has no letters to say: give the words of the line', 'INVALID_PARAMS');
  const { fps } = doc.getScene();
  const line = lineOf(cues, duration, frame, fps, o);
  return { ...speak(doc, character, [line]), lines: [line], duration };
}

// ------------------------------------------------------------------ looking

const GAZE = 'Gaze ';
const GAZE_LIMIT = 'Gaze Limit';
/** How far eyes turn to a side (degrees). */
const EYE_TURNS = 36;
const DEG = Math.PI / 180;
/** Custom property of the empties made for looks at a point. */
export const LOOK_POINT_PROP = 'look_point';

const influencePath = (bone: string, name: string) =>
  `pose.bones[${JSON.stringify(bone)}].constraints[${JSON.stringify(name)}].influence`;

export interface LookOptions {
  target?: string;
  point?: Vec3;
  /** What the point goes along with from then on: a boat they are on. */
  along?: string;
  /** The camera that films at `from`. */
  camera?: boolean;
  from: number;
  to?: number;
  eyes?: boolean;
  /** The head turns too: all the way, or a share of it (0…1). */
  head?: boolean | number;
  blink?: boolean;
  /** false: whoever writes several looks sees to it afterwards that a head hands lie on does not turn. */
  steady?: boolean;
}

/** An empty at a place, one for each place a character looks at; on what it goes along with, if it does. */
function lookPoint(doc: SceneDoc, meta: ActorMeta, at: Vec3, frame: number, along?: string): string {
  const on = along && doc.has('objects', along) ? along : null;
  const world = on ? new FrameState(doc, frame).world(on) : null;
  const p = world ? transformPoint3(invert4(world), at) : at;
  const have = doc
    .listObjects()
    .find(
      (o) =>
        o.custom_props?.[LOOK_POINT_PROP] === meta.id &&
        (o.parent ?? null) === on &&
        o.location.every((x, i) => Math.abs(x - p[i]) < 1e-4),
    );
  if (have) return have.id;
  return doc.addObject({
    type: 'EMPTY',
    name: `${meta.name} looks here`,
    parent: on,
    location: [...p],
    empty_display_size: 0.05,
    hide_render: true,
    custom_props: { [LOOK_POINT_PROP]: meta.id },
  });
}

/** Turns the eyes of a character to an object from a frame on (null: straight ahead), over `blend` frames. */
function turnEyes(
  doc: SceneDoc,
  meta: ActorMeta,
  target: { id: string; bone?: string } | null,
  frame: number,
  blend: number,
): void {
  const o = doc.getObject(meta.id)!;
  const bones: Record<string, PoseBone> = { ...o.pose.bones };
  const live = new FrameState(doc, frame).get<ObjectData>('object', meta.id)?.pose?.bones ?? {};
  const w = new KeyWriter();
  for (const S of SIDES) {
    const bone = `gaze.${S}`;
    const pb: PoseBone = bones[bone] ?? { location: [0, 0, 0], rotation_euler: [0, 0, 0], scale: [1, 1, 1] };
    const list: ConstraintData[] = [...(pb.constraints ?? [])];
    const ramp = (name: string, to: number, unkeyed: number) => {
      const from = live[bone]?.constraints?.find((c) => c.name === name)?.influence ?? unkeyed;
      const path = influencePath(bone, name);
      w.clear(meta.id, path, 0, frame - 1, frame + blend);
      w.key(meta.id, path, 0, frame, from);
      w.key(meta.id, path, 0, frame + blend, to);
    };
    const isGaze = (c: ConstraintData) => c.type === 'DAMPED_TRACK' && c.name.startsWith(GAZE);
    const same = (c: ConstraintData) =>
      isGaze(c) && c.target === target?.id && (c.subtarget ?? '') === (target?.bone ?? '');
    for (const c of list) if (isGaze(c) && !same(c)) ramp(c.name, 0, c.influence);
    if (target) {
      let c = list.find(same);
      if (!c) {
        const names = new Set(list.map((x) => x.name));
        const wish = `${GAZE}${doc.getObject(target.id)!.name}`;
        let name = wish;
        for (let i = 1; names.has(name); i++) name = `${wish}.${String(i).padStart(3, '0')}`;
        c = createConstraint('DAMPED_TRACK', {
          name,
          target: target.id,
          ...(target.bone ? { subtarget: target.bone } : {}),
          influence: 0,
          show_expanded: false,
          params: { track_axis: 'TRACK_Y', head_tail: target.bone === 'head' ? 0.42 : 0 },
        });
        const limit = list.findIndex((x) => x.name === GAZE_LIMIT);
        list.splice(limit < 0 ? list.length : limit, 0, c);
      }
      if (!list.some((x) => x.name === GAZE_LIMIT))
        list.push(
          createConstraint('LIMIT_ROTATION', {
            name: GAZE_LIMIT,
            show_expanded: false,
            params: {
              use_limit_x: true,
              use_limit_y: true,
              use_limit_z: true,
              min_x: -26 * DEG,
              max_x: 28 * DEG,
              min_y: 0,
              max_y: 0,
              min_z: -EYE_TURNS * DEG,
              max_z: EYE_TURNS * DEG,
              owner_space: 'LOCAL',
            },
          }),
        );
      ramp(c.name, 1, 0);
    }
    bones[bone] = { ...pb, constraints: list };
  }
  doc.updateObject(meta.id, { pose: { ...o.pose, bones } });
  w.commit(doc);
}

/**
 * How far round from straight ahead of the chest something lies (degrees, one side positive), seen from the head;
 * null where a body has no such bones.
 */
export function bearingOf(
  fs: FrameState,
  actor: string,
  target: { id: string; bone?: string } | { at: Readonly<Vec3> },
): number | null {
  const place = (m: Readonly<Mat4> | null | undefined): Vec3 | null => (m ? [m[12], m[13], m[14]] : null);
  const [chest, head] = ['chest', 'head'].map((b) => fs.boneMatrix(actor, b)?.matrix);
  const at =
    'at' in target
      ? target.at
      : place((target.bone && fs.boneMatrix(target.id, target.bone)?.matrix) || fs.world(target.id));
  if (!chest || !head || !at) return null;
  const inv = invert4(chest);
  const [h, p] = [place(head)!, at].map((x) => transformPoint3(inv, x));
  // (a chest bone looks along its Z)
  const [x, z] = [p[0] - h[0], p[2] - h[2]];
  return Math.hypot(x, z) < 1e-3 ? 0 : Math.atan2(x, z) / DEG;
}

/** Has a character look at something: the eyes jump there, the head follows, the lids go with the eyes. */
export function lookFace(doc: SceneDoc, character: string, o: LookOptions) {
  const given = [o.target !== undefined, o.point !== undefined, !!o.camera].filter(Boolean).length;
  if (given > 1)
    throw new OperatorError("Give one of 'target', 'point' and 'camera', not several", 'INVALID_PARAMS');
  if (o.to !== undefined && !(o.to > o.from))
    throw new OperatorError(`'to' (${o.to}) must lie after 'from' (${o.from})`, 'INVALID_PARAMS');
  if (o.to !== undefined && !given)
    throw new OperatorError("'to' ends a look: give 'target', 'point' or 'camera' as well", 'INVALID_PARAMS');
  const head = o.head ?? true;
  if (o.eyes === false && !head)
    throw new OperatorError("Nothing would look: leave 'eyes' or 'head' on", 'INVALID_PARAMS');
  const { meta, shape } = requireFigure(doc, character);
  const { only } = shape.skeleton.face;
  const still = !!only && !only.has(EYES_TURN);
  const eyes = (o.eyes ?? true) && !still;
  if (!eyes && !head)
    throw new OperatorError(
      `The eyes of '${meta.name}' have no bones to turn: only its head can look ('head')`,
      'INVALID_PARAMS',
    );
  const k = doc.getScene().fps / 24;
  return doc.transact(() => {
    const warnings: string[] = [];
    if (still && o.eyes) warnings.push(`The eyes of ${meta.name} have no bones to turn: only the head looks`);
    let target: { id: string; bone?: string } | null = null;
    if (o.point) target = { id: lookPoint(doc, meta, o.point, o.from, o.along) };
    else if (o.camera) {
      const id = cameraForFrame(doc, o.from) ?? doc.getScene().camera;
      if (!id) throw new OperatorError('No camera films at this frame: add one, or a shot', 'INVALID_PARAMS');
      target = { id };
    } else if (o.target !== undefined) {
      const obj = doc.getObject(o.target) ?? doc.resolveObject(o.target);
      if (!obj)
        throw new OperatorError(
          `There is no object '${o.target}' to look at: give its name or id`,
          'NOT_FOUND',
        );
      // a part of an actor, or an actor: its face
      const owner = obj.custom_props?.[DESK_PROPS.actor];
      const whole = typeof owner === 'string' && doc.getObject(owner) ? doc.getObject(owner)! : obj;
      if (whole.id === meta.id)
        throw new OperatorError(`${meta.name} cannot look at itself: give another target`, 'INVALID_PARAMS');
      const arm = whole.type === 'ARMATURE' && whole.data ? doc.getArmature(whole.data) : null;
      // the object of a swarm stays where it was made: its lamp flies along
      const lamp = swarmLamp(whole);
      target = {
        id: lamp ?? whole.id,
        ...(arm?.bones.some((b) => b.name === 'head') ? { bone: 'head' } : {}),
      };
      if (!lamp && swarmOf(whole))
        warnings.push(
          `'${whole.name}' has no lamp for the eyes to follow: they rest where it was made (fx.swarm {lamps: 1})`,
        );
    }
    const round = target && head ? Math.abs(bearingOf(new FrameState(doc, o.from), meta.id, target) ?? 0) : 0;
    if (round > FACE_TURNS + EYE_TURNS)
      warnings.push(
        `That is ${Math.round(round)}° round from where ${meta.name}'s chest points at frame ${o.from}: the face ` +
          `stops at ${FACE_TURNS}°, the eyes ${EYE_TURNS}° further. Turn the body first (desk.actor_face)`,
      );
    const jump = Math.max(1, Math.round(2 * k));
    const late = Math.round(2.5 * k);
    const turn = Math.round(8 * k);
    const look = (t: typeof target, f: number) => {
      if (eyes) turnEyes(doc, meta, t, f, jump);
      if (head)
        lookAtObject(doc, meta.id, t?.id ?? null, {
          frame: f + (eyes ? late : 0),
          blend_frames: turn,
          ...(t?.bone ? { subtarget: t.bone } : {}),
          ...(typeof head === 'number' ? { share: head } : {}),
        });
    };
    // (where the hands are on the head as the body has it, before this look turns it)
    const held =
      head && o.steady !== false
        ? handsOnHead(doc, meta.id, Math.round(o.from), (o.to ?? Infinity) + turn)
        : [];
    look(target, o.from);
    if (o.to !== undefined) look(null, o.to);
    steadyHead(doc, meta.id, held);
    // the lids drop for a moment while head and eyes go far
    if (o.blink ?? (eyes && !!head)) {
      const frames = [o.from + jump, ...(o.to !== undefined ? [o.to + jump] : [])].map((f) => Math.round(f));
      warnings.push(...blinkFace(doc, meta.id, frames).warnings);
    }
    return { meta, target: target ? doc.getObject(target.id)! : null, warnings };
  });
}

// ------------------------------------------------------------------ idling

export interface IdleOptions {
  from: number;
  to: number;
  seed?: number;
  /** Blinks a minute. */
  blinks?: number;
  darts?: number;
  breath?: number;
  /** How much body and head sway, 1 = usual; 0 leaves them alone. */
  sway?: number;
}

/** A seed from a name, so that two people do not blink together. */
function seedOf(name: string): number {
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = (Math.imul(h, 33) ^ name.charCodeAt(i)) >>> 0;
  return h % 1_000_000;
}

/** Whether a modifier is one of the sways of an idle over the range. */
const isSway = (m: FModifierData, a: number, b: number): boolean =>
  m.type === 'NOISE' &&
  m.params.depth === 0 &&
  m.params.use_restricted_range === true &&
  Number(m.params.frame_start) < b &&
  Number(m.params.frame_end) > a;

/** The turns of a standing body that sways: degrees at the most, seconds between turns. */
const SWAY: readonly (readonly [bone: string, axis: number, degrees: number, seconds: number])[] = [
  ['spine', 0, 1.1, 1.9],
  ['spine', 2, 1.6, 2.6],
  ['chest', 1, 1.6, 2.3],
  ['neck', 0, 1.6, 1.4],
  ['head', 0, 2.6, 1.2],
  ['head', 1, 3.4, 1.7],
  ['head', 2, 2.2, 2.1],
  ['shoulder.L', 0, 1, 2.2],
  ['shoulder.R', 0, 1, 2.5],
];

/** Keeps a character alive over some frames: blinks, darts of the eyes, breath, small shifts of head and body. */
export function idleFace(doc: SceneDoc, character: string, o: IdleOptions) {
  if (!(o.to > o.from))
    throw new OperatorError(`'to' (${o.to}) must lie after 'from' (${o.from})`, 'INVALID_PARAMS');
  const { fps } = doc.getScene();
  const [from, to] = [Math.round(o.from), Math.round(o.to)];
  const seed = o.seed ?? seedOf(requireFigure(doc, character).meta.name);
  return doc.transact(() => {
    const r = act(
      doc,
      character,
      [
        {
          type: 'idle',
          frame: from,
          end: to,
          seed,
          fps,
          blinks: o.blinks ?? 15,
          darts: o.darts ?? 1,
          breath: o.breath ?? 1,
        },
      ],
      (e) => e.type === 'idle' && idleRange(e)[0] < to && eventEnd(e) > from,
    );
    const { meta } = r;
    const sway = o.sway ?? 1;
    const fade = Math.min(Math.round(fps / 2), (to - from) / 3);
    const obj = doc.getObject(meta.id)!;
    let swaying = 0;
    for (const [bone, axis, degrees, seconds] of SWAY) {
      const pb = obj.pose.bones[bone];
      if (!pb) continue;
      const target: CurveTarget = {
        target_type: 'object',
        target_id: meta.id,
        path: bonePath(bone, 'rotation_euler'),
        index: axis,
      };
      const have = doc.getFCurve(fcurveKey(target));
      const others = (have?.modifiers ?? []).filter((m) => !isSway(m, from, to));
      const mods =
        sway > 0
          ? shakeModifiers(
              'alive',
              // the modifier moves a value by half its strength at the most, usually by a seventh
              { strength: 3.2 * degrees * DEG * sway, seconds, depth: 0 },
              { fps, range: [from, to], fadeIn: fade, fadeOut: fade, speed: 1 },
              `${meta.name}:${bone}:${axis}`,
              seed,
            )
          : [];
      const all = [...others, ...mods];
      if (!have && !all.length) continue;
      if (have && all.length === (have.modifiers?.length ?? 0) && !mods.length) continue;
      const { modifiers: _was, ...rest } = have ?? {
        ...createFCurve(target),
        keyframes: [{ frame: from, value: pb.rotation_euler[axis], interpolation: 'BEZIER' as const }],
      };
      doc.setFCurve({ ...rest, ...(all.length ? { modifiers: all } : {}) });
      if (mods.length) swaying++;
    }
    return { ...r, seed, swaying };
  });
}

/** Gives a character's face its events at other frames, after the curves of the whole scene were moved. */
export function moveFaceEvents(
  doc: SceneDoc,
  character: string,
  events: readonly FaceEvent[],
  made: readonly string[],
): string[] {
  const { meta, shape } = requireFigure(doc, character);
  return moveFace(doc, meta, shape.skeleton.face, events, made);
}
