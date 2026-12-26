import type { DeskMove, ShotData } from '../doc/types';
import type { Vec3 } from '../math/types';
import { mergedIn } from './checks';
import { projectPoint, viewFromPose, type CameraView, type DeskScene } from './layout';
import { movePoseAt, PAN_DEG, shotFitLosses, shotOcclusions, TILT_DEG, type CameraPose } from './moves';
import { hiddenBehind } from './stand';
import {
  CRANE_M,
  DOLLY_M,
  FOLLOW_MOVES,
  ORBIT_DEG,
  bodySeen,
  clearView,
  followedPose,
  inTheOpen,
  lineSide,
  pictureRays,
  wayClear,
  type LinePoints,
  type SolveSpec,
} from './solver';
import { isFilm } from '../sets/space';

/*
 * A camera among the pieces of a film's set (sets/space.ts). The solver turns a blocked camera a little or
 * raises it (solver.ts clearOf), which is enough beside a single landmark; in a room, a street or a wood this
 * looks farther: round the whole side of the line the scene is filmed from, higher and lower, and nearer with a
 * wider lens. Of the views that see, the one that changes the picture least is taken; where there is one, it
 * also shows nobody else cut off right before the lens, and nothing past the open side of a room.
 */

/** A view of a shot's subjects that no piece of a set blocks. */
export interface FreeView {
  pose: CameraPose;
  /** How much of the shot's move there is time and room for (0 … 1). */
  amount: number;
  /** What it took: degrees turned, metres raised, and its distance as a share of what it was. */
  turned: number;
  risen: number;
  nearer: number;
}

const TURNS = [0, 8, -8, 16, -16, 25, -25, 35, -35, 47, -47, 60, -60, 75, -75, 90, -90];
const RISES = [0, 0.25, 0.5, 0.9, 1.4, 2, 3, -0.25, -0.5, -0.9];
const NEARER = [1, 0.85, 0.7, 0.57, 0.46, 0.37, 0.3];
/** The widest lens a camera moved nearer takes, and one that shows a face near (mm). */
const WIDEST_MM = 18;
const WIDEST_FACE_MM = 28;
/** The most a camera looks down more than it did (degrees), at a figure and at a face. */
const STEEPEST = 38;
const STEEPEST_FACE = 18;
/** Looking down more than this costs more than turning or going nearer (degrees). */
const STEEP = 20;
/** How much of what a shot has time for is tried, the most first. */
const AMOUNTS = [1, 0.75, 0.5, 0.3];

const FACES: ReadonlySet<string> = new Set(['medium_close', 'close_up', 'extreme_close_up', 'over_shoulder']);

/** The most of a picture that people before its subjects may take, and what is outside of the room. */
const CROWD_MOST = 0.03;
const OUTSIDE_MOST = 0.015;
/** The most a camera turns round somebody alone in its picture, off the way they face (degrees). */
const FACE_TURN = 80;
/** Half of how broad a body is, as a share of its height standing. */
const HALF_WIDE = 0.14;

/**
 * How much of a view (0 … 1) people take who do not belong into it: who stands nearer than all of its subjects
 * `ids`, and who is by them with the head cut off by the picture's edge.
 */
export function crowdIn(scene: DeskScene, v: CameraView, ids: readonly string[], frame: number): number {
  const depths = ids.flatMap((id) => {
    const s = scene.subject(id, frame);
    return s && !s.hidden ? [projectPoint(v, s.chest).depth] : [];
  });
  if (!depths.length) return 0;
  const [near, far] = [Math.min(...depths), Math.max(...depths)];
  let sum = 0;
  for (const id of scene.actorIds()) {
    const s = ids.includes(id) ? null : scene.subject(id, frame);
    if (!s || s.hidden) continue;
    const [chest, head, feet] = [s.chest, s.head, s.feet].map((p) => projectPoint(v, p));
    const headless = head.y > 1 && chest.depth < 1.4 * far;
    if (!(chest.depth > 0.05 && (chest.depth < 0.92 * near || headless))) continue;
    const half = (HALF_WIDE * s.stature) / (chest.depth * v.tanH);
    // what is behind the lens is far below or above its picture
    const y = [head, chest, feet].map((p) => (Number.isFinite(p.y) ? p.y : -9));
    const wide = Math.min(1, chest.x + half) - Math.max(-1, chest.x - half);
    const high = Math.min(1, Math.max(...y)) - Math.max(-1, Math.min(...y));
    if (wide > 0 && high > 0) sum += (wide * high) / 4;
  }
  return sum;
}

/** How much of a pose's picture (0 … 1) shows what is not in the room its target is in (SetSpace.outside). */
export function outsideIn(scene: DeskScene, v: CameraView, target: Readonly<Vec3>, frame: number): number {
  return scene.viewSpace(frame)?.outside(v.position, target, pictureRays(v)) ?? 0;
}

/** Where a head is looked at: across it, at the height of the eyes and of the mouth (shares of its half). */
const HEAD_ACROSS = [-1, -0.5, 0, 0.5, 1] as const;
const HEAD_DOWN = [0, 0.65] as const;
/** How broad half a head is, as a share of the way from its eyes to its crown. */
const HEAD_HALF = 0.85;

/**
 * Whether a piece of the set (the post of a window, a rail) stands before a part of somebody's head: the line to
 * their eyes may pass beside it.
 */
export function headCrossed(scene: DeskScene, eye: Readonly<Vec3>, id: string, frame: number): boolean {
  const s = scene.isActor(id) ? scene.subject(id, frame) : null;
  if (!s || s.hidden) return false;
  const rays = scene.viewRays(frame);
  const [x, y] = [s.eyes[0] - eye[0], s.eyes[1] - eye[1]];
  const l = Math.hypot(x, y) || 1;
  const half = Math.hypot(...s.head.map((v, i) => v - s.eyes[i])) * HEAD_HALF;
  if (hiddenBehind(rays, eye, [s.head])) return true;
  return HEAD_DOWN.some((d) =>
    HEAD_ACROSS.some((k) => {
      const at = [0, 1, 2].map((i) => s.eyes[i] - (s.head[i] - s.eyes[i]) * d) as Vec3;
      return !!hiddenBehind(rays, eye, [[at[0] - (y / l) * half * k, at[1] + (x / l) * half * k, at[2]]]);
    }),
  );
}

interface Step {
  turn: number;
  rise: number;
  k: number;
}

const deg = (a: number): number => (a * 180) / Math.PI;

/** Every step, the smallest change of the picture first; `far`: the camera's distance on the floor. */
function steps(far: number, face: boolean, near: boolean): Step[] {
  const out: (Step & { cost: number })[] = [];
  for (const k of NEARER)
    for (const rise of RISES) {
      const tilt = Math.abs(deg(Math.atan2(rise, Math.max(0.3, far * k))));
      if (tilt > (face ? STEEPEST_FACE : STEEPEST)) continue;
      for (const turn of TURNS) {
        // over a shoulder it stands where it must, but for a step
        if (near && (Math.abs(turn) > 16 || Math.abs(rise) > 0.3 || k < 0.7)) continue;
        // from far above people are tops of heads: only where nothing else sees them
        const steep = Math.max(0, tilt - STEEP) / 6;
        out.push({ turn, rise, k, cost: Math.abs(turn) / 30 + tilt / 12 + steep + 2.2 * (1 / k - 1) });
      }
    }
  return out.sort((a, b) => a.cost - b.cost);
}

/** The middle of what a shot frames: the chests and faces of its subjects. */
function middle(scene: DeskScene, ids: readonly string[], frame: number): Vec3 | null {
  const at: Vec3 = [0, 0, 0];
  let n = 0;
  for (const id of ids) {
    const s = scene.subject(id, frame);
    if (!s || s.hidden) continue;
    for (let i = 0; i < 3; i++) at[i] += (s.chest[i] + s.eyes[i]) / 2;
    n++;
  }
  return n ? [at[0] / n, at[1] / n, at[2] / n] : null;
}

/** `pose` turned round `c`, raised, and nearer with a lens as much wider. */
function moved(pose: CameraPose, c: Readonly<Vec3>, s: Step, widest: number): CameraPose {
  const a = (s.turn * Math.PI) / 180;
  const round = (p: Readonly<Vec3>, rise: number): Vec3 => {
    const [x, y, z] = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    return [
      c[0] + (x * Math.cos(a) - y * Math.sin(a)) * s.k,
      c[1] + (x * Math.sin(a) + y * Math.cos(a)) * s.k,
      c[2] + z * s.k + rise,
    ];
  };
  return {
    position: round(pose.position, s.rise),
    target: round(pose.target, 0),
    lens: s.k === 1 ? pose.lens : Math.max(Math.min(widest, pose.lens), Math.round(pose.lens * s.k)),
  };
}

/** How much of a pose's picture shows people, and the outside of a room, that do not belong into it. */
function strangers(
  scene: DeskScene,
  p: CameraPose,
  ids: readonly string[],
  frame: number,
): [crowd: number, outside: number] {
  const v = viewFromPose(p.position, p.target, p.lens, scene.aspect);
  return [crowdIn(scene, v, ids, frame), outsideIn(scene, v, p.target, frame)];
}

/** How much of the library's push a film's makes in its shortest shots, and for every second of longer ones. */
const PUSH_LEAST = 0.4;
const PUSH_A_SECOND = 0.08;
/** How fast a film's camera at most goes round somebody, pans and tilts (degrees a second), slides and rises (m). */
const ROUND_DEG_S = 6;
const PAN_DEG_S = 8;
const TILT_DEG_S = 4.5;
const SLIDE_M_S = 0.5;

/**
 * How much of a move of the library (0 … 1) a shot of a film has time for. The library's moves are those of a previs,
 * to be read at a glance in a shot of any length; whoever watches a film is not to see the camera go, but what it
 * goes to. Moves that are to be seen (a whip, a dolly zoom), and those that go along with somebody, stay whole.
 */
export function filmPace(move: DeskMove | null, seconds: number): number {
  const at = (a_second: number, whole: number) => Math.min(1, (a_second * seconds) / whole);
  switch (move) {
    case 'push_in':
    case 'pull_out':
      return Math.min(1, Math.max(PUSH_LEAST, PUSH_A_SECOND * seconds));
    case 'orbit_left':
    case 'orbit_right':
      return at(ROUND_DEG_S, ORBIT_DEG);
    case 'pan_left':
    case 'pan_right':
      return at(PAN_DEG_S, PAN_DEG);
    case 'tilt_up':
    case 'tilt_down':
      return at(TILT_DEG_S, TILT_DEG);
    case 'dolly_left':
    case 'dolly_right':
      return at(SLIDE_M_S, DOLLY_M);
    case 'crane_up':
    case 'crane_down':
      return at(SLIDE_M_S, CRANE_M);
    default:
      return 1;
  }
}

/** How much of its move a shot has time for: the pace of a film (filmPace); a desk that is no film makes all of it. */
export function shotPace(
  scene: DeskScene,
  shot: Pick<ShotData, 'move' | 'frame_start' | 'frame_end'>,
): number {
  if (!isFilm(scene.doc)) return 1;
  return filmPace(shot.move, (shot.frame_end - shot.frame_start + 1) / scene.doc.getScene().fps);
}

/**
 * How much of a shot's move from `pose` there is time for (shotPace) that stays clear of the set's pieces, and shows
 * nothing that does not belong into the picture and was not in it before; 0: none of it. `sees`: whether what the
 * shot is of is seen from a point, for a thing. Its middle lies inside of it, and the line there tells nothing; nor
 * does that to a point in something the camera looks at.
 */
export function freeAmount(
  scene: DeskScene,
  shot: Pick<ShotData, 'move' | 'frame_start' | 'frame_end' | 'subjects'>,
  pose: CameraPose,
  sees?: (eye: Readonly<Vec3>) => boolean,
): number {
  if (!shot.move || FOLLOW_MOVES.has(shot.move)) return 1;
  const most = shotPace(scene, shot);
  const last = shot.frame_end;
  const from = { position: pose.position, target: pose.target, lens_mm: pose.lens, end: null };
  const within = !!sees || !clearView(scene, from, last);
  const had = strangers(scene, pose, shot.subjects, last);
  for (const share of AMOUNTS) {
    const amount = share * most;
    const mid = movePoseAt(pose, shot.move, 0.5, scene.aspect, amount);
    const end = movePoseAt(pose, shot.move, 1, scene.aspect, amount);
    const still = Math.hypot(...end.position.map((v, i) => v - pose.position[i])) < 1e-6;
    if (still) return most;
    const free = [mid, end].every((e) => {
      const to = { ...from, lens_mm: e.lens, end: e };
      return within ? wayClear(scene, to, last) && (!sees || sees(e.position)) : clearView(scene, to, last);
    });
    if (!free) continue;
    const has = strangers(scene, end, shot.subjects, last);
    if (has[0] <= Math.max(CROWD_MOST, had[0]) && has[1] <= Math.max(OUTSIDE_MOST, had[1])) return amount;
  }
  return 0;
}

/** How often the way of a camera that follows somebody is looked at (s), and how much of it they may be hidden. */
const WAY_EVERY_S = 0.25;
const HIDDEN_MOST = 0.15;

/**
 * Whether a camera that follows the subjects of a shot from `pose` has a way: through no piece of the set and no
 * wall, with nothing large right before the lens, and with them hidden (by a post it passes) only for a moment.
 * True for other moves.
 */
export function wayOpen(
  scene: DeskScene,
  shot: Pick<ShotData, 'move' | 'frame_start' | 'frame_end' | 'subjects'>,
  pose: CameraPose,
): boolean {
  const { frame_start: first, frame_end: last } = shot;
  const to = followedPose(scene, shot.subjects, shot.move, shot);
  if (!to) return true;
  const every = Math.max(1, Math.round(WAY_EVERY_S * scene.doc.getScene().fps));
  const n = Math.max(1, Math.ceil((last - first) / every));
  let hidden = 0;
  let before: Vec3 | null = null;
  for (let i = 0; i <= n; i++) {
    const f = Math.round(first + ((last - first) * i) / n);
    const at = { position: to(pose.position, f), target: to(pose.target, f), lens_mm: pose.lens, end: null };
    if (!inTheOpen(scene, at, f)) return false;
    if (before) {
      const d: Vec3 = [at.position[0] - before[0], at.position[1] - before[1], at.position[2] - before[2]];
      const far = Math.hypot(...d);
      if (far > 1e-3 && scene.viewRays(f).rc.cast(before, d, far)) return false;
    }
    before = at.position;
    if (!clearView(scene, at, f, shot.subjects)) hidden++;
    if (hidden > HIDDEN_MOST * (n + 1)) return false;
  }
  return true;
}

/**
 * Where the camera of a shot sees what it is to show: null when it does from `pose` with all of its move.
 * `blocked`: no view near it does.
 */
export function freeView(
  scene: DeskScene,
  spec: SolveSpec,
  shot: ShotData,
  pose: CameraPose,
  line: LinePoints | null,
): FreeView | 'blocked' | null {
  const { frame_start: first, frame_end: last } = shot;
  const travels = spec.subjects.some((id) => {
    const [a, b] = [scene.subject(id, first), scene.subject(id, last)];
    return !!a && !!b && Math.hypot(a.chest[0] - b.chest[0], a.chest[1] - b.chest[1]) > 0.1;
  });
  const follows = !!shot.move && FOLLOW_MOVES.has(shot.move);
  const pace = shotPace(scene, shot);
  const sees = (p: CameraPose, ids: readonly string[], body: ReturnType<typeof bodySeen>): boolean => {
    const at = (x: CameraPose) => ({ position: x.position, target: x.target, lens_mm: x.lens, end: null });
    if (!clearView(scene, at(p), first, ids, body)) return false;
    if (follows) return wayOpen(scene, shot, p);
    return !travels || clearView(scene, at(movePoseAt(p, shot.move, 1, scene.aspect, pace)), last, ids);
  };
  const halfway = Math.round((first + last) / 2);
  const along = followedPose(scene, shot.subjects, shot.move, shot);
  const poseAt = (p: CameraPose, f: number): CameraPose => {
    if (f === first) return p;
    if (along) return { ...p, position: along(p.position, f), target: along(p.target, f) };
    return movePoseAt(p, shot.move, (f - first) / (last - first), scene.aspect, pace);
  };
  const people = spec.framing === 'over_shoulder' ? [] : spec.subjects.filter((id) => scene.isActor(id));
  /**
   * Whether a view shows nothing that does not belong into it, those it shows beside each other, and nothing (a lamp,
   * a post) before a head; a camera that goes along with them may pass things.
   */
  const isTidy = (p: CameraPose): boolean => {
    const at = [...new Set([first, halfway, last])].map((f) => ({ f, pose: poseAt(p, f) }));
    if (people.length > 1)
      for (const { f, pose } of at) {
        const view = viewFromPose(pose.position, pose.target, pose.lens, scene.aspect);
        if (mergedIn(scene, view, people, f, true).length) return false;
      }
    const [crowd, outside] = strangers(scene, p, spec.subjects, first);
    if (crowd > CROWD_MOST || outside > OUTSIDE_MOST) return false;
    return at.every(
      ({ f, pose }) =>
        (follows && f === halfway) || spec.subjects.every((id) => !headCrossed(scene, pose.position, id, f)),
    );
  };
  const body = bodySeen(spec);
  const seen = sees(pose, spec.subjects, body);
  const tidy = isTidy(pose);
  /** The pose as it is, with as much of its move as has room; null: all there is time for. */
  const stays = (): FreeView | null => {
    const amount = freeAmount(scene, shot, pose);
    return amount === pace ? null : { pose, amount, turned: 0, risen: 0, nearer: 1 };
  };
  if (seen && (tidy || spec.angle === 'pov')) return stays();
  if (spec.angle === 'pov') return 'blocked';

  const face = FACES.has(spec.framing);
  const widest = face ? WIDEST_FACE_MM : WIDEST_MM;
  const side = line && lineSide(line.a, line.b, pose.position) === line.side ? line.side : null;
  const losses = shotFitLosses(scene, spec, shot, pose);
  const hides = shotOcclusions(scene, spec, shot, pose).length;
  /** How far out in the picture (its half-width, half-height) the heads and faces of `ids` are. */
  const reach = (p: CameraPose, ids: readonly string[]): [number, number] => {
    const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
    const at = ids.flatMap((id) => {
      const s = scene.subject(id, first);
      return s && !s.hidden ? [projectPoint(view, s.head), projectPoint(view, s.eyes)] : [];
    });
    return [Math.max(0, ...at.map((q) => Math.abs(q.x))), Math.max(0, ...at.map((q) => Math.abs(q.y)))];
  };
  /** How far off the way somebody alone in the picture faces the camera is (degrees); 0 for more, or a thing. */
  const offFace = (p: CameraPose): number => {
    const s = spec.subjects.length === 1 ? scene.subject(spec.subjects[0], first) : null;
    if (!s?.actor || s.animal) return 0;
    const [fx, fy] = s.face ?? s.facing;
    const [x, y] = [p.position[0] - s.eyes[0], p.position[1] - s.eyes[1]];
    return Math.abs(deg(Math.atan2(fx * y - fy * x, fx * x + fy * y)));
  };
  const turnedMost = Math.max(FACE_TURN, offFace(pose) + 1);
  /**
   * The first step round `ids` whose view sees them; `clean`: and nothing that does not belong there;
   * `facing`: and the face of somebody alone.
   */
  const search = (
    ids: readonly string[],
    seen: typeof body,
    near: boolean,
    { clean, facing }: { clean: boolean; facing: boolean },
  ): FreeView | null => {
    const c = middle(scene, ids, first) ?? pose.target;
    const far = Math.hypot(pose.position[0] - c[0], pose.position[1] - c[1]);
    // heads stay in the picture, or as far out as they were
    const most = reach(pose, ids).map((v) => Math.max(0.9, v));
    for (const s of steps(far, face, near)) {
      // nearer than its lens can be made wider, the picture would be of another size
      if (pose.lens * s.k < Math.min(widest, pose.lens) / 1.25) continue;
      const p = moved(pose, c, s, widest);
      if (side && lineSide(line!.a, line!.b, p.position) !== side) continue;
      const out = reach(p, ids);
      if (!(out[0] <= most[0] && out[1] <= most[1])) continue;
      if (facing && offFace(p) > turnedMost) continue;
      if (clean && !isTidy(p)) continue;
      if (!sees(p, ids, seen)) continue;
      const own = ids === spec.subjects;
      if (own && shotFitLosses(scene, spec, shot, p) > losses) continue;
      if (shotOcclusions(scene, { ...spec, subjects: [...ids] }, shot, p).length > hides) continue;
      return { pose: p, amount: freeAmount(scene, shot, p), turned: s.turn, risen: s.rise, nearer: s.k };
    }
    return null;
  };
  // a camera behind a shoulder has no other place
  const shoulder = spec.angle === 'over_shoulder' && spec.subjects.length > 1;
  for (const how of [
    { clean: true, facing: true },
    { clean: false, facing: true },
    { clean: false, facing: false },
  ]) {
    if (!how.clean && seen) return stays();
    for (const part of shoulder || !body ? [null] : [body, null]) {
      const found = search(spec.subjects, part, shoulder, how);
      if (found) return found;
    }
  }
  return 'blocked';
}
