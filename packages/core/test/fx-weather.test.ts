import { describe, expect, it } from 'vitest';
import { placeSprites, type SpriteBatch } from '../src/index';
import { fxScene, shown } from './fx-helpers';

const LOOK = { forward: [0, 1, 0] };

/** Where the drops that are seen are, as text at millimetres. */
function seen(b: SpriteBatch, eye: number[], forward: number[] = LOOK.forward): Map<string, number[]> {
  const { positions, fade } = placeSprites(b, { eye, forward });
  const out = new Map<string, number[]>();
  for (let i = 0; i < b.count; i++) {
    if (fade && fade[i] < 0.02) continue;
    const p = [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
    out.set(p.map((v) => Math.round(v * 500)).join(), p);
  }
  return out;
}

describe('weather around the camera', () => {
  it('two cameras see the same drops where both look', () => {
    const s = fxScene();
    s.ok('fx.add', { preset: 'rain' });
    const drops = s.at(30).sprites[0];
    const a = seen(drops, [0, 0, 2]);
    const b = seen(drops, [3, 1, 2]);
    // well inside both boxes
    const both = [...a].filter(([, p]) => Math.hypot(p[0] - 1.5, p[1] - 4) < 2 && Math.abs(p[2] - 2) < 1.5);
    expect(both.length).toBeGreaterThan(5);
    const found = both.filter(([k, p]) => b.has(k) || [...b.values()].some((q) => near(p, q)));
    expect(found).toHaveLength(both.length);
  });

  it('costs the same wherever the camera is', () => {
    const s = fxScene();
    s.ok('fx.add', { preset: 'snow' });
    const flakes = s.at(30).sprites[0];
    const here = seen(flakes, [0, 0, 2]).size;
    const there = seen(flakes, [5000, -7000, 300]).size;
    expect(Math.abs(here - there) / here).toBeLessThan(0.1);
  });

  it('a drop falls from frame to frame instead of jumping', () => {
    const s = fxScene();
    s.ok('fx.add', { preset: 'rain' });
    const one = s.at(30).sprites[0];
    const two = s.at(30.5).sprites[0];
    const a = placeSprites(one, { eye: [0, 0, 2], ...LOOK });
    const b = placeSprites(two, { eye: [0, 0, 2], ...LOOK });
    let steady = 0;
    let seenOnes = 0;
    for (let i = 0; i < one.count; i++) {
      if (a.fade![i] < 0.5) continue;
      seenOnes++;
      const fall = (a.positions[i * 3 + 2] - b.positions[i * 3 + 2]) * 48;
      if (fall > 3 && fall < 14) steady++;
    }
    expect(steady / seenOnes).toBeGreaterThan(0.9);
  });

  it('rain stays out from under a roof, also when the wind slants it', () => {
    const s = fxScene();
    s.ok('mesh.primitive_plane_add', { size: 8, location: [0, 5, 3] });
    s.ok('mesh.primitive_plane_add', { size: 200 });
    s.ok('fx.add', { preset: 'rain' });
    const under = (wind: [number, number, number] | null) => {
      if (wind) s.ok('fx.update', { effect: 'Rain', wind });
      const drops = s.at(30).sprites[0];
      return [...seen(drops, [0, -2, 1.5]).values()].filter(
        ([x, y, z]) => Math.abs(x) < 1.5 && Math.abs(y - 5) < 1.5 && z < 2.5 && z > 1,
      ).length;
    };
    expect(under(null)).toBe(0);
    expect(under([4, 0, 0])).toBe(0);
    // without the roof there are some
    s.doc.removeObject(s.doc.resolveObject('Plane')!.id);
    expect(under(null)).toBeGreaterThan(3);
  });

  it('splashes lie on the ground and on the roof, not in the air', () => {
    const s = fxScene();
    s.ok('mesh.primitive_plane_add', { size: 60 });
    s.ok('mesh.primitive_plane_add', { size: 4, location: [0, 4, 1] });
    s.ok('fx.add', { preset: 'rain' });
    const splash = s.at(30).sprites.find((b) => b.around?.use === 'GROUND')!;
    const heights = [...seen(splash, [0, -2, 2]).values()].map((p) => p[2]);
    expect(heights.length).toBeGreaterThan(20);
    for (const z of heights) expect(Math.min(Math.abs(z), Math.abs(z - 1))).toBeLessThan(0.05);
    expect(heights.some((z) => z > 0.9)).toBe(true);
  });

  it('stars stay where they are in the sky when the camera flies', () => {
    const s = fxScene();
    s.ok('fx.add', { preset: 'star_field' });
    const stars = s.at(30).sprites[0];
    const a = placeSprites(stars, { eye: [0, 0, 0], ...LOOK }).positions;
    const b = placeSprites(stars, { eye: [100, 0, 0], ...LOOK }).positions;
    for (let i = 0; i < 30; i++) expect(b[i * 3] - a[i * 3]).toBeCloseTo(100, 1);
  });

  it('sets in and lets up within its frames', () => {
    const s = fxScene();
    s.ok('fx.add', { preset: 'snow', frame: 50, length: 100 });
    const n = (f: number) => s.at(f).sprites.reduce((k, b) => k + b.count, 0);
    expect(n(49)).toBe(0);
    expect(n(60)).toBeGreaterThan(0);
    expect(n(60)).toBeLessThan(n(100));
    expect(n(151)).toBe(0);
    expect(shown(s.cold(100))).toBe(shown(s.at(100)));
  });
});

const near = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 0.004;
