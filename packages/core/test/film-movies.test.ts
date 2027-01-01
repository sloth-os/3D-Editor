import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SceneDoc,
  clipAt,
  createExportRenderDocument,
  encodeOpenEXR,
  filmChecks,
  filmFrameKey,
  filmFramePlan,
  filmStrips,
  filmTimeline,
  getShots,
  materialAt,
  movieMean,
  moviePictureAt,
  movingImageAt,
  placeInRow,
  releaseRenderBuffers,
  renderFilmFrame,
  renderFilmOverlay,
  setShots,
  shotPictureKey,
  splitStrip,
  trimStripStart,
  type FilmFrameOptions,
  type RenderedImage,
} from '../src';
import { filmEditor, type FilmEditor } from './film-script-fixture';
import { addMovie, pictureColour, pictureNumber } from './movies-fixture';

/* Moving pictures in the film (docs/film-editing.md "Moving pictures"). Shots without a camera are grey cards. */

afterEach(() => releaseRenderBuffers());

const [W, H] = [192, 108];

/** Shots A, B, C of 24 frames each. */
function cut(more?: (e: FilmEditor) => void): FilmEditor {
  const e = filmEditor();
  e.doc.updateScene({ fps: 24 });
  e.doc.updateRender({ resolution_x: 1920, resolution_y: 1080 });
  for (const [i, name] of ['A', 'B', 'C'].entries())
    e.ok('desk.shot_add', { name, frame_start: 1 + i * 24, frame_end: 24 + i * 24 });
  setShots(
    e.doc,
    getShots(e.doc).map((s) => ({ ...s, camera: null })),
  );
  more?.(e);
  return e;
}
const draw = (doc: SceneDoc, frame: number, o: Partial<FilmFrameOptions> = {}): RenderedImage =>
  renderFilmFrame(createExportRenderDocument(doc), frame, { width: W, height: H, quality: 'draft', ...o });
const px = (im: RenderedImage, x: number, y: number): number[] => [
  ...im.data.subarray((y * im.width + x) * 4, (y * im.width + x) * 4 + 3),
];
const at = (e: FilmEditor, frame: number, x = W / 2, y = H / 2): number =>
  pictureNumber(px(draw(e.doc, frame), x, y));

describe('which picture of a movie shows', () => {
  it('keeps in step with a film of another rate for as long as it lasts', () => {
    for (const fps of [23.976, 24, 25, 29.97, 30000 / 1001, 30, 50, 59.94]) {
      const m = { frames: 14_000, fps };
      for (let f = 0; f < 24 * 60 * 3; f++) {
        const n = moviePictureAt(m, f / 24)!;
        // the picture whose time has come and whose end has not
        expect(n / fps).toBeLessThanOrEqual(f / 24 + 1e-5);
        expect((n + 1) / fps).toBeGreaterThan(f / 24 - 1e-5);
      }
    }
    // the same rate: every picture once
    const same = Array.from({ length: 1440 }, (_, f) => moviePictureAt({ frames: 1440, fps: 24 }, f / 24));
    expect(same).toEqual(same.map((_, i) => i));
  });

  it('holds, goes round or shows nothing beyond its ends', () => {
    expect([-1, 0, 4.99, 5, 12].map((v) => placeInRow(v, 5, 'HOLD'))).toEqual([0, 0, 4, 4, 4]);
    expect([-1, 0, 4, 5, 12].map((v) => placeInRow(v, 5, 'LOOP'))).toEqual([4, 0, 4, 0, 2]);
    expect([-1, 0, 4, 5].map((v) => placeInRow(v, 5, 'BLANK'))).toEqual([null, 0, 4, null]);
    expect(placeInRow(0, 0, 'LOOP')).toBeNull();
  });
});

describe('the record', () => {
  it('travels with the document, can be undone, and stays small for a film of 5000 pictures', () => {
    const e = cut();
    const before = Y.encodeStateAsUpdate(e.doc.ydoc).length;
    const id = addMovie(e, 5000);
    expect(Y.encodeStateAsUpdate(e.doc.ydoc).length - before).toBeLessThan(100_000);
    const copy = new SceneDoc(new Y.Doc());
    Y.applyUpdate(copy.ydoc, Y.encodeStateAsUpdate(e.doc.ydoc));
    expect(copy.getMovie(id)).toEqual(e.doc.getMovie(id));
    expect(copy.getMovie(id)).toMatchObject({ frames: 5000, fps: 24, files: 'ab'.repeat(16) });
    expect(movieMean(copy.getMovie(id)!, 3)[2]).toBeCloseTo(0.578, 2);
  });

  it('is listed, named, told its rate and taken out with film.media and film.movie_update', () => {
    const e = cut();
    const id = addMovie(e, 48);
    expect(
      e.ok('film.movie_update', { movie: 'Comp', fps: 12, name: 'Sea', credit: 'Filmed by A' }),
    ).toMatchObject({
      seconds: 4,
    });
    e.ok('film.strip_add', { type: 'CLIP', movie: 'Sea' });
    const [item] = e.ok('film.media', { kind: 'MOVIE' }).items;
    expect(item).toMatchObject({ id, name: 'Sea', frames: 48, fps: 12, seconds: 4, credit: 'Filmed by A' });
    expect(item.used_by.join()).toContain('strip Sea');
    expect(e.no('film.movie_update', { movie: 'Sea' })).toContain('Nothing to change');
    expect(e.no('film.movie_add', { ...RECORD, means: 'AAAA' })).toContain('three bytes');
  });
});
const RECORD = { name: 'x', files: '00'.repeat(16), frames: 2, fps: 24, width: 8, height: 8, type: 'PNG' };

describe('the finished pictures of a shot', () => {
  const plated = (more: Record<string, unknown> = {}, frames = 24) =>
    cut((e) => e.ok('film.shot', { shot: 'B', plate: { movie: addMovie(e, frames), ...more } }));

  it('show in place of the drawn ones, picture for picture, in any order', () => {
    const e = plated();
    expect(filmFramePlan(e.doc, 30).shots).toMatchObject([{ name: 'B', source: 'PLATE' }]);
    expect([47, 24, 30].map((f) => at(e, f))).toEqual([23, 0, 6]);
    expect(px(draw(e.doc, 30), 3, 3)).toEqual(pictureColour(6));
    expect(filmFrameKey(e.doc, 30)).not.toBe(filmFrameKey(e.doc, 31));
  });

  it('stay with their moments when the shot is trimmed, split and slowed down', () => {
    const e = plated({ from: 2 }, 40);
    expect(at(e, 24)).toBe(2);
    e.ok('film.trim', { shot: 'B', start_by: 5 });
    expect(at(e, 24)).toBe(7);
    e.ok('film.shot_split', { frame: 30 });
    expect([24, 29, 30, 35].map((f) => at(e, f))).toEqual([7, 12, 13, 18]);
  });

  it('carry titles and transitions, and the overlay covers the picture with them', () => {
    const e = plated();
    e.ok('film.strip_add', { type: 'COLOR', shot: 'B', color: [0, 0, 0], opacity: 0.5 });
    expect(px(draw(e.doc, 30), 50, 50)[2]).toBeCloseTo(100, -1);
    const over = renderFilmOverlay(e.doc, 30, { width: W, height: H })!;
    expect(over.image.data[(50 * W + 50) * 4 + 3]).toBe(255);
    e.ok('film.transition', { shot: 'B', type: 'DISSOLVE', length: 8 });
    expect(filmFramePlan(e.doc, 24).shots.map((s) => s.source)).toEqual(['SLATE', 'PLATE']);
  });

  it('are called stale and short, and go again with null', () => {
    const e = plated({}, 20);
    const codes = () => filmChecks(e.doc).map((f) => f.code);
    expect(codes()).toContain('plate_short');
    expect(codes()).not.toContain('plate_stale');
    e.ok('mesh.primitive_cube_add', { location: [0, 0, 1] });
    expect(filmChecks(e.doc).find((f) => f.code === 'plate_stale')?.message).toMatch(/Cube/);
    e.ok('film.shot', { shot: 'B', plate: null });
    expect(filmFramePlan(e.doc, 30).shots[0].source).toBe('SLATE');
    expect(codes()).not.toContain('plate_stale');
  });

  it('say so in words where their files are missing', () => {
    const e = plated();
    e.doc.movieFiles = () => null;
    const colours = new Set<string>();
    const im = draw(e.doc, 30);
    for (let i = 0; i < W * H; i++) colours.add(im.data.subarray(i * 4, i * 4 + 3).join());
    expect(colours.size).toBeGreaterThan(8);
    expect(filmChecks(e.doc).map((f) => f.code)).toContain('movie_missing');
  });

  it('go through the look when they are light', () => {
    const e = cut((x) => {
      const movie = addMovie(x, 24, { light: true });
      const exr = encodeOpenEXR({
        width: 8,
        height: 4,
        channels: [
          { name: 'R', type: 'HALF', data: new Float32Array(32).fill(0.18) },
          { name: 'G', type: 'HALF', data: new Float32Array(32).fill(0.18) },
          { name: 'B', type: 'HALF', data: new Float32Array(32).fill(0.9) },
        ],
      });
      x.doc.movieFiles = (_m, _n, file) => (file === 'LIGHT' ? exr : null);
      x.ok('film.shot', { shot: 'B', plate: { movie, look: 'APPLY' } });
    });
    const [r, g, b] = px(draw(e.doc, 30), 50, 50);
    expect(r).toBe(g);
    expect(r).toBeGreaterThan(70);
    expect(b).toBeGreaterThan(r + 50);
    e.ok('film.shot', { shot: 'B', look: { exposure: 2 } });
    expect(px(draw(e.doc, 30), 50, 50)[0]).toBeGreaterThan(r + 20);
  });

  it('refuse light where there is none', () => {
    const e = cut((x) => void addMovie(x, 24));
    expect(e.no('film.shot', { shot: 'B', plate: { movie: 'Comp', look: 'APPLY' } })).toContain('OpenEXR');
  });
});

describe('a clip over the cut', () => {
  it('plays by time, from an offset, at a speed, and goes on where it was when cut or trimmed', () => {
    const e = cut((x) => addMovie(x, 100, { fps: 30 }));
    const { strip } = e.ok('film.strip_add', {
      type: 'CLIP',
      movie: 'Comp',
      frame_start: 10,
      offset: 1,
      speed: 2,
    });
    const want = (f: number) => Math.min(99, Math.floor((1 + ((f - 10) / 24) * 2) * 30 + 1e-4));
    expect([10, 11, 17, 30].map((f) => at(e, f))).toEqual([10, 11, 17, 30].map(want));
    const s = e.doc.getStrip(strip)!;
    const [, b] = splitStrip(s, 7, 20, { fps: 24 });
    expect(b.offset).toBeCloseTo(1 + 14 / 24, 9);
    expect(trimStripStart(s, 6, 20, { fps: 24 }).patch.offset).toBeCloseTo(1.5, 9);
    e.ok('film.strip_split', { strip, frame: 20 });
    expect([11, 17, 30].map((f) => at(e, f))).toEqual([11, 17, 30].map(want));
  });

  it('lasts as long as what it shows unless told otherwise', () => {
    const e = cut((x) => addMovie(x, 60, { fps: 30 }));
    const { strip } = e.ok('film.strip_add', { type: 'CLIP', movie: 'Comp', frame_start: 0, offset: 0.5 });
    expect(e.doc.getStrip(strip)!.frame_length).toBe(36);
    expect(e.no('film.strip_add', { type: 'CLIP' })).toContain('movie or source_shot');
  });

  it('shows in a window that its keys move', () => {
    const e = cut((x) => addMovie(x, 48));
    e.ok('film.strip_add', {
      type: 'CLIP',
      movie: 'Comp',
      frame_start: 0,
      frame_length: 48,
      window: {
        shape: 'RECTANGLE',
        x: 0.25,
        y: 0.5,
        width: 0.3,
        height: 0.3,
        line: 0.03,
        line_color: [1, 0, 0],
      },
      keys: [
        { frame: 0, x: 0.25 },
        { frame: 20, x: 0.75 },
      ],
    });
    const blue = (f: number, x: number) => pictureNumber(px(draw(e.doc, f), x, H / 2)) === f;
    expect([blue(1, W / 4), blue(1, (3 * W) / 4)]).toEqual([true, false]);
    expect([blue(25, W / 4), blue(25, (3 * W) / 4)]).toEqual([false, true]);
    const red = px(draw(e.doc, 25), Math.round(W * 0.6), H / 2);
    expect(red[0]).toBeGreaterThan(200);
    expect(red[1]).toBeLessThan(80);
    expect(e.no('film.strip_add', { type: 'CLIP', movie: 'Comp', keys: [{ frame: 0, x: 0.2 }] })).toContain(
      'give window',
    );
  });

  it('covers one side of a line, and turns', () => {
    const e = cut((x) => addMovie(x, 48));
    const { strip } = e.ok('film.strip_add', {
      type: 'CLIP',
      movie: 'Comp',
      frame_start: 0,
      window: { shape: 'LINE', angle: 180 },
    });
    expect([at(e, 5, 20), at(e, 5, W - 20)]).toEqual([5, expect.any(Number)]);
    expect(px(draw(e.doc, 5), W - 20, H / 2)[2]).not.toBe(200);
    e.ok('film.strip_update', { strip, window: null, fit: 'CONTAIN', scale: 0.5, turn: 90 });
    const im = draw(e.doc, 5);
    // upright now: higher than wide
    expect(pictureNumber(px(im, W / 2, H / 2 - 40))).toBe(5);
    expect(px(im, W / 2 - 40, H / 2)[2]).not.toBe(200);
  });
});

describe('a split screen', () => {
  it('shows both shots at once, closes over the one who goes, and draws the base shot once', () => {
    const e = cut((x) => {
      x.ok('film.shot', { shot: 'B', plate: { movie: addMovie(x, 24) } });
    });
    e.ok('desk.shot_update', { shot: 'C', enabled: false });
    const r = e.ok('film.split_screen', { left: 'B', right: 'C', wipe: 'LEFT', wipe_frames: 8, line: 0.04 });
    expect(r).toMatchObject({ film_frames: [24, 47] });
    expect(filmFramePlan(e.doc, 30).inside?.map((s) => s.name)).toEqual(['B', 'C']);
    const im = draw(e.doc, 30);
    expect(pictureNumber(px(im, 20, 20))).toBe(6);
    expect(px(im, W - 10, 20)[2]).not.toBe(200);
    // the line between them
    expect(Math.min(...px(im, W / 2, 20))).toBeGreaterThan(150);
    expect(px(draw(e.doc, 47), 4, 20)[2]).not.toBe(200);
    expect(filmStrips(e.doc, filmTimeline(e.doc)).map((s) => s.strip.type)).toEqual(['CLIP', 'CLIP']);
  });

  it('refuses one shot twice and too little time, in words', () => {
    const e = cut();
    expect(e.no('film.split_screen', { left: 'A', right: 'A' })).toContain('same shot');
    expect(e.no('film.split_screen', { left: 'A', right: 'B', to: 5, wipe: 'LEFT' })).toContain('too few');
  });
});

describe('on a surface', () => {
  it('a slot shows the picture of its frame', () => {
    const e = cut();
    const movie = addMovie(e, 20);
    const moving = { movie, end: 'LOOP' as const, start: 10, offset: 0, speed: 1 };
    expect([10, 15, 31].map((f) => movingImageAt(e.doc, moving, f, 24))).toEqual(
      [0, 5, 1].map((n) => `movie:${movie}:${n}`),
    );
    const m = { textures: { base_color: { image: '', moving } } } as never;
    expect(materialAt(e.doc, m, 15, () => 24)).toMatchObject({
      textures: { base_color: { image: `movie:${movie}:5` } },
    });
    expect(e.doc.getImage(`movie:${movie}:5`)).toMatchObject({ width: 32, height: 18, mime: 'image/png' });
    expect(e.doc.getImage(`movie:${movie}:20`)).toBeNull();
  });

  /** A room with a television, a shot A that looks at it, and a shot B that looks at a red wall far away. */
  function room(): FilmEditor {
    const e = filmEditor();
    const { doc } = e;
    doc.updateScene({ fps: 24 });
    doc.updateRender({ resolution_x: 1920, resolution_y: 1080 });
    const wall = (name: string, at: [number, number, number], size: number, color: number[], glow = 0) => {
      e.ok('mesh.primitive_cube_add', { name, size, location: at });
      const m = doc.addMaterial({
        name: `${name} Paint`,
        base_color: [...color, 1] as never,
        emission_color: color as never,
        emission_strength: glow,
      });
      doc.updateObject(doc.resolveObject(name)!.id, { material_slots: [m] });
    };
    wall('Floor', [0, 0, -2], 4, [0.6, 0.6, 0.6]);
    wall('Red', [60, 0, 0], 6, [1, 0.02, 0.02], 1);
    e.ok('mesh.primitive_plane_add', {
      name: 'TV',
      size: 2,
      location: [0, 1, 1.2],
      rotation: [Math.PI / 2, 0, 0],
    });
    for (const [i, at] of [
      [0, [0, -6, 1.2]],
      [1, [60, -12, 0]],
    ] as const) {
      e.ok('object.camera_add', { name: `Cam ${i}`, location: at, rotation: [Math.PI / 2, 0, 0] });
      e.ok('desk.shot_add', {
        name: 'AB'[i],
        frame_start: 1 + i * 24,
        frame_end: 24 + i * 24,
        camera: `Cam ${i}`,
      });
    }
    return e;
  }

  it('a screen shows another shot of the film, and a lamp shines in its colour', () => {
    const e = room();
    const dark = draw(e.doc, 3);
    const r = e.ok('film.screen', { object: 'TV', shot: 'B', light: 20, brightness: 1.6 });
    expect(r).toMatchObject({ object: 'TV', shows: 'B', size_m: [2, 2] });
    const im = draw(e.doc, 3);
    const c = px(im, W / 2, Math.round(H * 0.45));
    expect(c[0]).toBeGreaterThan(180);
    expect(c[0]).toBeGreaterThan(1.5 * c[1]);
    // the floor in front of it is lit red
    const [now, was] = [px(im, W / 2, H - 14), px(dark, W / 2, H - 14)];
    expect(now[0] - was[0]).toBeGreaterThan(8);
    expect(now[0] - was[0]).toBeGreaterThan(3 * (now[1] - was[1]));
    // in any order, and after the other shot was drawn: the same picture
    draw(e.doc, 30);
    expect(draw(e.doc, 3).data).toEqual(im.data);
    expect(draw(new SceneDoc(copyOf(e.doc)), 3).data).toEqual(im.data);
    // another thing on the same screen takes its place
    e.ok('film.screen', { object: 'TV', movie: addMovie(e, 10), light: 0 });
    expect(px(draw(e.doc, 3), W / 2, Math.round(H * 0.45))[2]).toBeGreaterThan(120);
    expect(e.doc.listObjects().filter((o) => o.name.startsWith('TV '))).toHaveLength(1);
    // a refusal leaves what is on it
    e.no('film.screen', { object: 'TV', movie: 'nothing of that name' });
    expect(e.ok('film.screen', { object: 'TV', off: true })).toEqual({ object: 'TV', removed: 1 });
    expect(draw(e.doc, 3).data).toEqual(dark.data);
  });

  it('both halves of a split screen are covered in every frame while the line goes', () => {
    for (const shape of ['VERTICAL', 'SLANTED'] as const)
      for (const side of [-1, 1]) {
        const e = room();
        const { doc } = e;
        // whom each half is about stands far off the middle of its picture
        const ball = (name: string, x: number, y: number) =>
          e.ok('mesh.primitive_cube_add', { name, size: 0.3, location: [x, y, 1] });
        ball('One', side * 1.8, 0);
        ball('Two', 60 + side * 3.5, -3);
        e.ok('film.split_screen', {
          ...{ left: 'A', right: 'B', left_who: 'One', right_who: 'Two', shape, come: 7 },
          ...{ wipe: side > 0 ? 'LEFT' : 'RIGHT', wipe_frames: 9 },
        });
        const strips = doc.listStrips().filter((s) => s.type === 'CLIP');
        const [left, right] = ['Left', 'Right'].map((n) => strips.find((s) => s.name.startsWith(n))!);
        expect([left, right].some((s) => Math.abs(s.shift[0]) > 0.2)).toBe(true);
        const spread = shape === 'SLANTED' ? Math.tan(Math.PI / 18) / 2 / (16 / 9) : 0;
        for (let f = 0; f < left.frame_length; f++) {
          const [l, r] = [clipAt(left, f), clipAt(right, f)];
          const edge = r.window!.x;
          const at = `${shape} ${side} frame ${f}`;
          // the edge of the right picture lies left of the line, that of the left one right of it
          if (edge - spread < 1)
            expect(r.shift[0] / (16 / 9), at).toBeLessThanOrEqual(Math.max(0, edge - spread) + 1e-4);
          if (edge + spread > 0)
            expect(1 + l.shift[0] / (16 / 9), at).toBeGreaterThanOrEqual(Math.min(1, edge + spread) - 1e-4);
        }
      }
  });

  it('refuses a shot that would show itself, and things without a screen', () => {
    const e = room();
    expect(e.no('film.screen', { object: 'TV', shot: 'A' })).toContain('show itself');
    expect(e.no('film.screen', { object: 'Floor', shot: 'B' })).toContain('no screen');
    expect(e.no('film.screen', { object: 'TV' })).toContain('either movie or shot');
  });

  it('a shot on a screen counts for the picture of the shot around it', () => {
    const e = room();
    e.ok('film.screen', { object: 'TV', shot: 'B' });
    const key = () => {
      const entry = createExportRenderDocument(e.doc);
      const s = getShots(e.doc)[0];
      return shotPictureKey(entry, s, 3, { width: W, height: H, quality: 'draft' }).key;
    };
    const before = key();
    expect(key()).toBe(before);
    e.doc.updateMaterial(e.doc.listMaterials().find((m) => m.name === 'Red Paint')!.id, {
      emission_color: [0, 1, 0],
    });
    expect(key()).not.toBe(before);
  });

  it('texture.assign puts a movie on any surface', () => {
    const e = room();
    addMovie(e, 10);
    const r = e.ok('texture.assign', { object: 'Floor', channel: 'emission', moving: { movie: 'Comp' } });
    expect(r.channels[0]).toMatchObject({ channel: 'emission', image_name: 'Comp' });
    expect(e.no('texture.assign', { object: 'Floor' })).toContain('either image or moving');
  });
});

const copyOf = (doc: SceneDoc): Y.Doc => {
  const y = new Y.Doc();
  Y.applyUpdate(y, Y.encodeStateAsUpdate(doc.ydoc));
  return y;
};
