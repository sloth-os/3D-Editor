import { afterEach, describe, expect, it } from 'vitest';
import {
  SceneDoc,
  colorScript,
  createExportRenderDocument,
  encodePNG,
  estimateFilmFrameBytes,
  filmContactSheet,
  filmFrameKey,
  filmFramePlan,
  filmFrameShape,
  filmSheetFrames,
  filmStrips,
  filmTimeline,
  frameShape,
  getShots,
  layoutTitle,
  pictureSwatches,
  releaseRenderBuffers,
  renderFilmFrame,
  renderFilmOverlay,
  rollPixels,
  setShots,
  titleFace,
  TRANSITION_TYPES,
  type FilmFrameOptions,
  type RenderedImage,
} from '../src';
import { filmEditor, type FilmEditor } from './film-script-fixture';

/*
 * A frame of the film as a picture (film/frame.ts): shots, transitions, titles, images, bars, subtitles.
 * Shots without a camera show a grey card, which costs next to nothing to draw.
 */

afterEach(() => releaseRenderBuffers());

const W = 192;
const H = 108;

/** Shots A, B, C of 24 frames each, with `more` made of them. */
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
const plain = (im: RenderedImage, x0 = 0, y0 = 0, x1 = im.width, y1 = im.height): Set<string> => {
  const out = new Set<string>();
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) out.add(px(im, x, y).join());
  return out;
};
/** Where a picture differs from another: x0, y0, x1, y1. */
function differs(a: RenderedImage, b: RenderedImage): number[] | null {
  let box: number[] | null = null;
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++)
      if (px(a, x, y).some((v, k) => Math.abs(v - px(b, x, y)[k]) > 2))
        box = box
          ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x + 1), Math.max(box[3], y + 1)]
          : [x, y, x + 1, y + 1];
  return box;
}
const mean = (a: RenderedImage, b: RenderedImage): number => {
  let s = 0;
  for (let i = 0; i < a.data.length; i++) s += Math.abs(a.data[i] - b.data[i]);
  return s / a.data.length;
};
/** A picture with four coloured quarters. */
function quarters(e: FilmEditor, w = 64, h = 36, alpha = 255): string {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      data.set([x < w / 2 ? 220 : 20, y < h / 2 ? 200 : 40, 90, alpha], (y * w + x) * 4);
  return e.doc.addImage({
    name: 'Quarters',
    mime: 'image/png',
    width: w,
    height: h,
    data: encodePNG({ width: w, height: h, data }),
  });
}

describe('what a frame needs', () => {
  it('names its shots and scene frames, two in a transition, none in a gap', () => {
    const { doc } = cut((e) => {
      e.ok('film.transition', { shot: 'B', type: 'DISSOLVE', length: 8 });
      e.ok('film.shot', { shot: 'C', gap: 12 });
    });
    expect(filmFramePlan(doc, 3).shots).toMatchObject([{ name: 'A', scene_frame: 4, source: 'SLATE' }]);
    expect(filmFramePlan(doc, 24).shots.map((s) => s.name)).toEqual(['A', 'B']);
    expect(filmFramePlan(doc, 52).shots).toEqual([]);
    expect(filmFramePlan(doc, 9999)).toMatchObject({ key: '-', shots: [], strips: [] });
    expect(filmFramePlan(doc, -1).key).toBe('-');
  });

  it('has one key for frames with the same picture, and another when anything changes', () => {
    const { doc, ok } = cut((e) => e.ok('film.shot', { shot: 'B', gap: 12 }));
    const key = (f: number) => filmFrameKey(doc, f);
    // cards and gaps stand still
    expect(key(2)).toBe(key(20));
    expect(key(25)).toBe(key(34));
    expect(key(2)).not.toBe(key(40));
    ok('film.title', { preset: 'CARD', text: 'Later', shot: 'A', frame: 0, length: 24 });
    // fading, standing, fading
    expect(new Set([0, 1, 2].map(key)).size).toBe(3);
    expect(key(11)).toBe(key(12));
    for (const f of [11, 12]) expect(draw(doc, f).data).toEqual(draw(doc, 11).data);
    ok('film.strip_update', { strip: doc.listStrips()[0].id, style: { animation: 'TRACK' } });
    expect(key(11)).not.toBe(key(12));
    // a key is of the options too
    expect(filmFrameKey(doc, 11, { strips: false })).toBe(filmFrameKey(doc, 12, { strips: false }));
  });

  it('asks for no shot under a colour that covers it', () => {
    const { doc, ok } = cut();
    ok('film.strip_add', { type: 'COLOR', color: '#204060', frame_start: 0, frame_length: 24, fade_out: 6 });
    expect(filmFramePlan(doc, 4).shots).toEqual([]);
    expect(filmFramePlan(doc, 21).shots).toHaveLength(1);
    expect(plain(draw(doc, 4))).toEqual(new Set(['32,64,96']));
  });
});

describe('a frame of the film', () => {
  const rich = () =>
    cut((e) => {
      e.ok('film.settings', { title: 'The Boat', author: 'Anna Berg', fade_in: 6, fade_out: 6, aspect: 2 });
      e.ok('film.transition', { shot: 'B', type: 'PUSH', length: 10 });
      e.ok('film.title', { preset: 'OPENING', shot: 'A', frame: 0, length: 24 });
      e.ok('film.title', { preset: 'LOWER_THIRD', text: 'Otto', second: 'Fisherman', shot: 'B', length: 20 });
      e.ok('film.title', { preset: 'CAPTION', text: 'Harbour', shot: 'C', length: 20 });
      e.ok('film.strip_add', {
        type: 'IMAGE',
        image: quarters(e),
        scale: 0.4,
        motion: { scale: 0.5, shift: [0.1, 0] },
        frame_start: 40,
        frame_length: 20,
        blend: 'SCREEN',
      });
      e.ok('film.strip_add', { type: 'ADJUSTMENT', look: { saturation: 0.2 }, frame_start: 50, fade_in: 4 });
      e.ok('film.subtitles', { from: 'CUES', cues: [{ from: 0.5, to: 2.6, text: 'What is that?' }] });
    });

  it('is the same alone, in any order and in another copy of the project', () => {
    const { doc } = rich();
    const frames = [0, 3, 12, 22, 26, 41, 47, 53, 60, 71];
    const played = frames.map((f) => Uint8ClampedArray.from(draw(doc, f, { subtitles: true }).data));
    const other = SceneDoc.fromUpdate(doc.encodeState());
    for (const i of [7, 2, 9, 0, 5, 3, 8, 1, 6, 4])
      expect(draw(other, frames[i], { subtitles: true }).data, `frame ${frames[i]}`).toEqual(played[i]);
    // every one of them shows something else
    expect(new Set(played.map((d) => d.join())).size).toBe(frames.length);
  });

  it('writes nothing into the project, and is opaque', () => {
    const { doc } = rich();
    const before = JSON.stringify(doc.toSnapshot());
    for (const f of [0, 24, 47]) {
      const { data } = draw(doc, f, { subtitles: true });
      for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) throw new Error('not opaque');
    }
    expect(JSON.stringify(doc.toSnapshot())).toBe(before);
  });

  it('is black outside the film and in gaps, and in the fade’s colour where the film comes from it', () => {
    const { doc, ok } = cut((e) => e.ok('film.shot', { shot: 'B', gap: 6 }));
    expect(plain(draw(doc, -5))).toEqual(new Set(['0,0,0']));
    expect(plain(draw(doc, 26))).toEqual(new Set(['0,0,0']));
    ok('film.settings', { fade_in: 10, fade_color: '#ffffff', tail: 5 });
    const [first, last] = [px(draw(doc, 0), 5, 5)[0], px(draw(doc, 10), 5, 5)[0]];
    expect(first).toBeGreaterThan(200);
    expect(last).toBe(44);
    ok('film.settings', { fade_shape: 'IRIS' });
    const iris = draw(doc, 4);
    expect(px(iris, 0, 0)).toEqual([255, 255, 255]);
    expect(px(iris, W / 2, H / 2)).toEqual([44, 46, 50]);
  });

  it('covers what lies outside the film’s shape, whatever stands there', () => {
    const { doc, ok } = cut((e) => e.ok('film.settings', { aspect: 2.4 }));
    ok('film.strip_add', { type: 'IMAGE', image: quarters({ doc } as FilmEditor), fit: 'COVER', scale: 2 });
    const im = draw(doc, 0);
    const bar = Math.round(H * filmFrameShape(doc).y0);
    expect(bar).toBe(14);
    expect(plain(im, 0, 0, W, bar)).toEqual(new Set(['0,0,0']));
    expect(plain(im, 0, H - bar, W, H)).toEqual(new Set(['0,0,0']));
    expect(px(im, 3, bar)).toEqual([220, 200, 90]);
  });

  it('draws strips from the lowest channel up, with their blends', () => {
    const { doc, ok } = cut();
    const add = (color: string, channel: number, more = {}) =>
      ok('film.strip_add', { type: 'COLOR', color, channel, frame_length: 10, ...more });
    add('#ff0000', 1);
    add('#0000ff', 2, { opacity: 0.5 });
    expect(px(draw(doc, 1), 1, 1)).toEqual([128, 0, 128]);
    add('#404040', 3, { blend: 'ADD' });
    expect(px(draw(doc, 1), 1, 1)).toEqual([192, 64, 192]);
    add('#808080', 4, { blend: 'MULTIPLY' });
    expect(px(draw(doc, 1), 1, 1)).toEqual([96, 32, 96]);
    add('#ffffff', 5, { blend: 'SCREEN' });
    expect(px(draw(doc, 1), 1, 1)).toEqual([255, 255, 255]);
    expect(px(draw(doc, 1, { strips: false }), 1, 1)).toEqual([44, 46, 50]);
  });

  it('draws the shots themselves, and a board for one without a camera', () => {
    const { doc } = cut((e) => {
      e.ok('mesh.primitive_cube_add', { size: 2 });
      e.ok('object.light_add', { type: 'SUN', location: [3, -3, 6] });
      e.ok('object.camera_add', { location: [0, -8, 1], rotation: [Math.PI / 2, 0, 0] });
    });
    const camera = doc.listObjects().find((o) => o.type === 'CAMERA')!.id;
    setShots(
      doc,
      getShots(doc).map((s) => (s.name === 'A' ? { ...s, camera } : s)),
    );
    expect(filmFramePlan(doc, 0).shots[0].source).toBe('SHOT');
    const shot = draw(doc, 0);
    expect(px(shot, W / 2, H / 2)).not.toEqual(px(shot, 2, 2));
    // no camera and no board: a card with its name
    expect(filmFramePlan(doc, 30).shots[0].source).toBe('SLATE');
    const card = draw(doc, 30);
    const board = quarters({ doc } as FilmEditor);
    for (const s of getShots(doc)) doc.updateShotFilm(s.id, { board });
    expect(filmFramePlan(doc, 30).shots[0].source).toBe('BOARD');
    expect(px(draw(doc, 30), 3, 3)).toEqual([220, 200, 90]);
    expect(draw(doc, 30).data).not.toEqual(card.data);
    // a board steps back once the shot is filmed, unless boards are asked for
    expect(filmFramePlan(doc, 0).shots[0].source).toBe('SHOT');
    expect(px(draw(doc, 0, { boards: 'ALWAYS' }), 3, 3)).toEqual([220, 200, 90]);
  });
});

describe('transitions', () => {
  it('begin as the old shot and end as the new one, without a jump', () => {
    for (const type of TRANSITION_TYPES) {
      const { doc, ok } = cut();
      // two shots that differ everywhere
      ok('film.strip_add', { type: 'COLOR', color: '#c03020', blend: 'ADD', shot: 'A', frame_length: 24 });
      const [a, b] = [draw(doc, 2), draw(doc, 30)];
      doc.removeStrip(doc.listStrips()[0].id);
      ok('film.transition', { shot: 'B', type, length: 20 });
      const from = draw(doc, 14, { strips: false });
      const to = draw(doc, 33, { strips: false });
      const [pa, pb] = [draw(doc, 2), draw(doc, 40)];
      expect(mean(from, pa), type).toBeLessThan(type === 'DISSOLVE' ? 3 : 2);
      expect(mean(to, pb), type).toBeLessThan(type === 'DISSOLVE' ? 3 : 2);
      expect(a.data.length).toBe(b.data.length);
    }
  });

  it('move steadily: no step is much larger than its neighbours', () => {
    for (const type of ['DISSOLVE', 'WIPE', 'IRIS'] as const) {
      const { doc, ok } = cut();
      ok('film.shot', { shot: 'B', gap: 0 });
      ok('film.transition', { shot: 'A', type, length: 24, color: '#ffffff' });
      const steps: number[] = [];
      for (let f = 0; f < 12; f++) steps.push(px(draw(doc, f), W / 2, 4)[0]);
      // out of white into the card, never back
      for (let i = 1; i < steps.length; i++)
        expect(steps[i], `${type} ${i}`).toBeLessThanOrEqual(steps[i - 1]);
      expect(steps[11]).toBeLessThan(80);
    }
  });
});

describe('the end of a shot', () => {
  /** The middle of what still shows, in shares of the picture. */
  const hole = (im: RenderedImage): number[] => {
    const box = differs(im, {
      ...im,
      data: new Uint8ClampedArray(im.data.length).map((_, i) => (i % 4 === 3 ? 255 : 0)),
    });
    if (!box) return [];
    return [(box[0] + box[2]) / 2 / W, (box[1] + box[3]) / 2 / H];
  };

  it('closes a circle on a place of the picture and leaves the gap empty', () => {
    const { doc, ok } = cut((e) => e.ok('film.shot', { shot: 'B', gap: 6 }));
    const r = ok('film.transition', { shot: 'A', end: true, type: 'IRIS', length: 12, center: [0.25, 0.7] });
    expect(r.shots[0]).toMatchObject({ length: 12, film_frames: [12, 23], empty_frames_after: 6 });
    expect(mean(draw(doc, 11), draw(doc, 2))).toBe(0);
    const [x, y] = hole(draw(doc, 20));
    expect(x).toBeCloseTo(0.25, 1);
    expect(y).toBeCloseTo(0.7, 1);
    expect(plain(draw(doc, 25))).toEqual(new Set(['0,0,0']));
    // the other way round at a beginning
    ok('film.transition', { shot: 'A', type: 'IRIS', length: 12, center: [0.8, 0.2] });
    const [ox, oy] = hole(draw(doc, 1));
    expect(ox).toBeCloseTo(0.8, 1);
    expect(oy).toBeCloseTo(0.2, 1);
  });

  it('goes to a colour, and from one colour to the next across the gap', () => {
    const { doc, ok } = cut((e) => e.ok('film.shot', { shot: 'B', gap: 10 }));
    ok('film.transition', { shot: 'A', end: true, type: 'DISSOLVE', length: 8, color: '#ffffff' });
    expect(plain(draw(doc, 24))).toEqual(new Set(['255,255,255']));
    ok('film.transition', { shot: 'B', type: 'DISSOLVE', length: 8, color: '#000000' });
    const greys = [24, 26, 28, 30, 33].map((f) => px(draw(doc, f), 5, 5)[0]);
    expect(greys).toEqual([...greys].sort((a, b) => b - a));
    expect(greys[0]).toBeGreaterThan(230);
    expect(greys[4]).toBeLessThan(25);
  });

  it('follows what it closes on through the camera of the shot', () => {
    const e = filmEditor();
    e.doc.updateRender({ resolution_x: 1920, resolution_y: 1080 });
    e.ok('mesh.primitive_cube_add', { size: 0.5, location: [1.5, 0, 0.8], name: 'Lamp' });
    e.ok('object.camera_add', { location: [0, -8, 0], rotation: [Math.PI / 2, 0, 0] });
    const camera = e.doc.listObjects().find((o) => o.type === 'CAMERA')!;
    e.ok('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 24 });
    setShots(
      e.doc,
      getShots(e.doc).map((s) => ({ ...s, camera: camera.id })),
    );
    e.ok('film.transition', { shot: 'A', end: true, type: 'IRIS', length: 12, center: 'Lamp' });
    const [x, y] = hole(draw(e.doc, 20));
    expect(x).toBeGreaterThan(0.55);
    expect(y).toBeLessThan(0.45);
    const lamp = e.doc.listObjects().find((o) => o.name === 'Lamp')!;
    e.doc.updateObject(lamp.id, { location: [-1.5, 0, 0.8] });
    expect(hole(draw(e.doc, 20))[0]).toBeLessThan(0.45);
    // a light of a swarm is where it flies, not where the swarm stands
    e.ok('fx.swarm', {
      name: 'Firefly',
      count: 1,
      wander: 0,
      lamps: 0,
      path: [
        { frame: 1, at: [-1.5, 0, 0.8], form: 'FILL', radius: 0 },
        { frame: 24, at: [1.5, 0, -0.8], form: 'FILL', radius: 0 },
      ],
    });
    const { shots } = e.ok('film.transition', {
      shot: 'A',
      end: true,
      type: 'IRIS',
      length: 12,
      center: 'Firefly',
    });
    expect(shots[0].closes_at[0]).toBeGreaterThan(0.55);
    expect(shots[0].closes_at[1]).toBeGreaterThan(0.6);
    const [u, v] = hole(draw(e.doc, 21));
    expect(u).toBeGreaterThan(0.55);
    expect(v).toBeGreaterThan(0.55);
    expect(e.no('film.transition', { shot: 'A', end: true, type: 'IRIS', center: 'Nobody' })).toMatch(
      /Nobody/,
    );
    expect(e.no('film.transition', { shot: 'A', type: 'WIPE', center: 'Lamp' })).toMatch(/IRIS/);
  });
});

describe('titles in the picture', () => {
  /** What a title changes of the picture under it, in shares of the height. */
  const inkOf = (doc: SceneDoc, frame: number, w = W * 2, h = H * 2): number[] | null => {
    const box = differs(
      draw(doc, frame, { width: w, height: h }),
      draw(doc, frame, { width: w, height: h, strips: false }),
    );
    return box && box.map((v) => v / h);
  };

  it('stand where the layout says, in every face, alignment and shape', () => {
    for (const [aspect, style] of [
      [null, { align: 'LEFT', x: 0.1, y: 0.2 }],
      [null, { align: 'RIGHT', x: 0.9, font: 'ROUNDED', tracking: 0.1 }],
      [1, { align: 'CENTER', x: 0.5, y: 0.9, font: 'ROUNDED' }],
    ] as const) {
      const { doc, ok } = cut((e) => e.ok('film.settings', { aspect }));
      const r = ok('film.strip_add', {
        type: 'TITLE',
        text: 'HILL and Home\n{0.5}by the MILL',
        frame_length: 20,
        style: { ...style, size: 0.12, shadow: 0, animation: 'NONE' },
      });
      const s = doc.getStrip(r.strip)!;
      const box = layoutTitle(s.text, s.style, filmFrameShape(doc), titleFace(doc, s.style)).box!;
      const ink = inkOf(doc, 3)!;
      // the letters fill their box to within their side bearings
      const near = 0.12 * 0.12;
      expect(ink[0]).toBeGreaterThan(box.x0 - near);
      expect(ink[0]).toBeLessThan(box.x0 + near + 0.01);
      expect(ink[2]).toBeGreaterThan(box.x1 - near - 0.01);
      expect(ink[2]).toBeLessThan(box.x1 + near);
      expect(ink[1]).toBeGreaterThan(box.y0 - near);
      expect(ink[3]).toBeLessThan(box.y1 + near);
    }
  });

  it('are the same picture at every size of the film', () => {
    const { doc } = cut((e) =>
      e.ok('film.title', { preset: 'BIG_WORD', text: 'Splash!', shot: 'A', frame: 0, style: { shadow: 0 } }),
    );
    const small = inkOf(doc, 5, 320, 180)!;
    const large = inkOf(doc, 5, 1280, 720)!;
    small.forEach((v, i) => expect(Math.abs(v - large[i])).toBeLessThan(0.012));
  });

  it('keep credits in two columns off the side bars of a narrow film', () => {
    for (const aspect of [0.8, 1, 9 / 16]) {
      const { doc, ok } = cut((e) => e.ok('film.settings', { aspect }));
      const r = ok('film.credits', {
        style: 'CARDS',
        auto: false,
        sections: [
          {
            heading: 'Voices',
            entries: [{ role: 'Assistant to the harbour master', names: ['Bartholomew van der Westhuizen'] }],
          },
        ],
      });
      const s = doc.getStrip(r.strips[0].strip)!;
      const shape = filmFrameShape(doc);
      const box = layoutTitle(s.text, s.style, shape, titleFace(doc, s.style)).box!;
      expect(box.x0).toBeGreaterThan(shape.x0 * shape.aspect);
      expect(box.x1).toBeLessThan(shape.x1 * shape.aspect);
    }
  });

  it('set small capitals wider, and the film’s title over a roll in the title face', () => {
    const { doc, ok } = cut((e) => e.ok('film.settings', { title: 'The Boat' }));
    const r = ok('film.credits', {
      style: 'ROLL',
      auto: false,
      sections: [{ heading: 'Voices', entries: [{ names: ['Anna'] }] }],
    });
    const s = doc.getStrip(r.strips[0].strip)!;
    const l = layoutTitle(s.text, s.style, 16 / 9);
    expect(l.runs.map((x) => [x.text, x.face, x.tracking > s.style.tracking])).toEqual([
      ['The Boat', 'ROUNDED', false],
      ['VOICES', null, true],
      ['Anna', null, false],
    ]);
  });

  it('roll by whole pixels, from below the picture until they are out at the top', () => {
    const { doc, ok } = cut();
    const r = ok('film.credits', {
      style: 'ROLL',
      auto: false,
      title: '',
      sections: [{ entries: [{ names: ['Anna Berg', 'Otto Holm'] }] }],
    });
    const s = filmStrips(doc, filmTimeline(doc)).find((x) => x.strip.id === r.strips[0].strip)!;
    const box = (f: number) =>
      differs(
        draw(doc, f, { width: 480, height: 270 }),
        draw(doc, f, { width: 480, height: 270, strips: false }),
      );
    expect(box(s.start)).toBeNull();
    const mid = s.start + Math.round(s.length * 0.5);
    const [a, b, c] = [box(mid)!, box(mid + 1)!, box(mid + 2)!];
    expect(a[1] - b[1]).toBe(b[1] - c[1]);
    expect(a[1] - b[1]).toBeGreaterThan(0);
    expect(a[3] - a[1]).toBe(b[3] - b[1]);
    const last = box(s.start + s.length - 1);
    expect(last === null || last[3] < 270 * 0.1).toBe(true);
  });

  it('never roll unevenly when a whole number of pixels fits', () => {
    const steps = new Set<number>();
    for (let i = 1; i < 300; i++) steps.add(rollPixels(900, 301, i) - rollPixels(900, 301, i - 1));
    expect(steps).toEqual(new Set([3]));
    expect(rollPixels(1000, 300, 300)).toBe(1000);
  });

  it('come letter by letter, line by line, and with their letters parting', () => {
    const ink = (doc: SceneDoc, f: number) => mean(draw(doc, f), draw(doc, f, { strips: false }));
    const make = (animation: string, fade_in: number) =>
      cut((e) =>
        e.ok('film.strip_add', {
          type: 'TITLE',
          text: 'Harbour\nof Skagen',
          frame_length: 24,
          fade_in,
          style: { animation, size: 0.2, shadow: 0 },
        }),
      ).doc;
    for (const [animation, fade] of [
      ['TYPE', 0],
      ['RISE', 10],
    ] as const) {
      const doc = make(animation, fade);
      const seen = [0, 3, 6, 9, 16, 20].map((f) => ink(doc, f));
      for (let i = 1; i < 5; i++)
        expect(seen[i], `${animation} ${i}`).toBeGreaterThanOrEqual(seen[i - 1] * 0.98);
      expect(seen[0]).toBeLessThan(seen[4] * 0.4);
      expect(seen[5]).toBeCloseTo(seen[4], 6);
    }
    const doc = make('TRACK', 0);
    const wide = (f: number) => {
      const b = differs(draw(doc, f), draw(doc, f, { strips: false }))!;
      return b[2] - b[0];
    };
    expect(wide(22)).toBeGreaterThan(wide(0));
  });
});

describe('images in the picture', () => {
  it('fill the frame exactly, and end a move where it says', () => {
    const { doc, ok } = cut();
    const image = quarters({ doc } as FilmEditor);
    const r = ok('film.strip_add', { type: 'IMAGE', image, frame_length: 20 });
    const im = draw(doc, 4);
    expect(px(im, 0, 0)).toEqual([220, 200, 90]);
    expect(px(im, W - 1, H - 1)).toEqual([20, 40, 90]);
    ok('film.strip_update', { strip: r.strip, scale: 0.5, motion: { shift: [0.5, 0] } });
    const at = (f: number) => differs(draw(doc, f), draw(doc, f, { strips: false }))!;
    expect(at(0)).toEqual([W / 4, H / 4, (W * 3) / 4, (H * 3) / 4]);
    expect(at(19)[0]).toBe(W / 4 + H / 2);
    // it sets off and arrives softly
    expect(at(1)[0] - at(0)[0]).toBeLessThan(at(10)[0] - at(9)[0] + 1);
    ok('film.strip_update', { strip: r.strip, motion: null });
    expect(at(19)[0]).toBe(W / 4);
  });

  it('are left out when they cannot be read', () => {
    const { doc, ok } = cut();
    const id = doc.addImage({
      name: 'x',
      mime: 'image/png',
      width: 4,
      height: 4,
      data: new Uint8Array([1, 2, 3]),
    });
    ok('film.strip_add', { type: 'IMAGE', image: id, frame_length: 20 });
    expect(draw(doc, 2).data).toEqual(draw(doc, 2, { strips: false }).data);
  });
});

describe('what lies over the picture', () => {
  it('laid over the shot is the film’s frame', () => {
    const { doc, ok } = cut((e) =>
      e.ok('film.settings', { aspect: 2.2, title: 'The Boat', fade_in: 8, fade_out: 0 }),
    );
    ok('film.title', { preset: 'OPENING', shot: 'A', frame: 0, length: 24 });
    ok('film.strip_add', { type: 'COLOR', color: '#203040', opacity: 0.4, channel: 1, frame_length: 24 });
    ok('film.subtitles', { from: 'CUES', cues: [{ from: 0, to: 1, text: 'Look!' }] });
    for (const f of [3, 14]) {
      const o = { width: W, height: H, subtitles: true };
      const want = draw(doc, f, o);
      const over = renderFilmOverlay(doc, f, o)!;
      expect(over.exact).toBe(true);
      const shot = px(draw(doc, 60, { strips: false }), W / 2, 20);
      let worst = 0;
      // where the card is plain grey
      for (const [x, y] of [
        [W - 3, 20],
        [W / 2, 48],
        [W / 2 + 7, 50],
        [W / 2, 96],
        [4, 2],
      ]) {
        const i = (y * W + x) * 4;
        const a = over.image.data[i + 3] / 255;
        px(want, x, y).forEach((v, k) => {
          worst = Math.max(worst, Math.abs(v - (over.image.data[i + k] * a + shot[k] * (1 - a))));
        });
      }
      expect(worst).toBeLessThan(4);
    }
    ok('film.settings', { aspect: null, fade_in: 0 });
    expect(renderFilmOverlay(doc, 60, { width: W, height: H })).toBeNull();
  });
});

describe('memory', () => {
  it('grows with the size of the picture and with what lies over the shots', () => {
    const { doc, ok } = cut();
    const at = (width: number, height: number) => estimateFilmFrameBytes(doc, { width, height });
    const bare = at(1280, 720);
    expect(bare).toBeGreaterThan(1280 * 720 * 4 * 3);
    expect(at(1920, 1080)).toBeGreaterThan(bare);
    ok('film.title', { preset: 'CARD', text: 'Later', shot: 'A' });
    const titled = at(1280, 720);
    expect(titled).toBeGreaterThan(bare);
    ok('film.strip_add', { type: 'IMAGE', image: quarters({ doc } as FilmEditor, 512, 288) });
    expect(at(1280, 720)).toBeGreaterThan(titled);
  });
});

describe('the whole film at a glance', () => {
  it('shows frames of every shot with room for their labels', () => {
    const { doc } = cut();
    expect(filmSheetFrames(doc).map((f) => [f.name, f.frame, f.timecode])).toEqual([
      ['A', 12, '00:00:00:12'],
      ['B', 36, '00:00:01:12'],
      ['C', 60, '00:00:02:12'],
    ]);
    expect(filmSheetFrames(doc, { per_shot: 3 })).toHaveLength(9);
    expect(filmSheetFrames(doc, { shots: ['B'] })).toHaveLength(1);
    expect(filmSheetFrames(doc, { frames: [0, 70] }).map((f) => f.name)).toEqual(['A', 'C']);
    const entry = createExportRenderDocument(doc);
    const bare = filmContactSheet(entry, { width: 160, columns: 3, labels: false });
    const sheet = filmContactSheet(entry, { width: 160, columns: 3 });
    expect([bare.width, bare.height]).toEqual([3 * 164 + 4, 90 + 8]);
    expect(sheet.height).toBeGreaterThan(bare.height);
    const grey = filmContactSheet(entry, { width: 160, columns: 3, grey: true });
    for (let i = 0; i < grey.data.length; i += 4)
      if (grey.data[i] !== grey.data[i + 1] || grey.data[i] !== grey.data[i + 2]) throw new Error('coloured');
    expect(() => filmContactSheet(createExportRenderDocument(SceneDoc.create({ empty: true })))).toThrow(
      /no shots/,
    );
  });

  it('finds the few colours of a picture, from its top to its bottom', () => {
    const data = new Uint8ClampedArray(40 * 40 * 4);
    for (let i = 0; i < 1600; i++) data.set(i < 480 ? [120, 170, 230, 255] : [60, 120, 50, 255], i * 4);
    expect(pictureSwatches({ width: 40, height: 40, data })).toEqual([
      { color: '#78aae6', share: 0.3, height: 0.15 },
      { color: '#3c7832', share: 0.7, height: 0.65 },
    ]);
  });

  it('gives every shot its time in the colour script, and cards no colours', () => {
    const { doc } = cut();
    const s = colorScript(createExportRenderDocument(doc), { width: 300, height: 60 });
    expect([s.image.width, s.image.height]).toEqual([300, 60]);
    expect(s.shots.map((x) => [x.name, x.start, x.length, x.colors.length])).toEqual([
      ['A', 0, 24, 0],
      ['B', 24, 24, 0],
      ['C', 48, 24, 0],
    ]);
  });

  it('keeps the shape of the frame in small pictures', () => {
    expect(frameShape(320, 181, 16 / 9, null).aspect).toBe(16 / 9);
    expect(frameShape(100, 100, 16 / 9, null).aspect).toBe(1);
  });
});
