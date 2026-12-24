import { describe, expect, it } from 'vitest';
import { getShots, setAround, setShots } from '../src/index';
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
