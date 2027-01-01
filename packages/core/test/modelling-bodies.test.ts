import { describe, expect, it } from 'vitest';
import {
  SceneDoc,
  bisect,
  countInconsistentEdges,
  createCharacter,
  createMesh,
  edgeKey,
  emptySelection,
  knifeCut,
  validateMesh,
  type MeshData,
  type Vec3,
} from '../src';
import { seededRandom } from '../src/mesh/ops/util';
import { buildProp } from '../src/sets/props';
import { textureError, totalArea, withPlainTexture } from './modelling-fixture';

/*
 * Random cuts through things of films: the head of a person and props of sets, with their creases, open
 * borders, parts that lie in one another and warped faces.
 */

const none = emptySelection();

/** Length of all borders, and the edges with more than two faces. */
function borders(m: MeshData): { open: number; many: number } {
  const uses = new Map<string, [number, number, number]>();
  for (const f of m.faces)
    f.forEach((v, i) => {
      const w = f[(i + 1) % f.length];
      const k = edgeKey(v, w);
      const u = uses.get(k);
      if (u) u[2]++;
      else uses.set(k, [v, w, 1]);
    });
  let [open, many] = [0, 0];
  const p = m.positions;
  for (const [a, b, n] of uses.values()) {
    if (n === 1) open += Math.hypot(...[0, 1, 2].map((k) => p[a * 3 + k] - p[b * 3 + k]));
    if (n > 2) many++;
  }
  return { open, many };
}

function head(): MeshData {
  const doc = SceneDoc.create({ empty: true });
  createCharacter(doc, { detail: 0 }, { location: [0, 0, 0] });
  return doc.getMesh(doc.listObjects().find((o) => o.name.endsWith('.Head'))!.data!)!;
}

describe('random cuts through things of films', () => {
  for (const [name, make] of [
    ['head', head],
    ...['boat', 'ship_wheel', 'throne'].map((id) => [id, () => buildProp(id).mesh] as const),
  ] as [string, () => MeshData][])
    it(`leaves a ${name} whole`, () => {
      const made = make();
      const body = withPlainTexture(createMesh({ positions: [...made.positions], faces: made.faces }));
      const lo: Vec3 = [Infinity, Infinity, Infinity];
      const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
      body.positions.forEach((x, i) => {
        lo[i % 3] = Math.min(lo[i % 3], x);
        hi[i % 3] = Math.max(hi[i % 3], x);
      });
      const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
      const rnd = seededRandom(11);
      const dir = (): Vec3 => [rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1];
      const place = (): Vec3 => [0, 1, 2].map((k) => lo[k] + (0.15 + 0.7 * rnd()) * (hi[k] - lo[k])) as Vec3;
      const [area, turned, border] = [totalArea(body), countInconsistentEdges(body), borders(body)];
      let m = body;
      let [cut, whole] = [0, 0];
      for (let i = 0; i < 12; i++) {
        const what = `${name} after cut ${i}`;
        if (i % 3 < 2) {
          const r = bisect(m, none, { co: place(), no: dir() });
          cut += r.cut;
          whole += r.whole;
          m = r.mesh;
        } else {
          const r = knifeCut(m, [{ points: [place(), place(), place()], cyclic: rnd() > 0.5 }], {
            direction: dir(),
            through: rnd() > 0.5,
          });
          cut += r.cut;
          whole += r.whole;
          m = r.mesh;
        }
        expect(validateMesh(m), what).toEqual([]);
        expect(countInconsistentEdges(m), what).toBeLessThanOrEqual(turned * 3);
        const now = borders(m);
        expect(now.many, what).toBeLessThanOrEqual(border.many * 3);
        expect(Math.abs(now.open - border.open), what).toBeLessThan(1e-6 * size);
        // (the same for the area of a warped face: it depends on how it is divided)
        expect(Math.abs(totalArea(m) / area - 1), what).toBeLessThan(2e-3);
        // (a point inside a warped face has no one place: its texture may lie a thousandth beside it)
        expect(textureError(m), what).toBeLessThan(1e-3);
      }
      expect(cut).toBeGreaterThan(200);
      expect(whole / cut).toBeLessThan(0.01);
    });
});
