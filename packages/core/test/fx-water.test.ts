import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SceneDoc,
  SceneEvaluator,
  WATER_KIND_NAMES,
  oceanOf,
  waterHeightAt,
  waterRecord,
  type EvaluatedScene,
  type Mat4,
  type MeshData,
} from '../src/index';
import { waveSet, SHORTEST } from '../src/fx/water/waves';
import { seabedAt, seabedMap } from '../src/fx/water/seabed';
import { rippleTile } from '../src/fx/water/ripples';
import { OpenWater, waterOf } from '../src/fx/water/surface';
import { wakeAt, wakeMap } from '../src/fx/water/wake';
import { hullAt, inHull } from '../src/fx/water/hull';
import { oceanSchema } from '../src/fx/water/settings';
import { waterAt } from '../src/modifiers/ocean';
import { estimateModifier } from '../src/eval/memory';
import { fxScene, type FxScene } from './fx-helpers';

const undoOf = (s: FxScene) =>
  new Y.UndoManager(s.doc.ydoc, { trackedOrigins: new Set([s.doc.origin]), captureTimeout: 0 } as never);

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as never;

function box(hx: number, hy: number, z0: number, z1: number, open = false): MeshData {
  const p: number[] = [];
  for (const z of [z0, z1]) p.push(-hx, -hy, z, hx, -hy, z, hx, hy, z, -hx, hy, z);
  const faces = [
    [0, 3, 2, 1],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ];
  if (!open) faces.push([4, 5, 6, 7]);
  return {
    positions: p,
    faces,
    faceMaterials: faces.map(() => 0),
    faceSmooth: faces.map(() => false),
    uvs: null,
    colors: null,
    edgeAttrs: {},
    looseEdges: [],
  };
}

/** A flat square of n × n faces. */
function sheet(n: number, half: number): MeshData {
  const p: number[] = [];
  const faces: number[][] = [];
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) p.push((2 * i * half) / n - half, (2 * j * half) / n - half, 0);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      faces.push([a, a + 1, a + n + 2, a + n + 1]);
    }
  return {
    ...box(1, 1, 0, 1),
    positions: p,
    faces,
    faceMaterials: faces.map(() => 0),
    faceSmooth: faces.map(() => true),
  };
}

function addBox(s: FxScene, name: string, mesh: MeshData, location: [number, number, number]): string {
  return s.doc.addObject({ type: 'MESH', name, data: s.doc.addMesh(name, mesh), location });
}

const meshOf = (scene: EvaluatedScene, id: string): MeshData => scene.objects.find((o) => o.id === id)!.mesh!;
const matrixOf = (scene: EvaluatedScene, id: string): number[] => [
  ...scene.objects.find((o) => o.id === id)!.worldMatrix,
];
const keysOf = (s: FxScene, id: string, path: string, index: number, keys: [number, number][]) =>
  s.doc.setFCurve({
    target_type: 'object',
    target_id: id,
    path,
    index,
    keyframes: keys.map(([frame, value]) => ({ frame, value, interpolation: 'LINEAR' })),
  } as never);

/** A small water, so that the tests are quick. */
function sea(s: FxScene, params: Record<string, unknown> = {}): string {
  const id = s.ok('fx.ocean_add', { kind: 'ROUGH', ...params }).water as string;
  const o = s.doc.getObject(id)!;
  const { modifier } = oceanOf(o)!;
  s.doc.updateObject(id, {
    modifiers: [
      { ...modifier, params: { ...modifier.params, areas: [[0, 0, 10, 10]], cell: 1.2, reach: 60 } },
    ],
  });
  return id;
}

describe('waves', () => {
  it('have the height that is asked for and no loops at their crests', () => {
    for (const height of [0.05, 1, 4]) {
      const w = waveSet({ height, length: 20, heading: 0.4, spread: 0.4, chop: 1, seed: 3 });
      // four standard deviations
      const energy = w.amp.reduce((n, a) => n + (a * a) / 2, 0);
      expect(4 * Math.sqrt(energy)).toBeCloseTo(height, 6);
      expect(3 * w.squeeze).toBeLessThan(1);
      expect(Math.min(...w.long)).toBeGreaterThan(SHORTEST * 0.9);
      // deep water: ω² = g·k
      w.omega.forEach((o, i) => expect(o * o).toBeCloseTo(9.81 * w.k[i], 6));
    }
    expect(waveSet({ height: 0, length: 20, heading: 0, spread: 0, chop: 1, seed: 3 }).n).toBe(0);
  });

  it('run where they are sent, short ones more freely than long ones', () => {
    const w = waveSet({ height: 1, length: 20, heading: 1, spread: 0.3, chop: 0.5, seed: 8 });
    let [x, y] = [0, 0];
    w.amp.forEach((a, i) => {
      x += a * w.dx[i];
      y += a * w.dy[i];
    });
    expect(Math.atan2(y, x)).toBeCloseTo(1, 0);
  });

  it('come with ripples that repeat without a seam and are the same whenever asked', () => {
    const a = rippleTile(5, 0.3, 2.5);
    const b = rippleTile(5, 0.3, 7);
    expect(b).not.toBe(a);
    expect(JSON.stringify(rippleTile(5, 0.3, 2.5))).toBe(JSON.stringify(a));
  });
});

describe('a whole grid at once', () => {
  it('has every point where it is when it is moved by itself: over the ground, in a wake, in a stream', () => {
    const map = seabedMap(
      [
        { mesh: box(30, 30, -8, -5), matrix: IDENTITY },
        { mesh: box(4, 4, -6, 3), matrix: IDENTITY },
      ],
      { x: 0, y: 0, hx: 20, hy: 20 },
    );
    // (places of a wake are places in the water, which the stream has carried along for 611.3 s)
    const track = Array.from({ length: 30 }, (_, i) => ({
      x: 9 - 0.4 * 611.3,
      y: 6 - i + 0.2 * 611.3,
      age: i / 2,
      speed: 2,
      hx: 0,
      hy: 1,
    }));
    const wakes = wakeMap([{ points: track, length: 4, width: 1.6 }]);
    // cells of many sizes, as a grid has them that is fine where the eye is
    const xs = Float64Array.from({ length: 61 }, (_, i) => 0.012 * (i - 30) ** 3 * 0.35);
    const ys = Float64Array.from({ length: 41 }, (_, i) => 0.45 * (i - 22));
    const size = (a: Float64Array) => a.map((v, i) => Math.max((a[i + 1] ?? v) - v, v - (a[i - 1] ?? v)));
    const [cx, cy] = [size(xs), size(ys)];
    for (const foam of [0, 0.7]) {
      const water = new OpenWater(
        {
          height: 1.6,
          length: 17,
          heading: 0.7,
          spread: 0.4,
          chop: 0.9,
          seed: 5,
          ripples: 0.5,
          foam,
          speed: 1,
          surf: 0.6,
          flow: [0.4, -0.2],
          deep: [0, 0.05, 0.1],
          shallow: [0.1, 0.4, 0.4],
          foam_color: [1, 1, 1],
          clarity: 4,
        },
        611.3,
        map,
        wakes,
      );
      const one = new Float64Array(5);
      const most = new Float64Array(5);
      let [points, white] = [0, 0];
      water.moveGrid(xs, ys, cx, cy, (at, p) => {
        expect(at).toBe(points++);
        const [i, j] = [at % xs.length, Math.floor(at / xs.length)];
        water.move(xs[i], ys[j], Math.max(cx[i], cy[j]), one, true);
        white = Math.max(white, one[3]);
        for (let k = 0; k < 5; k++) most[k] = Math.max(most[k], Math.abs(p[k] - one[k]));
      });
      expect(points).toBe(xs.length * ys.length);
      // (the sine table of `move` has 16,384 steps)
      for (const k of [0, 1, 2]) expect(most[k]).toBeLessThan(1e-3);
      expect(most[3]).toBeLessThan(0.01);
      expect(most[4]).toBe(0);
      expect(white).toBeGreaterThan(0.2);
    }
  });
});

describe('foam', () => {
  it('on a crest that breaks is torn and full of holes, never one even patch', () => {
    const water = new OpenWater(
      {
        height: 0.6,
        length: 11,
        heading: 0.4,
        spread: 0.5,
        chop: 0.75,
        seed: 3,
        ripples: 0.5,
        foam: 0.28,
        speed: 1,
        surf: 0,
        flow: [0, 0],
        deep: [0, 0.05, 0.1],
        shallow: [0.1, 0.4, 0.4],
        foam_color: [1, 1, 1],
        clarity: 4,
      },
      100.7,
      null,
    );
    let [white, even, all] = [0, 0, 0];
    for (let y = -30; y < 30; y += 0.13)
      for (let x = -30; x < 30; x += 0.13) {
        const foam = water.look(x, y, 0, 0, 1, 0, 0.02, 0.01).foam;
        all++;
        if (foam > 0.1) white++;
        if (foam > 0.97) even++;
      }
    // some crests break, most of the sea is water
    expect(white / all).toBeGreaterThan(0.002);
    expect(white / all).toBeLessThan(0.08);
    expect(even / white).toBeLessThan(0.12);
  });
});

describe('wakes', () => {
  it('leave their foam where it is in the water while the boat goes on', () => {
    // 3 m/s to the north, seen every 24th of a second
    const at = (seconds: number) =>
      wakeMap([
        {
          points: Array.from({ length: 50 }, (_, i) => ({
            x: 0.3,
            y: 3 * (seconds - i / 4),
            age: i / 4,
            speed: 3,
            hx: 0,
            hy: 1,
          })),
          length: 5,
          width: 2,
        },
      ])!;
    const [a, b] = [at(40), at(40 + 1 / 24)];
    expect(b.cell).toBe(a.cell);
    expect((b.y0 - a.y0) / a.cell).toBeCloseTo(Math.round((b.y0 - a.y0) / a.cell), 6);
    const now = new Float64Array(3);
    const next = new Float64Array(3);
    let [most, change, lumpy] = [0, 0, 0];
    for (let y = 95; y < 112; y += 0.11)
      for (const x of [-0.2, 0.3, 0.8]) {
        wakeAt(a, x, y, now);
        wakeAt(b, x, y, next);
        most = Math.max(most, now[1]);
        change = Math.max(change, Math.abs(next[1] - now[1]));
        wakeAt(a, x, y + 0.5, next);
        lumpy = Math.max(lumpy, Math.abs(next[1] - now[1]));
      }
    expect(most).toBeGreaterThan(0.5);
    // its lace is well seen, and does not slide along with the boat
    expect(lumpy).toBeGreaterThan(0.08);
    expect(change).toBeLessThan(0.02);
  });

  it('of several boats lie in the water together, in whichever order they are named', () => {
    const boat = (x: number, y: number) => ({
      points: Array.from({ length: 50 }, (_, i) => ({
        ...{ x, y: y - (3 * i) / 4, age: i / 4, speed: 3, hx: 0, hy: 1 },
      })),
      length: 5,
      width: 2,
    });
    // side by side: the water each of them moves reaches over the way of the other
    const [a, b] = [boat(0, 0), boat(6, -10)];
    const maps = [[a], [b], [a, b], [b, a]].map((tracks) => wakeMap(tracks)!);
    const at = maps.map(() => new Float64Array(3));
    let white = 0;
    for (let x = -4; x <= 10; x += 0.25)
      for (let y = -25; y <= -13; y += 0.5) {
        maps.forEach((m, i) => wakeAt(m, x, y, at[i]));
        const [one, other, both, turned] = at;
        // (the cells of the maps do not begin at the same place)
        expect(both[1]).toBeGreaterThan(Math.max(one[1], other[1]) - 0.15);
        expect(both[0]).toBeCloseTo(one[0] + other[0], 1);
        expect([turned[0], turned[1]]).toEqual([both[0], both[1]]);
        white = Math.max(white, Math.min(one[1], 1));
      }
    expect(white).toBeGreaterThan(0.5);
  });

  it('drift with a stream, and what drifts with it leaves none', () => {
    const at = (x: number, y: number): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 0, 1];
    const water = (frame: number, flow: number, way: (f: number) => Mat4) =>
      waterAt(
        oceanSchema.parse({
          flow_x: flow,
          height: 0,
          ripples: 0,
          foam: 0,
          wakes: ['boat'],
          wake_sizes: [[5, 2]],
        }),
        {
          ...{ frame, fps: 24, objectMatrix: IDENTITY, forRender: true, editMode: false },
          getObjectMesh: () => null,
          getObjectMatrix: () => way(frame),
          history: { worldAt: (_id: string, f: number) => way(f) },
        } as never,
        null,
      );
    const foam = (w: OpenWater, x: number, y: number) => {
      const out = new Float64Array(5);
      w.move(x, y, 0, out, true);
      return out[3];
    };
    // across a stream of 2 m/s: two seconds after the boat the foam of its way is 4 m further down
    const across = (f: number) => at(0, (3 * f) / 24);
    const [frame, behind] = [480, 60 - 6];
    expect(foam(water(frame, 0, across), 0, behind)).toBeGreaterThan(0.3);
    expect(foam(water(frame, 2, across), 0, behind)).toBeLessThan(0.05);
    expect(foam(water(frame, 2, across), 4, behind)).toBeGreaterThan(0.3);
    // and what lies still in the water
    expect(water(frame, 2, (f) => at((2 * f) / 24, 0)).wakes).toBeNull();
  });
});

describe('shores', () => {
  it('are known by the depth under the water and the distance to what stands in it', () => {
    const map = seabedMap(
      [
        { mesh: box(30, 30, -8, -5), matrix: IDENTITY },
        { mesh: box(4, 4, -6, 3), matrix: IDENTITY },
      ],
      { x: 0, y: 0, hx: 20, hy: 20 },
    );
    const at = new Float64Array(2);
    seabedAt(map, 0, 0, at);
    expect(at[1]).toBeLessThanOrEqual(0);
    seabedAt(map, 9, 0, at);
    expect(at[0]).toBeCloseTo(5, 1);
    expect(at[1]).toBeCloseTo(5, 0);
    seabedAt(null, 9, 0, at);
    expect(at[0]).toBeGreaterThan(20);
  });

  it('calm the waves, and a boat keeps them out of its inside', () => {
    const hull = hullAt(box(1, 2, -0.5, 0.5, true), IDENTITY)!;
    expect(inHull(hull.map, hull.inv, 0, 0, 0.1)).toBe(true);
    expect(inHull(hull.map, hull.inv, 0, 0, -0.6)).toBe(false);
    expect(inHull(hull.map, hull.inv, 1.2, 0, 0.1)).toBe(false);
    expect(inHull(hull.map, hull.inv, 0, 0, 0.9)).toBe(false);
  });
});

describe('fx.ocean_add', () => {
  it('makes every kind of water in one undo step', () => {
    const s = fxScene();
    const undo = undoOf(s);
    for (const kind of WATER_KIND_NAMES) {
      const before = s.doc.listObjects().length;
      const r = s.ok('fx.ocean_add', { kind });
      expect(r.kind).toBe(kind);
      expect(waterRecord(s.doc.getObject(r.water)!)?.kind).toBe(kind);
      expect(s.doc.listObjects().length).toBe(before + 1);
      expect(undo.undoStack).toHaveLength(1);
      undo.undo();
      undo.clear();
      expect(s.doc.listObjects().length).toBe(before);
    }
  });

  it('moves the same way from any frame, and between frames', () => {
    const s = fxScene();
    const id = sea(s, { seed: 4 });
    for (let f = 1; f < 5; f++) s.at(f);
    const played = meshOf(s.at(12.25), id);
    const cold = meshOf(s.cold(12.25), id);
    expect(cold.positions).toEqual(played.positions);
    expect([...waterOf(cold)!.rest]).toEqual([...waterOf(played)!.rest]);
    // the same points in the same faces at every frame: motion blur and exports rely on it
    const later = meshOf(s.at(13), id);
    expect(later.faces).toBe(played.faces);
    expect(later.positions).not.toEqual(played.positions);
  });

  it('lies between its trough and its crest, as high as it was asked to be', () => {
    const s = fxScene();
    const id = sea(s, { height: 2, length: 15, level: 3 });
    const z: number[] = [];
    for (let i = 0; i < 40; i++)
      for (let j = 0; j < 20; j++) z.push(waterHeightAt(s.doc, id, i * 7.3, j * 5.1, 1 + i * 3)! - 3);
    const mean = z.reduce((a, b) => a + b, 0) / z.length;
    const deviation = Math.sqrt(z.reduce((a, b) => a + (b - mean) ** 2, 0) / z.length);
    expect(Math.abs(mean)).toBeLessThan(0.15);
    expect(4 * deviation).toBeGreaterThan(1.5);
    expect(4 * deviation).toBeLessThan(2.5);
    expect(waterHeightAt(s.doc, 'nothing', 0, 0, 1)).toBeNull();
  });

  it('knows its shores, the wind and what floats, and says what is wrong', () => {
    const s = fxScene();
    addBox(s, 'Island', box(8, 6, -5, 2), [3, 0, 0]);
    addBox(s, 'Cloud', box(8, 6, 20, 22), [3, 0, 0]);
    const boat = addBox(s, 'Boat', box(0.8, 2.5, -0.4, 0.6, true), [20, 0, 0]);
    const r = s.ok('fx.ocean_add', { kind: 'BREEZE', floats: ['Boat'] });
    expect(r.shores).toBe(1);
    expect(r.floating).toEqual(['Boat']);
    expect(r.fine_areas.length).toBeGreaterThan(1);
    const f = s.doc.getObject(boat)!.float!;
    expect([f.along, f.length, f.width]).toEqual(['Y', 5, 1.6]);
    expect(oceanOf(s.doc.getObject(r.water)!)!.params.hulls).toEqual([boat]);
    expect(s.run('fx.ocean_add', { set: 'Nowhere' }).error).toMatch(/no set 'Nowhere'/);
    expect(s.run('fx.ocean_add', { surface: 'Nowhere' }).error).toMatch(/no object 'Nowhere'/);
    expect(s.run('fx.ocean_add', { floats: ['Nowhere'] }).error).toMatch(/no object 'Nowhere'/);
    expect(s.run('fx.ocean_add', { height: 100 }).ok).toBe(false);
  });

  it('moves a surface of its own within its outline', () => {
    const s = fxScene();
    const pond = s.doc.getObject(addBox(s, 'Pond', sheet(24, 4), [0, 0, 0]))!;
    const r = s.ok('fx.ocean_add', { kind: 'LAKE', surface: pond.name });
    expect(s.doc.getObject(pond.id)!.hide_render).toBe(true);
    const base = s.doc.getMesh(pond.data!)!;
    const moved = meshOf(s.at(9), r.water);
    expect(moved.positions.length).toBe(base.positions.length);
    let inside = 0;
    for (let i = 0; i < base.positions.length; i += 3) {
      const edge = Math.max(Math.abs(base.positions[i]), Math.abs(base.positions[i + 1])) > 3.99;
      const dz = Math.abs(moved.positions[i + 2] - base.positions[i + 2]);
      if (edge) expect(dz).toBe(0);
      else inside = Math.max(inside, dz);
    }
    expect(inside).toBeGreaterThan(0.005);
    s.ok('fx.remove', { effects: [r.water] });
    expect(s.doc.getObject(pond.id)!.hide_render).toBe(false);
  });

  it('is changed and removed in one step each', () => {
    const s = fxScene();
    addBox(s, 'Buoy', box(0.5, 0.5, -0.4, 0.6), [4, 0, 0]);
    const { water } = s.ok('fx.ocean_add', { kind: 'CALM', floats: ['Buoy'], seed: 9 });
    const undo = undoOf(s);
    const r = s.ok('fx.ocean_update', { kind: 'STORM', foam: 0.3 });
    expect(r.kind).toBe('STORM');
    expect(r.foam).toBe(0.3);
    const p = oceanOf(s.doc.getObject(water)!)!.params;
    expect([p.seed, p.hulls.length, p.wakes.length]).toEqual([9, 1, 1]);
    expect(undo.undoStack).toHaveLength(1);
    undo.undo();
    expect(oceanOf(s.doc.getObject(water)!)!.params.foam).not.toBe(0.3);
    s.ok('fx.remove', { effects: [water] });
    expect(s.doc.getObject(water)).toBeNull();
    expect(s.doc.listObjects()[0].float).toBeNull();
    expect(s.doc.listMaterials().some((m) => m.name === 'Moving Water')).toBe(false);
    expect(s.run('fx.ocean_update', {}).error).toMatch(/add one with fx.ocean_add/);
  });
});

describe('fx.float', () => {
  function boat() {
    const s = fxScene();
    const water = sea(s, { height: 1.5, length: 14, seed: 2 });
    const id = addBox(s, 'Boat', box(0.9, 2.6, -0.4, 0.6, true), [2, 0, 0.1]);
    keysOf(s, id, 'location', 1, [
      [1, -8],
      [97, 8],
    ]);
    return { s, id, water };
  }

  it('rides the waves where its keys put it, the same from any frame', () => {
    const { s, id, water } = boat();
    const r = s.ok('fx.float', { objects: ['Boat'], drift: 0 });
    expect(r.floating[0].most_tilt_degrees).toBeGreaterThan(1);
    for (const f of [1, 20, 33.5, 60]) {
      const m = matrixOf(s.at(f), id);
      expect(matrixOf(s.cold(f), id)).toEqual(m);
      expect(m[12]).toBeCloseTo(2, 6);
      expect(m[13]).toBeCloseTo(-8 + (f - 1) / 6, 6);
      // about as high as the water there, as deep in it as it was put
      expect(Math.abs(m[14] - 0.1 - waterHeightAt(s.doc, water, m[12], m[13], f)!)).toBeLessThan(0.45);
      // turned, not stretched
      expect(Math.hypot(m[0], m[1], m[2])).toBeCloseTo(1, 6);
      expect(m[0] * m[4] + m[1] * m[5] + m[2] * m[6]).toBeCloseTo(0, 6);
    }
  });

  it('takes along what is parented to it, and leaves a wake', () => {
    const { s, id, water } = boat();
    const child = addBox(s, 'Lamp', box(0.1, 0.1, 0, 0.2), [0, 0, 1]);
    s.doc.updateObject(child, { parent: id });
    s.ok('fx.float', { objects: ['Boat'] });
    const scene = s.at(50);
    const m = matrixOf(scene, id);
    const c = matrixOf(scene, child);
    expect(c[14] - m[14]).toBeCloseTo(m[10], 6);
    const foam = (sc: EvaluatedScene) => {
      const rest = waterOf(meshOf(sc, water))!.rest;
      let n = 0;
      for (let i = 2; i < rest.length; i += 3) n += rest[i];
      return n;
    };
    const wake = foam(s.at(50));
    expect([...waterOf(meshOf(s.cold(50), water))!.rest]).toEqual([
      ...waterOf(meshOf(s.at(50), water))!.rest,
    ]);
    s.ok('fx.float', { objects: ['Boat'], wake: false });
    expect(foam(s.at(50))).toBeLessThan(wake);
  });

  it('is refused for what cannot float, and ends', () => {
    const { s, id } = boat();
    expect(s.run('fx.float', { objects: ['Nothing'] }).error).toMatch(/no object 'Nothing'/);
    const free = matrixOf(s.at(30), id);
    s.ok('fx.float', { objects: ['Boat'] });
    expect(matrixOf(s.at(30), id)).not.toEqual(free);
    s.ok('fx.float', { objects: ['Boat'], remove: true });
    expect(matrixOf(s.at(30), id)).toEqual(free);
    const dry = fxScene();
    addBox(dry, 'Boat', box(1, 2, 0, 1), [0, 0, 0]);
    expect(dry.run('fx.float', { objects: ['Boat'] }).error).toMatch(/fx.ocean_add/);
  });
});

describe('what a water costs', () => {
  it('is known before it is made, and is not made again for something else', () => {
    const s = fxScene();
    const id = sea(s);
    const other = addBox(s, 'Box', box(1, 1, 5, 6), [0, 0, 0]);
    const ev = new SceneEvaluator(s.doc);
    const a = meshOf(ev.evaluate(5, { forRender: true }), id);
    s.doc.updateObject(other, { location: [1, 0, 0] });
    expect(meshOf(ev.evaluate(5, { forRender: true }), id)).toBe(a);
    const o = s.doc.getObject(id)!;
    const input = { faces: 1, corners: 4, vertices: 4 };
    const e = estimateModifier(o.modifiers[0], input as never, { forRender: true } as never);
    expect(e.result.faces).toBeGreaterThan(a.faces.length * 0.7);
    expect(e.result.faces).toBeLessThan(a.faces.length * 2);
  });

  it('leaves a document without water as it was', () => {
    const doc = SceneDoc.create();
    for (const o of doc.listObjects()) expect('float' in o).toBe(false);
  });
});
