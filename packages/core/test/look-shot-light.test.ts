import { afterEach, describe, expect, it } from 'vitest';
import {
  LOOK_PRESETS,
  codeLight,
  codedDepth,
  createExportRenderDocument,
  depthCode,
  filmOfLight,
  finishFilm,
  finishShotLight,
  getShots,
  keepLight,
  lightFromBytes,
  lightToBytes,
  releaseRenderBuffers,
  renderShotLight,
  renderShotPicture,
  setShots,
  shotPictureKey,
  type KeptLight,
  type RenderedImage,
  type ShotPictureOptions,
} from '../src';
import { filmEditor } from './film-script-fixture';

/* The light of a shot's picture as it is kept (look/shot-light.ts), and that a look laid over it later gives
 * the picture that is drawn with it. */

afterEach(() => releaseRenderBuffers());

const bytes = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const light = (l: Pick<KeptLight, 'rgb' | 'alpha'>, width: number, height: number): KeptLight => ({
  width,
  height,
  depth: null,
  things: null,
  ...l,
});

describe('light in 16 bits', () => {
  it('keeps every brightness to 0.1 %, blacks to nothing, and codes what it decoded the same', () => {
    const n = 4096;
    const film = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      film.set([Math.pow(2, -12 + (i / n) * 36), 0, i % 7 ? 1e-5 : -3, 1], i * 4);
    }
    const coded = codeLight(film, n, 1);
    expect(coded.alpha).toBeNull();
    const back = filmOfLight(light(coded, n, 1), new Float32Array(n * 4));
    for (let i = 0; i < n; i++) {
      // (the darkest of them, 1/4096 of white, in even steps)
      expect(Math.abs(back[i * 4] / film[i * 4] - 1)).toBeLessThan(i < n / 8 ? 0.002 : 0.001);
      expect(back[i * 4 + 1]).toBe(0);
      expect(Math.abs(back[i * 4 + 2] - (i % 7 ? 1e-5 : 0))).toBeLessThan(2e-7);
    }
    expect(bytes(codeLight(back, n, 1).rgb).equals(bytes(coded.rgb))).toBe(true);
  });

  it('takes light without an end, and none, and cover', () => {
    const film = Float32Array.of(Infinity, NaN, -1, 1, 0.5, 0.25, 0, 0.5);
    const l = light(codeLight(film, 2, 1), 2, 1);
    const back = filmOfLight(l, new Float32Array(8));
    expect(back[0]).toBeGreaterThan(9e8);
    expect([...back.slice(1, 3)]).toEqual([0, 0]);
    expect(back[4]).toBeCloseTo(0.5, 3);
    expect(back[7]).toBeCloseTo(0.5, 4);
  });

  it('shows no steps when a grade pulls it up by three stops and doubles its contrast', () => {
    // a dark wall in a slow run of light, as it comes from the renderer and as it is kept
    const w = 4096;
    const film = new Float32Array(w * 4);
    for (let x = 0; x < w; x++) {
      const y = 0.01 + (0.03 * x) / w;
      film.set([y, y * 0.8, y * 0.6, 1], x * 4);
    }
    const look = { exposure: 3, contrast: 2 };
    const was = finishFilm(film.slice(), w, 1, look, { view: 'AGX' });
    const kept = filmOfLight(light(codeLight(film, w, 1), w, 1), new Float32Array(w * 4));
    const is = finishFilm(kept, w, 1, look, { view: 'AGX' });
    let apart = 0;
    for (let i = 0; i < was.length; i++) apart = Math.max(apart, Math.abs(was[i] - is[i]));
    expect(apart).toBeLessThanOrEqual(1);
  });

  it('keeps distances to a third of a percent, and nothing as nothing', () => {
    for (const z of [0.05, 0.3, 2, 14.7, 900, 3e4])
      expect(Math.abs(codedDepth(depthCode(z)) / z - 1)).toBeLessThan(0.0035);
    expect(codedDepth(depthCode(Infinity))).toBe(Infinity);
    expect(depthCode(0)).toBe(0);
  });

  it('is written and read without loss, with its cover, distances and things', () => {
    const [w, h] = [37, 23];
    const n = w * h;
    const film = new Float32Array(n * 4).map((_, i) =>
      i % 4 === 3 ? (i % 20) / 19 : ((i * 7919) % 997) / 50,
    );
    const object = new Uint32Array(n * 4).map((_, i) => (i * 31) % 5);
    const l = keepLight(
      {
        width: w,
        height: h,
        data: new Uint8ClampedArray(0),
        film,
        aovs: {
          depth: new Float32Array(n).map((_, i) => (i % 11 ? i * 0.1 : Infinity)),
          objectTable: ['', 'c', 'a', 'unseen', 'b', 'z'].slice(0, 5),
          samples: { side: 2, object: object.map((v) => (v === 3 ? 0 : v)) },
        },
      },
      (id) => id.toUpperCase(),
    );
    expect(l.things).toMatchObject({ names: ['', 'A', 'B', 'C'], samples: 4 });
    const { head, body } = lightToBytes(l);
    const back = lightFromBytes(JSON.parse(JSON.stringify(head)), body);
    for (const k of ['rgb', 'alpha', 'depth'] as const)
      expect(bytes(back[k]!).equals(bytes(l[k]!))).toBe(true);
    for (const k of ['thing', 'count'] as const)
      expect(bytes(back.things![k]).equals(bytes(l.things![k]))).toBe(true);
    expect(() => lightFromBytes({ ...head, width: 36 }, body)).toThrow('another size');
  });
});

describe('another look over kept light', () => {
  const OPTS: ShotPictureOptions = { width: 64, height: 36, quality: 'standard' };
  const copy = (p: RenderedImage) => Buffer.from(p.data);

  function stage() {
    const e = filmEditor();
    const made = (op: string, p: object = {}) => {
      const before = new Set(e.doc.listObjects().map((o) => o.id));
      e.ok(op, p);
      return e.doc.listObjects().find((o) => !before.has(o.id))!.id;
    };
    const ball = made('mesh.primitive_uv_sphere_add', { radius: 1 });
    made('mesh.primitive_plane_add', { size: 12 });
    const lamp = e.doc.addObject({
      type: 'LIGHT',
      data: e.doc.addLight({ type: 'AREA', energy: 400, name: 'Lamp' }),
      location: [2, -3, 4],
      rotation_euler: [0.6, 0.3, 0.4],
    });
    const eye = e.doc.addObject({
      type: 'CAMERA',
      data: e.doc.addCamera({ name: 'Eye', lens: 35 }),
      location: [0.2, -6, 1.5],
      rotation_euler: [1.35, 0, 0],
    });
    e.ok('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 12 });
    setShots(
      e.doc,
      getShots(e.doc).map((s) => ({ ...s, camera: eye })),
    );
    return { ...e, ball, lamp, shot: getShots(e.doc)[0] };
  }

  it('gives with every ready look the picture that is drawn with it, to the byte', () => {
    const { doc, ok, shot } = stage();
    const entry = createExportRenderDocument(doc);
    const kept = new Map<string, KeptLight>();
    let found = 0;
    for (const { id: name } of LOOK_PRESETS) {
      ok('look.apply_preset', { preset: name, target: 'shot', id: shot.id });
      const { light: key } = shotPictureKey(entry, shot, 3, OPTS);
      let l = kept.get(key);
      if (l) found++;
      else {
        const k = renderShotLight(entry, shot, 3, { ...OPTS, keep: true });
        const { head, body } = lightToBytes(k);
        kept.set(key, (l = lightFromBytes(head, body)));
      }
      const again = copy(finishShotLight(entry, shot, 3, l, OPTS));
      expect(again.equals(copy(renderShotPicture(entry, shot, 3, OPTS))), name).toBe(true);
    }
    // looks that draw lines, steps or beams have light of their own; the others share it
    expect(found).toBeGreaterThan(LOOK_PRESETS.length / 2);
    expect(kept.size).toBeGreaterThan(1);
  });

  it('finds the light again whatever the finish is, and not when the drawing changes', () => {
    const { doc, ok, shot, ball } = stage();
    const keys = () => shotPictureKey(createExportRenderDocument(doc), shot, 3, OPTS);
    const was = keys();
    const look = (values: object) => ok('look.set', { target: 'shot', id: shot.id, ...values });
    look({ exposure: -0.33, temperature: 0.2, bloom: 0.4, grain: 0.2, saturation: 0.8 });
    const graded = keys();
    expect(graded.light).toBe(was.light);
    expect(graded.key).not.toBe(was.key);
    doc.updateRender({ view_transform: 'FILMIC' });
    const shown = keys();
    expect(shown.light).toBe(was.light);
    expect(shown.key).not.toBe(graded.key);
    for (const values of [
      { toon: 3 },
      { outline: 2 },
      { shafts: 0.5 },
      { sky_shade: 0.5 },
      { contact_shade: 0 },
    ]) {
      const before = keys();
      look(values);
      expect(keys().light, JSON.stringify(values)).not.toBe(before.light);
    }
    // the light is kept with the names of what it shows
    const before = keys();
    doc.updateObject(ball, { name: 'Sphere of Stone' });
    expect(keys().key).toBe(before.key);
    expect(keys().light).not.toBe(before.light);
  });
});
