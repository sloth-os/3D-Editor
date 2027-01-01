import { beforeAll, describe, expect, it, vi } from 'vitest';
import { exportScene } from '../src';
import { characterParts } from '../src/character/character';
import { tearsOf } from '../src/character/tear-ways';
import { SceneDoc } from '../src/doc/scene-doc';
import { SceneEvaluator } from '../src/eval/evaluate';
import { movedObject } from '../src/film/ripple';
import { importGLTF } from '../src/io/gltf-import';
import { transformPoint3 } from '../src/math/vec3';
import { Bvh } from '../src/modifiers/bvh';
import { triangulateMesh } from '../src/mesh/triangulate';
import { scene } from './character-fixture';
import { foreignFigure } from './model-fixture';

/* character.tears and the modifier that lets them run (docs/film-characters.md, "Tears"). */

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe('character.tears', () => {
  let t: ReturnType<typeof scene>;
  let who: string;
  let blank: Uint8Array;
  beforeAll(() => {
    t = scene();
    who = t.create({ preset: 'mila', name: 'Mila' }).character;
    blank = t.doc.encodeState();
  });
  const fresh = () => scene(SceneDoc.fromUpdate(blank));
  const drawn = (doc: SceneDoc, frame: number, id: string) => {
    const o = new SceneEvaluator(doc).evaluate(frame, { forRender: true }).byId.get(id)!;
    return { mesh: o.mesh!, world: o.worldMatrix };
  };
  const points = (doc: SceneDoc, frame: number) => {
    const { mesh, world } = drawn(doc, frame, tearsOf(doc, who)!.id);
    const P = mesh.positions;
    return Array.from({ length: P.length / 3 }, (_, i) =>
      transformPoint3(world, [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]),
    );
  };
  const low = (doc: SceneDoc, frame: number) => Math.min(...points(doc, frame).map((p) => p[2]));

  it('wells up under the eyes at its frame, runs down to the jaw and leaves a line that dries', () => {
    const { doc, run } = fresh();
    const r = run('character.tears', { character: 'Mila', amount: 0.5, from: 50, to: 50 });
    expect(r).toMatchObject({ name: 'Mila', sides: ['left', 'right'], from: 50, to: 50 });
    expect(doc.getObject(r.tears)!.name).toBe('Mila.Tears');
    expect(points(doc, 49)).toHaveLength(0);
    const starts = low(doc, 62);
    expect(low(doc, 100)).toBeLessThan(starts - 0.02);
    expect(low(doc, 130)).toBeLessThan(low(doc, 100) + 1e-6);
    // no second one comes, and the first is dry after a while
    expect(points(doc, 50 + 24 * 20)).toHaveLength(0);
    // one eye's side each: the character's left is +X
    run('character.tears', { character: 'Mila', amount: 0.5, side: 'LEFT', from: 50 });
    expect(points(doc, 90).length).toBeGreaterThan(0);
    expect(points(doc, 90).every((p) => p[0] > 0)).toBe(true);
    expect(doc.listObjects().filter((o) => o.name.endsWith('.Tears'))).toHaveLength(1);
  });

  it('stays on the skin while the face moves', () => {
    const { doc, run } = fresh();
    run('character.tears', { character: 'Mila', amount: 1, from: 1 });
    run('character.expression', { character: 'Mila', expression: 'joy', frame: 1, in: 0 });
    run('character.expression', { character: 'Mila', expression: 'crying', frame: 60, in: 4 });
    const head = characterParts(doc, who).get('Head')!;
    for (const frame of [40, 80]) {
      const { mesh, world } = drawn(doc, frame, head);
      const at: number[] = [];
      for (let i = 0; i < mesh.positions.length; i += 3)
        at.push(...transformPoint3(world, [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]));
      const skin = new Bvh(at, triangulateMesh(mesh).indices, 3);
      const all = points(doc, frame);
      expect(all.length).toBeGreaterThan(50);
      for (const p of all) expect(skin.closest(p[0], p[1], p[2])!.dist2).toBeLessThan(0.008 ** 2);
    }
  });

  it('follows from the frame and the seed alone, and goes along when the film shifts', () => {
    const { doc, run } = fresh();
    run('character.tears', { character: 'Mila', amount: 1, from: 10, to: 200 });
    const once = points(doc, 120);
    points(doc, 30);
    expect(points(doc, 120)).toEqual(once);
    const o = tearsOf(doc, who)!;
    const moved = movedObject(o, (f) => f + 24)!.modifiers![0].params as { frame: number; end: number };
    expect([moved.frame, moved.end]).toEqual([34, 224]);
    run('character.tears', { character: 'Mila', amount: 1, from: 10, to: 200, seed: 9 });
    expect(points(doc, 120)).not.toEqual(once);
  });

  it('weeps with a figure from another program, whose head is where a person has it', () => {
    const file = exportScene(foreignFigure().there.doc, 'glb', {});
    const { doc, run } = scene();
    const { objects } = importGLTF(doc, file.data, { rigs: true });
    const rig = objects.find((id) => doc.getObject(id)!.type === 'ARMATURE')!;
    const { character } = run('character.from_model', { model: rig, name: 'Anna' });
    const r = run('character.tears', { character: 'Anna', amount: 1, from: 1 });
    expect(drawn(doc, 50, r.tears).mesh.positions.length).toBeGreaterThan(0);
    expect(doc.getObject(r.tears)!.parent).toBe(character);
  });

  it('keeps them on new cheeks, and takes them away', () => {
    const { doc, run } = fresh();
    run('character.tears', { character: 'Mila', amount: 1, side: 'RIGHT', from: 1 });
    const id = tearsOf(doc, who)!.id;
    run('character.update', { character: 'Mila', kind: 'child', height: 1.1, hair: { style: 'short' } });
    expect(tearsOf(doc, who)!.id).toBe(id);
    const all = points(doc, 60);
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((p) => p[0] < 0 && p[2] < 1.1 && p[2] > 0.6)).toBe(true);
    run('character.tears', { character: 'Mila', amount: 0 });
    expect(tearsOf(doc, who)).toBeNull();
    expect(() => run('character.tears', { character: 'Mila', from: 10, to: 2 })).toThrow(/before/);
  });
});
