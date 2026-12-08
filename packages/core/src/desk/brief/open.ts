import type { BriefBlocking, BriefShotMark } from './blocking';
import type { SceneBrief } from './schema';
import { opensToCamera, shotFraming, threeQuarterTurns } from './words';

/*
 * A host's two who face each other open to the audience (the stage's cheat): in a shot that is not over a
 * shoulder, two marks that neither walk nor hug, posed on their feet (OPEN_POSES), side by side as the audience
 * sees them (their line within 45° of across the set) and each facing the other within OPEN_FACING_DEG, are
 * each turned OPEN_DEG toward the audience (rideo's heading 0; OPEN_ASKED_DEG where the shot's words open the faces
 * to the camera), so a camera from the audience's side sees both faces three-quarters, not two profiles nose to
 * nose (the hiking film's round 22: "the figures are in pure profile nose-to-nose, so neither face reads to
 * camera"). Still facing each other's way, they agree with a plan
 * that faces them left and right. A beat that turns one of them to the other by `faceTo` turns it so opened too
 * (beats.ts).
 */

/** How far each of two who face each other turns toward the audience (degrees). */
export const OPEN_DEG = 25;
/**
 * How far, in a shot whose words open the faces to the camera (words.ts opensToCamera): each face then 50° off a lens
 * square to the pair, a three-quarter still on its side for the plan (plan.ts FACING_COS_TOWARD: 35°).
 */
export const OPEN_ASKED_DEG = 40;

/** How far two who face each other in `shot` open (OPEN_ASKED_DEG when its words ask, else OPEN_DEG). */
export function openDegOf(shot: Pick<SceneBrief['shots'][number], 'description' | 'action'>): number {
  return opensToCamera(shot.description, shot.action) ? OPEN_ASKED_DEG : OPEN_DEG;
}
/** How near each must face the other (degrees) for the pair to open. */
const OPEN_FACING_DEG = 30;
/** Poses two may open in: on their feet, free (not seated, kneeling, lying, hugging or walking). */
export const OPEN_POSES: ReadonlySet<string> = new Set([
  'stand',
  'idle',
  'check',
  'freeze',
  'talk',
  'look_up',
  'point',
  'wave',
  'reach',
  'offer_hand',
  'point_up',
  'arms_crossed',
  'hands_on_hips',
  'carry',
]);

/** The stances two may open in, under a gesture (a reach from a seat stays as it is). */
export const OPEN_STANCES: ReadonlySet<string> = new Set(['stand', 'idle', 'check', 'freeze']);

/** A heading (rideo degrees: 0 faces the audience, 90 faces +x) in [0, 360). */
const norm360 = (deg: number) => ((deg % 360) + 360) % 360;
/** The least turn (degrees, 0–180) between two headings. */
const apart = (a: number, b: number) => {
  const d = Math.abs(norm360(a) - norm360(b));
  return Math.min(d, 360 - d);
};
/** The heading from (x0, z0) to (x1, z1). */
export const headingTo = (x0: number, z0: number, x1: number, z1: number) =>
  norm360((Math.atan2(x1 - x0, z1 - z0) * 180) / Math.PI);

/**
 * Heading `deg` turned `by` degrees toward the audience (rideo 0), no further than it: a profile to the right (90)
 * opened 25° is 65, one to the left (270) is 295.
 */
export const openedHeading = (deg: number, by = OPEN_DEG): number => {
  const h = norm360(deg);
  if (h === 0 || h === 180) return h;
  return h < 180 ? Math.max(0, h - by) : Math.min(360, h + by) % 360;
};

/** Whether a pair's line (from one at (x0, z0) to one at (x1, z1)) runs across the set as the audience sees it. */
export const acrossTheSet = (x0: number, z0: number, x1: number, z1: number) =>
  Math.abs(x1 - x0) > Math.abs(z1 - z0);

/** The marks of blocking `b` turned as above (the shots of `brief` framed over a shoulder left alone). */
export function openPairs(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const opened = openedMarks(b, brief);
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const open = opened.get(shotId);
    const shot = brief.shots.find((s) => s.id === shotId);
    const by = shot ? openDegOf(shot) : OPEN_DEG;
    shots[shotId] = Object.fromEntries(
      Object.entries(marks).map(([id, m]) =>
        open?.has(id) ? [id, { ...m, facingDeg: openedHeading(m.facingDeg, by) }] : [id, m],
      ),
    );
  }
  return { ...b, shots };
}

/**
 * The marks of blocking `b` that open to the audience (see above; openPairs turns them): by shot id, the cast ids
 * of each pair that faces each other there. Their looks at each other open too (beats.ts openLookPoint).
 */
export function openedMarks(b: BriefBlocking, brief: SceneBrief): Map<string, Set<string>> {
  const overShoulder = new Set(
    brief.shots
      .filter((s) => shotFraming(s.framing, s.description, s.action) === 'over_shoulder')
      .map((s) => s.id),
  );
  const out = new Map<string, Set<string>>();
  for (const [shotId, marks] of Object.entries(b.shots)) {
    if (overShoulder.has(shotId)) continue;
    const free = (m: BriefShotMark) =>
      m.toX === null && OPEN_POSES.has(m.pose) && !m.beats.some((x) => x.pose === 'hug');
    const ids = Object.keys(marks).filter((id) => free(marks[id]!));
    for (const a of ids)
      for (const c of ids) {
        if (a >= c) continue;
        const [ma, mc] = [marks[a]!, marks[c]!];
        if (!acrossTheSet(ma.x, ma.z, mc.x, mc.z)) continue;
        if (apart(ma.facingDeg, headingTo(ma.x, ma.z, mc.x, mc.z)) > OPEN_FACING_DEG) continue;
        if (apart(mc.facingDeg, headingTo(mc.x, mc.z, ma.x, ma.z)) > OPEN_FACING_DEG) continue;
        const set = out.get(shotId) ?? new Set<string>();
        set.add(a).add(c);
        out.set(shotId, set);
      }
  }
  return out;
}

/**
 * How far a turn its shot's words make three-quarters toward a side of the frame opens from a profile toward the
 * audience (threeQuarterBeats): half way round, a three-quarter to a lens square to the set.
 */
export const THREE_QUARTER_DEG = 45;
/** How near a profile (degrees off rideo 90 or 270) a turn faces for threeQuarterBeats to open it. */
const THREE_QUARTER_PROFILE_DEG = 30;

/**
 * Blocking `b` with each turn the words of a shot of `brief` make three-quarters toward a side of the frame (words.ts
 * threeQuarterTurns: "both rotate three-quarters to face up-trail frame right") opened toward the audience: the last
 * beat of the one turned that faces it (facingDeg) within THREE_QUARTER_PROFILE_DEG of a profile to that side (rideo
 * 90: frame right; 270: frame left) faces THREE_QUARTER_DEG nearer the audience (openedHeading). A profile to that
 * side reads as no turn to it (the hiking film's round 35, C2·S6: the pair turned from each other to profiles up the
 * trail, hands joined, "in the last frame the pair are still square to each other"); one its blocking turns nowhere is
 * given the turn (turnedAtLast). Opened before the staging, so what the hands do is reached from the bodies turned
 * (reach.ts).
 */
export function threeQuarterBeats(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const turned = threeQuarterSides(brief);
  if (!turned.size) return b;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots))
    shots[shotId] = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => {
        const side = turned.get(shotId)?.get(id);
        const last = m.beats.findLastIndex((x) => x.facingDeg !== undefined);
        if (!side) return [id, m];
        if (last < 0)
          return [
            id,
            turnedAtLast(
              m,
              side,
              brief.shots.find((s) => s.id === shotId),
            ),
          ];
        const h = m.beats[last]!.facingDeg!;
        if (apart(h, side === 'right' ? 90 : 270) > THREE_QUARTER_PROFILE_DEG) return [id, m];
        const beats = m.beats.map((x, i) =>
          i === last ? { ...x, facingDeg: openedHeading(h, THREE_QUARTER_DEG) } : x,
        );
        return [id, { ...m, beats }];
      }),
    );
  return { ...b, shots };
}

/** The least time (s) before its shot's end a turn the words make and the blocking left out is given to come in. */
const TURN_ROOM_SEC = 0.4;

/**
 * Mark `m`, given the turn three-quarters toward `side` its shot's words make and its blocking left out (no beat of it
 * faces, turns to or looks at anything: threeQuarterBeats): at its last beat, or as its walk arrives when that is later (no earlier than
 * TURN_ROOM_SEC before its shot's end), facing THREE_QUARTER_DEG off a profile to that side toward the audience;
 * left as it is when its walk or its mark faces within THREE_QUARTER_PROFILE_DEG of that already. The hiking film's
 * round 39, C3·S3: "She then pivots her whole body to three-quarter facing frame LEFT", blocked with no turn, "in the
 * end frame her face marker still points frame RIGHT — the pivot to three-quarter frame left never happens".
 */
function turnedAtLast(
  m: BriefShotMark,
  side: 'left' | 'right',
  shot: SceneBrief['shots'][number] | undefined,
): BriefShotMark {
  // a look or a turn to something turns it already (beats.ts faceThreeQuarters takes that turn on through its camera)
  if (!shot || m.beats.some((x) => x.lookAt || x.faceTo)) return m;
  const want = openedHeading(side === 'right' ? 90 : 270, THREE_QUARTER_DEG);
  const walks = m.toX !== null && m.toZ !== null;
  const ends = walks ? headingTo(m.x, m.z, m.toX!, m.toZ!) : m.facingDeg;
  if (apart(ends, want) <= THREE_QUARTER_PROFILE_DEG) return m;
  const at = Math.min(
    shot.durationSec - TURN_ROOM_SEC,
    Math.max(walks ? (m.arriveSec ?? shot.durationSec) : 0, m.beats.at(-1)?.atSec ?? 0),
  );
  if (at <= 0) return m;
  const i = m.beats.findIndex((x) => Math.abs(x.atSec - at) < 1e-6);
  const beats =
    i >= 0
      ? m.beats.map((x, j) => (j === i ? { ...x, facingDeg: want } : x))
      : [...m.beats, { atSec: at, facingDeg: want }].sort((x, y) => x.atSec - y.atSec);
  return { ...m, beats };
}

/**
 * How near (degrees) the one an over-the-shoulder looks at faces the near one for seatedOverShoulder to turn it:
 * square to a lens behind the near one's shoulder (beats.ts OPENED_LENS_MIN_DEG).
 */
const SHOULDER_SQUARE_DEG = 35;

/**
 * Blocking `b` with the one each over-the-shoulder shot of `brief` looks at past the near one's shoulder (its planned
 * subject facing left or right; the near one's planned facing away) turned three-quarters to its planned side when it
 * sits in the shot (its mark or a beat posed `sit`), keeps its mark, turns no way (no beat with facingDeg or faceTo)
 * and faces the near one within SHOULDER_SQUARE_DEG: its heading THREE_QUARTER_DEG off the line to the near one (the
 * lens stands behind that one's shoulder) toward that side of a frame looking from the near one to it. Turned before
 * the staging, its seat is found for the body turned (contact.ts closeSits) and kept so into a next shot it sits on
 * in; one standing is turned through the solved camera (beats.ts faceOverShoulder). The hiking film's round 37,
 * C2·S4: Sammy, blocked facing Rosie and sitting down at 1.65 s, left square to the lens, "Sammy faces the lens;
 * spine not against the bark".
 */
export function seatedOverShoulder(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  let changed = false;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots)) {
    shots[shotId] = marks;
    const s = brief.shots.find((x) => x.id === shotId);
    if (!s || shotFraming(s.framing, s.description, s.action) !== 'over_shoulder') continue;
    const nearId = s.layout.find((p) => p.facing === 'away')?.castId;
    const near = nearId ? marks[nearId] : undefined;
    if (!near) continue;
    for (const p of s.layout) {
      const m = marks[p.castId];
      if ((p.facing !== 'left' && p.facing !== 'right') || !m || m.toX !== null) continue;
      if (m.pose !== 'sit' && !m.beats.some((x) => x.pose === 'sit')) continue;
      if (m.beats.some((x) => x.facingDeg !== undefined || x.faceTo !== undefined)) continue;
      if (apart(m.facingDeg, headingTo(m.x, m.z, near.x, near.z)) > SHOULDER_SQUARE_DEG) continue;
      // looking from the near one to it (x, z); the frame's right a right angle clockwise from it, seen from above
      // (rideo: from the audience, looking up the set, +x)
      const d = Math.hypot(m.x - near.x, m.z - near.z);
      if (d < 1e-6) continue;
      const look = [(m.x - near.x) / d, (m.z - near.z) / d] as const;
      const side = p.facing === 'right' ? 1 : -1;
      const a = (THREE_QUARTER_DEG * Math.PI) / 180;
      const fx = -Math.cos(a) * look[0] - side * Math.sin(a) * look[1];
      const fz = -Math.cos(a) * look[1] + side * Math.sin(a) * look[0];
      const facingDeg = norm360((Math.atan2(fx, fz) * 180) / Math.PI);
      shots[shotId] = { ...shots[shotId], [p.castId]: { ...m, facingDeg } };
      changed = true;
    }
  }
  return changed ? { ...b, shots } : b;
}

/**
 * By shot id of `brief`, the side of the frame its words turn each cast id three-quarters toward (words.ts
 * threeQuarterTurns).
 */
export function threeQuarterSides(brief: SceneBrief): Map<string, Map<string, 'left' | 'right'>> {
  const names = new Map(brief.cast.map((c) => [c.id, c.name]));
  const out = new Map<string, Map<string, 'left' | 'right'>>();
  for (const s of brief.shots) {
    const cast = s.castIds.filter((id) => names.has(id));
    const sides = threeQuarterTurns(
      s.description,
      s.action,
      cast.map((id) => names.get(id)!),
    );
    const ids = new Map<string, 'left' | 'right'>();
    for (const id of cast) {
      const side = sides.get(names.get(id)!);
      if (side) ids.set(id, side);
    }
    if (ids.size) out.set(s.id, ids);
  }
  return out;
}
