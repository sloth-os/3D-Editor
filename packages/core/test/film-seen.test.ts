import { afterEach, describe, expect, it } from 'vitest';
import {
  FILM_SEEN_SEVERITY,
  SceneDoc,
  createCube,
  createEditorState,
  createExportRenderDocument,
  createOperatorRegistry,
  createPlane,
  createUVSphere,
  filmTimeline,
  releaseRenderBuffers,
  seenFindings,
  setShots,
} from '../src';
import { lookCamera } from './render-desk-helpers';

afterEach(() => releaseRenderBuffers());

/** A ball and a box on a floor in the sun, in one shot. */
function stage() {
  const doc = SceneDoc.create({ empty: true });
  const add = (
    name: string,
    mesh: ReturnType<typeof createCube>,
    color: number[],
    location: [number, number, number],
  ) =>
    doc.addObject({
      type: 'MESH',
      name,
      data: doc.addMesh(name, mesh),
      material_slots: [
        doc.addMaterial({ name, base_color: [color[0], color[1], color[2], 1], roughness: 0.7 }),
      ],
      location,
    });
  add('Floor', createPlane({ size: 30 }), [0.5, 0.48, 0.45], [0, 0, 0]);
  add('Ball', createUVSphere({ segments: 16, ring_count: 8, radius: 1 }), [0.7, 0.25, 0.15], [-1.2, 0, 1]);
  add('Box', createCube({ size: 1.6 }), [0.2, 0.35, 0.6], [1.2, 0.4, 0.8]);
  const light = doc.addLight({ name: 'Sun', type: 'SUN', energy: 3 });
  doc.addObject({ type: 'LIGHT', name: 'Sun', data: light, rotation_euler: [0.7, 0.3, 0] });
  setShots(doc, [
    {
      id: 'A'.repeat(16),
      name: '4A',
      camera: lookCamera(doc, [0, -9, 3], [0, 0, 0.8]),
      frame_start: 11,
      frame_end: 30,
    },
    { id: 'B'.repeat(16), name: '4B', camera: null, frame_start: 31, frame_end: 40 },
  ]);
  const reg = createOperatorRegistry();
  const run = (operator: string, params: Record<string, unknown>) => {
    const r = reg.run(
      { doc, state: createEditorState(), origin: doc.origin, source: 'mcp', report: () => {} },
      operator,
      params,
    );
    if (!r.ok) throw new Error(r.error);
  };
  const seen = (frame?: number) =>
    seenFindings(createExportRenderDocument(doc), filmTimeline(doc).shots[0], frame);
  return { doc, run, seen };
}

describe('seenFindings', () => {
  it('has nothing to say of a picture that is lit', () => {
    expect(stage().seen()).toEqual([]);
  });

  it('finds what is too dark or too bright, where it is, and mends it with its call', () => {
    for (const [exposure, code] of [
      [-5, 'picture_dark'],
      [5, 'picture_bright'],
    ] as const) {
      const { run, seen } = stage();
      run('look.set', { target: 'shot', id: '4A', exposure });
      const found = seen().find((f) => f.code === code)!;
      expect(found).toMatchObject({ severity: 'warning', shot: 'A'.repeat(16), strip: null, frame: 10 });
      expect(found.message).toMatch(/^Shot 4A: [a-z]/);
      expect(found.fix.length).toBeGreaterThan(10);
      expect(found.call).toMatchObject({ operator: 'look.set', params: { target: 'shot' } });
      // each step goes the right way; a few of them arrive
      for (let i = 0; i < 8; i++) {
        const next = seen().find((f) => f.code === code);
        if (!next) break;
        run(next.call!.operator, next.call!.params);
      }
      expect(seen().map((f) => f.code)).not.toContain(code);
    }
  });

  it('looks at the film frame it is given', () => {
    const { run, seen } = stage();
    run('look.set', { target: 'shot', id: '4A', exposure: -5 });
    expect(seen(3)[0].frame).toBe(3);
  });

  it('says nothing of a shot without a camera', () => {
    const { doc } = stage();
    expect(seenFindings(createExportRenderDocument(doc), filmTimeline(doc).shots[1])).toEqual([]);
  });

  it('has a severity for every code', () => {
    for (const s of Object.values(FILM_SEEN_SEVERITY)) expect(['warning', 'info']).toContain(s);
  });
});
