import { describe, expect, it } from 'vitest';
import { THROWN_FACES, thrownSchema, thrownWater } from '../src/fx/water/thrown';
import { validateMesh } from './thrown-helpers';
import { fxScene } from './fx-helpers';

const top = (p: number[]) => Math.max(...p.filter((_, i) => i % 3 === 2));

describe('water thrown up', () => {
  it('rises as a crown, falls, sends up a column, and is gone', () => {
    const p = thrownSchema.parse({ kind: 'CROWN', frame: 10 });
    const at = (f: number) => thrownWater(p, f, 24);
    expect(at(9).faces).toHaveLength(0);
    expect(top(at(17).positions)).toBeGreaterThan(top(at(12).positions));
    expect(top(at(17).positions)).toBeGreaterThan(0.6);
    expect(at(70).faces).toHaveLength(0);
    // the same vertices stay with the same water, for the motion blur
    const n = at(10).positions.length;
    for (let f = 5; f < 60; f += 3) {
      const m = at(f);
      expect(m.positions).toHaveLength(n);
      expect(m.faces.length).toBeLessThanOrEqual(THROWN_FACES.CROWN);
      validateMesh(m);
    }
  });

  it('flies as jets whose parcels keep their vertices, from its start to its end', () => {
    const p = thrownSchema.parse({ kind: 'FOUNTAIN', frame: 20, end: 60 });
    const at = (f: number) => thrownWater(p, f, 24);
    expect(at(20).faces).toHaveLength(0);
    expect(at(50).faces.length).toBeGreaterThan(2000);
    expect(top(at(50).positions)).toBeGreaterThan(1.6);
    expect(at(95).faces).toHaveLength(0);
    const [a, b] = [at(50), at(50.25)];
    validateMesh(a);
    expect(a.faces.length).toBeLessThanOrEqual(THROWN_FACES.FOUNTAIN);
    // no seen vertex jumps within the time the shutter is open (6 m/s at the most)
    const seen = new Set(a.faces.flat());
    for (const v of seen) {
      const far = Math.hypot(...[0, 1, 2].map((c) => a.positions[v * 3 + c] - b.positions[v * 3 + c]));
      expect(far).toBeLessThan(0.12);
    }
  });

  it('comes and goes with its effect, larger and slower with its scale', () => {
    const { ok, doc, at } = fxScene();
    const r = ok('fx.add', { preset: 'splash', frame: 5, scale: 4, seed: 3 });
    const water = doc.listObjects().find((o) => o.parent === r.effect && o.type === 'MESH')!;
    const params = water.modifiers[0].params as Record<string, unknown>;
    expect(params).toMatchObject({ kind: 'CROWN', frame: 5, seed: 3, slow: 2 });
    expect(at(14).objects.find((o) => o.id === water.id)!.mesh!.faces.length).toBeGreaterThan(500);
    const material = water.material_slots[0]!;
    ok('fx.update', { effect: r.effect, color: [0.4, 0.9, 0.2] });
    expect(doc.getMaterial(material)!.base_color).toEqual([0.4, 0.9, 0.2, 1]);
    ok('fx.remove', { effects: [r.effect] });
    expect(doc.listObjects()).toHaveLength(0);
    expect(doc.getMaterial(material)).toBeNull();
  });
});

describe('rain on water', () => {
  it('makes its rings on the level of a moving water, not on the ground under it', () => {
    const { ok, at, doc } = fxScene();
    ok('mesh.primitive_plane_add', { size: 20, location: [0, 0, -3] });
    ok('fx.ocean_add', { kind: 'LAKE', level: 0 });
    ok('fx.add', { preset: 'rain' });
    expect(doc.listObjects()).toHaveLength(3);
    const rings = at(20).sprites.find((b) => b.shape === 'RING')!;
    const { cover } = rings.around!;
    expect(cover!.nx * cover!.cell).toBeGreaterThan(60);
    expect(cover!.nx * cover!.cell).toBeLessThan(100);
    expect(cover!.heights.reduce((a, b) => Math.min(a, b))).toBeCloseTo(0.03, 3);
  });
});
