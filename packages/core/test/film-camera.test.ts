import { describe, expect, it } from 'vitest';
import {
  DeskScene,
  aimAside,
  evaluateScene,
  framedStature,
  getShots,
  lineOfShot,
  projectPoint,
  setCameraSpots,
  viewFromPose,
  type LineOfAction,
  type SeenInShot,
  type ShotData,
  type Vec3,
} from '../src';
import { coverOf } from '../src/film/camera-place';
import { filmEditor } from './film-script-fixture';
import { yardFilm, type Yard } from './film-yard-fixture';

/*
 * The camera of a shot where a director says it is (film.camera): before somebody, at a place of the set, at a
 * point; what it looks at laid in the picture; the focus on it; and what it answers of the picture.
 */

const SCRIPT = `EXT. YARD - DAY

ANNA stands at the gate. BEN waits by the bench.

ANNA
Ben?
`;

function yard(): Yard & { shot: ShotData } {
  const y = yardFilm(SCRIPT);
  y.mark('Gate', [0, 0, 0]);
  y.mark('Bench', [2, 3, 0], 90);
  y.box('Post', [0, -1.2, 1], [0.12, 0.12, 2]);
  for (const name of ['Anna', 'Ben']) y.actor(name);
  y.ok('film.stage', {
    scene: '1',
    places: [
      { who: 'Anna', at: [0, 0, 0], facing: 0 },
      { who: 'Ben', at: [2, 3, 0], facing: 0 },
    ],
  });
  y.ok('film.shots_from_script', {});
  return { ...y, shot: getShots(y.doc)[0] };
}

const view = (y: Yard, name: string, at: 'frame_start' | 'frame_end' = 'frame_start') => {
  const s = getShots(y.doc).find((x) => x.name === name)!;
  return { s, v: new DeskScene(y.doc).camera(s.camera!, s[at])! };
};
const anna = (r: { start: SeenInShot[] }): SeenInShot => r.start.find((x) => x.name === 'Anna')!;

describe('aimAside', () => {
  it('turns a camera so that what it looks at lies where the picture wants it', () => {
    const from: Vec3 = [3, -4, 2];
    const aim: Vec3 = [0.5, 1, 1.4];
    for (const [x, y] of [
      [0, 0],
      [-0.4, 0.2],
      [0.66, -0.5],
    ] as const) {
      const v = viewFromPose(from, aimAside(from, aim, 35, 16 / 9, [x, y]), 35, 16 / 9);
      const p = projectPoint(v, aim);
      expect(p.x).toBeCloseTo(x, 3);
      expect(p.y).toBeCloseTo(y, 3);
    }
  });
});

describe('a camera that goes right through what it looks at', () => {
  it('still has a direction', () => {
    for (const from of [
      [0, -0.037, 1.6],
      [0, -0.001, 1.6],
      [0.01, 0.02, 1.58],
    ] as const) {
      const aim = aimAside([...from], [0, 0, 1.6], 35, 16 / 9, [-0.77, 0.34]);
      expect(aim.every(Number.isFinite)).toBe(true);
    }
  });
});

describe('near pictures', () => {
  it('have room for the head of a creature, which is half of it, and leave people as they are', () => {
    const y = yard();
    const made = (preset: string, x: number) => {
      const { character } = y.ok('character.create', { preset, location: [x, 9, 0] });
      return new DeskScene(y.doc).subject(character, 1)!;
    };
    const grum = made('grum', 0);
    for (const framing of ['close_up', 'medium_close', 'medium'] as const) {
      expect(framedStature(grum, framing)).toBeGreaterThan(1.2 * grum.stature);
      // as much of it is seen in a picture, the head at least
      expect(coverOf(grum, framing)).toBeGreaterThan(1.3 * (grum.head[2] - grum.eyes[2]));
    }
    expect(framedStature(grum, 'full')).toBe(grum.stature);
    const ben = made('ben', 2);
    for (const framing of ['close_up', 'medium_close', 'medium'] as const)
      expect(framedStature(ben, framing)).toBe(ben.stature);
  });
});

describe('film.camera', () => {
  it('stands before somebody as near as the framing asks for, and tells what the picture shows', () => {
    const y = yard();
    const shot = y.shot.name;
    const r = y.ok('film.camera', { shot, who: 'Anna', framing: 'medium_close', side_deg: 35, move: null });
    const { s, v } = view(y, shot);
    // she faces −Y: her left hand is at +X
    expect(v.position[0]).toBeGreaterThan(0.3);
    expect(v.position[1]).toBeLessThan(-0.5);
    const seen = anna(r);
    expect(seen.face_deg).toBeGreaterThan(20);
    expect(seen.face_deg).toBeLessThan(50);
    expect(Math.abs(seen.eyes[0])).toBeLessThan(0.15);
    // 0.85 m of a figure of 1.7 m
    expect(seen.size).toBeGreaterThan(1.7);
    expect(seen.size).toBeLessThan(2.3);
    expect(s).toMatchObject({ framing: 'medium_close', lens_mm: 50, angle: null, height: null });
    expect(s.subjects[0]).toBe(y.id('Anna'));
    // closer with the same lens
    const near = y.ok('film.camera', { shot, who: 'Anna', framing: 'close_up', side_deg: 35, lens_mm: 50 });
    expect(anna(near).size).toBeGreaterThan(1.6 * seen.size);
    // the distance itself: the picture is aimed at what it holds from there, her face or all of her
    const from = (distance: number, lens_mm: number) =>
      anna(y.ok('film.camera', { shot, who: 'Anna', distance, lens_mm, side_deg: 35, move: null }));
    expect(Math.abs(from(1.2, 60).eyes[1])).toBeLessThan(0.4);
    expect(view(y, shot).s.framing).toBe('close_up');
    const whole = from(5.5, 50);
    expect(view(y, shot).s.framing).toBe('full');
    expect(whole.eyes[1]).toBeGreaterThan(0.4);
    expect(whole.eyes[1]).toBeLessThan(0.95);
  });

  it('has the face of the one it is put before as high in the picture as it is asked to', () => {
    const y = yard();
    const shot = y.shot.name;
    const o = { shot, who: 'Anna', side_deg: 25, lens_mm: 50 };
    for (const how of [{ distance: 2 }, { framing: 'full' }, { framing: 'close_up' }])
      for (const at of [-0.2, 0.3]) {
        const { eyes } = anna(y.ok('film.camera', { ...o, ...how, x: 0.1, y: at }));
        expect(eyes[1]).toBeCloseTo(at, 1);
        expect(eyes[0]).toBeCloseTo(0.1, 1);
      }
    // without a height the picture is laid out as its framing wants it: the whole of her
    const { eyes } = anna(y.ok('film.camera', { ...o, framing: 'full', x: 0.1 }));
    expect(eyes[1]).toBeGreaterThan(0.5);
  });

  it('lays a face on a third of the picture, and says what stands before it', () => {
    const y = yard();
    const shot = y.shot.name;
    const r = y.ok('film.camera', { shot, at: [0, -5, 1.5], look: 'ANNA', x: -0.33, y: 0.3, lens_mm: 50 });
    const seen = anna(r);
    expect(seen.eyes[0]).toBeCloseTo(-0.33, 1);
    expect(seen.eyes[1]).toBeCloseTo(0.3, 1);
    expect(seen.hidden_by).toBe('Post');
    expect(r.at).toEqual([0, -5, 1.5]);
    const free = y.ok('film.camera', { shot, at: [1.5, -4, 1.5], look: 'Anna' });
    expect(anna(free).hidden_by).toBeUndefined();
  });

  it('goes along with somebody at the distance and with the picture it is asked for', () => {
    const y = yard();
    const { name: shot, frame_start, frame_end } = y.shot;
    // she walks 4 m towards −Y while the shot lasts
    y.ok('desk.actor_move', {
      actor: y.id('Anna'),
      points: [
        [0, 0, 0],
        [0, -4, 0],
      ],
      frame_start,
      frame_end,
    });
    const picture = (o: Record<string, unknown>) => {
      const r = y.ok('film.camera', { shot, look: 'Anna', x: -0.2, y: 0.3, lens_mm: 35, ...o });
      const far = (['frame_start', 'frame_end'] as const).map((at) => {
        const { s, v } = view(y, shot, at);
        const p = new DeskScene(y.doc).subject(y.id('Anna'), s[at])!;
        return Math.hypot(v.position[0] - p.feet[0], v.position[1] - p.feet[1]);
      });
      return { seen: [anna(r), r.end.find((x: SeenInShot) => x.name === 'Anna')!], far };
    };
    for (const move of ['tracking_follow', 'steadicam_walk']) {
      const { seen, far } = picture({ who: 'Anna', distance: 3, side_deg: 20, height: 1.4, move });
      for (const s of seen) {
        expect(Math.abs(s.eyes[0] + 0.2)).toBeLessThan(0.12);
        expect(Math.abs(s.eyes[1] - 0.3)).toBeLessThan(0.12);
      }
      for (const d of far) expect(Math.abs(d - 3)).toBeLessThan(0.35);
    }
    // from a place of its own it starts there, and still has her where the picture wants her
    const { seen } = picture({ at: [1.5, -5, 1.4], move: 'tracking_follow' });
    expect(view(y, shot).v.position.map((v) => +v.toFixed(2))).toEqual([1.5, -5, 1.4]);
    for (const s of seen) expect(Math.abs(s.eyes[0] + 0.2)).toBeLessThan(0.12);
  });

  it('has the picture of another shot, where that one ends', () => {
    const y = yard();
    const [a] = getShots(y.doc);
    y.ok('film.camera', { shot: a.name, who: 'Anna', framing: 'medium', side_deg: 30, lens_mm: 50 });
    const first = getShots(y.doc)[0];
    y.ok('desk.shot_add', { name: 'Later', frame_start: a.frame_end + 1, frame_end: a.frame_end + 40 });
    y.ok('film.camera', { shot: 'Later', as: a.name });
    const scene = new DeskScene(y.doc);
    const one = scene.camera(first.camera!, first.frame_end)!;
    const { s, v } = view(y, 'Later');
    for (let i = 0; i < 3; i++) {
      expect(v.position[i]).toBeCloseTo(one.position[i], 4);
      expect(v.forward[i]).toBeCloseTo(one.forward[i], 4);
    }
    expect(v.lens).toBeCloseTo(one.lens, 4);
    expect(s.camera).not.toBe(first.camera);
    expect(y.no('film.camera', { shot: 'Later', as: 'Later' })).toContain('another shot');
    expect(y.no('film.camera', { shot: 'Later', as: a.name, who: 'Anna' })).toContain('one place');
  });

  it('keeps the focus on somebody while the camera goes in, and lets it go', () => {
    const y = yard();
    const shot = y.shot.name;
    const o = { shot, at: [1, -4, 1.5], look: 'Anna', move: 'push_in', focus: 'Anna', f_stop: 1.8 };
    y.ok('film.camera', o);
    const cam = () => y.doc.getCamera(y.doc.getObject(view(y, shot).s.camera!)!.data!)!;
    expect(cam()).toMatchObject({ dof_use: true, dof_aperture_fstop: 1.8 });
    for (const at of ['frame_start', 'frame_end'] as const) {
      const { s, v } = view(y, shot, at);
      const eyes = new DeskScene(y.doc).subject(y.id('Anna'), s[at])!.eyes;
      const key = y.doc
        .listFCurves(cam().id)
        .find((c) => c.path === 'dof_focus_distance')!
        .keyframes.find((k) => k.frame === s[at])!;
      expect(key.value).toBeCloseTo(projectPoint(v, eyes).depth, 2);
    }
    y.ok('film.camera', { shot, focus: null });
    expect(cam().dof_use).toBe(false);
    expect(y.doc.listFCurves(cam().id).some((c) => c.path === 'dof_focus_distance')).toBe(false);
  });

  it('looks past what the shot is shown without, which people still do not walk through', () => {
    const y = yard();
    const shot = y.shot.name;
    const behind = { shot, at: [0, -5, 1.5], look: 'Anna' };
    expect(anna(y.ok('film.camera', behind)).hidden_by).toBe('Post');
    y.ok('film.shot', { shot, hide: ['the post'] });
    expect(anna(y.ok('film.camera', behind)).hidden_by).toBeUndefined();
    const { id, frame_start } = y.shot;
    const drawn = (of: string) =>
      evaluateScene(y.doc, frame_start, { noPhysics: true, shot: of }).byId.get(y.id('Post'))?.renderVisible;
    expect(drawn(id)).not.toBe(true);
    const scene = new DeskScene(y.doc);
    const post: Vec3 = [0, -1.2, 0.05];
    expect(scene.setSpace(frame_start)!.bodyIn(post, 1.6, 0.2)?.label).toBe('Post');
    expect(scene.viewSpace(frame_start)!.bodyIn(post, 1.6, 0.2)).toBeNull();
    // the other shots of the scene have it
    const other = getShots(y.doc).find((s) => s.id !== id);
    if (other) expect(drawn(other.id)).toBe(true);
    y.ok('film.shot', { shot, show: 'Post' });
    expect(y.doc.getShotFilm(id).objects).toEqual({});
    expect(anna(y.ok('film.camera', behind)).hidden_by).toBe('Post');
    // out of the whole scene, and back in one of its shots
    y.ok('film.scene', { number: '1', hide: 'Post' });
    expect(drawn(id)).not.toBe(true);
    y.ok('film.shot', { shot, show: 'Post' });
    expect(drawn(id)).toBe(true);
    expect(anna(y.ok('film.camera', behind)).hidden_by).toBe('Post');
    expect(y.no('film.shot', { shot, hide: 'Fountain' })).toMatch(/Nothing is called 'Fountain'/);
  });

  it('shows another place than the scene without its people, but for those it is of', () => {
    const y = yard();
    y.doc.addCollection({ name: 'Cellar' });
    const { id, name: shot, frame_start: frame } = y.shot;
    const cast = ['Anna', 'Ben'].map(y.id);
    const cup = y.box('Cup', [0, -0.3, 1], [0.1, 0.1, 0.1]);
    y.doc.updateObject(cup, { collection: y.doc.getObject(cast[1])!.collection, parent: cast[1] });
    const drawn = (): boolean[] => {
      const { byId } = evaluateScene(y.doc, frame, { noPhysics: true, shot: id });
      return [...cast, cup].map((x) => byId.get(x)?.renderVisible === true);
    };
    const change = (p: object) => y.ok('desk.shot_update', { shot, resolve: false, ...p });
    change({ subjects: ['Anna'], framing: 'medium' });
    expect(drawn()).toEqual([true, true, true]);
    y.ok('film.shot', { shot, sets: ['Cellar'] });
    expect(drawn()).toEqual([true, false, false]);
    expect(cast.map((x) => new DeskScene(y.doc).subject(x, frame)!.hidden)).toEqual([false, true]);
    // what she sees there: she is not in it herself
    change({ framing: 'pov', angle: 'pov' });
    expect(drawn()).toEqual([false, false, false]);
    y.ok('film.shot', { shot, sets: null });
    expect(drawn()).toEqual([true, true, true]);
  });

  it('counts nobody who belongs to a set it does not show: neither in its way nor against it', () => {
    const y = yard();
    const { name: shot, frame_start: frame } = y.shot;
    y.ok('film.camera', { shot, who: 'Anna', distance: 2.5, side_deg: 80, move: null });
    // a double right before her face, meant for a shot at sea
    const double = y.actor('Double');
    const { feet } = new DeskScene(y.doc).subject(y.id('Anna'), frame)!;
    const eye = view(y, shot).v.position;
    y.doc.updateObject(double, { location: [(feet[0] + eye[0]) / 2, (feet[1] + eye[1]) / 2, feet[2]] });
    const against = (): string[] =>
      y
        .ok('desk.check', {})
        .issues.filter((i: { message: string }) => i.message.includes('Double'))
        .map((i: { code: string }) => i.code);
    const seen = () =>
      y.ok('film.camera', { shot, lens_mm: 35 }).start.some((p: SeenInShot) => p.name === 'Double');
    expect(against()).toEqual(['absent_in_frame', 'occluded_subject']);
    const sea = y.doc.addCollection({ name: 'Sea' });
    y.doc.updateFilm({ sets: [...y.doc.getFilm().sets, sea] });
    y.ok('object.select', { objects: ['Double'] });
    y.ok('object.move_to_collection', { collection: 'Sea' });
    expect(new DeskScene(y.doc).hidden(double, frame)).toBe(true);
    expect(against()).toEqual([]);
    expect(seen()).toBe(false);
    // no line runs from her to somebody at sea, whichever side a camera there is on
    const cut = getShots(y.doc);
    const line: LineOfAction = { a: y.id('Anna'), b: double, side: 1 };
    const both = { ...cut.find((s) => s.name === shot)!, angle: null, subjects: [line.a, line.b] };
    expect(lineOfShot(new DeskScene(y.doc), line, cut, both)).toBeNull();
    // and back when the shot shows both places
    y.ok('film.shot', { shot, sets: ['Yard', 'Sea'] });
    expect(new DeskScene(y.doc).hidden(double, frame)).toBe(false);
    expect(against()).toContain('occluded_subject');
    expect(seen()).toBe(true);
    expect(lineOfShot(new DeskScene(y.doc), line, cut, both)).toBe(line);
  });

  it('changes only what is given where no place is', () => {
    const y = yard();
    const shot = y.shot.name;
    y.ok('film.camera', { shot, at: [1.5, -4, 1.5], look: 'Anna', lens_mm: 40, move: null });
    const was = view(y, shot).v;
    y.ok('film.camera', { shot, lens_mm: 85 });
    const now = view(y, shot).v;
    expect(now.position.map((c, i) => Math.abs(c - was.position[i])).every((d) => d < 1e-6)).toBe(true);
    expect(now.forward.map((c, i) => Math.abs(c - was.forward[i])).every((d) => d < 1e-5)).toBe(true);
    expect(now.lens).toBeCloseTo(85, 5);
  });

  it('goes the way it went when its picture is only shifted, or its lens changed', () => {
    const y = yard();
    const shot = y.shot.name;
    /** From where to where it goes, and by how much it turns and zooms on the way. */
    const way = () => {
      const [a, b] = (['frame_start', 'frame_end'] as const).map((at) => view(y, shot, at).v);
      const yaw = (v: typeof a) => Math.atan2(v.forward[0], v.forward[1]);
      return [...a.position, ...b.position, yaw(b) - yaw(a), b.forward[2] - a.forward[2], b.lens / a.lens];
    };
    for (const move of [
      'push_in',
      'orbit_left',
      'crane_up',
      'pan_right',
      'dolly_zoom',
      'handheld',
    ] as const) {
      const placed = { who: 'Anna', framing: 'medium_close', side_deg: 75, height: 1.4 };
      const stood = anna(y.ok('film.camera', { shot, ...placed, move, amount: 0.4 }) as never);
      const was = way();
      const shifted = anna(y.ok('film.camera', { shot, x: 0.15 }) as never);
      expect(shifted.eyes[0] - stood.eyes[0], move).toBeCloseTo(0.15, 1);
      y.ok('film.camera', { shot, lens_mm: 60 });
      const now = way();
      for (const [i, v] of now.entries()) expect(v, `${move} ${i}`).toBeCloseTo(was[i], 2);
      expect(view(y, shot).v.lens).toBeCloseTo(60, 5);
      expect(view(y, shot).s.move).toBe(move);
    }
  });

  it('is left alone by the acting, and refuses what makes no sense', () => {
    const y = yard();
    const shot = y.shot.name;
    y.ok('film.camera', { shot, at: [1.5, -4, 1.5], look: 'Anna' });
    y.ok('film.perform', { scene: '1' });
    expect(view(y, shot).v.position.map((c) => Math.round(c * 100) / 100)).toEqual([1.5, -4, 1.5]);
    const error = (params: object) => y.no('film.camera', { shot, ...params });
    expect(error({ at: [0, 0, 1], who: 'Anna' })).toMatch(/one place/);
    expect(error({ framing: 'close_up' })).toMatch(/give who/);
    expect(error({ who: 'Anna', framing: 'close_up', distance: 2 })).toMatch(/not both/);
    expect(error({ at: [3, -3, 1.5], look: 'Annna' })).toMatch(/Anna/);
    expect(error({ spot: 'wide' })).toMatch(/no camera places/);
  });

  it('takes the camera places of a set by name, and a camera of its own where it shared one', () => {
    const { doc, ok, no } = filmEditor();
    ok('film.script_set', {
      text: 'EXT. HARBOUR - DAY\n\nThe sea lies calm.\n\nEXT. HARBOUR - DAY\n\nGulls.\n',
    });
    ok('film.script_breakdown', { apply: true });
    const { collection: set } = ok('set.create', { kind: 'COAST', variant: 'HARBOUR', scene: '1' });
    ok('film.scene', { number: '2', set });
    ok('film.shots_from_script', {});
    const [a, b] = getShots(doc);
    ok('desk.shot_update', { shot: b.name, camera: a.camera, resolve: false });
    const spots = setCameraSpots(doc, set);
    const spot = spots.find((x) => x.name !== 'wide')!;
    const r = ok('film.camera', { shot: b.name, spot: spot.name, move: null });
    const [first, second] = getShots(doc);
    expect(second.camera).not.toBe(first.camera);
    spot.pose.position.forEach((c, i) => expect(r.at[i]).toBeCloseTo(c, 1));
    expect(no('film.camera', { shot: b.name, spot: 'nowhere' })).toMatch(/there are wide/);
  });
});
