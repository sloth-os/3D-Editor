import { describe, expect, it } from 'vitest';
import {
  createFCurve,
  evaluateScene,
  FrameState,
  getShots,
  type Mat4,
  type SceneDoc,
  type Vec3,
} from '../src';
import { DeskScene, projectPoint } from '../src/desk/layout';
import { isTie } from '../src/desk/aboard';
import { aboardOf } from '../src/film/aboard';
import { whileStill } from '../src/eval/still';
import { apart, yardFilm, type Yard } from './film-yard-fixture';

/*
 * People and cameras on what goes somewhere (docs/film-editing.md, "On board"): a raft that is pulled along a quay, one
 * that rides the waves.
 */

const at = (m: Readonly<Mat4>): Vec3 => [m[12], m[13], m[14]];
const world = (doc: SceneDoc, id: string, frame: number): Mat4 => new FrameState(doc, frame).world(id)!;
const place = (doc: SceneDoc, id: string, frame: number): Vec3 => at(world(doc, id, frame));
/** Where something is on something else. */
const on = (doc: SceneDoc, id: string, under: string, frame: number): Vec3 => {
  const [m, p] = [world(doc, under, frame), place(doc, id, frame)];
  const d = p.map((v, i) => v - m[12 + i]);
  return [0, 4, 8].map((c) => {
    const l = Math.hypot(m[c], m[c + 1], m[c + 2]);
    return (d[0] * m[c] + d[1] * m[c + 1] + d[2] * m[c + 2]) / l;
  }) as Vec3;
};
const off = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(...a.map((v, i) => v - b[i]));

const slide = (doc: SceneDoc, id: string, path: string, index: number, keys: [number, number][]): void =>
  doc.setFCurve({
    ...createFCurve({ target_type: 'object', target_id: id, path, index }),
    keyframes: keys.map(([frame, value]) => ({ frame, value, interpolation: 'LINEAR' as const })),
  });

/** The yard with a quay (top at 0.5) and a raft beside it, whose deck is as high; it goes 6 m to −X and turns. */
function river(
  text: string,
  goes: (y: Yard, raft: string) => void = () => undefined,
  swings = false,
): Yard & { raft: string } {
  const y = yardFilm(text);
  y.box('Quay', [0, 4, 0.25], [12, 4, 0.5]);
  const raft = y.box('Raft', [0, 0.4, 0.4], [4, 3, 0.2]);
  const m = y.mark('deck', [0.5, 0.2, 0.5]);
  y.doc.setParent(m, raft, true);
  if (swings) y.ok('character.create', { preset: 'mira', name: 'Anna' });
  else y.actor('Anna');
  goes(y, raft);
  return { ...y, raft };
}

const frames = (doc: SceneDoc): [number, number] => {
  const s = getShots(doc);
  return [Math.min(...s.map((x) => x.frame_start)), Math.max(...s.map((x) => x.frame_end))];
};

const STANDS =
  'EXT. RIVER - DAY\n\nANNA stands on the deck.\n\nThe water is calm.\n\nShe looks at the quay.\n';

describe('things that lie still while something is worked out on them', () => {
  it('are where they are said to be, with what hangs from them, and nothing is written', () => {
    const y = river(STANDS, ({ doc }, raft) =>
      slide(doc, raft, 'location', 0, [
        [1, 0],
        [50, -6],
      ]),
    );
    const mark = y.id('Mark deck');
    const before = Buffer.from(y.doc.encodeState()).toString('base64');
    const built = y.doc.worldMatrix(y.raft);
    const seen = whileStill(y.doc, new Map([[y.raft, [{ at: built }]]]), () => {
      const desk = new DeskScene(y.doc);
      return [
        place(y.doc, mark, 50),
        at(desk.world(mark, 50)),
        desk.motionSpan(mark),
        at(evaluateScene(y.doc, 50).byId.get(mark)!.worldMatrix),
      ];
    });
    expect(seen).toEqual(
      [
        [0.5, 0.2, 0.5],
        [0.5, 0.2, 0.5],
        [Infinity, -Infinity],
        [0.5, 0.2, 0.5],
      ].map((v, i) => (i === 2 ? v : v.map((x) => expect.closeTo(x, 6)))),
    );
    expect(place(y.doc, mark, 50)[0]).toBeCloseTo(-5.5, 6);
    expect(at(new DeskScene(y.doc).world(mark, 50))[0]).toBeCloseTo(-5.5, 6);
    expect(at(evaluateScene(y.doc, 50).byId.get(mark)!.worldMatrix)[0]).toBeCloseTo(-5.5, 6);
    expect(Buffer.from(y.doc.encodeState()).toString('base64')).toBe(before);
  });
});

describe('people on something that goes somewhere', () => {
  it('go along with it, and turn with it', () => {
    const y = river(STANDS);
    y.ok('film.shots_from_script', { scene: '1' });
    const [from, to] = frames(y.doc);
    const anna = y.id('Anna');
    expect(y.doc.getObject(anna)!.constraints).toEqual([]);
    slide(y.doc, y.raft, 'location', 0, [
      [from, 0],
      [to, -6],
    ]);
    slide(y.doc, y.raft, 'rotation_euler', 2, [
      [from, 0],
      [to, 1],
    ]);
    const r = y.ok('film.stage', { scene: '1' }) as { places: { who: string; aboard?: string }[] };
    expect(r.places[0]).toMatchObject({ who: 'ANNA', aboard: 'Raft' });
    expect(y.doc.getObject(anna)!.constraints.map((c) => [c.name, c.target])).toEqual([
      ['Aboard Raft', y.raft],
    ]);
    const there = on(y.doc, anna, y.raft, from);
    for (const f of [from, (from + to) >> 1, to])
      expect(off(on(y.doc, anna, y.raft, f), there)).toBeLessThan(1e-4);
    expect(place(y.doc, anna, from)[0] - place(y.doc, anna, to)[0]).toBeGreaterThan(5);
    // the acting, too, is written on it
    y.ok('film.perform', { scene: '1' });
    expect(off(on(y.doc, anna, y.raft, to), there)).toBeLessThan(0.05);
    // staged and acted once more they are where they were
    const now = [from, to].map((f) => place(y.doc, anna, f));
    y.ok('film.stage', { scene: '1' });
    y.ok('film.perform', { scene: '1' });
    [from, to].forEach((f, i) => expect(off(place(y.doc, anna, f), now[i])).toBeLessThan(0.02));
  });

  it('are tied no longer when it stands still again, or they are taken off it', () => {
    const y = river(STANDS);
    y.ok('film.shots_from_script', { scene: '1' });
    const [from, to] = frames(y.doc);
    slide(y.doc, y.raft, 'location', 0, [
      [from, 0],
      [to, -6],
    ]);
    y.ok('film.stage', { scene: '1' });
    const anna = y.id('Anna');
    expect(y.doc.getObject(anna)!.constraints.some(isTie)).toBe(true);
    y.ok('film.stage', { scene: '1', places: [{ who: 'Anna', at: [0, 5, 0.5] }] });
    expect(y.doc.getObject(anna)!.constraints).toEqual([]);
    expect(y.doc.listFCurves(anna).filter((c) => c.path.includes('Aboard'))).toEqual([]);
    expect(off(place(y.doc, anna, to), [0, 5, 0.5])).toBeLessThan(0.02);
  });

  it('step off it onto the quay, and stay there', () => {
    const text = 'EXT. RIVER - DAY\n\nANNA stands on the deck.\n\nShe waits.\n\nShe walks to the bollard.\n';
    const y = river(text, (r) => r.mark('bollard', [0.5, 4.5, 0.5]));
    y.ok('film.shots_from_script', { scene: '1' });
    const [from, to] = frames(y.doc);
    // it comes in from the right and lies at the quay from a third of the scene on; then it goes off without her
    const lands = Math.round(from + 0.3 * (to - from));
    slide(y.doc, y.raft, 'location', 0, [
      [from, 5],
      [lands, 0],
      [to, 0],
      [to + 60, -8],
    ]);
    const r = y.ok('film.perform', { scene: '1' }) as { scenes: { not_acted: unknown[] }[] };
    expect(r.scenes[0].not_acted).toEqual([]);
    const anna = y.id('Anna');
    expect(place(y.doc, anna, from)[0]).toBeCloseTo(5.5, 1);
    expect(apart(place(y.doc, anna, to), [0.5, 4.5, 0.5])).toBeLessThan(0.6);
    const after = place(y.doc, anna, to + 60);
    expect(apart(after, place(y.doc, anna, to))).toBeLessThan(0.05);
    const [tie] = y.doc.listFCurves(anna).filter((c) => c.path.includes('Aboard'));
    expect(tie.keyframes.map((k) => k.value)).toEqual([1, 1, 0]);
  });

  it('are ashore once they have left it, also when their hair swings', { timeout: 60_000 }, () => {
    const text = 'EXT. RIVER - DAY\n\nANNA stands on the deck.\n\nShe waits.\n\nShe walks to the bollard.\n';
    const y = river(text, (r) => r.mark('bollard', [0.5, 4.5, 0.5]), true);
    y.ok('film.shots_from_script', { scene: '1' });
    const [from, to] = frames(y.doc);
    slide(y.doc, y.raft, 'location', 0, [
      [from, 5],
      [Math.round(from + 0.3 * (to - from)), 0],
      [to, 0],
      [to + 60, -8],
    ]);
    y.ok('film.perform', { scene: '1' });
    const anna = y.id('Anna');
    expect(y.doc.getObject(anna)!.nla_tracks!.some((t) => t.name === 'Follow-through')).toBe(true);
    const desk = new DeskScene(y.doc);
    expect(aboardOf(desk, anna, from)).toBe(y.raft);
    expect(aboardOf(desk, anna, to)).toBeNull();
  });

  it('stand on the waves with it', () => {
    const y = river(STANDS);
    y.ok('film.shots_from_script', { scene: '1' });
    const [from, to] = frames(y.doc);
    y.ok('fx.ocean_add', { kind: 'ROUGH', name: 'Sea', level: 0.3, floats: ['Raft'] });
    y.ok('film.stage', { scene: '1' });
    const anna = y.id('Anna');
    const heights: number[] = [];
    for (let f = from; f <= to; f += 6) {
      heights.push(place(y.doc, anna, f)[2]);
      expect(off(on(y.doc, anna, y.raft, f), on(y.doc, anna, y.raft, from))).toBeLessThan(1e-4);
      // and the desk sees it, too
      expect(off(at(new DeskScene(y.doc).world(y.raft, f)), place(y.doc, y.raft, f))).toBeLessThan(1e-6);
    }
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.1);
  });

  it('come along when it is set afloat after they were put on it', () => {
    const y = river(STANDS);
    y.ok('film.shots_from_script', { scene: '1' });
    y.ok('film.perform', { scene: '1' });
    const [from, to] = frames(y.doc);
    const anna = y.id('Anna');
    const there = place(y.doc, anna, from);
    y.ok('fx.ocean_add', { kind: 'ROUGH', name: 'Sea', level: 0.3 });
    y.ok('fx.float', { objects: ['Raft'] });
    expect(y.doc.getObject(anna)!.constraints.map((c) => c.name)).toEqual(['Aboard Raft']);
    const heights = Array.from(
      { length: 12 },
      (_, i) => place(y.doc, anna, from + ((to - from) * i) / 11)[2],
    );
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.1);
    y.ok('fx.float', { objects: ['Raft'], remove: true });
    expect(y.doc.getObject(anna)!.constraints.filter(isTie)).toEqual([]);
    expect(off(place(y.doc, anna, from), there)).toBeLessThan(1e-6);
  });

  it('hold what they take from it in their hand, and leave it lying on it', () => {
    const y = river(STANDS);
    y.ok('film.shots_from_script', { scene: '1' });
    const [from, to] = frames(y.doc);
    const anna = y.id('Anna');
    const [x, z] = [place(y.doc, anna, from), 0.62];
    const lamp = y.box('Lamp', [x[0] + 0.3, x[1] - 0.4, z], [0.12, 0.12, 0.24]);
    y.doc.setParent(lamp, y.raft, true);
    slide(y.doc, y.raft, 'location', 0, [
      [from, 0],
      [to + 40, -8],
    ]);
    y.ok('film.stage', { scene: '1' });
    const [grab, release] = [from + 20, to - 10];
    whileStill(y.doc, new Map([[y.raft, [{ at: y.doc.worldMatrix(y.raft) }]]]), () =>
      y.ok('desk.actor_hold', { actor: 'Anna', prop: 'Lamp', frame: grab, release_frame: release }),
    );
    const hand = (f: number) => at(new FrameState(y.doc, f).boneMatrix(anna, 'hand.R')!.matrix);
    const gap = off(hand(grab), place(y.doc, lamp, grab));
    for (const f of [grab, (grab + release) >> 1, release - 1])
      expect(Math.abs(off(hand(f), place(y.doc, lamp, f)) - gap)).toBeLessThan(0.01);
    const rests = on(y.doc, lamp, y.raft, release + 1);
    expect(off(on(y.doc, lamp, y.raft, to + 40), rests)).toBeLessThan(1e-3);
  });

  it('look to where things are once it has turned', () => {
    const text = 'EXT. RIVER - DAY\n\nANNA stands on the deck.\n\nShe turns to the tower.\n';
    const y = river(text, (r) => void r.box('Tower', [0, -14, 4], [1.5, 1.5, 8]));
    y.ok('film.shots_from_script', { scene: '1' });
    const [from, to] = frames(y.doc);
    // by half a turn, and all the time: the tower is behind her as she stands on it
    slide(y.doc, y.raft, 'rotation_euler', 2, [
      [from, Math.PI],
      [to, Math.PI],
    ]);
    y.ok('film.perform', { scene: '1' });
    const p = new DeskScene(y.doc).subject(y.id('Anna'), to)!;
    const way = [0 - p.feet[0], -14 - p.feet[1]];
    const l = Math.hypot(...way);
    expect((p.facing[0] * way[0] + p.facing[1] * way[1]) / l).toBeGreaterThan(0.75);
  });
});

describe('what carries everybody', () => {
  const acted = (turns: boolean) => {
    const y = river(
      'EXT. RIVER - DAY\n\nANNA stands on the deck.\n\nThe raft swings round towards the tower.\n',
    );
    y.ok('film.shots_from_script', { scene: '1' });
    const [from, to] = frames(y.doc);
    // it goes on all the time, or lies still once she has been seen on it
    slide(y.doc, y.raft, 'location', 0, [
      [from - 40, 0],
      [from, -3],
    ]);
    if (turns)
      slide(y.doc, y.raft, 'rotation_euler', 2, [
        [from, 0],
        [to, 1.2],
      ]);
    const r = y.ok('film.perform', { scene: '1' }) as {
      scenes: { acts: { does: string }[]; not_acted: { by: string }[] }[];
    };
    return r.scenes[0];
  };

  it('is not looked at by who is on it, and is seen to turn', () => {
    const r = acted(true);
    expect(r.acts.map((a) => a.does).join('; ')).not.toMatch(/raft/i);
    expect(r.not_acted).toEqual([]);
  });

  it('is told of when it does not do what the script says', () => {
    expect(acted(false).not_acted).toMatchObject([{ by: 'The raft swings round towards the tower.' }]);
  });
});

describe('cameras on something that goes somewhere', () => {
  const sailing = (text = STANDS): Yard & { raft: string; shot: string; from: number; to: number } => {
    const y = river(text);
    y.ok('film.shots_from_script', { scene: '1' });
    const [from, to] = frames(y.doc);
    slide(y.doc, y.raft, 'location', 0, [
      [from, 0],
      [to, -6],
    ]);
    y.ok('film.stage', { scene: '1' });
    return { ...y, shot: getShots(y.doc)[0].name, from, to };
  };
  const seen = (y: Yard, frame: number): Vec3 => {
    const shot = getShots(y.doc)[0];
    return new DeskScene(y.doc).camera(shot.camera!, frame)!.position;
  };

  it('go along when they are close to somebody who is on it, and see it go when they are far off', () => {
    const y = sailing();
    const [s] = getShots(y.doc);
    const near = y.ok('film.camera', { shot: y.shot, who: 'ANNA', framing: 'medium_close' }) as {
      aboard?: string;
      start: { eyes: number[] }[];
      end: { eyes: number[] }[];
    };
    expect(near.aboard).toBe('Raft');
    expect(Math.abs(near.start[0].eyes[0] - near.end[0].eyes[0])).toBeLessThan(0.02);
    expect(seen(y, s.frame_start)[0] - seen(y, s.frame_end)[0]).toBeGreaterThan(0.8);
    const far = y.ok('film.camera', { shot: y.shot, who: 'ANNA', framing: 'wide' }) as { aboard?: string };
    expect(far.aboard).toBeUndefined();
    expect(off(seen(y, s.frame_start), seen(y, s.frame_end))).toBeLessThan(1e-3);
    const left = y.ok('film.camera', { shot: y.shot, who: 'ANNA', framing: 'medium', aboard: null });
    expect(left).not.toHaveProperty('aboard');
    expect(off(seen(y, s.frame_start), seen(y, s.frame_end))).toBeLessThan(1e-3);
  });

  it('stand where they are told to on it, and keep that when only the lens or the move changes', () => {
    const y = sailing();
    const [s] = getShots(y.doc);
    y.ok('film.camera', { shot: y.shot, at: [1.5, -0.8, 1.6], look: 'ANNA', aboard: 'Raft' });
    const where = (f: number) => {
      const m = world(y.doc, y.raft, f);
      return seen(y, f).map((v, i) => v - m[12 + i]);
    };
    for (const f of [s.frame_start, s.frame_end])
      expect(where(f)).toEqual([1.5, -1.2, 1.2].map((v) => expect.closeTo(v, 3)));
    const r = y.ok('film.camera', { shot: y.shot, lens_mm: 60 }) as { aboard?: string };
    expect(r.aboard).toBe('Raft');
    for (const f of [s.frame_start, s.frame_end])
      expect(where(f)).toEqual([1.5, -1.2, 1.2].map((v) => expect.closeTo(v, 3)));
    // a move goes over the deck
    y.ok('film.camera', { shot: y.shot, move: 'push_in', amount: 0.5 });
    const [a, b] = [where(s.frame_start), where(s.frame_end)];
    expect(a).toEqual([1.5, -1.2, 1.2].map((v) => expect.closeTo(v, 3)));
    expect(off(a as Vec3, b as Vec3)).toBeGreaterThan(0.05);
    expect(off(a as Vec3, b as Vec3)).toBeLessThan(1.5);
    // and so does one of the desk
    y.ok('desk.camera_move', { shot: y.shot, move: 'dolly_left', amount: 0.3 });
    expect(where(s.frame_start)).toEqual([1.5, -1.2, 1.2].map((v) => expect.closeTo(v, 2)));
    y.no('film.camera', { shot: y.shot, aboard: 'Zeppelin' });
  });

  it('are taken along by the planner when they are close, or would lose who sails', () => {
    const y = sailing(
      'EXT. RIVER - DAY\n\nANNA stands on the deck.\n\nANNA\nThere it is, the old quay.\n\n' +
        'She smiles.\n\nANNA\nWe have come a long way, you and I.\n',
    );
    y.ok('film.shots_from_script', { scene: '1', replace: true });
    const desk = new DeskScene(y.doc);
    const people = getShots(y.doc).filter((s) => s.subjects.length && s.framing !== 'extreme_wide');
    expect(people.map((s) => s.framing)).toEqual(['medium', 'close_up']);
    for (const s of people) {
      const tie = y.doc.getObject(s.camera!)!.constraints.find(isTie);
      expect([s.name, tie?.target]).toEqual([s.name, y.raft]);
      const [a, b] = [s.frame_start, s.frame_end].map((f) => ({
        p: desk.subject(s.subjects[0], f)!,
        view: desk.camera(s.camera!, f)!,
      }));
      // she stays where she is in the picture, and the bank goes by
      const [x, z] = [a, b].map(({ p, view }) => projectPoint(view, p.eyes));
      expect(Math.abs(x.x - z.x)).toBeLessThan(0.05);
      expect(a.view.position[0] - b.view.position[0]).toBeGreaterThan(0.3);
    }
    // the desk solves them again as well as it did
    const at = (): Vec3[] => {
      const now = new DeskScene(y.doc);
      return people.flatMap((s) =>
        [s.frame_start, s.frame_end].map((f) => now.camera(s.camera!, f)!.position),
      );
    };
    const was = at();
    y.ok('desk.shot_solve', { shots: people.map((s) => s.name) });
    at().forEach((p, i) => expect(off(p, was[i])).toBeLessThan(0.6));
  });

  it('rock with a boat they are on, and keep level beside it', () => {
    const y = river(STANDS);
    y.ok('film.shots_from_script', { scene: '1' });
    y.ok('fx.ocean_add', { kind: 'STORM', name: 'Sea', level: 0.3, floats: ['Raft'] });
    y.ok('film.stage', { scene: '1' });
    const [s] = getShots(y.doc);
    const frames = Array.from(
      { length: 9 },
      (_, i) => s.frame_start + ((s.frame_end - s.frame_start) * i) / 8,
    );
    /** How far the horizon leans, at most, and how much the camera goes up and down. */
    const rocks = () => {
      const views = frames.map((f) =>
        new DeskScene(y.doc).camera(getShots(y.doc)[0].camera!, Math.round(f))!,
      );
      const heights = views.map((v) => v.position[2]);
      return {
        leans: Math.max(...views.map((v) => Math.abs(v.right[2]))),
        heaves: Math.max(...heights) - Math.min(...heights),
      };
    };
    const beside = y.ok('film.camera', { shot: s.name, who: 'ANNA', distance: 5, lens_mm: 50 }) as object;
    expect(beside).toMatchObject({ aboard: 'Raft' });
    const level = rocks();
    expect(level.leans).toBeLessThan(1e-4);
    expect(level.heaves).toBeGreaterThan(0.05);
    y.ok('film.camera', { shot: s.name, who: 'ANNA', distance: 0.9 });
    expect(rocks().leans).toBeGreaterThan(0.01);
  });
});
