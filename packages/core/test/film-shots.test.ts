import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  COVERAGE_STYLES,
  DeskScene,
  READ_SECONDS,
  SceneDoc,
  filmBreakdown,
  filmTimeline,
  getShots,
  parseFountain,
  planCoverage,
  projectPoint,
  scriptScenes,
  type CoverageShot,
} from '../src';
import { HARBOUR, filmEditor, harbourFilm, undoManager } from './film-script-fixture';

const plan = (o: Parameters<typeof planCoverage>[1] = {}): CoverageShot[][] => {
  const all = scriptScenes(parseFountain(HARBOUR));
  return all.map((s, i) => planCoverage(s, { ...o, before: all[i - 1] ?? null, last: i === all.length - 1 }));
};
const shape = (doc: SceneDoc) =>
  getShots(doc).map(({ id: _i, camera, subjects: _s, ...s }) => ({ ...s, camera: !!camera }));

describe('the plan of a scene', () => {
  it('is the same every time, whatever was planned before', () => {
    const a = plan();
    plan({ style: 'DYNAMIC' });
    expect(plan()).toEqual(a);
  });

  it('establishes the place, says every line once and whole, and lets the eye read each shot', () => {
    for (const style of COVERAGE_STYLES) {
      const scenes = scriptScenes(parseFountain(HARBOUR));
      plan({ style }).forEach((shots, i) => {
        expect(shots[0].purpose).toBe('ESTABLISH');
        for (const l of scenes[i].lines) {
          const parts = shots.flatMap((s) => s.lines.filter((x) => x.line === l.index));
          const heard = parts.reduce((n, x) => n + x.length, 0);
          expect(heard).toBeGreaterThan(l.seconds * 0.98);
          expect(parts.map((x) => x.text).join(' ')).toContain(l.text.split(' ')[0]);
        }
        for (const s of shots) {
          expect(s.seconds).toBeGreaterThanOrEqual(READ_SECONDS[s.framing] * 0.45);
          for (const l of s.lines) expect(l.at + l.length).toBeLessThanOrEqual(s.seconds + 1e-6);
        }
      });
    }
  });

  it('never shows the same people twice after another in one size from one side', () => {
    for (const style of COVERAGE_STYLES)
      for (const shots of plan({ style }))
        for (let i = 1; i < shots.length; i++) {
          const [a, b] = [shots[i - 1], shots[i]];
          const same =
            a.framing === b.framing &&
            a.angle === b.angle &&
            a.height === b.height &&
            a.what === b.what &&
            a.who.join() === b.who.join();
          expect(same, `${style} ${i}: ${b.framing} ${b.who.join()} ${b.text}`).toBe(false);
        }
  });

  it('cuts as its style does', () => {
    const count = (o: object) => plan(o).flat().length;
    const seconds = (o: object) =>
      plan(o)
        .flat()
        .reduce((n, s) => n + s.seconds, 0);
    expect(count({ style: 'LYRICAL' })).toBeLessThan(count({ style: 'CLASSIC' }));
    expect(count({ style: 'DYNAMIC' })).toBeGreaterThan(count({ style: 'CLASSIC' }));
    const mean = (style: string) => seconds({ style }) / count({ style });
    expect(mean('LYRICAL')).toBeGreaterThan(mean('DYNAMIC') * 1.5);
    expect(seconds({ pace: 2 })).toBeLessThan(seconds({ pace: 1 }));
  });
});

describe('film.shots_from_script', () => {
  it('makes shots that play a scene through, with cameras that see whom they show', () => {
    const { doc, ok } = harbourFilm();
    const r = ok('film.shots_from_script', { scene: '1' });
    const shots = getShots(doc);
    expect(r.made).toBe(shots.length);
    expect(shots.map((s) => s.name).slice(0, 3)).toEqual(['1-010', '1-020', '1-030']);
    for (let i = 1; i < shots.length; i++) expect(shots[i].frame_start).toBe(shots[i - 1].frame_end + 1);
    expect(filmTimeline(doc).length).toBe(shots.reduce((n, s) => n + s.frame_end - s.frame_start + 1, 0));
    expect(doc.getScene().frame_end).toBeGreaterThanOrEqual(shots[shots.length - 1].frame_end);

    const scene = new DeskScene(doc);
    let seen = 0;
    for (const s of shots) {
      if (!s.camera) continue;
      const view = scene.camera(s.camera, s.frame_start)!;
      const plan = doc.getShotFilm(s.id).plan!;
      if (plan.purpose === 'POV') continue;
      // over a shoulder the far one is the picture; of a thing, the thing
      const id = s.subjects[s.framing === 'over_shoulder' || s.angle === 'over_shoulder' ? 1 : 0];
      const who = scene.isActor(id) ? scene.subject(id, s.frame_start)!.eyes : null;
      const b = scene.bounds(id, s.frame_start);
      const p = projectPoint(view, who ?? ([0, 1, 2].map((k) => (b.min[k] + b.max[k]) / 2) as never));
      expect(p.depth, s.name).toBeGreaterThan(0);
      expect(Math.abs(p.x), s.name).toBeLessThan(0.95);
      expect(Math.abs(p.y), s.name).toBeLessThan(0.98);
      seen++;
    }
    expect(seen).toBeGreaterThan(10);
  });

  it('keeps every camera on one side of the two who talk', () => {
    const { doc, ok, mila, otto } = harbourFilm();
    ok('film.shots_from_script', {});
    const scene = new DeskScene(doc);
    for (const s of getShots(doc)) {
      const both = s.camera && s.subjects.includes(mila) && s.subjects.includes(otto);
      if (!both || doc.getShotFilm(s.id).plan!.purpose === 'POV') continue;
      const view = scene.camera(s.camera!, s.frame_start)!;
      const x = (id: string) => projectPoint(view, scene.subject(id, s.frame_start)!.eyes).x;
      expect(x(mila), s.name).toBeLessThan(x(otto));
    }
    expect(ok('film.check', { min_severity: 'error' }).findings).toEqual([]);
  });

  it('frames things whole', () => {
    const { doc, ok } = harbourFilm();
    ok('film.shots_from_script', {});
    const scene = new DeskScene(doc);
    const inserts = getShots(doc).filter((s) => s.camera && doc.getShotFilm(s.id).plan!.purpose === 'INSERT');
    expect(inserts.length).toBeGreaterThan(1);
    for (const s of inserts) {
      const view = scene.camera(s.camera!, s.frame_start)!;
      const b = scene.bounds(s.subjects[0], s.frame_start);
      let [wide, high] = [0, 0];
      for (let k = 0; k < 8; k++) {
        const p = projectPoint(view, [0, 1, 2].map((a) => (k & (1 << a) ? b.max[a] : b.min[a])) as never);
        wide = Math.max(wide, Math.abs(p.x));
        high = Math.max(high, Math.abs(p.y));
      }
      expect(wide, s.name).toBeLessThan(1);
      expect(high, s.name).toBeLessThan(1);
      expect(Math.max(wide, high), s.name).toBeGreaterThan(0.35);
    }
  });

  it('plans what has no actor or object, and gives it a camera when it is called again', () => {
    const e = filmEditor();
    e.ok('film.script_set', { text: HARBOUR });
    const r = e.ok('film.shots_from_script', { scene: '1' });
    expect(r.with_camera).toBe(0);
    expect(e.reports.join()).toMatch(/planned without a camera/);
    const planned = getShots(e.doc);
    expect(planned.every((s) => !s.camera && s.notes)).toBe(true);
    e.ok('desk.actor_add', { kind: 'child', name: 'Mila', location: [-0.5, 0, 0], facing_deg: 90 });
    e.ok('desk.actor_add', { kind: 'man', name: 'Otto', location: [0.6, 0, 0], facing_deg: -90 });
    const again = e.ok('film.shots_from_script', { scene: '1' });
    expect(again.made).toBe(0);
    expect(again.with_camera).toBeGreaterThan(8);
    expect(getShots(e.doc).map((s) => s.id)).toEqual(planned.map((s) => s.id));
  });

  it('never touches shots that have a camera, unless they are to be replaced', () => {
    const { doc, ok } = harbourFilm();
    ok('film.shots_from_script', { scene: ['1', '2'] });
    const before = Y.encodeStateAsUpdate(doc.ydoc);
    const ids = getShots(doc).map((s) => s.id);
    const cameras = doc.listObjects().filter((o) => o.type === 'CAMERA').length;
    ok('film.shots_from_script', { scene: ['1', '2'], cameras: 'NONE' });
    expect(Y.encodeStateAsUpdate(doc.ydoc)).toEqual(before);

    const [first] = getShots(doc);
    const title = ok('film.title', { preset: 'OPENING', shot: first.name }).strip;
    const start = Object.fromEntries(getShots(doc).map((s) => [s.name, s.frame_start]));
    const r = ok('film.shots_from_script', { scene: '1', replace: true });
    expect(r.removed).toBeGreaterThan(5);
    const now = getShots(doc);
    // the shots of scene 2 stay, those of scene 1 are others at the same place, with no camera left over
    expect(now.filter((s) => ids.includes(s.id)).every((s) => s.name.startsWith('2-'))).toBe(true);
    expect(now[0]).toMatchObject({ name: '1-010', frame_start: start['1-010'] });
    expect(doc.listObjects().filter((o) => o.type === 'CAMERA')).toHaveLength(cameras);
    // the title of the film is on its first picture again, and nothing hangs on a shot that is gone
    expect(doc.getStrip(title)).toMatchObject({ shot: now[0].id });
    expect(doc.listStrips().filter((s) => s.shot && !now.some((x) => x.id === s.shot))).toEqual([]);
  });

  it('places the cameras anew after the actors moved, with AGAIN', () => {
    const { doc, ok, mila } = harbourFilm();
    ok('film.shots_from_script', { scene: '1' });
    const cameras = doc.listObjects().filter((o) => o.type === 'CAMERA').length;
    const single = getShots(doc).find(
      (s) => s.camera && s.subjects.join() === mila && doc.getShotFilm(s.id).plan!.purpose !== 'POV',
    )!;
    const eye = () => new DeskScene(doc).camera(single.camera!, single.frame_start)!.position;
    const before = eye();
    const at = doc.getObject(mila)!.location;
    doc.updateObject(mila, { location: [at[0] - 1.5, at[1] - 2, at[2]] });
    ok('film.shots_from_script', { scene: '1' });
    expect(eye()).toEqual(before);
    ok('film.shots_from_script', { scene: '1', cameras: 'AGAIN' });
    expect(Math.hypot(eye()[0] - before[0], eye()[1] - before[1])).toBeGreaterThan(1);
    expect(doc.listObjects().filter((o) => o.type === 'CAMERA')).toHaveLength(cameras);
  });

  it('puts the shots of a scene made later at its place in the cut', () => {
    const { doc, ok } = harbourFilm();
    ok('film.shots_from_script', { scene: '3', cameras: 'NONE' });
    ok('film.shots_from_script', { scene: '1', cameras: 'NONE' });
    ok('film.shots_from_script', { scene: '2', cameras: 'NONE' });
    const order = getShots(doc).map((s) => s.name.split('-')[0]);
    expect([...new Set(order)]).toEqual(['1', '2', '3']);
    expect(order).toEqual([...order].sort());
    // in the scene's timeline no two overlap
    const t = getShots(doc).sort((a, b) => a.frame_start - b.frame_start);
    for (let i = 1; i < t.length; i++) expect(t[i].frame_start).toBeGreaterThan(t[i - 1].frame_end);
  });

  it('gives the same film for the same project, and is undone in one step', () => {
    const [a, b] = [harbourFilm(), harbourFilm()];
    a.ok('film.shots_from_script', { style: 'DYNAMIC' });
    b.ok('film.shots_from_script', { style: 'DYNAMIC' });
    expect(shape(a.doc)).toEqual(shape(b.doc));
    // a camera in the hand shakes by its shot's id
    const pose = (e: typeof a) => {
      const scene = new DeskScene(e.doc);
      return getShots(e.doc)
        .filter((s) => s.camera && s.move !== 'handheld')
        .map((s) => scene.camera(s.camera!, s.frame_end)!.position);
    };
    expect(pose(a)).toEqual(pose(b));

    const c = harbourFilm();
    const snap = JSON.stringify(c.doc.toSnapshot());
    const um = undoManager(c.doc);
    c.ok('film.shots_from_script', {});
    expect(getShots(c.doc).length).toBeGreaterThan(20);
    um.undo();
    expect(getShots(c.doc)).toEqual([]);
    expect(JSON.stringify(c.doc.toSnapshot())).toBe(snap);
  });

  it('tells the plan without changing anything, and refuses what it cannot do', () => {
    const { doc, ok, no } = harbourFilm();
    const before = Y.encodeStateAsUpdate(doc.ydoc);
    const r = ok('film.shots_from_script', { apply: false });
    expect(r.scenes.map((s: { done: string }) => s.done)).toEqual(['PLAN', 'PLAN', 'PLAN']);
    expect(Y.encodeStateAsUpdate(doc.ydoc)).toEqual(before);
    expect(no('film.shots_from_script', { scene: '9' })).toMatch(/no scene 9; its scenes are 1, 2, 3/);
    expect(filmEditor().no('film.shots_from_script')).toMatch(/film\.script_set/);
  });

  it('knows which lines are heard, each in frames of its shot', () => {
    const { doc, ok } = harbourFilm();
    ok('film.shots_from_script', { cameras: 'NONE' });
    const fps = doc.getScene().fps;
    const all = filmBreakdown(doc).scenes;
    for (const s of getShots(doc)) {
      const f = doc.getShotFilm(s.id);
      const long = s.frame_end - s.frame_start + 1;
      for (const l of f.plan!.lines) {
        expect(l.frame + l.length).toBeLessThanOrEqual(long + 1);
        expect(all.find((x) => x.number === f.scene)!.lines[l.line].speaker).toBe(l.speaker);
      }
      expect(long / fps).toBeGreaterThan(0.5);
    }
    // the script fades in and out
    expect(doc.getFilm().fade_out).toBeGreaterThan(0);
  });
});

describe('a harbour in pictures', () => {
  it('shows the sky and the sea along the horizon, and a boat for a boat', { timeout: 60_000 }, () => {
    const e = filmEditor();
    e.ok('film.script_set', {
      text: 'EXT. HARBOUR - NIGHT\n\nLightning over the sea.\n\nA small boat lies at the pier.\n',
    });
    e.ok('set.create', { kind: 'COAST', variant: 'HARBOUR', scene: '1' });
    e.ok('film.shots_from_script');
    const shots = getShots(e.doc);
    const of = (text: RegExp) => shots.find((s) => text.test(e.doc.getShotFilm(s.id).plan?.text ?? ''))!;
    const storm = of(/lightning/i);
    const scene = new DeskScene(e.doc);
    // the place, not the Harbour Inn
    expect(storm.subjects).toEqual([]);
    expect(scene.camera(storm.camera!, storm.frame_start)!.forward[2]).toBeGreaterThan(-0.2);
    const [boat] = of(/small boat/i).subjects;
    expect(e.doc.getObject(boat)!.name).toMatch(/boat$|boat[ ._]\d+$/i);
  });
});
