import { describe, expect, it } from 'vitest';
import {
  EASING_INTERPOLATIONS,
  closeLoop,
  createFModifier,
  curveValue,
  cutCurve,
  fitKeys,
  freezeHandles,
  loopSeam,
  mapKeyTimes,
  mapKeyValues,
  mergeKeys,
  reverseKeys,
  shiftCurve,
  splitKeys,
  unrollCycles,
  withKeysAt,
  type FModifierData,
  type Interpolation,
  type KeyedCurve,
  type Keyframe,
  type KeyframeHandleType,
} from '../src';
import { hash32 } from '../src/generate/random';

/*
 * Editing keys without changing what they draw (anim/keys.ts): each test makes curves of every kind
 * of key from a hash, edits them and compares the values before and after, frame by frame.
 */

const rnd = (seed: number, k: number) => hash32(seed * 1013 + k) / 2 ** 32;

const HANDLES: KeyframeHandleType[] = ['AUTO_CLAMPED', 'AUTO', 'VECTOR', 'ALIGNED', 'FREE'];

/** `n` keys from frame ~1, 2 to 9 frames apart; `kinds`: the interpolations to choose from. */
function someKeys(seed: number, n: number, kinds: readonly Interpolation[] = ['BEZIER']): Keyframe[] {
  const out: Keyframe[] = [];
  let frame = 1 + Math.round(rnd(seed, 1) * 3);
  for (let i = 0; i < n; i++) {
    const r = (k: number) => rnd(seed, 10 * i + k);
    const key: Keyframe = {
      frame,
      value: r(2) * 4 - 2,
      interpolation: kinds[Math.floor(r(3) * kinds.length)],
    };
    if (r(4) > 0.4) {
      key.handle_left_type = HANDLES[Math.floor(r(5) * HANDLES.length)];
      key.handle_right_type = HANDLES[Math.floor(r(6) * HANDLES.length)];
      key.handle_left = [-r(7) * 3, r(8) - 0.5];
      key.handle_right = [r(9) * 3, r(4) - 0.5];
    }
    out.push(key);
    frame += 2 + Math.round(r(0) * 7);
  }
  return out;
}

const frames = (from: number, to: number, step = 0.25) =>
  Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);

/** Largest difference between two curves over some frames. */
function apart(a: (f: number) => number, b: (f: number) => number, at: number[]): number {
  return Math.max(...at.map((f) => Math.abs(a(f) - b(f))));
}
const of = (c: { keyframes: Keyframe[] } & Partial<KeyedCurve>) => (f: number) => curveValue(c, f)!;
const last = (keys: Keyframe[]) => keys[keys.length - 1].frame;

const KINDS: Interpolation[] = ['BEZIER', 'BEZIER', 'LINEAR', 'CONSTANT'];
const SEEDS = Array.from({ length: 40 }, (_, i) => i + 1);

describe('a key put into a curve', () => {
  it('leaves the curve as it was, whatever the keys and handles', () => {
    let cut = 0;
    for (const seed of SEEDS) {
      const keys = someKeys(seed, 6, KINDS);
      const before = JSON.stringify(keys);
      for (let k = 0; k < 4; k++) {
        const frame = keys[0].frame + rnd(seed, 900 + k) * (last(keys) - keys[0].frame);
        const out = splitKeys(keys, frame);
        if (!out) continue; // handles that would pass beyond the new key: sampled instead
        cut++;
        expect(out.length).toBe(keys.length + 1);
        expect(
          apart(of({ keyframes: keys }), of({ keyframes: out }), frames(0, last(keys) + 2)),
        ).toBeLessThan(1e-5);
      }
      expect(JSON.stringify(keys)).toBe(before);
    }
    expect(cut).toBeGreaterThan(130);
  });

  it('keeps automatic handles where they still give the curve', () => {
    // a straight rise: the automatic handles of the middle keys are the same with another key between
    const keys: Keyframe[] = [0, 1, 2, 3].map((i) => ({
      frame: 1 + 6 * i,
      value: i,
      interpolation: 'BEZIER',
    }));
    const out = splitKeys(keys, 10)!;
    expect(out.map((k) => k.frame)).toEqual([1, 7, 10, 13, 19]);
    expect(out.every((k) => k.handle_left_type === undefined)).toBe(true);
    expect(splitKeys(keys, 13)).toBe(keys);
    expect(splitKeys(keys, 25)).toBe(keys);
  });

  it('samples what cannot be cut: the values at whole frames stay', () => {
    for (const type of EASING_INTERPOLATIONS) {
      const keys: Keyframe[] = [
        { frame: 1, value: 0, interpolation: 'BEZIER' },
        { frame: 9, value: 2, interpolation: type, easing: 'EASE_IN_OUT' },
        { frame: 21, value: -1, interpolation: 'BEZIER' },
        { frame: 30, value: 3, interpolation: 'BEZIER' },
      ];
      expect(splitKeys(keys, 14)).toBeNull();
      const out = withKeysAt(keys, [14]);
      expect(apart(of({ keyframes: keys }), of({ keyframes: out }), frames(1, 30, 1))).toBeLessThan(1e-6);
      expect(out.some((k) => k.frame === 14)).toBe(true);
    }
  });

  it('a frozen key keeps its handles when its neighbours go', () => {
    const keys = someKeys(3, 5);
    const k = freezeHandles(keys, 2);
    const alone = [keys[1], k, keys[3]];
    const full = [...keys.slice(0, 2), k, ...keys.slice(3)];
    expect(k.handle_left).toBeDefined();
    expect(curveValue({ keyframes: full }, keys[2].frame + 0.5)).toBeCloseTo(
      curveValue({ keyframes: [...keys.slice(0, 2), keys[2], ...keys.slice(3)] }, keys[2].frame + 0.5)!,
      6,
    );
    expect(alone[1]).toBe(k);
  });
});

describe('cutting a range out of a curve', () => {
  const modifiers: FModifierData[][] = [
    [],
    [createFModifier('NOISE', { scale: 3, strength: 0.4, phase: 5 })],
    [createFModifier('STEPPED', { frame_step: 3, frame_offset: 1 })],
    [createFModifier('LIMITS', { use_min_x: true, min_x: 12, use_max_y: true, max_y: 0.7 })],
  ];

  it('gives the same values at every frame of the range', () => {
    for (const seed of SEEDS)
      for (const extrapolation of ['CONSTANT', 'LINEAR', 'CYCLIC'] as const) {
        const keys = someKeys(seed, 7, [...KINDS, 'SINE', 'BOUNCE']);
        const c: KeyedCurve = { keyframes: keys, extrapolation, modifiers: modifiers[seed % 4] };
        const from = -4 + Math.round(rnd(seed, 77) * 25);
        const to = from + 5 + Math.round(rnd(seed, 78) * 30);
        const part = cutCurve(c, from, to);
        expect(apart(of(c), of(part), frames(from, to))).toBeLessThan(1e-5);
      }
  });

  it('holds only the keys of the range where it can be cut', () => {
    const keys = someKeys(5, 12);
    const part = cutCurve({ keyframes: keys, extrapolation: 'CONSTANT' }, keys[3].frame + 1, keys[7].frame);
    expect(part.keyframes[0].frame).toBe(keys[3].frame + 1);
    expect(last(part.keyframes)).toBe(keys[7].frame);
    expect(part.keyframes).toHaveLength(5);
    // beyond the keys a constant curve is one key
    expect(cutCurve({ keyframes: keys, extrapolation: 'CONSTANT' }, 200, 220).keyframes).toHaveLength(1);
  });
});

describe('moving keys in time and value', () => {
  it('a shifted curve gives the same values later, whatever its modifiers', () => {
    const all: FModifierData[] = [
      createFModifier('NOISE', { scale: 4, strength: 0.5, offset: 2, depth: 2 }),
      createFModifier('NOISE', {
        strength: 1,
        use_restricted_range: true,
        frame_start: 5,
        frame_end: 20,
        blend_in: 3,
        blend_out: 6,
      }),
      createFModifier('STEPPED', { frame_step: 4, frame_offset: 3, use_frame_end: true, frame_end: 18 }),
      createFModifier('LIMITS', {
        use_min_x: true,
        min_x: 4,
        use_max_x: true,
        max_x: 22,
        use_min_y: true,
        min_y: -1,
      }),
      createFModifier('ENVELOPE', {
        control_points: [
          { frame: 3, min: -1, max: 1 },
          { frame: 18, min: 0, max: 0.2 },
        ],
      }),
      createFModifier('GENERATOR', { coefficients: [1, -0.2, 0.03, 0.001], use_additive: true }),
      createFModifier('GENERATOR', {
        mode: 'POLYNOMIAL_FACTORISED',
        coefficients: [0.1, 1, 0.2, -2],
        use_additive: true,
      }),
    ];
    for (const [i, m] of all.entries())
      for (const d of [37, -13.5]) {
        const c: KeyedCurve = { keyframes: someKeys(i + 1, 5), extrapolation: 'CONSTANT', modifiers: [m] };
        const moved = shiftCurve(c, d);
        expect(
          apart(of(c), (f) => of(moved)(f + d), frames(-2, 40, 0.5)),
          m.type,
        ).toBeLessThan(1e-6);
      }
  });

  it('a stretched range keeps its shape, and so does the curve beside it', () => {
    // frames 8 to 20 become 8 to 38, what follows moves along
    const map = (f: number) => (f <= 8 ? f : f <= 20 ? 8 + (f - 8) * 2.5 : f + 18);
    const inside = (a: Keyframe, b: Keyframe) =>
      (a.frame >= 8 && b.frame <= 20) || b.frame <= 8 || a.frame >= 20;
    for (const seed of SEEDS) {
      const keys = someKeys(seed, 8, ['BEZIER', 'LINEAR', 'SINE']);
      const ready = withKeysAt(keys, [8, 20]);
      const out = mapKeyTimes(ready, map, inside);
      expect(
        apart(of({ keyframes: ready }), (f) => of({ keyframes: out })(map(f)), frames(1, 40)),
      ).toBeLessThan(1e-5);
    }
  });

  it('values are scaled and moved with their handles', () => {
    const keys = someKeys(9, 6);
    const out = mapKeyValues(keys, -2, 3);
    expect(
      apart((f) => -2 * of({ keyframes: keys })(f) + 3, of({ keyframes: out }), frames(0, 40)),
    ).toBeLessThan(1e-9);
  });

  it('merging replaces keys at the same frame and keeps the order', () => {
    const k = (frame: number, value: number): Keyframe => ({ frame, value, interpolation: 'LINEAR' });
    const out = mergeKeys([k(10, 1), k(1, 0), k(20, 2)], [k(20.0004, 9), k(5, 5), k(30, 3)]);
    expect(out.map((x) => [x.frame, x.value])).toEqual([
      [1, 0],
      [5, 5],
      [10, 1],
      [20.0004, 9],
      [30, 3],
    ]);
  });
});

describe('backwards', () => {
  it('a reversed curve is the curve read from its end', () => {
    for (const seed of SEEDS) {
      const keys = someKeys(seed, 7, ['BEZIER', 'LINEAR', 'BACK', 'BOUNCE', 'ELASTIC', 'EXPO']);
      keys.forEach((k, i) => {
        if (i % 3 === 1) k.easing = 'EASE_IN_OUT';
        if (i % 3 === 2 && k.interpolation !== 'BEZIER') k.easing = 'EASE_OUT';
      });
      const [a, b] = [keys[0].frame, last(keys)];
      const out = reverseKeys(keys, a, b);
      expect(
        apart(of({ keyframes: keys }), (f) => of({ keyframes: out })(a + b - f), frames(a, b)),
      ).toBeLessThan(1e-5);
      expect(
        apart(of({ keyframes: keys }), of({ keyframes: reverseKeys(out, a, b) }), frames(a, b)),
      ).toBeLessThan(1e-5);
    }
  });

  it('holds stay holds', () => {
    const keys: Keyframe[] = [
      { frame: 1, value: 1, interpolation: 'CONSTANT' },
      { frame: 5, value: 2, interpolation: 'CONSTANT' },
      { frame: 9, value: 3, interpolation: 'BEZIER' },
      { frame: 13, value: 7, interpolation: 'BEZIER' },
    ];
    const out = reverseKeys(keys, 1, 13);
    const at = of({ keyframes: out });
    expect(at(1)).toBe(7);
    expect(at(5)).toBeCloseTo(3, 9); // arrives, then the held value takes over
    expect([6, 8, 8.9].map(at)).toEqual([2, 2, 2]);
    expect([9.5, 12].map(at)).toEqual([1, 1]);
  });
});

describe('repeating curves', () => {
  it('written out they give the same values', () => {
    for (const seed of SEEDS) {
      const keys = someKeys(seed, 5, ['BEZIER', 'LINEAR', 'SINE']);
      if (seed % 2) keys[4] = { ...keys[4], value: keys[0].value };
      const c: KeyedCurve = { keyframes: keys, extrapolation: 'CYCLIC' };
      const span = last(keys) - keys[0].frame;
      const from = keys[0].frame - 1.5 * span;
      const to = last(keys) + 2.25 * span;
      const out = { keyframes: unrollCycles(keys, from, to) };
      expect(apart(of(c), of(out), frames(Math.ceil(from), Math.floor(to), 0.5))).toBeLessThan(0.015);
    }
  });

  it('closing a loop removes the gap and the kink', () => {
    for (const seed of SEEDS) {
      const keys = someKeys(seed, 6);
      const [a, b] = [keys[0].frame, last(keys)];
      const closed = closeLoop({ keyframes: keys, extrapolation: 'CONSTANT' }, a, b, (b - a) / 2);
      const seam = loopSeam(of({ keyframes: closed.keyframes }), a, b);
      expect(closed.gap).toBeCloseTo(keys[5].value - keys[0].value, 9);
      expect(Math.abs(seam.gap)).toBeLessThan(1e-9);
      expect(Math.abs(seam.kink)).toBeLessThan(0.05);
      // the first half stays as it was
      const half = keys.filter((k) => k.frame <= a + (b - a) / 2 - 1).map((k) => [k.frame, k.value]);
      expect(closed.keyframes.slice(0, half.length).map((k) => [k.frame, k.value])).toEqual(half);
    }
  });

  it('a swing keeps its speed through the seam, which flat ends would stop', () => {
    // a sine of 24 frames keyed four times, the loop starting on its way up
    const keys: Keyframe[] = [0, 6, 12, 18, 24].map((f) => ({
      frame: 1 + f,
      value: Math.sin((2 * Math.PI * f) / 24),
      interpolation: 'BEZIER',
    }));
    const flat = loopSeam(of({ keyframes: keys }), 1, 25);
    expect(Math.abs(flat.kink)).toBeLessThan(0.1); // both ends stand still …
    const speed = (c: Keyframe[]) =>
      (curveValue({ keyframes: c }, 1.5)! - curveValue({ keyframes: c }, 1)!) / 0.5;
    expect(speed(keys)).toBeLessThan(0.1); // … where a sine is fastest
    const out = closeLoop({ keyframes: keys, extrapolation: 'CONSTANT' }, 1, 25, 6).keyframes;
    expect(speed(out)).toBeGreaterThan(0.15);
    expect(Math.abs(loopSeam(of({ keyframes: out }), 1, 25).kink)).toBeLessThan(0.02);
  });

  it('a loop cut out of a longer motion takes the slopes it had there', () => {
    const sine: Keyframe[] = Array.from({ length: 21 }, (_, i) => ({
      frame: 1 + 4 * i,
      value: Math.sin((2 * Math.PI * (4 * i)) / 24),
      interpolation: 'BEZIER',
    }));
    const out = closeLoop({ keyframes: sine, extrapolation: 'CONSTANT' }, 15, 39, 4);
    expect(Math.abs(out.gap)).toBeLessThan(1e-9);
    expect([out.keyframes[0].frame, last(out.keyframes)]).toEqual([15, 39]);
    expect(apart(of({ keyframes: sine }), of({ keyframes: out.keyframes }), frames(15, 39))).toBeLessThan(
      0.02,
    );
  });

  it('whole turns are no gap, and a wheel turns evenly', () => {
    const turn = 2 * Math.PI;
    const wheel: Keyframe[] = [
      { frame: 1, value: 0.3, interpolation: 'BEZIER' },
      { frame: 25, value: 0.3 + turn, interpolation: 'BEZIER' },
    ];
    const out = closeLoop({ keyframes: wheel, extrapolation: 'CONSTANT' }, 1, 25, 8, turn);
    expect(out.gap).toBeCloseTo(0, 9);
    expect(curveValue({ keyframes: out.keyframes }, 7)).toBeCloseTo(0.3 + turn / 4, 6);
  });
});

describe('keys found for samples', () => {
  const error = (keys: Keyframe[], v: number[], start: number) =>
    Math.max(...v.map((x, i) => Math.abs(curveValue({ keyframes: keys }, start + i)! - x)));

  it('follow the samples within the tolerance, with far fewer keys', () => {
    const walk = Array.from(
      { length: 241 },
      (_, i) => 0.5 * Math.sin(i * 0.26) + 0.12 * Math.sin(i * 0.52 + 1) + 0.002 * i,
    );
    for (const [tolerance, most] of [
      [0.02, 32],
      [0.002, 60],
      [1e-4, 125],
    ]) {
      const keys = fitKeys(walk, 11, tolerance);
      expect(error(keys, walk, 11)).toBeLessThanOrEqual(tolerance * 1.001);
      expect(keys.length).toBeLessThan(most);
      expect(keys[0].frame).toBe(11);
      expect(last(keys)).toBe(251);
    }
  });

  it('a stop, a straight move and a sharp landing get the keys they need', () => {
    // stands 20 frames, moves evenly 10, drops like a stone and lies still
    const v = Array.from({ length: 60 }, (_, i) =>
      i < 20 ? 1 : i < 30 ? 1 + (i - 20) * 0.1 : Math.max(0, 2 - ((i - 30) / 12) ** 2 * 2),
    );
    const keys = fitKeys(v, 1, 1e-4);
    expect(error(keys, v, 1)).toBeLessThan(1.01e-4);
    expect(keys.length).toBeLessThan(9);
    // the landing is a corner: fast before it, still after it
    const at = keys.find((k) => k.frame === 43)!;
    expect(at.interpolation).toBe('LINEAR');
    expect(at.handle_left![1] / at.handle_left![0]).toBeLessThan(-0.2);
  });

  it('standing still is one key, jumps are held', () => {
    expect(fitKeys([2, 2, 2.00001, 2], 1, 1e-3)).toHaveLength(1);
    expect(fitKeys([0, 0, 1, 1, 1, 0], 5, 0, true)).toEqual([
      { frame: 5, value: 0, interpolation: 'CONSTANT' },
      { frame: 7, value: 1, interpolation: 'CONSTANT' },
      { frame: 10, value: 0, interpolation: 'CONSTANT' },
    ]);
    expect(fitKeys([], 1, 0.1)).toEqual([]);
  });
});
