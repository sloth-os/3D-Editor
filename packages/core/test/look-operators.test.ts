import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  LOOK_PRESETS,
  SceneDoc,
  completeLook,
  createCube,
  createEditorState,
  createExportRenderDocument,
  createOperatorRegistry,
  createPlane,
  createUVSphere,
  cubeText,
  defaultLook,
  finalLook,
  makeLut,
  releaseRenderBuffers,
  renderShotPicture,
  setShots,
  type OperatorContext,
} from '../src';
import { estimateOperator } from '../src/operators';
import { lookCamera } from './render-desk-helpers';

/* The operators of the look (look/operators.ts), and the picture of a shot with a look. */

afterEach(() => releaseRenderBuffers());

const SIZE = { width: 64, height: 36 };

/** A ball and a box on a floor in the sun, seen by two shots, both in script scene 4. */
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
  const cams = [lookCamera(doc, [0, -9, 3], [0, 0, 0.8]), lookCamera(doc, [2, -8, 2.5], [0, 0, 0.8])];
  const shots = ['AAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBB'].map((id, i) => ({
    id,
    name: `4${'AB'[i]}`,
    camera: cams[i],
    frame_start: 1 + i * 10,
    frame_end: 10 + i * 10,
  }));
  setShots(doc, shots);
  for (const s of shots) doc.updateShotFilm(s.id, { scene: '4' });
  const reports: string[] = [];
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: (level, message) => void (level === 'WARNING' && reports.push(message)),
  };
  const reg = createOperatorRegistry();
  const run = (id: string, params: object = {}) => reg.run<Record<string, any>>(ctx, id, params);
  const ok = (id: string, params: object = {}) => {
    reports.length = 0;
    const r = run(id, params);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result as Record<string, any>;
  };
  const code = (id: string, params: object) => {
    const r = run(id, params);
    return r.ok ? null : r.code;
  };
  const [a, b] = shots;
  const undo = new Y.UndoManager(doc.sharedTypes(), {
    trackedOrigins: new Set([doc.origin]),
    captureTimeout: 0,
  });
  return { doc, ctx, reg, ok, code, reports, undo, a, b };
}

describe('look.apply_preset and look.set', () => {
  it('write the look of the film, a scene and a shot, each in one undo step', () => {
    const { doc, ok, undo, a, b } = stage();
    const before = structuredClone(doc.getFilm());
    ok('look.apply_preset', { preset: 'storybook' });
    expect(finalLook(doc, a.id)).toEqual(LOOK_PRESETS.find((p) => p.id === 'storybook')!.look);
    undo.undo();
    expect(doc.getFilm()).toEqual(before);
    undo.redo();
    ok('look.apply_preset', { preset: 'noir', target: 'scene', id: '4', amount: 0.5 });
    expect(finalLook(doc, b.id)).toMatchObject({ preset: 'noir', saturation: 0.5 });
    ok('look.set', { target: 'shot', id: '4B', exposure: 0.5, gain: 1.1 });
    expect(finalLook(doc, b.id)).toMatchObject({ exposure: 0.5, gain: [1.1, 1.1, 1.1], saturation: 0.5 });
    expect(finalLook(doc, a.id).exposure).toBe(0);
    expect(doc.getShotFilm(b.id).look).toEqual({ exposure: 0.5, gain: [1.1, 1.1, 1.1] });
    // taken back, the shot has no look of its own left
    ok('look.set', { target: 'shot', id: '4B', clear: ['exposure', 'gain'] });
    expect(doc.getShotFilm(b.id).look).toBeNull();
    ok('look.set', { clear: ['all'] });
    expect(doc.getFilm().look).toEqual(defaultLook());
  });

  it('say who keeps a look of their own, and what shows nothing alone', () => {
    const { ok, reports } = stage();
    ok('look.set', { target: 'shot', id: '4A', exposure: 1 });
    expect(ok('look.set', { exposure: 0.2 }).kept_by_their_own).toEqual(['shot 4A']);
    expect(reports).toHaveLength(1);
    expect(ok('look.set', { contrast: 1.2 }).kept_by_their_own).toEqual([]);
    ok('look.set', { bloom_radius: 0.2 });
    expect(reports[0]).toMatch(/bloom/);
  });

  it('refuse what names nothing', () => {
    const { code } = stage();
    expect(code('look.set', {})).toBe('INVALID_PARAMS');
    expect(code('look.set', { id: '4A', exposure: 1 })).toBe('INVALID_PARAMS');
    expect(code('look.set', { target: 'shot', exposure: 1 })).toBe('INVALID_PARAMS');
    expect(code('look.set', { target: 'shot', id: 'nope', exposure: 1 })).toBe('NOT_FOUND');
    expect(code('look.set', { target: 'scene', id: '9', exposure: 1 })).toBe('NOT_FOUND');
    expect(code('look.set', { exposure: 99 })).toBe('INVALID_PARAMS');
    expect(code('look.set', { lut: 'nope' })).toBe('NOT_FOUND');
    expect(code('look.apply_preset', { preset: 'nope' })).toBe('INVALID_PARAMS');
  });

  it('look.describe says where each part comes from and changes nothing', () => {
    const { doc, ok } = stage();
    ok('look.apply_preset', { preset: 'winter' });
    ok('look.set', { target: 'scene', id: '4', contrast: 1.3 });
    ok('look.set', { target: 'shot', id: '4A', exposure: 1 });
    const was = structuredClone(doc.getFilm());
    const d = ok('look.describe', { target: 'shot', id: '4A' });
    expect(d.fields.exposure).toEqual({ value: 1, from: 'shot' });
    expect(d.fields.contrast).toEqual({ value: 1.3, from: 'scene 4' });
    expect(d.fields.bloom.from).toBe('film');
    expect(d.preset).toMatchObject({ id: 'winter', from: 'film' });
    expect([...d.preset.changed].sort()).toEqual(['contrast', 'exposure']);
    expect(ok('look.describe').own_looks_below).toEqual(['scene 4', 'shot 4A']);
    expect(ok('look.describe', { presets: true }).presets).toHaveLength(LOOK_PRESETS.length);
    expect(doc.getFilm()).toEqual(was);
  });
});

describe('the picture of a shot with a look', () => {
  it('is the plain one while the look is neutral, and the same cold and after others', () => {
    const { doc, a, b } = stage();
    const at = (f = 5, more = {}) =>
      renderShotPicture(createExportRenderDocument(doc), a, f, { ...SIZE, quality: 'draft', ...more }).data;
    const plain = at();
    doc.updateShotFilm(a.id, { look: { bloom_radius: 0.3 } });
    expect(at()).toEqual(plain);
    doc.updateShotFilm(a.id, { look: LOOK_PRESETS.find((p) => p.id === 'film_stock')!.look });
    const cold = at();
    expect(cold).not.toEqual(plain);
    renderShotPicture(createExportRenderDocument(doc), b, 12, SIZE);
    expect(at()).toEqual(cold);
    expect(at(5, { filmFrame: 80 })).not.toEqual(cold);
    // without its grain the film frame does not matter
    expect(at(5, { filmFrame: 80, plain: true })).toEqual(at(5, { plain: true }));
  });
});

describe('look.match', () => {
  it('brings a shot that is off back to the other one, and leaves shots alone that match', () => {
    const { doc, ok, code, undo, a } = stage();
    expect(ok('look.match', { shot: '4A', reference_shot: '4B' }).changed).toEqual({});
    expect(doc.getShotFilm(a.id).look).toBeNull();
    ok('look.set', { target: 'shot', id: '4A', exposure: -1.2, temperature: -0.35, vignette: 0.1 });
    const r = ok('look.match', { shot: '4A', reference_shot: '4B' });
    const gap = (s: Record<string, number>, k: string) => Math.abs(s[k] - r.reference[k]);
    expect(gap(r.after, 'mean_brightness_pct')).toBeLessThan(3);
    expect(gap(r.after, 'mean_brightness_pct')).toBeLessThan(gap(r.before, 'mean_brightness_pct') / 3);
    expect(gap(r.after, 'warm_lean_pct')).toBeLessThan(gap(r.before, 'warm_lean_pct') / 2);
    const look = finalLook(doc, a.id);
    expect(Math.abs(look.exposure)).toBeLessThan(0.4);
    expect(Math.abs(look.temperature)).toBeLessThan(0.15);
    // what is no matter of matching stays
    expect(look.vignette).toBe(0.1);
    undo.undo();
    expect(finalLook(doc, a.id).exposure).toBe(-1.2);
    // from far off light is made up for by light, not by a flat picture
    ok('look.set', { target: 'shot', id: '4A', clear: ['all'] });
    ok('look.set', { target: 'shot', id: '4A', exposure: -4 });
    ok('look.match', { shot: '4A', reference_shot: '4B' });
    const far = finalLook(doc, a.id);
    expect(Math.abs(far.exposure)).toBeLessThan(0.4);
    expect(Math.abs(far.contrast - 1)).toBeLessThan(0.15);
    expect(Math.abs(far.saturation - 1)).toBeLessThan(0.2);
    ok('look.set', { target: 'shot', id: '4A', exposure: -1.2, temperature: -0.35 });
    // only what may move moves
    const only = ok('look.match', { shot: '4A', reference_shot: '4B', parts: ['exposure'] });
    expect(Object.keys(only.changed)).toEqual(['exposure']);
    expect(code('look.match', { shot: '4A', reference_shot: '4A' })).toBe('INVALID_PARAMS');
  });
});

describe('look.exposure_check', () => {
  it('finds a dark and a burnt-out shot and says what to do', () => {
    const { ok, code } = stage();
    ok('look.set', { target: 'shot', id: '4A', exposure: -5 });
    ok('look.set', { target: 'shot', id: '4B', exposure: 6 });
    const r = ok('look.exposure_check');
    const codes = r.shots.map((s: any) => s.findings.map((f: any) => f.code));
    // the cause, not its consequence: more contrast would not help a dark picture
    expect(codes[0]).toContain('TOO_DARK');
    expect(codes[0]).not.toContain('FLAT');
    expect(codes[1]).toContain('TOO_BRIGHT');
    expect(r.with_findings).toEqual(['4A', '4B']);
    expect(r.next_from).toBeNull();
    ok('look.set', { target: 'shot', id: '4A', clear: ['all'] });
    expect(ok('look.exposure_check', { shots: ['4A'], frame: 3 }).shots[0]).toMatchObject({
      frame: 3,
      findings: [],
    });
    expect(code('look.exposure_check', { from: 7 })).toBe('INVALID_PARAMS');
    expect(code('look.exposure_check', { frame: 3 })).toBe('INVALID_PARAMS');
  });
});

describe('look.lut_import and look.lut_export', () => {
  it('take a table into a look and give it back', () => {
    const { doc, ok, code, undo, a } = stage();
    const cube = cubeText(
      makeLut(6, (c) => [c[2], c[1], c[0]]),
      'Swap',
    );
    const images = doc.listImages().length;
    const r = ok('look.lut_import', { cube, target: 'shot', id: '4A', amount: 0.7 });
    expect(r).toMatchObject({ name: 'Swap', kind: '3D', size: 6 });
    expect(finalLook(doc, a.id)).toMatchObject({ lut: r.image, lut_amount: 0.7 });
    const back = ok('look.lut_export', { image: 'Swap' });
    expect(back.cube).toBe(cube);
    // image and look are one step
    undo.undo();
    expect(doc.listImages()).toHaveLength(images);
    expect(doc.getShotFilm(a.id).look).toBeNull();
    expect(code('look.lut_import', { cube: 'no table' })).toBe('INVALID_PARAMS');
    const picture = doc.addImage({
      name: 'Photo',
      mime: 'image/png',
      width: 20,
      height: 20,
      data: new Uint8Array(4),
    });
    expect(code('look.set', { lut: picture })).toBe('INVALID_PARAMS');
  });

  it('gives the grade of a look as a table that does the same', () => {
    const { doc, ok, reports, a } = stage();
    const grade = { contrast: 1.2, saturation: 0.6, shadow_amount: 0.3, shadow_color: [0, 0.3, 1] };
    ok('look.set', { ...grade, bloom: 0.2 });
    const { cube, left_out } = ok('look.lut_export', { size: 33 });
    expect(left_out).toEqual(['bloom']);
    expect(reports).toHaveLength(1);
    ok('look.set', { clear: ['bloom'] });
    const at = () =>
      renderShotPicture(createExportRenderDocument(doc), a, 5, { ...SIZE, quality: 'draft' }).data;
    const graded = at();
    ok('look.set', { clear: ['all'] });
    ok('look.lut_import', { cube, target: 'film' });
    const byTable = at();
    let off = 0;
    byTable.forEach((v, i) => (off = Math.max(off, Math.abs(v - graded[i]))));
    expect(off).toBeLessThanOrEqual(4);
  });

  it('estimate more for more', () => {
    const { ctx, doc } = stage();
    const of = (id: string, p: object) => estimateOperator(id, ctx, p)!;
    expect(of('look.lut_export', { size: 64 }).bytes).toBeGreaterThan(
      of('look.lut_export', { size: 17 }).bytes,
    );
    const long = of('look.lut_import', { cube: '0'.repeat(1e6), size: 33 });
    expect(long.bytes).toBeGreaterThan(of('look.lut_import', { cube: '', size: 33 }).bytes + 2e7);
    expect(long.addedStoredBytes).toBeGreaterThanOrEqual(33 ** 3 * 4);
    const small = of('look.match', {}).bytes;
    doc.addObject({
      type: 'MESH',
      name: 'Big',
      data: doc.addMesh('Big', createUVSphere({ segments: 200, ring_count: 100 })),
    });
    expect(of('look.match', {}).bytes).toBeGreaterThan(small + 1e6);
  });
});

describe('projects without a film', () => {
  it('have a neutral look and stay as they are when described', () => {
    const doc = SceneDoc.create();
    expect(completeLook(doc.getFilm().look)).toEqual(defaultLook());
  });
});
