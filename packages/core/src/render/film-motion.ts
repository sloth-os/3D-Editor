import type { Mat4 } from '../math/types';
import type { MeshData } from '../mesh/types';
import type { RenderItem } from '../eval/renderables';
import { pooledFloat32 } from './buffers';
import type { PixelBuffers, WorldVertices } from './raster';
import type { RenderView } from './view';

/*
 * How far what a pixel shows moves on the picture while the shutter is open: from the triangle the pixel
 * shows (`PixelBuffers.tri`, `item`), where its corners are when the shutter opens and when it closes, and
 * the camera at both moments. Exact for whatever keeps its mesh's vertices: rigid things, skins, shape
 * keys. A mesh whose vertices are not the same ones at the three moments moves as its object does.
 */

/** One item of a render and what is needed of its geometry. */
export interface MovingItem {
  item: RenderItem;
  vertices: WorldVertices | undefined;
}

/** An item at the two ends of the shutter, null where it does not move in the world. */
interface Ends {
  a: ArrayLike<number>;
  ma: Mat4;
  b: ArrayLike<number>;
  mb: Mat4;
}

const sameMatrix = (a: Mat4, b: Mat4) => a.every((v, i) => Math.abs(v - b[i]) <= 1e-7 * (1 + Math.abs(v)));

const sameShape = (a: MeshData, b: MeshData) =>
  a === b || (a.positions.length === b.positions.length && a.faces.length === b.faces.length);

function endsOf(
  { item }: MovingItem,
  open: Map<string, RenderItem>,
  close: Map<string, RenderItem>,
): Ends | null {
  // (what is not there at an end stays where it is)
  const a = open.get(item.id) ?? item;
  const b = close.get(item.id) ?? item;
  if (
    a.mesh === item.mesh &&
    b.mesh === item.mesh &&
    sameMatrix(a.worldMatrix, item.worldMatrix) &&
    sameMatrix(b.worldMatrix, item.worldMatrix)
  )
    return null;
  const shape = (o: RenderItem) => (sameShape(o.mesh, item.mesh) ? o.mesh : item.mesh).positions;
  return { a: shape(a), ma: a.worldMatrix, b: shape(b), mb: b.worldMatrix };
}

/** World point of pixel middles: `eye` (moved with the pixel without perspective) + distance × `ray`. */
export function pixelPoints(view: RenderView, width: number, height: number) {
  const { proj, right: R, up: U, forward: F, eye: E, ortho } = view;
  const sx = 2 / width / proj[0];
  const sy = -2 / height / proj[5];
  // clip x = proj[0]·x + proj[8]·z (+ proj[12]), and w = −z with perspective
  const x0 = ortho ? (-1 - proj[12]) / proj[0] : (-1 + proj[8]) / proj[0];
  const y0 = ortho ? (1 - proj[13]) / proj[5] : (1 + proj[9]) / proj[5];
  return (x: number, y: number, d: number, out: Float64Array): void => {
    const u = x0 + sx * (x + 0.5);
    const v = y0 + sy * (y + 0.5);
    const k = ortho ? 1 : d;
    for (let c = 0; c < 3; c++) out[c] = E[c] + F[c] * d + (R[c] * u + U[c] * v) * k;
  };
}

/** The sky, for a camera that moves. */
const SKY = 1e7;

/** Ways a camera alone makes the points of a picture take (`air`, the sky, whatever stands still). */
function moved(VP: Mat4, x: number, y: number, z: number, width: number, height: number, out: Float64Array) {
  const w = VP[3] * x + VP[7] * y + VP[11] * z + VP[15];
  if (!(w > 1e-6)) return false;
  out[0] = ((VP[0] * x + VP[4] * y + VP[8] * z + VP[12]) / w) * 0.5 * width + 0.5 * width;
  out[1] = 0.5 * height - ((VP[1] * x + VP[5] * y + VP[9] * z + VP[13]) / w) * 0.5 * height;
  return true;
}

/**
 * The ways of all pixels into the pooled buffer of `role`: where the point is when the shutter opens and
 * when it closes, relative to where the picture shows it (x, y each, in pixels). Null when nothing moves
 * by half a pixel. `pix` null: only the camera moves the points. `arrives`: the shutter closes at the
 * drawn moment; `close` is then the scene just before it, and only the way between the two ends counts, so
 * what jumps to its place at that moment has none.
 */
export function pixelMotion(
  role: string,
  width: number,
  height: number,
  depth: Float32Array,
  view: RenderView,
  open: { view: RenderView; items: Map<string, RenderItem> },
  close: { view: RenderView; items: Map<string, RenderItem> },
  pix: PixelBuffers | null,
  draws: readonly MovingItem[],
  arrives = false,
): Float32Array | null {
  const ends = pix ? draws.map((d) => endsOf(d, open.items, close.items)) : [];
  const still =
    sameMatrix(open.view.viewProj, view.viewProj) && sameMatrix(close.view.viewProj, view.viewProj);
  if (still && !ends.some((e) => e)) return null;
  const out = pooledFloat32(`blur:${role}motion`, width * height * 4);
  const point = pixelPoints(view, width, height);
  const P = new Float64Array(3);
  const at = new Float64Array(2);
  const VP = view.viewProj;
  const VA = open.view.viewProj;
  const VB = close.view.viewProj;
  const tri = pix?.tri;
  const item = pix?.item;
  // corners of the triangle looked at last: now, and at the two ends
  let lastItem = -1;
  let lastTri = -1;
  const C = new Float64Array(27);
  let most = 0;
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const n = item ? item[i] : 0;
      const e = n ? ends[n - 1] : null;
      if (still && !e) continue;
      const d = depth[i];
      if (!pix && d === Infinity) continue;
      point(x, y, d < SKY ? d : SKY, P);
      let px = x + 0.5;
      let py = y + 0.5;
      let ax = P[0];
      let ay = P[1];
      let az = P[2];
      let bx = ax;
      let by = ay;
      let bz = az;
      const v = e ? draws[n - 1].vertices : undefined;
      if (e && v && tri) {
        const t = tri[i];
        if (n !== lastItem || t !== lastTri) {
          lastItem = n;
          lastTri = t;
          for (let k = 0; k < 3; k++) {
            const r = v.rb.indices[t * 3 + k];
            const s = v.rb.vertexSource[r] * 3;
            for (let c = 0; c < 3; c++) {
              C[k * 3 + c] = v.wp[r * 3 + c];
              C[9 + k * 3 + c] =
                e.ma[c] * e.a[s] + e.ma[4 + c] * e.a[s + 1] + e.ma[8 + c] * e.a[s + 2] + e.ma[12 + c];
              C[18 + k * 3 + c] =
                e.mb[c] * e.b[s] + e.mb[4 + c] * e.b[s + 1] + e.mb[8 + c] * e.b[s + 2] + e.mb[12 + c];
            }
          }
        }
        // where in the triangle (the point can lie a little outside: a pixel's nearest sample is
        // not its middle)
        const ux = C[3] - C[0];
        const uy = C[4] - C[1];
        const uz = C[5] - C[2];
        const vx = C[6] - C[0];
        const vy = C[7] - C[1];
        const vz = C[8] - C[2];
        const wx = P[0] - C[0];
        const wy = P[1] - C[1];
        const wz = P[2] - C[2];
        const uu = ux * ux + uy * uy + uz * uz;
        const uv = ux * vx + uy * vy + uz * vz;
        const vv = vx * vx + vy * vy + vz * vz;
        const wu = wx * ux + wy * uy + wz * uz;
        const wv = wx * vx + wy * vy + wz * vz;
        const det = uu * vv - uv * uv;
        let l1 = det > 1e-30 ? (vv * wu - uv * wv) / det : 1 / 3;
        let l2 = det > 1e-30 ? (uu * wv - uv * wu) / det : 1 / 3;
        l1 = l1 < 0 ? 0 : l1 > 1 ? 1 : l1;
        l2 = l2 < 0 ? 0 : l2 > 1 - l1 ? 1 - l1 : l2;
        const l0 = 1 - l1 - l2;
        if (
          !moved(
            VP,
            l0 * C[0] + l1 * C[3] + l2 * C[6],
            l0 * C[1] + l1 * C[4] + l2 * C[7],
            l0 * C[2] + l1 * C[5] + l2 * C[8],
            width,
            height,
            at,
          )
        )
          continue;
        px = at[0];
        py = at[1];
        ax = l0 * C[9] + l1 * C[12] + l2 * C[15];
        ay = l0 * C[10] + l1 * C[13] + l2 * C[16];
        az = l0 * C[11] + l1 * C[14] + l2 * C[17];
        bx = l0 * C[18] + l1 * C[21] + l2 * C[24];
        by = l0 * C[19] + l1 * C[22] + l2 * C[25];
        bz = l0 * C[20] + l1 * C[23] + l2 * C[26];
      }
      const o = i * 4;
      if (moved(VA, ax, ay, az, width, height, at)) {
        out[o] = at[0] - px;
        out[o + 1] = at[1] - py;
      }
      if (moved(VB, bx, by, bz, width, height, at)) {
        out[o + 2] = at[0] - px;
        out[o + 3] = at[1] - py;
      }
      if (arrives) {
        out[o] -= out[o + 2];
        out[o + 1] -= out[o + 3];
        out[o + 2] = out[o + 3] = 0;
      }
      const w = Math.max(
        Math.abs(out[o]) + Math.abs(out[o + 1]),
        Math.abs(out[o + 2]) + Math.abs(out[o + 3]),
      );
      if (w > most) most = w;
    }
  return most > 0.25 ? out : null;
}
