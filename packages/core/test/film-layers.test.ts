import { afterEach, describe, expect, it } from 'vitest';
import {
  FAR_AWAY,
  FILM_LAYERS,
  SceneDoc,
  createCube,
  createExportRenderDocument,
  createUVSphere,
  decodeOpenEXR,
  encodeOpenEXR,
  estimateShotLayersBytes,
  matteId,
  murmur3,
  rankSamples,
  renderShotLayers,
  renderShotLinear,
  setShots,
  type ExrImage,
  type FilmLayer,
  type MaterialData,
  type MeshData,
  type Vec3,
} from '../src';
import { createFCurve, insertKeyframe } from '../src/anim/fcurve';
import { pooledBufferBytes, releaseRenderBuffers } from '../src/render/buffers';
import { lookCamera } from './render-desk-helpers';

/*
 * The layers of a shot for compositing programs (look/layers.ts): that they fit each other and the
 * picture, and that other programs find what they look for.
 */

afterEach(() => releaseRenderBuffers());

const W = 160;
const H = 90;
const SIZE = { width: W, height: H, range: [1, 40] as const };

/**
 * A lamp of a ball before a black nothing, seen from 8 m in front: a pixel in the middle is 0.0571 m wide.
 * A figure of two parts stands on its right.
 */
function stage(render: Parameters<SceneDoc['updateRender']>[0] = {}) {
  const doc = SceneDoc.create({ empty: true });
  doc.updateWorld({ color: [0, 0, 0], strength: 0 });
  doc.updateRender({ use_motion_blur: false, ...render });
  const glow = (name: string, light: number, more: Partial<MaterialData> = {}) =>
    doc.addMaterial({
      ...{ name, base_color: [0, 0, 0, 1], specular: 0, roughness: 1 },
      ...{ emission_color: [1, 1, 1], emission_strength: light, ...more },
    });
  const add = (
    name: string,
    mesh: MeshData,
    location: Vec3,
    material: string,
    parent: string | null = null,
  ) =>
    doc.addObject({
      ...{ type: 'MESH' as const, name, data: doc.addMesh(name, mesh) },
      ...{ location, parent, material_slots: [material] },
    });
  const ball = add(
    'Ball',
    createUVSphere({ radius: 1, segments: 48, ring_count: 24 }),
    [0, 0, 0],
    glow('L', 0.02),
  );
  const boy = doc.addObject({ type: 'EMPTY', name: 'Boy', location: [2.5, 0, 0] });
  add('Head', createCube({ size: 0.6 }), [0, 0, 0.8], glow('Skin', 0.01), boy);
  add('Coat', createCube({ size: 1 }), [0, 0, 0], glow('Cloth', 0.01), boy);
  const camera = lookCamera(doc, [0, -8, 0], [0, 0, 0]);
  setShots(doc, [{ id: 'one', name: 'one', camera, frame_start: 1, frame_end: 40 }]);
  const layers = (names: readonly FilmLayer[] = FILM_LAYERS, frame = 1, more: { width?: number } = {}) =>
    renderShotLayers(createExportRenderDocument(doc), { id: 'one', camera }, frame, {
      ...{ ...SIZE, ...more },
      layers: names,
    });
  return { doc, ball, boy, camera, add, glow, layers };
}

/** Values of a channel, copied. */
function channel(image: ExrImage, name: string): Float32Array {
  const c = image.channels.find((x) => x.name === name);
  if (!c) throw new Error(`${name} is not among ${image.channels.map((x) => x.name).join(' ')}`);
  const { data, stride = 1, offset = 0, table } = c;
  return Float32Array.from({ length: image.width * image.height }, (_, i) => {
    const v = data[i * stride + offset];
    return table ? table[v] : v;
  });
}

/** What of every pixel things of a name cover. */
function matte(image: ExrImage, kind: 'CryptoObject' | 'CryptoAsset', name: string): Float32Array {
  const out = new Float32Array(image.width * image.height);
  const id = matteId(name);
  for (const layer of [`${kind}00`, `${kind}01`])
    for (const [r, a] of ['rg', 'ba'])
      channel(image, `${layer}.${r}`).forEach((v, i, _, share = shares(`${layer}.${a}`)) => {
        if (v === id) out[i] += share[i];
      });
  function shares(of: string) {
    return (seen[of] ??= channel(image, of));
  }
  return out;
}
let seen: Record<string, Float32Array> = {};
afterEach(() => (seen = {}));

const at = (x: number, y: number) => y * W + x;
const middle = at(W / 2, H / 2);

describe('names as numbers', () => {
  it('are those of MurmurHash3', () => {
    expect(murmur3('')).toBe(0);
    expect(murmur3('hello')).toBe(0x248bfa47);
    expect(murmur3('hello, world')).toBe(0x149bbb7f);
    expect(murmur3('The quick brown fox jumps over the lazy dog')).toBe(0x2e4ff723);
    expect(murmur3('größer')).not.toBe(murmur3('großer'));
    // the numbers other renderers write for their layers
    expect(murmur3('crypto_object')).toBe(0xf834d0a6);
    expect(murmur3('crypto_material')).toBe(0xbda530a2);
    expect(murmur3('uCryptoAsset')).toBe(0xd593dd7e);
  });

  it('are ordinary numbers as floats', () => {
    const bits = (name: string) => new Uint32Array(Float32Array.of(matteId(name)).buffer)[0];
    let turned = 0;
    for (let i = 0; i < 4000; i++) {
      const name = `thing ${i}`;
      const exponent = (bits(name) >>> 23) & 255;
      expect(exponent > 0 && exponent < 255).toBe(true);
      if (bits(name) !== murmur3(name)) turned++;
      else continue;
      expect(bits(name) ^ murmur3(name)).toBe(1 << 23);
    }
    expect(turned).toBeGreaterThan(5);
  });
});

describe('samples counted', () => {
  it('are the things that cover a pixel most, the most first', () => {
    // two pixels of 2 × 2 samples: 5 5 | 0 7 above, 5 6 | 0 8 below; 8 is another name for 7
    const object = Uint32Array.from([5, 5, 0, 7, 5, 6, 0, 8]);
    const of = [0, 1, 2, 3, 4, 5, 6, 7, 7];
    const { thing, count } = rankSamples({ side: 2, object }, 2, 1, of, 9);
    expect([...thing]).toEqual([5, 6, 0, 0, 7, 0, 0, 0]);
    expect([...count]).toEqual([3, 1, 0, 0, 2, 0, 0, 0]);
  });

  it('of more things than fit keep those that cover most', () => {
    const object = Uint32Array.from([1, 1, 2, 2, 2, 3, 3, 3, 3, 4, 5, 5, 5, 5, 5, 0]);
    const { thing, count } = rankSamples({ side: 4, object }, 1, 1, [0, 1, 2, 3, 4, 5], 6);
    expect([...thing]).toEqual([5, 3, 2, 1]);
    expect([...count]).toEqual([5, 4, 3, 2]);
  });
});

describe('the layers of a shot', () => {
  it('are the picture alone, or with what is asked for', () => {
    const { layers } = stage();
    const names = (l: readonly FilmLayer[]) => layers(l).image.channels.map((c) => `${c.name}:${c.type}`);
    const light = ['R:HALF', 'G:HALF', 'B:HALF', 'A:HALF'];
    expect(names([])).toEqual(light);
    expect(names(['LIGHT'])).toEqual(light);
    expect(names(['DEPTH'])).toEqual([...light, 'Z:FLOAT']);
    expect(names(['NORMAL'])).toEqual([...light, 'N.X:HALF', 'N.Y:HALF', 'N.Z:HALF']);
    expect(names(['MOTION'])).toEqual([...light, 'forward.u:HALF', 'forward.v:HALF']);
    expect(names(['SHARP'])).toEqual([...light, 'sharp.R:HALF', 'sharp.G:HALF', 'sharp.B:HALF']);
    expect(names(['MATTES'])).toHaveLength(4 + 16);
    expect(names(FILM_LAYERS)).toHaveLength(4 + 3 + 1 + 3 + 2 + 16);
  });

  it('have the light the film is made of', () => {
    const { doc, camera, layers } = stage();
    const light = channel(layers().image, 'G');
    const { film } = renderShotLinear(createExportRenderDocument(doc), { id: 'one', camera }, 1, SIZE);
    expect(light).toEqual(Float32Array.from({ length: W * H }, (_, i) => film![i * 4 + 1]));
    expect(light[middle]).toBeCloseTo(0.02, 5);
  });

  it('mattes have the edges of the picture', () => {
    const { layers } = stage();
    const { image } = layers();
    const light = channel(image, 'G');
    const ball = matte(image, 'CryptoObject', 'Ball');
    const parts = ['Head', 'Coat'].map((n) => matte(image, 'CryptoObject', n));
    expect(ball[middle]).toBe(1);
    let soft = 0;
    for (let i = 0; i < light.length; i++) {
      // nothing else gives light: a pixel is as bright as it is covered
      expect(light[i]).toBeCloseTo(ball[i] * 0.02 + (parts[0][i] + parts[1][i]) * 0.01, 3);
      if (ball[i] > 0 && ball[i] < 1) soft++;
    }
    expect(soft).toBeGreaterThan(50);
    // a ball of a radius of 1 m, a little larger for standing nearer than its middle
    const area = ball.reduce((s, v) => s + v, 0);
    const pixel = (8 * 36) / 35 / W;
    expect(area).toBeGreaterThan((Math.PI / pixel ** 2) * 0.99);
    expect(area).toBeLessThan((Math.PI / pixel ** 2) * 1.04);
  });

  it('mattes know whom a thing belongs to', () => {
    const { layers } = stage();
    const { image } = layers(['MATTES']);
    const boy = matte(image, 'CryptoAsset', 'Boy');
    const [head, coat] = ['Head', 'Coat'].map((n) => matte(image, 'CryptoObject', n));
    boy.forEach((v, i) => expect(v).toBeCloseTo(head[i] + coat[i], 6));
    expect(matte(image, 'CryptoAsset', 'Ball')).toEqual(matte(image, 'CryptoObject', 'Ball'));
    const { attributes = {} } = image;
    const keys = Object.keys(attributes).filter((k) => k.startsWith('cryptomatte/'));
    // (the first seven digits of the numbers of the layers' own names)
    expect([...new Set(keys.map((k) => k.split('/')[1]))]).toEqual(['3ae39a5', 'f42029d']);
    const manifests = keys
      .filter((k) => k.endsWith('/manifest'))
      .map((k) => JSON.parse(attributes[k].value as string) as Record<string, string>);
    expect(manifests.map((m) => Object.keys(m))).toEqual([
      ['Ball', 'Coat', 'Head'],
      ['Ball', 'Boy'],
    ]);
    const ball = new Float32Array(Uint32Array.of(parseInt(manifests[0].Ball, 16)).buffer)[0];
    expect(ball).toBe(matteId('Ball'));
  });

  it('a pane counts as what is seen once it covers half', () => {
    for (const [opacity, inFront] of [
      [0.7, true],
      [0.3, false],
    ] as const) {
      const { add, glow, layers } = stage();
      const pane = glow('Glass', 0, { alpha: opacity, blend_method: 'BLEND' });
      add('Pane', createCube({ size: 0.5 }), [0, -2, 0], pane);
      const { image } = layers(['MATTES', 'DEPTH']);
      expect(matte(image, 'CryptoObject', 'Pane')[middle]).toBe(inFront ? 1 : 0);
      seen = {};
      expect(matte(image, 'CryptoObject', 'Ball')[middle]).toBe(inFront ? 0 : 1);
      seen = {};
      expect(channel(image, 'Z')[middle]).toBeCloseTo(inFront ? 5.75 : 7, 1);
    }
  });

  it('depths are metres from the plane of the camera, and far away where nothing is', () => {
    const { layers } = stage();
    const { image } = layers(['DEPTH']);
    const z = channel(image, 'Z');
    expect(z[middle]).toBeCloseTo(7, 2);
    expect(z[0]).toBe(FAR_AWAY);
    // the coat's front face, off the middle of the picture: 7.5 m from the plane, more from the eye
    const pixel = (7.5 * 36) / 35 / W;
    expect(z[at(Math.round(W / 2 + 2.5 / pixel), H / 2)]).toBeCloseTo(7.5, 2);
  });

  it('surfaces face where they do in the scene, wherever the camera looks from', () => {
    const { doc, layers, camera } = stage();
    const middleFaces = () => {
      const { image } = layers(['NORMAL']);
      return ['N.X', 'N.Y', 'N.Z'].map((n) => channel(image, n)[middle]);
    };
    const near = (n: number[], want: number[]) =>
      want.forEach((v, i) => expect(Math.abs(n[i] - v)).toBeLessThan(0.08));
    near(middleFaces(), [0, -1, 0]);
    expect(channel(layers(['NORMAL']).image, 'N.X')[0]).toBe(0);
    // from the left side, and from above
    doc.updateObject(camera, { location: [-8, 0, 0], rotation_euler: [Math.PI / 2, 0, -Math.PI / 2] });
    near(middleFaces(), [-1, 0, 0]);
    doc.updateObject(camera, { location: [0, 0, 8], rotation_euler: [0, 0, 0.7] });
    near(middleFaces(), [0, 0, 1]);
  });

  it('matrices put a place of the scene where it is on the picture', () => {
    const { doc, camera, boy, layers } = stage();
    doc.updateObject(camera, { location: [1, -9, 1.5], rotation_euler: [Math.PI / 2 - 0.1, 0.05, 0.12] });
    const { image } = layers(['MATTES']);
    const m = image.attributes!.worldToNDC.value as number[];
    const to = (p: Vec3) => {
      const [x, y, , w] = [0, 1, 2, 3].map(
        (c) => p[0] * m[c] + p[1] * m[4 + c] + p[2] * m[8 + c] + m[12 + c],
      );
      return [(x / w) * W, (y / w) * H];
    };
    for (const [name, place] of [
      ['Ball', [0, 0, 0]],
      ['Head', [...doc.getObject(boy)!.location.slice(0, 2), 0.8]],
    ] as [string, Vec3][]) {
      const covers = matte(image, 'CryptoObject', name);
      let [x, y, sum] = [0, 0, 0];
      covers.forEach((v, i) => {
        x += v * ((i % W) + 0.5);
        y += v * (Math.floor(i / W) + 0.5);
        sum += v;
      });
      const [u, v] = to(place);
      expect(Math.abs(x / sum - u)).toBeLessThan(0.5);
      expect(Math.abs(y / sum - v)).toBeLessThan(0.5);
    }
    // as the camera has it: right, up and ahead of it
    const c = image.attributes!.worldToCamera.value as number[];
    const eye = [1, -9, 1.5, 1];
    for (const k of [0, 1, 2]) expect(eye.reduce((s, v, i) => s + v * c[i * 4 + k], 0)).toBeCloseTo(0, 6);
    expect(c[14]).toBeGreaterThan(8); // the middle of the scene is 9 m ahead of it
  });

  it('move as far as the shutter lets them, and are sharp without their blurs', () => {
    const { doc, ball, camera, layers } = stage({ use_motion_blur: true });
    const still = Float32Array.from(channel(layers(['SHARP']).image, 'G'));
    expect(channel(layers(['SHARP']).image, 'sharp.G')).toEqual(still);
    // half a metre a frame to the right, a quarter up; the shutter is open for half a frame
    for (const [index, way] of [
      [0, 0.5],
      [2, 0.25],
    ]) {
      let keys = createFCurve({ target_type: 'object', target_id: ball, path: 'location', index });
      keys = insertKeyframe(keys, 1, 0, 'LINEAR');
      keys = insertKeyframe(keys, 11, way * 10, 'LINEAR');
      doc.setFCurve(keys);
    }
    const { image, camera: data } = layers(FILM_LAYERS, 1);
    const pixel = (7 * 36) / 35 / W; // (the ball's front is 7 m away)
    const [u, v] = [channel(image, 'forward.u'), channel(image, 'forward.v')];
    const spot = at(Math.round(W / 2 + ((0.125 / 8) * 7) / pixel), H / 2 - 1);
    expect(u[spot]).toBeCloseTo(0.25 / pixel, 0);
    expect(v[spot]).toBeCloseTo(0.125 / pixel, 0);
    expect(u[0]).toBe(0);
    expect(data).toEqual({
      ...{ shutter: 0.5, motion_shutter: 0.5, lens_mm: 35, sensor_mm: 36, focus_m: null, f_stop: null },
    });
    expect(image.attributes!.shutterAngle.value).toBe(180);
    // the sharp light is that of the same moment without a shutter
    const sharp = channel(image, 'sharp.G');
    const light = channel(image, 'G');
    expect(sharp).not.toEqual(light);
    doc.updateRender({ use_motion_blur: false });
    const { film } = renderShotLinear(createExportRenderDocument(doc), { id: 'one', camera }, 1.25, SIZE);
    expect(sharp).toEqual(Float32Array.from({ length: W * H }, (_, i) => film![i * 4 + 1]));
    // a picture that is not blurred tells the ways too: it is blurred elsewhere. It shows the frame itself
    const unblurred = layers(FILM_LAYERS, 1);
    expect(unblurred.camera).toMatchObject({ shutter: 0, motion_shutter: 0.5 });
    expect(unblurred.image.attributes!.shutterAngle.value).toBe(0);
    expect(channel(unblurred.image, 'G')).toEqual(channel(unblurred.image, 'sharp.G'));
    const front = at(Math.round(W / 2), H / 2 - 1);
    expect(channel(unblurred.image, 'forward.u')[front]).toBeCloseTo(0.25 / pixel, 0);
    expect(channel(unblurred.image, 'forward.v')[front]).toBeCloseTo(0.125 / pixel, 0);
    // asking for them changes nothing else
    expect(channel(layers(['LIGHT'], 1).image, 'G')).toEqual(channel(unblurred.image, 'G'));
    doc.updateRender({ motion_blur_shutter: 0 });
    expect(channel(layers(['MOTION'], 1).image, 'forward.u').every((w) => w === 0)).toBe(true);
  });

  it('are the same whatever else is asked for, also beside drawn lines', () => {
    const { doc, layers } = stage({ use_motion_blur: true });
    for (const outline of [0, 1.5]) {
      doc.updateFilm({ look: { ...doc.getFilm().look, outline } });
      const all = layers().image;
      const kept = new Map(all.channels.map((c) => [c.name, channel(all, c.name)]));
      for (const one of FILM_LAYERS) {
        const { image } = layers([one]);
        for (const c of image.channels) expect(channel(image, c.name)).toEqual(kept.get(c.name));
      }
    }
  });

  it('tell the lens: its focus and its aperture', () => {
    const { doc, camera, layers } = stage();
    doc.updateCamera(doc.getObject(camera)!.data!, {
      ...{ lens: 50, dof_use: true, dof_focus_distance: 7.5, dof_aperture_fstop: 2 },
    });
    const { image, camera: data } = layers(['LIGHT']);
    expect(data).toEqual({
      lens_mm: 50,
      sensor_mm: 36,
      focus_m: 7.5,
      f_stop: 2,
      ...{ shutter: 0, motion_shutter: 0.5 },
    });
    const { pinholeFocalLength, focus, aperture, framesPerSecond } = image.attributes!;
    expect([pinholeFocalLength.value, focus.value, aperture.value]).toEqual([50, 7.5, 2]);
    expect(framesPerSecond.value).toEqual([24, 1]);
  });

  it('come out of a file as they went in', () => {
    const { layers } = stage();
    const { image } = layers();
    const file = encodeOpenEXR(image);
    const back = decodeOpenEXR(file);
    expect([back.width, back.height]).toEqual([W, H]);
    expect([...back.names].sort()).toEqual(image.channels.map((c) => c.name).sort());
    for (const c of image.channels) {
      const [is, was] = [back.channels[c.name], channel(image, c.name)];
      for (let i = 0; i < is.length; i += 7) {
        const v =
          c.type === 'HALF' ? Math.abs(is[i] - was[i]) <= Math.abs(was[i]) / 1000 + 1e-7 : is[i] === was[i];
        if (!v) throw new Error(`${c.name} at ${i}: ${is[i]} for ${was[i]}`);
      }
    }
  });

  it('do not take more memory than is said beforehand', () => {
    const { doc, layers } = stage({ use_motion_blur: true });
    const size = { width: 320, height: 180 };
    const all = [...FILM_LAYERS];
    releaseRenderBuffers();
    renderShotLayers(createExportRenderDocument(doc), { id: 'one', camera: doc.getScene().camera }, 1, {
      ...size,
      layers: all,
    });
    const said = estimateShotLayersBytes(doc, 'one', { ...size, layers: all });
    expect(said).toBeGreaterThanOrEqual(pooledBufferBytes());
    expect(said).toBeGreaterThan(estimateShotLayersBytes(doc, 'one', { ...size, layers: ['LIGHT'] }));
    layers();
  });
});
