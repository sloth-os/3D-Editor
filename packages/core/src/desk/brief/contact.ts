import type { SceneDoc } from '../../doc/scene-doc';
import { fcurveKey } from '../../doc/scene-doc';
import type { ObjectData } from '../../doc/types';
import { evaluateFCurve } from '../../anim/fcurve';
import { FrameState } from '../../eval/frame-state';
import type { Vec3 } from '../../math/types';
import { KeyWriter, bonePath } from '../characters/keys';
import { HUMAN_POSE_SPECS } from '../characters/poses';
import { DeskScene, type DeskSubject, type SolidRays } from '../layout';
import { bodyInside, hiddenBehind, standTop } from '../stand';
import type { RideoImportResult } from '../rideo/import';
import type { BriefBlocking } from './blocking';
import { beatTargets, holdTurn } from './beats';
import { faceTo } from '../characters';
import { handWorld } from './reach';
import { DESK_PROPS } from '../props';
import { isGesture } from '../characters/layers';
import type { ActorKind } from '../characters/types';

/*
 * A host's hugs touch what they hug (blocking.ts: a shot mark posed `hug`, or one whose beat poses it so, once
 * that beat has turned it: the hiking film's round 22, Sammy braced against the pine in a stumble and hugging it
 * from a beat, half a metre short of its bark). The host places the mark
 * by a piece's box, which says nothing of where a pine's bark is; the desk has its geometry: a ray from
 * the hugger's chest along its facing finds the first surface within HUG_REACH_M, and the actor is
 * moved along its facing, for the whole shot (its keys from the shot's pre-roll to its end), until its
 * chest is a body's depth (CHEST_DEPTH of its height) from that surface, no further than its body stays
 * out of every piece (a root at the trunk's foot stops it short); what it is stopped short of it leans in
 * from its feet for the shot (at most HUG_LEAN_MAX_DEG: the hiking film's round 18, "no trunk hug — straight
 * arms and a clear gap to the bark"). Nothing within reach is a warning. A hug that walks is left alone, but for
 * one whose beat hugs once its walk arrives: its walk stretched by a share growing to the move at the hug, leant from
 * the hug on, and turned (over HUG_TURN_FRAMES to it) to face the piece its hug looks at when that stands within
 * HUG_TURN_MAX_DEG of its path (the hiking film's round 30, C2·S1: a walk to the pine, a stumble and a hug as he
 * arrived, staged upright with a hand to the bark, "the trip never happens").
 *
 * closeTrips: a host's trips land on what they fall against (a beat posed `stumble`, the last of its shot's
 * poses, looking at a set piece or a prop). Its hands thrown out (TRIP_IN_FRAMES after the beat) find the first
 * surface ahead within TRIP_REACH_M (with nothing there, what it looks at brought straight ahead of its chest by
 * moving it aside, TRIP_ASIDE_MAX_M at most: it is not turned to it, its back to the audience), and the actor is
 * moved along its facing until its chest is a body's depth from it, braced as a hug is (its hands on it: reach.ts;
 * the chest meeting nothing, until the nearer hand meets it), no further than its body stays out of every piece and
 * its legs, as the stumble holds them and leant in so, cross none where they come clear within TRIP_LEGS_BACK_M of
 * that (as freeLegs reads them, which would back it off what it falls against: the hiking film's round 38, C2·S1, the
 * leading boot in the pine's foot; else they are left to freeLegs), what that keeps it short of leant in from its
 * feet from the trip on (TRIP_LEAN_MAX_DEG at most), on top of a lean its shot's words ask (`o.lean`, words.ts
 * leanedIn, HUG_LEAN_MAX_DEG at most, its feet stood back as far as it brings its chest forward: the hiking film's round
 * 63, C2·S1, "torso pitches forward until chest and BOTH paws are flat on the bark", landed upright, "The trip never
 * happens"), from where the stumble is first held (a mark that stumbles from the shot's start, from it), rising as far
 * as the lean sinks its soles under where they stood (TRIP_SINK_M; round 66's C2·S1, the leading sole 15 cm in the
 * dirt, "Sammy's mark is inside the ground during the brace"): a walk to the
 * trip by a share growing from the shot's start to
 * the trip (its path bent toward what it falls against), one standing for its whole shot (the hiking film's round 22:
 * "the trip never lands on the trunk", Sammy's hands thrown out a body's width short of the pine, a quarter of a
 * metre off his path; round 24: "a clear gap between his chest and the bark"). Nothing within reach is a warning.
 *
 * closeSits: a host's sits rest on a seat (a mark posed `sit` that does not walk, or one whose beat poses it so,
 * where its hips come lowest before a beat stands it up): where nothing stands at seat height under its hips (round 22: Sammy "sits on air" beside the
 * pine's root, its top 0.43 m up a third of a metre off), it moves to the nearest spot round them, SEAT_RINGS_M,
 * where a top stands under them from SEAT_SINK_MAX_M below where the body rests to SEAT_RAISE_MAX_M above it
 * (raised onto it, its feet off the ground, never sunk into it), for the whole shot, or, sitting down from a
 * beat, sliding there as the sit comes in; its seated feet clear of the set (FEET_BONES: no top over them from
 * FOOT_CLEAR_M above their soles up to the hips) and its seated body in nothing (stand.ts bodyInside). With none
 * near as it faces, it looks further (SEAT_FAR_RINGS_M) and turns (SEAT_TURNS_DEG) for the seat least moved and
 * turned to: on a root's ridge it sits across it, its feet beside it (the hiking film's round 25: Sammy
 * two-thirds of a metre in front of the pine's root, "the seat reads as air"). That seat is its sit's alone: a
 * beat standing it up stands it over its seated feet, as its blocking faces it; the shot's others facing where it
 * sat (FOLLOW_DEG) face it there and where it stands up. Seated on into the next shot from the same mark, it keeps
 * its seat and how it faced on it. None within reach is a warning.
 *
 * freeLegs: one whose legs (LEG_CHAINS) cross a piece's surface over the floor it stands on where it stands in its
 * shot (its first, middle and last frames, each beat's once in; not seated, not the deck under it) moves off it:
 * holding or falling against something, swung round it facing it still (LEGS_SWING_DEG; a walk to it bending over
 * LEGS_BEND_FRAMES to where its legs first cross), else (or when no swing clears them: its legs in what it
 * holds) moved along the floor (LEGS_RINGS_M). Of the moves that clear
 * its legs and body, the one whose knees, ankles and toes its shot's camera sees most, then the least (the hiking
 * film's round 25: Sammy hugging the pine on its root's ridge, "his boots are buried in the root"). Carried on into
 * the next shot from the same mark, it keeps its move. One who walks holding nothing is moved along the floor with
 * those who walk with it (walkTogether), on their feet and holding nothing, by the move that clears them all, so their
 * walk keeps them as far apart as blocked; alone when none does. None that clears is a warning.
 *
 * freeMarks: an actor whose body is in a piece at a shot's first frame (stand.ts bodyInside: a mark in a
 * gravel bank, a root, a rock) moves to the nearest spot where it is not, FREE_RINGS_M round its mark
 * in eight directions, for the whole shot (a walk with it); none within reach is a warning. Those who walk
 * with it (the same walk, PAIR_WALK_SAME_M, from within PAIR_WALK_NEAR_M of its mark: two abreast) move with it,
 * by the nearest move that frees them all, so their walk keeps them as far apart as blocked; alone when none does.
 */

/** How far in front of the middle of the chest the body's front is, per metre of height. */
const CHEST_DEPTH = 0.09;
/** How far ahead of the chest a hug looks for what it hugs (m). */
const HUG_REACH_M = 1.2;
/** A hug this close to its contact already (m) is not moved. */
const CONTACT_TOLERANCE_M = 0.02;
/** The most a hugger its feet cannot bring to what it hugs leans in from them (degrees). */
const HUG_LEAN_MAX_DEG = 20;
/**
 * How far short of what it hugs (m) its body stops one standing, at least, for it to step round to a free side of it:
 * further than its lean in from its feet (HUG_LEAN_MAX_DEG) closes, too.
 */
const HUG_SIDESTEP_SHORT_M = 0.1;
/**
 * How far round what it hugs (degrees, nearest first) one stopped short steps to hug it from a free side (the hiking
 * film's round 44, C2·S2: the rock Sammy was to sit on in S4 stood between him and the pine, "a full arm's length of
 * clear air sits between his chest and the bark").
 */
const HUG_SIDESTEP_DEG = [20, -20, 40, -40, 60, -60, 80, -80] as const;
/**
 * How far (m, to the middle of its bounds) a set piece a hug's beat turns or looks to may stand beyond the hug's reach
 * for the hugger to step up to it (the hiking film's round 44, C2·S4: Sammy's mark 1.6 m from the pine his hug turns
 * to, "S4 opens upright with an arm out, not in S2's end pose").
 */
const HUG_FETCH_M = 2.5;
/** How far round (degrees, nearest first) the side a hugger steps up to it from a piece it fetches may be. */
const HUG_FETCH_DEG = [0, 20, -20, 40, -40, 60, -60] as const;

/**
 * Where a hugger (`sub`, its chest `ahead` of its feet) stands to hug piece `owner` whose bounds' middle is `mid`, its
 * chest `depth` from its surface: round its middle from where the chest is by each of `turns` (degrees, in order), the
 * first spot its body is in nothing at (`holds`: what it holds is not in its way); its feet's move and the facing
 * there (toward the middle), or null.
 */
function hugSpot(
  rays: ReturnType<DeskScene['solidRays']>,
  sub: NonNullable<ReturnType<DeskScene['subject']>>,
  chest: Readonly<Vec3>,
  mid: readonly [number, number],
  owner: string,
  depth: number,
  ahead: number,
  turns: readonly number[],
  holds: (owner: string) => boolean,
): { dx: number; dy: number; deg: number } | null {
  const [vx, vy] = [chest[0] - mid[0], chest[1] - mid[1]];
  const r0 = Math.hypot(vx, vy);
  if (r0 < 1e-6) return null;
  for (const deg of turns) {
    const a = rad(deg);
    const ox = (vx * Math.cos(a) - vy * Math.sin(a)) / r0;
    const oy = (vx * Math.sin(a) + vy * Math.cos(a)) / r0;
    // from out on that side, toward its middle: its surface there, the chest `depth` from it
    const out: Vec3 = [mid[0] + ox * (r0 + 0.5), mid[1] + oy * (r0 + 0.5), chest[2]];
    const h = rays.rc.cast(out, [-ox, -oy, 0], r0 + 1.5, {
      skip: (t) => rays.owners.get(t.id)?.owner !== owner,
    });
    if (!h) continue;
    const dx = out[0] - ox * (h.distance - depth) + ox * ahead - sub.feet[0];
    const dy = out[1] - oy * (h.distance - depth) + oy * ahead - sub.feet[1];
    if (!bodyInside(rays, shifted(sub, dx, dy), holds)) return { dx, dy, deg };
  }
  return null;
}
/** The furthest off its path (degrees) one that walks to a hug turns to face the piece the hug looks at. */
const HUG_TURN_MAX_DEG = 60;
/** The frames that turn takes, ending as the hug comes in. */
const HUG_TURN_FRAMES = 8;

const rad = (deg: number) => (deg * Math.PI) / 180;
const isActor = (doc: SceneDoc, id: string) => doc.getObject(id)?.custom_props?.[DESK_PROPS.role] === 'actor';

/** How near (m) a hug's mark stands to the one its cast member hugged from to end its last shot, to carry its lean. */
const HUG_SAME_MARK_M = 0.05;

/**
 * A hug that holds nothing within reach (closeHugs), for the shot results: who, in which of the host's shots, and the
 * nearest set piece it could hold (nearestHuggable), with where to stand at its bark facing it (rideo's x, z and
 * facingDeg) and how far its surface stands from the mark the hug came in on; null when none stands near.
 */
export interface EmptyHug {
  shotId: string;
  castId: string;
  near: { label: string; off: number; x: number; z: number; facingDeg: number } | null;
}
/** How far (m, from a hug's mark to its surface) the set piece an empty hug could hold may stand to be named. */
export const HUG_NEAR_M = 3;
/** The least height (m) of a set piece one hugs: a trunk, a post, a standing stone; not a root or a bank. */
const HUGGABLE_HEIGHT_M = 1;
/** The most (m) a set piece one hugs measures across, its narrower side: not a hill or a stand of pines. */
const HUGGABLE_WIDTH_M = 1.2;
/** How far (m) from a set piece's surface the mark an empty hug is told to stand at is: a step, the hug closes it. */
const HUG_MARK_OFF_M = 0.3;

/**
 * A sit closeSits found no seat for within reach (SEAT_RINGS_M, SEAT_FAR_RINGS_M): its shot (the blocking's id), its
 * cast id, where its hips are (rideo's x, z) and the nearest set piece of seat height beyond that reach (seatHigh), how
 * far it stands from the hips and where (rideo's x, z), or null; the shot results say so.
 */
export interface EmptySit {
  shotId: string;
  castId: string;
  at: { x: number; z: number };
  near: { label: string; off: number; x: number; z: number } | null;
}
/** Set pieces no one sits on, whatever their height (a bush, a fern bank). */
const NOT_SEATS = /bush|fern|grass|flower|water|stream|river/;

/**
 * The nearest set piece of blocking `b` one standing at (`x`, `z`) (rideo's) could hug (HUGGABLE_HEIGHT_M,
 * HUGGABLE_WIDTH_M), within HUG_NEAR_M of its surface (half its narrower side from its middle), with the mark
 * HUG_MARK_OFF_M from that surface toward (`x`, `z`) and the facing there toward its middle; else null.
 */
function nearestHuggable(b: BriefBlocking, x: number, z: number): EmptyHug['near'] {
  let best: EmptyHug['near'] = null;
  for (const p of b.pieces) {
    const r = Math.min(p.width, p.depth) / 2;
    if (p.height < HUGGABLE_HEIGHT_M || 2 * r > HUGGABLE_WIDTH_M) continue;
    const d = Math.hypot(x - p.x, z - p.z);
    const off = Math.max(0, d - r);
    if (off > HUG_NEAR_M || (best && off >= best.off)) continue;
    // from its middle toward the mark (straight in front of it, for one standing on it)
    const [ux, uz] = d > 1e-6 ? [(x - p.x) / d, (z - p.z) / d] : [0, 1];
    const mark = { x: p.x + ux * (r + HUG_MARK_OFF_M), z: p.z + uz * (r + HUG_MARK_OFF_M) };
    best = { label: p.label, off, ...mark, facingDeg: (Math.atan2(-ux, -uz) * 180) / Math.PI };
  }
  return best;
}

/**
 * Moves each `hug` mark of blocking `b` to touch what is in front of it (see above); returns the warnings. `o.lean`: the
 * shots whose words lean the hug in (degrees, words.ts leanedIn). A hug from a shot's first frame on the mark its cast
 * member hugged the same piece from to end its last shot (within HUG_SAME_MARK_M, whatever shots without it came
 * between) leans in at least as far as it ended there: the hiking film's round 45, C2·S4 opening on Sammy's hug of the
 * pine from C2·S2, leant in 15° there by its words and 8° here by the root that stopped him short, "C2·S4 opens
 * upright, not in the pose C2·S2 ended on".
 */
export function closeHugs(
  doc: SceneDoc,
  b: BriefBlocking,
  r: RideoImportResult,
  o: { lean?: ReadonlyMap<string, number>; empty?: EmptyHug[] } = {},
): string[] {
  const warnings: string[] = [];
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const shots = new Map(r.shots.map((s) => [s.rideo_shot, s]));
  const fps = Math.max(1, r.settings.fps);
  const objectOf = beatTargets(r);
  // by cast id, the hug that ended its last shot: its mark, what it hugged and how far it leant in
  const ended = new Map<string, { x: number; z: number; owner: string; lean: number }>();
  const order = Object.keys(b.shots)
    .filter((id) => shots.has(id))
    .sort((x, y) => shots.get(x)!.frame_start - shots.get(y)!.frame_start);
  for (const shotId of order) {
    const marks = b.shots[shotId]!;
    const shot = shots.get(shotId)!;
    for (const [castId, m] of Object.entries(marks)) {
      const carried = ended.get(castId);
      ended.delete(castId);
      // when it hugs: from the shot's first frame, else from its first beat posed so (turned by then: beats.ts); one
      // that walks, once it has arrived (the hiking film's round 30, C2·S1: Sammy's walk to the pine, a stumble and
      // a hug as he arrives, staged upright with a hand on the bark, "the trip never happens")
      const beat = [...m.beats].sort((x, y) => x.atSec - y.atSec).find((x) => x.pose === 'hug');
      const walks = m.toX !== null && m.toZ !== null;
      if (walks && !(m.pose !== 'hug' && beat && m.arriveSec !== undefined && beat.atSec >= m.arriveSec))
        continue;
      if (m.pose !== 'hug' && !beat) continue;
      const at =
        m.pose === 'hug'
          ? shot.frame_start
          : Math.min(shot.frame_end, shot.frame_start + Math.round(beat!.atSec * fps));
      const actor = actors.get(castId);
      if (!actor) continue;
      // a step to what it hugs is faced until the next beat that turns it or poses it otherwise (a sit facing another)
      // begins its turn
      const hugAt = m.pose === 'hug' ? 0 : beat!.atSec;
      const next = [...m.beats]
        .sort((x, y) => x.atSec - y.atSec)
        .find(
          (x) =>
            x.atSec > hugAt &&
            (x.facingDeg !== undefined ||
              (x.faceTo !== undefined && x.faceTo !== beat?.faceTo) ||
              (x.pose !== undefined && x.pose !== 'hug')),
        );
      const holdUntil = next
        ? Math.max(
            at,
            Math.min(shot.frame_end, shot.frame_start + Math.round(next.atSec * fps) - HUG_TURN_FRAMES - 1),
          )
        : shot.frame_end;
      const scene = new DeskScene(doc, { physics: false });
      const sub = scene.subject(actor.id, at);
      if (!sub) continue;
      const rays = scene.solidRays(at);
      const holds = (owner: string) =>
        (scene.objects.get(owner)?.constraints ?? []).some(
          (c) => c.type === 'CHILD_OF' && c.target === actor.id,
        );
      let dir: Vec3 = [sub.facing[0], sub.facing[1], 0];
      let chest = sub.chest;
      // one that walks to it turns as it arrives to face the piece its hug looks at (its walk faces its path), when that
      // stands within HUG_TURN_MAX_DEG of it; turned by the hug's beat, it faces it already
      const looked = walks && !beat!.faceTo && beat!.facingDeg === undefined ? beat!.lookAt : null;
      const piece = looked && !actors.has(looked) ? objectOf(looked) : null;
      const place = piece && !isActor(doc, piece) ? new FrameState(doc, at).world(piece) : null;
      const toward = place ? [place[12]! - sub.feet[0], place[13]! - sub.feet[1]] : null;
      const far = toward ? Math.hypot(toward[0]!, toward[1]!) : 0;
      if (
        toward &&
        far > 1e-6 &&
        (toward[0]! * dir[0] + toward[1]! * dir[1]) / far >= Math.cos(rad(HUG_TURN_MAX_DEG))
      ) {
        // its chest as far ahead of its feet, the way it turns to
        const ahead = (sub.chest[0] - sub.feet[0]) * dir[0] + (sub.chest[1] - sub.feet[1]) * dir[1];
        dir = [toward[0]! / far, toward[1]! / far, 0];
        chest = [sub.feet[0] + dir[0] * ahead, sub.feet[1] + dir[1] * ahead, sub.chest[2]];
        faceTo(doc, actor.id, {
          target: [place![12]!, place![13]!, 0],
          frame: at,
          turn_frames: HUG_TURN_FRAMES,
        });
        holdTurn(doc, actor.id, at, shot.frame_end, true);
      }
      const hit = rays.rc.cast(chest, dir, HUG_REACH_M, {
        skip: (t) => {
          const own = rays.owners.get(t.id);
          return !own || holds(own.owner);
        },
      });
      if (!hit) {
        // a piece its hug's beat turns or looks to, a step or two off: it steps up to it (HUG_FETCH_M)
        const named = beat ? (beat.faceTo ?? beat.lookAt ?? null) : null;
        const piece = named && !actors.has(named) ? objectOf(named) : null;
        const box = piece && !isActor(doc, piece) ? scene.bounds(piece, at) : null;
        const mid = box ? ([(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2] as const) : null;
        const up = sub.chest[2] - sub.feet[2];
        const ahead = (sub.chest[0] - sub.feet[0]) * dir[0] + (sub.chest[1] - sub.feet[1]) * dir[1];
        const spot =
          !walks &&
          piece &&
          mid &&
          up > 0.1 &&
          Math.hypot(mid[0] - chest[0], mid[1] - chest[1]) <= HUG_FETCH_M
            ? hugSpot(rays, sub, chest, mid, piece, CHEST_DEPTH * sub.height, ahead, HUG_FETCH_DEG, holds)
            : null;
        if (spot && mid) {
          const from = shot.frame_start - shot.pre_roll;
          shiftLocation(doc, actor.id, from, shot.frame_end, [spot.dx, spot.dy]);
          faceTo(doc, actor.id, { target: [mid[0], mid[1], 0], frame: from, turn_frames: 0 });
          holdTurn(doc, actor.id, from, holdUntil, true);
          warnings.push(
            `${actor.name} in ${shot.name} steps ${Math.hypot(spot.dx, spot.dy).toFixed(1)} m up to what its hug turns to`,
          );
        } else {
          warnings.push(`${actor.name} hugs nothing within reach in ${shot.name}`);
          // for the shot results: the nearest piece it could hold, from where its feet stand as the hug comes in
          o.empty?.push({ shotId, castId, near: nearestHuggable(b, sub.feet[0], -sub.feet[1]) });
        }
        continue;
      }
      // a lean its words ask for brings the chest forward from the feet: they stand back as far; one carried on from
      // its last shot's end on the same mark, of the same piece, as far as it leant there
      const up = sub.chest[2] - sub.feet[2];
      const hugged = rays.owners.get(hit.target.id)?.owner;
      const kept =
        carried &&
        m.pose === 'hug' &&
        !walks &&
        hugged === carried.owner &&
        Math.hypot(m.x - carried.x, m.z - carried.z) <= HUG_SAME_MARK_M
          ? carried.lean
          : 0;
      const asked = up > 0.1 ? Math.max(rad(Math.min(HUG_LEAN_MAX_DEG, o.lean?.get(shotId) ?? 0)), kept) : 0;
      const want = hit.distance - CHEST_DEPTH * sub.height - up * Math.sin(asked);
      let move = want;
      // no further than its body stays out of every piece (a root at the trunk's foot)
      while (
        move > CONTACT_TOLERANCE_M &&
        bodyInside(rays, shifted(sub, dir[0] * move, dir[1] * move), holds)
      )
        move -= 0.05;
      // a walk to it walks the further by a share growing to all of it at the hug (as a trip's: closeTrips), and leans
      // from the hug on; one standing, for the shot
      const from = walks ? at : shot.frame_start - shot.pre_roll;
      // stopped well short, one standing steps round what it hugs to a free side of it (HUG_SIDESTEP_DEG)
      const owner = rays.owners.get(hit.target.id)?.owner;
      const box = owner ? scene.bounds(owner, at) : null;
      let stepped = false;
      // (what a lean in from its feet closes, a knee-high root at the trunk's foot, it leans over below)
      const leanable = up * Math.sin(rad(HUG_LEAN_MAX_DEG)) - up * Math.sin(asked);
      if (
        !walks &&
        owner &&
        box &&
        up > 0.1 &&
        want - Math.max(0, move) > Math.max(HUG_SIDESTEP_SHORT_M, leanable + CONTACT_TOLERANCE_M)
      ) {
        const mid = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2] as const;
        const ahead = (sub.chest[0] - sub.feet[0]) * dir[0] + (sub.chest[1] - sub.feet[1]) * dir[1];
        const depth = CHEST_DEPTH * sub.height + up * Math.sin(asked);
        const spot = hugSpot(rays, sub, chest, mid, owner, depth, ahead, HUG_SIDESTEP_DEG, holds);
        if (spot) {
          shiftLocation(doc, actor.id, from, shot.frame_end, [spot.dx, spot.dy]);
          faceTo(doc, actor.id, { target: [mid[0], mid[1], 0], frame: from, turn_frames: 0 });
          holdTurn(doc, actor.id, from, holdUntil, true);
          move = want;
          stepped = true;
          warnings.push(
            `${actor.name} in ${shot.name} steps ${Math.abs(spot.deg)}° round what it hugs to reach it: something stood between`,
          );
        }
      }
      if (!stepped && Math.abs(move) > CONTACT_TOLERANCE_M)
        if (walks)
          shiftLocation(doc, actor.id, shot.frame_start, shot.frame_end, [dir[0] * move, dir[1] * move], at);
        else shiftLocation(doc, actor.id, from, shot.frame_end, [dir[0] * move, dir[1] * move]);
      // what its feet could not step it leans in from them, on top of the lean asked (HUG_LEAN_MAX_DEG at most)
      const short = want - (move > 0 || asked ? move : 0);
      const reach = Math.sin(asked) + Math.max(0, short) / Math.max(up, 1e-6);
      const lean =
        (asked || short > CONTACT_TOLERANCE_M) && up > 0.1
          ? Math.min(rad(HUG_LEAN_MAX_DEG), Math.asin(Math.min(1, reach)))
          : 0;
      if (lean) leanIn(doc, actor.id, from, shot.frame_end, lean);
      // a hug held to the shot's end, on its feet's mark: the next shot hugging on from there leans as far
      if (
        !walks &&
        owner &&
        !m.beats.some((x) => x.atSec > hugAt && x.pose !== undefined && x.pose !== 'hug')
      )
        ended.set(castId, { x: m.x, z: m.z, owner, lean });
    }
  }
  return warnings;
}

/** The poses that hold a hand out to another (reach.ts clasps them): one its shot's words lean in leans so. */
const LEAN_REACHES: ReadonlySet<string> = new Set(['offer_hand', 'reach']);
/** The stances a lean in from the feet is for: on its feet. */
const LEAN_STANDING: ReadonlySet<string> = new Set([
  'stand',
  'idle',
  'check',
  'freeze',
  'talk',
  'offer_hand',
  'reach',
]);

/**
 * Leans in, for its shot, each standing mark of blocking `b` that holds a hand out (LEAN_REACHES: its pose, or a beat's)
 * and that its shot's words lean in by name (`leanOf`, words.ts leanedInBy: degrees, at most HUG_LEAN_MAX_DEG): from
 * its feet, toward where it faces, as a hug leans (the hiking film's round 29, C2·S5: "Rosie leans in close with bent
 * elbow", her paw held out from "bolt upright", "a long straight-armed reach"); its hands are reached after
 * (reach.ts), from where the lean brings them.
 */
export function leanReaches(
  doc: SceneDoc,
  b: BriefBlocking,
  r: RideoImportResult,
  leanOf: (shotId: string, name: string) => number | null,
): void {
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const shots = new Map(r.shots.map((s) => [s.rideo_shot, s]));
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const shot = shots.get(shotId);
    if (!shot) continue;
    for (const [castId, m] of Object.entries(marks)) {
      const actor = actors.get(castId);
      if (!actor || (m.toX !== null && m.toZ !== null)) continue;
      if (!LEAN_STANDING.has(m.pose)) continue;
      if (!LEAN_REACHES.has(m.pose) && !m.beats.some((x) => x.pose && LEAN_REACHES.has(x.pose))) continue;
      const deg = leanOf(shotId, actor.name);
      if (!deg || deg <= 0) continue;
      leanIn(
        doc,
        actor.id,
        shot.frame_start - shot.pre_roll,
        shot.frame_end,
        rad(Math.min(HUG_LEAN_MAX_DEG, deg)),
      );
    }
  }
}

/**
 * Leans actor `id` forward by `lean` (radians, about its feet: its own left–right axis, rotation_euler x) from upright
 * (its stored rotation) over frames [from, to], as it stands outside them: not from how a lean before them left it
 * (the hiking film's round 30, C2·S1 into C2·S2: a hug leant in to the frame before the next shot's pre-roll, and that
 * shot's hug, leant in again on top of it, 35° over with its hands off the bark).
 */
function leanIn(doc: SceneDoc, id: string, from: number, to: number, lean: number): void {
  const at = (f: number) => new FrameState(doc, f).get<ObjectData>('object', id)?.rotation_euler[0] ?? 0;
  const upright = doc.getObject(id)?.rotation_euler[0] ?? 0;
  const before = at(from - 1);
  const after = at(to + 1);
  const w = new KeyWriter();
  w.key(id, 'rotation_euler', 0, from - 1, before, 'CONSTANT');
  w.key(id, 'rotation_euler', 0, from, upright + lean, 'CONSTANT');
  w.key(id, 'rotation_euler', 0, to, upright + lean, 'CONSTANT');
  w.key(id, 'rotation_euler', 0, to + 1, after, 'CONSTANT');
  w.commit(doc);
}

/**
 * Raises object `id` by `dz` (m) over frames [from, to], as it stands outside them: its location's height keys there
 * moved by it and keyed at both ends, as leanIn keys its lean.
 */
function riseBy(doc: SceneDoc, id: string, from: number, to: number, dz: number): void {
  const at = (f: number) => new FrameState(doc, f).get<ObjectData>('object', id)?.location[2] ?? 0;
  const w = new KeyWriter();
  const fc = doc.getFCurve(fcurveKey({ target_type: 'object', target_id: id, path: 'location', index: 2 }));
  for (const k of fc?.keyframes ?? [])
    if (k.frame > from + 1e-6 && k.frame < to - 1e-6)
      w.key(id, 'location', 2, k.frame, k.value + dz, k.interpolation);
  w.key(id, 'location', 2, from - 1, at(from - 1), 'CONSTANT');
  w.key(id, 'location', 2, from, at(from) + dz, 'CONSTANT');
  w.key(id, 'location', 2, to, at(to) + dz, 'CONSTANT');
  w.key(id, 'location', 2, to + 1, at(to + 1), 'CONSTANT');
  w.commit(doc);
}

/** How far ahead of its hands a trip looks for what it falls against (m). */
const TRIP_REACH_M = 0.9;
/** The hands' own thickness off what they land on (m). */
const TRIP_HAND_OFF_M = 0.03;
/** Frames after its beat a stumble is fully in (beats.ts BLEND_FRAMES), its hands thrown out. */
const TRIP_IN_FRAMES = 6;
/** The furthest aside of its path (m) a trip is bent to fall against what it looks at. */
const TRIP_ASIDE_MAX_M = 0.6;
/** How far ahead of its chest a trip looks for what its chest falls against (m): its hands' reach and an arm's. */
const TRIP_CHEST_REACH_M = 1.5;
/** The most a trip its feet cannot bring to what it falls against leans in from them (degrees). */
const TRIP_LEAN_MAX_DEG = 15;
/** How much further back (m) than its body's bound a trip stands for its legs to come clear of what they cross. */
const TRIP_LEGS_BACK_M = 0.3;
/** How far (m) a trip's lean may sink its soles under where they stood before it rises out of the floor. */
const TRIP_SINK_M = 0.01;
/**
 * The side of the stumble's trailing leg (its hip the further back: poses.ts), whose thigh a trip leant in from its
 * feet brings forward as far, so the leg keeps the angle it stood at and its boot the ground: leant whole, the leg
 * swung back with it and the boot rose off the dirt behind (the hiking film's round 55, C2·S1 and S2, "both legs hang
 * in the air behind him, boots clear of the dirt", the trailing toe 7 cm up at 15°).
 */
const TRIP_TRAILING =
  (HUMAN_POSE_SPECS.stumble?.hip?.[0] ?? 0) < (HUMAN_POSE_SPECS.stumble?.hip?.[1] ?? 0) ? 'L' : 'R';

/**
 * Lands each trip of blocking `b` on what it falls against (see the module comment: closeTrips); returns the
 * warnings.
 */
export function closeTrips(
  doc: SceneDoc,
  b: BriefBlocking,
  r: RideoImportResult,
  o: { lean?: ReadonlyMap<string, number> } = {},
): string[] {
  const warnings: string[] = [];
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const shots = new Map(r.shots.map((s) => [s.rideo_shot, s]));
  const fps = Math.max(1, r.settings.fps);
  const objectOf = beatTargets(r);
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const shot = shots.get(shotId);
    if (!shot) continue;
    for (const [castId, m] of Object.entries(marks)) {
      // its last pose a stumble, held to the shot's end, looking at what is not one of the cast; a mark that stumbles
      // from the shot's start with no pose of its own after, a trip from there falling against what its beats turn it
      // to (held.ts bracedTrips: the hiking film's round 68, C2·S2, the brace on from C2·S1's trip blocked with turns
      // and looks alone, stood 0.45 m back from the pine C2·S1's trip landed on: "Look-back brace has no trunk to
      // brace against")
      const trip =
        [...m.beats]
          .filter((x) => x.pose)
          .sort((x, y) => x.atSec - y.atSec)
          .at(-1) ??
        (m.pose === 'stumble' && m.toX === null
          ? { atSec: 0, pose: 'stumble' as const, faceTo: m.beats.find((x) => x.faceTo)?.faceTo }
          : undefined);
      const looks = trip?.faceTo ?? trip?.lookAt;
      if (!trip || trip.pose !== 'stumble' || !looks || marks[looks] || actors.has(looks)) continue;
      const actor = actors.get(castId);
      const target = objectOf(looks);
      if (!actor || !target || doc.getObject(target)?.custom_props?.[DESK_PROPS.role] === 'actor') continue;
      const frame = Math.min(shot.frame_end, shot.frame_start + Math.round(trip.atSec * fps));
      const at = Math.min(shot.frame_end, frame + TRIP_IN_FRAMES);
      // leant from where the stumble is first held: the shot's start for a mark that stumbles from it with no other
      // pose between (C2·S2's brace on from C2·S1's trip, its stumble beat a repeat), else the trip's beat
      const others = m.beats.some((x) => x.pose && x.pose !== 'stumble' && x.atSec < trip.atSec);
      const leanFrom = m.pose === 'stumble' && !others ? shot.frame_start - shot.pre_roll : frame;
      const scene = new DeskScene(doc, { physics: false });
      const sub = scene.subject(actor.id, at);
      if (!sub) continue;
      const rays = scene.solidRays(at);
      const holds = (owner: string) =>
        (scene.objects.get(owner)?.constraints ?? []).some(
          (c) => c.type === 'CHILD_OF' && c.target === actor.id,
        );
      const dir: Vec3 = [sub.facing[0], sub.facing[1], 0];
      const hands = (['L', 'R'] as const)
        .map((side) => handWorld(doc, actor.id, side, at))
        .filter((h): h is Vec3 => !!h);
      // the nearer hand's way along its facing to what is ahead of it (less than nothing: past it), its body moved
      // by (ox, oy): read from the chest's depth, where the hand's line starts (the hand itself may be in it)
      const ahead = (ox: number, oy: number): number => {
        let near = Infinity;
        for (const hand of hands) {
          const reach = (hand[0] - sub.chest[0]) * dir[0] + (hand[1] - sub.chest[1]) * dir[1];
          const from: Vec3 = [hand[0] - dir[0] * reach + ox, hand[1] - dir[1] * reach + oy, hand[2]];
          const hit = rays.rc.cast(from, dir, Math.max(0, reach) + TRIP_REACH_M, {
            skip: (t) => {
              const own = rays.owners.get(t.id);
              return !own || holds(own.owner);
            },
          });
          if (hit) near = Math.min(near, hit.distance - reach);
        }
        return near;
      };
      // what it looks at, off its line: its walk bent aside until that stands straight ahead of its chest
      let side: [number, number] = [0, 0];
      let near = ahead(0, 0);
      const place = new FrameState(doc, at).world(target);
      if (!Number.isFinite(near) && place) {
        const across = (place[12]! - sub.chest[0]) * -dir[1] + (place[13]! - sub.chest[1]) * dir[0];
        if (Math.abs(across) <= TRIP_ASIDE_MAX_M) {
          side = [-dir[1] * across, dir[0] * across];
          near = ahead(side[0], side[1]);
        }
      }
      if (!Number.isFinite(near)) {
        warnings.push(`${actor.name}'s trip in ${shot.name} falls against nothing within reach`);
        continue;
      }
      // braced: its chest a body's depth from it, as a hug's (its hands brace on it: reach.ts), else the nearer
      // hand on it (the hiking film's round 24: "a clear gap between his chest and the bark ... reaching for the
      // tree, not slamming into it"); forward to it, or back from it when it is past it already; no further than
      // its body stays out of every piece
      const chest = rays.rc.cast(
        [sub.chest[0] + side[0], sub.chest[1] + side[1], sub.chest[2]],
        dir,
        TRIP_CHEST_REACH_M,
        {
          skip: (t) => {
            const own = rays.owners.get(t.id);
            return !own || holds(own.owner);
          },
        },
      );
      // a lean its shot's words ask (words.ts leanedIn: "torso pitches forward until chest and BOTH paws are flat on the
      // bark"), as a hug's: its feet stood back as far as the lean brings its chest forward (HUG_LEAN_MAX_DEG at most)
      const up = sub.chest[2] - sub.feet[2];
      const asked = chest && up > 0.1 ? rad(Math.min(HUG_LEAN_MAX_DEG, o.lean?.get(shotId) ?? 0)) : 0;
      const want = chest
        ? chest.distance - CHEST_DEPTH * sub.height - up * Math.sin(asked)
        : near - TRIP_HAND_OFF_M;
      const by = (k: number): [number, number] => [side[0] + dir[0] * k, side[1] + dir[1] * k];
      // what a move keeps its chest short of, leant in from its feet from the trip on (TRIP_LEAN_MAX_DEG more at most),
      // on top of the lean asked
      const leanOf = (k: number) => {
        const short = chest ? want - k : 0;
        return (asked || short > CONTACT_TOLERANCE_M) && up > 0.1
          ? Math.min(
              asked + rad(TRIP_LEAN_MAX_DEG),
              Math.asin(Math.min(1, Math.sin(asked) + Math.max(0, short) / up)),
            )
          : 0;
      };
      // no further than its body stays out of every piece, and its legs as the stumble holds them, leant in so, where
      // they come clear within TRIP_LEGS_BACK_M of that (else freeLegs backs it off what it falls against, its chest
      // left short: the hiking film's round 38, C2·S1, the leading boot in the pine's foot); legs that cross a piece all
      // that way (a root along its path) are left to freeLegs, it kept at its body's bound (round 39's C2·S1: backed
      // 0.9 m off the pine, behind Rosie, the line turned over for the rest of the scene)
      const legs = legsAt(doc, scene, actor.id, at, holds);
      // leant so, and risen as far as the lean takes its lowest leg point down (as it rises out of the floor below)
      const lowest = (pts: readonly (readonly Readonly<Vec3>[])[]) =>
        Math.min(...pts.flat().map((p) => p[2]));
      const legsIn = (k: number) => {
        if (!legs) return false;
        const moved = legs.legs.map((pts) => pts.map((p) => leant(p, legs.pivot, dir, leanOf(k), by(k))));
        const rise = Math.max(0, lowest(legs.legs) - lowest(moved));
        return !!legsCross(
          rays,
          moved.map((pts) => pts.map((p): Vec3 => [p[0], p[1], p[2] + rise])),
          legs.floor,
          legs.skip,
        );
      };
      let move = want;
      while (move > -TRIP_REACH_M && bodyInside(rays, shifted(sub, ...by(move)), holds)) move -= 0.05;
      for (let k = move; k >= move - TRIP_LEGS_BACK_M - 1e-9 && k > -TRIP_REACH_M; k -= 0.05)
        if (!legsIn(k) && !bodyInside(rays, shifted(sub, ...by(k)), holds)) {
          move = k;
          break;
        }
      const lean = leanOf(move);
      if (lean > 0) {
        leanIn(doc, actor.id, leanFrom, shot.frame_end, lean);
        // its trailing leg kept at the angle it stood at, its boot on the ground behind: leant forward whole, the leg
        // swings back with it, so its thigh comes forward as far
        shiftKeys(
          doc,
          actor.id,
          bonePath(`thigh.${TRIP_TRAILING}`, 'rotation_euler'),
          0,
          leanFrom,
          shot.frame_end,
          () => -lean,
        );
        // leant about the point between its feet, a stride's leading boot goes down into the floor ahead of it: it
        // rises as far as its soles sank under where they stood (the hiking film's round 66, C2·S1: leant 35°, that
        // sole 15 cm in the dirt, "Sammy's mark is inside the ground during the brace")
        const leant = new DeskScene(doc, { physics: false }).subject(actor.id, at);
        const sank = leant ? sub.feet[2] - leant.feet[2] : 0;
        if (sank > TRIP_SINK_M) riseBy(doc, actor.id, leanFrom, shot.frame_end, sank);
      }
      if (Math.abs(move) <= CONTACT_TOLERANCE_M && side[0] === 0 && side[1] === 0) continue;
      const shift = by(move);
      // a walk to it walks the further by a share growing to all of it at the trip; one standing moves for the shot
      if (m.toX !== null && m.toZ !== null && frame > shot.frame_start)
        shiftLocation(doc, actor.id, shot.frame_start, shot.frame_end, shift, frame);
      else shiftLocation(doc, actor.id, shot.frame_start - shot.pre_roll, shot.frame_end, shift);
    }
  }
  return warnings;
}

/**
 * Moves an object's location keys in [from, to] (and its stored location without keys) by (dx, dy); with `full`,
 * by a share growing from none at `from` to all of it at `full`.
 */
function shiftLocation(
  doc: SceneDoc,
  id: string,
  from: number,
  to: number,
  [dx, dy, dz = 0]: readonly [number, number, number?],
  full?: number,
): void {
  const o = doc.getObject(id);
  if (!o) return;
  const share = (f: number) =>
    full === undefined || f >= full ? 1 : Math.max(0, (f - from) / Math.max(1, full - from));
  const stored: Vec3 = [o.location[0], o.location[1], o.location[2]];
  let unkeyed = false;
  for (const [index, d] of [
    [0, dx],
    [1, dy],
    [2, dz],
  ] as const) {
    if (!d) continue;
    const key = fcurveKey({ target_type: 'object', target_id: id, path: 'location', index });
    const fc = doc.getFCurve(key);
    if (!fc) {
      stored[index] += d;
      unkeyed = true;
      continue;
    }
    doc.setFCurve({
      ...fc,
      keyframes: fc.keyframes.map((k) =>
        k.frame >= from - 1e-6 && k.frame <= to + 1e-6 ? { ...k, value: k.value + d * share(k.frame) } : k,
      ),
    });
  }
  if (unkeyed) doc.updateObject(id, { location: stored });
}

/** Keys object `id`'s location where it is at each of `frames` (so a later shift can grow between them). */
function keyLocationAt(doc: SceneDoc, id: string, frames: readonly number[]): void {
  const w = new KeyWriter();
  for (const f of frames) {
    const o = new FrameState(doc, f).get<ObjectData>('object', id);
    if (o) for (let i = 0; i < 3; i++) w.key(id, 'location', i, f, o.location[i]!);
  }
  w.commit(doc);
}

/** How far round a sitter's hips (m) it looks for a seat under them, nearest first. */
const SEAT_RINGS_M = [0.1, 0.2, 0.3, 0.4] as const;
/** The most a seat's top may stand above where a seated body rests (m): it is raised onto it, its feet off the ground. */
const SEAT_RAISE_MAX_M = 0.2;
/** The most a seat's top may stand below where a seated body rests (m): it sits that little above it. */
const SEAT_SINK_MAX_M = 0.05;
/** How far below its hip joints a seated body rests, per metre of its height. */
const SEAT_BELOW_HIPS = 0.07;
/** What stands less than this above the floor (m) is the floor, no seat. */
const SEAT_MIN_M = 0.15;
/** A seat's top is a face whose normal is at least this much up: not a near-upright one (a trunk's side). */
const SEAT_TOP_UP = 0.15;
/** How far a seat runs on past its near edge (m) for the hips to come to rest halfway along it. */
const SEAT_ON_M = 0.1;
/** Frames a pose takes to come in (beats.ts BLEND_FRAMES). */
const SIT_IN_FRAMES = 6;
/** Frames between the looks closeSits takes for where a sitter's hips come lowest. */
const SIT_STEP = 3;
/** How far round a sitter's hips (m) it looks for a seat further off, or turned to, when none is near as it faces. */
const SEAT_FAR_RINGS_M = [0.5, 0.6, 0.7, 0.8, 0.9, 1] as const;
/** The turns (degrees, about its mark) a sitter takes to sit on a seat with its feet clear. */
const SEAT_TURNS_DEG = [0, 30, -30, 60, -60, 90, -90] as const;
/** What a turn to a seat costs, per right angle, in metres moved to one. */
const SEAT_TURN_COST_M = 0.3;
/** What facing away from the audience on a seat costs, in metres moved to one: a tie goes to the audience's side. */
const SEAT_AWAY_COST_M = 0.05;
/** How fast (m/s) a sitter steps over to a seat further off as it sits down from a beat. */
const SIT_STEP_SPEED_MS = 1;
/** A seated body's feet, kept out of the pieces round its seat. */
const FEET_BONES = ['foot.L', 'foot.R', 'toe.L', 'toe.R'] as const;
/** How far over its sole (m) a top puts a seated foot in what it is under. */
const FOOT_CLEAR_M = 0.05;
/** A face over a seated foot counts as a top when its normal is at least this much up. */
const FOOT_TOP_UP = 0.3;

/** One closeSits stands up from its seat: its actor, its shot (the blocking's id), and the frames it rises over. */
export interface Risen {
  id: string;
  shot: string;
  from: number;
  to: number;
}

/**
 * Seats each `sit` of blocking `b` on what is under it (see the module comment: closeSits); returns the warnings. Each
 * it stands up from its seat is added to `stood` (keepRisenApart), each it finds no seat for to `empty` (EmptySit).
 */
export function closeSits(
  doc: SceneDoc,
  b: BriefBlocking,
  r: RideoImportResult,
  stood?: Risen[],
  empty?: EmptySit[],
): string[] {
  const warnings: string[] = [];
  // where each sits at the end of the shot it sat to the end of, and faces there: the next shot's seat if it sits on
  const kept = new Map<string, { hips: [number, number]; heading: number; end: number }>();
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const shots = new Map(r.shots.map((s) => [s.rideo_shot, s]));
  const fps = Math.max(1, r.settings.fps);
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const shot = shots.get(shotId);
    if (!shot) continue;
    for (const [castId, m] of Object.entries(marks)) {
      if (m.toX !== null && m.toZ !== null) continue;
      // when it sits: from the shot's first frame, else from its first beat posed so
      const beat = [...m.beats].sort((x, y) => x.atSec - y.atSec).find((x) => x.pose === 'sit');
      if (m.pose !== 'sit' && !beat) continue;
      const actor = actors.get(castId);
      if (!actor) continue;
      const frameOf = (sec: number) => Math.min(shot.frame_end, shot.frame_start + Math.round(sec * fps));
      const frame = m.pose === 'sit' ? shot.frame_start : frameOf(beat!.atSec);
      // seated until the next beat that stands it up (a pose its kind does not take as a gesture over a sit), its
      // hips where they come lowest then: a sit blends in as a turn's steps settle (round 22: a third of a second)
      const kind = (doc.getObject(actor.id)?.custom_props?.[DESK_PROPS.kind] ?? 'adult') as ActorKind;
      const up = [...m.beats]
        .sort((x, y) => x.atSec - y.atSec)
        .find((x) => x.pose && x.pose !== 'sit' && frameOf(x.atSec) > frame && !isGesture(kind, x.pose));
      const until = up ? Math.max(frame, frameOf(up.atSec) - SIT_IN_FRAMES) : shot.frame_end;
      let at = frame;
      let lowest = Infinity;
      for (let f = frame; f <= until; f += SIT_STEP) {
        const z = new FrameState(doc, f).boneMatrix(actor.id, 'hips')?.matrix[14] ?? Infinity;
        if (z < lowest - 1e-4) [lowest, at] = [z, f];
      }
      const fs = new FrameState(doc, at);
      const hips = fs.boneMatrix(actor.id, 'hips')?.matrix;
      const world = fs.world(actor.id);
      const scene = new DeskScene(doc, { physics: false });
      const sub = scene.subject(actor.id, at);
      if (!hips || !world || !sub) continue;
      const rest = hips[14]! - SEAT_BELOW_HIPS * sub.height;
      const floor = world[14]!;
      const rays = scene.solidRays(at);
      const holds = (owner: string) =>
        (scene.objects.get(owner)?.constraints ?? []).some(
          (c) => c.type === 'CHILD_OF' && c.target === actor.id,
        );
      // the top of what is under (x, y), from a metre over where the body rests: no near-upright face (SEAT_TOP_UP), as
      // a trunk's side or its flared foot is (the hiking film's round 38, C2·S4: Sammy seated on the pine's foot, his
      // hips at the bark, "Sammy sits on air, not on the root")
      const top = (x: number, y: number): number | null => {
        const hit = rays.rc.cast([x, y, rest + 1], [0, 0, -1], 1 + SEAT_RAISE_MAX_M + rest - floor, {
          skip: (t) => {
            const own = rays.owners.get(t.id);
            return !own || holds(own.owner);
          },
        });
        return hit && hit.normal[2] >= SEAT_TOP_UP ? rest + 1 - hit.distance : null;
      };
      const seat = (t: number | null): t is number =>
        t !== null && t - floor >= SEAT_MIN_M && t >= rest - SEAT_SINK_MAX_M && t <= rest + SEAT_RAISE_MAX_M;
      // the seated feet (FEET_BONES) from the mark, and the hips: turned about the mark, moved, raised onto a seat
      const mark: Vec3 = [world[12]!, world[13]!, world[14]!];
      const feet = FEET_BONES.flatMap((n) => {
        const f = fs.boneMatrix(actor.id, n)?.matrix;
        return f ? [[f[12]! - mark[0], f[13]! - mark[1], f[14]!] as const] : [];
      });
      const hx = hips[12]! - mark[0];
      const hy = hips[13]! - mark[1];
      const turned = (x: number, y: number, turn: number): [number, number] => [
        x * Math.cos(turn) - y * Math.sin(turn),
        x * Math.sin(turn) + y * Math.cos(turn),
      ];
      // no foot under a top between a hand's breadth over its sole and the hips: in a root's ridge, a rock
      const feetClear = (dx: number, dy: number, raise: number, turn: number) =>
        feet.every(([fx, fy, fz]) => {
          const [x, y] = turned(fx, fy, turn);
          const high = hips[14]! + raise;
          const low = fz + raise + FOOT_CLEAR_M;
          if (high <= low) return true;
          return !rays.rc
            .castAll([mark[0] + x + dx, mark[1] + y + dy, high], [0, 0, -1], high - low, 8, {
              skip: (t) => {
                const own = rays.owners.get(t.id);
                return !own || holds(own.owner);
              },
            })
            .some((h) => h.front && h.normal[2] >= FOOT_TOP_UP);
        });
      // the hips moved `off` along the floor onto a seat, turned `turn` about the mark: the move, its raise, or null.
      // `along` (a ring out from the hips at an angle): one that runs on past where they come to, SEAT_ON_M from its
      // near edge, the hips halfway along it, not on its edge
      const seatAt = (
        off: readonly [number, number],
        turn: number,
        along?: { ring: number; a: number },
      ): [number, number, number] | null => {
        const t = top(hips[12]! + off[0], hips[13]! + off[1]);
        if (!seat(t)) return null;
        if (along) {
          const by = (k: number) => top(hips[12]! + k * Math.cos(along.a), hips[13]! + k * Math.sin(along.a));
          if (!seat(by(along.ring)) || !seat(by(along.ring + SEAT_ON_M))) return null;
        }
        // the hips, turned about the mark, brought back over the seat
        const [ox, oy] = turned(hx, hy, turn);
        const d: [number, number, number] = [off[0] + hx - ox, off[1] + hy - oy, Math.max(0, t - rest)];
        if (!feetClear(d[0], d[1], d[2], turn)) return null;
        // the body seated there in nothing (a root's top inside the trunk it leaves: stand.ts bodyInside)
        const moved = (p: Readonly<Vec3>): Vec3 => {
          const [x, y] = turned(p[0] - mark[0], p[1] - mark[1], turn);
          return [mark[0] + x + d[0], mark[1] + y + d[1], p[2] + d[2]];
        };
        const body = { feet: moved(sub.feet), chest: moved(sub.chest), head: moved(sub.head) };
        const there: Vec3 = [hips[12]! + off[0], hips[13]! + off[1], hips[14]! + d[2]];
        return bodyInside(rays, body, holds, { hips: there, height: sub.height }) ? null : d;
      };
      const onSeat = (ring: number, a: number, turn: number) => {
        const to = ring > 0 ? ring + SEAT_ON_M / 2 : 0;
        return seatAt([to * Math.cos(a), to * Math.sin(a)], turn, ring > 0 ? { ring, a } : undefined);
      };
      const heading = Math.atan2(sub.facing[1], sub.facing[0]);
      let found: { d: [number, number, number]; turn: number } | null = null;
      // seated on from the shot before (sitting from its first frame), on the seat it sat on there, as it faced
      const before = kept.get(actor.id);
      if (m.pose === 'sit' && before && before.end + 1 >= shot.frame_start - shot.pre_roll) {
        const turn = Math.atan2(Math.sin(before.heading - heading), Math.cos(before.heading - heading));
        const d = seatAt([before.hips[0] - hips[12]!, before.hips[1] - hips[13]!], turn);
        if (d) found = { d, turn };
      }
      // as it faces, the nearest seat, least raised; else, further off or turned (SEAT_FAR_RINGS_M, SEAT_TURNS_DEG),
      // the one least moved and turned, turned toward the audience on a tie
      for (const ring of found ? [] : [0, ...SEAT_RINGS_M]) {
        for (let k = 0; k < (ring > 0 ? 16 : 1); k++) {
          const d = onSeat(ring, (k * Math.PI) / 8, 0);
          if (d && (!found || d[2] < found.d[2])) found = { d, turn: 0 };
        }
        if (found) break;
      }
      if (!found) {
        let cost = Infinity;
        for (const deg of SEAT_TURNS_DEG)
          for (const ring of [0, ...SEAT_RINGS_M, ...SEAT_FAR_RINGS_M])
            for (let k = 0; k < (ring > 0 ? 16 : 1); k++) {
              const turn = rad(deg);
              const d = onSeat(ring, (k * Math.PI) / 8, turn);
              if (!d) continue;
              const [, fy] = turned(sub.facing[0], sub.facing[1], turn);
              const c =
                Math.hypot(d[0], d[1]) +
                (SEAT_TURN_COST_M * Math.abs(deg)) / 90 +
                (SEAT_AWAY_COST_M * (1 + fy)) / 2;
              if (c < cost - 1e-9) [cost, found] = [c, { d, turn }];
            }
      }
      kept.delete(actor.id);
      if (!found) {
        warnings.push(`${actor.name} sits on nothing in ${shot.name}: no seat within reach of its mark`);
        // the nearest piece of seat height beyond its reach (rideo's x, z: the editor's y turned), for the record
        const reach = SEAT_FAR_RINGS_M[SEAT_FAR_RINGS_M.length - 1] + SEAT_ON_M;
        const high = rest - floor + SEAT_RAISE_MAX_M;
        let near: EmptySit['near'] = null;
        for (const p of b.pieces) {
          if (p.height < SEAT_MIN_M || p.height > high || NOT_SEATS.test(`${p.model ?? ''} ${p.label}`))
            continue;
          const off = Math.hypot(p.x - hips[12]!, p.z + hips[13]!);
          if (off > reach && (!near || off < near.off)) near = { label: p.label, off, x: p.x, z: p.z };
        }
        empty?.push({ shotId, castId, at: { x: hips[12]!, z: -hips[13]! }, near });
        continue;
      }
      const { d, turn } = found;
      const [ox, oy] = turned(hx, hy, turn);
      const seated: [number, number] = [mark[0] + ox + d[0], mark[1] + oy + d[1]];
      if (!up) kept.set(actor.id, { hips: seated, heading: heading + turn, end: shot.frame_end });
      if (!turn && Math.hypot(d[0], d[1], d[2]) <= CONTACT_TOLERANCE_M && !up) continue;
      // rising from a seat, it stands up over its feet (where they rested, clear of what it sat on), facing as its
      // blocking has it, the seat further off or turned to the sit's alone; one its mark sits on, at the mark, stood up
      // there with its legs in the seat (the hiking film's round 36, C2·S6: Sammy risen from the root inside it, "his
      // standing shins and boots occupy the same space as the diagonal root")
      const far = !!turn || Math.hypot(d[0], d[1]) > SEAT_RINGS_M[SEAT_RINGS_M.length - 1] + SEAT_ON_M;
      const rises = !!up;
      const end = rises ? until : shot.frame_end;
      const back = rises ? Math.min(shot.frame_end, frameOf(up!.atSec) + SIT_IN_FRAMES) : shot.frame_end;
      if (rises) stood?.push({ id: actor.id, shot: shotId, from: end, to: back });
      const soles = feet.map(([fx, fy]) => turned(fx, fy, turn));
      const rise: [number, number] = soles.length
        ? [
            soles.reduce((t, p) => t + p[0], 0) / soles.length + d[0],
            soles.reduce((t, p) => t + p[1], 0) / soles.length + d[1],
          ]
        : [d[0], d[1]];
      let from = shot.frame_start - shot.pre_roll;
      let full: number | undefined;
      if (m.pose !== 'sit') {
        // sitting down from a beat: onto the seat as the sit comes in, a step over to one further off
        const steps = Math.round((Math.hypot(d[0], d[1]) / SIT_STEP_SPEED_MS) * fps);
        from = Math.max(shot.frame_start, frame - Math.max(SIT_IN_FRAMES, far ? steps : 0));
        full = Math.max(from + 1, at);
      }
      // its move and turn at a frame: growing in as it sits (from `from` to `full`), held while seated (to `end`),
      // then, rising, over to where it stands up (by `back`), turned back as its blocking faces it
      const grow = (f: number) =>
        full === undefined || f >= full ? 1 : Math.max(0, (f - from) / Math.max(1, full - from));
      const leave = (f: number) =>
        !rises || f <= end ? 0 : f >= back ? 1 : (f - end) / Math.max(1, back - end);
      const last = rises ? shot.frame_end : end;
      // keys where they start, come in and end, so they grow between them and stop there; not a shot's first frame
      // it carries on from the shot before into (no pre-roll: its keys there are that shot's)
      const keys = [
        ...(from > shot.frame_start || shot.pre_roll > 0 ? [from] : []),
        ...(full === undefined ? [] : [full]),
        end,
        ...(rises ? [back] : []),
      ];
      // the shot's others facing where its hips were (FOLLOW_DEG) face where they come to, and where it stands up
      // after (an offered hand still toward it: the hiking film's round 25, Rosie's held out 60° wide of Sammy), until
      // a beat of theirs gives them a heading of their own (round 26: Rosie turning up the trail on the last second,
      // the way Sammy had sat, was turned to him instead)
      const followers = far ? standing(marks, castId, actors) : [];
      keyLocationAt(doc, actor.id, keys);
      if (turn) keyRotationAt(doc, actor.id, keys);
      for (const f of followers) keyRotationAt(doc, f.id, keys);
      const was: [number, number] = [hips[12]!, hips[13]!];
      const risen: [number, number] = [mark[0] + rise[0], mark[1] + rise[1]];
      for (const f of followers) {
        const own = f.beats
          .filter((x) => x.facingDeg !== undefined)
          .map((x) => frameOf(x.atSec))
          .filter((fr) => fr > from);
        const until = own.length ? Math.min(last, Math.min(...own) - 1) : last;
        follow(doc, f.id, from, until, was, (fr) => {
          const g = grow(fr);
          const l = leave(fr);
          return [
            (was[0] + (seated[0] - was[0]) * g) * (1 - l) + risen[0] * l,
            (was[1] + (seated[1] - was[1]) * g) * (1 - l) + risen[1] * l,
          ];
        });
      }
      // seated on its seat and risen over its feet where the keys there stood elsewhere too: a seat kept from the
      // shot before, a turn keyed on the blocking's own mark (the hiking film's round 31, C2·S6: measured from where
      // the two met, his rise added to the mark the turn's keys held, 0.33 m past his feet toward Rosie)
      for (const i of [0, 1, 2] as const)
        moveKeys(doc, actor.id, 'location', i, from, last, (f, was) => {
          const l = leave(f);
          const g = grow(f) * (1 - l);
          if (i === 2) return was + d[2] * g;
          return was + (mark[i]! + d[i]! - was) * g + (mark[i]! + rise[i]! - was) * l;
        });
      if (turn)
        shiftKeys(doc, actor.id, 'rotation_euler', 2, from, last, (f) => turn * grow(f) * (1 - leave(f)));
    }
  }
  return warnings;
}

/** Adds `by(frame)` to the keys of object `id`'s `path`[`index`] over frames [from, to]. */
function shiftKeys(
  doc: SceneDoc,
  id: string,
  path: string,
  index: number,
  from: number,
  to: number,
  by: (frame: number) => number,
): void {
  const fc = doc.getFCurve(fcurveKey({ target_type: 'object', target_id: id, path, index }));
  if (!fc) return;
  doc.setFCurve({
    ...fc,
    keyframes: fc.keyframes.map((k) =>
      k.frame >= from - 1e-6 && k.frame <= to + 1e-6 ? { ...k, value: k.value + by(k.frame) } : k,
    ),
  });
}

/**
 * Sets object `id`'s keys of channel `path`[`index`] over frames [from, to] to what `value` gives for each from its frame
 * and the value it held.
 */
function moveKeys(
  doc: SceneDoc,
  id: string,
  path: 'location' | 'rotation_euler',
  index: number,
  from: number,
  to: number,
  value: (frame: number, was: number) => number,
): void {
  const fc = doc.getFCurve(fcurveKey({ target_type: 'object', target_id: id, path, index }));
  if (!fc) return;
  doc.setFCurve({
    ...fc,
    keyframes: fc.keyframes.map((k) =>
      k.frame >= from - 1e-6 && k.frame <= to + 1e-6 ? { ...k, value: value(k.frame, k.value) } : k,
    ),
  });
}

/** The stances that seat or lower one, below whom a hand held out is held at the chest (reach.ts LOWERED). */
const LOWERED_STANCES: ReadonlySet<string> = new Set(['sit', 'sit_ground', 'kneel', 'crouch', 'half_crouch']);
/** How far apart two stand, chest to chest per metre of their mean height, for a hand held out to be taken with
 * elbows bent. */
const CLASP_BENT_SHARE = 0.4;
/** The furthest apart (m, chest to chest) one holding a hand out is from one seated for it to step in (reach.ts
 * CLASP_REACH_M: the furthest a hand held out is taken from). */
const CLASP_STEP_FROM_M = 1.3;
/** The least gap (m) a step in leaves between the toes of one holding a hand out and the seated one's feet. */
const CLASP_TOES_M = 0.1;
/** Frames a pose takes to come in (beats.ts BLEND_FRAMES). */
const POSE_IN_FRAMES = 6;

/**
 * Steps each standing mark of blocking `b` that holds a hand out (`offer_hand`, its mark's or a beat's) to one of its
 * shot's cast seated or lowered in front of it (reach.ts clasps them: within 60° of its facing, chests within
 * CLASP_STEP_FROM_M) in toward that one, for the shot, until their chests are CLASP_BENT_SHARE of their mean height
 * apart, its chest no nearer than that to where the seated one stands up (over its seated feet: closeSits), its toes
 * no nearer than CLASP_TOES_M to the seated one's feet, its body in no piece; its hand is then taken with the elbows
 * bent (reach.ts). The seat a sitter is moved to (closeSits) takes it further off than its blocking had it: the hiking
 * film's round 37, C2·S5 and S6, Sammy seated on the root 0.55 m behind his mark and Rosie left on hers, "Hand-up
 * played as two straight arms across a wide gap", "the joined paws are still two fully extended arms across a wide
 * gap". Keyed either side of the shot's edges first, so a shot it carries on into without a key of its own there (a
 * cut with no pre-roll) keeps its own mark and steps by its own measure.
 */
export function stepToSeated(doc: SceneDoc, b: BriefBlocking, r: RideoImportResult): void {
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const shots = new Map(r.shots.map((s) => [s.rideo_shot, s]));
  const fps = Math.max(1, r.settings.fps);
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const shot = shots.get(shotId);
    if (!shot) continue;
    const frameOf = (sec: number) => Math.min(shot.frame_end, shot.frame_start + Math.round(sec * fps));
    for (const [castId, m] of Object.entries(marks)) {
      const actor = actors.get(castId);
      if (!actor || (m.toX !== null && m.toZ !== null)) continue;
      // when it holds the hand out: from the shot's start, else from its first beat posed so, once in
      const offer =
        m.pose === 'offer_hand'
          ? 0
          : [...m.beats].sort((x, y) => x.atSec - y.atSec).find((x) => x.pose === 'offer_hand')?.atSec;
      if (offer === undefined) continue;
      const frame = Math.min(shot.frame_end, frameOf(offer) + (offer > 0 ? POSE_IN_FRAMES : 0));
      const scene = new DeskScene(doc, { physics: false });
      const me = scene.subject(actor.id, frame);
      if (!me || me.hidden) continue;
      // the one seated or lowered in front of it then, nearest
      let seated: { id: string; sub: DeskSubject; d: number } | null = null;
      for (const [otherCast, o] of Object.entries(marks)) {
        const other = actors.get(otherCast);
        if (otherCast === castId || !other) continue;
        const kind = (doc.getObject(other.id)?.custom_props?.[DESK_PROPS.kind] ?? 'adult') as ActorKind;
        const stance = [
          { pose: o.pose, at: 0 },
          ...o.beats.flatMap((x) => (x.pose ? [{ pose: x.pose, at: x.atSec }] : [])),
        ]
          .filter((x) => frameOf(x.at) <= frame && !isGesture(kind, x.pose))
          .sort((x, y) => x.at - y.at)
          .at(-1)?.pose;
        const sub = scene.subject(other.id, frame);
        if (!stance || !LOWERED_STANCES.has(stance) || !sub || sub.hidden) continue;
        const dx = sub.chest[0] - me.chest[0];
        const dy = sub.chest[1] - me.chest[1];
        const d = Math.hypot(dx, dy);
        if (d > CLASP_STEP_FROM_M || (dx * me.facing[0] + dy * me.facing[1]) / Math.max(d, 1e-6) < 0.5)
          continue;
        if (!seated || d < seated.d) seated = { id: other.id, sub, d };
      }
      if (!seated) continue;
      // their heights on their feet (a seated body's posed height is lower)
      const tall = (id: string, sub: DeskSubject) => {
        const h = Number(doc.getObject(id)?.custom_props?.[DESK_PROPS.heightM]);
        return Number.isFinite(h) && h > 0 ? h : sub.height;
      };
      const want = (CLASP_BENT_SHARE * (tall(actor.id, me) + tall(seated.id, seated.sub))) / 2;
      if (seated.d <= want + CONTACT_TOLERANCE_M) continue;
      const dir: [number, number] = [
        (seated.sub.chest[0] - me.chest[0]) / seated.d,
        (seated.sub.chest[1] - me.chest[1]) / seated.d,
      ];
      // its toes no nearer the seated one's feet than CLASP_TOES_M, along the way in
      const fs = new FrameState(doc, frame);
      const feetOf = (id: string) =>
        FEET_BONES.flatMap((n) => {
          const f = fs.boneMatrix(id, n)?.matrix;
          return f ? [[f[12]!, f[13]!] as const] : [];
        });
      const along = (pts: readonly (readonly [number, number])[]) =>
        pts.map(([x, y]) => (x - me.feet[0]) * dir[0] + (y - me.feet[1]) * dir[1]);
      const mine = along(feetOf(actor.id));
      const feet = feetOf(seated.id);
      const theirs = along(feet);
      let step = seated.d - want;
      if (mine.length && theirs.length)
        step = Math.min(step, Math.min(...theirs) - Math.max(...mine) - CLASP_TOES_M);
      // and its chest no nearer than that to where the seated one stands up, over its feet (contact.ts closeSits): the
      // two then stand as far apart (the hiking film's round 37, C2·S6: Rosie stepped in to a seated Sammy, who rose
      // a quarter of a metre from her, their bodies merged)
      if (feet.length) {
        const p = [
          feet.reduce((t, q) => t + q[0], 0) / feet.length - me.chest[0],
          feet.reduce((t, q) => t + q[1], 0) / feet.length - me.chest[1],
        ] as const;
        const ahead = p[0] * dir[0] + p[1] * dir[1];
        const aside = Math.abs(p[0] * dir[1] - p[1] * dir[0]);
        if (aside < want) step = Math.min(step, ahead - Math.sqrt(want * want - aside * aside));
      }
      // and its body there in nothing
      const rays = scene.solidRays(frame);
      const holds = (owner: string) =>
        (scene.objects.get(owner)?.constraints ?? []).some(
          (c) => c.type === 'CHILD_OF' && c.target === actor.id,
        );
      while (step > CONTACT_TOLERANCE_M && bodyInside(rays, shifted(me, dir[0] * step, dir[1] * step), holds))
        step -= 0.05;
      if (step <= CONTACT_TOLERANCE_M) continue;
      // for its shot alone (see above)
      const from = shot.frame_start - shot.pre_roll;
      keyLocationAt(doc, actor.id, [from - 1, from, shot.frame_end, shot.frame_end + 1]);
      shiftLocation(doc, actor.id, from, shot.frame_end, [dir[0] * step, dir[1] * step]);
    }
  }
}

/**
 * Keeps each that rises from a seat (closeSits: `risen`) from standing up into another of its shot's cast: where its
 * chest ends the shot nearer another's than CLASP_BENT_SHARE of their mean height (as a hand held out is taken with
 * the elbows bent: stepToSeated), it stands up that much further back from them as it rises, as far as its body stays
 * in no piece, and the other, standing still in the shot, steps back the rest as it rises. A step in measures where
 * one seated stands up by its feet at the offer, and the rise stands it over them as they lie later in the shot (the
 * hiking film's round 41's blocking restaged, C2·S6: Sammy seated on the root from C2·S5, up 0.23 m from Rosie,
 * their bodies merged). Returns the warnings.
 */
export function keepRisenApart(
  doc: SceneDoc,
  b: BriefBlocking,
  r: RideoImportResult,
  risen: readonly Risen[],
): string[] {
  const warnings: string[] = [];
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const shots = new Map(r.shots.map((s) => [s.rideo_shot, s]));
  // their heights on their feet
  const tall = (id: string, sub: DeskSubject) => {
    const h = Number(doc.getObject(id)?.custom_props?.[DESK_PROPS.heightM]);
    return Number.isFinite(h) && h > 0 ? h : sub.height;
  };
  for (const up of risen) {
    const shot = shots.get(up.shot);
    const marks = b.shots[up.shot];
    if (!shot || !marks) continue;
    for (const [castId, m] of Object.entries(marks)) {
      const other = actors.get(castId);
      if (!other || other.id === up.id) continue;
      const scene = new DeskScene(doc, { physics: false });
      const at = shot.frame_end;
      const me = scene.subject(up.id, at);
      const o = scene.subject(other.id, at);
      if (!me || !o || me.hidden || o.hidden) continue;
      const dx = me.chest[0] - o.chest[0];
      const dy = me.chest[1] - o.chest[1];
      const d = Math.hypot(dx, dy);
      const want = (CLASP_BENT_SHARE * (tall(up.id, me) + tall(other.id, o))) / 2;
      if (d >= want - CONTACT_TOLERANCE_M) continue;
      // straight back from the other (as it faces, on one spot with it)
      const dir: [number, number] = d > 1e-6 ? [dx / d, dy / d] : [-me.facing[0], -me.facing[1]];
      const rays = scene.solidRays(at);
      const holder = (id: string) => (owner: string) =>
        (scene.objects.get(owner)?.constraints ?? []).some((c) => c.type === 'CHILD_OF' && c.target === id);
      const clearBy = (id: string, sub: DeskSubject, sign: number, most: number) => {
        let k = most;
        while (
          k > CONTACT_TOLERANCE_M &&
          bodyInside(rays, shifted(sub, sign * dir[0] * k, sign * dir[1] * k), holder(id))
        )
          k -= 0.05;
        return k > CONTACT_TOLERANCE_M ? k : 0;
      };
      const mine = clearBy(up.id, me, 1, want - d);
      const theirs = m.toX === null || m.toZ === null ? clearBy(other.id, o, -1, want - d - mine) : 0;
      if (mine) shiftLocation(doc, up.id, up.from, shot.frame_end, [dir[0] * mine, dir[1] * mine], up.to);
      if (theirs) {
        keyLocationAt(doc, other.id, [up.from, shot.frame_end]);
        shiftLocation(doc, other.id, up.from, shot.frame_end, [-dir[0] * theirs, -dir[1] * theirs], up.to);
      }
      if (want - d - mine - theirs > 0.05)
        warnings.push(
          `${scene.name(up.id)} stands up in ${shot.name} ${(d + mine + theirs).toFixed(2)} m from ${scene.name(other.id)}: ` +
            'a piece keeps them closer than a clasp with bent elbows',
        );
    }
  }
  return warnings;
}

/** How far off its facing (degrees) a sitter's hips may be for another to face them (closeSits' followers). */
const FOLLOW_DEG = 25;

/** The actors of the cast of `marks` but `castId` that do not walk in its shot, with their beats there. */
function standing(
  marks: BriefBlocking['shots'][string],
  castId: string,
  actors: Map<string, { id: string }>,
): { id: string; beats: BriefBlocking['shots'][string][string]['beats'] }[] {
  return Object.entries(marks).flatMap(([other, om]) => {
    const a = actors.get(other);
    return other !== castId && !(om.toX !== null && om.toZ !== null) && a
      ? [{ id: a.id, beats: om.beats }]
      : [];
  });
}

/**
 * Turns actor `id`'s headings keyed over frames [from, to] that face `was` (within FOLLOW_DEG, from where it is
 * then) to face where `now` has it at their frame instead.
 */
function follow(
  doc: SceneDoc,
  id: string,
  from: number,
  to: number,
  was: readonly [number, number],
  now: (frame: number) => readonly [number, number],
): void {
  const key = fcurveKey({ target_type: 'object', target_id: id, path: 'rotation_euler', index: 2 });
  const fc = doc.getFCurve(key);
  if (!fc) return;
  const wrap = (x: number) => Math.atan2(Math.sin(x), Math.cos(x));
  doc.setFCurve({
    ...fc,
    keyframes: fc.keyframes.map((k) => {
      if (k.frame < from - 1e-6 || k.frame > to + 1e-6) return k;
      const o = new FrameState(doc, k.frame).get<ObjectData>('object', id);
      if (!o) return k;
      const toward = (p: readonly [number, number]) =>
        Math.atan2(p[1] - o.location[1]!, p[0] - o.location[0]!);
      // its front is its −Y: it faces k.value − 90°
      if (Math.abs(wrap(toward(was) - (k.value - Math.PI / 2))) > rad(FOLLOW_DEG)) return k;
      return { ...k, value: k.value + wrap(toward(now(k.frame)) - toward(was)) };
    }),
  });
}

/** Keys object `id`'s heading (rotation_euler z) where it is at each of `frames` (so a later turn can grow between them). */
function keyRotationAt(doc: SceneDoc, id: string, frames: readonly number[]): void {
  const w = new KeyWriter();
  for (const f of frames) {
    const o = new FrameState(doc, f).get<ObjectData>('object', id);
    if (o) w.key(id, 'rotation_euler', 2, f, o.rotation_euler[2]!);
  }
  w.commit(doc);
}

/** A subject's body points moved by (dx, dy) on the floor. */
function shifted(sub: DeskSubject, dx: number, dy: number): DeskSubject {
  const by = (p: Readonly<Vec3>): Vec3 => [p[0] + dx, p[1] + dy, p[2]];
  return { ...sub, feet: by(sub.feet), chest: by(sub.chest), head: by(sub.head), eyes: by(sub.eyes) };
}

/** How much further than the first free spot freeMarks moves a mark (m): half a body's width. */
const FREE_CLEARANCE_M = 0.25;

/** The distances (m) round a mark that freeMarks looks for a free spot at, nearest first. */
const FREE_RINGS_M = [0.2, 0.35, 0.5, 0.7, 0.9, 1.2] as const;

/** Two who walk the same walk to within this (m, each way along the floor) walk together (freeMarks). */
const PAIR_WALK_SAME_M = 0.3;
/** How near each other two who walk together start (m, mark to mark) for freeMarks to move them together. */
const PAIR_WALK_NEAR_M = 1.5;

/** Whether marks `a` and `b` walk together: both walk, the same walk (PAIR_WALK_SAME_M), from near (PAIR_WALK_NEAR_M). */
function walkTogether(
  a: BriefBlocking['shots'][string][string],
  b: BriefBlocking['shots'][string][string],
): boolean {
  if (a.toX === null || a.toZ === null || b.toX === null || b.toZ === null) return false;
  return (
    Math.abs(a.toX - a.x - (b.toX - b.x)) <= PAIR_WALK_SAME_M &&
    Math.abs(a.toZ - a.z - (b.toZ - b.z)) <= PAIR_WALK_SAME_M &&
    Math.hypot(a.x - b.x, a.z - b.z) <= PAIR_WALK_NEAR_M
  );
}

/** Moves each actor whose body is in a piece at a shot's first frame to the nearest free spot (see above). */
export function freeMarks(doc: SceneDoc, b: BriefBlocking, r: RideoImportResult): string[] {
  const warnings: string[] = [];
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  for (const shot of r.shots) {
    const marks = b.shots[shot.rideo_shot];
    if (!marks) continue;
    // moved with another already
    const done = new Set<string>();
    for (const castId of Object.keys(marks)) {
      if (done.has(castId)) continue;
      const scene = new DeskScene(doc, { physics: false });
      const rays = scene.solidRays(shot.frame_start);
      // a member's body at the shot's first frame: what it is in when moved by (dx, dy) on the floor
      const bodyOf = (id: string) => {
        const actor = actors.get(id);
        const sub = actor && scene.subject(actor.id, shot.frame_start);
        if (!actor || !sub) return null;
        const holds = (owner: string) =>
          (scene.objects.get(owner)?.constraints ?? []).some(
            (c) => c.type === 'CHILD_OF' && c.target === actor.id,
          );
        // a sitter's seat is not what it is in (stand.ts BodySeat), moved with it
        const seat = scene.seat(actor.id, shot.frame_start);
        const inAt = (dx: number, dy: number) =>
          bodyInside(
            rays,
            shifted(sub, dx, dy),
            holds,
            seat && { ...seat, hips: [seat.hips[0] + dx, seat.hips[1] + dy, seat.hips[2]] as Vec3 },
          );
        return { castId: id, actor, inAt };
      };
      const own = bodyOf(castId);
      if (!own) continue;
      const inside = own.inAt(0, 0);
      if (!inside) continue;
      // the nearest move (FREE_RINGS_M, eight directions) that frees all of `who`, a body's width further when that
      // frees them too (the test reads its middle line)
      const freeFor = (who: readonly NonNullable<ReturnType<typeof bodyOf>>[]): [number, number] | null => {
        const free = (d: readonly [number, number]) => who.every((x) => !x.inAt(d[0], d[1]));
        for (const ring of FREE_RINGS_M)
          for (let k = 0; k < 8; k++) {
            const a = (k * Math.PI) / 4;
            const d: [number, number] = [Math.cos(a) * ring, Math.sin(a) * ring];
            if (!free(d)) continue;
            const clear: [number, number] = [
              (d[0] * (ring + FREE_CLEARANCE_M)) / ring,
              (d[1] * (ring + FREE_CLEARANCE_M)) / ring,
            ];
            return free(clear) ? clear : d;
          }
        return null;
      };
      // those who walk with it move with it, their walk keeping them as far apart as blocked (the hiking film's
      // round 64, C2·S7: Rosie and Sammy walking abreast, 0.6 m apart, Rosie marked in the trail pine moved out of
      // it alone, 1 m apart: "The payoff is not side by side — Sammy still leads by 2.6 body-widths"); alone when no
      // move frees them all
      const partners = Object.entries(marks).flatMap(([id, m]) => {
        if (id === castId || done.has(id) || !walkTogether(marks[castId]!, m)) return [];
        const x = bodyOf(id);
        return x ? [x] : [];
      });
      const together = partners.length ? freeFor([own, ...partners]) : null;
      const moved = together ?? freeFor([own]);
      if (!moved) {
        warnings.push(
          `${own.actor.name} stands inside ${inside.label} in ${shot.name}, with no free spot near`,
        );
        continue;
      }
      for (const x of together ? [own, ...partners] : [own]) {
        shiftLocation(doc, x.actor.id, shot.frame_start - shot.pre_roll, shot.frame_end, moved);
        done.add(x.castId);
      }
    }
  }
  return warnings;
}

/** A humanoid's legs, hip to toe, each side: each bone's head to the next's (freeLegs' segments). */
const LEG_CHAINS = [
  ['thigh.L', 'shin.L', 'foot.L', 'toe.L'],
  ['thigh.R', 'shin.R', 'foot.R', 'toe.R'],
] as const;
/** How far over the floor it stands on (m) a face a leg crosses counts: lower, it is that floor. */
const LEG_FLOOR_M = 0.03;
/** The points of LEG_CHAINS, each side, joined across for legsCross: the knees (the shins' heads) and the ankles. */
const BETWEEN_LEGS = [1, 2] as const;
/** The turns (degrees) round what it holds or falls against freeLegs swings one in contact with it, least first. */
const LEGS_SWING_DEG = [10, 20, 30, 40, 50, 60] as const;
/** How far (m) freeLegs moves one in contact with nothing, nearest first, in 16 directions. */
const LEGS_RINGS_M = [0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5] as const;
/** How far ahead of its chest (m) freeLegs looks for what one holds or falls against: a trip's reach. */
const LEGS_CONTACT_M = 1.5;
/** Frames after its beat a pose is in (beats.ts BLEND_FRAMES). */
const LEGS_IN_FRAMES = 6;
/** Frames over which a walk swung round what it falls against bends to the swing, up to where its legs first cross. */
const LEGS_BEND_FRAMES = 12;

/** The world points of actor `id`'s legs at a frame (LEG_CHAINS), or null: not a humanoid's. */
function legPoints(fs: FrameState, id: string): Vec3[][] | null {
  const out: Vec3[][] = [];
  for (const chain of LEG_CHAINS) {
    const pts: Vec3[] = [];
    for (const n of chain) {
      const m = fs.boneMatrix(id, n)?.matrix;
      if (!m) return null;
      pts.push([m[12]!, m[13]!, m[14]!]);
    }
    out.push(pts);
  }
  return out;
}

/**
 * Actor `id`'s legs at frame `f` as freeLegs reads them (legPoints), over the floor it stands on (its origin's height,
 * its `pivot`), what they may cross left out (`holds`, and what it or a foot stands on: a footbridge's deck, stand.ts
 * standTop), or null: not a humanoid's.
 */
function legsAt(doc: SceneDoc, scene: DeskScene, id: string, f: number, holds: (owner: string) => boolean) {
  const fs = new FrameState(doc, f);
  const legs = legPoints(fs, id);
  const sub = scene.subject(id, f);
  const world = fs.world(id);
  if (!legs || !sub || !world) return null;
  const rays = scene.solidRays(f);
  const on = new Set<string>();
  for (const p of [sub.feet, ...legs.map((pts) => pts[2]!)]) {
    const t = standTop(rays, p[0], p[1], holds);
    if (t) on.add(t.owner);
  }
  const pivot: Vec3 = [world[12]!, world[13]!, world[14]!];
  return { legs, sub, floor: world[14]!, pivot, skip: (owner: string) => holds(owner) || on.has(owner) };
}

/**
 * Point `p` of a body standing on `pivot`, leant forward `lean` (radians) toward floor direction `dir` about it (as
 * leanIn leans it), then moved `by` along the floor.
 */
function leant(
  p: Readonly<Vec3>,
  pivot: Readonly<Vec3>,
  dir: Readonly<Vec3>,
  lean: number,
  by: readonly [number, number],
): Vec3 {
  const r: Vec3 = [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]];
  const a = r[0] * dir[0] + r[1] * dir[1];
  const u = r[2];
  const a2 = a * Math.cos(lean) + u * Math.sin(lean);
  const u2 = u * Math.cos(lean) - a * Math.sin(lean);
  return [p[0] + dir[0] * (a2 - a) + by[0], p[1] + dir[1] * (a2 - a) + by[1], pivot[2] + u2];
}

/**
 * The piece whose surface legs (legPoints) cross over `floor` (LEG_FLOOR_M), or null: a root's ridge through the shins;
 * or the line between the knees or the ankles does, a root a hand wide between them (the hiking film's round 55, C2·S1
 * and S2: along Sammy's walk to the pine he tripped into, over his knees, "the root passes under Sammy's hips").
 */
function legsCross(
  rays: SolidRays,
  legs: readonly (readonly Readonly<Vec3>[])[],
  floor: number,
  skip: (owner: string) => boolean,
): { owner: string; label: string } | null {
  const [l, r] = legs;
  const between = l && r ? BETWEEN_LEGS.map((k) => [l[k]!, r[k]!]) : [];
  for (const pts of [...legs, ...between])
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const len = Math.hypot(d[0], d[1], d[2]);
      if (len < 1e-6) continue;
      const hit = rays.rc
        .castAll([a[0], a[1], a[2]], [d[0] / len, d[1] / len, d[2] / len], len, 4, {
          skip: (t) => {
            const own = rays.owners.get(t.id);
            return !own || skip(own.owner);
          },
        })
        .find((h) => h.point[2] > floor + LEG_FLOOR_M);
      const own = hit && rays.owners.get(hit.target.id);
      if (own) return own;
    }
  return null;
}

/** A move freeLegs makes: swung `turn` (radians) round `center`, or moved `by` along the floor. */
type LegsMove = { center: [number, number]; turn: number } | { by: [number, number] };

/** Point `p` moved by `mv`, a share `s` of it. */
function movedBy(p: Readonly<Vec3>, mv: LegsMove, s: number): Vec3 {
  if ('by' in mv) return [p[0] + mv.by[0] * s, p[1] + mv.by[1] * s, p[2]];
  const t = mv.turn * s;
  const x = p[0] - mv.center[0];
  const y = p[1] - mv.center[1];
  return [
    mv.center[0] + x * Math.cos(t) - y * Math.sin(t),
    mv.center[1] + x * Math.sin(t) + y * Math.cos(t),
    p[2],
  ];
}

/** Whether mark `m` holds or falls against something (a hug; a stumble, its last pose, at a thing: closeTrips). */
function inContact(
  m: BriefBlocking['shots'][string][string],
  marks: BriefBlocking['shots'][string],
  actors: ReadonlyMap<string, unknown>,
): boolean {
  const posed = [...m.beats].filter((x) => x.pose).sort((x, y) => x.atSec - y.atSec);
  const last = posed.at(-1);
  const looks = last?.faceTo ?? last?.lookAt;
  return (
    m.pose === 'hug' ||
    posed.some((x) => x.pose === 'hug') ||
    (m.pose === 'stumble' && !last) ||
    (last?.pose === 'stumble' && !!looks && !marks[looks] && !actors.has(looks))
  );
}

/**
 * Moves each actor of blocking `b` whose legs cross a piece where it stands in its shot off it (see the module
 * comment: freeLegs); returns the warnings.
 */
export function freeLegs(doc: SceneDoc, b: BriefBlocking, r: RideoImportResult): string[] {
  const warnings: string[] = [];
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const shots = new Map(r.shots.map((s) => [s.rideo_shot, s]));
  const fps = Math.max(1, r.settings.fps);
  // how each was moved, to the end of its shot, from its mark there: the next shot's move from the same mark
  const kept = new Map<string, { mv: LegsMove; end: number; mark: [number, number] }>();
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const shot = shots.get(shotId);
    if (!shot) continue;
    // moved with another who walks with them, in this shot
    const done = new Set<string>();
    for (const [castId, m] of Object.entries(marks)) {
      const actor = actors.get(castId);
      if (!actor || done.has(castId)) continue;
      const before = kept.get(actor.id);
      kept.delete(actor.id);
      // a sit's feet are its seat's (closeSits)
      if (m.pose === 'sit' || m.beats.some((x) => x.pose === 'sit')) continue;
      const carried =
        !!before &&
        before.end + 1 >= shot.frame_start - shot.pre_roll &&
        Math.hypot(before.mark[0] - m.x, before.mark[1] - m.z) < 0.05;
      const scene = new DeskScene(doc, { physics: false });
      const holds = (owner: string) =>
        (scene.objects.get(owner)?.constraints ?? []).some(
          (c) => c.type === 'CHILD_OF' && c.target === actor.id,
        );
      // where it stands in the shot: its first, middle and last frames and each beat's once in, not seated
      const last = shot.frame_end - 1;
      const looksOf = (id: string, mark: typeof m, own: (owner: string) => boolean) =>
        [
          ...new Set([
            shot.frame_start,
            Math.round((shot.frame_start + shot.frame_end) / 2),
            last,
            ...mark.beats.map((x) =>
              Math.min(last, shot.frame_start + Math.round(x.atSec * fps) + LEGS_IN_FRAMES),
            ),
          ]),
        ]
          .filter((f) => f >= shot.frame_start && f <= last)
          .sort((x, y) => x - y)
          .flatMap((f) => {
            const l = scene.seat(id, f) ? null : legsAt(doc, scene, id, f, own);
            return l ? [{ f, ...l }] : [];
          });
      const looks = looksOf(actor.id, m, holds);
      if (!looks.length) continue;
      const crossed = looks.flatMap((l) => {
        const own = legsCross(scene.solidRays(l.f), l.legs, l.floor, l.skip);
        return own ? [{ ...l, own }] : [];
      });
      if (!crossed.length && !carried) continue;
      // a walk swung round what it falls against bends toward it by a share growing to where its legs first cross
      const from = shot.frame_start - shot.pre_roll;
      const walks = m.toX !== null && m.toZ !== null;
      const first = crossed[0]?.f ?? shot.frame_start;
      const clearsFor = (
        at: typeof looks,
        own: (owner: string) => boolean,
        mv: LegsMove,
        share: (f: number) => number,
      ) =>
        at.every((l) => {
          const s = share(l.f);
          const rays = scene.solidRays(l.f);
          const legs = l.legs.map((pts) => pts.map((p) => movedBy(p, mv, s)));
          const body = {
            feet: movedBy(l.sub.feet, mv, s),
            chest: movedBy(l.sub.chest, mv, s),
            head: movedBy(l.sub.head, mv, s),
          };
          return !legsCross(rays, legs, l.floor, l.skip) && !bodyInside(rays, body, own);
        });
      const clears = (mv: LegsMove, share: (f: number) => number) => clearsFor(looks, holds, mv, share);
      const whole = () => 1;
      // those who walk with it, when it walks holding nothing: on their feet, holding nothing, not moved yet
      const partners =
        walks && !carried && !inContact(m, marks, actors)
          ? Object.entries(marks).flatMap(([id, x]) => {
              const a = actors.get(id);
              if (id === castId || !a || done.has(id) || !walkTogether(m, x) || inContact(x, marks, actors))
                return [];
              if (x.pose === 'sit' || x.beats.some((y) => y.pose === 'sit')) return [];
              // nor one carrying on its own move from the shot before, from the same mark
              const was = kept.get(a.id);
              if (
                was &&
                was.end + 1 >= shot.frame_start - shot.pre_roll &&
                Math.hypot(was.mark[0] - x.x, was.mark[1] - x.z) < 0.05
              )
                return [];
              const own = (owner: string) =>
                (scene.objects.get(owner)?.constraints ?? []).some(
                  (c) => c.type === 'CHILD_OF' && c.target === a.id,
                );
              const at = looksOf(a.id, x, own);
              return at.length ? [{ castId: id, actor: a, m: x, looks: at, holds: own }] : [];
            })
          : [];
      const bend = Math.max(from, first - LEGS_BEND_FRAMES);
      const growing = (f: number) => Math.min(1, Math.max(0, (f - bend) / Math.max(1, first - bend)));
      let found: { mv: LegsMove; share: (f: number) => number } | null = null;
      // those who walk with it moved with it (along the floor: holding nothing, none of them is swung)
      let movedWith: typeof partners = [];
      // carried on from the shot before from the same mark: as it was moved there
      if (carried && clears(before!.mv, whole)) found = { mv: before!.mv, share: whole };
      if (!found && crossed.length) {
        // holding or falling against a thing: swung round it, facing it still (the least swing; to the audience's side
        // on a tie); else moved along the floor (the nearest, to the audience's side)
        const at = crossed[crossed.length - 1]!;
        let center: [number, number] | null = null;
        if (inContact(m, marks, actors)) {
          const rays = scene.solidRays(at.f);
          const hit = rays.rc.cast(at.sub.chest, [at.sub.facing[0], at.sub.facing[1], 0], LEGS_CONTACT_M, {
            skip: (t) => {
              const own = rays.owners.get(t.id);
              return !own || holds(own.owner);
            },
          });
          const own = hit && rays.owners.get(hit.target.id);
          const box = own ? scene.bounds(own.owner, at.f) : null;
          if (box) center = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2];
        }
        const share = walks ? growing : whole;
        // the knees, ankles and toes its shot's camera does not see (behind the root it stood in): fewest first
        const hiddenOf = (at: typeof looks, mv: LegsMove, sh: (f: number) => number) =>
          at.reduce((n, l) => {
            const cam = scene.camera(shot.camera, l.f);
            if (!cam) return n;
            const rays = scene.solidRays(l.f);
            const pts = l.legs.flatMap((pts) => pts.slice(1)).map((p) => movedBy(p, mv, sh(l.f)));
            return n + pts.filter((p) => hiddenBehind(rays, cam.position, [p], l.skip)).length;
          }, 0);
        // with those who walk with it (the same walk, from near its mark: two abreast), on their feet and holding
        // nothing, when it walks holding nothing itself: their moves cleared and their hidden points counted too; alone
        // when no move clears them all
        let group: typeof partners = [];
        const hidden = (mv: LegsMove, sh: (f: number) => number) =>
          hiddenOf(looks, mv, sh) + group.reduce((n, x) => n + hiddenOf(x.looks, mv, whole), 0);
        type Way = { mv: LegsMove; share: (f: number) => number; cost: number };
        const swings: Way[] = center
          ? LEGS_SWING_DEG.flatMap((deg) => [rad(deg), -rad(deg)]).map((turn) => ({
              mv: { center: center!, turn },
              share,
              cost: Math.abs(turn),
            }))
          : [];
        const moves: Way[] = LEGS_RINGS_M.flatMap((ring) =>
          Array.from({ length: 16 }, (_, k) => ({
            mv: {
              by: [ring * Math.cos((k * Math.PI) / 8), ring * Math.sin((k * Math.PI) / 8)],
            } as LegsMove,
            share: whole,
            cost: ring,
          })),
        );
        for (const g of partners.length ? [partners, []] : [[]]) {
          group = g;
          // swung first; moved when no swing clears (legs in what it holds itself: it stands too close)
          for (const ways of [swings, moves]) {
            let best: { n: number; cost: number; y: number } | null = null;
            for (const w of ways) {
              if (!clears(w.mv, w.share)) continue;
              if (!group.every((x) => clearsFor(x.looks, x.holds, w.mv, whole))) continue;
              const n = hidden(w.mv, w.share);
              const y = movedBy(at.sub.feet, w.mv, 1)[1];
              if (
                !best ||
                n < best.n ||
                (n === best.n &&
                  (w.cost < best.cost - 1e-9 || (Math.abs(w.cost - best.cost) < 1e-9 && y < best.y)))
              ) {
                best = { n, cost: w.cost, y };
                found = { mv: w.mv, share: w.share };
              }
            }
            if (found) break;
          }
          if (found) {
            movedWith = group;
            break;
          }
        }
      }
      if (!found) {
        if (crossed.length)
          warnings.push(
            `${actor.name}'s legs are in ${crossed[0]!.own.label} in ${shot.name}, with no free spot near`,
          );
        continue;
      }
      const { mv, share } = found;
      // keys where it starts and comes in, so the move grows between them; not a shot's first frame it carries on
      // from the shot before into (no pre-roll: its keys there are that shot's)
      const keys = [
        ...(from > shot.frame_start || shot.pre_roll > 0 ? [from] : []),
        ...(share === growing ? [bend, first] : []),
        shot.frame_end,
      ];
      keyLocationAt(doc, actor.id, keys);
      if ('center' in mv) {
        keyRotationAt(doc, actor.id, keys);
        swingKeys(doc, actor.id, from, shot.frame_end, mv.center, (f) => mv.turn * share(f));
        shiftKeys(doc, actor.id, 'rotation_euler', 2, from, shot.frame_end, (f) => mv.turn * share(f));
      } else
        for (const i of [0, 1] as const)
          shiftKeys(doc, actor.id, 'location', i, from, shot.frame_end, (f) => mv.by[i] * share(f));
      const end = m.toX !== null && m.toZ !== null ? [m.toX, m.toZ] : [m.x, m.z];
      kept.set(actor.id, { mv, end: shot.frame_end, mark: [end[0]!, end[1]!] });
      for (const x of movedWith) {
        if (!('by' in mv)) break;
        keyLocationAt(doc, x.actor.id, [
          ...(from > shot.frame_start || shot.pre_roll > 0 ? [from] : []),
          shot.frame_end,
        ]);
        for (const i of [0, 1] as const)
          shiftKeys(doc, x.actor.id, 'location', i, from, shot.frame_end, () => mv.by[i]);
        const to = x.m.toX !== null && x.m.toZ !== null ? [x.m.toX, x.m.toZ] : [x.m.x, x.m.z];
        kept.delete(x.actor.id);
        kept.set(x.actor.id, { mv, end: shot.frame_end, mark: [to[0]!, to[1]!] });
        done.add(x.castId);
      }
    }
  }
  return warnings;
}

/** Swings object `id`'s location keys over frames [from, to] round `center` by `turn(frame)` (radians). */
function swingKeys(
  doc: SceneDoc,
  id: string,
  from: number,
  to: number,
  center: readonly [number, number],
  turn: (frame: number) => number,
): void {
  const key = (index: number) => fcurveKey({ target_type: 'object', target_id: id, path: 'location', index });
  const fx = doc.getFCurve(key(0));
  const fy = doc.getFCurve(key(1));
  if (!fx || !fy) return;
  const at = (fc: NonNullable<typeof fx>, f: number) => evaluateFCurve(fc, f) ?? 0;
  const swung = (x: number, y: number, f: number): [number, number] => {
    const t = turn(f);
    const dx = x - center[0];
    const dy = y - center[1];
    return [center[0] + dx * Math.cos(t) - dy * Math.sin(t), center[1] + dx * Math.sin(t) + dy * Math.cos(t)];
  };
  const inside = (f: number) => f >= from - 1e-6 && f <= to + 1e-6;
  const nx = fx.keyframes.map((k) =>
    inside(k.frame) ? { ...k, value: swung(k.value, at(fy, k.frame), k.frame)[0] } : k,
  );
  const ny = fy.keyframes.map((k) =>
    inside(k.frame) ? { ...k, value: swung(at(fx, k.frame), k.value, k.frame)[1] } : k,
  );
  doc.setFCurve({ ...fx, keyframes: nx });
  doc.setFCurve({ ...fy, keyframes: ny });
}
