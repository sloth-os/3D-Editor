import { getShots } from '../desk/shots';
import { SHOT_FILM_MAP, SceneDoc } from '../doc/scene-doc';
import type { ShotData } from '../doc/types';
import { keepingMarks, rippleFilm, type TimeEdit } from '../film/ripple';

/*
 * The scene's time of two states of a project: time that was put into a shot, or taken out, moves everything after it,
 * so what somebody did at a frame of the one is at another frame of the other. The shots both have tell by how much.
 */

/** Where a shot of both states lies in each. */
interface Pair {
  from: number;
  to: number;
  /** By how many frames its first and its last one lie later in the other state. */
  start: number;
  end: number;
}

const pairsOf = (from: readonly ShotData[], to: readonly ShotData[]): Pair[] => {
  const other = new Map(to.map((s) => [s.id, s]));
  const pairs = from.flatMap((s): Pair[] => {
    const o = other.get(s.id);
    if (!o) return [];
    const [a, b] = [Math.round(s.frame_start), Math.round(s.frame_end)];
    return [{ from: a, to: b, start: Math.round(o.frame_start) - a, end: Math.round(o.frame_end) - b }];
  });
  pairs.sort((x, y) => x.from - y.from || x.to - y.to);
  // (of shots that show the same frames the first one tells)
  return pairs.filter((p, i) => !i || pairs.slice(0, i).every((q) => q.to < p.from));
};

/**
 * The time to put in and to take out, the last first, so that what one state has at a frame comes to where the other
 * has it; null when their shots do not tell: none is in both, or they lie in another order.
 */
export function timeBetween(from: readonly ShotData[], to: readonly ShotData[]): TimeEdit[] | null {
  const pairs = pairsOf(from, to);
  if (
    !pairs.length ||
    pairs.some((p, i) => i && p.from + p.start <= pairs[i - 1]!.from + pairs[i - 1]!.start)
  )
    return null;
  const shared = new Set(from.map((s) => s.id));
  for (const id of [...shared]) if (!to.some((s) => s.id === id)) shared.delete(id);
  /** Whether a shot that one of them alone has lies before a shot of both, and after the one before it. */
  const comesBetween = (i: number): boolean => {
    const [a, b] = [pairs[i - 1]!, pairs[i]!];
    const within = (list: readonly ShotData[], x: number, y: number) =>
      list.some((s) => !shared.has(s.id) && s.frame_start >= x && s.frame_end <= y);
    return within(from, a.from, b.to) || within(to, a.from + a.start, b.to + b.end);
  };
  const by: number[] = [];
  pairs.forEach((p, i) => {
    const before = by[i - 1] ?? 0;
    const next = pairs[i + 1]?.start;
    // a shot whose own ends were moved lies otherwise than those round it, and the scene is where it was
    const trimmed = p.end === before || next === before;
    const moved = i ? pairs[i - 1]!.end === p.start || next === p.start || comesBetween(i) : !trimmed;
    by.push(p.start !== before && (trimmed || !moved) ? before : p.start);
  });
  const edits: TimeEdit[] = [];
  for (let i = pairs.length - 1; i >= 0; i--) {
    const delta = by[i]! - (by[i - 1] ?? 0);
    if (!delta) continue;
    const first = pairs[i]!.from;
    edits.push(
      delta > 0
        ? { after: i ? Math.min(pairs[i - 1]!.to, first - 1) : first - 1, delta }
        : { cut: [{ from: first + delta, to: first - 1 }] },
    );
  }
  return edits;
}

/**
 * A copy of `doc`, and of the cuts put aside in it, with its scene's time as `other` has it: everybody does in a shot
 * what they did in it. `doc` itself when it is the same time; null when the shots do not tell. Whoever gets a copy
 * destroys it.
 */
export function inTimeOf(doc: SceneDoc, other: SceneDoc): SceneDoc | null {
  if (doc.getScene().fps !== other.getScene().fps) return null;
  const edits = timeBetween(getShots(doc), getShots(other));
  if (!edits?.length) return edits && doc;
  const copy = SceneDoc.fromUpdate(doc.encodeState());
  copy.transact(() => {
    // (an approval would hold on to the length of its shot)
    const film = copy.map(SHOT_FILM_MAP);
    for (const k of [...film.keys()]) if (k.endsWith(':approved')) film.delete(k);
    keepingMarks(copy, () => {
      for (const e of edits) rippleFilm(copy, e);
    });
  });
  return copy;
}
