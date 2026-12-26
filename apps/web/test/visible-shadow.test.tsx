import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import * as THREE from 'three';
import * as Y from 'yjs';
import { signal } from '@preact/signals';
import { SceneDoc, SceneEvaluator } from '@3d-editor/core';
import { session as sessionSignal } from '../src/app/store';
import { runResult } from '../src/editor/editor';
import { EditorStateSignals, ViewState } from '../src/editor/state';
import type { ProjectSession } from '../src/project/session';
import { Properties, activePropertiesTab } from '../src/ui/properties/Properties';
import { SceneObjects } from '../src/viewport/scene-objects';

/* Things that throw no shadows (`visible_shadow` off, docs/film-look.md) in the browser. */

function fakeSession(): ProjectSession {
  const doc = SceneDoc.create({ empty: true });
  const revision = signal(0);
  doc.onChange(() => revision.value++);
  return {
    doc,
    undo: new Y.UndoManager(doc.sharedTypes(), {
      trackedOrigins: new Set([doc.origin]),
      captureTimeout: 0,
    }),
    state: new EditorStateSignals(),
    view: new ViewState(),
    evaluator: new SceneEvaluator(doc),
    revision,
    undoRevision: signal(0),
    peers: signal([]),
    currentOperator: null,
  } as unknown as ProjectSession;
}

function ok(id: string, params: Record<string, unknown> = {}): void {
  const r = runResult(id, params, 'test');
  if (!r?.ok) throw new Error(`${id} failed: ${r?.error}`);
}

afterEach(() => {
  cleanup();
  sessionSignal.value = null;
});

describe('Casts Shadows in the Object tab', () => {
  const box = (root: ParentNode) =>
    [...root.querySelectorAll<HTMLElement>('label.checkbox')].find((l) => l.textContent === 'Casts Shadows');

  it('is on until it is switched off, is one step for undo, and only things with faces have it', () => {
    const s = (sessionSignal.value = fakeSession());
    ok('mesh.primitive_cube_add', { name: 'Cloud' });
    activePropertiesTab.value = 'object';
    const { container } = render(<Properties session={s} />);
    const cloud = () => s.doc.findObjectByName('Cloud')!;
    expect(cloud()).not.toHaveProperty('visible_shadow');
    expect(box(container)!.classList).toContain('on');
    fireEvent.click(box(container)!);
    expect(cloud().visible_shadow).toBe(false);
    expect(box(container)!.classList).not.toContain('on');
    act(() => void s.undo.undo());
    expect(cloud()).not.toHaveProperty('visible_shadow');
    fireEvent.click(box(container)!);
    fireEvent.click(box(container)!);
    expect(cloud().visible_shadow).toBe(true);
    cleanup();
    ok('object.light_add', { type: 'POINT', name: 'Lamp' });
    expect(box(render(<Properties session={s} />).container)).toBeUndefined();
  });
});

describe('the viewport', () => {
  it('draws them without a shadow, copies too, and they still catch those of others', () => {
    sessionSignal.value = fakeSession();
    const { doc } = sessionSignal.value;
    ok('mesh.primitive_plane_add', { size: 10, name: 'Ground' });
    ok('mesh.primitive_cube_add', { size: 0.2, name: 'Pebble' });
    ok('object.scatter_add', { surface: 'Ground', objects: ['Pebble'], count: 6, seed: 3 });
    const scene = new THREE.Scene();
    const objects = new SceneObjects(scene, new THREE.Scene(), () => {});
    const ev = new SceneEvaluator(doc);
    const id = (name: string) => doc.findObjectByName(name)!.id;
    const look = (castShadows = true) => {
      objects.sync(doc, ev.evaluate(1), {
        shading: 'RENDERED',
        selected: new Set<string>(),
        activeId: null,
        overlays: false,
        castShadows,
      } as never);
      const views = (objects as unknown as { views: Map<string, { mesh?: THREE.Mesh }> }).views;
      let copies: THREE.InstancedMesh | null = null;
      scene.traverse((o) => {
        if ((o as THREE.InstancedMesh).isInstancedMesh) copies = o as THREE.InstancedMesh;
      });
      const flags = (m: THREE.Mesh) => [m.castShadow, m.receiveShadow];
      return {
        ground: flags(views.get(id('Ground'))!.mesh!),
        copies: flags(copies!),
        boxes: objects.shadowBoxes().length,
      };
    };
    const all = look();
    expect(all).toMatchObject({ ground: [true, true], copies: [true, true] });
    doc.updateObject(id('Pebble'), { visible_shadow: false });
    expect(look()).toEqual({ ...all, copies: [false, true] });
    doc.updateObject(id('Pebble'), { visible_shadow: true });
    doc.updateObject(id('Ground'), { visible_shadow: false });
    expect(look()).toEqual({ ...all, ground: [false, true], copies: [false, true] });
    // the ground is still where shadows fall: the sun's map is fitted to it
    expect(all.boxes).toBeGreaterThan(1);
    expect(look(false)).toMatchObject({ ground: [false, false], copies: [false, false], boxes: 0 });
    objects.dispose();
  });
});
