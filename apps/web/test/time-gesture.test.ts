import { describe, expect, it } from 'vitest';
import { IDLE, gesture, type GestureEvent, type GestureStep, type PointerAt } from '../src/ui/time/gesture';

/* The pointer gestures of the time canvas, without a page: what each run of events says to do. */

const at = (x: number, y: number, more: Partial<PointerAt> = {}): PointerAt => ({
  id: 1,
  x,
  y,
  t: 0,
  touch: false,
  button: 0,
  mods: { shift: false, ctrl: false, alt: false },
  ...more,
});
const down = (x: number, y: number, more?: Partial<PointerAt>): GestureEvent => ({
  type: 'down',
  p: at(x, y, more),
});
const move = (x: number, y: number, more?: Partial<PointerAt>): GestureEvent => ({
  type: 'move',
  p: at(x, y, more),
});
const up = (x: number, y: number, more?: Partial<PointerAt>): GestureEvent => ({
  type: 'up',
  p: at(x, y, more),
});
const finger = (id: number) => ({ id, touch: true });

function play(events: GestureEvent[]): { steps: GestureStep[]; names: string[]; phase: string } {
  let state = IDLE;
  const steps: GestureStep[] = [];
  for (const e of events) {
    const [next, out] = gesture(state, e);
    state = next;
    steps.push(...out);
  }
  return { steps, names: steps.map((s) => s.type), phase: state.phase };
}

describe('gestures on the time canvas', () => {
  it('a press that hardly moves is a click, two of them a double click, a third a new one', () => {
    const r = play([
      down(5, 5),
      move(6, 6),
      up(6, 6, { t: 80 }),
      down(6, 6, { t: 200 }),
      up(6, 6, { t: 260 }),
      down(6, 6, { t: 300 }),
      up(6, 6, { t: 350 }),
    ]);
    expect(r.names).toEqual(['press', 'click', 'press', 'click', 'press', 'click']);
    expect(r.steps.map((s) => (s.type === 'click' ? s.count : 0))).toEqual([0, 1, 0, 2, 0, 1]);
    const slow = play([down(5, 5), up(5, 5), down(5, 5, { t: 900 }), up(5, 5, { t: 950 })]);
    expect(slow.steps.at(-1)).toMatchObject({ type: 'click', count: 1 });
  });

  it('a drag starts once it has moved, says where it began and ends with one commit', () => {
    const r = play([down(5, 5), move(7, 5), move(20, 9), move(40, 9), up(41, 9)]);
    expect(r.names).toEqual(['press', 'drag', 'drag', 'commit']);
    expect(r.steps[1]).toMatchObject({ first: true, from: { x: 5 }, at: { x: 20 } });
    expect(r.steps[2]).toMatchObject({ first: false });
    expect(r.phase).toBe('idle');
  });

  it('Escape cancels it; the button still held does nothing more', () => {
    const r = play([down(5, 5), move(20, 5), { type: 'cancel' }, move(60, 5), up(60, 5)]);
    expect(r.names).toEqual(['press', 'drag', 'cancel']);
    expect(r.phase).toBe('idle');
  });

  it('a pointer the browser takes away cancels the drag, another one does not', () => {
    const r = play([down(5, 5), move(20, 5), { type: 'cancel', id: 9 }, { type: 'cancel', id: 1 }]);
    expect(r.names).toEqual(['press', 'drag', 'cancel']);
    expect(r.phase).toBe('idle');
  });

  it('a press whose end never came gives way to the next one', () => {
    const r = play([down(5, 5), move(20, 5), down(50, 5), up(50, 5)]);
    expect(r.names).toEqual(['press', 'drag', 'cancel', 'press', 'click']);
  });

  it('a long press is told once, and a drag after it knows it', () => {
    const r = play([
      down(5, 5, finger(1)),
      { type: 'hold' },
      { type: 'hold' },
      move(30, 5, finger(1)),
      up(30, 5, finger(1)),
    ]);
    expect(r.names).toEqual(['press', 'hold', 'drag', 'commit']);
    expect(r.steps[2]).toMatchObject({ held: true });
    expect(play([down(5, 5, finger(1)), { type: 'hold' }, up(5, 5, finger(1))]).names).toEqual([
      'press',
      'hold',
    ]);
  });

  it('two fingers zoom about their middle and move the picture; a drag under way is given up', () => {
    const r = play([
      down(100, 10, finger(1)),
      move(120, 10, finger(1)),
      down(220, 10, finger(2)),
      move(320, 30, finger(2)),
      up(320, 30, finger(2)),
      move(400, 10, finger(1)),
      up(400, 10, finger(1)),
    ]);
    expect(r.names).toEqual(['press', 'drag', 'cancel', 'pinch']);
    const pinch = r.steps[3] as Extract<GestureStep, { type: 'pinch' }>;
    expect(pinch).toMatchObject({ dx: 50, dy: 10, x: 220 });
    expect(pinch.k).toBeCloseTo(Math.hypot(200, 20) / 100);
    expect(r.phase).toBe('idle');
  });

  it('another mouse button during a press means nothing', () => {
    expect(play([down(5, 5), down(5, 5, { button: 2 }), move(30, 5), up(30, 5)]).names).toEqual([
      'press',
      'drag',
      'commit',
    ]);
  });
});
