import {
  evaluateModifierStack,
  flatUVs,
  identity4,
  nearestOnSurface,
  nearestWeights,
  sameFaces,
  surfaceAtlas,
  triangulateFaceCorners,
  type MeshData,
  type ModifierData,
  type Vec3,
} from '@3d-editor/core';

/** Vertices of the mesh as it is stored, and their shares. */
export type Parts = [number, number][];

/**
 * Where the vertices of the mesh that is shown lie on the one that is stored: the same ones when no modifier
 * makes faces; between them after a subdivision, the others' images after a mirror.
 */
export class SkinMap {
  /** Three vertices and shares for each shown one; null: they are the same vertices. */
  private readonly from: { vertex: Int32Array; share: Float32Array } | null;
  /** False when the shown mesh cannot be led back to the stored one. */
  readonly fits: boolean;

  constructor(
    readonly rest: MeshData,
    readonly shown: MeshData,
    modifiers: readonly ModifierData[],
    known?: SkinMap,
  ) {
    const same = sameFaces(rest, shown);
    this.from = same ? null : (known?.from ?? trace(rest, shown, modifiers));
    this.fits = same || !!this.from;
  }

  /** The same map for the mesh in another pose. */
  moved(shown: MeshData): SkinMap {
    return new SkinMap(this.rest, shown, [], this);
  }

  /** Values of the stored vertices for the shown ones. */
  spread(values: ArrayLike<number>, size = 1): Float32Array {
    const { from } = this;
    if (!from) return Float32Array.from(values);
    const n = from.vertex.length / 3;
    const out = new Float32Array(n * size);
    for (let i = 0; i < n * 3; i++) {
      const v = from.vertex[i];
      for (let k = 0; k < size; k++) out[((i / 3) | 0) * size + k] += values[v * size + k] * from.share[i];
    }
    return out;
  }

  /** The stored vertices round a place (in the shown mesh's own space) on one of its faces. */
  at(face: number, point: readonly number[]): Parts {
    const loop = this.shown.faces[face];
    const c = triangulateFaceCorners(this.shown, face);
    const P = this.shown.positions;
    let best = { far: Infinity, corners: [0, 0, 0], w: [1, 0, 0] as Vec3 };
    for (let t = 0; t + 2 < c.length; t += 3) {
      const of = [loop[c[t]], loop[c[t + 1]], loop[c[t + 2]]];
      const C = Float32Array.from(of.flatMap((v) => [0, 1, 2].map((d) => P[v * 3 + d])));
      const w = nearestWeights(C, 0, point);
      let far = 0;
      for (let d = 0; d < 3; d++) far += (w[0] * C[d] + w[1] * C[3 + d] + w[2] * C[6 + d] - point[d]) ** 2;
      if (far < best.far) best = { far, corners: of, w };
    }
    const sum = new Map<number, number>();
    best.corners.forEach((v, i) => {
      if (!this.from) sum.set(v, (sum.get(v) ?? 0) + best.w[i]);
      else
        for (let k = v * 3; k < v * 3 + 3; k++)
          sum.set(this.from.vertex[k], (sum.get(this.from.vertex[k]) ?? 0) + best.w[i] * this.from.share[k]);
    });
    return [...sum].filter(([, k]) => k > 0).sort((a, b) => b[1] - a[1]);
  }
}

/**
 * The modifiers run once more on the mesh at rest with every vertex coloured by its place: what they make of
 * the colours tells where each new vertex comes from. Those that only bend are left out.
 */
function trace(rest: MeshData, shown: MeshData, modifiers: readonly ModifierData[]) {
  const P = rest.positions;
  const n = P.length / 3;
  let [low, high] = [Infinity, -Infinity];
  for (const x of P) {
    if (x < low) low = x;
    if (x > high) high = x;
  }
  const size = high - low || 1;
  const colors = new Array<number>(n * 4);
  for (let v = 0; v < n; v++) {
    for (let k = 0; k < 3; k++) colors[v * 4 + k] = (P[v * 3 + k] - low) / size;
    colors[v * 4 + 3] = 1;
  }
  const { mesh } = evaluateModifierStack(
    { ...rest, colors },
    modifiers.filter((m) => m.type !== 'ARMATURE'),
    { frame: 1, objectMatrix: identity4(), getObjectMesh: () => null, forRender: false, editMode: false },
  );
  if (!mesh.colors || !sameFaces(mesh, shown)) return null;
  const surface = surfaceAtlas(
    rest,
    flatUVs(rest.faces.map((f) => new Array<number>(f.length * 2).fill(0))),
    1,
  );
  const m = shown.positions.length / 3;
  const vertex = new Int32Array(m * 3);
  const share = new Float32Array(m * 3);
  const known = new Map<string, number>();
  for (let v = 0; v < m; v++) {
    const p = [0, 1, 2].map((k) => mesh.colors![v * 4 + k] * size + low);
    const key = p.map((x) => Math.round(((x - low) / size) * 1e6)).join();
    const twin = known.get(key);
    if (twin !== undefined) {
      vertex.copyWithin(v * 3, twin * 3, twin * 3 + 3);
      share.copyWithin(v * 3, twin * 3, twin * 3 + 3);
      continue;
    }
    known.set(key, v);
    const hit = nearestOnSurface(surface, p);
    if (!hit) return null;
    for (let k = 0; k < 3; k++) {
      vertex[v * 3 + k] = surface.vertices[hit.tri * 3 + k];
      share[v * 3 + k] = hit.weights[k];
    }
  }
  return { vertex, share };
}
