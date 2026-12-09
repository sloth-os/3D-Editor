import type { BriefBlocking, BriefShotMark } from './blocking';
import type { SceneBrief } from './schema';
import { STEP_SHARE, STEP_SLACK, arrivalSaid, stepsKept } from '../checks';
import { defaultActorHeight } from '../characters';
import { HUMAN_GESTURES } from '../characters/types';
import { MIN_WALK_M } from '../rideo/import';
import { kneelers, opensOnLastOf, opensStanding } from './words';

/*
 * A walk a host's shot's words keep to a step stays one: one whose shot's words keep it to a step or on its mark
 * (checks.ts stepsKept, as its check reads them: "one step, no more than half a body width of screen travel", "no
 * travel along the deck") and whose walk there goes further than that check lets it (a step, STEP_SHARE of its height,
 * for each step it may take and STEP_SLACK more) walks one step from where it starts toward where it was going, at
 * its pace, arriving as much sooner (the beats at its arrival with it: arrivedAt); kept on its mark, it stands there,
 * the walk left out. Its height is its brief's,
 * else an adult's. The hiking film's round 37, C3·S3: "one step, no more than half a body width of screen travel",
 * blocked as a 1.3 m walk across the deck through three re-blockings the desk's check told of it, "S3 is still a
 * walk, not a step-off and turn". Words capping its travel too (travelKept: "no more than half a body width of screen
 * travel") keep it to that, where it is shorter than the step. A walk that goes nowhere (its end within MIN_WALK_M of
 * its mark: no walk to the import, its pose held) steps one toward where its next walk goes (a later shot's, from
 * within NEXT_WALK_NEAR_M of its mark, standing there in the shots between: nextWalkHeading), else along its facing,
 * as far as the step and the cap let it, arriving when it was blocked to; kept on its mark, it stands there (the hiking film's rounds 63 to 65, C3·S4: "One step
 * only, no more than one boot-length of travel … lowers the lifted boot onto the first board", blocked as a walk ending
 * on its mark and held as a frozen stride: "Sammy never steps onto the deck"). The shots after a walk that went
 * nowhere, so stepped, that stood where it ended (within CARRIED_MARK_M) stand where it ends now, on to the first that
 * walks, as a host's own moves carry a moved end (round 70, C3·S4: opened on S3's mark, the step undone at the cut,
 * "Sammy's crossing progress resets between shots"; that step, along a facing turned three-quarters to the lens, had
 * ended by the near rail, where C3·S5 walked on along the deck). A walk kept short keeps the shots after it where they
 * were blocked: its end is where their words put the walker (round 71's C3·S2, Rosie's walk to the far bank kept to a
 * half-step, would have carried her back onto the deck for the S5, S7 and S8 whose words stand her on the far gravel).
 */

/** How near (m) a later mark stands to where a kept walk ended to stand where it ends now (rideo's PREVIZ_SAME_MARK_M). */
const CARRIED_MARK_M = 0.05;
/** How near (m) to the mark of a walk that goes nowhere its next walk starts, the shots between standing there too. */
const NEXT_WALK_NEAR_M = 0.3;

/**
 * The heading (degrees, the blocking's: 0 toward +z, 90 toward +x) of the walk cast member `castId` next takes after
 * shot `after` of `brief` in blocking `b`, from within NEXT_WALK_NEAR_M of `at`, the shots between standing there, else
 * null (one that stands elsewhere, or no walk after).
 */
function nextWalkHeading(
  b: BriefBlocking,
  brief: SceneBrief,
  after: number,
  castId: string,
  at: readonly [number, number],
): number | null {
  for (const shot of brief.shots.slice(after + 1)) {
    const m = b.shots[shot.id]?.[castId];
    if (!m) continue;
    if (Math.hypot(m.x - at[0], m.z - at[1]) > NEXT_WALK_NEAR_M) return null;
    if (m.toX === null || m.toZ === null || Math.hypot(m.toX - m.x, m.toZ - m.z) < MIN_WALK_M) continue;
    return (Math.atan2(m.toX - m.x, m.toZ - m.z) * 180) / Math.PI;
  }
  return null;
}

/** Blocking `b` with the walks the words of the shots of `brief` keep to a step (or none) kept so. */
export function keptSteps(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const cast = new Map(brief.cast.map((c) => [c.id, c]));
  let changed = false;
  const shots: BriefBlocking['shots'] = { ...b.shots };
  // where a kept walk ended and where it ends now, by cast id: carried to the shots after it that stood there
  const carried = new Map<string, { was: [number, number]; now: [number, number] }>();
  const endOf = (m: BriefShotMark): [number, number] =>
    m.toX !== null && m.toZ !== null ? [m.toX, m.toZ] : [m.x, m.z];
  for (const [index, shot] of brief.shots.entries()) {
    const marks = b.shots[shot.id];
    if (!marks) continue;
    const words = [shot.description, shot.action].filter(Boolean).join('. ');
    const names = shot.castIds.flatMap((id) => (cast.has(id) ? [cast.get(id)!.name] : []));
    shots[shot.id] = Object.fromEntries(
      Object.entries(marks).map(([id, given]) => {
        // standing where a kept walk ended: where it ends now (a walk from there carries it no further)
        let m = given;
        const carry = carried.get(id);
        if (carry) {
          carried.delete(id);
          if (Math.hypot(m.x - carry.was[0], m.z - carry.was[1]) <= CARRIED_MARK_M) {
            m = { ...m, x: carry.now[0], z: carry.now[1] };
            if (m.toX === null || m.toZ === null) carried.set(id, carry);
          }
        }
        const c = cast.get(id);
        const kept = c ? stepsKept(words, c.name, names) : null;
        const h = c?.heightM && c.heightM > 0 ? c.heightM : defaultActorHeight('adult');
        const most = travelKept(words);
        const k = kept
          ? keptTo(
              m,
              kept.steps,
              STEP_SHARE * h,
              shot.durationSec,
              most === null ? undefined : most * h,
              nextWalkHeading(b, brief, index, id, [m.x, m.z]) ?? m.facingDeg,
            )
          : m;
        // a walk that went nowhere, stepped: carried on to the shots after it that stood there
        const [wx, wz] = endOf(m);
        const [nx, nz] = endOf(k);
        const nowhere = m.toX !== null && m.toZ !== null && Math.hypot(m.toX - m.x, m.toZ - m.z) < MIN_WALK_M;
        if (nowhere && (nx !== wx || nz !== wz)) carried.set(id, { was: [wx, wz], now: [nx, nz] });
        if (k !== given) changed = true;
        return [id, k];
      }),
    );
  }
  return changed ? { ...b, shots } : b;
}

/**
 * Words capping how far one travels in a shot, by the measure they name: "no more than half a body width of screen
 * travel", "no more than one boot length of travel" (travelKept).
 */
const TRAVEL_MOST =
  /\bno more than (half an?|an?|one|two) (body[- ]widths?|boot[- ]lengths?|head[- ]widths?|strides?|steps?) of (?:screen |on-screen )?travel\b/;
/** The measures TRAVEL_MOST names, per metre of the walker's height (a body's width: plan.ts's shoulders). */
const TRAVEL_UNITS: Readonly<Record<string, number>> = {
  body: 0.22,
  boot: 0.15,
  head: 0.13,
  stride: 0.4,
  step: 0.4,
};

/**
 * How far a shot's words let one travel (TRAVEL_MOST), per metre of its height, or null: half a body's width (0.11),
 * a boot's length (0.15). The hiking film's round 39, C3·S3: "One step only … no more than half a body width of screen
 * travel", kept to a stride of 0.44 m, "she travels roughly two body widths (well past the half-body-width limit)".
 */
export function travelKept(words: string): number | null {
  const m = TRAVEL_MOST.exec(words.toLowerCase());
  if (!m) return null;
  const many = m[1]!.startsWith('half') ? 0.5 : m[1] === 'two' ? 2 : 1;
  return many * (TRAVEL_UNITS[m[2]!.split(/[- ]/)[0]!.replace(/s$/, '')] ?? STEP_SHARE);
}

/**
 * Mark `m`'s walk kept to `steps` steps of `step` metres, and to `most` metres where its words cap its travel (see
 * above): `m` itself when it walks no further than the check and the cap let it. `duration`: its shot's (s), when the
 * walk takes it all; `heading`: where one that goes nowhere steps (degrees, its facing's way; default its facing).
 */
function keptTo(
  m: BriefShotMark,
  steps: number,
  step: number,
  duration: number,
  most = Infinity,
  heading = m.facingDeg,
): BriefShotMark {
  if (m.toX === null || m.toZ === null) return m;
  const far = Math.hypot(m.toX - m.x, m.toZ - m.z);
  if (steps > 0 && far < MIN_WALK_M) {
    // a walk that goes nowhere: a step (half of one, kept to that) toward where it walks next, else along its facing
    // (see above)
    const go = Math.min(Math.min(steps, 1) * step, most);
    const f = (heading * Math.PI) / 180;
    return { ...m, toX: m.x + Math.sin(f) * go, toZ: m.z + Math.cos(f) * go };
  }
  if (far >= MIN_WALK_M && far <= Math.min((steps + STEP_SLACK) * step, most)) return m;
  if (steps > 0) {
    const k = Math.min(steps * step, most) / far;
    return {
      ...arrivedAt(m, Math.max(0.2, (m.arriveSec ?? duration) * k), duration),
      toX: m.x + (m.toX - m.x) * k,
      toZ: m.z + (m.toZ - m.z) * k,
    };
  }
  // kept on its mark: it stands there
  const { arriveSec: _arrive, ...rest } = m;
  return { ...rest, toX: null, toZ: null, pose: m.pose === 'walk' || m.pose === 'run' ? 'stand' : m.pose };
}

/** How near (s) a beat stands to a walk's arrival to be the arrival's own (arrivedAt). */
const ARRIVAL_BEAT_SEC = 0.05;

/**
 * Mark `m` with its walk arriving `at` s into its shot of `duration` s instead, the beats it had at its arrival (within
 * ARRIVAL_BEAT_SEC: the stop's pose, turn or look) at the new one, in time order: held between them, a walk's pose is
 * a stride frozen mid-step (the hiking film's round 51, C1·S7: Sammy's two strides ended inside S2's frame at 0.83 s,
 * the blocking's stand still keyed at 3.5 s, its arrival there).
 */
export function arrivedAt(m: BriefShotMark, at: number, duration: number): BriefShotMark {
  const was = m.arriveSec ?? duration;
  const beats = m.beats
    .map((b) => (Math.abs(b.atSec - was) <= ARRIVAL_BEAT_SEC ? { ...b, atSec: at } : b))
    .sort((a, b) => a.atSec - b.atSec);
  return { ...m, arriveSec: at, beats };
}

/**
 * How fast a walk its words time may go at most, in metres a second per metre of its walker's height: a brisk walk
 * (1.5 m/s for an adult of 1.7 m) for a timed one (timedWalks).
 */
export const TIMED_PACE = 0.9;

/**
 * Blocking `b` with the walks the words of the shots of `brief` time (checks.ts arrivalSaid: "steps a short pace to
 * frame right in the first second", "trailing boot settles beside it by mid-shot") arriving then, where they arrive
 * later (their `arriveSec`, else at their shot's end), the beats at their arrival with it (arrivedAt): no sooner than
 * TIMED_PACE of the walker's height a second carries it there (its brief's height, else an adult's), nor than 0.2 s.
 * The hiking film's round 51, C1·S7: "Rosie
 * lifts one boot clear of the grass and steps a short pace to frame right in the first second (0.48→0.52), plants
 * with a visible settle, then holds", blocked as a 0.4 m walk taking the whole 4 s shot: "Rosie walks the whole of S7
 * instead of one short pace".
 */
export function timedWalks(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const cast = new Map(brief.cast.map((c) => [c.id, c]));
  let changed = false;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const shot = brief.shots.find((s) => s.id === shotId);
    if (!shot) {
      shots[shotId] = marks;
      continue;
    }
    const words = [shot.description, shot.action].filter(Boolean).join('. ');
    const names = shot.castIds.flatMap((id) => (cast.has(id) ? [cast.get(id)!.name] : []));
    shots[shotId] = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => {
        const c = cast.get(id);
        if (!c || m.toX === null || m.toZ === null) return [id, m];
        const said = arrivalSaid(words, c.name, names, shot.durationSec);
        const now = m.arriveSec ?? shot.durationSec;
        if (said === null || said >= now - 1e-6) return [id, m];
        const h = c.heightM && c.heightM > 0 ? c.heightM : defaultActorHeight('adult');
        const at = Math.max(0.2, said, Math.hypot(m.toX - m.x, m.toZ - m.z) / (TIMED_PACE * h));
        if (at >= now - 1e-6) return [id, m];
        changed = true;
        return [id, arrivedAt(m, at, shot.durationSec)];
      }),
    );
  }
  return changed ? { ...b, shots } : b;
}

/**
 * Blocking `b` with the walks of those whose shot's words open them standing (words.ts opensStanding) setting off from
 * a stand: a mark that walks (MIN_WALK_M at least) posed to walk posed to stand, the walk's gait setting off from the
 * stance at the shot's first frame; a mark posed to walk is keyed so at its shot's key frame, a stride held until the
 * walk sets off (the hiking film's round 65, C3·S3: "Rosie STARTS with both boots together on the last boards … no
 * stride", blocked as a walk, its first frame a stride: "Rosie starts mid-stride on the deck, not on the S1 mark"). A
 * run keeps its pose: the import runs a mark posed to run.
 */
export function stoodStarts(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const names = new Map(brief.cast.map((c) => [c.id, c.name]));
  let changed = false;
  const shots: BriefBlocking['shots'] = { ...b.shots };
  for (const s of brief.shots) {
    const marks = b.shots[s.id];
    if (!marks) continue;
    const who = opensStanding(
      s.description,
      s.action,
      Object.keys(marks).flatMap((id) => (names.has(id) ? [names.get(id)!] : [])),
    );
    if (!who.length) continue;
    let any = false;
    const out = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => {
        if (
          !who.includes(names.get(id) ?? '') ||
          m.pose !== 'walk' ||
          m.toX === null ||
          m.toZ === null ||
          Math.hypot(m.toX - m.x, m.toZ - m.z) < MIN_WALK_M
        )
          return [id, m];
        any = true;
        return [id, { ...m, pose: 'stand' as const }];
      }),
    );
    if (any) {
      shots[s.id] = out;
      changed = true;
    }
  }
  return changed ? { ...b, shots } : b;
}

/** The poses that walk, which a walk that has arrived stands instead of (stoppedWalks). */
const WALKING_POSES: ReadonlySet<string> = new Set(['walk', 'run']);

/**
 * Blocking `b` with each beat at or after a walk's arrival (its mark's `arriveSec`) that poses its walker to walk or
 * run posed to stand instead: held, a walk's pose is a stride frozen mid-step (the hiking film's round 37, C2·S1: Rosie,
 * arrived at 1.55 s and posed to walk then, "holds a normal mid-stride walking pose in all three frames … no
 * weighted-back stop").
 */
export function stoppedWalks(b: BriefBlocking): BriefBlocking {
  let changed = false;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots))
    shots[shotId] = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => {
        const arrived = m.toX !== null && m.toZ !== null ? m.arriveSec : undefined;
        if (
          arrived === undefined ||
          !m.beats.some((x) => x.atSec >= arrived && x.pose && WALKING_POSES.has(x.pose))
        )
          return [id, m];
        changed = true;
        const beats = m.beats.map((x) =>
          x.atSec >= arrived && x.pose && WALKING_POSES.has(x.pose) ? { ...x, pose: 'stand' as const } : x,
        );
        return [id, { ...m, beats }];
      }),
    );
  return changed ? { ...b, shots } : b;
}

/** The gestures (upper body alone: characters HUMAN_GESTURES) a mark carried on from a lowered stance keeps it in. */
const GESTURES: ReadonlySet<string> = new Set(HUMAN_GESTURES);
/** The stances that lower one (seated, kneeling, crouched), which a gesture on the same mark after a cut keeps. */
const LOWERED: ReadonlySet<string> = new Set(['sit', 'sit_ground', 'kneel', 'crouch', 'half_crouch']);
/** How near (m) a mark stands to where its cast member ended the shot before for it to carry on from there. */
const SAME_MARK_M = 0.05;

/** The stances a kneel its words give replaces: on its feet. */
const KNELT_STANCES: ReadonlySet<string> = new Set(['stand', 'idle']);

/**
 * Blocking `b` with those whose shot's words kneel them (words.ts kneelers) kneeling in a mark that does not walk: one
 * posed on its feet (stand, idle) posed `kneel`, one posed a gesture (a reach, an offered hand: characters
 * HUMAN_GESTURES, but a hug) posed `kneel` with the gesture over it from the shot's first moment, as carriedStances
 * carries a lowered stance (the hiking film's rounds 61 to 64, C2·S5: "Rosie … down on ONE KNEE — rear knee on dirt …
 * an open palm-up paw held in clear air at his seated chest height", blocked as an offer_hand on her feet: "Rosie
 * stands instead of kneeling"). Its later beats are its own (a rise stands it).
 */
export function kneltStances(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const names = new Map(brief.cast.map((c) => [c.id, c.name]));
  let changed = false;
  const shots: BriefBlocking['shots'] = { ...b.shots };
  for (const s of brief.shots) {
    const marks = b.shots[s.id];
    if (!marks) continue;
    const who = kneelers(
      s.description,
      s.action,
      Object.keys(marks).flatMap((id) => (names.has(id) ? [names.get(id)!] : [])),
    );
    if (!who.length) continue;
    let any = false;
    const out = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => {
        if (!who.includes(names.get(id) ?? '') || (m.toX !== null && m.toZ !== null)) return [id, m];
        if (KNELT_STANCES.has(m.pose)) {
          any = true;
          return [id, { ...m, pose: 'kneel' as const }];
        }
        if (!GESTURES.has(m.pose) || m.pose === 'hug') return [id, m];
        // the gesture from the first moment: on a beat there of no pose of its own, else one of its own
        const first = m.beats.findIndex((x) => x.atSec <= 1e-6);
        const beats =
          first < 0
            ? [{ atSec: 0, pose: m.pose }, ...m.beats]
            : m.beats[first]!.pose
              ? m.beats
              : m.beats.map((x, j) => (j === first ? { ...x, pose: m.pose } : x));
        any = true;
        return [id, { ...m, pose: 'kneel' as const, beats }];
      }),
    );
    if (any) {
      shots[s.id] = out;
      changed = true;
    }
  }
  return changed ? { ...b, shots } : b;
}

/**
 * Blocking `b` with the marks of each shot of `brief` whose words open it on the last frame of the shot before it
 * (words.ts opensOnLastOf: "First frame identical to C2·S5's last") starting where the shot before left their cast
 * member (its walk's end, else its mark), where they start further off than SAME_MARK_M: its walk's end kept, the
 * stance it ended in carried on after (carriedStances). The hiking film's round 71, C2·S6: "First frame identical to
 * C2·S5's last … Rosie frame left in a grounded kneel", her mark blocked 0.41 m from where C2·S5 left her kneeling,
 * posed to offer a hand on her feet: "First frame does not match S5's last — Rosie is already standing".
 */
export function continuedStarts(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  let changed = false;
  const shots: BriefBlocking['shots'] = { ...b.shots };
  for (let i = 1; i < brief.shots.length; i++) {
    const s = brief.shots[i]!;
    if (opensOnLastOf(s.description, s.action) !== i) continue;
    const before = shots[brief.shots[i - 1]!.id];
    const marks = shots[s.id];
    if (!before || !marks) continue;
    let any = false;
    const out = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => {
        const was = before[id];
        if (!was) return [id, m];
        const [x, z] = was.toX !== null && was.toZ !== null ? [was.toX, was.toZ] : [was.x, was.z];
        if (Math.hypot(x - m.x, z - m.z) <= SAME_MARK_M) return [id, m];
        any = true;
        return [id, { ...m, x, z }];
      }),
    );
    if (any) {
      shots[s.id] = out;
      changed = true;
    }
  }
  return changed ? { ...b, shots } : b;
}

/**
 * Blocking `b` with each mark of a shot of `brief` posed a gesture (a reach, an offered hand: characters HUMAN_GESTURES)
 * where its cast member ended the shot before lowered (its last stance there, after its walk: sit, sit_ground, kneel,
 * crouch; that shot's own carried stance too) on the same mark (within SAME_MARK_M) posed that stance, the gesture over
 * it from the shot's first moment.
 * Keyed as the whole body (a mark's pose is never layered over the one before: rideo/import.ts), such a gesture stood
 * one lowered up across the cut (the hiking film's round 40, C2·S6: Sammy seated on the root at C2·S5's end and Rosie
 * crouched by him, posed to reach and to offer a hand at C2·S6's start, both standing at its first frame: "S6 opens
 * standing — the rise never happens").
 */
export function carriedStances(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  let changed = false;
  const shots: BriefBlocking['shots'] = { ...b.shots };
  for (let i = 1; i < brief.shots.length; i++) {
    // the shot before as carried itself: a stance carried over two cuts in a row (the hiking film's round 68, C2·S4 to
    // C2·S6: Sammy seated at C2·S4's end, posed to reach at C2·S5's start and C2·S6's, "Sammy is already standing at
    // the first frame of S6")
    const before = shots[brief.shots[i - 1]!.id];
    const shotId = brief.shots[i]!.id;
    const marks = b.shots[shotId];
    if (!before || !marks) continue;
    let any = false;
    const out = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => {
        const was = before[id];
        if (!was || !GESTURES.has(m.pose)) return [id, m];
        const end = was.toX !== null && was.toZ !== null ? [was.toX, was.toZ] : [was.x, was.z];
        if (Math.hypot(end[0]! - m.x, end[1]! - m.z) > SAME_MARK_M) return [id, m];
        const stance = [was.pose, ...[...was.beats].sort((x, y) => x.atSec - y.atSec).map((x) => x.pose)]
          .filter((p): p is BriefShotMark['pose'] => !!p && !GESTURES.has(p))
          .at(-1);
        if (!stance || !LOWERED.has(stance)) return [id, m];
        // the gesture from the first moment: on a beat there of no pose of its own, else one of its own
        const first = m.beats.findIndex((x) => x.atSec <= 1e-6);
        const beats =
          first < 0
            ? [{ atSec: 0, pose: m.pose }, ...m.beats]
            : m.beats[first]!.pose
              ? m.beats
              : m.beats.map((x, j) => (j === first ? { ...x, pose: m.pose } : x));
        any = true;
        return [id, { ...m, pose: stance, beats }];
      }),
    );
    if (any) {
      shots[shotId] = out;
      changed = true;
    }
  }
  return changed ? { ...b, shots } : b;
}
