import type { Vec3 } from '../math/types';
import { squaresOf, type Squares } from './film-shadows';
import { emptyMap } from './shadows';
import { cornersOf, orthoView, type Bounds, type RenderView } from './view';

/*
 * How much of the sky's light arrives at a place (`SoftwareRenderOptions.filmLight`): of a procedural sky, a
 * picture of a place or a plain world colour. Under a table, between houses, in a barn with its door open
 * only what comes through from the side is left, in the colour of that side.
 *
 * The sky is cut into `UPPER` parts of equal size and what lies below the horizon into a few more. Each is a
 * light as wide as its part, seen through a depth map of its own: coarse maps, because such a light makes wide
 * soft edges. They stand in a ladder around what the camera sees: every rung is a ball three times as
 * wide as the one before, and a place asks the smallest ball it lies in. The maps look along parallel rays, so
 * a map knows everything that stands between its part of the sky and a place, however far away. Their
 * places lie on the grid of their texels and move in large steps with the camera: the shade holds still, and
 * the maps are kept from picture to picture. Things that have moved are drawn over a map of the others.
 *
 * `SkyShade.look` answers for a place how open each part is; `light` and `towards` weigh that by the light of
 * the parts for a face and for a mirror direction. Both are shares of what the open sky would give, so a place in
 * the open keeps exactly the light it had.
 *
 * The answers change slowly over a surface. For the picture of the camera they are worked out at every eighth
 * pixel, at every fourth and second one where those disagree, and blended between places that lie on the same surface.
 */

/** Parts of the sky, and of what lies below the horizon. */
const UPPER = 16;
const LOWER = 4;
/** All parts: the length of what `SkyShade.open` holds. */
export const SKY_PARTS = UPPER + LOWER;
/** Lowest height (sine) a part of the sky is seen at. */
const LOWEST = 0.03;
/** How far the ball of the first rung reaches from the camera (metres), and how much farther every next one. */
const RUNG = 3;
const WIDER = 3;
const RUNGS = 5;
/** Last part of a ball that fades into the next. */
const FADE = 0.15;
/** Steps the balls move in, as a share of their radius. */
const STEP = 1 / 8;
/** Texels of a side of a map for the sky and for what lies below. */
const SIZE = 256;
const SIZE_LOWER = 128;
/** Widest filter as a share of a map's side, and narrowest in texels. */
const FILTER_SHARE = 1 / 10;
const MIN_FILTER = 1.2;
/** Texels read to each side of the middle, by the search for what is in front and by the filter. */
const SEARCH_STEPS = 2;
const FILTER_STEPS = 2;
const TILE = 16;
/** Places are lifted this many texels off their face; depths may differ by so many. */
const LIFT = 0.8;
/** The same for a second look where the first is half open: from there nobody sees under the foot of a wall. */
const LIFT_MORE = 3;
const BIAS = 0.4;
/** Faces this close to edge-on to a part are treated as at this angle; parts farther behind a face are shut. */
const MIN_FACING = 0.08;
const BEHIND = -0.25;
/** Things smaller than this many texels leave no shade on a map. */
const SEEN_TEXELS = 1.2;
/** The same for what moves, in the widest maps twice as many: maps without it need not be drawn again. */
const MOVING_TEXELS = 4;
/** Pixels between the places a picture is worked out at, and how much of the light those around may differ by. */
const GRIDS = [8, 4, 2];
const AGREE = 0.08;
/** Size of the cells beside the grids (pixels), and the height of pictures without a grid. */
const NEARBY = 3;
/** The same among leaves, whose light is that of the crown about them. */
const NEARBY_LEAVES = 18;
/** … and for hair in strands, whose faces lie over each other and change from pixel to pixel. */
const NEARBY_HAIR = 10;
const BLIND_HEIGHT = 64;

/** What throws shade: a ball around each thing, and a number that stays while nothing of it changes. */
export interface SkyCasters {
  count: number;
  /** x, y, z and radius of each. */
  balls: Float64Array;
  marks: Float64Array;
  /** 1 for what moves: small things of this kind are left out of the wide maps, which then stay. */
  moves: Uint8Array;
  /** Draws some of them into the depth keys of a view. */
  draw(view: RenderView, size: number, which: readonly number[], keys: Float32Array): void;
}

interface SkyMap {
  /** Which view it was drawn through, and the marks of what is in it. */
  view: RenderView;
  marks: Float64Array;
  /** Depth keys of the things that stand still, and their marks. */
  still: { keys: Float32Array; marks: Float64Array };
  /** −depth along the rays, −Infinity where nothing is. */
  near: Float32Array;
  tiles: Squares;
  size: number;
  /** Texels per metre. */
  scale: number;
  /** Where its first texel lies in the lattice of the world. */
  pu: number;
  pv: number;
  /** Place on the map: u = x · ux + y · uy + z · uz + uo, the same for v, and the depth along the rays. */
  ux: number;
  uy: number;
  uz: number;
  uo: number;
  vx: number;
  vy: number;
  vz: number;
  vo: number;
}

/** The maps of the last picture of a document: in the next one most things still stand where they stood. */
export type SkyMaps = Map<string, SkyMap>;

/** Direction towards each part of the sky (x, y, z). */
const PARTS = (() => {
  const out = new Float64Array(SKY_PARTS * 3);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < SKY_PARTS; i++) {
    const up = i < UPPER;
    const k = up ? i : i - UPPER;
    const n = up ? UPPER : LOWER;
    const z = up ? 1 - ((1 - LOWEST) * (k + 0.5)) / n : -1 + (k + 0.5) / n;
    const r = Math.sqrt(1 - z * z);
    out[i * 3] = r * Math.cos(k * golden + (up ? 0.3 : 1.1));
    out[i * 3 + 1] = r * Math.sin(k * golden + (up ? 0.3 : 1.1));
    out[i * 3 + 2] = z;
  }
  return out;
})();
const ANGLE_UPPER = (2 * Math.PI) / UPPER;
const ANGLE_LOWER = (2 * Math.PI) / LOWER;
/** Tangent of half the width of a part. */
const wide = (angle: number) => Math.tan(Math.acos(1 - angle / (2 * Math.PI)));
const SOFT_UPPER = wide(ANGLE_UPPER);
const SOFT_LOWER = wide(ANGLE_LOWER);

/** The mean radiance of every part (× its size) of a world whose radiance `of` tells. */
export function skyParts(of: (x: number, y: number, z: number, out: Float64Array) => void): Float64Array {
  const out = new Float64Array(SKY_PARTS * 3);
  const c = new Float64Array(3);
  // the directions of a fine even net, each to the part it is nearest to
  const fine = 32;
  const count = new Float64Array(SKY_PARTS);
  const all = SKY_PARTS * fine;
  for (let k = 0; k < all; k++) {
    const z = 1 - (2 * (k + 0.5)) / all;
    const r = Math.sqrt(1 - z * z);
    const a = k * Math.PI * (3 - Math.sqrt(5));
    const x = r * Math.cos(a);
    const y = r * Math.sin(a);
    const [from, to] = z > 0 ? [0, UPPER] : [UPPER, SKY_PARTS];
    let best = from;
    let most = -2;
    for (let i = from; i < to; i++) {
      const d = PARTS[i * 3] * x + PARTS[i * 3 + 1] * y + PARTS[i * 3 + 2] * z;
      if (d > most) {
        most = d;
        best = i;
      }
    }
    of(x, y, z, c);
    count[best]++;
    for (let j = 0; j < 3; j++) out[best * 3 + j] += Math.max(0, c[j]);
  }
  for (let i = 0; i < SKY_PARTS; i++) {
    const w = (i < UPPER ? ANGLE_UPPER : ANGLE_LOWER) / Math.max(1, count[i]);
    for (let j = 0; j < 3; j++) out[i * 3 + j] *= w;
  }
  return out;
}

/** The sky as a dozen lights, each in the middle of its share, by the light of its parts (`skyParts`). */
export function skyGlows(parts: Float64Array): { toLight: Vec3; color: Vec3 }[] {
  const n = 12;
  const glows = Array.from({ length: n }, (_, k) => {
    const z = 1 - ((1 - LOWEST) * (k + 0.5)) / n;
    const r = Math.sqrt(1 - z * z);
    const a = k * Math.PI * (3 - Math.sqrt(5));
    return { toLight: [r * Math.cos(a), r * Math.sin(a), z] as Vec3, color: [0, 0, 0] as Vec3 };
  });
  for (let i = 0; i < UPPER; i++) {
    // (to all, by how near they are: no part jumps from one to another)
    const near = glows.map((g) =>
      Math.pow(
        Math.max(
          0,
          g.toLight[0] * PARTS[i * 3] + g.toLight[1] * PARTS[i * 3 + 1] + g.toLight[2] * PARTS[i * 3 + 2],
        ),
        12,
      ),
    );
    const all = near.reduce((s, w) => s + w, 0);
    glows.forEach((g, k) => {
      for (let j = 0; j < 3; j++) g.color[j] += (parts[i * 3 + j] * near[k]) / all;
    });
  }
  return glows;
}

/** Middle (along the view) and radius of the ball around what a camera sees up to the distance 1. */
function ballOf(halfDiagonal: number): { middle: number; radius: number } {
  const c = Math.cos(halfDiagonal);
  const s = Math.sin(halfDiagonal);
  let best = { middle: 0, radius: Infinity };
  for (let i = 0; i <= 40; i++) {
    const m = i / 40;
    const radius = Math.max(1 - m, m, Math.hypot(c - m, s));
    if (radius < best.radius) best = { middle: m, radius };
  }
  return best;
}

interface Rung {
  middle: Vec3;
  radius: number;
  maps: (SkyMap | null)[];
}

const sameNumbers = (a: Float64Array, b: Float64Array): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

const sameView = (a: RenderView, b: RenderView): boolean =>
  a.near === b.near && a.far === b.far && a.viewProj.every((v, i) => Object.is(v, b.viewProj[i]));

/** A multiple of every step a filter takes. */
const PHASES = 720720;
const phase = (texels: number): number => ((Math.round(texels) % PHASES) + PHASES) % PHASES;

/** The first texel from `from` on that a filter reads: which ones it reads belongs to the world, not to the map. */
function firstOf(from: number, step: number, at: number): number {
  const i = from > 0 ? Math.ceil(from) : 0;
  const r = (i + at) % step;
  return r > 0 ? i + step - r : i;
}

/** Weights of the texels a filter reads in a row. */
const ACROSS = new Float64Array(16);

/**
 * How open one part of the sky is at a place: `here` is the nearness of the place, and (gu, gv) its change per
 * texel on the plane of its face.
 */
function openPart(
  m: SkyMap,
  u: number,
  v: number,
  here: number,
  gu: number,
  gv: number,
  soft: number,
): number {
  const S = m.size;
  if (!(u > 0.5 && v > 0.5 && u < S - 0.5 && v < S - 0.5)) return 1;
  u -= 0.5;
  v -= 0.5;
  const spread = soft * m.scale;
  const most = S * FILTER_SHARE;
  // plainly open or plainly shut, by the squares in reach
  const T = m.tiles.of;
  const across = m.tiles.across;
  const base = here - gu * u - gv * v;
  const rise = (gu > 0 ? gu * (TILE - 1) : 0) + (gv > 0 ? gv * (TILE - 1) : 0);
  const x0 = (u > most ? u - most : 0) >> 4;
  const x1 = (u + most < S - 1 ? u + most : S - 1) >> 4;
  const y0 = (v > most ? v - most : 0) >> 4;
  const y1 = (v + most < S - 1 ? v + most : S - 1) >> 4;
  let near = -Infinity;
  let shut = true;
  for (let j = y0; j <= y1; j++)
    for (let i = x0, o = (j * across + x0) * 5; i <= x1; i++, o += 5) {
      const at = base + gu * (i * TILE) + gv * (j * TILE);
      const du = T[o + 1] - gu;
      const dv = T[o + 2] - gv;
      if (T[o] - at + (du > 0 ? du * (TILE - 1) : 0) + (dv > 0 ? dv * (TILE - 1) : 0) > 0) {
        if (T[o + 4] > near) near = T[o + 4];
        if (shut && (T[o + 3] <= at + rise || T[o + 3] <= here)) shut = false;
      } else shut = false;
    }
  // (what lies lower than the place itself is in nobody's way up)
  if (near <= here) return 1;
  if (shut) return 0;
  const D = m.near;
  // (the ways into the part that run behind the plane of the face, by how high what is in the way stands)
  let behind = Infinity;
  let radius = spread * (near - here);
  if (radius > most) radius = most;
  if (radius < MIN_FILTER) radius = MIN_FILTER;
  else {
    // the mean nearness of what stands before the place
    const step = radius > SEARCH_STEPS ? Math.ceil(radius / SEARCH_STEPS) : 1;
    const half = step >> 1;
    const i0 = firstOf(u - radius, step, m.pu + half);
    const j0 = firstOf(v - radius, step, m.pv + half);
    const i1 = Math.min(S - 1, u + radius);
    const j1 = Math.min(S - 1, v + radius);
    let sum = 0;
    let n = 0;
    for (let j = j0; j <= j1; j += step)
      for (let i = i0, o = j * S + i0; i <= i1; i += step, o += step) {
        const z = D[o];
        if (z > here && z > base + gu * i + gv * j) {
          sum += z;
          n++;
        }
      }
    if (n > 0) {
      const r = 1.25 * spread * (sum / n - here);
      behind = sum / n;
      radius = r < MIN_FILTER ? MIN_FILTER : r > most ? most : r;
    }
  }
  const step = radius > FILTER_STEPS ? Math.ceil(radius / FILTER_STEPS) : 1;
  const half = step >> 1;
  const ir = 1 / (radius * radius);
  const i0 = firstOf(u - radius, step, m.pu + half);
  const j0 = firstOf(v - radius, step, m.pv + half);
  const i1 = Math.min(S - 1, u + radius);
  const j1 = Math.min(S - 1, v + radius);
  let n = 0;
  for (let i = i0; i <= i1; i += step) ACROSS[n++] = 1 - (i - u) * (i - u) * ir;
  let lit = 0;
  let all = 0;
  for (let j = j0; j <= j1; j += step) {
    const w = 1 - (j - v) * (j - v) * ir;
    let s = 0;
    let row = 0;
    let at = base + gu * i0 + gv * j;
    for (let k = 0, o = j * S + i0; k < n; k++, o += step, at += gu * step) {
      if (at >= behind) continue;
      row += ACROSS[k];
      if (D[o] <= at || D[o] <= here) s += ACROSS[k];
    }
    lit += s * w;
    all += row * w;
  }
  return all > 0 ? lit / all : 0;
}

/** Places `grid` pixels apart. */
interface Places {
  grid: number;
  across: number;
  down: number;
  /** 0: not looked at yet, 1: worked out, 2: nothing is there. */
  state: Uint8Array;
  /** Position, normal, and how much of the light from all sides arrives there. */
  at: Float32Array;
  open: Uint8Array;
}
const PLACE = 7;

/**
 * The places of a picture the shade is worked out at, after its depths were drawn: `keys` are those of
 * `block` × `block` samples a pixel.
 */
export class SkyPlaces {
  readonly grids: Places[];

  constructor(
    readonly view: RenderView,
    readonly width: number,
    readonly height: number,
    readonly block: number,
    readonly keys: Float32Array,
    coarse: 1 | 2 = 1,
  ) {
    this.grids = GRIDS.map((g) => {
      const grid = g * coarse;
      const across = Math.ceil(width / grid) + 1;
      const down = Math.ceil(height / grid) + 1;
      const n = across * down;
      return {
        grid,
        across,
        down,
        state: new Uint8Array(n),
        at: new Float32Array(n * PLACE),
        open: new Uint8Array(n * SKY_PARTS),
      };
    });
  }
}

/** Most bytes the maps and the places of a picture take; maps are held twice while something moves. */
export function skyShadeBytes(width: number, height: number, coarse: 1 | 2 = 1): number {
  const maps = (UPPER * SIZE * SIZE + LOWER * SIZE_LOWER * SIZE_LOWER) / coarse ** 2;
  let places = 0;
  for (const g of GRIDS) {
    const n = (Math.ceil(width / (g * coarse)) + 1) * (Math.ceil(height / (g * coarse)) + 1);
    places += n * (1 + PLACE * 4 + SKY_PARTS);
  }
  return RUNGS * maps * (2 * 4 + (5 * 8) / TILE ** 2) + places;
}

export class SkyShade {
  /** How open each part is at the place looked at last. */
  readonly open = new Float64Array(SKY_PARTS);
  /** Places worked out so far, and maps drawn (for tests). */
  places = 0;
  direct = 0;
  drawn = 0;
  /** The mean colour of what the sky shines on. */
  colour: Readonly<Vec3> = [0, 0, 0];
  private readonly rungs: Rung[] = [];
  private readonly weight = new Float64Array(SKY_PARTS);
  private readonly used: number[] = [];
  /** What was seen from places beside the grids. */
  private readonly seen = new Map<number, Float32Array>();
  /** What the place the mirrors are seen from sees of the sky (null: nothing is mirrored). */
  private from: Float64Array | null = null;

  /**
   * `parts`: light of every part (`skyParts`). `amount`: how much of the shade is taken, 1: all of it.
   * `coarse`: 2 for a draft, with texels and distances twice as large.
   */
  constructor(
    private readonly parts: Float64Array,
    private readonly camera: RenderView,
    private readonly bounds: Bounds,
    private readonly casters: SkyCasters,
    private readonly kept: SkyMaps,
    private readonly amount = 1,
    private readonly coarse: 1 | 2 = 1,
  ) {
    let all = 0;
    for (let i = 0; i < SKY_PARTS; i++) {
      this.weight[i] = 0.2126 * parts[i * 3] + 0.7152 * parts[i * 3 + 1] + 0.0722 * parts[i * 3 + 2];
      all += this.weight[i];
    }
    for (let i = 0; i < SKY_PARTS; i++) if (this.weight[i] > all * 1e-5) this.used.push(i);
  }

  private rung(k: number): Rung {
    const old = this.rungs[k];
    if (old) return old;
    const { camera } = this;
    const reach = RUNG * WIDER ** k;
    const diagonal = Math.hypot(1 / camera.proj[0], 1 / camera.proj[5]);
    const ball = camera.ortho ? { middle: 0, radius: 1 } : ballOf(Math.atan(diagonal));
    // (sizes in steps: a lens that zooms does not change them at every frame)
    const need = camera.ortho ? Math.max(reach, diagonal) : ball.radius * reach;
    const radius = 2 ** (Math.ceil(Math.log2(need) * 4) / 4);
    const step = radius * STEP;
    const at = camera.ortho ? 0 : ball.middle * reach;
    const middle = [0, 1, 2].map(
      (j) => Math.round((camera.eye[j] + camera.forward[j] * at) / step) * step,
    ) as Vec3;
    return (this.rungs[k] = { middle, radius: radius * (1 + STEP), maps: new Array(SKY_PARTS).fill(null) });
  }

  private map(k: number, i: number): SkyMap {
    const rung = this.rung(k);
    const old = rung.maps[i];
    if (old) return old;
    const size = (i < UPPER ? SIZE : SIZE_LOWER) / this.coarse;
    const F: Vec3 = [-PARTS[i * 3], -PARTS[i * 3 + 1], -PARTS[i * 3 + 2]];
    const up: Vec3 = Math.abs(F[2]) > 0.95 ? [0, 1, 0] : [0, 0, 1];
    const probe = orthoView([0, 0, 0], F, up, { left: -1, right: 1, bottom: -1, top: 1, near: 0, far: 1 });
    const half = rung.radius;
    const texel = (2 * half) / size;
    const [cx, cy, cz] = rung.middle;
    const on = (v: Vec3) => Math.round((cx * v[0] + cy * v[1] + cz * v[2]) / texel) * texel;
    const a = on(probe.right);
    const b = on(probe.up);
    let near = Infinity;
    let far = -Infinity;
    for (const c of cornersOf(this.bounds)) {
      const d = c[0] * F[0] + c[1] * F[1] + c[2] * F[2];
      near = Math.min(near, d);
      far = Math.max(far, d);
    }
    // (in steps, so that something that moves at the edge of the scene does not change every map)
    const room = Math.max(1, 2 ** Math.ceil(Math.log2(Math.max(1e-3, far - near))) / 8);
    near = Math.floor(near / room - 0.1) * room;
    far = Math.ceil(far / room + 0.1) * room;
    const eye = [0, 1, 2].map((j) => probe.right[j] * a + probe.up[j] * b) as Vec3;
    const view = orthoView(eye, F, up, { left: -half, right: half, bottom: -half, top: half, near, far });
    return (rung.maps[i] = this.drawMap(`${k}:${i}`, view, size, half, texel, a, b, k === RUNGS - 1));
  }

  private drawMap(
    role: string,
    view: RenderView,
    size: number,
    half: number,
    texel: number,
    a: number,
    b: number,
    widest: boolean,
  ): SkyMap {
    const { balls, marks, moves, count } = this.casters;
    const { right: R, up: U, eye: E } = view;
    const which: number[] = [];
    const least = (SEEN_TEXELS * texel) / 2;
    const moving = ((widest ? 2 : 1) * MOVING_TEXELS * texel) / 2;
    for (let n = 0; n < count; n++) {
      const r = balls[n * 4 + 3];
      if (r < (moves[n] ? moving : least)) continue;
      const x = balls[n * 4] - E[0];
      const y = balls[n * 4 + 1] - E[1];
      const z = balls[n * 4 + 2] - E[2];
      if (Math.abs(x * R[0] + y * R[1] + z * R[2]) > half + r) continue;
      if (Math.abs(x * U[0] + y * U[1] + z * U[2]) > half + r) continue;
      which.push(n);
    }
    which.sort((p, q) => marks[p] - marks[q]);
    const mine = Float64Array.from(which, (n) => marks[n]);
    const old = this.kept.get(role);
    const fits = old && old.size === size && sameView(old.view, view) ? old : null;
    if (fits && sameNumbers(fits.marks, mine)) return fits;
    this.drawn++;
    // what stands still is kept by itself, and what moves is drawn over it
    const stays = which.filter((n) => !moves[n]);
    const stayed = Float64Array.from(stays, (n) => marks[n]);
    let still = fits?.still ?? null;
    if (!still || !sameNumbers(still.marks, stayed)) {
      still = { keys: new Float32Array(size * size), marks: stayed };
      this.casters.draw(view, size, stays, still.keys);
    }
    const goes = which.filter((n) => moves[n]);
    const keys = still.keys.slice();
    this.casters.draw(view, size, goes, keys);
    const s = (view.far - view.near) / 2;
    for (let p = 0; p < keys.length; p++) keys[p] = keys[p] > 0 ? keys[p] * s - view.far : -Infinity;
    const plain = { ...emptyMap(true, view, size, size, view.near, view.far), depth: keys };
    const scale = plain.su;
    const map: SkyMap = {
      view,
      marks: mine,
      still,
      near: keys,
      tiles: squaresOf(plain, TILE),
      size,
      scale,
      pu: phase(a / texel),
      pv: phase(-b / texel),
      ux: R[0] * scale,
      uy: R[1] * scale,
      uz: R[2] * scale,
      uo: size / 2 - (E[0] * R[0] + E[1] * R[1] + E[2] * R[2]) * scale,
      vx: -U[0] * scale,
      vy: -U[1] * scale,
      vz: -U[2] * scale,
      vo: size / 2 + (E[0] * U[0] + E[1] * U[1] + E[2] * U[2]) * scale,
    };
    this.kept.set(role, map);
    return map;
  }

  /** The smallest ball a place lies in, and how far it has come towards the next (0 to 1). */
  private ballAt(x: number, y: number, z: number): number {
    for (let k = 0; k < RUNGS; k++) {
      const { middle: m, radius } = this.rung(k);
      const d = Math.sqrt((x - m[0]) ** 2 + (y - m[1]) ** 2 + (z - m[2]) ** 2) / radius;
      if (d >= 1) continue;
      const t = (d - (1 - FADE)) / FADE;
      return k + (t > 0 && k < RUNGS - 1 ? t : 0);
    }
    return -1;
  }

  /** Works out how open every part is at a place on a face with the unit normal n, into out. */
  private gather(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    out: Float64Array,
  ): void {
    this.places++;
    out.fill(1);
    const at = this.ballAt(x, y, z);
    if (at < 0) return;
    const k = Math.floor(at);
    const t = at - k;
    const a = this.rungs[k];
    const b = t > 0 ? this.rung(k + 1) : null;
    for (const i of this.used) {
      const dx = PARTS[i * 3];
      const dy = PARTS[i * 3 + 1];
      const dz = PARTS[i * 3 + 2];
      const c = nx * dx + ny * dy + nz * dz;
      if (c < BEHIND) {
        out[i] = 0;
        continue;
      }
      const soft = i < UPPER ? SOFT_UPPER : SOFT_LOWER;
      const v = partAt(a.maps[i] ?? this.map(k, i), x, y, z, nx, ny, nz, dx, dy, dz, c, soft);
      out[i] =
        b === null
          ? v
          : v + (partAt(b.maps[i] ?? this.map(k + 1, i), x, y, z, nx, ny, nz, dx, dy, dz, c, soft) - v) * t;
    }
  }

  /** A place of a picture, worked out when it is not yet; −1 where there is none. */
  private place(picture: SkyPlaces, g: Places, i: number, j: number): number {
    const n = j * g.across + i;
    if (g.state[n]) return g.state[n] === 1 ? n : -1;
    const { view, width, height, block, keys } = picture;
    const px = Math.min(width - 1, i * g.grid);
    const py = Math.min(height - 1, j * g.grid);
    const W = width * block;
    const half = block >> 1;
    const key = (x: number, y: number) => keys[(y * block + half) * W + x * block + half];
    const P = view.proj;
    const here = key(px, py);
    g.state[n] = 2;
    if (!(here > 0)) return -1;
    const { right: R, up: U, forward: F, eye: E, ortho, near, far } = view;
    const point = (x: number, y: number, k: number): Vec3 => {
      const d = ortho ? ((1 - k) * (far - near) + far + near) / 2 : 1 / k;
      const sx = ((x + (half + 0.5) / block) / width) * 2 - 1;
      const sy = 1 - ((y + (half + 0.5) / block) / height) * 2;
      const a = ortho ? (sx - P[12]) / P[0] : ((sx + P[8]) / P[0]) * d;
      const b = ortho ? (sy - P[13]) / P[5] : ((sy + P[9]) / P[5]) * d;
      return [
        E[0] + F[0] * d + R[0] * a + U[0] * b,
        E[1] + F[1] * d + R[1] * a + U[1] * b,
        E[2] + F[2] * d + R[2] * a + U[2] * b,
      ];
    };
    const p = point(px, py, here);
    // the normal, from the neighbours that lie nearest in depth
    const beside = (ax: number, ay: number): Vec3 | null => {
      const one = px + ax < width && py + ay < height ? key(px + ax, py + ay) : 0;
      const two = px - ax >= 0 && py - ay >= 0 ? key(px - ax, py - ay) : 0;
      const first = one > 0 && (!(two > 0) || Math.abs(one - here) <= Math.abs(two - here));
      if (!first && !(two > 0)) return null;
      const s = first ? 1 : -1;
      const q = point(px + s * ax, py + s * ay, first ? one : two);
      return [(q[0] - p[0]) * s, (q[1] - p[1]) * s, (q[2] - p[2]) * s];
    };
    const a = beside(1, 0);
    const b = beside(0, 1);
    if (!a || !b) return -1;
    let nx = b[1] * a[2] - b[2] * a[1];
    let ny = b[2] * a[0] - b[0] * a[2];
    let nz = b[0] * a[1] - b[1] * a[0];
    const l = Math.hypot(nx, ny, nz);
    if (!(l > 0)) return -1;
    nx /= l;
    ny /= l;
    nz /= l;
    if (nx * (E[0] - p[0]) + ny * (E[1] - p[1]) + nz * (E[2] - p[2]) < 0 && !ortho) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const V = this.open;
    this.gather(p[0], p[1], p[2], nx, ny, nz, V);
    g.at.set([...p, nx, ny, nz, this.share(nx, ny, nz)], n * PLACE);
    for (let q = 0, o = n * SKY_PARTS; q < SKY_PARTS; q++) g.open[o + q] = V[q] * 255 + 0.5;
    g.state[n] = 1;
    return n;
  }

  /** How much of the light of the open sky arrives on a face (by brightness), from `open`. */
  private share(nx: number, ny: number, nz: number): number {
    const V = this.open;
    let some = 0;
    let all = 0;
    for (const i of this.used) {
      const c = nx * PARTS[i * 3] + ny * PARTS[i * 3 + 1] + nz * PARTS[i * 3 + 2];
      if (!(c > 0)) continue;
      const w = c * this.weight[i];
      all += w;
      some += w * V[i];
    }
    return all > 0 ? some / all : 1;
  }

  /** As `look`, for ribbons of hair: the grids of a picture find no even face in them. */
  amongHair(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    picture: SkyPlaces | null,
  ): void {
    this.beside(x, y, z, nx, ny, nz, picture, NEARBY_HAIR * this.coarse);
  }

  /**
   * Looks from the place (x, y, z) on a face with the unit normal n into the sky: `open` tells what it sees.
   * (px, py): the pixel of a picture that shows the place; −1 for what is blended over the picture.
   * `leaf`: in a crown, where faces look anywhere and the grids of a picture say nothing.
   */
  look(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    picture: SkyPlaces | null,
    px: number,
    py: number,
    leaf = false,
  ): void {
    const V = this.open;
    if (leaf) return this.within(x, y, z, picture);
    if (picture !== null && px >= 0) {
      const E = picture.view.eye;
      const P = picture.view.proj;
      const far = picture.view.ortho ? 1 : Math.sqrt((x - E[0]) ** 2 + (y - E[1]) ** 2 + (z - E[2]) ** 2);
      const pixel = (2 * far) / (P[5] * picture.height);
      for (let q = 0; q < picture.grids.length; q++) {
        const g = picture.grids[q];
        const i = (px / g.grid) | 0;
        const j = (py / g.grid) | 0;
        const fx = px / g.grid - i;
        const fy = py / g.grid - j;
        const off = pixel * g.grid * (q ? 1.5 : 0.5);
        let sum = 0;
        let lo = Infinity;
        let hi = -Infinity;
        for (let c = 0; c < 4; c++) {
          WHERE[c] = -1;
          const w = (c & 1 ? fx : 1 - fx) * (c & 2 ? fy : 1 - fy);
          if (!(w > 0)) continue;
          const n = this.place(picture, g, i + (c & 1), j + (c >> 1));
          if (n < 0) continue;
          const A = g.at;
          const o = n * PLACE;
          if (A[o + 3] * nx + A[o + 4] * ny + A[o + 5] * nz < (q ? 0.7 : 0.9)) continue;
          const d = (A[o] - x) * nx + (A[o + 1] - y) * ny + (A[o + 2] - z) * nz;
          if (d > off || d < -off) continue;
          WHERE[c] = n * SKY_PARTS;
          SHARE[c] = w;
          sum += w;
          const s = A[o + 6];
          if (s < lo) lo = s;
          if (s > hi) hi = s;
        }
        if (!(sum > (q ? 0.01 : 0.3)) || (q < GRIDS.length - 1 && hi - lo > AGREE)) continue;
        const k = 1 / (255 * sum);
        V.fill(0);
        for (let c = 0; c < 4; c++) {
          const o = WHERE[c];
          if (o < 0) continue;
          const w = SHARE[c] * k;
          const O = g.open;
          for (let p = 0; p < SKY_PARTS; p++) V[p] += O[o + p] * w;
        }
        return;
      }
    }
    this.beside(x, y, z, nx, ny, nz, picture, (px < 0 ? 4 : 1) * NEARBY * this.coarse);
  }

  /**
   * Where no grid fits (edges, nets, leaves, pictures without one): what was seen from a place nearer than about
   * three pixels on a face that looks the same way.
   */
  private beside(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    picture: SkyPlaces | null,
    apart: number,
  ): void {
    const V = this.open;
    const { eye: E, proj: P, ortho } = picture ? picture.view : this.camera;
    const ex = E[0] - x;
    const ey = E[1] - y;
    const ez = E[2] - z;
    const far = Math.sqrt(ex * ex + ey * ey + ez * ez);
    const facing = Math.abs(ex * nx + ey * ny + ez * nz) / (far || 1);
    const pixel = (2 * (ortho ? 1 : far)) / (P[5] * (picture ? picture.height : BLIND_HEIGHT));
    const level = Math.ceil(Math.log2((apart * pixel) / Math.sqrt(Math.max(0.05, facing)) + 1e-9));
    const k = 2 ** -level;
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);
    const side = ax > ay && ax > az ? (nx > 0 ? 0 : 1) : ay > az ? (ny > 0 ? 2 : 3) : nz > 0 ? 4 : 5;
    const m = 1 / Math.max(ax, ay, az);
    const a = Math.min(3, ((side < 2 ? ny : nx) * m + 1) * 2) | 0;
    const b = Math.min(3, ((side < 4 ? nz : ny) * m + 1) * 2) | 0;
    // (cells of the world; those with one number lie thousands of pixels apart)
    const cell =
      ((Math.floor(x * k) & 4095) * 4096 + (Math.floor(y * k) & 4095)) * 4096 + (Math.floor(z * k) & 4095);
    const key = (cell * 96 + side * 16 + a * 4 + b) * 32 + (level & 31);
    const has = this.seen.get(key);
    if (has !== undefined) {
      for (let i = 0; i < SKY_PARTS; i++) V[i] = has[i];
      return;
    }
    this.direct++;
    this.gather(x, y, z, nx, ny, nz, V);
    this.seen.set(key, Float32Array.from(V));
  }

  /**
   * What the middle of a small piece of a crown sees of the sky, on all sides: every leaf in it takes of that what
   * lies before its own face. So it does not matter which pixel asks first, and leaves that move do not flicker.
   */
  private within(x: number, y: number, z: number, picture: SkyPlaces | null): void {
    const V = this.open;
    const { eye: E, proj: P, ortho } = picture ? picture.view : this.camera;
    const far = ortho ? 1 : Math.hypot(E[0] - x, E[1] - y, E[2] - z);
    const pixel = (2 * far) / (P[5] * (picture ? picture.height : BLIND_HEIGHT));
    const level = Math.ceil(Math.log2(NEARBY_LEAVES * this.coarse * pixel + 1e-9));
    const k = 2 ** -level;
    const i = Math.floor(x * k);
    const j = Math.floor(y * k);
    const l = Math.floor(z * k);
    const key = -1 - ((((i & 4095) * 4096 + (j & 4095)) * 4096 + (l & 4095)) * 32 + (level & 31));
    const has = this.seen.get(key);
    if (has !== undefined) {
      for (let q = 0; q < SKY_PARTS; q++) V[q] = has[q];
      return;
    }
    this.direct++;
    this.gather((i + 0.5) / k, (j + 0.5) / k, (l + 0.5) / k, 0, 0, 0, V);
    this.seen.set(key, Float32Array.from(V));
  }

  /** The share of each colour of the sky's light that arrives on a face, by what `look` has seen. */
  light(nx: number, ny: number, nz: number, out: Float64Array): void {
    const V = this.open;
    const L = this.parts;
    let r = 0;
    let g = 0;
    let b = 0;
    let ar = 1e-9;
    let ag = 1e-9;
    let ab = 1e-9;
    for (let i = 0, o = 0; i < SKY_PARTS; i++, o += 3) {
      const c = nx * PARTS[o] + ny * PARTS[o + 1] + nz * PARTS[o + 2];
      if (!(c > 0)) continue;
      const cr = c * L[o];
      const cg = c * L[o + 1];
      const cb = c * L[o + 2];
      ar += cr;
      ag += cg;
      ab += cb;
      const v = V[i];
      r += cr * v;
      g += cg * v;
      b += cb * v;
    }
    out[0] = this.taken((r + 1e-9) / ar, this.colour[0]);
    out[1] = this.taken((g + 1e-9) / ag, this.colour[1]);
    out[2] = this.taken((b + 1e-9) / ab, this.colour[2]);
  }

  /**
   * What is in the way gives back some light itself, which it got from what lies under the same sky: the
   * underside of a table from the floor.
   */
  private taken(share: number, colour: number): number {
    return 1 - this.amount * (1 - share) * (1 - share * colour * colour);
  }

  /** Mirrors show what is seen from this place: `towards` tells how much less of the sky another one sees. */
  mirroredFrom(x: number, y: number, z: number): void {
    this.gather(x, y, z, 0, 0, 0, this.open);
    this.from = Float64Array.from(this.open);
  }

  /** The share of the sky's light that a face with the normal n gets out of a direction (unit), by roughness. */
  towards(nx: number, ny: number, nz: number, dx: number, dy: number, dz: number, roughness: number): number {
    const V = this.open;
    const F = this.from;
    let some = 0;
    let all = 1e-9;
    let wideSome = 0;
    let wideAll = 1e-9;
    let whole = 1e-9;
    let wideWhole = 1e-9;
    for (const i of this.used) {
      const c = dx * PARTS[i * 3] + dy * PARTS[i * 3 + 1] + dz * PARTS[i * 3 + 2];
      // (what lies behind the face is hidden by nothing but the thing itself)
      if (!(c > 0) || nx * PARTS[i * 3] + ny * PARTS[i * 3 + 1] + nz * PARTS[i * 3 + 2] <= 0) continue;
      const w = this.weight[i];
      const f = F === null ? 1 : F[i];
      const c2 = c * c * w;
      wideWhole += c2;
      wideAll += c2 * f;
      wideSome += c2 * V[i];
      let c16 = c * c;
      c16 *= c16;
      c16 *= c16;
      c16 *= c16 * w;
      whole += c16;
      all += c16 * f;
      some += c16 * V[i];
    }
    const t = roughness < 0.3 ? 0 : roughness > 0.8 ? 1 : (roughness - 0.3) * 2;
    // (where the mirrors see no sky either, what they show is no light of the sky)
    const e = F === null ? 1e-9 : 0.1 * whole;
    const f = F === null ? 1e-9 : 0.1 * wideWhole;
    const s = ((some + e) / (all + e)) * (1 - t) + ((wideSome + f) / (wideAll + f)) * t;
    return s >= 1 ? 1 : 1 - this.amount * (1 - s);
  }
}

const WHERE = new Int32Array(4);
const SHARE = new Float64Array(4);

function partAt(
  m: SkyMap,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  dx: number,
  dy: number,
  dz: number,
  facing: number,
  soft: number,
): number {
  const v = partFrom(m, x, y, z, nx, ny, nz, dx, dy, dz, facing, soft, LIFT);
  if (!(v > 0 && v < 1) || (nx === 0 && ny === 0 && nz === 0)) return v;
  const w = partFrom(m, x, y, z, nx, ny, nz, dx, dy, dz, facing, soft, LIFT_MORE);
  return w < v ? w : v;
}

function partFrom(
  m: SkyMap,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  dx: number,
  dy: number,
  dz: number,
  facing: number,
  soft: number,
  texels: number,
): number {
  const lift = texels / m.scale;
  const px = x + nx * lift;
  const py = y + ny * lift;
  const pz = z + nz * lift;
  const u = px * m.ux + py * m.uy + pz * m.uz + m.uo;
  const v = px * m.vx + py * m.vy + pz * m.vz + m.vo;
  // (the rays run along −d; on the plane of the face the depth changes by this much a texel)
  const here = px * dx + py * dy + pz * dz + BIAS / m.scale;
  const s2 = m.scale * m.scale;
  const c = facing > MIN_FACING ? facing : MIN_FACING;
  const gu = -(nx * m.ux + ny * m.uy + nz * m.uz) / (c * s2);
  const gv = -(nx * m.vx + ny * m.vy + nz * m.vz) / (c * s2);
  return openPart(m, u, v, here, gu, gv, soft);
}
