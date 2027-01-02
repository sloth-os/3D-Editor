import { z } from 'zod';
import type { Vec3 } from '../math/types';
import type {
  DeskAngle,
  DeskFacing,
  DeskFraming,
  DeskHeight,
  DeskLayoutEntry,
  DeskMove,
  DeskSide,
  ShotData,
} from '../doc/types';
import {
  DESK_ANGLES,
  DESK_CONTINUITIES,
  DESK_FACINGS,
  DESK_FRAMINGS,
  DESK_HEIGHTS,
  DESK_MOVES,
  DESK_SIDES,
} from '../doc/types';
import { lyingInShots } from '../desk/aboard';
import { ACTOR_KINDS } from '../desk/characters';
import {
  MAX_PRE_ROLL,
  MAX_SHOT_FRAME,
  MAX_SHOT_LAYOUT,
  MAX_SHOT_NAME,
  MAX_SHOT_NOTES,
  MAX_SHOT_SECONDS,
  MAX_SHOT_SUBJECTS,
  MAX_SHOTS,
  SHOT_LENS_MAX,
  SHOT_LENS_MIN,
  findShotIndex,
  getShots,
  newShotId,
  setShots,
} from '../desk/shots';
import { DESK_PROPS } from '../desk/props';
import { DeskScene, deskProp, inPicture, lensTangents, projectPoint, viewFromPose } from '../desk/layout';
import { keptOutListed, keptOutNames, type CameraTilt } from '../desk/brief/words';
import {
  DEFAULT_FRAMING,
  FOLLOW_MOVES,
  FRAMING_TABLE,
  MAX_WIDEN,
  bodySeen,
  clearView,
  lineSide,
  shotSpec,
  type FrameSize,
  type SolveSpec,
} from '../desk/solver';
import {
  crossesLine,
  keptLinePoints,
  lineCarried,
  lineOfAction,
  lineOfShot,
  linePointsAt,
  mirrorPose,
  pairPoints,
  type LineOfAction,
} from '../desk/line';
import { freeView } from '../desk/free-view';
import { wholeHeads } from '../desk/whole-heads';
import { movingFrames, shotPace } from '../desk/moving';
import {
  addDeskCamera,
  applyCameraMove,
  cameraHolds,
  dollyRoom,
  fitShotCamera,
  keepShotInFrame,
  pushRoom,
  type PushRoom,
  prepareDeskCamera,
  retimeCameraRange,
  shotFitLosses,
  shotFitReport,
  shotOcclusions,
  viewTarget,
  type CameraPose,
  type FitReport,
  type Occlusion,
} from '../desk/moves';
import {
  LAYOUT_THIRD,
  layoutView,
  planAgreementOver,
  planFit,
  reviewFrames,
  shotCameraView,
} from '../desk/plan';
import { checkShots, jumpCut, jumpCutViews, type DeskIssue } from '../desk/checks';
import { hiddenBehind } from '../desk/stand';
import { buildSet } from '../desk/set';
import { whileStill } from '../eval/still';
import { movingMarks } from '../film/camera-mark';
import { takeShotsOut } from '../film/cut-out';
import { savedCameras } from '../film/other-cuts';
import { keepApproved } from '../film/settled';
import { isFilm } from '../sets/space';
import { exportRideoOperator, importRideoOperator } from '../desk/rideo/operators';
import type { OperatorContext } from './context';
import { OperatorError } from './context';
import { defineOperator, type OperatorRegistry } from './registry';
import { pollObjectMode, setSelection, vec3 } from './helpers';

/*
 * Shot operators of the director's desk (DESK-CORE owns this module; spec §4–§7, §11):
 *
 *   desk.shot_add                 add a shot (and its camera), solved from its framing
 *   desk.shot_update              change a shot (solving its camera again when asked)
 *   desk.shot_remove              remove shots (and their cameras)
 *   desk.shot_move                move a shot in the cut
 *   desk.shot_solve               solve shots' cameras (plan fitting, moves, the 180° line)
 *   desk.check                    continuity checks, blocking lines and layouts (read-only)
 *   desk.set_build                ground, sky and sun (and interior walls) of the set
 *   desk.camera_move              key a camera move over a shot or a range
 *   desk.import_rideo_blocking    a SceneBlocking v1 document (with its shots) as a scene and shots
 *   desk.export_rideo_blocking    the scene as a SceneBlocking v1 document (read-only)
 *
 * Shots live in SceneSettings.shots and are read and written only through desk/shots.ts; the camera
 * work is desk/solver.ts, line.ts, plan.ts and moves.ts, the checks desk/checks.ts, the set
 * desk/set.ts, the SceneBlocking import and export desk/rideo/ (staging from a brief: desk/brief/).
 * Axes: Z up, the front is −Y (rideo +z), facings in degrees about +Z with 0 facing the front.
 */

const framingEnum = z
  .enum(DESK_FRAMINGS)
  .describe(
    'Framing: extreme_wide, wide, medium, medium_close, close_up, extreme_close_up, over_shoulder, pov or insert ' +
      '(how much of the subjects the frame holds; rideo camera.framing)',
  );
const angleEnum = z
  .enum(DESK_ANGLES)
  .describe(
    'Camera angle around the subjects: front, three_quarter_left/right (±35°), profile_left/right (±90°), back, ' +
      'over_shoulder or pov',
  );
const heightEnum = z
  .enum(DESK_HEIGHTS)
  .describe('Camera height: eye, low, high (1.2 m above the head) or overhead (4 m above the head)');
const moveEnum = z
  .enum(DESK_MOVES)
  .describe(
    'Camera move over the shot (rideo move ids): locked_off, push_in, pull_out, dolly_left/right, pan_left/right, ' +
      'tilt_up/down, tracking_follow, steadicam_walk, orbit_left/right, crane_up/down, whip_pan, handheld, ' +
      'dolly_zoom, drone_flyover or rack_focus',
  );
const lensSchema = z
  .number()
  .min(SHOT_LENS_MIN)
  .max(SHOT_LENS_MAX)
  .describe(
    `Lens focal length in mm on a 36 mm wide sensor, ${SHOT_LENS_MIN}–${SHOT_LENS_MAX} (default: the framing's)`,
  );
const subjectsSchema = z
  .array(z.string().describe('Object id or exact name'))
  .max(MAX_SHOT_SUBJECTS)
  .describe(`The shot's subjects (actors or props), at most ${MAX_SHOT_SUBJECTS}; the first leads`);
const layoutSchema = z
  .array(
    z.object({
      subject: z.string().describe('Object id or exact name of one of the subjects'),
      side: z.enum(DESK_SIDES).describe('Third of the frame the subject is in: left, centre or right'),
      facing: z
        .enum(DESK_FACINGS)
        .describe('Which way the subject faces on screen: left, right, camera or away'),
    }),
  )
  .max(MAX_SHOT_LAYOUT)
  .describe(
    'Planned screen layout, one entry per subject (rideo shot.layout): the solve keeps the camera whose view agrees ' +
      'with it (front, three-quarters, profiles, back, over the shoulder); plan_mismatch when none does',
  );
const notesSchema = z
  .string()
  .max(MAX_SHOT_NOTES)
  .describe(`Notes (description, action), at most ${MAX_SHOT_NOTES} characters`);
const continuitySchema = z
  .enum(DESK_CONTINUITIES)
  .describe(
    "How the shot follows the one before: 'cut', or 'continuous' (the action carries on; no jump of marks)",
  );
const preRollSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_PRE_ROLL)
  .describe(
    'Frames before frame_start that are animated and simulated but never exported, so holds and physics settle',
  );
const frameStartSchema = z.number().int().describe('First scene frame of the shot');
const frameEndSchema = z
  .number()
  .int()
  .describe('Last scene frame of the shot (inclusive; at least frame_start)');
const durationSchema = z
  .number()
  .positive()
  .max(MAX_SHOT_SECONDS)
  .describe('Length in seconds at the scene frame rate, when frame_end is not given');
const shotRef = z.string().describe('Shot id or exact name');
const shotRefs = z.array(shotRef).describe('Shot ids or exact names (default: every enabled shot)');

// ---------------------------------------------------------------- shared

/** Default length of a new shot (seconds). */
export const DEFAULT_SHOT_SECONDS = 5;

const fpsOf = (ctx: OperatorContext): number => Math.max(1, ctx.doc.getScene().fps || 24);

/** The object `ref` names (an id or an exact name), or NOT_FOUND. */
function objectRef(ctx: OperatorContext, ref: string): string {
  const id = (ctx.doc.getObject(ref) ?? ctx.doc.resolveObject(ref))?.id;
  if (!id) throw new OperatorError(`Object '${ref}' not found`, 'NOT_FOUND');
  return id;
}

/** The CAMERA object `ref` names; NOT_FOUND, or INVALID_PARAMS when it is not a camera. */
function cameraRef(ctx: OperatorContext, ref: string): string {
  const id = objectRef(ctx, ref);
  if (ctx.doc.getObject(id)?.type !== 'CAMERA')
    throw new OperatorError(`'${ref}' is not a camera object`, 'INVALID_PARAMS');
  return id;
}

/** The index of the shot `ref` names (an id or an exact name) in `shots`, or NOT_FOUND. */
function shotRefIndex(shots: readonly ShotData[], ref: string): number {
  const i = findShotIndex(shots, ref);
  if (i < 0) throw new OperatorError(`Shot '${ref}' not found`, 'NOT_FOUND');
  return i;
}

interface LayoutParam {
  subject: string;
  side: DeskSide;
  facing: DeskFacing;
}

/**
 * Subjects and planned layout resolved to object ids (each once); a planned subject the subjects
 * leave out is added to them. INVALID_PARAMS beyond MAX_SHOT_SUBJECTS.
 */
function castOf(
  ctx: OperatorContext,
  subjects: readonly string[] | undefined,
  layout: readonly LayoutParam[] | undefined,
  base: { subjects: string[]; layout: DeskLayoutEntry[] },
): { subjects: string[]; layout: DeskLayoutEntry[] } {
  const ids = subjects ? [...new Set(subjects.map((r) => objectRef(ctx, r)))] : [...base.subjects];
  let plan = base.layout;
  if (layout) {
    const seen = new Set<string>();
    plan = [];
    for (const e of layout) {
      const subject = objectRef(ctx, e.subject);
      if (seen.has(subject)) continue;
      seen.add(subject);
      plan.push({ subject, side: e.side, facing: e.facing });
    }
  }
  for (const e of plan) if (!ids.includes(e.subject)) ids.push(e.subject);
  if (ids.length > MAX_SHOT_SUBJECTS)
    throw new OperatorError(
      `A shot has at most ${MAX_SHOT_SUBJECTS} subjects (${ids.length} given)`,
      'INVALID_PARAMS',
    );
  return { subjects: ids, layout: plan };
}

/** "Shot <n>" not taken by a shot of `shots`. */
function freeShotName(shots: readonly ShotData[]): string {
  const taken = new Set(shots.map((s) => s.name));
  for (let n = shots.length + 1; ; n++) if (!taken.has(`Shot ${n}`)) return `Shot ${n}`;
}

/** Makes the scene long enough for a shot ending at `frameEnd`. */
function extendScene(ctx: OperatorContext, frameEnd: number): void {
  if (frameEnd > ctx.doc.getScene().frame_end) ctx.doc.updateScene({ frame_end: frameEnd });
}

/** How many shots use each camera. */
function cameraUse(shots: readonly ShotData[]): Map<string, number> {
  const use = new Map<string, number>();
  for (const s of shots) if (s.camera) use.set(s.camera, (use.get(s.camera) ?? 0) + 1);
  return use;
}

/**
 * Refuses a shot over [start, end] on camera `cameraId` that would overlap another shot using the
 * same camera: a camera shows one view at a time, and keying one shot would replace the other's
 * keys over the overlap.
 */
function refuseCameraOverlap(
  shots: readonly ShotData[],
  shot: Pick<ShotData, 'id' | 'name'>,
  cameraId: string | null,
  start: number,
  end: number,
  cameraName: string,
): void {
  if (!cameraId) return;
  const other = shots.find(
    (x) => x.id !== shot.id && x.camera === cameraId && x.frame_start <= end && x.frame_end >= start,
  );
  if (other)
    throw new OperatorError(
      `Shot '${shot.name}' (frames ${start}–${end}) would overlap shot '${other.name}' (frames ` +
        `${other.frame_start}–${other.frame_end}), which shoots with the same camera '${cameraName}': a camera ` +
        'shows one view at a time. Give one of them another camera or another range',
      'INVALID_PARAMS',
    );
}

/**
 * Writes a shot's camera pose at its start (null: where the camera stands, its roll kept) and keys
 * its move from there; the other shots on the camera keep their views.
 */
function poseShot(
  ctx: OperatorContext,
  shot: ShotData,
  pose: CameraPose | null,
  shared: boolean,
  move: DeskMove | null,
  scene?: DeskScene,
  room?: PushRoom,
) {
  prepareDeskCamera(ctx.doc, shot.camera!, shot.id);
  return applyCameraMove(ctx.doc, shot.camera!, move, {
    frame_start: shot.frame_start,
    frame_end: shot.frame_end,
    amount: room?.amount,
    lift: room?.lift,
    moving: movingFrames(ctx.doc, { ...shot, move }),
    seed: shot.id,
    subjects: shot.subjects,
    start: pose ?? undefined,
    scene,
    keyed: shared,
    holds: cameraHolds(getShots(ctx.doc), shot.camera!, shot.frame_start, shot.frame_end, shot.id),
  });
}

/** What solving a shot came to. */
export interface SolvedShot extends FitReport {
  id: string;
  name: string;
  camera: string;
  angle: DeskAngle;
  /** The camera was added for the shot. */
  created: boolean;
  /** Mirrored back over the line. */
  mirrored: boolean;
  /** Refitted to the shot's planned layout. */
  refit: boolean;
  /** The camera agrees with the plan (true without one). */
  agrees: boolean;
  /** How far it was pulled back off a jump cut no turn escapes (JUMP_RESIZE: the cut changes size); absent else. */
  resized?: number;
  /** The degrees down its words' tilt (tiltShots) turned it to look; absent else. */
  tilted?: number;
  /**
   * What the solve gave up for the shot: its planned layout ('plan': the camera disagrees with it at
   * the shot's first frame, plan_mismatch) or keeping its subjects in frame ('in_frame': out_of_frame
   * names who leaves it, subject_out_of_frame); [] when it kept both.
   */
  gave_up: ('plan' | 'in_frame')[];
  /** Subjects an actor the shot does not frame hides from its camera (occluded_subject); [] when none. */
  occluded: Occlusion[];
  /** Where it went to see past the pieces of a film's set (desk/free-view.ts); absent: it stayed. */
  freed?: { turned_deg: number; risen_m: number; nearer: number; move: number };
  /** No view near its own sees its subjects past them. */
  blocked?: true;
  keyframes: number;
}

/** Angles a shot that names none may be solved at instead of its default, to keep its subjects in frame. */
const FREE_ANGLES: readonly DeskAngle[] = [
  'front',
  'three_quarter_left',
  'three_quarter_right',
  'profile_left',
  'profile_right',
];

/** The account of a fit alone (moves.ts FitReport), without its camera. */
const fitOf = (f: FitReport): FitReport => ({
  widened: f.widened,
  distance_ratio: f.distance_ratio,
  effective_framing: f.effective_framing,
  out_of_frame: f.out_of_frame,
  needed_ratio: f.needed_ratio,
});

/** How much less a camera at another angle must stand back to be taken for that alone (share of the distance). */
const FREE_ANGLE_GAIN = 0.1;

/**
 * A shot's camera fitted over the shot (moves.ts fitShotCamera); a shot that names no angle and whose
 * camera at its default angle lets a subject leave the frame, or stands back far enough to read as a
 * wider framing (a subject moving along the view axis, past the camera or out of its framing), tries
 * the others of FREE_ANGLES before keeping that: one that loses fewer of its subjects at the frames
 * desk.check samples (moves.ts shotFitLosses: out of frame, or walking so far away along the view that
 * they no longer read at the framing), else one that keeps the shot's framing where the default does
 * not, else one that stands back clearly less (FREE_ANGLE_GAIN): the side angle that sees it cross
 * the frame. The default angle is kept on a tie. Groups do not try profiles (one of the pair would
 * hide the other, on the line of action).
 */
function fitFreeAngle(
  scene: DeskScene,
  shot: ShotData,
  spec: SolveSpec,
  o: Parameters<typeof fitShotCamera>[3],
): { spec: SolveSpec; solved: ReturnType<typeof fitShotCamera> } {
  const solved = fitShotCamera(scene, spec, shot, o);
  const reads = (c: ReturnType<typeof fitShotCamera>) => c.effective_framing === spec.framing;
  if (
    shot.angle !== null ||
    !FREE_ANGLES.includes(spec.angle) ||
    (!solved.out_of_frame.length && reads(solved))
  )
    return { spec, solved };
  const lost = (s: SolveSpec, c: ReturnType<typeof fitShotCamera>) =>
    shotFitLosses(scene, s, shot, { position: c.position, target: c.target, lens: c.lens_mm }, o);
  type Fit = { spec: SolveSpec; solved: ReturnType<typeof fitShotCamera>; lost: number };
  // fewer subjects lost, then the shot's framing kept, then clearly less standing back
  const better = (a: Fit, b: Fit): boolean =>
    a.lost !== b.lost
      ? a.lost < b.lost
      : reads(a.solved) !== reads(b.solved)
        ? reads(a.solved)
        : a.solved.distance_ratio < b.solved.distance_ratio * (1 - FREE_ANGLE_GAIN);
  let best: Fit = { spec, solved, lost: lost(spec, solved) };
  const group = shot.subjects.length > 1;
  for (const angle of FREE_ANGLES) {
    if (angle === spec.angle || (group && angle.startsWith('profile'))) continue;
    const s = { ...spec, angle };
    const c = fitShotCamera(scene, s, shot, o);
    const fit = { spec: s, solved: c, lost: lost(s, c) };
    if (better(fit, best)) best = fit;
  }
  return { spec: best.spec, solved: best.solved };
}

/**
 * The turns (degrees) tried for a camera whose cut from the shot before is a jump cut, nearest first: to
 * 65° each way, as a camera 21° to one side of the shot before whose turns that way a set piece blocks
 * comes back past it by 35° or 50° the other (round 18's S5 to S6 at the hero pine: 14°, then 29°).
 */
const JUMP_TURNS = [35, -35, 50, -50, 65, -65] as const;

/**
 * How far back (a share of its distance to its target) a camera whose jump cut no turn escapes is pulled, so
 * its subjects come out two thirds of their size at the cut, below checks.ts JUMP_CUT_SIZE_RATIO.
 */
export const JUMP_RESIZE = 1.5;

/**
 * A composed staging's cuts that would be jump cuts (the same subjects, the camera turned less than 30°
 * and their size kept: checks.ts jumpCut), in cut order: the later camera is fitted again turned round
 * its subjects by JUMP_TURNS and kept at the first turn that is no jump cut, stays on its side of the
 * line, sees its subjects (solver.ts clearView) and agrees with its plan when it did; else at the first
 * such turn that keeps the planned subjects in the frame in the plan's order across it, their facings
 * turned with the camera (a jump cut reads worse than a facing a little off the plan: round 18's S5 to
 * S6); else pulled back JUMP_RESIZE along its line to its target, no lower than it stood, when it still
 * sees them as it did, is in no piece, keeps them in the plan's order and agrees with the plan when it
 * did: the cut changes size, not angle (round 23's Sammy on the footbridge's deck twice, every turn putting
 * a rail across him or his face to the lens: "S4 to S5 is a jump cut on the same subject"); none: as it was.
 */
function varyJumpCuts(
  ctx: OperatorContext,
  ids: readonly string[],
  st: {
    shots: ShotData[];
    poses: Map<string, CameraPose>;
    specs: Map<string, SolveSpec>;
    info: Map<string, SolvedShot>;
    use: Map<string, number>;
    reading: () => DeskScene;
    fallbackTarget: Vec3;
    /** Shots whose camera keeps its own angle: left as they are. */
    kept: ReadonlySet<string>;
  },
): void {
  const byId = new Map(st.shots.map((s) => [s.id, s]));
  for (let k = 1; k < ids.length; k++) {
    const prev = byId.get(ids[k - 1]);
    const cur = byId.get(ids[k]);
    const spec = cur ? st.specs.get(cur.id) : undefined;
    const before = cur ? st.poses.get(cur.id) : undefined;
    if (!prev?.camera || !cur?.camera || !spec || !before || st.kept.has(cur.id)) continue;
    // a cut out of a push or a pull: the shot before ends where its move takes it, keyed once the cameras stand
    // (below), not where it stands now; the cut judged here is not the one its checks judge (the hiking film's round
    // 47, C2·S6's pull-out into C2·S7's walk, judged from where the pull starts: S7 pulled back half again to the size
    // the pull ends at, a jump cut still, its pair small in the frame)
    if (prev.move === 'push_in' || prev.move === 'pull_out') continue;
    let scene = st.reading();
    if (jumpCut(scene, prev, cur) === null) continue;
    const shown = (sc: DeskScene) =>
      layoutView(sc, cur, cur.frame_start, shotCameraView(sc, cur, cur.frame_start), { subjectsOnly: true })
        ?.subjects ?? null;
    // the plan judged as the previz's refit judges it (plan.ts planFit: where its review reads it, by the faces):
    // judged at its first frame by the bodies alone, a refit to the plan's facing read as disagreeing, and was
    // turned off the jump cut it made down a footbridge's deck, head-on (the hiking film's round 22)
    const judged = (sc: DeskScene) =>
      planAgreementOver(sc, cur, (f) => shotCameraView(sc, cur, f), { at: reviewFrames(cur), faces: true });
    const agrees = (sc: DeskScene) => judged(sc).agrees;
    // the planned subjects in the plan's order across the frame, left to right (their facings may turn
    // with the camera)
    const RANK = { left: 0, centre: 1, right: 2 } as const;
    const sidesKept = (sc: DeskScene) => {
      const on = shown(sc);
      if (!on) return false;
      const at = (id: string) => on.find((x) => x.subject === id);
      return cur.layout.every((p) =>
        cur.layout.every((q) => {
          const a = at(p.subject);
          const b = at(q.subject);
          if (!a || !b || !a.in_frame || !b.in_frame) return false;
          return RANK[p.side] < RANK[q.side] ? a.x < b.x : true;
        }),
      );
    };
    const agreedBefore = cur.layout.length > 0 && agrees(scene);
    // turned on the side of the line its camera stands on, else on the side the cut into it keeps (line.ts
    // lineCarried): a camera the solve kept across the line (a walk across it filmed from the audience's side)
    // stays across it, as the cuts after it, solved already, keep the side it shows
    const enabled = st.shots.filter((x) => x.enabled);
    const main = lineOfAction(scene, enabled);
    const carried = linePointsAt(
      scene,
      lineCarried(
        scene,
        spec.stature ? lineOfShot(scene, main, enabled, cur) : main,
        st.shots,
        cur.frame_start,
      ),
      cur.frame_start,
    );
    const stands = carried ? lineSide(carried.a, carried.b, before.position) : 0;
    const line = carried && stands !== 0 ? { ...carried, side: stands } : carried;
    const shared = (st.use.get(cur.camera) ?? 0) > 1;
    // the first turn that is no jump cut and keeps the plan's order across the frame and its facings (as a
    // three-quarter may for a profile), should none keep its thirds too
    let fallback: CameraPose | null = null;
    let taken = false;
    // a turn sees as much as the camera does: its bodies whole when it does (solver.ts bodySeen: no rail across
    // them; a jump cut reads better than the freeze through the footbridge's bars), else its faces and chests
    const body = bodySeen(spec);
    const whole =
      !!body &&
      clearView(
        scene,
        { position: before.position, target: before.target, lens_mm: before.lens, end: null } as never,
        cur.frame_start,
        spec.subjects,
        body,
      );
    for (const seen of whole ? [body] : [null]) {
      for (const turn of JUMP_TURNS) {
        const c = fitShotCamera(scene, spec, cur, { line, fallbackTarget: st.fallbackTarget, yawDeg: turn });
        if (line && lineSide(line.a, line.b, c.position) === -line.side) continue;
        if (!clearView(scene, c, cur.frame_start, spec.subjects, seen)) continue;
        const pose = { position: c.position, target: c.target, lens: c.lens_mm };
        poseShot(ctx, cur, pose, shared, null, scene);
        scene = st.reading();
        if (jumpCut(scene, prev, cur) === null) {
          if (!agreedBefore || agrees(scene)) {
            st.poses.set(cur.id, pose);
            st.info.get(cur.id)!.refit = true;
            taken = true;
            break;
          }
          if (!fallback && sidesKept(scene) && (!agreedBefore || (judged(scene).facings ?? 0) === 0))
            fallback = pose;
        }
        poseShot(ctx, cur, before, shared, null, scene);
        scene = st.reading();
      }
      if (taken) break;
    }
    if (!taken && fallback) {
      poseShot(ctx, cur, fallback, shared, null, scene);
      st.poses.set(cur.id, fallback);
      st.info.get(cur.id)!.refit = true;
      continue;
    }
    if (taken) continue;
    // a change of size: pulled back along its line to its target, else to its subjects' feet (the sight lines to
    // them kept, over the rail in front of them), no lower than it stood
    const f0 = cur.frame_start;
    const feet = spec.subjects.flatMap((id) => {
      const p = scene.subject(id, f0)?.feet;
      return p ? [p] : [];
    });
    const anchors: Vec3[] = [before.target];
    if (feet.length)
      anchors.push([0, 1, 2].map((i) => feet.reduce((t, p) => t + p[i]!, 0) / feet.length) as Vec3);
    for (const anchor of anchors) {
      const from = before.position;
      const back: Vec3 = [
        anchor[0] + (from[0] - anchor[0]) * JUMP_RESIZE,
        anchor[1] + (from[1] - anchor[1]) * JUMP_RESIZE,
        Math.max(from[2], anchor[2] + (from[2] - anchor[2]) * JUMP_RESIZE),
      ];
      const c = { position: back, target: before.target, lens_mm: before.lens, end: null } as never;
      if (!clearView(scene, c, f0, spec.subjects, whole ? body : null)) continue;
      if (scene.cameraIn(back, f0)) continue;
      const pose = { position: back, target: before.target, lens: before.lens };
      poseShot(ctx, cur, pose, shared, null, scene);
      scene = st.reading();
      if (jumpCut(scene, prev, cur) === null && sidesKept(scene) && (!agreedBefore || agrees(scene))) {
        st.poses.set(cur.id, pose);
        Object.assign(st.info.get(cur.id)!, { refit: true, resized: JUMP_RESIZE });
        break;
      }
      poseShot(ctx, cur, before, shared, null, scene);
      scene = st.reading();
    }
  }
}

/** 'an' before a framing that starts with a vowel ('an extreme wide'), else 'a'. */
const article = (framing: string): string => (/^[aeiou]/.test(framing) ? 'an' : 'a');

/** How far out (projected x, either way) placeSingles pans a single its plan puts left or right of frame: past a third. */
const SINGLE_SIDE_X = 0.38;
/** How near (projected x) a single panned to where its words put it across the frame comes to it (placeSingles). */
const SINGLE_AT_X = 0.06;
/** How far (m) a single may move over its shot and still be panned to its planned side: it stands, or steps. */
const SINGLE_STILL_M = 0.4;
/**
 * Words keeping props out of a shot ("no prop anywhere in frame", "outside the right and top borders", "outside every
 * border"): placeSingles, orbitSingles, and a host's shot results (desk/brief/results.ts).
 */
export const SINGLE_KEEP_OUT =
  /\bno (?:props?|boards?|posts?|rails?|hardware|signs?)\b|\boutside (?:the (?:[a-z]+ )?(?:and [a-z]+ )?|every |each |all (?:the )?)borders?\b|\bout of (?:the )?frame\b/;
/** How far round its subject (degrees, nearest first) orbitSingles swings a single's camera to keep props out of it. */
const SINGLE_ORBIT_DEG = [15, -15, 30, -30, 45, -45, 60, -60] as const;

/** The kin of a thing words keep out of a frame by name (keptOutOf): a boulder is a rock or a stone, water a stream. */
export const KEPT_OUT_KIN: Readonly<Record<string, readonly string[]>> = {
  boulder: ['rock', 'stone'],
  rock: ['boulder', 'stone'],
  stone: ['rock', 'boulder'],
  trunk: ['tree', 'pine'],
  tree: ['trunk', 'pine'],
  water: ['stream', 'river', 'creek', 'brook'],
  stream: ['water', 'river', 'creek', 'brook'],
};

/**
 * What shot `s`'s words keep out of its frame, as the scene's objects at `frame`: every prop where they keep props out
 * (SINGLE_KEEP_OUT: "No post or trunk in any border"); the set's pieces and props a word of whose label names a thing
 * they keep out by name (words.ts keptOutNames: "no root or boulder in frame"), or its kin (KEPT_OUT_KIN); and those
 * whose labels hold a word they list out of the frame (words.ts keptOutListed: "hero root, boulder and trunk out of
 * frame", that word alone: "trunk" names no background pine). `things`: the things named, for words; `every`: whether
 * they keep every prop out.
 */
export function keptOutOf(
  scene: DeskScene,
  s: Pick<ShotData, 'notes'>,
  frame: number,
): { ids: string[]; every: boolean; things: string[] } {
  const notes = s.notes.toLowerCase();
  const every = SINGLE_KEEP_OUT.test(notes);
  const names = every ? [] : keptOutNames(notes);
  const listed = keptOutListed(notes);
  const things = [...new Set([...names, ...listed])];
  if (!every && !things.length) return { ids: [], every, things };
  const named = (label: string) => {
    const words = (label.toLowerCase().match(/[a-z]+/g) ?? []).map((w) =>
      /[^s]s$/.test(w) ? w.slice(0, -1) : w,
    );
    return (
      names.some((n) => [n, ...(KEPT_OUT_KIN[n] ?? [])].some((w) => words.includes(w))) ||
      listed.some((n) => words.includes(n))
    );
  };
  const ids = [
    ...new Set([
      ...(every ? [...scene.objects.keys()].filter((id) => scene.isProp(id)) : []),
      ...scene
        .landmarks(frame)
        .filter((l) => named(l.label))
        .map((l) => l.id),
      ...[...scene.objects.keys()].filter((id) => scene.isProp(id) && named(scene.name(id))),
    ]),
  ];
  return { ids, every, things };
}

/** The sight lines (across, up) propsShown casts over the part of the frame a prop's bounds cover. */
const SHOWN_GRID = 8;
/** How far (m) propsShown's sight lines reach. */
const SHOWN_REACH_M = 60;

/**
 * How much of `props` shows through camera pose `p` at `frame`: for each, SHOWN_GRID² sight lines over the part of the
 * frame its bounds cover (all of it when a corner of them is behind the lens), those whose first hit among the set's
 * solid pieces is it. A sliver of a post at the frame's edge is seen (the hiking film's round 40, C1·S4: "a brown
 * vertical post edge is visible at the right border", the corners of its bounds all outside the frame); the corners
 * of a footbridge's bounds, in the air beside it, are not.
 */
export function propsShown(scene: DeskScene, props: readonly string[], p: CameraPose, frame: number): number {
  const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
  const rays = scene.viewRays(frame);
  let n = 0;
  for (const id of props) {
    const b = scene.bounds(id, frame);
    if (!b) continue;
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    let behind = false;
    for (const i of [0, 1])
      for (const j of [0, 1])
        for (const k of [0, 1]) {
          const r = projectPoint(view, [
            i ? b.max[0] : b.min[0],
            j ? b.max[1] : b.min[1],
            k ? b.max[2] : b.min[2],
          ]);
          if (!Number.isFinite(r.x) || !Number.isFinite(r.y)) behind = true;
          else
            [x0, x1, y0, y1] = [Math.min(x0, r.x), Math.max(x1, r.x), Math.min(y0, r.y), Math.max(y1, r.y)];
        }
    if (behind) [x0, x1, y0, y1] = [-1, 1, -1, 1];
    [x0, x1, y0, y1] = [Math.max(-1, x0), Math.min(1, x1), Math.max(-1, y0), Math.min(1, y1)];
    if (x0 >= x1 || y0 >= y1) continue;
    for (let i = 0; i < SHOWN_GRID; i++)
      for (let j = 0; j < SHOWN_GRID; j++) {
        const x = x0 + ((x1 - x0) * (i + 0.5)) / SHOWN_GRID;
        const y = y0 + ((y1 - y0) * (j + 0.5)) / SHOWN_GRID;
        const d = [0, 1, 2].map(
          (k) => view.forward[k]! + view.right[k]! * x * view.tanH + view.up[k]! * y * view.tanV,
        );
        const len = Math.hypot(d[0]!, d[1]!, d[2]!);
        const hit = rays.rc.cast(view.position, [d[0]! / len, d[1]! / len, d[2]! / len], SHOWN_REACH_M);
        if (hit && rays.owners.get(hit.target.id)?.owner === id) n++;
      }
  }
  return n;
}

/**
 * Swings the still composed cameras of `order`'s singles whose words keep props, or set pieces or props by name, out of
 * them (keptOutOf), once panned to their planned side (placeSingles), round where they look, at their height and
 * distance, nearest first (SINGLE_ORBIT_DEG), to where none of those they do not frame shows (propsShown, at the shot's
 * first frame), every subject they framed still in frame and seen past every set piece, and their plan agreeing still
 * where it agreed (the hiking film's round 62, C2·S3: "so the hero root, boulder and trunk are entirely OUT of frame",
 * the pine's root and the rock beside it, set pieces, left in the right of Rosie's frame, "Hero geometry still fills
 * Rosie's reverse"):
 * solved round its subject, a single saw a prop close beside it whatever its words said, and a pan can only keep more
 * of one from showing, by its bounds (the hiking film's rounds 27, 37 and 38, C1·S4: "swung far enough toward Sammy's
 * front-right that post, plank and trail pad are outside every border", the trail sign's post filling the right of
 * frame, "Post and plank still in S4"; round 40's, panned to its third, "a brown vertical post edge is visible at the
 * right border"). With none, it stands where it stood.
 */
function orbitSingles(
  order: readonly ShotData[],
  st: {
    poses: Map<string, CameraPose>;
    specs: Map<string, SolveSpec>;
    info: Map<string, SolvedShot>;
    reading: () => DeskScene;
    fallbackTarget: Vec3;
  },
): void {
  for (const s of order) {
    const pose = st.poses.get(s.id);
    const spec = st.specs.get(s.id);
    if (!pose || !spec || spec.angle === 'over_shoulder' || spec.angle === 'pov') continue;
    if (spec.move && spec.move !== 'locked_off') continue;
    const notes = s.notes.toLowerCase();
    if (!SINGLE_KEEP_OUT.test(notes) && !keptOutNames(notes).length && !keptOutListed(notes).length) continue;
    const scene = st.reading();
    const actors = s.subjects.filter((id) => scene.isActor(id));
    if (actors.length !== 1) continue;
    const props = keptOutOf(scene, s, s.frame_start).ids.filter((id) => !s.subjects.includes(id));
    if (!props.length || propsShown(scene, props, pose, s.frame_start) === 0) continue;
    const lost = (p: CameraPose) =>
      shotFitReport(scene, spec, s, p, { fallbackTarget: st.fallbackTarget }).out_of_frame.length;
    const agrees = (p: CameraPose) =>
      planAgreementOver(scene, s, () => viewFromPose(p.position, p.target, p.lens, scene.aspect), {
        at: reviewFrames(s),
        faces: true,
      }).agrees;
    const before = lost(pose);
    const agreed = agrees(pose);
    for (const deg of SINGLE_ORBIT_DEG) {
      const a = (deg * Math.PI) / 180;
      const dx = pose.position[0] - pose.target[0];
      const dy = pose.position[1] - pose.target[1];
      const p: CameraPose = {
        position: [
          pose.target[0] + dx * Math.cos(a) - dy * Math.sin(a),
          pose.target[1] + dx * Math.sin(a) + dy * Math.cos(a),
          pose.position[2],
        ],
        target: [pose.target[0], pose.target[1], pose.target[2]],
        lens: pose.lens,
      };
      if (propsShown(scene, props, p, s.frame_start) > 0 || lost(p) > before) continue;
      if (
        !clearView(
          scene,
          { position: p.position, target: p.target, lens_mm: p.lens, end: null },
          s.frame_start,
          actors,
        )
      )
        continue;
      if (agreed && !agrees(p)) continue;
      st.poses.set(s.id, p);
      st.info.get(s.id)!.refit = true;
      break;
    }
  }
}

/**
 * Pans the composed cameras of `order`'s singles to where their words put them across the frame (`place`: words.ts
 * frameShareOf, to within SINGLE_AT_X, in the third their plans put them in; the hiking film's round 42, C1·S6, "Rosie
 * holds centre-right at 0.62", planned in the centre and framed in the middle), else to the side of the frame
 * their plans put them on: a shot with one
 * actor among its subjects, planned left or right of frame, that moves less than SINGLE_STILL_M over the shot (or
 * that its camera follows, FOLLOW_MOVES: kept where the first frame shows it, its walk or not; the hiking film's
 * rounds 30 to 33, C2·S3, Rosie's tracked steps up the trail, "ends LEFT OF CENTRE … with generous look room to her
 * right", held in the middle) and stands short of that third (or on the other side) where its review reads it
 * (plan.ts reviewFrames; a followed one, at its first frame), its camera turned
 * where it stands until the actor's chest is SINGLE_SIDE_X out to the planned side there; kept only while every subject
 * it framed stays in frame. Solved round its subjects, a single stood in the middle of the frame whatever its plan said
 * (the hiking film's round 26: "Rosie holds CENTRE-RIGHT", framed in the middle, "Rosie is in the centre, not right of
 * frame"). Turned where it stands, a camera sees its subjects as it did: the line of its aim, at nobody, may meet a set
 * piece (round 32's C3·S6, "Rosie sits centre, not in the right third": her pan refused, its aim meeting the
 * footbridge's handrail the words put at frame left). Over the shoulder or from a point of view, it stands where it
 * must.
 */
function placeSingles(
  order: readonly ShotData[],
  st: {
    poses: Map<string, CameraPose>;
    specs: Map<string, SolveSpec>;
    info: Map<string, SolvedShot>;
    reading: () => DeskScene;
    fallbackTarget: Vec3;
    place: Readonly<Record<string, number>>;
  },
): void {
  for (const s of order) {
    const pose = st.poses.get(s.id);
    const spec = st.specs.get(s.id);
    if (!pose || !spec || spec.angle === 'over_shoulder' || spec.angle === 'pov') continue;
    const scene = st.reading();
    const actors = s.subjects.filter((id) => scene.isActor(id));
    const plan = actors.length === 1 ? s.layout.find((l) => l.subject === actors[0]) : undefined;
    // where its words put it across the frame (projected x), in the third its plan does; else that side
    const share = actors.length === 1 ? st.place[s.id] : undefined;
    const third = LAYOUT_THIRD + 0.01;
    const at =
      share === undefined
        ? null
        : plan?.side === 'left'
          ? Math.min(2 * share - 1, -third)
          : plan?.side === 'right'
            ? Math.max(2 * share - 1, third)
            : plan?.side === 'centre'
              ? Math.max(-LAYOUT_THIRD + 0.01, Math.min(LAYOUT_THIRD - 0.01, 2 * share - 1))
              : 2 * share - 1;
    if (at === null && (!plan || plan.side === 'centre')) continue;
    // a camera that follows its single keeps it where its first frame shows it, however far it walks: there
    const follows = !!spec.move && FOLLOW_MOVES.has(spec.move);
    const frames = follows ? [s.frame_start] : reviewFrames(s);
    const subs = frames.map((f) => scene.subject(actors[0]!, f));
    if (subs.some((x) => !x || x.hidden)) continue;
    const [a, b] = [subs[0]!, subs[subs.length - 1]!];
    if (Math.hypot(b.feet[0] - a.feet[0], b.feet[1] - a.feet[1]) > SINGLE_STILL_M) continue;
    const xOf = (p: CameraPose) => {
      const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
      return subs.reduce((n, x) => n + projectPoint(view, x!.chest).x, 0) / subs.length;
    };
    const sign = plan?.side === 'right' ? 1 : -1;
    const now = xOf(pose);
    if (
      !Number.isFinite(now) ||
      (at === null ? now * sign > LAYOUT_THIRD : Math.abs(now - at) <= SINGLE_AT_X)
    )
      continue;
    const { tanH } = lensTangents(pose.lens, scene.aspect);
    // turned about where it stands: by the angle between where the chest is and where it is to be across the frame
    const turned = (by: number): CameraPose => {
      const d = [pose.target[0] - pose.position[0], pose.target[1] - pose.position[1]];
      const [c, n] = [Math.cos(by), Math.sin(by)];
      return {
        position: [pose.position[0], pose.position[1], pose.position[2]],
        target: [
          pose.position[0] + d[0]! * c - d[1]! * n,
          pose.position[1] + d[0]! * n + d[1]! * c,
          pose.target[2],
        ],
        lens: pose.lens,
      };
    };
    const lost = (p: CameraPose) =>
      shotFitReport(scene, spec, s, p, { fallbackTarget: st.fallbackTarget }).out_of_frame.length;
    const before = lost(pose);
    // the props it does not frame that show in it (their middles and the corners of their bounds at the shot's first
    // frame): where its words keep props out of it (SINGLE_KEEP_OUT), a pan brings none in (the hiking film's round 27,
    // C1·S4: the trail sign panned into a point's frame, its words "the post and plank are outside the right and top
    // borders", "no prop anywhere in frame"); else it may (a footbridge's rail at the frame's edge, as planned)
    const props = SINGLE_KEEP_OUT.test(s.notes.toLowerCase())
      ? [...scene.objects.keys()].filter((id) => scene.isProp(id) && !s.subjects.includes(id))
      : [];
    // how much of them shows: of 27 points over each one's bounds (corners, edges' and faces' middles, its middle)
    const shows = (p: CameraPose) => {
      const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
      let n = 0;
      for (const id of props) {
        const b = scene.bounds(id, s.frame_start);
        if (!b) continue;
        for (const i of [0, 0.5, 1])
          for (const j of [0, 0.5, 1])
            for (const k of [0, 0.5, 1]) {
              const q: Vec3 = [
                b.min[0] + i * (b.max[0] - b.min[0]),
                b.min[1] + j * (b.max[1] - b.min[1]),
                b.min[2] + k * (b.max[2] - b.min[2]),
              ];
              if (inPicture(projectPoint(view, q), 1)) n++;
            }
      }
      return n;
    };
    const shown = shows(pose);
    // as far as SINGLE_SIDE_X, else just past the third; either way round, as the frame's x runs: the one that brings
    // the chest out to the planned side
    const turns = (at === null ? [SINGLE_SIDE_X, LAYOUT_THIRD + 0.01].map((x) => sign * x) : [at]).map(
      (x) => Math.atan(x * tanH) - Math.atan(now * tanH),
    );
    // there: at its words' share, within SINGLE_AT_X; else out to its plan's side past the third
    const there = (x: number) => (at === null ? x * sign >= LAYOUT_THIRD : Math.abs(x - at) <= SINGLE_AT_X);
    search: for (const want of turns)
      for (const by of [want, -want]) {
        const p = turned(by);
        if (!there(xOf(p)) || lost(p) > before) continue;
        if (shows(p) > shown) continue;
        st.poses.set(s.id, p);
        st.info.get(s.id)!.refit = true;
        break search;
      }
  }
}

/** How far (projected x, on average over the shares its words give) a group stands from them before placeGroups pans it. */
const GROUP_AT_X = 0.1;
/** How much nearer (projected x, on average) a pan brings a group to its words' shares for placeGroups to keep it. */
const GROUP_GAIN_X = 0.05;
/** How far out (projected x, either way) placeGroups holds a group's chests: a figure's width inside the frame's edge. */
const GROUP_HELD_X = 0.8;
/** How far (degrees, either way) placeGroups pans a group's camera at most. */
const GROUP_MAX_PAN_DEG = 25;
/** The shares of the pan to where a group's words put it that placeGroups tries, the whole first. */
const GROUP_PANS = [1, 0.75, 0.5, 0.25] as const;

/**
 * Where placeGroups reads object `id` across the frame at `frame`: an actor's chest (none while hidden); a prop's origin
 * (a signpost's shaft: its model stands on it) at the height of its bounds' middle; another's bounds' middle.
 */
function placedPoint(scene: DeskScene, id: string, frame: number): Vec3 | null {
  if (scene.isActor(id)) {
    const sub = scene.subject(id, frame);
    return sub && !sub.hidden ? [sub.chest[0], sub.chest[1], sub.chest[2]] : null;
  }
  const b = scene.bounds(id, frame);
  if (!b || !Number.isFinite(b.min[0]) || !Number.isFinite(b.max[0])) return null;
  const mid: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  if (!scene.isProp(id)) return mid;
  const o = scene.origin(id, frame);
  return [o[0], o[1], mid[2]];
}

/**
 * Pans the cameras of `order`'s shots of two or more of the cast whose words put some of them across the frame
 * (`shares`: words.ts frameSharesOf, by shot id and actor id: where one stands at the shot's first frame and ends at
 * its last, a share of the frame's width from its left border; and props or set pieces they put there beside them,
 * words.ts thingSharesOf: "post shaft at frame 0.45", read at placedPoint) round where each stands: by the pan that
 * leaves them as far on one side of where the words put them as on the other (GROUP_MAX_PAN_DEG at most), else GROUP_PANS
 * of it, kept only when it brings them GROUP_GAIN_X nearer on average, loses no subject the camera framed (moves.ts
 * shotFitReport), holds every chest of the cast within GROUP_HELD_X of the middle where the review reads them (or no
 * further out than it was), and, where its words keep props out of it (SINGLE_KEEP_OUT), shows no more of them
 * (propsShown). A still camera's shares at both ends, a moving one's at its first frame; groups further than
 * GROUP_AT_X from theirs only. Over-the-shoulder and point-of-view shots stand where they must, and a camera matched
 * to another shot's takes that one's (matchCameras, after). The hiking film's round 49, C1·S1: "sign centre, Sammy
 * 0.28, Rosie 0.70", staged with Sammy at 0.18 and Rosie at 0.51, "the right third of the frame is empty pine".
 */
function placeGroups(
  order: readonly ShotData[],
  st: {
    poses: Map<string, CameraPose>;
    specs: Map<string, SolveSpec>;
    info: Map<string, SolvedShot>;
    reading: () => DeskScene;
    fallbackTarget: Vec3;
    shares: Readonly<Record<string, Readonly<Record<string, { start: number | null; end: number | null }>>>>;
  },
): void {
  for (const s of order) {
    const pose = st.poses.get(s.id);
    const spec = st.specs.get(s.id);
    const shares = st.shares[s.id];
    if (!pose || !spec || !shares || spec.angle === 'over_shoulder' || spec.angle === 'pov') continue;
    const scene = st.reading();
    const actors = s.subjects.filter((id) => scene.isActor(id));
    if (actors.length < 2) continue;
    const still = !spec.move || spec.move === 'locked_off';
    // each share its words give: the chest at that frame (a prop's origin, a set piece's middle, at its middle's
    // height: placedPoint), and where across the frame (projected x) it is to be
    const wants: { chest: Vec3; at: number }[] = [];
    for (const [id, want] of Object.entries(shares)) {
      const ends: [number | null, number][] = [
        [want.start, s.frame_start],
        [still ? want.end : null, s.frame_end],
      ];
      for (const [share, frame] of ends) {
        const at = share === null ? null : placedPoint(scene, id, frame);
        if (share !== null && at) wants.push({ chest: at, at: 2 * share - 1 });
      }
    }
    if (!wants.length) continue;
    const xs = (p: CameraPose) => {
      const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
      return wants.map((w) => projectPoint(view, w.chest).x);
    };
    const signed = (p: CameraPose) => xs(p).reduce((n, x, i) => n + x - wants[i]!.at, 0) / wants.length;
    const off = (p: CameraPose) =>
      xs(p).reduce((n, x, i) => n + Math.abs(x - wants[i]!.at), 0) / wants.length;
    const now = off(pose);
    if (!Number.isFinite(now) || now <= GROUP_AT_X) continue;
    // turned about where it stands (radians, as placeSingles turns a single)
    const turned = (by: number): CameraPose => {
      const d = [pose.target[0] - pose.position[0], pose.target[1] - pose.position[1]];
      const [c, n] = [Math.cos(by), Math.sin(by)];
      return {
        position: [pose.position[0], pose.position[1], pose.position[2]],
        target: [
          pose.position[0] + d[0]! * c - d[1]! * n,
          pose.position[1] + d[0]! * n + d[1]! * c,
          pose.target[2],
        ],
        lens: pose.lens,
      };
    };
    // the pan leaving them as far on one side of their shares as on the other: the mean signed miss runs one way as
    // the camera turns, so halved to where it changes sign
    const most = (GROUP_MAX_PAN_DEG * Math.PI) / 180;
    let [lo, hi] = [-most, most];
    let flo = signed(turned(lo));
    const fhi = signed(turned(hi));
    if (!Number.isFinite(flo) || !Number.isFinite(fhi)) continue;
    let pan: number;
    if (Math.sign(flo) === Math.sign(fhi)) pan = Math.abs(flo) < Math.abs(fhi) ? lo : hi;
    else {
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        const fm = signed(turned(mid));
        if (!Number.isFinite(fm)) break;
        if (Math.sign(fm) === Math.sign(flo)) [lo, flo] = [mid, fm];
        else hi = mid;
      }
      pan = (lo + hi) / 2;
    }
    const lost = (p: CameraPose) =>
      shotFitReport(scene, spec, s, p, { fallbackTarget: st.fallbackTarget }).out_of_frame.length;
    const before = lost(pose);
    // every chest of the cast where the review reads them, held inside the frame (or no further out than it was)
    const reviewed = reviewFrames(s).flatMap((f) =>
      actors.map((id) => scene.subject(id, f)).filter((x) => !!x && !x.hidden),
    );
    const widest = (p: CameraPose) => {
      const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
      return Math.max(0, ...reviewed.map((x) => Math.abs(projectPoint(view, x!.chest).x)));
    };
    const held = Math.max(GROUP_HELD_X, widest(pose));
    const props = SINGLE_KEEP_OUT.test(s.notes.toLowerCase())
      ? [...scene.objects.keys()].filter((id) => scene.isProp(id) && !s.subjects.includes(id))
      : [];
    const shown = props.length ? propsShown(scene, props, pose, s.frame_start) : 0;
    for (const k of GROUP_PANS) {
      const p = turned(pan * k);
      if (!(off(p) <= now - GROUP_GAIN_X) || lost(p) > before || widest(p) > held + 1e-9) continue;
      if (props.length && propsShown(scene, props, p, s.frame_start) > shown) continue;
      st.poses.set(s.id, p);
      st.info.get(s.id)!.refit = true;
      break;
    }
  }
}

/** How far from where the other shot's camera looks toward where a matched shot's own looked it looks: matchCameras. */
const MATCH_AIMS = [0, 0.25, 0.5, 0.75, 1] as const;
/**
 * How far out (projected x, either way) a still matched camera holds its cast's chests where its review reads them
 * (plan.ts reviewFrames): a wide's figure a body width inside the frame's edge (matchCameras).
 */
export const MATCH_HELD_X = 0.75;
/** The framings a station's shot shows its cast's feet in: stationLoss counts one below the frame's bottom. */
const STATION_FEET_FRAMINGS: ReadonlySet<string> = new Set(['full', 'wide', 'extreme_wide']);
/** What a matched shot costs a station's pose when no aim from there keeps every subject it frames in frame. */
const STATION_LOST = 100;
/** How far back a station stands at a time, and at most: a share of its distance to where it looks, along the floor. */
const STATION_BACK_STEP = 0.1;
const STATION_BACK_MOST = 1;
/** How far across the frame (a share of its width) from where its words put it one of a station's cast may stand. */
const STATION_SHARE_OFF = 0.1;

/**
 * How badly a station's pose frames still matched shot `s`, aimed as matchCameras aims it from there (`held`; null:
 * no aim keeps every subject in frame, STATION_LOST): at the frames its review reads (its strip's first, middle and
 * last: rideo's clipStrip; and plan.ts reviewFrames'), one for each of its cast whose crown stands without the head's
 * room under the frame's top (TILT_CROWN_ROOM), whose chest stands further out than MATCH_HELD_X, or, in a full figure
 * or wider, whose feet stand below the frame's bottom; and one for each of its cast its words put across the frame
 * (`shares`: words.ts frameSharesOf) whose chest stands further than STATION_SHARE_OFF from there at its first frame
 * (start) or its last (end), as the shot results read it (desk/brief/results.ts SHARE_OFF): the hiking film's round 63,
 * C1·S2, S5 and S7 at one station, "Sammy … at 0.28 … Rosie … at 0.62", stood where Sammy showed at 0.13 and Rosie at
 * 0.79 in all three, the station half as far back as their words had it.
 */
function stationLoss(
  scene: DeskScene,
  s: ShotData,
  spec: SolveSpec,
  held: CameraPose | null,
  shares?: Readonly<Record<string, { start: number | null; end: number | null }>>,
): number {
  if (!held) return STATION_LOST;
  const view = viewFromPose(held.position, held.target, held.lens, scene.aspect);
  const feet = STATION_FEET_FRAMINGS.has(spec.framing);
  const frames = new Set([
    s.frame_start,
    Math.round((s.frame_start + s.frame_end) / 2),
    s.frame_end,
    ...reviewFrames(s),
  ]);
  let n = 0;
  for (const f of frames)
    for (const id of s.subjects) {
      const x = scene.isActor(id) ? scene.subject(id, f) : null;
      if (!x || x.hidden) continue;
      const [crown, chest, sole] = [x.head, x.chest, x.feet].map((q) => projectPoint(view, q));
      if (crown!.depth > 0 && crown!.y > TILT_CROWN_ROOM) n++;
      if (chest!.depth > 0 && Math.abs(chest!.x) > MATCH_HELD_X) n++;
      if (feet && sole!.depth > 0 && sole!.y < -1) n++;
    }
  for (const [id, want] of Object.entries(shares ?? {})) {
    if (!scene.isActor(id)) continue;
    for (const [f, share] of [
      [s.frame_start, want.start],
      [s.frame_end, want.end],
    ] as const) {
      const x = share === null ? null : scene.subject(id, f);
      if (!x || x.hidden || share === null) continue;
      const q = projectPoint(view, x.chest);
      if (q.depth > 0 && Number.isFinite(q.x) && Math.abs((q.x + 1) / 2 - share) > STATION_SHARE_OFF) n++;
    }
  }
  return n;
}

/**
 * Stands the cameras of `order`'s shots whose words stand them where another shot's stands (`matches`: that shot's id,
 * by shot id) there: its pose (its position, where it looks and its lens), solved in the same call or keyed at that
 * shot's first frame, else its position and lens looking as near where it looks as keeps every subject the shot frames
 * in frame (MATCH_AIMS of the way to where the shot's own camera looked), else not stood there (the hiking film's round
 * 26 and 27, C1·S7: "locked at the EXACT meadow-side position, height and lens of S2", solved afresh, "S7 is not the
 * S2 camera"; round 32's, looking where its own camera looked when Sammy walked out of S2's frame: "In S2 the post sits
 * at ~0.55 frame width; in S7 it sits at ~0.32"). Of those aims, a still camera takes the nearest that holds its cast's
 * chests within MATCH_HELD_X where the review reads them, else the one that holds them nearest the middle: one kept
 * in frame by a hair is not framed (round 33's C1·S7, Sammy's chest at 0.91 of the half-width: "ends with Sammy
 * clipped at the right border"). Still shots whose words each stand them where another of them stands (one place, none
 * standing only where its own solve put it), that place framing some of their casts badly (stationLoss, summed), stand
 * back from it along the floor, looking where it looked at its height and lens, STATION_BACK_STEP of its distance there
 * at a time to STATION_BACK_MOST, at the first that frames them all (else the one framing them best, when better),
 * that stands in no piece and, solved for a clear view, still sees each one's subjects past the set as it did: round
 * 52's C1·S2, S5 and S7, each naming another, stood at S5's own camera, solved for Sammy walking on the near line, S2's
 * hop on the same mark 1.5 m from its 24 mm lens: "Sammy's head is cut off by the top border in all three frames",
 * critical. (Another of their own poses frames them all from elsewhere: S2's own, solved from the side for its plan,
 * walked S5's and S7's strides at the lens.)
 */
function matchCameras(
  order: readonly ShotData[],
  st: {
    poses: Map<string, CameraPose>;
    specs: Map<string, SolveSpec>;
    info: Map<string, SolvedShot>;
    reading: () => DeskScene;
    fallbackTarget: Vec3;
    matches: Readonly<Record<string, string>>;
    clear: boolean;
    /** Where its shots' words put their cast across the frame (solveShotCameras `shares`): stationLoss. */
    shares?: Readonly<Record<string, Readonly<Record<string, { start: number | null; end: number | null }>>>>;
  },
): void {
  const scene = st.reading();
  const shots = getShots(scene.doc);
  // each shot's own pose, as solved
  const own = new Map(st.poses);
  const isStill = (spec: SolveSpec) => !spec.move || spec.move === 'locked_off';
  // shot `s` from `pose`'s position with its lens, looking where it looks; else as near there as keeps its subjects in
  // frame (one walking on past where the other shot's camera looks: the words stand the camera there, and its frame as
  // near the other's as they let it be); null when no aim does
  const aimed = (s: ShotData, spec: SolveSpec, pose: CameraPose): CameraPose | null => {
    const mine = own.get(s.id)!;
    const at = (target: Readonly<Vec3>): CameraPose => ({
      position: [pose.position[0], pose.position[1], pose.position[2]],
      target: [target[0], target[1], target[2]],
      lens: pose.lens,
    });
    const kept = MATCH_AIMS.map((k) =>
      at([0, 1, 2].map((i) => pose.target[i]! + (mine.target[i]! - pose.target[i]!) * k) as Vec3),
    ).filter(
      (p) => !shotFitReport(scene, spec, s, p, { fallbackTarget: st.fallbackTarget }).out_of_frame.length,
    );
    if (!kept.length) return null;
    // a still one: the farthest out its cast's chests are where the review reads them (a moving one's: none)
    const still = isStill(spec);
    const cast = s.subjects.filter((id) => scene.isActor(id));
    const reviewed = reviewFrames(s).flatMap((f) =>
      cast.map((id) => scene.subject(id, f)).filter((x) => !!x && !x.hidden),
    );
    const widest = (p: CameraPose) => {
      if (!still) return 0;
      const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
      return Math.max(0, ...reviewed.map((x) => Math.abs(projectPoint(view, x!.chest).x)));
    };
    return (
      kept.find((p) => widest(p) <= MATCH_HELD_X) ??
      kept.reduce((best, p) => (widest(p) < widest(best) ? p : best))
    );
  };
  // the stations of still shots each standing where another of them stands, where the one the first of them takes (its
  // other's own) frames some of their casts badly: stood back from it along the floor, looking where it looked
  const stations = new Map<string, CameraPose>();
  const root = new Map(order.map((s) => [s.id, s.id]));
  const find = (id: string): string => {
    let r = id;
    while (root.get(r) !== r) r = root.get(r)!;
    return r;
  };
  for (const s of order) {
    const ref = st.matches[s.id];
    if (ref && root.has(ref)) root.set(find(s.id), find(ref));
  }
  const done = new Set<string>();
  for (const first of order) {
    const station = find(first.id);
    if (done.has(station)) continue;
    done.add(station);
    const members = order.filter((s) => find(s.id) === station);
    const specs = members.map((s) => st.specs.get(s.id));
    if (
      members.length < 2 ||
      members.some((s, i) => {
        const spec = specs[i];
        return (
          !st.matches[s.id] ||
          !own.has(s.id) ||
          !spec ||
          !isStill(spec) ||
          spec.angle === 'over_shoulder' ||
          spec.angle === 'pov'
        );
      })
    )
      continue;
    const loss = (p: CameraPose) =>
      members.reduce(
        (n, s, i) => n + stationLoss(scene, s, specs[i]!, aimed(s, specs[i]!, p), st.shares?.[s.id]),
        0,
      );
    const taken = own.get(st.matches[members[0]!.id]!)!;
    let [best, least] = [taken, loss(taken)];
    if (least === 0) continue;
    // solved for a clear view, what each saw past the set at its first frame, still seen
    const sees = (p: CameraPose) =>
      members.map((s, i) =>
        clearView(
          scene,
          { position: p.position, target: p.target, lens_mm: p.lens, end: null },
          s.frame_start,
          specs[i]!.subjects,
          bodySeen(specs[i]!),
        ),
      );
    const seen = st.clear ? sees(taken) : [];
    const f0 = members[0]!.frame_start;
    for (let k = STATION_BACK_STEP; k <= STATION_BACK_MOST + 1e-9 && least > 0; k += STATION_BACK_STEP) {
      const back: CameraPose = {
        position: [
          taken.target[0] + (taken.position[0] - taken.target[0]) * (1 + k),
          taken.target[1] + (taken.position[1] - taken.target[1]) * (1 + k),
          taken.position[2],
        ],
        target: [taken.target[0], taken.target[1], taken.target[2]],
        lens: taken.lens,
      };
      if (scene.cameraIn(back.position, f0)) continue;
      if (st.clear && sees(back).some((ok, i) => seen[i] && !ok)) continue;
      const n = loss(back);
      if (n < least) [best, least] = [back, n];
    }
    if (best !== taken) for (const s of members) stations.set(s.id, best);
  }
  for (const s of order) {
    const ref = st.matches[s.id];
    const spec = st.specs.get(s.id);
    if (!ref || !spec || !st.poses.has(s.id)) continue;
    let pose = stations.get(s.id) ?? st.poses.get(ref) ?? null;
    if (!pose) {
      const other = shots.find((x) => x.id === ref);
      const view = other?.camera ? scene.camera(other.camera, other.frame_start) : null;
      pose =
        view && other
          ? {
              position: view.position,
              target: viewTarget(scene, view, other.subjects, other.frame_start),
              lens: view.lens,
            }
          : null;
    }
    if (!pose) continue;
    const held = aimed(s, spec, pose);
    if (!held) continue;
    st.poses.set(s.id, held);
    st.info.get(s.id)!.refit = true;
  }
}

/** Degrees at a time a camera whose words keep one of its cast below another's feet rises up its arc (raiseBelow). */
const BELOW_STEP_DEG = 2.5;
/**
 * Degrees above its target a camera whose words keep one of its cast below another's feet rises at most (raiseBelow):
 * higher, its figures are seen from above (the hiking film's round 37, C3·S7: tilted 41° to 51°, "a near top-down view;
 * both faces are crowns").
 */
export const BELOW_MOST_DEG = 40;
/** How far under the other's feet (a share of the frame's half-height) raiseBelow shows a line it keeps below them. */
const BELOW_ROOM = 0.02;

/**
 * Raises the still cameras whose words keep a line of one of their cast below another's feet in the picture (`below`,
 * words.ts belowLinesOf: "his shoulder line stays below Rosie's boots line"), with those their words stand where they
 * stand or stand where their words stand them (`matches`, as matchCameras stood them: one station the shots cut back
 * to), judged at the frames each shot's review reads (its strip's first, middle and last: rideo's clipStrip; and
 * plan.ts reviewFrames') with its own cast where they stand then. The station moved up the vertical arc round where the
 * first of its shots looks, at its distance and azimuth (as tiltShots moves one), BELOW_STEP_DEG at a time to
 * BELOW_MOST_DEG above it, each of its cameras still looking where it looked, to the first height where every one in
 * front's line shows BELOW_ROOM under the other's feet wherever both stand in the frame, and no camera there loses a
 * subject it framed (moves.ts shotFitReport) nor, solved for a clear view, one it saw past the set (solver.ts
 * clearView: a sign's plank brought down across a head); else left where it stood (the one behind nearer the lens, or
 * too near in depth for a camera that high). The hiking film's round 51, C1·S5: "on a near line two body depths closer
 * to camera … so his shoulder line stays below Rosie's boots line", the meadow station (S2's, S5's and S7's) 1.1 m up,
 * Sammy walking across Rosie at the shot's middle: "Sammy and Rosie merge in S5's middle frame"; there, every height
 * that parts them brings the trail sign's plank down across Rosie's head.
 */
function raiseBelow(
  order: readonly ShotData[],
  st: {
    poses: Map<string, CameraPose>;
    specs: Map<string, SolveSpec>;
    info: Map<string, SolvedShot>;
    reading: () => DeskScene;
    fallbackTarget: Vec3;
    below: Readonly<Record<string, readonly { near: string; far: string; line: number }[]>>;
    matches: Readonly<Record<string, string>>;
    clear: boolean;
  },
): void {
  const DEG = Math.PI / 180;
  const still = (s: ShotData) => !s.move || s.move === 'locked_off';
  if (!order.some((s) => still(s) && st.below[s.id]?.length)) return;
  // the stations: the shots its words stand where another stands, and that one, at one place
  const root = new Map(order.map((s) => [s.id, s.id]));
  const find = (id: string): string => {
    let r = id;
    while (root.get(r) !== r) r = root.get(r)!;
    return r;
  };
  for (const s of order) {
    const ref = st.matches[s.id];
    const [a, b] = [st.poses.get(s.id), ref ? st.poses.get(ref) : undefined];
    if (!ref || !root.has(ref) || !a || !b) continue;
    if (
      Math.hypot(
        a.position[0] - b.position[0],
        a.position[1] - b.position[1],
        a.position[2] - b.position[2],
      ) > 0.05
    )
      continue;
    root.set(find(s.id), find(ref));
  }
  const scene = st.reading();
  // the frames a review reads: its strip's first, middle and last (rideo's clipStrip), and plan.ts reviewFrames'
  const frames = (s: ShotData) => [
    ...new Set([
      s.frame_start,
      Math.round((s.frame_start + s.frame_end) / 2),
      s.frame_end,
      ...reviewFrames(s),
    ]),
  ];
  const done = new Set<string>();
  for (const first of order) {
    const station = find(first.id);
    if (done.has(station)) continue;
    done.add(station);
    const members = order.filter((s) => find(s.id) === station);
    const lines = members.flatMap((s) =>
      still(s) ? (st.below[s.id] ?? []).map((b) => ({ shot: s, ...b })) : [],
    );
    if (!lines.length || !members.every(still)) continue;
    const specs = members.map((s) => st.specs.get(s.id));
    const poses = members.map((s) => st.poses.get(s.id));
    if (specs.some((x) => !x || x.angle === 'over_shoulder' || x.angle === 'pov') || poses.some((x) => !x))
      continue;
    const shows = (at: ReadonlyMap<string, CameraPose>) =>
      lines.every(({ shot, near, far, line }) => {
        const p = at.get(shot.id)!;
        const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
        return frames(shot).every((f) => {
          const a = scene.subject(near, f);
          const b = scene.subject(far, f);
          if (!a || !b || a.hidden || b.hidden) return true;
          const top = projectPoint(view, [a.chest[0], a.chest[1], a.feet[2] + line * a.height]);
          const feet = projectPoint(view, b.feet);
          if (!Number.isFinite(top.y) || !Number.isFinite(feet.y) || top.depth <= 0 || feet.depth <= 0)
            return true;
          if (Math.abs(feet.x) > 1 || Math.abs(feet.y) > 1) return true;
          return top.y <= feet.y - BELOW_ROOM;
        });
      });
    const now = new Map(members.map((s, i) => [s.id, poses[i]!]));
    if (shows(now)) continue;
    // up the arc round where the first of them looks
    const lead = poses[0]!;
    const to: Vec3 = [
      lead.position[0] - lead.target[0],
      lead.position[1] - lead.target[1],
      lead.position[2] - lead.target[2],
    ];
    const dist = Math.hypot(to[0], to[1], to[2]);
    const across = Math.hypot(to[0], to[1]);
    if (dist < 1e-6 || across < 1e-6) continue;
    const from = Math.atan2(to[2], across) / DEG;
    const lost = (s: ShotData, i: number, p: CameraPose) =>
      shotFitReport(scene, specs[i]!, s, p, { fallbackTarget: st.fallbackTarget }).out_of_frame.length;
    const before = members.map((s, i) => lost(s, i, poses[i]!));
    // solved for a clear view, what each saw past the set at the frames its review reads, still seen (a sign's plank
    // brought down across the head of one behind it as the camera rises)
    const sees = (s: ShotData, i: number, p: CameraPose) =>
      frames(s).map((f) =>
        clearView(
          scene,
          { position: p.position, target: p.target, lens_mm: p.lens, end: null },
          f,
          specs[i]!.subjects,
          bodySeen(specs[i]!),
        ),
      );
    const seen = st.clear ? members.map((s, i) => sees(s, i, poses[i]!)) : [];
    const hides = (at: ReadonlyMap<string, CameraPose>) =>
      st.clear && members.some((s, i) => sees(s, i, at.get(s.id)!).some((ok, k) => seen[i]![k] && !ok));
    for (let deg = from + BELOW_STEP_DEG; deg <= BELOW_MOST_DEG + 1e-9; deg += BELOW_STEP_DEG) {
      const position: Vec3 = [
        lead.target[0] + (to[0] / across) * dist * Math.cos(deg * DEG),
        lead.target[1] + (to[1] / across) * dist * Math.cos(deg * DEG),
        lead.target[2] + dist * Math.sin(deg * DEG),
      ];
      const at = new Map(
        members.map((s, i) => [
          s.id,
          { position, target: poses[i]!.target, lens: poses[i]!.lens } as CameraPose,
        ]),
      );
      if (members.some((s, i) => lost(s, i, at.get(s.id)!) > before[i]!) || !shows(at) || hides(at)) continue;
      for (const s of members) {
        st.poses.set(s.id, at.get(s.id)!);
        st.info.get(s.id)!.refit = true;
      }
      break;
    }
  }
}

/**
 * Degrees either way of its bearing from the middle of its words' points a group's still camera swings round them to a
 * spot nearer its words (standGroups), the step; and the step (m) between the distances it stands there.
 */
const GROUP_SPOT_SWING_DEG = 60;
const GROUP_SPOT_SWING_STEP_DEG = 2.5;
const GROUP_SPOT_STEP_M = 0.25;
/** Degrees either way of the middle of its words' points a spot's camera pans, a degree at a time (standGroups). */
const GROUP_SPOT_PAN_DEG = 30;
/** How many times as near, and as far, from the middle of its words' points as its camera stood a spot may stand. */
const GROUP_SPOT_NEAREST = 0.6;
const GROUP_SPOT_FARTHEST = 1.6;
/** Within how much (average projected x) two spots miss their words alike, the nearer then taken (standGroups). */
const GROUP_SPOT_ALIKE_X = 0.01;
/**
 * How many of the spots missing their words least standGroups tries in full, in that order, of those a glance does not
 * rule out (spotsToTry).
 */
const GROUP_SPOT_TRIES = 30;

/**
 * Of `spots`, in the order they are to be tried, the first `tries` that `glance` (a look cheap to take) does not rule
 * out: what it rules out uses up none of the tries told in full (standGroups). The hiking film's round 60, C1·S1: of
 * its spots meeting the shares best, 55 round to its right stood Rosie, on the far line, the nearer the lens, and 42 in
 * front made a jump cut with the wide after it; the first it could take was the 98th, past the 30 it tried, and it
 * stood where it was, "both pandas pinned to the borders".
 */
export function spotsToTry<T>(spots: readonly T[], glance: (spot: T) => boolean, tries: number): T[] {
  const out: T[] = [];
  for (const spot of spots) {
    if (out.length >= tries) break;
    if (glance(spot)) out.push(spot);
  }
  return out;
}
/**
 * How much nearer the audience (m) one of the cast stands than another for standGroups to keep it no further from the
 * lens than that one, and by how much it may stand further (the near line its blocking stands it on kept near).
 */
const GROUP_DEPTH_ORDER_M = 0.5;
const GROUP_DEPTH_SLACK_M = 0.25;

/**
 * How far (m) a camera at `at` turns round the depth order of the cast whose feet stand at `feet` (the desk's x and y,
 * y rideo's z negated): over each two of them, one GROUP_DEPTH_ORDER_M or more nearer the audience than the other, how
 * much further from the lens it stands than that one, past GROUP_DEPTH_SLACK_M (standGroups: the hiking film's round 63,
 * C1·S1, Sammy on the near line 0.4 m further from the lens than Rosie on the far line, 2 m from a spot round to their
 * side).
 */
export function depthReversal(feet: readonly Readonly<Vec3>[], at: Readonly<Vec3>): number {
  let n = 0;
  for (const a of feet)
    for (const b of feet) {
      if (b[1] - a[1] < GROUP_DEPTH_ORDER_M) continue;
      const [da, db] = [a, b].map((q) => Math.hypot(q[0] - at[0], q[1] - at[1]));
      n += Math.max(0, da! - db! - GROUP_DEPTH_SLACK_M);
    }
  return n;
}

/**
 * Stands the still composed cameras of `order`'s shots of two or more of the cast whose words put some of them across
 * the frame (`shares`, as placeGroups reads them) and that, panned (placeGroups), still miss them by more than
 * GROUP_AT_X on average, where they stand so: of the spots round the middle of those points, GROUP_SPOT_SWING_DEG
 * either way of its bearing from there (GROUP_SPOT_SWING_STEP_DEG apart) and GROUP_SPOT_NEAREST to GROUP_SPOT_FARTHEST
 * times as far as it stood (GROUP_SPOT_STEP_M apart), at its height, its lens and the height it looks at, each panned a
 * degree at a time to GROUP_SPOT_PAN_DEG either way of that middle, the one missing them least (of those within
 * GROUP_SPOT_ALIKE_X, the one moved least), when that brings them GROUP_GAIN_X nearer on average: on the side of the
 * line it stood on, in no piece, losing no subject it framed (moves.ts shotFitReport) nor more of its cast's crowns and
 * feet where the review reads them, holding every chest of its cast within GROUP_HELD_X of the middle where the review
 * reads them (or no further out than it was), solved for a clear view seeing its subjects past the set as it did, where
 * its words keep props out showing no more of them, making no jump cut with the shot before or after it (checks.ts
 * jumpCutViews) that it did not make, and standing none of its cast GROUP_DEPTH_ORDER_M nearer the audience than
 * another further from the lens than it (GROUP_DEPTH_SLACK_M) by more than it did: a camera round to one side meets the
 * shares too, the far one then nearer the lens; one closer in, their feet out of its bottom. Over-the-shoulders, points
 * of view, moving cameras and those a match stands (matchCameras: its words, or another's, stand it where another
 * stands) stand where they must. The hiking film's round 52, C1·S1: "Sammy on the near grass line at 0.28 … Rosie … at
 * 0.68", the sign "centred at 0.50", 40 mm, solved 3.1 m from both of them, Sammy at 0.12 and Rosie at 0.88: "both
 * figures on the borders", "Rosie reads at roughly Sammy's height"; stood 2.6 m round to the left, Sammy at 0.27, the
 * post at 0.50 and Rosie at 0.68, 1.26 times as far as he is. It tries GROUP_SPOT_TRIES of them in full, of those a
 * glance does not rule out (across the line, in a piece, a depth order turned round, a jump cut: spotsToTry).
 */
function standGroups(
  order: readonly ShotData[],
  st: {
    poses: Map<string, CameraPose>;
    specs: Map<string, SolveSpec>;
    info: Map<string, SolvedShot>;
    reading: () => DeskScene;
    fallbackTarget: Vec3;
    shares: Readonly<Record<string, Readonly<Record<string, { start: number | null; end: number | null }>>>>;
    matches: Readonly<Record<string, string>>;
    clear: boolean;
  },
): void {
  const DEG = Math.PI / 180;
  const matched = new Set([...Object.keys(st.matches), ...Object.values(st.matches)]);
  for (const s of order) {
    const pose = st.poses.get(s.id);
    const spec = st.specs.get(s.id);
    const shares = st.shares[s.id];
    if (
      !pose ||
      !spec ||
      !shares ||
      matched.has(s.id) ||
      spec.angle === 'over_shoulder' ||
      spec.angle === 'pov'
    )
      continue;
    if (spec.move && spec.move !== 'locked_off') continue;
    const scene = st.reading();
    const actors = s.subjects.filter((id) => scene.isActor(id));
    if (actors.length < 2) continue;
    // each share its words give, at both ends (as placeGroups reads them)
    const wants: { id: string; at: Vec3; x: number }[] = [];
    for (const [id, want] of Object.entries(shares)) {
      const ends: [number | null, number][] = [
        [want.start, s.frame_start],
        [want.end, s.frame_end],
      ];
      for (const [share, frame] of ends) {
        const at = share === null ? null : placedPoint(scene, id, frame);
        if (share !== null && at) wants.push({ id, at, x: 2 * share - 1 });
      }
    }
    if (new Set(wants.map((w) => w.id)).size < 2) continue;
    const miss = (p: CameraPose) => {
      const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
      let n = 0;
      for (const w of wants) {
        const q = projectPoint(view, w.at);
        if (!(q.depth > 0) || !Number.isFinite(q.x)) return Infinity;
        n += Math.abs(q.x - w.x);
      }
      return n / wants.length;
    };
    const now = miss(pose);
    if (!Number.isFinite(now) || now <= GROUP_AT_X) continue;
    const mid = [0, 1].map((i) => wants.reduce((t, w) => t + w.at[i]!, 0) / wants.length) as [number, number];
    const was = Math.hypot(pose.position[0] - mid[0], pose.position[1] - mid[1]);
    // the spots round them, each panned to miss its words least
    const spots: { pose: CameraPose; miss: number; moved: number }[] = [];
    const bearing = Math.atan2(pose.position[1] - mid[1], pose.position[0] - mid[0]);
    for (
      let deg = -GROUP_SPOT_SWING_DEG;
      deg <= GROUP_SPOT_SWING_DEG + 1e-9;
      deg += GROUP_SPOT_SWING_STEP_DEG
    )
      for (
        let far = GROUP_SPOT_NEAREST * was;
        far <= GROUP_SPOT_FARTHEST * was + 1e-9;
        far += GROUP_SPOT_STEP_M
      ) {
        const round = bearing + deg * DEG;
        const [x, y] = [mid[0] + Math.cos(round) * far, mid[1] + Math.sin(round) * far];
        const moved = Math.hypot(x - pose.position[0], y - pose.position[1]);
        const toward = Math.atan2(mid[1] - y, mid[0] - x);
        let best: { pose: CameraPose; miss: number } | null = null;
        for (let d = -GROUP_SPOT_PAN_DEG; d <= GROUP_SPOT_PAN_DEG; d++) {
          const a = toward + d * DEG;
          const p: CameraPose = {
            position: [x, y, pose.position[2]],
            target: [x + Math.cos(a) * far, y + Math.sin(a) * far, pose.target[2]],
            lens: pose.lens,
          };
          const m = miss(p);
          if (!best || m < best.miss) best = { pose: p, miss: m };
        }
        if (best && best.miss <= now - GROUP_GAIN_X) spots.push({ ...best, moved });
      }
    if (!spots.length) continue;
    spots.sort(
      (a, b) =>
        Math.round(a.miss / GROUP_SPOT_ALIKE_X) - Math.round(b.miss / GROUP_SPOT_ALIKE_X) ||
        a.moved - b.moved,
    );
    // the side of the line it stands on, as the cut carries it
    const shots = getShots(scene.doc);
    const enabled = shots.filter((x) => x.enabled);
    const line = lineOfAction(scene, enabled);
    const carried = line ? lineCarried(scene, line, shots, s.frame_start) : null;
    const pts = carried
      ? pairHidden(scene, carried, s.frame_start)
        ? keptLinePoints(scene, carried, s.frame_start, shots)
        : pairPoints(scene, [carried.a, carried.b], s.frame_start)
      : null;
    const side = (p: CameraPose) => (pts ? lineSide(pts.a, pts.b, p.position) : 0);
    const sideWas = side(pose);
    // the cuts into it and out of it
    const seq = [...enabled].sort((a, b) => a.frame_start - b.frame_start);
    const k = seq.findIndex((x) => x.id === s.id);
    const [prev, here, next] = [seq[k - 1], s, seq[k + 1]];
    const viewOf = (x: ShotData, f: number) => {
      const p = st.poses.get(x.id);
      if (p) return viewFromPose(p.position, p.target, p.lens, scene.aspect);
      return x.camera ? scene.camera(x.camera, f) : null;
    };
    const cuts = (p: CameraPose) => {
      const v = viewFromPose(p.position, p.target, p.lens, scene.aspect);
      const into =
        prev && (!prev.move || prev.move === 'locked_off')
          ? jumpCutViews(scene, prev, viewOf(prev, prev.frame_end), here, v)
          : null;
      const out = next ? jumpCutViews(scene, here, v, next, viewOf(next, next.frame_start)) : null;
      return (into === null ? 0 : 1) + (out === null ? 0 : 1);
    };
    const lost = (p: CameraPose) =>
      shotFitReport(scene, spec, s, p, { fallbackTarget: st.fallbackTarget }).out_of_frame.length;
    const reviewed = reviewFrames(s).flatMap((f) =>
      actors.map((id) => scene.subject(id, f)).filter((x) => !!x && !x.hidden),
    );
    const widest = (p: CameraPose) => {
      const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
      return Math.max(0, ...reviewed.map((x) => Math.abs(projectPoint(view, x!.chest).x)));
    };
    // the crowns and feet of its cast out of the frame where the review reads them (its strip's too)
    const read = [
      ...new Set([
        s.frame_start,
        Math.round((s.frame_start + s.frame_end) / 2),
        s.frame_end,
        ...reviewFrames(s),
      ]),
    ].flatMap((f) => actors.map((id) => scene.subject(id, f)).filter((x) => !!x && !x.hidden));
    const cut = (p: CameraPose) => {
      const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
      let n = 0;
      for (const x of read)
        for (const q of [x!.head, x!.feet]) {
          const at = projectPoint(view, q);
          if (!(at.depth > 0) || !(Math.abs(at.x) <= 1 && Math.abs(at.y) <= 1)) n++;
        }
      return n;
    };
    const sees = (p: CameraPose) =>
      clearView(
        scene,
        { position: p.position, target: p.target, lens_mm: p.lens, end: null },
        s.frame_start,
        spec.subjects,
        bodySeen(spec),
      );
    const props = SINGLE_KEEP_OUT.test(s.notes.toLowerCase())
      ? [...scene.objects.keys()].filter((id) => scene.isProp(id) && !s.subjects.includes(id))
      : [];
    // one of the cast nearer the audience (the desk's y is rideo's z negated) than another, further from the lens: by how
    // much (m, past GROUP_DEPTH_SLACK_M, over every such pair), so a spot turns no depth order round further than the
    // camera stood it (the hiking film's round 63, C1·S1: Sammy on the near line 0.4 m further from the lens than Rosie
    // on the far line already, stood 2 m further from a spot round to their side, "S1 depth reversed")
    const feet = actors
      .map((id) => scene.subject(id, s.frame_start))
      .filter((x): x is NonNullable<typeof x> => !!x && !x.hidden)
      .map((x) => x.feet);
    const reversed = (p: CameraPose) => depthReversal(feet, p.position);
    const [lostWas, heldWas, cutsWas] = [lost(pose), Math.max(GROUP_HELD_X, widest(pose)), cuts(pose)];
    const [reversedWas, cutWas] = [reversed(pose), cut(pose)];
    const seenWas = st.clear && sees(pose);
    const shownWas = props.length ? propsShown(scene, props, pose, s.frame_start) : 0;
    // what a glance rules out (across the line, in a piece, a depth order turned round, a jump cut it did not make)
    // uses up none of the tries told in full
    const glance = ({ pose: p }: (typeof spots)[number]) =>
      (sideWas === 0 || side(p) === sideWas) &&
      !scene.cameraIn(p.position, s.frame_start) &&
      reversed(p) <= reversedWas + 1e-6 &&
      cuts(p) <= cutsWas;
    for (const spot of spotsToTry(spots, glance, GROUP_SPOT_TRIES)) {
      const p = spot.pose;
      if (lost(p) > lostWas || widest(p) > heldWas + 1e-9) continue;
      if (cut(p) > cutWas) continue;
      if (seenWas && !sees(p)) continue;
      if (props.length && propsShown(scene, props, p, s.frame_start) > shownWas) continue;
      st.poses.set(s.id, p);
      st.info.get(s.id)!.refit = true;
      break;
    }
  }
}

/** A tilt its words ask of no camera, for one whose words only keep a rail below the feet: tiltShots. */
const UNTILTED: CameraTilt = { deg: null, exact: false, most: null, horizon: false };
/** Degrees further down at a time a camera keeping a rail below the feet tilts (tiltShots). */
const FEET_TILT_STEP_DEG = 5;
/**
 * Degrees past its words' tilt a camera keeping a rail below the feet tilts at most (tiltShots): further down, its
 * figures are seen from above (the hiking film's round 37, C3·S7: 15° asked, solved at 41° for a clear view over the
 * near rail and tilted on to 51° to clear it of the lifted boot, "a near top-down view; both faces are crowns").
 */
const FEET_TILT_PAST_DEG = 10;
/** The shares of the way from the feet to the chest a camera keeping a rail below the feet sees: foot, ankle, shin. */
const FEET_SIGHT_SHARES = [0.02, 0.1, 0.2] as const;
/** How far above its subjects' floor a tilted camera stands at least (m): tiltShots. */
const TILT_FLOOR_M = 0.3;
/**
 * How far up the frame (its half-height) a camera tilted where it stands may bring a crown that stood lower: the head's
 * room, as a push-in keeps it (moves.ts PUSH_ROOM_TOP).
 */
const TILT_CROWN_ROOM = 0.88;
/** Degrees past half the frame's height a camera keeping the horizon above the frame's top looks down. */
const TILT_HORIZON_MARGIN_DEG = 2;
/** The degrees down (negative: up) a tilt keeps to. */
const TILT_RANGE_DEG = [-30, 60] as const;

/**
 * Tilts the cameras of the shots whose words tilt them (`tilts`, words.ts cameraTilt): each moved on the
 * vertical arc round its target, at its distance and azimuth, to look down the words' degrees (one they
 * give by a word, "slightly", at least far enough to keep the horizon above the frame's top when they
 * also keep the sky out; the sky kept out alone, at least that far), at most their limit, within
 * TILT_RANGE_DEG and TILT_FLOOR_M above its subjects' floor. Kept only when it loses no subject its
 * camera framed (moves.ts shotFitReport) and, solved for a clear view, still sees them as the solve does
 * (solver.ts clearView, bodySeen); else halfway there, on the same terms; else not tilted. Over-the-shoulder and point-of-view
 * shots stand where they must. The hiking film's round 24, scene 3: "above rail height, tilted down 15°
 * so no sky band", staged at eye level ("S4 is at eye level, not raised and tilted down").
 */
function tiltShots(
  order: readonly ShotData[],
  st: {
    poses: Map<string, CameraPose>;
    specs: Map<string, SolveSpec>;
    info: Map<string, SolvedShot>;
    reading: () => DeskScene;
    fallbackTarget: Vec3;
    tilts: Readonly<Record<string, CameraTilt>>;
    feet: readonly string[];
    clear: boolean;
  },
): void {
  const DEG = Math.PI / 180;
  for (const s of order) {
    const feetKept = st.feet.includes(s.id);
    const tilt = st.tilts[s.id] ?? (feetKept ? UNTILTED : undefined);
    const pose = st.poses.get(s.id);
    const spec = st.specs.get(s.id);
    if (!tilt || !pose || !spec || spec.angle === 'over_shoulder' || spec.angle === 'pov') continue;
    const scene = st.reading();
    const to: Vec3 = [
      pose.position[0] - pose.target[0],
      pose.position[1] - pose.target[1],
      pose.position[2] - pose.target[2],
    ];
    const dist = Math.hypot(to[0], to[1], to[2]);
    const across = Math.hypot(to[0], to[1]);
    if (dist < 1e-6 || across < 1e-6) continue;
    const now = Math.atan2(to[2], across) / DEG;
    const horizon = Math.atan(lensTangents(pose.lens, scene.aspect).tanV) / DEG + TILT_HORIZON_MARGIN_DEG;
    let want =
      tilt.deg === null
        ? tilt.horizon
          ? Math.max(now, horizon)
          : now
        : tilt.exact || !tilt.horizon
          ? tilt.deg
          : Math.max(tilt.deg, horizon);
    if (tilt.most !== null) want = Math.min(want, tilt.most);
    want = Math.min(TILT_RANGE_DEG[1], Math.max(TILT_RANGE_DEG[0], want));
    // no lower than TILT_FLOOR_M above the floor its subjects stand on
    const feet = spec.subjects
      .map((id) => (scene.isActor(id) ? scene.subject(id, s.frame_start)?.feet[2] : undefined))
      .filter((z): z is number => z !== undefined);
    const floor = feet.length ? Math.min(...feet) : 0;
    const lowest = (floor + TILT_FLOOR_M - pose.target[2]) / dist;
    if (lowest > 1) continue;
    if (lowest >= -1) want = Math.max(want, Math.asin(lowest) / DEG);
    const at = (deg: number): CameraPose => ({
      position: [
        pose.target[0] + (to[0] / across) * dist * Math.cos(deg * DEG),
        pose.target[1] + (to[1] / across) * dist * Math.cos(deg * DEG),
        pose.target[2] + dist * Math.sin(deg * DEG),
      ],
      target: [pose.target[0], pose.target[1], pose.target[2]],
      lens: pose.lens,
    });
    // words keeping a rail below the feet: each foot it frames, its ankle and its shin seen at the review's frames
    const frames = reviewFrames(s);
    const feetSeen = (p: CameraPose) =>
      frames.every((f) => {
        const rays = scene.viewRays(f);
        return spec.subjects.every((id) => {
          const x = scene.isActor(id) ? scene.subject(id, f) : null;
          if (!x || x.hidden) return true;
          return FEET_SIGHT_SHARES.every((k) => {
            const q: Vec3 = [0, 1, 2].map((i) => x.feet[i]! + (x.chest[i]! - x.feet[i]!) * k) as Vec3;
            return !hiddenBehind(rays, p.position, [q]);
          });
        });
      });
    // further down than the words, FEET_TILT_STEP_DEG at a time to FEET_TILT_PAST_DEG past them (within its range and
    // their limit), where a piece hides one of those at their tilt
    const steeper: number[] = [];
    if (feetKept && !feetSeen(at(Math.max(want, now)))) {
      const top = Math.min(want + FEET_TILT_PAST_DEG, TILT_RANGE_DEG[1], tilt.most ?? TILT_RANGE_DEG[1]);
      for (let d = Math.max(want, now) + FEET_TILT_STEP_DEG; d <= top + 1e-9; d += FEET_TILT_STEP_DEG)
        steeper.push(d);
    }
    const asked = Math.abs(want - now) >= 0.5;
    if (!asked && !steeper.length) continue;
    const lost = (p: CameraPose) =>
      shotFitReport(scene, spec, s, p, { fallbackTarget: st.fallbackTarget }).out_of_frame.length;
    // as the solve sees them: a composed medium or wider, the body below the chest too (a rail across the
    // knees: solver.ts bodySeen)
    const sees = (p: CameraPose) =>
      clearView(
        scene,
        { position: p.position, target: p.target, lens_mm: p.lens, end: null },
        s.frame_start,
        spec.subjects,
        bodySeen(spec),
      );
    const before = lost(pose);
    const seen = st.clear && sees(pose);
    // tilted where it stands, its aim lowered (its position, so what it sees past, kept): when moving it up the arc
    // puts a rail across its subjects (the hiking film's round 27, C3·S1: the establisher, "keeps the sky band it was
    // told to kill", its tilt refused for the footbridge's near rail across Rosie)
    const inPlace = (deg: number): CameraPose => {
      const lookAcross = Math.cos(deg * DEG) * dist;
      return {
        position: [pose.position[0], pose.position[1], pose.position[2]],
        target: [
          pose.position[0] - (to[0] / across) * lookAcross,
          pose.position[1] - (to[1] / across) * lookAcross,
          pose.position[2] - Math.sin(deg * DEG) * dist,
        ],
        lens: pose.lens,
      };
    };
    // where it stands, only further down, and only while each head and foot it framed stays framed and each crown keeps
    // the room it had above it, TILT_CROWN_ROOM or what it stood under (its subjects move up the frame as it tilts down:
    // the hiking film's round 41, C3·S4, a full figure tilted halfway where it stood, its crown taken from 84 % of the
    // half-height to 95 %, "Head cropped in every frame"; tilted up where it stands, they sink out of its bottom)
    const marks = spec.subjects
      .filter((id) => scene.isActor(id))
      .flatMap((id) => [s.frame_start, s.frame_end].map((f) => ({ x: scene.subject(id, f), id, f })))
      .flatMap(({ x, id, f }) =>
        x && !x.hidden
          ? [
              { q: x.head, crown: false },
              { q: x.feet, crown: false },
              {
                q: [x.chest[0], x.chest[1], Math.max(x.head[2], scene.bounds(id, f).max[2])] as Vec3,
                crown: true,
              },
            ]
          : [],
      );
    const ends = (p: CameraPose) => {
      const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
      return marks.map(({ q }) => projectPoint(view, q));
    };
    const inFrame = (r: { x: number; y: number }) =>
      Number.isFinite(r.x) && Math.abs(r.x) <= 0.95 && Math.abs(r.y) <= 0.95;
    const framed = ends(pose);
    const keeps = (p: CameraPose) =>
      ends(p).every((r, i) => {
        const was = framed[i]!;
        if (!inFrame(was)) return true;
        return inFrame(r) && (!marks[i]!.crown || r.y <= Math.max(TILT_CROWN_ROOM, was.y));
      });
    // [degrees, pose, moved up the arc, its feet to be seen]
    const tries: [number, CameraPose, boolean, boolean][] = [
      ...steeper.map((deg): [number, CameraPose, boolean, boolean] => [deg, at(deg), true, true]),
      ...(asked
        ? [want, (now + want) / 2].map((deg): [number, CameraPose, boolean, boolean] => [
            deg,
            at(deg),
            true,
            false,
          ])
        : []),
      ...(asked && want > now
        ? [want, (now + want) / 2].map((deg): [number, CameraPose, boolean, boolean] => [
            deg,
            inPlace(deg),
            false,
            false,
          ])
        : []),
    ];
    for (const [deg, p, moved, feet] of tries) {
      if (lost(p) > before || (moved && seen && !sees(p)) || (!moved && !keeps(p)) || (feet && !feetSeen(p)))
        continue;
      st.poses.set(s.id, p);
      st.info.get(s.id)!.tilted = Math.round(deg * 10) / 10;
      break;
    }
  }
}

/** The warning a shot's solve reports (null when it kept its framing, its plan and its subjects). */
function fitWarning(shot: ShotData, spec: SolveSpec, r: SolvedShot, planAgreeing: boolean): string | null {
  const parts: string[] = [];
  const framing = spec.framing.replace(/_/g, ' ');
  if (r.out_of_frame.length) {
    const who = r.out_of_frame.map(
      (o) => `${o.name} (frame${o.frames.length > 1 ? 's' : ''} ${o.frames.join(', ')})`,
    );
    parts.push(
      `${who.join(', ')} ${r.out_of_frame.length > 1 ? 'leave' : 'leaves'} its frame` +
        (r.needed_ratio
          ? `: keeping ${r.out_of_frame.length > 1 ? 'them' : 'it'} would take a camera ${r.needed_ratio.toFixed(1)} times as far back as ${article(spec.framing)} ${framing}'s, and the solve widens ${article(spec.framing)} ${framing} at most ${MAX_WIDEN[spec.framing]} times`
          : '') +
        ` (restage, choose a wider framing, or follow or pan with ${r.out_of_frame.length > 1 ? 'them' : 'it'}: tracking_follow, steadicam_walk, pan_left/right)`,
    );
  }
  if (r.effective_framing !== spec.framing)
    parts.push(
      `its camera stands ${r.distance_ratio.toFixed(1)} times as far back as ${article(spec.framing)} ${framing}'s, so it reads as ${article(r.effective_framing)} ${r.effective_framing.replace(/_/g, ' ')} ` +
        (r.resized
          ? `(pulled back ${r.resized} times from where it stood, so the cut into it changes size and is no jump cut)`
          : `(set framing '${r.effective_framing}' to say so, or restage)`),
    );
  if (r.gave_up.includes('plan'))
    parts.push(
      `its camera disagrees with its planned layout (plan_mismatch): ${
        planAgreeing
          ? 'a camera that agrees with it lets a subject leave the frame, and keeping the subjects in frame comes first'
          : 'no camera around its subjects agrees with it (restage, or change the plan)'
      }`,
    );
  else if (shot.layout.length && r.gave_up.includes('in_frame'))
    parts.push('the camera keeps its planned layout, so not all of its subjects stay in frame');
  if (r.blocked)
    parts.push(
      "a piece of the set stands before what it shows, and no view near its own sees past it (give them another place, or it another angle; desk.check's subject_blocked names the piece)",
    );
  const at = (frames: number[]) => `frame${frames.length > 1 ? 's' : ''} ${frames.join(', ')}`;
  for (const o of r.occluded) {
    const by = o.by.join(' and ');
    // its eyes hidden (it does not read), else its body below them
    const what = o.frames.length
      ? `${o.name} (${at(o.frames)}${o.body_frames.length ? `; the body only at ${at(o.body_frames)}` : ''})`
      : `the body of ${o.name} (${at(o.body_frames)})`;
    parts.push(
      `${what} is hidden behind ${by}, who ${o.by.length > 1 ? 'are' : 'is'} not in the shot (occluded_subject: ` +
        `restage, add ${by} to its subjects, or choose another angle or height)`,
    );
  }
  return parts.length
    ? `Shot '${shot.name}' (${framing}${shot.move ? `, ${shot.move}` : ''}): ${parts.join('; ')}`
    : null;
}

/** Whether one of the line's pair is put away at `frame` (a shot that does not cast it hides it). */
function pairHidden(scene: DeskScene, line: LineOfAction | null, frame: number): boolean {
  if (!line) return false;
  return [line.a, line.b].some((id) => scene.subject(id, frame)?.hidden ?? true);
}

/**
 * Solves the cameras of the shots `ids` (rideo's flow): each in cut order from its framing, angle,
 * height, subjects and lens, on the side of the line set by the cameras placed before it (cameras for
 * shots without one are added), fitted over the shot to keep its subjects in frame within a framing
 * step and to see past actors outside the shot (moves.ts fitShotCamera; a shot that names no angle may
 * take another that needs less); then,
 * with `enforce_line`, cameras of cuts that crossed the line are mirrored back; then, with
 * `fit_plan`, each shot with a planned layout is fitted to it (the plan wins over the line; a camera
 * that agrees with the plan and keeps the subjects in frame first, plan.ts planFit); last each shot's
 * move is keyed from its final pose. Writes the shots and cameras, and reports a warning for each
 * shot whose camera widens its framing, loses a subject, gives up its plan or has a subject hidden
 * behind an actor outside the shot (the result says which).
 */
export const solveShotCameras: typeof solveCameras = (ctx, ids, o) => {
  // what a camera goes along with lies still for it
  const shots = getShots(ctx.doc).filter((s) => ids.includes(s.id));
  return whileStill(ctx.doc, lyingInShots(ctx.doc, shots), () => solveCameras(ctx, ids, o));
};

function solveCameras(
  ctx: OperatorContext,
  ids: readonly string[],
  o: {
    enforce_line: boolean;
    fit_plan: boolean;
    keep_lens: boolean;
    clear_view?: boolean;
    compose?: boolean;
    /** People are framed at the size they have standing (SolveSpec.stature). */
    stature?: boolean;
    /** Shots whose camera keeps its own angle: not turned to the line's side, mirrored to it nor refitted to the plan, nor turned off a jump cut (a host's hug filmed from its front). */
    keep_angle?: readonly string[];
    /** Kept shots' cameras turned this many degrees further round their subjects than their angle (positive: to the subject's left; a hug turned toward the audience). */
    turn_deg?: Readonly<Record<string, number>>;
    /** Shots whose cameras their words tilt (words.ts cameraTilt), by shot id: tiltShots. */
    tilt?: Readonly<Record<string, CameraTilt>>;
    /** Shots whose frames their words size (words.ts chestUp), by shot id: SolveSpec.size. */
    size?: Readonly<Record<string, FrameSize>>;
    /** Shots whose cameras their words stand where another shot's stands (words.ts cameraMatchOf): its id, by shot id. */
    match?: Readonly<Record<string, string>>;
    /** Shots whose push or pull their words make shallow (words.ts moveAmount): its share of the library's, by shot id. */
    amount?: Readonly<Record<string, number>>;
    /** Shots whose words keep their pair at one depth (words.ts sameDepthAsked): SolveSpec.level. */
    level?: readonly string[];
    /**
     * Shots whose words keep a rail below their feet (words.ts railBelowFeet): their cameras look over a piece in their
     * way before they turn from it (SolveSpec.raise), and tiltShots tilts them until it is.
     */
    feet?: readonly string[];
    /** Over-the-shoulder shots whose words keep the near head whole in frame (words.ts nearHeadWhole): SolveSpec.nearWhole. */
    near_whole?: readonly string[];
    /** Over-the-shoulder shots whose words cut the near head out of the frame (words.ts nearHeadCut): SolveSpec.nearCut. */
    near_cut?: readonly string[];
    /**
     * Singles whose words put their one actor at a share of the frame's width from its left border (words.ts
     * frameShareOf), by shot id: placeSingles pans them there.
     */
    place?: Readonly<Record<string, number>>;
    /**
     * Where the words of shots of two or more of the cast put some of them across the frame (words.ts frameSharesOf:
     * shares of its width from its left border at the shot's first and last frames), by shot id and object id (an
     * actor, or a prop or set piece they put there beside them: words.ts thingSharesOf): placeGroups pans them nearest
     * there.
     */
    shares?: Readonly<Record<string, Readonly<Record<string, { start: number | null; end: number | null }>>>>;
    /**
     * The lines of one actor shots' words keep below another's feet in the picture (words.ts belowLinesOf: a share of
     * the one in front's height above its feet), by shot id: raiseBelow raises their cameras, or the cameras their
     * words stand them at, until they show so.
     */
    below?: Readonly<Record<string, readonly { near: string; far: string; line: number }[]>>;
  },
): SolvedShot[] {
  const doc = ctx.doc;
  let shots = getShots(doc);
  const targets = new Set(ids);
  const created = new Set<string>();
  // a camera for every target shot that has none
  for (const s of shots) {
    if (!targets.has(s.id) || s.camera) continue;
    const framing = s.framing ?? DEFAULT_FRAMING;
    s.camera = addDeskCamera(doc, {
      name: s.name,
      shotId: s.id,
      lens: s.lens_mm ?? FRAMING_TABLE[framing].lens_mm,
      at: ctx.state.cursorLocation,
    });
    created.add(s.id);
    if (!doc.getScene().camera) doc.updateScene({ camera: s.camera });
  }
  if (created.size) shots = setShots(doc, shots);
  const use = cameraUse(shots);
  const order = shots.filter((s) => targets.has(s.id) && s.camera);
  const index = (id: string) => shots.findIndex((s) => s.id === id);
  const poses = new Map<string, CameraPose>();
  const specs = new Map<string, SolveSpec>();
  const info = new Map<string, SolvedShot>();
  const pending = new Set(order.map((s) => s.id));
  const cursor = ctx.state.cursorLocation;
  const fallbackTarget: Vec3 = [cursor[0], cursor[1], cursor[2] + 1];
  // the solve keys cameras only: when nothing else depends on a camera, the subjects (and the set)
  // are measured once and each new reading takes just the cameras afresh
  const first = new DeskScene(doc);
  const measured = first.camerasLeadNothing() ? first : null;
  // shots whose camera keeps its own angle (a host's hug from its front, toward the audience)
  const kept = new Set(o.keep_angle ?? []);
  const reading = () => (measured ? new DeskScene(doc, { subjects: measured }) : new DeskScene(doc));
  // the line a shot keeps to: the scene's; in a film that of the people it shows
  const held = (at: DeskScene, line: LineOfAction | null, of: readonly ShotData[], s: ShotData) =>
    o.stature ? lineOfShot(at, line, of, s) : line;
  for (const s of order) {
    const scene = reading();
    // rideo's normalizeBlocking: the line of the shots placed so far and this one (whose camera does
    // not count yet), so the first shot already keeps to the side facing the front of the set
    const placed = shots
      .filter((x) => (x.enabled && x.camera && !pending.has(x.id)) || x.id === s.id)
      .map((x) => (x.id === s.id ? { ...x, camera: null } : x));
    // a host's previz: with the side the cut into it keeps (line.ts lineCarried)
    const ofPlaced = held(scene, lineOfAction(scene, placed), placed, s);
    const line = o.compose ? lineCarried(scene, ofPlaced, placed, s.frame_start) : ofPlaced;
    const lens = o.keep_lens && s.lens_mm === null ? scene.camera(s.camera!, s.frame_start)?.lens : null;
    // fitted to where its subjects go over the shot and kept in frame through its move (F3)
    // a brief's staging composes its cameras: heads and arms held out whole in the frame (SolveSpec.compose)
    const sized = o.size?.[s.id];
    const own = {
      ...shotSpec(scene, s, index(s.id), lens, o.compose === true),
      ...(sized ? { size: sized } : {}),
      ...(o.level?.includes(s.id) ? { level: true } : {}),
      ...(o.feet?.includes(s.id) ? { raise: true } : {}),
      ...(o.near_whole?.includes(s.id) ? { nearWhole: true } : {}),
      ...(o.near_cut?.includes(s.id) ? { nearCut: true } : {}),
      ...(o.stature ? { stature: true } : {}),
    };
    const { spec, solved } = fitFreeAngle(scene, s, o.compose ? { ...own, compose: true } : own, {
      // a host's previz: a line through one of the pair the shot hides (it stands off the set) runs where
      // it last stood (line.ts keptLinePoints); a shot that keeps its angle is not turned to the line's
      // side (its angle chose the side)
      line: kept.has(s.id)
        ? null
        : o.compose
          ? keptLinePoints(scene, line, s.frame_start, shots)
          : linePointsAt(scene, line, s.frame_start),
      fallbackTarget,
      // a brief's staging: a camera a set piece blocks turns to see past it (solver.ts clearOf): a hug's,
      // from its turn on until the hugger's head shows past what it hugs
      clearView: o.clear_view === true,
      ...(kept.has(s.id) && o.turn_deg?.[s.id] ? { yawDeg: o.turn_deg[s.id] } : {}),
    });
    const pose = { position: solved.position, target: solved.target, lens: solved.lens_mm };
    poses.set(s.id, pose);
    specs.set(s.id, spec);
    poseShot(ctx, s, pose, (use.get(s.camera!) ?? 0) > 1, null, scene);
    pending.delete(s.id);
    info.set(s.id, {
      id: s.id,
      name: s.name,
      camera: s.camera!,
      angle: spec.angle,
      created: created.has(s.id),
      mirrored: false,
      refit: false,
      agrees: true,
      ...fitOf(solved),
      gave_up: [],
      occluded: [],
      keyframes: 0,
    });
  }
  // shots whose camera keeps its own angle: neither mirrored to the line nor refitted to the plan
  // the 180° line: cuts on the wrong side mirrored back (orbits cross it by design)
  if (o.enforce_line) {
    let scene = reading();
    const enabled = shots.filter((x) => x.enabled);
    const line = lineOfAction(scene, enabled);
    if (line)
      for (const s of order) {
        // a host's previz: the line through where one of the pair the shot hides last stood, on the side
        // the cut into the shot keeps (line.ts lineCarried)
        const own = held(scene, line, enabled, s);
        const at = o.compose ? lineCarried(scene, own, shots, s.frame_start) : own;
        if (!at) continue;
        const pts =
          o.compose && pairHidden(scene, at, s.frame_start)
            ? keptLinePoints(scene, at, s.frame_start, shots)
            : pairPoints(scene, [at.a, at.b], s.frame_start);
        if (kept.has(s.id) || !pts || !crossesLine(scene, at, s, pts)) continue;
        // its subjects kept in frame from the mirrored side too (staying on it)
        const pose = keepShotInFrame(scene, specs.get(s.id)!, s, mirrorPose(pts.a, pts.b, poses.get(s.id)!), {
          ...pts,
          side: at.side,
        });
        poses.set(s.id, pose);
        poseShot(ctx, s, pose, (use.get(s.camera!) ?? 0) > 1, null, scene);
        info.get(s.id)!.mirrored = true;
        // in a film the cuts after it keep the side it shows now, not the one it had
        if (o.stature) scene = reading();
      }
  }
  // the plan wins over the line (but in a host's previz)
  const agreeing = new Map<string, boolean>();
  if (o.fit_plan) {
    let changed = false;
    // a host's previz (composed): the plan does not win over the line there (plan.ts planFit)
    const planLine = o.compose
      ? lineOfAction(
          reading(),
          shots.filter((x) => x.enabled),
        )
      : null;
    for (const s of order) {
      if (!s.layout.length || kept.has(s.id)) continue;
      const scene = reading();
      const fit = planFit(scene, s, index(s.id), {
        lens: o.keep_lens && s.lens_mm === null ? poses.get(s.id)?.lens : null,
        pose: poses.get(s.id),
        compose: o.compose === true,
        size: o.size?.[s.id],
        nearWhole: o.near_whole?.includes(s.id) === true,
        nearCut: o.near_cut?.includes(s.id) === true,
        ...(planLine
          ? {
              line: keptLinePoints(
                scene,
                lineCarried(scene, held(scene, planLine, shots, s), shots, s.frame_start),
                s.frame_start,
                shots,
              ),
            }
          : {}),
      });
      if (!fit) continue;
      const entry = info.get(s.id)!;
      entry.agrees = fit.agreement.agrees;
      agreeing.set(s.id, fit.agreeing);
      if (!fit.spec || !fit.solved) continue;
      const pose = { position: fit.solved.position, target: fit.solved.target, lens: fit.solved.lens_mm };
      poses.set(s.id, pose);
      specs.set(s.id, fit.spec);
      poseShot(ctx, s, pose, (use.get(s.camera!) ?? 0) > 1, null, scene);
      entry.refit = true;
      entry.angle = fit.spec.angle;
      const i = index(s.id);
      shots[i] = { ...shots[i], angle: fit.spec.angle, subjects: fit.spec.subjects };
      changed = true;
    }
    if (changed) shots = setShots(doc, shots);
  }
  // a host's previz (composed): a cut to the same subjects that would be a jump cut (checks.ts jumpCut:
  // the camera turned less than 30°, a similar size) turns the later camera round its subjects
  if (o.compose)
    varyJumpCuts(
      ctx,
      order.map((s) => s.id),
      { shots, poses, specs, info, use, reading, fallbackTarget, kept },
    );
  // a camera its words tilt, tilted so (once its angle and its turn off a jump cut are settled)
  if (o.tilt || o.feet?.length)
    tiltShots(order, {
      poses,
      specs,
      info,
      reading,
      fallbackTarget,
      tilts: o.tilt ?? {},
      feet: o.feet ?? [],
      clear: o.clear_view === true,
    });
  // a composed single its plan puts left or right of frame, panned there; and one whose words keep props out of it,
  // swung round where it looks to where none shows (a pan to its side may bring a sliver of one in)
  if (o.compose) placeSingles(order, { poses, specs, info, reading, fallbackTarget, place: o.place ?? {} });
  // a composed group its words put across the frame, panned nearest there
  if (o.compose && o.shares)
    placeGroups(order, { poses, specs, info, reading, fallbackTarget, shares: o.shares });
  if (o.compose) orbitSingles(order, { poses, specs, info, reading, fallbackTarget });
  // a camera its words stand where another shot's stands, there
  if (o.match)
    matchCameras(order, {
      poses,
      specs,
      info,
      reading,
      fallbackTarget,
      matches: o.match,
      clear: o.clear_view === true,
      ...(o.shares ? { shares: o.shares } : {}),
    });
  // a still camera whose words keep one of its cast below another's feet in the picture raised up its arc until it is
  // so, and with it the cameras its words, or theirs, stand where it stands
  if (o.compose && o.below)
    raiseBelow(order, {
      poses,
      specs,
      info,
      reading,
      fallbackTarget,
      below: o.below,
      matches: o.match ?? {},
      clear: o.clear_view === true,
    });
  // a still composed group its words put across the frame and its pan left far from there, stood where they stand so
  if (o.compose && o.shares)
    standGroups(order, {
      poses,
      specs,
      info,
      reading,
      fallbackTarget,
      shares: o.shares,
      matches: o.match ?? {},
      clear: o.clear_view === true,
    });
  // a camera stood where another shot's stands may stand across the line from where its solve had it: the cuts after it
  // keep the side it carries now, as the checks read it (the hiking film's round 42, C1·S5 stood at S2's camera across
  // the line, C1·S6 left on the side S5's own camera had, "crossed the line between Sammy and Rosie")
  if (o.match && o.compose && Object.keys(o.match).length) {
    for (const s of order) poseShot(ctx, s, poses.get(s.id)!, (use.get(s.camera!) ?? 0) > 1, null, reading());
    for (const s of order) {
      // a matched one stands where its words stand it
      if (kept.has(s.id) || o.match[s.id]) continue;
      const scene = reading();
      const line = lineOfAction(
        scene,
        shots.filter((x) => x.enabled),
      );
      const at = line ? lineCarried(scene, line, shots, s.frame_start) : null;
      const pts = at
        ? pairHidden(scene, at, s.frame_start)
          ? keptLinePoints(scene, at, s.frame_start, shots)
          : pairPoints(scene, [at.a, at.b], s.frame_start)
        : null;
      if (!at || !pts || !crossesLine(scene, at, s, pts)) continue;
      const pose = keepShotInFrame(scene, specs.get(s.id)!, s, mirrorPose(pts.a, pts.b, poses.get(s.id)!), {
        ...pts,
        side: at.side,
      });
      poses.set(s.id, pose);
      poseShot(ctx, s, pose, (use.get(s.camera!) ?? 0) > 1, null, scene);
      info.get(s.id)!.mirrored = true;
      // a single panned where its words or plan put it, panned there again from its side (its aim mirrored with it)
      placeSingles([s], { poses, specs, info, reading, fallbackTarget, place: o.place ?? {} });
    }
  }
  // the moves, from each shot's final pose; what each camera came to, from that pose
  const scene = reading();
  const line = lineOfAction(
    scene,
    shots.filter((x) => x.enabled),
  );
  // among the pieces of a film's set a camera they still block goes where it sees, with the move it has room for
  const roomFor = new Map<string, number>();
  if (o.clear_view)
    for (const s of order) {
      if (!scene.setSpace(s.frame_start)) continue;
      const own = { ...specs.get(s.id)!, subjects: [...shots[index(s.id)].subjects] };
      const pts = linePointsAt(scene, held(scene, line, shots, s), s.frame_start);
      const free = freeView(scene, own, shots[index(s.id)], poses.get(s.id)!, pts);
      if (!free) continue;
      const entry = info.get(s.id)!;
      if (free === 'blocked') {
        entry.blocked = true;
        continue;
      }
      poses.set(s.id, free.pose);
      specs.set(s.id, { ...own, lens_mm: free.pose.lens });
      roomFor.set(s.id, free.amount);
      entry.freed = {
        turned_deg: free.turned,
        risen_m: free.risen,
        nearer: free.nearer,
        move: free.amount,
      };
    }
  // nor do the sides of a film's picture cut through the head of who sits beside those it shows
  if (o.stature)
    for (const s of order) {
      const own = { ...specs.get(s.id)!, subjects: [...shots[index(s.id)].subjects] };
      const whole = wholeHeads(scene, own, shots[index(s.id)], poses.get(s.id)!, roomFor.get(s.id));
      if (!whole) continue;
      poses.set(s.id, whole);
      specs.set(s.id, { ...own, lens_mm: whole.lens });
    }
  for (const s of order) {
    const current = shots[index(s.id)];
    const pose = poses.get(s.id)!;
    const spec = { ...specs.get(s.id)!, subjects: [...current.subjects] };
    // a composed push-in no further than its subjects keep their room, tilted up onto them (moves.ts pushRoom); a
    // composed lateral dolly no further than keeps them in frame and no faster than one who walks its way
    // (dollyRoom); a push or a pull its words make shallow, as far as they ask
    const asked =
      current.move === 'push_in' || current.move === 'pull_out' ? o.amount?.[current.id] : undefined;
    // a film's no further than it has time for, and room among the pieces of its set (free-view.ts)
    const pace = shotPace(scene, current);
    const most = roomFor.get(s.id) ?? pace;
    const room =
      spec.compose && current.move === 'push_in'
        ? pushRoom(scene, spec, current, pose, Math.min(pace, asked ?? 1))
        : spec.compose && (current.move === 'dolly_left' || current.move === 'dolly_right')
          ? dollyRoom(scene, spec, current, pose, current.move)
          : asked !== undefined
            ? { amount: asked, lift: 0 }
            : undefined;
    const way = most < 1 ? { amount: Math.min(most, room?.amount ?? 1), lift: room?.lift ?? 0 } : room;
    const r = poseShot(ctx, current, pose, (use.get(s.camera!) ?? 0) > 1, current.move, scene, way);
    const entry = info.get(s.id)!;
    entry.keyframes = r.keyframes;
    Object.assign(
      entry,
      shotFitReport(scene, spec, current, pose, {
        line: linePointsAt(scene, held(scene, line, shots, current), current.frame_start),
        fallbackTarget,
      }),
    );
    entry.gave_up = [
      ...(current.layout.length && !entry.agrees ? (['plan'] as const) : []),
      ...(entry.out_of_frame.length ? (['in_frame'] as const) : []),
    ];
    entry.occluded = shotOcclusions(scene, spec, current, pose);
    const warning = fitWarning(current, spec, entry, agreeing.get(s.id) ?? false);
    if (warning) ctx.report('WARNING', warning);
  }
  return order.map((s) => info.get(s.id)!);
}

/**
 * How the cameras of a film are solved (one with a script, or sets): composed, looking past the pieces of its sets,
 * its people as large as they stand. None of it for a scene without.
 */
export function filmSolve(doc: OperatorContext['doc']): {
  compose?: boolean;
  clear_view?: boolean;
  stature?: boolean;
} {
  return isFilm(doc) ? { compose: true, clear_view: true, stature: true } : {};
}

/** Whether a shot's camera can be evaluated at its first frame (a move can be keyed from where it stands). */
function cameraStands(doc: OperatorContext['doc'], shot: ShotData): boolean {
  return !!shot.camera && !!new DeskScene(doc).camera(shot.camera, shot.frame_start);
}

function shotSummary(ctx: OperatorContext, s: ShotData) {
  return {
    id: s.id,
    name: s.name,
    camera: s.camera,
    camera_name: s.camera ? (ctx.doc.getObject(s.camera)?.name ?? null) : null,
    frame_start: s.frame_start,
    frame_end: s.frame_end,
  };
}

/** The issues of a check that concern `ids` (and the scene's own). */
function issuesOf(ctx: OperatorContext, ids: readonly string[]): DeskIssue[] {
  if (!ids.length) return [];
  return checkShots(ctx.doc, { shots: ids }).issues;
}

// ---------------------------------------------------------------- operators

interface ShotFields {
  framing?: DeskFraming | null;
  angle?: DeskAngle | null;
  height?: DeskHeight | null;
  move?: DeskMove | null;
  lens_mm?: number | null;
}

interface ShotAddParams extends ShotFields {
  name?: string;
  camera?: string;
  frame_start?: number;
  frame_end?: number;
  duration_s?: number;
  subjects?: string[];
  layout?: LayoutParam[];
  notes?: string;
  continuity: 'cut' | 'continuous';
  pre_roll: number;
  solve: boolean;
  from_view?: { position: Vec3; target: Vec3; lens_mm: number };
  index?: number;
}

function shotAdd(ctx: OperatorContext, p: ShotAddParams) {
  const doc = ctx.doc;
  const shots = getShots(doc);
  if (shots.length >= MAX_SHOTS)
    throw new OperatorError(`A scene holds at most ${MAX_SHOTS} shots`, 'FAILED');
  const cast = castOf(ctx, p.subjects, p.layout, { subjects: [], layout: [] });
  const scene = doc.getScene();
  const lastEnd = shots.length ? Math.max(...shots.map((s) => s.frame_end)) : null;
  const start = p.frame_start ?? (lastEnd === null ? scene.frame_start : lastEnd + 1) + p.pre_roll;
  const end =
    p.frame_end ?? start + Math.max(1, Math.round((p.duration_s ?? DEFAULT_SHOT_SECONDS) * fpsOf(ctx))) - 1;
  if (end < start)
    throw new OperatorError(`frame_end (${end}) must be at least frame_start (${start})`, 'INVALID_PARAMS');
  if (Math.abs(start) > MAX_SHOT_FRAME || Math.abs(end) > MAX_SHOT_FRAME)
    throw new OperatorError(`Shot frames must be within ±${MAX_SHOT_FRAME}`, 'INVALID_PARAMS');
  const id = newShotId();
  const name = p.name ?? freeShotName(shots);
  const framing = p.framing ?? null;
  let camera: string;
  let added = false;
  if (p.camera !== undefined) {
    camera = cameraRef(ctx, p.camera);
    refuseCameraOverlap(shots, { id, name }, camera, start, end, doc.getObject(camera)?.name ?? camera);
  } else {
    const lens = p.lens_mm ?? p.from_view?.lens_mm ?? FRAMING_TABLE[framing ?? DEFAULT_FRAMING].lens_mm;
    camera = addDeskCamera(doc, { name, shotId: id, lens, at: ctx.state.cursorLocation });
    added = true;
    if (!scene.camera) doc.updateScene({ camera });
  }
  const shot: ShotData = {
    id,
    name,
    enabled: true,
    camera,
    frame_start: start,
    frame_end: end,
    notes: p.notes ?? '',
    framing,
    angle: p.angle ?? null,
    height: p.height ?? null,
    move: p.move ?? null,
    lens_mm: p.lens_mm ?? null,
    subjects: cast.subjects,
    layout: cast.layout,
    continuity: p.continuity,
    pre_roll: p.pre_roll,
    external: null,
  };
  const at = Math.min(p.index ?? shots.length, shots.length);
  shots.splice(at, 0, shot);
  const stored = setShots(doc, shots);
  extendScene(ctx, end);
  const saved = stored.find((s) => s.id === id)!;
  let solve: SolvedShot | null = null;
  if (p.from_view) {
    poseShot(
      ctx,
      saved,
      { position: [...p.from_view.position], target: [...p.from_view.target], lens: p.from_view.lens_mm },
      (cameraUse(stored).get(camera) ?? 0) > 1,
      saved.move,
    );
  } else if (p.solve && (saved.subjects.length || saved.framing)) {
    const how = { enforce_line: false, fit_plan: true, keep_lens: false, ...filmSolve(doc) };
    solve = solveShotCameras(ctx, [id], how)[0] ?? null;
  } else if (saved.move && cameraStands(doc, saved)) {
    poseShot(ctx, saved, null, (cameraUse(stored).get(camera) ?? 0) > 1, saved.move);
  }
  if (added) setSelection(ctx, [camera], camera);
  const final = getShots(doc).find((s) => s.id === id)!;
  return { shot: shotSummary(ctx, final), solved: !!solve, solve };
}

interface ShotUpdateParams extends ShotFields {
  shot: string;
  name?: string;
  enabled?: boolean;
  camera?: string | null;
  frame_start?: number;
  frame_end?: number;
  duration_s?: number;
  subjects?: string[];
  layout?: LayoutParam[];
  notes?: string;
  continuity?: 'cut' | 'continuous';
  pre_roll?: number;
  resolve?: boolean;
}

function shotUpdate(ctx: OperatorContext, p: ShotUpdateParams) {
  const doc = ctx.doc;
  const shots = getShots(doc);
  const i = shotRefIndex(shots, p.shot);
  const old = shots[i];
  const s: ShotData = { ...old };
  if (p.name !== undefined) s.name = p.name;
  if (p.enabled !== undefined) s.enabled = p.enabled;
  if (p.camera !== undefined) s.camera = p.camera === null ? null : cameraRef(ctx, p.camera);
  if (p.notes !== undefined) s.notes = p.notes;
  if (p.continuity !== undefined) s.continuity = p.continuity;
  if (p.pre_roll !== undefined) s.pre_roll = p.pre_roll;
  if (p.framing !== undefined) s.framing = p.framing;
  if (p.angle !== undefined) s.angle = p.angle;
  if (p.height !== undefined) s.height = p.height;
  if (p.move !== undefined) s.move = p.move;
  if (p.lens_mm !== undefined) s.lens_mm = p.lens_mm;
  const cast = castOf(ctx, p.subjects, p.layout, { subjects: old.subjects, layout: old.layout });
  s.subjects = cast.subjects;
  s.layout = cast.layout;
  // the range: a new start keeps the length unless an end or a duration is given
  const start = p.frame_start ?? old.frame_start;
  let end = old.frame_end + (start - old.frame_start);
  if (p.duration_s !== undefined) end = start + Math.max(1, Math.round(p.duration_s * fpsOf(ctx))) - 1;
  if (p.frame_end !== undefined) end = p.frame_end;
  if (end < start)
    throw new OperatorError(`frame_end (${end}) must be at least frame_start (${start})`, 'INVALID_PARAMS');
  // a new range or camera may not overlap another shot on that camera (its keys would be replaced)
  if (start !== old.frame_start || end !== old.frame_end || s.camera !== old.camera)
    refuseCameraOverlap(
      shots,
      s,
      s.camera,
      start,
      end,
      s.camera ? (doc.getObject(s.camera)?.name ?? s.camera) : '',
    );
  s.frame_start = start;
  s.frame_end = end;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const specChanged = (['framing', 'angle', 'height', 'move', 'lens_mm', 'subjects', 'layout'] as const).some(
    (k) => p[k] !== undefined && !same(s[k], old[k]),
  );
  const resolve = p.resolve ?? specChanged;
  if (start !== old.frame_start || end !== old.frame_end)
    keepApproved(doc, [old.id], 'TIMING', 'its frames stay');
  if (resolve) keepApproved(doc, [old.id], 'PICTURE', 'its camera stays');
  shots[i] = s;
  const stored = setShots(doc, shots);
  extendScene(ctx, end);
  const saved = stored[i];
  const rangeChanged = saved.frame_start !== old.frame_start || saved.frame_end !== old.frame_end;
  let solve: SolvedShot | null = null;
  // the shot's keys follow it to its new range (a solve then replaces them there); the other shots
  // on the camera keep their views
  if (saved.camera && saved.camera === old.camera && rangeChanged) {
    const pace = (saved.frame_end - saved.frame_start) / Math.max(1, old.frame_end - old.frame_start);
    movingMarks(
      doc,
      saved,
      (f) => f * pace,
      () =>
        retimeCameraRange(
          doc,
          saved.camera!,
          [old.frame_start, old.frame_end],
          [saved.frame_start, saved.frame_end],
          cameraHolds(stored, saved.camera!, saved.frame_start, saved.frame_end, saved.id),
        ),
    );
  }
  if (resolve) {
    const how = { enforce_line: true, fit_plan: true, keep_lens: false, ...filmSolve(doc) };
    solve = solveShotCameras(ctx, [saved.id], how)[0] ?? null;
  } else if (saved.camera) {
    if (p.move !== undefined && saved.move !== old.move && cameraStands(doc, saved))
      poseShot(ctx, saved, null, (cameraUse(stored).get(saved.camera) ?? 0) > 1, saved.move);
  }
  const final = getShots(doc).find((x) => x.id === saved.id)!;
  return { shot: { ...shotSummary(ctx, final), enabled: final.enabled }, solved: !!solve, solve };
}

function shotRemove(ctx: OperatorContext, p: { shots: string[]; delete_cameras: boolean }) {
  const doc = ctx.doc;
  const shots = getShots(doc);
  const remove = new Set(p.shots.map((ref) => shots[shotRefIndex(shots, ref)].id));
  const removed = shots.filter((s) => remove.has(s.id));
  const kept = shots.filter((s) => !remove.has(s.id));
  // a cut with sounds and titles keeps what does not belong to these pictures
  const film = isFilm(doc) || doc.listStrips().length > 0;
  const out = film ? takeShotsOut(doc, remove, { cameras: false }) : null;
  if (!film) setShots(doc, kept);
  const deleted: string[] = [];
  if (p.delete_cameras) {
    const still = new Set([...kept.map((s) => s.camera), ...savedCameras(doc)]);
    for (const s of removed)
      if (s.camera && !still.has(s.camera) && !deleted.includes(s.camera)) deleted.push(s.camera);
    doc.removeObjects(deleted);
    const gone = new Set(deleted);
    setSelection(
      ctx,
      ctx.state.selectedIds.filter((id) => !gone.has(id)),
      gone.has(ctx.state.activeId ?? '') ? null : ctx.state.activeId,
    );
  }
  return {
    removed: removed.map((s) => ({ id: s.id, name: s.name })),
    deleted_cameras: deleted,
    ...(out?.goes.length ? { removed_strips: out.goes.map((s) => s.name) } : {}),
    ...(out?.stays.length ? { passed_on: out.stays.map((s) => s.name) } : {}),
  };
}

function shotMove(ctx: OperatorContext, p: { shot: string; index: number }) {
  const shots = getShots(ctx.doc);
  const i = shotRefIndex(shots, p.shot);
  const [shot] = shots.splice(i, 1);
  shots.splice(Math.min(p.index, shots.length), 0, shot);
  const stored = setShots(ctx.doc, shots);
  return { order: stored.map((s) => ({ id: s.id, name: s.name })) };
}

function shotSolve(
  ctx: OperatorContext,
  p: {
    shots?: string[];
    enforce_line: boolean;
    fit_plan: boolean;
    keep_lens: boolean;
    only_missing: boolean;
  },
) {
  const shots = getShots(ctx.doc);
  let targets = p.shots?.length
    ? p.shots.map((ref) => shots[shotRefIndex(shots, ref)])
    : shots.filter((s) => s.enabled);
  if (p.only_missing) targets = targets.filter((s) => !s.camera);
  if (p.shots)
    keepApproved(
      ctx.doc,
      targets.map((s) => s.id),
      'PICTURE',
      'its camera stays',
    );
  const approved = ctx.doc.approvedShots();
  const settled = targets.filter((s) => approved.get(s.id)?.what === 'ALL');
  if (settled.length) {
    ctx.report('INFO', `Approved, their cameras stay: ${settled.map((s) => s.name).join(', ')}`);
    targets = targets.filter((s) => !settled.includes(s));
  }
  const ids = [...new Set(targets.map((s) => s.id))];
  // solveShotCameras warns of each shot that reads as another framing, loses a subject or its plan, or has
  // a subject hidden behind an actor outside the shot
  const solved = solveShotCameras(ctx, ids, { ...p, ...filmSolve(ctx.doc) });
  return { shots: solved, issues: issuesOf(ctx, ids) };
}

function cameraMove(
  ctx: OperatorContext,
  p: {
    camera?: string;
    shot?: string;
    move: DeskMove;
    frame_start?: number;
    frame_end?: number;
    amount?: number;
  },
) {
  const doc = ctx.doc;
  const shots = getShots(doc);
  const i = p.shot !== undefined ? shotRefIndex(shots, p.shot) : -1;
  const shot = i >= 0 ? shots[i] : null;
  if (shot) keepApproved(doc, [shot.id], 'PICTURE', 'its camera stays');
  const camera = p.camera !== undefined ? cameraRef(ctx, p.camera) : shot?.camera;
  if (!camera)
    throw new OperatorError(
      shot
        ? `Shot '${shot.name}' has no camera: give camera, or solve the shot first`
        : 'Give camera or shot',
      'INVALID_PARAMS',
    );
  const scene = doc.getScene();
  const start = p.frame_start ?? shot?.frame_start ?? scene.frame_start;
  const end = p.frame_end ?? shot?.frame_end ?? scene.frame_end;
  if (end < start)
    throw new OperatorError(`frame_end (${end}) must be at least frame_start (${start})`, 'INVALID_PARAMS');
  const desk = new DeskScene(doc);
  if (!desk.camera(camera, start))
    throw new OperatorError(`Camera '${doc.getObject(camera)?.name}' cannot be evaluated`, 'FAILED');
  const subjects = shot?.subjects ?? [];
  const use = cameraUse(shots);
  // from where the camera stands (its roll kept), looking at the shot's subjects; the other shots on
  // the camera keep their views
  const r = applyCameraMove(doc, camera, p.move, {
    frame_start: start,
    frame_end: end,
    amount: p.amount,
    moving:
      shot && start === shot.frame_start && end === shot.frame_end
        ? movingFrames(doc, { ...shot, move: p.move })
        : undefined,
    seed: shot?.id ?? camera,
    subjects,
    scene: desk,
    keyed: (use.get(camera) ?? 0) > 1,
    holds: cameraHolds(shots, camera, start, end, shot?.id),
  });
  // the shot's move follows what its camera does over its range
  if (
    shot &&
    shot.camera === camera &&
    start === shot.frame_start &&
    end === shot.frame_end &&
    shot.move !== p.move
  ) {
    shots[i] = { ...shot, move: p.move };
    setShots(doc, shots);
  }
  return {
    camera,
    camera_name: doc.getObject(camera)?.name ?? null,
    move: p.move,
    frame_start: start,
    frame_end: end,
    keyframes: r.keyframes,
    end: r.end && { position: r.end.position, target: r.end.target, lens_mm: r.end.lens },
  };
}

function setBuild(
  ctx: OperatorContext,
  p: {
    width: number;
    depth: number;
    ground: string;
    interior: boolean;
    sun_azimuth_deg: number;
    sun_elevation_deg: number;
    sky: boolean;
  },
) {
  const r = buildSet(ctx.doc, p);
  // what the person put on the set built before stays, on the new set
  for (const w of r.warnings) ctx.report('WARNING', w);
  // exactly one key light: say which other lights light the set too
  const others = ctx.doc
    .listObjects()
    .filter(
      (o) => o.type === 'LIGHT' && !o.hide_render && o.id !== r.sun && deskProp(o, DESK_PROPS.role) !== 'set',
    );
  if (others.length)
    ctx.report(
      'WARNING',
      `${others.length === 1 ? 'A light' : `${others.length} lights`} besides the set's ${p.sky ? 'sky sun' : 'sun lamp'} light${
        others.length === 1 ? 's' : ''
      } the set: ${others
        .slice(0, 5)
        .map((o) => o.name)
        .join(', ')} (hide them in renders for one key light)`,
    );
  const name = (id: string | null) => (id ? (ctx.doc.getObject(id)?.name ?? null) : null);
  return {
    ground: r.ground,
    ground_name: name(r.ground),
    walls: r.walls,
    sun: r.sun,
    sun_name: name(r.sun),
    removed: r.removed,
  };
}

export function registerDeskShotOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'desk.shot_add',
      label: 'Add Shot',
      description:
        'Add a shot to the cut: a camera over a range of scene frames with what it should show. Without `camera` a ' +
        'new camera named after the shot is added; with `solve` and subjects or a framing the camera is solved ' +
        "(rideo's framing table: coverage, lens and look-at height per framing; angle and height around the " +
        'subjects; fitted to `layout` when given; the move keyed over the shot). The range defaults to ' +
        "duration_s (5 s) after the last shot's end and extends the scene's frame_end. Returns {shot: {id, name, " +
        'camera, camera_name, frame_start, frame_end}, solved, solve}: solve (null when not solved) is what the ' +
        'solve came to, as desk.shot_solve reports it (angle; widened, distance_ratio and effective_framing when ' +
        'the camera stands back to keep its subjects in frame; out_of_frame: subjects that still leave it; ' +
        'gave_up; occluded), and a warning says what it gave up.',
      category: 'Desk',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        name: z
          .string()
          .min(1)
          .max(MAX_SHOT_NAME)
          .optional()
          .describe(
            `Shot name, at most ${MAX_SHOT_NAME} characters (default "Shot N"); also names a new camera`,
          ),
        camera: z
          .string()
          .optional()
          .describe(
            'CAMERA object id or exact name to shoot with (default: a new camera named after the shot)',
          ),
        frame_start: frameStartSchema
          .optional()
          .describe(
            "First scene frame (default: the frame after the last shot's end, or the scene's frame_start)",
          ),
        frame_end: frameEndSchema
          .optional()
          .describe('Last scene frame, inclusive (default: from duration_s)'),
        duration_s: durationSchema
          .optional()
          .describe('Length in seconds when frame_end is not given (default 5)'),
        framing: framingEnum.optional(),
        angle: angleEnum.optional(),
        height: heightEnum.optional(),
        move: moveEnum.optional(),
        lens_mm: lensSchema.optional(),
        subjects: subjectsSchema.optional(),
        layout: layoutSchema.optional(),
        notes: notesSchema.optional(),
        continuity: continuitySchema.default('cut'),
        pre_roll: preRollSchema.default(0),
        solve: z
          .boolean()
          .default(true)
          .describe('Solve the camera from framing, angle, height, subjects and lens (when they allow it)'),
        from_view: z
          .object({
            position: vec3.describe('Camera position in metres'),
            target: vec3.describe('Point the camera looks at, in metres'),
            lens_mm: lensSchema.describe('Lens focal length in mm'),
          })
          .optional()
          .describe("Place the camera at this view (such as the viewport's) instead of solving it"),
        index: z
          .number()
          .int()
          .min(0)
          .max(MAX_SHOTS)
          .optional()
          .describe('Position in the cut, 0 = first (default: last)'),
      }),
      execute: (ctx, p) => shotAdd(ctx, p),
    }),
  );

  reg.register(
    defineOperator({
      id: 'desk.shot_update',
      label: 'Update Shot',
      description:
        'Change a shot: only the fields passed change (null clears framing, angle, height, move, lens_mm or the ' +
        'camera). The camera is solved again when `resolve` is true (default: when framing, angle, height, move, ' +
        'lens_mm, subjects or layout change). Returns {shot, solved, solve} (solve as in desk.shot_add).',
      category: 'Desk',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        shot: shotRef,
        name: z.string().min(1).max(MAX_SHOT_NAME).optional().describe('New name'),
        enabled: z
          .boolean()
          .optional()
          .describe('Disabled shots stay in the list but are left out of the cut'),
        camera: z.string().nullable().optional().describe('CAMERA object id or exact name, or null for none'),
        frame_start: frameStartSchema.optional(),
        frame_end: frameEndSchema.optional(),
        duration_s: durationSchema.optional(),
        framing: framingEnum.nullable().optional(),
        angle: angleEnum.nullable().optional(),
        height: heightEnum.nullable().optional(),
        move: moveEnum.nullable().optional(),
        lens_mm: lensSchema.nullable().optional(),
        subjects: subjectsSchema.optional(),
        layout: layoutSchema.optional(),
        notes: notesSchema.optional(),
        continuity: continuitySchema.optional(),
        pre_roll: preRollSchema.optional(),
        resolve: z
          .boolean()
          .optional()
          .describe(
            "true: solve the camera again from the shot's new spec; false: keep it where it is (default: solve " +
              'again when framing, angle, height, move, lens_mm, subjects or layout change)',
          ),
      }),
      execute: (ctx, p) => shotUpdate(ctx, p),
    }),
  );

  reg.register(
    defineOperator({
      id: 'desk.shot_remove',
      label: 'Remove Shots',
      description:
        'Remove shots from the cut; with delete_cameras their cameras too (one that another shot or a cut put aside uses stays). ' +
        'What is laid on their pictures (voices, steps, titles) goes too; music, the sound of a room, the opening title and ' +
        'the credits pass to the shot that is there then. Returns the removed shots and strips.',
      category: 'Desk',
      poll: pollObjectMode,
      schema: z.object({
        shots: z.array(shotRef).min(1).describe('Shot ids or exact names'),
        delete_cameras: z.boolean().default(false).describe("Also delete the shots' cameras"),
      }),
      execute: (ctx, p) => shotRemove(ctx, p),
    }),
  );

  reg.register(
    defineOperator({
      id: 'desk.shot_move',
      label: 'Move Shot',
      description:
        'Move a shot to another place in the cut (the cut order is the list order). Returns the new order.',
      category: 'Desk',
      poll: pollObjectMode,
      schema: z.object({
        shot: shotRef,
        index: z.number().int().min(0).max(MAX_SHOTS).describe('New position, 0 = first'),
      }),
      execute: (ctx, p) => shotMove(ctx, p),
    }),
  );

  reg.register(
    defineOperator({
      id: 'desk.shot_solve',
      label: 'Solve Shot Cameras',
      description:
        "Solve the cameras of shots from their framing, angle, height, subjects and lens (rideo's solver), fit them " +
        "to each shot's planned layout, key each shot's move, and keep the cameras on one side of the 180° line " +
        '(the plan wins over the line). Each camera is fitted over its shot to keep its subjects in frame, ' +
        'standing back about a framing step at most (twice the distance of its framing; 2.4 times for wide, 4 for ' +
        'extreme_wide; over_shoulder and pov not at all); a shot that names no angle may take a side angle ' +
        'that keeps them at its framing, and a camera an actor outside the shot blocks steps up to 20° aside or ' +
        '1 m up to see past them. Returns the solved shots (each with angle, widened, distance_ratio, ' +
        'effective_framing, out_of_frame, gave_up: plan and/or in_frame, and occluded: subjects hidden behind ' +
        'an actor outside the shot) and the issues found; a warning names each shot whose camera stands back ' +
        'far enough to read as another framing, loses a subject, gives up its plan or has a subject hidden.',
      category: 'Desk',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        shots: shotRefs.optional(),
        enforce_line: z
          .boolean()
          .default(true)
          .describe('Mirror cameras that crossed the line of action of the main pair (orbits exempt)'),
        fit_plan: z
          .boolean()
          .default(true)
          .describe("Fit each camera to the shot's planned layout when it has one"),
        keep_lens: z
          .boolean()
          .default(false)
          .describe("Keep each camera's current lens instead of the framing's"),
        only_missing: z.boolean().default(false).describe('Solve only shots that have no camera yet'),
      }),
      execute: (ctx, p) => shotSolve(ctx, p),
    }),
  );

  reg.register(
    defineOperator({
      id: 'desk.check',
      label: 'Check Shots',
      description:
        'Continuity checks of the shots (read-only): line_crossed, subject_out_of_frame, camera_inside, ' +
        "missing_camera, tether_detached (a kite's string left where the flight tied it), walks_on_water (an " +
        'actor standing or walking on a lake, pond or stream in the picture), stands_inside (an actor whose body ' +
        "is in a set piece: sunk into a footbridge's deck, standing in a rock), subject_blocked (a subject a set " +
        'piece, a landmark or a prop hides from the camera) (errors); plan_mismatch, ' +
        'screen_direction, jump_cut, absent_in_frame, subject_hidden (a subject scaled to nothing by a hide key), ' +
        'subject_revealed (a subject a pan or a tilt brings into the frame by its last frame), occluded_subject (a ' +
        'subject behind an actor the shot does not frame), body_in_water (a physics body in water it does not ' +
        "float on: bake with desk.physics_bake water: 'float'), actors_overlap, subjects_merged (one it frames in " +
        'front of another in its picture, how far to move them apart), off_ground (an actor over or under the ' +
        "ground of a film's set), outside_set, empty_shot, " +
        'duration_clamped (warnings); physics_unbaked, shot_gap (info). Returns {issues, lines: [{shot, line}] ' +
        "(rideo's blocking sentence), layouts: [{shot, layout}], summary}.",
      category: 'Desk',
      undo: false,
      schema: z.object({ shots: shotRefs.optional() }),
      execute: (ctx, p) => {
        const shots = getShots(ctx.doc);
        for (const ref of p.shots ?? []) shotRefIndex(shots, ref);
        return checkShots(ctx.doc, { shots: p.shots });
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'desk.set_build',
      label: 'Build Set',
      description:
        "Build the set (rideo's set): a ground plane of width × depth coloured from the ground's name, a SKY world " +
        'with the sun at the given azimuth and elevation (one key light; without sky a STUDIO world and one SUN ' +
        'lamp from there), and when interior four 3.2 m walls facing into the room (their backs culled, so a ' +
        'camera outside sees in). Rebuilding replaces the set it built before. Returns {ground, walls, sun (the ' +
        'lamp, without sky), removed}.',
      category: 'Desk',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        width: z
          .number()
          .min(1)
          .max(10_000)
          .default(12)
          .describe('Set width in metres along X (rideo default 12)'),
        depth: z
          .number()
          .min(1)
          .max(10_000)
          .default(10)
          .describe('Set depth in metres along Y (rideo default 10)'),
        ground: z
          .string()
          .max(80)
          .default('grass')
          .describe(
            "What the ground is (grass, sand, road, wooden floor …): names its colour, as rideo's set.ground",
          ),
        interior: z.boolean().default(false).describe('Add 3.2 m walls around the set'),
        sun_azimuth_deg: z
          .number()
          .min(-3600)
          .max(3600)
          .default(135)
          .describe(
            'Direction toward the sun in degrees about +Z: 0 = in front of the set (−Y), 90 = to its right (+X), ' +
              '180 = behind it (rideo azimuthDeg; default 135)',
          ),
        sun_elevation_deg: z
          .number()
          .min(2)
          .max(90)
          .default(40)
          .describe('Sun height above the horizon in degrees (rideo elevationDeg; default 40)'),
        sky: z
          .boolean()
          .default(true)
          .describe('true: a SKY world whose sun lights the set; false: a STUDIO world and one SUN lamp'),
      }),
      execute: (ctx, p) => setBuild(ctx, p),
    }),
  );

  reg.register(
    defineOperator({
      id: 'desk.camera_move',
      label: 'Camera Move',
      description:
        "Key a camera move over a shot's range (or frame_start…frame_end): push/pull/dolly/crane eased, orbits along " +
        'their arc, pans and tilts by rotation, whip_pan a fast 90° turn mid-shot, handheld a NOISE modifier, ' +
        'dolly_zoom the lens against the distance, rack_focus the focus distance, tracking_follow and ' +
        'steadicam_walk following the first subject. Give `camera` or `shot`. Returns the keyed range.',
      category: 'Desk',
      poll: pollObjectMode,
      redoable: true,
      schema: z.object({
        camera: z.string().optional().describe("CAMERA object id or exact name (default: the shot's camera)"),
        shot: shotRef.optional().describe('Shot whose camera and range the move uses'),
        move: moveEnum,
        frame_start: z
          .number()
          .int()
          .optional()
          .describe("First frame of the move (default: the shot's frame_start)"),
        frame_end: z
          .number()
          .int()
          .optional()
          .describe("Last frame of the move (default: the shot's frame_end)"),
        amount: z
          .number()
          .min(0)
          .max(10)
          .optional()
          .describe("Strength of the move: 1 = the move library's distance or angle (default 1)"),
      }),
      execute: (ctx, p) => cameraMove(ctx, p),
    }),
  );

  reg.register(
    defineOperator({
      id: 'desk.import_rideo_blocking',
      label: 'Import SceneBlocking',
      description:
        "Build the scene from a clip's SceneBlocking v1 (the blocking JSON format rideo defined; spec §11): the " +
        'frame rate and resolution from the settings; shots in index order, each round(duration_s × fps) frames, a pre-roll gap before cuts ' +
        'where marks jump; actors keyed at each shot start from their marks (walks to toX/toZ); cameras imported as ' +
        'they are (only shots without one are solved; the line is never enforced on import) and fitted to the ' +
        'planned layout; props as store models (kites and balloons on tethers), landmarks as primitives. Updates a ' +
        'scene imported from the same clip in place. Returns the actors, shots and the issues found.',
      category: 'Desk',
      poll: pollObjectMode,
      schema: z.object({
        blocking: z
          .record(z.string(), z.unknown())
          .describe('SceneBlocking v1: set, actors, props, shots (validated by the importer)'),
        shots: z
          .array(
            z.object({
              id: z.string().describe('rideo shot id'),
              index: z.number().int().min(0).describe('Order in the clip (rideo index)'),
              duration_s: durationSchema.describe('Length in seconds (rideo durationSec)'),
              name: z
                .string()
                .max(MAX_SHOT_NAME)
                .optional()
                .describe('Shot name (default "Shot <index + 1>")'),
              framing: framingEnum.nullable().optional(),
              angle: angleEnum.nullable().optional(),
              height: heightEnum.nullable().optional(),
              move: moveEnum
                .nullable()
                .optional()
                .describe('rideo camera.move (the 20 move ids are the same)'),
              movement: z
                .string()
                .max(40)
                .nullable()
                .optional()
                .describe(
                  'rideo camera.movement, used when move is absent: static, dolly_in, dolly_out, tracking, ' +
                    'handheld, crane, orbit, pan, tilt or zoom',
                ),
              lens_mm: lensSchema.nullable().optional(),
              character_ids: z
                .array(z.string().describe('rideo character id'))
                .max(MAX_SHOT_SUBJECTS)
                .default([])
                .describe("The shot's cast (rideo characterIds)"),
              element_ids: z
                .array(z.string().describe('rideo element id'))
                .max(64)
                .default([])
                .describe("The shot's props and landmarks (rideo elementIds)"),
              layout: z
                .array(
                  z.object({
                    character_id: z.string().describe('rideo character id'),
                    side: z.enum(DESK_SIDES).describe('Planned third of the frame'),
                    facing: z.enum(DESK_FACINGS).describe('Planned facing on screen'),
                  }),
                )
                .max(MAX_SHOT_LAYOUT)
                .default([])
                .describe('Planned screen layout (rideo shot.layout)'),
              continuity: continuitySchema.default('cut'),
              notes: notesSchema.optional().describe("The shot's description and action (kept as notes)"),
              board_state: z
                .string()
                .max(40)
                .nullable()
                .optional()
                .describe("State of the shot's first-frame board in rideo, to warn when it must be redrawn"),
            }),
          )
          .max(MAX_SHOTS)
          .describe("The clip's shots (rideo clip document)"),
        characters: z
          .array(
            z.object({
              id: z.string().describe('rideo character id'),
              name: z.string().max(200).describe('Name'),
              summary: z.string().max(4000).optional().describe('Summary (used to tell people from animals)'),
              identity: z
                .union([
                  z.string().max(4000),
                  z.record(z.string(), z.string().max(4000).nullish().describe('An identity field')),
                ])
                .optional()
                .describe("Identity: rideo's identity fields (age, gender, build, height …) or one text"),
              height_m: z.number().min(0.1).max(10).optional().describe('Standing height in metres'),
            }),
          )
          .default([])
          .describe('The cast (rideo character documents)'),
        elements: z
          .array(
            z.object({
              id: z.string().describe('rideo element id'),
              name: z.string().max(200).describe('Name'),
              label: z.string().max(80).optional().describe('Short label (chooses the store model)'),
              kind: z
                .enum(['location', 'prop', 'style'])
                .nullish()
                .describe("rideo's element kind: location, prop or style"),
              summary: z.string().max(4000).optional().describe('Summary'),
            }),
          )
          .default([])
          .describe('Props and landmarks (rideo element documents)'),
        settings: z
          .object({
            fps: z.number().int().min(1).max(240).describe('Frame rate'),
            width: z.number().int().min(16).max(16_384).describe('Width in pixels'),
            height: z.number().int().min(16).max(16_384).describe('Height in pixels'),
            aspect_ratio: z
              .string()
              .max(10)
              .nullish()
              .describe("rideo's aspect ratio ('16:9' …; the resolution decides, as in rideo)"),
          })
          .optional()
          .describe("rideo project settings (default: the scene's own)"),
        model_limits: z
          .object({
            min_s: z.number().positive().max(3600).nullish().describe("The video model's shortest take (s)"),
            max_s: z.number().positive().max(3600).nullish().describe("The video model's longest take (s)"),
          })
          .nullish()
          .describe(
            "The video model's duration limits (desk min/max_shot_s; the video model clamps durations to them)",
          ),
        state: z
          .enum(['missing', 'incomplete', 'ready'])
          .nullish()
          .describe(
            "The blocking's state: 'missing' places the cast from the shots' planned layouts and solves every camera",
          ),
        cast_overrides: z
          .record(z.string(), z.enum(ACTOR_KINDS))
          .optional()
          .describe(
            'Actor kind by rideo character id (default: humanoid, quadrupeds for mounts and pets by name)',
          ),
        project: z
          .string()
          .max(200)
          .optional()
          .describe('rideo project id (kept on the shots for round trips)'),
        clip: z.string().max(200).optional().describe('rideo clip id (kept on the shots for round trips)'),
        pre_roll_frames: z
          .number()
          .int()
          .min(0)
          .max(MAX_PRE_ROLL)
          .default(12)
          .describe('Frames of the gap before a cut where marks jump (animated, never exported)'),
        update: z
          .boolean()
          .default(true)
          .describe(
            'Update a scene imported from this clip before in place (actors by character id, shots by rideo shot ' +
              'id), keeping what was added since; false: add everything anew',
          ),
      }),
      execute: (ctx, p) => importRideoOperator(ctx, p, solveShotCameras),
    }),
  );

  reg.register(
    defineOperator({
      id: 'desk.export_rideo_blocking',
      label: 'Export SceneBlocking',
      description:
        "The scene as a SceneBlocking v1 document (read-only): opening marks at the first shot's start, " +
        'per-shot marks and walk targets, cameras and their end placement, landmark and prop footprints, riders on ' +
        "their mount's mark. Returns {blocking}.",
      category: 'Desk',
      undo: false,
      schema: z.object({}),
      execute: (ctx) => exportRideoOperator(ctx),
    }),
  );
}
