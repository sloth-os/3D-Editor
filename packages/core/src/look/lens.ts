/*
 * What a lens does to the shape of the picture: distortion and colour fringes (the picture is sampled
 * anew), and the darkening towards the corners. Distances are measured in half diagonals, 1 being the
 * corners, so every size of the picture gets the same.
 */

/** The bending of a picture: `barrel` and `pincushion` are the coefficients of the square of the distance. */
export interface LensPlan {
  /** Above 0: barrel; the corners stay where they are and the middle grows. */
  barrel: number;
  /** Above 0: pincushion; the middle stays and the corners grow. */
  pincushion: number;
  /** Distance, at the corners and as a share of the half diagonal, between the red and the blue picture. */
  fringe: number;
}

export function planLens(look: { distortion: number; aberration: number }): LensPlan | null {
  if (!look.distortion && !look.aberration) return null;
  return {
    barrel: look.distortion > 0 ? look.distortion * 0.25 : 0,
    pincushion: look.distortion < 0 ? look.distortion * -0.2 : 0,
    fringe: look.aberration * 0.008,
  };
}

/** Where in the spectrum, from blue (0) to red (1), each channel lies on average. */
const RED_AT = 5 / 6;
const GREEN_AT = 1 / 2;
const BLUE_AT = 1 / 6;

/**
 * Channels `first` … `last` of a picture (four floats a pixel) at a position in pixels, pixel centres on
 * whole numbers, into `out` from `o` on: bicubic (Catmull-Rom), held between the four pixels around the
 * position so that a lamp gets no dark ring.
 */
function sampleCubic(
  src: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number,
  first: number,
  last: number,
  out: Float32Array,
  o: number,
): void {
  const fx = x <= 0 ? 0 : x >= width - 1 ? width - 1 : x;
  const fy = y <= 0 ? 0 : y >= height - 1 ? height - 1 : y;
  const x1 = fx | 0;
  const y1 = fy | 0;
  const t = fx - x1;
  const u = fy - y1;
  const a0 = ((-0.5 * t + 1) * t - 0.5) * t;
  const a1 = (1.5 * t - 2.5) * t * t + 1;
  const a2 = ((-1.5 * t + 2) * t + 0.5) * t;
  const a3 = (0.5 * t - 0.5) * t * t;
  const b0 = ((-0.5 * u + 1) * u - 0.5) * u;
  const b1 = (1.5 * u - 2.5) * u * u + 1;
  const b2 = ((-1.5 * u + 2) * u + 0.5) * u;
  const b3 = (0.5 * u - 0.5) * u * u;
  const c1 = x1 * 4;
  const c2 = x1 + 1 < width ? c1 + 4 : c1;
  const c0 = x1 > 0 ? c1 - 4 : c1;
  const c3 = x1 + 2 < width ? c2 + 4 : c2;
  const row = width * 4;
  const r1 = y1 * row;
  const r2 = y1 + 1 < height ? r1 + row : r1;
  const r0 = y1 > 0 ? r1 - row : r1;
  const r3 = y1 + 2 < height ? r2 + row : r2;
  for (let k = first; k <= last; k++) {
    const p = src[r1 + c1 + k];
    const q = src[r1 + c2 + k];
    const r = src[r2 + c1 + k];
    const s = src[r2 + c2 + k];
    const v =
      b0 * (a0 * src[r0 + c0 + k] + a1 * src[r0 + c1 + k] + a2 * src[r0 + c2 + k] + a3 * src[r0 + c3 + k]) +
      b1 * (a0 * src[r1 + c0 + k] + a1 * p + a2 * q + a3 * src[r1 + c3 + k]) +
      b2 * (a0 * src[r2 + c0 + k] + a1 * r + a2 * s + a3 * src[r2 + c3 + k]) +
      b3 * (a0 * src[r3 + c0 + k] + a1 * src[r3 + c1 + k] + a2 * src[r3 + c2 + k] + a3 * src[r3 + c3 + k]);
    const lo = Math.min(p < q ? p : q, r < s ? r : s);
    const hi = Math.max(p > q ? p : q, r > s ? r : s);
    out[o + k] = v < lo ? lo : v > hi ? hi : v;
  }
}

/** Draws `src` (four floats a pixel) into `out` through a lens. */
export function applyLens(
  src: Float32Array,
  width: number,
  height: number,
  plan: LensPlan,
  out: Float32Array,
): void {
  const { barrel, pincushion, fringe } = plan;
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const radius = Math.sqrt(width * width + height * height) / 2;
  const inner = 1 / (1 + barrel);
  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const r2 = (dx * dx + dy * dy) / (radius * radius);
      const o = (y * width + x) * 4;
      // every colour is drawn from inside the frame, so the borders stay filled
      const scale = (1 + barrel * r2) * inner * (1 - pincushion * r2);
      const spread = fringe * r2;
      const pixels = spread * Math.sqrt(r2) * radius;
      if (pixels < 0.05) {
        sampleCubic(src, width, height, cx + dx * scale, cy + dy * scale, 0, 3, out, o);
        continue;
      }
      if (pixels <= 1.5) {
        let s = scale * (1 - spread * RED_AT);
        sampleCubic(src, width, height, cx + dx * s, cy + dy * s, 0, 0, out, o);
        s = scale * (1 - spread * GREEN_AT);
        sampleCubic(src, width, height, cx + dx * s, cy + dy * s, 1, 1, out, o);
        s = scale * (1 - spread * BLUE_AT);
        sampleCubic(src, width, height, cx + dx * s, cy + dy * s, 2, 3, out, o);
        continue;
      }
      // a wide fringe is a smear of colours, not three pictures
      const n = Math.min(12, Math.ceil(pixels) + 1);
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let wr = 0;
      let wg = 0;
      let wb = 0;
      for (let i = 0; i < n; i++) {
        const q = (i + 0.5) / n;
        const s = scale * (1 - spread * q);
        const sx = cx + dx * s;
        const sy = cy + dy * s;
        const x0 = sx | 0;
        const y0 = sy | 0;
        const fx = sx - x0;
        const fy = sy - y0;
        const p = (y0 * width + x0) * 4;
        const px = x0 + 1 < width ? 4 : 0;
        const py = y0 + 1 < height ? width * 4 : 0;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;
        const red = q > 0.5 ? 2 * q - 1 : 0;
        const blue = q < 0.5 ? 1 - 2 * q : 0;
        const green = 1 - red - blue;
        if (red > 0)
          r += red * (w00 * src[p] + w10 * src[p + px] + w01 * src[p + py] + w11 * src[p + px + py]);
        if (blue > 0)
          b +=
            blue *
            (w00 * src[p + 2] + w10 * src[p + px + 2] + w01 * src[p + py + 2] + w11 * src[p + px + py + 2]);
        g +=
          green *
          (w00 * src[p + 1] + w10 * src[p + px + 1] + w01 * src[p + py + 1] + w11 * src[p + px + py + 1]);
        a +=
          green *
          (w00 * src[p + 3] + w10 * src[p + px + 3] + w01 * src[p + py + 3] + w11 * src[p + px + py + 3]);
        wr += red;
        wg += green;
        wb += blue;
      }
      out[o] = r / wr;
      out[o + 1] = g / wg;
      out[o + 2] = b / wb;
      out[o + 3] = a / wg;
    }
  }
}

const VIGNETTE_STEPS = 512;
/** Stops the corners lose at a vignette of 1. */
const VIGNETTE_STOPS = 3;

/**
 * Brightness factor of a vignette by the square of the distance from the middle (0…1 over
 * `VIGNETTE_STEPS` steps), null for none.
 */
export function vignetteTable(look: { vignette: number; vignette_softness: number }): Float32Array | null {
  if (!(look.vignette > 0)) return null;
  const start = 0.8 * (1 - look.vignette_softness);
  const out = new Float32Array(VIGNETTE_STEPS + 2);
  for (let i = 0; i < out.length; i++) {
    const t = Math.max(0, Math.min(1, (Math.sqrt(i / VIGNETTE_STEPS) - start) / (1 - start)));
    out[i] = Math.pow(2, -VIGNETTE_STOPS * look.vignette * t * t * (3 - 2 * t));
  }
  return out;
}

/** Darkens a picture (four floats a pixel, the fourth left alone) towards its corners, in place. */
export function applyVignette(film: Float32Array, width: number, height: number, table: Float32Array): void {
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const k = (4 * VIGNETTE_STEPS) / (width * width + height * height);
  for (let y = 0, p = 0; y < height; y++) {
    const dy = (y - cy) * (y - cy);
    for (let x = 0; x < width; x++, p += 4) {
      const t = ((x - cx) * (x - cx) + dy) * k;
      const i = t | 0;
      const f = table[i] + (table[i + 1] - table[i]) * (t - i);
      film[p] *= f;
      film[p + 1] *= f;
      film[p + 2] *= f;
    }
  }
}
