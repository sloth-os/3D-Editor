import { describe, expect, it } from 'vitest';
import type { ShotData } from '../src';
import { timeBetween } from '../src/history/scene-time';

/* By how much the scene's time of one state lies beside that of another: what the shots both have tell. */

type Frames = Record<string, [from: number, to: number]>;
const shots = (f: Frames): ShotData[] =>
  Object.entries(f).map(([id, [frame_start, frame_end]]) => ({ id, frame_start, frame_end }) as ShotData);
const then: Frames = { a: [1, 48], b: [49, 96], c: [97, 144], d: [145, 192] };
const between = (to: Frames, from = then) => timeBetween(shots(from), shots(to));

describe('the time between two states', () => {
  it('is none for the same shots, and is not known without a shot of both or in another order', () => {
    expect(between(then)).toEqual([]);
    expect(between({ x: [1, 48] })).toBeNull();
    expect(between({ a: [200, 247], b: [49, 96], c: [1, 48], d: [145, 192] })).toBeNull();
  });

  it('is put in where a shot is longer, and taken out where it is shorter, the last first', () => {
    const now: Frames = { a: [1, 72], b: [73, 120], c: [121, 158], d: [159, 206] };
    expect(between(now)).toEqual([{ cut: [{ from: 135, to: 144 }] }, { after: 48, delta: 24 }]);
    expect(between(then, now)).toEqual([{ after: 158, delta: 10 }, { cut: [{ from: 49, to: 72 }] }]);
  });

  it('is where it was round shots whose own ends were moved', () => {
    // the first frames away, the last ones, both by as much, and a cut rolled from one shot into the next
    expect(between({ ...then, b: [54, 96] })).toEqual([]);
    expect(between({ ...then, d: [150, 192] })).toEqual([]);
    expect(between({ ...then, a: [6, 48] })).toEqual([]);
    expect(between({ ...then, b: [54, 96], c: [102, 144] })).toEqual([]);
    expect(between({ ...then, b: [54, 101] })).toEqual([]);
    expect(between({ ...then, b: [49, 101], c: [102, 144] })).toEqual([]);
    const later: Frames = { a: [1, 72], b: [79, 120], c: [121, 168], d: [169, 216] };
    expect(between(later)).toEqual([{ after: 48, delta: 24 }]);
  });

  it('goes with shots that only one of them has', () => {
    const more: Frames = { a: [1, 48], x: [49, 60], b: [61, 108], c: [109, 156], d: [157, 204] };
    expect(between(more)).toEqual([{ after: 48, delta: 12 }]);
    expect(between(then, more)).toEqual([{ cut: [{ from: 49, to: 60 }] }]);
  });

  it('is put in within a shot where the keys of both say so, when nearly all say the same', () => {
    const now: Frames = { a: [1, 72], b: [73, 120], c: [121, 168], d: [169, 216] };
    const keys = [1, 10, 20, 20, 30, 40, 48].map((f) => [f, f > 20 ? f + 24 : f] as const);
    const at = (k: typeof keys) => timeBetween(shots(then), shots(now), k);
    expect(at(keys)).toEqual([{ after: 29, delta: 24 }]);
    expect(at([...keys, [45, 45]])).toEqual([{ after: 29, delta: 24 }]);
    const mixed = [30, 31, 32, 33, 34, 35, 36, 37].map((f) => [f, f % 2 ? f : f + 24] as const);
    expect(at(mixed)).toEqual([{ after: 48, delta: 24 }]);
    const back = keys.map(([a, b]) => [b, a] as const);
    expect(timeBetween(shots(now), shots(then), back)).toEqual([{ cut: [{ from: 30, to: 53 }] }]);
  });
});
