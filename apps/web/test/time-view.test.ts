import { describe, expect, it } from 'vitest';
import {
  MAX_PPF,
  clampView,
  fitRange,
  formatFrame,
  frameToX,
  nearest,
  pageTo,
  panBy,
  showsFrame,
  snapFrame,
  sortedFrames,
  ticks,
  xToFrame,
  zoomAt,
  type TimeCount,
} from '../src/ui/time/time-view';

/* The maths of the time canvas: fitting, zooming at the pointer, rulers in three units, snapping. */

const frames: TimeCount = { unit: 'frames', fps: 24, origin: 1 };
const seconds: TimeCount = { unit: 'seconds', fps: 24, origin: 1 };
const timecode: TimeCount = { unit: 'timecode', fps: 24, origin: 1 };

describe('the view of the time', () => {
  it('fits a range with room at both ends', () => {
    const v = fitRange({ start: 1, end: 250 }, 1000);
    expect(frameToX(v, -4)).toBeCloseTo(0);
    expect(frameToX(v, 255)).toBeCloseTo(1000);
  });

  it('puts a range too short for the closest zoom in the middle', () => {
    const v = fitRange({ start: 10, end: 10 }, 4000);
    expect(v.ppf).toBe(MAX_PPF);
    expect(frameToX(v, 10)).toBeCloseTo(2000);
  });

  it('keeps the frame under the pointer when it zooms, also at the closest zoom', () => {
    let v = fitRange({ start: 1, end: 14_400 }, 1200);
    for (let i = 0; i < 40; i++) {
      const under = xToFrame(v, 321);
      v = zoomAt(v, 321, 1.7);
      expect(xToFrame(v, 321)).toBeCloseTo(under, 6);
    }
    expect(v.ppf).toBe(MAX_PPF);
  });

  it('pans with the hand and never loses the range', () => {
    const range = { start: 1, end: 100 };
    const v = { t0: 0, ppf: 10 };
    expect(frameToX(panBy(v, 50), 20)).toBeCloseTo(frameToX(v, 20) + 50);
    const lost = clampView(panBy(v, 100_000), range, 500);
    expect(showsFrame(lost, range.start, 500)).toBe(true);
    expect(showsFrame(clampView(panBy(v, -100_000), range, 500), range.end, 500)).toBe(true);
    expect(clampView(v, range, 500)).toBe(v);
  });

  it('turns the page to a frame that left the picture', () => {
    const v = { t0: 0, ppf: 10 };
    expect(showsFrame(v, 80, 600)).toBe(false);
    expect(frameToX(pageTo(v, 80, 600), 80)).toBeCloseTo(60);
  });
});

describe('the ruler', () => {
  it('names round frames, seconds and timecodes', () => {
    expect(formatFrame(48, frames)).toBe('48');
    // the first frame of the scene is the zero of the clock
    expect(formatFrame(1, seconds)).toBe('0:00');
    expect(formatFrame(49, seconds)).toBe('0:02');
    expect(formatFrame(55, seconds)).toBe('0:02+06');
    expect(formatFrame(55, timecode)).toBe('00:02:06');
    expect(formatFrame(1 + 24 * 3725, timecode)).toBe('01:02:05:00');
    expect(formatFrame(-23, seconds)).toBe('-0:01');
    // 23.976 fps count 24 frames a second
    expect(formatFrame(25, { unit: 'timecode', fps: 23.976, origin: 1 })).toBe('00:01:00');
  });

  it('has room for its labels at every zoom, in every unit', () => {
    for (const count of [frames, seconds, timecode])
      for (let ppf = 0.002; ppf < MAX_PPF; ppf *= 1.6) {
        const v = { t0: -7, ppf };
        const list = ticks(v, 1000, count);
        const named = list.filter((t) => t.label !== null);
        expect(list.length, `${count.unit} ${ppf}`).toBeLessThan(260);
        if (ppf > 0.02) expect(named.length, `${count.unit} ${ppf}`).toBeGreaterThan(1);
        for (let i = 1; i < named.length; i++) {
          const gap = (named[i].frame - named[i - 1].frame) * ppf;
          expect(gap, `${count.unit} ${ppf}`).toBeGreaterThanOrEqual(named[i].label!.length * 5.5);
        }
        for (const t of list) expect(Number.isInteger(t.frame)).toBe(true);
      }
  });

  it('puts the lines of seconds on whole seconds from the first frame', () => {
    const named = ticks({ t0: 0, ppf: 3 }, 600, seconds).filter((t) => t.label);
    expect(named.map((t) => t.label)).toEqual([
      '0:00',
      '0:01',
      '0:02',
      '0:03',
      '0:04',
      '0:05',
      '0:06',
      '0:07',
      '0:08',
    ]);
    expect(named[1].frame).toBe(25);
  });
});

describe('snapping', () => {
  it('goes to the nearest target within eight pixels, else to a whole frame', () => {
    const targets = sortedFrames([40, 10, 10, 24.5]);
    expect(targets).toEqual([10, 24.5, 40]);
    expect(snapFrame(11.4, targets, 5)).toEqual({ frame: 10, snapped: 10 });
    expect(snapFrame(12.4, targets, 5)).toEqual({ frame: 12, snapped: null });
    expect(snapFrame(24.1, targets, 5)).toEqual({ frame: 24.5, snapped: 24.5 });
    expect(nearest([], 3, 100)).toBeNull();
  });
});
