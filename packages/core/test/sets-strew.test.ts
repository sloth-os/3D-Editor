import { describe, expect, it } from 'vitest';
import { SceneDoc } from '../src/doc/scene-doc';
import { evaluateScene } from '../src/eval/evaluate';
import { createEditorState, createOperatorRegistry, type OperatorContext } from '../src/operators';
import { transformDirection3, transformPoint3 } from '../src/math/vec3';
import type { Mat4, Vec3 } from '../src/math/types';
import { readSet, setRequestOf, type SetRequest } from '../src/sets';
import { planFor } from '../src/sets/swap';
import type { SetExtras } from '../src/sets/extras';
import { buildProp, SET_PROPS } from '../src/sets/props';
import {
  STREW_KINDS,
  STREW_MOST,
  StrewStroke,
  packCopies,
  unpackCopies,
  type StrewCast,
  type StrewPlace,
  type StrewnCopy,
} from '../src/sets/strew';
import { SET_PROPS_KEYS } from '../src/sets/write';

/* Strewing by hand (docs/film-sets.md, "Strewing by hand"). */

const registry = createOperatorRegistry();
function setup(kind: Record<string, unknown> = { kind: 'INTERIOR', variant: 'KITCHEN' }) {
  const doc = SceneDoc.create({ empty: true });
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: { type: 'test' },
    source: 'test',
    report: () => {},
  };
  const run = (id: string, params: unknown = {}): any => {
    const r = registry.run(ctx, id, params);
    if (!r.ok) throw new Error(r.error);
    return r.result;
  };
  const fail = (id: string, params: unknown): string => {
    const r = registry.run(ctx, id, params);
    expect(r.ok, JSON.stringify(params)).toBe(false);
    return r.error!;
  };
  const set: string = run('set.create', kind).collection;
  /** The copies of a layer as the picture has them. */
  const copies = (layer = 'strewn'): { matrix: Mat4; key: string }[] =>
    evaluateScene(doc, 1).instances.flatMap((i) => {
      const key = String(doc.getObject(i.ownerId)?.custom_props[SET_PROPS_KEYS.key] ?? '');
      return key.startsWith(`${layer}:`) ? [{ matrix: i.matrix as Mat4, key }] : [];
    });
  return { doc, run, fail, set, copies };
}
const place = (m: Mat4): Vec3 => [m[12], m[13], m[14]];
const size = (m: Mat4): number => Math.hypot(m[0], m[1], m[2]);
const up = (m: Mat4): Vec3 => transformDirection3(m, [0, 0, 1]).map((v) => v / size(m)) as Vec3;

describe('set.strew', () => {
  it('puts a copy on every place, in the size and the turn asked for', () => {
    const { run, set, copies } = setup();
    const points = Array.from({ length: 40 }, (_, i) => [-1 + (i % 8) * 0.2, 1 + Math.floor(i / 8) * 0.2, 0]);
    const d = run('set.strew', { set, kind: 'LEAVES', points, size: [0.5, 2], turn_deg: [0, 30] });
    expect(d).toMatchObject({ layer: 'strewn', strewn: 40, copies: 40, layers: ['strewn'] });
    const got = copies();
    expect(got).toHaveLength(40);
    for (const [x, y] of points)
      expect(got.some(({ matrix: m }) => Math.hypot(m[12] - x, m[13] - y) < 1e-3)).toBe(true);
    const sizes = got.map((q) => size(q.matrix));
    expect(Math.min(...sizes)).toBeGreaterThan(0.49);
    expect(Math.max(...sizes)).toBeLessThan(2.01);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeGreaterThan(0.8);
    for (const { matrix: m } of got) {
      const turn = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
      expect(turn).toBeGreaterThan(-1);
      expect(turn).toBeLessThan(31);
    }
    // four different leaves, not forty objects
    expect(new Set(got.map((q) => q.key)).size).toBe(4);
  });

  it('stands with the surface, straight up or on its side, and touches it', () => {
    const { run, set, copies } = setup();
    const n: Vec3 = [0.5, 0, Math.sqrt(0.75)];
    for (const stand of ['SURFACE', 'UPRIGHT', 'LYING'] as const)
      run('set.strew', { set, layer: stand, things: ['barrel'], stand, points: [[0.3, 0.9, 5, ...n]] });
    const [on, straight, side] = ['SURFACE', 'UPRIGHT', 'LYING'].map((l) => copies(l)[0].matrix);
    for (let k = 0; k < 3; k++) {
      expect(up(on)[k]).toBeCloseTo(n[k], 1);
      expect(up(straight)[k]).toBeCloseTo([0, 0, 1][k], 3);
    }
    expect(up(side)[0] * n[0] + up(side)[2] * n[2]).toBeCloseTo(0, 3);
    // the lowest point over the surface, along what it faces
    const { mesh } = buildProp(
      'barrel',
      SET_PROPS.get('barrel')!.schema.parse({}) as Record<string, unknown>,
    );
    const over = (m: Mat4): number => {
      let low = Infinity;
      for (let i = 0; i < mesh.positions.length; i += 3) {
        const p = transformPoint3(m, mesh.positions.slice(i, i + 3) as unknown as Vec3);
        low = Math.min(low, (p[0] - 0.3) * n[0] + (p[2] - 5) * n[2]);
      }
      return low;
    };
    expect(Math.abs(over(on))).toBeLessThan(0.01);
    expect(Math.abs(over(side))).toBeLessThan(0.01);
    // straight on a slope: no side of its foot is in the air
    expect(over(straight)).toBeLessThan(0);
  });

  it('adds stroke to stroke in one layer, and the same thing stays one mesh', () => {
    const { run, doc, set, copies } = setup();
    run('set.strew', { set, kind: 'STONES', points: [[0, 1.2, 0]] });
    const first = copies()[0].matrix;
    const meshes = new Set(doc.listObjects().map((o) => o.data)).size;
    const d = run('set.strew', {
      set,
      kind: 'STONES',
      points: [
        [0.5, 1.2, 0],
        [0.8, 1.2, 0],
      ],
      seed: 9,
    });
    expect(d.copies).toBe(3);
    expect(copies()).toHaveLength(3);
    // what lay there lies there still, as it did
    expect(copies().some((q) => place(q.matrix).every((v, k) => Math.abs(v - place(first)[k]) < 1e-6))).toBe(
      true,
    );
    expect(new Set(doc.listObjects().map((o) => o.data)).size).toBeLessThanOrEqual(meshes + 4);
  });

  it('takes away what lies about the places the brush goes over', () => {
    const { run, fail, set, copies } = setup();
    const points = Array.from({ length: 20 }, (_, i) => [-1 + i * 0.1, 1.2, 0]);
    run('set.strew', { set, kind: 'STONES', points });
    const was = copies().map((q) => q.matrix);
    const e = run('set.strew', { set, erase: true, points: [[-1, 1.2, 0]], radius: 0.55 });
    expect(e).toMatchObject({ erased: 6, layers: ['strewn'] });
    const now = copies();
    expect(now).toHaveLength(14);
    // the others are not turned or moved by it
    for (const q of now) expect(was).toContainEqual(q.matrix);
    expect(fail('set.strew', { set, erase: true, points: [[3, 3, 3]], radius: 0.1 })).toContain(
      'Nothing strewn',
    );
    expect(run('set.strew', { set, erase: true, points: [[0, 1.2, 0]], radius: 9 }).layers).toEqual([]);
    expect(copies()).toHaveLength(0);
  });

  it('follows what it lies on when the set changes', () => {
    const { run, set, copies, doc } = setup({ kind: 'MEADOW', size: 40 });
    const at = (x: number, y: number): number => {
      const hit = run('scene.raycast', { origin: [x, y, 50], direction: [0, 0, -1] });
      return hit.point[2];
    };
    const z = at(3, -6);
    run('set.strew', {
      set,
      kind: 'STONES',
      points: [
        [3, -6, z],
        [3, -6, z + 7],
      ],
    });
    run('set.ground', { set, kind: 'HILL', points: [[3, -6]], width: 14, height: 3 });
    const heights = copies()
      .map((q) => q.matrix[14])
      .sort((a, b) => a - b);
    expect(heights[0]).toBeGreaterThan(z + 2);
    // what was put on something that is none of the set's stays where it was put
    expect(heights.some((h) => Math.abs(h - z - 7) < 0.02)).toBe(true);
    run('set.update', { set, palette: 'GOLDEN' });
    expect(
      copies()
        .map((q) => q.matrix[14])
        .sort((a, b) => a - b),
    ).toEqual(heights);
    expect(readSet(doc, set)!.info.extras!.dress).toHaveLength(1);
    expect(run('set.describe', { set }).dressing[0]).toMatchObject({
      layer: 'strewn',
      where: 'BRUSH',
      copies: 2,
    });
  });

  it("strews the film's own models in a set that stands turned elsewhere", () => {
    const { run, set, copies, doc } = setup();
    const root = readSet(doc, set)!.root;
    run('object.transform_set', { objects: [root], location: [10, 5, 2], rotation_euler: [0, 0, 1] });
    run('mesh.primitive_cube_add', { size: 0.1, name: 'Our Cup', location: [30, 0, 0] });
    run('set.strew', { set, things: ['Our Cup'], points: [[10, 5.5, 2]] });
    const [c] = copies();
    expect(place(c.matrix)[0]).toBeCloseTo(10, 3);
    expect(place(c.matrix)[1]).toBeCloseTo(5.5, 3);
    expect(place(c.matrix)[2]).toBeCloseTo(2, 2);
  });

  it('plans stroke after stroke as if each were the first', () => {
    const request = { kind: 'INTERIOR', variant: 'KITCHEN', seed: 3 } as SetRequest;
    const other = { kind: 'INTERIOR', variant: 'KITCHEN', seed: 4 } as SetRequest;
    const { run, doc } = setup();
    const two: string = run('set.create', { ...request, name: 'Two' }).root;
    const set = readSet(doc, two)!;
    run('set.strew', { set: 'Two', kind: 'PAPERS', points: [[0, 1, 0]] });
    const extras = readSet(doc, two)!.info.extras!;
    const of = (r: SetRequest, e?: SetExtras) => JSON.stringify(planFor(doc, r, e));
    const [plain, strewn] = [of(setRequestOf(set)), of(setRequestOf(set), extras)];
    expect(strewn).not.toBe(plain);
    // the same again from what is kept, and after another set was planned
    expect(of(setRequestOf(set))).toBe(plain);
    of(other);
    expect(of(setRequestOf(set), extras)).toBe(strewn);
  });

  it('leaves a piece where it was put down by hand, hanging from the table', () => {
    const { run, set, doc } = setup();
    const keyed = (key: string) =>
      doc.listObjects().find((o) => o.custom_props[SET_PROPS_KEYS.key] === key && o.type === 'MESH');
    const table = keyed('table')!;
    const chair = doc.listObjects().find((o) => o.name.toLowerCase().includes('chair') && o.data)!;
    run('object.stand_on', { objects: [chair.id], point: [0.1, 1, 0.9], parent: table.id });
    const at = place(doc.worldMatrix(chair.id));
    run('set.strew', { set, kind: 'LEAVES', points: [[0, 2, 0]] });
    run('set.update', { set });
    expect(doc.getObject(chair.id)!.parent).toBe(table.id);
    place(doc.worldMatrix(chair.id)).forEach((v, k) => expect(v).toBeCloseTo(at[k], 5));
  });

  it('says what it needs', () => {
    const { run, set, fail } = setup();
    const points = [[0, 1, 0]];
    expect(fail('set.strew', { set, points })).toContain('one of `kind` and `things`');
    expect(fail('set.strew', { set, points, things: ['Nobody'] })).toContain('library_add');
    run('set.dress', { set, theme: 'PAPERS' });
    expect(fail('set.strew', { set, points, kind: 'LEAVES', layer: 'papers' })).toContain('set.dress');
    expect(fail('set.strew', { set, points, erase: true, layer: 'papers' })).toContain('no strewn layer');
    const many = Array.from({ length: 3000 }, (_, i) => [(i % 60) * 0.02, 1 + Math.floor(i / 60) * 0.02, 0]);
    run('set.strew', { set, points: many, kind: 'LEAVES' });
    const d = run('set.strew', { set, points: many, kind: 'LEAVES' });
    expect(d.copies).toBe(STREW_MOST);
    expect(fail('set.strew', { set, points, kind: 'LEAVES' })).toContain('another `layer`');
  });

  it('keeps every number of a copy, to the millimetre', () => {
    const copy: StrewnCopy = {
      at: [-12.345, 6.789, 0.75],
      normal: [0.1, -0.2, 0.97],
      turn_deg: -170,
      size: 1.25,
      item: 7,
      stand: 'LYING',
      rest: 2,
    };
    expect(unpackCopies(packCopies([copy, { ...copy, item: 0, stand: 'UPRIGHT', rest: 0 }]))).toEqual([
      copy,
      { ...copy, item: 0, stand: 'UPRIGHT', rest: 0 },
    ]);
  });

  it('has kinds whose things are small and in the catalogue', () => {
    for (const [name, kind] of Object.entries(STREW_KINDS))
      for (const q of kind.items) {
        const params = SET_PROPS.get(q.model)!.schema.parse(q.params) as Record<string, unknown>;
        expect(params, name).toMatchObject(q.params);
        expect(buildProp(q.model, q.params).mesh.faces.length * kind.density, name).toBeLessThan(12_000);
      }
  });
});

describe('a stroke of the brush', () => {
  /** A floor with a table on it. */
  const cast: StrewCast = (from, dir, far) => {
    if (dir[2] > -0.5) return null;
    for (const z of [0.7, 0]) {
      if (z && (Math.abs(from[0]) > 0.5 || Math.abs(from[1]) > 0.5)) continue;
      const t = (from[2] - z) / -dir[2];
      if (t >= 0 && t <= far) return { at: [from[0], from[1], z], normal: [0, 0, 1] };
    }
    return null;
  };
  const go = (n: number, density = 20, seed = 1): StrewPlace[] => {
    const stroke = new StrewStroke(density, seed, cast);
    return Array.from({ length: n }, (_, i) =>
      stroke.dab({ at: [2 + (4 * i) / (n - 1), 3, 0], normal: [0, 0, 1] }, 0.5),
    ).flat();
  };

  it('covers its way evenly, whether it goes fast or slowly', () => {
    const [fast, slow] = [go(60), go(600)];
    const key = (l: StrewPlace[]): string[] => l.map((q) => q.at.map((v) => v.toFixed(4)).join()).sort();
    // (a slow one has a few more at the scalloped sides)
    const more = new Set(key(slow));
    expect(key(fast).every((k) => more.has(k))).toBe(true);
    expect(slow.length - fast.length).toBeLessThan(8);
    const area = 4 * 1 + Math.PI * 0.25;
    expect(slow.length).toBeGreaterThan(area * 20 * 0.85);
    expect(slow.length).toBeLessThan(area * 20 * 1.15);
    expect(go(60, 5).length).toBeLessThan(fast.length / 3);
    expect(key(go(60, 20, 2))).not.toEqual(key(fast));
  });

  it('keeps to the table it is set down on, and takes the floor below for another place', () => {
    const stroke = new StrewStroke(40, 3, cast);
    const on = stroke.dab({ at: [0.45, 0, 0.7], normal: [0, 0, 1] }, 0.3);
    expect(on.length).toBeGreaterThan(4);
    for (const q of on) {
      expect(q.at[2]).toBe(0.7);
      expect(q.at[0]).toBeLessThanOrEqual(0.5);
    }
    expect(stroke.dab({ at: [0.45, 0, 0.7], normal: [0, 0, 1] }, 0.3)).toEqual([]);
    expect(stroke.dab({ at: [0.8, 0, 0], normal: [0, 0, 1] }, 0.3).length).toBeGreaterThan(4);
  });
});
