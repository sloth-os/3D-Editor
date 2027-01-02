import { beforeAll, describe, expect, it, vi } from 'vitest';
import { cloneMesh, createCube, decodeFloat32, encodeFloat32, type MeshData } from '@3d-editor/core';
import { session, toasts } from '../src/app/store';
import { registry, run } from '../src/editor/editor';
import { registerUiOperators } from '../src/editor/ui-operators';
import { filmSession } from './film-session';

/* A stroke of a sculpt brush in the viewport, as it is stored when the button is let go. */

const stroke = vi.hoisted(() => ({
  next: null as { objectId: string; meshId: string; mesh: unknown } | null,
}));
vi.mock('../src/viewport/interaction', async (original) => ({
  ...(await original<object>()),
  takePendingStroke: () => stroke.next,
}));

describe('sculpt.commit_stroke', () => {
  beforeAll(() => registerUiOperators(registry));

  it('moves the expressions of a face along with it, as one step', () => {
    const s = filmSession();
    session.value = s;
    const meshId = s.doc.addMesh('Face', createCube({ size: 1 }));
    const objectId = s.doc.addObject({ type: 'MESH', name: 'Face', data: meshId });
    const was = s.doc.getMesh(meshId)!.positions;
    const key = { value: 0, slider_min: 0, slider_max: 1, mute: false, relative_key: '' };
    s.doc.setShapeKeys(meshId, [
      { ...key, name: 'Smile', data: encodeFloat32(was.map((x, i) => (i === 1 ? x + 0.25 : x))) },
    ]);
    s.undo.clear();
    const mesh: MeshData = cloneMesh(s.doc.getMesh(meshId)!);
    mesh.positions[0] += 0.5;
    mesh.positions[1] += 0.125;
    stroke.next = { objectId, meshId, mesh };
    expect([run('sculpt.commit_stroke', {}, 'test'), toasts.value.at(-1)?.message]).toEqual([
      true,
      undefined,
    ]);

    const smile = () => [...decodeFloat32(s.doc.getShapeKeys(meshId)[0].data)];
    expect(s.doc.getMesh(meshId)!.positions).toEqual(mesh.positions);
    expect(smile()).toEqual(mesh.positions.map((x, i) => (i === 1 ? x + 0.25 : x)));
    s.undo.undo();
    expect(s.doc.getMesh(meshId)!.positions).toEqual(was);
    expect(smile()).toEqual(was.map((x, i) => (i === 1 ? x + 0.25 : x)));
    session.value = null;
  });
});
