import type { ShotData } from '../doc/types';
import type { Vec3 } from '../math/types';
import { crowdIn, CROWD_MOST, outsideIn, OUTSIDE_MOST, wayFrom } from './free-view';
import { HAIR_M, headAcross, headMiddle } from './heads';
import { projectPoint, viewFromPose, type CameraView, type DeskScene, type DeskSubject } from './layout';
import { shotFitLosses, type CameraPose } from './moves';
import { shotPace } from './moving';
import { FOLLOW_MOVES, type SolveSpec } from './solver';
import { hiddenBehind } from './stand';

/*
 * Whole heads at the sides of a film's picture. Who sits beside the one it shows is in it whole, or not at all: half a
 * face at its edge is seen before everything else and tells nothing. Whoever holds a camera turns it a little then, or
 * goes a little tighter, and so does this.
 */

/** Somebody whose head a side of a picture cuts through. */
export interface CutHead {
  id: string;
  side: 'left' | 'right';
}

/** So much of a head's breadth at the edge is not missed, nor seen when it is left over. */
const SLIVER = 0.12;
/** Half the breadth of a head (of the picture's half-width) that is too small for anybody to notice where it ends. */
const NOTICED = 0.06;
/** Who goes farther than this in a shot comes and goes through the sides of its picture (m). */
const STAYS_M = 0.3;
/** Who is nearer than this share of the way to those the picture shows whole, and turned away, is its foreground. */
const FOREGROUND = 0.7;
/** Where a head is whole in the picture, and what of it may be over the side when it is out of it (of its breadth). */
const INSIDE = 0.97;
const LEFT_OVER = 0.05;

/** Pictures in which somebody is cut off on purpose, or there is a face and nothing else. */
const CUTS: ReadonlySet<string> = new Set(['over_shoulder', 'pov', 'extreme_close_up', 'insert']);

type Range = Pick<ShotData, 'frame_start' | 'frame_end'>;
/** Who stays where they are in a shot and is not hidden from its camera, at some of its frames. */
type Seen = { frame: number; people: DeskSubject[] }[];

/** The people a picture's sides may cut through, at the beginning, the middle and the end of a shot. */
function staying(scene: DeskScene, shot: Range, eyeAt: (frame: number) => Readonly<Vec3> | null): Seen {
  const { frame_start: first, frame_end: last } = shot;
  const frames = [...new Set([first, Math.round((first + last) / 2), last])];
  const people = scene.actorIds().flatMap((id) => {
    const at = frames.map((f) => scene.subject(id, f));
    const [a] = at;
    if (!a || a.animal) return [];
    const stays = at.every(
      (s) => s && Math.hypot(s.chest[0] - a.chest[0], s.chest[1] - a.chest[1]) < STAYS_M,
    );
    return stays ? [at as DeskSubject[]] : [];
  });
  return frames.map((frame, i) => {
    const eye = eyeAt(frame);
    const rays = eye && people.length ? scene.viewRays(frame) : null;
    const seen = (s: DeskSubject) => !s.hidden && !hiddenBehind(rays!, eye!, [s.eyes, headMiddle(s)]);
    return { frame, people: rays ? people.map((at) => at[i]).filter(seen) : [] };
  });
}

/** How far in a picture's sides somebody's head is: whole, cut at a side, or not there (null: also when too small). */
function atSides(v: CameraView, s: DeskSubject): { inside: number; side: CutHead['side'] | null } | null {
  const h = headAcross(v, s);
  if (!h || Math.abs(h.y) > 1 || h.to < -1 || h.from > 1 || h.to - h.from < 2 * NOTICED) return null;
  const [left, right] = [h.from < -1, h.to > 1];
  const inside = (Math.min(1, h.to) - Math.max(-1, h.from)) / (h.to - h.from);
  return { inside, side: left === right ? null : left ? 'left' : 'right' };
}

/** Whether somebody has the back to the lens, rather than the face. */
function turnedAway(v: CameraView, s: DeskSubject): boolean {
  const [x, y] = s.face ?? s.facing;
  return x * (v.position[0] - s.eyes[0]) + y * (v.position[1] - s.eyes[1]) < 0;
}

/** Whose heads the sides of a shot's picture cut through for most of it: of those who stay where they are, in it. */
export function cutHeads(
  scene: DeskScene,
  shot: Range & Pick<ShotData, 'framing'>,
  viewAt: (frame: number) => CameraView | null,
): CutHead[] {
  if (shot.framing && CUTS.has(shot.framing)) return [];
  const views = new Map<number, CameraView | null>();
  const view = (f: number): CameraView | null => {
    if (!views.has(f)) views.set(f, viewAt(f));
    return views.get(f)!;
  };
  const moments = staying(scene, shot, (f) => view(f)?.position ?? null);
  const found = new Map<string, { side: CutHead['side']; n: number }>();
  for (const { frame, people } of moments) {
    const v = view(frame);
    if (!v) continue;
    const looks = people.flatMap((s) => {
      const at = atSides(v, s);
      return at ? [{ ...at, id: s.id, depth: projectPoint(v, s.eyes).depth, away: turnedAway(v, s) }] : [];
    });
    const nearest = Math.min(...looks.filter((x) => x.inside >= 1 - SLIVER).map((x) => x.depth));
    for (const x of looks) {
      if (!x.side || x.inside <= SLIVER || x.inside >= 1 - SLIVER) continue;
      if (x.away && Number.isFinite(nearest) && x.depth < FOREGROUND * nearest) continue;
      const was = found.get(x.id);
      found.set(x.id, { side: x.side, n: (was?.n ?? 0) + 1 });
    }
  }
  return [...found].flatMap(([id, x]) => (x.n > moments.length / 2 ? [{ id, side: x.side }] : []));
}

/** How far a picture is turned at most, and by what steps (of its half-width). */
const PAN_MOST = 0.6;
const PAN_STEP = 0.02;
/** How much tighter it gets: as with a longer lens from the same place. */
const TIGHTER = [1, 1.06, 1.12, 1.19, 1.26] as const;
/** How far from the middle the head of somebody alone in the picture is at most, and how far without any cost. */
const ALONE_MOST = 0.5;
const ROOM_LEAST = 0.1;
/** How high in the picture a crown is at most, and a close-up's, which may touch the top. */
const CROWN_MOST = 0.94;
const CLOSE_CROWN_MOST = 1.08;

/** How a camera is turned on the spot: to the right and up by shares of its picture, with a lens so much longer. */
export interface Turn {
  right: number;
  up: number;
  tighter: number;
}

/** `pose` after a turn. */
function turned(pose: CameraPose, aspect: number, { right, up, tighter }: Turn): CameraPose {
  const lens = tighter === 1 ? pose.lens : Math.round(pose.lens * tighter);
  const v = viewFromPose(pose.position, pose.target, lens, aspect);
  const far = Math.hypot(...pose.target.map((c, i) => c - pose.position[i]));
  const d = v.forward.map((c, i) => c + v.right[i] * right * v.tanH + v.up[i] * up * v.tanV);
  const len = Math.hypot(...d);
  return {
    position: pose.position,
    target: pose.position.map((c, i) => c + (d[i] / len) * far) as Vec3,
    lens,
  };
}

type Framed = Range & Pick<ShotData, 'framing' | 'subjects'>;

/**
 * The smallest turn of a shot's camera on the spot, or the least tighter picture, in which everybody who stays beside
 * those it shows is whole or not there; somebody alone in it keeps room where their face looks. `viewOf`: what the
 * camera sees after a turn. Null when nobody's head is cut, or nothing so small mends it.
 */
function smallestTurn(
  scene: DeskScene,
  shot: Framed,
  viewOf: (turn: Turn, frame: number) => CameraView | null,
  fits: (turn: Turn) => boolean = () => true,
): Turn | null {
  const still: Turn = { right: 0, up: 0, tighter: 1 };
  const before = viewOf(still, shot.frame_start);
  if (!before || !cutHeads(scene, shot, (f) => viewOf(still, f)).length) return null;

  const moments = staying(scene, shot, (f) => viewOf(still, f)?.position ?? null);
  const shown = new Set(shot.subjects);
  const subjects = shot.subjects.flatMap((id) => {
    const s = scene.isActor(id) ? scene.subject(id, shot.frame_start) : null;
    return s && !s.hidden && !s.animal ? [s] : [];
  });
  const alone = subjects.length === 1 ? subjects[0] : null;
  const close = shot.framing === 'close_up';
  const crown = (v: CameraView): number =>
    Math.max(-1, ...subjects.map(({ head: [x, y, z] }) => projectPoint(v, [x, y, close ? z : z + HAIR_M]).y));
  const highest = Math.max(close ? CLOSE_CROWN_MOST : CROWN_MOST, crown(before));
  const aside = (v: CameraView): number => (alone ? projectPoint(v, headMiddle(alone)).x : 0);
  const farthest = Math.max(ALONE_MOST, Math.abs(aside(before)));

  /** How little room there is where the face of somebody alone looks (0: enough). */
  const cramped = (v: CameraView): number => {
    if (!alone) return 0;
    const look = alone.face ?? alone.facing;
    const way = look[0] * v.right[0] + look[1] * v.right[1];
    return Math.abs(way) < 0.25 ? 0 : Math.max(0, aside(v) * Math.sign(way) - ROOM_LEAST);
  };
  const clean = (turn: Turn): boolean =>
    moments.every(({ frame, people }) => {
      const v = viewOf(turn, frame);
      return people.every((s) => {
        const at = v && atSides(v, s);
        if (!at) return !shown.has(s.id);
        const h = headAcross(v, s)!;
        const whole = h.from >= -INSIDE && h.to <= INSIDE;
        return whole || (shown.has(s.id) ? h.to - h.from > 2 * INSIDE : at.inside <= LEFT_OVER);
      });
    });

  const tries: { turn: Turn; cost: number }[] = [];
  for (const tighter of TIGHTER)
    for (let i = -Math.round(PAN_MOST / PAN_STEP); i * PAN_STEP <= PAN_MOST + 1e-9; i++) {
      const right = i * PAN_STEP;
      const v = viewOf({ right, up: 0, tighter }, shot.frame_start)!;
      if (!(Math.abs(aside(v)) <= farthest)) continue;
      // a tighter picture is raised until nobody's crown is cut off by its top
      const turn = { right, up: Math.max(0, crown(v) - highest), tighter };
      tries.push({ turn, cost: Math.abs(right) + Math.log(tighter) + 2 * cramped(v) });
    }
  tries.sort((a, b) => a.cost - b.cost);
  return tries.find(({ turn }) => clean(turn) && fits(turn))?.turn ?? null;
}

/**
 * Where the camera of a shot that is solved stands so that the sides of its picture cut through nobody's head, from
 * `pose` with as much of its move as `amount`. Null: it does, or nothing small mends it.
 */
export function wholeHeads(
  scene: DeskScene,
  spec: SolveSpec,
  shot: ShotData,
  pose: CameraPose,
  amount = shotPace(scene, shot),
): CameraPose | null {
  // a camera that follows somebody passes the others
  if (shot.move && FOLLOW_MOVES.has(shot.move)) return null;
  const way = wayFrom(scene, shot, amount);
  const viewOf = (p: CameraPose, f: number): CameraView => {
    const at = way(p, f);
    return viewFromPose(at.position, at.target, at.lens, scene.aspect);
  };
  const first = shot.frame_start;
  /** What a picture loses of those it shows, and how much of it is covered by a crowd or is outside of the set. */
  const faults = (p: CameraPose): number[] => {
    const v = viewOf(p, first);
    return [
      shotFitLosses(scene, spec, shot, p),
      Math.max(CROWD_MOST, crowdIn(scene, v, spec.subjects, first)),
      Math.max(OUTSIDE_MOST, outsideIn(scene, v, p.target, first)),
    ];
  };
  let had: number[] | null = null;
  const turn = smallestTurn(
    scene,
    { ...shot, framing: spec.framing, subjects: spec.subjects },
    (t, f) => viewOf(turned(pose, scene.aspect, t), f),
    (t) => {
      had ??= faults(pose);
      return faults(turned(pose, scene.aspect, t)).every((x, i) => x <= had![i]);
    },
  );
  return turn && turned(pose, scene.aspect, turn);
}

/** How a shot's camera, as it is, would be turned on the spot for the sides of its picture to cut through nobody's head. */
export function turnToWholeHeads(scene: DeskScene, shot: ShotData): Turn | null {
  if (!shot.camera) return null;
  const views = new Map<number, CameraView | null>();
  return smallestTurn(scene, shot, (t, f) => {
    if (!views.has(f)) views.set(f, scene.camera(shot.camera!, f));
    const v = views.get(f);
    if (!v || v.ortho) return null;
    const ahead = v.position.map((c, i) => c + v.forward[i]) as Vec3;
    const at = turned({ position: v.position, target: ahead, lens: v.lens }, scene.aspect, t);
    return viewFromPose(at.position, at.target, at.lens, scene.aspect);
  });
}
