import { describe, expect, it } from 'vitest';
import {
  TEXTURE_KINDS,
  TEXTURE_LIBRARY,
  decodeImage,
  encodeJPEG,
  makeTextureSet,
  pieceCoordinates,
  slotMapping,
  type MeshData,
} from '../src';
import { blur, cells, noise } from '../src/paint/tile';
import { setup } from './texture-kit';

/* The library of generated materials: its pictures, texture.generate, texture.dress. */

const rms = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < a.length; i++)
    if (i % 4 < 3) {
      sum += (a[i]! - b[i]!) ** 2;
      n++;
    }
  return Math.sqrt(sum / n);
};

describe('encodeJPEG', () => {
  it.each([
    [64, 48],
    [37, 21],
    [1, 1],
  ])('writes %i × %i pictures that read back nearly the same', (width, height) => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const x = i % width;
      const y = Math.floor(i / width);
      data.set([128 + 90 * Math.sin(x / 9), 128 + 90 * Math.cos(y / 7), 60 + x + y, 255], i * 4);
    }
    const file = encodeJPEG({ width, height, data }, 92);
    expect([...file.slice(0, 3), ...file.slice(-2)]).toEqual([0xff, 0xd8, 0xff, 0xff, 0xd9]);
    const back = decodeImage(file)!;
    expect([back.width, back.height]).toEqual([width, height]);
    expect(rms(back.data, data)).toBeLessThan(2.5);
  });
  it('is smaller with less quality, and refuses what the format cannot hold', () => {
    const img = {
      width: 64,
      height: 64,
      data: new Uint8ClampedArray(64 * 64 * 4).map((_, i) => (i * 7919) % 251),
    };
    expect(encodeJPEG(img, 40).length).toBeLessThan(encodeJPEG(img, 90).length * 0.7);
    expect(() => encodeJPEG({ width: 0, height: 1, data: new Uint8ClampedArray(0) })).toThrow(/1 to 65535/);
  });
});

describe('fields', () => {
  /** The step over the border of a tile against the steps inside. */
  const seam = (f: Float32Array, n: number) => {
    let across = 0;
    let inside = 0;
    for (let k = 0; k < n; k++) {
      across += Math.abs(f[k * n]! - f[k * n + n - 1]!) + Math.abs(f[k]! - f[(n - 1) * n + k]!);
      for (const at of [n >> 2, n >> 1, 3 * (n >> 2)])
        inside +=
          (Math.abs(f[k * n + at]! - f[k * n + at - 1]!) + Math.abs(f[at * n + k]! - f[(at - 1) * n + k]!)) /
          3;
    }
    return across / inside;
  };
  it('repeat without a seam', () => {
    const n = 128;
    const wild = noise(n, { cells: [3, 5], octaves: 4, seed: 7 });
    expect(seam(wild, n)).toBeLessThan(1.6);
    expect(seam(blur(wild, n, 5), n)).toBeLessThan(1.6);
    expect(seam(blur(wild, n, 9, 'y'), n)).toBeLessThan(1.6);
    expect(seam(cells(n, { cells: [6, 6], jitter: 1, seed: 3 }).near, n)).toBeLessThan(1.6);
  });
  it('a blur keeps the mean and takes the unrest', () => {
    const f = noise(64, { cells: 8, seed: 1 });
    const g = blur(f, 64, 4);
    const mean = (a: Float32Array) => a.reduce((s, v) => s + v, 0) / a.length;
    const unrest = (a: Float32Array) => a.reduce((s, v) => s + (v - mean(a)) ** 2, 0);
    expect(mean(g)).toBeCloseTo(mean(f), 4);
    expect(unrest(g)).toBeLessThan(unrest(f) * 0.5);
  });
});

describe('makeTextureSet', () => {
  it.each(TEXTURE_KINDS)('%s: tiles, says its colour, has bumps', (kind) => {
    const n = 64;
    const set = makeTextureSet(TEXTURE_LIBRARY[kind], { style: 'PAINTED', seed: 1, resolution: n });
    for (const img of [set.color, set.normal, set.packed]) expect([img.width, img.height]).toEqual([n, n]);
    // the step over the border is no larger than the largest steps inside are
    const steps = (img: { data: ArrayLike<number> }, x: number) => {
      const other = (x + 1) % n;
      let s = 0;
      for (let y = 0; y < n; y++)
        for (let q = 0; q < 3; q++)
          s += Math.abs(img.data[(y * n + x) * 4 + q]! - img.data[(y * n + other) * 4 + q]!);
      return s / n / 3;
    };
    for (const img of [set.color, set.normal]) {
      const inside = Array.from({ length: n - 1 }, (_, x) => steps(img, x));
      expect(steps(img, n - 1)).toBeLessThanOrEqual(Math.max(...inside) * 1.35 + 1);
    }
    // normals look outward on average, straight up
    let [x, y, z] = [0, 0, 0];
    for (let i = 0; i < n * n; i++) {
      x += set.normal.data[i * 4]! / 127.5 - 1;
      y += set.normal.data[i * 4 + 1]! / 127.5 - 1;
      z += set.normal.data[i * 4 + 2]! / 127.5 - 1;
    }
    expect(Math.hypot(x, y) / (n * n)).toBeLessThan(0.05);
    expect(z / (n * n)).toBeGreaterThan(0.5);
    expect(set.roughness).toBeGreaterThan(0);
    expect(set.roughness).toBeLessThanOrEqual(1);
  });
  it('is the same for the same numbers, another for another seed, wear or style', () => {
    const make = (o: object) =>
      makeTextureSet(TEXTURE_LIBRARY.PAINTED_WOOD, { style: 'PAINTED', seed: 1, resolution: 64, ...o }).color
        .data;
    expect(Buffer.from(make({})).equals(Buffer.from(make({})))).toBe(true);
    expect(rms(make({}), make({ seed: 2 }))).toBeGreaterThan(2);
    expect(rms(make({ wear: 0 }), make({ wear: 1 }))).toBeGreaterThan(5);
    expect(rms(make({}), make({ style: 'NATURAL' }))).toBeGreaterThan(2);
  });
  it('a set to be tinted is light, so that the colour of the material shows', () => {
    const o = { style: 'PAINTED', seed: 1, resolution: 64, tint: true } as const;
    const set = makeTextureSet(TEXTURE_LIBRARY.KNIT, o);
    let mean = 0;
    for (let i = 0; i < 64 * 64; i++) mean += set.color.data[i * 4 + 1]! / (64 * 64);
    expect(mean).toBeGreaterThan(170);
  });
});

describe('texture.generate', () => {
  it('puts a finished material on an object, in metres, in one undo step', () => {
    const { doc, ok, box, history } = setup();
    const id = box('Wall', [0, 0, 1], [4, 0.2, 2]);
    const undo = history();
    const r = ok('texture.generate', { object: 'Wall', kind: 'BRICK', resolution: 256 });
    const m = doc.getMaterial(doc.getObject(id)!.material_slots[0]!)!;
    expect(r.material.id).toBe(m.id);
    expect(Object.keys(m.textures).sort()).toEqual(
      expect.arrayContaining(['base_color', 'normal', 'occlusion', 'roughness']),
    );
    const slot = m.textures.base_color!;
    expect(slot.projection).toBe('BOX');
    expect(slotMapping(slot, 'base_color').a).toBeCloseTo(1 / TEXTURE_LIBRARY.BRICK.size, 5);
    expect(m.textures.roughness!.image).toBe(m.textures.occlusion!.image);
    expect(doc.listImages()).toHaveLength(3);
    // the same again takes the same images
    box('Other', [6, 0, 1], [4, 0.2, 2]);
    ok('texture.generate', { object: 'Other', kind: 'BRICK', resolution: 256 });
    expect(doc.listImages()).toHaveLength(3);
    undo.undo();
    expect(doc.listMaterials().filter((x) => x.textures.base_color)).toHaveLength(1);
    while (undo.canUndo()) undo.undo();
    expect(doc.listImages()).toHaveLength(0);
  });
  it('makes the pictures alone, in colours of its own', () => {
    const { doc, ok } = setup();
    const o = { kind: 'KNIT', resolution: 256 };
    const blue = ok('texture.generate', { ...o, colors: ['#205080'], name: 'Scarf' });
    expect(blue.material).toBeNull();
    expect(doc.getImage(blue.images.color)!.name).toMatch(/^Scarf/);
    const red = ok('texture.generate', { ...o, colors: ['#a02020'] });
    const channel = (c: string, k: number) => parseInt(c.slice(1 + 2 * k, 3 + 2 * k), 16);
    expect(channel(blue.average_color, 2)).toBeGreaterThan(channel(blue.average_color, 0) + 30);
    expect(channel(red.average_color, 0)).toBeGreaterThan(channel(red.average_color, 2) + 30);
    // the bumps are the same picture
    expect(red.images.normal).toBe(blue.images.normal);
  });
  it('says what is wrong', () => {
    const { fail, ok } = setup();
    expect(fail('texture.generate', { kind: 'CHEESE' })).toMatch(/BRICK/);
    expect(fail('texture.generate', { kind: 'BRICK', object: 'Nobody' })).toMatch(/Nobody/);
    expect(fail('texture.generate', { kind: 'BRICK', resolution: 300 })).toMatch(/resolution/);
    ok('object.light_add', { type: 'SUN' });
    expect(fail('texture.generate', { kind: 'BRICK', object: 'Sun', resolution: 256 })).toMatch(/materials/);
  });
});

describe('pieceCoordinates', () => {
  /** Two boards in one mesh: one along x, one along y. */
  const boards = (): MeshData => {
    const { doc, box } = setup();
    const m = doc.getMesh(doc.getObject(box('B', [0, 0, 0], [1, 1, 1]))!.data!)!;
    const put = (s: number[], t: number[]) => Array.from(m.positions, (v, i) => v * s[i % 3]! + t[i % 3]!);
    const n = m.positions.length / 3;
    return {
      ...m,
      positions: [...put([3, 0.2, 0.03], [0, 0, 0]), ...put([0.2, 3, 0.03], [5, 0, 0])],
      faces: [...m.faces, ...m.faces.map((f) => f.map((v) => v + n))],
      faceMaterials: [...m.faceMaterials, ...m.faceMaterials],
      faceSmooth: [...m.faceSmooth, ...m.faceSmooth],
    };
  };
  it('lays the grain along every board by itself, in metres', () => {
    const mesh = boards();
    const uv = pieceCoordinates(mesh, { scale: [1, 1, 1], repeat: 1, lay: () => 'GRAIN', seed: 1 });
    mesh.faces.forEach((f, i) => {
      const span = (k: 0 | 1) => {
        const v = f.map((_, c) => uv[i]![c * 2 + k]!);
        return Math.max(...v) - Math.min(...v);
      };
      const long =
        Math.max(...f.map((v) => mesh.positions[v * 3 + (i < 6 ? 0 : 1)]!)) -
        Math.min(...f.map((v) => mesh.positions[v * 3 + (i < 6 ? 0 : 1)]!));
      // the long way of the board is the picture's across or up, the same for both boards
      if (long > 2) expect(Math.max(span(0), span(1))).toBeCloseTo(3, 4);
    });
    const whichIsLong = (i: number) => {
      const xs = uv[i]!.filter((_, k) => k % 2 === 0);
      return Math.max(...xs) - Math.min(...xs) > 1;
    };
    const top = (from: number) =>
      mesh.faces.findIndex((f, i) => i >= from && f.every((v) => mesh.positions[v * 3 + 2]! > 0));
    expect(whichIsLong(top(0))).toBe(whichIsLong(top(6)));
  });
});

describe('texture.dress', () => {
  it('dresses a film set: colours stay, one undo step, set.update keeps the grain', () => {
    const { doc, ok, history } = setup();
    ok('set.create', { kind: 'INTERIOR', name: 'Room' });
    const before = new Map(doc.listMaterials().map((m) => [m.id, JSON.stringify(m)]));
    // (the leaves of its plants)
    const had = doc.listImages().length;
    const undo = history();
    const r = ok('texture.dress', { on: 'Room', resolution: 256 });
    expect(r.dressed.length).toBeGreaterThan(5);
    expect(r.images).toBe(doc.listImages().length - had);
    const touched = doc.listMaterials().filter((m) => JSON.stringify(m) !== before.get(m.id));
    expect(touched.length).toBe(r.dressed.length);
    // pieces have coordinates of their own
    const laid = doc
      .listObjects()
      .filter((o) => o.custom_props.texture_pieces !== undefined && o.type === 'MESH');
    expect(laid.length).toBeGreaterThan(0);
    expect(laid.every((o) => !!doc.getMesh(o.data!)!.uvs)).toBe(true);
    ok('set.update', { set: 'Room', seed: 2 });
    const again = doc
      .listObjects()
      .filter((o) => o.custom_props.texture_pieces !== undefined && o.type === 'MESH');
    expect(again.length).toBeGreaterThan(0);
    expect(again.every((o) => !!doc.getMesh(o.data!)!.uvs)).toBe(true);
    undo.undo();
    undo.undo();
    expect(doc.listImages()).toHaveLength(had);
    for (const m of doc.listMaterials()) expect(JSON.stringify(m)).toBe(before.get(m.id));
  }, 60_000);

  it('gives land what it is made of: rock on a cliff, earth on a path, sand in a desert', () => {
    const { doc, ok } = setup();
    ok('set.create', { kind: 'COAST', variant: 'LIGHTHOUSE_ISLAND', name: 'Isle' });
    ok('set.create', { kind: 'DESERT', name: 'Dunes', location: [400, 0, 0] });
    const kinds = (on: string): Record<string, string> =>
      Object.fromEntries(
        ok('texture.dress', { on, resolution: 256 }).dressed.map((d: { material: string; kind: string }) => [
          d.material,
          d.kind,
        ]),
      );
    expect(kinds('Isle')).toMatchObject({
      'Isle Ground': 'GRASS',
      'Isle Ground Rock': 'ROCK',
      'Isle Ground Sand': 'SAND',
      'Isle Ground Earth': 'SOIL',
    });
    expect(kinds('Dunes')).toMatchObject({ 'Dunes Ground': 'SAND' });
    // a path that is worn into the land later is earth too
    ok('set.create', { kind: 'MEADOW', name: 'Lea', location: [0, 400, 0], params: { path: 0 } });
    const made = () => doc.listMaterials().map((m) => m.name);
    expect(made()).not.toContain('Lea Ground Earth');
    const path = [-8, 0, 8].map((x) => [x, 400 + x / 2]);
    ok('set.ground', { set: 'Lea', kind: 'PATH', points: path, width: 2.4 });
    expect(made()).toContain('Lea Ground Earth');
  }, 90_000);

  it('goes by names, takes a wish, and leaves alone what it does not know', () => {
    const { doc, ok, fail, box } = setup();
    const wall = box('Wall', [0, 0, 0], [3, 0.2, 2]);
    const thing = box('Thing', [0, 2, 0], [1, 1, 1]);
    const material = (id: string) => doc.getMaterial(doc.getObject(id)!.material_slots[0]!)!;
    doc.updateMaterial(material(wall).id, { name: 'Old Brick' });
    const color = [...material(wall).base_color];
    const r = ok('texture.dress', { on: ['Wall', 'Thing'], resolution: 256 });
    expect(r.dressed).toMatchObject([{ material: 'Old Brick', kind: 'BRICK' }]);
    expect(r.left_plain).toEqual(['Thing Stuff']);
    expect(material(wall).base_color).toEqual(color);
    expect(Object.keys(material(thing).textures)).toHaveLength(0);
    ok('texture.dress', { on: 'Thing', materials: { 'Thing Stuff': 'KNIT' }, resolution: 256 });
    expect(material(thing).textures.base_color).toBeTruthy();
    // what has pictures keeps them unless told otherwise
    const image = material(wall).textures.base_color!.image;
    const other = { on: 'Wall', materials: { 'Old Brick': 'PLASTER' }, resolution: 256 };
    expect(fail('texture.dress', other)).toMatch(/replace: true/);
    expect(material(wall).textures.base_color!.image).toBe(image);
    ok('texture.dress', { ...other, replace: true });
    expect(material(wall).textures.base_color!.image).not.toBe(image);
  });

  it('dresses a character by its clothes and leaves skin and eyes', () => {
    const { ok } = setup();
    ok('character.create', {
      name: 'Ida',
      clothes: [{ item: 'sweater' }, { item: 'wellies' }, { item: 'scarf' }],
    });
    const r = ok('texture.dress', { on: 'Ida', resolution: 256 });
    const kinds = Object.fromEntries(r.dressed.map((d: any) => [d.material, d.kind]));
    expect(kinds['Ida Sweater']).toBe('KNIT');
    expect(kinds['Ida Scarf']).toBe('KNIT');
    expect(Object.keys(kinds).some((k) => /skin|eye|iris|hair|boots/i.test(k))).toBe(false);
  }, 30_000);

  it('gives the same project the same pictures', () => {
    const files = [1, 2].map(() => {
      const { doc, ok, box } = setup();
      box('Wall', [0, 0, 0], [3, 0.2, 2]);
      ok('texture.generate', { object: 'Wall', kind: 'ROCK', seed: 5, resolution: 256 });
      return doc.listImages().map((i) => Buffer.from(doc.getImageBytes(i.id)!).toString('base64'));
    });
    expect(files[0]).toEqual(files[1]);
  });
});
