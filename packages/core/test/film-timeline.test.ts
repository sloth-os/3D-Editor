import { describe, expect, it } from 'vitest';
import {
  SceneDoc,
  SceneEvaluator,
  defaultLook,
  defaultTransition,
  filmFade,
  filmFrameOfScene,
  filmPictureAt,
  filmShotAt,
  filmStrips,
  filmTimecode,
  filmTimeline,
  markerFilmFrame,
  newShotId,
  sceneFrameOf,
  setShots,
  shotLook,
  stripOpacity,
  stripStart,
  type ShotData,
  type TransitionData,
} from '../src';

/** Shot ids: 16 base62 characters, else the shot list gives the shots new ones. */
const S = [0, 1, 2].map((i) => `shot00000000000${i}`);

const doc3 = (
  frames: [number, number][] = [
    [1, 24],
    [101, 148],
    [201, 212],
  ],
  more: Partial<ShotData>[] = [],
) => {
  const doc = SceneDoc.create();
  setShots(
    doc,
    frames.map(([a, b], i) => ({ id: S[i], name: `Shot ${i}`, frame_start: a, frame_end: b, ...more[i] })),
  );
  return doc;
};
const dissolve = (length: number): TransitionData => ({ ...defaultTransition('DISSOLVE'), length });

describe('the film’s timeline', () => {
  it('puts the enabled shots one after the other, at the scene’s rate', () => {
    const doc = doc3(undefined, [{}, { enabled: false }]);
    const film = filmTimeline(doc);
    expect(film.fps).toBe(doc.getScene().fps);
    expect(film.shots.map((s) => [s.shot.id, s.index, s.start, s.length])).toEqual([
      [S[0], 0, 0, 24],
      [S[2], 1, 24, 12],
    ]);
    expect(film.length).toBe(36);
    expect(filmTimeline(SceneDoc.create())).toMatchObject({ shots: [], length: 0 });
  });

  it('finds the shot and the scene frame of every film frame, and back', () => {
    const film = filmTimeline(doc3());
    for (let f = 0; f < film.length; f++) {
      const p = filmPictureAt(film, f)!;
      expect(p.mix).toBeNull();
      expect(filmFrameOfScene(film, p.view!.sceneFrame)).toBe(f);
    }
    expect(filmShotAt(film, 23)!.shot.id).toBe(S[0]);
    expect(filmShotAt(film, 24)!.shot.id).toBe(S[1]);
    expect(filmShotAt(film, 23.99)!.shot.id).toBe(S[0]);
    expect(filmShotAt(film, -1)).toBeNull();
    expect(filmShotAt(film, film.length)).toBeNull();
    expect(filmFrameOfScene(film, 60)).toBeNull();
    expect(sceneFrameOf(film.shots[1], 20)).toBe(97);
  });

  it('mixes two shots around a cut without changing the film’s length', () => {
    const doc = doc3();
    const length = filmTimeline(doc).length;
    doc.updateShotFilm(S[1], { transition: dissolve(8) });
    const film = filmTimeline(doc);
    expect(film.length).toBe(length);
    const mixed = Array.from({ length: film.length }, (_, f) => filmPictureAt(film, f)!)
      .map((p, f) => ({ f, p }))
      .filter((x) => x.p.mix);
    expect(mixed.map((x) => x.f)).toEqual([20, 21, 22, 23, 24, 25, 26, 27]);
    const ts = mixed.map((x) => x.p.mix!.t);
    expect(ts[0]).toBeCloseTo(1 / 16);
    expect(ts[7]).toBeCloseTo(15 / 16);
    // the outgoing shot goes on into its handle, the incoming one starts before its first frame
    expect(mixed[7].p).toMatchObject({ view: { sceneFrame: 28 }, mix: { to: { sceneFrame: 104 } } });
    expect(mixed[0].p).toMatchObject({ view: { sceneFrame: 21 }, mix: { to: { sceneFrame: 97 } } });
    // an odd length: its middle frame lies in the middle
    doc.updateShotFilm(S[1], { transition: dissolve(5) });
    const odd = filmTimeline(doc);
    const t = Array.from({ length: odd.length }, (_, f) => filmPictureAt(odd, f)!.mix?.t).filter(Boolean);
    expect(t.map((x) => Math.round(x! * 100) / 100)).toEqual([0.1, 0.3, 0.5, 0.7, 0.9]);
  });

  it('never shows the marks of another shot in a transition: a shot without handles holds its last frame', () => {
    // shots end to end in the scene, as staged ones are: nothing is free between them
    const doc = doc3([
      [1, 24],
      [25, 48],
      [60, 80],
    ]);
    doc.updateShotFilm(S[1], { transition: dissolve(8) });
    doc.updateShotFilm(S[2], { transition: dissolve(40) });
    const film = filmTimeline(doc);
    expect(film.shots.map((s) => s.free)).toEqual([
      [1, 24],
      [25, 59],
      [49, Infinity],
    ]);
    const at = (f: number) => {
      const p = filmPictureAt(film, f)!;
      return [p.view!.sceneFrame, p.mix?.to?.sceneFrame ?? null];
    };
    expect(at(20)).toEqual([21, 25]);
    expect(at(23)).toEqual([24, 25]);
    expect(at(26)).toEqual([24, 27]);
    // the third shot has 11 free frames before it, then waits on the first of them
    expect(at(47)).toEqual([48, 59]);
    expect(at(35)).toEqual([36, 49]);
  });

  it('counts pre-roll as the shot’s own, and lets a continuous action run on', () => {
    const range = (more: Partial<ShotData>[]) =>
      filmTimeline(
        doc3(
          [
            [1, 24],
            [31, 48],
            [49, 60],
          ],
          more,
        ),
      ).shots.map((s) => s.free);
    expect(range([{}, { pre_roll: 4 }, {}])).toEqual([
      [1, 26],
      [25, 48],
      [49, Infinity],
    ]);
    expect(range([{}, {}, { continuity: 'continuous' }])).toEqual([
      [1, 30],
      [25, Infinity],
      [25, Infinity],
    ]);
    // two cameras on one action: neither ends the other's
    const film = filmTimeline(
      doc3([
        [1, 40],
        [20, 60],
        [70, 80],
      ]),
    );
    expect(film.shots.map((s) => s.free)).toEqual([
      [1, 69],
      [1, 69],
      [61, Infinity],
    ]);
  });

  it('leaves room between shots, and goes through nothing across it', () => {
    const doc = doc3();
    doc.updateShotFilm(S[0], { gap: 5, transition: dissolve(4) });
    doc.updateShotFilm(S[1], { gap: 10, transition: { ...defaultTransition('IRIS'), length: 8 } });
    doc.updateFilm({ tail: 30, fade_in: 3, fade_out: 3 });
    const film = filmTimeline(doc);
    expect(film.shots.map((s) => [s.gap, s.start, s.length])).toEqual([
      [5, 5, 24],
      [10, 39, 48],
      [0, 87, 12],
    ]);
    expect([film.length, film.tail]).toEqual([129, 30]);
    const shown = (f: number) => {
      const p = filmPictureAt(film, f)!;
      return [p.view?.sceneFrame ?? null, p.mix ? [p.mix.to?.sceneFrame ?? null, p.mix.t] : null];
    };
    expect(shown(0)).toEqual([null, null]);
    expect(filmShotAt(film, 4)).toBeNull();
    // the first shot comes out of nothing in half the transition's frames
    expect(shown(5)).toEqual([null, [1, 0.25]]);
    expect(shown(6)).toEqual([null, [2, 0.75]]);
    expect(shown(7)).toEqual([3, null]);
    // it closes before the gap, the next opens after it
    expect(shown(24)).toEqual([20, null]);
    expect(shown(25)).toEqual([21, [null, 0.125]]);
    expect(shown(28)).toEqual([24, [null, 0.875]]);
    expect(shown(29)).toEqual([null, null]);
    expect(shown(38)).toEqual([null, null]);
    expect(shown(39)).toEqual([null, [101, 0.125]]);
    expect(shown(43)).toEqual([105, null]);
    // the tail: nothing but strips
    expect(shown(98)).toEqual([212, null]);
    expect(shown(99)).toEqual([null, null]);
    expect(filmPictureAt(film, 128)).toEqual({ view: null, mix: null });
    expect(filmPictureAt(film, 129)).toBeNull();
    // the film's own fades belong to the picture of the shots
    const fades = doc.getFilm();
    expect([4, 5, 6, 7, 8].map((f) => filmFade(film, fades, f))).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect([95, 96, 97, 98, 99].map((f) => filmFade(film, fades, f))).toEqual([1, 0.75, 0.5, 0.25, 0]);
  });

  it('runs shots slower and faster than the scene, and holds their last frame', () => {
    const doc = doc3();
    doc.updateShotFilm(S[0], { speed: 0.5 });
    doc.updateShotFilm(S[1], { speed: 2, hold: 6 });
    const film = filmTimeline(doc);
    expect(film.shots.map((s) => [s.start, s.length, s.speed, s.hold])).toEqual([
      [0, 48, 0.5, 0],
      [48, 30, 2, 6],
      [78, 12, 1, 0],
    ]);
    const at = (f: number) => filmPictureAt(film, f)!.view!.sceneFrame;
    expect([at(0), at(1), at(47)]).toEqual([1, 1.5, 24.5]);
    expect([at(48), at(49), at(71), at(72), at(77)]).toEqual([101, 103, 147, 148, 148]);
    expect(filmFrameOfScene(film, 2)).toBe(2);
    expect(filmFrameOfScene(film, 105)).toBe(50);
    for (const f of [101, 124, 148]) expect(filmFrameOfScene(film, f)!).toBeLessThan(78);
    // next to another shot, slow motion does not run into its frames
    const tight = doc3([
      [1, 24],
      [25, 48],
    ]);
    tight.updateShotFilm(S[0], { speed: 0.5 });
    const t = filmTimeline(tight);
    expect(filmPictureAt(t, 47)!.view!.sceneFrame).toBe(24);
    // values out of range are read as the nearest that makes sense
    tight.updateShotFilm(S[0], { speed: 0, gap: -4, hold: Number.NaN });
    expect(filmTimeline(tight).shots[0]).toMatchObject({ speed: 1, gap: 0, hold: 0, start: 0, length: 24 });
  });

  it('ends a shot by itself, before a gap, a cut and the end of the film', () => {
    const doc = doc3();
    const out = (length: number) => ({ ...defaultTransition('IRIS'), length });
    doc.updateShotFilm(S[0], { transition_out: out(6) });
    doc.updateShotFilm(S[1], { gap: 10, transition: dissolve(8), transition_out: out(4) });
    doc.updateShotFilm(S[2], { transition: null, transition_out: out(400) });
    doc.updateFilm({ tail: 0, fade_in: 0, fade_out: 3 });
    const film = filmTimeline(doc);
    const [a, b, c] = film.shots;
    const t = (f: number) => filmPictureAt(film, f)!.mix?.t ?? null;
    const [end, cut] = [a.start + a.length, b.start + b.length];
    // all of it is the shot's own, also where the next one comes out of the gap
    expect([a.ending!.length, t(end - 7), t(end - 6), t(end - 1)]).toEqual([6, null, 0.5 / 6, 5.5 / 6]);
    expect(filmPictureAt(film, end - 1)!.mix!.to).toBeNull();
    expect(t(b.start)).toBe(0.125);
    // before a cut its last frame is the closed one
    expect([cut - 5, cut - 4, cut - 1].map(t)).toEqual([null, 0.25, 1]);
    // the film's own fade gives way to it, and it is no longer than the shot
    expect([c.ending!.length, t(film.length - 1)]).toEqual([c.length, 1]);
    expect(filmFade(film, doc.getFilm(), film.length - 1)).toBe(1);
    // a transition over the cut goes before it
    doc.updateShotFilm(S[2], { transition: dissolve(4) });
    expect(filmTimeline(doc).shots.map((s) => s.ending?.length ?? null)).toEqual([6, null, c.length - 2]);
  });

  it('shortens transitions to what the shots around them have', () => {
    const doc = doc3([
      [1, 24],
      [101, 106],
      [201, 224],
    ]);
    doc.updateShotFilm(S[0], { transition: dissolve(10) });
    doc.updateShotFilm(S[1], { transition: dissolve(40) });
    doc.updateShotFilm(S[2], { transition: dissolve(10) });
    const film = filmTimeline(doc);
    // the middle shot holds half of both
    expect(film.shots[0].transition!.length).toBe(10);
    const [a, b] = [film.shots[1].transition, film.shots[2].transition];
    expect(a!.length).toBe(12);
    expect(((a?.length ?? 0) + (b?.length ?? 0)) / 2).toBeLessThanOrEqual(6);
    for (let f = 0; f < film.length; f++) expect(filmPictureAt(film, f)).not.toBeNull();
  });

  it('keeps strips with their shot, and drops those of shots the film does not show', () => {
    const doc = doc3();
    const snd = doc.addSound({ name: 'Bell', duration: 2 });
    const a = doc.addStrip({ type: 'TITLE', shot: S[1], frame_start: 6, frame_length: 20, channel: 3 });
    const b = doc.addStrip({
      type: 'SOUND',
      sound: snd,
      frame_start: -5,
      offset: 0.5,
      speed: 1.5,
      channel: 1,
    });
    const c = doc.addStrip({ type: 'SOUND', sound: snd, frame_start: 0, loop: true, channel: 1 });
    doc.addStrip({ type: 'COLOR', shot: 'gone', frame_length: 5 });
    doc.addStrip({ type: 'COLOR', frame_length: 5, mute: true });
    const film = filmTimeline(doc);
    const list = filmStrips(doc, film);
    expect(list.map((x) => [x.strip.id, x.start])).toEqual([
      [b, -5],
      [c, 0],
      [a, 30],
    ]);
    expect(list[0].length).toBeCloseTo((1.5 / 1.5) * film.fps);
    expect(list[1].length).toBe(Infinity);
    // the shot moves: its title goes along
    setShots(doc, [...doc.getScene().shots!].slice(1));
    expect(stripStart(filmTimeline(doc), doc.getStrip(a)!)).toBe(6);
    expect(filmStrips(doc, film, { muted: true })).toHaveLength(4);
  });

  it('fades strips without losing a frame at either end', () => {
    const doc = doc3();
    const id = doc.addStrip({
      type: 'TITLE',
      frame_start: 10,
      frame_length: 10,
      fade_in: 3,
      fade_out: 3,
      opacity: 0.8,
    });
    const s = filmStrips(doc).find((x) => x.strip.id === id)!;
    const v = Array.from({ length: 12 }, (_, i) => stripOpacity(s, 9 + i) / 0.8);
    expect(v[0]).toBe(0);
    expect(v[11]).toBe(0);
    expect(v.slice(1, 4).map((x) => +x.toFixed(4))).toEqual([0.25, 0.5, 0.75]);
    expect(v.slice(8, 11).map((x) => +x.toFixed(4))).toEqual([0.75, 0.5, 0.25]);
    expect(v[5]).toBe(1);
  });

  it('puts markers of the scene where the film shows them, and writes timecode', () => {
    const film = filmTimeline(doc3());
    expect(markerFilmFrame(film, { space: 'SCENE', frame: 105 })).toBe(28);
    expect(markerFilmFrame(film, { space: 'SCENE', frame: 60 })).toBeNull();
    expect(markerFilmFrame(film, { space: 'FILM', frame: 60 })).toBe(60);
    expect(filmTimecode(24 * 3661 + 5, 24)).toBe('01:01:01:05');
    expect(newShotId()).not.toBe(newShotId());
  });
});

describe('what a shot shows of the scene', () => {
  const sets = () => {
    const doc = doc3();
    const mill = doc.addCollection({ name: 'Mill' });
    const barn = doc.addCollection({ name: 'Barn' });
    const loft = doc.addCollection({ name: 'Loft', parent: barn });
    const cube = doc.listObjects().find((o) => o.type === 'MESH')!;
    const inMill = doc.addObject({ ...cube, id: undefined as never, name: 'In mill', collection: mill });
    const inLoft = doc.addObject({ ...cube, id: undefined as never, name: 'In loft', collection: loft });
    const lamp = doc.listObjects().find((o) => o.type === 'LIGHT')!.id;
    doc.updateFilm({ sets: [mill, barn] });
    return { doc, mill, barn, cube: cube.id, inMill, inLoft, lamp };
  };
  const seen = (doc: SceneDoc, shot?: string) => {
    const s = new SceneEvaluator(doc).evaluate(1, { shot, forRender: true });
    return { s, visible: (id: string) => s.byId.get(id)!.renderVisible };
  };

  it('plays only in its sets, with everything outside of sets there too', () => {
    const { doc, mill, barn, cube, inMill, inLoft } = sets();
    let v = seen(doc, S[0]).visible;
    expect([cube, inMill, inLoft].map(v)).toEqual([true, true, true]);
    doc.updateShotFilm(S[0], { sets: [mill] });
    v = seen(doc, S[0]).visible;
    expect([cube, inMill, inLoft].map(v)).toEqual([true, true, false]);
    // other shots and the scene itself are as they were
    expect([cube, inMill, inLoft].map(seen(doc, S[1]).visible)).toEqual([true, true, true]);
    expect([cube, inMill, inLoft].map(seen(doc).visible)).toEqual([true, true, true]);
    // by the set of its script scene, unless the shot names its own
    doc.updateFilm({ scenes: { '2': { set: barn } } as never });
    doc.updateShotFilm(S[1], { scene: '2' });
    expect([cube, inMill, inLoft].map(seen(doc, S[1]).visible)).toEqual([true, false, true]);
    doc.updateShotFilm(S[1], { sets: [] });
    expect([cube, inMill, inLoft].map(seen(doc, S[1]).visible)).toEqual([true, false, false]);
  });

  it('has its own light and world, over those of its scene', () => {
    const { doc, lamp } = sets();
    const energy = seen(doc).s.byId.get(lamp)!.light!.energy;
    const strength = doc.getWorld().strength;
    doc.updateFilm({
      scenes: {
        '1': { lights: { [lamp]: { gain: 0.5, color: [1, 0, 0] } }, world: { strength: 0.2 } },
      } as never,
    });
    doc.updateShotFilm(S[0], { scene: '1' });
    let s = seen(doc, S[0]).s;
    expect(s.byId.get(lamp)!.light).toMatchObject({ energy: energy / 2, color: [1, 0, 0] });
    expect(s.world.strength).toBe(0.2);
    doc.updateShotFilm(S[0], { lights: { [lamp]: { gain: 2 } }, world: { strength: 3 } });
    s = seen(doc, S[0]).s;
    expect(s.byId.get(lamp)!.light).toMatchObject({ energy: energy * 2, color: [1, 0, 0] });
    expect(s.world.strength).toBe(3);
    doc.updateShotFilm(S[0], { lights: { [lamp]: { mute: true } } });
    expect(seen(doc, S[0]).visible(lamp)).toBe(false);
    // nothing of it is written into the scene
    expect(seen(doc).s.byId.get(lamp)!.light!.energy).toBe(energy);
    expect(doc.getWorld().strength).toBe(strength);
  });

  it('has the look of the film, changed by its scene, then by itself', () => {
    const { doc } = sets();
    doc.updateFilm({
      look: { ...defaultLook(), exposure: 1, bloom: 0.2, grain: 0.1 },
      scenes: { '1': { look: { bloom: 0.5, grain: 0.3 } } } as never,
    });
    doc.updateShotFilm(S[0], { scene: '1', look: { grain: 0 } });
    expect(shotLook(doc.getFilm(), doc.getShotFilm(S[0]))).toMatchObject({
      exposure: 1,
      bloom: 0.5,
      grain: 0,
    });
    expect(shotLook(doc.getFilm(), null)).toMatchObject({ exposure: 1, bloom: 0.2, grain: 0.1 });
  });
});
