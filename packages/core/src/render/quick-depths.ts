import type { Mat4 } from '../math/types';
import { multiply4 } from '../math/mat4';
import type { RenderBuffers } from '../mesh/render-buffers';
import type { RenderView } from './view';

/*
 * The depths of solid meshes and nothing else. A film picture asks for them over and over: for the shadow maps
 * of its lamps, for the maps of the sky, for its walls and for the first pass of the picture itself; and a
 * meadow stands in each of them with thousands of tufts. The general way of `Rasterizer.drawMesh` covers the
 * same pixels with the same depths, but prepares normals, colours and clipping for every mesh first.
 */

/** What is drawn into, and how: see `Rasterizer.fillDepth`. */
export interface DepthTarget {
  view: RenderView;
  width: number;
  height: number;
  /** Keys: 1 / distance, or 1 − z of an orthographic view; larger is nearer. */
  depth: Float32Array;
  /** Least key that is drawn. */
  zMin: number;
  /** Factor of all keys, and how far outside of an edge (in parts of the triangle) a pixel may lie. */
  behind: number;
  edge: number;
}

/** How a group of triangles is drawn: not at all, or only where it faces the view. */
export const LEFT_OUT = 1;
export const ONE_SIDED = 2;

/** Farthest from the middle of the view, in halves of it, before a perspective view needs clipping. */
const GUARD = 64;

let X = new Float64Array(4096);
let Y = new Float64Array(4096);
let Z = new Float64Array(4096);

/**
 * Draws a mesh under the matrix `world`, each of its groups as `how` says. False, and nothing is drawn, where a
 * triangle would have to be clipped first.
 */
export function drawDepths(to: DepthTarget, rb: RenderBuffers, world: Mat4, how: readonly number[]): boolean {
  const { view, width: W, height: H, depth, zMin, behind, edge } = to;
  const P = rb.positions;
  const nv = P.length / 3;
  if (nv > X.length) {
    const n = Math.max(nv, X.length * 2);
    X = new Float64Array(n);
    Y = new Float64Array(n);
    Z = new Float64Array(n);
  }
  const [x, y, z] = [X, Y, Z];
  const A = multiply4(view.viewProj, world);
  const [a0, a1, a2, a3, a4, a5, a6, a7] = A;
  const [a8, a9, a10, a11, a12, a13, a14, a15] = A.slice(8);
  if (view.ortho)
    for (let i = 0, p = 0; i < nv; i++, p += 3) {
      const px = P[p];
      const py = P[p + 1];
      const pz = P[p + 2];
      const cz = a2 * px + a6 * py + a10 * pz + a14;
      if (cz < -1) return false;
      x[i] = ((a0 * px + a4 * py + a8 * pz + a12) * 0.5 + 0.5) * W;
      y[i] = (0.5 - (a1 * px + a5 * py + a9 * pz + a13) * 0.5) * H;
      z[i] = (1 - cz) * behind;
    }
  else
    for (let i = 0, p = 0; i < nv; i++, p += 3) {
      const px = P[p];
      const py = P[p + 1];
      const pz = P[p + 2];
      const cx = a0 * px + a4 * py + a8 * pz + a12;
      const cy = a1 * px + a5 * py + a9 * pz + a13;
      const cz = a2 * px + a6 * py + a10 * pz + a14;
      const cw = a3 * px + a7 * py + a11 * pz + a15;
      const g = GUARD * cw;
      if (cz < -cw || cx < -g || cx > g || cy < -g || cy > g) return false;
      const iw = 1 / cw;
      x[i] = (cx * iw * 0.5 + 0.5) * W;
      y[i] = (0.5 - cy * iw * 0.5) * H;
      z[i] = iw * behind;
    }
  // (a mirroring matrix turns the triangles round)
  const M = world;
  const mirrored =
    M[0] * (M[5] * M[10] - M[6] * M[9]) -
      M[4] * (M[1] * M[10] - M[2] * M[9]) +
      M[8] * (M[1] * M[6] - M[2] * M[5]) <
    0;
  const idx = rb.indices;
  for (let g = 0; g < rb.groups.length; g++) {
    if (how[g] === LEFT_OUT) continue;
    const { start, count } = rb.groups[g];
    const faced = how[g] === ONE_SIDED;
    for (let t = start, end = start + count; t < end; t += 3) {
      const i0 = idx[t];
      const i1 = idx[t + 1];
      const i2 = idx[t + 2];
      // most triangles of a dense mesh lie between the middles of the pixels
      const x0 = x[i0];
      const x1 = x[i1];
      const x2 = x[i2];
      const left = x0 < x1 ? (x0 < x2 ? x0 : x2) : x1 < x2 ? x1 : x2;
      const right = x0 > x1 ? (x0 > x2 ? x0 : x2) : x1 > x2 ? x1 : x2;
      const minX = left > 0.5 ? Math.ceil(left - 0.5) : 0;
      const maxX = right < W - 0.5 ? Math.floor(right - 0.5) : W - 1;
      if (minX > maxX) continue;
      const y0 = y[i0];
      const y1 = y[i1];
      const y2 = y[i2];
      const top = y0 < y1 ? (y0 < y2 ? y0 : y2) : y1 < y2 ? y1 : y2;
      const foot = y0 > y1 ? (y0 > y2 ? y0 : y2) : y1 > y2 ? y1 : y2;
      const minY = top > 0.5 ? Math.ceil(top - 0.5) : 0;
      const maxY = foot < H - 0.5 ? Math.floor(foot - 0.5) : H - 1;
      if (minY > maxY) continue;
      const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (!(area > 1e-12 || area < -1e-12)) continue;
      if (faced && area > 0 !== mirrored) continue;
      const inv = 1 / area;
      const z0 = z[i0];
      const z1 = z[i1];
      const z2 = z[i2];
      // the edge functions: at the first pixel of the first row, per pixel and per row
      const c = minX + 0.5;
      const r = minY + 0.5;
      const ex0 = (y1 - y2) * inv;
      const ey0 = (x2 - x1) * inv;
      let w0 = ey0 * (r - y1) + ex0 * (c - x1);
      const ex1 = (y2 - y0) * inv;
      const ey1 = (x0 - x2) * inv;
      let w1 = ey1 * (r - y2) + ex1 * (c - x2);
      const ex2 = (y0 - y1) * inv;
      const ey2 = (x1 - x0) * inv;
      let w2 = ey2 * (r - y0) + ex2 * (c - x0);
      const checked = !(z0 >= zMin && z1 >= zMin && z2 >= zMin);
      const last = maxX - minX;
      if (last === 0) {
        for (let o = minY * W + minX, until = maxY * W + minX; o <= until; o += W) {
          if (w0 >= edge && w1 >= edge && w2 >= edge) {
            const k = w0 * z0 + w1 * z1 + w2 * z2;
            if (k > depth[o] && !(checked && k < zMin)) depth[o] = k;
          }
          w0 += ey0;
          w1 += ey1;
          w2 += ey2;
        }
        continue;
      }
      const dz = ex0 * z0 + ex1 * z1 + ex2 * z2;
      for (let row = minY * W + minX, until = maxY * W + minX; row <= until; row += W) {
        let from = 0;
        let till = last;
        if (ex0 > 0) from = Math.max(from, Math.ceil((edge - w0) / ex0));
        else if (ex0 < 0) till = Math.min(till, Math.floor((edge - w0) / ex0));
        else if (w0 < edge) till = -1;
        if (ex1 > 0) from = Math.max(from, Math.ceil((edge - w1) / ex1));
        else if (ex1 < 0) till = Math.min(till, Math.floor((edge - w1) / ex1));
        else if (w1 < edge) till = -1;
        if (ex2 > 0) from = Math.max(from, Math.ceil((edge - w2) / ex2));
        else if (ex2 < 0) till = Math.min(till, Math.floor((edge - w2) / ex2));
        else if (w2 < edge) till = -1;
        let k = w0 * z0 + w1 * z1 + w2 * z2 + dz * from;
        for (let o = row + from, stop = row + till; o <= stop; o++, k += dz)
          if (k > depth[o] && !(checked && k < zMin)) depth[o] = k;
        w0 += ey0;
        w1 += ey1;
        w2 += ey2;
      }
    }
  }
  return true;
}
