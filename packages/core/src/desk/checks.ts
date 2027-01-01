import type { Vec3 } from '../math/types';
import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData, ShotData } from '../doc/types';
import { sanitizeRigidBody, sanitizeRigidBodyWorld } from '../physics/settings';
import { findShotIndex, getDeskSettings, getShots, shotOutputFrames } from './shots';
import { DESK_PROPS } from './props';
import {
  DeskScene,
  boxCenter,
  deskNumber,
  deskProp,
  inPicture,
  projectPoint,
  v3flat,
  v3mul,
  v3norm,
  v3sub,
  type CameraView,
  type DeskSubject,
  type Projected,
} from './layout';
import { crossesLine, keptLinePoints, lineCarried, lineOfAction, lineOfShot, pairPoints } from './line';
import {
  TURNING_MOVES,
  finishCamera,
  inFrameSamples,
  lineSide,
  placeCamera,
  shotSamples,
  shotSpec,
  unframedSubjects,
} from './solver';
import { footingOn, isFilm } from '../sets/space';
import { BODY_FEET_M, bodyInside, heldToSet, hiddenBehind } from './stand';
import { frameExits } from './brief/words';
import { occlusionsThrough } from './moves';
import { RIDE_PREFIX } from './characters/rig';
import { tetherDetachments } from './physics/tether';
import { RIGID_BODY_BAKED_PROP, modelRootOf } from './physics/common';
import { isSimulatedBody } from './physics/bake';
import {
  WATER_LEVEL_M,
  WATER_TOUCH_M,
  WATER_UNDER_M,
  hasWater,
  inSpans,
  inWaterSpans,
  stillWater,
  waterAt,
  waterNear,
  type WaterHit,
  type WaterSurface,
} from './water';
import {
  alignLayoutToPlan,
  facingAgrees,
  layoutView,
  oppositeSides,
  planCheckOver,
  SAID_SIDE,
  shotCameraView,
  type ScreenFacing,
  type ShotLayoutEntry,
  type ShotView,
} from './plan';

/*
 * Continuity checks and rideo's blocking sentences (spec §7). The checks follow rideo's
 * blockingIssues (line_crossed, subject_out_of_frame, camera_inside, outside_set, plan_mismatch,
 * absent_in_frame, actors_overlap, screen_direction) on the evaluated scene, at each shot's first
 * frame unless said otherwise, and add the desk's own: missing_camera, jump_cut, empty_shot,
 * duration_clamped, physics_unbaked, shot_gap, subject_revealed (a subject a pan or a tilt brings
 * into the frame by its last frame), subject_hidden (a subject put away by a hide key
 * where the shot should show it), occluded_subject (a subject hidden behind an actor the shot
 * does not frame, the solver's own test), subjects_merged (two it frames, one in front of the
 * other in its picture), tether_detached (a kite's string left behind when
 * its anchor moved after desk.tether_fly keyed the flight), walks_on_water (an actor standing on
 * a lake as on solid ground), off_ground (an actor over or under the ground of a film's set) and
 * body_in_water (a prop the physics moves in water without floating: water.ts finds the water).
 * Objects put away by a hide key
 * (hide.ts) at a frame are nowhere in it: they leave no frame, stand nowhere and hide nothing. A
 * rider and the mount she sits on move as one: they make no line (line.ts) and cross the frame as
 * one. The blocking line and the moves sentence are rideo's, word for word, with the scene's object
 * names.
 */

export const DESK_ISSUE_CODES = [
  'line_crossed',
  'subject_out_of_frame',
  'camera_inside',
  'missing_camera',
  'plan_mismatch',
  'screen_direction',
  'jump_cut',
  'absent_in_frame',
  'subject_hidden',
  'subject_revealed',
  'occluded_subject',
  'tether_detached',
  'walks_on_water',
  'stands_inside',
  'subject_blocked',
  'off_ground',
  'body_in_water',
  'actors_overlap',
  'subjects_merged',
  'outside_set',
  'empty_shot',
  'duration_clamped',
  'physics_unbaked',
  'shot_gap',
] as const;
export type DeskIssueCode = (typeof DESK_ISSUE_CODES)[number];

export type DeskIssueSeverity = 'error' | 'warning' | 'info';

/** The severity of each issue code (spec §7). */
export const DESK_ISSUE_SEVERITY: Readonly<Record<DeskIssueCode, DeskIssueSeverity>> = {
  line_crossed: 'error',
  subject_out_of_frame: 'error',
  camera_inside: 'error',
  missing_camera: 'error',
  tether_detached: 'error',
  walks_on_water: 'error',
  stands_inside: 'error',
  subject_blocked: 'error',
  plan_mismatch: 'warning',
  screen_direction: 'warning',
  jump_cut: 'warning',
  absent_in_frame: 'warning',
  subject_hidden: 'warning',
  subject_revealed: 'warning',
  occluded_subject: 'warning',
  off_ground: 'warning',
  body_in_water: 'warning',
  actors_overlap: 'warning',
  subjects_merged: 'warning',
  outside_set: 'warning',
  empty_shot: 'warning',
  duration_clamped: 'warning',
  physics_unbaked: 'info',
  shot_gap: 'info',
};

export interface DeskIssue {
  code: DeskIssueCode;
  severity: DeskIssueSeverity;
  /** The shot's id (null: the whole scene). */
  shot: string | null;
  /** Object ids involved. */
  objects: string[];
  message: string;
}

/** What desk.check returns. */
export interface DeskCheckResult {
  issues: DeskIssue[];
  /** rideo's blocking sentence of each shot's first frame ('' when it has nothing to say). */
  lines: { shot: string; line: string }[];
  /** Each shot's layout at its first frame. */
  layouts: { shot: string; layout: ShotLayoutEntry[] }[];
  summary: string;
}

/** Two actors closer than this stand in the same place (rideo's OVERLAP_M). */
export const OVERLAP_M = 0.35;

/**
 * How much of the narrower of two figures' widths across the frame, and of the shorter one's height, one covers of the
 * other at one depth for the two to merge in the picture (subjects_merged).
 */
const MERGE_SHARE = 0.5;
/** How much further from the camera (m) one figure stands than another to stand behind it (subjects_merged). */
const MERGE_DEPTH_M = 0.5;
/** How far either side of its chest a figure stands across the frame (share of its height): its shoulders and arms. */
const MERGE_HALF_WIDTH = 0.13;
/** How far over its head point a figure's crown is (share of its height). */
const MERGE_CROWN = 0.06;
/**
 * The gap across the frame (share of the narrower figure's width) under which one figure behind another merges with
 * it; and the gap a move to part two merged figures leaves.
 */
const MERGE_GAP_SHARE = 0.25;
const PART_GAP_SHARE = 1;
/** A cut between two shots of the same subjects is a jump cut when the camera turns less than this (degrees) … */
export const JUMP_CUT_DEG = 30;
/** … and the subjects keep their size on screen within this ratio. */
export const JUMP_CUT_SIZE_RATIO = 0.7;

const MAX_MESSAGE = 500;

// ---------------------------------------------------------------- sentences

const WHERE: Readonly<Record<ShotLayoutEntry['side'], string>> = {
  left: 'left of frame',
  centre: 'in the centre',
  right: 'right of frame',
};

function facingWords(c: ShotLayoutEntry): string {
  if (c.turn) return `turned three-quarters to the ${c.turn}`;
  switch (c.facing) {
    case 'camera':
      return 'facing the camera';
    case 'away':
      return 'with their back to the camera';
    default:
      return `facing ${c.facing}`;
  }
}

/** A head's way on screen as the blocking line says it: "to the camera", "three-quarters to the left", "away …". */
function headWay(h: ScreenFacing): string {
  if (h.turn) return `three-quarters to the ${h.turn}`;
  switch (h.facing) {
    case 'camera':
      return 'to the camera';
    case 'away':
      return 'away from the camera';
    default:
      return `to the ${h.facing}`;
  }
}

function listOf(items: string[]): string {
  return items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/**
 * rideo's blocking line of a view: where everyone (the actors) stands and faces, what is behind them
 * and where the light comes from; '' without actors in frame and landmarks behind.
 */
export function describeView(view: ShotView | null): string {
  if (!view) return '';
  const parts: string[] = [];
  const actors = view.subjects.filter((c) => c.actor);
  const people = actors.filter((c) => c.in_frame);
  const said = people.map(
    (c) =>
      `${c.name} is ${WHERE[c.side]}${c.depth_label ? ` in the ${c.depth_label}` : ''}, ${facingWords(c)}` +
      (c.head ? `, the head turned ${headWay(c.head)}` : ''),
  );
  const edges = actors.filter((c) => c.edge).map((c) => `${c.name}'s shoulder in the ${c.edge} foreground`);
  if (said.length) parts.push(`Blocking: ${said.join('; ')}${edges.length ? `, ${listOf(edges)}` : ''}.`);
  if (view.behind.length)
    parts.push(`Behind ${people.length ? 'them' : 'the frame'}: ${listOf(view.behind)}.`);
  if (!parts.length) return '';
  const source = view.interior ? 'the key light' : 'the sun';
  const light =
    view.light === 'behind'
      ? `${source} is behind the camera${view.light_side ? `, on the ${view.light_side}` : ''}`
      : view.light === 'ahead'
        ? `${source} is ahead of the camera, behind the scene`
        : `${source} comes from the ${view.light}`;
  parts.push(`Light: ${light}.`);
  return parts.join(' ');
}

/** rideo's moves sentence of a view: "Ada walks from left of frame to the centre." ('' when nobody moves). */
export function describeMoves(view: ShotView | null): string {
  if (!view) return '';
  const moves = view.subjects
    .filter((c) => c.actor && c.in_frame && (c.to || c.head_to))
    .flatMap((c) => {
      const to = c.to;
      const walk = !to
        ? null
        : to.toward
          ? `${c.name} walks ${to.toward === 'camera' ? 'towards' : 'away from'} the camera.`
          : to.side === c.side
            ? null
            : `${c.name} walks from ${WHERE[c.side]} to ${to.side === 'centre' ? 'the centre' : WHERE[to.side]}.`;
      const head = c.head_to ? `${c.name}'s head turns ${headWay(c.head_to)}.` : null;
      return [walk, head];
    })
    .filter((m): m is string => !!m);
  return moves.join(' ');
}

/**
 * The view of a shot at `frame` in the plan's words (rideo's blockingView lines: a subject a little
 * off centre on its planned side is said to be there).
 */
function plannedView(scene: DeskScene, shot: ShotData, frame: number): ShotView | null {
  const view = layoutView(scene, shot, frame, shotCameraView(scene, shot, frame));
  return view && { ...view, subjects: alignLayoutToPlan(view.subjects, shot.layout) };
}

/**
 * rideo's blocking sentence for the shot at `frame`, e.g. "Blocking: Ada is left of frame in the
 * foreground, facing right; Ben is right of frame, facing the camera. Behind them: the lake.
 * Light: the sun is behind the camera, on the left." ('' without a camera or anything to say).
 */
export function blockingLine(
  doc: SceneDoc,
  shot: ShotData,
  frame: number,
  scene = new DeskScene(doc),
): string {
  return describeView(plannedView(scene, shot, frame));
}

/** rideo's moves sentence for the shot (its first frame to its last), e.g. "Ada walks from left of frame to the centre." */
export function blockingMoves(doc: SceneDoc, shot: ShotData, scene = new DeskScene(doc)): string {
  return describeMoves(plannedView(scene, shot, shot.frame_start));
}

// ---------------------------------------------------------------- checks

const shotLabel = (s: ShotData): string => `'${s.name}'`;

/** 'frame 3' or 'frames 3, 25, 48'. */
const framesWord = (frames: readonly number[]): string =>
  `frame${frames.length > 1 ? 's' : ''} ${frames.join(', ')}`;

/** The most frames of a shot tether_detached samples (about four a second, fewer in long shots). */
const DETACH_SAMPLES = 48;

/** The frames of a shot where tether_detached looks for strings left behind by their anchor. */
function detachSamples(s: ShotData, fps: number): number[] {
  const span = s.frame_end - s.frame_start;
  const step = Math.max(1, Math.round(fps / 4), Math.ceil(span / (DETACH_SAMPLES - 1)));
  const frames: number[] = [];
  for (let f = s.frame_start; f < s.frame_end; f += step) frames.push(f);
  frames.push(s.frame_end);
  return frames;
}

function issue(code: DeskIssueCode, shot: string | null, objects: string[], message: string): DeskIssue {
  return {
    code,
    severity: DESK_ISSUE_SEVERITY[code],
    shot,
    objects: [...new Set(objects)],
    message: message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE - 1)}…` : message,
  };
}

/** Horizontal angle (degrees) between two floor directions. */
function angleBetween(a: Readonly<Vec3>, b: Readonly<Vec3>): number {
  const la = Math.hypot(a[0], a[1]);
  const lb = Math.hypot(b[0], b[1]);
  if (la < 1e-9 || lb < 1e-9) return 0;
  const c = (a[0] * b[0] + a[1] * b[1]) / (la * lb);
  return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
}

/** The subjects' screen height (share of the frame's height) through `view` at `frame`: the tallest. */
function screenSize(scene: DeskScene, view: CameraView, subjects: readonly string[], frame: number): number {
  let size = 0;
  for (const id of subjects) {
    const s = scene.subject(id, frame);
    if (!s || s.hidden) continue;
    const top = projectPoint(view, s.head);
    const bottom = projectPoint(view, s.feet);
    if (Number.isFinite(top.y) && Number.isFinite(bottom.y))
      size = Math.max(size, Math.abs(top.y - bottom.y) / 2);
  }
  return size;
}

/** The centre of the subjects' feet at `frame` (null when none is there, or shown). */
function centroid(scene: DeskScene, subjects: readonly string[], frame: number): Vec3 | null {
  const pts = subjects
    .map((id) => scene.subject(id, frame))
    .filter((s): s is NonNullable<typeof s> => !!s && !s.hidden)
    .map((s) => s.feet);
  if (!pts.length) return null;
  const c: Vec3 = [0, 0, 0];
  for (const p of pts) for (let k = 0; k < 3; k++) c[k] += p[k] / pts.length;
  return c;
}

/** Frames between the looks crossing takes for when one seated at a shot's start stands, or at its end sits. */
const CROSSING_SEAT_STEP = 2;
/** The same in a film's set, as long as they sit: nobody stands up and sits down again in so few frames. */
const CROSSING_SEAT_LOOK = 12;
/** Frames a rise from a seat (or a sit down onto one) takes to come in, its body moved over its feet (beats.ts
 * BLEND_FRAMES, contact.ts closeSits). */
const CROSSING_RISE_FRAMES = 6;

/**
 * The direction (+1 right, −1 left, 0 none) an actor crosses the frame during a shot, through its first frame's camera:
 * on its feet, from when it has stood up to when it sits down (a rise moves the chest from over the seat to over the
 * feet: the hiking film's round 37, C2·S6, Sammy helped up off the pine's root a third of a metre toward Rosie).
 */
function crossing(scene: DeskScene, shot: ShotData, id: string): -1 | 0 | 1 {
  if (!shot.camera) return 0;
  const view = scene.camera(shot.camera, shot.frame_start);
  let first = shot.frame_start;
  if (scene.seat(id, first)) {
    // a film's shots are long, and who sits in one mostly does so all through
    if (scene.setSpace(first))
      while (first + CROSSING_SEAT_LOOK < shot.frame_end && scene.seat(id, first + CROSSING_SEAT_LOOK))
        first += CROSSING_SEAT_LOOK;
    while (first < shot.frame_end && scene.seat(id, first))
      first = Math.min(shot.frame_end, first + CROSSING_SEAT_STEP);
    first = Math.min(shot.frame_end, first + CROSSING_RISE_FRAMES);
  }
  let last = shot.frame_end;
  if (scene.seat(id, last)) {
    while (last > first && scene.seat(id, last)) last = Math.max(first, last - CROSSING_SEAT_STEP);
    last = Math.max(first, last - CROSSING_RISE_FRAMES);
  }
  const a = scene.subject(id, first);
  const b = scene.subject(id, last);
  if (!view || !a || !b || a.hidden || b.hidden || last === first) return 0;
  const pa = projectPoint(view, a.chest);
  const pb = projectPoint(view, b.chest);
  return Number.isFinite(pa.x) && Number.isFinite(pb.x) && Math.abs(pb.x - pa.x) > 0.15
    ? (Math.sign(pb.x - pa.x) as -1 | 1)
    : 0;
}

/** The shots of a film by the script scene they belong to, in the order of the cut. */
function scriptScenesOf(doc: SceneDoc, all: readonly ShotData[]): ShotData[][] {
  const scenes = new Map<string, ShotData[]>();
  for (const s of all) {
    const { scene } = doc.getShotFilm(s.id);
    scenes.set(scene, [...(scenes.get(scene) ?? []), s]);
  }
  return [...scenes.values()];
}

/** The checks of a film scene by scene: each plays in a place of its own, with a line of its own. */
function checkParts(
  doc: SceneDoc,
  scene: DeskScene,
  all: readonly ShotData[],
  parts: readonly (readonly ShotData[])[],
  shots?: readonly string[],
): DeskCheckResult {
  const asked = shots?.length
    ? new Set(shots.flatMap((ref) => all[findShotIndex(all, ref)]?.id ?? []))
    : new Set(all.filter((s) => s.enabled).map((s) => s.id));
  const issues = new Map<string, DeskIssue>();
  const out: DeskCheckResult = { issues: [], lines: [], layouts: [], summary: summarize(0, []) };
  let count = 0;
  for (const cut of parts) {
    const mine = cut.filter((s) => asked.has(s.id)).map((s) => s.id);
    if (!mine.length) continue;
    const r = checkShots(doc, { cut, shots: mine, scene });
    // what is said of the whole project is said once
    for (const i of r.issues) issues.set(JSON.stringify(i), i);
    out.lines.push(...r.lines);
    out.layouts.push(...r.layouts);
    count += mine.length;
  }
  out.issues = [...issues.values()];
  out.summary = summarize(count, out.issues);
  return out;
}

/**
 * Runs the continuity checks over `shots` (ids or names; default: every enabled shot), returning the
 * issues, each shot's blocking line and layout at its first frame, and a summary. Relations between
 * shots (the line's side, screen direction, jump cuts, gaps) are judged over the enabled shots in cut
 * order and reported on the checked ones.
 */
export function checkShots(
  doc: SceneDoc,
  o: {
    shots?: readonly string[];
    /** The shots to judge by instead of the scene's cut, in their order (a film's script scene). */
    cut?: readonly ShotData[];
    /** A reading of the document made before (it has not changed since). */
    scene?: DeskScene;
  } = {},
): DeskCheckResult {
  const scene = o.scene ?? new DeskScene(doc);
  const all = o.cut ? [...o.cut] : getShots(doc);
  const parts = o.cut ? [] : scriptScenesOf(doc, all);
  if (parts.length > 1) return checkParts(doc, scene, all, parts, o.shots);
  const cut = all.filter((s) => s.enabled);
  let checked: ShotData[];
  if (o.shots?.length) {
    const seen = new Set<string>();
    checked = [];
    for (const ref of o.shots) {
      const i = findShotIndex(all, ref);
      if (i >= 0 && !seen.has(all[i].id)) {
        seen.add(all[i].id);
        checked.push(all[i]);
      }
    }
  } else checked = cut;
  const isChecked = new Set(checked.map((s) => s.id));
  const issues: DeskIssue[] = [];
  const lines: DeskCheckResult['lines'] = [];
  const layouts: DeskCheckResult['layouts'] = [];
  const line = lineOfAction(scene, cut);
  const film = isFilm(doc);
  const desk = getDeskSettings(doc);
  const fps = Math.max(1, doc.getScene().fps || 24);
  const actors = scene.actorIds();
  const name = (id: string) => scene.name(id);
  // the water checks (nothing to do without water): where each actor stands, read once per frame
  const water = hasWater(doc);
  const still = water ? stillWater(scene) : null;
  const bodies = water ? physicsBodies(scene).filter((b) => mayReachWater(scene, b.id, still)) : [];
  const grounds = new Map<string, Vec3 | null>();
  const ground = (id: string, f: number): Vec3 | null => {
    const key = `${id}@${f}`;
    let p = grounds.get(key);
    if (p === undefined) grounds.set(key, (p = actorGround(scene, id, f)));
    return p;
  };

  for (const s of checked) {
    const frame = s.frame_start;
    // a film's picture of a place or a thing has nobody to follow, and one without a camera is to be framed yet
    const shows = s.subjects.length ? null : doc.getShotFilm(s.id).plan;
    if (!s.subjects.length && !(shows && (shows.what || !s.camera)))
      issues.push(
        issue(
          'empty_shot',
          s.id,
          [],
          `Shot ${shotLabel(s)} has no subjects: the solver cannot frame it and the checks cannot follow it`,
        ),
      );
    const seconds = shotOutputFrames(s) / fps;
    if (desk.max_shot_s !== null && seconds > desk.max_shot_s + 1e-9)
      issues.push(
        issue(
          'duration_clamped',
          s.id,
          [],
          `Shot ${shotLabel(s)} lasts ${seconds.toFixed(2)} s; the video model makes at most ${desk.max_shot_s} s (trim it, or export with match_model_duration)`,
        ),
      );
    if (desk.min_shot_s !== null && seconds < desk.min_shot_s - 1e-9)
      issues.push(
        issue(
          'duration_clamped',
          s.id,
          [],
          `Shot ${shotLabel(s)} lasts ${seconds.toFixed(2)} s; the video model makes at least ${desk.min_shot_s} s (lengthen it, or export with match_model_duration)`,
        ),
      );
    if (desk.set_width > 0 && desk.set_depth > 0) {
      const halfW = desk.set_width / 2 + 0.01;
      const halfD = desk.set_depth / 2 + 0.01;
      for (const id of s.subjects) {
        if (!scene.isActor(id)) continue;
        const sub = scene.subject(id, frame);
        if (sub && !sub.hidden && (Math.abs(sub.feet[0]) > halfW || Math.abs(sub.feet[1]) > halfD))
          issues.push(
            issue('outside_set', s.id, [id], `${name(id)} stands outside the set in shot ${shotLabel(s)}`),
          );
      }
    }
    const here = s.subjects.filter((id) => scene.isActor(id));
    for (let i = 0; i < here.length; i++)
      for (let j = i + 1; j < here.length; j++) {
        const a = scene.subject(here[i], frame);
        const b = scene.subject(here[j], frame);
        // a rider above its mount does not stand in its place; one put away stands nowhere
        if (
          a &&
          b &&
          !a.hidden &&
          !b.hidden &&
          Math.hypot(a.feet[0] - b.feet[0], a.feet[1] - b.feet[1]) < OVERLAP_M &&
          Math.abs(a.feet[2] - b.feet[2]) < 0.5
        )
          issues.push(
            issue(
              'actors_overlap',
              s.id,
              [here[i], here[j]],
              `${name(here[i])} and ${name(here[j])} stand in the same place in shot ${shotLabel(s)}`,
            ),
          );
      }
    for (const m of mergedFigures(scene, s)) {
      const sign = (v: number) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(1)}`;
      issues.push(
        issue(
          'subjects_merged',
          s.id,
          [m.near, m.far],
          `${name(m.near)} stands in front of ${name(m.far)} through the camera of shot ${shotLabel(s)} at its ` +
            `${m.when} frame, their figures merged in the picture: move ${name(m.near)} about ${m.metres.toFixed(1)} m ` +
            `across the frame (x ${sign(m.dx)}, z ${sign(m.dz)}), or ${name(m.far)} as far the other way, so a gap shows ` +
            'between them',
        ),
      );
    }
    // a kite's string left behind where its anchor was when desk.tether_fly keyed the flight
    for (const d of tetherDetachments(doc, detachSamples(s, fps))) {
      const first = d.frames[0];
      const last = d.frames[d.frames.length - 1];
      const tied = d.bone ? `${name(d.anchor)}'s ${d.bone}` : name(d.anchor);
      issues.push(
        issue(
          'tether_detached',
          s.id,
          [d.string, d.flyer, d.anchor],
          `The string of ${name(d.flyer)} is not tied to ${tied} in shot ${shotLabel(s)} (${last > first ? `frames ${first}–${last}` : `frame ${first}`}, up to ${d.gap.toFixed(2)} m away): ` +
            `${name(d.anchor)} moved after desk.tether_fly keyed the flight. Run desk.tether_fly again (the same options) after the anchor's moves, so that the string follows`,
        ),
      );
    }
    if (!s.camera) {
      issues.push(issue('missing_camera', s.id, [], `Shot ${shotLabel(s)} has no camera`));
      lines.push({ shot: s.id, line: '' });
      layouts.push({ shot: s.id, layout: [] });
      continue;
    }
    const cam = s.camera;
    const view = scene.camera(cam, frame);
    const shown = layoutView(scene, s, frame, view);
    layouts.push({ shot: s.id, layout: shown?.subjects ?? [] });
    lines.push({
      shot: s.id,
      line: describeView(shown && { ...shown, subjects: alignLayoutToPlan(shown.subjects, s.layout) }),
    });
    // the side the cut into the shot keeps: what the shot before that frames the pair ended on, through
    // where one of the pair the shot puts away last stood (line.ts lineCarried, keptLinePoints)
    const held = film ? lineOfShot(scene, line, cut, s) : line;
    const carried = lineCarried(scene, held, cut, s.frame_start);
    if (carried && crossesLine(scene, carried, s, keptLinePoints(scene, carried, s.frame_start, cut)))
      issues.push(
        issue(
          'line_crossed',
          s.id,
          [cam, carried.a, carried.b],
          `The camera of shot ${shotLabel(s)} crossed the line between ${name(carried.a)} and ${name(carried.b)}: they swap sides on the cut`,
        ),
      );
    // subjects a shot leaves out of its frame by design (by the angle and framing the solver frames
    // the shot with, its own or their defaults: the shoulder, a viewer, an insert's cast), at its
    // first, middle and last frames (its first only for moves that turn away; the solver keeps the
    // subjects in frame over the same frames)
    // a subject put away by a hide key at such a frame is not in the picture by design or by
    // mistake: said as hidden (subject_hidden), not as out of frame
    const unframed = unframedSubjects(scene, s.subjects, shotSpec(scene, s, all.indexOf(s)));
    const frames = inFrameSamples(s);
    // a pan or a tilt may also bring a subject in (a reveal): one out of frame at its first frame and
    // in it at its last is revealed (a warning), not out of frame
    const turning = !!s.move && TURNING_MOVES.has(s.move) && s.frame_end > s.frame_start;
    const inFrameAt = (id: string, f: number) => subjectInFrame(scene, cam, id, f);
    // one its words take out of the frame past a side (brief/words.ts frameExits: "fully OUT of frame past the right
    // edge on the final frame") is out past that side by design, once in the frame at its first frame (brief/exits.ts)
    const exits = s.notes
      ? frameExits(s.notes, '', s.subjects.filter((id) => scene.isActor(id)).map(name))
      : new Map<string, 'left' | 'right'>();
    const leftBy = (id: string, f: number): boolean => {
      const side = exits.get(name(id));
      const v = scene.camera(cam, f);
      const sub = scene.subject(id, f);
      if (!side || !v || !sub || sub.hidden || !inFrameAt(id, s.frame_start)) return false;
      const p = projectPoint(v, sub.actor ? sub.eyes : sub.center);
      return Number.isFinite(p.x) && (side === 'right' ? p.x > 1 : p.x < -1);
    };
    for (const id of s.subjects) {
      if (unframed.has(id)) continue;
      const out: number[] = [];
      const hidden: number[] = [];
      for (const f of frames) {
        const v = scene.camera(cam, f);
        const sub = scene.subject(id, f);
        if (!v || !sub) continue;
        if (sub.hidden) {
          hidden.push(f);
          continue;
        }
        if (!inFrameAt(id, f) && !leftBy(id, f)) out.push(f);
      }
      if (turning && out.length) {
        if (inFrameAt(id, s.frame_end)) {
          issues.push(
            issue(
              'subject_revealed',
              s.id,
              [id],
              `${name(id)} comes into the frame of shot ${shotLabel(s)} only as its ${s.move} ends (out of it at ` +
                `${framesWord(out)}, in it at frame ${s.frame_end}): the move reveals it; frame it from the start ` +
                'if it should be seen throughout',
            ),
          );
          out.length = 0;
        } else out.push(s.frame_end);
      }
      if (hidden.length)
        issues.push(
          issue(
            'subject_hidden',
            s.id,
            [id],
            `${name(id)} is hidden in shot ${shotLabel(s)} (${framesWord(hidden)}): it is scaled to nothing there ` +
              "(put away: desk.tether_fly's after 'hide', or an actor the rideo import hides in shots it is not " +
              "cast in), so the shot does not show it; take it out of the shot's subjects, or show it again",
          ),
        );
      if (out.length)
        issues.push(
          issue(
            'subject_out_of_frame',
            s.id,
            [id],
            `${name(id)} is not in the frame of shot ${shotLabel(s)} (${framesWord(out)})`,
          ),
        );
    }
    const insideAt: number[] = [];
    let inside: { owner: string; label: string } | null = null;
    for (const f of shotSamples(s)) {
      const v = scene.camera(cam, f);
      if (!v) continue;
      // in a piece's box, and in its geometry: not over a deck or under a crown
      const hit = scene.cameraIn(v.position, f) ?? belowGround(scene, v.position);
      if (hit) {
        inside ??= hit;
        insideAt.push(f);
      }
    }
    if (inside)
      issues.push(
        issue(
          'camera_inside',
          s.id,
          [cam, inside.owner],
          `The camera of shot ${shotLabel(s)} stands inside ${inside.label} (frame${insideAt.length > 1 ? 's' : ''} ${insideAt.join(', ')})`,
        ),
      );
    // over the shot, its first frame and its last, by its bodies or its faces (plan.ts planCheckOver)
    const plan = planCheckOver(scene, s, (f) => (f === frame ? view : scene.camera(cam, f)), {
      from: frame,
    });
    if (!plan.agrees) {
      // over a shoulder, what stands in the way of the camera there, for the blocking to move (shoulderBlocker);
      // and the turns that face its cast as planned through it (facingTurns)
      const between = s.framing === 'over_shoulder' ? shoulderBlocker(scene, s, cam, frame) : null;
      // and its near one stood too near its far one to be a shoulder (shoulderRoom)
      const room = s.framing === 'over_shoulder' ? shoulderRoom(scene, s, cam, frame) : null;
      const turns = facingTurns(scene, s, view, frame);
      issues.push(
        issue(
          'plan_mismatch',
          s.id,
          plan.mismatched,
          `The camera of shot ${shotLabel(s)} disagrees with its plan: ${[...plan.misses.slice(0, 2), ...(between ? [between] : []), ...(room ? [room] : []), ...(turns ? [turns] : [])].join('; ')}`,
        ),
      );
    }
    // nor one it puts left or right of frame on the other side at its first frame or its last: crossing the frame
    // (plan.ts oppositeSides)
    else
      for (const at of s.frame_end > frame ? [frame, s.frame_end] : [frame]) {
        const seen = layoutView(scene, s, at, at === frame ? view : scene.camera(cam, at), {
          subjectsOnly: true,
        });
        const crossing = oppositeSides(seen?.subjects ?? null, s.layout);
        if (!crossing.length) continue;
        const said = (p: (typeof crossing)[number]) =>
          `${name(p.subject)} is ${SAID_SIDE[p.side === 'left' ? 'right' : 'left']} at its ${at === frame ? 'first' : 'last'} frame, not ${SAID_SIDE[p.side]} (crossing the frame)`;
        issues.push(
          issue(
            'plan_mismatch',
            s.id,
            crossing.map((p) => p.subject),
            `The camera of shot ${shotLabel(s)} disagrees with its plan: ${crossing.slice(0, 2).map(said).join('; ')}`,
          ),
        );
        break;
      }
    // the set pieces its words put behind its subjects shown behind them: a camera looking off the set loses the place
    // (backgroundsMissing)
    if (view && s.notes) {
      const missing = backgroundsMissing(scene, view, frame, s.notes, shown?.subjects ?? []);
      if (missing.length)
        issues.push(
          issue(
            'plan_mismatch',
            s.id,
            [],
            `The camera of shot ${shotLabel(s)} disagrees with its plan: ${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not behind ${
              s.subjects
                .filter((id) => scene.isActor(id))
                .map(name)
                .join(' and ') || 'its subjects'
            }`,
          ),
        );
    }
    // one its words keep to a step, or on its mark, that walks further over the shot (stepsKept)
    if (s.notes) {
      const cast = s.subjects.filter((id) => scene.isActor(id));
      for (const id of cast) {
        const kept = stepsKept(s.notes, name(id), cast.map(name));
        const start = kept ? scene.subject(id, frame) : null;
        if (!kept || !start || start.hidden) continue;
        // how far its feet go from where they start, and its height on its feet (one seated at the start sits lower)
        let far = 0;
        let tall = start.height;
        for (let f = frame; f <= s.frame_end; f = f < s.frame_end ? Math.min(s.frame_end, f + 4) : f + 1) {
          const at = scene.subject(id, f);
          if (!at || at.hidden) continue;
          far = Math.max(far, Math.hypot(at.feet[0] - start.feet[0], at.feet[1] - start.feet[1]));
          tall = Math.max(tall, at.height);
        }
        if (far > (kept.steps + STEP_SLACK) * STEP_SHARE * tall)
          issues.push(
            issue(
              'plan_mismatch',
              s.id,
              [id],
              `${name(id)} travels ${far.toFixed(1)} m in shot ${shotLabel(s)}, though its words keep ${name(id)} to ` +
                (kept.steps
                  ? `${kept.steps < 1 ? 'half a step' : 'one step'} ("${kept.said}"): end the walk within ${kept.steps < 1 ? 'half a step' : 'a step'} of where it starts`
                  : `the mark ("${kept.said}"): take out the walk`),
            ),
          );
      }
    }
    // who has a place in the shot's scene of a film's script belongs into its pictures
    const staged = doc.getFilm().scenes[doc.getShotFilm(s.id).scene]?.staging?.places ?? [];
    if (view)
      for (const id of actors) {
        if (s.subjects.includes(id) || staged.some((p) => p.actor === id)) continue;
        const o = scene.objects.get(id);
        if (!o || o.hide_render) continue;
        const sub = scene.subject(id, frame);
        // one put away by a hide key there (an actor the rideo import hides) shows nowhere, nor one behind a
        // piece of a film's set
        if (
          sub &&
          !sub.hidden &&
          inPicture(projectPoint(view, sub.chest), 0.9) &&
          !(
            scene.setSpace(frame) && hiddenBehind(scene.viewRays(frame), view.position, [sub.eyes, sub.chest])
          )
        )
          issues.push(
            issue(
              'absent_in_frame',
              s.id,
              [id],
              `${name(id)} is not in shot ${shotLabel(s)} but stands in its frame`,
            ),
          );
      }
    // subjects hidden behind an actor the shot does not frame, through the camera as keyed, at the
    // same frames (the solver's test: moves.ts shotOcclusions)
    for (const o of occlusionsThrough(
      scene,
      s.subjects,
      frames,
      frames.map((f) => scene.camera(cam, f)),
    )) {
      const by = o.by.join(' and ');
      const what = o.frames.length
        ? `${o.name} (${framesWord(o.frames)}${o.body_frames.length ? `; the body only at ${framesWord(o.body_frames)}` : ''})`
        : `The body of ${o.name} (${framesWord(o.body_frames)})`;
      issues.push(
        issue(
          'occluded_subject',
          s.id,
          [o.subject, ...o.by_ids],
          `${what} is hidden behind ${by}, who ${o.by.length > 1 ? 'are' : 'is'} not in shot ${shotLabel(s)}: ` +
            `restage, add ${by} to its subjects, or choose another angle or height`,
        ),
      );
    }
    // actors standing on water and bodies in it without floating, at the frames the shot shows them
    if (water) {
      const samples = waterSamples(s, fps);
      issues.push(...walksOnWater(scene, s, cam, samples, ground, still));
      if (bodies.length) issues.push(...bodiesInWater(scene, s, cam, samples, bodies));
    }
    // actors standing inside a set piece, a landmark or a prop (sunk into a footbridge's deck)
    issues.push(...standsInside(scene, s, cam, shotSamples(s)));
    // actors over or under the ground of a film's set
    issues.push(...offGround(scene, s, cam, shotSamples(s), fps));
    // subjects the camera cannot see for a set piece, a landmark or a prop in the way
    issues.push(...subjectsBlocked(scene, s, cam, shotSamples(s)));
  }

  // between consecutive shots of the cut
  for (let i = 1; i < cut.length; i++) {
    const prev = cut[i - 1];
    const s = cut[i];
    if (!isChecked.has(s.id)) continue;
    if (s.continuity !== 'continuous') {
      const shared = s.subjects.filter((c) => prev.subjects.includes(c) && scene.isActor(c));
      for (const id of shared) {
        // a rider crosses the frame with the mount she sits on: the pair is judged once, by the mount
        const mount = scene.mountOf(id, prev.frame_start) ?? scene.mountOf(id, s.frame_start);
        if (mount && shared.includes(mount)) continue;
        const a = crossing(scene, prev, id);
        const b = crossing(scene, s, id);
        if (a !== 0 && b !== 0 && a !== b)
          issues.push(
            issue(
              'screen_direction',
              s.id,
              [id],
              `${name(id)} crosses the frame the other way in shot ${shotLabel(s)} than in shot ${shotLabel(prev)}`,
            ),
          );
      }
    }
    const jump = jumpCut(scene, prev, s);
    if (jump)
      issues.push(
        issue(
          'jump_cut',
          s.id,
          s.subjects,
          `The cut from shot ${shotLabel(prev)} to shot ${shotLabel(s)} is a jump cut: the same subjects, the camera turned ${jump.toFixed(0)}° (less than ${JUMP_CUT_DEG}°) and a similar framing`,
        ),
      );
    const gap = s.frame_start - (prev.frame_end + 1);
    if (gap > s.pre_roll)
      issues.push(
        issue(
          'shot_gap',
          s.id,
          [],
          `${gap} scene frame${gap > 1 ? 's' : ''} between shot ${shotLabel(prev)} (ends at ${prev.frame_end}) and shot ${shotLabel(s)} (starts at ${s.frame_start}) are not in the cut${s.continuity === 'continuous' ? ', although the action continues' : ''}`,
        ),
      );
  }

  const unbaked = unbakedBodies(doc, scene);
  if (unbaked.length)
    issues.push(
      issue(
        'physics_unbaked',
        null,
        unbaked,
        `${unbaked.length} rigid bod${unbaked.length > 1 ? 'ies are' : 'y is'} simulated live (${unbaked
          .slice(0, 5)
          .map(name)
          .join(
            ', ',
          )}${unbaked.length > 5 ? ' …' : ''}): bake them (desk.physics_bake) so every render of the cut shows the same motion`,
      ),
    );

  return { issues, lines, layouts, summary: summarize(checked.length, issues) };
}

// ---------------------------------------------------------------- water

/**
 * The most frames between two samples of the water checks: a half-second crossing at 24 fps is seen
 * twice; the frames where a stretch on water starts and ends are then found to the frame, and an
 * actor its own keys place is read on every frame between two samples near water (crossingFrames),
 * so a shorter crossing is seen too.
 */
export const WATER_SAMPLE_FRAMES = 6;

/** How far above the water's surface (m) the lowest point of an actor clears it in a jump. */
export const WATER_JUMP_M = 0.1;

/** A stretch of frames over one water piece. */
interface WaterRun {
  from: number;
  to: number;
  hit: WaterHit;
}

/** The frames of a shot the water checks sample: every WATER_SAMPLE_FRAMES or fewer, and its last. */
function waterSamples(s: ShotData, fps: number): number[] {
  const step = Math.max(1, Math.min(WATER_SAMPLE_FRAMES, Math.round(fps / 4)));
  const frames: number[] = [];
  for (let f = s.frame_start; f < s.frame_end; f += step) frames.push(f);
  frames.push(s.frame_end);
  return frames;
}

/**
 * The stretches of `frames` (a shot's samples, in order) at which `at` finds water, merged over
 * neighbouring samples on the same piece; where a stretch starts or ends between two samples, the
 * frame is found by bisection.
 */
function waterRuns(frames: readonly number[], at: (frame: number) => WaterHit | null): WaterRun[] {
  const hits = frames.map(at);
  const runs: WaterRun[] = [];
  for (let i = 0; i < frames.length; i++) {
    const hit = hits[i];
    if (!hit) continue;
    let j = i;
    while (j + 1 < frames.length && hits[j + 1]?.id === hit.id) j++;
    let from = frames[i];
    if (i > 0)
      for (let lo = frames[i - 1], hi = from; hi - lo > 1;) {
        const mid = Math.floor((lo + hi) / 2);
        if (at(mid)?.id === hit.id) hi = from = mid;
        else lo = mid;
      }
    let to = frames[j];
    if (j + 1 < frames.length)
      for (let lo = to, hi = frames[j + 1]; hi - lo > 1;) {
        const mid = Math.floor((lo + hi) / 2);
        if (at(mid)?.id === hit.id) lo = to = mid;
        else hi = mid;
      }
    runs.push({ from, to, hit });
    i = j;
  }
  return runs;
}

/** 'frame 3' or 'frames 3–9, 20–31' of stretches. */
const runsWord = (runs: readonly WaterRun[]): string =>
  runs.length === 1 && runs[0].from === runs[0].to
    ? `frame ${runs[0].from}`
    : `frames ${runs.map((r) => (r.from === r.to ? `${r.from}` : `${r.from}–${r.to}`)).join(', ')}`;

/** The stretches by water piece, in the order the pieces are first met. */
function byPiece(runs: readonly WaterRun[]): WaterRun[][] {
  const groups = new Map<string, WaterRun[]>();
  for (const r of runs) {
    const g = groups.get(r.hit.id);
    if (g) g.push(r);
    else groups.set(r.hit.id, [r]);
  }
  return [...groups.values()];
}

/**
 * The influence of the strongest unmuted ride (desk.actor_mount's CHILD_OF) on actor `o` at `frame`;
 * null when a driver writes it (read the actor from a frame state).
 */
function rideInfluence(scene: DeskScene, o: ObjectData, frame: number): number | null {
  let most = 0;
  for (const c of o.constraints) {
    if (c.type !== 'CHILD_OF' || !c.name.startsWith(RIDE_PREFIX) || c.mute) continue;
    const v = scene.channel(o.id, `constraints["${c.name}"].influence`, 0, frame);
    if (v === null) return null;
    most = Math.max(most, v ?? c.influence ?? 1);
  }
  return most;
}

/** Constraints that put their owner where their target is: one holding an actor makes its target carry it. */
const PLACING: ReadonlySet<string> = new Set(['CHILD_OF', 'COPY_LOCATION', 'COPY_TRANSFORMS']);

/**
 * Whether object `x` carries what hangs from it (or is held to it): anything but a plain empty (one
 * that is no desk piece and no store model root, a mere handle that moves its children): a boat or a
 * cart, its saddle empty under its root, another actor.
 */
function carries(scene: DeskScene, x: ObjectData | undefined): boolean {
  const seen = new Set<string>();
  for (let cur = x; cur && !seen.has(cur.id); cur = cur.parent ? scene.objects.get(cur.parent) : undefined) {
    seen.add(cur.id);
    if (cur.type !== 'EMPTY' || deskProp(cur, DESK_PROPS.role) || deskProp(cur, DESK_PROPS.storeId))
      return true;
  }
  return false;
}

/**
 * Whether something carries actor `o` at `frame`, so that it stands on that, not on the ground: a
 * parent that carries (carries), or a constraint other than the desk's rides (read on their own) that
 * holds it to one (CHILD_OF, COPY_LOCATION, COPY_TRANSFORMS at an influence of ½ or more): a rower
 * parented to her rowboat or to its seat, a child on a carrier's shoulders.
 */
function carried(scene: DeskScene, o: ObjectData, frame: number): boolean {
  if (o.parent && carries(scene, scene.objects.get(o.parent))) return true;
  for (const c of o.constraints) {
    if (c.mute || !c.target || !PLACING.has(c.type) || c.name.startsWith(RIDE_PREFIX)) continue;
    const v = scene.channel(o.id, `constraints["${c.name}"].influence`, 0, frame);
    if ((v ?? c.influence ?? 1) >= 0.5 && carries(scene, scene.objects.get(c.target))) return true;
  }
  return false;
}

/**
 * Where an actor's own location keys put it at `frame` (its origin), when nothing else places it (no
 * parent, no driver, only rides that do not hold it then): cheap to read at every frame. Null while
 * it stands on nothing of its own (it rides, or something carries it); undefined when more places it
 * (read it from the scene: actorGround).
 */
function ownGround(scene: DeskScene, id: string, frame: number): Vec3 | null | undefined {
  const o = scene.objects.get(id);
  if (!o || carried(scene, o, frame)) return null;
  const ride = rideInfluence(scene, o, frame);
  if (ride !== null && ride >= 0.5) return null;
  const own =
    ride === 0 &&
    !o.parent &&
    o.constraints.every((c) => c.mute || (c.type === 'CHILD_OF' && c.name.startsWith(RIDE_PREFIX)));
  if (!own) return undefined;
  const p: Vec3 = [o.location[0], o.location[1], o.location[2]];
  for (let i = 0; i < 3; i++) {
    const v = scene.channel(id, 'location', i, frame);
    if (v === null) return undefined;
    if (v !== undefined) p[i] = v;
  }
  return p;
}

/**
 * Where an actor stands at `frame` for the water check: its origin (ownGround, else as the scene
 * evaluates it); null while it stands on nothing of its own: it rides (its mount stands for both) or
 * something else carries it (a boat, a cart, another actor: that stands for it).
 */
function actorGround(scene: DeskScene, id: string, frame: number): Vec3 | null {
  const own = ownGround(scene, id, frame);
  if (own !== undefined) return own;
  // a mount's own CHILD_OF half held, an empty it hangs from, a driver: as the scene evaluates it
  if (scene.mountOf(id, frame)) return null;
  return scene.origin(id, frame);
}

/**
 * Whether renders draw actor `id`: one of its meshes (its parts, below it; other actors' left out)
 * is drawn, by its own hide_render (a render does not inherit it from a parent, eval/evaluate.ts).
 */
function rendersActor(scene: DeskScene, id: string): boolean {
  const stack = [id];
  const seen = new Set<string>();
  while (stack.length) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    const o = scene.objects.get(cur);
    if (!o || (cur !== id && scene.isActor(cur))) continue;
    if (o.type === 'MESH' && !o.hide_render) return true;
    stack.push(...scene.children(cur));
  }
  return false;
}

/** How far around the chord between two samples (m, at least) a move bends on its way between them. */
const BEND_M = 0.5;

/**
 * The frames between consecutive `samples` (in order) at which actor `id`, placed there by its own
 * keys (ownGround), starts or stops standing on water (`wet`): the frames on both sides of each
 * change, so that a stretch on water shorter than the sample step (a dash across a ditch) is read.
 * Stretches between two samples whose chord, widened by BEND_M or half its length, comes near no
 * still water (`still`; null when a piece moves: every stretch is read) are not read.
 */
function crossingFrames(
  scene: DeskScene,
  id: string,
  samples: readonly number[],
  still: readonly WaterSurface[] | null,
  wet: (frame: number) => WaterHit | null,
): number[] {
  const out: number[] = [];
  for (let k = 0; k + 1 < samples.length; k++) {
    const a = samples[k];
    const b = samples[k + 1];
    if (b - a < 2) continue;
    const pa = ownGround(scene, id, a);
    const pb = ownGround(scene, id, b);
    if (!pa || !pb) continue;
    if (still) {
      const pad = Math.max(BEND_M, Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) / 2);
      const x0 = Math.min(pa[0], pb[0]) - pad;
      const x1 = Math.max(pa[0], pb[0]) + pad;
      const y0 = Math.min(pa[1], pb[1]) - pad;
      const y1 = Math.max(pa[1], pb[1]) + pad;
      if (!still.some((w) => x0 <= w.max[0] && x1 >= w.min[0] && y0 <= w.max[1] && y1 >= w.min[1])) continue;
    }
    // every frame next to a change (onto the water, off it, from one piece to another), so that the
    // stretches between the samples are read as they are
    let prev = wet(a)?.id ?? null;
    for (let f = a + 1; f < b; f++) {
      if (ownGround(scene, id, f) === undefined) break;
      const cur = wet(f)?.id ?? null;
      const next = wet(f + 1)?.id ?? null;
      if (cur !== prev || cur !== next) out.push(f);
      prev = cur;
    }
  }
  return out;
}

/**
 * walks_on_water: the actors that stand on water in a shot's frame: their mark (the actor object's
 * origin, where locomotion puts their feet) over a water piece whose surface is at their floor's
 * level (WATER_LEVEL_M: not a stream under a bridge), at frames the shot shows them (feet, chest or
 * head in the picture). An actor that belongs in the water then (desk_in_water: a swimmer, a wader)
 * is left alone, as are a rider (her mount stands for her), an actor something else carries (a
 * rower in her boat), one renders do not draw, one put away by a hide key (it stands nowhere) and
 * one whose lowest point clears the surface by WATER_JUMP_M (a jump). Every actor in the picture
 * counts, not only the shot's subjects. Actors are read at the shot's samples, and an actor its own
 * keys place on every frame between two samples near water (crossingFrames), so a dash across a
 * ditch between two samples is seen.
 */
function walksOnWater(
  scene: DeskScene,
  s: ShotData,
  cam: string,
  frames: readonly number[],
  ground: (id: string, frame: number) => Vec3 | null,
  still: readonly WaterSurface[] | null,
): DeskIssue[] {
  const out: DeskIssue[] = [];
  for (const id of scene.actorIds()) {
    if (!rendersActor(scene, id)) continue;
    const meant = inWaterSpans(scene.objects.get(id));
    // standing on water at its level, by its mark alone (cheap)
    const wet = (f: number): WaterHit | null => {
      if (inSpans(meant, f)) return null;
      const p = ground(id, f);
      return p && waterAt(scene, p, f, { level: WATER_LEVEL_M });
    };
    const at = (f: number): WaterHit | null => {
      const hit = wet(f);
      if (!hit || scene.hidden(id, f)) return null;
      const sub = scene.subject(id, f);
      const view = scene.camera(cam, f);
      if (!sub || !view || sub.bounds.min[2] > hit.surface_z + WATER_JUMP_M) return null;
      return [sub.feet, sub.chest, sub.head].some((q) => inPicture(projectPoint(view, q))) ? hit : null;
    };
    const extra = crossingFrames(scene, id, frames, still, wet);
    const read = extra.length ? [...new Set([...frames, ...extra])].sort((a, b) => a - b) : frames;
    for (const runs of byPiece(waterRuns(read, at))) {
      const water = runs[0].hit;
      out.push(
        issue(
          'walks_on_water',
          s.id,
          [id, water.owner],
          `${scene.name(id)} stands on the water of ${water.label} in shot ${shotLabel(s)} (${runsWord(runs)}) as if ` +
            "it were solid ground: route the move around it with desk.actor_move points (or raise them onto a bridge's " +
            'deck), or move the mark; for a swimmer or a wader, key the move with in_water: true (desk.actor_move, ' +
            'or desk.actor_add for one that stays in the water)',
        ),
      );
    }
  }
  return out;
}

/**
 * stands_inside: the actors whose body is in a landmark, a set piece or a prop in a shot's frame, by
 * their geometry (stand.ts bodyInside: a top crossing the body, sunk into a footbridge's deck or a rock
 * lower than them; or held all round, standing in a trunk or a wall), at frames the shot shows them
 * (feet, chest or head in the picture). A prop the actor holds (a 'Hold …' CHILD_OF on it targets the
 * actor) is left alone, as are a rider (her mount carries her), an actor renders do not draw, one
 * put away by a hide key and the seat one sits on (DeskScene.seat). So is what takes the room of one in
 * a film's set (inSetPiece), but for the seat one is just getting up from or sitting down on.
 */
function standsInside(scene: DeskScene, s: ShotData, cam: string, frames: readonly number[]): DeskIssue[] {
  const out: DeskIssue[] = [];
  for (const id of scene.actorIds()) {
    if (!rendersActor(scene, id)) continue;
    const found = new Map<string, { label: string; frames: number[] }>();
    for (const f of frames) {
      if (scene.hidden(id, f) || scene.mountOf(id, f)) continue;
      const sub = scene.subject(id, f);
      const view = scene.camera(cam, f);
      if (!sub || !view) continue;
      if (![sub.feet, sub.chest, sub.head].some((q) => inPicture(projectPoint(view, q)))) continue;
      const seat = scene.seat(id, f);
      const hit =
        bodyInside(scene.solidRays(f), sub, (owner) => holds(scene, owner, id), seat) ??
        inSetPiece(scene, sub, seat && seat.hips[2], f);
      if (!hit || (!seat && leavesSeat(scene, id, sub, f))) continue;
      const was = found.get(hit.owner) ?? { label: hit.label, frames: [] };
      was.frames.push(f);
      found.set(hit.owner, was);
    }
    for (const [owner, hit] of found)
      out.push(
        issue(
          'stands_inside',
          s.id,
          [id, owner],
          `${scene.name(id)} stands inside ${hit.label} in shot ${shotLabel(s)} (frame${hit.frames.length > 1 ? 's' : ''} ${hit.frames.join(', ')}): ` +
            'move the mark out of it (a brief staging stands a mark on a flat top under it: a deck, a flat rock)',
        ),
      );
  }
  return out;
}

/** Whether an actor holds a prop (a 'Hold …' CHILD_OF on it targets the actor). */
const holds = (scene: DeskScene, owner: string, actor: string): boolean =>
  (scene.objects.get(owner)?.constraints ?? []).some((c) => c.type === 'CHILD_OF' && c.target === actor);

/** How long getting up from a seat takes, or sitting down on one (s), and how far off it the feet are then (m). */
const RISES_S = 1;
const RISES_M = 0.6;

/** Whether an actor in a film's set sits a moment before or after `frame` where it stands now. */
function leavesSeat(scene: DeskScene, id: string, now: DeskSubject, frame: number): boolean {
  if (!scene.setSpace(frame)) return false;
  const { fps } = scene.doc.getScene();
  return [-1, -0.5, 0.5, 1].some((t) => {
    const f = Math.round(frame + t * RISES_S * fps);
    const then = scene.seat(id, f) && scene.subject(id, f);
    return !!then && Math.hypot(then.feet[0] - now.feet[0], then.feet[1] - now.feet[1]) < RISES_M;
  });
}

/** How far round its middle (share of its height standing) a body needs room in a film's set: less than its shoulders. */
const BODY_ROOM = 0.07;

/**
 * The piece of a film's set (sets/space.ts) in the room of an actor: from its feet up, from over its `hips` (their
 * height) where it sits, kneels or lies.
 */
function inSetPiece(
  scene: DeskScene,
  sub: DeskSubject,
  hips: number | null,
  frame: number,
): { owner: string; label: string } | null {
  const space = scene.setSpace(frame);
  if (!space) return null;
  const at: Vec3 = hips === null ? sub.feet : [sub.chest[0], sub.chest[1], hips + BODY_FEET_M];
  const height = sub.head[2] - at[2];
  return height > BODY_FEET_M ? space.bodyIn(at, height, BODY_ROOM * sub.stature) : null;
}

/** How far (m) feet are from what carries them for off_ground. */
const OFF_GROUND_M = 0.12;

/**
 * off_ground: the actors in a shot's frame that a film's set carries, who are over its ground or under it: all through
 * the shot (one who jumps comes down). Not a rider, one who sits down, sits or lies, nor a bird over it.
 */
function offGround(
  scene: DeskScene,
  s: ShotData,
  cam: string,
  frames: readonly number[],
  fps: number,
): DeskIssue[] {
  const out: DeskIssue[] = [];
  /** How far the feet of an actor are over what carries them; null where it does not show or nothing says. */
  const over = (id: string, f: number): number | null => {
    const space = scene.setSpace(f);
    if (!space?.hasGround || scene.hidden(id, f) || scene.mountOf(id, f) || scene.seat(id, f)) return null;
    const sub = scene.subject(id, f);
    const view = scene.camera(cam, f);
    if (!sub || !view) return null;
    if (![sub.feet, sub.chest, sub.head].some((q) => inPicture(projectPoint(view, q)))) return null;
    const [x, y, z] = sub.feet;
    const rays = scene.footRays(f);
    const held = (owner: string | undefined): boolean => !!owner && holds(scene, owner, id);
    const floor =
      footingOn(rays.rc, x, y, z, (t) => held(rays.owners.get(t.id)?.owner)) ?? space.groundAt(x, y);
    return floor === null ? null : z - floor;
  };
  for (const id of scene.actorIds()) {
    if (!rendersActor(scene, id)) continue;
    const flies = deskProp(scene.objects.get(id), DESK_PROPS.kind) === 'bird';
    const wrong = (d: number | null): boolean =>
      d !== null && (flies ? d < -OFF_GROUND_M : Math.abs(d) > OFF_GROUND_M);
    const at = frames.flatMap((f) => over(id, f) ?? []);
    if (!at.length || !at.every(wrong)) continue;
    // looked at closer: it may come down between them
    const step = Math.max(1, Math.round(fps / 6));
    let down = false;
    for (let f = s.frame_start; f <= s.frame_end && !down; f += step) {
      const d = over(id, f);
      down = d !== null && !wrong(d);
    }
    // (half-way to a seat, or up from one, its feet are under it)
    for (let f = Math.max(1, s.frame_start - fps); f <= s.frame_end + fps && !down; f += step)
      down = !!scene.seat(id, f);
    if (down) continue;
    const by = at.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
    out.push(
      issue(
        'off_ground',
        s.id,
        [id],
        `${scene.name(id)} ${by > 0 ? 'floats' : 'is sunk'} ${Math.abs(by).toFixed(2)} m ${by > 0 ? 'over' : 'into'} the ground in shot ${shotLabel(s)}: ` +
          'give it another place with film.stage, or move it with desk.actor_move',
      ),
    );
  }
  return out;
}

/** How far (m) one's feet go, or (degrees) it turns, over its shot for facingTurns to leave it to its blocking. */
const HEADING_WALK_M = 0.3;
const HEADING_TURN_DEG = 20;
/** Within how far (the cosine of 60°) of where one faces another stands for it to face that one (facingTurns). */
const HEADING_FACES_COS = 0.5;

/** A floor direction's heading (degrees, counter-clockwise from above: rideo's facingDeg grows so). */
const headingOf = (d: Readonly<Vec3>): number => (Math.atan2(d[0], -d[1]) * 180) / Math.PI;
/** The least turn (degrees, −180 to 180) from heading `a` to heading `b`, positive to the left. */
const turnTo = (a: number, b: number): number => ((((b - a) % 360) + 540) % 360) - 180;

/** Somebody whose head is no higher over their feet than this share of their height standing sits on the ground. */
const SITS_LOW = 0.65;

/** A figure's box in a camera's picture (projected x and y), and its chest there. */
export interface FigureBox {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  c: Projected;
}

/**
 * The box of a figure standing so (its chest, head and feet, and its height) in camera `view`'s picture
 * (mergedFigures): MERGE_HALF_WIDTH of its height either side of its chest across the frame, from its feet to
 * MERGE_CROWN of its height over its head; null with a point of it behind the camera or its chest out of the frame.
 */
export function figureBox(
  view: CameraView,
  x: Pick<DeskSubject, 'chest' | 'head' | 'feet' | 'height'>,
): FigureBox | null {
  const across = v3norm(v3flat(view.right));
  const w = MERGE_HALF_WIDTH * x.height;
  const side = (k: number): Vec3 => [
    x.chest[0] + across[0] * w * k,
    x.chest[1] + across[1] * w * k,
    x.chest[2],
  ];
  const [l, r, c] = [projectPoint(view, side(-1)), projectPoint(view, side(1)), projectPoint(view, x.chest)];
  const top = projectPoint(view, [x.head[0], x.head[1], x.head[2] + MERGE_CROWN * x.height]);
  const bottom = projectPoint(view, x.feet);
  if (![l, r, c, top, bottom].every((q) => Number.isFinite(q.x) && q.depth > 0)) return null;
  if (Math.abs(c.x) > 1 || Math.abs(c.y) > 1) return null;
  return { x0: Math.min(l.x, r.x), x1: Math.max(l.x, r.x), y0: bottom.y, y1: top.y, c };
}

/**
 * Whether two figures' boxes merge in the picture (subjects_merged): one MERGE_DEPTH_M or more behind the other with
 * less than `gap` of the narrower one's width across the frame between them (MERGE_GAP_SHARE), or, but where `behind`
 * asks for one behind the other only, at one depth one covering MERGE_SHARE of the other; over MERGE_SHARE of the
 * shorter one's height.
 */
export function figuresMerge(
  a: FigureBox,
  b: FigureBox,
  o: { gap?: number; behind?: boolean } = {},
): boolean {
  const wide = Math.min(a.x1 - a.x0, b.x1 - b.x0);
  const tall = Math.min(a.y1 - a.y0, b.y1 - b.y0);
  const behind = Math.abs(a.c.depth - b.c.depth) >= MERGE_DEPTH_M;
  if (o.behind && !behind) return false;
  const covered = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  if (covered < (behind ? -(o.gap ?? MERGE_GAP_SHARE) : MERGE_SHARE) * wide) return false;
  return Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) >= MERGE_SHARE * tall;
}

/**
 * The pairs of a shot's cast whose figures merge in its picture (subjects_merged): at its first, middle and last frames
 * (the frames a previz review reads), two of it on one level (not a rider and its mount), both in the frame, one
 * MERGE_DEPTH_M or more behind the other with less than MERGE_GAP_SHARE of the narrower one's width across the frame
 * (MERGE_HALF_WIDTH of its height either side of its chest) between them, or at one depth one covering MERGE_SHARE of
 * it (two side by side, shoulder to shoulder, are not merged), over MERGE_SHARE of the shorter one's height; the first
 * frame they merge at, once a pair. Not over a shoulder (its near one stands in front by design), nor two in one place
 * (within OVERLAP_M: actors_overlap). Each with how far (m,
 * on the ground across the camera) the nearer one moves to leave a gap of PART_GAP_SHARE of the narrower width, the
 * way it stands off already (rideo's x and z). The hiking film's round 42, C1·S5 and S7: Sammy's walks blocked to end
 * in front of Rosie as a camera off to one side sees them, "a visible band of grass between their silhouettes in every
 * frame" asked.
 */
function mergedFigures(
  scene: DeskScene,
  s: ShotData,
): { near: string; far: string; when: string; metres: number; dx: number; dz: number }[] {
  if (!s.camera || s.framing === 'over_shoulder') return [];
  const here = s.subjects.filter((id) => scene.isActor(id));
  if (here.length < 2) return [];
  const out: { near: string; far: string; when: string; metres: number; dx: number; dz: number }[] = [];
  const done = new Set<string>();
  const frames: [number, string][] = [
    [s.frame_start, 'first'],
    [Math.round((s.frame_start + s.frame_end) / 2), 'middle'],
    [s.frame_end, 'last'],
  ];
  for (const [f, when] of frames) {
    const view = scene.camera(s.camera, f);
    if (!view) continue;
    const across = v3norm(v3flat(view.right));
    for (const { near, far } of mergedIn(scene, view, here, f, !!scene.doc.getShotFilm(s.id).scene)) {
      const pair = [near.id, far.id].sort().join('~');
      if (done.has(pair)) continue;
      done.add(pair);
      const wide = Math.min(near.x1 - near.x0, far.x1 - far.x0);
      // across the frame the way the nearer one stands off already (right when on one spot), clear of the other
      const way = Math.sign(near.c.x - far.c.x) || 1;
      const shift = (way > 0 ? far.x1 - near.x0 : near.x1 - far.x0) + PART_GAP_SHARE * wide;
      const metres = shift * near.c.depth * view.tanH;
      out.push({
        near: near.id,
        far: far.id,
        when,
        metres,
        dx: across[0] * way * metres,
        dz: -across[1] * way * metres,
      });
    }
  }
  return out;
}

/**
 * The pairs of `ids` whose figures merge in a view at a frame (mergedFigures), the nearer one of each first. `film`:
 * in a film's picture who sits at another's feet leaves them free from the chest up.
 */
export function mergedIn(
  scene: DeskScene,
  view: CameraView,
  ids: readonly string[],
  frame: number,
  film: boolean,
): { near: FigureBox & { id: string }; far: FigureBox & { id: string } }[] {
  const boxes = ids.flatMap((id) => {
    const x = scene.subject(id, frame);
    const b = x && !x.hidden ? figureBox(view, x) : null;
    return b ? [{ id, ...b, feet: x!.feet, low: x!.height < SITS_LOW * x!.stature }] : [];
  });
  return boxes.flatMap((a, i) =>
    boxes.slice(i + 1).flatMap((b) => {
      if (Math.abs(a.feet[2] - b.feet[2]) >= 0.5) return [];
      // two in one place are actors_overlap
      if (Math.hypot(a.feet[0] - b.feet[0], a.feet[1] - b.feet[1]) < OVERLAP_M) return [];
      // one behind the other: merged with less than a little gap between them; at one depth: one covering the other
      if (!figuresMerge(a, b)) return [];
      const [near, far] = a.c.depth <= b.c.depth ? [a, b] : [b, a];
      return film && near.low && near.y1 < far.c.y ? [] : [{ near, far }];
    }),
  );
}

/**
 * How far to turn those of a shot's cast whose bodies face otherwise than its plan does through its camera at
 * `frame`, in words for its plan_mismatch: for each planned one in frame that holds its heading and its mark over the
 * shot (HEADING_TURN_DEG, HEADING_WALK_M: a walk faces its path, a beat's turn its own), the turn of its facingDeg
 * (rideo's heading) that squares it to the lens on the planned side ('left', 'right': a profile), toward the lens
 * ('camera') or away from it ('away'): a turn, not a heading, so it holds whatever the desk turned the mark by
 * (open.ts); for a host's shot (its blocking model reads it; rideo's own sentences stay rideo's), none for one of a
 * pair facing each other across the set (within 60°, their line nearer across it than down it: their eyeline the
 * camera keeps, the desk opening them to the audience; the hiking film's round 31, C3·S1: Rosie opened toward a
 * wide's lens, told to turn 75° away from Sammy) — one of a pair down the set, one behind the other, is told (the
 * desk opens no such pair: round 52's C1·S2, Sammy 1.3 m in front of Rosie facing her, "facing right" and Rosie
 * "three-quarters left" asked: "Sammy back to camera, Rosie frontal"), and so is one whom the other only walks toward
 * (HEADING_WALK_M: a walk faces its path), none for one held to the set (stand.ts heldToSet: a brace, a hug, a seat),
 * null when
 * there is none (at most two), in a shot over a shoulder (its camera stands by the pair) or with a planned one out
 * of frame (a camera not where the plan's is). Told only "Rosie faces camera left, not right", a
 * blocking turned her no nearer through two passes (the hiking film's round 31, C1·S5: "Rosie planted ... in TRUE
 * RIGHT profile", her heading −21°, toward where Sammy's walk starts).
 */
function facingTurns(scene: DeskScene, s: ShotData, view: CameraView | null, frame: number): string | null {
  if (s.external?.source !== 'host' || !view || !s.layout.length || s.framing === 'over_shoulder')
    return null;
  const seen = layoutView(scene, s, frame, view, { subjectsOnly: true })?.subjects ?? [];
  if (s.layout.some((p) => !seen.find((x) => x.subject === p.subject)?.in_frame)) return null;
  const out: string[] = [];
  for (const p of s.layout) {
    const c = seen.find((x) => x.subject === p.subject)!;
    const sub = scene.subject(p.subject, frame);
    const end = scene.subject(p.subject, s.frame_end);
    if (!sub || !end || sub.hidden || !scene.isActor(p.subject) || facingAgrees(p.facing, c)) continue;
    const now = headingOf(sub.facing);
    if (Math.hypot(end.feet[0] - sub.feet[0], end.feet[1] - sub.feet[1]) > HEADING_WALK_M) continue;
    if (Math.abs(turnTo(now, headingOf(end.facing))) > HEADING_TURN_DEG) continue;
    // one held to the set (a trip braced on a pine's bark, a hug, a seat): its body turned would be taken off what it
    // holds (the hiking film's round 68, C2·S2: told to turn Sammy's braced body 170°, the blocking turned him off the
    // trunk, "Look-back brace has no trunk to brace against")
    if (heldToSet(scene, p.subject, frame)) continue;
    // one of a pair facing each other across the set keeps the pair's eyeline (open.ts opens such a pair to the
    // audience: acrossTheSet, x across it and y down it); one behind the other, the near one's back is to the audience
    const faces = (a: typeof sub, b: typeof sub) => {
      const dx = b.feet[0] - a.feet[0];
      const dy = b.feet[1] - a.feet[1];
      const d = Math.hypot(dx, dy);
      return d > 1e-6 && (a.facing[0] * dx + a.facing[1] * dy) / d > HEADING_FACES_COS;
    };
    const across = (a: typeof sub, b: typeof sub) =>
      Math.abs(b.feet[0] - a.feet[0]) > Math.abs(b.feet[1] - a.feet[1]);
    // one who walks faces its path, not the other: the desk opens no pair with a walker (the hiking film's round 67,
    // C1·S5: Sammy walking past Rosie toward her side of the frame kept her square to the lens, told nothing)
    const walks = (id: string) => {
      const a = scene.subject(id, frame);
      const b = scene.subject(id, s.frame_end);
      return !!a && !!b && Math.hypot(b.feet[0] - a.feet[0], b.feet[1] - a.feet[1]) > HEADING_WALK_M;
    };
    const paired = s.subjects.some((id) => {
      const o = id !== p.subject && scene.isActor(id) ? scene.subject(id, frame) : null;
      return !!o && !o.hidden && !walks(id) && across(sub, o) && faces(sub, o) && faces(o, sub);
    });
    if (paired) continue;
    const right = v3norm(v3flat(view.right));
    const lens = v3norm(v3flat(v3sub(view.position, sub.feet)));
    const to =
      p.facing === 'right'
        ? right
        : p.facing === 'left'
          ? v3mul(right, -1)
          : p.facing === 'camera'
            ? lens
            : v3mul(lens, -1);
    const by = Math.round(turnTo(now, headingOf(to)));
    const name = scene.name(p.subject);
    out.push(
      `${name} faces ${p.facing === 'camera' ? 'the camera' : p.facing} through it with ${name}'s facingDeg about ` +
        `${Math.abs(by)}° ${by > 0 ? 'higher' : 'lower'}`,
    );
  }
  return out.length ? out.slice(0, 2).join('; ') : null;
}

/**
 * What stands in the way of an over-the-shoulder shot's camera, in words for its plan_mismatch: the set piece hiding
 * its far subject (else its near one) from where a composed over-the-shoulder stands behind its near one (solver.ts
 * placeCamera: OTS_COMPOSED_M, on the side of the pair the shot's camera stands); null when that spot sees them both,
 * or the shot frames fewer than two of the cast. A camera stepped in past it loses the near one (solver.ts clearOf):
 * the hiking film's round 30, C1·S3, the trail sign's post between Sammy and Rosie, "no shoulder-owner: Sammy's head
 * is out of frame", which the blocking, told only that Sammy was out of frame, kept.
 */
function shoulderBlocker(scene: DeskScene, s: ShotData, cam: string, frame: number): string | null {
  const view = scene.camera(cam, frame);
  const ids = s.subjects.filter((id) => scene.isActor(id) && !scene.hidden(id, frame));
  const near = ids[0] ? scene.subject(ids[0], frame) : null;
  const far = ids[1] ? scene.subject(ids[1], frame) : null;
  if (!view || !near || !far) return null;
  const spec = { ...shotSpec(scene, s, 0, null, true), compose: true };
  if (spec.angle !== 'over_shoulder') return null;
  const side = lineSide(near.feet, far.feet, view.position);
  const placed = placeCamera(scene, spec, frame, side ? { line: { a: near.feet, b: far.feet, side } } : {});
  const c = finishCamera(scene, spec, frame, placed);
  const rays = scene.solidRays(frame);
  for (const sub of [far, near]) {
    const hit = hiddenBehind(rays, c.position, [sub.chest, sub.eyes]);
    if (hit)
      return (
        `the ${hit.label} stands between ${scene.name(ids[0]!)} and ${scene.name(ids[1]!)}, in the way of a ` +
        `camera over ${scene.name(ids[0]!)}'s shoulder (move it, or them, so nothing stands between them)`
      );
  }
  return null;
}

/**
 * How many times as far from an over-the-shoulder's camera as its near subject its far one stands where shoulderRoom
 * would stand the near one: the near one that much larger in the frame, a shoulder before the far one.
 */
const OTS_DEPTH_RATIO = 1.8;
/** Below this many times as far (the far one from the camera as the near one), shoulderRoom says where to stand. */
const OTS_DEPTH_LEAST = 1.4;
/** How far round (degrees, from the camera) the near one may stand off the far one to stand between it and the camera. */
const OTS_BETWEEN_DEG = 35;

/**
 * Where an over-the-shoulder shot's near subject stands too near its far one for the camera to film it as a shoulder,
 * in words for its plan_mismatch: the camera, standing back for the far one (all of one who settles in it: solver.ts
 * shoulderKept), stands so far behind the near one that the far one stands less than OTS_DEPTH_LEAST as far from it,
 * the two figures much the same size. Names how far apart they stand and where the near one would stand, toward the
 * camera from the far one, for the far one to stand OTS_DEPTH_RATIO as far from it; null when it stands so already, or
 * not between the far one and the camera. The hiking film's round 46, C2·S4: Rosie 0.45 m in front of Sammy, who sits
 * down in the shot, the camera 2.2 m behind her: "Not an over-shoulder — Rosie is a full figure at centre".
 */
function shoulderRoom(scene: DeskScene, s: ShotData, cam: string, frame: number): string | null {
  const view = scene.camera(cam, frame);
  const ids = s.subjects.filter((id) => scene.isActor(id) && !scene.hidden(id, frame));
  const near = ids[0] ? scene.subject(ids[0], frame) : null;
  const far = ids[1] ? scene.subject(ids[1], frame) : null;
  if (!view || !near || !far) return null;
  const to = (p: Readonly<Vec3>) => [p[0] - view.position[0], p[1] - view.position[1]] as const;
  const [n, f] = [to(near.feet), to(far.feet)];
  const [dn, df] = [Math.hypot(n[0], n[1]), Math.hypot(f[0], f[1])];
  // the near one nearer the camera than the far one, by less than OTS_DEPTH_LEAST
  if (dn < 1e-6 || df <= dn || df / dn >= OTS_DEPTH_LEAST) return null;
  // between them: the near one within OTS_BETWEEN_DEG of the far one as the camera sees them
  if ((n[0] * f[0] + n[1] * f[1]) / (dn * df) < Math.cos((OTS_BETWEEN_DEG * Math.PI) / 180)) return null;
  const apart = Math.hypot(near.feet[0] - far.feet[0], near.feet[1] - far.feet[1]);
  const want = df * (1 - 1 / OTS_DEPTH_RATIO);
  const at = [far.feet[0] - (f[0] / df) * want, far.feet[1] - (f[1] / df) * want];
  const [a, b] = [scene.name(ids[0]!), scene.name(ids[1]!)];
  return (
    `${a} stands ${apart.toFixed(2)} m from ${b}, the camera ${dn.toFixed(1)} m behind ${a}, so ${a} shows nearly as ` +
    `large as ${b}, not as a shoulder: stand ${a} about ${want.toFixed(1)} m from ${b} toward the camera, about ` +
    `(x ${at[0]!.toFixed(2)}, z ${(-at[1]!).toFixed(2)})`
  );
}

/**
 * subject_blocked: the shot's subjects that a set piece, a landmark or a prop hides from its camera: at
 * a frame the shot samples where the subject is in the picture, every sight line from the camera to its
 * head, chest and hips meets the piece's geometry short of the subject (stand.ts hiddenBehind; what the
 * subject holds left out). A pine between the camera and a child, a footbridge's deck between a camera
 * under it and the child on it. Actors hiding a subject are occluded_subject's, and a camera in a piece
 * camera_inside's (that frame is left to it).
 */
function subjectsBlocked(scene: DeskScene, s: ShotData, cam: string, frames: readonly number[]): DeskIssue[] {
  const out: DeskIssue[] = [];
  for (const id of s.subjects) {
    // the people a shot frames (a sign or a stream it frames too stands behind what it stands behind)
    if (!scene.objects.has(id) || !scene.isActor(id)) continue;
    const found = new Map<string, { label: string; frames: number[] }>();
    for (const f of frames) {
      const hit = subjectBehind(scene, cam, id, f);
      if (!hit) continue;
      const was = found.get(hit.owner) ?? { label: hit.label, frames: [] };
      was.frames.push(f);
      found.set(hit.owner, was);
    }
    for (const [owner, hit] of found)
      out.push(
        issue(
          'subject_blocked',
          s.id,
          [id, owner],
          `${scene.name(id)} is hidden behind ${hit.label} from the camera of shot ${shotLabel(s)} (frame${hit.frames.length > 1 ? 's' : ''} ${hit.frames.join(', ')}): ` +
            'move them out from behind it, or film them from another side',
        ),
      );
  }
  return out;
}

/** The piece that hides somebody in the picture of a camera at a frame (subject_blocked), null for none. */
export function subjectBehind(
  scene: DeskScene,
  cam: string,
  id: string,
  frame: number,
): { owner: string; label: string } | null {
  if (scene.hidden(id, frame)) return null;
  const sub = scene.subject(id, frame);
  const view = scene.camera(cam, frame);
  if (!sub || !view) return null;
  if (![sub.feet, sub.chest, sub.head].some((q) => inPicture(projectPoint(view, q)))) return null;
  // a camera in a piece is camera_inside's (by its test: in the box, and in the geometry)
  if (scene.cameraIn(view.position, frame)) return null;
  const hips: Vec3 = [
    (sub.feet[0] + sub.chest[0]) / 2,
    (sub.feet[1] + sub.chest[1]) / 2,
    (sub.feet[2] + sub.chest[2]) / 2,
  ];
  const holds = (owner: string) =>
    (scene.objects.get(owner)?.constraints ?? []).some((c) => c.type === 'CHILD_OF' && c.target === id);
  return hiddenBehind(scene.viewRays(frame), view.position, [sub.head, sub.chest, hips], holds);
}

/** Whether a subject's eyes (a thing's middle) are in the picture of a camera at a frame; null: it is not there. */
export function subjectInFrame(scene: DeskScene, cam: string, id: string, frame: number): boolean | null {
  const view = scene.camera(cam, frame);
  const sub = scene.subject(id, frame);
  if (!view || !sub || sub.hidden) return null;
  const p = projectPoint(view, sub.actor ? sub.eyes : sub.center);
  return Number.isFinite(p.x) && Math.abs(p.x) <= 1 && p.y >= -1 && p.y <= 1.15;
}

/** A desk physics body: baked by a bake (its keys) or simulated live, and the frame it floats from (null: never). */
interface WaterBody {
  id: string;
  baked: boolean;
  floats: number | null;
  /**
   * How far its geometry reaches from its origin (m, in its own units: times its world scale), or
   * null when meshes below it move with it (its bounds are measured at every frame read).
   */
  reach: number | null;
}

/** The scene's physics bodies: baked ones (rigid_body_baked) and those the simulation moves. */
function physicsBodies(scene: DeskScene): WaterBody[] {
  const out: WaterBody[] = [];
  for (const o of scene.objects.values()) {
    if (o.type !== 'MESH') continue;
    const baked = !!o.custom_props && RIGID_BODY_BAKED_PROP in o.custom_props;
    if (!baked && !isSimulatedBody(o)) continue;
    let reach: number | null = null;
    const mesh = o.data && !scene.children(o.id).length ? scene.doc.getMesh(o.data) : null;
    if (mesh) {
      reach = 0;
      const p = mesh.positions;
      for (let i = 0; i + 2 < p.length; i += 3) reach = Math.max(reach, Math.hypot(p[i], p[i + 1], p[i + 2]));
    }
    out.push({ id: o.id, baked, floats: deskNumber(o, DESK_PROPS.floats), reach });
  }
  return out;
}

/**
 * Whether body `b` may be in water at `frame`, from its origin and reach alone (cheap): water within
 * its reach of its origin across the floor, at a height its geometry could touch (WATER_TOUCH_M above
 * its lowest point at most) or be over (WATER_UNDER_M under its highest at most). False: it is not
 * in water, whatever its bounds; true: they decide.
 */
function mayBeInWater(scene: DeskScene, b: WaterBody, frame: number): boolean {
  if (b.reach === null) return true;
  const m = scene.world(b.id, frame);
  const scale = Math.max(
    Math.hypot(m[0], m[1], m[2]),
    Math.hypot(m[4], m[5], m[6]),
    Math.hypot(m[8], m[9], m[10]),
  );
  const r = b.reach * scale;
  if (!Number.isFinite(r)) return true;
  return waterNear(
    scene,
    [m[12] - r, m[13] - r],
    [m[12] + r, m[13] + r],
    m[14] - r - WATER_TOUCH_M,
    m[14] + r + WATER_UNDER_M,
    frame,
  );
}

/** A box on the floor (XY). */
interface FloorBox {
  min: [number, number];
  max: [number, number];
}

/**
 * Whether body `id` may come over water: false only when no footprint of still water (`water`, null
 * when a piece moves) meets the floor box its keys hold it in (keyedReach). It spares the reading,
 * frame by frame, of the bodies baked far from any water.
 */
function mayReachWater(scene: DeskScene, id: string, water: readonly WaterSurface[] | null): boolean {
  if (!water) return true;
  const reach = keyedReach(scene, id);
  return (
    !reach ||
    water.some(
      (w) =>
        reach.min[0] <= w.max[0] &&
        reach.max[0] >= w.min[0] &&
        reach.min[1] <= w.max[1] &&
        reach.max[1] >= w.min[1],
    )
  );
}

/**
 * The floor box body `id`'s geometry stays in at every frame, from the keys of its own channels and
 * its parents' alone: each location within the values its keys take (a Bezier segment stays within
 * its control points, which lie at most a third of the curve's range beyond them), any rotation, the
 * largest scale. Null when more than those channels moves it (DeskScene.motionSpan), when objects
 * below it could move on their own, or without geometry.
 */
function keyedReach(scene: DeskScene, id: string): FloorBox | null {
  const o = scene.objects.get(id);
  if (!o || !scene.motionSpan(id) || scene.children(id).length) return null;
  const mesh = o.type === 'MESH' && o.data ? scene.doc.getMesh(o.data) : null;
  if (!mesh || mesh.positions.length < 3) return null;
  // the geometry within r of the origin of each object up the chain in turn
  let r = 0;
  const p = mesh.positions;
  for (let i = 0; i + 2 < p.length; i += 3) r = Math.max(r, Math.hypot(p[i], p[i + 1], p[i + 2]));
  const seen = new Set<string>();
  for (let cur: ObjectData | undefined = o; cur && !seen.has(cur.id);) {
    seen.add(cur.id);
    const t = channelRanges(scene, cur);
    if (!t) return null;
    const parent: ObjectData | undefined = cur.parent ? scene.objects.get(cur.parent) : undefined;
    if (!parent) {
      const g = t.scale * r;
      return {
        min: [t.location[0][0] - g, t.location[1][0] - g],
        max: [t.location[0][1] + g, t.location[1][1] + g],
      };
    }
    r = Math.hypot(...t.location.map(([a, b]) => Math.max(Math.abs(a), Math.abs(b)))) + t.scale * r;
    cur = parent;
  }
  return null;
}

/**
 * The values object `o`'s location takes, per axis, and the largest its scale takes, from its unmuted
 * F-curves (else its stored values); null when one is not finite.
 */
function channelRanges(
  scene: DeskScene,
  o: ObjectData,
): { location: [number, number][]; scale: number } | null {
  const curves = scene.objectCurves(o.id);
  if (!curves) return null;
  const range = (path: 'location' | 'scale', i: number): [number, number] => {
    const keys = curves.find((c) => c.fc.path === path && c.fc.index === i)?.keys;
    if (!keys) return [o[path][i], o[path][i]];
    let lo = Infinity;
    let hi = -Infinity;
    for (const k of keys) {
      lo = Math.min(lo, k.value);
      hi = Math.max(hi, k.value);
    }
    const pad = keys.some((k) => k.interpolation === 'BEZIER') ? (hi - lo) / 3 : 0;
    return [lo - pad, hi + pad];
  };
  const location = [0, 1, 2].map((i) => range('location', i));
  const scale = Math.max(...[0, 1, 2].map((i) => Math.max(...range('scale', i).map(Math.abs))));
  return [...location.flat(), scale].every(Number.isFinite) ? { location, scale } : null;
}

/**
 * body_in_water: the physics bodies in water in a shot's frame without floating: the middle of their
 * geometry over a water piece, their bottom touching its surface (WATER_TOUCH_M) or under it (but
 * not more than WATER_UNDER_M wholly under it: a basin raised above them), at frames the shot shows
 * that middle, unless desk.physics_bake let them float from there (desk_floats). A keyed body is
 * read on every frame (cheap: its keys alone place it), so that a bounce off the water between two
 * samples is seen; a body the simulation moves on the shot's samples. Its bounds are measured only
 * at frames its origin and reach do not rule water out (mayBeInWater). (The caller leaves out the
 * bodies whose keys keep them away from all water: mayReachWater.)
 */
function bodiesInWater(
  scene: DeskScene,
  s: ShotData,
  cam: string,
  samples: readonly number[],
  bodies: readonly WaterBody[],
): DeskIssue[] {
  const out: DeskIssue[] = [];
  let every: number[] | null = null;
  for (const b of bodies) {
    // where it is in water, read once per frame its keys move it (before and after them it stands still)
    const span = scene.motionSpan(b.id);
    const frames = span
      ? (every ??= Array.from({ length: s.frame_end - s.frame_start + 1 }, (_, i) => s.frame_start + i))
      : samples;
    const states = new Map<number, { c: Vec3; hit: WaterHit } | null>();
    const state = (f: number) => {
      const g = !span ? f : span[0] > span[1] ? s.frame_start : Math.min(span[1], Math.max(span[0], f));
      let st = states.get(g);
      if (st === undefined) {
        st = null;
        if (mayBeInWater(scene, b, g) && !scene.hidden(b.id, g)) {
          const box = scene.bounds(b.id, g);
          const c = boxCenter(box);
          const hit = waterAt(scene, [c[0], c[1], box.min[2]], g);
          if (
            hit &&
            box.min[2] <= hit.surface_z + WATER_TOUCH_M &&
            box.max[2] >= hit.surface_z - WATER_UNDER_M
          )
            st = { c, hit };
        }
        states.set(g, st);
      }
      return st;
    };
    const at = (f: number): WaterHit | null => {
      if (b.floats !== null && f >= b.floats) return null;
      const st = state(f);
      const view = st && scene.camera(cam, f);
      return st && view && inPicture(projectPoint(view, st.c)) ? st.hit : null;
    };
    const runs = waterRuns(frames, at);
    if (!runs.length) continue;
    const named = modelRootOf(scene.doc, b.id)?.id ?? b.id;
    for (const group of byPiece(runs)) {
      const water = group[0].hit;
      out.push(
        issue(
          'body_in_water',
          s.id,
          [named, water.owner],
          `${scene.name(named)} is in the water of ${water.label} in shot ${shotLabel(s)} (${runsWord(group)}) and ` +
            'does not float: re-aim desk.physics_throw (or the push or drop) so that it comes down on dry ground, ' +
            `or ${b.baked ? 'release it again and ' : ''}bake it with desk.physics_bake {water: 'float'} so that ` +
            'it floats',
        ),
      );
    }
  }
  return out;
}

/** The camera below the set's ground (inside its footprint), as a camera_inside hit. */
function belowGround(scene: DeskScene, p: Readonly<Vec3>): { owner: string; label: string } | null {
  for (const o of scene.objects.values()) {
    if (deskProp(o, DESK_PROPS.role) !== 'set' || deskProp(o, DESK_PROPS.label) !== 'ground') continue;
    const b = scene.bounds(o.id, scene.doc.getScene().frame_start);
    if (
      p[0] >= b.min[0] &&
      p[0] <= b.max[0] &&
      p[1] >= b.min[1] &&
      p[1] <= b.max[1] &&
      p[2] < b.max[2] - 1e-3
    )
      return { owner: o.id, label: 'the ground' };
  }
  return null;
}

/**
 * A jump cut between consecutive shots: a cut (not a continuous shot) between the same subjects, the
 * camera direction to them turned less than JUMP_CUT_DEG and their screen size within
 * JUMP_CUT_SIZE_RATIO. Returns the turn in degrees, or null.
 */
/** The camera's turn (degrees) when the cut from `prev` to `s` is a jump cut (see the check), else null. */
export function jumpCut(scene: DeskScene, prev: ShotData, s: ShotData): number | null {
  if (!prev.camera || !s.camera) return null;
  return jumpCutViews(
    scene,
    prev,
    scene.camera(prev.camera, prev.frame_end),
    s,
    scene.camera(s.camera, s.frame_start),
  );
}

/**
 * The camera's turn (degrees) when the cut from `prev`, seen through `va` at its last frame, to `s`, seen through `vb`
 * at its first, is a jump cut (jumpCut, for views not yet keyed), else null.
 */
export function jumpCutViews(
  scene: DeskScene,
  prev: ShotData,
  va: CameraView | null,
  s: ShotData,
  vb: CameraView | null,
): number | null {
  if (s.continuity === 'continuous' || !s.subjects.length) return null;
  const same =
    prev.subjects.length === s.subjects.length && s.subjects.every((id) => prev.subjects.includes(id));
  if (!same) return null;
  const ca = centroid(scene, prev.subjects, prev.frame_end);
  const cb = centroid(scene, s.subjects, s.frame_start);
  if (!va || !vb || !ca || !cb) return null;
  const turn = angleBetween(v3sub(va.position, ca), v3sub(vb.position, cb));
  if (turn >= JUMP_CUT_DEG) return null;
  const sa = screenSize(scene, va, prev.subjects, prev.frame_end);
  const sb = screenSize(scene, vb, s.subjects, s.frame_start);
  if (!(sa > 0 && sb > 0) || Math.min(sa, sb) / Math.max(sa, sb) < JUMP_CUT_SIZE_RATIO) return null;
  return turn;
}

/** Active rigid bodies the scene simulates live (not baked to keys). */
function unbakedBodies(doc: SceneDoc, scene: DeskScene): string[] {
  if (!sanitizeRigidBodyWorld(doc.getScene().rigidbody_world).enabled) return [];
  const out: string[] = [];
  for (const o of scene.objects.values()) {
    const rb = sanitizeRigidBody(o.rigid_body);
    if (rb && rb.enabled && rb.type === 'ACTIVE' && !rb.kinematic) out.push(o.id);
  }
  return out;
}

function summarize(shots: number, issues: readonly DeskIssue[]): string {
  const count = (sev: DeskIssueSeverity) => issues.filter((i) => i.severity === sev).length;
  const e = count('error');
  const w = count('warning');
  const n = count('info');
  if (!issues.length) return `${shots} shot${shots === 1 ? '' : 's'} checked: no issues`;
  const codes = [...new Set(issues.map((i) => i.code))].join(', ');
  return `${shots} shot${shots === 1 ? '' : 's'} checked: ${e} error${e === 1 ? '' : 's'}, ${w} warning${w === 1 ? '' : 's'}, ${n} info (${codes})`;
}

/** The floor points of the main pair in a shot (for callers that draw the line). */
export function shotLinePoints(doc: SceneDoc, shot: ShotData): { a: Vec3; b: Vec3 } | null {
  const scene = new DeskScene(doc);
  const line = lineOfAction(scene);
  return line ? pairPoints(scene, [line.a, line.b], shot.frame_start) : null;
}

/**
 * Whether words put the set piece labelled `label` behind a shot's subjects: it fills, forms or is in the background
 * or backdrop ("Pine wall and open sky fill the background"), stands behind them ("Fern bank and dark trunks behind
 * her"), or the background shows it; not one the words stand the camera at ("from the fern-bank side").
 */
export function backgroundNamed(words: string, label: string): boolean {
  const parts = label.toLowerCase().match(/[a-z]+/g);
  if (!parts?.length) return false;
  const text = words.toLowerCase();
  const name = `${parts.join('[\\s-]+')}s?`;
  if (new RegExp(`\\bfrom (?:the )?${name}\\b|\\b${name}[\\s-]+side\\b`).test(text)) return false;
  return [
    new RegExp(
      `\\b${name}\\b[^.;:,]{0,40}\\b(?:fills?|filling|forms?|forming|makes?|is in|are in|in|across) (?:the |a )?(?:whole |entire )?(?:background|backdrop)\\b`,
    ),
    new RegExp(`\\b${name}\\b(?: and [a-z -]{0,30})? behind (?:him|her|them|it|both|the (?:pair|two))\\b`),
    new RegExp(`\\b(?:background|backdrop) (?:of|is|shows?|holds?)\\b[^.;:]{0,30}\\b${name}\\b`),
  ].some((re) => re.test(text));
}

/**
 * Words keeping one on its mark through its shot ("no travel across frame", "stays planted", "both boots planted"):
 * not one that never walks somewhere ("never walks to centre": the hiking film's round 50, C1·S7, which kept Sammy
 * from the walk that was the scene's escalation), nor one kept from travelling only toward or away from the camera
 * ("total travel one boot-length, no travel toward the lens": the hiking film's round 59, C3·S3, which kept Rosie on
 * the last boards of the footbridge her one step was to leave, "Rosie never leaves the deck in S3").
 */
const NO_TRAVEL =
  /\b(?:no (?:travel|walking|steps?|walk(?: across)?)\b(?!\s+(?:(?:toward|towards|to|into|at|away from)(?:\s+or\s+(?:toward|towards|away from))?\s+(?:the\s+)?(?:lens|camera|viewer|audience)|in depth)\b)|without (?:travell?ing|walking|moving|a step)\b|(?:does not|doesn't|never) (?:travels?|walks?|moves?|steps?)\b(?!\s+(?:to|toward|towards|into|onto|past|across|through|over|up to)\b)|stays? planted\b|(?:feet|boots) (?:stay |kept |remain )?planted\b|neither (?:figure|of them) (?:changes position|moves)\b)/g;
/**
 * Words before a name that make it the object of what precedes it, not whom the words after keep ("head only tracking
 * Sammy … she never walks", "watching Rosie"): stepsKept. Any word ending in "ing" too.
 */
const OBJECT_LEAD: ReadonlySet<string> = new Set([
  'at',
  'to',
  'toward',
  'towards',
  'with',
  'beside',
  'behind',
  'past',
  'than',
  'from',
  'of',
  'on',
  'onto',
  'into',
  'after',
  'before',
  'near',
  'by',
  'for',
  'over',
  'under',
  'follows',
  'watches',
  'eyes',
  'faces',
  'tracks',
]);
/**
 * Words keeping one to a step ("one step only", "one step, no travel across frame", "One clear step: leading boot
 * lands …"): one step, or a single, of one of a few kinds (clear, small, careful, …), ending its words or followed by
 * "only" or a stop; or one its words measure, whatever follows it ("one boot-length step frame right onto the flush
 * far gravel"). The hiking film's round 49, C3·S3: "One clear step: leading boot lands on the flush far gravel …
 * no further travel", blocked as a 1.9 m walk the step check never read, "Rosie walks the deck toward the lens"; its
 * round 59, C3·S7: "One boot-length step only: Sammy sets his leading boot flat on the flush far gravel", blocked as
 * a 0.8 m walk, "S7 travels far more than one boot-length".
 */
const STEP_KINDS =
  '(?:(?:clear|small|short|careful|quick|firm|deliberate|tentative|hesitant|single|big|long|full|decisive|slow|light|tiny|clean|sure) )?';
const ONE_STEP = new RegExp(
  String.raw`\b(?:one|a single) ${STEP_KINDS}(?:(?:boot|foot|shoe|stride|pace)[- ]length ${STEP_KINDS}step\b|step\b(?=\s*(?:only\b|[,:;.\u2014\u2013-]|$)))`,
  'g',
);
/**
 * Words keeping one to half a step ("a half-step to her right", "half a step", "half a pace"): half a step's travel,
 * more than words that keep it on its mark allow (the hiking film's round 70, C3·S2: "Without travelling across the
 * frame, she puts her leading boot down on the far gravel a half-step to her right", kept on her mark, "Rosie never
 * steps off the deck").
 */
const HALF_STEP = /\b(?:a half[- ](?:step|pace)|half a (?:step|pace))\b/g;
/** Words putting a step before one is kept on its mark ("she stays planted … for the rest of the shot"). */
const AFTER_A_STEP = /\b(?:for|through) the rest of the shot\b|\bfrom then on\b/;
/**
 * A step (m per metre of the walker's height), and the steps a walk kept to some may take besides them (a seated one
 * stood up stands half a metre off where it sat).
 */
export const STEP_SHARE = 0.4;
export const STEP_SLACK = 1.5;

/**
 * Whether a shot's words (its notes) keep the one of its cast named `name` (of the shot's cast, `names`) to a step
 * (ONE_STEP), half a step (HALF_STEP) or on its mark (NO_TRAVEL): words whose sentence names it last of `names` before
 * them as its subject (not right after a word making it an object: OBJECT_LEAD, "watching Rosie"), or with that one
 * ("Sammy and Rosie"), or names none of them; the most steps any such words allow (1 for one step, 0.5 for half of
 * one, else 0) and the words. Null when none keep
 * it. The hiking film's round 50, C1·S7: "head only tracking Sammy … — she never walks to centre", read as Sammy kept
 * on his mark, his two strides the scene's escalation dropped: "the scene ends with both pandas still at the sign". The
 * hiking film's rounds 29 and 30, C3·S3: "one step, no travel across frame", blocked as a 1.5 m walk across it and
 * kept through every re-blocking, the desk's checks saying nothing of it ("Rosie walks 1.5 m against 'one step'").
 */
export function stepsKept(
  words: string,
  name: string,
  names: readonly string[],
): { steps: number; said: string } | null {
  const text = words.toLowerCase();
  const me = name.toLowerCase();
  let found: { steps: number; said: string } | null = null;
  for (const [re, steps] of [
    [NO_TRAVEL, 0],
    [HALF_STEP, 0.5],
    [ONE_STEP, 1],
  ] as const)
    for (const m of text.matchAll(re)) {
      const who = clauseSubjects(text.slice(sentenceStart(text, m.index), m.index), names);
      if (who.size && !who.has(me)) continue;
      const end = text.slice(m.index).search(/[.;!?\n]/);
      const rest = text.slice(m.index, end < 0 ? undefined : m.index + end);
      // kept on its mark for the rest of the shot: after a step
      const allowed = steps > 0 ? steps : AFTER_A_STEP.test(rest) ? 1 : 0;
      if (!found || allowed > found.steps)
        found = {
          steps: allowed,
          said: words
            .slice(m.index, m.index + rest.length)
            .trim()
            .slice(0, 60),
        };
    }
  return found;
}

/** Where the sentence of lower-cased `text` holding index `at` begins: after its last stop not inside a number. */
function sentenceStart(text: string, at: number): number {
  for (let i = at - 1; i >= 0; i--) {
    const c = text[i]!;
    if (c === '!' || c === '?' || c === ';' || c === '\n') return i + 1;
    if (c === '.' && !(/\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? ''))) return i + 1;
  }
  return 0;
}

/**
 * The ones of the cast `names` (lower-cased) a sentence's words before some words of it (`clause`, lower-cased) make
 * their subject: the last of them it names, not right after a word making it an object (OBJECT_LEAD, any word ending
 * in "ing": "tracking Sammy"), and those named with it ("Sammy and Rosie", "Sammy, Rosie"); none when it names none
 * (the words are then everyone's).
 */
function clauseSubjects(clause: string, names: readonly string[]): Set<string> {
  const named: { name: string; at: number; end: number }[] = [];
  for (const n of names) {
    const low = n.toLowerCase();
    for (const hit of clause.matchAll(
      new RegExp(String.raw`\b${low.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\b`, 'g'),
    )) {
      const lead = /([a-z]+)\W*$/.exec(clause.slice(0, hit.index))?.[1] ?? '';
      if (OBJECT_LEAD.has(lead) || /ing$/.test(lead)) continue;
      named.push({ name: low, at: hit.index, end: hit.index + low.length });
    }
  }
  named.sort((a, b) => a.at - b.at);
  const who = new Set<string>();
  for (let i = named.length - 1; i >= 0; i--) {
    const between = i < named.length - 1 ? clause.slice(named[i]!.end, named[i + 1]!.at) : '';
    if (who.size && !/^\s*(?:,|and|&|or)\s*$/.test(between)) break;
    who.add(named[i]!.name);
  }
  return who;
}

/**
 * Words timing when a walk or a step arrives (arrivalSaid): in, within, over or during the first or opening second,
 * half-second, two, three, four or N seconds, or half, third or quarter of the shot ("steps a short pace to frame right
 * in the first second").
 */
const ARRIVAL_WITHIN =
  /\b(?:in|within|over|during|inside) the (?:first|opening) (half[- ]second|second|(?:two|three|four|\d+(?:\.\d+)?) seconds|half|third|quarter)\b/g;
/** The same by a moment: by mid-shot, the shot's middle or halfway point, or N seconds ("settles beside it by mid-shot"). */
const ARRIVAL_BY =
  /\bby (?:(mid-?shot|the (?:shot's )?(?:middle|midpoint|half-?way(?: point)?))|(\d+(?:\.\d+)?)\s*(?:s|secs?|seconds?)\b)/g;
/** Words of a walk or a step (arrivalSaid): a timing in a sentence without one before it times something else. */
const TRAVEL_WORDS =
  /\b(?:steps?|stepping|stepped|paces?|strides?|striding|walks?|walking|trots?|trotting|crosses|crossing|lands?|landing|settles?|settling|plants?|planting|arrives?|arriving|reaches|reaching)\b/;
/** Seconds a count's word names. */
const COUNT_WORDS: Readonly<Record<string, number>> = { two: 2, three: 3, four: 4 };

/** The seconds into a shot of `duration` s timing `m` names (ARRIVAL_WITHIN's, else ARRIVAL_BY's: `by`). */
function arrivalSec(m: RegExpMatchArray, duration: number, by: boolean): number | null {
  if (by) return m[1] ? duration / 2 : m[2] ? Number(m[2]) : null;
  const w = m[1]!;
  if (/^half[- ]second$/.test(w)) return 0.5;
  if (w === 'second') return 1;
  if (w === 'half') return duration / 2;
  if (w === 'third') return duration / 3;
  if (w === 'quarter') return duration / 4;
  const n = w.split(' ')[0]!;
  const sec = COUNT_WORDS[n] ?? Number(n);
  return Number.isFinite(sec) ? sec : null;
}

/**
 * When a shot's words (its notes) time the walk or step of the one of its cast named `name` (of the shot's cast,
 * `names`) to arrive, in seconds into the shot of `duration` s: a timing (ARRIVAL_WITHIN, ARRIVAL_BY) after words of a
 * walk or step (TRAVEL_WORDS) in its sentence, whose subject is that one (as stepsKept reads it) or who names none of
 * the cast; the latest such inside the shot, else null. The hiking film's round 51, C1·S7: "Rosie lifts one boot clear
 * of the grass and steps a short pace to frame right in the first second (0.48→0.52), plants with a visible settle,
 * then holds", blocked as a walk taking the whole shot: "Rosie walks the whole of S7 instead of one short pace".
 */
export function arrivalSaid(
  words: string,
  name: string,
  names: readonly string[],
  duration: number,
): number | null {
  const text = words.toLowerCase();
  const me = name.toLowerCase();
  let found: number | null = null;
  for (const [re, by] of [
    [ARRIVAL_WITHIN, false],
    [ARRIVAL_BY, true],
  ] as const)
    for (const m of text.matchAll(re)) {
      const clause = text.slice(sentenceStart(text, m.index), m.index);
      if (!TRAVEL_WORDS.test(clause)) continue;
      const who = clauseSubjects(clause, names);
      if (who.size && !who.has(me)) continue;
      const sec = arrivalSec(m, duration, by);
      if (sec === null || sec <= 0 || sec >= duration) continue;
      found = found === null ? sec : Math.max(found, sec);
    }
  return found;
}

/** Points sampled across a piece's bounds at its middle height (a wall seen in part is seen). */
const BACKGROUND_SAMPLES = 9;

/**
 * The labels of the set pieces `words` put behind a shot's subjects (backgroundNamed) that show nowhere behind them
 * through `view` at `frame`: none of BACKGROUND_SAMPLES points across the piece, at its middle height up to a metre
 * up, in the picture and half a metre beyond the furthest subject it frames (the hiking film's round 26, C1·S4:
 * "Pine wall and open sky fill the background", filmed looking out over the meadow, "S4 has no pine wall").
 */
export function backgroundsMissing(
  scene: DeskScene,
  view: CameraView,
  frame: number,
  words: string,
  shown: readonly ShotLayoutEntry[],
): string[] {
  const far = Math.max(0, ...shown.filter((c) => c.in_frame).map((c) => c.depth));
  const out: string[] = [];
  for (const l of scene.landmarks(frame)) {
    if (!l.label || out.includes(l.label) || !backgroundNamed(words, l.label)) continue;
    const { min, max } = l.bounds;
    const z = min[2] + Math.min(max[2] - min[2], 2) / 2;
    const across = max[0] - min[0] >= max[1] - min[1] ? 0 : 1;
    const seen = Array.from({ length: BACKGROUND_SAMPLES }, (_, k) => {
      const t = k / (BACKGROUND_SAMPLES - 1);
      const p: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, z];
      p[across] = min[across] + t * (max[across] - min[across]);
      return projectPoint(view, p);
    }).some((p) => inPicture(p, 1) && p.depth > far + 0.5);
    if (!seen) out.push(l.label);
  }
  return out;
}
