import { describe, expect, it } from 'vitest';
import {
  DECAL_PROP,
  DECAL_SHAPES,
  DECAL_STAINS,
  cutDecal,
  decodeImage,
  encodePNG,
  base64Encode,
} from '../src';
import { nearestOnMesh, rayOnMesh } from '../src/paint/decal-shape';
import { shapePicture, stainPicture } from '../src/paint/decal-pictures';
import { vertexGroupWeights } from '../src/mesh/shape-keys';
import { setup } from './texture-kit';

/* Decals: skins cut from a surface, their pictures, texture.decal. */

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function cube() {
  const { doc, box } = setup();
  return doc.getMesh(doc.getObject(box('C', [0, 0, 0], [1, 1, 1]))!.data!)!;
}

describe('cutDecal', () => {
  const patch = { by: 'PATCH', at: [0, -0.5, 0], normal: [0, -1, 0], up: [0, 0, 1], depth: 0.2 } as const;
  const patchOf = (width: number, height: number, at = [0, -0.5, 0]) => ({
    ...patch,
    ...{ at: at as [number, number, number], width, height },
    ...{ normal: [0, -1, 0] as [number, number, number], up: [0, 0, 1] as [number, number, number] },
  });
  it('cuts the picture out of a wall: its size, its place, right way round from outside', () => {
    const skin = cutDecal({ mesh: cube(), world: IDENTITY, lift: 0.001 }, patchOf(0.4, 0.2))!;
    expect(skin.area).toBeCloseTo(0.08, 9);
    const { positions: P, faces, uvs } = skin.mesh;
    faces.forEach((f, i) =>
      f.forEach((v, c) => {
        expect(P[v * 3 + 1]).toBeCloseTo(-0.501, 3);
        // seen from −Y, x runs to the right and z up
        expect(uvs![i]![c * 2]).toBeCloseTo(P[v * 3]! / 0.4 + 0.5, 1);
        expect(uvs![i]![c * 2 + 1]).toBeCloseTo(P[v * 3 + 2]! / 0.2 + 0.5, 1);
      }),
    );
  });
  it('stops at the edge of the surface and misses what is elsewhere', () => {
    const over = cutDecal({ mesh: cube(), world: IDENTITY, lift: 0 }, patchOf(0.4, 0.2, [0.5, -0.5, 0]))!;
    expect(over.area).toBeCloseTo(0.04, 9);
    expect(cutDecal({ mesh: cube(), world: IDENTITY, lift: 0 }, patchOf(0.4, 0.2, [3, -0.5, 0]))).toBeNull();
  });
  it('goes round between two heights, and on what looks up', () => {
    const src = { mesh: cube(), world: IDENTITY, lift: 0 };
    const band = cutDecal(src, { by: 'BAND', from: -0.5, to: -0.2, repeat: 1 })!;
    expect(band.area).toBeCloseTo(4 * 0.3, 9);
    const heights = band.mesh.faces.flatMap((f, i) =>
      f.map((v, c) => [band.mesh.positions[v * 3 + 2]!, band.mesh.uvs![i]![c * 2 + 1]!]),
    );
    for (const [z, v] of heights) expect(v).toBeCloseTo((z! + 0.5) / 0.3, 6);
    const top = cutDecal(src, { by: 'TOP', from: -9, to: 9, repeat: 1, least: 0.5, full: 0.8 })!;
    expect(top.area).toBeCloseTo(1, 9);
  });
  it('knows where on the surface every corner came from', () => {
    const mesh = cube();
    const skin = cutDecal({ mesh, world: IDENTITY, lift: 0 }, patchOf(0.4, 0.2))!;
    skin.from.forEach((c, i) => {
      expect(c.w[0] + c.w[1] + c.w[2]).toBeCloseTo(1, 9);
      for (let k = 0; k < 3; k++) {
        const p = c.v.reduce((s, v, j) => s + mesh.positions[v * 3 + k]! * c.w[j]!, 0);
        expect(skin.mesh.positions[i * 3 + k]).toBeCloseTo(p, 6);
      }
    });
  });
  it('a mirrored object has its decal outside too', () => {
    const world = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const skin = cutDecal({ mesh: cube(), world, lift: 0.01 }, patchOf(0.4, 0.2))!;
    expect(skin.mesh.positions[1]).toBeCloseTo(-0.51, 6);
  });
});

describe('finding the surface', () => {
  it('by a ray and by the nearest place', () => {
    const hit = rayOnMesh(cube(), IDENTITY, [0.1, -3, 0.2], [0, 1, 0])!;
    expect(hit.distance).toBeCloseTo(2.5, 9);
    expect(hit.normal[1]).toBeCloseTo(-1, 9);
    expect(rayOnMesh(cube(), IDENTITY, [2, -3, 0], [0, 1, 0])).toBeNull();
    const near = nearestOnMesh(cube(), IDENTITY, [2, 0.3, 0.1])!;
    expect(near.at.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0.5, 0.3, 0.1]);
    expect(near.distance).toBeCloseTo(1.5, 9);
  });
});

describe('pictures', () => {
  const o = { color: [0.5, 0.3, 0.2] as [number, number, number], seed: 3 };
  it.each(Object.keys(DECAL_STAINS) as (keyof typeof DECAL_STAINS)[])(
    '%s: more with more, the same again',
    (kind) => {
      const make = (amount: number) => stainPicture(kind, { ...o, amount, size: [2, 1], resolution: 128 });
      const cover = (img: { data: ArrayLike<number> }) => {
        let s = 0;
        for (let i = 3; i < img.data.length; i += 4) s += img.data[i]! / 255 / (128 * 128);
        return s;
      };
      const [little, much] = [make(0.2), make(0.9)];
      expect(cover(little)).toBeGreaterThan(0.0005);
      expect(cover(much)).toBeGreaterThan(cover(little));
      expect(Buffer.from(make(0.9).data).equals(Buffer.from(much.data))).toBe(true);
    },
  );
  it('bands repeat across without a seam and are clear at their open end', () => {
    for (const kind of ['GRIME', 'DAMP', 'MOSS', 'RUST_RUNS'] as const) {
      const { data } = stainPicture(kind, { ...o, amount: 0.5, size: [2, 1], resolution: 128 });
      const open = DECAL_STAINS[kind].where === 'LOWER_EDGE' ? 0 : 127;
      for (let x = 0; x < 128; x++) expect(data[(open * 128 + x) * 4 + 3], kind).toBeLessThan(26);
      const step = (a: number, b: number) => {
        let s = 0;
        for (let y = 0; y < 128; y++)
          s += Math.abs(data[(y * 128 + a) * 4 + 3]! - data[(y * 128 + b) * 4 + 3]!);
        return s;
      };
      const inside = Array.from({ length: 127 }, (_, x) => step(x, x + 1));
      expect(step(127, 0), kind).toBeLessThanOrEqual(Math.max(...inside) * 1.2);
    }
  });
  it.each(DECAL_SHAPES)('%s has a clear rim, is full inside, wears off', (shape) => {
    const make = (wear: number) => shapePicture(shape, { ...o, wear, width: 96, height: 96 }).data;
    const fresh = make(0);
    for (let k = 0; k < 96; k++)
      for (const i of [k, 95 * 96 + k, k * 96, k * 96 + 95]) expect(fresh[i * 4 + 3]).toBe(0);
    const cover = (d: ArrayLike<number>) => {
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i]! > 200) n++;
      return n / (96 * 96);
    };
    expect(cover(fresh)).toBeGreaterThan(0.2);
    expect(cover(make(0.7))).toBeLessThan(cover(fresh) * 0.8);
  });
});

describe('texture.decal', () => {
  it('writes a name on a wall: a child of it, one undo step, moves along', () => {
    const { doc, ok, box, history } = setup();
    const wall = box('Wall', [2, 0, 1], [4, 0.2, 2]);
    const undo = history();
    const r = ok('texture.decal', { on: 'Wall', mark: 'TEXT', text: 'Hafen', size: 0.4, place: [0, 0.5] });
    expect(r.decals).toHaveLength(1);
    const { at, normal, object } = r.decals[0];
    expect(at).toEqual([2, -0.1, 1.5]);
    expect(normal).toEqual([0, -1, 0]);
    expect(r.size[1]).toBe(0.4);
    expect(r.size[0]).toBeGreaterThan(0.8);
    const o = doc.getObject(object)!;
    expect(o.parent).toBe(wall);
    expect(o.custom_props[DECAL_PROP]).toBe('TEXT');
    const middle = () => {
      const m = doc.worldMatrix(object);
      const P = doc.getMesh(o.data!)!.positions;
      let x = 0;
      for (let i = 0; i < P.length; i += 3)
        x += (m[0]! * P[i]! + m[4]! * P[i + 1]! + m[8]! * P[i + 2]! + m[12]!) / (P.length / 3);
      return x;
    };
    const x = middle();
    doc.updateObject(wall, { location: [5, 0, 1] });
    expect(middle() - x).toBeCloseTo(3, 6);
    // (the move, then the letters)
    undo.undo();
    expect(doc.getObject(object)).toBeTruthy();
    undo.undo();
    expect(doc.getObject(object)).toBeNull();
    expect(doc.listImages()).toHaveLength(0);
  });

  it('dirt goes round the lower edge of everything named; the same dirt is one image', () => {
    const { doc, ok, box } = setup();
    box('A', [0, 0, 1], [2, 2, 2]);
    box('B', [5, 0, 1], [2, 2, 2]);
    const r = ok('texture.decal', { on: ['A', 'B'], mark: 'GRIME', size: 0.5 });
    expect(r.decals.map((d: any) => d.area)).toEqual([4, 4]);
    expect(doc.listImages()).toHaveLength(1);
    const m = doc.getMaterial(r.material.id)!;
    expect(m.blend_method).toBe('BLEND');
    // decals take no decals, and lie above those before them
    const twice = ok('texture.decal', { on: ['A', 'B'], mark: 'MOSS' });
    expect(twice.decals).toHaveLength(2);
    const reach = (id: string) => Math.max(...doc.getMesh(doc.getObject(id)!.data!)!.positions.map(Math.abs));
    expect(reach(twice.decals[0].object)).toBeGreaterThan(reach(r.decals[0].object));
  });

  it('begins at a level, keeps to a material, lies on top', () => {
    const { doc, ok, fail, box } = setup();
    const a = box('Tower', [0, 0, 5], [2, 2, 10]);
    const zs = (id: string) => {
      const P = doc.getMesh(doc.getObject(id)!.data!)!.positions;
      return Array.from({ length: P.length / 3 }, (_, i) => P[i * 3 + 2]! * 10 + 5);
    };
    const rust = ok('texture.decal', { on: 'Tower', mark: 'RUST_RUNS', level: 8, size: 2 });
    expect(Math.max(...zs(rust.decals[0].object))).toBeCloseTo(8, 1);
    expect(Math.min(...zs(rust.decals[0].object))).toBeCloseTo(6, 1);
    const snow = ok('texture.decal', { on: 'Tower', mark: 'SNOW' });
    expect(snow.decals[0].area).toBeCloseTo(4, 6);
    expect(fail('texture.decal', { on: 'Tower', mark: 'SNOW', only: 'Glass' })).toMatch(/Glass/);
    expect(ok('texture.decal', { on: 'Tower', mark: 'DUST', only: 'stuff' }).decals).toHaveLength(1);
    expect(doc.getObject(a)).toBeTruthy();
  });

  it('bends with the bones of what it lies on', () => {
    const { doc, ok } = setup();
    ok('character.create', { name: 'Ida', clothes: [{ item: 'sweater' }] });
    const r = ok('texture.decal', { on: 'Ida', mark: 'STAR', size: 0.12 });
    const o = doc.getObject(r.decals[0].object)!;
    const under = doc.getObject(o.parent!)!;
    expect(o.modifiers.map((m) => m.type)).toEqual(['ARMATURE']);
    expect(o.modifiers[0]!.type === 'ARMATURE' && under.modifiers.some((m) => m.type === 'ARMATURE')).toBe(
      true,
    );
    const mesh = doc.getMesh(o.data!)!;
    const count = mesh.positions.length / 3;
    const sum = new Float64Array(count);
    for (const g of doc.getVertexGroups(o.data!))
      vertexGroupWeights(g, count).forEach((w, i) => (sum[i]! += w));
    for (const s of sum) expect(s).toBeCloseTo(1, 2);
  }, 30_000);

  it('puts up a poster and keeps its shape', () => {
    const { doc, ok, box } = setup();
    box('Wall', [0, 0, 1], [4, 0.2, 2]);
    const data = new Uint8ClampedArray(20 * 30 * 4).fill(200);
    ok('texture.image_import', {
      data_base64: base64Encode(encodePNG({ width: 20, height: 30, data })),
      name: 'Poster',
    });
    const r = ok('texture.decal', { on: 'Wall', mark: 'IMAGE', image: 'Poster', size: 0.9, at: [1, -2, 1] });
    expect(r.size).toEqual([0.6, 0.9]);
    expect(r.decals[0].at).toEqual([1, -0.1, 1]);
    expect(doc.listImages()).toHaveLength(1);
  });

  it('says what is wrong', () => {
    const { ok, fail, box } = setup();
    box('Wall', [0, 0, 1], [4, 0.2, 2]);
    expect(fail('texture.decal', { on: 'Wall', mark: 'TEXT' })).toMatch(/text/);
    expect(fail('texture.decal', { on: 'Wall', mark: 'IMAGE' })).toMatch(/image/);
    expect(fail('texture.decal', { on: 'Wall', mark: 'IMAGE', image: 'none' })).toMatch(/image_import/);
    expect(fail('texture.decal', { on: 'Wall', mark: 'STAR', where: 'TOP' })).toMatch(/PATCH/);
    expect(fail('texture.decal', { on: 'Nobody', mark: 'STAR' })).toMatch(/Nobody/);
    ok('object.light_add', { type: 'SUN' });
    expect(fail('texture.decal', { on: 'Sun', mark: 'STAR' })).toBeTruthy();
    ok('mesh.primitive_torus_add', {});
    expect(fail('texture.decal', { on: 'Torus', mark: 'STAR', side: 'TOP' })).toMatch(/nearest place/);
  });

  it('the picture is a PNG that reads back', () => {
    const { doc, ok, box } = setup();
    box('Wall', [0, 0, 1], [4, 0.2, 2]);
    const r = ok('texture.decal', { on: 'Wall', mark: 'CRACK' });
    const img = decodeImage(doc.getImageBytes(r.image)!)!;
    expect(img.width).toBe(512);
  });
});
