import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { SceneEvaluator, type EvaluatedScene, type MeshData } from '../src/index';
import { cutGarment } from '../src/fx/cloth/garments';
import { characterParts } from '../src/character/parts';
import { MeshCollider } from '../src/fx/cloth/collide';
import { curtainSheet } from '../src/fx/cloth/shapes';
import { fxScene, type FxScene } from './fx-helpers';

const undoOf = (s: FxScene) =>
  new Y.UndoManager(s.doc.ydoc, { trackedOrigins: new Set([s.doc.origin]), captureTimeout: 0 } as never);

/** Points of an object in the world. */
function world(scene: EvaluatedScene, id: string): [number, number, number][] {
  const o = scene.objects.find((x) => x.id === id)!;
  const m = o.worldMatrix;
  const p = o.mesh!.positions;
  return Array.from({ length: p.length / 3 }, (_, i) => {
    const [x, y, z] = [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
    return [0, 1, 2].map((k) => m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k]) as [
      number,
      number,
      number,
    ];
  });
}

const mean = (p: [number, number, number][], k: number) => p.reduce((a, q) => a + q[k], 0) / p.length;

function box(s: FxScene, name: string, at: number[], size: number[]): string {
  const p: number[] = [];
  for (const z of [-0.5, 0.5]) p.push(-0.5, -0.5, z, 0.5, -0.5, z, 0.5, 0.5, z, -0.5, 0.5, z);
  const faces = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ];
  const mesh: MeshData = {
    positions: p,
    faces,
    faceMaterials: faces.map(() => 0),
    faceSmooth: faces.map(() => false),
    uvs: null,
    colors: null,
    edgeAttrs: {},
    looseEdges: [],
  };
  return s.doc.addObject({
    type: 'MESH',
    name,
    data: s.doc.addMesh(name, mesh),
    location: at as never,
    scale: size as never,
  });
}

function scene(frames = 60): FxScene {
  const s = fxScene();
  s.doc.updateScene({ frame_start: 1, frame_end: frames });
  return s;
}

describe('cloth', () => {
  it('hangs without wind and flies with it, along the wind', () => {
    const s = scene();
    const { cloth, warnings } = s.ok('fx.cloth_add', { preset: 'FLAG', location: [0, 0, 4], fineness: 0.6 });
    expect(warnings.join()).toMatch(/no wind/);
    const still = world(s.at(10), cloth);
    s.ok('fx.wind', { wind: 'STORM', heading: 0 });
    const blown = world(s.at(10), cloth);
    expect(mean(still, 0)).toBeLessThan(0.6);
    expect(mean(blown, 0)).toBeGreaterThan(mean(still, 0) + 0.3);
  });

  it('is the same at a frame whether the film was played up to it or not, also between frames', () => {
    const s = scene();
    s.ok('fx.wind', { wind: 'WIND', heading: 30 });
    const { cloth } = s.ok('fx.cloth_add', { preset: 'BANNER', fineness: 0.5 });
    for (let f = 1; f <= 40; f++) s.at(f);
    const played = [27, 40, 33.5, 5].map((f) => world(s.at(f), cloth));
    [27, 40, 33.5, 5].forEach((f, i) => expect(world(s.cold(f), cloth)).toEqual(played[i]));
  });

  it('is not simulated again when something else of the scene changes', () => {
    const s = scene();
    const { cloth } = s.ok('fx.cloth_add', { preset: 'CURTAIN', fineness: 0.4 });
    const other = box(s, 'crate', [5, 5, 0], [1, 1, 1]);
    const at30 = (e: SceneEvaluator) =>
      e.evaluate(30, { forRender: true }).objects.find((o) => o.id === cloth)!;
    const e = new SceneEvaluator(s.doc);
    const before = at30(e);
    s.doc.updateObject(other, { location: [6, 5, 0] });
    expect(at30(e).meshKey).toBe(before.meshKey);
  });

  it('lies on a table and falls over its edge, not through it', () => {
    const s = scene();
    const table = box(s, 'table', [1, 2, 0.75], [1.2, 0.8, 0.06]);
    const { cloth, touches } = s.ok('fx.cloth_add', { preset: 'TABLECLOTH', on: 'table', fineness: 0.8 });
    expect(touches).toEqual(['table']);
    const p = world(s.at(5), cloth);
    const over = p.filter(([x, y]) => Math.abs(x - 1) < 0.5 && Math.abs(y - 2) < 0.3);
    expect(over.length).toBeGreaterThan(20);
    for (const q of over) expect(q[2]).toBeGreaterThan(0.77);
    for (const q of over) expect(q[2]).toBeLessThan(0.87);
    expect(Math.min(...p.map((q) => q[2]))).toBeLessThan(0.65);
    expect(s.doc.getObject(table)).toBeTruthy();
  });

  it('does not stretch: a hanging sheet stays as long as it was cut', () => {
    const s = scene();
    const sheet = curtainSheet(1, 1.5, 0.08, 0, 0);
    const id = s.doc.addObject({ type: 'MESH', name: 'sheet', data: s.doc.addMesh('sheet', sheet.mesh) });
    s.ok('fx.cloth_add', { preset: 'CUSTOM', object: 'sheet', pin: 'TOP', weight: 1 });
    const p = world(s.at(30), id);
    expect(Math.min(...p.map((q) => q[2]))).toBeGreaterThan(-1.5 * 1.06);
    expect(Math.min(...p.map((q) => q[2]))).toBeLessThan(-1.3);
  });

  it('dresses a character: the coat goes along, stays off the body and hangs on after a cut', () => {
    const s = scene(30);
    s.ok('character.create', { name: 'Ada', kind: 'woman', location: [0, 0, 0] });
    s.ok('fx.wind', { wind: 'WIND', heading: 90 });
    const { cloth, touches } = s.ok('fx.cloth_add', {
      preset: 'COAT',
      wearer: 'Ada',
      fineness: 0.6,
      start: 1,
    });
    expect(touches.length).toBeGreaterThan(1);
    const actor = s.doc.resolveObject('Ada')!;
    expect(s.doc.getObject(cloth)!.parent).toBe(actor.id);
    const key = (path: string, index: number, frame: number, value: number) =>
      s.doc.setFCurve({
        target_type: 'object',
        target_id: actor.id,
        path,
        index,
        extrapolation: 'CONSTANT',
        mute: false,
        keyframes: [
          {
            frame: 1,
            value: path === 'location' ? 0 : actor.rotation_euler[index],
            interpolation: 'CONSTANT',
          },
          { frame, value, interpolation: 'CONSTANT' },
        ],
      } as never);
    // the next scene: somewhere else, turned round
    key('location', 0, 12, 1.6);
    key('rotation_euler', 2, 12, actor.rotation_euler[2] + Math.PI);
    const span = (p: [number, number, number][]) =>
      Math.max(...p.map((q) => q[2])) - Math.min(...p.map((q) => q[2]));
    const before = world(s.at(11), cloth);
    const after = world(s.at(12), cloth);
    expect(mean(after, 0) - mean(before, 0)).toBeGreaterThan(1.4);
    expect(Math.abs(span(after) - span(before))).toBeLessThan(0.08);

    const now = s.at(20);
    const parts = [...characterParts(s.doc, actor.id)]
      .filter(([k]) => !/^(Hair|Eyes|Head|Shoes|Sneakers)/i.test(k))
      .map(([, id]) => now.objects.find((o) => o.id === id)!)
      .filter((o) => o.mesh);
    const body = new MeshCollider(parts.map((o) => ({ mesh: o.mesh!, matrix: o.worldMatrix })));
    const hit = new Float64Array(9);
    const pins = s.doc.getVertexGroups(s.doc.getObject(cloth)!.data!).find((g) => g.name === 'Cloth Pins')!;
    const held = new Set(Object.keys(pins.weights).map(Number));
    let inside = 0;
    world(now, cloth).forEach(([x, y, z], i) => {
      if (held.has(i) || body.closest(x, y, z, 0.1, hit) < 0) return;
      const out = (x - hit[0]) * hit[6] + (y - hit[1]) * hit[7] + (z - hit[2]) * hit[8];
      if (out < -0.01) inside++;
    });
    expect(inside).toBeLessThan(4);
  });

  it('cuts clothes only for figures with the bones to carry them', () => {
    expect(
      cutGarment(
        { bones: [], parts: [] },
        { kind: 'COAT', length: 0.5, width: 0.1, size: 0.05, collar: true },
      ),
    ).toBeNull();
    const s = scene();
    box(s, 'crate', [0, 0, 0], [1, 1, 1]);
    expect(s.run('fx.cloth_add', { preset: 'CAPE', wearer: 'crate' }).error).toMatch(/no character/);
    expect(s.run('fx.cloth_add', { preset: 'CAPE' }).error).toMatch(/wearer/);
    expect(s.run('fx.cloth_add', { preset: 'TABLECLOTH' }).error).toMatch(/`on`/);
  });

  it('is one undo step, changes, and goes with its pole', () => {
    const s = scene();
    const undo = undoOf(s);
    const { cloth, parts } = s.ok('fx.cloth_add', { preset: 'FLAG' });
    expect(parts).toHaveLength(1);
    expect(s.doc.listObjects()).toHaveLength(2);
    undo.undo();
    expect(s.doc.listObjects()).toHaveLength(0);
    undo.redo();
    const crate = box(s, 'crate', [0.5, 0, 1], [1, 1, 1]);
    expect(s.ok('fx.cloth_update', { cloth, fabric: 'CANVAS', touches: ['crate'] })).toMatchObject({
      weight: 0.42,
      touches: ['crate'],
    });
    expect(s.ok('fx.cloth_update', { cloth, not_touches: ['crate'] }).touches).toEqual([]);
    s.ok('fx.remove', { effects: [cloth] });
    expect(s.doc.listObjects().map((o) => o.id)).toEqual([crate]);
  });
});
