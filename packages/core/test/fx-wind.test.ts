import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { WINDS, sceneAir, windAt } from '../src/index';
import { addEmitters, fxScene, points } from './fx-helpers';

const speed = (v: readonly number[]) => Math.hypot(v[0], v[1], v[2]);

describe('wind', () => {
  it('blows where it is told, as fast as it is told, with gusts that differ by place and time', () => {
    const s = fxScene();
    expect(windAt(s.doc, [0, 0, 1], 10)).toEqual([0, 0, 0]);
    expect(sceneAir(s.doc)).toBeNull();
    s.ok('fx.wind', { wind: 'WIND', heading: 90 });
    let [x, y, most, least] = [0, 0, 0, Infinity];
    for (let f = 0; f < 400; f += 4) {
      const v = windAt(s.doc, [3, 1, 1], f);
      x += v[0] / 100;
      y += v[1] / 100;
      most = Math.max(most, speed(v));
      least = Math.min(least, speed(v));
    }
    expect(y).toBeGreaterThan(0.7 * WINDS.WIND.speed);
    expect(y).toBeLessThan(1.3 * WINDS.WIND.speed);
    expect(Math.abs(x)).toBeLessThan(0.25 * WINDS.WIND.speed);
    expect(most - least).toBeGreaterThan(2);
    expect(windAt(s.doc, [3, 1, 1], 50)).toEqual(windAt(s.doc, [3, 1, 1], 50));
    expect(windAt(s.doc, [40, 1, 1], 50)).not.toEqual(windAt(s.doc, [3, 1, 1], 50));
  });

  it('is one for the scene; a frame makes it change there, as often as asked', () => {
    const s = fxScene();
    const undo = new Y.UndoManager(s.doc.ydoc, {
      trackedOrigins: new Set([s.doc.origin]),
      captureTimeout: 0,
    } as never);
    const steady = { gusts: 0 };
    const a = s.ok('fx.wind', { wind: 'STORM', heading: 0, ...steady });
    const b = s.ok('fx.wind', { speed: 2, heading: 90, frame: 100, ...steady });
    expect(b.object).toBe(a.object);
    expect(windAt(s.doc, [0, 0, 0], 99.9)[0]).toBeCloseTo(15);
    expect(windAt(s.doc, [0, 0, 0], 100)[1]).toBeCloseTo(2);
    expect(windAt(s.doc, [0, 0, 0], 100)[0]).toBeCloseTo(0);
    // an earlier change leaves the later one alone
    s.ok('fx.wind', { speed: 5, heading: 0, frame: 40, over: 10, ...steady });
    const at = (f: number) => speed(windAt(s.doc, [0, 0, 0], f));
    expect([39, 45, 50, 99, 100].map((f) => Math.round(at(f)))).toEqual([15, 10, 5, 5, 2]);
    undo.undo();
    expect(at(60)).toBeCloseTo(15);
    expect(s.ok('fx.wind', { wind: 'CALM' }).warnings.join()).toMatch(/Keyframes/);
    s.ok('fx.wind', { remove: true });
    expect(sceneAir(s.doc)).toBeNull();
    expect(s.run('fx.wind', { remove: true }).ok).toBe(false);
  });

  it('takes along what has drag, and nothing else', () => {
    const s = fxScene();
    const born = {
      bursts: [{ frame: 1, count: 40, repeat: 1, every: 24 }],
      lifetime: 4,
      speed: 0,
      gravity: 0,
    };
    addEmitters(s, { light: { ...born, drag: 2 } }, { name: 'light' });
    addEmitters(s, { heavy: { ...born, drag: 0 } }, { name: 'heavy' });
    s.ok('fx.wind', { speed: 6, gusts: 0, heading: 0 });
    const now = s.at(49);
    const x = (k: number) => points(now, k).reduce((q, p) => q + p[0], 0) / 40;
    const [a, b] = [x(0), x(1)].sort((p, q) => q - p);
    expect(a).toBeGreaterThan(5);
    expect(Math.abs(b)).toBeLessThan(0.5);
    expect(points(s.cold(49))).toEqual(points(now));
  });

  it('has other fields: one that pushes away reaches as far as it says', () => {
    const s = fxScene();
    const { object } = s.ok('fx.wind', { field: 'WIND', location: [0, 0, 0], speed: 8, reach: 3, gusts: 0 });
    expect(speed(windAt(s.doc, [1, 0, 0], 1))).toBeGreaterThan(1);
    expect(speed(windAt(s.doc, [9, 0, 0], 1))).toBe(0);
    expect(s.doc.getObject(object)!.force_field!.type).toBe('WIND');
  });
});
