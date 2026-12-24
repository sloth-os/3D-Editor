import { describe, expect, it } from 'vitest';
import { lightOfScene, withSet } from '../src/film/scene-set';
import { parseHeading } from '../src/film/scenes';
import { filmBreakdown } from '../src/film/breakdown';
import { readSet, skyOfSet } from '../src/sets/write';
import type { SetLight } from '../src/sets/kinds/light';
import { filmEditor } from './film-script-fixture';

/* The hour and the sky of a scene: from its heading to its set, from the set to the scene (docs/film-sets.md). */

const SCRIPT = `
EXT. HARBOUR - STORM NIGHT

Rain.

INT. ATTIC - LATER

Dust.

EXT. HILL - DAY - RAIN

Wet grass.

EXT. HILL - DAWN

Mist.

EXT. HARBOUR

Nobody.
`;

const NIGHT_ATTIC = { kind: 'INTERIOR', variant: 'LAMP_ROOM' };

describe('the hour a heading names', () => {
  it.each([
    ['EXT. HARBOUR - DAY - RAIN', 'HARBOUR', '', 'DAY - RAIN', 'DAY'],
    ['INT. HOUSE - KITCHEN - NIGHT - CONTINUOUS', 'HOUSE', 'KITCHEN', 'NIGHT - CONTINUOUS', 'NIGHT'],
    ['INT. HOUSE - NIGHT - KITCHEN', 'HOUSE', 'KITCHEN', 'NIGHT', 'NIGHT'],
    ['EXT. FIELD - HEAVY RAIN', 'FIELD', '', 'HEAVY RAIN', null],
    ['INT. STATION - STORM CELLAR - DAY', 'STATION', 'STORM CELLAR', 'DAY', 'DAY'],
    ['EXT. DAY CARE - PLAYGROUND', 'DAY CARE', 'PLAYGROUND', '', null],
    ['INT. ROOM - LATER', 'ROOM', '', 'LATER', 'SAME'],
  ])('%s', (heading, place, area, time, light) => {
    expect(parseHeading(heading)).toMatchObject({ place, area, time, light });
  });

  const lightOf = (heading: string, usual: SetLight | null = null) => {
    const h = parseHeading(heading);
    return lightOfScene({ ...h, daytime: h.light === 'SAME' || !h.light ? '' : h.light }, usual);
  };

  it.each<[string, SetLight | null, SetLight | null]>([
    ['EXT. ISLAND - STORM NIGHT', null, 'STORM'],
    ['EXT. STORMY SEA - NIGHT', null, 'STORM'],
    ['EXT. STORM HARBOUR - NIGHT', null, 'NIGHT'],
    ['EXT. SUNSET BOULEVARD - DAY', null, 'DAY'],
    ['EXT. MEADOW - SUNSET', null, 'GOLDEN'],
    ['EXT. STREET - EVENING', null, 'DUSK'],
    ['EXT. STREET - RAINY NIGHT', null, 'NIGHT'],
    ['EXT. STREET - DAY - RAIN', null, 'OVERCAST'],
    ['EXT. WOOD - FOGGY MORNING', null, 'OVERCAST'],
    ['EXT. PIER - DAWN', null, 'DAWN'],
    // a place whose usual light is one of the day keeps it, another does not
    ['EXT. DUNES - DAY', 'GOLDEN', 'GOLDEN'],
    ['EXT. NEON STREET - DAY', 'NIGHT', 'DAY'],
    ['EXT. FIELD', 'NIGHT', null],
  ])('%s, usually %s: %s', (heading, usual, light) => {
    expect(lightOf(heading, usual)).toBe(light);
  });
});

describe('a set made for a scene', () => {
  it('has the light of the heading, says so, and gives the scene its sky', () => {
    const { doc, ok } = filmEditor();
    ok('film.script_set', { text: SCRIPT });
    const made = ok('set.create', { ...NIGHT_ATTIC, scene: '1' });
    expect(made.light).toBe('STORM');
    expect(readSet(doc, made.collection)!.info.params.light).toBe('STORM');
    const sky = skyOfSet(doc, readSet(doc, made.collection)!)!;
    expect(doc.getFilm().scenes['1'].world).toEqual(sky);
    // 'LATER' is the hour of the scene before it
    expect(ok('set.create', { ...NIGHT_ATTIC, scene: '2' }).light).toBe('NIGHT');
    // no word of the hour: that of the kind
    expect(ok('set.create', { ...NIGHT_ATTIC, scene: '5' }).light).toBeUndefined();
    // without a scene the script says nothing
    expect(ok('set.create', NIGHT_ATTIC).light).toBeUndefined();
  });

  it('is lit otherwise when asked', () => {
    const { doc, ok, no } = filmEditor();
    ok('film.script_set', { text: SCRIPT });
    const made = ok('set.create', { ...NIGHT_ATTIC, scene: '1', light: 'DAWN' });
    expect(made.light).toBe('DAWN');
    expect(readSet(doc, made.collection)!.info.params.light).toBe('DAWN');
    expect(ok('set.create', { ...NIGHT_ATTIC, scene: '1', params: { light: 'DUSK' } }).light).toBe('DUSK');
    expect(no('set.create', { ...NIGHT_ATTIC, light: 'DAY', params: { light: 'DUSK' } })).toMatch(
      /give one of them/,
    );
    expect(no('set.create', { kind: 'STAGE', light: 'DAY' })).toMatch(/STAGE .*`params`/);
    // the hour of a scene does not trouble a kind that has a sky of its own
    expect(ok('set.create', { kind: 'STAGE', scene: '1' }).light).toBeUndefined();
  });

  it('gets another sky where its kind knows no hours, and keeps it when it is planned anew', () => {
    const { doc, ok } = filmEditor();
    ok('film.script_set', { text: SCRIPT });
    const made = ok('set.create', { kind: 'MEADOW', size: 36, scene: '4' });
    expect(made.light).toBe('DAWN');
    const { info } = readSet(doc, made.collection)!;
    expect(info.extras!.sky!.light).toBe('DAWN');
    const world = doc.getFilm().scenes['4'].world!;
    ok('set.update', { set: made.collection, density: 0.6 });
    expect(doc.getFilm().scenes['4'].world!.sun_color).toEqual(world.sun_color);
    // by day it stays as its kind plans it
    const day = ok('set.create', { kind: 'MEADOW', size: 36, seed: 2 });
    expect(readSet(doc, day.collection)!.info.extras).toBeUndefined();
  }, 60_000);
});

describe('a scene that gets a set', () => {
  const film = () => {
    const editor = filmEditor();
    editor.ok('film.script_set', { text: SCRIPT });
    const storm = editor.ok('set.create', { ...NIGHT_ATTIC, name: 'Storm', scene: '1' }).collection as string;
    const dawn = editor.ok('set.create', { ...NIGHT_ATTIC, name: 'Dawn', scene: '4' }).collection as string;
    const world = (n: string) => editor.doc.getFilm().scenes[n].world;
    const sky = (set: string) => skyOfSet(editor.doc, readSet(editor.doc, set)!);
    return { ...editor, storm, dawn, world, sky };
  };

  it('gets the sky of the set, and that of the next one instead', () => {
    const { ok, storm, dawn, world, sky } = film();
    ok('film.scene', { number: '5', set: 'Storm' });
    expect(world('5')).toEqual(sky(storm));
    ok('film.scene', { number: '5', set: 'Dawn' });
    expect(world('5')).toEqual(sky(dawn));
    ok('film.scene', { number: '5', set: null });
    expect(world('5')).toBeNull();
  });

  it('keeps a world somebody has given it, and takes single values over the sky', () => {
    const { ok, dawn, world, sky } = film();
    ok('film.scene', { number: '5', world: { sun_intensity: 9 } });
    ok('film.scene', { number: '5', set: 'Storm' });
    expect(world('5')).toEqual({ sun_intensity: 9 });
    ok('film.scene', { number: '5', clear: ['world'], set: 'Dawn', world: { mist_density: 0.02 } });
    expect(world('5')).toEqual({ ...sky(dawn), mist_density: 0.02 });
  });

  it('is found by its heading, and gets the sky with it', () => {
    const { doc, ok, sky, storm } = film();
    ok('data.set_property', { kind: 'collections', target: storm, values: { name: 'Hill' } });
    ok('film.script_breakdown', { apply: true });
    const scene = doc.getFilm().scenes['3'];
    expect(scene.set).toBe(storm);
    expect(scene.world).toEqual(sky(storm));
    expect(filmBreakdown(doc).scenes[2].time).toBe('DAY - RAIN');
  });

  it('turns the sun with the set', () => {
    const { doc, ok, storm, world, sky } = film();
    const root = readSet(doc, storm)!.root;
    const before = sky(storm)!.sun_rotation!;
    doc.updateObject(root, { rotation_euler: [0, 0, 1] });
    ok('film.scene', { number: '3', set: 'Storm' });
    expect(world('3')!.sun_rotation!).toBeCloseTo((before + 1) % (Math.PI * 2), 5);
  });

  it('has no sky from a collection that is no set of the planner', () => {
    const { doc } = film();
    const id = doc.addCollection({ name: 'Boxes' });
    expect(withSet(doc, doc.getFilm().scenes['1'], id).world).toBeNull();
  });
});
