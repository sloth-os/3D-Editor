import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SceneDoc,
  createEditorState,
  createOperatorRegistry,
  decodeFloat32,
  encodeFloat32,
  type MeshData,
  type OperatorContext,
  type Vec3,
} from '../src';
import { expectSound, vertsOf } from './modelling-fixture';

function setup(primitive = 'cube', params: Record<string, unknown> = {}) {
  const doc = SceneDoc.create({ empty: true });
  const reg = createOperatorRegistry();
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: () => undefined,
  };
  const tryRun = (id: string, p?: unknown) => reg.run(ctx, id, p);
  const run = (id: string, p?: unknown): Record<string, unknown> => {
    const r = reg.run(ctx, id, p);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result as Record<string, unknown>;
  };
  run(`mesh.primitive_${primitive}_add`, params);
  const id = ctx.state.activeId!;
  run('object.mode_set', { mode: 'EDIT' });
  const mesh = (): MeshData => doc.getMesh(doc.getObject(id)!.data!)!;
  const undo = new Y.UndoManager(doc.sharedTypes(), {
    trackedOrigins: new Set([doc.origin]),
    captureTimeout: 0,
  });
  return { doc, ctx, run, tryRun, mesh, id, undo };
}
const none = { action: 'DESELECT' };

describe('modelling operators', () => {
  it('cut in the space of the world, in one undo step', () => {
    const s = setup('cube', { location: [5, 0, 0], scale: [1, 1, 3] });
    s.run('mesh.select_all', none);
    const before = s.mesh();
    const r = s.run('mesh.bisect', {
      plane_co: [5, 0, 1.5],
      plane_no: [0, 0, 1],
      clear_outer: true,
      use_fill: true,
    });
    expect(r).toMatchObject({ faces_cut: 4, faces_removed: 5, openings_closed: 1, warnings: [] });
    expectSound(s.mesh(), true);
    expect(Math.max(...vertsOf(s.mesh()).map((p) => p[2])) * 3).toBeCloseTo(1.5, 6);
    expect(s.undo.undoStack).toHaveLength(1);
    s.undo.undo();
    expect(s.mesh()).toEqual(before);
    const miss = s.tryRun('mesh.bisect', { plane_co: [5, 0, 40] });
    expect(miss.ok).toBe(false);
  });

  it('cut along a tilted plane of a stretched object where the plane is', () => {
    const s = setup('cube', { scale: [1, 1, 4] });
    s.run('mesh.select_all', none);
    s.run('mesh.bisect', { plane_co: [0, 0, 0], plane_no: [1, 0, 1], clear_outer: true });
    for (const p of vertsOf(s.mesh())) expect(p[0] + 4 * p[2]).toBeLessThan(1e-6);
  });

  it('draw with the knife and stamp the outline of an object', () => {
    const s = setup('cube');
    s.run('mesh.select_all', none);
    const r = s.run('mesh.knife_cut', {
      points: [
        [-2, 0, 5],
        [2, 0.5, 5],
      ],
      direction: [0, 0, -1],
    });
    expect(r).toMatchObject({ faces_cut: 1, warnings: [] });
    s.run('object.mode_set', { mode: 'OBJECT' });
    s.run('mesh.primitive_circle_add', { vertices: 12, radius: 0.5, location: [0, 0, 3] });
    const circle = s.doc.getObject(s.ctx.state.activeId!)!.name;
    s.run('object.select', { objects: [s.id] });
    s.ctx.state.activeId = s.id;
    s.run('object.mode_set', { mode: 'EDIT' });
    s.run('mesh.select_all', none);
    const p = s.run('mesh.knife_project', { cutter: circle });
    expect(p).toMatchObject({ lines: 1 });
    expectSound(s.mesh(), true);
    const through = s.run('mesh.knife_project', { cutter: circle, cut_through: true });
    expect(through.faces_cut).toBeGreaterThan(0);
    expect(s.tryRun('mesh.knife_project', { cutter: 'Nobody' }).ok).toBe(false);
    expect(
      s.tryRun('mesh.knife_cut', {
        points: [
          [0, 0, 1],
          [1, 0, 1],
        ],
        through: true,
      }).ok,
    ).toBe(false);
  });

  it('shape with proportional editing', () => {
    const s = setup('grid', { x_subdivisions: 20, y_subdivisions: 20, size: 4 });
    s.run('mesh.select_all', none);
    const mid = vertsOf(s.mesh()).findIndex((p) => Math.hypot(p[0], p[1]) < 1e-6);
    s.run('mesh.select_elements', { verts: [mid] });
    s.ctx.state.proportionalEditing = true;
    s.ctx.state.proportionalSize = 1;
    const r = s.run('transform.shrink_fatten', { value: 0.5 });
    expect(r.moved_vertices).toBeGreaterThan(50);
    expect(vertsOf(s.mesh())[mid][2]).toBeCloseTo(0.5, 9);
    expect(Math.max(...vertsOf(s.mesh()).map((p) => p[2]))).toBeCloseTo(0.5, 9);
    s.ctx.state.proportionalEditing = false;
    // a call says it itself, whatever the editor is set to
    const size = { use_proportional_edit: true, proportional_size: 0.5, proportional_edit_falloff: 'LINEAR' };
    s.run('transform.translate', { value: [0, 0, 1], ...size });
    const next = vertsOf(s.mesh())[mid];
    expect(next[2]).toBeCloseTo(1.5, 9);
    const beside = vertsOf(s.mesh()).filter((p) => Math.abs(Math.hypot(p[0], p[1]) - 0.2) < 1e-6);
    expect(beside).toHaveLength(4);
    for (const p of beside) expect(p[2]).toBeGreaterThan(1);
    s.run('transform.translate', { value: [0, 0, -1], ...size });
    s.run('transform.translate', { value: [0, 0, 1] });
    s.run('transform.translate', { value: [0, 0, -1] });
    s.run('mesh.select_all', { action: 'SELECT' });
    s.run('transform.tosphere', { value: 1, radius: 2, center: [0, 0, -1] });
    for (const p of vertsOf(s.mesh())) expect(Math.hypot(p[0], p[1], p[2] + 1)).toBeCloseTo(2, 5);
    const a = vertsOf(s.mesh());
    s.run('transform.vertex_random', { offset: 0.1, seed: 3 });
    const moved = vertsOf(s.mesh()).map((p, i) => Math.hypot(p[0] - a[i][0], p[1] - a[i][1], p[2] - a[i][2]));
    expect(Math.max(...moved)).toBeLessThanOrEqual(0.1 + 1e-6);
    expect(Math.max(...moved)).toBeGreaterThan(0.05);
  });

  it('select by place, in the kind of the select mode', () => {
    const s = setup('cube', { size: 2, location: [10, 0, 0] });
    s.run('mesh.select_all', none);
    const box = { min: [9.5, -2, 0.5], max: [12, 2, 2] };
    expect(s.run('mesh.select_box', box)).toMatchObject({
      selected_verts: 2,
      selected_edges: 1,
      selected_faces: 0,
    });
    s.run('mesh.select_mode', { type: 'FACE' });
    expect(s.run('mesh.select_box', box).selected_faces).toBe(0);
    expect(s.run('mesh.select_box', { ...box, by_center: true }).selected_faces).toBe(1);
    const side = { min: [10.9, -2, -2], max: [11.1, 2, 2] };
    expect(s.run('mesh.select_box', { ...side, action: 'ADD' }).selected_faces).toBe(2);
    expect(s.run('mesh.select_box', { ...side, action: 'SUB' }).selected_faces).toBe(1);
    s.run('mesh.select_all', none);
    expect(s.tryRun('mesh.loop_to_region')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/EDGE mode/),
    });
    s.run('mesh.select_mode', { type: 'EDGE' });
    expect(s.run('mesh.select_box', side).selected_edges).toBe(4);
  });

  it('bend a bar by a quarter without changing its length', () => {
    const s = setup('cube', { scale: [0.1, 0.1, 1] });
    s.run('mesh.select_all', none);
    const e = vertsOf(s.mesh());
    const a = e.findIndex((p) => p[0] < 0 && p[1] < 0 && p[2] < 0);
    const b = e.findIndex((p) => p[0] < 0 && p[1] < 0 && p[2] > 0);
    s.run('mesh.loopcut', { edge: [a, b], number_cuts: 23 });
    s.run('mesh.select_all', { action: 'SELECT' });
    s.run('transform.bend', { angle: Math.PI / 2 });
    const world = vertsOf(s.mesh()).map((p): Vec3 => [p[0] * 0.1, p[1] * 0.1, p[2]]);
    const r = 2 / (Math.PI / 2);
    expect(Math.max(...world.map((p) => p[0]))).toBeCloseTo(r, 2);
    expect(Math.max(...world.map((p) => p[2]))).toBeCloseTo(-1 + r + 0.1, 2);
    expectSound(s.mesh(), true);
  });

  it('carry weights and shape keys over to new vertices', () => {
    const s = setup('cube');
    const meshId = s.doc.getObject(s.id)!.data!;
    const base = vertsOf(s.mesh());
    s.doc.setVertexGroups(meshId, [
      { name: 'Arm', weights: encodeFloat32(base.map((p) => (p[2] > 0 ? 1 : 0))) },
    ]);
    const key = base.flatMap((p) => [p[0] + (p[2] > 0 ? 1 : 0), p[1], p[2]]);
    const keys = [
      {
        name: 'Lean',
        data: encodeFloat32(key),
        value: 0,
        mute: false,
        slider_min: 0,
        slider_max: 1,
        relative_key: '',
      },
    ];
    s.doc.setShapeKeys(meshId, keys as never);
    const check = (what: string): void => {
      const now = vertsOf(s.mesh());
      const w = decodeFloat32(s.doc.getVertexGroups(meshId)[0].weights);
      const k = decodeFloat32(s.doc.getShapeKeys(meshId)[0].data);
      expect(w.length, what).toBe(now.length);
      expect(k.length, what).toBe(now.length * 3);
      now.forEach((p, i) => {
        expect(w[i], `${what}: weight of ${i}`).toBeCloseTo((p[2] + 1) / 2, 4);
        expect(k[i * 3] - p[0], `${what}: key of ${i}`).toBeCloseTo((p[2] + 1) / 2, 4);
      });
    };
    s.run('mesh.select_all', none);
    s.run('mesh.bisect', { plane_co: [0, 0, 0.4], plane_no: [0.2, 0.1, 1] });
    check('bisect');
    s.run('mesh.select_all', none);
    const f = s.mesh().faces.find((x) => x.length === 4)!;
    s.run('mesh.loopcut', { edge: [f[0], f[1]], number_cuts: 2 });
    check('loop cut');
    s.run('mesh.select_all', { action: 'SELECT' });
    s.run('mesh.subdivide', { number_cuts: 1 });
    check('subdivide');
    s.run('mesh.select_all', none);
    s.run('mesh.knife_cut', {
      points: [
        [-3, 0.31, 0.2],
        [3, 0.11, 0.7],
      ],
      direction: [0, 1, 0],
      through: true,
    });
    check('knife');
  });

  it('slide, open, fill and wrap', () => {
    const s = setup('cylinder', { vertices: 16 });
    s.run('mesh.select_all', none);
    const wall = s.mesh().faces.find((f) => f.length === 4)!;
    const up = wall
      .map((v, i) => [v, wall[(i + 1) % 4]])
      .find(([a, b]) => {
        const P = vertsOf(s.mesh());
        return Math.abs(P[a][2] - P[b][2]) > 1;
      })!;
    s.run('mesh.loopcut', { edge: up });
    const slid = s.run('transform.edge_slide', { value: 0.5 });
    expect(slid).toMatchObject({ moved_vertices: 16, loops: 1, positive_goes: 'mostly to +Z' });
    expect(vertsOf(s.mesh()).filter((p) => Math.abs(p[2] - 0.5) < 1e-6)).toHaveLength(16);
    s.run('mesh.offset_edge_loops_slide', { distance: 0.1 });
    expectSound(s.mesh(), true);
    expect(s.mesh().faces).toHaveLength(2 + 16 * 4);
    s.run('mesh.select_mode', { type: 'FACE' });
    s.run('mesh.select_by_normal', { direction: [0, 0, 1], angle: 0.1 });
    s.run('mesh.region_to_loop');
    expect(s.ctx.state.selectMode).toBe('EDGE');
    s.run('mesh.edge_split');
    s.run('mesh.select_mode', { type: 'FACE' });
    s.run('mesh.select_by_normal', { direction: [0, 0, 1], angle: 0.1 });
    s.run('mesh.delete', { type: 'FACE' });
    s.run('mesh.select_mode', { type: 'EDGE' });
    s.run('mesh.select_non_manifold');
    expect(s.run('mesh.fill_grid')).toMatchObject({ quads: 16 });
    expectSound(s.mesh(), true);
    s.run('mesh.select_all', { action: 'SELECT' });
    s.run('mesh.convex_hull');
    expectSound(s.mesh(), true);
  });
});
