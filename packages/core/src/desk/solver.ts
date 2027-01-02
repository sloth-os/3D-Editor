import type { Vec3 } from '../math/types';
import type { SceneDoc } from '../doc/scene-doc';
import type { DeskAngle, DeskFraming, DeskHeight, DeskMove, ShotData } from '../doc/types';
import { headHalf, headMiddle } from './heads';
import {
  DeskScene,
  toEditor,
  toRideo,
  v3add,
  v3sub,
  viewFromPose,
  type CameraView,
  type DeskSubject,
  type RVec,
} from './layout';
import type { RaycastTarget } from '../generate/spatial';
import type { SetSpace } from '../sets/space';
import { hiddenBehind } from './stand';

/*
 * The camera solver (spec §6): rideo's solveCamera, moveEnd and cameraMoveOf (shared/src/blocking,
 * re-implemented with the same rules and numbers) in editor axes. The formulas run in rideo's
 * coordinates (y up, z towards the audience; layout.ts toRideo / toEditor at the boundary) so that
 * they read like rideo's and give its numbers to the millimetre.
 *
 * Subjects: actors (desk_role 'actor') are rideo's characters, measured at the solved frame (head,
 * eyes, chest, their mark on the floor, facing; layout.ts DeskScene.subject). rideo's figures stand
 * straight over their marks; an actor CHARACTERS measures is framed on its posed body instead: the
 * framing's look share runs from its mark up through its chest, eyes and head (rideo's 0.72, 0.93
 * and 1 of the height), so a close-up finds the face of a seated or lying actor, or of a horse, and
 * a standing person lands where rideo's figure would. An animal is framed by its length as well as
 * its height: aimed at the middle of what the framing shows of it (all of it from a medium out, its
 * head and chest in a close-up), far enough back for that to fill at most 90% of the frame. Other
 * subjects are rideo's props: the target of an insert. A shot with no actor is framed on its other
 * subjects as if they were figures as tall as their bounds (rideo has no measured props and frames a
 * cast-less shot on a 0.3 m stand-in 1.5 m from the eye); a cast-less insert follows rideo exactly;
 * a flying prop sets the camera's height only when no subject stands on the floor.
 *
 * Over a shot (F3): placeCamera takes the subjects at more frames (the shot's samples, mapped by a
 * following move) and aims at the middle of where they go (a moving group across the frame where the
 * camera can come nearest), far enough back for the group at every frame; subjects that stay put
 * give rideo's camera exactly. moves.ts fitShotCamera then keeps every subject in frame through the
 * shot's move, widening the camera when it must.
 */

/** Horizontal sensor width the desk's cameras use (mm; sensor_fit HORIZONTAL). */
export const DESK_SENSOR_WIDTH_MM = 36;

export interface FramingSpec {
  /** Height of the subject the frame covers (m, for a 1.7 m subject). */
  coverage_m: number;
  /** Default lens (mm). */
  lens_mm: number;
  /** Share of the tallest subject's height the camera aims at. */
  look: number;
}

/** rideo's framing table: coverage / default lens / look-at share. */
export const FRAMING_TABLE: Readonly<Record<DeskFraming, FramingSpec>> = {
  extreme_wide: { coverage_m: 10, lens_mm: 18, look: 0.5 },
  wide: { coverage_m: 4.2, lens_mm: 24, look: 0.5 },
  // the whole figure: 1.2 times its height, aimed a little above its middle (0.14 m under the feet and
  // 0.2 m over the head of a 1.7 m figure)
  full: { coverage_m: 2.05, lens_mm: 35, look: 0.52 },
  medium: { coverage_m: 1.25, lens_mm: 35, look: 0.72 },
  medium_close: { coverage_m: 0.85, lens_mm: 50, look: 0.8 },
  close_up: { coverage_m: 0.45, lens_mm: 85, look: 0.92 },
  extreme_close_up: { coverage_m: 0.22, lens_mm: 100, look: 0.93 },
  over_shoulder: { coverage_m: 1.1, lens_mm: 50, look: 0.88 },
  pov: { coverage_m: 2.5, lens_mm: 28, look: 0.9 },
  insert: { coverage_m: 0.35, lens_mm: 85, look: 0.55 },
};

/** The frame a shot covers when not its framing's (SolveSpec.size): its height (m, for a 1.7 m figure) and aim. */
export type FrameSize = Readonly<Pick<FramingSpec, 'coverage_m' | 'look'>>;

/**
 * The frame of a shot whose words ask for it chest-up (words.ts chestUp): 0.62 m of a 1.7 m figure aimed at 86 % of
 * its height, where rideo's medium close, 0.85 m at 80 %, reads waist-up (the hiking film's round 26, "Chest-up
 * medium close": "framing is waist-up, not chest-up").
 */
export const CHEST_UP: FrameSize = { coverage_m: 0.62, look: 0.86 };

/** The share of its framing's coverage a frame its words tighten covers (words.ts tightWide: "Tight wide"). */
export const TIGHT_SHARE = 0.75;

/** The height (m) of the figure a frame's coverage is given for (FRAMING_TABLE, FrameSize). */
export const COVERAGE_FIGURE_M = 1.7;

/**
 * The frame of a shot whose words give its figures `share` of the frame's height (words.ts figureShare): that much more
 * than a 1.7 m figure, centred on it.
 */
export const figureShareSize = (share: number): FrameSize => ({
  coverage_m: COVERAGE_FIGURE_M / share,
  look: 0.5,
});

/** The frame a spec covers: its framing's (rideo's table), but for the size it gives its own (SolveSpec.size). */
export function frameOf(spec: Pick<SolveSpec, 'framing' | 'size'>): FramingSpec {
  return spec.size ? { ...FRAMING_TABLE[spec.framing], ...spec.size } : FRAMING_TABLE[spec.framing];
}

/**
 * rideo's ANGLE_DEG: the camera's turn around the subjects from their front (degrees; positive
 * turns to the subject's left). Over-the-shoulder and POV are placed by their own rules.
 */
export const ANGLE_DEG: Readonly<Partial<Record<DeskAngle, number>>> = {
  front: 0,
  three_quarter_left: 35,
  three_quarter_right: -35,
  profile_left: 90,
  profile_right: -90,
  back: 180,
};

/**
 * How far round from a lone subject's front a composed camera (a host's previz) at a three-quarter angle stands
 * (degrees): rideo's 35° read as front-on (the hiking film's round 22: "front-on to lens, not in right profile",
 * "faces camera" for a three-quarter its plan asked; its words, "camera swung 50° off the deck axis").
 */
export const COMPOSED_THREE_QUARTER_DEG = 50;

/** Framing a shot without one is solved with. */
export const DEFAULT_FRAMING: DeskFraming = 'medium';

/**
 * How far back a camera may stand to keep its shot's subjects in frame, as a share of the distance of
 * rideo's camera for the shot at its first frame: about one framing step wider, so the frame still
 * reads close to the framing rideo prompts. A close shot twice as far back reads as the next framing
 * out (a close-up as a medium close-up, a medium as a full figure); a wide shot may become an extreme
 * wide (its coverage, 2.4 times a wide's); an extreme wide, the widest framing, up to 4 times.
 * Over-the-shoulder and point-of-view cameras stand where their rules put them. Subjects a camera
 * cannot keep within this leave the frame (desk.check's subject_out_of_frame), and the solve says so.
 */
export const MAX_WIDEN: Readonly<Record<DeskFraming, number>> = {
  extreme_wide: 4,
  wide: 2.4,
  full: 2,
  medium: 2,
  medium_close: 2,
  close_up: 2,
  extreme_close_up: 2,
  over_shoulder: 1,
  pov: 1,
  insert: 2,
};

/**
 * The framings by how much of a figure they show, from the closest to the widest. Not `full`: a medium
 * camera that stands back reads as a medium until it reads as a wide, as it did before the desk had a
 * full framing (a full shot reads as itself until it reads as a wide).
 */
const SIZE_FRAMINGS: readonly DeskFraming[] = [
  'extreme_close_up',
  'close_up',
  'medium_close',
  'medium',
  'wide',
  'extreme_wide',
];

/** The framings in which a face is what one looks at. */
export const NEAR_FRAMINGS: ReadonlySet<DeskFraming> = new Set([
  'medium',
  'medium_close',
  'close_up',
  'extreme_close_up',
]);

/**
 * The framing a camera `ratio` times as far back as rideo's for `framing` amounts to: the framing
 * whose coverage is nearest (by ratio) to the one it covers, the shot's own on a tie.
 */
export function effectiveFraming(framing: DeskFraming, ratio: number): DeskFraming {
  if (!(ratio > 0) || !Number.isFinite(ratio)) return framing;
  const covers = FRAMING_TABLE[framing].coverage_m * ratio;
  let best = framing;
  let off = Math.abs(Math.log(ratio));
  for (const f of SIZE_FRAMINGS) {
    const d = Math.abs(Math.log(covers / FRAMING_TABLE[f].coverage_m));
    if (d < off - 1e-9) {
      best = f;
      off = d;
    }
  }
  return best;
}

/** Room kept beside each subject of a group (m, for a 1.7 m figure) and the margin on the angle it needs. */
const GROUP_PAD_M = 0.25;
const GROUP_MARGIN = 1.1;
/** The share of the frame (from its middle to its edges) what a framing shows of an animal may fill. */
const ANIMAL_ROOM = 0.9;
/** How far a move of rideo's library goes: push/pull share, dolly metres, orbit degrees, crane metres. */
export const PUSH_SHARE = 0.35;
export const DOLLY_M = 1.5;
export const ORBIT_DEG = 30;
export const CRANE_M = 2;

/** Something a camera keeps in its picture, seen from above: where it is from the point the camera is aimed by (m). */
export interface AcrossPoint {
  /** To the right of it. */
  x: number;
  /** Nearer the camera than it. */
  near: number;
  /** How far it reaches to either side. */
  half: number;
  /** How far out it may be (share of the picture's half-width). */
  share: number;
}

/**
 * How far to the right of that point a camera `far` from it looks, for the outermost of `points` to have as much room
 * beside them: who stands nearer takes more of the picture, so the middle in metres puts them at its edge.
 */
export function evenRoom(points: readonly AcrossPoint[], far: number): number {
  const out = (c: number) =>
    Math.max(...points.map((p) => (Math.abs(p.x - c) + p.half) / (Math.max(0.1, far - p.near) * p.share)));
  let lo = Math.min(...points.map((p) => p.x - p.half));
  let hi = Math.max(...points.map((p) => p.x + p.half));
  // (the widest of them falls toward the best aim from both sides)
  for (let i = 0; i < 40; i++) {
    const [a, b] = [lo + (hi - lo) / 3, hi - (hi - lo) / 3];
    if (out(a) < out(b)) hi = b;
    else lo = a;
  }
  return (lo + hi) / 2;
}

/** A camera placement: where it stands and the point it looks at (editor coordinates). */
export interface CameraPlacement {
  position: Vec3;
  target: Vec3;
}

/** A solved camera: where it stands and looks, its lens, and where its move ends (null: no move). */
export interface SolvedCamera {
  position: Vec3;
  target: Vec3;
  lens_mm: number;
  end: CameraPlacement | null;
}

/** What the solver places a camera from (a shot's description with its defaults filled in). */
export interface SolveSpec {
  framing: DeskFraming;
  angle: DeskAngle;
  height: DeskHeight;
  move: DeskMove | null;
  /** Lens in mm (rounded and clamped to 8–800 by the solver, as rideo's). */
  lens_mm: number;
  /** Subjects in order (the first leads: the shoulder of an over-the-shoulder, the eyes of a POV). */
  subjects: string[];
  /**
   * Composition (a brief's staging): the camera keeps each person's whole head and an arm held out
   * (a point, a reach, an offered hand) inside the frame at the shot's samples, not their eyes alone,
   * backing off within its framing's limit (moves.ts keepPoints). Rideo's own solve keeps the eyes.
   */
  compose?: boolean;
  /** The frame it covers when not its framing's (FRAMING_TABLE): one its words ask for chest-up (CHEST_UP). */
  size?: FrameSize;
  /**
   * Its words keep its pair at one depth (words.ts sameDepthAsked): a set piece in its way is looked over (a rise)
   * before it is turned from (clearOf), a turn putting one of them nearer the lens.
   */
  level?: boolean;
  /**
   * Its words keep a rail below its figures' feet (words.ts railBelowFeet): a set piece in its way is looked over (a
   * rise) before it is turned from (clearOf), a turn down a footbridge's deck putting the lens on the line its words
   * film across (the hiking film's round 50, C3·S3: "from the shared raised downstream station … perpendicular to the
   * deck, lens high and tilted down 22° so the near rail projects below her boots", turned onto the bridge's axis,
   * "S3 abandons the shared station and flips the axis").
   */
  raise?: boolean;
  /**
   * A composed over-the-shoulder whose plan puts its far subject in the centre of the frame: the camera looks at it
   * there, not stepped round beside the near one to put it on its third (shoulderThird), which turns the near one's
   * face toward the lens (the hiking film's rounds 46 and 47, C1·S3: "Rosie centre at 0.52", put at 0.70 from 38°
   * off Sammy's back, "Sammy faces right, not away").
   */
  farCentre?: boolean;
  /**
   * A composed over-the-shoulder whose words keep the near one's head whole in the frame (words.ts nearHeadWhole): its
   * camera stands back until the top of that head keeps OTS_HEAD_ROOM and its side OTS_NEAR_HEAD_X (shoulderKept), and
   * steps no nearer it for the far one's third (shoulderThird).
   */
  nearWhole?: boolean;
  /**
   * An over-the-shoulder whose words cut the near one's head out of the frame (words.ts nearHeadCut: "lens 0.4 m behind
   * Rosie's right shoulder, her head out of frame"): its camera stands close behind and beside the near shoulder (OTS_M),
   * at its height, lowered until the near one's chin is above the frame (shoulderCut), not stood back.
   */
  nearCut?: boolean;
  /**
   * Its people are framed at the size they have standing, however they sit or lie (DeskSubject.stature), as a film
   * does (operators/desk-shots.ts filmSolve): a seated face is as large in a close-up as a standing one. And who is
   * alone in a near picture (NEAR_FRAMINGS) is filmed by the way its face looks over the shot, not its body; who goes
   * somewhere in it (GOES_M), round from the way they go: from ahead they are seen to come, not across their path.
   */
  stature?: boolean;
}

/** The scene's line where a camera is solved: the main pair's floor points and the side cameras keep to. */
export interface LinePoints {
  a: Vec3;
  b: Vec3;
  side: 1 | -1;
}

// ---------------------------------------------------------------- rideo's vector math

const r3 = (x: number, y: number, z: number): RVec => ({ x, y, z });
const UP: RVec = r3(0, 1, 0);
const add = (a: RVec, b: RVec): RVec => r3(a.x + b.x, a.y + b.y, a.z + b.z);
const sub = (a: RVec, b: RVec): RVec => r3(a.x - b.x, a.y - b.y, a.z - b.z);
const mul = (a: RVec, k: number): RVec => r3(a.x * k, a.y * k, a.z * k);
const dot = (a: RVec, b: RVec): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: RVec, b: RVec): RVec =>
  r3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const len = (a: RVec): number => Math.hypot(a.x, a.y, a.z);
const norm = (a: RVec): RVec => {
  const l = len(a);
  return l > 1e-9 ? mul(a, 1 / l) : r3(0, 0, 1);
};
const flat = (a: RVec): RVec => r3(a.x, 0, a.z);
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const rad = (deg: number): number => (deg * Math.PI) / 180;

/** A direction turned towards the left of someone facing it (seen from above), as rideo's turnLeft. */
function turnLeft(dir: RVec, deg: number): RVec {
  const left = cross(UP, dir);
  return norm(add(mul(dir, Math.cos(rad(deg))), mul(left, Math.sin(rad(deg)))));
}

/** rideo's lineSide: on which side of the line through a and b a floor point is (+1, −1, or 0 on it). */
export function lineSide(a: Readonly<Vec3>, b: Readonly<Vec3>, p: Readonly<Vec3>): -1 | 0 | 1 {
  const ra = toRideo(a);
  const u = sub(toRideo(b), ra);
  const w = sub(toRideo(p), ra);
  const c = u.x * w.z - u.z * w.x;
  const scale = Math.max(0.05, Math.hypot(u.x, u.z)) * 0.05;
  return Math.abs(c) < scale ? 0 : (Math.sign(c) as -1 | 1);
}

/** A point mirrored across the vertical plane through the floor line a–b (its height kept), as rideo's mirror. */
export function mirrorPoint(a: Readonly<Vec3>, b: Readonly<Vec3>, p: Readonly<Vec3>): Vec3 {
  const ra = toRideo(a);
  const rp = toRideo(p);
  const u = norm(flat(sub(toRideo(b), ra)));
  const w = flat(sub(rp, ra));
  const along = mul(u, dot(w, u));
  const m = sub(mul(along, 2), w);
  return toEditor(r3(ra.x + m.x, rp.y, ra.z + m.z));
}

/** rideo's placement: millimetres, the camera at least 5 cm above the floor, heights within −10…200 m. */
function placement(p: RVec, t: RVec): { pos: RVec; target: RVec } {
  return {
    pos: r3(round3(p.x), round3(clamp(p.y, 0.05, 200)), round3(p.z)),
    target: r3(round3(t.x), round3(clamp(t.y, -10, 200)), round3(t.z)),
  };
}

/** rideo's camera basis (no roll; looking straight down or up the top of the frame is the back of the set). */
function basis(pos: RVec, target: RVec): { forward: RVec; right: RVec; up: RVec } {
  const forward = norm(sub(target, pos));
  const right = Math.abs(forward.y) > 0.999 ? r3(1, 0, 0) : norm(cross(forward, UP));
  return { forward, right, up: cross(right, forward) };
}

// ---------------------------------------------------------------- spec defaults

/**
 * The angle a shot is solved at when it gives none (rideo's defaultCameraSpec): over the shoulder or
 * POV when the framing asks and the cast allows, singles alternating three-quarter left and right
 * by their place in the cut, otherwise the front.
 */
export function defaultAngle(framing: DeskFraming, actorCount: number, index: number): DeskAngle {
  if (framing === 'over_shoulder' && actorCount >= 2) return 'over_shoulder';
  if (framing === 'pov' && actorCount >= 1) return 'pov';
  if (actorCount === 1) return index % 2 === 0 ? 'three_quarter_left' : 'three_quarter_right';
  return 'front';
}

/**
 * The solver's spec of a shot: its own fields, else rideo's defaults (the framing medium, the angle by
 * defaultAngle, eye height). `index`: the shot's place in the cut. `lens`: the lens to keep (the
 * camera's, with keep_lens) when the shot names none.
 */
export function shotSpec(
  scene: DeskScene,
  shot: Pick<ShotData, 'framing' | 'angle' | 'height' | 'move' | 'lens_mm' | 'subjects'> & {
    layout?: ShotData['layout'];
  },
  index: number,
  lens?: number | null,
  /**
   * A composed staging's (a host's previz): a shot framed over the shoulder with two actors is one whatever angle
   * it names (a review's fix naming it a right profile had put the camera straight behind the near one's head).
   */
  compose = false,
): SolveSpec {
  const framing = shot.framing ?? DEFAULT_FRAMING;
  const cast = shot.subjects.filter((id) => scene.isActor(id));
  const actors = cast.length;
  const shoulder = compose && framing === 'over_shoulder' && actors >= 2;
  // a composed over-the-shoulder whose plan puts its far one (the second of its cast) in the centre (SolveSpec.farCentre)
  const farCentre = shoulder && shot.layout?.find((l) => l.subject === cast[1])?.side === 'centre';
  return {
    framing,
    angle: shoulder ? 'over_shoulder' : (shot.angle ?? defaultAngle(framing, actors, index)),
    height: shot.height ?? 'eye',
    move: shot.move,
    lens_mm: shot.lens_mm ?? lens ?? FRAMING_TABLE[framing].lens_mm,
    subjects: [...shot.subjects],
    ...(farCentre ? { farCentre: true } : {}),
  };
}

// ---------------------------------------------------------------- what a shot keeps in frame

/**
 * Moves that turn the camera away from the shot's subjects by design (a pan or tilt to something
 * else, a whip pan): their subjects are checked in frame, and kept in frame by the solve, at the
 * shot's first frame only (rideo checks every shot at its first frame).
 */
export const TURNING_MOVES: ReadonlySet<string> = new Set([
  'pan_left',
  'pan_right',
  'tilt_up',
  'tilt_down',
  'whip_pan',
]);

/** Moves keyed on every frame that follow the shot's subjects (the centre of their group). */
export const FOLLOW_MOVES: ReadonlySet<DeskMove> = new Set(['tracking_follow', 'steadicam_walk']);

/** The first, middle and last frame of a shot (once each): where desk.check samples it. */
export function shotSamples(shot: Pick<ShotData, 'frame_start' | 'frame_end'>): number[] {
  return [
    ...new Set([shot.frame_start, Math.round((shot.frame_start + shot.frame_end) / 2), shot.frame_end]),
  ];
}

/**
 * The frames a shot's subjects must be in frame at (desk.check's subject_out_of_frame, and what the
 * solver keeps them in frame over): its first, middle and last; the first only for turning moves.
 */
export function inFrameSamples(shot: Pick<ShotData, 'frame_start' | 'frame_end' | 'move'>): number[] {
  return shot.move && TURNING_MOVES.has(shot.move) ? [shot.frame_start] : shotSamples(shot);
}

/**
 * The subjects a shot leaves out of its frame by design, by the angle and framing it is solved with
 * (its spec, from shotSpec): the shoulder of an over-the-shoulder shot (its first actor) at the
 * frame's edge, the viewer of a point-of-view shot (its first actor, else its first subject) behind
 * the camera, and the cast of an insert, which frames its prop.
 */
export function unframedSubjects(
  scene: DeskScene,
  subjects: readonly string[],
  spec: Pick<SolveSpec, 'angle' | 'framing'>,
): Set<string> {
  const firstActor = subjects.find((id) => scene.isActor(id));
  const out = new Set<string>();
  if (spec.angle === 'over_shoulder' && firstActor) out.add(firstActor);
  if (spec.angle === 'pov' && (firstActor ?? subjects[0])) out.add(firstActor ?? subjects[0]);
  if (spec.framing === 'insert') {
    const prop = subjects.find((id) => !scene.isActor(id));
    if (prop) for (const id of subjects) if (id !== prop) out.add(id);
  }
  return out;
}

/** Where a camera that follows a group sees a point of a later frame from the first one's place. */
export type FollowMap = (p: Readonly<Vec3>, frame: number) => Vec3;

/**
 * How a following move (tracking_follow, steadicam_walk) carries its camera from the first frame of
 * `span`: the camera moves with the centre of the subjects' group (and a steadicam turns with their
 * heading; scene.groupCentre and groupHeading, as moves.ts applyCameraMove keys it), so a point at a
 * later frame shows where the point it maps to shows at the first. Null for other moves and without
 * subjects. One subject's centre and heading are its own.
 */
export function followMap(
  scene: DeskScene,
  subjects: readonly string[],
  move: DeskMove | null,
  span: { frame_start: number; frame_end: number },
): FollowMap | null {
  if (!move || !FOLLOW_MOVES.has(move)) return null;
  const from = span.frame_start;
  const c0 = scene.groupCentre(subjects, from);
  if (!c0) return null;
  const h0 = scene.groupHeading(subjects, from, span);
  return (p, frame) => {
    const c = scene.groupCentre(subjects, frame) ?? c0;
    if (move === 'tracking_follow') return [p[0] - c[0] + c0[0], p[1] - c[1] + c0[1], p[2] - c[2] + c0[2]];
    const h = scene.groupHeading(subjects, frame, span);
    // the steadicam turned with the heading by `turn`: turn the point back about the centre
    const turn = Math.atan2(h0[0] * h[1] - h0[1] * h[0], h0[0] * h[0] + h0[1] * h[1]);
    const x = p[0] - c[0];
    const y = p[1] - c[1];
    const cs = Math.cos(-turn);
    const sn = Math.sin(-turn);
    return [c0[0] + x * cs - y * sn, c0[1] + x * sn + y * cs, p[2] - c[2] + c0[2]];
  };
}

/**
 * Where a camera that follows a group, at `pose` at the first frame of `span`, is and looks at a later frame:
 * what followMap maps back, the other way. Null for other moves and without subjects.
 */
export function followedPose(
  scene: DeskScene,
  subjects: readonly string[],
  move: DeskMove | null,
  span: { frame_start: number; frame_end: number },
): ((p: Readonly<Vec3>, frame: number) => Vec3) | null {
  if (!move || !FOLLOW_MOVES.has(move)) return null;
  const c0 = scene.groupCentre(subjects, span.frame_start);
  if (!c0) return null;
  const h0 = scene.groupHeading(subjects, span.frame_start, span);
  return (p, frame) => {
    const c = scene.groupCentre(subjects, frame) ?? c0;
    const d: Vec3 = [p[0] - c0[0], p[1] - c0[1], p[2] - c0[2]];
    if (move === 'tracking_follow') return v3add(c, d);
    const h = scene.groupHeading(subjects, frame, span);
    const turn = Math.atan2(h0[0] * h[1] - h0[1] * h[0], h0[0] * h[0] + h0[1] * h[1]);
    const [cs, sn] = [Math.cos(turn), Math.sin(turn)];
    return v3add(c, [d[0] * cs - d[1] * sn, d[0] * sn + d[1] * cs, d[2]]);
  };
}

// ---------------------------------------------------------------- the solver

interface Figure {
  id: string;
  /** Its mark on the floor. */
  feet: RVec;
  eyes: RVec;
  head: RVec;
  height: number;
  facing: RVec;
  /** Its posed body (an actor CHARACTERS measures); null: a figure straight over its mark (rideo's). */
  body: { chest: RVec; eyes: RVec; head: RVec } | null;
  /** The height its framing's coverage scales with: its height; an animal's body length when longer. */
  size: number;
  /** An animal's body: its front and back ends at the height of its middle, that middle and its chest. */
  animal: { front: RVec; back: RVec; middle: RVec; chest: RVec } | null;
  /** A flying prop: the camera takes its height from the subjects on the floor while there are some. */
  airborne: boolean;
  /** In a film, a person's head: its middle, and half of how broad it is (heads.ts). */
  skull?: { at: RVec; half: number };
  /** A composed over-the-shoulder's far subject who settles in it: its lowest feet and highest head (shoulderAim). */
  span?: readonly [number, number];
}

/** Figure `f` where it is on average over the frames `sets` see it at (its mark, eyes and head). */
function figureOver(f: Figure, sets: readonly { figures: readonly Figure[] }[]): Figure {
  const seen = sets.flatMap((s) => s.figures.filter((x) => x.id === f.id));
  if (seen.length < 2) return f;
  const mean = (pick: (x: Figure) => RVec) =>
    mul(
      seen.reduce((a, x) => add(a, pick(x)), r3(0, 0, 0)),
      1 / seen.length,
    );
  return { ...f, feet: mean((x) => x.feet), eyes: mean((x) => x.eyes), head: mean((x) => x.head) };
}

/**
 * How much of its height a composed over-the-shoulder's far subject lowers by over the shot (its eyes over its mark
 * at their lowest below their highest) for it to be seen settling (shoulderAim): one who sits, kneels or crouches in
 * it (Sammy on the pine's root, 0.43 m up: his eyes 0.2 m lower over his mark).
 */
const SETTLE_SHARE = 0.15;
/** How far below its mark (per metre of its height) a settling far subject's feet are framed down to. */
const SETTLE_FEET_SHARE = 0.1;

/**
 * Where a composed over-the-shoulder looks at its far subject `f` (over its frames, figureOver), at the height of
 * its eyes; one who settles in the shot (lower by SETTLE_SHARE of its height at some frame) is looked at halfway
 * between its lowest feet and its highest head over the shot, its settle in the frame (the hiking film's round 22:
 * Sammy's hips sliding onto the pine's root, "the settle onto the root is entirely out of frame").
 */
function shoulderAim(f: Figure, sets: readonly { figures: readonly Figure[] }[]): Figure {
  const over = figureOver(f, sets);
  const seen = sets.flatMap((s) => s.figures.filter((x) => x.id === f.id));
  if (seen.length < 2) return over;
  // its eyes over its own mark: one raised onto a seat (contact.ts closeSits) settles as much
  const eyes = seen.map((x) => x.eyes.y - x.feet.y);
  if (Math.max(...eyes) - Math.min(...eyes) < SETTLE_SHARE * f.height) return over;
  // (a seated one's feet are ahead of its mark, nearer the lens and lower in the frame than it: a tenth of its
  // height below it)
  const low = Math.min(...seen.map((x) => x.feet.y)) - SETTLE_FEET_SHARE * f.height;
  const high = Math.max(...seen.map((x) => x.head.y));
  return { ...over, eyes: r3(over.eyes.x, (low + high) / 2, over.eyes.z), span: [low, high] };
}

/** How much a near picture shows at least, in distances from the eyes to the crown: a creature is half head. */
const HEAD_COVER: Readonly<Partial<Record<DeskFraming, number>>> = {
  close_up: 1.33,
  medium_close: 2.4,
  medium: 3.4,
};

/** How tall somebody of common proportions is whose picture shows as much as this one's has to (m). */
export function framedStature(
  s: Pick<DeskSubject, 'stature' | 'eyes' | 'head' | 'posed'>,
  framing: DeskFraming,
): number {
  const share = s.posed ? HEAD_COVER[framing] : undefined;
  if (!share) return s.stature;
  const crown = Math.hypot(...s.head.map((v, i) => v - s.eyes[i]));
  return Math.max(s.stature, (share * crown * COVERAGE_FIGURE_M) / FRAMING_TABLE[framing].coverage_m);
}

/**
 * A subject as the solver's figure (rideo coordinates), its points mapped by `map` when given; `film`: the framing of
 * a film's shot, which shows it as large as it is standing (SolveSpec.stature).
 */
function figureOf(
  s: DeskSubject,
  map: ((p: Readonly<Vec3>) => Vec3) | null,
  film: DeskFraming | null = null,
): Figure {
  const at = (p: Readonly<Vec3>) => toRideo(map ? map(p) : p);
  const facing = map ? v3sub(map(v3add(s.feet, s.facing)), map(s.feet)) : s.facing;
  return {
    id: s.id,
    feet: at(s.feet),
    eyes: at(s.eyes),
    head: at(s.head),
    height: s.height,
    facing: norm(flat(toRideo(facing))),
    body: s.posed ? { chest: at(s.chest), eyes: at(s.eyes), head: at(s.head) } : null,
    size: Math.max(s.height, s.extent ? s.extent.length : film ? framedStature(s, film) : 0),
    animal: s.extent
      ? { front: at(s.extent.front), back: at(s.extent.back), middle: at(s.center), chest: at(s.chest) }
      : null,
    airborne: s.airborne,
    ...(film && s.actor && !s.extent && { skull: { at: at(headMiddle(s)), half: headHalf(s) } }),
  };
}

/** Shares of a figure's height its mark, chest, eyes and head stand at (rideo's figurePoints). */
const BODY_SHARES = [0, 0.72, 0.93, 1] as const;

/**
 * The point a framing's look share falls on along a posed body: from its mark up through its chest,
 * eyes and head (for a person standing upright, where it falls on rideo's figure); null for a
 * figure without a body.
 */
function bodyPoint(f: Figure, look: number): RVec | null {
  if (!f.body) return null;
  const pts = [f.feet, f.body.chest, f.body.eyes, f.body.head];
  const share = clamp(look, 0, 1);
  let i = 1;
  while (i < pts.length - 1 && share > BODY_SHARES[i]) i++;
  const t = clamp((share - BODY_SHARES[i - 1]) / (BODY_SHARES[i] - BODY_SHARES[i - 1]), 0, 1);
  return add(pts[i - 1], mul(sub(pts[i], pts[i - 1]), t));
}

/**
 * What a framing shows of an animal (F7; rideo frames people only): all of it, head to tail and
 * hooves to ears, from a medium out; its head and chest in a close-up (the front of its body too in a
 * medium close-up); its eyes and nose in an extreme close-up.
 */
function animalShows(f: Figure, a: NonNullable<Figure['animal']>, framing: DeskFraming): RVec[] {
  const level = (p: RVec, y: number) => r3(p.x, y, p.z);
  switch (framing) {
    case 'extreme_close_up':
      return [f.eyes, level(a.front, f.eyes.y)];
    case 'close_up':
      return [f.head, f.eyes, a.chest, level(a.front, f.eyes.y)];
    case 'medium_close':
      return [f.head, a.chest, level(a.front, f.eyes.y), a.middle];
    default:
      return [f.head, a.front, a.back, level(a.front, f.feet.y), level(a.back, f.feet.y)];
  }
}

/** The middle of the box around points. */
function middleOf(pts: readonly RVec[]): RVec {
  const lo = r3(Infinity, Infinity, Infinity);
  const hi = r3(-Infinity, -Infinity, -Infinity);
  for (const p of pts) {
    lo.x = Math.min(lo.x, p.x);
    lo.y = Math.min(lo.y, p.y);
    lo.z = Math.min(lo.z, p.z);
    hi.x = Math.max(hi.x, p.x);
    hi.y = Math.max(hi.y, p.y);
    hi.z = Math.max(hi.z, p.z);
  }
  return r3((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, (lo.z + hi.z) / 2);
}

/**
 * Where a framing aims on a figure: on a posed person where its look share falls on the body
 * (bodyPoint); on an animal the middle of what the framing shows of it; null for a figure without a
 * body (rideo aims at its mark, at the group's look height).
 */
function aimOf(f: Figure, framing: DeskFraming, look = FRAMING_TABLE[framing].look): RVec | null {
  if (f.animal) return middleOf(animalShows(f, f.animal, framing));
  return bodyPoint(f, look);
}

/** What a framing shows of an animal subject (editor coordinates; [] for other subjects). */
export function animalFramePoints(s: DeskSubject, framing: DeskFraming): Vec3[] {
  const f = figureOf(s, null);
  return f.animal ? animalShows(f, f.animal, framing).map(toEditor) : [];
}

/**
 * The point at share `share` of a subject's height (editor coordinates): on a posed body from its
 * mark up through its chest, eyes and head (bodyPoint), else straight over its feet.
 */
export function subjectPoint(s: DeskSubject, share: number): Vec3 {
  const p = bodyPoint(figureOf(s, null), share);
  return p ? toEditor(p) : [s.feet[0], s.feet[1], s.feet[2] + clamp(share, 0, 1) * s.height];
}

/** Options of the solver. */
export interface SolveOptions {
  /** The scene's line: a camera that would stand on its other side is turned back to its side. */
  line?: LinePoints | null;
  /** What a shot without subjects looks at (rideo: 1 m above the origin). */
  fallbackTarget?: Vec3;
  /**
   * More frames the camera frames its subjects over (F3; the shot's samples): it aims at the middle
   * of where they are at all of them and stands back far enough for the group at each. Subjects that
   * do not move give the camera of `frame` alone.
   */
  over?: readonly number[];
  /** How a following move carries the camera from `frame` to the others (followMap). */
  follow?: FollowMap | null;
  /**
   * Turns a framed camera this far (degrees, to the left of its angle) around its target (the clear
   * view's nearby angles).
   */
  yawDeg?: number;
  /**
   * A framed camera whose start, move or view a set piece, a landmark or a prop blocks turns around
   * its target to the nearest angle where nothing does (CLEAR_VIEW_TURNS, clearView): a brief's
   * staging asks for it; rideo's own solver, which the goldens hold, did not.
   */
  clearView?: boolean;
  /** An over-the-shoulder's distances behind and beside its near subject (m per scale), for clearOf's steps in. */
  ots?: readonly [number, number];
  /**
   * Where the shot's subjects travel over it (rideo x, z, metres; moves.ts travelOf): a composed camera
   * films a walk of at least TRAVEL_ACROSS_M across its path, so the walkers cross the frame.
   */
  travel?: readonly [number, number];
  /**
   * How far a framed camera stands above the height its framing and height give it (m), its target kept:
   * looking down over a long piece across its view (a footbridge's rail; clearOf's last resort).
   */
  rise?: number;
}

/** A camera placed by the solver, before it backs out of set pieces and is rounded (editor coordinates). */
export interface PlacedCamera {
  position: Vec3;
  target: Vec3;
  /**
   * How it stands: around its subjects by framing, angle and height ('framed'), at a subject's eyes
   * ('pov') or over a subject's shoulder ('shoulder').
   */
  rule: 'framed' | 'pov' | 'shoulder';
}

/** The least share of the frame's width a composed over-the-shoulder's near subject covers. */
const OTS_MIN_COVER = 0.22;
/** How far into the frame (of its half-width) the far subject's eyes may be turned off its middle. */
const OTS_FAR_MAX_X = 0.6;

/**
 * Where a composed over-the-shoulder camera at `eye` looks: the far subject's eyes, turned toward the near
 * subject in 2° steps (at most 16°) while the near one covers less than OTS_MIN_COVER of the frame's width
 * (the body's width at its chest, its head's at its eyes), the far one's eyes kept within OTS_FAR_MAX_X:
 * the near shoulder stays a third-ish of the frame, never a sliver at its edge.
 */
function shoulderIn(eye: RVec, fg: Figure, bg: Figure, tanH: number): RVec {
  const at = (target: RVec) => {
    const fwd = norm(sub(target, eye));
    const right = norm(cross(fwd, UP));
    const x = (p: RVec) => dot(sub(p, eye), right) / Math.max(1e-6, dot(sub(p, eye), fwd) * tanH);
    const chest = fg.body?.chest ?? r3(fg.feet.x, fg.feet.y + fg.height * 0.72, fg.feet.z);
    const w = 0.13 * fg.height;
    const xs = [x(add(chest, mul(right, -w))), x(add(chest, mul(right, w))), x(fg.eyes)];
    const cover = Math.max(0, Math.min(1, Math.max(...xs)) - Math.max(-1, Math.min(...xs))) / 2;
    return { cover, near: x(chest), far: x(bg.eyes) };
  };
  const first = at(bg.eyes);
  if (first.cover >= OTS_MIN_COVER) return bg.eyes;
  const d = sub(bg.eyes, eye);
  // the turn either way that brings the near subject furthest in, the least that is enough
  let best = { target: bg.eyes, cover: first.cover };
  for (const towards of [1, -1])
    for (let deg = 2; deg <= 16; deg += 2) {
      const target = add(eye, turnLeft(d, towards * deg));
      const v = at(target);
      if (Math.abs(v.far) > OTS_FAR_MAX_X) break;
      if (v.cover > best.cover + 1e-6) best = { target, cover: v.cover };
      if (v.cover >= OTS_MIN_COVER) break;
    }
  return best.target;
}

/** How far in from the frame's side (of its half-width) farCentreAim brings the near one's head: a hand's width in. */
const OTS_NEAR_HEAD_X = 0.8;
/** How far off the frame's middle (of its half-width) farCentreAim may turn the far one's chest: in the middle third. */
const OTS_CENTRE_X = 0.25;

/**
 * Where a composed over-the-shoulder at `eye` whose plan puts its far subject in the centre (SolveSpec.farCentre) looks,
 * from `aim` (shoulderIn's): turned toward the near subject in 2° steps (at most 16°) while its head stands beyond
 * OTS_NEAR_HEAD_X of the frame's half-width, the far one's chest kept within OTS_CENTRE_X of the middle; the turn that
 * brings the head in furthest, the least that is enough (the hiking film's round 47, C1·S3: "His head is sliced by the
 * left border with no hand-width margin").
 */
function farCentreAim(eye: RVec, aim: RVec, fg: Figure, bg: Figure, tanH: number): RVec {
  const x = (target: RVec, p: RVec) => {
    const fwd = norm(sub(target, eye));
    const right = norm(cross(fwd, UP));
    return dot(sub(p, eye), right) / Math.max(1e-6, dot(sub(p, eye), fwd) * tanH);
  };
  const head = fg.body?.head ?? fg.head;
  const chest = bg.body?.chest ?? bg.eyes;
  let best = { target: aim, x: Math.abs(x(aim, head)) };
  if (best.x <= OTS_NEAR_HEAD_X) return aim;
  const d = sub(aim, eye);
  for (const towards of [1, -1])
    for (let deg = 2; deg <= 16; deg += 2) {
      const target = add(eye, turnLeft(d, towards * deg));
      if (Math.abs(x(target, chest)) > OTS_CENTRE_X) break;
      const v = Math.abs(x(target, head));
      if (v < best.x - 1e-6) best = { target, x: v };
      if (v <= OTS_NEAR_HEAD_X) break;
    }
  return best.target;
}

/** Where across a composed over-the-shoulder's frame (of its half-width) the far one's chest stands: past the third. */
const OTS_FAR_THIRD_X = 0.4;
/** How much further (m) a composed over-the-shoulder steps beside the near one, at most, for the far one's third. */
const OTS_MAX_ACROSS_M = 0.6;
/** The shares of its distance behind the near subject a composed over-the-shoulder may step in to, for the same. */
const OTS_THIRD_BACKS = [1, 0.9, 0.8, 0.7, 0.6] as const;
/** The most a composed over-the-shoulder turns off the far subject's eyes (degrees) to put it on its third. */
const OTS_THIRD_TURN_DEG = 30;

/**
 * A composed over-the-shoulder from `eye`, the far subject on the third away from the near shoulder: its chest at
 * OTS_FAR_THIRD_X of the frame's half-width, the camera turned toward the near subject for it (and on, while that
 * brings in more of a near one that covers less than OTS_MIN_COVER of the frame's width, the far one within
 * OTS_FAR_MAX_X: shoulderIn). Turned so from where it stands, the near one comes into the middle of the frame; so the
 * camera may also step in behind the near one (OTS_THIRD_BACKS of how far behind it it stands) and further beside it
 * (along `beside`, OTS_STEP_M at a time, OTS_MAX_ACROSS_M at most), each place raised OTS_STEP_M at a time
 * (OTS_MAX_RISE_M at most) for the near one's head, and takes, of the places where the near one covers at most
 * OTS_MAX_COVER, the top of its head no higher in the frame than at `eye` looking at the far one's eyes (over
 * OTS_HEAD_ROOM; under it all the same when it stood beside the frame there: turned in, it comes into the frame, the
 * hiking film's round 38, C1·S3 at 70 mm, "Sammy's back of head is cut by the top border … no margin above the ear")
 * and a far one that settles in the shot no further from the frame's middle (over OTS_FAR_SPAN: shoulderKept), the
 * one where the near one covers most (its shoulder the frame's edge, the over-the-shoulder kept), then the least step
 * and rise. The classic over-the-shoulder, and rideo's plans for one (the hiking film's round 29, C2·S4:
 * "Sammy at frame RIGHT … rotated toward frame left", the far one in the middle of the frame: "Sammy sits centre, not
 * frame right"). Null when no place gives it (it looks at the far one's eyes then: shoulderIn). Without `steps` (a step
 * clearOf took to see past a piece), turned where it stands.
 */
function shoulderThird(
  eye: RVec,
  beside: RVec,
  fg: Figure,
  bg: Figure,
  tanH: number,
  tanV: number,
  steps: boolean,
): { at: RVec; target: RVec } | null {
  const chestOf = (f: Figure) => f.body?.chest ?? r3(f.feet.x, f.feet.y + f.height * 0.72, f.feet.z);
  const near = chestOf(fg);
  const far = chestOf(bg);
  const top = r3(fg.eyes.x, fg.feet.y + fg.height, fg.eyes.z);
  const view = (at: RVec, target: RVec) => {
    const fwd = norm(sub(target, at));
    const right = norm(cross(fwd, UP));
    const up = cross(right, fwd);
    const depth = (p: RVec) => Math.max(1e-6, dot(sub(p, at), fwd));
    const x = (p: RVec) => dot(sub(p, at), right) / (depth(p) * tanH);
    const y = (p: RVec) => dot(sub(p, at), up) / (depth(p) * tanV);
    const w = 0.13 * fg.height;
    const xs = [x(add(near, mul(right, -w))), x(add(near, mul(right, w))), x(fg.eyes)];
    return {
      cover: Math.max(0, Math.min(1, Math.max(...xs)) - Math.max(-1, Math.min(...xs))) / 2,
      far: x(far),
      side: x(far) - x(near),
      head: y(top),
      headX: x(top),
      span: bg.span ? Math.max(...bg.span.map((h) => Math.abs(y(r3(bg.eyes.x, h, bg.eyes.z))))) : 0,
    };
  };
  const from = view(eye, bg.eyes);
  // a head beside the frame at `eye` (turned in, it comes into it) is kept under OTS_HEAD_ROOM all the same
  const room = Math.abs(from.headX) <= 1 ? Math.max(OTS_HEAD_ROOM, from.head) : OTS_HEAD_ROOM;
  const farRoom = Math.max(OTS_FAR_SPAN, from.span);
  const step = norm(flat(beside));
  // where it stands behind the near one (along the floor): behind it and beside it, and its height
  const behind = flat(sub(eye, fg.feet));
  const across = dot(behind, step);
  const along = sub(behind, mul(step, across));
  let best: { at: RVec; target: RVec; cover: number; moved: number } | null = null;
  for (const k of steps ? OTS_THIRD_BACKS : [1])
    for (let m = 0; m <= (steps ? OTS_MAX_ACROSS_M : 0) + 1e-9; m += OTS_STEP_M)
      for (let rise = 0; rise <= OTS_MAX_RISE_M + 1e-9; rise += OTS_STEP_M) {
        const at = add(
          add(fg.feet, add(mul(along, k), mul(step, across + m))),
          r3(0, eye.y - fg.feet.y + rise, 0),
        );
        const d = sub(bg.eyes, at);
        const dist = len(d);
        // toward the near subject: the far one moves away from it, across the frame
        const s = view(at, bg.eyes).side >= 0 ? 1 : -1;
        const aim = (deg: number) => add(at, mul(turnLeft(d, s * deg), dist));
        // the least turn that takes `ok` (it takes the most turn), by halves
        const turn = (ok: (deg: number) => boolean): number => {
          let lo = 0;
          let hi = OTS_THIRD_TURN_DEG;
          for (let i = 0; i < 24; i++) {
            const mid = (lo + hi) / 2;
            if (ok(mid)) hi = mid;
            else lo = mid;
          }
          return hi;
        };
        if (s * view(at, aim(OTS_THIRD_TURN_DEG)).far < OTS_FAR_THIRD_X) continue;
        let deg = turn((x) => s * view(at, aim(x)).far >= OTS_FAR_THIRD_X);
        // a near one that would be a sliver at the frame's edge brought in further, the far one within OTS_FAR_MAX_X
        // (shoulderIn): by the turn that brings it furthest in, the least that is enough
        let cover = view(at, aim(deg)).cover;
        for (let more = deg + 1; cover < OTS_MIN_COVER && more <= OTS_THIRD_TURN_DEG; more += 1) {
          const v = view(at, aim(more));
          if (s * v.far > OTS_FAR_MAX_X) break;
          if (v.cover > cover + 1e-6) {
            deg = more;
            cover = v.cover;
          }
        }
        const target = aim(deg);
        const v = view(at, target);
        if (v.cover > OTS_MAX_COVER || v.span > farRoom + 1e-6) continue;
        // a head over the frame's top raised for, as shoulderKept raises
        if (v.head > room + 1e-6) continue;
        const moved = 1 - k + m + rise;
        if (!best || v.cover > best.cover + 0.02 || (v.cover > best.cover - 0.02 && moved < best.moved))
          best = { at, target, cover: v.cover, moved };
        break;
      }
  return best && { at: best.at, target: best.target };
}

/**
 * Whether a composed over-the-shoulder at `eye` looking at `target` has the far subject's chest at OTS_FAR_THIRD_X of
 * the frame's half-width or further, on the side away from the near one's.
 */
function onItsThird(eye: RVec, target: RVec, fg: Figure, bg: Figure, tanH: number): boolean {
  const fwd = norm(sub(target, eye));
  const right = norm(cross(fwd, UP));
  const x = (p: RVec) => dot(sub(p, eye), right) / (Math.max(1e-6, dot(sub(p, eye), fwd)) * tanH);
  const chestOf = (f: Figure) => f.body?.chest ?? r3(f.feet.x, f.feet.y + f.height * 0.72, f.feet.z);
  const far = x(chestOf(bg));
  return Math.abs(far) >= OTS_FAR_THIRD_X && Math.sign(far) === Math.sign(far - x(chestOf(fg)));
}

/** The most of the frame's width a composed over-the-shoulder's near subject covers (shoulderKept). */
const OTS_MAX_COVER = 0.34;
/** How far above the frame's middle (of its half-height) the top of the near subject's head may be (shoulderKept). */
const OTS_HEAD_ROOM = 0.88;
/** How far from the frame's middle (of its half-height) a settling far subject's feet and head may be (shoulderKept). */
const OTS_FAR_SPAN = 0.94;
/** The steps (m) a composed over-the-shoulder camera takes back, and up, to keep the near subject so (shoulderKept). */
const OTS_STEP_M = 0.1;
const OTS_MAX_BACK_M = 1.5;
const OTS_MAX_RISE_M = 0.6;

/** The share of its height an over-the-shoulder's near one's shoulders and chin stand at (shoulderCut). */
const OTS_CUT_SHOULDER = 0.8;
const OTS_CUT_CHIN = 0.87;
/** The lowest share of the near one's height a camera cutting its head out of the frame goes down to, and its steps. */
const OTS_CUT_LOWEST = 0.6;
const OTS_CUT_STEP_M = 0.02;
/** How far past the frame's top (of its half-height) the near one's chin stands once its head is cut (shoulderCut). */
const OTS_CUT_ROOM = 1.05;
/** How far above the frame's middle (of its half-height) the top of the far one's head stands at most (shoulderCut). */
const OTS_CUT_FAR_TOP = 0.8;

/**
 * Where an over-the-shoulder camera that cuts its near one's head out of the frame (SolveSpec.nearCut) stands and
 * looks, from `at` (on the floor, behind and beside the near one), at far one `bg` (shoulderAim: its highest head and
 * lowest feet over the shot, `span`, where it settles): level with the near one's shoulders, toward the far one,
 * tilted down as far as the top of the far one's head stays within OTS_CUT_FAR_TOP of the frame's half-height above
 * its middle, or to the middle of the far one from head to feet where it all fits, so long as the near chin stands
 * OTS_CUT_ROOM past the frame's top: the near head cut by the tilt, the far one as whole as the frame holds. Where no
 * such tilt cuts the near head it is lowered by OTS_CUT_STEP_M (to OTS_CUT_LOWEST of its height), the tilt taken again
 * at each; and it steps back the way `at` stands from the near one by OTS_STEP_M (OTS_MAX_BACK_M at most: as far
 * beside it for as far back, its shoulder kept at the frame's edge) while that one covers more than OTS_MAX_COVER of
 * the frame's width and its head is still cut there. The hiking film's rounds 66 to 69, C2·S4: "lens 0.4 m behind
 * Rosie's right shoulder, her head out of frame", stood back until her shoulder was the frame's edge: "Rosie's whole
 * figure, head included, stands at frame left with her back to the lens … not 0.4 m over her right shoulder"; round
 * 71's, lowered under her chin and looking at Sammy's eyes: "Rosie's blue back and arm fill the left 40% … Sammy
 * occupies about a third of frame height … the right half is blank sky", his sit-down cut off at his waist.
 */
function shoulderCut(
  at: RVec,
  fg: Figure,
  bg: Figure,
  tanH: number,
  tanV: number,
): { eye: RVec; target: RVec } {
  const away = norm(flat(sub(at, fg.feet)));
  const chin = r3(fg.eyes.x, fg.feet.y + fg.height * OTS_CUT_CHIN, fg.eyes.z);
  const chest = fg.body?.chest ?? r3(fg.feet.x, fg.feet.y + fg.height * 0.72, fg.feet.z);
  const [low, high] = bg.span ?? [bg.feet.y, bg.head.y];
  const view = (eye: RVec, target: RVec) => {
    const fwd = norm(sub(target, eye));
    const right = norm(cross(fwd, UP));
    const up = cross(right, fwd);
    const depth = (p: RVec) => Math.max(1e-6, dot(sub(p, eye), fwd));
    const x = (p: RVec) => dot(sub(p, eye), right) / (depth(p) * tanH);
    const w = 0.13 * fg.height;
    const xs = [x(add(chest, mul(right, -w))), x(add(chest, mul(right, w))), x(fg.eyes)];
    return {
      above: dot(sub(chin, eye), up) / (depth(chin) * tanV),
      cover: Math.max(0, Math.min(1, Math.max(...xs)) - Math.max(-1, Math.min(...xs))) / 2,
    };
  };
  // from `eye`, toward the far one and tilted down as far as its head lets (see above)
  const look = (eye: RVec): RVec => {
    const h = flat(sub(bg.eyes, eye));
    const d = Math.max(1e-6, Math.hypot(h.x, h.z));
    const top = Math.atan2(high - eye.y, d);
    const feet = Math.atan2(low - eye.y, d);
    const pitch = Math.max(top - Math.atan(OTS_CUT_FAR_TOP * tanV), (top + feet) / 2);
    return r3(eye.x + h.x, eye.y + Math.tan(pitch) * d, eye.z + h.z);
  };
  const lowest = fg.feet.y + fg.height * OTS_CUT_LOWEST;
  // at a floor point: level with the shoulders, tilted; lowered until that cuts the head, or as low as it goes
  const cutAt = (p: RVec) => {
    let eye = r3(p.x, fg.feet.y + fg.height * OTS_CUT_SHOULDER, p.z);
    let target = look(eye);
    while (view(eye, target).above < OTS_CUT_ROOM && eye.y - OTS_CUT_STEP_M >= lowest - 1e-9) {
      eye = r3(eye.x, eye.y - OTS_CUT_STEP_M, eye.z);
      target = look(eye);
    }
    return { eye, target };
  };
  let best = cutAt(at);
  for (
    let m = OTS_STEP_M;
    m <= OTS_MAX_BACK_M + 1e-9 && view(best.eye, best.target).cover > OTS_MAX_COVER;
    m += OTS_STEP_M
  ) {
    const next = cutAt(add(at, mul(away, m)));
    if (view(next.eye, next.target).above < OTS_CUT_ROOM) break;
    best = next;
  }
  return best;
}

/**
 * Where a composed over-the-shoulder camera stands, from `eye` (behind and beside the near subject at its
 * shoulders' height): with `back`, stepped back from the near subject the way `eye` stands from it (as far beside it for as
 * far back: the shoulder stays at the frame's edge, not its whole back in the middle) while it covers more than
 * OTS_MAX_COVER of the frame's width or a far subject that settles in the shot (shoulderAim's span) reaches past
 * OTS_FAR_SPAN of the frame's half-height (the hiking film's round 24: Sammy standing at the trunk at the first
 * frame, seated on its root from the middle, his head above the frame and "the seated figure's boots cut off"),
 * then up while the top of its head, in the frame's width, stands above
 * OTS_HEAD_ROOM of the frame's half-height, looking at the far subject's eyes. A near subject that stands over a seated far one is otherwise
 * most of the frame with its head cut off (the hiking film's round 18: "Rosie's head is cropped and she fills
 * far more than the left quarter"). With `whole` (its words keep the near head whole: SolveSpec.nearWhole), stepped
 * back too while the top of that head stands above OTS_HEAD_ROOM or its side further out than OTS_NEAR_HEAD_X (the
 * hiking film's rounds 61 to 63, C1·S3: "the entire back of Sammy's head and his right shoulder are inside the left
 * quarter with a hand-width of sky above his ear", his head cut by the frame's top and left at 70 mm).
 */
function shoulderKept(
  eye: RVec,
  fg: Figure,
  bg: Figure,
  tanH: number,
  tanV: number,
  back: boolean,
  whole = false,
): RVec {
  const away = norm(flat(sub(eye, fg.feet)));
  const view = (at: RVec) => {
    const fwd = norm(sub(bg.eyes, at));
    const right = norm(cross(fwd, UP));
    const up = cross(right, fwd);
    const depth = (p: RVec) => Math.max(1e-6, dot(sub(p, at), fwd));
    const x = (p: RVec) => dot(sub(p, at), right) / (depth(p) * tanH);
    const y = (p: RVec) => dot(sub(p, at), up) / (depth(p) * tanV);
    const chest = fg.body?.chest ?? r3(fg.feet.x, fg.feet.y + fg.height * 0.72, fg.feet.z);
    const w = 0.13 * fg.height;
    const xs = [x(add(chest, mul(right, -w))), x(add(chest, mul(right, w))), x(fg.eyes)];
    const cover = Math.max(0, Math.min(1, Math.max(...xs)) - Math.max(-1, Math.min(...xs))) / 2;
    const top = r3(fg.eyes.x, fg.feet.y + fg.height, fg.eyes.z);
    // a settling far subject's lowest feet and highest head (shoulderAim), from the frame's middle
    const far = bg.span ? Math.max(...bg.span.map((h) => Math.abs(y(r3(bg.eyes.x, h, bg.eyes.z))))) : 0;
    return { cover, head: y(top), headX: x(top), far };
  };
  let at = eye;
  for (
    let m = OTS_STEP_M;
    back &&
    m <= OTS_MAX_BACK_M + 1e-9 &&
    (view(at).cover > OTS_MAX_COVER ||
      view(at).far > OTS_FAR_SPAN ||
      (whole && (view(at).head > OTS_HEAD_ROOM || Math.abs(view(at).headX) > OTS_NEAR_HEAD_X)));
    m += OTS_STEP_M
  )
    at = add(eye, mul(away, m));
  // (a head beside the frame, in a long lens's tight over-the-shoulder, is not raised for: its shoulder would go)
  const base = at;
  for (
    let m = OTS_STEP_M;
    m <= OTS_MAX_RISE_M + 1e-9 && view(at).head > OTS_HEAD_ROOM && Math.abs(view(at).headX) <= 1;
    m += OTS_STEP_M
  )
    at = add(base, r3(0, m, 0));
  return at;
}

/**
 * How far a composed shot's subjects travel before its camera films them across their path (m): a stride
 * (the hiking film's round 18: Rosie's metre off the footbridge, filmed from in front of her, walked into the
 * lens; round 21 restaged: her two steps up the trail, half a metre, walked at it too, her boots behind a root).
 */
export const TRAVEL_ACROSS_M = 0.45;
/** How far round from straight ahead of two walking abreast a camera that follows them leads them from (degrees). */
const LEAD_DEG = 25;
/** So far one alone goes in a film's shot and is filmed round from the way they go (SolveSpec.stature), not where they stood (m). */
export const GOES_M = 0.7;

/** How far behind (along the pair's line) and beside the near subject an over-the-shoulder camera stands (m, per scale). */
const OTS_M: readonly [number, number] = [0.55, 0.32];
/**
 * The same for a composed one (a host's blocking). The camera looks at the far subject's eyes, so what the near one
 * covers is set by how far beside it the camera stands for how far back: at 0.32 beside 0.55 back its inner edge is a
 * few degrees off the frame's middle and it covers nearly half the frame (the hiking film's review: "the
 * over-shoulder foreground swallows the frame"); at 0.65 beside 1.05 back, about 8° off at 50 mm, a third of the frame,
 * the far subject in the middle seen nearly from the front (14° off the pair's line).
 */
const OTS_COMPOSED_M: readonly [number, number] = [1.05, 0.65];
/**
 * The lens (mm) OTS_COMPOSED_M is for: at a longer one a composed over-the-shoulder stands that many times further
 * back and beside (at most OTS_MAX_REACH times), so the near subject is the same share of the frame (the hiking
 * film's round 20: at 85 mm from 1.05 m back, a corner of Sammy's shoulder, his chest below the frame).
 */
const OTS_LENS_MM = 50;
const OTS_MAX_REACH = 2.5;
/**
 * Where a composed over-the-shoulder that a piece blocks tries next (clearOf): in toward the near shoulder (a
 * piece behind it), then as far back but further or less far beside it (a piece on the line to it).
 */
const OTS_STEPS_IN: readonly (readonly [number, number])[] = [[0.8, 0.5], OTS_M, [1.05, 0.85], [1.05, 0.45]];

/**
 * Places a camera from a spec at `frame` (rideo's solveCamera), over `o.over` too when given (F3).
 * With `o.line`, a camera that would stand on the other side of the scene's line is turned back to
 * its side.
 */
export function placeCamera(
  scene: DeskScene,
  spec: SolveSpec,
  frame: number,
  o: SolveOptions = {},
): PlacedCamera {
  const framing = spec.framing;
  const lensMm = clamp(Math.round(spec.lens_mm), 8, 800);
  const tanH = DESK_SENSOR_WIDTH_MM / 2 / Math.max(1, lensMm);
  const tanV = tanH / Math.max(0.1, scene.aspect);
  // the subjects at `frame`, and where a camera fitted to the samples sees them at the others (those
  // put away by a hide key at a frame left out there: nothing of them shows)
  const frames = [frame, ...new Set((o.over ?? []).filter((f) => f !== frame))];
  const sets = frames.map((f, i) => {
    const measured = spec.subjects
      .map((id) => scene.subject(id, f))
      .filter((s): s is NonNullable<typeof s> => !!s && !s.hidden);
    const map = i > 0 && o.follow ? (p: Readonly<Vec3>) => o.follow!(p, f) : null;
    const actors = measured.filter((s) => s.actor);
    const props = measured.filter((s) => !s.actor);
    const insertProp = framing === 'insert' ? props[0] : undefined;
    // rideo frames characters; a cast-less shot (other than an insert) frames its props as figures
    const from = actors.length || insertProp ? actors : props;
    return {
      figures: from.map((s) => figureOf(s, map, spec.stature ? framing : null)),
      insert: insertProp ? toRideo(map ? map(insertProp.center) : insertProp.center) : null,
    };
  });
  const figures = sets[0].figures;
  const all = sets.flatMap((s) => s.figures);
  const tallest = Math.max(0.3, ...all.map((s) => s.height));
  const scale = clamp(Math.max(0.3, ...all.map((s) => s.size)) / 1.7, 0.3, 3);
  // the camera's height follows the subjects on the floor; flying props set it only on their own
  const grounded = all.some((s) => !s.airborne) ? all.filter((s) => !s.airborne) : all;
  const floor = grounded.length ? Math.min(...grounded.map((s) => s.feet.y)) : 0;
  const line = o.line ? { a: toRideo(o.line.a), b: toRideo(o.line.b), side: o.line.side } : null;
  const sideOf = (a: RVec, b: RVec, p: RVec) => lineSide(toEditor(a), toEditor(b), toEditor(p));
  const onSide = (dir: RVec, from: RVec): RVec => {
    if (!line) return dir;
    const side = sideOf(line.a, line.b, add(from, mul(dir, 3)));
    if (side === line.side) return dir;
    const u = norm(flat(sub(line.b, line.a)));
    if (side === 0) {
      // on the line: turned about 20° towards the scene's side, so the screen sides stay as they were
      let n = turnLeft(u, 90);
      if (sideOf(line.a, line.b, add(line.a, n)) !== line.side) n = mul(n, -1);
      return norm(add(dir, mul(n, 0.36)));
    }
    // reflect the direction across the line
    return norm(sub(mul(u, 2 * dot(dir, u)), dir));
  };
  const placed = (pos: RVec, target: RVec, rule: PlacedCamera['rule']): PlacedCamera => ({
    position: toEditor(pos),
    target: toEditor(target),
    rule,
  });

  // POV: from the first subject's eyes, where they look (at the second subject when there is one)
  if (spec.angle === 'pov' && figures[0]) {
    const s = figures[0];
    const eyes = add(s.eyes, mul(s.facing, 0.12));
    const target = figures[1] ? figures[1].eyes : add(eyes, mul(s.facing, 4));
    return placed(eyes, target, 'pov');
  }
  // over the shoulder: behind the first subject's shoulder on the scene's side, at the second subject; a
  // composed one stands back further (OTS_COMPOSED_M), so the near shoulder is the frame's edge, not most of it
  if (spec.angle === 'over_shoulder' && figures.length >= 2) {
    const [fg, first] = figures as [Figure, Figure];
    // a composed one looks at the far one where it is over the shot (o.over): one who sits down in it is not
    // left at the bottom of the frame, looked at where it stood at the first frame, but seen settling whole
    // (shoulderAim)
    const bg = spec.compose ? shoulderAim(first, sets) : first;
    const away = norm(flat(sub(fg.feet, bg.feet)));
    const side = onSide(turnLeft(away, 90), fg.feet);
    // a near head its words cut out of the frame: close behind and beside the near shoulder, level with it, tilted
    // down to the far one as far as the top of its head over the shot lets (shoulderCut)
    if (spec.nearCut) {
      const [b, a] = o.ots ?? OTS_M;
      const at = add(add(fg.feet, mul(away, b * scale)), mul(side, a * scale));
      const cut = shoulderCut(at, fg, shoulderAim(first, sets), tanH, tanV);
      return placed(cut.eye, cut.target, 'shoulder');
    }
    const [back, across] = o.ots ?? (spec.compose ? OTS_COMPOSED_M : OTS_M);
    // a composed one at a longer lens stands as much further back and beside: the near one the same share of the frame
    const reach = spec.compose ? clamp(lensMm / OTS_LENS_MM, 1, OTS_MAX_REACH) : 1;
    const pos = add(add(fg.feet, mul(away, back * scale * reach)), mul(side, across * scale * reach));
    const eye = r3(pos.x, fg.feet.y + fg.height * 0.86, pos.z);
    if (!spec.compose) return placed(eye, bg.eyes, 'shoulder');
    // (a step clearOf takes to see past a piece, o.ots, is kept where it is: only raised)
    const kept = shoulderKept(eye, fg, bg, tanH, tanV, !o.ots, spec.nearWhole === true);
    // the far one on its third, away from the near shoulder (as it is already when a sliver of a near one is turned
    // toward), else looked at in the middle
    const aim = shoulderIn(kept, fg, bg, tanH);
    // a plan that puts the far one in the centre looks at it there, the near one's head brought in (farCentreAim)
    if (spec.farCentre) return placed(kept, farCentreAim(kept, aim, fg, bg, tanH), 'shoulder');
    if (onItsThird(kept, aim, fg, bg, tanH)) return placed(kept, aim, 'shoulder');
    const third = shoulderThird(kept, side, fg, bg, tanH, tanV, !o.ots && !spec.nearWhole);
    return third ? placed(third.at, third.target, 'shoulder') : placed(kept, aim, 'shoulder');
  }

  // the target: the subjects' centre at the height the framing looks at (the prop of an insert); a
  // posed body is aimed at where the look share falls on it (a lone one in height too: the face of a
  // close-up wherever its pose puts it), an animal at the middle of what the framing shows of it.
  // Over several frames: the middle of where those targets are (exactly the one target when the
  // subjects stay put)
  const look = frameOf(spec).look;
  const targetOf = (set: (typeof sets)[number]): RVec | null => {
    if (set.insert) return set.insert;
    const figs = set.figures;
    if (!figs.length) return null;
    const aims = figs.map((s) => aimOf(s, framing, look) ?? s.feet);
    const cx = aims.reduce((n, a) => n + a.x, 0) / figs.length;
    const cz = aims.reduce((n, a) => n + a.z, 0) / figs.length;
    const cy = figs.reduce((n, s) => n + s.feet.y, 0) / figs.length;
    const lone = figs.length === 1 ? aimOf(figs[0], framing, look) : null;
    return r3(cx, lone ? lone.y : cy + tallest * look, cz);
  };
  const aimed = sets.map(targetOf).filter((t): t is RVec => !!t);
  let target = aimed.length
    ? r3(
        (Math.min(...aimed.map((t) => t.x)) + Math.max(...aimed.map((t) => t.x))) / 2,
        (Math.min(...aimed.map((t) => t.y)) + Math.max(...aimed.map((t) => t.y))) / 2,
        (Math.min(...aimed.map((t) => t.z)) + Math.max(...aimed.map((t) => t.z))) / 2,
      )
    : toRideo(o.fallbackTarget ?? [0, 0, 1]);

  // the direction from the target to the camera
  const angle = spec.angle === 'over_shoulder' || spec.angle === 'pov' ? 'three_quarter_left' : spec.angle;
  const turn = ANGLE_DEG[angle] ?? 0;
  let dir: RVec;
  const goes = o.travel ? Math.hypot(o.travel[0], o.travel[1]) : 0;
  // a film sees one alone come, or go: from its angle round from their way (GOES_M), not across it
  const alone = !!spec.stature && figures.length === 1;
  const travel =
    spec.compose && o.travel && goes >= TRAVEL_ACROSS_M && spec.angle !== 'back' && !alone
      ? r3(o.travel[0], 0, o.travel[1])
      : null;
  if (travel && figures.length) {
    // a composed shot whose subjects travel is filmed across their path, so they cross the frame at one
    // size (a profile pass), not walking into the lens or away from it, whatever angle it names but its
    // back (across the path is the side of one who faces where it walks; its front or three-quarters walk
    // it into the lens): on the scene's side of the line; when the path crosses the line (two walking
    // abreast), on the side the audience sees the set from, and a camera that follows two walking abreast
    // (FOLLOW_MOVES; its first two subjects further apart across the path than along it, as a solve
    // without the line reads them too) leads them instead, from ahead and LEAD_DEG round to that side:
    // from beside them one hides the other (the hiking film's round 18: "depth-staggered"), from ahead they
    // walk side by side at the size the camera keeps; two in single file it never leads (round 70's C2·S7,
    // stood in single file as its check asked, refitted to a lead its plan's solves without the line gave)
    let n = turnLeft(norm(travel), 90);
    const along = line ? norm(flat(sub(line.b, line.a))) : null;
    if (line && along && Math.abs(dot(n, along)) < Math.cos(Math.PI / 6)) {
      if (sideOf(line.a, line.b, add(target, mul(n, 3))) !== line.side) n = mul(n, -1);
      dir = n;
    } else {
      if (n.z < 0 || (Math.abs(n.z) < 1e-6 && n.x < 0)) n = mul(n, -1);
      const apart = figures.length >= 2 ? flat(sub(figures[1].feet, figures[0].feet)) : null;
      const abreast = !!apart && Math.abs(dot(apart, n)) > Math.abs(dot(apart, norm(travel)));
      const lead = abreast && !!spec.move && FOLLOW_MOVES.has(spec.move);
      dir = lead ? norm(add(mul(norm(travel), Math.cos(rad(LEAD_DEG))), mul(n, Math.sin(rad(LEAD_DEG))))) : n;
    }
  } else if (figures.length >= 2) {
    let n = turnLeft(norm(flat(sub(figures[1].feet, figures[0].feet))), 90);
    if (line) {
      if (sideOf(line.a, line.b, add(target, mul(n, 3))) !== line.side) n = mul(n, -1);
    } else if (n.z < 0 || (Math.abs(n.z) < 1e-6 && n.x < 0)) n = mul(n, -1);
    dir = turnLeft(n, turn);
  } else if (figures.length === 1) {
    const way = alone && o.travel && goes >= GOES_M ? r3(o.travel[0], 0, o.travel[1]) : null;
    // a composed single's three-quarter further round (COMPOSED_THREE_QUARTER_DEG), but for who comes nearer in it
    const quarter =
      spec.compose && !way && (angle === 'three_quarter_left' || angle === 'three_quarter_right');
    // in a film's near picture round from where the face looks: a head turned to the fire is not seen from behind
    const look =
      alone && !way && !o.follow && NEAR_FRAMINGS.has(framing) ? scene.looks(figures[0].id, frames) : null;
    dir = onSide(
      turnLeft(
        way ? norm(way) : look ? norm(flat(toRideo(look))) : figures[0].facing,
        quarter ? Math.sign(turn) * COMPOSED_THREE_QUARTER_DEG : turn,
      ),
      target,
    );
  } else {
    dir = line ? onSide(r3(0, 0, 1), target) : r3(0, 0, 1);
  }
  if (o.yawDeg) dir = turnLeft(dir, o.yawDeg);

  // across the frame, a group whose subjects move is held where it lets the camera come nearest:
  // the subject needing the most room on the left balanced against the one on the right, nearer
  // ones taking more of the frame (one running ahead does not leave the others small at the far
  // edge). The target keeps the offset rideo's has from that balance at the shot's first frame, so
  // subjects that stay put keep rideo's target
  const right = norm(cross(mul(dir, -1), UP));
  const start = figures.length > 1 && !sets[0].insert ? targetOf(sets[0]) : null;
  // what a film keeps of a group: their heads too, which are not over their feet when they sit or lean
  const kept = all.flatMap((s) => [{ at: s.feet, half: GROUP_PAD_M * scale }, ...(s.skull ? [s.skull] : [])]);
  /** How far from `aim` every subject of a group is inside the picture's width. */
  const groupFitAt = (aim: RVec): number =>
    Math.max(
      ...kept.map(({ at, half }) => {
        const rel = sub(at, flat(aim));
        return dot(rel, dir) + ((Math.abs(dot(rel, right)) + half) / tanH) * GROUP_MARGIN;
      }),
    );
  const coverage = frameOf(spec).coverage_m * scale;
  if (start && spec.stature) {
    // a film's group stands in the middle as the lens sees it, from as far away as it then is
    const from = target;
    const points = kept.map(({ at, half }) => {
      const rel = sub(at, flat(from));
      return { x: dot(rel, right), near: dot(rel, dir), half, share: 1 };
    });
    for (let i = 0; i < 3; i++) {
      const far = Math.max(coverage / 2 / tanV, groupFitAt(target), 0.3);
      target = add(from, mul(right, evenRoom(points, far)));
    }
  } else if (start) {
    const k = GROUP_MARGIN / tanH;
    // the lateral offset minimising the distance groupFit asks for (the max of a + k|x − s| over
    // the subjects is least where its two sides meet)
    const balance = (fs: readonly Figure[]) => {
      let toLeft = -Infinity;
      let toRight = -Infinity;
      for (const s of fs) {
        const rel = sub(s.feet, flat(target));
        toLeft = Math.max(toLeft, dot(rel, dir) - k * dot(rel, right));
        toRight = Math.max(toRight, dot(rel, dir) + k * dot(rel, right));
      }
      return (toRight - toLeft) / (2 * k);
    };
    const shift = balance(all) - balance(figures) + dot(sub(start, target), right);
    if (shift) target = add(target, mul(right, shift));
  }

  // the distance: the framing's coverage, and every subject of a group inside the frame's width by
  // angle (one nearer the camera than the group's centre covers a wider angle), at every frame
  const groupFit = figures.length > 1 ? groupFitAt(target) : 0;
  // an animal: far enough back for what the framing shows of it (all of it from a medium out) to
  // fill at most ANIMAL_ROOM of the frame, at every frame
  const animalFit = Math.max(
    0,
    ...all.flatMap((s) =>
      s.animal
        ? animalShows(s, s.animal, framing).map((p) => {
            const rel = sub(p, target);
            const across = Math.abs(dot(rel, right)) / (ANIMAL_ROOM * tanH);
            return dot(rel, dir) + Math.max(across, Math.abs(rel.y) / (ANIMAL_ROOM * tanV));
          })
        : [],
    ),
  );
  const distance = Math.max(coverage / 2 / tanV, groupFit, animalFit, 0.3);
  const eyes = grounded.length ? Math.max(...grounded.map((s) => s.eyes.y)) : 1.5;
  const head = grounded.length ? Math.max(...grounded.map((s) => s.head.y)) : 1.7;
  const y =
    spec.height === 'low'
      ? floor + 0.4 * Math.max(0.6, scale)
      : spec.height === 'high'
        ? head + 1.2
        : spec.height === 'overhead'
          ? head + 4
          : framing === 'wide' || framing === 'extreme_wide'
            ? Math.max(eyes, floor + 1.5)
            : Math.max(floor + 0.3, eyes);
  const rise = y + (o.rise ?? 0) - target.y;
  const along = Math.sqrt(Math.max(distance * distance - rise * rise, (0.3 * distance) ** 2));
  const pos = add(flat(target), mul(dir, along));
  return placed(r3(pos.x, y + (o.rise ?? 0), pos.z), target, 'framed');
}

/**
 * A placed camera made final (rideo's solveCamera ends so): backed out of a set piece it would stand
 * in, backwards along its view (water lets cameras in), judged where it will stand: at least 5 cm
 * above the floor (a low camera backing down out of a landmark's floor would be put back inside
 * it; rideo's landmarks reach down without end); then rounded to the millimetre, with its lens and
 * the end of its move.
 */
export function finishCamera(
  scene: DeskScene,
  spec: Pick<SolveSpec, 'lens_mm' | 'move'>,
  frame: number,
  placed: Pick<PlacedCamera, 'position' | 'target'>,
): SolvedCamera {
  const lensMm = clamp(Math.round(spec.lens_mm), 8, 800);
  const target = toRideo(placed.target);
  let p = toRideo(placed.position);
  const back = norm(sub(p, target));
  const solids = scene.solids(frame);
  const inside = (q: RVec) => scene.insideSolid(toEditor(r3(q.x, clamp(q.y, 0.05, 200), q.z)), frame, solids);
  for (let i = 0; i < 40 && inside(p); i++) p = add(p, mul(back, 0.5));
  const start = placement(p, target);
  const startEd = { position: toEditor(start.pos), target: toEditor(start.target) };
  return { ...startEd, lens_mm: lensMm, end: moveEnd(startEd, lensMm, scene.aspect, spec.move) };
}

/**
 * Places a camera from a spec at `frame` (rideo's solveCamera): placeCamera, then finishCamera. With
 * `o.line`, a camera that would stand on the other side of the scene's line is turned back to its
 * side; `o.fallbackTarget` is what a shot without subjects looks at (rideo: 1 m above the origin);
 * `o.over` frames the subjects over more frames (F3).
 */
export function solveCamera(
  scene: DeskScene,
  spec: SolveSpec,
  frame: number,
  o: SolveOptions = {},
): SolvedCamera {
  return clearOf(scene, spec, frame, o, (x) =>
    finishCamera(scene, spec, frame, placeCamera(scene, spec, frame, x)),
  );
}

/**
 * The camera `solve` gives with options `o`; with `o.clearView`, a framed one whose view or move a
 * solid blocks is solved again turned around its target by CLEAR_VIEW_TURNS (nearest first), and the
 * first clear one taken that `keep` accepts (the side of the line); none clear (a long piece across the
 * view, a footbridge's rail across the body, that no turn sees past), raised over it by CLEAR_VIEW_RISES at
 * its own angle, looking down; one whose pair its words keep at one depth (SolveSpec.level), or a rail below its
 * figures' feet (SolveSpec.raise), raised before it
 * is turned; none clear: the first.
 */
export function clearOf<C extends SolvedCamera>(
  scene: DeskScene,
  spec: SolveSpec,
  frame: number,
  o: SolveOptions,
  solve: (o: SolveOptions) => C,
  keep: (c: C) => boolean = () => true,
): C {
  const first = solve(o);
  const clear = (c: C) => clearView(scene, c, frame, spec.subjects);
  if (spec.angle === 'over_shoulder') {
    // an over-the-shoulder stands where it must; a composed one a piece blocks (a pine between the camera
    // and its near subject) steps in toward the near shoulder, else to either side (OTS_STEPS_IN)
    if (!o.clearView || !spec.compose || clear(first)) return first;
    for (const ots of OTS_STEPS_IN) {
      const c = solve({ ...o, ots });
      if (keep(c) && clear(c)) return c;
    }
    return first;
  }
  // a point of view stands where it must
  if (!o.clearView || spec.angle === 'pov') return first;
  // a composed medium or wider sees its bodies whole when a turn or a rise does (bodySeen), else its faces
  // and chests as any camera does
  const body = bodySeen(spec);
  const passes = body ? [body, null] : [null];
  // turned round its target, else raised over what is in its way; a pair kept at one depth (spec.level) raised first,
  // a turn putting one of them nearer the lens (the hiking film's round 31, C3·S7: turned 30° off the footbridge's
  // near rail, "he is clearly smaller/deeper than Rosie"), and one whose words keep a rail below the feet (spec.raise)
  const turns = CLEAR_VIEW_TURNS.map((turn) => ({ ...o, yawDeg: (o.yawDeg ?? 0) + turn }));
  const rises = CLEAR_VIEW_RISES.map((rise) => ({ ...o, rise: (o.rise ?? 0) + rise }));
  const tries = spec.level || spec.raise ? [...rises, ...turns] : [...turns, ...rises];
  for (const seen of passes) {
    const sees = (c: C) => clearView(scene, c, frame, spec.subjects, seen);
    if (sees(first)) return first;
    for (const t of tries) {
      const c = solve(t);
      if (keep(c) && sees(c)) return c;
    }
  }
  return first;
}

/** The turns (degrees) solveCamera tries, nearest first, for a camera a set piece blocks. */
export const CLEAR_VIEW_TURNS = [15, -15, 30, -30, 45, -45] as const;
/** How far (m) a camera no turn clears rises, lowest first, to look down over what blocks it. */
export const CLEAR_VIEW_RISES = [0.4, 0.8, 1.2] as const;
/** How much of a view's end is the subject's own room (m): what stands there does not block it. */
const SUBJECT_M = 0.5;
/** Sight lines from a camera to a subject's body, evenly from its chest to its eyes (clearView). */
const UPPER_BODY_SIGHTS = 8;

/**
 * Whether a solved camera sees its target and moves without passing through a set piece (a landmark,
 * a prop or a library set's piece, by its geometry, or one of the film's sets: DeskScene.viewRays): its start and the end of its
 * move, the path between them, and the line from each to its target but for its last half metre (the
 * subject's own room); and from its start, each of `subjects` at `frame` (its eyes, its chest and the
 * body between them seen, UPPER_BODY_SIGHTS lines: stand.ts hiddenBehind). A camera inside a piece sees its inside first: not clear.
 */
export function clearView(
  scene: DeskScene,
  c: SolvedCamera,
  frame: number,
  subjects: readonly string[] = [],
  body: BodySeen = null,
): boolean {
  if (!inTheOpen(scene, c, frame)) return false;
  const rays = scene.viewRays(frame);
  const { rc } = rays;
  const blocked = (a: Readonly<Vec3>, b: Readonly<Vec3>, keepEnd: number): boolean => {
    const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const far = Math.hypot(d[0], d[1], d[2]) - keepEnd;
    return far > 1e-6 && rc.cast(a, d, far) !== null;
  };
  if (blocked(c.position, c.target, SUBJECT_M)) return false;
  if (c.end && (blocked(c.position, c.end.position, 0) || blocked(c.end.position, c.end.target, SUBJECT_M)))
    return false;
  for (const id of subjects) {
    const sub = scene.isActor(id) ? scene.subject(id, frame) : null;
    if (!sub) continue;
    // the face and the body both seen: a post through the chest or a rail across the eyes blocks, and a bar
    // across the body between them (a footbridge's handrail, too thin for one sight line to meet)
    for (let k = 0; k < UPPER_BODY_SIGHTS; k++) {
      const t = k / (UPPER_BODY_SIGHTS - 1);
      const p: Vec3 = [
        sub.chest[0] + (sub.eyes[0] - sub.chest[0]) * t,
        sub.chest[1] + (sub.eyes[1] - sub.chest[1]) * t,
        sub.chest[2] + (sub.eyes[2] - sub.chest[2]) * t,
      ];
      if (hiddenBehind(rays, c.position, [p])) return false;
    }
    if (!body) continue;
    // a composed medium or wider: the body below the chest (to the hips, a full figure's to the knees) and
    // its shoulders' width either side, so a rail across the belly or a post beside the chest blocks too
    const low = BODY_SEEN_SHARE[body];
    const along = (share: number): Vec3 => [
      sub.feet[0] + (sub.chest[0] - sub.feet[0]) * share,
      sub.feet[1] + (sub.chest[1] - sub.feet[1]) * share,
      sub.feet[2] + (sub.chest[2] - sub.feet[2]) * share,
    ];
    for (let k = 0; k < LOWER_BODY_SIGHTS; k++) {
      const share = low + ((1 - low) * k) / LOWER_BODY_SIGHTS;
      if (hiddenBehind(rays, c.position, [along(share)])) return false;
    }
    const to: Vec3 = [sub.chest[0] - c.position[0], sub.chest[1] - c.position[1], 0];
    const n = Math.hypot(to[0], to[1]);
    if (n < 1e-6) continue;
    const w = SHOULDER_SHARE * sub.height;
    for (const k of [-1, 1]) {
      const p: Vec3 = [sub.chest[0] - (to[1] / n) * w * k, sub.chest[1] + (to[0] / n) * w * k, sub.chest[2]];
      if (hiddenBehind(rays, c.position, [p])) return false;
    }
  }
  return true;
}

/** Whether a camera and the end of its move stand in the open, and no piece of the set lies on its way. */
export function wayClear(scene: DeskScene, c: SolvedCamera, frame: number): boolean {
  if (!inTheOpen(scene, c, frame)) return false;
  const way = (c.end?.position ?? c.position).map((v, i) => v - c.position[i]) as Vec3;
  const far = Math.hypot(...way);
  return far < 1e-6 || scene.viewRays(frame).rc.cast(c.position, way, far) === null;
}

/** The most of a picture that pieces of a set right before the lens may cover (clearView). */
export const FOREGROUND_MOST = 0.25;

/**
 * Whether a camera, and the end of its move, stand in no piece and not in the ground of the film's sets
 * (sets/space.ts), with no more than FOREGROUND_MOST of the picture covered by what is right before it.
 */
export function inTheOpen(scene: DeskScene, c: SolvedCamera, frame: number): boolean {
  const space = scene.viewSpace(frame);
  if (!space) return true;
  const skip = scene.trims(frame);
  return [{ position: c.position, target: c.target }, c.end].every(
    (at) =>
      !at ||
      (!space.cameraIn(at.position, skip) &&
        foregroundCover(scene, space, at.position, at.target, c.lens_mm, skip) <= FOREGROUND_MOST),
  );
}

/** The direction a picture shows at x and y in −1 … 1 of its width and height. */
export function pictureRays(v: CameraView): (x: number, y: number) => Vec3 {
  return (x, y) => {
    const [h, u] = [x * v.tanH, y * v.tanV];
    return [
      v.forward[0] + v.right[0] * h + v.up[0] * u,
      v.forward[1] + v.right[1] * h + v.up[1] * u,
      v.forward[2] + v.right[2] * h + v.up[2] * u,
    ];
  };
}

/** How much of a camera's picture (0 … 1) pieces of a set right before it cover, but for what is trimmed there. */
function foregroundCover(
  scene: DeskScene,
  space: SetSpace,
  position: Readonly<Vec3>,
  target: Readonly<Vec3>,
  lens: number,
  skip?: (t: RaycastTarget) => boolean,
): number {
  const v = viewFromPose(position, target, lens, scene.aspect);
  const far = Math.hypot(target[0] - position[0], target[1] - position[1], target[2] - position[2]);
  return space.cover(position, pictureRays(v), far, skip);
}

/**
 * How much of a composed shot's bodies a clear view sees besides the face and chest (clearView): a medium's
 * to the hips, a full figure's or a wider shot's to the knees; null for tighter shots and uncomposed ones.
 */
export type BodySeen = 'hips' | 'knees' | null;
export function bodySeen(spec: Pick<SolveSpec, 'compose' | 'framing'>): BodySeen {
  if (!spec.compose) return null;
  if (spec.framing === 'medium') return 'hips';
  if (spec.framing === 'full' || spec.framing === 'wide' || spec.framing === 'extreme_wide') return 'knees';
  return null;
}
/** Where a body seen to the hips or knees starts, as a share of the way from its feet to its chest. */
const BODY_SEEN_SHARE: Readonly<Record<'hips' | 'knees', number>> = { hips: 0.55, knees: 0.3 };
/** Sight lines from there up to the chest, and how far either side of the chest the shoulders are (share of height). */
const LOWER_BODY_SIGHTS = 6;
const SHOULDER_SHARE = 0.11;

/**
 * Where a camera move of rideo's library ends (rideo's moveEnd, plus crane_down and dolly_zoom's push),
 * from its start; null for moves without an end placement (pans, tilts, handheld, the moves that
 * follow a subject …). `amount` scales the distance or angle (1 = the library's).
 */
export function moveEnd(
  start: CameraPlacement,
  lensMm: number,
  aspect: number,
  move: DeskMove | null,
  amount = 1,
): CameraPlacement | null {
  if (!move) return null;
  const p = toRideo(start.position);
  const t = toRideo(start.target);
  const b = basis(p, t);
  const toT = sub(t, p);
  const out = (pos: RVec, target: RVec) => {
    const placed = placement(pos, target);
    return { position: toEditor(placed.pos), target: toEditor(placed.target) };
  };
  void lensMm;
  void aspect;
  switch (move) {
    case 'push_in':
    case 'dolly_zoom':
      return out(add(p, mul(toT, PUSH_SHARE * amount)), t);
    case 'pull_out':
      return out(sub(p, mul(toT, PUSH_SHARE * amount)), t);
    case 'dolly_left':
      return out(sub(p, mul(b.right, DOLLY_M * amount)), sub(t, mul(b.right, DOLLY_M * amount)));
    case 'dolly_right':
      return out(add(p, mul(b.right, DOLLY_M * amount)), add(t, mul(b.right, DOLLY_M * amount)));
    case 'orbit_left':
    case 'orbit_right': {
      const v = flat(sub(p, t));
      const r = len(v);
      const k = move === 'orbit_left' ? -1 : 1;
      const a = rad(ORBIT_DEG * amount);
      const turned = add(mul(v, Math.cos(a)), mul(b.right, k * r * Math.sin(a)));
      return out(r3(t.x + turned.x, p.y, t.z + turned.z), t);
    }
    case 'crane_up':
      return out(add(p, r3(0, CRANE_M * amount, 0)), t);
    case 'crane_down':
      return out(sub(p, r3(0, CRANE_M * amount, 0)), t);
    default:
      return null;
  }
}

/** rideo's move ids a blocked camera's start and end placement amount to (rideo's cameraMoveOf). */
export function cameraMoveOf(
  start: CameraPlacement,
  end: CameraPlacement | null,
):
  | 'crane_up'
  | 'crane_down'
  | 'dolly_left'
  | 'dolly_right'
  | 'orbit_left'
  | 'orbit_right'
  | 'push_in'
  | 'pull_out'
  | null {
  if (!end) return null;
  const p = toRideo(start.position);
  const b = basis(p, toRideo(start.target));
  const dp = sub(toRideo(end.position), p);
  const dt = sub(toRideo(end.target), toRideo(start.target));
  const lateral = dot(dp, b.right);
  const forward = dot(flat(dp), norm(flat(b.forward)));
  if (Math.abs(dp.y) > 0.3 && Math.abs(dp.y) >= Math.max(Math.abs(lateral), Math.abs(forward)))
    return dp.y > 0 ? 'crane_up' : 'crane_down';
  if (len(dt) > 0.5 * Math.max(0.01, len(dp)) && Math.abs(lateral) > Math.abs(forward))
    return lateral > 0 ? 'dolly_right' : 'dolly_left';
  if (Math.abs(lateral) > 0.2 && Math.abs(lateral) > Math.abs(forward))
    return lateral > 0 ? 'orbit_right' : 'orbit_left';
  if (Math.abs(forward) > 0.15) return forward > 0 ? 'push_in' : 'pull_out';
  return null;
}

/**
 * Solves the shot's camera from its framing, angle, height, subjects and lens at `frame` (default:
 * its frame_start), without the scene's line. `index`: the shot's place in the cut (default angles).
 */
export function solveShotCamera(
  doc: SceneDoc,
  shot: ShotData,
  o: { frame?: number; aspect?: number; index?: number; line?: LinePoints | null } = {},
): SolvedCamera {
  const scene = new DeskScene(doc, { aspect: o.aspect });
  const spec = shotSpec(scene, shot, o.index ?? 0);
  return solveCamera(scene, spec, o.frame ?? shot.frame_start, { line: o.line ?? null });
}
