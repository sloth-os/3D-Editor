import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SceneDoc,
  createEditorState,
  createMesh,
  createOperatorRegistry,
  previewMeshTool,
  skinRadii,
  type MeshData,
  type OperatorContext,
  type Vec3,
} from '../src';
import { expectSound } from './modelling-fixture';

/* What a hand in the browser builds on: previews of the tools, and a knife whose view turns. */

function cube() {
  const doc = SceneDoc.create({ empty: true });
  const reg = createOperatorRegistry();
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: () => undefined,
  };
  const run = (id: string, p?: unknown): Record<string, unknown> => {
    const r = reg.run(ctx, id, p);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result as Record<string, unknown>;
  };
  run('mesh.primitive_cube_add', { location: [0, 0, 1] });
  run('object.mode_set', { mode: 'EDIT' });
  run('mesh.subdivide', { number_cuts: 2 });
  const mesh = (): MeshData => doc.getMesh(doc.getObject(ctx.state.activeId!)!.data!)!;
  const undo = new Y.UndoManager(doc.sharedTypes(), {
    trackedOrigins: new Set([doc.origin]),
    captureTimeout: 0,
  });
  return { doc, reg, ctx, run, mesh, undo };
}

describe('a preview of a mesh tool', () => {
  it.each([
    ['mesh.inset', { thickness: 0.1, depth: 0.05 }],
    ['mesh.bevel', { offset: 0.05, segments: 2 }],
    ['mesh.extrude_region_shrink_fatten', { value: 0.3 }],
    ['transform.shrink_fatten', { value: 0.2 }],
    ['transform.tosphere', { value: 0.5 }],
    ['mesh.bisect', { plane_co: [0, 0, 1.1], plane_no: [0, 0.2, 1], use_fill: true, clear_outer: true }],
  ])('%s: is what the operator stores, and stores nothing itself', (id, params) => {
    const s = cube();
    const [before, chosen] = [s.mesh(), s.ctx.state.meshSelection];
    const shown = previewMeshTool(s.reg, s.ctx, id, params);
    expect(shown.object).toBe(s.ctx.state.activeId);
    expect(s.mesh()).toBe(before);
    expect(s.ctx.state.meshSelection).toBe(chosen);
    expect(s.undo.undoStack).toHaveLength(0);
    s.run(id, params);
    expect(s.undo.undoStack).toHaveLength(1);
    expect(s.mesh().faces).toEqual(shown.mesh.faces);
    shown.mesh.positions.forEach((x, i) => expect(s.mesh().positions[i]).toBeCloseTo(x, 5));
  });

  it('refuses with the code and the words of the operator', () => {
    const s = cube();
    s.run('mesh.select_all', { action: 'DESELECT' });
    const code = (id: string, params?: Record<string, unknown>) => {
      try {
        previewMeshTool(s.reg, s.ctx, id, params);
      } catch (e) {
        return (e as { code: string }).code;
      }
      return 'none';
    };
    expect(code('mesh.inset', { thickness: 0.1 })).not.toBe('none');
    expect(code('mesh.bisect', { plane_co: 'middle' })).toBe('INVALID_PARAMS');
    expect(code('mesh.select_all')).toBe('NOT_FOUND');
    s.run('object.mode_set', { mode: 'OBJECT' });
    expect(code('mesh.inset')).toBe('POLL_FAILED');
  });
});

describe('a knife whose view turns while the line is drawn', () => {
  const front: Vec3 = [0, -8, 1];
  const right: Vec3 = [8, 0, 1];

  it('cuts round a corner, each piece as it was seen', () => {
    const s = cube();
    s.run('mesh.select_all', { action: 'DESELECT' });
    const points: Vec3[] = [
      [-1, -1, 1.5],
      [1, -1, 1.5],
      [1, 1, 1.5],
    ];
    const r = s.run('mesh.knife_cut', { points, eyes: [front, front, right] });
    expect(r.warnings).toEqual([]);
    expectSound(s.mesh(), true);
    const level = [];
    const { positions } = s.mesh();
    for (let i = 0; i < positions.length; i += 3)
      if (Math.abs(positions[i + 2] - 0.5) < 1e-6) level.push([positions[i], positions[i + 1]]);
    // six faces are cut, along the front and the right side
    expect(level).toHaveLength(7);
    for (const [x, y] of level) expect(y < -0.999 || x > 0.999).toBe(true);
  });

  it('wants one eye for each point, and no other view beside them', () => {
    const s = cube();
    const points = [
      [-1, -1, 1.5],
      [1, -1, 1.5],
    ];
    for (const p of [{ eyes: [front] }, { eyes: [front, front], eye: front }]) {
      const r = s.reg.run(s.ctx, 'mesh.knife_cut', { points, ...p });
      expect(r).toMatchObject({ ok: false, code: 'INVALID_PARAMS' });
    }
  });
});

describe('the radii of a skin', () => {
  const line = createMesh({
    positions: [0, 0, 0, 0, 0, 1, 0, 0, 2],
    faces: [],
    looseEdges: [0, 1, 1, 2],
  });

  it('are one, or thinner towards the tip, or those given', () => {
    expect(skinRadii(line, { radius: 0.2 })).toEqual([0.2, 0.2, 0.2]);
    const thin = skinRadii(line, { radius: 0.2, tip_radius: 0.1 })!;
    expect(thin[0]).toBeCloseTo(0.2);
    expect(thin[1]).toBeCloseTo(0.15);
    expect(thin[2]).toBeCloseTo(0.1);
    expect(skinRadii(line, { radii: [1, 2, 3] })).toEqual([1, 2, 3]);
  });

  it('are unknown when they were given for another skeleton', () => {
    expect(skinRadii(line, { radii: [1, 2] })).toBeNull();
  });
});

describe('loops through the chosen edges', () => {
  it('grow from every one of them, and from none say so', () => {
    const s = cube();
    const edges = () => s.ctx.state.meshSelection.edges.size;
    s.run('mesh.select_mode', { type: 'EDGE' });
    s.run('mesh.select_all', { action: 'DESELECT' });
    expect(s.reg.run(s.ctx, 'mesh.loop_select', {})).toMatchObject({ ok: false, code: 'POLL_FAILED' });
    // two edges across the front: one at each height of the lines there
    for (const z of [-1 / 3, 1 / 3])
      s.run('mesh.select_box', {
        min: [-0.4, -1.1, z - 0.1 + 1],
        max: [0.4, -0.9, z + 0.1 + 1],
        action: 'ADD',
      });
    expect(edges()).toBe(2);
    s.run('mesh.loop_select');
    expect(edges()).toBe(24);
    s.run('mesh.loop_select', { deselect: true });
    expect(edges()).toBe(0);
  });
});
