import { getShots } from '../desk/shots';
import { SHOT_FILM_MAP, SceneDoc, fcurveKey } from '../doc/scene-doc';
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

/** Where the same key lies in both states. */
type KeyPair = readonly [from: number, to: number];

/** The keys of the curves that both states have, as far as nobody has added or removed one. */
function keyPairs(doc: SceneDoc, other: SceneDoc): KeyPair[] {
  return doc.listFCurves().flatMap((c) => {
    const o = other.getFCurve(fcurveKey(c));
    if (o?.keyframes.length !== c.keyframes.length) return [];
    return c.keyframes.map((k, i): KeyPair => [k.frame, o.keyframes[i]!.frame]);
  });
}

/** Frames that are as good as one. */
const NEAR = 0.01;
/** This share of the keys of a shot has to tell the same. */
const MOST = 0.8;

/**
 * The first frame that lies later (or earlier) by `delta` within the frames of a shot, where nearly all of the keys on
 * both sides say so: time goes in where nobody moves, seldom at the very end.
 */
function firstMoved(
  keys: readonly KeyPair[],
  from: number,
  to: number,
  by: number,
  delta: number,
): number | null {
  const told = keys.flatMap(([a, b]): [frame: number, moved: boolean][] => {
    if (a < from - NEAR || a > to + NEAR) return [];
    const moved = Math.abs(b - a - by - delta) < NEAR;
    return moved || Math.abs(b - a - by) < NEAR ? [[a, moved]] : [];
  });
  told.sort((x, y) => x[0] - y[0]);
  // those that agree when the time lies before a key: still ones before it, moved ones from it on
  let agree = told.filter(([, moved]) => moved).length;
  let best: { frame: number; agree: number } | null = null;
  told.forEach(([frame, moved], i) => {
    if (moved && frame > (told[i - 1]?.[0] ?? -Infinity) && agree > (best?.agree ?? 0))
      best = { frame, agree };
    agree += moved ? -1 : 1;
  });
  const { frame, agree: most } = best ?? { frame: 0, agree: 0 };
  return most >= MOST * told.length && most > 0 ? Math.ceil(frame - NEAR) : null;
}

/**
 * The time to put in and to take out, the last first, so that what one state has at a frame comes to where the other
 * has it; null when their shots do not tell: none is in both, or they lie in another order. `keys` tell where in a
 * shot it is; without them it is its end.
 */
export function timeBetween(
  from: readonly ShotData[],
  to: readonly ShotData[],
  keys: readonly KeyPair[] = [],
): TimeEdit[] | null {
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
    const last = pairs[i - 1]?.end;
    // a shot whose own ends were moved lies otherwise than those round it, and the scene is where it was
    if (p.start === before || p.end === before || next === before) by.push(before);
    else if (!i || last === p.start || next === p.start || comesBetween(i)) by.push(p.start);
    else by.push(last === p.end || last === next ? last! : before);
  });
  const edits: TimeEdit[] = [];
  for (let i = pairs.length - 1; i >= 0; i--) {
    const delta = by[i]! - (by[i - 1] ?? 0);
    if (!delta) continue;
    const next = pairs[i]!.from;
    const before = pairs[i - 1];
    const end = before ? Math.min(before.to, next - 1) : next - 1;
    const first = before && firstMoved(keys, before.from, end, by[i - 1]!, delta);
    edits.push(
      delta > 0
        ? { after: first ? first - 1 : end, delta }
        : { cut: [{ from: (first || next) + delta, to: (first || next) - 1 }] },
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
  const edits = timeBetween(getShots(doc), getShots(other), keyPairs(doc, other));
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
