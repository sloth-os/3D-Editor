import { beforeAll, describe, expect, it } from 'vitest';
import type { SceneDoc } from '../src/doc/scene-doc';
import { findThing, takeThings, thingPicture } from '../src/library';
import { decodePNG } from '../src/render/png';
import { lendingFilm, type LendingFilm } from './library-fixture';

/* The pictures on the cards of the library (docs/library.md). */

describe('the picture of a thing', () => {
  let film: LendingFilm;
  const taken = (ref: string): { doc: SceneDoc; thing: { kind: never; id: string } } => {
    const t = takeThings(film.doc, [findThing(film.doc, ref)]);
    return { doc: t.doc, thing: t.things[0] as never };
  };
  /** The picture with the share of it that is covered, and the mean colour there. */
  const picture = (ref: string, size = 96) => {
    const { doc, thing } = taken(ref);
    const bytes = thingPicture(doc, thing, size);
    if (!bytes) return null;
    const { width, height, data } = decodePNG(bytes);
    const sum = [0, 0, 0];
    let covered = 0;
    for (let i = 0; i < data.length; i += 4)
      if (data[i + 3] > 127) {
        covered++;
        for (let k = 0; k < 3; k++) sum[k] += data[i + k] / 255;
      }
    const edge = (x: number, y: number) => data[(y * width + x) * 4 + 3];
    return {
      size: [width, height],
      covered: covered / (width * height),
      color: sum.map((v) => v / Math.max(1, covered)),
      corner: edge(0, 0),
    };
  };
  beforeAll(() => {
    film = lendingFilm();
    film.ok('fx.add', { preset: 'campfire', location: [4, 4, 0], name: 'Fire' });
    film.ok('light_rig.add', { rig: 'THREE_POINT', subject: 'Mila', name: 'Mila Light' });
  }, 120_000);

  it('shows somebody from top to toe on nothing', () => {
    const p = picture('Mila')!;
    expect(p.size).toEqual([96, 96]);
    expect(p.corner).toBe(0);
    expect(p.covered).toBeGreaterThan(0.08);
    expect(p.covered).toBeLessThan(0.6);
  }, 60_000);

  it('shows a place as its first camera sees it, under its light', () => {
    const p = picture('SET:Workshop')!;
    expect(p.size).toEqual([171, 96]);
    expect(p.covered).toBeGreaterThan(0.95);
    expect(Math.max(...p.color)).toBeGreaterThan(0.12);
  }, 60_000);

  it('shows an object, a surface and an effect as what they are', () => {
    const boat = picture('Boat')!;
    expect(boat.corner).toBe(0);
    expect(boat.color[0]).toBeGreaterThan(2 * boat.color[1]);
    const red = picture('MATERIAL:Boat Red')!;
    // a ball fills less than its square
    expect(red.covered).toBeGreaterThan(0.45);
    expect(red.covered).toBeLessThan(0.79);
    expect(red.color[0]).toBeGreaterThan(2 * red.color[1]);
    const fire = picture('Fire')!;
    expect(fire.covered).toBeGreaterThan(0.02);
    expect(fire.color[0]).toBeGreaterThan(fire.color[2]);
  }, 60_000);

  it('is none of what cannot be seen', () => {
    film.ok('sound.generate', { generator: 'sfx.door', params: { action: 'SLAM' }, name: 'Slam' });
    expect(picture('SOUND:Slam')).toBeNull();
    // lamps alone shine on nothing
    expect(picture('Mila Light')).toBeNull();
  }, 60_000);
});
