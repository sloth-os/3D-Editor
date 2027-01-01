import { describe, expect, it, vi } from 'vitest';
import { SceneEvaluator } from '../src/eval/evaluate';
import { decodeFloat32, encodeFloat32 } from '../src/mesh/shape-keys';
import { scene } from './character-fixture';

/*
 * What bends a character at every frame (the weights and shapes of its meshes, the bones of its armature) is read as
 * it is stored, and its weights by vertex are found once. What is changed of it shows at once all the same.
 */

vi.setConfig({ testTimeout: 120_000 });

function dancer() {
  const s = scene();
  const { character } = s.create({ name: 'A', preset: 'otto' });
  s.run('action.apply', { actor: 'A', clip: 'dance', frame: 1 });
  s.run('character.expression', { character: 'A', expression: 'joy', frame: 4 });
  return { ...s, character };
}

/** Every position of every evaluated mesh at a frame. */
function shown(ev: SceneEvaluator, frame: number): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const o of ev.evaluate(frame).objects) if (o.mesh) out.set(o.name, Array.from(o.mesh.positions));
  return out;
}

describe('the weights, shapes and bones of a character', () => {
  it('are not copied out of the document for every frame', () => {
    const s = dancer();
    const ev = new SceneEvaluator(s.doc);
    ev.evaluate(1);
    const groups = vi.spyOn(s.doc, 'getVertexGroups');
    const shapes = vi.spyOn(s.doc, 'getShapeKeys');
    const bones = vi.spyOn(s.doc, 'getArmature');
    for (let f = 2; f < 8; f++) ev.evaluate(f);
    for (const read of [groups, shapes, bones]) expect(read).not.toHaveBeenCalled();
  });

  it('are the changed ones right after a change, played or cold', () => {
    const s = dancer();
    const ev = new SceneEvaluator(s.doc);
    const body = s.doc.listObjects().find((o) => o.type === 'MESH' && s.doc.getShapeKeys(o.data!).length)!;
    let last = shown(ev, 12);
    const changes = (what: () => void) => {
      what();
      const now = shown(ev, 12);
      expect(now).toEqual(shown(new SceneEvaluator(s.doc), 12));
      expect(now.get(body.name)).not.toEqual(last.get(body.name));
      last = now;
    };
    changes(() => {
      const groups = s.doc.getVertexGroups(body.data!);
      const head = groups.find((g) => g.name === 'head')!;
      const moved = decodeFloat32(head.weights).map((w, i) => (i % 2 ? 0 : w));
      const chest = { name: 'chest', weights: encodeFloat32(moved.map((w, i) => (w || i % 2 ? 0.5 : 0))) };
      s.doc.setVertexGroups(body.data!, [
        ...groups.filter((g) => g.name !== 'head' && g.name !== 'chest'),
        { ...head, weights: encodeFloat32(moved) },
        chest,
      ]);
    });
    changes(() => {
      const keys = s.doc.getShapeKeys(body.data!);
      s.doc.setShapeKeys(
        body.data!,
        keys.map((k) => ({ ...k, data: encodeFloat32(decodeFloat32(k.data).map((v) => v * 1.1)) })),
      );
    });
    changes(() => {
      const id = s.doc.getObject(s.character)!.data!;
      const arm = s.doc.getArmature(id)!;
      s.doc.updateArmature(id, {
        bones: arm.bones.map((b) => (b.name === 'head' ? { ...b, use_deform: false } : b)),
      });
    });
  });
});
