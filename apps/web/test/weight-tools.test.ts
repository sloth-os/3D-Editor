import {
  SceneDoc,
  createCube,
  encodeFloat32,
  evaluateModifierStack,
  identity4,
  registerBuiltinModifiers,
} from '@3d-editor/core';
import type { ModifierData } from '@3d-editor/core';
import { describe, expect, it } from 'vitest';
import { SkinMap } from '../src/stage/weights/skin-map';
import { boneOf, skinOfActive, weightStateOf, weightsAt } from '../src/stage/weights/weight-state';

/* What the weight brush shows and where it meets the skin (docs/film-interface.md, "Weight Paint"). */

registerBuiltinModifiers();

const stack = (type: string, params: object) =>
  [
    { id: 'm', name: type, type, show_viewport: true, show_render: true, params },
  ] as unknown as ModifierData[];
const shownBy = (mesh: ReturnType<typeof createCube>, modifiers: ModifierData[]) =>
  evaluateModifierStack(mesh, modifiers, {
    frame: 1,
    objectMatrix: identity4(),
    getObjectMesh: () => null,
    forRender: false,
    editMode: false,
  }).mesh;

describe('the vertices of a shown mesh', () => {
  const cube = createCube({ size: 2 });

  it('are those of the stored one when nothing makes faces', () => {
    const map = new SkinMap(cube, { ...cube, positions: cube.positions.map((x) => x * 3) }, []);
    expect([...map.spread([0, 1, 2, 3, 4, 5, 6, 7])]).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const loop = cube.faces[0];
    const corner = [0, 1, 2].map((k) => cube.positions[loop[0] * 3 + k] * 3);
    expect(map.at(0, corner)).toEqual([[loop[0], 1]]);
  });

  it('are led back through a subdivision, which keeps the measure of a weight', () => {
    const modifiers = stack('SUBSURF', { levels: 2, render_levels: 2, subdivision_type: 'SIMPLE' });
    const shown = shownBy(cube, modifiers);
    expect(shown.faces.length).toBeGreaterThan(cube.faces.length);
    const map = new SkinMap(cube, shown, modifiers);
    expect(map.fits).toBe(true);
    // the height as if it were a weight: each new vertex has the one of its place
    const z = cube.positions.filter((_, i) => i % 3 === 2).map((x) => (x + 1) / 2);
    const got = map.spread(z);
    for (let v = 0; v < got.length; v++) expect(got[v]).toBeCloseTo((shown.positions[v * 3 + 2] + 1) / 2, 4);
    const sum = map.at(
      5,
      [0, 1, 2].map((k) => shown.positions[shown.faces[5][0] * 3 + k]),
    );
    expect(sum.reduce((s, [, k]) => s + k, 0)).toBeCloseTo(1, 5);
  });

  it('are not guessed when the faces come from somewhere else', () => {
    expect(new SkinMap(cube, shownBy(cube, stack('SUBSURF', { levels: 1 })), []).fits).toBe(false);
  });
});

describe('the skin under the brush', () => {
  it('knows its bones, the one being painted and what holds a place', () => {
    const doc = SceneDoc.create({ empty: true });
    const data = doc.addMesh('Skin', createCube({ size: 1 }));
    const id = doc.addObject({ type: 'MESH', name: 'Skin', data });
    doc.setVertexGroups(
      data,
      [1, 0.25].map((w, i) => ({
        name: ['Arm', 'Hand'][i],
        weights: encodeFloat32(Float32Array.from({ length: 8 }, (_, v) => (v < 4 ? w : 0))),
      })),
    );
    const skin = skinOfActive({ doc, state: { activeId: id } })!;
    expect(skin.bones).toEqual(['Arm', 'Hand']);
    const again = skinOfActive({ doc, state: { activeId: id } })!;
    expect(again.groups[0]).toBe(skin.groups[0]);
    const state = weightStateOf({ view: {} } as never);
    expect(boneOf(state, skin)).toBe('Arm');
    state.bone.value = 'Hand';
    expect(boneOf(state, skin)).toBe('Hand');
    state.bone.value = 'Tail';
    expect(boneOf(state, skin)).toBe('Arm');
    expect(weightsAt(skin, [[0, 1]])).toEqual([
      { name: 'Arm', weight: 1 },
      { name: 'Hand', weight: 0.25 },
    ]);
    expect(weightsAt(skin, [[7, 1]])).toEqual([]);
    expect(skinOfActive({ doc, state: { activeId: null } })).toBeNull();
  });
});
