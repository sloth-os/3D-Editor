import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { signal } from '@preact/signals';
import {
  SceneDoc,
  SceneEvaluator,
  createCube,
  insertKeyframe,
  createFCurve,
  type LightData,
  type LightPattern,
} from '@3d-editor/core';
import { EditorStateSignals, ViewState } from '../src/editor/state';
import type { ProjectSession } from '../src/project/session';
import { ViewportEngine } from '../src/viewport/engine';
import { linkedDecay, linkedLights } from '../src/viewport/light-links';
import {
  MOST_PATTERNS,
  disposePatterns,
  patternKey,
  patternProgram,
  patternedLights,
  syncPatterns,
} from '../src/viewport/light-patterns';
import { createWebGL2Stub, type WebGL2Stub } from './webgl2-stub';

/*
 * What lamps shine through as the browser draws it (viewport/light-patterns.ts). That the pictures are those
 * of the film is checked in a real browser (e2e/tests/film-light-patterns.spec.ts).
 */

const LEAVES: LightPattern = {
  kind: 'LEAVES',
  size: 0.5,
  softness: 0.2,
  strength: 1,
  speed: 1,
  turn: 0,
  seed: 1,
};

function session(): ProjectSession {
  const doc = SceneDoc.create({ empty: true });
  const revision = signal(0);
  doc.onChange(() => revision.value++);
  return {
    id: 'light-patterns-test',
    doc,
    state: new EditorStateSignals(),
    view: new ViewState(),
    evaluator: new SceneEvaluator(doc),
    revision,
    undoRevision: signal(0),
    peers: signal([]),
    schedulePresence: () => undefined,
  } as unknown as ProjectSession;
}
function lamp(doc: SceneDoc, type: LightData['type'], pattern: LightPattern | null, name = type as string) {
  const data = doc.addLight({ type, energy: 100, ...(pattern && { pattern }) });
  return doc.addObject({ type: 'LIGHT', name, data, location: [0, 0, 3] });
}
const read = (doc: SceneDoc, o: Partial<Parameters<typeof syncPatterns>[1]> = {}) =>
  syncPatterns(new SceneEvaluator(doc).evaluate(1), {
    shown: true,
    coarse: false,
    sun: null,
    picture: () => null,
    ...o,
  });
/** The uniforms of a program that looks at patterns. */
const told = () => {
  const u: Record<string, THREE.IUniform> = {};
  const program = patternProgram(u);
  return {
    program,
    frame: (i: number) => [...(u.patternFrames!.value as Float32Array).slice(i * 16, i * 16 + 16)],
    numbers: (i: number) => [...(u.patternNumbers!.value as Float32Array).slice(i * 16, i * 16 + 16)],
    tiles: u.patternTiles!.value as THREE.DataArrayTexture,
    pictures: u.patternPictures?.value as THREE.DataArrayTexture | undefined,
  };
};

afterEach(() => {
  // no pattern is left for the next test
  syncPatterns(new SceneEvaluator(SceneDoc.create({ empty: true })).evaluate(1), {
    shown: false,
    coarse: false,
    sun: null,
    picture: () => null,
  });
  disposePatterns();
});

describe('the lighting of three.js with patterns', () => {
  it('has the lines that are changed, for lamps of every kind and with links beside them', () => {
    const plain = THREE.ShaderChunk.lights_fragment_begin;
    for (const chunk of [plain, linkedLights(plain)!]) {
      const out = patternedLights(chunk)!;
      expect(out).toContain('directLight.color *= litThrough( floor( pointLights[ i ].decay / 512.0 ) );');
      expect(out).toContain('directLight.color *= litThrough( floor( spotLights[ i ].decay / 512.0 ) );');
      expect(out).toContain('directLight.color *= sunThrough( directLight.direction );');
      expect(out).toContain('rectAreaLight.color *= litThrough( rectPatterns[ i ] );');
    }
    // another version of the lighting is left as it is
    expect(patternedLights('void main() {}')).toBeNull();
  });

  it('carries falloff, figures and pattern of a lamp in one number', () => {
    for (const decay of [0, 2])
      for (const set of [0, 1, 24])
        for (const pattern of [0, 1, MOST_PATTERNS]) {
          const n = Math.fround(linkedDecay(decay, set, pattern));
          expect([n % 16, Math.floor(n / 16) % 32, Math.floor(n / 512)]).toEqual([decay, set, pattern]);
        }
  });
});

describe('the patterns of a scene', () => {
  it('give each lamp a number, and programs something to look at only while there are some', () => {
    const doc = SceneDoc.create({ empty: true });
    const plain = lamp(doc, 'POINT', null);
    expect(read(doc)).toMatchObject({ any: false, rebuild: false });
    expect(patternKey()).toBe('');
    const spot = lamp(doc, 'SPOT', LEAVES);
    const blinds = lamp(doc, 'AREA', { ...LEAVES, kind: 'BLINDS' });
    const had = read(doc);
    expect([had.any, had.rebuild]).toEqual([true, true]);
    expect([plain, spot, blinds].map((id) => had.slot(id)).sort()).toEqual([0, 1, 2]);
    expect(patternKey()).toBe('|patterns');
    // the same again: nothing to build
    expect(read(doc).rebuild).toBe(false);
    // none is looked at in a shading without lamps
    expect(read(doc, { shown: false })).toMatchObject({ any: false, rebuild: true });
  });

  it('leaves lamps beyond the number that fits shining freely', () => {
    const doc = SceneDoc.create({ empty: true });
    const ids = Array.from({ length: MOST_PATTERNS + 3 }, (_, i) => lamp(doc, 'SPOT', LEAVES, `Lamp ${i}`));
    const slots = ids.map((id) => read(doc).slot(id));
    expect(slots.filter(Boolean)).toHaveLength(MOST_PATTERNS);
    expect(new Set(slots.filter(Boolean)).size).toBe(MOST_PATTERNS);
  });

  it('uses a tile for all lamps that have it, and draws another one only for water that moves', () => {
    const doc = SceneDoc.create({ empty: true });
    lamp(doc, 'SPOT', LEAVES, 'One');
    lamp(doc, 'SPOT', { ...LEAVES, size: 2, turn: 0.3 }, 'Two');
    const pool = lamp(doc, 'SPOT', { ...LEAVES, kind: 'WATER' }, 'Pool');
    const ev = new SceneEvaluator(doc);
    const at = (frame: number) => {
      const r = syncPatterns(ev.evaluate(frame), {
        shown: true,
        coarse: true,
        sun: null,
        picture: () => null,
      });
      const t = told();
      return {
        r,
        tiles: t.tiles,
        version: t.tiles.version,
        layers: [0, 1, 2].map((i) => t.numbers(i).slice(12, 14)),
        moved: t.numbers(0).slice(4, 10),
      };
    };
    const first = at(1);
    const water = first.r.slot(pool) - 1;
    const leaves = [0, 1, 2].filter((i) => i !== water);
    expect(first.layers[leaves[0]!]).toEqual(first.layers[leaves[1]!]);
    expect(first.layers[water]).not.toEqual(first.layers[leaves[0]!]);
    const second = at(30);
    // the same texture with the leaves where they were, and the water of that moment in a layer
    expect(second.tiles).toBe(first.tiles);
    expect(second.layers[leaves[0]!]).toEqual(first.layers[leaves[0]!]);
    expect(second.version).toBeGreaterThan(first.version);
    expect(second.r.rebuild).toBe(false);
    // leaves move by numbers alone
    doc.updateLight(doc.getObject(pool)!.data!, { pattern: null });
    const third = at(40);
    const fourth = at(60);
    expect(fourth.version).toBe(third.version);
    expect(fourth.moved).not.toEqual(third.moved);
  });

  it('throws a picture once it is there, dark where it is see-through', () => {
    const doc = SceneDoc.create({ empty: true });
    const image = doc.addImage({
      name: 'Slide',
      mime: 'image/png',
      width: 2,
      height: 1,
      data: Uint8Array.of(1),
    });
    const id = lamp(doc, 'SPOT', { ...LEAVES, kind: 'IMAGE', image });
    expect(read(doc).slot(id)).toBe(0);
    const rgba = new Uint8Array(512 * 512 * 4).fill(200);
    const shown = { rgba, width: 200, height: 100 };
    const had = read(doc, { picture: (i) => (i === image ? shown : null) });
    expect([had.slot(id), had.rebuild]).toEqual([1, true]);
    expect(patternKey()).toBe('|patterns+');
    const t = told();
    expect(t.program).toContain('#define PATTERN_PICTURES');
    const layer = t.numbers(0)[12]!;
    expect((t.pictures!.image.data as Uint8Array)[layer * 512 * 512 * 4]).toBe(200);
  });

  it('shines through the sky’s clouds with the sun of the sky', () => {
    const doc = SceneDoc.create({ empty: true });
    doc.updateWorld({ environment: 'SKY', sun_pattern: { ...LEAVES, kind: 'CLOUDS', size: 30 } });
    expect(read(doc).any).toBe(false);
    expect(read(doc, { sun: [0, 0.6, 0.8] }).any).toBe(true);
    // kind 8 on its way from far off, and the axis to the sun
    const f = told().frame(0);
    expect(f[15]).toBe(8);
    expect(f.slice(8, 11).map((v) => Math.round(v * 100) / 100)).toEqual([0, 0.6, 0.8]);
  });
});

describe('the viewport', () => {
  let stub: WebGL2Stub;
  let engine: ViewportEngine;
  let s: ProjectSession;
  beforeEach(async () => {
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
    await new Promise((done) => setTimeout(done, 0));
    s = session();
    const host = document.createElement('div');
    const canvas = document.createElement('canvas');
    host.appendChild(canvas);
    document.body.appendChild(host);
    stub = createWebGL2Stub(canvas);
    canvas.getContext = ((kind: string) => (kind === 'webgl2' ? stub.gl : null)) as typeof canvas.getContext;
    engine = new ViewportEngine(canvas, s);
    s.doc.addObject({
      type: 'MESH',
      name: 'Box',
      data: s.doc.addMesh('Box', createCube()),
      material_slots: [s.doc.addMaterial({ name: 'Plain' })],
    });
    s.view.shading.value = 'RENDERED';
  });
  afterEach(() => {
    engine.dispose();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });
  const frame = () => (engine as unknown as { loop(now: number): void }).loop(performance.now());

  it('builds its programs anew for the first pattern, not for what a pattern is or how it moves', () => {
    const id = lamp(s.doc, 'SPOT', null);
    const data = s.doc.getObject(id)!.data!;
    frame();
    frame();
    const plain = stub.links;
    s.doc.updateLight(data, { pattern: LEAVES });
    frame();
    const first = stub.links;
    expect(first).toBeGreaterThan(plain);
    for (const pattern of [
      { ...LEAVES, size: 1.2, turn: 0.4 },
      { ...LEAVES, kind: 'BLINDS' as const },
      { ...LEAVES, kind: 'WATER' as const },
    ]) {
      s.doc.updateLight(data, { pattern });
      frame();
      expect(stub.links, pattern.kind).toBe(first);
    }
    let keys = createFCurve({ target_type: 'light', target_id: data, path: 'pattern.strength', index: 0 });
    keys = insertKeyframe(insertKeyframe(keys, 1, 0, 'LINEAR'), 50, 1, 'LINEAR');
    s.doc.setFCurve(keys);
    for (const f of [5, 20, 50]) {
      s.state.frame = f;
      frame();
      expect(stub.links, `frame ${f}`).toBe(first);
    }
    expect(told().frame(0)[7]).toBeCloseTo(1);
  });
});
