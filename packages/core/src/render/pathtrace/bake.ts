import type { Mat4, Vec3 } from '../../math/types';
import type { MaterialData } from '../../doc/types';
import type { EvaluatedScene } from '../../eval/evaluate';
import type { RenderItem } from '../../eval/renderables';
import type { MeshData } from '../../mesh/types';
import type { SurfaceAtlas } from '../../paint/surface';
import type { SampledTexture } from '../raster';
import type { MipTexture } from '../textures';
import type { RenderView } from '../view';
import { CameraRays } from './camera';
import { compileScene, type CompileInput } from './compile';
import { BACKGROUND_COLOR, PathIntegrator } from './integrator';
import type { SurfaceShader } from './material';
import { sceneLights } from './render';

/*
 * Surfaces read texel by texel of a UV map instead of pixel by pixel of a view: what colour, shine, glow
 * and bumps they have there, and how much light arrives.
 */

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const VIEW: RenderView = {
  view: IDENTITY,
  proj: IDENTITY,
  viewProj: IDENTITY,
  eye: [0, 0, 0],
  forward: [0, 0, -1],
  right: [1, 0, 0],
  up: [0, 1, 0],
  ortho: true,
  near: 0,
  far: 1,
};

/** What reading a surface needs of the project. */
export interface BakeDeps {
  images: { get(id: string): SampledTexture | null; thrown?(id: string): MipTexture | null };
  orco?: CompileInput['orco'];
  boxScale?: CompileInput['boxScale'];
}

/** Rays that start just above the texels of a map and look straight down. */
class TexelRays extends CameraRays {
  readonly at = new Float64Array(6);
  texel = 0;
  override generate(): boolean {
    [this.ox, this.oy, this.oz, this.dx, this.dy, this.dz] = this.at as unknown as number[] as Vec3x2;
    this.tMax = Infinity;
    return true;
  }
  override footprint(): number {
    return this.texel;
  }
}
type Vec3x2 = [number, number, number, number, number, number];

const SETTINGS = {
  maxBounces: 3,
  maxTransmissionBounces: 3,
  maxTransparentLayers: 32,
  clampIndirect: 10,
  filterGlossy: 1,
  seed: 0,
  background: BACKGROUND_COLOR,
  bgR: 0,
  bgG: 0,
  bgB: 0,
  bgA: 0,
  mistDensity: 0,
  mistR: 0,
  mistG: 0,
  mistB: 0,
};

/** The surfaces of some items, to be read at places of their triangles. */
export class SurfaceReader {
  protected readonly rays: TexelRays;
  readonly integrator: PathIntegrator;
  readonly warnings: string[];

  constructor(items: readonly RenderItem[], deps: BakeDeps, lit?: EvaluatedScene) {
    const world = lit?.world ?? DARK;
    const scene = compileScene({
      items,
      lights: lit ? sceneLights(lit) : [],
      world: world as CompileInput['world'],
      view: VIEW,
      camera: null,
      width: 1,
      height: 1,
      image: (id) => deps.images.get(id),
      thrown: (id) => deps.images.thrown?.(id) ?? null,
      orco: deps.orco,
      boxScale: deps.boxScale,
    });
    this.warnings = scene.warnings;
    this.rays = new TexelRays(scene.camera);
    this.integrator = new PathIntegrator(scene, SETTINGS, this.rays);
  }

  /** Whether there is anything to read. */
  get empty(): boolean {
    return !this.integrator.scene.instances.count;
  }

  /** The instance of an item, −1 when nothing of it is there. */
  instance(id: string): number {
    return this.integrator.scene.instances.ids.indexOf(id);
  }

  /**
   * The nearest surface along a line through p in direction ±n, up to `reach` both ways, that faces like
   * n: where the intersector then stands.
   */
  across(px: number, py: number, pz: number, nx: number, ny: number, nz: number, reach: number): boolean {
    const is = this.integrator.isect;
    let best = Infinity;
    let inst = -1;
    let tri = 0;
    let b1 = 0;
    let b2 = 0;
    // from above down: the first surface is what an eye would see; then what lies over the start
    for (let from = reach, n = 0; n < 8; n++) {
      is.ray[0] = px + nx * from;
      is.ray[1] = py + ny * from;
      is.ray[2] = pz + nz * from;
      is.ray[3] = -nx;
      is.ray[4] = -ny;
      is.ray[5] = -nz;
      is.ray[6] = from + reach;
      if (!is.intersectRay()) break;
      const at = from - is.t;
      if (Math.abs(at) < best && this.faces(is.inst, is.tri, nx, ny, nz)) {
        best = Math.abs(at);
        inst = is.inst;
        tri = is.tri;
        b1 = is.b1;
        b2 = is.b2;
      }
      from = at - reach * 1e-5;
      if (from <= -reach) break;
    }
    if (inst < 0) return false;
    is.inst = inst;
    is.tri = tri;
    is.b1 = b1;
    is.b2 = b2;
    return true;
  }

  private faces(inst: number, tri: number, nx: number, ny: number, nz: number): boolean {
    const s = this.integrator.scene;
    const V = s.geometries[s.instances.geom[inst]].verts;
    const o = tri * 9;
    const e = [V[o + 3] - V[o], V[o + 4] - V[o + 1], V[o + 5] - V[o + 2]];
    const f = [V[o + 6] - V[o], V[o + 7] - V[o + 1], V[o + 8] - V[o + 2]];
    const g = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    const I = s.instances.inv;
    const i = inst * 12;
    let d = 0;
    for (let k = 0; k < 3; k++)
      d += (I[i + k * 3] * g[0] + I[i + k * 3 + 1] * g[1] + I[i + k * 3 + 2] * g[2]) * [nx, ny, nz][k];
    return d > 0;
  }
}

const DARK = {
  color: [0, 0, 0],
  strength: 0,
  environment: 'NONE',
  environment_image: null,
  environment_rotation: 0,
  environment_strength: 0,
  show_environment_background: false,
};

/** One texel of a map: which triangle of the geometry, where on it. */
export interface TexelPlace {
  tri: number;
  b1: number;
  b2: number;
}

/** Finds the places of an atlas's texels on the ray-tracing geometry of the same mesh. */
export class TexelPlaces {
  private readonly tris: Int32Array;
  private readonly turn: Int8Array;
  readonly place: TexelPlace = { tri: -1, b1: 0, b2: 0 };

  constructor(
    readonly atlas: SurfaceAtlas,
    reader: SurfaceReader,
    inst: number,
  ) {
    const s = reader.integrator.scene;
    const g = s.geometries[s.instances.geom[inst]!]!;
    const byCorners = new Map<string, number[]>();
    const key = (a: number, b: number, c: number) => {
      const l = [a, b, c].sort((x, y) => x - y);
      return `${l[0]},${l[1]},${l[2]}`;
    };
    const source = (t: number, k: number) => g.vertexSource[g.vidx[t * 3 + k]!]!;
    for (let t = 0; t < g.triCount; t++) {
      const k = key(source(t, 0), source(t, 1), source(t, 2));
      const l = byCorners.get(k);
      if (l) l.push(t);
      else byCorners.set(k, [t]);
    }
    const n = atlas.face.length;
    this.tris = new Int32Array(n).fill(-1);
    this.turn = new Int8Array(n * 3);
    const V = atlas.vertices;
    for (let t = 0; t < n; t++) {
      const v = [V[t * 3]!, V[t * 3 + 1]!, V[t * 3 + 2]!];
      const l = byCorners.get(key(v[0]!, v[1]!, v[2]!));
      // (the same three vertices twice: the two sides of a thin sheet, wound the other way)
      const at =
        l?.find((x) => v.indexOf(source(x, 1)) === (v.indexOf(source(x, 0)) + 1) % 3) ?? l?.[0] ?? -1;
      this.tris[t] = at;
      if (at >= 0) for (let k = 0; k < 3; k++) this.turn[t * 3 + k] = v.indexOf(source(at, k));
    }
  }

  /** Into `place` where texel `k` of the atlas lies; false where the geometry has nothing. */
  at(k: number): boolean {
    const { texels, tri, uv, size } = this.atlas;
    const t = tri[k]!;
    const p = this.place;
    p.tri = this.tris[t]!;
    if (p.tri < 0) return false;
    const x = (texels[k]! % size) + 0.5;
    const y = Math.floor(texels[k]! / size) + 0.5;
    const o = t * 6;
    const x0 = uv[o]! * size;
    const y0 = (1 - uv[o + 1]!) * size;
    const x1 = uv[o + 2]! * size - x0;
    const y1 = (1 - uv[o + 3]!) * size - y0;
    const x2 = uv[o + 4]! * size - x0;
    const y2 = (1 - uv[o + 5]!) * size - y0;
    const det = x1 * y2 - x2 * y1;
    if (det === 0) return false;
    const b = Math.max(0, ((x - x0) * y2 - x2 * (y - y0)) / det);
    const c = Math.max(0, (x1 * (y - y0) - (x - x0) * y1) / det);
    const w = [Math.max(0, 1 - b - c), b, c];
    const sum = w[0]! + b + c;
    p.b1 = w[this.turn[t * 3 + 1]!]! / sum;
    p.b2 = w[this.turn[t * 3 + 2]!]! / sum;
    return true;
  }
}

/** Reads every texel of an atlas from the mesh it was made of (`item`, one of the reader's). */
export function readTexels(
  atlas: SurfaceAtlas,
  reader: SurfaceReader,
  item: RenderItem,
  visit: (texel: number, surface: SurfaceShader, at: PathIntegrator, slot: number, k: number) => void,
  /** Only places and smooth normals: no material is evaluated. */
  plain = false,
): void {
  const inst = reader.instance(item.id);
  if (inst < 0) return;
  const places = new TexelPlaces(atlas, reader, inst);
  const it = reader.integrator;
  const g = it.scene.geometries[it.scene.instances.geom[inst]!]!;
  const p = places.place;
  for (let k = 0; k < atlas.texels.length; k++) {
    if (!places.at(k)) continue;
    const s = it.surfaceAt(inst, p.tri, p.b1, p.b2, atlas.texel, plain);
    visit(atlas.texels[k]!, s, it, g.slot[p.tri]!, k);
  }
}

/**
 * The map directions of every triangle of an atlas in the world: across (∂p/∂u) and up (∂p/∂v), 6 numbers
 * each, zeros where the map has no area.
 */
export function mapFrames(atlas: SurfaceAtlas, mesh: MeshData, world: Mat4): Float64Array {
  const n = atlas.face.length;
  const out = new Float64Array(n * 6);
  const { uv, vertices } = atlas;
  const P = mesh.positions;
  for (let t = 0; t < n; t++) {
    const w = [0, 1, 2].map((k) => {
      const v = vertices[t * 3 + k]! * 3;
      return [0, 1, 2].map((d) => world[d]! * P[v]! + world[d + 4]! * P[v + 1]! + world[d + 8]! * P[v + 2]!);
    });
    const o = t * 6;
    const du1 = uv[o + 2]! - uv[o]!;
    const dv1 = uv[o + 3]! - uv[o + 1]!;
    const du2 = uv[o + 4]! - uv[o]!;
    const dv2 = uv[o + 5]! - uv[o + 1]!;
    const det = du1 * dv2 - du2 * dv1;
    if (!(Math.abs(det) > 1e-20)) continue;
    for (let d = 0; d < 3; d++) {
      const e = w[1]![d]! - w[0]![d]!;
      const f = w[2]![d]! - w[0]![d]!;
      out[o + d] = (e * dv2 - f * dv1) / det;
      out[o + 3 + d] = (f * du1 - e * du2) / det;
    }
  }
  return out;
}

/**
 * The direction m (world) in the frame of the smooth normal n and a map's directions, as normal maps store
 * it (right and up along the map, out of the surface): the reverse of how renderers bend normals.
 */
export function inMapFrame(
  F: Float64Array,
  tri: number,
  nx: number,
  ny: number,
  nz: number,
  m: Readonly<Vec3>,
  out: Vec3,
): void {
  const o = tri * 6;
  const d = F[o]! * nx + F[o + 1]! * ny + F[o + 2]! * nz;
  let tx = F[o]! - nx * d;
  let ty = F[o + 1]! - ny * d;
  let tz = F[o + 2]! - nz * d;
  const l = Math.sqrt(tx * tx + ty * ty + tz * tz);
  if (!(l > 0)) {
    out[0] = out[1] = 0;
    out[2] = 1;
    return;
  }
  tx /= l;
  ty /= l;
  tz /= l;
  let bx = ny * tz - nz * ty;
  let by = nz * tx - nx * tz;
  let bz = nx * ty - ny * tx;
  if (bx * F[o + 3]! + by * F[o + 4]! + bz * F[o + 5]! < 0) {
    bx = -bx;
    by = -by;
    bz = -bz;
  }
  out[0] = m[0] * tx + m[1] * ty + m[2] * tz;
  out[1] = m[0] * bx + m[1] * by + m[2] * bz;
  // (nothing points into the surface)
  out[2] = Math.max(0.05, m[0] * nx + m[1] * ny + m[2] * nz);
  const k = Math.sqrt(out[0] * out[0] + out[1] * out[1] + out[2] * out[2]);
  out[0] /= k;
  out[1] /= k;
  out[2] /= k;
}

/** The matte white that light is measured on. */
export function whitePaper(m: MaterialData | null, like: MaterialData): MaterialData {
  return {
    ...like,
    id: `${m?.id ?? 'none'}:white`,
    textures: {},
    base_color: [1, 1, 1, 1],
    alpha: 1,
    metallic: 0,
    roughness: 1,
    ior: 1,
    transmission: 0,
    coat_weight: 0,
    sheen_weight: 0,
    emission_strength: 0,
  } as MaterialData;
}

/**
 * The light that arrives at every texel of an atlas from the lamps, the sky and other surfaces: 3 linear
 * numbers a texel, 1 where a white surface would look white. `item` has to be of white paper.
 */
export class LightReader extends SurfaceReader {
  measure(atlas: SurfaceAtlas, item: RenderItem, samples: number): Float32Array {
    const out = new Float32Array(atlas.size * atlas.size * 3);
    const inst = this.instance(item.id);
    if (inst < 0) return out;
    const places = new TexelPlaces(atlas, this, inst);
    const it = this.integrator;
    const { at } = this.rays;
    const p = places.place;
    for (let k = 0; k < atlas.texels.length; k++) {
      if (!places.at(k)) continue;
      it.surfaceAt(inst, p.tri, p.b1, p.b2, atlas.texel, true);
      const R = it.isect.ray;
      const turn = atlas.turned[atlas.tri[k]!] ? -1 : 1;
      const n = [it.nrmX * turn, it.nrmY * turn, it.nrmZ * turn];
      const lift = Math.max(
        atlas.texel * 0.02,
        1e-5 * (1 + Math.max(...[0, 1, 2].map((d) => Math.abs(R[d]!)))),
      );
      for (let d = 0; d < 3; d++) {
        at[d] = R[d]! + n[d]! * lift;
        at[d + 3] = -n[d]!;
      }
      this.rays.texel = atlas.texel;
      const t = atlas.texels[k]!;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let s = 0; s < samples; s++) {
        it.trace(t % atlas.size, Math.floor(t / atlas.size), s);
        r += it.r;
        g += it.g;
        b += it.b;
      }
      out[t * 3] = r / samples;
      out[t * 3 + 1] = g / samples;
      out[t * 3 + 2] = b / samples;
    }
    return out;
  }
}
