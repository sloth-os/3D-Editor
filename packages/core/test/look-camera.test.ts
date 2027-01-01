import { describe, expect, it } from 'vitest';
import {
  SceneDoc,
  createCube,
  createExportRenderDocument,
  estimateShotPictureBytes,
  gradePicture,
  renderShotLinear,
  renderShotPicture,
  setShots,
  shutterOf,
  type Interpolation,
  type LookSettings,
  type Vec3,
} from '../src';
import { createFCurve, insertKeyframe } from '../src/anim/fcurve';
import { pooledBufferBytes, releaseRenderBuffers } from '../src/render/buffers';
import { BounceField, seesBall } from '../src/render/film-bounce';
import { perspectiveView } from '../src/render/view';
import { blurFilm, type BlurPicture } from '../src/render/film-blur';

const W = 160;
const H = 90;
const RANGE: [number, number] = [1, 40];

/** A white cube before a dark wall; `path` is where the cube is at its keys (frame, x). */
function scene(path: [number, number][], interpolation: Interpolation = 'LINEAR') {
  const doc = SceneDoc.create({ empty: true });
  doc.updateWorld({ color: [0.2, 0.2, 0.2], strength: 1 });
  const mesh = doc.addMesh('cube', createCube({ size: 1 }));
  const slot = (name: string, c: number) => doc.addMaterial({ name, base_color: [c, c, c, 1], roughness: 1 });
  const cube = doc.addObject({
    type: 'MESH',
    name: 'cube',
    data: mesh,
    material_slots: [slot('white', 0.8)],
  });
  doc.addObject({
    type: 'MESH',
    name: 'wall',
    data: mesh,
    material_slots: [slot('dark', 0.05)],
    location: [0, 4, 0],
    scale: [30, 0.1, 30],
  });
  const camera = doc.addObject({
    type: 'CAMERA',
    name: 'camera',
    data: doc.addCamera({ lens: 35 }),
    location: [0, -8, 0],
    rotation_euler: [Math.PI / 2, 0, 0],
  });
  let keys = createFCurve({ target_type: 'object', target_id: cube, path: 'location', index: 0 });
  for (const [frame, value] of path) keys = insertKeyframe(keys, frame, value, interpolation);
  doc.setFCurve(keys);
  setShots(doc, [{ id: 'one', name: 'one', camera, frame_start: 1, frame_end: 40 }]);
  return { doc, camera, entry: createExportRenderDocument(doc), shot: { id: 'one', camera } };
}

/** Middle and sum of the light of a row above the wall's. */
function row(film: Float32Array, y = H / 2): { middle: number; sum: number; width: number } {
  let sum = 0;
  let at = 0;
  let width = 0;
  const wall = film[y * W * 4];
  for (let x = 0; x < W; x++) {
    const v = film[(y * W + x) * 4] - wall;
    sum += v;
    at += v * x;
    if (v > 0.002) width++;
  }
  return { middle: at / sum, sum, width };
}

describe('motion blur of the film', () => {
  const size = { width: W, height: H, range: RANGE };

  it('is on from standard on, off in drafts, for quick looks and when the settings say so', () => {
    const { doc } = scene([[1, 0]]);
    expect(shutterOf(doc, 5, { quality: 'standard' })).toEqual({ frame: 5.25, shutter: [5, 5.5] });
    expect(shutterOf(doc, 5, { quality: 'draft' })).toEqual({ frame: 5 });
    expect(shutterOf(doc, 5, { quality: 'high', plain: true })).toEqual({ frame: 5 });
    // the last frame looks back, a shot of one frame stands still
    expect(shutterOf(doc, 40, { range: RANGE })).toEqual({ frame: 40, shutter: [39.5, 40] });
    expect(shutterOf(doc, 7, { range: [7, 7] })).toEqual({ frame: 7 });
    doc.updateRender({ motion_blur_shutter: 1, use_motion_blur: true });
    expect(shutterOf(doc, 5, { quality: 'draft' }).shutter).toEqual([5, 6]);
    doc.updateRender({ use_motion_blur: false });
    expect(shutterOf(doc, 5, { quality: 'high' })).toEqual({ frame: 5 });
  });

  it('spreads the light of a moving thing along its way and keeps all of it', () => {
    const { entry, shot, doc } = scene([
      [1, -2],
      [21, 8],
    ]);
    const blurred = row(renderShotLinear(entry, shot, 5, size).film!.slice());
    doc.updateRender({ use_motion_blur: false });
    const sharp = row(renderShotLinear(entry, shot, 5.25, size).film!.slice());
    expect(blurred.sum).toBeCloseTo(sharp.sum, 1);
    expect(Math.abs(blurred.middle - sharp.middle)).toBeLessThan(0.3);
    // half a frame at half a metre a frame, seen from 7.5 m through 35 mm
    const way = (0.25 / 7.5) * (35 / 36) * W;
    expect(blurred.width - sharp.width).toBeGreaterThan(way - 1.5);
    expect(blurred.width - sharp.width).toBeLessThan(way + 2.5);
  });

  it('changes nothing in a picture in which nothing moves', () => {
    const { entry, shot, doc } = scene([[1, 0.3]]);
    const on = renderShotPicture(entry, shot, 5, size).data.slice();
    doc.updateRender({ use_motion_blur: false });
    const off = renderShotPicture(entry, shot, 5, size).data;
    let far = 0;
    for (let i = 0; i < on.length; i++) far = Math.max(far, Math.abs(on[i] - off[i]));
    expect(far).toBeLessThanOrEqual(1);
  });

  it('never sees what comes after the shot, nor both places of a jump', () => {
    const path: [number, number][] = [
      [1, 0],
      [20, 1],
      [40, 0],
      [41, 5],
    ];
    const { entry, shot, doc } = scene(path, 'CONSTANT');
    for (const f of [19, 20, 40]) {
      const on = renderShotPicture(entry, shot, f, size).data.slice();
      doc.updateRender({ use_motion_blur: false });
      expect(renderShotPicture(entry, shot, f, size).data).toEqual(on);
      doc.updateRender({ use_motion_blur: true });
    }
  });

  it('gives a frame the same bytes in any order', () => {
    const { entry, shot } = scene([
      [1, -2],
      [21, 8],
    ]);
    const first = renderShotPicture(entry, shot, 5, size).data.slice();
    renderShotPicture(entry, shot, 9, size);
    expect(renderShotPicture(entry, shot, 5, size).data).toEqual(first);
  });

  it('is counted in the memory of a picture', () => {
    const { entry, shot, doc, camera } = scene([
      [1, -2],
      [21, 8],
    ]);
    const data = doc.getObject(camera)!.data!;
    doc.updateCamera(data, { dof_use: true, dof_focus_distance: 7, dof_aperture_fstop: 1 });
    doc.addObject({
      type: 'LIGHT',
      name: 'lamp',
      data: doc.addLight({ type: 'POINT', energy: 500 }),
      location: [2, -4, 3],
    });
    releaseRenderBuffers();
    renderShotPicture(entry, shot, 5, size);
    const held = pooledBufferBytes();
    const counted = estimateShotPictureBytes(doc, 'one', size);
    expect(counted).toBeGreaterThanOrEqual(held);
    doc.updateRender({ use_motion_blur: false });
    doc.updateCamera(data, { dof_use: false });
    expect(estimateShotPictureBytes(doc, 'one', size)).toBeLessThan(counted);
  });
});

describe('discs of light', () => {
  const N = 64;
  const picture = (colour: (x: number, y: number) => [Vec3, number]): BlurPicture => {
    const film = new Float32Array(N * N * 4);
    const depth = new Float32Array(N * N);
    for (let y = 0; y < N; y++)
      for (let x = 0; x < N; x++) {
        const [c, d] = colour(x, y);
        film.set([...c, 1], (y * N + x) * 4);
        depth[y * N + x] = d;
      }
    return { film, depth, motion: null };
  };
  // focus at 2 m; what is at 4 m has a radius of 2.5 pixels
  const lens = { scale: 10, focus: 2 };

  it('a bright dot out of focus becomes an even round disc with all its light', () => {
    const p = picture((x, y) => [x === 32 && y === 32 ? [100, 100, 100] : [0, 0, 0], 4]);
    blurFilm(p, null, N, N, lens);
    let sum = 0;
    for (let i = 0; i < p.film.length; i += 4) sum += p.film[i];
    expect(sum).toBeGreaterThan(97);
    expect(sum).toBeLessThan(103);
    const at = (x: number, y: number) => p.film[(y * N + x) * 4];
    const even = 100 / (Math.PI * 2.5 ** 2);
    for (const [x, y] of [
      [32, 32],
      [33, 32],
      [32, 30],
      [31, 31],
    ])
      expect(Math.abs(at(x, y) / even - 1)).toBeLessThan(0.15);
    expect(at(36, 32)).toBe(0);
    // as wide as it is high
    expect(Math.abs(at(34, 32) / at(32, 34) - 1)).toBeLessThan(0.03);
  });

  it('a sharp thing in front keeps its edge: no glow around it, nothing over it', () => {
    const p = picture((x) => (x < 32 ? [[9, 0, 0], 2] : [[0, 0, 1], 100]));
    blurFilm(p, null, N, N, lens);
    for (let y = 8; y < 56; y++) {
      const red = (x: number) => p.film[(y * N + x) * 4];
      const blue = (x: number) => p.film[(y * N + x) * 4 + 2];
      expect(red(31)).toBeCloseTo(9, 3);
      expect(blue(31)).toBeCloseTo(0, 3);
      expect(red(32)).toBeCloseTo(0, 3);
      expect(blue(33)).toBeCloseTo(1, 2);
    }
  });

  it('a blurred thing in front melts into the sharp picture behind it', () => {
    const p = picture((x) => (x < 32 ? [[1, 0, 0], 0.8] : [[0, 0, 1], 2]));
    blurFilm(p, null, N, N, lens);
    const o = (32 * N + 32) * 4;
    expect(p.film[o]).toBeGreaterThan(0.25);
    expect(p.film[o]).toBeLessThan(0.65);
    expect(p.film[o] + p.film[o + 2]).toBeCloseTo(1, 1);
    // farther from the edge than the radius: untouched
    expect(p.film[(32 * N + 60) * 4 + 2]).toBeCloseTo(1, 3);
  });
});

describe('something that rushes past a fire', () => {
  it('leaves no line in the flames where its edge is', () => {
    const [w, h] = [96, 24];
    const n = w * h;
    const base: BlurPicture = {
      film: new Float32Array(n * 4),
      depth: new Float32Array(n).fill(8),
      motion: new Float32Array(n * 4),
    };
    const air: BlurPicture = {
      film: new Float32Array(n * 4),
      depth: new Float32Array(n).fill(Infinity),
      motion: null,
    };
    for (let i = 0; i < n; i++) {
      const x = i % w;
      const dark = x >= 40 && x < 70;
      base.film.set(dark ? [0.1, 0.1, 0.1, 1] : [0.5, 0.5, 0.5, 1], i * 4);
      if (dark) {
        base.depth[i] = 3;
        base.motion!.set([-10, 0, 10, 0], i * 4);
      }
      // the flames lie behind it; of its first column half is free, where they are thinner and redder
      if (dark && x > 40) continue;
      air.film.set(x === 40 ? [1.4, 0.3, 0, 0.7] : [3, 2, 0.3, 1], i * 4);
      air.depth[i] = 5;
    }
    blurFilm(base, air, w, h, null);
    const green = (x: number) => base.film[(12 * w + x) * 4 + 1];
    for (let x = 33; x < 46; x++) expect(green(x)).toBeLessThan(green(x - 1) + 0.01);
    expect(Math.abs(green(40) - (green(39) + green(41)) / 2)).toBeLessThan(0.03);
  });
});

describe('focus', () => {
  it('follows a keyed distance: the cube is sharp when it is reached and soft before', () => {
    const { doc, entry, shot, camera } = scene([[1, 0]]);
    const data = doc.getObject(camera)!.data!;
    doc.updateCamera(data, { lens: 85, dof_use: true, dof_aperture_fstop: 0.5 });
    let keys = createFCurve({ target_type: 'camera', target_id: data, path: 'dof_focus_distance', index: 0 });
    keys = insertKeyframe(insertKeyframe(keys, 1, 2, 'LINEAR'), 11, 7.5, 'LINEAR');
    doc.setFCurve(keys);
    // pixels between the wall and the cube
    const edge = (frame: number) => {
      const film = renderShotLinear(entry, shot, frame, { width: W, height: H }).film!;
      const at = (x: number) => film[((H / 2) * W + x) * 4];
      const lo = at(2);
      const hi = at(W / 2);
      let n = 0;
      for (let x = 0; x < W / 2; x++) if (at(x) > lo + 0.1 * (hi - lo) && at(x) < lo + 0.9 * (hi - lo)) n++;
      return n;
    };
    const soft = edge(1);
    const nearer = edge(8);
    const sharp = edge(11);
    expect(sharp).toBeLessThanOrEqual(2);
    expect(nearer).toBeGreaterThan(sharp);
    expect(soft).toBeGreaterThan(nearer);
  });
});

describe('the field of light that comes back', () => {
  // a white square metre on the ground, facing up
  const patch = Float64Array.from([0, 0, 0, 0, 0, 1, 1, 1, 1, 1 / Math.PI]);
  const light = (field: BounceField, p: Vec3, n: Vec3) => {
    const out = new Float64Array(3);
    field.at(...p, ...n, out);
    return out[0];
  };

  it('lights what is in front of a patch, falls off with the distance, and leaves its back dark', () => {
    const f = new BounceField(patch, [0, 0, 1]);
    const near = light(f, [0, 0, 2], [0, 0, -1]);
    const far = light(f, [0, 0, 4], [0, 0, -1]);
    expect(near / far).toBeGreaterThan(3);
    expect(near / far).toBeLessThan(4.6);
    expect(light(f, [0, 0, 2], [0, 0, 1])).toBeLessThan(near / 2);
    expect(light(f, [0, 0, -2], [0, 0, 1])).toBe(0);
    // twice as far from a small patch: the irradiance π·out is the patch's intensity / distance²
    expect((far * Math.PI) / (1 / 16)).toBeGreaterThan(0.6);
    expect((far * Math.PI) / (1 / 16)).toBeLessThan(1.4);
  });

  it('is the same whatever was asked before, and even across cells and steps', () => {
    const eye: Vec3 = [3, -2, 1];
    const a = new BounceField(patch, eye);
    const b = new BounceField(patch, eye);
    const places = Array.from({ length: 400 }, (_, i): Vec3 => [i * 0.02 - 4, 0.3, 1.5]);
    const forth = places.map((p) => light(a, p, [0, 0, -1]));
    const back = [...places].reverse().map((p) => light(b, p, [0, 0, -1]));
    expect(back.reverse()).toEqual(forth);
    const most = Math.max(...forth);
    for (let i = 1; i < forth.length; i++)
      expect(Math.abs(forth[i] - forth[i - 1])).toBeLessThan(0.03 * most);
  });

  it('knows which lamps reach into the picture', () => {
    const view = perspectiveView([0, 0, 0], [0, 1, 0], [0, 0, 1], 1, 1, 0.1, 100);
    expect(seesBall(view, [0, 10, 0], 1)).toBe(true);
    expect(seesBall(view, [0, -10, 0], 1)).toBe(false);
    expect(seesBall(view, [0, -10, 0], 11)).toBe(true);
    expect(seesBall(view, [30, 10, 0], 1)).toBe(false);
  });
});

describe('light that comes back', () => {
  it('a lit red wall reddens the white floor in front of it, and only while it is lit', () => {
    const doc = SceneDoc.create({ empty: true });
    doc.updateWorld({ color: [0, 0, 0], strength: 0 });
    const mesh = doc.addMesh('cube', createCube({ size: 1 }));
    const mat = (name: string, c: Vec3) => doc.addMaterial({ name, base_color: [...c, 1], roughness: 1 });
    doc.addObject({
      type: 'MESH',
      name: 'floor',
      data: mesh,
      material_slots: [mat('white', [0.8, 0.8, 0.8])],
      scale: [8, 8, 0.1],
    });
    doc.addObject({
      type: 'MESH',
      name: 'wall',
      data: mesh,
      material_slots: [mat('red', [0.9, 0.05, 0.05])],
      location: [0, 2, 1.5],
      scale: [6, 0.1, 3],
    });
    const camera = doc.addObject({
      type: 'CAMERA',
      name: 'camera',
      data: doc.addCamera({ lens: 30 }),
      location: [0, -5, 3],
      rotation_euler: [1.1, 0, 0],
    });
    const lamp = doc.addObject({
      type: 'LIGHT',
      name: 'lamp',
      data: doc.addLight({ type: 'AREA', energy: 200, size: 0.4 }),
      // it shines on the wall alone
      location: [0, -1, 1.6],
      rotation_euler: [Math.PI / 2, 0, 0],
    });
    setShots(doc, [{ id: 'one', name: 'one', camera, frame_start: 1, frame_end: 9 }]);
    const entry = createExportRenderDocument(doc);
    const film = () =>
      renderShotLinear(entry, { id: 'one', camera }, 1, { width: W, height: H, plain: true }).film!;
    // on the floor behind the lamp, which shines the other way
    const o = (Math.floor(H * 0.93) * W + W / 2) * 4;
    const [r, g] = film().slice(o, o + 2);
    expect(r).toBeGreaterThan(0.002);
    expect(r).toBeGreaterThan(5 * g);
    doc.updateLight(doc.getObject(lamp)!.data!, { energy: 0 });
    expect(film()[o]).toBeLessThan(r / 50);
  });
});

describe('a grade', () => {
  it('is the same colour by colour as over the whole picture', () => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < data.length; i++)
      data[i] =
        i % 4 === 3
          ? i % 60 === 3
            ? 90
            : 255
          : (Math.imul(i >> 3, 2654435761) >>> 24) & (i % 3 ? 255 : 240);
    const looks: Partial<LookSettings>[] = [
      { temperature: 0.4, contrast: 1.2 },
      { saturation: 1.4, vibrance: -0.3, fade: 0.3, exposure: 0.5, grain: 0.4 },
      { shadow_color: [0.1, 0.2, 0.7], shadow_amount: 0.6, gamma: [1.1, 1, 0.9] },
    ];
    for (const look of looks)
      for (const amount of [1, 0.35]) {
        const fast = { width: W, height: H, data: data.slice() };
        const whole = { width: W, height: H, data: data.slice() };
        gradePicture(fast, look, amount, 7);
        // (a sharpening too weak to change a number takes the way over the whole picture)
        gradePicture(whole, { ...look, sharpen: 1e-20 }, amount, 7);
        expect(fast.data).toEqual(whole.data);
        expect(fast.data).not.toEqual(data);
      }
  });
});
