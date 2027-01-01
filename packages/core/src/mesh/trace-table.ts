/*
 * The table behind mesh/trace.ts, in a module of its own without imports: mesh/types.ts writes it.
 */

/** A vertex made from others, with the share of each (the shares add up to 1). */
export interface VertexBlend {
  verts: number[];
  weights: number[];
}

/** For every vertex of a mesh what it was made from, in the numbers of the first mesh (null: nothing). */
export interface VertexTrace {
  /** Vertices of the first mesh. */
  count: number;
  from: (number | VertexBlend | null)[];
}

class TraceTable {
  private table = new WeakMap<object, VertexTrace>();
  /** Traces being written; without one every call returns at once. */
  private running = 0;

  start(mesh: object, trace: VertexTrace): void {
    this.table.set(mesh, trace);
    this.running++;
  }

  stop(mesh: object): void {
    this.table.delete(mesh);
    this.running--;
  }

  get(mesh: object): VertexTrace | undefined {
    return this.table.get(mesh);
  }

  copied(from: object, to: object): void {
    if (!this.running) return;
    const t = this.table.get(from);
    if (t) this.table.set(to, { count: t.count, from: t.from.slice() });
  }

  /** `to` has the vertices `verts` of `from`, in this order. */
  extracted(from: object, to: object, verts: Iterable<number>): void {
    if (!this.running) return;
    const t = this.table.get(from);
    if (t) this.table.set(to, { count: t.count, from: Array.from(verts, (v) => t.from[v]) });
  }

  added(mesh: object, src: readonly number[] = [], weights?: readonly number[]): void {
    if (!this.running) return;
    const t = this.table.get(mesh);
    if (t) t.from.push(blend(t, src, weights));
  }

  removed(mesh: object, remap: ArrayLike<number>): void {
    if (!this.running) return;
    const t = this.table.get(mesh);
    if (t) t.from = t.from.filter((_, i) => remap[i] >= 0);
  }
}

function blend(t: VertexTrace, src: readonly number[], weights?: readonly number[]): VertexTrace['from'][0] {
  const share = new Map<number, number>();
  let total = 0;
  src.forEach((v, k) => {
    const w = weights ? weights[k] : 1;
    const from = t.from[v];
    if (!w || from === null || from === undefined) return;
    total += w;
    if (typeof from === 'number') share.set(from, (share.get(from) ?? 0) + w);
    else from.verts.forEach((o, i) => share.set(o, (share.get(o) ?? 0) + w * from.weights[i]));
  });
  if (!share.size || Math.abs(total) < 1e-12) return null;
  if (share.size === 1) return share.keys().next().value!;
  return { verts: [...share.keys()], weights: [...share.values()].map((w) => w / total) };
}

export const traceTable = new TraceTable();
