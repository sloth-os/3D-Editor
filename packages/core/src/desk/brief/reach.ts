import type { SceneDoc } from '../../doc/scene-doc';
import type { ArmatureData, PoseBone } from '../../doc/types';
import { FrameState } from '../../eval/frame-state';
import { invert4 } from '../../math/mat4';
import type { Mat4, Vec3 } from '../../math/types';
import { transformPoint3 } from '../../math/vec3';
import { KeyWriter, animatedPose, bonePath } from '../characters/keys';
import { looksOver } from '../characters/attach';
import { humanoidStoop, type HumanoidKind } from '../characters/mannequin';
import { HUMAN_POSE_SPECS, humanRotations, posedArmature, reposeChain } from '../characters/poses';
import { HUMANOID_KINDS, HUMAN_GESTURES } from '../characters/types';
import { DESK_PROPS } from '../props';
import { requireActor } from '../characters/rig';
import { DeskScene } from '../layout';
import type { RideoImportResult } from '../rideo/import';
import type { BriefBlocking } from './blocking';

/*
 * Hands that touch what a host's blocking says they touch (blocking.ts poses; contact.ts brings a
 * hugger and a helping hand within reach first):
 *
 * - A `hug` wraps both arms round what it hugs: each hand goes past its side of the trunk (or of the
 *   chest of the cast member it hugs) at chest height, HUG_WRAP_DEG round from the front, or as far round
 *   as both arms reach (a trunk wider than they take: HUG_WRAP_MIN_DEG at least).
 * - A trip (a `stumble`, the last pose of its shot, held to its end, looking at a thing: contact.ts closeTrips
 *   brings its chest to it) braces both hands on what it falls against, from when the stumble is in: each on the
 *   first surface ahead of its shoulder along its facing, BRACE_DROP of its height below the shoulder, a hand's
 *   thickness off, the elbows bent (the hiking film's round 24: "both arms straight out and a clear gap between
 *   his chest and the bark"). A shot opening on a stumble (a trip carried over its cut) braces the hands its pose
 *   throws into what is ahead so from its first frame (round 38, C2·S2: opening "pitched into the trunk exactly as
 *   C2·S1 ended", its hands through the pine).
 * - An `offer_hand` toward a cast member near enough takes that member's nearer hand while the member
 *   reaches (`reach`, `offer_hand`) and as it rises holding on after (a `stand` or `idle` right after its
 *   reach: one helped up; the hiking film's round 20, "the clasp breaks on the rise"), the offer held on to
 *   as its own one rises too (a `stand` or `idle` right after it: round 42's C2·S6), or all along when
 *   it never does in the shot: the two hands meet halfway between where their poses hold them, followed
 *   every few frames when either moves or its pose moves the hand (a rise). Poses held one after another
 *   (a reach, then a reach again with a turn) are one hold, not let go between them. A reach within a
 *   blend (BLEND_FRAMES) of its shot's first frame holds from that frame: hands held over a cut stay held.
 *   Risen, either lets go (a blend before) at its first beat after the rise that turns it (a heading, or to
 *   another) or looks away (at nothing, or at another): the hiking film's round 55, C2·S6, both blocked to
 *   stand facing up the trail a second before the end, held on, "both figures are still square to each
 *   other … with paws still between them". Nobody takes one in a shot whose words keep it clear of whom it is
 *   offered to (words.ts offerKeptClear; round 64's C3·S7, "the open palm held a full head-width clear of his
 *   silhouette", taken all along: "Offered palm meets Sammy's hand — silhouettes touch").
 * - A `reach` nobody in its shot offers a hand to, or an `offer_hand` nobody takes, is held out toward what
 *   its head looks at (aimReach; round 55's C3·S6: Rosie's paw "outward toward off-screen LEFT" to Sammy,
 *   posed straight ahead of her, at the lens).
 *
 * Each arm is solved in its actor's armature space by forward kinematics (poses.ts reposeChain): the
 * upper arm's three angles and the elbow's, from the pose's own, in ever smaller steps, so the middle
 * of the hand comes as near its target as the arm reaches (a small pull back to the pose keeps it
 * natural). The solved arm is keyed over the frames the contact lasts, from its pose's frame to the
 * next pose of either member (its blend), else the shot's end; the pose's other bones stay its own.
 * A hand that stays more than REACH_MISS_M short is a warning.
 */

/** How far round a trunk from the front each hugging hand reaches (degrees): past its side. */
const HUG_WRAP_DEG = 105;
/** The least a hug's hands go round what it holds, and the steps down to it, when its arms do not reach further (degrees). */
const HUG_WRAP_MIN_DEG = 45;
const HUG_WRAP_STEP_DEG = 15;
/** The hand's own thickness off the surface it holds (m). */
const HAND_OFF_M = 0.035;
/** How far ahead of the chest a hug looks for what it holds (m), as contact.ts. */
const HUG_REACH_M = 1.2;
/** How far apart two people may stand for one to take the other's hand (m, chest to chest). */
const CLASP_REACH_M = 1.3;
/** A hand further than this from its target is a warning (m). */
const REACH_MISS_M = 0.08;
/** Frames a pose blends in over (beats.ts). */
const BLEND_FRAMES = 6;
/** How far forward (degrees) a pose holds an arm out that counts as raised (a reach's 85°, an offer's 50°). */
const RAISED_ARM_DEG = 30;

/** Whether pose `pose` holds the `side` arm out (HUMAN_POSE_SPECS arm, [left, right]). */
function raisedArm(pose: string, side: Side): boolean {
  const arm = HUMAN_POSE_SPECS[pose]?.arm;
  return !!arm && arm[side === 'L' ? 0 : 1] >= RAISED_ARM_DEG;
}

/** Keys actor `id`'s `side` arm over `span` as it hangs standing (its kind's stoop: an elder's). */
function hangArm(doc: SceneDoc, w: KeyWriter, id: string, side: Side, span: Interval): void {
  const kind = doc.getObject(id)?.custom_props?.[DESK_PROPS.kind];
  const stoop =
    typeof kind === 'string' && (HUMANOID_KINDS as readonly string[]).includes(kind)
      ? humanoidStoop(kind as HumanoidKind)
      : 0;
  const { rot } = humanRotations(HUMAN_POSE_SPECS.stand!, stoop);
  for (const name of [`upper_arm.${side}`, `forearm.${side}`]) {
    const path = bonePath(name, 'rotation_euler');
    const v = rot[name] ?? [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      w.clear(id, path, i, span.from, span.to);
      w.key(id, path, i, span.from, v[i]!);
      w.key(id, path, i, span.to, v[i]!);
    }
  }
}

/** How many times the two arms of a clasp reach for each other's hand. */
const CLASP_TURNS = 4;
/** A clasp of someone who moves is solved again this many frames apart. */
const CLASP_STEP = 4;
/** How far someone moves over a clasp before it follows them (m). */
const CLASP_STILL_M = 0.05;
/** The poses that hold a hand out to take another's. */
const REACHING = new Set(['reach', 'offer_hand']);
/** The poses one who took a hand rises into holding on, right after its reach (one helped up). */
const RISING = new Set(['stand', 'idle']);
/** Stances that seat or lower one, below whom an offered hand is held at the chest (clasp). */
const LOWERED = new Set(['sit', 'sit_ground', 'kneel', 'crouch', 'half_crouch']);
/** Poses that move the upper body alone, over a stance (a reach from a seat). */
const GESTURES: ReadonlySet<string> = new Set(HUMAN_GESTURES);
/** A person's chest as a hug's target: its radius per metre of height. */
const CHEST_RADIUS = 0.1;

type Side = 'L' | 'R';

interface Interval {
  from: number;
  to: number;
}

/**
 * Keys every hug's and every offered hand's arms of blocking `b` over import result `r` (see above); returns the
 * warnings. `pinned`: the rideo shots whose words keep a hand held out close in (words.ts forearmPinned), where a talk's
 * and an offered one nobody takes are pinned (pinArm). `rises`: by rideo shot, the angle (degrees) its words raise an
 * arm above the shoulder line (words.ts armRiseOf), where a reach or an offer nobody takes and a point are held so.
 * `clear`: the rideo shots whose words keep an offered hand clear of whom it is offered to (words.ts offerKeptClear),
 * where nobody takes one.
 */
export function reachHands(
  doc: SceneDoc,
  b: BriefBlocking,
  r: RideoImportResult,
  pinned: ReadonlySet<string> = new Set(),
  rises: ReadonlyMap<string, number> = new Map(),
  clear: ReadonlySet<string> = new Set(),
): string[] {
  const warnings: string[] = [];
  const fps = Math.max(1, r.settings.fps);
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const w = new KeyWriter();
  for (const shot of r.shots) {
    const marks = b.shots[shot.rideo_shot];
    if (!marks) continue;
    const frameOf = (sec: number) => Math.min(shot.frame_end, shot.frame_start + Math.round(sec * fps));
    // when each member holds a pose: its mark's from the shot's start, each pose beat's from its frame
    const posesOf = (castId: string): { pose: string; from: number; to: number }[] => {
      const m = marks[castId];
      if (!m) return [];
      const changes = [
        { pose: m.pose, at: shot.frame_start },
        ...[...m.beats]
          .filter((x) => x.pose)
          .sort((x, y) => x.atSec - y.atSec)
          .map((x) => ({ pose: x.pose!, at: frameOf(x.atSec) })),
      ];
      return changes.map((c, i) => ({
        pose: c.pose,
        from: c.at,
        to: i + 1 < changes.length ? changes[i + 1]!.at - BLEND_FRAMES : shot.frame_end,
      }));
    };
    // the frames each member's beats turn it (a heading, or to another than the beat before) or look away (at
    // nothing, or at another): where a hold it has risen in lets go
    const turnsOf = (castId: string): number[] => {
      const out: number[] = [];
      let face: string | undefined;
      let look: string | null | undefined;
      for (const x of [...(marks[castId]?.beats ?? [])].sort((a, b) => a.atSec - b.atSec)) {
        if (
          x.facingDeg !== undefined ||
          (x.faceTo !== undefined && face !== undefined && x.faceTo !== face) ||
          (x.lookAt !== undefined && (x.lookAt === null || (look !== undefined && x.lookAt !== look)))
        )
          out.push(frameOf(x.atSec));
        if (x.faceTo !== undefined) face = x.faceTo;
        if (x.lookAt !== undefined) look = x.lookAt;
      }
      return out;
    };
    // where a hold over run `q` of `poses` lets go: a blend before the first of `turns` after its rise, else its end
    const letGo = (
      q: { from: number; to: number },
      poses: readonly { pose: string; from: number }[],
      turns: number[],
    ) => {
      const rise = poses.find((x) => x.from > q.from && x.from <= q.to && RISING.has(x.pose))?.from;
      const at = rise === undefined ? undefined : turns.find((f) => f > rise && f <= q.to + BLEND_FRAMES);
      return at === undefined ? q.to : Math.min(q.to, at - BLEND_FRAMES);
    };
    // whether another of the shot's cast offers a hand, which a reach of `castId`'s may take (clasp); none its words
    // keep clear of whom it is offered to
    const kept = clear.has(shot.rideo_shot);
    const offers = (castId: string) =>
      !kept &&
      Object.entries(marks).some(
        ([c, x]) => c !== castId && (x.pose === 'offer_hand' || x.beats.some((y) => y.pose === 'offer_hand')),
      );
    for (const [castId, m] of Object.entries(marks)) {
      const actor = actors.get(castId);
      if (!actor) continue;
      const walks = m.toX !== null && m.toZ !== null;
      // an offered hand held out again (a turn on the last beat) is one offer, not let go between; and held on to as
      // the one offering it rises right after (a stand or an idle: the hiking film's round 42, C2·S6, the helper and
      // the one helped blocked to stand at once, "both stand with arms at their sides — the joined paws are gone"),
      // for as long as the other holds on too (the span below)
      const own = posesOf(castId);
      for (const p of [
        ...own.filter((x) => x.pose !== 'offer_hand'),
        ...holdingRuns(own, (pose, held) => pose === 'offer_hand' || (held && RISING.has(pose))),
      ]) {
        if (p.to < p.from) continue;
        if (p.pose === 'hug' && !walks) {
          const miss = hug(doc, w, actor.id, p, actors, marks, castId);
          if (miss) warnings.push(`${actor.name}'s hug in ${shot.name} ${miss}`);
        } else if (p.pose === 'stumble' && p.to >= shot.frame_end && tripsAtAThing(m, marks, actors)) {
          // braced on what it falls against, once the stumble is in
          const miss = brace(doc, w, actor.id, { from: Math.min(p.to, p.from + BRACE_IN_FRAMES), to: p.to });
          if (miss) warnings.push(`${actor.name}'s trip in ${shot.name} ${miss}`);
        } else if (p.pose === 'stumble' && p.from === shot.frame_start) {
          // a shot opening on a stumble (a trip carried over its cut) braces the hands its pose throws into what is
          // ahead on it, from its first frame
          brace(doc, w, actor.id, p, true);
        } else if (p.pose === 'talk' && pinned.has(shot.rideo_shot)) {
          // a talk its words keep close in ("she calls 'slow down' … elbow pinned"): its hand there
          pinArm(doc, w, actor.id, p);
        } else if (p.pose === 'offer_hand') {
          // the member it faces, near enough, takes it while both hold their poses; nobody where the words keep it
          // clear of them
          const other = kept ? null : clasped(doc, actor.id, castId, p.from, actors, marks);
          if (!other) {
            // nobody to take it, the words keeping it close in: the elbow at the side, the forearm up; else held out
            // toward what it looks at, for the offer alone (not through a rise after it)
            if (pinned.has(shot.rideo_shot)) pinArm(doc, w, actor.id, p);
            else
              aimReach(
                doc,
                w,
                actor.id,
                { ...p, to: Math.min(p.to, own.find((x) => x.from === p.from)?.to ?? p.to) },
                rises.get(shot.rideo_shot) ?? null,
              );
            continue;
          }
          // while the other reaches for it, and rises holding on after; one who never reaches in the shot
          // takes it from its pose
          const theirs = posesOf(other.castId);
          const reaching = holdingRuns(
            theirs,
            (pose, held) => REACHING.has(pose) || (held && RISING.has(pose)),
          );
          for (const q of reaching.length ? reaching : theirs) {
            // a reach the shot opens on (within a blend of its first frame) holds from that frame: hands held
            // over the cut from the shot before stay held (the hiking film's round 31, C2·S6: Sammy's reach at
            // 0.1 s, the hands joined at C2·S5's end 16 cm apart at C2·S6's first, "the clasp is also not joined
            // at the first frame")
            const start = q.from - shot.frame_start <= BLEND_FRAMES ? shot.frame_start : q.from;
            const span = {
              from: Math.max(p.from, start),
              to: Math.min(letGo(p, own, turnsOf(castId)), letGo(q, theirs, turnsOf(other.castId))),
            };
            if (span.to < span.from) continue;
            // held before the reach, solved again as the reach blends in too
            const also = span.from < q.from ? [q.from, q.from + BLEND_FRAMES / 2, q.from + BLEND_FRAMES] : [];
            // the taker's stance at a frame: the last of its poses then that is not a gesture (a reach from a seat)
            const lowered = (frame: number) =>
              LOWERED.has(theirs.filter((x) => x.from <= frame && !GESTURES.has(x.pose)).at(-1)?.pose ?? '');
            const miss = clasp(doc, w, actor.id, other.id, span, q.pose, also, lowered);
            if (miss) warnings.push(`${actor.name} and ${other.name}'s hands in ${shot.name} ${miss}`);
          }
        } else if (p.pose === 'reach' && !offers(castId)) {
          // a reach nobody in the shot offers a hand to take: held out toward what it looks at, as high as its words
          // raise it
          aimReach(doc, w, actor.id, p, rises.get(shot.rideo_shot) ?? null);
        } else if ((p.pose === 'point' || p.pose === 'point_up') && rises.has(shot.rideo_shot)) {
          // a point its words raise an angle above the shoulder line: that high, where its pose aims it
          aimReach(doc, w, actor.id, p, rises.get(shot.rideo_shot)!, false);
        }
      }
    }
  }
  w.commit(doc);
  return warnings;
}

/**
 * The runs of `poses` (in order) that hold on: each pose `holds` takes, joined to the one before it when that one
 * held too (`held`), from the first one's frame to the last one's end.
 */
function holdingRuns<P extends { pose: string; from: number; to: number }>(
  poses: readonly P[],
  holds: (pose: string, held: boolean) => boolean,
): P[] {
  const runs: P[] = [];
  let held = false;
  for (const q of poses) {
    if (!holds(q.pose, held)) {
      held = false;
      continue;
    }
    const last = runs.at(-1);
    if (held && last) last.to = q.to;
    else runs.push({ ...q });
    held = true;
  }
  return runs;
}

/** The cast member actor `id` faces and can reach at `frame`, or null. */
function clasped(
  doc: SceneDoc,
  id: string,
  castId: string,
  frame: number,
  actors: Map<string, { id: string; name: string }>,
  marks: BriefBlocking['shots'][string],
): { id: string; name: string; castId: string } | null {
  const scene = new DeskScene(doc, { physics: false });
  const me = scene.subject(id, frame);
  if (!me) return null;
  let best: { id: string; name: string; castId: string; d: number } | null = null;
  for (const otherCast of Object.keys(marks)) {
    if (otherCast === castId) continue;
    const other = actors.get(otherCast);
    const s = other ? scene.subject(other.id, frame) : null;
    if (!other || !s || s.hidden) continue;
    const dx = s.chest[0] - me.chest[0];
    const dy = s.chest[1] - me.chest[1];
    const d = Math.hypot(dx, dy);
    // in front of it (within 60° of its facing) and within reach
    if (d > CLASP_REACH_M || (dx * me.facing[0] + dy * me.facing[1]) / Math.max(d, 1e-6) < 0.5) continue;
    if (!best || d < best.d) best = { id: other.id, name: other.name, castId: otherCast, d };
  }
  return best;
}

/** Wraps actor `id`'s arms round what is in front of its chest over `span`; a warning's words or null. */
function hug(
  doc: SceneDoc,
  w: KeyWriter,
  id: string,
  span: Interval,
  actors: Map<string, { id: string }>,
  marks: BriefBlocking['shots'][string],
  castId: string,
): string | null {
  const scene = new DeskScene(doc, { physics: false });
  const sub = scene.subject(id, span.from);
  if (!sub) return null;
  const f: Vec3 = [sub.facing[0], sub.facing[1], 0];
  const left: Vec3 = [-f[1], f[0], 0];
  // another cast member in front, within reach: its chest
  let held: { centre: Vec3; radius: number } | null = null;
  for (const otherCast of Object.keys(marks)) {
    const other = otherCast === castId ? undefined : actors.get(otherCast);
    const s = other ? scene.subject(other.id, span.from) : null;
    if (!s || s.hidden) continue;
    const d: Vec3 = [s.chest[0] - sub.chest[0], s.chest[1] - sub.chest[1], 0];
    const ahead = d[0] * f[0] + d[1] * f[1];
    const across = Math.abs(d[0] * left[0] + d[1] * left[1]);
    if (ahead > 0 && ahead < 0.8 && across < 0.3)
      held = { centre: [s.chest[0], s.chest[1], sub.chest[2]], radius: CHEST_RADIUS * s.height };
  }
  if (!held) {
    // a trunk: its front where a ray from the chest meets it, its width where rays beside it stop meeting it
    const rays = scene.solidRays(span.from);
    const holds = (owner: string) =>
      (scene.objects.get(owner)?.constraints ?? []).some((c) => c.type === 'CHILD_OF' && c.target === id);
    const cast = (from: Vec3) =>
      rays.rc.cast(from, f, HUG_REACH_M, {
        skip: (t) => {
          const own = rays.owners.get(t.id);
          return !own || holds(own.owner);
        },
      });
    const front = cast(sub.chest);
    if (!front) return 'holds nothing within reach';
    const owner = rays.owners.get(front.target.id)?.owner;
    const width = (dir: 1 | -1) => {
      let out = 0;
      for (let k = 1; k <= 15; k++) {
        const o = k * 0.04;
        const hit = cast([sub.chest[0] + left[0] * o * dir, sub.chest[1] + left[1] * o * dir, sub.chest[2]]);
        if (!hit || rays.owners.get(hit.target.id)?.owner !== owner) break;
        out = o;
      }
      return out + 0.02;
    };
    const wl = width(1);
    const wr = width(-1);
    const radius = (wl + wr) / 2;
    const off = (wl - wr) / 2;
    const c: Vec3 = [
      sub.chest[0] + f[0] * (front.distance + radius) + left[0] * off,
      sub.chest[1] + f[1] * (front.distance + radius) + left[1] * off,
      sub.chest[2],
    ];
    held = { centre: c, radius };
  }
  // each hand HUG_WRAP_DEG round from the front of what it holds, a little above the chest: the arms near
  // level round it, the elbows out (lower, they read as hanging); round a trunk wider than the arms take,
  // as far round as both reach (HUG_WRAP_MIN_DEG at least): elbows bent on its bark, not arms held
  // straight out at it (the hiking film's round 18)
  const R = held.radius + HAND_OFF_M;
  const z = sub.chest[2] + 0.03 * sub.height;
  const around = (deg: number, dir: 1 | -1): Vec3 => {
    const a = (deg * Math.PI) / 180;
    return [
      held!.centre[0] - f[0] * R * Math.cos(a) + left[0] * R * Math.sin(a) * dir,
      held!.centre[1] - f[1] * R * Math.cos(a) + left[1] * R * Math.sin(a) * dir,
      z,
    ];
  };
  let wrap = HUG_WRAP_DEG;
  for (let deg = HUG_WRAP_DEG; deg >= HUG_WRAP_MIN_DEG; deg -= HUG_WRAP_STEP_DEG) {
    wrap = deg;
    const l = solveArm(doc, id, 'L', around(deg, 1), span.from);
    const r = solveArm(doc, id, 'R', around(deg, -1), span.from);
    if (!l || !r || Math.max(l.miss, r.miss) <= REACH_MISS_M / 2) break;
  }
  const missL = reachArm(doc, w, id, 'L', around(wrap, 1), span);
  const missR = reachArm(doc, w, id, 'R', around(wrap, -1), span);
  const miss = Math.max(missL, missR);
  return miss > REACH_MISS_M ? `falls ${Math.round(miss * 100)} cm short of wrapping round it` : null;
}

/**
 * Joins actor `a`'s right hand and actor `b`'s nearer hand over `span`: each reaches for the other in
 * turn (`a` for the point halfway between their chests, as high as halfway between where their poses hold
 * their hands, `b` for where `a`'s hand got, and so on, CLASP_TURNS times), so the hands meet wherever both
 * arms reach (a child's is shorter), both elbows bent, in the air between them (the hiking film's round 66,
 * C2·S5: met halfway between the hands, 18 cm in front of his chest with her arm near straight, "The clasp
 * lands at lap height with a straight arm"); at
 * the span's start, or every CLASP_STEP frames when either moves in it or its pose moves the hand (one
 * helped up rises and steps, the hands held), and at the frames `also` (a reach blending in after it).
 * While `b` sits, kneels or crouches (`lowered`), they meet no lower than its chest: a hand offered to one
 * seated is held at the chest, its own hand lifted off the knee to it (the hiking film's round 33, C2·S5:
 * "open palm-up paw at his seated CHEST height", the hands met halfway to his paw on his knee, "the joined
 * paws sit at Sammy's knee/thigh level").
 */
function clasp(
  doc: SceneDoc,
  w: KeyWriter,
  a: string,
  b: string,
  span: Interval,
  pose: string | null = null,
  also: readonly number[] = [],
  lowered: (frame: number) => boolean = () => false,
): string | null {
  const ha = handWorld(doc, a, 'R', span.from);
  const hl = handWorld(doc, b, 'L', span.from);
  const hr = handWorld(doc, b, 'R', span.from);
  if (!ha || !hl || !hr) return null;
  const d = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const side: Side = d(hl, ha) < d(hr, ha) ? 'L' : 'R';
  const moves = (id: string) => {
    const p = new FrameState(doc, span.from).world(id);
    const q = new FrameState(doc, span.to).world(id);
    return !!p && !!q && Math.hypot(q[12]! - p[12]!, q[13]! - p[13]!) > CLASP_STILL_M;
  };
  // a hand its pose moves (one helped up rising into a stand) is followed too
  const handMoves = (id: string, s: Side) => {
    const p = handWorld(doc, id, s, span.from);
    const q = handWorld(doc, id, s, span.to);
    return !!p && !!q && d(p, q) > CLASP_STILL_M;
  };
  const frames: number[] = [span.from];
  if (moves(a) || moves(b) || handMoves(a, 'R') || handMoves(b, side))
    for (let f = span.from + CLASP_STEP; f < span.to; f += CLASP_STEP) frames.push(f);
  for (const f of also) if (f > span.from && f < span.to && !frames.includes(f)) frames.push(f);
  frames.sort((x, y) => x - y);
  const solvesA: SolvedArm[] = [];
  const solvesB: SolvedArm[] = [];
  let gap = 0;
  for (const frame of frames) {
    const pa = handWorld(doc, a, 'R', frame);
    const pb = handWorld(doc, b, side, frame);
    if (!pa || !pb) continue;
    const scene = new DeskScene(doc, { physics: false });
    const ca = scene.subject(a, frame)?.chest;
    const cb = scene.subject(b, frame)?.chest;
    const chest = lowered(frame) ? cb?.[2] : undefined;
    // halfway between their chests, so both elbows bend and the joined hands hang in the air between them, else
    // between the hands
    const mid =
      ca && cb ? [(ca[0] + cb[0]) / 2, (ca[1] + cb[1]) / 2] : [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2];
    let ra = solveArm(
      doc,
      a,
      'R',
      [mid[0]!, mid[1]!, Math.max((pa[2] + pb[2]) / 2, chest ?? -Infinity)],
      frame,
      solvesA.at(-1)?.angles ?? null,
    );
    let rb = ra ? solveArm(doc, b, side, ra.hand, frame, solvesB.at(-1)?.angles ?? null) : null;
    for (let turn = 1; turn < CLASP_TURNS && ra && rb && d(ra.hand, rb.hand) > 0.01; turn++) {
      ra = solveArm(doc, a, 'R', rb.hand, frame, ra.angles) ?? ra;
      rb = solveArm(doc, b, side, ra.hand, frame, rb.angles) ?? rb;
    }
    if (!ra || !rb) continue;
    solvesA.push(ra);
    solvesB.push(rb);
    gap = Math.max(gap, d(ra.hand, rb.hand));
  }
  keyArm(w, a, 'R', solvesA, span);
  keyArm(w, b, side, solvesB, span);
  // the hand the taker's pose holds out that does not take the other (it takes it with its nearer one)
  // hangs at its side, not flung forward
  const free: Side = side === 'L' ? 'R' : 'L';
  if (pose && raisedArm(pose, free)) hangArm(doc, w, b, free, span);
  return gap > REACH_MISS_M ? `stay ${Math.round(gap * 100)} cm apart` : null;
}

/**
 * How a hand held out close in holds its arm (pinArm; degrees, as poses.ts reads them): the upper arm near hanging,
 * a little forward and out, the elbow bent past a right angle so the forearm rises to the chest, the palm turned up.
 */
const PINNED_ARM = { arm: 10, armOut: 10, elbow: 115, armTwist: 30 } as const;

/**
 * Keys actor `id`'s right arm over `span` to hold its hand close in, as its words keep it: the upper arm at its side,
 * the elbow bent, only the forearm raised, the open hand up at its chest (PINNED_ARM), its other bones as they are. An
 * offered hand nobody takes, or a talk's, reached forward, away from the ribs (the hiking film's rounds 37 to 40, C1·S6:
 * Rosie's "slow down", "elbow pinned … ONLY the forearm rotating up so the open palm-up paw stops at chest height within
 * a hand-width of her ribs", "it reads as an offering/reaching gesture"). Posed, not reached for: a hand reached for
 * beside the ribs came with the elbow out sideways, the forearm across the chest.
 */
function pinArm(doc: SceneDoc, w: KeyWriter, id: string, span: Interval): void {
  if (span.to < span.from) return;
  const kind = doc.getObject(id)?.custom_props?.[DESK_PROPS.kind];
  const stoop =
    typeof kind === 'string' && (HUMANOID_KINDS as readonly string[]).includes(kind)
      ? humanoidStoop(kind as HumanoidKind)
      : 0;
  const stand = HUMAN_POSE_SPECS.stand!;
  const pair = (key: 'arm' | 'armOut' | 'elbow' | 'armTwist', v: number): [number, number] => [
    stand[key]?.[0] ?? 0,
    v,
  ];
  const { rot } = humanRotations(
    {
      ...stand,
      arm: pair('arm', PINNED_ARM.arm),
      armOut: pair('armOut', PINNED_ARM.armOut),
      elbow: pair('elbow', PINNED_ARM.elbow),
      armTwist: pair('armTwist', PINNED_ARM.armTwist),
    },
    stoop,
  );
  for (const name of ['upper_arm.R', 'forearm.R']) {
    const path = bonePath(name, 'rotation_euler');
    const v = rot[name] ?? [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      w.clear(id, path, i, span.from, span.to);
      w.key(id, path, i, span.from, v[i]!);
      w.key(id, path, i, span.to, v[i]!);
    }
  }
}

/** Frames after its beat a stumble is in, its hands thrown out (contact.ts TRIP_IN_FRAMES). */
const BRACE_IN_FRAMES = 6;
/** How far below its shoulder a braced hand lands on what it falls against, per metre of height. */
const BRACE_DROP = 0.05;

/**
 * Whether mark `m`'s last pose is a stumble looking at a thing (a piece, a prop: not one of the cast), as
 * contact.ts closeTrips lands one.
 */
function tripsAtAThing(
  m: BriefBlocking['shots'][string][string],
  marks: BriefBlocking['shots'][string],
  actors: ReadonlyMap<string, unknown>,
): boolean {
  const trip = [...m.beats]
    .filter((x) => x.pose)
    .sort((x, y) => x.atSec - y.atSec)
    .at(-1);
  const looks = trip?.faceTo ?? trip?.lookAt;
  return trip?.pose === 'stumble' && !!looks && !marks[looks] && !actors.has(looks);
}

/**
 * Braces actor `id`'s hands on what its trip falls against over `span` (see the module comment): each on the
 * first surface ahead of its shoulder, BRACE_DROP of its height below it, HAND_OFF_M off; a hand with nothing
 * ahead within HUG_REACH_M keeps its pose, and with `into`, one its pose holds short of the surface too (only the
 * hands it throws into it are braced). Returns how far short a hand falls when more than REACH_MISS_M.
 */
function brace(doc: SceneDoc, w: KeyWriter, id: string, span: Interval, into = false): string | null {
  const scene = new DeskScene(doc, { physics: false });
  const sub = scene.subject(id, span.from);
  if (!sub) return null;
  const f: Vec3 = [sub.facing[0], sub.facing[1], 0];
  const rays = scene.solidRays(span.from);
  const holds = (owner: string) =>
    (scene.objects.get(owner)?.constraints ?? []).some((c) => c.type === 'CHILD_OF' && c.target === id);
  let miss = 0;
  for (const side of ['L', 'R'] as const) {
    const s = shoulderWorld(doc, id, side, span.from);
    if (!s) continue;
    const from: Vec3 = [s[0], s[1], s[2] - BRACE_DROP * sub.height];
    const hit = rays.rc.cast(from, f, HUG_REACH_M, {
      skip: (t) => {
        const own = rays.owners.get(t.id);
        return !own || holds(own.owner);
      },
    });
    if (!hit) continue;
    const d = Math.max(0, hit.distance - HAND_OFF_M);
    const hand = into ? handWorld(doc, id, side, span.from) : null;
    if (into && (!hand || (hand[0] - from[0]) * f[0] + (hand[1] - from[1]) * f[1] <= d)) continue;
    miss = Math.max(
      miss,
      reachArm(doc, w, id, side, [from[0] + f[0] * d, from[1] + f[1] * d, from[2]], span),
    );
  }
  return miss > REACH_MISS_M ? `braces ${Math.round(miss * 100)} cm short of what it falls against` : null;
}

/** The world point of actor `id`'s `side` shoulder (its upper arm's head) at `frame`, as its keys pose it. */
function shoulderWorld(doc: SceneDoc, id: string, side: Side, frame: number): Vec3 | null {
  const arm = armatureOf(doc, id);
  const world = new FrameState(doc, frame).world(id);
  const bone = arm?.bones.find((x) => x.name === `upper_arm.${side}`);
  if (!arm || !world || !bone) return null;
  const delta = posedArmature(arm, animatedPose(doc, id, frame)).deltas.get(`upper_arm.${side}`);
  return delta ? transformPoint3(world, transformPoint3(delta, bone.head as Vec3)) : null;
}

/** The world point of the middle of actor `id`'s `side` hand at `frame`, as its keys pose it. */
export function handWorld(doc: SceneDoc, id: string, side: Side, frame: number): Vec3 | null {
  const arm = armatureOf(doc, id);
  const world = new FrameState(doc, frame).world(id);
  if (!arm || !world) return null;
  const bones = animatedPose(doc, id, frame);
  const hand = handRest(arm, side);
  const delta = hand && posedArmature(arm, bones).deltas.get(`hand.${side}`);
  return hand && delta ? transformPoint3(world, transformPoint3(delta, hand)) : null;
}

function armatureOf(doc: SceneDoc, id: string): ArmatureData | null {
  try {
    return doc.getArmature(requireActor(doc, id).armature);
  } catch {
    return null;
  }
}

/** The rest middle of a hand bone (armature space). */
function handRest(arm: ArmatureData, side: Side): Vec3 | null {
  const h = arm.bones.find((x) => x.name === `hand.${side}`);
  return h ? [(h.head[0] + h.tail[0]) / 2, (h.head[1] + h.tail[1]) / 2, (h.head[2] + h.tail[2]) / 2] : null;
}

/** The angle limits of the solved channels (radians): the upper arm's x, y, z and the elbow's x. */
const LIMITS: readonly (readonly [number, number])[] = [
  [-3.1, 1.0],
  [-1.8, 1.8],
  [-1.8, 1.8],
  [-2.6, 0],
];
/** The step sizes the solve tries, largest first (radians). */
const STEPS = [20, 10, 5, 2.5, 1.2, 0.6, 0.3].map((d) => (d * Math.PI) / 180);
/** How strongly the solve keeps to the pose's own angles (m² per rad²). */
const KEEP_POSE = 0.002;

/** An arm solved at a frame: its upper arm's and forearm's rotations, the hand it reaches and how far short. */
interface SolvedArm {
  frame: number;
  angles: number[];
  upper: Vec3;
  fore: Vec3;
  /** The middle of the hand where the solve puts it (world). */
  hand: Vec3;
  miss: number;
}

/**
 * Solves actor `id`'s `side` arm at `frame` so the middle of its hand comes as near world point `at` as
 * it reaches (from `prior`'s angles, else the pose's own; a pull back to the pose's own keeps it
 * natural); null when the actor has no such arm.
 */
function solveArm(
  doc: SceneDoc,
  id: string,
  side: Side,
  at: Vec3,
  frame: number,
  prior: readonly number[] | null = null,
): SolvedArm | null {
  const arm = armatureOf(doc, id);
  const hand = arm ? handRest(arm, side) : null;
  const world = new FrameState(doc, frame).world(id);
  if (!arm || !hand || !world) return null;
  const upper = `upper_arm.${side}`;
  const fore = `forearm.${side}`;
  const chain = [upper, fore, `hand.${side}`];
  const goal = transformPoint3(invert4(world as Mat4), at);
  const bones = animatedPose(doc, id, frame);
  const posed = posedArmature(arm, bones);
  const ub = bones[upper];
  const fb = bones[fore];
  if (!ub || !fb) return null;
  const start = [...(ub.rotation_euler as Vec3), (fb.rotation_euler as Vec3)[0]];
  const angles: number[] = [...(prior ?? start)];
  const with_ = (p: readonly number[]): Record<string, PoseBone> => ({
    ...bones,
    [upper]: { ...ub, rotation_euler: [p[0]!, p[1]!, p[2]!] },
    [fore]: {
      ...fb,
      rotation_euler: [p[3]!, (fb.rotation_euler as Vec3)[1], (fb.rotation_euler as Vec3)[2]],
    },
  });
  const handAt = (p: readonly number[]): Vec3 => {
    const d = reposeChain(arm, posed, with_(p), chain).get(`hand.${side}`);
    return d ? transformPoint3(d, hand) : hand;
  };
  const reach = (p: readonly number[]) => {
    const h = handAt(p);
    return Math.hypot(h[0] - goal[0], h[1] - goal[1], h[2] - goal[2]);
  };
  const cost = (p: readonly number[]) =>
    reach(p) ** 2 + KEEP_POSE * p.reduce((n, v, i) => n + (v - start[i]!) ** 2, 0);
  let best = cost(angles);
  for (const step of STEPS)
    for (let sweep = 0; sweep < 40; sweep++) {
      let moved = false;
      for (let i = 0; i < angles.length; i++)
        for (const dir of [1, -1]) {
          const v = angles[i]! + dir * step;
          if (v < LIMITS[i]![0] || v > LIMITS[i]![1]) continue;
          const old = angles[i]!;
          angles[i] = v;
          const c = cost(angles);
          if (c < best - 1e-9) {
            best = c;
            moved = true;
          } else angles[i] = old;
        }
      if (!moved) break;
    }
  const solved = with_(angles);
  return {
    frame,
    angles,
    upper: solved[upper]!.rotation_euler as Vec3,
    fore: solved[fore]!.rotation_euler as Vec3,
    hand: transformPoint3(world, handAt(angles)),
    miss: reach(angles),
  };
}

/** Keys actor `id`'s `side` arm at each solve over `span`, the last held to its end. */
function keyArm(w: KeyWriter, id: string, side: Side, solves: readonly SolvedArm[], span: Interval): void {
  if (!solves.length) return;
  for (const [name, of] of [
    [`upper_arm.${side}`, (k: SolvedArm) => k.upper],
    [`forearm.${side}`, (k: SolvedArm) => k.fore],
  ] as const) {
    const path = bonePath(name, 'rotation_euler');
    for (let i = 0; i < 3; i++) {
      w.clear(id, path, i, span.from, span.to);
      for (const k of solves) w.key(id, path, i, k.frame, of(k)[i]!);
      w.key(id, path, i, span.to, of(solves[solves.length - 1]!)[i]!);
    }
  }
}

/** How far round (degrees) aimReach swings a hand toward what it looks at: out to its own side, and across the body. */
const AIM_OUT_DEG = 70;
const AIM_ACROSS_DEG = 20;
/** A hand held out within this (degrees) of what it looks at stays as its pose holds it. */
const AIM_NEAR_DEG = 5;

/**
 * Swings the arms actor `id`'s reach or offered hand `p` holds out (RAISED_ARM_DEG), nobody taking its hand, toward
 * what its head looks at once the pose is in (the look's target, or its bone): round the shoulder in the floor's plane,
 * at the height and the reach the pose holds the hand, as far as AIM_OUT_DEG out to its own side or AIM_ACROSS_DEG
 * across the body, keyed over the rest of the pose (the hiking film's round 55, C3·S6: Rosie's open paw "outward toward
 * off-screen LEFT" to Sammy, posed straight ahead of her, at the lens). `rise`: the angle (degrees) its words raise
 * the arm above the shoulder line, where the hand is held at the reach its pose holds it, with or without a look to
 * swing it to (round 56's C1·S4: Sammy's reach for "one shallow rising diagonal no more than 20 degrees above the
 * shoulder line", held flat and a little down: "the point aims downward"). `swing` false: raised alone, where the
 * pose aims it (a point).
 */
function aimReach(
  doc: SceneDoc,
  w: KeyWriter,
  id: string,
  p: { pose: string; from: number; to: number },
  rise: number | null = null,
  swing = true,
): void {
  const at = Math.min(p.to, p.from + BLEND_FRAMES);
  const look = swing ? looksOver(doc, id, at, at)[0] : undefined;
  const fs = new FrameState(doc, at);
  const t = !look
    ? null
    : look.subtarget
      ? fs.boneMatrix(look.target, look.subtarget)?.matrix
      : fs.world(look.target);
  if (!t && rise === null) return;
  const deg = Math.PI / 180;
  for (const side of ['L', 'R'] as const) {
    if (!raisedArm(p.pose, side)) continue;
    const s = shoulderWorld(doc, id, side, at);
    const h = handWorld(doc, id, side, at);
    if (!s || !h) continue;
    const [vx, vy] = [h[0] - s[0], h[1] - s[1]];
    if (Math.hypot(vx, vy) < 0.05) continue;
    // the turn from the hand to what it looks at, counter-clockwise from above (to its left; its right is clockwise)
    let a = 0;
    if (t) {
      const [tx, ty] = [t[12]! - s[0], t[13]! - s[1]];
      if (Math.hypot(tx, ty) >= 0.05) {
        const turn = Math.atan2(vx * ty - vy * tx, vx * tx + vy * ty);
        const [lo, hi] =
          side === 'R'
            ? [-AIM_OUT_DEG * deg, AIM_ACROSS_DEG * deg]
            : [-AIM_ACROSS_DEG * deg, AIM_OUT_DEG * deg];
        a = Math.min(hi, Math.max(lo, turn));
        if (Math.abs(a) < AIM_NEAR_DEG * deg) a = 0;
      }
    }
    if (a === 0 && rise === null) continue;
    const [ux, uy] = [vx * Math.cos(a) - vy * Math.sin(a), vx * Math.sin(a) + vy * Math.cos(a)];
    let target: Vec3;
    if (rise === null) target = [s[0] + ux, s[1] + uy, h[2]];
    else {
      // at the reach the pose holds the hand, `rise` above the shoulder line
      const reach = Math.hypot(vx, vy, h[2] - s[2]);
      const flat = Math.hypot(ux, uy);
      const e = rise * deg;
      target = [
        s[0] + (ux / flat) * reach * Math.cos(e),
        s[1] + (uy / flat) * reach * Math.cos(e),
        s[2] + reach * Math.sin(e),
      ];
    }
    reachArm(doc, w, id, side, target, { from: at, to: p.to });
  }
}

/** Solves and keys actor `id`'s `side` arm to world point `target` over `span`; returns how far short it is. */
function reachArm(doc: SceneDoc, w: KeyWriter, id: string, side: Side, target: Vec3, span: Interval): number {
  const solved = solveArm(doc, id, side, target, span.from);
  if (!solved) return 0;
  keyArm(w, id, side, [solved], span);
  return solved.miss;
}
