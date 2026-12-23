import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import {
  EFFECT_PRESETS,
  EFFECT_PRESET_NAMES,
  EMITTER_SETTING_NAMES,
  createOperatorRegistry,
  emittersOf,
  fcurveKey,
  storedEmitterSettings,
} from '../src/index';
import { fxScene, points, shown, type FxScene } from './fx-helpers';

const count = (s: FxScene) => ({
  objects: s.doc.listObjects().length,
  curves: s.doc.listFCurves().length,
  lights: s.doc.listLights().length,
  meshes: s.doc.listMeshBlocks().length,
  materials: s.doc.listMaterials().length,
});

describe('presets', () => {
  it.each(EFFECT_PRESET_NAMES)('%s plays: particles, no problems, the same cold', (preset) => {
    const s = fxScene();
    s.ok('mesh.primitive_plane_add', { size: 100 });
    const r = s.ok('fx.add', { preset, frame: EFFECT_PRESETS[preset].kind === 'ONCE' ? 10 : undefined });
    expect(r.warnings).toEqual([]);
    expect(r.most_particles).toBeGreaterThan(0);
    expect(r.most_particles).toBeLessThan(60_000);
    let most = 0;
    for (const f of [11, 16, 40]) {
      const scene = s.at(f);
      expect(scene.errors).toEqual([]);
      for (const b of scene.sprites) {
        most = Math.max(most, b.count);
        for (const a of [b.positions, b.sizes, b.colors]) expect(a.every(Number.isFinite)).toBe(true);
      }
    }
    expect(most).toBeGreaterThan(0);
    expect(shown(s.cold(16))).toBe(shown(s.at(16)));
    // every stored setting is one the schema knows
    const o = s.doc.getObject(r.effect)!;
    for (const p of emittersOf(o)) expect(storedEmitterSettings(p).errors).toEqual([]);
  });

  it('what happens once is over after a while', () => {
    for (const preset of EFFECT_PRESET_NAMES.filter((n) => EFFECT_PRESETS[n].kind === 'ONCE')) {
      const s = fxScene();
      const r = s.ok('fx.add', { preset, frame: 10 });
      expect(s.at(9).sprites, preset).toHaveLength(0);
      const [first, last] = r.frames;
      expect(first).toBe(10);
      if (last !== null) expect(s.at(last + 1).sprites, preset).toHaveLength(0);
    }
  });
});

describe('fx.add', () => {
  it('makes an empty with emitters and a light that flickers with the scene', () => {
    const s = fxScene();
    const r = s.ok('fx.add', { preset: 'campfire', location: [2, 1, 0], name: 'Camp' });
    const root = s.doc.getObject(r.effect)!;
    expect([root.type, root.name, root.effect?.preset]).toEqual(['EMPTY', 'Camp', 'campfire']);
    expect(r.location).toEqual([2, 1, 0]);
    const light = (f: number) => s.at(f).byId.get(r.light)!.light!.energy;
    const seen = Array.from({ length: 12 }, (_, i) => light(10 + i * 3));
    expect(Math.max(...seen) / Math.min(...seen)).toBeGreaterThan(1.05);
    expect(s.cold(22).byId.get(r.light)!.light!.energy).toBe(light(22));
    expect(s.ok('fx.add', { preset: 'campfire', light: false }).light).toBeUndefined();
  });

  it('sits on top of what it is attached to and moves with it, whatever its scale', () => {
    const s = fxScene();
    s.ok('mesh.primitive_cube_add', { size: 2, location: [0, 0, 1] });
    const cube = s.ctx.state.activeId!;
    s.doc.updateObject(cube, { scale: [1, 1, 3] });
    const r = s.ok('fx.add', { preset: 'chimney_smoke', object: cube, scale: 2 });
    expect(r.location[2]).toBeCloseTo(4, 3);
    expect(r.scale).toBeCloseTo(2, 2);
    s.doc.updateObject(cube, { location: [5, 0, 1] });
    expect(s.at(1).byId.get(r.effect)!.worldMatrix[12]).toBeCloseTo(5);
  });

  it('covers the surface of a mesh that moves', () => {
    const s = fxScene();
    s.ok('mesh.primitive_uv_sphere_add', { radius: 1, location: [0, 0, 2] });
    const ball = s.ctx.state.activeId!;
    s.ok('fx.add', { preset: 'fire', object: ball, surface: true });
    const flames = s.at(20).sprites.find((b) => b.shape === 'FLAME')!;
    const far = points(s.at(20), s.at(20).sprites.indexOf(flames))
      .filter((_, i) => flames.ages![i] < 0.1)
      .map((p) => Math.hypot(p[0], p[1], p[2] - 2));
    expect(far.length).toBeGreaterThan(3);
    for (const d of far) expect(Math.abs(d - 1)).toBeLessThan(0.15);
  });

  it('is one step of undo', () => {
    const s = fxScene();
    s.ok('mesh.primitive_cube_add');
    const undo = new Y.UndoManager(s.doc.ydoc, {
      trackedOrigins: new Set([s.doc.origin]),
      captureTimeout: 0,
    });
    const before = JSON.stringify(s.doc.toSnapshot().objects);
    const n = count(s);
    s.ok('fx.add', { preset: 'explosion', frame: 10 });
    expect(undo.undoStack).toHaveLength(1);
    undo.undo();
    expect(count(s)).toEqual(n);
    expect(JSON.stringify(s.doc.toSnapshot().objects)).toBe(before);
  });

  it('says what to do instead when it cannot', () => {
    const s = fxScene();
    s.ok('mesh.primitive_cube_add');
    const cube = s.doc.getObject(s.ctx.state.activeId!)!.name;
    const error = (p: object) => {
      const n = count(s);
      const r = s.run('fx.add', p);
      expect(r.ok).toBe(false);
      expect(count(s)).toEqual(n);
      return r.ok ? '' : r.error;
    };
    expect(error({ preset: 'fire', object: 'Nobody' })).toContain("no object 'Nobody'");
    expect(error({ preset: 'fire', surface: true })).toContain('needs `object`');
    expect(error({ preset: 'explosion', object: cube, surface: true })).toContain('these can: ');
    expect(error({ preset: 'torch', object: cube, bone: 'hand' })).toContain('it is no armature');
    expect(error({ preset: 'blaze' })).toMatch(/preset/);
    expect(error({ preset: 'fire', emitters: { Flames: { sise: 2 } } })).toMatch(/sise/);
  });

  it('warns of what changes nothing', () => {
    const s = fxScene();
    s.doc.updateRender({ engine: 'PATHTRACER' });
    const { warnings } = s.ok('fx.add', { preset: 'explosion', frame: 9999, length: 20, area: [2, 2] });
    expect(warnings.join(' ')).toMatch(/no area.*happens once.*outside.*path tracer/);
  });
});

describe('fx.update', () => {
  it('changes what is given and keeps the rest, single settings too', () => {
    const s = fxScene();
    const { effect } = s.ok('fx.add', { preset: 'campfire', scale: 2, emitters: { Flames: { size: 0.31 } } });
    const n = count(s);
    const flames = () =>
      storedEmitterSettings(emittersOf(s.doc.getObject(effect)!).find((p) => p.name === 'Flames')!).settings;
    const rate = flames().rate;
    s.ok('fx.update', { effect, intensity: 3, color: [0.1, 0.4, 1] });
    expect(flames().size).toBe(0.31);
    expect(flames().rate).toBeGreaterThan(rate);
    expect(flames().heat_colors.some((c) => c[2] > c[0])).toBe(true);
    expect(s.doc.getObject(effect)!.scale[0]).toBeCloseTo(2);
    s.ok('fx.update', { effect, intensity: 1, emitters: { Flames: null }, scale: 1 });
    expect(flames().size).not.toBe(0.31);
    expect(flames().rate).toBeGreaterThan(0);
    // made again, not added: nothing is left over
    expect(count(s)).toEqual(n);
  });

  it('puts another effect in its place, and its light goes with it', () => {
    const s = fxScene();
    const { effect } = s.ok('fx.add', { preset: 'torch' });
    s.ok('fx.update', { effect, preset: 'steam' });
    expect(s.doc.getObject(effect)!.effect!.preset).toBe('steam');
    expect(count(s)).toMatchObject({ objects: 1, lights: 0, curves: 0 });
  });

  it('refuses what is no effect', () => {
    const s = fxScene();
    s.ok('mesh.primitive_cube_add');
    const r = s.run('fx.update', { effect: s.ctx.state.activeId, intensity: 2 });
    expect(!r.ok && r.error).toContain('not an effect made by fx.add');
  });
});

describe('fx.remove', () => {
  it('takes light, animation and pieces with it and nothing else', () => {
    const s = fxScene();
    s.ok('mesh.primitive_cube_add');
    const n = count(s);
    const names = ['explosion', 'campfire', 'fireworks'].map((preset) => s.ok('fx.add', { preset }).effect);
    expect(count(s).objects).toBeGreaterThan(n.objects + 4);
    expect(s.ok('fx.remove', { effects: names }).removed).toHaveLength(3);
    expect(count(s)).toEqual(n);
    const r = s.run('fx.remove', { effects: ['Campfire'] });
    expect(!r.ok && r.error).toContain("no object 'Campfire'");
  });
});

describe('fx.describe', () => {
  it('lists presets, one preset, and what an effect shows; it changes nothing', () => {
    const s = fxScene();
    const { effect } = s.ok('fx.add', { preset: 'campfire', location: [3, 0, 0] });
    const before = JSON.stringify(s.doc.toSnapshot());
    const all = s.ok('fx.describe');
    expect(all.presets).toHaveLength(EFFECT_PRESET_NAMES.length);
    expect(all.effects).toMatchObject([{ effect, preset: 'campfire' }]);
    const one = s.ok('fx.describe', { preset: 'rain' });
    expect(one.kind).toBe('AROUND');
    expect(Object.keys(one.emitters).length).toBeGreaterThan(0);
    const seen = s.ok('fx.describe', { effect, frame: 40 }).seen;
    expect(seen.particles.Flames).toBeGreaterThan(3);
    expect(seen.bounds.min[0]).toBeGreaterThan(1);
    expect(seen.bounds.max[0]).toBeLessThan(5);
    expect(seen.problems).toEqual([]);
    expect(JSON.stringify(s.doc.toSnapshot())).toBe(before);
    expect(createOperatorRegistry().get('fx.describe')!.undo).toBe(false);
  });
});

describe('fx.emitter', () => {
  it('adds, changes and removes an emitter of any object', () => {
    const s = fxScene();
    s.ok('mesh.primitive_cube_add');
    const object = s.ctx.state.activeId!;
    expect(s.ok('fx.emitter', { object }).warnings[0]).toContain('Nothing is born yet');
    s.ok('fx.emitter', { object, settings: { rate: 50, speed: 1 } });
    const r = s.ok('fx.emitter', { object, settings: { shape: 'STAR' } });
    expect(r.settings).toMatchObject({ rate: 50, speed: 1, shape: 'STAR' });
    expect(s.at(50).sprites[0].shape).toBe('STAR');
    expect(emittersOf(s.doc.getObject(object)!)).toHaveLength(1);
    s.ok('fx.emitter', { object, remove: true });
    expect(s.at(50).sprites).toHaveLength(0);
    const again = s.run('fx.emitter', { object, remove: true });
    expect(!again.ok && again.error).toContain('has no emitter');
  });

  it('draws copies of objects that tumble and come to lie on the ground', () => {
    const s = fxScene();
    s.ok('mesh.primitive_cylinder_add', { radius: 0.1, depth: 0.02 });
    const coin = s.ctx.state.activeId!;
    s.doc.updateObject(coin, { hide_render: true, hide_viewport: true });
    s.ok('object.empty_add', { location: [0, 0, 2] });
    const object = s.ctx.state.activeId!;
    const settings = {
      bursts: [{ frame: 1, count: 12 }],
      lifetime: 30,
      lifetime_random: 0,
      gravity: 1,
      speed: 1,
      collide: 'PLANE',
      draw: 'OBJECTS',
      size: 1,
      size_random: 0,
      objects: [coin],
      tumble: 8,
      settle: true,
    };
    expect(s.ok('fx.emitter', { object, settings }).warnings).toEqual([]);
    const lying = s.at(300).instances;
    expect(lying).toHaveLength(12);
    for (const i of lying) {
      expect(i.sourceId).toBe(coin);
      expect(Math.abs(i.matrix[10])).toBeCloseTo(1, 2);
      expect(i.matrix[14]).toBeCloseTo(0, 1);
    }
  });

  it('what it changes on an effect outlives fx.update', () => {
    const s = fxScene();
    const { effect } = s.ok('fx.add', { preset: 'fire' });
    s.ok('fx.emitter', { object: effect, emitter: 'Flames', settings: { size: 0.77 } });
    s.ok('fx.update', { effect, intensity: 2 });
    const p = emittersOf(s.doc.getObject(effect)!).find((x) => x.name === 'Flames')!;
    expect(p.emitter!.size).toBe(0.77);
  });
});

it('a light of an effect has its curves on its own data', () => {
  const s = fxScene();
  const { light } = s.ok('fx.add', { preset: 'explosion', frame: 10 });
  const data = s.doc.getObject(light)!.data!;
  const curves = s.doc.listFCurves(data);
  expect(curves.length).toBeGreaterThan(0);
  expect(new Set(curves.map(fcurveKey)).size).toBe(curves.length);
});

it('docs/film-effects.md lists every preset with its size and every setting', () => {
  const page = readFileSync(new URL('../../../docs/film-effects.md', import.meta.url), 'utf8');
  for (const n of EFFECT_PRESET_NAMES) {
    const row = page.split('\n').find((l) => l.startsWith(`| \`${n}\` `));
    expect(row, n).toContain(EFFECT_PRESETS[n].size);
    expect(row, n).toContain(` ${EFFECT_PRESETS[n].kind} `);
  }
  for (const n of EMITTER_SETTING_NAMES) expect(page, n).toMatch(new RegExp(`^\\| \`${n}\` `, 'm'));
});
