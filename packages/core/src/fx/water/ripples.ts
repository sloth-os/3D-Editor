import { hash01, streamKey } from '../../instancing/random';
import { GRAVITY, SHORTEST } from './waves';

/*
 * The small waves of a water, from about a metre down to a few centimetres: slopes on a tile that repeats,
 * drawn as light and shade only. Every wave of the tile runs at its own speed, so it never repeats in time.
 * The tile has smaller and smaller copies of itself (each half the size), with the mean square of the
 * slopes they lost: far away the ripples are not seen, but the water glitters more widely.
 */

/** Points along a side of the tile (a power of two). */
export const RIPPLE_TILE = 256;
/** Metres along a side of the tile. */
export const RIPPLE_METRES = 5.6;

export interface RippleTile {
  /** Levels: slopes in x and y, and the variance of the slopes the level lost; `size` points a side. */
  levels: { size: number; slopes: Float32Array; lost: Float32Array }[];
}

interface Spectrum {
  re: Float64Array;
  im: Float64Array;
  omega: Float64Array;
}

const spectra = new Map<string, Spectrum>();

function spectrum(seed: number, heading: number): Spectrum {
  const id = `${seed}|${heading.toFixed(3)}`;
  const known = spectra.get(id);
  if (known) return known;
  const n = RIPPLE_TILE;
  const key = streamKey(seed, 0x51b7);
  const s: Spectrum = {
    re: new Float64Array(n * n),
    im: new Float64Array(n * n),
    omega: new Float64Array(n * n),
  };
  const wx = Math.cos(heading);
  const wy = Math.sin(heading);
  let sum = 0;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const mx = i <= n / 2 ? i : i - n;
      const my = j <= n / 2 ? j : j - n;
      if (!mx && !my) continue;
      const k = (2 * Math.PI * Math.hypot(mx, my)) / RIPPLE_METRES;
      const length = (2 * Math.PI) / k;
      if (length > SHORTEST * 1.1 || length < 0.055) continue;
      const along = (mx * wx + my * wy) / Math.hypot(mx, my);
      // waves against the wind are weak
      const way = along > 0 ? 0.25 + 0.75 * along * along : 0.06;
      // slope power per wave: even over the octaves, the smallest fade
      const power = (way * Math.exp(-((0.09 / length) ** 2))) / (k * k);
      const c = j * n + i;
      const r = Math.sqrt(-2 * Math.log(1 - 0.999999 * hash01(key, c, 0)));
      const a = 2 * Math.PI * hash01(key, c, 1);
      const h = Math.sqrt(power);
      s.re[c] = r * Math.cos(a) * h;
      s.im[c] = r * Math.sin(a) * h;
      // (surface tension quickens the smallest)
      s.omega[c] = Math.sqrt(GRAVITY * k * (1 + (k / 370) ** 2));
      sum += s.re[c] ** 2 + s.im[c] ** 2;
    }
  // mean square of the slope: 1 (each wave counts for the two directions together)
  const scale = Math.sqrt(2 / sum);
  for (let c = 0; c < n * n; c++) {
    s.re[c] *= scale;
    s.im[c] *= scale;
  }
  if (spectra.size >= 6) spectra.delete(spectra.keys().next().value!);
  spectra.set(id, s);
  return s;
}

const tiles = new Map<string, RippleTile>();

/** The ripples at a time (seconds); mean square of the slope 1. */
export function rippleTile(seed: number, heading: number, seconds: number): RippleTile {
  const id = `${seed}|${heading.toFixed(3)}|${seconds.toFixed(4)}`;
  const known = tiles.get(id);
  if (known) return known;
  const n = RIPPLE_TILE;
  const s = spectrum(seed, heading);
  // The surface is the real part of Σ h·exp(i(k·x − ωt)); its slopes are the real parts of Σ i·kx·h·…: both
  // come out of one transform as real and imaginary part, made of the halves of the waves k and −k.
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const c = j * n + i;
      if (!s.omega[c]) continue;
      const mx = i <= n / 2 ? i : i - n;
      const my = j <= n / 2 ? j : j - n;
      const l = Math.hypot(mx, my);
      const ux = mx / l;
      const uy = my / l;
      const a = -s.omega[c] * seconds;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // i·(h·e^{-iωt})
      const qr = -(s.re[c] * sa + s.im[c] * ca);
      const qi = s.re[c] * ca - s.im[c] * sa;
      // half of it at k, the conjugate half at −k; slope x as the real, slope y as the imaginary part
      const m = ((n - j) % n) * n + ((n - i) % n);
      const hr = qr / 2;
      const hi = qi / 2;
      re[c] += ux * hr - uy * hi;
      im[c] += ux * hi + uy * hr;
      re[m] += ux * hr + uy * hi;
      im[m] += -ux * hi + uy * hr;
    }
  transform(re, im, n);
  const first = { size: n, slopes: new Float32Array(n * n * 2), lost: new Float32Array(n * n) };
  for (let c = 0; c < n * n; c++) {
    first.slopes[c * 2] = re[c];
    first.slopes[c * 2 + 1] = im[c];
  }
  const tile: RippleTile = { levels: [first] };
  for (let size = n / 2; size >= 1; size /= 2) {
    const up = tile.levels[tile.levels.length - 1];
    const slopes = new Float32Array(size * size * 2);
    const lost = new Float32Array(size * size);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        let sx = 0;
        let sy = 0;
        let sq = 0;
        let old = 0;
        for (let q = 0; q < 4; q++) {
          const c = (y * 2 + (q >> 1)) * up.size + x * 2 + (q & 1);
          const a = up.slopes[c * 2];
          const b = up.slopes[c * 2 + 1];
          sx += a / 4;
          sy += b / 4;
          sq += (a * a + b * b) / 4;
          old += up.lost[c] / 4;
        }
        const c = y * size + x;
        slopes[c * 2] = sx;
        slopes[c * 2 + 1] = sy;
        lost[c] = old + Math.max(0, sq - sx * sx - sy * sy);
      }
    tile.levels.push({ size, slopes, lost });
  }
  if (tiles.size >= 3) tiles.delete(tiles.keys().next().value!);
  tiles.set(id, tile);
  return tile;
}

/** Inverse Fourier transform of an n × n field in place (sum over the waves, no scaling). */
function transform(re: Float64Array, im: Float64Array, n: number): void {
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  const bits = Math.log2(n);
  const swap = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    swap[i] = r;
  }
  const line = (start: number, step: number) => {
    for (let i = 0; i < n; i++) {
      const j = swap[i];
      if (j <= i) continue;
      const a = start + i * step;
      const b = start + j * step;
      let t = re[a];
      re[a] = re[b];
      re[b] = t;
      t = im[a];
      im[a] = im[b];
      im[b] = t;
    }
    for (let half = 1; half < n; half *= 2) {
      const turn = n / (2 * half);
      for (let i = 0; i < n; i += 2 * half)
        for (let k = 0; k < half; k++) {
          const a = start + (i + k) * step;
          const b = start + (i + k + half) * step;
          const c = cos[k * turn];
          const s = sin[k * turn];
          const xr = re[b] * c - im[b] * s;
          const xi = re[b] * s + im[b] * c;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
    }
  };
  for (let y = 0; y < n; y++) line(y * n, 1);
  for (let x = 0; x < n; x++) line(x, n);
}

const S = new Float64Array(3);

/** Slopes of the ripples at (x, y) metres for a view of `size` metres per pixel: x, y, lost variance. */
export function rippleAt(tile: RippleTile, x: number, y: number, size: number): Float64Array {
  const step = RIPPLE_METRES / RIPPLE_TILE;
  const l = size <= step ? 0 : Math.log2(size / step);
  const last = tile.levels.length - 1;
  const lo = Math.min(last, Math.floor(l));
  const f = Math.min(1, l - lo);
  let sx = 0;
  let sy = 0;
  let sq = 0;
  for (let q = 0; q < 2; q++) {
    const share = q ? f : 1 - f;
    if (share <= 0 || lo + q > last) continue;
    const { size: n, slopes, lost } = tile.levels[lo + q];
    const u = (x / RIPPLE_METRES) * n - 0.5;
    const v = (y / RIPPLE_METRES) * n - 0.5;
    const iu = Math.floor(u);
    const iv = Math.floor(v);
    const fu = u - iu;
    const fv = v - iv;
    const m = n - 1;
    const x0 = iu & m;
    const x1 = (iu + 1) & m;
    const y0 = (iv & m) * n;
    const y1 = ((iv + 1) & m) * n;
    const a = (1 - fu) * (1 - fv) * share;
    const b = fu * (1 - fv) * share;
    const c = (1 - fu) * fv * share;
    const d = fu * fv * share;
    sx +=
      a * slopes[(y0 + x0) * 2] +
      b * slopes[(y0 + x1) * 2] +
      c * slopes[(y1 + x0) * 2] +
      d * slopes[(y1 + x1) * 2];
    sy +=
      a * slopes[(y0 + x0) * 2 + 1] +
      b * slopes[(y0 + x1) * 2 + 1] +
      c * slopes[(y1 + x0) * 2 + 1] +
      d * slopes[(y1 + x1) * 2 + 1];
    sq += a * lost[y0 + x0] + b * lost[y0 + x1] + c * lost[y1 + x0] + d * lost[y1 + x1];
  }
  S[0] = sx;
  S[1] = sy;
  S[2] = sq;
  return S;
}
