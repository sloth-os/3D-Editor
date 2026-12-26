import { describe, expect, it } from 'vitest';
import { SceneEvaluator } from '../src/eval/evaluate';
import { isOfHour, shotScene } from '../src/eval/shot-scene';
import { DeskScene } from '../src/desk/layout';
import { createCube } from '../src';
import { getShots } from '../src/desk/shots';
import { defaultLook } from '../src/doc/film-defaults';
import { listSets, readSet, skyOfSet } from '../src/sets';
import { SET_LIGHTS } from '../src/sets/kinds/light';
import { TIMES_OF_DAY, TIME_OF_LIGHT, timeNamed } from '../src/sets/light/times';
import { SET_PROPS_KEYS } from '../src/sets/write';
import { setup } from './light-helpers';

/* One set at several hours: set.time_of_day (docs/film-sets.md). */

const SCRIPT = `INT. KITCHEN - DAY

Mira sits.

EXT. VILLAGE - NIGHT

Mira walks home.

EXT. VILLAGE - DAY

Mira walks back.
`;

/** A film whose scenes 2 and 3 can play in one village; one shot for each scene. */
function film() {
  const t = setup();
  t.run('film.script_set', { text: SCRIPT });
  const village = t.run('set.create', {
    kind: 'VILLAGE_STREET',
    name: 'Lane',
    scene: '3',
    size: 36,
    seed: 2,
  });
  const shot = (name: string, scene: string, from: number) => {
    const spot = village.camera_spots.find((s: { camera: string | null }) => s.camera);
    t.run('desk.shot_add', { name, camera: spot?.camera, frame_start: from, frame_end: from + 9 });
    const id = getShots(t.doc).find((s) => s.name === name)!.id;
    t.doc.updateShotFilm(id, { scene });
    return id;
  };
  return { ...t, village, night: shot('N', '2', 1), day: shot('D', '3', 11) };
}

const lit = (doc: ReturnType<typeof setup>['doc'], shot: string) => {
  const scene = new SceneEvaluator(doc).evaluate(1, { forRender: true, shot });
  return {
    lamps: scene.objects.filter((o) => o.light && o.renderVisible && o.light.energy > 0).length,
    hours: scene.objects.filter((o) => o.renderVisible && o.data.custom_props[SET_PROPS_KEYS.hour]).length,
    shown: scene.objects.filter((o) => o.renderVisible && o.type === 'MESH').length,
    sun: scene.world.sun_intensity,
  };
};

describe('the times of day', () => {
  it('stand on a light of the sets, and every light has one', () => {
    for (const t of Object.values(TIMES_OF_DAY)) expect(SET_LIGHTS).toContain(t.light);
    for (const l of SET_LIGHTS) expect(TIMES_OF_DAY[TIME_OF_LIGHT[l]].light).toBe(l);
  });

  it('change the look a little, not the picture', () => {
    const usual = defaultLook();
    for (const t of Object.values(TIMES_OF_DAY))
      for (const [k, v] of Object.entries(t.look ?? {}))
        expect(Math.abs(Number(v) - Number(usual[k as keyof typeof usual])), `${t.id} ${k}`).toBeLessThan(
          0.15,
        );
  });

  it('are read from headings', () => {
    expect(timeNamed('EXT. SEA - SUNSET', 'GOLDEN')).toBe('SUNSET');
    expect(timeNamed('EXT. SEA - MORNING', 'DAY')).toBe('MORNING');
    expect(timeNamed('EXT. SEA - NIGHT', 'NIGHT')).toBe('NIGHT');
    expect(timeNamed('EXT. MOONLIGHT BAY - DAY', 'DAY')).toBe('AFTERNOON');
  });
});

describe('set.time_of_day', () => {
  it('gives one set another hour in one scene and leaves the set and the other scenes alone', () => {
    const { doc, run, village, night, day } = film();
    const own = lit(doc, day);
    const list = () => doc.listObjects().map((o) => [o.id, o.name, o.hide_render, o.material_slots]);
    const before = JSON.stringify(list());
    doc.updateFilm({
      scenes: { ...doc.getFilm().scenes, '2': { ...doc.getFilm().scenes['3'], set: village.collection } },
    });
    const r = run('set.time_of_day', { time: 'NIGHT', id: '2' });
    expect(r).toMatchObject({ target: 'scene', done: [{ scene: '2', time: 'NIGHT', set: 'Lane' }] });
    const [n, d] = [lit(doc, night), lit(doc, day)];
    expect(d).toEqual(own);
    expect(n.lamps).toBeGreaterThan(0);
    expect(n.hours).toBeGreaterThan(5);
    expect(n.sun).not.toBe(own.sun);
    // a house stands there once: the lit one in the place of the other
    const names = new SceneEvaluator(doc)
      .evaluate(1, { forRender: true, shot: night })
      .objects.filter((o) => o.renderVisible && /^House/.test(o.name)).length;
    const usual = new SceneEvaluator(doc)
      .evaluate(1, { forRender: true, shot: day })
      .objects.filter((o) => o.renderVisible && /^House/.test(o.name)).length;
    expect(names).toBe(usual);
    // back to the hour of the set: nothing is left of it
    run('set.time_of_day', { target: 'scene', id: 2, remove: true });
    expect(JSON.stringify(list())).toBe(before);
    expect(lit(doc, night)).toEqual(own);
  });

  it('keeps fog out of a room', () => {
    const { doc, run } = film();
    run('set.create', { kind: 'INTERIOR', name: 'Kitchen', scene: '1' });
    run('set.time_of_day', { time: 'FOG', id: ['1', '3'] });
    const mist = (n: string) => doc.getFilm().scenes[n].world!.mist_density!;
    expect(mist('3')).toBeGreaterThan(0.015);
    expect(mist('1')).toBeLessThan(0.15 * mist('3'));
  });

  it('gives the scenes the hours of their headings', () => {
    const { doc, run, night, day, reports } = film();
    run('film.scene', { number: '2', set: 'Lane' });
    expect(reports.some((m) => m.includes("time: 'NIGHT'"))).toBe(true);
    const r = run('set.time_of_day', { time: 'SCRIPT' });
    expect(r.done.map((d: { scene: string; time: string | null }) => [d.scene, d.time])).toEqual([
      ['2', 'NIGHT'],
      ['3', null],
    ]);
    expect(lit(doc, night).lamps).toBeGreaterThan(0);
    expect(lit(doc, day).lamps).toBe(0);
    expect(run('film.scene', { number: '2', set: null }).hour ?? null).toBeNull();
    expect(doc.listObjects().some((o) => o.custom_props[SET_PROPS_KEYS.hour])).toBe(false);
  });

  it('comes with the light of light_rig.auto, except where a scene has a sky or an hour of its own', () => {
    const { doc, run, night } = film();
    run('film.scene', { number: '2', set: 'Lane' });
    expect(run('light_rig.auto', { scene: '2', hours: false }).hours).toBeUndefined();
    expect(doc.getFilm().scenes['2'].hour ?? null).toBeNull();
    expect(run('light_rig.auto', {}).hours).toEqual([{ scene: '2', time: 'NIGHT' }]);
    expect(lit(doc, night).lamps).toBeGreaterThan(0);
    run('set.time_of_day', { time: 'FOG', id: '2' });
    expect(run('light_rig.auto', { scene: '2' }).hours).toBeUndefined();
    expect(doc.getFilm().scenes['2'].hour!.time).toBe('FOG');
  }, 60_000);

  it('shares what an hour needs between scenes, and one shot may differ from its scene', () => {
    const { doc, run, night, day } = film();
    run('film.scene', { number: '2', set: 'Lane' });
    run('set.time_of_day', { time: 'NIGHT', id: '2' });
    const count = () => doc.listObjects().filter((o) => o.custom_props[SET_PROPS_KEYS.hour]).length;
    const n = count();
    run('set.time_of_day', { time: 'NIGHT', id: ['3'] });
    expect(count()).toBe(n);
    expect(lit(doc, day)).toEqual(lit(doc, night));
    run('set.time_of_day', { time: 'AFTERNOON', target: 'shot', id: 'D' });
    const back = lit(doc, day);
    expect(back.lamps).toBe(0);
    expect(back.hours).toBe(0);
    run('set.time_of_day', { target: 'shot', id: 'D', remove: true });
    expect(lit(doc, day)).toEqual(lit(doc, night));
  });

  it('is laid again when the set changes, and keeps what somebody said of the light', () => {
    const { doc, run, night } = film();
    run('film.scene', { number: '2', set: 'Lane' });
    run('set.time_of_day', { time: 'NIGHT', id: '2' });
    const lamp = Object.keys(doc.getFilm().scenes['2'].lights)[0];
    const { scenes } = doc.getFilm();
    if (lamp)
      doc.updateFilm({
        scenes: {
          ...scenes,
          '2': {
            ...scenes['2'],
            lights: { ...scenes['2'].lights, [lamp]: { ...scenes['2'].lights[lamp], gain: 0.5 } },
          },
        },
      });
    const world = doc.getFilm().scenes['2'].world;
    run('set.update', { set: 'Lane', season: 'WINTER' });
    const now = doc.getFilm().scenes['2'];
    expect(now.hour?.time).toBe('NIGHT');
    expect(now.world!.sun_color).toEqual(world!.sun_color);
    if (lamp) expect(now.lights[lamp].gain).toBe(0.5);
    const shown = lit(doc, night);
    expect(shown.hours).toBeGreaterThan(5);
    // no object of an hour is left that nobody shows
    const used = new Set(Object.values(doc.getFilm().scenes).flatMap((s) => Object.keys(s.objects ?? {})));
    for (const o of doc.listObjects())
      if (o.custom_props[SET_PROPS_KEYS.hour]) expect(used.has(o.id)).toBe(true);
  });

  it('follows a piece that somebody has moved', () => {
    const { doc, run, night } = film();
    run('film.scene', { number: '2', set: 'Lane' });
    run('set.time_of_day', { time: 'NIGHT', id: '2' });
    const house = doc.listObjects().find((o) => o.custom_props[SET_PROPS_KEYS.key] === 'house')!;
    doc.updateObject(house.id, { location: [house.location[0], house.location[1], 5] });
    const twin = doc.listObjects().find((o) => o.parent === house.id && o.custom_props[SET_PROPS_KEYS.hour])!;
    const m = new SceneEvaluator(doc).evaluate(1, { forRender: true, shot: night }).byId.get(twin.id)!;
    expect(m.renderVisible).toBe(true);
    expect(m.worldMatrix[14]).toBeCloseTo(5, 5);
  });

  it('gives the whole project an hour with its sets, or just a sky', () => {
    const { doc, run } = setup();
    run('set.create', { kind: 'MEADOW', name: 'Field', size: 40 });
    const r = run('set.time_of_day', { time: 'FULL_MOON' });
    expect(r).toMatchObject({ target: 'project', time: 'FULL_MOON', sets: [{ set: 'Field' }] });
    expect(doc.getWorld().sun_intensity).toBeCloseTo(skyOfSet(doc, listSets(doc)[0])!.sun_intensity!, 9);
    expect(readSet(doc, listSets(doc)[0].root)!.info.extras?.hour?.time).toBe('FULL_MOON');
    const bare = setup();
    bare.run('set.time_of_day', { time: 'SUNSET', sun_elevation: 3 });
    expect(bare.doc.getWorld().environment).toBe('SKY');
    expect(bare.doc.getWorld().sun_elevation).toBeCloseTo((3 * Math.PI) / 180, 6);
  });

  it('says what is wrong', () => {
    const { fail, run } = film();
    expect(fail('set.time_of_day', {}).error).toContain('which `time`');
    expect(fail('set.time_of_day', { time: 'NIGHT', target: 'scene', id: '77' }).code).toBe('NOT_FOUND');
    run('set.create', { kind: 'CAVE', name: 'Cave', scene: '1' });
    expect(fail('set.time_of_day', { time: 'NIGHT', id: '1' }).code).toBe('INVALID_PARAMS');
  });
});

describe('scenes and shots', () => {
  it('that say nothing of objects and materials give no view of their own', () => {
    const { doc } = setup();
    expect(shotScene(doc, 'none')).toBeNull();
  });
});

describe('what stands for a part of a set at another hour', () => {
  const night = () => {
    const t = film();
    t.run('film.scene', { number: '2', set: t.village.collection });
    t.run('set.time_of_day', { time: 'NIGHT', id: ['2'] });
    const { objects = {} } = t.doc.getFilm().scenes['2'];
    const stand = t.doc
      .listObjects()
      .filter((o) => isOfHour(o) && objects[o.id]?.hide === false && objects[o.parent ?? '']?.hide);
    expect(stand.length).toBeGreaterThan(0);
    const seen = (id: string, shot = t.night) =>
      !!new SceneEvaluator(t.doc).evaluate(1, { forRender: true, shot }).byId.get(id)?.renderVisible;
    return { ...t, stand, part: stand[0].parent!, seen };
  };

  it('is solid for cameras as the part is', () => {
    const t = night();
    const scene = new DeskScene(t.doc);
    const owners = (frame: number) => new Set([...scene.viewRays(frame).owners.values()].map((x) => x.owner));
    const parts = t.stand.map((o) => o.parent!).filter((id) => owners(11).has(id));
    expect(parts.length).toBeGreaterThan(0);
    for (const id of parts) expect(owners(1).has(id), t.doc.getObject(id)!.name).toBe(true);
  });

  it('leaves there what hangs from the part, and goes out of a picture and comes back with it', () => {
    const t = night();
    const sign = t.doc.addObject({
      type: 'MESH',
      name: 'Sign',
      data: t.doc.addMesh('Sign', createCube({ size: 0.3 })),
      parent: t.part,
    });
    const { id: twin } = t.stand[0];
    expect([sign, twin, t.part].map((id) => t.seen(id))).toEqual([true, true, false]);
    const before = t.doc.getShotFilm(t.night).objects;
    t.run('film.shot', { shot: 'N', hide: [t.part] });
    expect([sign, twin, t.part].map((id) => t.seen(id))).toEqual([false, false, false]);
    t.run('film.shot', { shot: 'N', show: [t.part] });
    expect([sign, twin, t.part].map((id) => t.seen(id))).toEqual([true, true, false]);
    expect(t.doc.getShotFilm(t.night).objects ?? {}).toEqual(before ?? {});
    t.run('film.scene', { number: '2', hide: [t.part] });
    expect([sign, twin, t.part].map((id) => t.seen(id))).toEqual([false, false, false]);
    t.run('film.scene', { number: '2', show: [t.part] });
    expect([sign, twin, t.part].map((id) => t.seen(id))).toEqual([true, true, false]);
  });
});
