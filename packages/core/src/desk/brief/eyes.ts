import type { BriefBlocking, BriefShotMark } from './blocking';
import type { SceneBrief } from './schema';
import { eyelinesOf } from './words';

/*
 * A look a host's shot's words aim at another of its cast (words.ts eyelinesOf: "eyeline off-screen left to Sammy",
 * "eyes off frame right after Sammy") that its blocking leaves ahead: each of the looker's beats there that looks ahead
 * (lookAt null) looks at that one instead, and a mark of it with no look at all is given one from the shot's first
 * moment. The desk looks at one the shot does not cast where it was last seen, and turns the look out toward the lens
 * where the words open the face (beats.ts). The hiking film's round 45: C3·S3 and C3·S6, "eyeline off-screen left to
 * Sammy", and C1·S6, "eyes off frame right after Sammy", each blocked looking ahead, the face then opened to the lens:
 * "Rosie never turns back to Sammy; eyeline goes to the lens".
 */

/** Blocking `b` with the looks the words of the shots of `brief` aim at another of the cast kept on it (see above). */
export function eyelinesKept(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const ids = new Map(brief.cast.map((c) => [c.name, c.id]));
  const names = new Map(brief.cast.map((c) => [c.id, c.name]));
  let changed = false;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const s = brief.shots.find((x) => x.id === shotId);
    const here = Object.keys(marks).filter((id) => names.has(id));
    const eyelines = s
      ? eyelinesOf(
          s.description,
          s.action,
          brief.cast.map((c) => c.name),
          here.map((id) => names.get(id)!),
        )
      : new Map<string, string>();
    if (!eyelines.size) {
      shots[shotId] = marks;
      continue;
    }
    shots[shotId] = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => {
        const target = ids.get(eyelines.get(names.get(id) ?? '') ?? '');
        if (!target || target === id) return [id, m];
        const kept = keptOn(m, target);
        if (kept !== m) changed = true;
        return [id, kept];
      }),
    );
  }
  return changed ? { ...b, shots } : b;
}

/** Mark `m` looking at `target` where it looks ahead, or from its first moment where it looks nowhere (see above). */
function keptOn(m: BriefShotMark, target: string): BriefShotMark {
  if (m.beats.some((x) => x.lookAt !== undefined)) {
    if (!m.beats.some((x) => x.lookAt === null)) return m;
    return { ...m, beats: m.beats.map((x) => (x.lookAt === null ? { ...x, lookAt: target } : x)) };
  }
  const first = m.beats.findIndex((x) => x.atSec <= 1e-6);
  const beats =
    first < 0
      ? [{ atSec: 0, lookAt: target }, ...m.beats]
      : m.beats.map((x, i) => (i === first ? { ...x, lookAt: target } : x));
  return { ...m, beats };
}
