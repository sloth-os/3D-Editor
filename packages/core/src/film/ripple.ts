import { changeSavedCuts, savedCameraMarks } from './other-cuts';
import { evaluateFCurve, keyframeHandle } from '../anim/fcurve';
import { keyIndexAt, mapKeyTimes, SAME_KEY_FRAMES, settleHandles } from '../anim/keys';
import { stripMark } from '../audio/picture/design';
import { moveFaceEvents } from '../character/face-actions';
import { faceCurveKeys, faceEvents, madeFaceCurves } from '../character/face-curves';
import type { FaceEvent } from '../character/face-track';
import { deleteSceneRanges, insertSceneTime, type FrameRange } from '../desk/brief/timeline';
import { getShots } from '../desk/shots';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type {
  FCurve,
  FilmSceneInfo,
  GroundState,
  ObjectData,
  ShotData,
  ShotFilmData,
  StripData,
} from '../doc/types';
import { frameInput } from '../eval/frame-input';
import { movedFixes } from '../clips/fixes';
import { sweepSurfaces } from '../clips/surfaces';
import { movedPins } from '../clips/pins';
import { swarmOf } from '../fx/swarm';
import { emitterSettingsOf } from '../fx/tracks';
import { OperatorError } from '../operators/context';
import { cameraMark, markCamera, marksStand, movedMarks, placedByProgram } from './camera-mark';
import { layMarksAgain } from './camera-marks';
import { followsAction } from './cut';
import { movedDirections, sceneBeginnings } from './direction-times';
import { markActing, outdatedActing } from './perform';
import { doneInSpan, sceneSpan } from './scene-keys';
import { keepApproved } from './settled';
import { filmStrips, filmTimeline, layFilm, filmCut, type FilmShot, type FilmTimeline } from './timeline';

/*
 * A shot gets longer or shorter, and everything after it moves along: in the scene's own time (desk/brief/timeline.ts:
 * curves, shots, clips, bodies) and in all a film keeps besides: faces, effects, places, acting, lines, sounds,
 * markers, notes.
 *
 * Time is put in or taken out where nobody moves and nobody speaks (stillness below), so that a hold gets longer or
 * shorter and a movement keeps its pace. What moves through the whole shot (its camera, a walk, a mill) has no such
 * place: its keys are spread over the new length instead.
 */

/** How far something goes from one frame to the next before it is seen to move: metres, radians, shares. */
const STEPS: readonly [RegExp, number][] = [
  [/location$/, 0.003],
  [/rotation_euler$/, 0.006],
  [/scale$/, 0.004],
  [/\.influence$/, 0.03],
];
const stepOf = (path: string): number => STEPS.find(([re]) => re.test(path))?.[1] ?? 0;

/** What moves in this share of a shot's frames, and never stands longer than this share, moves all through it. */
const THROUGH = 0.8;
const PAUSE = 0.12;
/** Frames that are left of a hold time is taken out of. */
const BREATH = 5;
/** The shortest a shot gets (scene frames). */
const LEAST = 4;

/** Where time can go in or out of a shot. */
export interface ShotStillness {
  from: number;
  to: number;
  /** For each frame of the shot: how much moves up to the next one (below 1: nothing that is seen). */
  moves: number[];
  /** Whether somebody says a line at that frame. */
  said: boolean[];
  /** Objects that move all through the shot, by id; those of its camera are always among them when it moves. */
  through: Map<string, string>;
  /** The lines said in it. */
  lines: { from: number; to: number; text: string }[];
}

/** What a data block of a camera is keyed by: its object. */
const cameraData = (doc: SceneDoc, shot: ShotData): string | null =>
  (shot.camera && doc.getObject(shot.camera)?.data) || null;

const FOLLOWS = new Set(['tracking_follow', 'steadicam_walk']);

/** Who an object moves with: the armature or the topmost keyed thing it hangs from is one body with it. */
function bodyOf(doc: SceneDoc, id: string): string {
  let o = doc.getObject(id);
  for (let n = 0; o?.parent && n < 32; n++) {
    const up: ObjectData | null = doc.getObject(o.parent);
    if (!up) break;
    if (up.type === 'ARMATURE') return up.id;
    o = up;
  }
  return id;
}

/** Scene frames of the lines heard in a shot. */
function linesIn(doc: SceneDoc, film: FilmTimeline, shot: ShotData): ShotStillness['lines'] {
  const at = film.shots.find((s) => s.shot.id === shot.id);
  const out: ShotStillness['lines'] = [];
  for (const o of doc.listObjects())
    if (o.type === 'ARMATURE')
      for (const e of faceEvents(o))
        if (e.type === 'speech' && e.end >= shot.frame_start && e.frame <= shot.frame_end)
          out.push({
            from: e.frame,
            to: e.end,
            text: (e.sound && doc.getSound(e.sound)?.speech?.text) || '',
          });
  if (at) {
    for (const s of filmStrips(doc, film)) {
      const speech = s.strip.sound ? doc.getSound(s.strip.sound)?.speech : null;
      if (!speech || s.start >= at.start + at.length || s.start + s.length <= at.start) continue;
      const frame = (f: number) => shot.frame_start + (f - at.start) * at.speed;
      out.push({ from: frame(s.start), to: frame(s.start + s.length), text: speech.text });
    }
  }
  if (!out.length)
    for (const l of doc.getShotFilm(shot.id).plan?.lines ?? [])
      out.push({ from: shot.frame_start + l.frame, to: shot.frame_start + l.frame + l.length, text: l.text });
  return out;
}

/**
 * Looks at a shot for the places where it can get longer or shorter without anybody seeing it. What those of `but` do
 * counts for nothing: it is to be made anew.
 */
export function shotStillness(
  doc: SceneDoc,
  shot: ShotData,
  film = filmTimeline(doc),
  but: ReadonlySet<string> = new Set(),
): ShotStillness {
  const [from, to] = [shot.frame_start, shot.frame_end];
  const n = to - from + 1;
  const byBody = new Map<string, Float64Array>();
  const bodies = new Map<string, string>();
  const body = (id: string): string => {
    let b = bodies.get(id);
    if (b === undefined) bodies.set(id, (b = bodyOf(doc, id)));
    return b;
  };
  const clips = new Set<string>();
  const own = (id: string) => {
    let a = byBody.get(id);
    if (!a) byBody.set(id, (a = new Float64Array(n)));
    return a;
  };
  const add = (a: Float64Array, f: number, v: number) => {
    const i = f - from;
    if (i >= 0 && i < n && v > a[i]) a[i] = v;
  };
  const cams = new Set(getShots(doc).flatMap((s) => (s.camera ? [s.camera, cameraData(doc, s) ?? ''] : [])));
  const faces = new Map<string, Set<string>>();
  for (const c of doc.listFCurves()) {
    if (c.mute || c.target_type !== 'object') continue;
    const step = stepOf(c.path);
    if (!step || !c.keyframes.length || (cams.has(c.target_id) && c.target_id !== shot.camera)) continue;
    let face = faces.get(c.target_id);
    if (!face) faces.set(c.target_id, (face = faceCurveKeys(doc, c.target_id)));
    if (face.has(fcurveKey(c))) continue;
    const a = own(body(c.target_id));
    movesOf(c, from, to, (f, v) => add(a, f, v / step));
  }
  for (const o of doc.listObjects()) {
    for (const t of o.nla_tracks ?? [])
      for (const s of t.strips)
        if (!t.mute && !s.mute && s.frame_start <= to && s.frame_end >= from) {
          clips.add(body(o.id));
          for (let f = Math.max(from, Math.floor(s.frame_start)); f < Math.min(to + 1, s.frame_end); f++)
            add(own(body(o.id)), f, 2);
        }
    const way = swarmOf(o)?.points ?? [];
    way.forEach((p, i) => {
      const next = way[i + 1];
      if (next)
        for (
          let f = Math.max(from, Math.floor(p.until ?? p.frame));
          f < Math.min(to + 1, next.frame + next.after);
          f++
        )
          add(own(o.id), f, 2);
    });
  }
  const through = new Map<string, string>();
  const moves = new Array<number>(n).fill(0);
  const follows = !!shot.move && FOLLOWS.has(shot.move);
  for (const [id, a] of byBody) {
    const camera = id === shot.camera;
    const all = !clips.has(id) && (camera ? !follows && a.some((v) => v > 0.05) : movesThrough(a));
    if (all) through.set(id, doc.getObject(id)?.name ?? id);
    else if (!camera && !but.has(id)) for (let i = 0; i < n; i++) moves[i] = Math.max(moves[i], a[i]);
  }
  // a camera that goes with somebody does as they do
  if (follows && shot.camera && [...through.keys()].some((id) => doc.getObject(id)?.type === 'ARMATURE'))
    through.set(shot.camera, doc.getObject(shot.camera)?.name ?? '');
  const lines = linesIn(doc, film, shot);
  const said = Array.from({ length: n }, (_x, i) =>
    lines.some((l) => from + i >= l.from && from + i < l.to - 1),
  );
  return { from, to, moves, said, through, lines };
}

/** Tells how far a curve goes from each frame to the next, where it goes at all. */
function movesOf(c: FCurve, from: number, to: number, tell: (frame: number, by: number) => void): void {
  const keys = [...c.keyframes].sort((a, b) => a.frame - b.frame);
  const plain = { keyframes: keys, extrapolation: c.extrapolation, modifiers: [] };
  const beyond = c.extrapolation !== 'CONSTANT' && keys.length > 1;
  const spans: [number, number][] = beyond ? [[from, to]] : [];
  if (!beyond)
    for (let i = 0; i + 1 < keys.length; i++) {
      const [a, b] = [keys[i], keys[i + 1]];
      if (b.frame <= from || a.frame >= to + 1 || a.interpolation === 'CONSTANT') continue;
      const flat = a.interpolation === 'LINEAR' || (!a.handle_right && !b.handle_left);
      if (flat && Math.abs(a.value - b.value) < 1e-9) continue;
      spans.push([Math.max(from, Math.floor(a.frame)), Math.min(to + 1, Math.ceil(b.frame))]);
    }
  for (const [a, b] of spans) {
    let v = evaluateFCurve(plain, a, keys) ?? 0;
    for (let f = a; f < b; f++) {
      const w = evaluateFCurve(plain, f + 1, keys) ?? 0;
      if (w !== v) tell(f, Math.abs(w - v));
      v = w;
    }
  }
}

/** Whether something moves all through a shot, with no pause worth the name. */
function movesThrough(a: Float64Array): boolean {
  let some = 0;
  let still = 0;
  let longest = 0;
  for (const v of a) {
    if (v >= 1) some++;
    still = v >= 1 ? 0 : still + 1;
    longest = Math.max(longest, still);
  }
  return some >= THROUGH * a.length && longest <= Math.max(3, PAUSE * a.length);
}

/** Runs of frames of a shot in which nothing moves and nobody speaks, as places in it. */
function stillRuns(s: ShotStillness): [number, number][] {
  const out: [number, number][] = [];
  s.moves.forEach((v, i) => {
    if (v >= 1 || s.said[i]) return;
    const last = out.at(-1);
    if (last && last[1] === i - 1) last[1] = i;
    else out.push([i, i]);
  });
  return out;
}

/** The frame time goes in after: in the longest hold, the later one of equals; null: a line is said all through it. */
export function whereToWait(s: ShotStillness): { after: number; still: boolean } | null {
  const last = s.to - s.from - 1;
  if (last < 0) return { after: s.from, still: true };
  const runs = stillRuns(s)
    .map(([a, b]): [number, number] => [a, Math.min(b, last)])
    .filter(([a, b]) => b >= a);
  if (runs.length) {
    const best = runs.reduce((a, b) => (b[1] - b[0] >= a[1] - a[0] ? b : a));
    // in the later part of it: what somebody has just done is seen first
    return { after: s.from + Math.round(best[0] + 0.7 * (best[1] - best[0])), still: true };
  }
  let after = -1;
  for (let i = 0; i <= last; i++) if (!s.said[i] && (after < 0 || s.moves[i] <= s.moves[after])) after = i;
  return after < 0 ? null : { after: s.from + after, still: false };
}

/**
 * The frame time goes in after within a stretch of a shot, whatever is said there: the first one in which nothing moves
 * (`last`: the last one), else the one with the least movement.
 */
export function whereStill(s: ShotStillness, from: number, to: number, last = false): number {
  const a = Math.max(0, Math.min(from, s.to - 1) - s.from);
  const b = Math.max(a, Math.min(to, s.to - 1) - s.from);
  let best = last ? b : a;
  for (let i = best; i >= a && i <= b; i += last ? -1 : 1) {
    if (s.moves[i] < 1) return s.from + i;
    if (s.moves[i] < s.moves[best]) best = i;
  }
  return s.from + best;
}

/**
 * Up to `by` frames to take out of a stretch of a shot in which nothing moves, from its end, whatever is said there but
 * the lines of `others`.
 */
export function stillFrames(
  s: ShotStillness,
  from: number,
  to: number,
  by: number,
  others: readonly { from: number; to: number }[] = [],
): FrameRange[] {
  const out: FrameRange[] = [];
  let left = Math.min(by, s.to - s.from + 1 - LEAST);
  for (let f = Math.min(to, s.to); f >= Math.max(from, s.from) && left > 0; f--) {
    if (s.moves[f - s.from] >= 1 || others.some((l) => f >= l.from && f < l.to)) continue;
    const next = out[0];
    if (next && next.from === f + 1) next.from--;
    else out.unshift({ from: f, to: f });
    left--;
  }
  return out;
}

/** The frames to take out of a shot so that it is `by` shorter; `moving`: some of them had movement. */
export function whatToCut(
  s: ShotStillness,
  by: number,
): { ranges: FrameRange[]; frames: number; moving: boolean } {
  const n = s.to - s.from + 1;
  let left = Math.min(by, n - Math.min(n, LEAST));
  const cut = new Set<number>();
  // the breath after a movement stays; at the very end of the shot the picture is cut anyway
  for (const [a, b] of stillRuns(s).reverse()) {
    const spare = Math.max(0, b - a + 1 - BREATH);
    for (let i = b; i > b - spare && left > 0; i--, left--) cut.add(i);
  }
  let moving = false;
  const edge = (from: number, step: number) => {
    for (let i = from; i >= 0 && i < n && left > 0; i += step) {
      if (cut.has(i)) continue;
      if (s.said[i]) break;
      cut.add(i);
      if (s.moves[i] >= 1) moving = true;
      left--;
    }
  };
  edge(n - 1, -1);
  edge(0, 1);
  const ranges: FrameRange[] = [];
  for (const i of [...cut].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last && last.to === s.from + i - 1) last.to++;
    else ranges.push({ from: s.from + i, to: s.from + i });
  }
  return { ranges, frames: cut.size, moving };
}

/** Frames that come into the scene's time after one of its frames, or go out of it. */
export type TimeEdit = { after: number; delta: number } | { cut: readonly FrameRange[] };

/** Where frames go in an edit: `start` for the first frame of something, `end` for its last. */
function frameMap(e: TimeEdit): { start: (f: number) => number; end: (f: number) => number } {
  if ('after' in e) {
    const move = (f: number) => (f > e.after + 1e-6 ? f + e.delta : f);
    return { start: move, end: move };
  }
  const less = (f: number, more: number) =>
    e.cut.reduce((v, r) => v - Math.min(r.to - r.from + 1, Math.max(0, f - r.from + more)), f);
  return {
    start: (f) => less(f, 0),
    end: (f) => (e.cut.some((r) => f >= r.from && f <= r.to) ? less(f, 1) : less(f, 0)),
  };
}

/** An event of a face at its frames after the edit; null: it was in frames that are gone. */
function movedEvent(e: FaceEvent, map: ReturnType<typeof frameMap>): FaceEvent | null {
  const frame = map.start(e.frame);
  switch (e.type) {
    case 'speech': {
      // a voice keeps its flow, also when its picture is given time meanwhile: so does the mouth
      const by = frame - e.frame;
      const cues = e.cues.map(([f, v, s]): [number, number, number] => [f + by, v, s]);
      return { ...e, frame, end: e.end + by, cues };
    }
    case 'idle': {
      const cut = e.cut && ([map.start(e.cut[0]), map.end(e.cut[1])] as [number, number]);
      if (map.end(e.end) <= frame || (cut && cut[1] < cut[0])) return null;
      return { ...e, frame, end: map.end(e.end), ...(cut ? { cut } : {}) };
    }
    case 'expression': {
      if (e.hold === null) return { ...e, frame };
      const held = map.end(e.frame + e.in + e.hold) - map.start(e.frame + e.in);
      return { ...e, frame, hold: Math.max(0, held) };
    }
    default:
      return map.end(e.frame) < frame ? null : { ...e, frame };
  }
}

/** Fields of effects and modifiers that are scene frames, by the type of the modifier. */
const FRAMES_OF: Readonly<Record<string, readonly string[]>> = {
  CLOTH: ['start'],
  BUILD: ['frame_start'],
  THROWN_WATER: ['frame', 'end'],
  TEARS: ['frame', 'end'],
};

/** What a film keeps in its objects by scene frames: effects, cloth, swarms, pins, corrections. */
export function movedObject(o: ObjectData, move: (f: number) => number): Partial<ObjectData> | null {
  const patch: Partial<ObjectData> = {};
  const swarm = swarmOf(o);
  if (swarm) {
    const at = (f: number | null) => (f === null ? null : move(f));
    const points = swarm.points.map((p) => ({
      ...p,
      frame: move(p.frame),
      until: at(p.until),
      wake: at(p.wake),
    }));
    if (JSON.stringify(points) !== JSON.stringify(swarm.points)) patch.swarm = { ...o.swarm, points };
  }
  if (o.pose?.pins?.length) {
    const pins = movedPins(o.pose.pins, move);
    if (pins.length < o.pose.pins.length || pins.some((p, i) => p !== o.pose.pins![i])) {
      const { pins: _old, ...pose } = o.pose;
      patch.pose = pins.length ? { ...pose, pins } : pose;
    }
  }
  if (o.pose?.fixes?.length) {
    const fixes = movedFixes(o.pose.fixes, move);
    if (fixes.length < o.pose.fixes.length || fixes.some((f, i) => f !== o.pose.fixes![i])) {
      const { fixes: _old, ...pose } = patch.pose ?? o.pose;
      patch.pose = fixes.length ? { ...pose, fixes } : pose;
    }
  }
  const modifiers = o.modifiers.map((m) => {
    const p = m.params as Record<string, unknown>;
    const moved = (FRAMES_OF[m.type] ?? []).filter(
      (k) => typeof p[k] === 'number' && move(p[k] as number) !== p[k],
    );
    return moved.length
      ? { ...m, params: { ...p, ...Object.fromEntries(moved.map((k) => [k, move(p[k] as number)])) } }
      : m;
  });
  if (modifiers.some((m, i) => m !== o.modifiers[i])) patch.modifiers = modifiers;
  const systems = (o.particle_systems ?? []).map((s) => {
    if (s.type !== 'EMITTER') return s;
    const now = emitterSettingsOf(s).settings;
    const change: Record<string, unknown> = {};
    for (const k of ['frame_start', 'frame_end'] as const) {
      const f = now[k];
      if (f !== null && move(f) !== f) change[k] = move(f);
    }
    if (now.bursts.some((b) => move(b.frame) !== b.frame))
      change.bursts = now.bursts.map((b) => ({ ...b, frame: move(b.frame) }));
    return Object.keys(change).length ? { ...s, emitter: { ...s.emitter, ...change } } : s;
  });
  if (systems.some((s, i) => s !== o.particle_systems[i])) patch.particle_systems = systems;
  return Object.keys(patch).length ? patch : null;
}

/** What the film adds to a shot, its beginning at `was`, after the edit. */
function movedShotFilm(
  film: ShotFilmData,
  was: ShotData,
  now: ShotData,
  map: ReturnType<typeof frameMap>,
): Partial<ShotFilmData> {
  const patch: Partial<ShotFilmData> = {};
  const { plan } = film;
  const speed = film.speed > 0 ? film.speed : 1;
  // what begins before its shot or goes on after it lies on that side as far from it as before
  const [first, last] = [was.frame_start, was.frame_end];
  const within = (f: number, to: (f: number) => number) =>
    f < first ? map.start(first) + f - first : f > last ? map.end(last) + f - last : to(f);
  const place = <T extends { frame: number; length: number }>(list: readonly T[]): T[] =>
    list.map((x) => {
      const a = within(first + x.frame, map.start) - now.frame_start;
      const b = within(first + x.frame + x.length - 1, map.end) - now.frame_start;
      return a === x.frame && b - a + 1 === x.length ? x : { ...x, frame: a, length: Math.max(1, b - a + 1) };
    });
  if (plan)
    patch.plan = { ...plan, lines: place(plan.lines), ...(plan.beats ? { beats: place(plan.beats) } : {}) };
  if (film.camera_marks)
    patch.camera_marks = movedMarks(
      film.camera_marks,
      (f) => map.start(was.frame_start + f) - now.frame_start,
    );
  if (film.plate) {
    // (the scene frame its first picture belongs to goes where that moment goes)
    const { from, step } = film.plate;
    const first = map.start(was.frame_start - from * step) - now.frame_start;
    if (first !== -from * step) patch.plate = { ...film.plate, from: -first / step };
  }
  if (film.notes.some((x) => x.frame !== null))
    patch.notes = film.notes.map((x) =>
      x.frame === null
        ? x
        : {
            ...x,
            frame: Math.round((map.start(was.frame_start + x.frame * speed) - now.frame_start) / speed),
          },
    );
  return patch;
}

/** Lays the marks of a shot's camera at the frames they have now; false: that cannot be done any more. */
function laidAnew(doc: SceneDoc, s: ShotData): boolean {
  try {
    layMarksAgain(doc, s, { words: false });
    return true;
  } catch (e) {
    if (e instanceof OperatorError) return false;
    throw e;
  }
}

/** When a place gets wet and dries, and when the first drop comes to its panes, after the edit. */
const movedGround = (g: GroundState, at: (frame: number) => number): GroundState => ({
  ...g,
  ...(g.keys ? { keys: g.keys.map((k) => ({ ...k, frame: at(k.frame) })) } : {}),
  ...(g.panes?.from === undefined ? {} : { panes: { ...g.panes, from: at(g.panes.from) } }),
  ...(g.prints && {
    prints: g.prints.map((t) => ({ ...t, steps: t.steps.map(([f, ...s]) => [at(f), ...s]) })),
  }),
});

/** The places and the acting of a scene after the edit. */
function movedScene(
  info: FilmSceneInfo,
  fps: number,
  map: ReturnType<typeof frameMap>,
  begins: { was?: number; now?: number; parted: boolean },
): FilmSceneInfo {
  const { staging, acting, directions } = info;
  const out = { ...info };
  const { was, now, parted } = begins;
  if (directions && was !== undefined && now !== undefined)
    out.directions = movedDirections(directions, was, now, fps, map, parted);
  if (staging) {
    const { start, frame } = staging;
    const at = (f: number | null) => (f === null ? null : map.start(f));
    const from = (s: number) =>
      start === null || s <= 0 ? s : (map.start(start + Math.round(s * fps)) - map.start(start)) / fps;
    out.staging = {
      ...staging,
      frame: at(frame),
      start: at(start),
      places: staging.places.map((p) => {
        const s = from(p.from);
        return Math.abs(s - p.from) * fps < 0.75 ? p : { ...p, from: s };
      }),
    };
  }
  const moved = <T extends { frame: number }>(list: readonly T[]): T[] =>
    list.map((t) => ({ ...t, frame: map.start(t.frame) }));
  const ground = info.world?.ground;
  if (ground) out.world = { ...info.world, ground: movedGround(ground, map.start) };
  if (acting?.touches || acting?.faults)
    out.acting = {
      ...acting,
      ...(acting.touches ? { touches: moved(acting.touches) } : {}),
      ...(acting.faults ? { faults: moved(acting.faults) } : {}),
    };
  return out;
}

/** What an edit of the scene's time did to a film. */
export interface RippleReport {
  /** Film frames the film got longer (negative: shorter). */
  film: number;
  /** Shots whose length changed. */
  shots: string[];
  strips: number;
  markers: number;
  /** What goes slower (above 1) or faster now, since it moves all through the shot. */
  spread: { name: string; by: number }[];
  /** Sounds made to the steps of a movement that has another length now. */
  sounds: string[];
  /** Music made for the film as it was. */
  music: string[];
  warnings: string[];
}

/**
 * Changes the scene's time, once or many times ({@link rippleFilm}), and keeps what is told by marks: whether what
 * the program made (acting, cameras, sounds) is still as it made it.
 */
export function keepingMarks<T>(doc: SceneDoc, change: () => T): T {
  const info = doc.getFilm();
  const outdated = new Set(outdatedActing(doc));
  const mine = new Map(
    Object.entries(info.scenes).map(([number, s]) => {
      const span = s.acting && sceneSpan(doc, number);
      return [
        number,
        new Set(
          span
            ? s.acting!.parts.flatMap((p) => (doneInSpan(doc, p.object, span) === p.mark ? p.object : []))
            : [],
        ),
      ];
    }),
  );
  const placed = getShots(doc)
    .filter((s) => placedByProgram(doc, s))
    .map((s) => s.id);
  /** Cameras that stand as their marks laid them, with the frames of their shots. */
  const marked = new Map(
    getShots(doc).flatMap((s) => (marksStand(doc, s) ? [[s.id, s.frame_end - s.frame_start] as const] : [])),
  );
  const aside = savedCameraMarks(doc);
  const out = keepingDesign(doc, change);
  for (const s of getShots(doc)) {
    if (placed.includes(s.id)) markCamera(doc, s);
    const { camera_marks } = doc.getShotFilm(s.id);
    if (!camera_marks || !marked.has(s.id)) continue;
    // it follows its people through the time that was put in or taken out; else it only came to other frames
    if (marked.get(s.id) !== s.frame_end - s.frame_start && laidAnew(doc, s)) continue;
    doc.updateShotFilm(s.id, { camera_marks: { ...camera_marks, made: cameraMark(doc, s.camera) ?? '' } });
  }
  markActing(doc, outdated, (number, parts) => {
    const span = sceneSpan(doc, number);
    const kept = mine.get(number);
    return span && kept?.size
      ? parts.map((p) => (kept.has(p.object) ? { ...p, mark: doneInSpan(doc, p.object, span) ?? '' } : p))
      : parts;
  });
  aside();
  return out;
}

/** Changes the cut and keeps what is told of designed sounds by marks: which of them are still as they were made. */
export function keepingDesign<T>(doc: SceneDoc, change: () => T): T {
  const strips = doc.getFilm().sound_design?.strips ?? [];
  const designed = new Set(
    strips.filter((d) => {
      const s = doc.getStrip(d.strip);
      return s && stripMark(s) === d.mark;
    }),
  );
  const out = change();
  const { sound_design } = doc.getFilm();
  if (designed.size && sound_design)
    doc.updateFilm({
      sound_design: {
        ...sound_design,
        strips: strips.map((d) =>
          designed.has(d) && doc.getStrip(d.strip) ? { ...d, mark: stripMark(doc.getStrip(d.strip)!) } : d,
        ),
      },
    });
  return out;
}

/**
 * Puts frames into the scene's time or takes them out, with everything a film has at frames: what comes later moves
 * along and stays as it was. `through`: objects whose keys within `shot` are spread over its new length instead.
 * To be called within {@link keepingMarks}.
 */
export function rippleFilm(
  doc: SceneDoc,
  edit: TimeEdit,
  spread?: { shot: string; through: ReadonlyMap<string, string> },
): RippleReport {
  const map = frameMap(edit);
  const { fps } = filmTimeline(doc);
  const before = filmTimeline(doc);
  const shotsWere = getShots(doc);
  const began = sceneBeginnings(doc);
  const info = doc.getFilm();
  const length = (from: number, to: number) => Math.round(to) - Math.round(from);
  keepApproved(
    doc,
    shotsWere
      .filter(
        (s) => length(map.start(s.frame_start), map.end(s.frame_end)) !== length(s.frame_start, s.frame_end),
      )
      .map((s) => s.id),
    'TIMING',
    'its length stays',
  );
  const faces = doc.listObjects().flatMap((o) => {
    const events = o.type === 'ARMATURE' ? faceEvents(o) : [];
    return events.length ? [{ id: o.id, events, made: madeFaceCurves(doc, o.id) }] : [];
  });
  const stretch = spread ? spreadCurves(doc, spread, map) : null;
  const beside = handlesBeside(doc, edit);

  const warnings =
    'after' in edit
      ? insertSceneTime(doc, edit.after, edit.delta, { noise: true })
      : deleteSceneRanges(doc, edit.cut, { noise: true });

  settleBeside(doc, beside, map.start);
  for (const c of stretch?.curves ?? []) {
    const modifiers = doc.getFCurve(fcurveKey(c))?.modifiers;
    doc.setFCurve({ ...c, ...(modifiers ? { modifiers } : {}) });
  }
  for (const f of faces)
    warnings.push(
      ...moveFaceEvents(
        doc,
        f.id,
        f.events.flatMap((e) => movedEvent(e, map) ?? []),
        f.made,
      ),
    );
  for (const o of doc.listObjects()) {
    const patch = movedObject(o, map.start);
    if (patch) doc.updateObject(o.id, patch);
    if (patch?.pose && o.pose.fixes) sweepSurfaces(doc, o.id);
  }
  for (const now of getShots(doc)) {
    const was = shotsWere.find((s) => s.id === now.id)!;
    if (was.frame_end === now.frame_end && was.frame_start === now.frame_start) continue;
    const patch = movedShotFilm(doc.getShotFilm(now.id), was, now, map);
    if (Object.keys(patch).length) doc.updateShotFilm(now.id, patch);
  }
  const begin = sceneBeginnings(doc);
  const scenes = Object.fromEntries(
    Object.entries(info.scenes).map(([n, s]) => [
      n,
      movedScene(s, fps, map, { was: began.get(n), now: begin.get(n), parted: 'after' in edit }),
    ]),
  );
  if (Object.values(info.scenes).some((s) => s.staging || s.acting || s.world?.ground || s.directions))
    doc.updateFilm({ scenes });
  const ground = doc.getWorld().ground;
  if (ground?.keys || ground?.panes) doc.updateWorld({ ground: movedGround(ground, map.start) });

  const after = layFilm(filmCut(doc));
  const strips = moveStrips(doc, before, after, map);
  const markers = moveMarkers(doc, before, after, map);
  changeSavedCuts(doc, (film) => void rippleFilm(film, edit));
  return {
    film: after.length - before.length,
    shots: after.shots
      .filter((s) => before.shots.find((x) => x.shot.id === s.shot.id)?.length !== s.length)
      .map((s) => s.shot.id),
    strips: strips.moved,
    markers,
    spread: stretch?.list ?? [],
    sounds: strips.sounds,
    music: strips.music,
    warnings: [...new Set(warnings)],
  };
}

/** A key beside an edit, and the handle it had on the side that looks away from it. */
interface BesideKey {
  curve: string;
  frame: number;
  left?: [number, number];
  right?: [number, number];
}

/**
 * The last key before every edit and the first one after it. An automatic handle goes by both neighbours of its key:
 * with time put in or taken out on one side the curve on the other, in the next shot, would be another one too.
 */
function handlesBeside(doc: SceneDoc, edit: TimeEdit): BesideKey[] {
  const spans = 'after' in edit ? [{ from: edit.after + 1, to: edit.after }] : edit.cut;
  const input = frameInput(doc);
  const out: BesideKey[] = [];
  for (const curves of input.curves.values())
    for (const c of curves) {
      const keys = input.keys(c);
      const curve = fcurveKey(c);
      for (const { from, to } of spans) {
        let next = keys.length;
        while (next > 0 && keys[next - 1]!.frame > to + SAME_KEY_FRAMES) next--;
        let last = next - 1;
        while (last >= 0 && keys[last]!.frame > from - 1 + SAME_KEY_FRAMES) last--;
        if (last > 0 && keys[last - 1]!.interpolation === 'BEZIER')
          out.push({ curve, frame: keys[last]!.frame, left: keyframeHandle(keys, last, 'left') });
        if (next < keys.length - 1 && keys[next]!.interpolation === 'BEZIER')
          out.push({ curve, frame: keys[next]!.frame, right: keyframeHandle(keys, next, 'right') });
      }
    }
  return out;
}

/** Writes those handles into the keys where the edit has changed them. */
function settleBeside(doc: SceneDoc, beside: readonly BesideKey[], map: (f: number) => number): void {
  for (const { curve, frame, left, right } of beside) {
    const c = doc.getFCurve(curve);
    const i = c ? keyIndexAt(c.keyframes, map(frame)) : -1;
    if (!c || i < 0) continue;
    const keyframes = settleHandles(c.keyframes, [i], () => ({
      ...(left ? { left } : {}),
      ...(right ? { right } : {}),
    }));
    if (keyframes[i] !== c.keyframes[i]) doc.setFCurve({ ...c, keyframes });
  }
}

/** The curves of what moves all through a shot, their keys in it spread over the length it gets. */
function spreadCurves(
  doc: SceneDoc,
  o: { shot: string; through: ReadonlyMap<string, string> },
  map: ReturnType<typeof frameMap>,
): { curves: FCurve[]; list: RippleReport['spread'] } {
  const shot = getShots(doc).find((s) => s.id === o.shot);
  if (!shot || !o.through.size) return { curves: [], list: [] };
  const [a, b] = [shot.frame_start, shot.frame_end];
  const end = map.end(b);
  if (b <= a || end <= map.start(a)) return { curves: [], list: [] };
  const by = (end - map.start(a)) / (b - a);
  // rounded in the shot alone: what comes before and after it keeps its curves to the last digit
  const inShot = (f: number) => Math.round((map.start(a) + (f - a) * by) * 1000) / 1000;
  const to = (f: number) =>
    f <= a ? map.start(f) : f < b ? inShot(f) : f < b + 1 ? end + f - b : map.start(f);
  const lens = cameraData(doc, shot);
  const curves: FCurve[] = [];
  for (const c of doc.listFCurves()) {
    const mine =
      c.target_type === 'object'
        ? o.through.has(bodyOf(doc, c.target_id))
        : c.target_id === lens && o.through.has(shot.camera!);
    if (!mine || !c.keyframes.some((k) => k.frame > a - 1 && k.frame < b + 1)) continue;
    // a face is made from its events, which wait like everybody who stands still
    if (c.target_type === 'object' && faceCurveKeys(doc, c.target_id).has(fcurveKey(c))) continue;
    const keyframes = mapKeyTimes(
      [...c.keyframes].sort((x, y) => x.frame - y.frame),
      to,
    ).filter((k, i, all) => !i || k.frame - all[i - 1].frame > SAME_KEY_FRAMES);
    curves.push({ ...c, keyframes });
  }
  const lasts = (b - a + 1 + (end - b) - (map.start(a) - a)) / (b - a + 1);
  return {
    curves,
    list: [...o.through.values()].map((name) => ({ name, by: Math.round(lasts * 100) / 100 })),
  };
}

/** Scene frames of a film frame within a shot. */
const inShot = (s: FilmShot, frame: number): number => s.shot.frame_start + (frame - s.start) * s.speed;

/** Whether a strip is a bed or a cover that lasts as long as the pictures it lies with. */
export const isBed = (strip: StripData): boolean =>
  strip.loop ||
  strip.bus === 'AMBIENCE' ||
  (strip.type !== 'SOUND' && strip.type !== 'TITLE' && strip.type !== 'SUBTITLE');

/** Where the moments of a cut are in the one it became when shots came into it or went out of it (film frames). */
export function filmFrameAfter(
  before: FilmTimeline,
  after: FilmTimeline,
  map: ReturnType<typeof frameMap> = { start: (f) => f, end: (f) => f },
): (frame: number) => number {
  const now = new Map(after.shots.map((s) => [s.shot.id, s]));
  const old = new Set(before.shots.map((s) => s.shot.id));
  const end = after.length - after.tail;
  /** A scene whose shots others came for, as it was and as it is. */
  const anew = (scene: string | null) => {
    const come = scene ? after.shots.filter((s) => s.film.scene === scene && !old.has(s.shot.id)) : [];
    if (!come.length) return null;
    const last = come[come.length - 1];
    return {
      was: before.shots.find((s) => s.film.scene === scene)!.start,
      from: come[0].start,
      to: last.start + last.length,
    };
  };
  return (frame) => {
    const s = before.shots.findLast((x) => x.start <= frame) ?? before.shots[0];
    if (!s) return frame;
    const into = frame - s.start;
    if (into < 0) return frame;
    const t = now.get(s.shot.id);
    if (!t) {
      const other = anew(s.film.scene);
      if (other && into < s.length) return Math.min(other.to - 1, other.from + frame - other.was);
      // a moment of a shot that is gone is where the next one begins
      const next = before.shots.slice(s.index + 1).find((x) => now.has(x.shot.id));
      if (next) {
        const begins = now.get(next.shot.id)!.start;
        return frame < next.start - next.gap ? begins - next.gap : begins - (next.start - frame);
      }
      return s.index === before.shots.length - 1 && into >= s.length ? end + into - s.length : end;
    }
    const played = s.length - s.hold;
    if (into >= played) return t.start + t.length - (s.length - into);
    return t.start + Math.round((map.start(inShot(s, frame)) - t.shot.frame_start) / t.speed);
  };
}

/**
 * After shots came into the cut or went out of it: what lies on the film by itself goes on with its moment, and what
 * lies under the whole scene lies under them too. `before`: the film as it was. Gives the names of music that was made
 * for it.
 */
export function followCut(doc: SceneDoc, before: FilmTimeline): string[] {
  const after = layFilm(filmCut(doc));
  const same = { start: (f: number) => f, end: (f: number) => f };
  const { music } = moveStrips(doc, before, after, same);
  moveMarkers(doc, before, after, same);
  return music;
}

/** Moves the strips: those about an action with it, others keep their distance from what they belong to. */
function moveStrips(
  doc: SceneDoc,
  before: FilmTimeline,
  after: FilmTimeline,
  map: ReturnType<typeof frameMap>,
): { moved: number; sounds: string[]; music: string[] } {
  const now = new Map(after.shots.map((s) => [s.shot.id, s]));
  const old = new Map(before.shots.map((s) => [s.shot.id, s]));
  /** The places of the old film that shots have come into, each as a stretch without length. */
  const came = after.shots.flatMap((s, i) => {
    if (old.has(s.shot.id)) return [];
    const next = after.shots.slice(i + 1).find((x) => old.has(x.shot.id));
    return [{ start: next ? old.get(next.shot.id)!.start : before.length, length: 0 }];
  });
  const goes = filmFrameAfter(before, after, map);
  const changed = before.shots.filter((s) => now.get(s.shot.id)?.length !== s.length);
  let moved = 0;
  const sounds: string[] = [];
  const music: string[] = [];
  for (const { strip, start, length } of filmStrips(doc, before, { muted: true })) {
    if (strip.lock) continue;
    const own = strip.shot ? before.shots.find((s) => s.shot.id === strip.shot) : undefined;
    const t = own && now.get(own.shot.id);
    if (own && !t) continue;
    const beside = own && t ? strip.frame_start >= own.length : false;
    const over = !own && strip.type !== 'SOUND';
    const withPicture = followsAction(strip) ? start >= (own?.start ?? 0) : beside || (over && start > 0);
    const patch: Partial<StripData> = {};
    if (withPicture) {
      const at = goes(start) - (t?.start ?? 0);
      if (at !== strip.frame_start) patch.frame_start = at;
    }
    const begins = (t?.start ?? 0) + (patch.frame_start ?? strip.frame_start);
    const last = start + length;
    const across = [...changed, ...came].filter((s) => start < s.start + s.length && last > s.start);
    if (across.length && Number.isFinite(length)) {
      const wholly = across.every((s) => start <= s.start && last >= s.start + s.length);
      const speech = strip.sound ? doc.getSound(strip.sound)?.speech : null;
      if (isBed(strip) && wholly && strip.frame_length > 0) {
        const more = Math.max(1, goes(last) - begins);
        if (more !== strip.frame_length) patch.frame_length = more;
        const shift = <T extends [number, number]>(list: readonly T[]) =>
          list.map(([f, v]): [number, number] => [goes(start + f) - begins, v]);
        if (strip.envelope.length) patch.envelope = shift(strip.envelope);
        if (strip.pan_curve?.length) patch.pan_curve = shift(strip.pan_curve);
      } else if (strip.type === 'SOUND' && strip.bus === 'MUSIC') music.push(strip.name);
      else if (
        strip.type === 'SOUND' &&
        !speech &&
        goes(last) - goes(start) !== Math.round(length) &&
        length > before.fps / 2
      )
        sounds.push(strip.name);
    }
    if (!Object.keys(patch).length) continue;
    doc.updateStrip(strip.id, patch);
    moved++;
  }
  return { moved, sounds, music };
}

/** Over which shots, in their order, each sound of the cut that lasts longer than one of them is heard. */
export function heardOver(
  doc: SceneDoc,
  film: FilmTimeline,
): Map<string, { strip: StripData; over: string }> {
  return new Map(
    filmStrips(doc, film, { muted: true }).flatMap(({ strip, start, length }) => {
      const over = film.shots.filter((s) => start < s.start + s.length && start + length > s.start);
      return strip.type === 'SOUND' && over.length > 1
        ? [[strip.id, { strip, over: over.map((s) => s.shot.id).join() }] as const]
        : [];
    }),
  );
}

function moveMarkers(
  doc: SceneDoc,
  before: FilmTimeline,
  after: FilmTimeline,
  map: ReturnType<typeof frameMap>,
): number {
  let n = 0;
  const goes = filmFrameAfter(before, after, map);
  for (const m of doc.listMarkers()) {
    let frame = m.frame;
    if (m.space === 'SCENE') frame = map.start(m.frame);
    else {
      const s = before.shots.findLast((x) => x.start <= m.frame);
      const t = s && after.shots.find((x) => x.shot.id === s.shot.id);
      if (s && t)
        frame =
          m.frame - s.start >= s.length
            ? t.start + t.length + (m.frame - s.start - s.length)
            : t.start + Math.round((map.start(inShot(s, m.frame)) - t.shot.frame_start) / t.speed);
      else if (s) frame = Math.max(0, goes(m.frame));
    }
    if (frame === m.frame) continue;
    doc.updateMarker(m.id, { frame });
    n++;
  }
  return n;
}

/** What a shot can give and take: scene frames nobody would miss, and whether time can come in at all. */
export function shotSlack(s: ShotStillness): { less: number; more: boolean } {
  const spare = stillRuns(s).reduce((n, [a, b]) => n + Math.max(0, b - a + 1 - BREATH), 0);
  return { less: Math.min(spare, Math.max(0, s.to - s.from + 1 - LEAST)), more: whereToWait(s) !== null };
}
