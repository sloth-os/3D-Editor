import { describe, expect, it } from 'vitest';
import {
  EMITTER_DEFAULTS,
  EmitterPatchSchema,
  MAX_EMITTER_PARTICLES,
  MAX_SCENE_PARTICLES,
  betweenFrames,
  coverAt,
  coverMap,
  createCube,
  emitterChanges,
  matrixScale,
  noiseTiles,
  normalizeEmitterSettings,
  overLife,
  swirl,
  SceneEvaluator,
  type EmitterPatch,
  type ParticleSystemData,
} from '../src/index';
import { addEmitters, fxScene, points, shown } from './fx-helpers';

const FOUNTAIN: EmitterPatch = {
  rate: 120,
  lifetime: 1.5,
  velocity: [0, 0, 5],
  spread: 0.4,
  gravity: 1,
  drag: 0.4,
  turbulence: 0.8,
  wind: [1, 0, 0],
};

describe('flight of particles', () => {
  it('a throw without air is the parabola of the schoolbook', () => {
    const s = fxScene();
    addEmitters(s, {
      a: {
        bursts: [{ frame: 1, count: 1, repeat: 1, every: 24 }],
        lifetime: 10,
        lifetime_random: 0,
        velocity: [2, 0, 6],
        speed_random: 0,
        gravity: 1,
        opacity_over_life: [1],
      },
    });
    const g = -s.doc.getScene().gravity[2];
    for (const frame of [1, 7, 13.5, 25]) {
      const t = (frame - 1) / 24;
      const [[x, y, z]] = points(s.at(frame));
      expect(x).toBeCloseTo(2 * t, 4);
      expect(y).toBeCloseTo(0, 5);
      expect(z).toBeCloseTo(6 * t - (g * t * t) / 2, 4);
    }
  });

  it('drag brings it to the speed of the air, as the exact solution says', () => {
    const s = fxScene();
    addEmitters(s, {
      a: {
        bursts: [{ frame: 0, count: 1, repeat: 1, every: 24 }],
        lifetime: 100,
        lifetime_random: 0,
        speed_random: 0,
        velocity: [4, 0, 0],
        wind: [0, 3, 0],
        drag: 2,
      },
    });
    const [[x, y]] = points(s.at(24));
    expect(x).toBeCloseTo((4 / 2) * (1 - Math.exp(-2)), 4);
    expect(y).toBeCloseTo(3 * 1 - (3 / 2) * (1 - Math.exp(-2)), 4);
  });

  it('bounces on a plane, never below it, and lies still in the end', () => {
    const s = fxScene();
    addEmitters(
      s,
      {
        a: {
          bursts: [{ frame: 0, count: 60, repeat: 1, every: 24 }],
          lifetime: 60,
          velocity: [1, 0, 2],
          spread: 0.6,
          gravity: 1,
          collide: 'PLANE',
          ground: 0.5,
          bounce: 0.5,
        },
      },
      { location: [0, 0, 3] },
    );
    for (let f = 0; f <= 200; f += 7) for (const [, , z] of points(s.at(f))) expect(z).toBeGreaterThan(0.499);
    const rest = points(s.at(400));
    expect(rest).toHaveLength(60);
    points(s.at(480)).forEach((p, i) =>
      expect(Math.hypot(p[0] - rest[i][0], p[1] - rest[i][1])).toBeLessThan(1e-4),
    );
    for (const [, , z] of rest) expect(z).toBeCloseTo(0.5, 3);
  });

  it('lands on what stands still in the scene', () => {
    const s = fxScene();
    s.ok('mesh.primitive_cube_add', { size: 2, location: [0, 0, 1] });
    addEmitters(
      s,
      {
        a: {
          bursts: [{ frame: 0, count: 20, repeat: 1, every: 24 }],
          lifetime: 30,
          emit_from: 'DISC',
          extent: [0.5, 0.5, 0],
          gravity: 1,
          collide: 'SCENE',
          on_hit: 'STICK',
        },
      },
      { location: [0, 0, 5] },
    );
    for (const [, , z] of points(s.at(200))) expect(z).toBeCloseTo(2, 2);
  });
});

describe('births', () => {
  it('a rate gives so many a second, evenly, also at a fraction of a frame', () => {
    const s = fxScene();
    addEmitters(s, { a: { rate: 100, lifetime: 2, lifetime_random: 0 } });
    for (const frame of [10, 50.25, 300]) expect(points(s.at(frame)).length).toBeGreaterThan(180);
    expect(points(s.at(300)).length).toBeLessThan(220);
  });

  it('frame_start and frame_end bound them', () => {
    const s = fxScene();
    addEmitters(s, { a: { rate: 200, lifetime: 0.5, frame_start: 20, frame_end: 40 } });
    expect(s.at(20).sprites).toHaveLength(0);
    expect(points(s.at(30)).length).toBeGreaterThan(20);
    expect(s.at(53).sprites).toHaveLength(0);
  });

  it('a particle keeps its own way while others are born and die', () => {
    const s = fxScene();
    addEmitters(s, {
      a: { rate: 30, lifetime: 3, lifetime_random: 0, velocity: [1, 0, 0], speed_random: 0 },
    });
    // moving at 1 m/s along x: what is there now was a frame further back before
    const now = points(s.at(60)).map(([x]) => x);
    const before = points(s.at(59)).map(([x]) => x + 1 / 24);
    const kept = now.filter((x) => before.some((y) => Math.abs(x - y) < 1e-4));
    expect(kept.length).toBeGreaterThanOrEqual(now.length - 3);
  });

  it('trails and bursts are born where the other particle is', () => {
    const s = fxScene();
    addEmitters(s, {
      Rocket: {
        bursts: [{ frame: 0, count: 1, repeat: 1, every: 24 }],
        lifetime: 1,
        lifetime_random: 0,
        velocity: [0, 0, 10],
        speed_random: 0,
        size: 0.1,
      },
      Trail: {
        source: { system: 'Rocket', on: 'TRAIL', count: 1 },
        rate: 100,
        lifetime: 5,
        lifetime_random: 0,
      },
      Burst: {
        source: { system: 'Rocket', on: 'DEATH', count: 40 },
        speed: 3,
        lifetime: 1,
        lifetime_random: 0,
      },
    });
    const at12 = s.at(12);
    expect(at12.sprites.map((b) => b.count)[0]).toBe(1);
    for (const [x, , z] of points(at12, 1)) {
      expect(x).toBeCloseTo(0, 4);
      expect(z).toBeLessThanOrEqual(5.001);
    }
    const burst = s.at(24.5).sprites.find((b) => b.id.endsWith('system-Burst'))!;
    expect(burst.count).toBe(40);
    for (let i = 0; i < burst.count; i++) expect(burst.positions[i * 3 + 2]).toBeGreaterThan(9.8);
  });

  it('what a moving emitter leaves behind stays behind, and `follow` takes it along', () => {
    const run = (follow: boolean) => {
      const s = fxScene();
      const id = addEmitters(s, { a: { rate: 60, lifetime: 1, lifetime_random: 0, follow } });
      s.doc.setFCurve({
        target_type: 'object',
        target_id: id,
        path: 'location',
        index: 0,
        extrapolation: 'LINEAR',
        keyframes: [
          { frame: 0, value: 0, interpolation: 'LINEAR' },
          { frame: 24, value: 6, interpolation: 'LINEAR' },
        ],
      } as never);
      return points(s.at(24)).map(([x]) => x);
    };
    const left = run(false);
    expect(Math.min(...left)).toBeLessThan(0.5);
    expect(Math.max(...left)).toBeGreaterThan(5.5);
    for (const x of run(true)) expect(x).toBeCloseTo(6, 3);
  });

  it('are born on the surface of a mesh by its area', () => {
    const s = fxScene();
    s.ok('mesh.primitive_cube_add', { size: 2 });
    const cube = s.ctx.state.activeId!;
    s.ok('fx.emitter', {
      object: cube,
      settings: { emit_from: 'SURFACE', rate: 400, lifetime: 1, lifetime_random: 0 },
    });
    const p = points(s.at(50));
    expect(p.length).toBeGreaterThan(300);
    for (const q of p) expect(Math.max(...q.map(Math.abs))).toBeCloseTo(1, 4);
    const top = p.filter((q) => q[2] > 0.9999).length / p.length;
    expect(top).toBeGreaterThan(0.1);
    expect(top).toBeLessThan(0.24);
  });
});

describe('any frame, any order', () => {
  it('a frame evaluated first and one evaluated after others are the same', () => {
    const s = fxScene();
    s.ok('mesh.primitive_plane_add', { size: 10 });
    addEmitters(s, {
      a: { ...FOUNTAIN, collide: 'SCENE' },
      b: {
        source: { system: 'a', on: 'HIT', count: 2 },
        speed: 1,
        lifetime: 0.4,
        shape: 'DROP',
        stretch: 0.02,
      },
    });
    s.ok('fx.add', { preset: 'rain' });
    const played = [12, 40, 41, 40.5, 90, 3].map((f) => [f, shown(s.at(f))] as const);
    for (const [f, text] of played) expect(s.cold(f) && shown(s.cold(f))).toBe(text);
    expect(shown(s.at(40))).toBe(played[1][1]);
  });

  it('evaluating changes nothing in the document', () => {
    const s = fxScene();
    s.ok('fx.add', { preset: 'campfire' });
    const before = JSON.stringify(s.doc.toSnapshot());
    s.at(10);
    s.at(33.3);
    expect(JSON.stringify(s.doc.toSnapshot())).toBe(before);
  });

  it('the seed and the name decide, not the ids', () => {
    const make = (seed: number, name = 'Fire') => {
      const s = fxScene();
      addEmitters(s, { a: { ...FOUNTAIN, seed } }, { name });
      return shown(s.at(30));
    };
    expect(make(1)).toBe(make(1));
    expect(make(1)).not.toBe(make(2));
    expect(make(1)).not.toBe(make(1, 'Another fire'));
  });

  it('a scene without emitters has no sprites', () => {
    const s = fxScene();
    s.ok('mesh.primitive_cube_add');
    expect(s.at(1).sprites).toEqual([]);
  });
});

describe('size and limits', () => {
  it('an emitter three times as large throws three times as high, √3 times as slowly', () => {
    const throwIt = (scale: number, frame: number) => {
      const s = fxScene();
      addEmitters(
        s,
        {
          a: {
            bursts: [{ frame: 0, count: 1, repeat: 1, every: 24 }],
            lifetime: 5,
            lifetime_random: 0,
            speed_random: 0,
            velocity: [0, 0, 4],
            gravity: 1,
          },
        },
        { scale },
      );
      return points(s.at(frame))[0][2];
    };
    expect(throwIt(3, 8 * Math.sqrt(3))).toBeCloseTo(3 * throwIt(1, 8), 3);
  });

  it('one emitter draws no more than its limit and says so', () => {
    const s = fxScene();
    const id = addEmitters(s, { a: { rate: 1e5, lifetime: 4, lifetime_random: 0 } });
    const scene = s.at(200);
    expect(scene.sprites[0].count).toBeLessThanOrEqual(MAX_EMITTER_PARTICLES);
    expect(scene.sprites[0].count).toBeGreaterThan(MAX_EMITTER_PARTICLES * 0.95);
    expect(scene.errors.find((e) => e.source === `fx:${id}`)?.message).toContain('are drawn at most');
  });

  it('the emitters of a scene share the room there is', () => {
    const s = fxScene();
    for (let i = 0; i < 4; i++)
      addEmitters(s, { a: { emit_from: 'VIEW', count: 90_000, extent: [20, 20, 20] } }, { name: `E${i}` });
    const scene = s.at(1);
    const all = scene.sprites.reduce((n, b) => n + b.count, 0);
    expect(all).toBeLessThanOrEqual(MAX_SCENE_PARTICLES);
    expect(all).toBeGreaterThan(MAX_SCENE_PARTICLES * 0.95);
    expect(scene.errors.filter((e) => e.source.startsWith('fx:'))).toHaveLength(4);
    expect(scene.errors[0].message).toContain('%');
  });
});

describe('settings', () => {
  it('stored settings that make no sense are replaced and named', () => {
    const { settings, errors } = normalizeEmitterSettings({ rate: -3, lifetime: 'x', size: 0.2 });
    expect(settings.size).toBe(0.2);
    expect(settings.lifetime).toBe(EMITTER_DEFAULTS.lifetime);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('only what differs from the defaults is stored', () => {
    expect(emitterChanges({ ...EMITTER_DEFAULTS, rate: 5 })).toEqual({ rate: 5 });
  });

  it('an unknown setting is refused', () => {
    expect(EmitterPatchSchema.safeParse({ sise: 1 }).success).toBe(false);
    expect(EmitterPatchSchema.safeParse({ size: 1 }).success).toBe(true);
  });

  it('a keyframed rate is followed', () => {
    const s = fxScene();
    const id = addEmitters(s, { a: { rate: 0, lifetime: 0.2, lifetime_random: 0 } });
    s.doc.setFCurve({
      target_type: 'object',
      target_id: id,
      path: 'particle_systems["a"].rate',
      index: 0,
      extrapolation: 'CONSTANT',
      keyframes: [
        { frame: 10, value: 0, interpolation: 'LINEAR' },
        { frame: 60, value: 600, interpolation: 'LINEAR' },
      ],
    } as never);
    const n = [10, 35, 60].map((f) => points(s.at(f)).length);
    expect(n[0]).toBe(0);
    expect(n[1]).toBeGreaterThan(40);
    expect(n[2]).toBeGreaterThan(n[1] * 1.5);
  });
});

describe('small parts', () => {
  it('overLife spreads its values evenly', () => {
    expect(overLife([0, 1, 0], 0.25)).toBeCloseTo(0.5);
    expect(overLife([0, 1, 0], 0.5)).toBeCloseTo(1);
    expect(overLife([3], 0.7)).toBe(3);
  });

  it('matrixScale and betweenFrames', () => {
    const a = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1] as never;
    const b = [4, 0, 0, 0, 0, 4, 0, 0, 0, 0, 4, 0, 8, 0, 0, 1] as never;
    expect(matrixScale(a)).toBeCloseTo(2);
    expect(betweenFrames(a, b, 0.25)[12]).toBeCloseTo(2);
  });

  it('the swirling flow has no sources: its divergence is nothing', () => {
    const at = (x: number, y: number, z: number) => {
      const o = new Float64Array(3);
      swirl(x, y, z, 0.3, 77, o);
      return o;
    };
    const h = 1e-4;
    for (const [x, y, z] of [
      [0.3, 0.7, 0.2],
      [5.1, -2.4, 3.3],
    ]) {
      const d =
        at(x + h, y, z)[0] -
        at(x - h, y, z)[0] +
        at(x, y + h, z)[1] -
        at(x, y - h, z)[1] +
        at(x, y, z + h)[2] -
        at(x, y, z - h)[2];
      expect(Math.abs(d / (2 * h))).toBeLessThan(1e-3);
    }
  });

  it('the tiles of noise fit onto themselves and lie within 0 … 1', () => {
    const { lumps, wisps } = noiseTiles();
    for (const t of [lumps, wisps]) {
      expect(Math.min(...t)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...t)).toBeLessThanOrEqual(1);
      let seam = 0;
      let inside = 0;
      for (let y = 0; y < 256; y++) {
        seam += Math.abs(t[y * 256] - t[y * 256 + 255]);
        inside += Math.abs(t[y * 256 + 100] - t[y * 256 + 101]);
      }
      expect(seam).toBeLessThan(inside * 1.8);
    }
  });

  it('a cover map knows the top of what is below the sky', () => {
    const cube = createCube({ size: 2 });
    const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 4, 1] as never;
    const map = coverMap([{ mesh: cube, matrix }])!;
    expect(coverAt(map, 0, 0)).toBeCloseTo(5, 3);
    expect(coverAt(map, 3, 0)).toBe(-Infinity);
  });
});

it('a shot leaves out the emitters of the sets it does not play in, also beside damaged data', () => {
  const s = fxScene();
  const [here, away] = ['Here', 'Away'].map((name) => s.doc.addCollection({ name }));
  const fires = [here, away].map((collection, i) => {
    const id = addEmitters(s, { a: { rate: 50 } }, { name: `Fire ${i}` });
    s.doc.updateObject(id, { collection });
    return id;
  });
  const damaged = s.doc.addObject({ type: 'EMPTY', name: 'Damaged' });
  s.doc.updateObject(damaged, { particle_systems: 'x' as unknown as ParticleSystemData[] });
  s.doc.updateFilm({ sets: [here, away] });
  s.doc.updateShotFilm('shot', { sets: [here] });
  const owners = (shot?: string) =>
    new SceneEvaluator(s.doc).evaluate(30, { forRender: true, shot }).sprites.map((b) => b.ownerId);
  expect(owners().sort()).toEqual([...fires].sort());
  expect(owners('shot')).toEqual([fires[0]]);
});
