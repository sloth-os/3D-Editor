import { describe, expect, it } from 'vitest';
import {
  defaultSceneInfo,
  DeskScene,
  getShots,
  lensTangents,
  projectPoint,
  setCameraSpots,
  sunDirection,
  thingBox,
  thingNamed,
  viewFromPose,
  type SceneDoc,
  type ShotData,
  type Vec3,
} from '../src';
import type { CameraPose } from '../src/desk/moves';
import { isOverhead, isVast, outlook, skyView, sunView, vastSpot } from '../src/film/outlook';
import { sunOfScene } from '../src/film/scene-set';
import type { CameraSpot } from '../src/film/stage-shots';
import { filmEditor } from './film-script-fixture';
import { yardFilm, type Yard } from './film-yard-fixture';

/*
 * Pictures of what no camera can stand before: what somebody sees far away, out of a window too, a thing larger
 * than any picture of it, and a part of a larger thing that goes by a name of its own.
 */

const EYES: Vec3 = [0, 0, 1.6];

/** Four walls, 6 by 6 m and 3 m high, with a window 1.4 m wide in the one to +X unless it is `shut`. */
function room(y: Yard, shut = false): void {
  y.box('North Wall', [0, 3, 1.5], [6.2, 0.2, 3]);
  y.box('South Wall', [0, -3, 1.5], [6.2, 0.2, 3]);
  y.box('West Wall', [-3, 0, 1.5], [0.2, 6, 3]);
  if (shut) y.box('East Wall', [3, 0, 1.5], [0.2, 6, 3]);
  else {
    y.box('East Wall', [3, 1.85, 1.5], [0.2, 2.3, 3]);
    y.box('East Wall 2', [3, -1.85, 1.5], [0.2, 2.3, 3]);
    y.box('Sill', [3, 0, 0.45], [0.2, 1.4, 0.9]);
    y.box('Lintel', [3, 0, 2.6], [0.2, 1.4, 0.8]);
  }
}
const QUIET = 'EXT. YARD - DAY\n\nNobody is there.\n';
const way = (p: CameraPose): Vec3 => {
  const d = p.target.map((v, i) => v - p.position[i]);
  const l = Math.hypot(...d);
  return d.map((v) => v / l) as Vec3;
};

describe('what somebody sees far away', () => {
  it('is where they are likely to look, when it is open there', () => {
    const y = yardFilm(QUIET);
    const p = outlook(new DeskScene(y.doc), EYES, [[0, 1]], 35, 1);
    expect(way(p)[1]).toBeGreaterThan(0.99);
    expect(Math.hypot(...p.position.map((v, i) => v - EYES[i]))).toBeLessThan(0.3);
  });

  it('is somewhere else when a wall is there: out of the window, up to which they go', () => {
    const y = yardFilm(QUIET);
    room(y);
    const scene = new DeskScene(y.doc);
    const p = outlook(scene, EYES, [[0, 1]], 35, 1);
    expect(way(p)[0]).toBeGreaterThan(0.95);
    expect(p.position[0]).toBeGreaterThan(1.2);
    expect(p.position[0]).toBeLessThan(2.9);
    // nothing stands before the middle of the picture
    expect(scene.viewRays(1).rc.cast(p.position, way(p), 25)).toBeNull();
  });

  it('is what is before them where nothing is open', () => {
    const y = yardFilm(QUIET);
    room(y, true);
    const p = outlook(new DeskScene(y.doc), EYES, [[0, 1]], 35, 1);
    expect(way(p)[1]).toBeGreaterThan(0.99);
    expect(p.position[1]).toBeLessThan(0.5);
  });

  it('lies below who looks down from high up', () => {
    const y = yardFilm(QUIET);
    const [low, high] = [1.6, 40].map((z) => outlook(new DeskScene(y.doc), [0, 0, z], [[0, 1]], 35, 1));
    expect(way(low)[2]).toBeGreaterThan(0);
    expect(way(high)[2]).toBeLessThan(0);
  });

  it('is what the script shows with their eyes, also in a room', () => {
    const y = yardFilm('INT. YARD - DAY\n\nANNA stands in the middle. She looks at the horizon.\n');
    room(y);
    y.mark('Middle', [0, 0, 0]);
    const anna = y.actor('Anna', 'woman');
    y.ok('film.shots_from_script', {});
    const s = getShots(y.doc).find((x) => y.doc.getShotFilm(x.id).plan!.purpose === 'POV')!;
    const scene = new DeskScene(y.doc);
    const view = scene.camera(s.camera!, s.frame_start)!;
    expect(view.forward[0]).toBeGreaterThan(0.9);
    expect(view.position[2]).toBeCloseTo(scene.subject(anna, s.frame_start)!.eyes[2], 1);
  });

  it('is the sky when they look up: over the roofs, where most of it is seen, and none under a ceiling', () => {
    expect(['the sky', 'the first stars', 'the moon over the hill'].every(isOverhead)).toBe(true);
    expect(['the horizon', 'a star-shaped lamp', 'the sea'].some(isOverhead)).toBe(false);
    const up = (y: Yard) => skyView(new DeskScene(y.doc), EYES, [[0, 1]], 28, 1);
    // where nothing stands that high, with the land at the lower edge: else the picture is empty
    const free = up(yardFilm(QUIET))!;
    const steep = Math.asin(way(free)[2]);
    expect(steep).toBeGreaterThan(0.2);
    expect(steep).toBeLessThan(Math.atan(lensTangents(28, 16 / 9).tanV));
    expect(way(free)[1]).toBeGreaterThan(0.7);
    // before a high house: more steeply, over its roof
    const house = yardFilm(QUIET);
    house.box('House', [0, 8, 5], [30, 2, 10]);
    const over = up(house)!;
    expect(way(over)[2]).toBeGreaterThan(way(free)[2] + 0.1);
    const hall = yardFilm(QUIET);
    hall.box('Ceiling', [0, 0, 5], [80, 80, 0.2]);
    expect(up(hall)).toBeNull();
  });
});

describe('the sun', () => {
  const HALF = lensTangents(28, 16 / 9);
  const at = (deg: number): Vec3 => sunDirection({ sun_elevation: (deg * Math.PI) / 180, sun_rotation: 2 });

  it('is in the picture of who looks at it, with the land below while it is low', () => {
    for (const deg of [4, 15, 40, 70]) {
      const pose = sunView(EYES, at(deg), 28, 16 / 9);
      const v = viewFromPose(pose.position, pose.target, 28, 16 / 9);
      const sun = projectPoint(v, EYES.map((e, i) => e + 1000 * at(deg)[i]) as Vec3);
      expect(Math.abs(sun.x)).toBeLessThan(0.01);
      expect(Math.abs(sun.y)).toBeLessThan(0.5);
      const land = Math.asin(way(pose)[2]) < Math.atan(HALF.tanV);
      expect(land).toBe(deg < 20);
    }
  });

  it('is where the sky of the scene has it: for the camera and for the head', () => {
    const y = yardFilm('EXT. YARD - DAWN\n\nANNA stands in the middle. She looks at the sun.\n');
    y.mark('Middle', [0, 0, 0]);
    const anna = y.actor('Anna', 'woman');
    const film = y.doc.getFilm();
    const world = { environment: 'SKY', sun_elevation: 0.12, sun_rotation: 1.2 } as const;
    const info = { ...defaultSceneInfo(), ...film.scenes['1'], world };
    y.doc.updateFilm({ scenes: { ...film.scenes, 1: info } });
    y.ok('film.shots_from_script', {});
    y.ok('film.perform', {});
    const sun = sunDirection(world);
    const s = getShots(y.doc).find((x) => y.doc.getShotFilm(x.id).plan!.purpose === 'POV')!;
    const scene = new DeskScene(y.doc);
    const view = scene.camera(s.camera!, s.frame_start)!;
    const flat = Math.hypot(sun[0], sun[1]);
    expect((view.forward[0] * sun[0] + view.forward[1] * sun[1]) / flat).toBeGreaterThan(0.98);
    const { facing } = scene.subject(anna, s.frame_end)!;
    expect((facing[0] * sun[0] + facing[1] * sun[1]) / flat).toBeGreaterThan(0.4);
    // below the horizon there is none
    y.doc.updateFilm({
      scenes: { ...film.scenes, 1: { ...info, world: { ...world, sun_elevation: -0.1 } } },
    });
    expect(sunOfScene(y.doc, '1')).toBeNull();
  });
});

describe('a planet over a set', () => {
  it('is called what it is, and stands whole in the picture of who looks at it', { timeout: 60_000 }, () => {
    const e = filmEditor();
    e.ok('film.script_set', {
      text: 'EXT. MOON BASE - NIGHT\n\nANNA stands on the moon. She looks at the earth.\n',
    });
    e.ok('film.script_breakdown', { apply: true });
    e.ok('desk.actor_add', { name: 'Anna', kind: 'woman' });
    e.ok('set.create', { kind: 'SPACE', scene: '1' });
    e.ok('film.shots_from_script');
    const s = getShots(e.doc).find((x) => e.doc.getShotFilm(x.id).plan!.purpose === 'POV')!;
    const scene = new DeskScene(e.doc);
    const { min, max } = scene.bounds(e.doc.listObjects().find((o) => o.name === 'Earth')!.id, 1);
    const view = scene.camera(s.camera!, s.frame_start)!;
    const [top, foot] = [max, min].map((c) =>
      projectPoint(view, [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, c[2]]),
    );
    expect(Math.abs(top.x)).toBeLessThan(0.1);
    expect(top.y).toBeLessThan(1);
    expect(foot.y).toBeGreaterThan(-0.4);
  });
});

describe('a thing larger than any picture of it', () => {
  const spot = (name: string, shot: string, position: Vec3, target: Vec3): CameraSpot => ({
    name,
    shot,
    pose: { position, target, lens: 32 },
    note: '',
  });
  /** A beam of light from the top of a tower, 90 m long, whose origin is the lamp. */
  function tower(): { y: Yard; beam: string } {
    const y = yardFilm(QUIET);
    y.box('Tower', [0, 0, 5], [2, 2, 10]);
    const beam = y.box('Light Beam', [0, 0, 11], [90, 0.4, 0.4]);
    return { y, beam };
  }
  const box = (doc: SceneDoc, id: string) =>
    thingBox(new DeskScene(doc), id, { id: 's', frame_start: 1, frame_end: 24 })!;

  it('is shown from the camera place of the set that looks at where it comes from', () => {
    const { y, beam } = tower();
    expect(isVast(box(y.doc, beam))).toBe(true);
    expect(isVast(box(y.doc, y.id('Tower')))).toBe(false);
    const spots = [
      spot('wide', 'WIDE', [0, -40, 3], [0, 0, 2]),
      spot('top', 'DETAIL', [4, -16, 11], [0, 0, 11]),
      spot('door', 'MEDIUM', [0, -6, 1.6], [0, 0, 1.6]),
    ];
    const scene = new DeskScene(y.doc);
    expect(vastSpot(scene, spots, beam, 1)!.name).toBe('top');
    expect(vastSpot(scene, [spots[2]], beam, 1)).toBeNull();
  });

  it('else from where it fills the picture', () => {
    const y = yardFilm(QUIET);
    const sea = y.box('Sea', [60, 60, -0.3], [300, 300, 0.2]);
    y.box('Shed', [0, 3, 1.5], [3, 1, 3]);
    const spots = [
      spot('shed', 'MEDIUM', [0, -3, 1.6], [0, 3, 1.5]),
      spot('shore', 'WIDE', [16, 16, 4], [40, 40, 0]),
    ];
    expect(vastSpot(new DeskScene(y.doc), spots, sea, 1)!.name).toBe('shore');
  });
});

describe('a part of a larger thing with a name of its own', () => {
  const insertOf = (doc: SceneDoc): ShotData =>
    getShots(doc).find((s) => doc.getShotFilm(s.id).plan!.purpose === 'INSERT')!;

  it('is an empty shown as a sphere, which a shot of it holds whole', () => {
    const y = yardFilm('EXT. YARD - DAY\n\nANNA waits.\n\nThe LAMP is dark.\n');
    y.actor('Anna', 'woman');
    y.box('Tower', [0, 6, 5], [2, 2, 10]);
    y.mark('Middle', [0, 0, 0]);
    y.ok('object.empty_add', { type: 'SPHERE', location: [0, 6, 11], radius: 1 });
    const lamp = y.doc.listObjects().find((o) => o.empty_display_type === 'SPHERE')!.id;
    y.doc.updateObject(lamp, { name: 'Lamp', collection: y.yard });
    const b = thingBox(new DeskScene(y.doc), lamp, { id: 's', frame_start: 1, frame_end: 24 })!;
    expect([b.min, b.max]).toEqual([
      [-1, 5, 10],
      [1, 7, 12],
    ]);
    y.ok('film.shots_from_script', {});
    const s = insertOf(y.doc);
    expect(s.subjects).toEqual([lamp]);
    const v = new DeskScene(y.doc).camera(s.camera!, s.frame_start)!;
    for (const z of [10, 12]) {
      const p = projectPoint(v, [0, 6, z]);
      expect(Math.abs(p.x)).toBeLessThan(0.5);
      expect(Math.abs(p.y)).toBeLessThan(1);
    }
    const reach = projectPoint(v, [0, 6, 12]).y - projectPoint(v, [0, 6, 10]).y;
    expect(reach).toBeGreaterThan(0.6);
  });

  it('is there for the lamp of a lighthouse, and goes along when its tower grows', () => {
    const { doc, ok } = filmEditor();
    const { collection: set } = ok('set.create', {
      kind: 'COAST',
      variant: 'LIGHTHOUSE_ISLAND',
      params: { tower: 14 },
    });
    const lamp = thingNamed(doc, 'the dark lamp', set)!;
    const at = (): Vec3 => {
      const m = doc.worldMatrix(lamp);
      return [m[12], m[13], m[14]];
    };
    expect(doc.getObject(lamp)!.type).toBe('EMPTY');
    const light = doc.listObjects().find((o) => o.type === 'LIGHT' && o.name.startsWith('Tower Light'))!;
    const was = at();
    expect(Math.hypot(...was.map((v, i) => v - doc.worldMatrix(light.id)[12 + i]))).toBeLessThan(0.01);
    // the camera place of the set that shows the top of the tower shows it
    const top = setCameraSpots(doc, set).find((s) => s.name === 'tower_top')!;
    const v = viewFromPose(top.pose.position, top.pose.target, top.pose.lens, 16 / 9);
    const p = projectPoint(v, was);
    expect(Math.hypot(p.x, p.y)).toBeLessThan(0.5);
    ok('set.update', { set, params: { tower: 20 } });
    expect(at()[2] - was[2]).toBeGreaterThan(5);
  });
});

describe('the place a scene opens on', () => {
  it('is the part of its set the heading names, else the whole of it', () => {
    const { doc, ok } = filmEditor();
    ok('film.script_set', {
      text: [
        'EXT. LIGHTHOUSE ISLAND - DAY\n\nThe sea lies calm.',
        'EXT. HOLLOW BEHIND THE TOWER - DAY\n\nTall grass, sheltered by the rock.',
        'EXT. LIGHTHOUSE ISLAND - PIER - DAY\n\nThe planks are wet.\n',
      ].join('\n\n'),
    });
    ok('film.script_breakdown', { apply: true });
    const { collection: set } = ok('set.create', { kind: 'COAST', variant: 'LIGHTHOUSE_ISLAND', scene: '1' });
    for (const number of ['2', '3']) ok('film.scene', { number, set });
    ok('film.shots_from_script', {});
    const spots = setCameraSpots(doc, set);
    const scene = new DeskScene(doc);
    const seenFrom = (number: string): string => {
      const s = getShots(doc).find((x) => doc.getShotFilm(x.id).scene === number)!;
      const at = scene.camera(s.camera!, s.frame_start)!.position;
      const off = (p: CameraSpot) => Math.hypot(...p.pose.position.map((v, i) => v - at[i]));
      return spots.reduce((a, b) => (off(b) < off(a) ? b : a)).name;
    };
    expect(seenFrom('1')).toBe('wide');
    expect(seenFrom('2')).toBe('over_hollow');
    expect(seenFrom('3')).toMatch(/pier/);
  });
});
