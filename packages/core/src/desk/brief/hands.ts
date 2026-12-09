import type { BriefBlocking, BriefShotMark } from './blocking';
import type { SceneBrief } from './schema';
import { forearmGesturers, handsDown, offerKeptClear, pointRaised } from './words';

/*
 * A host's shot whose words keep the hands down (words.ts handsDown: "both paws hanging low and motionless at his
 * sides touching nothing", "arms at his sides") talks with them down: a mark posed `talk` (a gesture: the forearm
 * raised, the hand turned up) stands, and a beat's `talk` is left out, the beat kept for its turn or its look (the
 * hiking film's round 23: Sammy, his paws to hang still, "grips the rail post" with his talking hand; "his paw
 * reaches forward in the middle frame"). One whose words raise its point (words.ts pointRaised: "a rising
 * diagonal about 30 degrees ABOVE the shoulder line") points up: its `point` is a `point_up`, the arm 30° above
 * the shoulder line (round 23: "Point is flat and lands on the sign instead of up the trail"). One whose words lift
 * only its forearm, the elbow kept at its ribs (words.ts forearmGesturers), gestures with it: its `reach` or `point`
 * is a `talk`, the forearm raised and the paw open palm-up at chest height (round 33, C1·S6: "right elbow pinned to
 * her ribs and only her forearm lifting", her reach "a straight-arm point", the same as Sammy's), and so is its
 * `offer_hand` when nobody else stands in the shot to take it (round 34's: "a straight forward reach"), or its words
 * keep it clear of them (words.ts offerKeptClear: nobody takes it; round 70's C3·S8, "her near elbow softly bent and
 * her open palm offered low at hip height toward him, a head-width clear of his silhouette", reached straight-armed).
 */

/**
 * Blocking `b` with the talk of the shots of `brief` whose words keep the hands down left out, and the points of
 * those whose words raise them raised (see above).
 */
export function quietHands(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const quiet = new Set(brief.shots.filter((s) => handsDown(s.description, s.action)).map((s) => s.id));
  const up = new Set(brief.shots.filter((s) => pointRaised(s.description, s.action)).map((s) => s.id));
  // the shots whose words keep an offered hand clear of whom it is offered to: nobody takes it
  const clear = new Set(brief.shots.filter((s) => offerKeptClear(s.description, s.action)).map((s) => s.id));
  // by shot, the cast ids of those whose forearms gesture
  const names = new Map(brief.cast.map((c) => [c.id, c.name]));
  const forearms = new Map<string, Set<string>>();
  for (const s of brief.shots) {
    const cast = s.castIds.filter((id) => names.has(id));
    const who = forearmGesturers(
      s.description,
      s.action,
      cast.map((id) => names.get(id)!),
    );
    if (who.length) forearms.set(s.id, new Set(cast.filter((id) => who.includes(names.get(id)!))));
  }
  if (!quiet.size && !up.size && !forearms.size) return b;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots))
    shots[shotId] =
      quiet.has(shotId) || up.has(shotId) || forearms.has(shotId)
        ? Object.fromEntries(
            Object.entries(marks).map(([id, m]) => {
              const hushedM = quiet.has(shotId) ? hushed(m) : m;
              const raisedM = up.has(shotId) ? raised(hushedM) : hushedM;
              // a hand offered with nobody else in the shot to take it, or kept clear of them, is a gesture too
              const untaken = Object.keys(marks).length === 1 || clear.has(shotId);
              return [id, forearms.get(shotId)?.has(id) ? forearmed(raisedM, untaken) : raisedM];
            }),
          )
        : marks;
  return { ...b, shots };
}

/** The poses one whose words lift only its forearm gestures with it instead (a talk's forearm). */
const FOREARMED: ReadonlySet<string> = new Set(['reach', 'point', 'point_up']);

/** Mark `m` gesturing with its forearm: posed or beat `reach` or `point` (and `offer_hand` when `untaken`), a `talk`. */
function forearmed(m: BriefShotMark, untaken: boolean): BriefShotMark {
  const turned = (pose: string) => FOREARMED.has(pose) || (untaken && pose === 'offer_hand');
  return {
    ...m,
    pose: turned(m.pose) ? 'talk' : m.pose,
    beats: m.beats.map((x) => (x.pose && turned(x.pose) ? { ...x, pose: 'talk' as const } : x)),
  };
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
