import type { AcceptedFinding } from '../doc/film-types';
import type { SceneDoc } from '../doc/scene-doc';
import type { FilmFinding } from './checks';

/*
 * Findings that are as somebody wants them: the line crossed on purpose as she loses her footing, the take
 * of fourteen seconds. Each is kept where it belongs, with its shot or else with the film, with what it said
 * and why it is meant so. film.check tells it no longer, until it says something else.
 */

/** Accepted findings a shot, or the film beside its shots, keeps. */
export const MAX_ACCEPTED = 200;
/** Share by which a measure may change while a finding still says the same. */
const SAME = 0.1;
/** A measure among the words of a finding. Numbers of a name (shot 1-020, Lamp.001) are none. */
const MEASURE = /(?<![\w.-])\d+(?:\.\d+)?(?![\w-]|\.\d)/g;

/** Whether two findings of a kind tell the same: the same words, and measures not more than a tenth apart. */
export function saysTheSame(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.replace(MEASURE, '#') !== b.replace(MEASURE, '#')) return false;
  const [x, y] = [a, b].map((t) => (t.match(MEASURE) ?? []).map(Number));
  return x!.every((v, i) => Math.abs(v - y![i]!) <= SAME * Math.max(v, y![i]!));
}

type Told = Pick<FilmFinding, 'code' | 'shot' | 'strip' | 'message'>;

const keptAt = (doc: SceneDoc, shot: string | null): AcceptedFinding[] =>
  (shot ? doc.getShotFilm(shot).accepted : doc.getFilm().accepted) ?? [];
const keepAt = (doc: SceneDoc, shot: string | null, accepted: AcceptedFinding[]): void =>
  shot ? doc.updateShotFilm(shot, { accepted }) : doc.updateFilm({ accepted });
const about = (a: AcceptedFinding, f: Omit<Told, 'message'>): boolean =>
  a.code === f.code && (a.strip ?? null) === f.strip;

/** The findings with what somebody said of those that are meant so (`accepted`). */
export function markAccepted<F extends FilmFinding>(doc: SceneDoc, found: readonly F[]): F[] {
  const kept = new Map<string | null, AcceptedFinding[]>();
  return found.map(({ accepted: _, ...f }) => {
    let list = kept.get(f.shot);
    if (!list) kept.set(f.shot, (list = keptAt(doc, f.shot)));
    const a = list.find((x) => about(x, f) && saysTheSame(x.says, f.message));
    return (a ? { ...f, accepted: { why: a.why, ...(a.by && { by: a.by }) } } : f) as F;
  });
}

/** Keeps findings as meant. Returns those that had no place: a shot keeps no more than {@link MAX_ACCEPTED}. */
export function acceptFindings<F extends Told>(
  doc: SceneDoc,
  found: readonly F[],
  said: { why: string; by?: string },
): F[] {
  const late: F[] = [];
  for (const [shot, list] of byShot(found)) {
    let kept = keptAt(doc, shot);
    for (const f of list) {
      kept = kept.filter((a) => !(about(a, f) && saysTheSame(a.says, f.message)));
      if (kept.length >= MAX_ACCEPTED) {
        late.push(f);
        continue;
      }
      kept.push({
        code: f.code,
        says: f.message,
        why: said.why,
        ...(said.by && { by: said.by }),
        ...(f.strip && { strip: f.strip }),
      });
    }
    keepAt(doc, shot, kept);
  }
  return late;
}

/** What is accepted of a kind, at a shot, a strip or everywhere: told again from now on. Returns how many. */
export function tellAgain(
  doc: SceneDoc,
  which: { code: string; shots: readonly (string | null)[]; strip?: string; says?: string },
): number {
  let n = 0;
  for (const shot of which.shots) {
    const kept = keptAt(doc, shot);
    const left = kept.filter(
      (a) =>
        a.code !== which.code ||
        (which.strip !== undefined && a.strip !== which.strip) ||
        (which.says !== undefined && !saysTheSame(a.says, which.says)),
    );
    if (left.length === kept.length) continue;
    n += kept.length - left.length;
    keepAt(doc, shot, left);
  }
  return n;
}

function byShot<F extends Told>(found: readonly F[]): Map<string | null, F[]> {
  const out = new Map<string | null, F[]>();
  for (const f of found) out.set(f.shot, [...(out.get(f.shot) ?? []), f]);
  return out;
}
