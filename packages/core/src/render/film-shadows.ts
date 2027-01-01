import type { Vec3 } from '../math/types';
import { emptyMap, type DepthPass, type ShadowMap } from './shadows';
import { cornersOf, orthoView, perspectiveView, type Bounds, type RenderView } from './view';

/*
 * The shadows of the film camera (`SoftwareRenderOptions.filmLight`): every kind of light casts them, as
 * soft as the light is large and as far as the shadow has travelled, sharp where things touch.
 *
 * A light is seen through depth maps that are drawn the first time a point asks for them, so a light pays
 * for what it lights in the picture and nothing else. A point light has six, one for each side of a cube;
 * an area light the same, turned with it, of which the one behind is never asked for; a spot light one.
 *
 * A sun has a ladder of maps around the camera, each reaching four times as far as the one before and
 * serving the points between: near things get fine texels, far ones coarse ones, a tabletop and a valley
 * alike. The reach and size of a rung come from the lens alone and its place lies on the grid of its
 * texels: a shadow does not crawl or change its softness while the camera moves.
 *
 * Lookups average comparisons over the texels of the map itself, with weights that run out softly, instead
 * of a few random places around the point: no noise in wide penumbras, and nothing that sticks to the
 * screen while the camera moves. A wide filter takes every second, third … texel. Every square of `TILE`
 * texels knows a plane nothing in it stands out of, and its farthest place, which tell first whether there
 * is anything to average: most points are plainly lit or plainly dark.
 *
 * The maps hold how near things are instead of how far: 1 / depth for lamps, −depth for suns, −Infinity
 * where there is nothing. That is linear over the map on every flat face, so the plane of the face a point
 * lies on is followed exactly, and the width of a half-shadow is a difference of two such numbers.
 */

/** Texels of a side of the squares, small and large (`through` shifts by 4 and 6). */
const TILE = 16;
const BLOCK = 64;
/** Widest filter as a share of a map's side. */
const FILTER_SHARE = 1 / 20;
/** Narrowest filter in texels (anti-aliased edges). */
const MIN_FILTER = 1.6;
/**
 * Texels read along a side of the filter and of the search for what is in front: up to twice this many and
 * one. Maps of up to `SMALL_MAP` texels have fewer to read.
 */
const FILTER_STEPS = 4;
const SEARCH_STEPS = 3;
const SMALL_MAP = 512;
/** Lookups are lifted this many texels along the face normal; depths may differ by so many. */
const LIFT = 0.6;
const BIAS = 0.3;
/** Faces this close to edge-on to the light are treated as at this angle. */
const MIN_FACING = 0.06;
/** Distance from the camera the rungs of a sun's ladder end at: `RUNG` × 4^k metres. */
const RUNG = 1;
/** Last part of a rung that fades into the next. */
const FADE = 0.12;
/** Light (scene-linear, exposed) that is too little to see: a light ends where it gives no more. */
const UNSEEN = 0.0005;
/** The same of light on a face, which gives back a third of it at most. */
const DIM = 0.0015;

/** Texels of the maps of a light. */
export interface FilmShadowSizes {
  sun: number;
  spot: number;
  /** One of the six sides of a point or area light. */
  side: number;
}

/** Sizes of the maps by the number of point and area lights: with more of them each gets less. */
export function filmShadowSizes(quality: 'draft' | 'standard' | 'high', lamps: number): FilmShadowSizes {
  const side = lamps <= 3 ? 1024 : lamps <= 8 ? 768 : 512;
  if (quality === 'draft') return { sun: 1024, spot: 512, side: side / 2 };
  return { sun: quality === 'high' ? 2048 : 1536, spot: 1024, side };
}

/** Point and area lights past this many (in the order of the document) cast no shadows. */
export const MAX_SHADOW_LAMPS = 24;
/** Rungs of a sun's ladder memory is counted for. */
const COUNTED_RUNGS = 5;

/** Most bytes the maps of a light take. */
export function filmShadowBytes(kind: 'SUN' | 'SPOT' | 'POINT' | 'AREA', sizes: FilmShadowSizes): number {
  if (kind === 'SUN') return COUNTED_RUNGS * sizes.sun * sizes.sun * 4;
  if (kind === 'SPOT') return sizes.spot * sizes.spot * 4;
  return (kind === 'POINT' ? 6 : 5) * sizes.side * sizes.side * 4;
}

/**
 * What the squares of a map know, five numbers each: the plane over everything in it (at its first texel,
 * per texel across and down), its least and its greatest value.
 */
export interface Squares {
  size: number;
  across: number;
  of: Float64Array;
}

/** A shadow map (`depth` holds nearness, see above) and its squares. */
interface TiledMap extends ShadowMap {
  tiles: Squares;
  blocks: Squares;
}

/** How a light's maps are drawn: `role` names the buffer, `lamp` is where the light is (null: a sun). */
export type FilmDepthPass = (role: string, lamp: Vec3 | null) => FilmPass;

export interface FilmPass extends DepthPass {
  /**
   * What the pass would draw into the view: the same values (compared one by one) give the same map. Null
   * where that cannot be told.
   */
  what?(view: RenderView): readonly unknown[] | null;
  /** The map the light had in the last render, as it was left. */
  held?(texels: number): Float32Array | null;
}

/** What is in the maps drawn last: in the next frame most lamps still stand and shine on the same things. */
const DRAWN = new WeakMap<Float32Array, { what: readonly unknown[]; map: TiledMap }>();

export const same = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

export function squaresOf({ width, height, depth: near }: ShadowMap, size: number): Squares {
  const across = Math.ceil(width / size);
  const down = Math.ceil(height / size);
  const of = new Float64Array(across * down * 5);
  for (let j = 0, o = 0; j < down; j++)
    for (let i = 0; i < across; i++, o += 5) {
      const x0 = i * size;
      const y0 = j * size;
      const x1 = Math.min(width, x0 + size);
      const y1 = Math.min(height, y0 + size);
      // the slope of what is in the middle of the square
      const q = size >> 2;
      const c = (y0 + 2 * q) * width + x0 + 2 * q;
      let du = 0;
      let dv = 0;
      if (x0 + 3 * q < width && y0 + 3 * q < height) {
        du = (near[c + q] - near[c - q]) / (2 * q);
        dv = (near[c + q * width] - near[c - q * width]) / (2 * q);
        if (!Number.isFinite(du) || !Number.isFinite(dv)) du = dv = 0;
      }
      let over = -Infinity;
      let least = Infinity;
      let most = -Infinity;
      for (let y = y0; y < y1; y++)
        for (let p = y * width + x0, end = y * width + x1, s = dv * (y - y0); p < end; p++, s += du) {
          const z = near[p];
          if (z - s > over) over = z - s;
          if (z < least) least = z;
          if (z > most) most = z;
        }
      of[o] = over;
      of[o + 1] = du;
      of[o + 2] = dv;
      of[o + 3] = least;
      of[o + 4] = most;
    }
  return { size, across, of };
}

const tiled = (map: ShadowMap): TiledMap => ({
  ...map,
  tiles: squaresOf(map, TILE),
  blocks: squaresOf(map, BLOCK),
});

/** Weights of the texels a filter reads in a row. */
const ACROSS = new Float64Array(64);

/** How much of the light reaches a point through one map (see `shadowVisibility` for the arguments). */
function through(
  m: TiledMap,
  px: number,
  py: number,
  pz: number,
  gx: number,
  gy: number,
  gz: number,
  sx: number,
  sy: number,
  sz: number,
): number {
  // world size of a texel at the point, and how squarely its face meets the light
  let texel: number;
  let towards: number;
  if (m.ortho) {
    texel = 1 / m.su;
    towards = -(gx * m.fx + gy * m.fy + gz * m.fz);
  } else {
    const ex = px - m.ox;
    const ey = py - m.oy;
    const ez = pz - m.oz;
    const d = ex * m.fx + ey * m.fy + ez * m.fz;
    if (!(d > 0)) return 1;
    texel = d / m.su;
    towards = -(gx * ex + gy * ey + gz * ez) / (Math.sqrt(ex * ex + ey * ey + ez * ez) || 1);
  }
  if (towards < MIN_FACING) {
    // (a facet turned away on a smooth surface that faces the light)
    gx = sx;
    gy = sy;
    gz = sz;
  }
  const lift = LIFT * texel;
  const lx = px + gx * lift - m.ox;
  const ly = py + gy * lift - m.oy;
  const lz = pz + gz * lift - m.oz;
  const x = lx * m.rx + ly * m.ry + lz * m.rz;
  const y = lx * m.ux + ly * m.uy + lz * m.uz;
  const d = lx * m.fx + ly * m.fy + lz * m.fz;
  if (!(d < m.far)) return 1;
  const W = m.width;
  const H = m.height;
  const nR = gx * m.rx + gy * m.ry + gz * m.rz;
  const nU = gx * m.ux + gy * m.uy + gz * m.uz;
  const nF = gx * m.fx + gy * m.fy + gz * m.fz;
  // place in the map (texels), nearness there, and its change per texel on the plane of the face
  let u: number;
  let v: number;
  let here: number;
  let bias: number;
  let c: number;
  if (m.ortho) {
    u = W / 2 + x * m.su;
    v = H / 2 - y * m.sv;
    here = -d;
    bias = BIAS * texel;
    c = nF > -MIN_FACING ? -MIN_FACING : nF;
  } else {
    if (!(d > 0)) return 1;
    u = W / 2 + (x / d) * m.su;
    v = H / 2 - (y / d) * m.sv;
    here = 1 / d;
    bias = BIAS * texel * here * here;
    c = nR * x + nU * y + nF * d;
    if (c > -MIN_FACING * d) c = -MIN_FACING * d;
  }
  if (!(u > 0 && v > 0 && u < W && v < H)) return 1;
  const gu = nR / (c * m.su);
  const gv = -nU / (c * m.sv);
  // (from here on places are counted in whole texels: the middle of the first one is 0)
  u -= 0.5;
  v -= 0.5;
  const ref = here + bias;
  const maxR = m.maxRadius;
  // (a texel on a face the light grazes is a long streak)
  const least = MIN_FILTER * (towards < 0.5 ? 2 - 2 * (towards < 0 ? 0 : towards) : 1);
  // width of the half-shadow (texels) of something nearer by one unit
  const spread = m.soft * m.su;
  // how far away something could still take a part of the light: by the nearest thing around
  let search = least;
  if (spread > 0) {
    let near = -Infinity;
    const x0 = Math.max(0, u - maxR) >> 6;
    const x1 = Math.min(W - 1, u + maxR) >> 6;
    const y0 = Math.max(0, v - maxR) >> 6;
    const y1 = Math.min(H - 1, v + maxR) >> 6;
    const B = m.blocks.of;
    for (let j = y0; j <= y1; j++)
      for (let i = x0, o = (j * m.blocks.across + x0) * 5 + 4; i <= x1; i++, o += 5)
        if (B[o] > near) near = B[o];
    search = spread * (near - here);
    search = search > least ? (search > maxR ? maxR : search) : least;
  }
  // plainly lit or plainly dark, by the squares in reach: the small ones only where a large one has
  // something that stands out of the plane of the face
  let near = -Infinity;
  let dark = true;
  {
    const T = m.tiles.of;
    const B = m.blocks.of;
    const x0 = Math.max(0, u - search) >> 4;
    const x1 = Math.min(W - 1, u + search + 1) >> 4;
    const y0 = Math.max(0, v - search) >> 4;
    const y1 = Math.min(H - 1, v + search + 1) >> 4;
    // the plane of the face at the first texel of the map, and its rise over a square
    const base = ref - gu * u - gv * v;
    const rise = (gu > 0 ? gu * (TILE - 1) : 0) + (gv > 0 ? gv * (TILE - 1) : 0);
    for (let bj = y0 >> 2; bj <= y1 >> 2; bj++)
      for (let bi = x0 >> 2; bi <= x1 >> 2; bi++) {
        const q = (bj * m.blocks.across + bi) * 5;
        const du = B[q + 1] - gu;
        const dv = B[q + 2] - gv;
        const out =
          B[q] -
          (base + gu * (bi * BLOCK) + gv * (bj * BLOCK)) +
          (du > 0 ? du * (BLOCK - 1) : 0) +
          (dv > 0 ? dv * (BLOCK - 1) : 0);
        if (!(out > 0)) {
          dark = false;
          continue;
        }
        const i1 = x1 < bi * 4 + 3 ? x1 : bi * 4 + 3;
        const j1 = y1 < bj * 4 + 3 ? y1 : bj * 4 + 3;
        for (let j = y0 > bj * 4 ? y0 : bj * 4; j <= j1; j++)
          for (let i = x0 > bi * 4 ? x0 : bi * 4; i <= i1; i++) {
            const o = (j * m.tiles.across + i) * 5;
            const at = base + gu * (i * TILE) + gv * (j * TILE);
            const du = T[o + 1] - gu;
            const dv = T[o + 2] - gv;
            if (T[o] - at + (du > 0 ? du * (TILE - 1) : 0) + (dv > 0 ? dv * (TILE - 1) : 0) > 0) {
              if (T[o + 4] > near) near = T[o + 4];
              if (dark && T[o + 3] <= at + rise) dark = false;
            } else dark = false;
          }
      }
  }
  if (near === -Infinity) return 1;
  if (dark) return 0;
  const depth = m.depth;
  const few = W <= SMALL_MAP ? 1 : 0;
  let radius = least;
  if (spread > 0) {
    const reach = spread * (near - here);
    if (reach < search) search = reach > least ? reach : least;
    // the mean nearness of what is in front of the point
    const step = search > SEARCH_STEPS ? Math.ceil(search / (SEARCH_STEPS - few)) : 1;
    const half = step >> 1;
    const is = 1 / (search * search);
    const u0 = Math.max(0, Math.ceil((u - search - half) / step)) * step + half;
    const v0 = Math.max(0, Math.ceil((v - search - half) / step)) * step + half;
    const u1 = Math.min(W - 1, u + search);
    const v1 = Math.min(H - 1, v + search);
    let sum = 0;
    let weight = 0;
    let open = false;
    let n = 0;
    for (let i = u0; i <= u1; i += step) ACROSS[n++] = 1 - (i - u) * (i - u) * is;
    const du = gu * step;
    for (let j = v0; j <= v1; j += step) {
      const dy = j - v;
      let at = ref + gv * dy + gu * (u0 - u);
      let row = 0;
      let near = 0;
      for (let k = 0, o = j * W + u0; k < n; k++, o += step, at += du) {
        const z = depth[o];
        if (z > at) {
          row += ACROSS[k];
          near += z * ACROSS[k];
        } else open = true;
      }
      const wy = 1 - dy * dy * is;
      sum += near * wy;
      weight += row * wy;
    }
    if (!open && weight > 0) return 0;
    if (weight > 0) {
      // (a soft edge that runs out at 1.25 radii looks as wide as the disc's)
      radius = 1.25 * spread * (sum / weight - here);
      radius = radius < least ? least : radius > maxR ? maxR : radius;
    }
  }
  const step = radius > FILTER_STEPS ? Math.ceil(radius / (FILTER_STEPS - few)) : 1;
  const half = step >> 1;
  const ir = 1 / (radius * radius);
  const u0 = Math.max(0, Math.ceil((u - radius - half) / step)) * step + half;
  const v0 = Math.max(0, Math.ceil((v - radius - half) / step)) * step + half;
  const u1 = Math.min(W - 1, u + radius);
  const v1 = Math.min(H - 1, v + radius);
  let lit = 0;
  let down = 0;
  let n = 0;
  let across = 0;
  for (let i = u0; i <= u1; i += step) across += ACROSS[n++] = 1 - (i - u) * (i - u) * ir;
  const du = gu * step;
  for (let j = v0; j <= v1; j += step) {
    const dy = j - v;
    const wy = 1 - dy * dy * ir;
    let at = ref + gv * dy + gu * (u0 - u);
    let row = 0;
    for (let k = 0, o = j * W + u0; k < n; k++, o += step, at += du) if (depth[o] <= at) row += ACROSS[k];
    lit += row * wy;
    down += wy;
  }
  const all = across * down;
  // (a fully lit point gets exactly 1)
  return all > 0 && lit < all * 0.999999 ? lit / all : 1;
}

/**
 * Metres between a point and the nearest thing before it on the way from the light, by the texel it falls
 * on; 0 where nothing is, and what lies within a texel of the point is the point's own surface.
 */
function inFront(m: TiledMap, px: number, py: number, pz: number): number {
  const lx = px - m.ox;
  const ly = py - m.oy;
  const lz = pz - m.oz;
  const x = lx * m.rx + ly * m.ry + lz * m.rz;
  const y = lx * m.ux + ly * m.uy + lz * m.uz;
  const d = lx * m.fx + ly * m.fy + lz * m.fz;
  const k = m.ortho ? 1 : 1 / d;
  if (!m.ortho && !(d > m.near)) return 0;
  const u = Math.floor(m.width / 2 + x * k * m.su);
  const v = Math.floor(m.height / 2 - y * k * m.sv);
  if (!(u >= 0 && v >= 0 && u < m.width && v < m.height)) return 0;
  const z = m.depth[v * m.width + u];
  if (z === -Infinity) return 0;
  const t = m.ortho
    ? d + z - 1 / m.su
    : ((d - 1 / z) / d) * Math.sqrt(lx * lx + ly * ly + lz * lz) - d / m.su;
  return t > 0 ? t : 0;
}

/** Answers for a light how much of it reaches a point (the arguments of `shadowVisibility`). */
export interface FilmShadow {
  /** Share of the light's power at a point that is too little for a shadow to be seen. */
  dim: number;
  visibility(
    px: number,
    py: number,
    pz: number,
    gx: number,
    gy: number,
    gz: number,
    sx: number,
    sy: number,
    sz: number,
  ): number;
  /** How far behind the first thing the light meets a point lies on its way (metres; 0: in the light). */
  ahead(px: number, py: number, pz: number): number;
}

/** The depth keys of a pass (1 / w, or 1 − z of the view's cube; 0: nothing) as nearness, in place. */
function nearness(keys: Float32Array, view: RenderView): Float32Array {
  const s = view.ortho ? (view.far - view.near) / 2 : 1;
  const o = view.ortho ? view.far : 0;
  for (let i = 0; i < keys.length; i++) keys[i] = keys[i] > 0 ? keys[i] * s - o : -Infinity;
  return keys;
}

function mapOf(view: RenderView, size: number, soft: number, pass: FilmPass): TiledMap {
  const what = pass.what?.(view) ?? null;
  const held = what && (pass.held?.(size * size) ?? null);
  const last = held && DRAWN.get(held);
  const map = emptyMap(view.ortho, view, size, size, view.near, view.far);
  map.soft = soft;
  map.minRadius = MIN_FILTER;
  map.maxRadius = size * FILTER_SHARE;
  if (last && same(last.what, what))
    return { ...map, depth: held, tiles: last.map.tiles, blocks: last.map.blocks };
  map.depth = pass(view, size, size);
  // (while it is drawn the buffer holds something else than what is noted)
  DRAWN.delete(map.depth);
  nearness(map.depth, view);
  const drawn = tiled(map);
  if (what) DRAWN.set(map.depth, { what, map: drawn });
  return drawn;
}

/** Half the width of a map's view at distance 1 that leaves room for the filter around `half`. */
const withMargin = (half: number) => half / (1 - 2 * FILTER_SHARE);

export interface FilmLamp {
  position: Vec3;
  /** Right, up and backward of the light (world), for area and spot lights. */
  right: Vec3;
  up: Vec3;
  back: Vec3;
  /** Of the emitter (metres). */
  radius: number;
  /** Brightest colour channel, as intensity at one metre, exposed. */
  power: number;
}

/** How far a lamp is seen to light anything. */
export const lampReach = (lamp: FilmLamp) => Math.max(0.5, Math.sqrt(lamp.power / UNSEEN));

/** Things this close to the middle of a lamp are part of it. */
const nearOf = (lamp: FilmLamp) => Math.min(0.25, Math.max(0.01, lamp.radius * 0.5));

const scaled = (v: Vec3, s: number): Vec3 => [v[0] * s, v[1] * s, v[2] * s];

/** The shadows of a point or area light. */
export function lampShadow(lamp: FilmLamp, size: number, pass: FilmDepthPass, role: string): FilmShadow {
  const { position: p, right: X, up: Y, back: Z } = lamp;
  const sides: (TiledMap | null)[] = [null, null, null, null, null, null];
  const far = lampReach(lamp);
  const near = nearOf(lamp);
  const fov = 2 * Math.atan(withMargin(1));
  const dim = DIM / Math.max(lamp.power, 1e-9);
  const side = (k: number): TiledMap => {
    const axis = k >> 1;
    const forward = scaled([X, Y, Z][axis], k & 1 ? -1 : 1);
    const up = axis === 2 ? Y : Z;
    const view = perspectiveView(p, forward, up, fov, 1, near, far);
    return (sides[k] = mapOf(view, size, lamp.radius, pass(`${role}:${k}`, p)));
  };
  /** The map of the side a point lies on. */
  const towards = (px: number, py: number, pz: number): TiledMap => {
    const dx = px - p[0];
    const dy = py - p[1];
    const dz = pz - p[2];
    const x = dx * X[0] + dy * X[1] + dz * X[2];
    const y = dx * Y[0] + dy * Y[1] + dz * Y[2];
    const z = dx * Z[0] + dy * Z[1] + dz * Z[2];
    const ax = x < 0 ? -x : x;
    const ay = y < 0 ? -y : y;
    const az = z < 0 ? -z : z;
    const k = ax > ay && ax > az ? (x < 0 ? 1 : 0) : ay > az ? (y < 0 ? 3 : 2) : z < 0 ? 5 : 4;
    return sides[k] ?? side(k);
  };
  return {
    dim,
    visibility: (px, py, pz, gx, gy, gz, sx, sy, sz) =>
      through(towards(px, py, pz), px, py, pz, gx, gy, gz, sx, sy, sz),
    ahead: (px, py, pz) => inFront(towards(px, py, pz), px, py, pz),
  };
}

/** The shadows of a spot light with a cone of `angle` (radians across). */
export function spotShadow(
  lamp: FilmLamp,
  angle: number,
  size: number,
  pass: FilmDepthPass,
  role: string,
): FilmShadow {
  // (past 150° the rim of the cone is lit without shadows)
  const half = withMargin(Math.tan(Math.min(150, Math.max(0.1, (angle * 180) / Math.PI)) * (Math.PI / 360)));
  let map: TiledMap | null = null;
  const drawn = (): TiledMap => {
    const { position: p, back, up } = lamp;
    const fov = 2 * Math.atan(half);
    const view = perspectiveView(p, scaled(back, -1), up, fov, 1, nearOf(lamp), lampReach(lamp));
    return (map = mapOf(view, size, lamp.radius, pass(role, p)));
  };
  return {
    dim: DIM / Math.max(lamp.power, 1e-9),
    visibility: (px, py, pz, gx, gy, gz, sx, sy, sz) =>
      through(map ?? drawn(), px, py, pz, gx, gy, gz, sx, sy, sz),
    ahead: (px, py, pz) => inFront(map ?? drawn(), px, py, pz),
  };
}

/** Middle (along the view) and radius of the ball around what a camera sees from `near` to `far` times 1. */
function ballOf(halfDiagonal: number, near: number): { middle: number; radius: number } {
  const c = Math.cos(halfDiagonal);
  const s = Math.sin(halfDiagonal);
  let best = { middle: 0, radius: Infinity };
  for (let i = 0; i <= 40; i++) {
    const m = i / 40;
    const radius = Math.max(1 - m, m - near * c, Math.hypot(c - m, s), Math.hypot(near * c - m, near * s));
    if (radius < best.radius) best = { middle: m, radius };
  }
  return best;
}

/** The shadows of a sun shining along `-toLight` on what `camera` sees of the scene in `bounds`. */
export function sunShadow(
  toLight: Vec3,
  angularRadius: number,
  camera: RenderView,
  bounds: Bounds,
  size: number,
  pass: FilmDepthPass,
  role: string,
): FilmShadow {
  const l = Math.hypot(toLight[0], toLight[1], toLight[2]) || 1;
  const F: Vec3 = [-toLight[0] / l, -toLight[1] / l, -toLight[2] / l];
  const up: Vec3 = Math.abs(F[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1];
  const soft = Math.tan(Math.min(0.3, Math.max(0, angularRadius)));
  // the whole scene along the light, and something that floats over it
  let near = Infinity;
  let far = -Infinity;
  for (const c of cornersOf(bounds)) {
    const d = c[0] * F[0] + c[1] * F[1] + c[2] * F[2];
    near = Math.min(near, d);
    far = Math.max(far, d);
  }
  const room = 0.05 * (far - near) + 0.1;
  near -= room;
  far += room;
  const eye = camera.eye;
  // an orthographic camera sees everything as from afar: one map, as wide as its picture
  const wide = camera.ortho ? Math.hypot(1 / camera.proj[0], 1 / camera.proj[5]) : 0;
  const ball = ballOf(camera.ortho ? 0 : Math.atan(Math.hypot(1 / camera.proj[0], 1 / camera.proj[5])), 0.25);
  const rungs: (TiledMap | undefined)[] = [];
  const rung = (k: number): TiledMap => {
    const reach = RUNG * 4 ** k;
    const radius = camera.ortho ? Math.max(wide, reach) : ball.radius * reach;
    // a size in steps of an eighth of an octave: a lens that zooms does not change it at every frame
    const half = 2 ** (Math.ceil(Math.log2(withMargin(radius)) * 8) / 8);
    const texel = (2 * half) / size;
    const at = camera.ortho ? 0 : ball.middle * reach;
    const c: Vec3 = [
      eye[0] + camera.forward[0] * at,
      eye[1] + camera.forward[1] * at,
      eye[2] + camera.forward[2] * at,
    ];
    const turned = orthoView([0, 0, 0], F, up, { left: -1, right: 1, bottom: -1, top: 1, near, far });
    const R = turned.right;
    const U = turned.up;
    const a = Math.round((c[0] * R[0] + c[1] * R[1] + c[2] * R[2]) / texel) * texel;
    const b = Math.round((c[0] * U[0] + c[1] * U[1] + c[2] * U[2]) / texel) * texel;
    const eyeAt: Vec3 = [R[0] * a + U[0] * b, R[1] * a + U[1] * b, R[2] * a + U[2] * b];
    const view = orthoView(eyeAt, F, up, { left: -half, right: half, bottom: -half, top: half, near, far });
    return (rungs[k] = mapOf(view, size, soft, pass(`${role}:${k}`, null)));
  };
  return {
    dim: 0,
    ahead(px, py, pz) {
      const d = camera.ortho ? 0 : Math.hypot(px - eye[0], py - eye[1], pz - eye[2]) / RUNG;
      let k = 0;
      for (let reach = 1; d > reach && k < 12; reach *= 4) k++;
      return inFront(rungs[k] ?? rung(k), px, py, pz);
    },
    visibility(px, py, pz, gx, gy, gz, sx, sy, sz) {
      if (camera.ortho) return through(rungs[0] ?? rung(0), px, py, pz, gx, gy, gz, sx, sy, sz);
      const d = Math.hypot(px - eye[0], py - eye[1], pz - eye[2]) / RUNG;
      let k = 0;
      let reach = 1;
      while (d > reach && k < 12) {
        reach *= 4;
        k++;
      }
      const lit = through(rungs[k] ?? rung(k), px, py, pz, gx, gy, gz, sx, sy, sz);
      const t = (d / reach - (1 - FADE)) / FADE;
      if (!(t > 0)) return lit;
      return lit + (through(rungs[k + 1] ?? rung(k + 1), px, py, pz, gx, gy, gz, sx, sy, sz) - lit) * t;
    },
  };
}
