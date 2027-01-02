import type { Mat4, Vec3 } from '../math/types';
import { invert4, multiply4 } from '../math/mat4';
import { hullFrom, inHull, type Hull } from '../fx/water/hull';
import type { OpenWater } from '../fx/water/surface';
import type { SurfaceMaterial } from './raster';
import type { RenderView } from './view';

/*
 * Water in the rasterizer, shaded point by point (fx/water/surface.ts): the waves a pixel sees come from
 * the sum itself and not from the triangles, those too small for the pixel turn into roughness, so nothing
 * shimmers in the distance; foam lies over it; what it mirrors is the sky, the lamps (as every surface) and
 * the scene seen from under the water's level.
 */

/** The scene upside down, as a camera sees it in still water: premultiplied linear rgb and coverage. */
export interface MirrorImage {
  width: number;
  height: number;
  color: Float32Array;
  cov: Float32Array;
  /** 1 / depth of what is seen, 0 for nothing. */
  key: Float32Array;
  /** From the world as it is onto the picture. */
  viewProj: Mat4;
}

/**
 * The view from under the water's level (`level`: its height in the world) at the scene above it: what the
 * camera of `view` sees in still water, at the same places of the picture. What lies below the level is cut
 * off by the near plane. For perspective views only.
 */
export function mirrorView(view: RenderView, level: number): RenderView {
  const flip: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 2 * level, 1];
  const seen = multiply4(view.view, flip);
  const viewProj = multiply4(view.proj, seen);
  // z + w ≥ 0 ⇔ above the level
  const thin = 1e-5;
  for (let c = 0; c < 4; c++) viewProj[c * 4 + 2] = -viewProj[c * 4 + 3];
  viewProj[10] += thin;
  viewProj[14] -= thin * level;
  const over = (v: Vec3): Vec3 => [v[0], v[1], -v[2]];
  return {
    ...view,
    view: seen,
    viewProj,
    eye: [view.eye[0], view.eye[1], 2 * level - view.eye[2]],
    forward: over(view.forward),
    right: over(view.right),
    up: over(view.up),
  };
}

export class WaterShade {
  /** World normal, colour and the rest of the pixel last asked for. */
  nx = 0;
  ny = 0;
  nz = 1;
  foam = 0;
  thin = 0;
  readonly material: SurfaceMaterial;
  mirror: MirrorImage | null = null;
  private readonly inv: Mat4;
  private readonly hulls: Hull[];
  private readonly scale: number;
  /** Metres a pixel covers at distance 1 (perspective) or anywhere (orthographic). */
  private readonly pixel: number;

  constructor(
    readonly surface: OpenWater,
    /** Place at rest and foam of every vertex. */
    readonly rest: Float32Array,
    private readonly world: Mat4,
    private readonly view: RenderView,
    height: number,
    base: SurfaceMaterial,
  ) {
    this.inv = invert4(world) ?? world;
    this.hulls = surface.hulls.map((h) => ({ map: h.map, inv: hullFrom(h, this.inv) }));
    this.scale = Math.hypot(world[0], world[1], world[2]) || 1;
    this.pixel = 2 / (Math.abs(view.proj[5]) * height);
    this.material = { ...base, metallic: 0, transmission: 0, ior: 1.333 };
  }

  /** Whether no water is seen at a point of the world because it lies inside a boat. */
  dry(x: number, y: number, z: number): boolean {
    for (const h of this.hulls) if (inHull(h.map, h.inv, x, y, z)) return true;
    return false;
  }

  /** Works out the pixel at (wx, wy, wz) of the world, whose place at rest is (x, y). */
  at(x: number, y: number, foam: number, wx: number, wy: number, wz: number): void {
    const { view, inv, world: M, material: m } = this;
    let vx: number;
    let vy: number;
    let vz: number;
    let size = this.pixel;
    if (view.ortho) [vx, vy, vz] = [-view.forward[0], -view.forward[1], -view.forward[2]];
    else {
      vx = view.eye[0] - wx;
      vy = view.eye[1] - wy;
      vz = view.eye[2] - wz;
      const l = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
      size *= l;
      vx /= l;
      vy /= l;
      vz /= l;
    }
    size /= this.scale;
    // the view in the water's own space
    let ax = inv[0] * vx + inv[4] * vy + inv[8] * vz;
    let ay = inv[1] * vx + inv[5] * vy + inv[9] * vz;
    const az = inv[2] * vx + inv[6] * vy + inv[10] * vz;
    const h = Math.sqrt(ax * ax + ay * ay) || 1;
    ax /= h;
    ay /= h;
    const steep = Math.abs(az) / Math.sqrt(h * h + az * az);
    const z = inv[2] * wx + inv[6] * wy + inv[10] * wz + inv[14];
    const o = this.surface.look(x, y, z, foam, ax, ay, size / Math.max(0.02, steep), size);
    const s = this.surface.s;
    let nx = M[0] * o.nx + M[4] * o.ny + M[8] * o.nz;
    let ny = M[1] * o.nx + M[5] * o.ny + M[9] * o.nz;
    let nz = M[2] * o.nx + M[6] * o.ny + M[10] * o.nz;
    let l = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    nx *= l;
    ny *= l;
    nz *= l;
    // a slope that looks away from the eye is hidden behind the wave before it
    const facing = nx * vx + ny * vy + nz * vz;
    if (facing < 0.03) {
      const t = 0.03 - facing;
      nx += vx * t;
      ny += vy * t;
      nz += vz * t;
      l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= l;
      ny *= l;
      nz *= l;
    }
    this.nx = nx;
    this.ny = ny;
    this.nz = nz;
    this.foam = o.foam;
    this.thin = o.thin * (1 - o.foam);
    m.r = o.r + (s.foam_color[0] - o.r) * o.foam;
    m.g = o.g + (s.foam_color[1] - o.g) * o.foam;
    m.b = o.b + (s.foam_color[2] - o.b) * o.foam;
    m.roughness = o.roughness + (0.95 - o.roughness) * Math.min(1, o.foam * 1.5);
  }
  /** `mirroredIn` the picture of this water. */
  mirrored(...at: [number, number, number, number, number, number, number, Float64Array]): void {
    mirroredIn(this.mirror, ...at);
  }
}

/**
 * What the scene above the water shows in the direction (rx, ry, rz) from the point (px, py, pz) of its
 * surface: premultiplied rgb and coverage into `out`. `rough`: how far the surface scatters it.
 */
export function mirroredIn(
  m: MirrorImage | null,
  px: number,
  py: number,
  pz: number,
  rx: number,
  ry: number,
  rz: number,
  rough: number,
  out: Float64Array,
): void {
  out[0] = out[1] = out[2] = out[3] = 0;
  if (!m) return;
  const V = m.viewProj;
  // how far it is to what this place would mirror if the water lay still
  const w0 = V[3] * px + V[7] * py + V[11] * pz + V[15];
  const x0 = ((V[0] * px + V[4] * py + V[8] * pz + V[12]) / w0) * 0.5 + 0.5;
  const y0 = 0.5 - ((V[1] * px + V[5] * py + V[9] * pz + V[13]) / w0) * 0.5;
  const reach = (x: number, y: number): number => {
    const i = Math.min(m.width - 1, Math.max(0, (x * m.width) | 0));
    const j = Math.min(m.height - 1, Math.max(0, (y * m.height) | 0));
    const k = m.key[j * m.width + i];
    return k > 0 ? 1 / k : 0;
  };
  const first = reach(x0, y0);
  const taps = rough > 0.12 ? 3 : 1;
  for (let q = 0; q < taps; q++) {
    const lift = taps > 1 ? (q - 1) * rough * rough * 1.1 : 0;
    const z = Math.max(0.01, rz + lift);
    let far = first > w0 ? (first - w0) * 1.05 : 25;
    let x = 0;
    let y = 0;
    for (let step = 0; step < 2; step++) {
      const [qx, qy, qz] = [px + rx * far, py + ry * far, pz + z * far];
      const w = V[3] * qx + V[7] * qy + V[11] * qz + V[15];
      if (!(w > 1e-6)) return;
      x = ((V[0] * qx + V[4] * qy + V[8] * qz + V[12]) / w) * 0.5 + 0.5;
      y = 0.5 - ((V[1] * qx + V[5] * qy + V[9] * qz + V[13]) / w) * 0.5;
      if (step) break;
      const d = reach(x, y);
      if (d <= w0) break;
      far = Math.min(far, (d - w0) * 1.05);
    }
    // what the picture does not show fades into the sky
    const edge = Math.min(1, 12 * Math.min(x + 0.04, 1.04 - x, y + 0.04, 1.04 - y));
    if (edge <= 0) continue;
    const u = Math.min(m.width - 1.001, Math.max(0, x * m.width - 0.5));
    const v = Math.min(m.height - 1.001, Math.max(0, y * m.height - 0.5));
    const i = Math.floor(u);
    const j = Math.floor(v);
    const fu = u - i;
    const fv = v - j;
    for (let c = 0; c < 4; c++) {
      const a = j * m.width + i + (c & 1) + (c >> 1) * m.width;
      const k = ((c & 1 ? fu : 1 - fu) * (c >> 1 ? fv : 1 - fv) * edge) / taps;
      if (k <= 0 || !(m.cov[a] > 0)) continue;
      out[0] += k * m.color[a * 3];
      out[1] += k * m.color[a * 3 + 1];
      out[2] += k * m.color[a * 3 + 2];
      out[3] += k * m.cov[a];
    }
  }
}
