import type { BriefBlocking, BriefShotMark } from './blocking';
import type { SceneBrief } from './schema';
import { heldOnTheirFeet } from './words';

/*
 * A trip a host's shot's words hold to its end stays on its feet: one whose words hold the action to the shot's end
 * on their feet (words.ts heldOnTheirFeet: "HOLD to the final frame", in a shot whose words set nobody down) keeps
 * the stumble to the cut, so a beat's pose after it is left out, the beat kept for its turn or its look; the stumble
 * is then its shot's last pose and lands on what it falls against (contact.ts closeTrips). A pose that sets one down
 * ends the trip in a collapse (the hiking film's rounds 34 and 35, C2·S1: Sammy's trip, "HOLD to the final frame",
 * blocked with a sit on the ground a second after it, "Trip ends in a collapse on the ground, not a standing
 * brace"); any other stands it up, a gesture too, keyed as the whole body on one standing still (round 45's: a hug of
 * the pine a quarter of a second after the trip, "The trip is not staged — Sammy stands upright at the trunk").
 * stage.ts leaves them out as it reads the blocking, before steps.ts carriedStances, so the next shot does not open
 * in a stance left out here (round 45's C2·S2: the hug carried on from the sit left out of C2·S1).
 */

/** Blocking `b` with the trips of the shots of `brief` that their words hold to the end kept on their feet. */
export function heldTrips(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const names = new Map(brief.cast.map((c) => [c.id, c.name]));
  // by shot, the cast ids of those its words hold on their feet
  const held = new Map<string, Set<string>>();
  for (const s of brief.shots) {
    const cast = s.castIds.filter((id) => names.has(id));
    const who = heldOnTheirFeet(
      s.description,
      s.action,
      cast.map((id) => names.get(id)!),
    );
    if (who.length) held.set(s.id, new Set(cast.filter((id) => who.includes(names.get(id)!))));
  }
  if (!held.size) return b;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots))
    shots[shotId] = held.has(shotId)
      ? Object.fromEntries(
          Object.entries(marks).map(([id, m]) => [id, held.get(shotId)!.has(id) ? keptUp(m) : m]),
        )
      : marks;
  return { ...b, shots };
}

/** Mark `m` held in its stumble: a later beat's pose that would end it left out (see above). */
function keptUp(m: BriefShotMark): BriefShotMark {
  const trip = m.pose === 'stumble' ? 0 : m.beats.find((x) => x.pose === 'stumble')?.atSec;
  if (trip === undefined) return m;
  const beats = m.beats.flatMap((x) => {
    if (x.atSec <= trip || !x.pose || x.pose === 'stumble') return [x];
    const { pose: _ended, ...rest } = x;
    return rest.facingDeg !== undefined || rest.faceTo !== undefined || rest.lookAt !== undefined
      ? [rest]
      : [];
  });
  return beats.length === m.beats.length && beats.every((x, i) => x === m.beats[i]) ? m : { ...m, beats };
}
