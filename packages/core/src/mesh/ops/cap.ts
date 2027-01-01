import type { Vec3 } from '../../math/types';
import type { MeshData } from '../types';
import { extent, insidePolygon, planeBasisView, signedArea, splitPolygon, type P2 } from './planar';
import { dkey, type FaceRec, faceRec, makeFace, pushTo, vpos } from './util';

/*
 * Closing the opening a plane leaves: loops of edges in one plane become faces, a loop inside another a
 * hole. A ring whose two borders have the same number of corners becomes a band of quads, every other
 * face with holes is divided so that no face has one.
 */

export interface CapResult {
  faces: FaceRec[];
  /** Openings that were closed, and chains of edges that do not close. */
  openings: number;
  open: number;
}

/**
 * Faces for the openings bordered by `edges`, given in the direction the new faces run along them, with
 * the normal `normal`. Material and shading come from `like`, the texture has the scale it has there.
 */
export function capOpenings(
  m: MeshData,
  edges: readonly (readonly [number, number])[],
  normal: Vec3,
  like: number | null,
): CapResult {
  const to = planeBasisView(normal, edges.length ? vpos(m, edges[0][0]) : [0, 0, 0]);
  const at = new Map<number, P2>();
  const flat = (v: number): P2 => {
    let p = at.get(v);
    if (!p) at.set(v, (p = to(vpos(m, v))));
    return p;
  };
  const out = new Map<number, number[]>();
  for (const [a, b] of edges) pushTo(out, a, b);
  const done = new Set<number>();
  const loops: number[][] = [];
  let open = 0;
  for (const [a0, b0] of edges) {
    if (done.has(dkey(a0, b0))) continue;
    const loop: number[] = [];
    let a = a0;
    let b = b0;
    for (;;) {
      done.add(dkey(a, b));
      loop.push(a);
      const nexts = (out.get(b) ?? []).filter((c) => !done.has(dkey(b, c)));
      if (b === a0) break;
      if (!nexts.length) {
        loop.length = 0;
        open++;
        break;
      }
      // where loops touch at a corner: the sharpest turn to the left keeps them apart
      const p = flat(a);
      const q = flat(b);
      const turn = (c: number): number => {
        const r = flat(c);
        const u: P2 = [q[0] - p[0], q[1] - p[1]];
        const w: P2 = [r[0] - q[0], r[1] - q[1]];
        return Math.atan2(u[0] * w[1] - u[1] * w[0], u[0] * w[0] + u[1] * w[1]);
      };
      const c = nexts.length === 1 ? nexts[0] : nexts.sort((x, y) => turn(y) - turn(x))[0];
      a = b;
      b = c;
    }
    // (a loop without area, there and back on one line, encloses nothing)
    const pts = loop.map(flat);
    if (loop.length >= 3 && Math.abs(signedArea(pts)) > 1e-12 * extent(pts) ** 2) loops.push(loop);
  }
  const areas = loops.map((l) => signedArea(l.map(flat)));
  const outers = loops.map((_, i) => i).filter((i) => areas[i] > 0);
  const holesOf = new Map<number, number[]>(outers.map((i) => [i, []]));
  loops.forEach((l, i) => {
    if (areas[i] > 0) return;
    const [x, y] = flat(l[0]);
    let best = -1;
    for (const o of outers)
      if (insidePolygon(loops[o].map(flat), x, y) && (best < 0 || areas[o] < areas[best])) best = o;
    if (best >= 0) holesOf.get(best)!.push(i);
    else open++;
  });

  const likeRec = like === null ? null : faceRec(m, like);
  const scale = textureScale(m, like);
  const uv = (loop: readonly number[]): number[] => loop.flatMap((v) => flat(v).map((x) => x * scale));
  const face = (loop: number[]): FaceRec => makeFace(m, loop, likeRec, uv(loop), true);
  const faces: FaceRec[] = [];
  let openings = 0;
  for (const o of outers) {
    const outer = loops[o];
    const holes = holesOf.get(o)!.map((i) => loops[i]);
    if (!holes.length) {
      faces.push(face(outer));
      openings++;
      continue;
    }
    const band = holes.length === 1 ? ringOfQuads(outer, holes[0], flat) : null;
    if (band) {
      faces.push(...band.map(face));
      openings++;
      continue;
    }
    const all = [...outer, ...holes.flat()];
    const index = new Map(all.map((v, i) => [v, i]));
    const lines = holes.flatMap((h) =>
      h.map((v, i): [number, number] => [index.get(v)!, index.get(h[(i + 1) % h.length])!]),
    );
    const split = splitPolygon(all.map(flat), outer.length, lines);
    if (!split) {
      open++;
      continue;
    }
    const holeOf = new Map<number, number>();
    let start = outer.length;
    holes.forEach((h, k) => {
      for (let i = 0; i < h.length; i++) holeOf.set(start + i, k);
      start += h.length;
    });
    for (const l of split.loops) {
      const h = holeOf.get(l[0]);
      if (h !== undefined && l.length === holes[h].length && l.every((i) => holeOf.get(i) === h)) continue;
      faces.push(face(l.map((i) => all[i])));
    }
    openings++;
  }
  return { faces, openings, open };
}

/** Quads between two loops of the same length, or null when they would not lie flat side by side. */
function ringOfQuads(outer: number[], hole: number[], flat: (v: number) => P2): number[][] | null {
  const n = outer.length;
  if (hole.length !== n) return null;
  // the hole runs the other way round
  const inner = hole.slice().reverse();
  let best = -1;
  let least = Infinity;
  for (let k = 0; k < n; k++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const a = flat(outer[i]);
      const b = flat(inner[(i + k) % n]);
      sum += (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
    }
    if (best < 0 || sum < least * (1 - 1e-12)) {
      least = sum;
      best = k;
    }
  }
  const quads: number[][] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const q = [outer[i], outer[j], inner[(j + best) % n], inner[(i + best) % n]];
    const p = q.map(flat);
    for (let k = 0; k < 4; k++) {
      const a = p[k];
      const b = p[(k + 1) % 4];
      const c = p[(k + 2) % 4];
      if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) <= 0) return null;
    }
    quads.push(q);
  }
  return quads;
}

/** Texture units per unit of length on a face (1 without a texture there). */
export function textureScale(m: MeshData, f: number | null): number {
  const uv = f === null ? null : m.uvs?.[f];
  if (!uv || f === null) return 1;
  let len = 0;
  let uvLen = 0;
  const face = m.faces[f];
  for (let i = 0; i < face.length; i++) {
    const j = (i + 1) % face.length;
    const a = vpos(m, face[i]);
    const b = vpos(m, face[j]);
    len += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    uvLen += Math.hypot(uv[i * 2] - uv[j * 2], uv[i * 2 + 1] - uv[j * 2 + 1]);
  }
  return len > 1e-12 && uvLen > 1e-12 ? uvLen / len : 1;
}
