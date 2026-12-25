import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SceneDoc, SceneEvaluator, createEditorState, createOperatorRegistry } from '@3d-editor/core';
import { SceneObjects } from '../src/viewport/scene-objects';

describe('a crowd in the viewport', () => {
  it('is drawn from shapes of the frame alone, and leaves none of them behind', () => {
    const doc = SceneDoc.create({ empty: true });
    const ctx = { doc, state: createEditorState(), origin: doc.origin, source: 'ui', report: () => {} };
    const r = createOperatorRegistry().run(ctx as never, 'fx.crowd', {
      kind: 'GULLS',
      at: [0, 0, 5],
      count: 12,
    });
    expect(r.ok).toBe(true);
    const scene = new THREE.Scene();
    const objects = new SceneObjects(scene, new THREE.Scene(), () => {});
    const ev = new SceneEvaluator(doc);
    const opts = {
      shading: 'MATERIAL',
      selected: new Set<string>(),
      activeId: null,
      overlays: false,
      castShadows: false,
    };
    const drawn = () => {
      let copies = 0;
      scene.traverse((o) => {
        const im = o as THREE.InstancedMesh;
        if (im.isInstancedMesh && im.visible) copies += im.count;
      });
      return copies;
    };
    const { bent } = objects as unknown as { bent: Map<string, unknown> };
    for (const frame of [1, 2, 10]) {
      const at = ev.evaluate(frame);
      objects.sync(doc, at, opts as never);
      expect(drawn()).toBe(12);
      expect(bent.size).toBe(new Set(at.instances.map((i) => i.sourceId)).size);
    }
    doc.removeObjects([doc.findObjectByName('Gulls')!.id]);
    objects.sync(doc, ev.evaluate(10), opts as never);
    expect(drawn()).toBe(0);
    expect(bent.size).toBe(0);
    objects.dispose();
  });
});
