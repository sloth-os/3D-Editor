import type { SceneDoc } from '../../doc/scene-doc';
import { fcurveKey } from '../../doc/scene-doc';
import type { ObjectData } from '../../doc/types';
import { FrameState } from '../../eval/frame-state';
import type { Vec3 } from '../../math/types';
import { KeyWriter } from '../characters/keys';
import { DeskScene, type DeskSubject } from '../layout';
import { bodyInside } from '../stand';
import type { RideoImportResult } from '../rideo/import';
import type { BriefBlocking } from './blocking';
import { beatTargets } from './beats';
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
 * arms and a clear gap to the bark"). Nothing within reach is a warning; a hug that walks is left alone.
 *
 * closeTrips: a host's trips land on what they fall against (a beat posed `stumble`, the last of its shot's
 * poses, looking at a set piece or a prop). Its hands thrown out (TRIP_IN_FRAMES after the beat) find the first
 * surface ahead within TRIP_REACH_M (with nothing there, what it looks at brought straight ahead of its chest by
 * moving it aside, TRIP_ASIDE_MAX_M at most: it is not turned to it, its back to the audience), and the actor is
 * moved along its facing until its chest is a body's depth from it, braced as a hug is (its hands on it: reach.ts;
 * the chest meeting nothing, until the nearer hand meets it), no further than its body stays out of every piece,
 * what that keeps it short of leant in from its feet from the trip on (TRIP_LEAN_MAX_DEG at most): a walk to the
 * trip by a share growing from the shot's start to the trip (its path bent toward what it falls against), one
 * standing for its whole shot (the hiking film's round 22: "the trip never lands on the trunk", Sammy's hands
 * thrown out a body's width short of the pine, a quarter of a metre off his path; round 24: "a clear gap between
 * his chest and the bark"). Nothing within reach is a warning.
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
 * freeMarks: an actor whose body is in a piece at a shot's first frame (stand.ts bodyInside: a mark in a
 * gravel bank, a root, a rock) moves to the nearest spot where it is not, FREE_RINGS_M round its mark
 * in eight directions, for the whole shot (a walk with it); none within reach is a warning.
 */

/** How far in front of the middle of the chest the body's front is, per metre of height. */
const CHEST_DEPTH = 0.09;
/** How far ahead of the chest a hug looks for what it hugs (m). */
const HUG_REACH_M = 1.2;
/** A hug this close to its contact already (m) is not moved. */
const CONTACT_TOLERANCE_M = 0.02;
/** The most a hugger its feet cannot bring to what it hugs leans in from them (degrees). */
const HUG_LEAN_MAX_DEG = 20;

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Moves each `hug` mark of blocking `b` to touch what is in front of it (see above); returns the warnings. */
export function closeHugs(doc: SceneDoc, b: BriefBlocking, r: RideoImportResult): string[] {
  const warnings: string[] = [];
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const shots = new Map(r.shots.map((s) => [s.rideo_shot, s]));
  const fps = Math.max(1, r.settings.fps);
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const shot = shots.get(shotId);
    if (!shot) continue;
    for (const [castId, m] of Object.entries(marks)) {
      if (m.toX !== null && m.toZ !== null) continue;
      // when it hugs: from the shot's first frame, else from its first beat posed so (turned by then: beats.ts)
      const beat = [...m.beats].sort((x, y) => x.atSec - y.atSec).find((x) => x.pose === 'hug');
      if (m.pose !== 'hug' && !beat) continue;
      const at =
        m.pose === 'hug'
          ? shot.frame_start
          : Math.min(shot.frame_end, shot.frame_start + Math.round(beat!.atSec * fps));
      const actor = actors.get(castId);
      if (!actor) continue;
      const scene = new DeskScene(doc, { physics: false });
      const sub = scene.subject(actor.id, at);
      if (!sub) continue;
      const rays = scene.solidRays(at);
      const holds = (owner: string) =>
        (scene.objects.get(owner)?.constraints ?? []).some(
          (c) => c.type === 'CHILD_OF' && c.target === actor.id,
        );
      const dir: Vec3 = [sub.facing[0], sub.facing[1], 0];
      const hit = rays.rc.cast(sub.chest, dir, HUG_REACH_M, {
        skip: (t) => {
          const own = rays.owners.get(t.id);
          return !own || holds(own.owner);
        },
      });
      if (!hit) {
        warnings.push(`${actor.name} hugs nothing within reach in ${shot.name}`);
        continue;
      }
      const want = hit.distance - CHEST_DEPTH * sub.height;
      let move = want;
      // no further than its body stays out of every piece (a root at the trunk's foot)
      while (
        move > CONTACT_TOLERANCE_M &&
        bodyInside(rays, shifted(sub, dir[0] * move, dir[1] * move), holds)
      )
        move -= 0.05;
      const from = shot.frame_start - shot.pre_roll;
      if (Math.abs(move) > CONTACT_TOLERANCE_M)
        shiftLocation(doc, actor.id, from, shot.frame_end, [dir[0] * move, dir[1] * move]);
      // what its feet could not step it leans in from them (HUG_LEAN_MAX_DEG at most)
      const short = want - Math.max(0, move);
      const up = sub.chest[2] - sub.feet[2];
      if (short > CONTACT_TOLERANCE_M && up > 0.1)
        leanIn(
          doc,
          actor.id,
          from,
          shot.frame_end,
          Math.min(rad(HUG_LEAN_MAX_DEG), Math.asin(Math.min(1, short / up))),
        );
    }
  }
  return warnings;
}

/**
 * Leans actor `id` forward by `lean` (radians, about its feet: its own left–right axis, rotation_euler x) over
 * frames [from, to], as it stands outside them.
 */
function leanIn(doc: SceneDoc, id: string, from: number, to: number, lean: number): void {
  const at = (f: number) => new FrameState(doc, f).get<ObjectData>('object', id)?.rotation_euler[0] ?? 0;
  const before = at(from - 1);
  const after = at(to + 1);
  const w = new KeyWriter();
  w.key(id, 'rotation_euler', 0, from - 1, before, 'CONSTANT');
  w.key(id, 'rotation_euler', 0, from, before + lean, 'CONSTANT');
  w.key(id, 'rotation_euler', 0, to, before + lean, 'CONSTANT');
  w.key(id, 'rotation_euler', 0, to + 1, after, 'CONSTANT');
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

/**
 * Lands each trip of blocking `b` on what it falls against (see the module comment: closeTrips); returns the
 * warnings.
 */
export function closeTrips(doc: SceneDoc, b: BriefBlocking, r: RideoImportResult): string[] {
  const warnings: string[] = [];
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const shots = new Map(r.shots.map((s) => [s.rideo_shot, s]));
  const fps = Math.max(1, r.settings.fps);
  const objectOf = beatTargets(r);
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const shot = shots.get(shotId);
    if (!shot) continue;
    for (const [castId, m] of Object.entries(marks)) {
      // its last pose a stumble, held to the shot's end, looking at what is not one of the cast
      const trip = [...m.beats]
        .filter((x) => x.pose)
        .sort((x, y) => x.atSec - y.atSec)
        .at(-1);
      const looks = trip?.faceTo ?? trip?.lookAt;
      if (!trip || trip.pose !== 'stumble' || !looks || marks[looks] || actors.has(looks)) continue;
      const actor = actors.get(castId);
      const target = objectOf(looks);
      if (!actor || !target || doc.getObject(target)?.custom_props?.[DESK_PROPS.role] === 'actor') continue;
      const frame = Math.min(shot.frame_end, shot.frame_start + Math.round(trip.atSec * fps));
      const at = Math.min(shot.frame_end, frame + TRIP_IN_FRAMES);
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
      const want = chest ? chest.distance - CHEST_DEPTH * sub.height : near - TRIP_HAND_OFF_M;
      let move = want;
      const by = (k: number): [number, number] => [side[0] + dir[0] * k, side[1] + dir[1] * k];
      while (move > -TRIP_REACH_M && bodyInside(rays, shifted(sub, ...by(move)), holds)) move -= 0.05;
      // what that keeps its chest short of, leant in from its feet from the trip on (TRIP_LEAN_MAX_DEG at most)
      const short = chest ? want - Math.max(0, move) : 0;
      const up = sub.chest[2] - sub.feet[2];
      if (short > CONTACT_TOLERANCE_M && up > 0.1)
        leanIn(
          doc,
          actor.id,
          frame,
          shot.frame_end,
          Math.min(rad(TRIP_LEAN_MAX_DEG), Math.asin(Math.min(1, short / up))),
        );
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

/**
 * Seats each `sit` of blocking `b` on what is under it (see the module comment: closeSits); returns the warnings.
 */
export function closeSits(doc: SceneDoc, b: BriefBlocking, r: RideoImportResult): string[] {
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
      // the top of what is under (x, y), from a metre over where the body rests
      const top = (x: number, y: number): number | null => {
        const hit = rays.rc.cast([x, y, rest + 1], [0, 0, -1], 1 + SEAT_RAISE_MAX_M + rest - floor, {
          skip: (t) => {
            const own = rays.owners.get(t.id);
            return !own || holds(own.owner);
          },
        });
        return hit ? rest + 1 - hit.distance : null;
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
        continue;
      }
      const { d, turn } = found;
      const [ox, oy] = turned(hx, hy, turn);
      const seated: [number, number] = [mark[0] + ox + d[0], mark[1] + oy + d[1]];
      if (!up) kept.set(actor.id, { hips: seated, heading: heading + turn, end: shot.frame_end });
      if (!turn && Math.hypot(d[0], d[1], d[2]) <= CONTACT_TOLERANCE_M) continue;
      // a seat further off or turned to is the sit's alone: rising from it, it stands up over its feet (where they
      // rested, clear of what it sat on), facing as its blocking has it
      const far = !!turn || Math.hypot(d[0], d[1]) > SEAT_RINGS_M[SEAT_RINGS_M.length - 1] + SEAT_ON_M;
      const rises = far && !!up;
      const end = rises ? until : shot.frame_end;
      const back = rises ? Math.min(shot.frame_end, frameOf(up!.atSec) + SIT_IN_FRAMES) : shot.frame_end;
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
      // after (an offered hand still toward it: the hiking film's round 25, Rosie's held out 60° wide of Sammy)
      const followers = far ? standing(marks, castId, actors) : [];
      keyLocationAt(doc, actor.id, keys);
      if (turn) keyRotationAt(doc, actor.id, keys);
      for (const f of followers) keyRotationAt(doc, f, keys);
      const was: [number, number] = [hips[12]!, hips[13]!];
      const risen: [number, number] = [mark[0] + rise[0], mark[1] + rise[1]];
      for (const f of followers)
        follow(doc, f, from, last, was, (fr) => {
          const g = grow(fr);
          const l = leave(fr);
          return [
            (was[0] + (seated[0] - was[0]) * g) * (1 - l) + risen[0] * l,
            (was[1] + (seated[1] - was[1]) * g) * (1 - l) + risen[1] * l,
          ];
        });
      for (const i of [0, 1, 2] as const)
        shiftKeys(doc, actor.id, 'location', i, from, last, (f) => {
          const l = leave(f);
          return d[i] * grow(f) * (1 - l) + (i === 2 ? 0 : rise[i]) * l;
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
  path: 'location' | 'rotation_euler',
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

/** How far off its facing (degrees) a sitter's hips may be for another to face them (closeSits' followers). */
const FOLLOW_DEG = 25;

/** The actors of the cast of `marks` but `castId` that do not walk in its shot. */
function standing(
  marks: BriefBlocking['shots'][string],
  castId: string,
  actors: Map<string, { id: string }>,
): string[] {
  return Object.entries(marks).flatMap(([other, om]) => {
    const a = actors.get(other);
    return other !== castId && !(om.toX !== null && om.toZ !== null) && a ? [a.id] : [];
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

/** Moves each actor whose body is in a piece at a shot's first frame to the nearest free spot (see above). */
export function freeMarks(doc: SceneDoc, b: BriefBlocking, r: RideoImportResult): string[] {
  const warnings: string[] = [];
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  for (const shot of r.shots) {
    const marks = b.shots[shot.rideo_shot];
    if (!marks) continue;
    for (const castId of Object.keys(marks)) {
      const actor = actors.get(castId);
      if (!actor) continue;
      const scene = new DeskScene(doc, { physics: false });
      const sub = scene.subject(actor.id, shot.frame_start);
      if (!sub) continue;
      const rays = scene.solidRays(shot.frame_start);
      const holds = (owner: string) =>
        (scene.objects.get(owner)?.constraints ?? []).some(
          (c) => c.type === 'CHILD_OF' && c.target === actor.id,
        );
      // a sitter's seat is not what it is in (stand.ts BodySeat), moved with it
      const seat = scene.seat(actor.id, shot.frame_start);
      const seatBy = (dx: number, dy: number) =>
        seat && { ...seat, hips: [seat.hips[0] + dx, seat.hips[1] + dy, seat.hips[2]] as Vec3 };
      const inside = bodyInside(rays, sub, holds, seat);
      if (!inside) continue;
      let moved: [number, number] | null = null as [number, number] | null;
      for (const ring of FREE_RINGS_M) {
        for (let k = 0; k < 8 && !moved; k++) {
          const a = (k * Math.PI) / 4;
          const d: [number, number] = [Math.cos(a) * ring, Math.sin(a) * ring];
          if (!bodyInside(rays, shifted(sub, d[0], d[1]), holds, seatBy(d[0], d[1]))) moved = d;
        }
        if (moved) break;
      }
      if (!moved) {
        warnings.push(`${actor.name} stands inside ${inside.label} in ${shot.name}, with no free spot near`);
        continue;
      }
      // a body's width clear of what it stood in (the test reads its middle line), when that is free too
      const len = Math.hypot(moved[0], moved[1]);
      const clear: [number, number] = [
        (moved[0] * (len + FREE_CLEARANCE_M)) / len,
        (moved[1] * (len + FREE_CLEARANCE_M)) / len,
      ];
      if (!bodyInside(rays, shifted(sub, clear[0], clear[1]), holds, seatBy(clear[0], clear[1])))
        moved = clear;
      shiftLocation(doc, actor.id, shot.frame_start - shot.pre_roll, shot.frame_end, moved);
    }
  }
  return warnings;
}
