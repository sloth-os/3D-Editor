/*
 * Outlines to pixels: how much of each pixel a closed outline covers, exactly, from its edges. The
 * signed area every edge leaves to its right is added up along each row, so there are no samples and
 * no steps: thin strokes and slow moves stay even. Only + − × ÷ and square roots are used, so every
 * machine gives the same bytes.
 */

/** A mask of coverage: `data` is `w` × `h` bytes, its first pixel is pixel (x, y) of the picture. */
export interface Mask {
  x: number;
  y: number;
  w: number;
  h: number;
  data: Uint8Array;
}

export function emptyMask(x: number, y: number, w: number, h: number): Mask {
  return {
    x,
    y,
    w: Math.max(0, w),
    h: Math.max(0, h),
    data: new Uint8Array(Math.max(0, w) * Math.max(0, h)),
  };
}

let area = new Float32Array(0);

/** Adds one edge to the areas (x to the right, y down, in pixels of the buffer `w` × `h`). */
function edge(a: Float32Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number): void {
  if (y0 === y1) return;
  let dir = 1;
  if (y0 > y1) {
    dir = -1;
    [x0, y0, x1, y1] = [x1, y1, x0, y0];
  }
  if (y1 <= 0 || y0 >= h) return;
  const dxdy = (x1 - x0) / (y1 - y0);
  let x = x0;
  if (y0 < 0) {
    x -= y0 * dxdy;
    y0 = 0;
  }
  const last = Math.min(h, Math.ceil(y1));
  for (let yi = Math.floor(y0); yi < last; yi++) {
    const row = yi * (w + 2);
    const top = Math.max(yi, y0);
    const dy = Math.min(yi + 1, y1) - top;
    if (dy <= 0) continue;
    const next = x + dxdy * dy;
    const d = dy * dir;
    // what lies left of the buffer still covers all of the row, what lies right of it nothing
    const l = Math.min(w, Math.max(0, x < next ? x : next));
    const r = Math.min(w, Math.max(0, x < next ? next : x));
    x = next;
    const li = Math.floor(l);
    const ri = Math.ceil(r);
    if (ri <= li + 1) {
      const mid = 0.5 * (l + r) - li;
      a[row + li] += d - d * mid;
      a[row + li + 1] += d * mid;
      continue;
    }
    const s = 1 / (r - l);
    const lf = l - li;
    const a0 = 0.5 * s * (1 - lf) * (1 - lf);
    const rf = r - ri + 1;
    const am = 0.5 * s * rf * rf;
    a[row + li] += d * a0;
    if (ri === li + 2) a[row + li + 1] += d * (1 - a0 - am);
    else {
      const a1 = s * (1.5 - lf);
      a[row + li + 1] += d * (a1 - a0);
      for (let xi = li + 2; xi < ri - 1; xi++) a[row + xi] += d * s;
      const a2 = a1 + (ri - li - 3) * s;
      a[row + ri - 1] += d * (1 - a2 - am);
    }
    a[row + ri] += d * am;
  }
}

/** The bounds of outlines set at (x, y) with `scale` pixels per unit, y up in the outline. */
function boundsOf(contours: readonly Float64Array[], x: number, y: number, scale: number) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const c of contours)
    for (let i = 0; i < c.length; i += 2) {
      const px = x + c[i] * scale;
      const py = y - c[i + 1] * scale;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
    }
  return { x0, y0, x1, y1 };
}

/**
 * Lays a letter's outlines over a mask, its origin at pixel (x, y) (which may be fractional), `scale`
 * pixels per unit, at `alpha` (0…1) of its cover.
 */
export function fillOutline(
  into: Mask,
  contours: readonly Float64Array[],
  x: number,
  y: number,
  scale: number,
  alpha = 1,
): void {
  if (!contours.length || !(alpha > 0)) return;
  const b = boundsOf(contours, x, y, scale);
  const x0 = Math.max(into.x, Math.floor(b.x0));
  const y0 = Math.max(into.y, Math.floor(b.y0));
  const w = Math.min(into.x + into.w, Math.ceil(b.x1)) - x0;
  const h = Math.min(into.y + into.h, Math.ceil(b.y1)) - y0;
  if (!(w > 0 && h > 0)) return;
  const size = (w + 2) * h;
  if (area.length < size) area = new Float32Array(size);
  else area.fill(0, 0, size);
  for (const c of contours) {
    const n = c.length;
    let px = x + c[n - 2] * scale - x0;
    let py = y - c[n - 1] * scale - y0;
    for (let i = 0; i < n; i += 2) {
      const qx = x + c[i] * scale - x0;
      const qy = y - c[i + 1] * scale - y0;
      edge(area, w, h, px, py, qx, qy);
      px = qx;
      py = qy;
    }
  }
  const out = into.data;
  const full = 255 * Math.min(1, alpha);
  for (let j = 0; j < h; j++) {
    let sum = 0;
    let p = (y0 - into.y + j) * into.w + (x0 - into.x);
    const row = j * (w + 2);
    for (let i = 0; i < w; i++, p++) {
      sum += area[row + i];
      const v = sum < 0 ? -sum : sum;
      if (v < 0.002) continue;
      const c = Math.round((v > 1 ? 1 : v) * full);
      const was = out[p];
      out[p] = was ? was + c - (((was * c + 127) / 255) | 0) : c;
    }
  }
  if (size > 4_000_000) area = new Float32Array(0);
}

/**
 * The same letter made wider by `radius` pixels all round, with round corners: every pixel whose middle
 * is nearer than that to an edge is covered. Laid over the mask with what is stronger.
 */
export function strokeOutline(
  into: Mask,
  contours: readonly Float64Array[],
  x: number,
  y: number,
  scale: number,
  radius: number,
  alpha = 1,
): void {
  if (!(radius > 0) || !(alpha > 0)) return;
  const reach = radius + 0.5;
  const full = 255 * Math.min(1, alpha);
  const { data, w, h } = into;
  for (const c of contours) {
    const n = c.length;
    let ax = x + c[n - 2] * scale - into.x;
    let ay = y - c[n - 1] * scale - into.y;
    for (let i = 0; i < n; i += 2) {
      const bx = x + c[i] * scale - into.x;
      const by = y - c[i + 1] * scale - into.y;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      // pieces shorter than a quarter of a pixel go into the next one
      if (len2 < 0.06 && i + 2 < n) continue;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - reach));
      const x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + reach));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by) - reach));
      const y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + reach));
      for (let py = y0; py <= y1; py++) {
        const qy = py + 0.5 - ay;
        let p = py * w + x0;
        for (let px = x0; px <= x1; px++, p++) {
          const qx = px + 0.5 - ax;
          let t = len2 > 0 ? (qx * dx + qy * dy) / len2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const ex = qx - t * dx;
          const ey = qy - t * dy;
          const d2 = ex * ex + ey * ey;
          if (d2 >= reach * reach) continue;
          const v = reach - Math.sqrt(d2);
          const cover = Math.round((v > 1 ? 1 : v) * full);
          if (cover > data[p]) data[p] = cover;
        }
      }
      ax = bx;
      ay = by;
    }
  }
}

/** A box with corners of `radius`, in pixels (may be fractional), laid over a mask. */
export function fillBox(into: Mask, x0: number, y0: number, x1: number, y1: number, radius: number): void {
  const r = Math.max(0, Math.min(radius, (x1 - x0) / 2, (y1 - y0) / 2));
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const [hx, hy] = [(x1 - x0) / 2 - r, (y1 - y0) / 2 - r];
  const { data, w, h } = into;
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const dx = Math.abs(into.x + i + 0.5 - cx) - hx;
      const dy = Math.abs(into.y + j + 0.5 - cy) - hy;
      const out = dx > 0 && dy > 0 ? Math.sqrt(dx * dx + dy * dy) : dx > dy ? dx : dy;
      const v = r + 0.5 - out;
      if (v <= 0) continue;
      const c = Math.round((v > 1 ? 1 : v) * 255);
      const p = j * w + i;
      if (c > data[p]) data[p] = c;
    }
}

/**
 * Blurs a mask in place, close to a bell curve of `sigma` pixels: three passes of a box whose ends
 * weigh as much as is left over, so the width can change without steps.
 */
export function blurMask(m: Mask, sigma: number): void {
  if (!(sigma > 0.2) || !m.w || !m.h) return;
  // a box of half width r + f: variance ((2(r + f) + 1)² − 1) / 12, three of them
  const half = (Math.sqrt(4 * sigma * sigma + 1) - 1) / 2;
  const r = Math.floor(half);
  const f = Math.round((half - r) * 256);
  const total = (2 * r + 1) * 256 + 2 * f;
  const line = new Int32Array(Math.max(m.w, m.h) + 2 * r + 4);
  const pad = r + 1;
  const src = new Int32Array(m.data.length);
  for (let i = 0; i < src.length; i++) src[i] = m.data[i] << 8;
  const pass = (n: number, stride: number, from: number): void => {
    line.fill(0, 0, n + 2 * pad);
    for (let i = 0, p = from; i < n; i++, p += stride) line[pad + i] = src[p];
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += line[pad + i] ?? 0;
    for (let i = 0, p = from; i < n; i++, p += stride) {
      const ends = line[i] + line[pad + i + r + 1];
      src[p] = Math.floor((sum * 256 + ends * f + (total >> 1)) / total);
      sum += line[pad + i + r + 1] - line[pad + i - r];
    }
  };
  for (let k = 0; k < 3; k++) {
    for (let y = 0; y < m.h; y++) pass(m.w, 1, y * m.w);
    for (let x = 0; x < m.w; x++) pass(m.h, m.w, x);
  }
  for (let i = 0; i < src.length; i++) m.data[i] = Math.min(255, (src[i] + 128) >> 8);
}
