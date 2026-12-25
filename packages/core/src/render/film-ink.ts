import { pooledFloat32 } from './buffers';
import type { RenderView } from './view';

/*
 * Ink lines of a drawn look, over the solid surfaces of a picture: round every shape where it stands
 * before something farther away, and weaker ones inside it, at folds, creases and where one material ends
 * on another.
 *
 * Lines are found between neighbouring samples, by which thing and material they show and how far away it
 * is. The distance key (1 / depth) runs evenly over a flat face however it lies, so a floor seen at a low
 * angle draws nothing: only a break in that run is an edge. The lines are then laid over the samples as
 * round pen strokes, before the picture is resolved, so that they are as smooth as its other edges, and the
 * blur of the camera, smoke and glass treat them like the things they belong to.
 *
 * A drawing leaves things out: lines get thinner with the distance, and where they would lie side by side
 * (leaves, grass far away) they fade.
 */

export interface InkLines {
  /** Width in pixels of a picture 1080 lines high. */
  width: number;
  color: readonly [number, number, number];
  /** Strength of the lines inside a shape (0…1). */
  inner: number;
}

export interface InkedScene {
  /** Samples across and down, and samples per pixel side. */
  width: number;
  height: number;
  block: number;
  color: Float32Array;
  cov: Float32Array;
  /** Distance keys of the samples (0: nothing). */
  depth: Float32Array;
  /** What each sample shows: number of the thing × 256 + number of the material; 0: nothing. */
  part: Uint32Array;
  /** Normals of the output pixels. */
  normal: Float32Array;
  /** Things (by number) without lines inside (1), and without any (2). */
  quiet: Uint8Array;
  view: RenderView;
  /** Share of a surface at a depth (metres) that the mist leaves to be seen. */
  clear: ((depth: number) => number) | null;
}

/** Breaks in depth, in pixels (at 1080 lines) of their distance: where a line begins, and where it is full. */
const STEP = 7;
const FULL = 45;
/** Cosines of the angle between two faces at which a crease begins to show, and shows fully. */
const FOLD = 0.8;
const SHARP = 0.35;
/** Pixels of a side of the squares in which lines are counted, and the shares that begin and end their fading. */
/**
 * Strength of a line at a groove or ridge one sample wide, inside a thing: which rows of samples such a thing
 * meets is chance, and a full line would be broken into dashes that wander when the camera moves.
 */
const NARROW = 0.2;
const SQUARE = 16;
const DENSE = 0.16;
const FULLY_DENSE = 0.5;
/** Share of the picture's height one metre takes where lines are as wide as asked. */
const NEAR = 0.3;
const THINNEST = 0.3;

const smooth = (a: number, b: number, x: number): number => {
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
  return t * t * (3 - 2 * t);
};

/** Bytes `drawInk` works with, beside the numbers of what the samples show. */
export const inkBytes = (width: number, height: number, block: number): number =>
  width * height * block * block * 8;

/** Draws the lines into the colour and coverage of the samples. */
export function drawInk(s: InkedScene, ink: InkLines): void {
  const { width: W, height: H, block: k, depth, part, color, cov, view, quiet } = s;
  const outH = H / k;
  /** Size of a pixel at 1080 lines at distance 1 (metres). */
  const pixel = 2 / (view.proj[5] * 1080);
  // the keys of an orthographic view are shares of its depth, not 1 / depth
  const deep = view.ortho ? (view.far - view.near) / 2 : 0;
  /** Strength of the edge that begins right of and below each sample, the stronger of the two. */
  const edges = pooledFloat32('ink:edges', W * H);
  const line = pooledFloat32('ink:line', W * H);
  const inner = Math.min(1, Math.max(0, ink.inner));

  /** Whether the surface before p goes on right behind q, or the one behind q lay right before p. */
  const narrow = (p: number, q: number, d: number, before: boolean, after: boolean): boolean => {
    const thing = part[p] >>> 8;
    const most = STEP * pixel * Math.max(depth[p], depth[q]);
    return (
      (after && part[q + d] >>> 8 === thing && Math.abs(depth[q + d] - depth[p]) < most) ||
      (before && part[p - d] >>> 8 === thing && Math.abs(depth[p - d] - depth[q]) < most)
    );
  };

  /** Strength of the edge between samples p and q, a step `d` apart. */
  const between = (p: number, q: number, d: number, before: boolean, after: boolean): number => {
    const a = part[p];
    const b = part[q];
    if (a === 0 && b === 0) return 0;
    const na = quiet[a >>> 8];
    const nb = quiet[b >>> 8];
    if (na === 2 || nb === 2) return 0;
    if (a === 0 || b === 0) return na === 1 || nb === 1 ? 0 : 1;
    const ka = depth[p];
    const kb = depth[q];
    const step = kb - ka;
    // against the run on either side
    let off = Infinity;
    if (before && part[p - d] === a) off = Math.abs(step - (ka - depth[p - d]));
    if (after && part[q + d] === b) off = Math.min(off, Math.abs(step - (depth[q + d] - kb)));
    if (off === Infinity) off = Math.abs(step);
    const far = deep > 0 ? (off * deep) / (pixel * 1080 * 0.5) / 540 : off / Math.max(ka, kb) / pixel;
    const same = a >>> 8 === b >>> 8;
    if (same && na === 1) return 0;
    const jump = far > STEP ? smooth(STEP, FULL, far) : 0;
    if (jump > 0) {
      const line = inner + (1 - inner) * jump * (same ? jump : 1);
      return same && narrow(p, q, d, before, after) ? line * NARROW : line;
    }
    return a === b || (a & 255) === (b & 255) ? 0 : inner * (same ? 0.6 : 0.8);
  };

  for (let y = 0; y < H; y++)
    for (let x = 0, p = y * W; x < W; x++, p++) {
      // (most samples show what their neighbours show, and lie as they lie)
      let e = 0;
      if (x + 1 < W) e = between(p, p + 1, 1, x > 0, x + 2 < W);
      if (y + 1 < H) {
        const v = between(p, p + W, W, y > 0, y + 2 < H);
        if (v > e) e = v;
      }
      edges[p] = e;
    }
  if (inner > 0) creases(s, edges, inner);

  // where lines lie side by side
  const size = SQUARE * k;
  const across = Math.ceil(W / size);
  const down = Math.ceil(H / size);
  const dense = new Float32Array(across * down);
  for (let p = 0, y = 0; y < H; y++)
    for (let x = 0; x < W; x++, p++) if (edges[p] > 0) dense[((y / size) | 0) * across + ((x / size) | 0)]++;
  const most = 1 / (size * size);
  /** Share of a line that is drawn at a sample, by how many there are around. */
  const room = (x: number, y: number): number => {
    const u = Math.min(across - 1, Math.max(0, x / size - 0.5));
    const v = Math.min(down - 1, Math.max(0, y / size - 0.5));
    const i = Math.min(across - 1, Math.floor(u));
    const j = Math.min(down - 1, Math.floor(v));
    const i1 = Math.min(across - 1, i + 1);
    const j1 = Math.min(down - 1, j + 1);
    const [fu, fv] = [u - i, v - j];
    const d =
      (dense[j * across + i] * (1 - fu) + dense[j * across + i1] * fu) * (1 - fv) +
      (dense[j1 * across + i] * (1 - fu) + dense[j1 * across + i1] * fu) * fv;
    return 1 - 0.85 * smooth((DENSE * 2) / k, (FULLY_DENSE * 2) / k, d * most);
  };

  const full = (ink.width * outH * k) / 1080 / 2;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      let e = edges[p];
      if (!(e > 0)) continue;
      // the nearer side gives the line its width
      let key = depth[p];
      if (x + 1 < W && depth[p + 1] > key) key = depth[p + 1];
      if (y + 1 < H && depth[p + W] > key) key = depth[p + W];
      let metre = view.proj[5] / 2;
      if (!view.ortho) metre *= key;
      const size = Math.min(1, Math.max(THINNEST, Math.sqrt(metre / NEAR)));
      if (s.clear) e *= s.clear(view.ortho ? 0 : 1 / key);
      e *= room(x, y);
      let radius = full * size;
      if (radius < 0.6) {
        // (thinner than a sample: paler instead)
        e *= radius / 0.6;
        radius = 0.6;
      }
      const reach = Math.ceil(radius + 0.5);
      const x0 = Math.max(0, x - reach + 1);
      const x1 = Math.min(W - 1, x + reach);
      const y1 = Math.min(H - 1, y + reach);
      for (let j = Math.max(0, y - reach + 1); j <= y1; j++) {
        const dy = j - y - 0.25;
        for (let i = x0, q = j * W + x0; i <= x1; i++, q++) {
          const dx = i - x - 0.25;
          const c = radius + 0.5 - Math.sqrt(dx * dx + dy * dy);
          if (c <= 0) continue;
          const a = c < 1 ? c * e : e;
          if (a > line[q]) line[q] = a;
        }
      }
    }
  const [r, g, b] = ink.color;
  // dark ink darkens: over the night it is not a pale line (chalk, a bright colour, covers what is there)
  const dark = r + g + b < 1.2;
  for (let p = 0; p < line.length; p++) {
    const a = line[p];
    if (!(a > 0)) continue;
    const keep = 1 - a;
    const most = dark && cov[p] > 0.5 ? 0.5 : Infinity;
    color[p * 3] = color[p * 3] * keep + least(r, most, color[p * 3]) * a;
    color[p * 3 + 1] = color[p * 3 + 1] * keep + least(g, most, color[p * 3 + 1]) * a;
    color[p * 3 + 2] = color[p * 3 + 2] * keep + least(b, most, color[p * 3 + 2]) * a;
    cov[p] = cov[p] * keep + a;
  }
}

/** A colour, but no more than a share of what is there (all of it: no such limit). */
const least = (ink: number, share: number, there: number): number =>
  share < Infinity && share * there < ink ? share * there : ink;

/** Adds the folds of a surface, by the normals of the pixels, to the edges of the samples. */
function creases(s: InkedScene, edges: Float32Array, inner: number): void {
  const { width: W, height: H, block: k, part, normal, quiet } = s;
  const w = W / k;
  const h = H / k;
  const mid = k >> 1;
  const even = (p: number, q: number): boolean =>
    normal[p * 3] * normal[q * 3] +
      normal[p * 3 + 1] * normal[q * 3 + 1] +
      normal[p * 3 + 2] * normal[q * 3 + 2] >
    0.95;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const at = (y * k + mid) * W + x * k + mid;
      const thing = part[at] >>> 8;
      if (thing === 0 || quiet[thing] > 0) continue;
      for (let turn = 0; turn < 2; turn++) {
        if (turn ? y + 1 >= h : x + 1 >= w) continue;
        const q = turn ? p + w : p + 1;
        if (part[at + (turn ? k * W : k)] >>> 8 !== thing) continue;
        const c =
          normal[p * 3] * normal[q * 3] +
          normal[p * 3 + 1] * normal[q * 3 + 1] +
          normal[p * 3 + 2] * normal[q * 3 + 2];
        if (c >= FOLD) continue;
        let e = inner * (1 - smooth(SHARP, FOLD, c));
        // (a fold back to where the surface was, a pixel on: see NARROW)
        const step = q - p;
        const more = turn ? y + 2 < h : x + 2 < w;
        const less = turn ? y > 0 : x > 0;
        if ((more && even(p, q + step)) || (less && even(p - step, q))) e *= NARROW;
        // along the border of the two pixels
        let o = turn ? ((y + 1) * k - 1) * W + x * k : y * k * W + (x + 1) * k - 1;
        for (let i = 0; i < k; i++, o += turn ? 1 : W) if (e > edges[o]) edges[o] = e;
      }
    }
}
