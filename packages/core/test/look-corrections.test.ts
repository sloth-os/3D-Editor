import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  cleanCorrection,
  codeLight,
  completeLook,
  correctionAmount,
  correctionMask,
  correctLight,
  createCube,
  createEditorState,
  createExportRenderDocument,
  createOperatorRegistry,
  createPlane,
  createUVSphere,
  defaultLook,
  depthCode,
  filmOfLight,
  finalLook,
  finishShotLight,
  isNeutralLook,
  lookWords,
  MATTE_RANKS,
  mixLooks,
  placeCorrections,
  releaseRenderBuffers,
  renderShotLight,
  renderShotPicture,
  SceneDoc,
  setShots,
  shapeAt,
  shotPictureKey,
  stackCorrections,
  type KeptLight,
  type LookCorrection,
  type OperatorContext,
  type PlacedCorrection,
} from '../src';
import { lookCamera } from './render-desk-helpers';

/* Corrections with a place: changes of the light in one part of a shot's picture (look/corrections.ts). */

afterEach(() => releaseRenderBuffers());

const W = 60;
const H = 40;
const SEEN = { exposure: 1, view: 'STANDARD' } as const;

/** A grey picture: Ball in its left half, 2 m away, Wall in the right one, 10 m away; one column is half and half. */
function halves(color = [0.18, 0.18, 0.18]): KeptLight {
  const n = W * H;
  const film = new Float32Array(n * 4);
  const thing = new Uint16Array(n * MATTE_RANKS);
  const count = new Uint8Array(n * MATTE_RANKS);
  const depth = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    film.set([color[0], color[1], color[2], 1], i * 4);
    const x = i % W;
    thing.set([x < 30 ? 1 : 2, x < 30 ? 2 : 1], i * MATTE_RANKS);
    count.set(x === 29 ? [2, 2] : [4, 0], i * MATTE_RANKS);
    depth[i] = depthCode(x < 30 ? 2 : 10);
  }
  return {
    width: W,
    height: H,
    ...codeLight(film, W, H),
    depth,
    things: { names: ['', 'Ball', 'Wall'], samples: 4, thing, count },
  };
}

const placed = (c: Partial<PlacedCorrection>): PlacedCorrection => ({
  name: 'Test',
  adjust: { exposure: 1 },
  amount: 1,
  not: [],
  ...c,
});
const filmOf = (l: KeptLight) => filmOfLight(l, new Float32Array(l.width * l.height * 4));
const at = (film: ArrayLike<number>, x: number, y: number, c = 0) => film[(y * W + x) * 4 + c];

/** How many times brighter a correction makes the picture at a place. */
function gained(c: Partial<PlacedCorrection>, x: number, y = 20, light = halves()) {
  const film = filmOf(light);
  const was = at(film, x, y);
  correctLight(film, light, [placed(c)], SEEN);
  return at(film, x, y) / was;
}

describe('where a correction is', () => {
  it('goes by who is there, by halves where two share a pixel', () => {
    expect(gained({ who: ['Ball'] }, 10)).toBeCloseTo(2, 3);
    expect(gained({ who: ['Ball'] }, 50)).toBe(1);
    expect(gained({ who: ['Ball'] }, 29)).toBeCloseTo(1.5, 1);
    expect(gained({ who: ['Ball'], not: ['who'] }, 10)).toBe(1);
    expect(gained({ who: ['Ball'], not: ['who'] }, 50)).toBeCloseTo(2, 3);
    expect(gained({ who: ['Nobody'] }, 10)).toBe(1);
  });

  it('goes by the distance, and by several things at once', () => {
    expect(gained({ depth: { to: 5, soft: 1 } }, 10)).toBeCloseTo(2, 3);
    expect(gained({ depth: { to: 5, soft: 1 } }, 50)).toBe(1);
    expect(gained({ depth: { from: 5, soft: 1 } }, 50)).toBeCloseTo(2, 3);
    // in the middle of its edge half of it is changed
    expect(gained({ depth: { from: 10, soft: 2 } }, 50)).toBeCloseTo(1.5, 1);
    expect(gained({ who: ['Ball'], depth: { from: 5, soft: 1 } }, 10)).toBe(1);
  });

  it('goes by areas of the picture that run out softly', () => {
    const mask = (shape: Partial<NonNullable<PlacedCorrection['shape']>>, not = false) => {
      const l = halves();
      const whole = {
        kind: 'ELLIPSE',
        soft: 0.5,
        x: 0.5,
        y: 0.5,
        width: 0.6,
        height: 0.6,
        angle: 0,
      } as const;
      const c = placed({ shape: { ...whole, ...shape }, ...(not && { not: ['shape'] as const }) });
      const m = correctionMask(c, filmOf(l), l, SEEN);
      return (x: number, y: number) => m[y * W + x];
    };
    const round = mask({});
    expect(round(30, 20)).toBeCloseTo(1, 2);
    expect(round(2, 20)).toBe(0);
    const edge = [30, 34, 38, 42, 46, 50].map((x) => round(x, 20));
    expect(edge).toEqual([...edge].sort((a, b) => b - a));
    // (all of it at the outline itself is a half: 0.3 of the height is 12 pixels)
    expect(round(42, 20)).toBeGreaterThan(0.35);
    expect(round(41, 20)).toBeGreaterThan(0.5);
    expect(mask({}, true)(30, 20)).toBeCloseTo(0, 2);
    expect(mask({}, true)(2, 20)).toBe(1);
    const box = mask({ kind: 'RECTANGLE', soft: 0.05, width: 1.2, height: 0.3 });
    expect([box(30, 20), box(50, 20), box(30, 30)]).toEqual([1, 1, 0]);
    // turned by a quarter it stands
    const stands = mask({ kind: 'RECTANGLE', soft: 0.05, width: 1.2, height: 0.3, angle: 90 });
    expect([stands(30, 20), stands(50, 20), stands(30, 35)]).toEqual([1, 0, 1]);
    const corner = mask({
      kind: 'OUTLINE',
      soft: 0.02,
      width: 1.5,
      height: 1,
      points: [
        [-1, -1],
        [1, -1],
        [-1, 1],
      ],
    });
    expect([corner(8, 8), corner(50, 32)]).toEqual([1, 0]);
  });

  it('goes by colours as the picture shows them', () => {
    const red = halves([0.3, 0.05, 0.04]);
    expect(gained({ colour: { hue: 0, hue_range: 20, soft: 0.1 } }, 10, 20, red)).toBeCloseTo(2, 2);
    expect(gained({ colour: { hue: 200, hue_range: 20, soft: 0.1 } }, 10, 20, red)).toBe(1);
    // grey has no hue, and lies in the middle
    expect(gained({ colour: { hue: 0, hue_range: 180, soft: 0.1 } }, 10)).toBe(1);
    expect(gained({ colour: { brightness: [0.3, 0.6], soft: 0.1 } }, 10)).toBeCloseTo(2, 2);
    expect(gained({ colour: { brightness: [0.8, 1], soft: 0.1 } }, 10)).toBe(1);
    expect(gained({ colour: { saturation: [0, 0.2], soft: 0.1 } }, 10)).toBeCloseTo(2, 2);
  });

  it('is nowhere when what it follows is not before the camera', () => {
    expect(gained({ shape: null }, 10)).toBe(1);
    expect(gained({ shape: null, not: ['shape'] }, 10)).toBeCloseTo(2, 3);
  });
});

describe('what a correction does', () => {
  const change = (adjust: LookCorrection['adjust'], color: number[], amount = 1) => {
    const l = halves(color);
    const film = filmOf(l);
    correctLight(film, l, [placed({ adjust, amount })], SEEN);
    return [0, 1, 2].map((c) => at(film, 10, 20, c));
  };

  it('changes the light by its share of the numbers', () => {
    expect(change({ exposure: 2 }, [0.18, 0.18, 0.18], 0.5)[0]).toBeCloseTo(0.36, 3);
    const grey = change({ saturation: 0 }, [0.4, 0.1, 0.1]);
    expect(grey[0]).toBeCloseTo(grey[2], 4);
    // contrast holds middle grey and parts what is about it
    expect(change({ contrast: 1.5 }, [0.18, 0.18, 0.18])[0]).toBeCloseTo(0.18, 3);
    expect(change({ contrast: 1.5 }, [0.36, 0.36, 0.36])[0]).toBeCloseTo(0.18 * 2 ** 1.5, 2);
    expect(change({ contrast: 1.5 }, [0.09, 0.09, 0.09])[0]).toBeCloseTo(0.18 / 2 ** 1.5, 2);
    const warm = change({ temperature: 0.5 }, [0.18, 0.18, 0.18]);
    expect(warm[0]).toBeGreaterThan(warm[2] * 1.1);
    // the wheels of the dark leave the bright alone
    const blue = { shadows: [1, 1, 2] as [number, number, number] };
    expect(change(blue, [0.01, 0.01, 0.01])[2]).toBeCloseTo(0.02, 3);
    expect(change(blue, [0.9, 0.9, 0.9])[2]).toBeCloseTo(0.9, 2);
  });

  it('blurs what it covers without letting in what is beside it', () => {
    // the wall is white, the ball black with one bright dot
    const l = halves();
    const grey = (v: number) => codeLight(new Float32Array([v, v, v, 1]), 1, 1).rgb[0];
    for (let i = 0; i < W * H; i++) l.rgb.fill(grey(i % W < 30 ? 0.01 : 5), i * 3, i * 3 + 3);
    l.rgb.fill(grey(1), (20 * W + 10) * 3, (20 * W + 10) * 3 + 3);
    const film = filmOf(l);
    correctLight(film, l, [placed({ who: ['Ball'], adjust: { blur: 90 } })], SEEN);
    expect(at(film, 10, 20)).toBeLessThan(0.3);
    expect(at(film, 12, 20)).toBeGreaterThan(0.011);
    expect(at(film, 27, 35)).toBeLessThan(0.05);
    expect(at(film, 40, 20)).toBeCloseTo(5, 1);
  });

  it('comes and goes with its frames', () => {
    const c = { name: 'A', where: {}, adjust: {}, amount: 0.8, from: 10, to: 20 };
    expect([9, 10, 20, 21].map((f) => correctionAmount(c, f))).toEqual([0, 0.8, 0.8, 0]);
    const soft = [9, 10, 12, 15, 18, 20, 21].map((f) => correctionAmount({ ...c, fade: 4 }, f));
    expect(soft[0]).toBe(0);
    expect(soft[1]).toBeGreaterThan(0);
    expect(soft[2]).toBeGreaterThan(soft[1]);
    expect(soft[3]).toBe(0.8);
    expect(soft[5]).toBeCloseTo(soft[1], 6);
    const k = { x: 0, y: 0, width: 1, height: 1, angle: 0 };
    const shape = {
      kind: 'ELLIPSE' as const,
      soft: 0.5,
      keys: [
        { ...k, frame: 10 },
        { ...k, frame: 20, x: 1 },
      ],
    };
    expect([0, 10, 15, 30].map((f) => shapeAt(shape, f).x)).toEqual([0, 0, 0.5, 1]);
  });
});

describe('corrections in a look', () => {
  const c = (name: string, exposure: number, amount = 1): LookCorrection => ({
    name,
    where: {},
    adjust: { exposure },
    amount,
  });

  it('add up from the film to the shot, one of the same name in place of the other', () => {
    expect(stackCorrections([c('A', 1), c('B', 1)], null, [c('B', 2), c('C', 3)])).toEqual([
      c('A', 1),
      c('B', 2),
      c('C', 3),
    ]);
    expect(stackCorrections(undefined, null)).toBeUndefined();
  });

  it('are absent from a look without any, kept whole and in range by others', () => {
    expect('corrections' in completeLook({ corrections: [] })).toBe(false);
    expect(defaultLook()).toEqual(completeLook({}));
    const wild = { name: 'A', where: { who: 3 }, adjust: { exposure: 99, blur: 0, hue: 1 }, amount: 7 };
    expect(cleanCorrection(wild as never)).toEqual({
      name: 'A',
      where: {},
      adjust: { exposure: 6 },
      amount: 1,
    });
    expect(cleanCorrection({ name: '', where: {}, adjust: {}, amount: 1 })).toBeNull();
    const look = completeLook({ corrections: [c('A', 1)] });
    expect(isNeutralLook(look)).toBe(false);
    expect(lookWords(look)).toBe('1 correction of a part of the picture');
    const mixed = mixLooks(defaultLook(), look, 0.25);
    expect(mixed.corrections).toEqual([c('A', 1, 0.25)]);
    expect('corrections' in mixLooks(defaultLook(), defaultLook(), 0.25)).toBe(false);
  });
});

/** A ball before a box on a floor, seen by a shot whose camera moves aside. */
function stage() {
  const doc = SceneDoc.create({ empty: true });
  const add = (name: string, mesh: ReturnType<typeof createCube>, location: [number, number, number]) =>
    doc.addObject({
      type: 'MESH',
      name,
      data: doc.addMesh(name, mesh),
      material_slots: [doc.addMaterial({ name, base_color: [0.5, 0.45, 0.4, 1], roughness: 0.8 })],
      location,
    });
  add('Floor', createPlane({ size: 30 }), [0, 0, 0]);
  const ball = add('Ball', createUVSphere({ segments: 16, ring_count: 8, radius: 1 }), [-1.5, 0, 1]);
  const box = add('Box', createCube({ size: 1.6 }), [1.5, 2, 0.8]);
  doc.addObject({
    type: 'LIGHT',
    name: 'Sun',
    data: doc.addLight({ name: 'Sun', type: 'SUN', energy: 3 }),
    rotation_euler: [0.7, 0.3, 0],
  });
  const camera = lookCamera(doc, [0, -9, 2], [0, 0, 1]);
  const shot = { id: 'AAAAAAAAAAAAAAAA', name: '1A', camera, frame_start: 1, frame_end: 21 };
  setShots(doc, [shot]);
  doc.updateShotFilm(shot.id, { scene: '1' });
  doc.updateRender({ resolution_x: 64, resolution_y: 36 });
  const reports: string[] = [];
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: (level, message) => void (level === 'WARNING' && reports.push(message)),
  };
  const reg = createOperatorRegistry();
  const run = (id: string, p: object) => reg.run<Record<string, any>>(ctx, id, p);
  const ok = (id: string, p: object = {}) => {
    reports.length = 0;
    const r = run(id, p);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result as Record<string, any>;
  };
  const error = (id: string, p: object) => {
    const r = run(id, p);
    return r.ok ? null : r.error;
  };
  const undo = new Y.UndoManager(doc.sharedTypes(), {
    trackedOrigins: new Set([doc.origin]),
    captureTimeout: 0,
  });
  return { doc, ok, error, reports, undo, shot, ball, box, camera };
}

describe('look.correction_set and look.correction_remove', () => {
  it('make, change and take away a correction, each in one undo step, and say what they did', () => {
    const { doc, ok, error, reports, undo, shot } = stage();
    const made = ok('look.correction_set', { id: '1A', name: 'Ball', who: 'Ball', exposure: 1 });
    expect(made).toMatchObject({ made: true, where: 'Ball', does: '+1 stops', corrections: ['Ball'] });
    expect(made.measured.covers_pct).toBeGreaterThan(3);
    expect(made.measured.covers_pct).toBeLessThan(40);
    expect(made.measured.brightness_pct.with).toBeGreaterThan(made.measured.brightness_pct.without * 1.15);
    const again = ok('look.correction_set', { id: '1A', name: 'Ball', saturation: 0.5, amount: 0.5 });
    expect(again).toMatchObject({ made: false, does: '+1 stops, saturation 0.5', amount: 0.5 });
    expect(finalLook(doc, shot.id).corrections).toHaveLength(1);
    undo.undo();
    expect(finalLook(doc, shot.id).corrections![0]).toMatchObject({ amount: 1, adjust: { exposure: 1 } });
    undo.undo();
    expect(finalLook(doc, shot.id).corrections).toBeUndefined();
    undo.redo();
    // another look over it leaves it where it is
    ok('look.apply_preset', { preset: 'noir', target: 'shot', id: '1A' });
    expect(finalLook(doc, shot.id).corrections).toHaveLength(1);
    expect(ok('look.describe', { target: 'shot', id: '1A' }).corrections).toEqual([
      { name: 'Ball', of: 'shot', where: 'Ball', does: '+1 stops', amount: 1 },
    ]);
    ok('look.correction_set', { id: '1A', name: 'None', who: 'Sun' });
    expect(reports.join(' ')).toMatch(/changes nothing yet.*nowhere in the picture/);
    expect(ok('look.correction_remove', { id: '1A', name: 'None' }).corrections).toEqual(['Ball']);
    expect(error('look.correction_remove', { id: '1A', name: 'None' })).toContain('it has Ball');
    ok('look.correction_remove', { id: '1A' });
    expect(error('look.correction_remove', { id: '1A' })).toContain('no corrections of its own');
  });

  it('a shot starts from what its scene or the film says, and can switch it off', () => {
    const { doc, ok, shot } = stage();
    ok('look.correction_set', { target: 'film', name: 'Floor', who: 'Floor', exposure: -1 });
    ok('look.correction_set', { target: 'scene', id: '1', name: 'Box', who: 'Box', exposure: 1 });
    expect(finalLook(doc, shot.id).corrections!.map((c) => c.name)).toEqual(['Floor', 'Box']);
    ok('look.correction_set', { id: '1A', name: 'Floor', amount: 0 });
    const all = finalLook(doc, shot.id).corrections!;
    expect(all[0]).toMatchObject({ name: 'Floor', amount: 0, adjust: { exposure: -1 } });
    expect(ok('look.describe', { target: 'shot', id: '1A' }).corrections.map((c: any) => c.of)).toEqual([
      'shot',
      'above',
    ]);
    ok('look.correction_remove', { id: '1A' });
    expect(doc.getShotFilm(shot.id).look).toBeNull();
  });

  it('refuse what cannot be, in words that help', () => {
    const { ok, error, doc, shot } = stage();
    const no = (p: object) => error('look.correction_set', { id: '1A', name: 'X', ...p });
    expect(no({ who: 'bal' })).toContain('near it are Ball');
    expect(no({ depth: { from: 5, to: 2 } })).toContain('less than');
    expect(no({ colour: {} })).toContain('needs a hue');
    expect(no({ not: ['who'] })).toContain('tied to no who');
    expect(no({ shape: { kind: 'OUTLINE' } })).toContain('needs its points');
    expect(no({ frame: 50 })).toContain('runs from frame 1 to 21');
    expect(no({ key: true })).toContain('give shape');
    expect(no({ from: 9, to: 3 })).toContain('after');
    expect(error('look.correction_set', { target: 'strip', name: 'X', exposure: 1 })).toContain(
      'id is missing',
    );
    expect(doc.getShotFilm(shot.id).look).toBeNull();
    ok('film.approve', { shots: ['1A'] });
    expect(no({ exposure: 1 })).toMatch(/approved/i);
  });

  it('a shape goes with what it follows, wherever it is given', () => {
    const { doc, ok, shot, camera } = stage();
    for (const [index, to] of [3, -6].entries())
      doc.setFCurve({
        target_type: 'object',
        target_id: camera,
        path: 'location',
        index,
        keyframes: [
          { frame: 1, value: [0, -9][index], interpolation: 'LINEAR' },
          { frame: 21, value: to, interpolation: 'LINEAR' },
        ],
        extrapolation: 'CONSTANT',
        mute: false,
      });
    const r = ok('look.correction_set', {
      id: '1A',
      name: 'Ball',
      shape: { follow: 'Ball' },
      frame: 1,
      exposure: 1,
    });
    expect(r.where).toBe('an ellipse that goes with Ball');
    const place = (frame: number) =>
      placeCorrections(doc, finalLook(doc, shot.id), shot, frame, 64 / 36)[0].shape!;
    const [a, b] = [place(1), place(21)];
    expect(b.x).toBeLessThan(a.x - 0.05);
    expect(b.height).toBeGreaterThan(a.height * 1.2);
    // moved by hand at a frame it keeps its distance from the ball
    ok('look.correction_set', { id: '1A', name: 'Ball', frame: 1, shape: { x: r.shape_at_frame.x + 0.1 } });
    expect(place(1).x - a.x).toBeCloseTo(0.1, 3);
    expect(place(21).x - b.x).toBeGreaterThan(0.1);
    // let go, it stays where it was at that frame
    const was = place(1);
    ok('look.correction_set', { id: '1A', name: 'Ball', frame: 1, shape: { follow: null } });
    for (const f of [1, 21]) {
      expect(place(f).x).toBeCloseTo(was.x, 2);
      expect(place(f).width).toBeCloseTo(was.width, 2);
    }
    // and moves between keys
    ok('look.correction_set', { id: '1A', name: 'Ball', frame: 21, key: true, shape: { x: 0.9 } });
    expect(place(21).x).toBeCloseTo(0.9, 4);
    expect(place(11).x).toBeCloseTo((place(1).x + 0.9) / 2, 1);
  });

  it('an outline is given by its corners in the picture', () => {
    const { doc, ok, shot } = stage();
    ok('look.correction_set', {
      id: '1A',
      name: 'Patch',
      exposure: 1,
      shape: {
        points: [
          [0.2, 0.2],
          [0.6, 0.2],
          [0.6, 0.8],
          [0.2, 0.8],
        ],
      },
    });
    const s = placeCorrections(doc, finalLook(doc, shot.id), shot, 1, 2)[0].shape!;
    expect(s).toMatchObject({ kind: 'OUTLINE', x: 0.4, y: 0.5, height: 0.6, width: 0.8 });
    expect(s.points).toEqual([
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]);
  });
});

describe('the picture of a shot with corrections', () => {
  it('is the same from light that was kept, which another correction does not make stale', () => {
    const { doc, ok, shot } = stage();
    const opts = { width: 64, height: 36, quality: 'draft' } as const;
    const key = () => shotPictureKey(createExportRenderDocument(doc), shot, 11, opts);
    const before = key();
    const kept = renderShotLight(createExportRenderDocument(doc), shot, 11, { ...opts, keep: true });
    ok('look.correction_set', { id: '1A', name: 'Box', who: 'Box', exposure: 1.5, shape: { follow: 'Box' } });
    ok('look.correction_set', { id: '1A', name: 'Far', depth: { from: 12 }, exposure: -2, blur: 30 });
    const after = key();
    expect(after.light).toBe(before.light);
    expect(after.key).not.toBe(before.key);
    const entry = createExportRenderDocument(doc);
    const regraded = finishShotLight(entry, shot, 11, kept, opts);
    expect(regraded.data).toEqual(renderShotPicture(entry, shot, 11, opts).data);
    const plain = finishShotLight(createExportRenderDocument(stage().doc), shot, 11, kept, opts);
    expect(regraded.data).not.toEqual(plain.data);
  });

  it('an object that is renamed or moved changes where its correction lies, and the key with it', () => {
    const { doc, ok, shot, box } = stage();
    const key = () =>
      shotPictureKey(createExportRenderDocument(doc), shot, 11, { width: 64, height: 36, quality: 'draft' });
    ok('look.correction_set', {
      id: '1A',
      name: 'Box',
      shape: { follow: 'Box' },
      exposure: 1,
      measure: false,
    });
    const was = key();
    doc.updateObject(box, { location: [1, 2, 0.8] });
    expect(key().key).not.toBe(was.key);
  });
});
