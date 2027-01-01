import type { Vec3 } from '../math/types';
import type { SceneDoc } from '../doc/scene-doc';
import type { DeskAngle, DeskFacing, DeskLayoutEntry, DeskSide, ShotData } from '../doc/types';
import { findShotIndex, getShots, setShots } from './shots';
import {
  DeskScene,
  inPicture,
  projectPoint,
  v3dot,
  v3flat,
  v3norm,
  v3sub,
  viewFromPose,
  type CameraView,
} from './layout';
import {
  CLEAR_VIEW_RISES,
  TRAVEL_ACROSS_M,
  bodySeen,
  clearView,
  lineSide,
  shotSpec,
  type BodySeen,
  type FrameSize,
  type LinePoints,
  type SolveSpec,
  type SolvedCamera,
} from './solver';
import {
  applyCameraMove,
  cameraHolds,
  fitShotCamera,
  fitShotCameraKeeping,
  shotFitReport,
  travelOf,
  viewTarget,
  type CameraPose,
  type FitReport,
} from './moves';
import { movingFrames, shotPace } from './moving';

/*
 * Plan fitting (spec §6; rideo's shotLayout, planAgreement, alignLayoutToPlan and
 * fitCameraToPlan): where a shot's subjects land on screen through its camera (rideo's frame
 * thirds at ±0.33, facings by the cosines of 35° and 70°), how that agrees with the shot's
 * planned layout, and the camera refitted to agree with it: the existing camera stays when it
 * agrees, else the first of front, both three-quarters, both profiles, back (and both
 * over-the-shoulder sides) that agrees, else the one that agrees most. The plan wins over the line.
 */

/** rideo's frame thirds: a subject projected left of −LAYOUT_THIRD is left, right of +LAYOUT_THIRD right. */
export const LAYOUT_THIRD = 0.33;
/** Within this many degrees of the camera, one faces it (FACING_COS_TOWARD). */
export const FACING_TOWARD_DEG = 35;
/** Facing thresholds (cosines of the angle to the camera): within 35° faces the camera, beyond 70° faces a side. */
export const FACING_COS_TOWARD = Math.cos((FACING_TOWARD_DEG * Math.PI) / 180);
export const FACING_COS_SIDE = Math.cos((70 * Math.PI) / 180);
/**
 * A host's previz (layoutView `faces`): one facing a side whose face is turned further round than 110° from the
 * lens is away, its face lost (a back three-quarter: the hiking film's round 21, Rosie "in three-quarter back view"
 * counted as facing left).
 */
export const FACE_LOST_COS = Math.cos((110 * Math.PI) / 180);

/** rideo's six facings on screen (the plan's four plus the three-quarter turns). */
export type ViewFacing = 'camera' | 'away' | 'left' | 'right' | 'camera_left' | 'camera_right';

/** A subject as it is on screen at one frame of a shot. */
export interface ShotLayoutEntry {
  subject: string;
  name: string;
  /** An actor (rideo's characters; the blocking line names only them). */
  actor: boolean;
  /** In the picture: x to the right and y up in [−1, 1] (NaN behind the camera). */
  x: number;
  y: number;
  /** Distance from the camera along its view axis (m); smaller is the foreground. */
  depth: number;
  in_frame: boolean;
  /** Third of the frame (centre when it cannot be projected). */
  side: DeskSide;
  /** Which way it faces on screen in the plan's words (a three-quarter turn faces the camera). */
  facing: DeskFacing;
  /** The side of a three-quarter turn (rideo's camera_left / camera_right), else null. */
  turn: 'left' | 'right' | null;
  depth_label: 'foreground' | 'background' | null;
  /** Out of frame at its edge in the foreground (the shoulder of an over-the-shoulder shot). */
  edge: 'left' | 'right' | null;
  /** Where it moves to by the end of the shot (null when it stays). */
  to: { side: DeskSide; toward: 'camera' | 'away' | null } | null;
  /**
   * Which way its face reads on screen by itself, when that differs from how its body faces (a head turned with a
   * look: the blocking line says it), else null or absent.
   */
  head?: ScreenFacing | null;
  /** Which way its face reads at the shot's last frame, when that differs from how it starts and its body ends. */
  head_to?: ScreenFacing | null;
}

/** A way of facing on screen in the plan's words: toward the camera (a three-quarter turn's side), a side or away. */
export interface ScreenFacing {
  facing: DeskFacing;
  turn: 'left' | 'right' | null;
}

/** How floor direction `dir` faces on screen, from a subject that sees the camera along `toCam` (rideo's facings). */
function screenFacing(dir: Readonly<Vec3>, toCam: Readonly<Vec3>, right: Readonly<Vec3>): ScreenFacing {
  const c = v3dot(dir, toCam);
  const side: 'left' | 'right' = v3dot(dir, right) >= 0 ? 'right' : 'left';
  if (c > FACING_COS_TOWARD) return { facing: 'camera', turn: null };
  if (c < -FACING_COS_TOWARD) return { facing: 'away', turn: null };
  if (c > FACING_COS_SIDE) return { facing: 'camera', turn: side };
  return { facing: side, turn: null };
}

const sameFacing = (a: ScreenFacing, b: ScreenFacing): boolean => a.facing === b.facing && a.turn === b.turn;

/** What a shot's first frame shows (rideo's ShotLayout): its subjects, the landmarks behind them and the light. */
export interface ShotView {
  subjects: ShotLayoutEntry[];
  /** Labels of landmarks in the picture behind the subjects, nearest first (at most 3). */
  behind: string[];
  light: 'behind' | 'ahead' | 'left' | 'right';
  /** With `behind`: the side it comes from too. */
  light_side: 'left' | 'right' | null;
  interior: boolean;
}

/** How a shot's layout compares with its planned layout (rideo's PlanAgreement). */
export interface PlanAgreement {
  /** Every planned subject is in frame, on its planned side, facing the planned way, in order. */
  agrees: boolean;
  /** rideo's points: 2 a side, 1 a facing; −3 out of frame, −2 out of order (0 without a plan). */
  score: number;
  /** What disagrees, in rideo's words. */
  misses: string[];
  /** Subjects whose side, facing or order differs from the plan. */
  mismatched: string[];
  /** How many planned subjects in frame face otherwise than planned (planAgreement sets it). */
  facings?: number;
}

/** rideo's six-valued facing of a layout entry. */
export const viewFacing = (e: Pick<ShotLayoutEntry, 'facing' | 'turn'>): ViewFacing =>
  e.turn ? (`camera_${e.turn}` as ViewFacing) : e.facing;

const thirdOf = (x: number): DeskSide => (x < -LAYOUT_THIRD ? 'left' : x > LAYOUT_THIRD ? 'right' : 'centre');

/**
 * What camera `view` shows of shot `shot` at `frame` (rideo's shotLayout). Moves are measured to the
 * shot's last frame through the same view. A subject put away by a hide key at `frame` (hidden) is
 * out of frame, and says nothing of where it goes. Null without a view. `subjectsOnly`: the subjects
 * alone (no landmarks behind them, no light), all a plan is judged on. `faces` (a host's previz): a
 * subject faces between its chest and where its face looks (its head turned with a look: DeskSubject face),
 * and one whose face is seen from behind its profile, further round than FACE_LOST_COS, faces away.
 */
export function layoutView(
  scene: DeskScene,
  shot: ShotData,
  frame: number,
  view: CameraView | null,
  o: { subjectsOnly?: boolean; faces?: boolean } = {},
): ShotView | null {
  if (!view) return null;
  const end = Math.max(frame, shot.frame_end);
  const subjects: ShotLayoutEntry[] = [];
  const hidden = new Set<string>();
  // an over-the-shoulder's near one (its chest nearest the lens)
  const near =
    shot.framing === 'over_shoulder'
      ? shot.subjects
          .map((id) => ({ id, s: scene.subject(id, frame) }))
          .filter((x) => x.s && !x.s.hidden)
          .sort((a, b) => projectPoint(view, a.s!.chest).depth - projectPoint(view, b.s!.chest).depth)[0]?.id
      : undefined;
  for (const id of shot.subjects) {
    const s = scene.subject(id, frame);
    if (!s) continue;
    if (s.hidden) hidden.add(id);
    // the head in a close shot, the body in a wider one: whichever of them the picture shows; an over-the-shoulder's
    // near one, its head and chest past the frame's edge, by the shoulder the picture shows (its words cut its head
    // out: words.ts nearHeadCut, "her head out of frame", only her shoulder in it)
    const chest = projectPoint(view, s.chest);
    const eyes = projectPoint(view, s.eyes);
    const shoulder =
      id === near && !inPicture(chest, 1.05) && !inPicture(eyes, 1.05)
        ? [-1, 1]
            .map((k) =>
              projectPoint(view, [
                s.chest[0] + k * view.right[0] * 0.13 * s.height,
                s.chest[1] + k * view.right[1] * 0.13 * s.height,
                s.chest[2] + k * view.right[2] * 0.13 * s.height,
              ]),
            )
            .find((q) => inPicture(q, 1.05))
        : undefined;
    const p = shoulder ?? (inPicture(chest, 1.05) || !inPicture(eyes, 1.05) ? chest : eyes);
    const toCam = v3norm(v3flat(v3sub(view.position, s.feet)));
    // a host's previz (faces): the chest and the face together, their mean (a head turned with a look; a face
    // turned 40° on a body square to the lens reads as front-on: the hiking film's round 22, Rosie "front-on to
    // lens, not in right profile", counted as a three-quarter to the right); and a face lost, past FACE_LOST_COS,
    // by the face alone
    const face = o.faces ? (s.face ?? s.facing) : s.facing;
    const mean: Vec3 = [s.facing[0] + face[0], s.facing[1] + face[1], 0];
    const dir = o.faces && Math.hypot(mean[0], mean[1]) > 0.2 ? v3norm(mean) : face;
    const c = v3dot(dir, toCam);
    const sideFacing: 'left' | 'right' = v3dot(dir, view.right) >= 0 ? 'right' : 'left';
    let facing: DeskFacing;
    let turn: 'left' | 'right' | null = null;
    if (c > FACING_COS_TOWARD) facing = 'camera';
    else if (c < -FACING_COS_TOWARD) facing = 'away';
    else if (c > FACING_COS_SIDE) {
      facing = 'camera';
      turn = sideFacing;
    } else if (o.faces && v3dot(face, toCam) < FACE_LOST_COS) facing = 'away';
    else facing = sideFacing;
    // its face by itself, where it reads otherwise than its body: at `frame`, and at the shot's end when it ends
    // otherwise than both its start and its body there (a head turned during the shot)
    const body = screenFacing(s.facing, toCam, view.right);
    const own = s.face ? screenFacing(s.face, toCam, view.right) : body;
    const head = sameFacing(own, body) ? null : own;
    let head_to: ScreenFacing | null = null;
    let to: ShotLayoutEntry['to'] = null;
    if (end > frame && !s.hidden) {
      const later = scene.subject(id, end);
      if (later && !later.hidden) {
        const there = v3norm(v3flat(v3sub(view.position, later.feet)));
        const bodyThere = screenFacing(later.facing, there, view.right);
        const faceThere = later.face ? screenFacing(later.face, there, view.right) : bodyThere;
        if (!sameFacing(faceThere, own) && !sameFacing(faceThere, bodyThere)) head_to = faceThere;
      }
      if (later && !later.hidden && Math.hypot(later.feet[0] - s.feet[0], later.feet[1] - s.feet[1]) > 0.05) {
        const q = projectPoint(view, later.chest);
        const dd = Number.isFinite(q.x) ? q.depth - p.depth : 0;
        to = {
          side: Number.isFinite(q.x) ? thirdOf(q.x) : thirdOf(p.x),
          toward: Math.abs(dd) > 0.8 ? (dd < 0 ? 'camera' : 'away') : null,
        };
      }
    }
    subjects.push({
      subject: id,
      name: s.name,
      actor: s.actor,
      x: p.x,
      y: p.y,
      depth: p.depth,
      in_frame: !s.hidden && inPicture(p, 1.05),
      side: Number.isFinite(p.x) ? thirdOf(p.x) : 'centre',
      facing,
      turn,
      depth_label: null,
      edge: null,
      to,
      head,
      head_to,
    });
  }
  // rideo lays out characters only: the shot's actors set the depths (foreground, background), the
  // shoulder's edge and what counts as behind them; props keep their entries but move none of it
  // (a shot without actors is measured on its other subjects)
  const people = subjects.some((c) => c.actor) ? subjects.filter((c) => c.actor) : subjects;
  const visible = people.filter((c) => c.in_frame);
  const nearest = Math.min(Number.POSITIVE_INFINITY, ...visible.map((c) => c.depth));
  for (const c of subjects)
    if (
      !c.in_frame &&
      !hidden.has(c.subject) &&
      Number.isFinite(c.x) &&
      Math.abs(c.x) < 1.9 &&
      c.depth < 0.7 * nearest
    )
      c.edge = c.x < 0 ? 'left' : 'right';
  if (visible.length >= 2) {
    const depths = visible.map((c) => c.depth).sort((a, b) => a - b);
    const median = depths[Math.floor(depths.length / 2)];
    for (const c of subjects)
      if (c.in_frame)
        c.depth_label = c.depth < 0.72 * median ? 'foreground' : c.depth > 1.4 * median ? 'background' : null;
  }
  // what is behind them and where the light comes from (not needed to judge a plan)
  if (o.subjectsOnly) return { subjects, behind: [], light: 'ahead', light_side: null, interior: false };
  const far = Math.max(0, ...visible.map((c) => c.depth));
  const behind = scene
    .landmarks(frame)
    .map((l) => {
      const h = l.bounds.max[2] - l.bounds.min[2];
      const at: Vec3 = [
        (l.bounds.min[0] + l.bounds.max[0]) / 2,
        (l.bounds.min[1] + l.bounds.max[1]) / 2,
        l.bounds.min[2] + Math.min(h, 2) / 2,
      ];
      return { label: l.label, p: projectPoint(view, at) };
    })
    .filter(({ label, p }) => label && inPicture(p, 1.1) && p.depth > far + 0.5)
    .sort((a, b) => a.p.depth - b.p.depth)
    .slice(0, 3)
    .map(({ label }) => label);
  const sun = v3norm(v3flat(scene.sun(frame)), [0, 1, 0]);
  const ahead = v3dot(v3norm(v3flat(view.forward), [0, 1, 0]), sun);
  const lateral = v3dot(view.right, sun);
  const light: ShotView['light'] =
    ahead > 0.5 ? 'ahead' : ahead < -0.5 ? 'behind' : lateral >= 0 ? 'right' : 'left';
  return {
    subjects,
    behind,
    light,
    light_side: light === 'behind' && Math.abs(lateral) > 0.3 ? (lateral > 0 ? 'right' : 'left') : null,
    interior: scene.interior,
  };
}

/** The shot's camera view at `frame` (null without a camera). */
export function shotCameraView(scene: DeskScene, shot: ShotData, frame: number): CameraView | null {
  return shot.camera ? scene.camera(shot.camera, frame) : null;
}

/** Projects the shot's subjects through its camera at `frame` (rideo's thirds and facing thresholds); [] without a camera. */
export function shotLayout(doc: SceneDoc, shot: ShotData, frame: number): ShotLayoutEntry[] {
  const scene = new DeskScene(doc);
  return layoutView(scene, shot, frame, shotCameraView(scene, shot, frame))?.subjects ?? [];
}

/** Which projected facings agree with a planned one: a three-quarter turn counts for its side. */
const FACING_AGREES: Readonly<Record<DeskFacing, readonly ViewFacing[]>> = {
  left: ['left', 'camera_left'],
  right: ['right', 'camera_right'],
  camera: ['camera', 'camera_left', 'camera_right'],
  away: ['away'],
};
/** Whether `seen` (a subject as a camera shows it) faces as planned (`planned`): a three-quarter on its side does. */
export const facingAgrees = (planned: DeskFacing, seen: Pick<ShotLayoutEntry, 'facing' | 'turn'>): boolean =>
  FACING_AGREES[planned].includes(viewFacing(seen));
const SIDE_RANK: Readonly<Record<DeskSide, number>> = { left: 0, centre: 1, right: 2 };
export const SAID_SIDE: Readonly<Record<DeskSide, string>> = {
  left: 'left of frame',
  centre: 'in the centre',
  right: 'right of frame',
};

/**
 * How a shot's layout agrees with its planned layout (rideo's planAgreement): each planned subject in
 * frame, on its side (one a little off centre counts for the side it leans to), facing its way (a
 * three-quarter turn counts for its side), and two subjects in their order across the frame. A shot
 * without a plan agrees; a shot without a layout (no camera) does not.
 */
export function planAgreement(
  layout: readonly ShotLayoutEntry[] | null,
  planned: readonly DeskLayoutEntry[],
  names: Readonly<Record<string, string>> = {},
): PlanAgreement {
  if (!planned.length) return { agrees: true, score: 0, misses: [], mismatched: [], facings: 0 };
  if (!layout)
    return {
      agrees: false,
      score: -100,
      misses: ['the shot has no camera'],
      mismatched: planned.map((p) => p.subject),
    };
  const name = (id: string) => names[id] ?? layout.find((c) => c.subject === id)?.name ?? 'A subject';
  let score = 0;
  let facings = 0;
  const misses: string[] = [];
  const mismatched = new Set<string>();
  const placed: { p: DeskLayoutEntry; c: ShotLayoutEntry }[] = [];
  for (const p of planned) {
    const c = layout.find((x) => x.subject === p.subject);
    if (!c?.in_frame) {
      score -= 3;
      misses.push(`${name(p.subject)} is out of frame`);
      mismatched.add(p.subject);
      continue;
    }
    placed.push({ p, c });
    const leans = c.side === 'centre' && ((p.side === 'left' && c.x < 0) || (p.side === 'right' && c.x > 0));
    if (p.side === c.side || leans) score += 2;
    else {
      misses.push(`${name(p.subject)} is ${SAID_SIDE[c.side]}, not ${SAID_SIDE[p.side]}`);
      mismatched.add(p.subject);
    }
    const f = viewFacing(c);
    if (FACING_AGREES[p.facing].includes(f)) score += 1;
    else {
      misses.push(`${name(p.subject)} faces ${f.replace('_', ' ')}, not ${p.facing}`);
      mismatched.add(p.subject);
      facings++;
    }
  }
  for (const a of placed)
    for (const b of placed)
      if (SIDE_RANK[a.p.side] < SIDE_RANK[b.p.side] && !(a.c.x < b.c.x)) {
        score -= 2;
        misses.push(`${name(a.p.subject)} is not left of ${name(b.p.subject)}`);
        mismatched.add(a.p.subject);
        mismatched.add(b.p.subject);
      }
  return { agrees: misses.length === 0, score, misses, mismatched: [...mismatched], facings };
}

/**
 * The planned subjects a layout shows on the other side of the frame than planned (left for right, right for left;
 * the centre is neither side): at a frame of a shot whose plan agrees at another, one who crosses the frame (the
 * hiking film's round 26: Rosie, planned at the right "from the first frame", walked in from the left to her mark
 * there).
 */
export function oppositeSides(
  layout: readonly ShotLayoutEntry[] | null,
  planned: readonly DeskLayoutEntry[],
): DeskLayoutEntry[] {
  if (!layout) return [];
  return planned.filter((p) => {
    if (p.side === 'centre') return false;
    const c = layout.find((x) => x.subject === p.subject);
    return !!c?.in_frame && c.side !== 'centre' && c.side !== p.side;
  });
}

/**
 * Where a host's previz is judged (planFit with `compose`): at these shares of its shot, the first and last frames
 * its review reads (rideo's JUDGE_SAMPLE_FRACTIONS, 0.15, 0.5 and 0.85), past a look still turning at its first
 * frame and a turn still to come at its last.
 */
export const REVIEW_SHARES = [0.15, 0.85] as const;

/** The frames of shot `shot` from frame `from` at REVIEW_SHARES. */
export function reviewFrames(shot: ShotData, from = shot.frame_start): number[] {
  const end = Math.max(from, shot.frame_end);
  return [...new Set(REVIEW_SHARES.map((k) => Math.round(from + k * (end - from))))];
}

/**
 * How the camera a shot is seen through (`viewAt`: its view at a frame) agrees with the shot's plan over the shot:
 * at frames `at` (default: frame `from`, its first, and its last), agreeing at any of them, else the best by points.
 * A plan says how a shot looks once its moves are done as often as how it starts (the hiking film's round 21: Rosie
 * steps off the footbridge and turns back to Sammy, planned at the right facing left, walking right at the shot's
 * first frame). `faces`: layoutView's.
 */
export function planAgreementOver(
  scene: DeskScene,
  shot: ShotData,
  viewAt: (frame: number) => CameraView | null,
  o: { from?: number; faces?: boolean; at?: readonly number[] } = {},
): PlanAgreement {
  const from = o.from ?? shot.frame_start;
  const frames = o.at ?? (shot.frame_end > from ? [from, shot.frame_end] : [from]);
  let best: PlanAgreement | null = null;
  for (const frame of frames) {
    const a = planAgreement(
      layoutView(scene, shot, frame, viewAt(frame), { subjectsOnly: true, faces: o.faces === true })
        ?.subjects ?? null,
      shot.layout,
    );
    if (a.agrees) return a;
    // of frames that disagree as far, the later: the shot as held once its moves are done, as its review reads it most
    // (the hiking film's round 54, C2·S4: Sammy, braced from the shot before at its first frame and seated turned to
    // Rosie by its last, said to face "camera right, not left", read as "turned three-quarters frame RIGHT" throughout)
    if (!best || a.score >= best.score) best = a;
  }
  return best ?? planAgreement(null, shot.layout);
}

/**
 * planAgreementOver as the checks read it: agreeing by the bodies' facings or by where the faces look (one whose
 * head is turned to what it looks at: a host's previz, judged so: planFit), else the bodies' misses.
 */
export function planCheckOver(
  scene: DeskScene,
  shot: ShotData,
  viewAt: (frame: number) => CameraView | null,
  o: { from?: number } = {},
): PlanAgreement {
  const body = planAgreementOver(scene, shot, viewAt, o);
  if (body.agrees) return body;
  const face = planAgreementOver(scene, shot, viewAt, { ...o, faces: true });
  return face.agrees ? face : body;
}

/**
 * A layout in the plan's words where the camera agrees with it (rideo's alignLayoutToPlan): a subject
 * a little off centre on the side the plan puts it is said to be on that side.
 */
export function alignLayoutToPlan(
  layout: readonly ShotLayoutEntry[],
  planned: readonly DeskLayoutEntry[],
): ShotLayoutEntry[] {
  if (!planned.length) return [...layout];
  return layout.map((c) => {
    const p = planned.find((x) => x.subject === c.subject);
    const leans =
      p &&
      c.in_frame &&
      c.side === 'centre' &&
      ((p.side === 'left' && c.x < 0) || (p.side === 'right' && c.x > 0));
    return leans ? { ...c, side: p.side } : c;
  });
}

/**
 * How near (degrees) the line of action's direction a composed single's refit's view may run before it looks along the
 * line (planFit): the hiking film's round 50, C3·S3, Rosie's one step off the footbridge refitted to a front view from
 * the bridge's axis, the line of Sammy and Rosie running into the lens, "S3 abandons the shared station and flips the
 * axis". A shot framing two may stand them in depth on the line by design (round 50's C1·S7, Sammy before Rosie at
 * the master's camera).
 */
const LINE_ALONG_DEG = 15;

/** Whether a camera at `position` looking at `target` looks along `line` (LINE_ALONG_DEG of it either way, level). */
function looksAlong(line: LinePoints, position: Readonly<Vec3>, target: Readonly<Vec3>): boolean {
  const [ux, uy] = [line.b[0] - line.a[0], line.b[1] - line.a[1]];
  const [vx, vy] = [target[0] - position[0], target[1] - position[1]];
  const n = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  return n > 1e-9 && Math.abs(ux * vx + uy * vy) / n > Math.cos((LINE_ALONG_DEG * Math.PI) / 180);
}

/** Whether `angle` is an over-the-shoulder or a point of view: either stands where it must. */
const shoulderOrPov = (angle: DeskAngle): boolean => angle === 'over_shoulder' || angle === 'pov';

/** The directions the fit tries around a shot's subjects, after the shot's own camera. */
export const FIT_ANGLES: readonly DeskAngle[] = [
  'front',
  'three_quarter_left',
  'three_quarter_right',
  'profile_left',
  'profile_right',
  'back',
];

/** The outcome of fitting a shot's camera to its plan. */
export interface PlanFit {
  /** The agreement of the camera kept (the shot's own or the refitted one). */
  agreement: PlanAgreement;
  /** The agreement of the shot's own camera. */
  own: PlanAgreement;
  /** The spec of the refitted camera (null: the own camera stays). */
  spec: SolveSpec | null;
  /** The refitted camera and how it frames the shot (null: the own camera stays). */
  solved: (SolvedCamera & FitReport) | null;
  /** The camera kept holds every subject in frame at the frames desk.check samples. */
  in_frame: boolean;
  /** Some camera tried agrees with the plan (one kept, or one given up because it loses a subject). */
  agreeing: boolean;
}

/**
 * How planFit ranks a camera, element by element, the higher first: in frame, agreeing with the plan, then rideo's
 * points; a host's previz (`compose`) by how many of its subjects face otherwise than planned before the points, a
 * face turned as planned reading before a third (the hiking film's round 21 restaged: Rosie, two steps up the trail
 * in profile and held centred by a following camera though her plan has her left, was refitted to a front view she
 * walked at, which put her on her third).
 */
export function planFitRank(f: Pick<PlanFit, 'in_frame' | 'agreement'>, compose: boolean): number[] {
  return compose
    ? [f.in_frame ? 1 : 0, f.agreement.agrees ? 1 : 0, -(f.agreement.facings ?? 0), f.agreement.score]
    : [f.in_frame ? 1 : 0, f.agreement.agrees ? 1 : 0, f.agreement.score];
}

/**
 * Fits a shot's camera to its plan at `frame` (rideo's fitCameraToPlan), without writing anything:
 * the own camera when it agrees, else the first candidate that agrees and keeps the shot's subjects
 * in frame, else the one that keeps them in frame (the in-frame fit wins over the plan: a subject out
 * of frame is an error, a plan mismatch a warning), then the one that agrees, then the one that agrees
 * most (if better than the own). Candidates: over-the-shoulder from both shoulders first when the
 * shot is one, then front, three-quarters, profiles and back around its subjects; each fitted over
 * the shot from `frame` (moves.ts fitShotCamera, within its framing limit) and, when that disagrees,
 * kept at the composition of its first frame and backed off along it to keep the subjects in frame
 * (fitShotCameraKeeping: the plan kept and the subjects too, at the price of a wider frame). Beyond
 * rideo, a shot that is not an over-the-shoulder with two or more actors then tries both shoulders
 * too, taken only when one agrees with the plan outright: a wide or medium shot never becomes a
 * shoulder shot that still disagrees (rideo keeps the best of its standard angles); and an
 * over-the-shoulder shot takes another angle only when that one agrees outright (rideo's refit), and in a
 * composed staging (`compose`: a host's previz) never: its two shoulders are its only candidates, so it
 * is never a flat two-shot (its framing says what it is; a host's review reads it). Solved without the
 * line; with `line` (a composed staging's: the plan does not win over it there), a candidate on its
 * other side is not taken: a single fitted to a facing its plan gives (Rosie "facing left" while she
 * walks right) from across the line mirrors the scene's geography (the hiking film's round 18: "S3 is
 * mirrored — Rosie exits to frame left and the axis flips"); nor, composed, a single's looking along it
 * (LINE_ALONG_DEG; but an over-the-shoulder or a point of view). `pose`: the own camera's start (default:
 * where it stands at `frame`, looking at its subjects). Null without a plan.
 */
export function planFit(
  scene: DeskScene,
  shot: ShotData,
  index: number,
  o: {
    frame?: number;
    lens?: number | null;
    pose?: CameraPose;
    compose?: boolean;
    line?: LinePoints | null;
    /** The frame its words size (SolveSpec.size). */
    size?: FrameSize;
    /** Its words keep an over-the-shoulder's near head whole in frame (SolveSpec.nearWhole). */
    nearWhole?: boolean;
    /** Its words cut an over-the-shoulder's near head out of the frame (SolveSpec.nearCut). */
    nearCut?: boolean;
  } = {},
): PlanFit | null {
  const plan = shot.layout;
  if (!plan.length) return null;
  const frame = o.frame ?? shot.frame_start;
  // one of the cast alone in it (LINE_ALONG_DEG)
  const single = shot.subjects.filter((id) => scene.isActor(id)).length === 1;
  // over the shot (planAgreementOver): its first frame and its last; a host's previz where its review reads it
  // (reviewFrames), by its faces
  const judged = o.compose ? reviewFrames(shot, frame) : [frame, shot.frame_end];
  const evaluate = (view: CameraView | null) =>
    planAgreementOver(scene, shot, () => view, { at: judged, faces: o.compose === true });
  const ownView = shotCameraView(scene, shot, frame);
  const own = evaluate(ownView);
  const spec0 = {
    ...shotSpec(scene, shot, index, o.lens, o.compose === true),
    ...(o.size ? { size: o.size } : {}),
  };
  // a composed staging's candidates are composed as its own camera was (SolveSpec.compose)
  const base = {
    ...(o.compose ? { ...spec0, compose: true } : spec0),
    ...(o.nearWhole ? { nearWhole: true } : {}),
    ...(o.nearCut ? { nearCut: true } : {}),
  };
  const span = { frame_start: frame, frame_end: Math.max(frame, shot.frame_end) };
  // whether the own camera keeps the subjects in frame through the shot's move
  const ownPose: CameraPose | null =
    o.pose ??
    (ownView && {
      position: ownView.position,
      target: viewTarget(scene, ownView, shot.subjects, frame),
      lens: ownView.lens,
    });
  const ownInFrame = ownPose
    ? shotFitReport(scene, { ...base, lens_mm: ownPose.lens }, span, ownPose).out_of_frame.length === 0
    : false;
  if (own.agrees)
    return { agreement: own, own, spec: null, solved: null, in_frame: ownInFrame, agreeing: true };
  const actors = base.subjects.filter((id) => scene.isActor(id));
  const shoulders = (): SolveSpec[] => {
    if (actors.length < 2) return [];
    const [a, b] = actors;
    const rest = base.subjects.filter((id) => id !== a && id !== b);
    return [
      { ...base, angle: 'over_shoulder', subjects: [a, b, ...rest] },
      { ...base, angle: 'over_shoulder', subjects: [b, a, ...rest] },
    ];
  };
  const specs: { spec: SolveSpec; onlyIfAgrees: boolean }[] = [];
  const shoulderShot = base.angle === 'over_shoulder';
  if (shoulderShot) for (const spec of shoulders()) specs.push({ spec, onlyIfAgrees: false });
  // an over-the-shoulder shot stays one: another angle only when it agrees with the plan outright, and
  // in a composed staging (a host's previz) never: its two shoulders are its only candidates
  // (a composed staging's shot is refitted to its subjects' backs only when it names that angle or its plan faces one
  // of them away: a back to the lens nobody asked for is a face lost, the hiking film's "never her back to camera")
  const backAsked = shot.angle === 'back' || plan.some((l) => l.facing === 'away');
  if (!shoulderShot || !o.compose)
    for (const angle of FIT_ANGLES)
      if (!o.compose || angle !== 'back' || backAsked)
        specs.push({ spec: { ...base, angle, subjects: [...base.subjects] }, onlyIfAgrees: shoulderShot });
  if (!shoulderShot) for (const spec of shoulders()) specs.push({ spec, onlyIfAgrees: true });
  // the camera kept: planFitRank's best (the own camera on a tie)
  const rank = (f: PlanFit): number[] => planFitRank(f, o.compose === true);
  const better = (a: PlanFit, b: PlanFit): boolean => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] > rb[i];
    return false;
  };
  const agreesView = (view: CameraView) => evaluate(view).agrees;
  let best: PlanFit = {
    agreement: own,
    own,
    spec: null,
    solved: null,
    in_frame: ownInFrame,
    agreeing: false,
  };
  let agreeing = false;
  // a composed staging's candidates see their subjects as well as the own camera does: their faces and chests
  // past every set piece, and their bodies whole when it sees them so (solver.ts clearView, bodySeen): a refit
  // to the plan's facing behind a footbridge's rail reads worse than a facing a little off it
  const body = o.compose ? bodySeen(base) : null;
  // at a frame its plan is judged at (planAgreementOver): one who walks off a footbridge seen past its rail
  // once she is off it
  const sees = (c: { position: Vec3; target: Vec3; lens: number }, seen: BodySeen) =>
    judged.some((at) =>
      clearView(
        scene,
        { position: c.position, target: c.target, lens_mm: c.lens, end: null } as never,
        at,
        base.subjects,
        seen,
      ),
    );
  const seen: BodySeen = body && ownPose && sees(ownPose, body) ? body : null;
  // a composed shot whose subjects travel is filmed across their path (solver.ts TRAVEL_ACROSS_M): it gives that
  // up only for a camera that agrees with the plan outright, never for one that agrees more and still not (one who
  // walks off a footbridge and turns round at its end, refitted to a back view down the deck: "Rosie faces away")
  const travel = o.compose ? travelOf(scene, base, span) : undefined;
  const travels = !!travel && Math.hypot(travel[0], travel[1]) >= TRAVEL_ACROSS_M;
  for (const { spec, onlyIfAgrees: only } of specs) {
    const onlyIfAgrees = only || travels;
    const options: (SolvedCamera & FitReport)[] = [fitShotCamera(scene, spec, span)];
    for (let i = 0; i < options.length; i++) {
      const solved = options[i];
      if (o.line && lineSide(o.line.a, o.line.b, solved.position) === -o.line.side) continue;
      // nor, in a composed staging, a single's looking along it (LINE_ALONG_DEG): on its axis, the one it faces off
      // the frame is straight behind the lens or the subject, and a cut to it reads as a cut across it; two it frames
      // may stand in depth on it by design, and an over-the-shoulder or a point of view looks down it
      if (
        o.compose &&
        o.line &&
        single &&
        !shoulderOrPov(spec.angle) &&
        looksAlong(o.line, solved.position, solved.target)
      )
        continue;
      if (
        o.compose &&
        !sees({ position: solved.position, target: solved.target, lens: solved.lens_mm }, seen)
      ) {
        // raised over what blocks it, looking down, as a solve raises a camera no turn clears (solver.ts clearOf):
        // the hiking film's round 21, a side view of Sammy on its footbridge's deck "raised well above the near
        // handrail", given up for one down the deck the rails do not cross; an over-the-shoulder stands where it
        // must
        if (i === 0 && spec.angle !== 'over_shoulder')
          for (const rise of CLEAR_VIEW_RISES) {
            const up = fitShotCamera(scene, spec, span, { rise });
            if (sees({ position: up.position, target: up.target, lens: up.lens_mm }, seen)) {
              options.push(up);
              break;
            }
          }
        continue;
      }
      const agreement = evaluate(viewFromPose(solved.position, solved.target, solved.lens_mm, scene.aspect));
      const fit: PlanFit = {
        agreement,
        own,
        spec,
        solved,
        in_frame: solved.out_of_frame.length === 0,
        agreeing: true,
      };
      if (agreement.agrees && fit.in_frame) return fit;
      agreeing ||= agreement.agrees;
      // its first frame's composition kept, backed off along it to keep the subjects in frame
      if (i === 0 && !agreement.agrees) {
        const kept = fitShotCameraKeeping(scene, spec, span, agreesView);
        if (kept) options.push(kept);
      }
      if ((!onlyIfAgrees || agreement.agrees) && better(fit, best)) best = fit;
    }
  }
  return { ...best, agreeing };
}

/**
 * Refits the shot's camera to its planned layout ({@link planFit}): tries front, both three-quarters,
 * both profiles, back and both over-the-shoulder sides and keeps the camera that agrees best (the
 * existing camera stays when it agrees; a shoulder camera only when it agrees). A refitted camera is
 * posed at the shot's start with its move keyed again, and the shot's angle (and the order of its
 * subjects for an over-the-shoulder) follows it.
 */
export function fitShotToPlan(
  doc: SceneDoc,
  shot: ShotData,
  o: { frame?: number } = {},
): { changed: boolean; agreement: PlanAgreement } {
  const scene = new DeskScene(doc);
  const shots = getShots(doc);
  const index = Math.max(0, findShotIndex(shots, shot.id));
  const fit = planFit(scene, shot, index, o);
  if (!fit) return { changed: false, agreement: planAgreement([], []) };
  if (!fit.spec || !fit.solved || !shot.camera) return { changed: false, agreement: fit.agreement };
  const holds = cameraHolds(shots, shot.camera, shot.frame_start, shot.frame_end, shot.id);
  applyCameraMove(doc, shot.camera, shot.move, {
    frame_start: shot.frame_start,
    frame_end: shot.frame_end,
    amount: shotPace(scene, shot),
    moving: movingFrames(doc, shot),
    seed: shot.id,
    subjects: fit.spec.subjects,
    start: { position: fit.solved.position, target: fit.solved.target, lens: fit.solved.lens_mm },
    scene,
    keyed: shots.some((x) => x.id !== shot.id && x.camera === shot.camera),
    holds,
  });
  const i = findShotIndex(shots, shot.id);
  if (i >= 0) {
    shots[i] = { ...shots[i], angle: fit.spec.angle, subjects: fit.spec.subjects };
    setShots(doc, shots);
  }
  return { changed: true, agreement: fit.agreement };
}
