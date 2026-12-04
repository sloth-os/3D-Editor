import type { BriefBlocking, BriefShotMark } from './blocking';
import type { SceneBrief } from './schema';
import { handsDown, pointRaised } from './words';

/*
 * A host's shot whose words keep the hands down (words.ts handsDown: "both paws hanging low and motionless at his
 * sides touching nothing", "arms at his sides") talks with them down: a mark posed `talk` (a gesture: the forearm
 * raised, the hand turned up) stands, and a beat's `talk` is left out, the beat kept for its turn or its look (the
 * hiking film's round 23: Sammy, his paws to hang still, "grips the rail post" with his talking hand; "his paw
 * reaches forward in the middle frame"). One whose words raise its point (words.ts pointRaised: "a rising
 * diagonal about 30 degrees ABOVE the shoulder line") points up: its `point` is a `point_up`, the arm 30° above
 * the shoulder line (round 23: "Point is flat and lands on the sign instead of up the trail").
 */

/**
 * Blocking `b` with the talk of the shots of `brief` whose words keep the hands down left out, and the points of
 * those whose words raise them raised (see above).
 */
export function quietHands(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const quiet = new Set(brief.shots.filter((s) => handsDown(s.description, s.action)).map((s) => s.id));
  const up = new Set(brief.shots.filter((s) => pointRaised(s.description, s.action)).map((s) => s.id));
  if (!quiet.size && !up.size) return b;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots))
    shots[shotId] =
      quiet.has(shotId) || up.has(shotId)
        ? Object.fromEntries(
            Object.entries(marks).map(([id, m]) => {
              const hushedM = quiet.has(shotId) ? hushed(m) : m;
              return [id, up.has(shotId) ? raised(hushedM) : hushedM];
            }),
          )
        : marks;
  return { ...b, shots };
}

/** Mark `m` with its points raised: posed or beat `point`, a `point_up`. */
function raised(m: BriefShotMark): BriefShotMark {
  return {
    ...m,
    pose: m.pose === 'point' ? 'point_up' : m.pose,
    beats: m.beats.map((x) => (x.pose === 'point' ? { ...x, pose: 'point_up' as const } : x)),
  };
}

/** Mark `m` without its talk: posed `talk`, it stands; a beat's `talk` left out, the beat kept for a turn or a look. */
function hushed(m: BriefShotMark): BriefShotMark {
  const beats = m.beats.flatMap((x) => {
    if (x.pose !== 'talk') return [x];
    const { pose: _talk, ...rest } = x;
    return rest.facingDeg !== undefined || rest.faceTo !== undefined || rest.lookAt !== undefined
      ? [rest]
      : [];
  });
  return { ...m, pose: m.pose === 'talk' ? 'stand' : m.pose, beats };
}
