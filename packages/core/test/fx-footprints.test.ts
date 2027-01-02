import { afterAll, describe, expect, it } from 'vitest';
import {
  SceneDoc,
  createPlane,
  releaseRenderBuffers,
  renderSceneSoftware,
  type PrintTrail,
  type SoftwareRenderOptions,
} from '../src';
import { getShots } from '../src/desk/shots';
import { SceneEvaluator } from '../src/eval/evaluate';
import { rippleFilm } from '../src/film/ripple';
import { PrintShade } from '../src/render/film-prints';
import { setup } from './light-helpers';

/* Prints of feet: fx.footprints and render/film-prints.ts (docs/film-effects.md, "Footprints"). */

afterAll(() => releaseRenderBuffers());

/** One print at the origin that points along +Y, 0.28 m long. */
const trail = (x: Partial<PrintTrail> = {}, age = 0): PrintTrail => ({
  ...{ who: 'a', shape: 'SHOE', on: 'SNOW', steps: [[age, 0, 0, 0, Math.PI / 2, 0.28, 1, 1]] },
  ...x,
});
const DOWN = [0, 0, 1, 0, 0, -1, 0.002] as const;

describe('a print', () => {
  it('is a hollow under the sole with a rim, and nothing farther off', () => {
    const s = new PrintShade([trail()]);
    expect(s.at(0, 0.18, 0, ...DOWN)).toBe(true);
    expect(s.r).toBeLessThan(0.7);
    expect(s.at(1.5, 0.1, 0, ...DOWN)).toBe(false);
    // the wall at its left side goes down towards the middle
    let steep = 0;
    for (let x = -0.08; x < 0; x += 0.004) if (s.at(x, 0.2, 0, ...DOWN)) steep = Math.min(steep, s.slopeX);
    expect(steep).toBeLessThan(-1);
    // and the rim beside it comes up first
    let rim = 0;
    for (let x = -0.16; x < -0.05; x += 0.004) if (s.at(x, 0.2, 0, ...DOWN)) rim = Math.max(rim, s.slopeX);
    expect(rim).toBeGreaterThan(0.1);
  });

  it('lies on the ground alone: not on what hangs over it, not on walls, not where it is smaller than a pixel', () => {
    const s = new PrintShade([trail()]);
    expect(s.at(0, 0.18, 0.5, ...DOWN)).toBe(false);
    expect(s.at(0, 0.18, 0, 1, 0, 0, 0, 0, -1, 0.002)).toBe(false);
    expect(s.at(0, 0.18, 0, 0, 0, 1, 0, 0, -1, 0.4)).toBe(false);
  });

  it('has the form of who made it, and left is right turned round', () => {
    const marks = (t: PrintTrail) => {
      const s = new PrintShade([t]);
      let out = '';
      for (let y = -0.05; y < 0.35; y += 0.02)
        for (let x = -0.12; x < 0.12; x += 0.02) out += s.at(x, y, 0, ...DOWN) && s.r < 0.9 ? 'x' : '.';
      return out;
    };
    const forms = (['SHOE', 'BARE', 'PAW', 'HOOF'] as const).map((shape) => marks(trail({ shape })));
    expect(new Set(forms).size).toBe(4);
    for (const f of forms) expect(f).toMatch(/x/);
    const other = trail({ shape: 'BARE' });
    other.steps[0][6] = -1;
    expect(marks(other)).not.toBe(forms[1]);
  });

  it('is filled by falling snow, and fades when it is told to', () => {
    const dark = (t: PrintTrail, snowing = 0) => {
      const s = new PrintShade([t], snowing);
      return s.at(0, 0.18, 0, ...DOWN) ? s.r : 1;
    };
    const fresh = dark(trail());
    expect(dark(trail({}, 500))).toBe(fresh);
    expect(dark(trail({}, 1000), 1)).toBe(1);
    const slope = (t: PrintTrail, snowing: number) => {
      const s = new PrintShade([t], snowing);
      let most = 0;
      for (let x = -0.08; x < 0; x += 0.004) if (s.at(x, 0.2, 0, ...DOWN)) most = Math.max(most, -s.slopeX);
      return most;
    };
    expect(slope(trail({}, 30), 1)).toBeLessThan(slope(trail(), 1) * 0.8);
    expect(slope(trail({ fades: 10 }, 5), 0)).toBeLessThan(slope(trail(), 0) * 0.8);
    expect(dark(trail({ fades: 10 }, 11))).toBe(1);
  });
});

describe('the picture', () => {
  const ground = (prints?: PrintTrail[]) => {
    const doc = SceneDoc.create({ empty: true });
    const m = doc.addMaterial({ name: 'Sand', base_color: [0.6, 0.5, 0.35, 1], roughness: 0.9 });
    doc.addObject({
      ...{ type: 'MESH', name: 'Sand', data: doc.addMesh('Sand', createPlane({ size: 20 })) },
      material_slots: [m],
    });
    doc.updateWorld({
      ...{ environment: 'SKY', sun_elevation: 0.7 },
      ...(prints && { ground: { wet: 0, puddles: 0, snow: 0, prints } }),
    });
    return doc;
  };
  const picture = (doc: SceneDoc, more: Partial<SoftwareRenderOptions> = {}) =>
    renderSceneSoftware(doc, {
      ...{ width: 96, height: 54, samples: 1, engine: 'RASTER', filmLight: 'standard', msaa: true },
      view: { position: [0, -0.9, 0.9], target: [0, 0.1, 0], up: [0, 0, 1], fovY: 0.6 },
      ...more,
    }).data;

  it('shows them in a film, from their frame on', () => {
    const bare = picture(ground());
    const sand = (frame: number) => [trail({ on: 'SAND' as const }, frame)];
    const trodden = picture(ground(sand(1)));
    let n = 0;
    for (let i = 0; i < bare.length; i += 4) if (Math.abs(bare[i] - trodden[i]) > 8) n++;
    expect(n / (bare.length / 4)).toBeGreaterThan(0.01);
    expect(n / (bare.length / 4)).toBeLessThan(0.3);
    expect(picture(ground(sand(40)))).toEqual(bare);
    const plain = { filmLight: undefined };
    expect(picture(ground(sand(1)), plain)).toEqual(picture(ground(), plain));
  });
});

describe('fx.footprints', () => {
  const SCRIPT = `EXT. BEACH - DAY

IDA walks along the beach.

EXT. BEACH - NIGHT

IDA stands still.
`;
  function film() {
    const t = setup();
    t.run('film.script_set', { text: SCRIPT });
    t.run('desk.actor_add', { kind: 'woman', name: 'Ida' });
    const r = t.run('set.create', { kind: 'COAST', variant: 'BEACH', name: 'Beach', scene: '1' });
    t.run('film.scene', { number: '2', set: 'Beach' });
    const camera = r.camera_spots.find((s: { camera: string | null }) => s.camera).camera;
    const at = r.marks.find((m: { name: string }) => m.name === 'sand').at as [number, number, number];
    const shots = ['1', '2'].map((scene, i) => {
      t.run('desk.shot_add', {
        ...{ name: `S${scene}`, camera },
        ...{ frame_start: 1 + i * 72, frame_end: 72 + i * 72 },
      });
      const { id } = getShots(t.doc).find((s) => s.name === `S${scene}`)!;
      t.doc.updateShotFilm(id, { scene });
      return id;
    });
    t.run('film.stage', { scene: '1', places: [{ who: 'IDA', at }] });
    const walk = (x: number) =>
      t.run('desk.actor_move', {
        ...{ actor: 'Ida', points: [[at[0] + x, at[1], at[2]]] },
        ...{ frame_start: 1, speed_mps: 1.3 },
      });
    walk(3);
    const seen = (i: number, frame: number) =>
      new SceneEvaluator(t.doc).evaluate(frame, { forRender: true, shot: shots[i] }).world.ground?.prints;
    return { ...t, at, walk, seen };
  }

  it('finds the steps of a walk on the sand: left and right, one after another, as the foot points', () => {
    const { doc, run, at, seen } = film();
    const r = run('fx.footprints', { scene: 1 });
    expect(r.trails).toEqual([{ who: 'Ida', on: 'SAND', steps: expect.any(Number) }]);
    const [t] = doc.getFilm().scenes['1'].world!.ground!.prints!;
    expect(t.shape).toBe('SHOE');
    expect(t.steps.length).toBeGreaterThanOrEqual(4);
    // (she sets her feet right before she goes)
    const walked = t.steps.slice(2);
    for (const [i, [frame, x, y, z, yaw, length, side]] of walked.entries()) {
      expect(Math.abs(y - at[1])).toBeLessThan(0.3);
      expect(Math.abs(z - at[2])).toBeLessThan(0.15);
      expect(Math.cos(yaw)).toBeGreaterThan(0.8);
      expect(length).toBeGreaterThan(0.15);
      if (i) {
        expect(frame).toBeGreaterThan(walked[i - 1][0]);
        expect(x).toBeGreaterThan(walked[i - 1][1]);
        expect(side).toBe(-walked[i - 1][6]);
      }
    }
    // one sees those that are down by then
    expect(seen(0, 1)?.[0].steps.length ?? 0).toBeLessThan(2);
    expect(seen(0, 30)![0].steps.length).toBeLessThan(seen(0, 72)![0].steps.length);
    expect(seen(1, 80)).toBeUndefined();
  });

  it('replaces the prints of the same people, goes with the film, and is taken away', () => {
    const { doc, run, walk } = film();
    const steps = () => doc.getFilm().scenes['1'].world!.ground!.prints![0].steps;
    run('fx.footprints', { scene: 1, fades: 20 });
    const before = steps();
    walk(-3);
    run('fx.footprints', { scene: 1 });
    expect(steps()).not.toEqual(before);
    expect(doc.getFilm().scenes['1'].world!.ground!.prints).toHaveLength(1);
    expect(Math.cos(steps()[3][4])).toBeLessThan(-0.8);
    const first = steps()[0][0];
    rippleFilm(doc, { after: 0, delta: 24 });
    expect(steps()[0][0]).toBeCloseTo(first + 24, 1);
    run('fx.footprints', { scene: 1, remove: true });
    expect(doc.getFilm().scenes['1'].world?.ground ?? null).toBeNull();
  });

  it('treads the snow that lies there, and says when nobody walks', () => {
    const { run, fail } = film();
    run('world.ground_set', { scene: 1, snow: 1 });
    expect(run('fx.footprints', { scene: 1 }).trails[0].on).toBe('SNOW');
    expect(run('fx.footprints', { scene: 1, on: 'MUD' }).trails).toHaveLength(1);
    run('desk.actor_add', { kind: 'man', name: 'Ben', location: [20, 0, 0] });
    expect(fail('fx.footprints', { scene: 1, who: ['Ben'] }).error).toMatch(/Nobody sets a foot/);
    expect(fail('fx.footprints', { scene: 1, who: ['Nobody'] }).error).toMatch(/Nobody/);
  });
});
