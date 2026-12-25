import { describe, expect, it } from 'vitest';
import { SceneEvaluator, getShots, ownScenes, setAround, setShots, thingNamed } from '../src/index';
import { fxScene } from './fx-helpers';

/** A film with two sets that stand at the same place of the scene, and a shot in each. */
function film() {
  const s = fxScene();
  const make = (kind: string, name: string) => s.ok('set.create', { kind, name, world: 'NONE' });
  const hollow = make('MEADOW', 'Hollow');
  const room = make('INTERIOR', 'Lamp Room');
  setShots(s.doc, [
    { name: 'A', frame_start: 1, frame_end: 50 },
    { name: 'B', frame_start: 51, frame_end: 100 },
  ]);
  const [a, b] = getShots(s.doc);
  s.doc.updateShotFilm(a.id, { sets: [hollow.collection] });
  s.doc.updateShotFilm(b.id, { sets: [room.collection] });
  return { ...s, hollow: hollow.collection as string, room: room.collection as string, shots: [a.id, b.id] };
}

describe('the set an effect belongs to', () => {
  const f = film();
  const { ok, run, doc } = f;
  const homeOf = (id: string) => setAround(doc, doc.getObject(id)!.collection);

  it('is the one its shot plays in, where several stand at its place, and it is seen there alone', () => {
    const fire = ok('fx.add', { preset: 'campfire', location: [1, 1, 0], frame: 60 });
    expect(fire.set).toBe('Lamp Room');
    expect(homeOf(fire.effect)).toBe(f.room);
    // its light goes with it
    expect(homeOf(fire.light)).toBe(f.room);
    const smoke = ok('fx.add', { preset: 'steam', location: [1, 1, 0], frame: 10 });
    expect(homeOf(smoke.effect)).toBe(f.hollow);
    const flag = ok('fx.cloth_add', { preset: 'FLAG', location: [1, 1, 3], set: 'Hollow', fineness: 0.4 });
    expect(homeOf(flag.cloth)).toBe(f.hollow);
    expect(flag.set).toBe('Hollow');
  });

  it('is the one of the object it hangs from, or the one named, or none', () => {
    const lamp = doc.listObjects().find((o) => o.type === 'MESH' && homeOf(o.id) === f.hollow)!;
    const torch = ok('fx.add', { preset: 'torch', object: lamp.id, frame: 60 });
    expect(homeOf(torch.effect)).toBe(f.hollow);
    const all = ok('fx.add', { preset: 'candle', location: [0, 0, 1], set: null });
    expect(all.set).toBeNull();
    expect(homeOf(all.effect)).toBeNull();
    ok('fx.update', { effect: all.effect, set: 'Hollow' });
    expect(homeOf(all.effect)).toBe(f.hollow);
    expect(homeOf(doc.getObject(all.effect)!.effect!.light!)).toBe(f.hollow);
    expect(run('fx.add', { preset: 'candle', set: 'Moon' }).error).toMatch(/no set 'Moon'.*'Hollow'/);
  });

  it('warns of weather that falls in every scene, and of a place that is in several sets', () => {
    const rain = ok('fx.add', { preset: 'rain' });
    expect(rain.set).toBeNull();
    expect(rain.warnings.join()).toMatch(/every scene/);
    expect(ok('fx.add', { preset: 'rain', set: 'Hollow' }).warnings).toEqual([]);
    const lost = ok('fx.add', { preset: 'candle', location: [0, 0, 1], frame: 500 });
    expect(lost.set).toBeNull();
    expect(lost.warnings.join()).toMatch(/give `set`/);
  });

  it('is no question in a scene without sets', () => {
    const s = fxScene();
    expect(s.ok('fx.add', { preset: 'candle' })).toMatchObject({ set: null, warnings: [] });
  });
});

/** Two scenes in one yard, a storm and a clear morning, and one indoors; a shot in each. */
function threeScenes() {
  const s = fxScene();
  s.ok('film.script_set', {
    text: 'EXT. YARD - NIGHT #1#\n\nRain.\n\nEXT. YARD - DAY #2#\n\nStill.\n\nINT. ROOM - DAY #3#\n\nEmpty.\n',
  });
  const yard = s.ok('set.create', { kind: 'MEADOW', name: 'Yard', scene: '1' }).collection as string;
  s.ok('film.scene', { number: '2', set: 'Yard' });
  const room = s.ok('set.create', { kind: 'INTERIOR', name: 'Room', scene: '3' }).collection as string;
  setShots(
    s.doc,
    ['A', 'B', 'C', 'D'].map((name, i) => ({ name, frame_start: 1 + 50 * i, frame_end: 50 + 50 * i })),
  );
  const shots = getShots(s.doc).map((x) => x.id);
  ['1', '2', '3', ''].forEach((scene, i) => s.doc.updateShotFilm(shots[i], { scene }));
  const evaluator = new SceneEvaluator(s.doc);
  /** In which of the shots an object is seen, by its place in the cut. */
  const seenIn = (id: string) =>
    shots.map(
      (shot, i) =>
        evaluator.evaluate(10 + 50 * i, { forRender: true, shot }).byId.get(id)!.renderVisible === true,
    );
  return { ...s, yard, room, shots, seenIn };
}

describe('the scenes an effect is seen in', () => {
  const f = threeScenes();
  const { ok, run, doc, seenIn } = f;

  it('are those named: the rain of one scene does not fall in another one of the same set', () => {
    const rain = ok('fx.add', { preset: 'downpour', scene: '1' });
    expect(rain).toMatchObject({ set: 'Yard', scenes: ['1'], warnings: [] });
    expect(ownScenes(doc.getObject(rain.effect)!)).toEqual(['1']);
    expect(seenIn(rain.effect)).toEqual([true, false, false, false]);
    // without a shot everything is there, as in the viewport
    expect(f.at(60).byId.get(rain.effect)!.renderVisible).toBe(true);
    // nothing of it is drawn there either
    const sprites = (shot: number, frame: number) =>
      new SceneEvaluator(doc)
        .evaluate(frame, { forRender: true, shot: f.shots[shot] })
        .sprites.filter((b) => b.ownerId === rain.effect).length;
    expect(sprites(0, 10)).toBeGreaterThan(0);
    expect(sprites(1, 60)).toBe(0);
  });

  it('may be several, in several sets, and go for the light of it as well', () => {
    const fire = ok('fx.add', { preset: 'campfire', location: [2, 0, 0], scene: ['1', '3'] });
    expect(fire).toMatchObject({ set: null, scenes: ['1', '3'] });
    expect(seenIn(fire.effect)).toEqual([true, false, true, false]);
    expect(seenIn(fire.light)).toEqual([true, false, true, false]);
    ok('fx.update', { effect: fire.effect, scene: '2' });
    expect(seenIn(fire.light)).toEqual([false, true, false, false]);
    expect(ok('fx.update', { effect: fire.effect, scene: null }).scenes).toBeUndefined();
    expect(seenIn(fire.light)).toEqual([true, true, true, true]);
    // and its other properties stay as they were
    expect(doc.getObject(fire.effect)!.custom_props).toEqual({});
  });

  it('begin where the scene does, for what happens once', () => {
    expect(ok('fx.add', { preset: 'explosion', location: [0, 0, 0], scene: '2' }).frames[0]).toBe(51);
    expect(ok('fx.add', { preset: 'poof', location: [0, 0, 0], scene: '2', frame: 77 }).frames[0]).toBe(77);
    expect(run('fx.add', { preset: 'rain', scene: '9' }).error).toMatch(/no scene 9; its scenes are 1, 2, 3/);
  });

  it('hold for swarms, and for any thing by film.scene, with what hangs from it', () => {
    const swarm = ok('fx.swarm', { count: 20, path: [{ frame: 1, at: [0, 0, 1] }], scene: '1' });
    expect(swarm).toMatchObject({ set: 'Yard', scenes: ['1'] });
    expect(seenIn(swarm.swarm)).toEqual([true, false, false, false]);
    const add = (name: string, parent: string | null = null) =>
      doc.addObject({ type: 'EMPTY', name, parent, collection: f.yard });
    const boat = add('Red Boat');
    const lantern = add('Lantern', boat);
    // (with the effects of the tests before)
    expect(ok('film.scene', { number: '2', only: 'Red Boat' }).only).toContain('Red Boat');
    expect(seenIn(lantern)).toEqual([false, true, false, false]);
    ok('film.scene', { number: '1', only: ['Red Boat'] });
    expect(seenIn(lantern)).toEqual([true, true, false, false]);
    ok('film.scene', { number: '1', not_only: ['Red Boat'] });
    ok('film.scene', { number: '2', not_only: ['Red Boat'] });
    expect(ownScenes(doc.getObject(boat)!)).toBeNull();
    // it is seen with its set again
    expect(seenIn(lantern).slice(0, 3)).toEqual([true, true, false]);
    expect(run('film.scene', { number: '1', only: ['Blue Boat'] }).error).toMatch(/Blue Boat/);
  });

  it('decide what a thing of the script is: one kept to another scene is not there', () => {
    const drum = (name: string) => doc.addObject({ type: 'EMPTY', name, collection: f.yard });
    const early = drum('Oil Drum');
    ok('film.scene', { number: '1', only: 'Oil Drum' });
    expect(thingNamed(doc, 'the OIL DRUM', f.yard, '1')).toBe(early);
    expect(thingNamed(doc, 'the OIL DRUM', f.yard, '2')).toBeNull();
    expect(thingNamed(doc, 'the OIL DRUM', f.yard)).toBe(early);
  });
});
