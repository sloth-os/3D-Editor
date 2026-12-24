/*
 * The voice as it leaves the vocal folds: one turn of the air's change of flow by the model of Liljencrants
 * and Fant, shaped by a single number Rd (Fant 1995) from 0.4 (pressed) over 1 (plain) to 2.7 (breathy).
 * Each shape is kept as tables with fewer overtones the higher the pitch, so that none folds back.
 */

const SIZE = 1024;
const RD_STEP = 0.1;
const RD_LEAST = 0.4;
const RD_MOST = 2.7;

/** One turn at time x (0…1): the parameters of the shape. */
function shapeOf(rd: number): { value(x: number): number; closed: number } {
  const ra = (-1 + 4.8 * rd) / 100;
  const rk = (22.4 + 11.8 * rd) / 100;
  const rg = rk / (4 * ((0.11 * rd) / (0.5 + 1.2 * rk) - ra));
  const tp = 1 / (2 * rg);
  const te = Math.min(0.96, tp * (1 + rk));
  const ta = Math.max(0.002, ra);
  const rest = 1 - te;
  const w = Math.PI / tp;
  let eps = 1 / ta;
  for (let i = 0; i < 40; i++) eps = (1 - Math.exp(-eps * rest)) / ta;
  const back = ((1 - Math.exp(-eps * rest)) / eps - rest * Math.exp(-eps * rest)) / (eps * ta);
  // the growth for which as much flows in as out
  const area = (a: number) => {
    const e0 = -1 / (Math.exp(a * te) * Math.sin(w * te));
    return (
      (e0 * (Math.exp(a * te) * (a * Math.sin(w * te) - w * Math.cos(w * te)) + w)) / (a * a + w * w) - back
    );
  };
  let lo = -20;
  let hi = 120;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (area(mid) > 0) lo = mid;
    else hi = mid;
  }
  const a = (lo + hi) / 2;
  const e0 = -1 / (Math.exp(a * te) * Math.sin(w * te));
  return {
    value: (x) =>
      x < te
        ? e0 * Math.exp(a * x) * Math.sin(w * x)
        : -(Math.exp(-eps * (x - te)) - Math.exp(-eps * rest)) / (eps * ta),
    closed: te,
  };
}

interface Shape {
  /** Cosine and sine parts of the overtones. */
  re: Float64Array;
  im: Float64Array;
  /** Tables by the highest overtone: 256, 128, 64, 32, 16. */
  tables: (Float32Array | undefined)[];
  /** Share of a turn at which the folds shut. */
  closed: number;
}

const MOST = 256;
const shapes = new Map<number, Shape>();

function shape(index: number): Shape {
  const known = shapes.get(index);
  if (known) return known;
  const n = 4096;
  const { value, closed } = shapeOf(RD_LEAST + index * RD_STEP);
  const x = Float64Array.from({ length: n }, (_, i) => value(i / n));
  const re = new Float64Array(MOST + 1);
  const im = new Float64Array(MOST + 1);
  for (let h = 1; h <= MOST; h++) {
    let c = 0;
    let s = 0;
    for (let i = 0; i < n; i++) {
      const w = (2 * Math.PI * ((h * i) % n)) / n;
      c += x[i] * Math.cos(w);
      s += x[i] * Math.sin(w);
    }
    re[h] = (2 * c) / n;
    im[h] = (2 * s) / n;
  }
  const made: Shape = { re, im, tables: [], closed };
  shapes.set(index, made);
  return made;
}

export interface GlottalTable {
  /** One turn, with its first value again at the end. */
  data: Float32Array;
  closed: number;
}

/** Where the values of two tables lie for a tension Rd. */
export function rdPlace(rd: number): number {
  return (Math.max(RD_LEAST, Math.min(RD_MOST, rd)) - RD_LEAST) / RD_STEP;
}

/** The table of a shape (whole steps of rdPlace) for a pitch, without overtones above `top` Hz. */
export function glottalTable(index: number, pitch: number, top: number): GlottalTable {
  const s = shape(index);
  let band = 0;
  while (band < 4 && (MOST >> band) * pitch > top) band++;
  const known = s.tables[band];
  if (known) return { data: known, closed: s.closed };
  const most = MOST >> band;
  const out = new Float64Array(SIZE);
  for (let h = 1; h <= most; h++) {
    // the last overtones fade out: no ringing at the edges
    const g = Math.min(1, (2 * (most + 1 - h)) / most);
    const a = s.re[h] * g;
    const b = s.im[h] * g;
    for (let i = 0; i < SIZE; i++) {
      const w = (2 * Math.PI * ((h * i) % SIZE)) / SIZE;
      out[i] += a * Math.cos(w) + b * Math.sin(w);
    }
  }
  const data = new Float32Array(SIZE + 1);
  data.set(out);
  data[SIZE] = data[0];
  s.tables[band] = data;
  return { data, closed: s.closed };
}

export const GLOTTAL_SIZE = SIZE;
