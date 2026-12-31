import { SceneDoc, createCube, createMesh, linearHex, hexLinear } from '@3d-editor/core';
import { describe, expect, it } from 'vitest';
import { paintStateOf, projectColours, takeColour } from '../src/stage/paint/paint-state';
import { pieceOf } from '../src/stage/paint/paint-tools';
import { drawMark } from '../src/stage/paint/marks';

/* What the brush of the viewport offers and takes (docs/film-interface.md, "Texture Paint"). */

describe('the colours of a project', () => {
  it('are those of its materials, the active object’s first, no two alike', () => {
    const doc = SceneDoc.create({ empty: true });
    const add = (name: string, hexes: string[]) =>
      doc.addObject({
        type: 'MESH',
        name,
        data: doc.addMesh(name, createCube({ size: 1 })),
        material_slots: hexes.map((h) => doc.addMaterial({ name: h, base_color: [...hexLinear(h), 1] })),
      });
    add('A', ['#204060', '#214161']);
    add('B', ['#204060']);
    const active = add('C', ['#e0b020']);
    expect(projectColours(doc, active)).toEqual(['#e0b020', '#204060']);
    expect(projectColours(doc, null)[0]).toBe('#204060');
  });

  it('change by one step: the colour before stays at hand', () => {
    const state = paintStateOf({ view: {} } as never);
    const [first, other] = [state.colour.value, state.other.value];
    takeColour(state, '#123456');
    expect([state.colour.value, state.other.value]).toEqual(['#123456', first]);
    takeColour(state, state.other.value);
    expect([state.colour.value, state.other.value]).toEqual([first, '#123456']);
    takeColour(state, first);
    expect(state.other.value).toBe('#123456');
    expect(linearHex(hexLinear(other))).toBe(other);
  });
});

describe('the bucket', () => {
  it('takes the faces that hang together', () => {
    const m = createMesh({
      faces: [
        [0, 1, 2],
        [2, 3, 4],
        [5, 6, 7],
        [4, 8, 9],
        [7, 10, 11],
      ],
    });
    expect(pieceOf(m.faces, 3)).toEqual([0, 1, 3]);
    expect(pieceOf(m.faces, 2)).toEqual([2, 4]);
  });
});

it('draws nothing where a canvas has no context', () => {
  const canvas = { getContext: () => null } as unknown as HTMLCanvasElement;
  expect(() => drawMark(canvas, 'EDGES', '#c0392b', '#ffffff')).not.toThrow();
});
