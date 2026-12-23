import type { SceneHit } from '../generate/spatial';
import type { Vec3 } from '../math/types';
import type { DeskScene, SolidRays } from './layout';

/*
 * Standing on the set and inside it, by the set pieces' own geometry (DeskScene.solidRays: their
 * meshes, not their boxes; planes and water left out).
 *
 * - standTop: the top an actor's mark or walk stands it on (a brief's staging: rideo/import.ts
 *   `standOn`): over a foot's footprint (the point and four around it, diagonally: the gaps between a
 *   deck's planks run across it), the first face a ray down from STAND_PROBE_M meets, seen from above
 *   and flat, at four of the five points within STAND_EVEN_M of each other, between STAND_MIN_M and
 *   STAND_MAX_M high: a footbridge's deck, a pier, a flat rock; not a rail, the crown of a log, or the
 *   inside of a tree's crown. None: the ground. A footprint that meets a top but not four even ones (two
 *   of its points in a gap between planks, or on a plank's edge: they share a line across the deck) looks
 *   again STAND_NUDGE_M over, each way along the floor (the hiking film's round 21: one spot in five on
 *   its footbridge's deck read as the ground, and Sammy, stood on the floor inside the deck, was moved
 *   off the bridge into the stream); one at a top's edge, its centre and the two points of one side on
 *   that top and even (STAND_EDGE_EVEN), stands on it too (round 70, C3·S3: a step along Sammy's facing
 *   ended 2 cm past where four points meet the deck, and he stood on the floor inside it, "sunk through
 *   the deck, standing in the stream"), where a footprint further in that way stands on it whole (not a
 *   ridge narrower than a foot: a root's).
 * - bodyInside: what an actor's body is in (checks.ts stands_inside): a top crossing at least three
 *   of five upright lines through its feet (the point and four around it) between BODY_FEET_M above
 *   them and its head's height (sunk into a footbridge's deck, a table or a rock lower than it), else
 *   what holds its hips or chest all round (a trunk, a rock taller than it, a wall). A seated body's seat
 *   is not in it (BodySeat: DeskScene.seat): a top from SEAT_UNDER_HIPS of its height under its hips up to
 *   them is what it sits on (the hiking film's round 23: Sammy, seated on the pine's root, "stands inside"
 *   it, the root's top crossing the lines through the feet under his hips).
 * - pointInside: the piece whose geometry holds a point (checks.ts camera_inside, after its box test):
 *   the first face each of the six rays along the axes meets is that piece's, seen from inside. A camera
 *   over a footbridge's deck between its rails, or under a tree's crown, is in the piece's box, not in it.
 */

/** How high above the ground a top is looked for (m), and the highest an actor is stood on (m). */
export const STAND_PROBE_M = 1.6;
export const STAND_MAX_M = 1.4;
/** A top lower than this is the ground (m). */
const STAND_MIN_M = 0.03;
/** How far around a point (each way, diagonally) a top must also hold (m), and how much its height may differ there (m). */
const STAND_FOOT_M = 0.12;
const STAND_EVEN_M = 0.1;
/** How far over (m) a footprint a gap between planks splits looks again, each way along the floor. */
const STAND_NUDGE_M = 0.04;
/** How many points of a foot's footprint, its centre and those of one side, stand it on a top at the top's edge. */
const STAND_EDGE_EVEN = 3;
const NUDGES: readonly (readonly [number, number])[] = [
  [STAND_NUDGE_M, 0],
  [-STAND_NUDGE_M, 0],
  [0, STAND_NUDGE_M],
  [0, -STAND_NUDGE_M],
];
/** How far around its feet (each way, diagonally) a body is tested (m). */
const BODY_FOOT_M = 0.08;
/** How flat a top is: the up share of its normal. */
const STAND_FLAT = 0.8;
/** How far above an actor's feet its body is tested (m): the floor under a step is not counted. */
export const BODY_FEET_M = 0.1;
/** How far out a body point looks for what holds it all round (m). */
const ENCLOSE_M = 4;
/** A face crossing the body counts as a top when its normal is at least this much up. */
const TOP_UP = 0.3;
/** How far the rays of pointInside look for the faces round a point (m): the largest set. */
const POINT_REACH_M = 1000;
const AXES: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/** A top to stand on: its height (m, editor z) and the set piece it is of. */
export interface StandTop {
  z: number;
  owner: string;
  label: string;
}

/** Leaves set pieces out of a test (by the piece's id): a prop the actor holds, or every prop. */
export type SkipPiece = (owner: string) => boolean;

/** The first face a ray from `from` along `dir` meets within `far` (pieces `skip` leaves out pass), with its piece. */
function firstHit(
  rays: SolidRays,
  from: Readonly<Vec3>,
  dir: Readonly<Vec3>,
  far: number,
  skip?: SkipPiece,
): { hit: SceneHit; owner: string; label: string } | null {
  const hit = rays.rc.cast(from, dir, far, {
    skip: (t) => {
      const own = rays.owners.get(t.id);
      return !own || (!!skip && skip(own.owner));
    },
  });
  const own = hit ? rays.owners.get(hit.target.id) : undefined;
  return hit && own ? { hit, ...own } : null;
}

/** The top a ray down from STAND_PROBE_M meets first at (x, y), seen from above and flat; null: none or not one. */
function flatTopAt(rays: SolidRays, x: number, y: number, skip?: SkipPiece) {
  const c = firstHit(rays, [x, y, STAND_PROBE_M], [0, 0, -1], STAND_PROBE_M + 0.01, skip);
  return c && c.hit.front && c.hit.normal[2] >= STAND_FLAT ? c : null;
}

/** A point and the four `d` away from it diagonally. */
const footprint = (x: number, y: number, d: number): [number, number][] => [
  [x, y],
  [x + d, y + d],
  [x - d, y + d],
  [x + d, y - d],
  [x - d, y - d],
];

/**
 * The top an actor stands on at (x, y) of the set (editor coordinates), or null for the ground (see the
 * module comment): the centre's height when it is one of the even four, else their middle one's; a
 * footprint that meets a top but not four even ones looks again STAND_NUDGE_M over, and stands at its
 * edge on the top its centre is on, half of it even there (edgeTop), here or STAND_NUDGE_M over.
 */
export function standTop(rays: SolidRays, x: number, y: number, skip?: SkipPiece): StandTop | null {
  const here = topOver(rays, x, y, skip);
  if (here !== 'met') return here;
  for (const [dx, dy] of NUDGES) {
    const there = topOver(rays, x + dx, y + dy, skip);
    if (there && there !== 'met') return there;
  }
  for (const [dx, dy] of [[0, 0] as const, ...NUDGES]) {
    const edge = edgeTop(rays, x + dx, y + dy, skip);
    if (edge) return edge;
  }
  return null;
}

/**
 * The top the centre of a foot's footprint at (x, y) is on, standing height, when STAND_EDGE_EVEN of its points (the
 * centre's and those of one side) are on that top and even, and a footprint STAND_FOOT_M further in that way stands on
 * it whole: a foot at its edge (a deck's), not on a ridge narrower than a foot (a root's). Else null.
 */
function edgeTop(rays: SolidRays, x: number, y: number, skip?: SkipPiece): StandTop | null {
  const points = footprint(x, y, STAND_FOOT_M);
  const tops = points.map(([px, py]) => flatTopAt(rays, px, py, skip));
  const centre = tops[0];
  if (!centre) return null;
  const z = centre.hit.point[2];
  if (z < STAND_MIN_M || z > STAND_MAX_M) return null;
  const on = (t: (typeof tops)[number]) =>
    !!t && t.owner === centre.owner && Math.abs(t.hit.point[2] - z) <= STAND_EVEN_M;
  const side = points.slice(1).filter((_, k) => on(tops[k + 1]));
  if (side.length + 1 < STAND_EDGE_EVEN) return null;
  // the way in: where its even points lie from its centre, one side of it (not two corners across it)
  const ux = side.reduce((n, p) => n + p[0] - x, 0) / side.length;
  const uy = side.reduce((n, p) => n + p[1] - y, 0) / side.length;
  const len = Math.hypot(ux, uy);
  if (len < STAND_FOOT_M * 0.7) return null;
  const inward = topOver(rays, x + (ux / len) * STAND_FOOT_M, y + (uy / len) * STAND_FOOT_M, skip);
  return inward && inward !== 'met' && inward.owner === centre.owner && Math.abs(inward.z - z) <= STAND_EVEN_M
    ? { z, owner: centre.owner, label: centre.label }
    : null;
}

/**
 * standTop over the footprint at (x, y) alone: the top, else 'met' when one of its points met a top it
 * would stand on (a footprint a gap between planks splits), else null.
 */
function topOver(rays: SolidRays, x: number, y: number, skip?: SkipPiece): StandTop | 'met' | null {
  const tops = footprint(x, y, STAND_FOOT_M).map(([px, py]) => flatTopAt(rays, px, py, skip));
  const found = tops.filter((t): t is NonNullable<typeof t> => !!t);
  const met = found.some((t) => t.hit.point[2] >= STAND_MIN_M && t.hit.point[2] <= STAND_MAX_M)
    ? 'met'
    : null;
  if (found.length < 4) return met;
  const heights = found.map((t) => t.hit.point[2]).sort((a, b) => a - b);
  const middle = heights[Math.floor(heights.length / 2)];
  const even = found.filter((t) => Math.abs(t.hit.point[2] - middle) <= STAND_EVEN_M);
  if (even.length < 4 || middle < STAND_MIN_M || middle > STAND_MAX_M) return met;
  const centre = tops[0] && even.includes(tops[0]) ? tops[0] : null;
  const own = centre ?? even[0];
  return { z: centre ? centre.hit.point[2] : middle, owner: own.owner, label: own.label };
}

/** A body sits (or crouches, kneels or lies) when its hips rest lower over its soles than this share of its height. */
export const SEATED_HIPS = 0.42;
/** How far up along a thigh that points down goes (−1 straight down): one of these carries a body that stands. */
export const THIGH_DOWN = -0.5;
/** How far under a seated body's hips (a share of its height) a top is its seat. */
export const SEAT_UNDER_HIPS = 0.2;

/** Where a seated body sits (DeskScene.seat): its hips (the 'hips' bone, world) and its built height (m). */
export interface BodySeat {
  hips: Readonly<Vec3>;
  height: number;
}

/**
 * What the body of an actor (its feet, chest and head at a frame) is in, or null (see the module
 * comment). `skip` leaves pieces out (a prop it holds); `seat`, where it sits, leaves out the top it
 * sits on.
 */
export function bodyInside(
  rays: SolidRays,
  body: { feet: Readonly<Vec3>; chest: Readonly<Vec3>; head: Readonly<Vec3> },
  skip?: SkipPiece,
  seat?: BodySeat | null,
): { owner: string; label: string } | null {
  const [fx, fy, fz] = body.feet;
  const seatTop = (z: number) =>
    !!seat && z <= seat.hips[2] + 1e-3 && z >= seat.hips[2] - SEAT_UNDER_HIPS * seat.height;
  // a top crossing most of the upright lines through the feet, from the head's height down
  const span = body.head[2] - (fz + BODY_FEET_M);
  if (span > 0) {
    const crossed = new Map<string, number>();
    for (const [px, py] of footprint(fx, fy, BODY_FOOT_M)) {
      const hits = rays.rc.castAll([px, py, body.head[2]], [0, 0, -1], span, 16, {
        skip: (t) => {
          const own = rays.owners.get(t.id);
          return !own || (!!skip && skip(own.owner));
        },
      });
      const top = hits.find((h) => h.front && h.normal[2] >= TOP_UP && !seatTop(h.point[2]));
      const owner = top && rays.owners.get(top.target.id)?.owner;
      if (owner) crossed.set(owner, (crossed.get(owner) ?? 0) + 1);
    }
    for (const [owner, n] of crossed)
      if (n >= 3) return [...rays.owners.values()].find((o) => o.owner === owner) ?? null;
  }
  // held all round: the first face out across the floor each way is seen from inside
  const hips: Vec3 = [(fx + body.chest[0]) / 2, (fy + body.chest[1]) / 2, (fz + body.chest[2]) / 2];
  for (const p of [hips, body.chest]) {
    let holder: { owner: string; label: string } | null = null;
    let all = true;
    for (const d of [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
    ] as const) {
      const c = firstHit(rays, p, d, ENCLOSE_M, skip);
      if (!c || c.hit.front || (holder && holder.owner !== c.owner)) {
        all = false;
        break;
      }
      holder = { owner: c.owner, label: c.label };
    }
    if (all && holder) return holder;
  }
  return null;
}

/**
 * The piece whose geometry holds point `p` (see the module comment), or null: the first face of every ray
 * along the axes is that piece's, seen from inside.
 */
export function pointInside(
  rays: SolidRays,
  p: Readonly<Vec3>,
  skip?: SkipPiece,
): { owner: string; label: string } | null {
  let holder: { owner: string; label: string } | null = null;
  for (const d of AXES) {
    const c = firstHit(rays, p, d, POINT_REACH_M, skip);
    if (!c || c.hit.front || (holder && holder.owner !== c.owner)) return null;
    holder = { owner: c.owner, label: c.label };
  }
  return holder;
}

/** How much of a sight line's end is the subject's own room (m): what touches the subject does not hide it. */
const SIGHT_END_M = 0.25;

/**
 * The piece that hides every point of `points` from `eye` (the first face each sight line meets short of
 * its last SIGHT_END_M), or null when one of them is seen. `skip` leaves pieces out (a prop the subject
 * holds).
 */
export function hiddenBehind(
  rays: SolidRays,
  eye: Readonly<Vec3>,
  points: readonly Readonly<Vec3>[],
  skip?: SkipPiece,
): { owner: string; label: string } | null {
  let first: { owner: string; label: string } | null = null;
  for (const p of points) {
    const d: Vec3 = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
    const far = Math.hypot(d[0], d[1], d[2]) - SIGHT_END_M;
    if (!(far > 1e-6)) return null;
    const c = firstHit(rays, eye, d, far, skip);
    if (!c) return null;
    first ??= { owner: c.owner, label: c.label };
  }
  return first;
}

/** How near (m, across the floor) one's chest stands to a set piece's surface for it to hold or lean on it. */
const HELD_REACH_M = 0.5;
/** The ways round one's chest (evenly, across the floor) heldToSet looks for a piece of the set that near. */
const HELD_WAYS = 16;

/**
 * Whether desk actor `id` is held to the set at `frame`: seated on a piece (DeskScene.seat), or a piece's surface
 * within HELD_REACH_M of its chest, at its chest's height, round it (a trip braced on a pine's bark, a hug of it), a
 * landmark it does not stand on (its geometry, not its bounds: a pine's take in its canopy): moved off its mark, it is
 * taken off what it holds or sits on, and its marks after it with it (a host's moves: ShotIssueFix). brief/results.ts
 * gapIssues and overlapIssue move the other one of a pair when only one is held; checks.ts tells no turn of one held.
 */
export function heldToSet(scene: DeskScene, id: string, frame: number): boolean {
  if (scene.seat(id, frame)) return true;
  const sub = scene.subject(id, frame);
  if (!sub || sub.hidden) return false;
  const rays = scene.solidRays(frame);
  const under = standTop(rays, sub.feet[0], sub.feet[1])?.owner ?? null;
  const pieces = new Set(scene.landmarks(frame).map((l) => l.id));
  for (let k = 0; k < HELD_WAYS; k++) {
    const t = (2 * Math.PI * k) / HELD_WAYS;
    const hit = rays.rc.cast(
      [sub.chest[0], sub.chest[1], sub.chest[2]],
      [Math.cos(t), Math.sin(t), 0],
      HELD_REACH_M,
      {
        skip: (x) => !rays.owners.get(x.id),
      },
    );
    const owner = hit ? rays.owners.get(hit.target.id)?.owner : undefined;
    if (owner && owner !== under && pieces.has(owner)) return true;
  }
  return false;
}
