import { describe, expect, it } from 'vitest';
import { SceneEvaluator } from '../src/eval/evaluate';
import { groundAtFrame, groundedWorld, leftBy, withGroundKeys } from '../src/eval/ground';
import { getShots } from '../src/desk/shots';
import type { WorldSettings } from '../src/doc/types';
import { rippleFilm } from '../src/film/ripple';
import { setup } from './light-helpers';

/* Weather on a place: world.ground_set and set.weather (docs/film-sets.md, "Weather"). */

const SCRIPT = `EXT. VILLAGE - DAY

Rain falls. Mira walks home.

EXT. VILLAGE - NIGHT

It snows. Mira looks up.

EXT. VILLAGE - DAY

The rain has stopped. Mira laughs.

INT. KITCHEN - DAY

Mira hears the rain.
`;

/** A film of four scenes in one village, a second each. */
function film() {
  const t = setup();
  t.run('film.script_set', { text: SCRIPT });
  const v = t.run('set.create', { kind: 'VILLAGE_STREET', name: 'Lane', scene: '1', size: 36, seed: 2 });
  for (const number of ['2', '3']) t.run('film.scene', { number, set: 'Lane' });
  const camera = v.camera_spots.find((s: { camera: string | null }) => s.camera).camera;
  const shot = (scene: string, from: number) => {
    t.run('desk.shot_add', { name: `S${scene}`, camera, frame_start: from, frame_end: from + 239 });
    const id = getShots(t.doc).find((s) => s.name === `S${scene}`)!.id;
    t.doc.updateShotFilm(id, { scene });
    return id;
  };
  const shots = [shot('1', 1), shot('2', 241), shot('3', 481)];
  const at = (i: number, frame: number) =>
    new SceneEvaluator(t.doc).evaluate(frame, { forRender: true, shot: shots[i] }).world;
  return { ...t, shots, at, scene: (n: string) => t.doc.getFilm().scenes[n] };
}

describe('the ground at a frame', () => {
  it('goes straight from key to key, and stays before and after them', () => {
    const g = {
      wet: 0,
      puddles: 0,
      snow: 0,
      keys: withGroundKeys(
        [{ frame: 20, wet: 0, puddles: 0, snow: 1 }],
        [
          { frame: 10, wet: 1, puddles: 0.5, snow: 0 },
          { frame: 20, wet: 0, puddles: 0.5, snow: 0.4 },
        ],
      ),
    };
    expect(g.keys.map((k) => k.frame)).toEqual([10, 20]);
    expect(groundAtFrame(g, 0)).toEqual({ wet: 1, puddles: 0.5, snow: 0 });
    expect(groundAtFrame(g, 15)).toEqual({ wet: 0.5, puddles: 0.5, snow: 0.2 });
    expect(groundAtFrame(g, 99)).toEqual({ wet: 0, puddles: 0.5, snow: 0.4 });
  });

  it('gets wet, fills its puddles and dries again, each in its time', () => {
    const rain = (since: number, over = -1) => leftBy({ rain: 1, snow: 0, since, over });
    expect(rain(-1)).toEqual({ wet: 0, puddles: 0, snow: 0 });
    expect(rain(3).wet).toBeGreaterThan(0.6);
    expect(rain(3).puddles).toBeLessThan(0.15);
    expect(rain(120).puddles).toBeGreaterThan(rain(20).puddles);
    const [just, later, long] = [rain(300, 1), rain(420, 120), rain(3000, 2700)];
    expect(just.wet).toBeGreaterThan(0.95);
    expect(later.wet).toBeLessThan(just.wet);
    expect(later.puddles / just.puddles).toBeGreaterThan(later.wet / just.wet);
    expect(long).toEqual({ wet: 0, puddles: 0, snow: 0 });
    const snow = leftBy({ rain: 0, snow: 1, since: 60, over: -1 });
    expect(snow.wet).toBe(0);
    expect(snow.snow).toBeGreaterThan(0.7);
  });
});

describe('world.ground_set', () => {
  it('writes a scene and leaves the project and the other scenes alone', () => {
    const { doc, run, at } = film();
    const world = JSON.stringify(doc.getWorld());
    expect(at(0, 1).ground).toBeUndefined();
    const r = run('world.ground_set', { scene: 1, wet: 0.7, puddles: 0.4 });
    expect(r.ground).toEqual({ wet: 0.7, puddles: 0.4, snow: 0 });
    expect(r.seen).toEqual([
      { frame: 1, wet: 0.7, puddles: 0.4, snow: 0 },
      { frame: 240, wet: 0.7, puddles: 0.4, snow: 0 },
    ]);
    expect(at(0, 1).ground).toMatchObject({ wet: 0.7, puddles: 0.4, snow: 0 });
    expect(at(1, 241).ground).toBeUndefined();
    expect(JSON.stringify(doc.getWorld())).toBe(world);
    run('world.ground_set', { scene: 1, remove: true });
    expect(at(0, 1).ground).toBeUndefined();
  });

  it('keys a change, and what is not named stays', () => {
    const { run, at } = film();
    run('world.ground_set', { scene: 1, wet: 1, puddles: 0.6 });
    run('world.ground_set', { scene: 1, wet: 0, at: 49, seconds: 4 });
    const fps = 24;
    const wet = (f: number) => at(0, f).ground!.wet;
    expect(wet(1)).toBe(1);
    expect(wet(49)).toBe(1);
    expect(wet(49 + 2 * fps)).toBeCloseTo(0.5, 5);
    expect(wet(49 + 4 * fps)).toBe(0);
    expect(at(0, 200).ground!.puddles).toBeCloseTo(0.6, 9);
    // without a frame all keys take it
    run('world.ground_set', { scene: 1, puddles: 0.1 });
    expect(at(0, 97).ground).toMatchObject({ puddles: 0.1 });
    expect(wet(97)).toBeCloseTo(0.5, 5);
  });

  it('moves its keys with the film', () => {
    const { doc, run, scene } = film();
    run('world.ground_set', { scene: 2, snow: 1, at: 300 });
    rippleFilm(doc, { after: 100, delta: 24 });
    expect(scene('2').world!.ground!.keys!.map((k) => k.frame)).toEqual([323, 324]);
  });

  it('lets a scene be dry in a wet project', () => {
    const { run, at } = film();
    run('world.ground_set', { wet: 1 });
    expect(at(1, 241).ground!.wet).toBe(1);
    run('world.ground_set', { scene: 2, remove: true });
    expect(at(1, 241).ground).toBeUndefined();
    expect(at(0, 1).ground!.wet).toBe(1);
  });

  it('asks for something, and for a scene that is there', () => {
    const { fail } = film();
    expect(fail('world.ground_set', { scene: 1 }).error).toContain('wet, puddles, snow');
    expect(fail('world.ground_set', { scene: 9, wet: 1 }).code).toBe('NOT_FOUND');
  });
});

describe('set.weather', () => {
  it('brings the drops, the light, the clouds and the wet in one call, and takes them away', () => {
    const { doc, run, at, scene } = film();
    const list = () => JSON.stringify(doc.listObjects());
    const before = { list: list(), world: scene('1').world ?? {}, hour: scene('1').hour ?? null };
    const r = run('set.weather', { kind: 'RAIN', scene: 1 }).done[0];
    expect(r).toMatchObject({ scene: '1', effect: { preset: 'rain' }, time: 'OVERCAST' });
    expect(doc.getObject(r.effect.id)!.name).toBe('Rain of Scene 1');
    expect(scene('1').world!.clouds!.kind).toBe('OVERCAST');
    expect(at(0, 1).ground).toMatchObject({ snow: 0 });
    expect(at(0, 1).ground!.wet).toBeGreaterThan(0.9);
    expect(at(1, 241).ground).toBeUndefined();
    // another weather replaces it
    const s = run('set.weather', { kind: 'SNOWED_IN', scene: 1, amount: 1 }).done[0];
    expect(s.effect).toBeNull();
    expect(scene('1').hour ?? null).toBeNull();
    expect(at(0, 1).ground).toMatchObject({ wet: 0, snow: 1 });
    expect(doc.listObjects().some((o) => o.effect)).toBe(false);
    run('set.weather', { kind: 'DRY', scene: 1 });
    const { ground, ...world } = scene('1').world ?? {};
    expect(ground ?? null).toBeNull();
    expect({ world, hour: scene('1').hour ?? null }).toEqual({ world: before.world, hour: before.hour });
    expect(list() === before.list).toBe(true);
  });

  it('begins and ends in the scene: dry, wet, and drying', () => {
    const { run, at } = film();
    run('set.weather', { kind: 'RAIN', scene: 1, amount: 1, from: 49, to: 145 });
    const g = (f: number) => at(0, f).ground;
    expect(g(40)?.wet ?? 0).toBe(0);
    expect(g(80)!.wet).toBeGreaterThan(0.2);
    expect(g(144)!.wet).toBeGreaterThan(g(80)!.wet);
    expect(g(239)!.wet).toBeLessThan(g(146)!.wet + 1e-9);
    expect(g(239)!.rain ?? 0).toBe(0);
  });

  it('keeps an hour of the dark, and does what the words of the script tell', () => {
    const { run, scene } = film();
    run('set.time_of_day', { time: 'NIGHT', id: '2' });
    const r = run('set.weather', { kind: 'SCRIPT' });
    expect(r.done.map((d: { scene: string; kind: string }) => [d.scene, d.kind])).toEqual([
      ['1', 'RAIN'],
      ['2', 'SNOW'],
      ['3', 'AFTER_RAIN'],
    ]);
    expect(scene('2').hour!.time).toBe('NIGHT');
    expect(scene('1').hour!.time).toBe('OVERCAST');
  });

  it('dries a street over its frames', () => {
    const { run, at } = film();
    run('set.weather', { kind: 'AFTER_RAIN', scene: 1, from: 1, to: 200 });
    expect(at(0, 1).ground!.wet).toBeGreaterThan(at(0, 200).ground!.wet + 0.3);
  });

  it('refuses where no sky is, an end before the beginning, and a shot that is approved', () => {
    const { doc, run, fail, shots } = film();
    expect(fail('set.weather', { kind: 'RAIN', scene: 1, from: 20, to: 10 }).error).toContain('after');
    run('set.create', { kind: 'CAVE', name: 'Cave', scene: '4' });
    expect(fail('set.weather', { kind: 'RAIN', scene: 4 }).error).toContain('CAVE');
    run('film.approve', { shots: [shots[0]] });
    expect(doc.getShotFilm(shots[0])).toBeTruthy();
    expect(fail('set.weather', { kind: 'RAIN', scene: 1 }).error).toContain('approved');
    expect(fail('world.ground_set', { scene: 1, wet: 1 }).error).toContain('approved');
  });
});

describe('effects that fall', () => {
  it('wet the place with the time, unless they shall not', () => {
    const { doc, run, at, scene } = film();
    run('fx.add', { preset: 'downpour', scene: '1', frame: 49 });
    expect(at(0, 20).ground?.wet ?? 0).toBe(0);
    expect(at(0, 200).ground!.wet).toBeGreaterThan(0.7);
    expect(at(0, 200).ground!.rain).toBeGreaterThan(0);
    run('fx.add', { preset: 'snow', scene: '2', wets: false });
    expect(scene('2').world?.ground ?? null).toBeNull();
    expect(at(1, 300).ground).toBeUndefined();
    run('fx.add', { preset: 'campfire', scene: '3' });
    expect(scene('3').world?.ground ?? null).toBeNull();
    // (the numbers of a frame stay out of the document)
    expect(scene('1').world!.ground).toEqual({ wet: 0, puddles: 0, snow: 0, falls: true });
    const world = doc.getWorld() as WorldSettings;
    expect(groundedWorld(doc, world, 200, undefined)).toBe(world);
  });
});
