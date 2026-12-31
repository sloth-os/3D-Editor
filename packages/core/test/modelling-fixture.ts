import { expect } from 'vitest';
import {
  buildTopology,
  countInconsistentEdges,
  createMesh,
  faceArea,
  faceNormalRaw,
  isClosedManifold,
  validateMesh,
  vertexCount,
  type MeshData,
  type Vec3,
} from '../src';

/** A mesh whose texture is a straight map of the place: every cut must keep it so. */
export function withPlainTexture(m: MeshData): MeshData {
  const uvs = m.faces.map((f) => f.flatMap((v) => plainUV(m.positions.slice(v * 3, v * 3 + 3) as Vec3)));
  return createMesh({ ...m, uvs });
}
const plainUV = (p: Readonly<Vec3>): [number, number] => [
  0.3 * p[0] + 0.1 * p[2] + 0.2,
  0.4 * p[1] - 0.2 * p[2],
];

export function totalArea(m: MeshData): number {
  let a = 0;
  for (let f = 0; f < m.faces.length; f++) a += faceArea(m, f);
  return a;
}

/** The texture is where it was: at every corner what the plain map gives for its place. */
export function textureError(m: MeshData): number {
  let worst = 0;
  m.faces.forEach((f, i) =>
    f.forEach((v, k) => {
      const [u, w] = plainUV(m.positions.slice(v * 3, v * 3 + 3) as Vec3);
      worst = Math.max(worst, Math.abs(m.uvs![i][k * 2] - u), Math.abs(m.uvs![i][k * 2 + 1] - w));
    }),
  );
  return worst;
}

/** Valid, wound alike, no vertices on their own, and closed when `closed`. */
export function expectSound(m: MeshData, closed: boolean, what = ''): void {
  expect(validateMesh(m), what).toEqual([]);
  expect(countInconsistentEdges(m), what).toBe(0);
  if (closed) expect(isClosedManifold(m), what).toBe(true);
  const topo = buildTopology(m);
  const lone = topo.vertEdges.filter((e) => !e.length).length;
  expect(lone, `${what}: vertices without edges`).toBe(0);
}

/** Signed volume of a closed mesh (positive when it is wound outwards). */
export function volumeOf(m: MeshData): number {
  let v = 0;
  for (let f = 0; f < m.faces.length; f++) {
    const n = faceNormalRaw(m, f);
    const a = m.faces[f][0] * 3;
    v += (m.positions[a] * n[0] + m.positions[a + 1] * n[1] + m.positions[a + 2] * n[2]) / 6;
  }
  return v;
}

export const vertsOf = (m: MeshData): Vec3[] =>
  Array.from({ length: vertexCount(m) }, (_, v) => m.positions.slice(v * 3, v * 3 + 3) as Vec3);
