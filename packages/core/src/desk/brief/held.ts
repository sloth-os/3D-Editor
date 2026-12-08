import type { BriefBlocking, BriefPiece, BriefShotMark } from './blocking';
import type { SceneBrief } from './schema';
import { bracedOn, heldOnTheirFeet } from './words';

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

/**
 * A trip a host's shot's words brace on a tree or a set piece faces it: one whose words set its paws or hands on the
 * bark, a trunk or a piece (words.ts bracedOn: "chest and BOTH paws flat on the bark") faces the nearest piece of the
 * blocking they name within BRACE_NEAR_M of its mark (for the bark, a trunk or a tree: one whose model or label is a
 * tree's, BRACE_TREE_HEIGHT_M high at least), from its stumble on while the stumble holds: its turns then faced to
 * it, its looks kept, so contact.ts closeTrips lands it on what it braces on and a look at one of the cast behind it
 * goes over the shoulder (beats.ts shoulderLookPoint). The hiking film's rounds 58 and 59, C2·S2: "chest and BOTH paws
 * flat on the bark … head already swung a full 90 degrees back over his LEFT shoulder", blocked as a stumble facing
 * Rosie, away from the pine it braces on: "The brace has no contact — Sammy reaches into empty air" (critical), and
 * "Pose flips between the trip and its hold" from C2·S1's trip into the pine.
 */
export function bracedTrips(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const names = new Map(brief.cast.map((c) => [c.id, c.name]));
  let changed = false;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const shot = brief.shots.find((s) => s.id === shotId);
    const cast = shot ? shot.castIds.filter((id) => names.has(id)) : [];
    // words naming one of the cast the shot does not have are not its one member's
    const on = shot
      ? bracedOn(
          shot.description,
          shot.action,
          [...names.values()],
          cast.length === 1 ? names.get(cast[0]!)! : null,
        )
      : new Map<string, string[]>();
    shots[shotId] = on.size
      ? Object.fromEntries(
          Object.entries(marks).map(([id, m]) => {
            const words = on.get(names.get(id) ?? '') ?? [];
            const piece = words.length ? bracedPiece(b.pieces, words, m) : null;
            const k = piece ? facedTo(m, piece) : m;
            if (k !== m) changed = true;
            return [id, k];
          }),
        )
      : marks;
  }
  return changed ? { ...b, shots } : b;
}

/** How far (m) from a stumble's mark the side of what its words brace it on may stand (bracedTrips). */
const BRACE_NEAR_M = 1.5;
/** The least height (m) of a tree a stumble's words brace it on by its bark or trunk: not a root at its foot. */
const BRACE_TREE_HEIGHT_M = 1;
/** Words of a tree's wood or a tree (bracedOn's): a brace on a tree. */
const TREE_WORDS: ReadonlySet<string> = new Set([
  'bark',
  'trunk',
  'trunks',
  'tree',
  'trees',
  'pine',
  'pines',
  'oak',
  'birch',
  'spruce',
  'fir',
  'cedar',
  'maple',
]);
/** A tree's model or label. */
const TREE_OF = /tree|pine|oak|birch|spruce|\bfir\b|cedar|maple|trunk|palm/;

/** The piece of `pieces` the words `words` (bracedOn's) brace mark `m` on, the nearest within BRACE_NEAR_M; else null. */
function bracedPiece(
  pieces: readonly BriefPiece[],
  words: readonly string[],
  m: BriefShotMark,
): BriefPiece | null {
  const tree = words.some((w) => TREE_WORDS.has(w));
  let best: { p: BriefPiece; off: number } | null = null;
  for (const p of pieces) {
    const label = p.label.toLowerCase();
    const named = tree
      ? p.height >= BRACE_TREE_HEIGHT_M && TREE_OF.test(`${(p.model ?? '').toLowerCase()} ${label}`)
      : words.some((w) => new RegExp(`\\b${w.replace(/s$/, '')}s?\\b`).test(label));
    if (!named) continue;
    const off = Math.max(0, Math.hypot(p.x - m.x, p.z - m.z) - Math.min(p.width, p.depth) / 2);
    if (off > BRACE_NEAR_M || (best && off >= best.off)) continue;
    best = { p, off };
  }
  return best?.p ?? null;
}

/**
 * Mark `m` faced to piece `p` from its stumble on (its own pose, else its first beat posed so) while the stumble holds
 * (to a beat posing it otherwise): those beats' turns, and the stumbles among them, faced to it, their looks kept; a
 * mark that stumbles where it stands faced to it too. `m` itself when it does not stumble or is faced so already.
 */
function facedTo(m: BriefShotMark, p: BriefPiece): BriefShotMark {
  const order = [...m.beats].sort((a, b) => a.atSec - b.atSec);
  const from = m.pose === 'stumble' ? 0 : order.find((x) => x.pose === 'stumble')?.atSec;
  if (from === undefined) return m;
  const turned = new Set<(typeof m.beats)[number]>();
  for (const x of order) {
    if (x.atSec < from) continue;
    if (x.pose && x.pose !== 'stumble') break;
    if ((x.pose === 'stumble' || x.facingDeg !== undefined || x.faceTo !== undefined) && x.faceTo !== p.id)
      turned.add(x);
  }
  const heading = (Math.atan2(p.x - m.x, p.z - m.z) * 180) / Math.PI;
  const standing = m.pose === 'stumble' && m.toX === null && Math.abs(m.facingDeg - heading) > 1e-6;
  if (!turned.size && !standing) return m;
  return {
    ...m,
    facingDeg: standing ? heading : m.facingDeg,
    beats: m.beats.map((x) => {
      if (!turned.has(x)) return x;
      const { facingDeg: _turn, ...rest } = x;
      return { ...rest, faceTo: p.id };
    }),
  };
}
