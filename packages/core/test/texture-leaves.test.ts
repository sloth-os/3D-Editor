import { describe, expect, it } from 'vitest';
import {
  LEAF_CELLS,
  LEAF_KINDS,
  LEAF_SEASONS,
  LEAF_SPECIES,
  cloneMesh,
  decodeMesh,
  encodeMesh,
  makeLeafPicture,
  type LeafSpecies,
  type MeshData,
} from '../src';
import { buildRenderBuffers } from '../src/mesh/render-buffers';
import { setup } from './texture-kit';

/* Pictures of twigs (paint/leaves.ts), texture.generate for them, and the normals their cards carry. */

const picture = (species: LeafSpecies, o: Partial<Parameters<typeof makeLeafPicture>[0]> = {}) =>
  makeLeafPicture({ species, season: 'SUMMER', seed: 1, resolution: 128, style: 'PAINTED', ...o });

describe('makeLeafPicture', () => {
  it('draws the same twice, and other twigs for another seed', () => {
    const [a, b, c] = [picture('OAK'), picture('OAK'), picture('OAK', { seed: 2 })];
    for (const k of ['color', 'mask', 'normal', 'packed'] as const)
      expect(Buffer.from(a[k].data).equals(Buffer.from(b[k].data)), k).toBe(true);
    expect(Buffer.from(a.mask.data).equals(Buffer.from(c.mask.data))).toBe(false);
  });

  it.each([...LEAF_SPECIES])('covers as much as a twig of %s does, within its cell', (species) => {
    const p = picture(species);
    const { width, height, data } = p.mask;
    expect([width, height]).toEqual([256, 128]);
    const thin = species === 'GRASS' || species === 'REED';
    expect(p.covered[0]).toBeGreaterThan(thin ? 0.03 : 0.18);
    expect(p.covered[0]).toBeLessThan(0.6);
    expect(p.covered[2]).toBeGreaterThan(thin ? 0.1 : 0.35);
    expect(p.covered[2]).toBeLessThan(0.75);
    // what the picture says of itself is what it shows
    LEAF_CELLS.forEach(([u0, u1], i) => {
      let n = 0;
      const [x0, x1] = [u0 * width, u1 * width];
      for (let y = 0; y < height; y++)
        for (let x = x0; x < x1; x++) n += data[(y * width + x) * 4 + 1]! >= 128 ? 1 : 0;
      expect(Math.abs(n / ((x1 - x0) * height) - p.covered[i]!)).toBeLessThan(0.04);
      // nothing is cut off by the sides of its cell
      let cut = 0;
      for (let y = 0; y < height; y++)
        for (const x of [x0, x1 - 1]) cut += data[(y * width + x) * 4 + 1]! >= 128 ? 1 : 0;
      expect(cut, `side of cell ${i}`).toBeLessThanOrEqual(height * 0.03);
    });
  });

  it('has the colours of its leaves where it is clear: no seams in the small pictures of distance', () => {
    const p = picture('MAPLE', { color: LEAF_KINDS.MAPLE.colors.SUMMER });
    const mean = (covered: boolean) => {
      const sum = [0, 0, 0];
      let n = 0;
      for (let i = 0; i < p.mask.data.length; i += 4)
        if (p.mask.data[i + 1]! > 200 === covered && (covered || p.mask.data[i + 1]! < 20)) {
          for (let k = 0; k < 3; k++) sum[k]! += p.color.data[i + k]!;
          n++;
        }
      return sum.map((v) => v / n);
    };
    const [leaf, clear] = [mean(true), mean(false)];
    leaf.forEach((v, k) => expect(Math.abs(v - clear[k]!)).toBeLessThan(28));
  });

  it('turns in autumn, except what is green all year', () => {
    const shades = (species: LeafSpecies, season: (typeof LEAF_SEASONS)[number]) =>
      picture(species, { season, color: LEAF_KINDS[species].colors[season] }).average;
    const red = (hex: string) => parseInt(hex.slice(1, 3), 16) / parseInt(hex.slice(3, 5), 16);
    expect(red(shades('MAPLE', 'AUTUMN'))).toBeGreaterThan(red(shades('MAPLE', 'SUMMER')) + 0.4);
    expect(shades('FIR', 'AUTUMN')).toBe(shades('FIR', 'SUMMER'));
  });
});

describe('texture.generate LEAVES', () => {
  it('cuts twigs out of a plane, once, and takes them back in one step', () => {
    const { doc, ok, fail, box, state, history } = setup();
    ok('mesh.primitive_plane_add', { size: 1 });
    const plane = state.activeId!;
    const undo = history();
    const r = ok('texture.generate', { kind: 'LEAVES', species: 'BIRCH', season: 'AUTUMN', part: 'BOUGH', object: plane, resolution: 256 }); // prettier-ignore
    expect(r.cells.map((c: { name: string }) => c.name)).toEqual(['TWIG', 'TWIG_B', 'BOUGH']);
    expect(r.cells[2].metres).toBeGreaterThan(r.cells[0].metres * 2);
    const m = doc.getMaterial(r.material.id)!;
    expect(m.blend_method).toBe('CLIP');
    expect(m.textures!.alpha).toMatchObject({ image: r.images.mask, scale: [0.5, 1], offset: [0.5, 0] });
    expect(doc.getImage(r.images.color)).toMatchObject({ width: 256, height: 128 });
    expect(doc.listImages()).toHaveLength(4);
    undo.undo();
    expect(doc.listImages()).toHaveLength(0);
    expect(doc.listMaterials().some((q) => q.blend_method === 'CLIP')).toBe(false);
    undo.redo();
    // the same again adds no files
    const again = ok('texture.generate', { kind: 'LEAVES', species: 'BIRCH', season: 'AUTUMN', resolution: 256 }); // prettier-ignore
    expect(again.added_bytes).toBe(0);
    expect(fail('texture.generate', { kind: 'LEAVES', colors: ['#112233', '#112233'] })).toMatch(/1 colour/);
    const cube = box('Crate', [0, 0, 0], [1, 1, 1]);
    doc.setMesh(doc.getObject(cube)!.data!, { ...doc.getMesh(doc.getObject(cube)!.data!)!, uvs: null });
    expect(fail('texture.generate', { kind: 'LEAVES', object: cube, resolution: 256 })).toMatch(/UV map/);
  });

  it('is in the library', () => {
    const { ok } = setup();
    const { leaves } = ok('texture.describe', { library: true });
    expect(leaves.map((l: { species: string }) => l.species)).toEqual([...LEAF_SPECIES]);
  });
});

describe('normals of a mesh', () => {
  const card: MeshData = {
    positions: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1],
    faces: [[0, 1, 2, 3]],
    faceMaterials: [0],
    faceSmooth: [true],
    uvs: [[0, 0, 1, 0, 1, 1, 0, 1]],
    colors: null,
    edgeAttrs: {},
    looseEdges: [],
  };
  const normals = [0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0];

  it('are stored behind what was stored before, and only where there are any', () => {
    const plain = encodeMesh(card);
    const own = encodeMesh({ ...card, normals });
    expect(own.length).toBe(plain.length + 12);
    expect(own.slice(8, plain.length)).toEqual(plain.slice(8));
    expect(decodeMesh(plain)).not.toHaveProperty('normals');
    expect(decodeMesh(own).normals).toEqual(normals);
    expect(cloneMesh(decodeMesh(own)).normals).toEqual(normals);
  });

  it('light the mesh; 0, 0, 0 and a wrong number leave it to the faces', () => {
    const rb = buildRenderBuffers({ ...card, normals });
    const of = (v: number) => [...rb.normals.slice(v * 3, v * 3 + 3)].map((n) => Math.round(n) + 0);
    const at = (source: number) => of([...rb.vertexSource].indexOf(source));
    expect(rb.ownNormals).toBe(true);
    expect([at(0), at(2), at(3)]).toEqual([[0, 0, 1], [1, 0, 0], [0, -1, 0]]); // prettier-ignore
    const wrong = buildRenderBuffers({ ...card, normals: [0, 0, 1] });
    expect(wrong.ownNormals).toBeUndefined();
    expect([...wrong.normals.slice(0, 3)].map((n) => Math.round(n) + 0)).toEqual([0, -1, 0]);
  });
});
