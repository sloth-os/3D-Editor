import { describe, expect, it } from 'vitest';
import { SceneEvaluator } from '../src/eval/evaluate';
import { getShots } from '../src/desk/shots';
import { SET_PROPS_KEYS } from '../src/sets/write';
import { setup } from './light-helpers';

/* One set in several seasons and years, and dressing for one scene alone (docs/film-sets.md). */

/** Two scenes in one meadow, a shot each; the first stays as the set is. */
function film(kind = 'MEADOW', more: object = {}) {
  const t = setup();
  t.run('film.script_set', { text: 'EXT. MEADOW - DAY\n\nMira sits.\n\nEXT. MEADOW - DAY\n\nMira walks.\n' });
  const set = t.run('set.create', { kind, name: 'Place', scene: '1', size: 40, seed: 2, ...more });
  t.run('film.scene', { number: '2', set: 'Place' });
  const camera = set.camera_spots.find((s: { camera: string | null }) => s.camera).camera;
  const shots = ['1', '2'].map((scene, i) => {
    t.run('desk.shot_add', { name: `S${scene}`, camera, frame_start: 1 + i * 10, frame_end: 10 + i * 10 });
    const id = getShots(t.doc).find((s) => s.name === `S${scene}`)!.id;
    t.doc.updateShotFilm(id, { scene });
    return id;
  });
  const seen = (i: number) => {
    const scene = new SceneEvaluator(t.doc).evaluate(1, { forRender: true, shot: shots[i] });
    return scene.objects
      .filter((o) => o.renderVisible && o.type === 'MESH')
      .map((o) => `${o.name} ${o.materials.map((m) => m?.id ?? '-').join(',')}`)
      .sort();
  };
  const list = () => JSON.stringify(t.doc.listObjects().map((o) => [o.id, o.hide_render, o.material_slots]));
  return { ...t, set, shots, seen, list, scene: (n: string) => t.doc.getFilm().scenes[n] };
}

describe('a scene in another season', () => {
  it('has other plants and colours; the set and the other scene stay as they are', () => {
    const { run, seen, list, scene, doc } = film();
    const [usual, before] = [seen(0), list()];
    expect(seen(1)).toEqual(usual);
    const r = run('set.time_of_day', { season: 'WINTER', id: '2' });
    expect(r.done[0]).toMatchObject({ scene: '2', time: 'SET', set: 'Place' });
    expect(scene('2').hour).toMatchObject({ time: 'SET', season: 'WINTER' });
    expect(seen(0)).toEqual(usual);
    expect(seen(1)).not.toEqual(usual);
    // an hour given afterwards leaves the season, and the season the hour
    run('set.time_of_day', { time: 'DUSK', id: '2' });
    expect(scene('2').hour).toMatchObject({ time: 'DUSK', season: 'WINTER' });
    run('set.time_of_day', { season: 'AUTUMN', id: '2' });
    expect(scene('2').hour).toMatchObject({ time: 'DUSK', season: 'AUTUMN' });
    run('set.time_of_day', { id: '2', remove: true });
    expect(list()).toBe(before);
    expect(doc.listObjects().some((o) => o.custom_props[SET_PROPS_KEYS.hour])).toBe(false);
  });

  it('leaves what somebody has moved, deleted or coloured', () => {
    const { doc, run, scene } = film('FOREST');
    const pieces = doc.listObjects().filter((o) => o.type === 'MESH' && /Tree|Oak|Beech|Birch/.test(o.name));
    const [moved, gone] = pieces;
    expect(gone).toBeDefined();
    doc.updateObject(moved.id, { location: [1, 2, 0] });
    doc.removeObjects([gone.id]);
    const material = doc.getObject(moved.id)!.material_slots[0]!;
    doc.updateMaterial(material, { base_color: [0.9, 0, 0.9, 1] });
    run('set.time_of_day', { season: 'WINTER', id: '2' });
    const objects = scene('2').objects!;
    // it is hidden only when something else stands in its very place
    const standsFor = doc.listObjects().filter((o) => o.parent === moved.id);
    expect(!objects[moved.id]?.hide || standsFor.length === 1).toBe(true);
    expect(doc.listObjects().some((o) => o.name.startsWith(`${gone.name} (`))).toBe(false);
    expect(scene('2').materials?.[material]).toBeUndefined();
  });

  it('is laid again when the set changes', () => {
    const { doc, run, scene } = film();
    run('set.time_of_day', { season: 'WINTER', id: '2' });
    run('set.update', { set: 'Place', seed: 9 });
    expect(scene('2').hour).toMatchObject({ season: 'WINTER' });
    const shown = Object.entries(scene('2').objects!).filter(([, o]) => o.hide === false);
    expect(shown.length).toBeGreaterThan(0);
    for (const [id] of shown) expect(doc.getObject(id)).toBeTruthy();
  });

  it('asks for scenes, and for an hour where it is about the sun', () => {
    const { fail } = film();
    expect(fail('set.time_of_day', { season: 'WINTER' }).error).toContain('set.update');
    expect(fail('set.time_of_day', { season: 'WINTER', id: '2', sun_elevation: 20 }).error).toContain('time');
  });
});

describe('dressing for a scene', () => {
  it('is there in this scene alone, and goes with its layer', () => {
    const { run, seen, list, scene } = film();
    const [usual, before] = [seen(0), list()];
    const r = run('set.dress', { set: 'Place', theme: 'CARGO', layer: 'fair', scene: '2', radius: 5 });
    expect(r.placed).toBeGreaterThan(0);
    expect(r.things.every((t: { object: string | null }) => t.object)).toBe(true);
    expect(seen(0)).toEqual(usual);
    expect(seen(1).length).toBeGreaterThan(usual.length);
    run('set.dress', { set: 'Place', layer: 'fair', remove: true });
    expect(scene('2').hour ?? null).toBeNull();
    expect(list()).toBe(before);
  });

  it('can leave layers of the set out', () => {
    const { run, fail, seen } = film();
    const usual = seen(1);
    run('set.dress', { set: 'Place', theme: 'CARGO', layer: 'camp', radius: 5 });
    expect(seen(1).length).toBeGreaterThan(usual.length);
    run('set.time_of_day', { id: '2', dressing: false });
    expect(seen(1)).toEqual(usual);
    expect(seen(0).length).toBeGreaterThan(usual.length);
    run('set.time_of_day', { id: '2', dressing: true });
    expect(seen(1)).toEqual(seen(0));
    expect(fail('set.time_of_day', { id: '2', dressing: ['tents'] }).error).toContain('camp');
    expect(fail('set.dress', { set: 'Place', theme: 'CARGO', scene: '9' }).code).toBe('NOT_FOUND');
  });
});
