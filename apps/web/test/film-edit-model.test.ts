import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SceneDoc,
  createOperatorRegistry,
  filmCut,
  filmFramePlan,
  filmStrips,
  filmTimeline,
} from '@3d-editor/core';
import { wholePicture } from '../src/film/composer';
import {
  ROW_HEIGHT,
  draftTrim,
  editRows,
  hitShots,
  hitStrips,
  layDraft,
  levelDb,
  levelY,
  moveStrips,
  placeInCut,
  reorder,
  snapTargets,
  withPoint,
} from '../src/film/edit/model';
import type { Picture, PictureWish } from '../src/film/frames/protocol';
import { FilmPreview, drawingOrder } from '../src/film/preview';
import { cutOf } from '../src/playback/film';
import { filmSession } from './film-session';

/* What lies where on the edit timeline, what a drag comes to, and the pictures drawn ahead. */

/** Shots A, B, C of 48 frames each, with a title, a subtitle in B and a bell in C. */
function film() {
  const doc = SceneDoc.create();
  doc.updateScene({ fps: 24, frame_start: 1, frame_end: 144 });
  const s = filmSession(doc);
  const registry = createOperatorRegistry();
  const run = (id: string, params: object) => {
    const ctx = { doc, state: s.state, origin: doc.origin, source: 'ui', report: () => undefined };
    const r = registry.run(ctx as never, id, params as Record<string, unknown>);
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.result as Record<string, unknown>;
  };
  const camera = doc.listObjects().find((o) => o.type === 'CAMERA')!.id;
  for (const [i, name] of ['A', 'B', 'C'].entries())
    run('desk.shot_add', { name, camera, frame_start: 1 + i * 48, frame_end: 48 + i * 48 });
  run('film.strip_add', { type: 'TITLE', text: 'The Kite', frame_start: 10, frame_length: 30 });
  run('film.strip_add', { type: 'SUBTITLE', text: 'Look!', shot: 'B', frame_start: 6, frame_length: 20 });
  run('sound.place', { generator: 'sfx.bell', frame: 100 });
  const strips = () => filmStrips(doc, filmTimeline(doc), { muted: true });
  const strip = (type: string) => strips().find((x) => x.strip.type === type)!;
  const shot = (name: string) => filmTimeline(doc).shots.find((x) => x.shot.name === name)!;
  return { doc, s, run, strips, strip, shot };
}

describe('the rows', () => {
  it('has words and pictures over the shots, sounds under them, upper channels on top', () => {
    const f = film();
    f.run('film.strip_add', { type: 'TITLE', text: 'Over', frame_start: 12, frame_length: 20, channel: 2 });
    const { rows, height } = editRows(f.strips());
    expect(rows.map((r) => r.label)).toEqual(['Subtitles', 'Titles 2', 'Titles', 'Shots', 'Effects']);
    expect(height).toBe(rows.reduce((n, r) => n + r.height, 0));
    rows.slice(1).forEach((r, i) => expect(r.top).toBe(rows[i].top + rows[i].height));
  });
});

describe('what lies under the pointer', () => {
  const PPF = 5;
  it('finds a shot, its ends, and the mark of a transition', () => {
    const f = film();
    f.run('film.transition', { shot: 'B', type: 'DISSOLVE', length: 12 });
    const cut = filmTimeline(f.doc);
    const at = (frame: number, y = 30) => hitShots(cut, { fade_in: 0, fade_out: 0 }, frame, y, PPF, 7);
    expect(at(24)).toMatchObject({ on: 'SHOT', part: 'BODY', shot: { shot: { name: 'A' } } });
    expect(at(47.5)).toMatchObject({ on: 'SHOT', part: 'END', shot: { shot: { name: 'A' } } });
    expect(at(48.5)).toMatchObject({ on: 'SHOT', part: 'START', shot: { shot: { name: 'B' } } });
    expect(at(48, ROW_HEIGHT.SHOTS - 5)).toMatchObject({ on: 'TRANSITION', shot: { shot: { name: 'B' } } });
    expect(at(200)).toBeNull();
  });

  it('keeps a middle on a narrow shot, so that it can still be taken', () => {
    const f = film();
    const cut = filmTimeline(f.doc);
    expect(hitShots(cut, { fade_in: 0, fade_out: 0 }, 72, 30, 0.2, 15)).toMatchObject({ part: 'BODY' });
  });

  it('finds the ends, the fades and the level of a sound', () => {
    const f = film();
    const bell = f.strip('SOUND');
    f.run('film.strip_update', { strip: bell.strip.id, fade_in: 12 });
    const row = editRows(f.strips()).rows.find((r) => r.kind === 'SOUND')!;
    const at = (frame: number, y: number) => {
      const h = hitStrips(row, bell.start + frame, y, PPF, 7, 144);
      return h?.on === 'STRIP' ? h.part : null;
    };
    expect(at(0.5, 20)).toBe('START');
    expect(at(12, 5)).toBe('FADE_IN');
    expect(at(30, levelY(row, 0))).toBe('LEVEL');
    expect(at(30, 30)).toBe('BODY');
    expect(at(-10, 20)).toBeNull();
  });

  it('reads a level back from its height', () => {
    for (const db of [12, 0, -6, -36]) expect(levelDb({ height: 38 }, levelY({ height: 38 }, db))).toBe(db);
  });
});

describe('what a drag shows is what its operator stores', () => {
  const placesOf = (r: { film: ReturnType<typeof filmTimeline>; strips: ReturnType<typeof filmStrips> }) => ({
    shots: r.film.shots.map((x) => [x.shot.name, x.start, x.length]),
    strips: r.strips.map((x) => [x.strip.id, x.start]),
  });

  it.each([
    ['RIPPLE', { start_by: 8, end_by: -4 }],
    ['ROLL', { start_by: 5, end_by: 0 }],
    ['SLIP', { start_by: 6, end_by: 0 }],
  ] as const)('a trim, %s', (mode, by) => {
    const f = film();
    f.run('film.trim', { shot: 'A', end_by: -10 });
    f.run('film.trim', { shot: 'C', start_by: 10 });
    const d = draftTrim(filmCut(f.doc), f.strips(), f.shot('B').shot.id, { mode, ...by });
    const shown = placesOf(layDraft(filmCut(f.doc), f.strips(), d, () => 0));
    const { end_by, ...slip } = by;
    f.run('film.trim', { shot: 'B', mode, ...slip, ...(mode === 'SLIP' ? {} : { end_by }) });
    expect(placesOf({ film: filmTimeline(f.doc), strips: f.strips() })).toEqual(shown);
  });

  it('strips moved over a cut belong to the shot they come to', () => {
    const f = film();
    const sub = f.strip('SUBTITLE');
    const r = moveStrips(filmTimeline(f.doc), [sub], { by: 50, up: 0 });
    expect(r.retie).toBe(true);
    const shown = layDraft(filmCut(f.doc), f.strips(), { strips: r.strips }, () => 0);
    f.run('film.strip_move', { strip: sub.strip.id, by: 50, shot: 'AT' });
    expect(placesOf(shown)).toEqual(placesOf({ film: filmTimeline(f.doc), strips: f.strips() }));
    expect(f.strip('SUBTITLE').strip.shot).toBe(f.shot('C').shot.id);
  });

  it('a shot lands before the one whose first half it is dropped on', () => {
    const f = film();
    const cut = filmTimeline(f.doc);
    const [a, b, c] = cut.shots.map((x) => x.shot.id);
    expect([placeInCut(cut, 10), placeInCut(cut, 60), placeInCut(cut, 80), placeInCut(cut, 140)]).toEqual([
      a,
      b,
      c,
      null,
    ]);
    expect(reorder(filmCut(f.doc).shots, a, null).map((x) => x.shot.id)).toEqual([b, c, a]);
    expect(reorder(filmCut(f.doc).shots, c, a).map((x) => x.shot.id)).toEqual([c, a, b]);
  });

  it('snaps to cuts and to the other strips, not to what is dragged', () => {
    const f = film();
    const title = f.strip('TITLE');
    const at = snapTargets(filmTimeline(f.doc), f.strips(), new Set([title.strip.id]), [77]);
    expect(at).toEqual(expect.arrayContaining([0, 48, 54, 74, 77, 96, 100, 144]));
    expect(at).not.toContain(10);
  });

  it('puts a level point on the line that is there', () => {
    const line = {
      envelope: [
        [0, 0],
        [20, -10],
      ] as [number, number][],
    };
    expect(withPoint(line, 10)).toEqual({ envelope: [[0, 0], [10, -5], [20, -10]], point: 1 }); // prettier-ignore
    expect(withPoint(line, 20).envelope).toHaveLength(2);
    expect(withPoint({ envelope: [] }, 7)).toEqual({ envelope: [[7, 0]], point: 0 });
  });
});

// ---------------------------------------------------------------- pictures ahead

describe('the order pictures are drawn in', () => {
  it('has every frame once, from the playhead on and round, every 4th of a window first', () => {
    const order = [...drawingOrder(30, 0, 40, 16)];
    expect(order.slice(0, 4)).toEqual([30, 34, 38, 2]);
    expect(new Set(order).size).toBe(40);
    expect(order).toHaveLength(40);
    expect(order.slice(0, 16).sort((a, b) => a - b)).toEqual(
      [...Array(6).keys(), 30, 31, 32, 33, 34, 35, 36, 37, 38, 39], // prettier-ignore
    );
  });
  it('stays in the range that is played', () => {
    expect([...drawingOrder(5, 20, 24, 100)].sort((a, b) => a - b)).toEqual([20, 21, 22, 23]);
    expect([...drawingOrder(0, 3, 3, 10)]).toEqual([]);
  });
});

describe('the preview', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('createImageBitmap', async (b: Blob) => ({ width: 4, height: 2, close: vi.fn(), b }));
    return () => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    };
  });
  const flush = async (ms = 0) => vi.advanceTimersByTimeAsync(ms);

  function previewing() {
    const f = film();
    const wishes: PictureWish[] = [];
    const place = { frame: 0, range: [0, 48] as readonly [number, number] | null };
    const pool = {
      size: 2,
      draw: async (w: PictureWish, _u: number, signal?: AbortSignal): Promise<Picture> => {
        wishes.push(w);
        await Promise.resolve();
        if (signal?.aborted) throw new Error('late');
        return { width: 4, height: 2, blob: new Blob(['x']) };
      },
    };
    const p = new FilmPreview(f.s, () => place, pool);
    return { ...f, p, wishes, place };
  }

  it('draws what is played, and gives it back once it is unpacked', async () => {
    const { p, wishes } = previewing();
    expect(p.has(0)).toBe(false);
    p.on.value = true;
    await flush(10);
    expect(wishes).toHaveLength(48);
    expect(wishes[0]).toMatchObject({ frame: 0, bare: true });
    expect(p.has(47)).toBe(true);
    expect(p.has(60)).toBe(false);
    expect(p.picture(3)).toBe('WAIT');
    await flush();
    expect(p.picture(3)).toMatchObject({ whole: false });
    // what is played next is ready too
    expect(p.picture(4)).toMatchObject({ whole: false });
    p.dispose();
    expect(p.has(3)).toBe(false);
  });

  it('keeps its pictures when titles, sounds and the cut change', async () => {
    const { p, wishes, run, place } = previewing();
    place.range = null;
    p.on.value = true;
    await flush(10);
    const n = wishes.length;
    expect(n).toBe(144);
    run('film.strip_add', { type: 'TITLE', text: 'New', frame_start: 60, frame_length: 20 });
    run('film.trim', { shot: 'A', end_by: -12 });
    run('desk.shot_move', { shot: 'C', index: 0 });
    await flush(2000);
    expect(wishes).toHaveLength(n);
    expect(p.has(0) && p.has(131)).toBe(true);
  });

  it('draws anew what a change of the scene shows', async () => {
    const { p, wishes, doc } = previewing();
    p.on.value = true;
    await flush(10);
    const cube = doc.listObjects().find((o) => o.type === 'MESH')!;
    doc.updateObject(cube.id, { location: [1, 0, 0] });
    expect(p.has(0)).toBe(false);
    await flush(2000);
    expect(wishes).toHaveLength(96);
    expect(p.has(0)).toBe(true);
  });

  it('keeps the finished frame where shots are mixed, drawn anew when the strips over it change', async () => {
    const { p, wishes, run, place, doc, s } = previewing();
    run('film.transition', { shot: 'B', type: 'DISSOLVE', length: 10 });
    place.range = [43, 53];
    p.on.value = true;
    await flush(10);
    expect(wishes.every((w) => !w.bare)).toBe(true);
    await flush();
    p.picture(48);
    await flush();
    expect(p.picture(48)).toMatchObject({ whole: true });
    const n = wishes.length;
    run('film.strip_add', { type: 'COLOR', frame_start: 45, frame_length: 4, color: [1, 0, 0, 0.5] });
    await flush(1000);
    expect(wishes.length - n).toBe(4);
    expect(cutOf(s).peek().film.length).toBe(filmTimeline(doc).length);
  });

  it('asks nothing of the renderer for a gap', async () => {
    const { p, wishes, run, place } = previewing();
    run('film.shot', { shot: 'B', gap: 6 });
    place.range = [48, 54];
    p.on.value = true;
    await flush(10);
    expect(wishes).toHaveLength(0);
    p.dispose();
  });
});

describe('a frame that is more than a shot with something over it', () => {
  it('is a transition, a look over the edit, an iris, a gap', () => {
    const f = film();
    const whole = (frame: number) => wholePicture(f.doc, filmFramePlan(f.doc, frame, { subtitles: true }));
    expect([whole(20), whole(60)]).toEqual([false, false]);
    f.run('film.transition', { shot: 'B', type: 'WIPE', length: 10 });
    f.run('film.settings', { fade_out: 12, fade_shape: 'IRIS' });
    f.run('film.strip_add', { type: 'ADJUSTMENT', frame_start: 70, frame_length: 10, look: { exposure: 1 } });
    expect([whole(20), whole(48), whole(75), whole(140), whole(120)]).toEqual([
      false,
      true,
      true,
      true,
      false,
    ]);
  });
});
