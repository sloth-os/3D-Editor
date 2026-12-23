/*
 * What a hand does on a time canvas, as a pure reducer: pointer events in, the gesture's steps out
 * (docs/film-interface.md, "A time editor"). It keeps no timers and reads no clock; the canvas's
 * controller (time-canvas.ts) feeds it and acts on what it says.
 *
 *   idle → pressed → dragging → commit | cancel
 *              ↘ click, hold (then dragging, `held`)
 *   a second finger: pinching; after it, and after a cancelled drag, resting until all fingers are up
 */

export interface Mods {
  shift: boolean;
  /** Ctrl, or ⌘. */
  ctrl: boolean;
  alt: boolean;
}

export interface PointerAt {
  id: number;
  x: number;
  y: number;
  /** Milliseconds, of any clock that only goes forward. */
  t: number;
  touch: boolean;
  /** 0 left, 1 middle, 2 right. */
  button: number;
  mods: Mods;
}

export type GestureEvent =
  | { type: 'down' | 'move' | 'up'; p: PointerAt }
  /** The browser took the pointer `id` away, or (without one) the person pressed Escape. */
  | { type: 'cancel'; id?: number }
  /** The time of a long press is over. */
  | { type: 'hold' };

export type GestureStep =
  | { type: 'press'; at: PointerAt }
  | { type: 'click'; at: PointerAt; count: 1 | 2 }
  | { type: 'hold'; at: PointerAt }
  /** `first`: the drag begins with this step; `held`: after a long press. */
  | { type: 'drag'; from: PointerAt; at: PointerAt; first: boolean; held: boolean }
  | { type: 'commit'; from: PointerAt; at: PointerAt }
  | { type: 'cancel' }
  /** Two fingers: how far their middle went, where it is now, and by what factor they moved apart. */
  | { type: 'pinch'; dx: number; dy: number; x: number; k: number };

interface Click {
  x: number;
  y: number;
  t: number;
}

export type GestureState =
  | { phase: 'idle'; last: Click | null }
  | { phase: 'pressed'; from: PointerAt; at: PointerAt; held: boolean; last: Click | null }
  | { phase: 'dragging'; from: PointerAt; at: PointerAt; held: boolean }
  | { phase: 'pinching'; a: PointerAt; b: PointerAt }
  | { phase: 'resting'; down: readonly number[] };

export const IDLE: GestureState = { phase: 'idle', last: null };

/** Pixels a pointer moves before a press is a drag. */
const SLOP = 3;
const TOUCH_SLOP = 8;
/** Milliseconds between the clicks of a double click, and pixels between their places. */
const DOUBLE_MS = 350;
const DOUBLE_REACH = 6;
const DOUBLE_TOUCH_REACH = 24;
/** Milliseconds a finger rests before the press is a long one. */
export const HOLD_MS = 500;

const far = (a: { x: number; y: number }, b: { x: number; y: number }, by: number) =>
  Math.hypot(a.x - b.x, a.y - b.y) > by;
const apart = (a: PointerAt, b: PointerAt) => Math.max(24, Math.hypot(a.x - b.x, a.y - b.y));

const rest = (down: readonly number[]): GestureState => (down.length ? { phase: 'resting', down } : IDLE);

export function gesture(s: GestureState, e: GestureEvent): [GestureState, GestureStep[]] {
  const none: [GestureState, GestureStep[]] = [s, []];
  switch (s.phase) {
    case 'idle':
      if (e.type !== 'down') return none;
      return [
        { phase: 'pressed', from: e.p, at: e.p, held: false, last: s.last },
        [{ type: 'press', at: e.p }],
      ];

    case 'pressed':
    case 'dragging': {
      const id = s.from.id;
      const dragging = s.phase === 'dragging';
      const cancelled: GestureStep[] = dragging ? [{ type: 'cancel' }] : [];
      if (e.type === 'cancel') {
        if (e.id !== undefined && e.id !== id) return none;
        return [rest(e.id === undefined ? [id] : []), cancelled];
      }
      if (e.type === 'hold') {
        if (dragging || s.held) return none;
        return [{ ...s, held: true }, [{ type: 'hold', at: s.at }]];
      }
      if (e.type === 'down') {
        // a second finger takes a press or a drag over; another button of a mouse means nothing
        if (e.p.id !== id && s.from.touch && e.p.touch)
          return [{ phase: 'pinching', a: s.at, b: e.p }, cancelled];
        // the end of the last press never came: this one is a new one
        if (e.p.id === id && s.from.button === e.p.button)
          return [
            { phase: 'pressed', from: e.p, at: e.p, held: false, last: null },
            [...cancelled, { type: 'press', at: e.p }],
          ];
        return none;
      }
      if (e.p.id !== id) return none;
      if (e.type === 'move') {
        if (dragging)
          return [{ ...s, at: e.p }, [{ type: 'drag', from: s.from, at: e.p, first: false, held: s.held }]];
        if (!far(s.from, e.p, s.from.touch ? TOUCH_SLOP : SLOP)) return [{ ...s, at: e.p }, []];
        return [
          { phase: 'dragging', from: s.from, at: e.p, held: s.held },
          [{ type: 'drag', from: s.from, at: e.p, first: true, held: s.held }],
        ];
      }
      if (s.phase === 'dragging') return [IDLE, [{ type: 'commit', from: s.from, at: e.p }]];
      if (s.held) return [IDLE, []];
      const reach = e.p.touch ? DOUBLE_TOUCH_REACH : DOUBLE_REACH;
      const twice = s.last !== null && e.p.t - s.last.t <= DOUBLE_MS && !far(s.last, e.p, reach);
      return [
        { phase: 'idle', last: twice ? null : { x: e.p.x, y: e.p.y, t: e.p.t } },
        [{ type: 'click', at: e.p, count: twice ? 2 : 1 }],
      ];
    }

    case 'pinching': {
      if (e.type === 'move') {
        const { a, b } = s;
        const isA = e.p.id === a.id;
        if (!isA && e.p.id !== b.id) return none;
        const [na, nb] = isA ? [e.p, b] : [a, e.p];
        const x = (na.x + nb.x) / 2;
        return [
          { phase: 'pinching', a: na, b: nb },
          [
            {
              type: 'pinch',
              dx: x - (a.x + b.x) / 2,
              dy: (na.y + nb.y - a.y - b.y) / 2,
              x,
              k: apart(na, nb) / apart(a, b),
            },
          ],
        ];
      }
      if (e.type === 'up' || e.type === 'cancel') {
        const gone = e.type === 'up' ? e.p.id : e.id;
        return [rest([s.a.id, s.b.id].filter((id) => id !== gone)), []];
      }
      return none;
    }

    case 'resting': {
      if (e.type === 'up' || (e.type === 'cancel' && e.id !== undefined)) {
        const gone = e.type === 'up' ? e.p.id : e.id;
        return [rest(s.down.filter((id) => id !== gone)), []];
      }
      if (e.type === 'down') {
        if (s.down.includes(e.p.id)) return gesture(IDLE, e);
        return [{ phase: 'resting', down: [...s.down, e.p.id] }, []];
      }
      return none;
    }
  }
}
