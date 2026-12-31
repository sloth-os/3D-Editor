import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ContentHash,
  createExportRenderDocument,
  encodePNG,
  getShots,
  releaseRenderBuffers,
  renderFilmFrame,
  renderShotPicture,
  setShots,
  shotPictureKey,
  withScenes,
  type RenderedImage,
  type SceneDoc,
  type ShotPictureOptions,
} from '../src';
import { filmEditor, type FilmEditor } from './film-script-fixture';

/*
 * The key a shot's picture is kept under (film/picture-key.ts). It may never be the same for two
 * different pictures: every field of every kind of datablock a picture can come from is changed, and
 * where the key stays, the picture has to stay to the byte. And it should not change without need.
 */

afterEach(() => releaseRenderBuffers());

const OPTS: ShotPictureOptions = { width: 48, height: 27, quality: 'standard' };

interface Stage extends FilmEditor {
  ids: Record<'box' | 'ball' | 'lamp' | 'eye' | 'mat' | 'image' | 'lampData' | 'eyeData' | 'late', string>;
}

/**
 * Two shots of 12 frames: a textured box, a smooth ball, a lamp and a camera whose depth of field and
 * lights are on, so that as many fields as can be matter.
 */
function stage(): Stage {
  const e = filmEditor();
  const { doc } = e;
  const made = (op: string, p: object = {}) => {
    const before = new Set(doc.listObjects().map((o) => o.id));
    e.ok(op, p);
    return doc.listObjects().find((o) => !before.has(o.id))!;
  };
  const box = made('mesh.primitive_cube_add', { size: 1.4 }).id;
  const ball = made('mesh.primitive_uv_sphere_add', { radius: 0.7 }).id;
  const late = made('mesh.primitive_cube_add', { size: 0.5 }).id;
  doc.updateObject(ball, { location: [1.4, 0.4, 0.2] });
  doc.updateObject(late, { location: [-1.5, 0.3, 0.9] });
  const pixels = new Uint8ClampedArray(16 * 16 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 37) % 251));
  const image = doc.addImage({
    name: 'Paint',
    mime: 'image/png',
    width: 16,
    height: 16,
    data: encodePNG({ width: 16, height: 16, data: pixels }),
  });
  const mat = doc.addMaterial({
    name: 'Paint',
    base_color: [0.8, 0.4, 0.3, 1],
    emission_strength: 0.1,
    textures: { base_color: { image } },
  } as never);
  for (const id of [box, ball]) doc.updateObject(id, { material_slots: [mat] });
  const lampData = doc.addLight({ type: 'SPOT', energy: 300, name: 'Lamp' });
  const lamp = doc.addObject({
    type: 'LIGHT',
    data: lampData,
    location: [2, -3, 4],
    rotation_euler: [0.6, 0.3, 0.4],
  });
  const eyeData = doc.addCamera({ name: 'Eye', lens: 35, dof_use: true, dof_focus_distance: 5 });
  const eye = doc.addObject({
    type: 'CAMERA',
    data: eyeData,
    location: [0.2, -5, 1],
    rotation_euler: [1.4, 0, 0],
  });
  e.ok('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 12 });
  e.ok('desk.shot_add', { name: 'B', frame_start: 13, frame_end: 24 });
  setShots(
    doc,
    getShots(doc).map((s) => ({ ...s, camera: eye })),
  );
  return { ...e, ids: { box, ball, lamp, eye, mat, image, lampData, eyeData, late } };
}

const keyOf = (doc: SceneDoc, shot = 0, frame = 3, opts = OPTS) =>
  shotPictureKey(createExportRenderDocument(doc), getShots(doc)[shot], frame, opts).key;
const copy = (p: RenderedImage): RenderedImage => ({ ...p, data: Uint8ClampedArray.from(p.data) });
const draw = (doc: SceneDoc, shot = 0, frame = 3, opts = OPTS): RenderedImage =>
  copy(renderShotPicture(createExportRenderDocument(doc), getShots(doc)[shot], frame, opts));
const same = (a: RenderedImage, b: RenderedImage) => Buffer.from(a.data).equals(Buffer.from(b.data));

/** Other words a field may hold; a field takes those it knows. */
const WORDS = [
  ...[
    'PERSP',
    'ORTHO',
    'POINT',
    'SUN',
    'SPOT',
    'AREA',
    'RECTANGLE',
    'DISK',
    'ELLIPSE',
    'VERTICAL',
    'HORIZONTAL',
  ],
  ...[
    'BLEND',
    'CLIP',
    'HASHED',
    'STUDIO',
    'NONE',
    'SKY',
    'COLOR',
    'IMAGE',
    'STANDARD',
    'FILMIC',
    'WIRE',
    'BOUNDS',
  ],
  ...['XYZ', 'QUATERNION', 'ZYX', 'BONE', 'COLLECTION', 'RASTER', 'PATHTRACER', 'FINAL'],
];

/** Every value with one of its leaves changed: numbers, switches, words. */
function* changes(v: unknown, at: string): Generator<[string, unknown]> {
  if (typeof v === 'number') {
    yield [at, v + 0.37];
    yield [at, v * 0.5 + 1];
  } else if (typeof v === 'boolean') yield [at, !v];
  else if (typeof v === 'string')
    for (const w of /^[A-Z_]+$/.test(v) ? WORDS : ['NONE']) yield [`${at}=${w}`, w];
  else if (Array.isArray(v))
    for (let i = 0; i < v.length; i++)
      for (const [name, x] of changes(v[i], `${at}.${i}`)) yield [name, v.map((y, k) => (k === i ? x : y))];
  else if (v && typeof v === 'object')
    for (const [k, x] of Object.entries(v))
      for (const [name, y] of changes(x, `${at}.${k}`)) yield [name, { ...v, [k]: y }];
}

describe('the key of a shot picture', () => {
  it('changes with every field of every datablock that changes the picture', () => {
    const e = stage();
    const { doc, ids } = e;
    // nothing is off that would hide what a field does
    doc.updateWorld({ environment: 'SKY', mist_density: 0.02, show_environment_background: true });
    doc.updateRender({ use_ambient_occlusion: true });
    // nine hundred pictures are drawn: small and without occlusion
    const opts = { ...OPTS, quality: 'draft' } as const;
    const first = draw(doc, 0, 3, opts);
    const key = keyOf(doc, 0, 3, opts);
    expect(keyOf(doc, 0, 3, opts)).toBe(key);
    let tried = 0;
    let kept = 0;
    const wrong: string[] = [];
    const fields = (what: string, record: object, set: (patch: Record<string, unknown>) => void) => {
      for (const [field, value] of Object.entries(record)) {
        if (field === 'id' || field === 'data') continue;
        for (const [name, changed] of changes(value, `${what}.${field}`)) {
          let k: string;
          try {
            set({ [field]: changed });
            k = keyOf(doc, 0, 3, opts);
          } catch {
            // a value the document refuses, or a scene that cannot be evaluated: no picture either
            set({ [field]: value });
            continue;
          }
          tried++;
          if (k === key) {
            kept++;
            if (!same(draw(doc, 0, 3, opts), first)) wrong.push(name);
          }
          set({ [field]: value });
        }
      }
      if (keyOf(doc, 0, 3, opts) !== key) throw new Error(`${what} was not put back`);
    };
    for (const id of [ids.box, ids.ball, ids.lamp, ids.eye])
      fields(doc.getObject(id)!.type, doc.getObject(id)!, (p) => doc.updateObject(id, p));
    fields('material', doc.getMaterial(ids.mat)!, (p) => doc.updateMaterial(ids.mat, p));
    fields('light', doc.getLight(ids.lampData)!, (p) => doc.updateLight(ids.lampData, p));
    fields('camera', doc.getCamera(ids.eyeData)!, (p) => doc.updateCamera(ids.eyeData, p));
    fields('world', doc.getWorld(), (p) => doc.updateWorld(p));
    fields('render', doc.getRender(), (p) => doc.updateRender(p));
    fields('scene', doc.getScene(), (p) => doc.updateScene(p));
    for (const c of doc.listCollections()) fields('collection', c, (p) => doc.updateCollection(c.id, p));
    fields('film', doc.getFilm(), (p) => doc.updateFilm(p));
    const shot = getShots(doc)[0].id;
    fields('shot film', doc.getShotFilm(shot), (p) => doc.updateShotFilm(shot, p));
    expect(wrong).toEqual([]);
    expect(tried).toBeGreaterThan(300);
    // the test means something only while some keys stay and most do not
    expect(kept).toBeGreaterThan(20);
    expect(kept).toBeLessThan(tried * 0.8);
  }, 240_000);

  it('changes with a mesh, the bytes of an image, the look, the size, the quality, the renderer', () => {
    const { doc, ids } = stage();
    const seen = new Set([keyOf(doc)]);
    const another = (k: string) => {
      expect(seen.has(k)).toBe(false);
      seen.add(k);
    };
    const meshId = doc.getObject(ids.box)!.data!;
    const mesh = doc.getMesh(meshId)!;
    const positions = Array.from(mesh.positions, (v, i) => (i === 0 ? v + 0.01 : v));
    doc.setMesh(meshId, { ...mesh, positions } as never);
    another(keyOf(doc));
    const dark = new Uint8ClampedArray(16 * 16 * 4).fill(255);
    const image = doc.addImage({
      name: 'Paint',
      mime: 'image/png',
      width: 16,
      height: 16,
      data: encodePNG({ width: 16, height: 16, data: dark }),
    });
    doc.updateMaterial(ids.mat, { textures: { base_color: { image } } } as never);
    another(keyOf(doc));
    doc.updateFilm({ look: { exposure: 0.5 } } as never);
    another(keyOf(doc));
    doc.updateShotFilm(getShots(doc)[0].id, { look: { bloom: 0.4 } } as never);
    another(keyOf(doc));
    another(keyOf(doc, 0, 3, { ...OPTS, width: 50 }));
    another(keyOf(doc, 0, 3, { ...OPTS, quality: 'high' }));
    another(keyOf(doc, 0, 3, { ...OPTS, plain: true }));
    another(shotPictureKey(createExportRenderDocument(doc), getShots(doc)[0], 3, OPTS, 'another').key);
  });

  it('follows the film frame only where the look has grain', () => {
    const { doc } = stage();
    const at = (filmFrame: number) => keyOf(doc, 0, 3, { ...OPTS, filmFrame });
    expect(at(2)).toBe(at(30));
    doc.updateFilm({ look: { grain: 0.4 } } as never);
    expect(at(2)).not.toBe(at(30));
  });

  it('stays when what is changed is not in the shot', () => {
    const e = stage();
    const { doc, ids } = e;
    const [a, b] = [keyOf(doc), keyOf(doc, 1, 20)];
    // a held shot shows the same at every frame
    expect(keyOf(doc, 0, 7)).toBe(a);
    // names, titles, sounds, the order of the shots
    doc.updateObject(ids.box, { name: 'Crate' });
    doc.updateMaterial(ids.mat, { name: 'Varnish' });
    doc.updateFilm({ title: 'Another title' });
    doc.addSound({ name: 'Bell' });
    e.ok('film.title', { preset: 'CAPTION', text: 'One day', frame: 2 });
    expect(keyOf(doc)).toBe(a);
    // an object moves in shot B, whose first frame holds still
    const fcurve = (frames: [number, number][]) =>
      doc.setFCurve({
        target_type: 'object',
        target_id: ids.late,
        mute: false,
        path: 'location',
        index: 2,
        keyframes: frames.map(([frame, value]) => ({ frame, value, interpolation: 'LINEAR' })),
        extrapolation: 'CONSTANT',
      } as never);
    fcurve([
      [13, 0.9],
      [24, 2],
    ]);
    expect(keyOf(doc)).toBe(a);
    expect(keyOf(doc, 1, 20)).not.toBe(b);
    // hidden from renders, an object may be anything
    doc.updateObject(ids.ball, { hide_render: true });
    const hidden = keyOf(doc);
    expect(hidden).not.toBe(a);
    doc.updateObject(ids.ball, { location: [0, 0, 3] });
    expect(keyOf(doc)).toBe(hidden);
  });

  it('counts what moves while the shutter is open, also where the scene at the frame is the same', () => {
    const { doc, ids } = stage();
    const way = (to: number, interpolation = 'LINEAR') => {
      const keyframes = [
        { frame: 3, value: 1.4, interpolation },
        { frame: 4, value: to, interpolation: 'LINEAR' },
      ];
      const at = { target_type: 'object', target_id: ids.ball, path: 'location', index: 0 };
      doc.setFCurve({ ...at, mute: false, keyframes, extrapolation: 'CONSTANT' } as never);
    };
    const seen = (frame: number, opts: ShotPictureOptions) => {
      const entry = createExportRenderDocument(doc);
      const shot = getShots(doc)[0];
      const { key, scenes } = shotPictureKey(entry, shot, frame, opts);
      return { key, moments: scenes.size, picture: copy(renderShotPicture(entry, shot, frame, opts)) };
    };
    // the shutter opens at the frame: a ball that sets out there is blurred along its way
    way(2.4);
    const slow = seen(3, OPTS);
    way(3.4);
    const fast = seen(3, OPTS);
    expect(fast.moments).toBe(3);
    expect(same(slow.picture, fast.picture)).toBe(false);
    expect(fast.key).not.toBe(slow.key);
    way(3.4, 'CONSTANT');
    expect(seen(3, OPTS).key).not.toBe(fast.key);
    // on the last frame of a shot it looks back, to before what jumps there
    const end = { ...OPTS, range: [1, 4] as const };
    way(3.4);
    const came = seen(4, end);
    way(3.4, 'CONSTANT');
    const jumped = seen(4, end);
    expect(came.moments).toBe(3);
    expect(same(came.picture, jumped.picture)).toBe(false);
    expect(jumped.key).not.toBe(came.key);
    // a draft has no motion blur: only the frame itself counts
    const draft = { ...OPTS, quality: 'draft' as const };
    way(2.4);
    const still = seen(3, draft);
    way(3.4);
    expect(seen(3, draft)).toMatchObject({ key: still.key, moments: 1 });
  });

  it('draws the same picture from the scenes the key was made of, and from no others', () => {
    const { doc } = stage();
    const shot = getShots(doc)[0];
    for (const [frame, range] of [
      [3, undefined],
      [12, [1, 12]],
    ] as const) {
      const opts = { ...OPTS, range };
      const want = draw(doc, 0, frame, opts);
      const entry = createExportRenderDocument(doc);
      const { scenes } = shotPictureKey(entry, shot, frame, opts);
      const again = vi.spyOn(entry.evaluator, 'evaluate');
      expect(same(renderShotPicture(withScenes(entry, shot.id, scenes), shot, frame, opts), want)).toBe(true);
      expect(again).not.toHaveBeenCalled();
    }
  });
});

describe('a film frame with kept pictures', () => {
  it('asks for each picture of a shot once, and shows what it is given', () => {
    const e = stage();
    const { doc } = e;
    const [, b] = getShots(doc);
    e.ok('film.transition', { shot: b.id, type: 'DISSOLVE', length: 6 });
    const kept = new Map<string, RenderedImage>();
    let drawn = 0;
    const film = (frame: number) => {
      const entry = createExportRenderDocument(doc);
      const p = renderFilmFrame(entry, frame, {
        ...OPTS,
        shotPicture(want, make) {
          const { key } = shotPictureKey(entry, want.shot, want.sceneFrame, want.opts);
          let had = kept.get(key);
          if (!had) {
            drawn++;
            const made = make();
            kept.set(key, (had = { ...made, data: Uint8ClampedArray.from(made.data) }));
          }
          return had;
        },
      });
      return Uint8ClampedArray.from(p.data);
    };
    const frames = [2, 8, 11, 12, 15];
    for (const f of frames) {
      const plain = renderFilmFrame(createExportRenderDocument(doc), f, OPTS);
      expect(Buffer.from(film(f)).equals(Buffer.from(plain.data))).toBe(true);
    }
    // nothing moves: one picture of each shot is enough, and a second time none
    expect(drawn).toBeLessThanOrEqual(2);
    const before = drawn;
    for (const f of frames) film(f);
    expect(drawn).toBe(before);
  });
});

describe('ContentHash', () => {
  const of = (add: (h: ContentHash) => void) => {
    const h = new ContentHash();
    add(h);
    return h.digest();
  };
  it('tells values, their kinds and their places apart', () => {
    const all = [
      of(() => undefined),
      ...[0, -1, 1, 1.5, '1', '', true, false, null, [], {}, [1], [[1]], [1, 2], [2, 1]].map((v) =>
        of((h) => h.value(v)),
      ),
      of((h) => h.value({ a: 1 })),
      of((h) => h.value({ b: 1 })),
      of((h) => h.value({ a: 1, b: 2 })),
      of((h) => h.text('ab').text('c')),
      of((h) => h.text('a').text('bc')),
      of((h) => h.bytes(new Uint8Array([1, 0]))),
      of((h) => h.bytes(new Uint8Array([1]))),
    ];
    expect(new Set(all).size).toBe(all.length);
    for (const k of all) expect(k).toMatch(/^[0-9a-f]{32}$/);
    // the order fields were set in does not count
    expect(of((h) => h.value({ a: 1, b: 2 }))).toBe(of((h) => h.value({ b: 2, a: 1 })));
  });
});
