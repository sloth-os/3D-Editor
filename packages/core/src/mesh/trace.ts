import type { ShapeKeyData, VertexGroupData } from '../doc/types';
import type { MeshData } from './types';
import { decodeFloat32, encodeFloat32 } from './shape-keys';
import { traceTable, type VertexTrace } from './trace-table';

/*
 * Where the vertices of an edited mesh come from. Skeletal weights and shape keys belong to vertex
 * numbers and are stored beside the mesh, so a tool that adds or removes vertices would lose them. While
 * a mesh is traced, its copies remember for every vertex which vertices of the first mesh it was made
 * from, and with which share; `carryVertexLayers` then writes weights and shape keys for the result.
 *
 * The bookkeeping is done where vertices are made and removed (mesh/types.ts cloneMesh and addVertex,
 * mesh/ops/util.ts addVertexFrom and removeVertices, mesh/ops/duplicate.ts extractMesh), so every tool
 * built on them has it.
 */

/** Runs `run` with `mesh` traced: copies made of it inside know where their vertices come from. */
export function tracingVertices<T>(mesh: MeshData, run: () => T): T {
  const n = mesh.positions.length / 3;
  const trace: VertexTrace = { count: n, from: Array.from({ length: n }, (_, i) => i) };
  traceTable.start(mesh, trace);
  try {
    return run();
  } finally {
    traceTable.stop(mesh);
  }
}

/** The trace of a mesh that a tool made from a traced one, or null when the tool did not keep it. */
export function vertexTraceOf(mesh: MeshData): VertexTrace | null {
  const t = traceTable.get(mesh);
  return t && t.from.length === mesh.positions.length / 3 ? t : null;
}

export interface VertexLayers {
  groups: VertexGroupData[];
  keys: ShapeKeyData[];
}

/** One value per component of every new vertex: the mean of what it was made from. */
function carry(values: Float32Array, size: number, trace: VertexTrace): Float32Array {
  const out = new Float32Array(trace.from.length * size);
  trace.from.forEach((from, i) => {
    if (from === null) return;
    if (typeof from === 'number') {
      for (let k = 0; k < size; k++) out[i * size + k] = values[from * size + k];
      return;
    }
    for (let j = 0; j < from.verts.length; j++)
      for (let k = 0; k < size; k++) out[i * size + k] += values[from.verts[j] * size + k] * from.weights[j];
  });
  return out;
}

/**
 * Weights and shape keys for a mesh made from `before`. A key keeps its distance to the mesh: where the
 * tool moved a vertex, the key moves along, as Blender's Edit Mode does.
 */
export function carryVertexLayers(
  layers: VertexLayers,
  before: MeshData,
  after: MeshData,
  trace: VertexTrace,
): VertexLayers {
  const groups = layers.groups.map((g) => {
    const w = decodeFloat32(g.weights);
    if (w.length !== trace.count) return g;
    // (a surface between four sides takes some corners off again: shares below 0)
    const next = carry(w, 1, trace).map((x) => Math.min(1, Math.max(0, x)));
    return { ...g, weights: encodeFloat32(next) };
  });
  const fits = layers.keys.some((k) => k.data.byteLength >> 2 === before.positions.length);
  const base = fits ? carry(Float32Array.from(before.positions), 3, trace) : null;
  const keys = layers.keys.map((k) => {
    const p = decodeFloat32(k.data);
    if (!base || p.length !== before.positions.length) return k;
    const out = carry(p, 3, trace);
    for (let i = 0; i < out.length; i++) out[i] += after.positions[i] - base[i];
    return { ...k, data: encodeFloat32(out) };
  });
  return { groups, keys };
}
