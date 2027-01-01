import { describe, expect, it } from 'vitest';
import {
  CLOUD_KINDS,
  SceneDoc,
  SceneEvaluator,
  createEditorState,
  createOperatorRegistry,
  createPlane,
  defaultWorldSettings,
  renderSceneSoftware,
  skyEquirect,
  skyIrradianceSH,
  type CloudKind,
  type OperatorContext,
  type RenderedImage,
  type SkyClouds,
  type WorldSettings,
} from '../src';
import { cloudsBefore, prepareSky, sunDirection } from '../src/render/sky';

const deg = (d: number) => (d * Math.PI) / 180;

function setup() {
  const doc = SceneDoc.create({ empty: true });
  const reg = createOperatorRegistry();
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: () => undefined,
  };
  const run = (id: string, params?: unknown) => reg.run<Record<string, unknown>>(ctx, id, params);
  return { doc, run };
}

const sky = (clouds?: Partial<SkyClouds> | null, more: Partial<WorldSettings> = {}): WorldSettings => ({
  ...defaultWorldSettings(),
  environment: 'SKY',
  sun_elevation: deg(40),
  sun_rotation: deg(120),
  ...more,
  ...(clouds === undefined
    ? {}
    : { clouds: clouds && { kind: 'FAIR' as CloudKind, amount: 0.5, seed: 1, ...clouds } }),
});

/** Directions spread evenly over the sky, from `low` degrees up. */
function directions(n: number, low = 6): [number, number, number][] {
  const z0 = Math.sin(deg(low));
  return Array.from({ length: n }, (_, i) => {
    const z = z0 + ((i + 0.5) / n) * (1 - z0);
    const a = i * 2.399963;
    const f = Math.sqrt(1 - z * z);
    return [f * Math.cos(a), f * Math.sin(a), z];
  });
}

function look(w: WorldSettings, dirs: readonly (readonly number[])[], pixel = 0.02): number[][] {
  const m = prepareSky(w);
  const c = new Float64Array(4);
  return dirs.map(([x, y, z]) => {
    cloudsBefore(m, x, y, z, pixel, c);
    return [...c];
  });
}

/** Share of the sky the clouds hide. */
const cover = (w: WorldSettings) => look(w, directions(300)).reduce((s, c) => s + (1 - c[3]), 0) / 300;

describe('the clouds of the sky', () => {
  it('are the same every time, finite, and let through between nothing and everything', () => {
    const dirs = directions(160, 1);
    for (const kind of CLOUD_KINDS) {
      const w = sky({ kind, amount: 0.6, seed: 7 });
      const a = look(w, dirs);
      for (const c of a) {
        for (const v of c) expect(Number.isFinite(v), kind).toBe(true);
        expect(Math.min(...c), kind).toBeGreaterThanOrEqual(0);
        expect(c[3], kind).toBeLessThanOrEqual(1);
      }
      // looked at the other way round, by a sky made anew (another strength: another entry of the cache)
      prepareSky(sky({ kind: 'FAIR', amount: 0.1, seed: 99 }));
      expect(look(structuredClone(w), [...dirs].reverse()).reverse(), kind).toEqual(a);
      // another number, another sky
      if (kind !== 'OVERCAST') expect(look(sky({ kind, amount: 0.6, seed: 8 }), dirs)).not.toEqual(a);
    }
  });

  it('cover more of it the more of them there are; grey lids and storms close it', () => {
    for (const kind of ['FAIR', 'TOWERS', 'BANKS', 'HIGH'] as const) {
      const [some, more, full] = [0.25, 0.5, 1].map((amount) => cover(sky({ kind, amount })));
      expect(some, kind).toBeGreaterThan(0.01);
      expect(more, kind).toBeGreaterThan(some);
      expect(full, kind).toBeGreaterThan(more + 0.03);
      expect(full, kind).toBeGreaterThan(0.2);
      expect(full, kind).toBeLessThan(0.7);
    }
    for (const [kind, amount] of [
      ['OVERCAST', 0.5],
      ['OVERCAST', 1],
      ['STORM', 0.25],
      ['STORM', 1],
    ] as const) {
      const w = sky({ kind, amount });
      expect(cover(w), `${kind} ${amount}`).toBeGreaterThan(0.98);
      expect(look(w, [sunDirection(w)], 0.006)[0][3], `${kind} ${amount}`).toBeLessThan(0.05);
    }
    // a thin grey lid has holes
    expect(cover(sky({ kind: 'OVERCAST', amount: 0.25 }))).toBeLessThan(0.8);
    // below the horizon there are none
    expect(look(sky({ kind: 'STORM', amount: 1 }), [[0.6, 0, -0.8]])[0]).toEqual([0, 0, 0, 1]);
  });

  it('change the light the sky gives a little, and nothing without them', () => {
    const bare = sky();
    const none = sky(null);
    expect(bare).not.toHaveProperty('clouds');
    expect(prepareSky(none).clouds).toBe(null);
    expect(skyEquirect(none, 64, 32, { sun: true })).toEqual(skyEquirect(bare, 64, 32, { sun: true }));
    expect(skyIrradianceSH(none)).toEqual(skyIrradianceSH(bare));
    const before = skyIrradianceSH(bare);
    const after = skyIrradianceSH(sky({ kind: 'FAIR', amount: 0.5 }));
    for (let c = 0; c < 3; c++) {
      const r = after[c] / before[c];
      expect(r).toBeGreaterThan(0.9);
      expect(r).toBeLessThan(1.35);
      expect(r).not.toBe(1);
    }
    // the sky's picture has them where they were looked for
    const pic = skyEquirect(sky({ kind: 'TOWERS', amount: 0.7 }), 128, 64, { sun: false });
    const plain = skyEquirect(bare, 128, 64, { sun: false });
    let changed = 0;
    for (let i = 0; i < 128 * 32; i++) if (Math.abs(pic[i * 3] - plain[i * 3]) > 0.02) changed++;
    expect(changed).toBeGreaterThan(200);
    expect(pic.subarray(128 * 33 * 3)).toEqual(plain.subarray(128 * 33 * 3));
  });

  it('drift with the wind, by the time of the scene, at any frame asked for alone', () => {
    const { doc, run } = setup();
    expect(run('world.clouds_set', { kind: 'TOWERS', speed: 40, heading: 0 }).ok).toBe(true);
    const at = (frame: number) => new SceneEvaluator(doc).evaluate(frame, { forRender: true }).world;
    const fps = doc.getScene().fps;
    expect(at(1 + 50 * fps).clouds!.time).toBeCloseTo(50, 6);
    const dirs = directions(200, 20);
    const a = look(at(1), dirs);
    const b = look(at(1 + 50 * fps), dirs);
    expect(b).not.toEqual(a);
    expect(look(at(1 + 50 * fps), dirs)).toEqual(b);
    // 2 km eastwards in 50 s: what stood overhead stands towards +X now
    const over = look(at(1), [[0, 0, 1]], 0.006)[0];
    const moved = look(
      at(1 + 50 * fps),
      [[2, 0, 1.2 * 1.03]].map((v) => {
        const l = Math.hypot(...v);
        return v.map((q) => q / l);
      }),
      0.006,
    )[0];
    for (let k = 0; k < 4; k++) expect(moved[k]).toBeCloseTo(over[k], 1);
    // the document itself holds no time, and a still sky gets none
    expect(doc.getWorld().clouds).not.toHaveProperty('time');
    run('world.clouds_set', { speed: 0 });
    expect(at(500).clouds).not.toHaveProperty('time');
  });
});

describe('world.clouds_set', () => {
  it('puts clouds into the sky, changes what it is told, and takes them away', () => {
    const { doc, run } = setup();
    const r = run('world.clouds_set', { kind: 'OVERCAST', amount: 1 });
    expect(r.ok).toBe(true);
    expect(r.result).toMatchObject({ scene: null, sun: 0 });
    expect(r.result!.cover).toBeGreaterThan(0.95);
    const w = doc.getWorld();
    expect(w).toMatchObject({ environment: 'SKY', show_environment_background: true });
    expect(w.clouds).toEqual({ kind: 'OVERCAST', amount: 1, seed: 1, speed: 6 });
    expect(run('world.clouds_set', { kind: 'FAIR', amount: 0.2, size: 1.5 }).result!.cover).toBeLessThan(0.5);
    expect(doc.getWorld().clouds).toEqual({ kind: 'FAIR', amount: 0.2, seed: 1, speed: 6, size: 1.5 });
    expect(run('world.clouds_set', { remove: true }).result).toMatchObject({
      clouds: null,
      cover: 0,
      sun: 1,
    });
    expect(doc.getWorld().clouds ?? null).toBe(null);
    expect(run('world.clouds_set', { kind: 'FOG' }).ok).toBe(false);
    expect(run('world.clouds_set', { amount: 2 }).ok).toBe(false);
  });

  it('gives a scene of the script a sky of its own', () => {
    const { doc, run } = setup();
    expect(
      run('film.script_set', { text: 'EXT. HILL - DAY\n\nANN\nHello.\n\nEXT. HILL - DAY\n\nANN\nRain.\n' })
        .ok,
    ).toBe(true);
    run('film.script_breakdown', { apply: true });
    const scenes = Object.keys(doc.getFilm().scenes);
    expect(scenes.length).toBe(2);
    expect(run('world.clouds_set', { scene: scenes[1], kind: 'STORM', amount: 0.9 }).ok).toBe(true);
    expect(doc.getFilm().scenes[scenes[1]].world!.clouds).toMatchObject({ kind: 'STORM', amount: 0.9 });
    expect(doc.getFilm().scenes[scenes[0]].world?.clouds ?? null).toBe(null);
    expect(doc.getWorld()).not.toHaveProperty('clouds');
    const no = run('world.clouds_set', { scene: '77', kind: 'STORM' });
    expect(no.ok).toBe(false);
    expect(no.error).toMatch(/has no scene '77': it has/);
  });

  it('leaves a world that shows a picture of a place alone', () => {
    const { doc, run } = setup();
    doc.updateWorld({ environment: 'IMAGE' });
    const no = run('world.clouds_set', {});
    expect(no.ok).toBe(false);
    expect(no.error).toMatch(/world\.sky_set/);
  });
});

describe('pictures with clouds', () => {
  const view = (to: readonly number[], fovY = 0.7) => ({
    position: [0, 0, 0] as [number, number, number],
    target: [to[0] * 100, to[1] * 100, to[2] * 100] as [number, number, number],
    fovY,
  });
  const mean = (img: RenderedImage) => {
    let s = 0;
    for (let i = 0; i < img.data.length; i += 4) s += img.data[i];
    return s / (img.data.length / 4);
  };
  /** Share of the pixels that are redder than in the other picture: white heaps before a blue sky. */
  const redder = (a: RenderedImage, b: RenderedImage) => {
    let n = 0;
    for (let i = 0; i < a.data.length; i += 4) if (a.data[i] > b.data[i] + 12) n++;
    return n / (a.data.length / 4);
  };

  it('show them behind everything, in both renderers', () => {
    const { doc, run } = setup();
    run('world.sky_set', { sun_elevation: deg(45), sun_rotation: 0, strength: 1 });
    doc.updateRender({ view_transform: 'STANDARD' });
    const draw = (engine: 'RASTER' | 'PATHTRACER') =>
      renderSceneSoftware(doc, {
        width: 48,
        height: 32,
        samples: 2,
        engine,
        view: view([0.2, -0.9, 0.3], 0.9),
      });
    const bare = { raster: draw('RASTER'), traced: draw('PATHTRACER') };
    run('world.clouds_set', { kind: 'TOWERS', amount: 1, seed: 3 });
    const cloudy = { raster: draw('RASTER'), traced: draw('PATHTRACER') };
    expect(redder(cloudy.raster, bare.raster)).toBeGreaterThan(0.12);
    expect(redder(cloudy.traced, bare.traced)).toBeGreaterThan(0.12);
    // the same clouds in both
    expect(Math.abs(mean(cloudy.raster) - mean(cloudy.traced))).toBeLessThan(4);
  });

  it('pass before stars that say so, and not before other things', () => {
    const { doc, run } = setup();
    run('world.sky_set', { sun_elevation: deg(-15) });
    run('world.clouds_set', { kind: 'OVERCAST', amount: 1 });
    const mesh = doc.addMesh('Star', createPlane({ size: 30 }));
    const glow = doc.addMaterial({
      name: 'Glow',
      base_color: [0, 0, 0, 1],
      emission_color: [1, 1, 1],
      emission_strength: 4,
    });
    const id = doc.addObject({
      type: 'MESH',
      name: 'Star',
      data: mesh,
      material_slots: [glow],
      location: [0, 0, 100],
      rotation_euler: [Math.PI, 0, 0],
    });
    for (const engine of ['RASTER', 'PATHTRACER'] as const) {
      const centre = () => {
        const p = renderSceneSoftware(doc, {
          width: 16,
          height: 16,
          samples: 1,
          engine,
          view: { ...view([0, 0, 1], 0.2), up: [0, 1, 0] as [number, number, number] },
        });
        return p.data[(8 * 16 + 8) * 4];
      };
      doc.clearFields('objects', id, ['behind_clouds']);
      const before = centre();
      doc.updateObject(id, { behind_clouds: true });
      const behind = centre();
      expect(before, engine).toBeGreaterThan(200);
      expect(behind, engine).toBeLessThan(before - 100);
    }
  });
});
