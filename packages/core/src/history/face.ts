import {
  eventEnd,
  idleRange,
  type ExpressionEvent,
  type FaceEvent,
  type IdleEvent,
} from '../character/face-track';
import { sameFields } from '../library/records';
import type { Stretch } from './stretch';

/** An event of a face, `by` frames later. */
function laterEvent(e: FaceEvent, by: number): FaceEvent {
  if (!by) return e;
  const frame = e.frame + by;
  if (e.type === 'speech')
    return {
      ...e,
      frame,
      end: e.end + by,
      cues: e.cues.map(([f, v, s]): [number, number, number] => [f + by, v, s]),
    };
  if (e.type !== 'idle') return { ...e, frame };
  return {
    ...e,
    frame,
    end: e.end + by,
    ...(e.cut ? { cut: [e.cut[0] + by, e.cut[1] + by] as [number, number] } : {}),
  };
}

const isIdle = (e: FaceEvent): e is IdleEvent => e.type === 'idle';

/** What of an idle is seen between two frames. */
function idleWithin(e: IdleEvent, from: number, to: number): IdleEvent[] {
  const [a, b] = idleRange(e);
  const cut: [number, number] = [Math.max(a, from), Math.min(b, to)];
  if (cut[1] <= cut[0]) return [];
  if (cut[0] === a && cut[1] === b) return [e];
  const { cut: _c, ...whole } = e;
  return cut[0] === e.frame && cut[1] === e.end ? [whole] : [{ ...whole, cut }];
}

/**
 * Whether an event is one of the frames between two: a line that leads into them is, when most of it is in them, and
 * an expression that is there at once is one of the frame after its own.
 */
const isIn = (e: FaceEvent, from: number, to: number): boolean => {
  const at =
    e.type === 'speech'
      ? (e.frame + e.end) / 2
      : e.type === 'expression' && e.in <= 1
        ? e.frame + e.in
        : e.frame;
  return at >= from && at <= to;
};

/** The expression a face still has at a frame, from one that came before it. */
function expressionAt(events: readonly FaceEvent[], frame: number): ExpressionEvent | null {
  let out: ExpressionEvent | null = null;
  for (const e of events)
    if (e.type === 'expression' && e.frame < frame && (!out || e.frame >= out.frame)) out = e;
  return out && eventEnd(out) > frame ? out : null;
}

/** The same expression taken up at a frame in the middle of it. */
function takenUp(e: ExpressionEvent | null, frame: number): ExpressionEvent {
  if (!e)
    return { type: 'expression', frame: frame - 1, name: 'neutral', amount: 1, in: 1, hold: null, out: 1 };
  const hold = e.hold === null ? null : Math.max(0, e.frame + e.in + e.hold - frame);
  return { ...e, frame: frame - 1, in: 1, hold };
}

/**
 * The events of a face with those of a stretch put in the place of what it does there now; what it does before and
 * after it stays, also where one idle or one expression goes over the seam. Null: it does the same already.
 */
export function spliceFaceEvents(
  have: readonly FaceEvent[],
  then: readonly FaceEvent[],
  s: Stretch,
): FaceEvent[] | null {
  const [from, to] = [s.from + s.by, s.to + s.by];
  const was = then.map((e) => laterEvent(e, s.by));
  const parts = (list: readonly FaceEvent[]): FaceEvent[] =>
    list.flatMap((e): FaceEvent[] => (isIdle(e) ? idleWithin(e, from, to) : isIn(e, from, to) ? [e] : []));
  // (what is there from the first frame on is compared below)
  const later = (list: readonly FaceEvent[]) =>
    parts(list).filter((e) => e.type !== 'expression' || e.frame >= from);
  const [now, back] = [later(have), later(was)];
  const before = [expressionAt(have, from), expressionAt(was, from)] as const;
  const same = sameFields(takenUp(before[0], from), takenUp(before[1], from));
  if (same && sameFields(now, back)) return null;
  const rest = have.flatMap((e): FaceEvent[] =>
    isIdle(e)
      ? [...idleWithin(e, -Infinity, from - 1), ...idleWithin(e, to + 1, Infinity)]
      : isIn(e, from, to)
        ? []
        : [e],
  );
  const middle = [...(same ? [] : [takenUp(before[1], from)]), ...back];
  const next = [...rest, ...middle];
  const after = [expressionAt(have, to + 1), expressionAt(next, to + 1)] as const;
  const last = takenUp(after[0], to + 1);
  if (!sameFields(last, takenUp(after[1], to + 1))) next.push(last);
  return next
    .map((e, i) => [e, i] as const)
    .sort((a, b) => a[0].frame - b[0].frame || a[1] - b[1])
    .map(([e]) => e);
}
