import type { BriefBlocking, BriefShotMark } from './blocking';
import type { SceneBrief } from './schema';
import { STEP_SHARE, STEP_SLACK, stepsKept } from '../checks';
import { defaultActorHeight } from '../characters';

/*
 * A walk a host's shot's words keep to a step stays one: one whose shot's words keep it to a step or on its mark
 * (checks.ts stepsKept, as its check reads them: "one step, no more than half a body width of screen travel", "no
 * travel along the deck") and whose walk there goes further than that check lets it (a step, STEP_SHARE of its height,
 * for each step it may take and STEP_SLACK more) walks one step from where it starts toward where it was going, at
 * its pace, arriving as much sooner; kept on its mark, it stands there, the walk left out. Its height is its brief's,
 * else an adult's. The hiking film's round 37, C3·S3: "one step, no more than half a body width of screen travel",
 * blocked as a 1.3 m walk across the deck through three re-blockings the desk's check told of it, "S3 is still a
 * walk, not a step-off and turn".
 */

/** Blocking `b` with the walks the words of the shots of `brief` keep to a step (or none) kept so. */
export function keptSteps(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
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
        const kept = c ? stepsKept(words, c.name, names) : null;
        const h = c?.heightM && c.heightM > 0 ? c.heightM : defaultActorHeight('adult');
        const k = kept ? keptTo(m, kept.steps, STEP_SHARE * h, shot.durationSec) : m;
        if (k !== m) changed = true;
        return [id, k];
      }),
    );
  }
  return changed ? { ...b, shots } : b;
}

/**
 * Mark `m`'s walk kept to `steps` steps of `step` metres (see above): `m` itself when it walks no further than the
 * check lets it. `duration`: its shot's (s), when the walk takes it all.
 */
function keptTo(m: BriefShotMark, steps: number, step: number, duration: number): BriefShotMark {
  if (m.toX === null || m.toZ === null) return m;
  const far = Math.hypot(m.toX - m.x, m.toZ - m.z);
  if (far <= (steps + STEP_SLACK) * step) return m;
  if (steps === 0) {
    const { arriveSec: _arrive, ...rest } = m;
    return { ...rest, toX: null, toZ: null, pose: m.pose === 'walk' || m.pose === 'run' ? 'stand' : m.pose };
  }
  const k = (steps * step) / far;
  return {
    ...m,
    toX: m.x + (m.toX - m.x) * k,
    toZ: m.z + (m.toZ - m.z) * k,
    arriveSec: Math.max(0.2, (m.arriveSec ?? duration) * k),
  };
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
