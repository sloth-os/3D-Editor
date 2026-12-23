import type { LookSettings, ShotData } from '../doc/types';
import type { ExportRenderDocument } from '../export/document';
import { finishFilm, type FinishOptions } from './finish';
import { lookLut } from './lut';
import {
  exposureFindings,
  faceBrightness,
  pictureStats,
  type ExposureFinding,
  type FaceBrightness,
  type PictureStats,
} from './measure';
import { displayOptions, finalLook, renderShotLinear } from './picture';
import { completeLook, lookField } from './settings';

/*
 * Two uses of small, quick pictures of a shot: measuring one (the exposure check), and making a shot
 * look like another (exposure, white balance, contrast and saturation from the statistics of both).
 */

/** Size of the pictures that are only measured. */
export const MEASURE_WIDTH = 160;

/** A shot's light at one frame, small: finished as often as needed without rendering again. */
export interface ShotSample {
  width: number;
  height: number;
  /** Finished statistics with a look (default: the shot's own). */
  stats(look?: Partial<LookSettings>): PictureStats;
  faces(): FaceBrightness[];
}

/** Height over width of the film's pictures. */
function pictureHeight(entry: ExportRenderDocument, width: number): number {
  const { doc } = entry;
  const { resolution_x, resolution_y } = doc.getRender();
  const aspect =
    doc.getFilm().aspect ?? (resolution_x > 0 && resolution_y > 0 ? resolution_x / resolution_y : 16 / 9);
  return Math.max(16, Math.min(640, Math.round(width / aspect)));
}

export function sampleShot(
  entry: ExportRenderDocument,
  shot: Pick<ShotData, 'id' | 'camera'>,
  sceneFrame: number,
  width = MEASURE_WIDTH,
): ShotSample {
  const { doc } = entry;
  const height = pictureHeight(entry, width);
  const image = renderShotLinear(entry, shot, sceneFrame, {
    width,
    height,
    quality: 'draft',
    plain: true,
    aovs: ['depth'],
  });
  const film = image.film!.slice();
  const depth = image.aovs!.depth!;
  const own = finalLook(doc, shot.id);
  const show: FinishOptions = { ...displayOptions(doc), plain: true };
  const work = new Float32Array(film.length);
  const finished = (look: Partial<LookSettings>) => {
    // what changes single pixels and not the balance of the picture is left out
    const l = { ...completeLook(look), sharpen: 0, distortion: 0, aberration: 0 };
    work.set(film);
    return { width, height, data: finishFilm(work, width, height, l, { ...show, lut: lookLut(doc, l) }) };
  };
  return {
    width,
    height,
    stats: (look = own) => pictureStats(finished(look)),
    faces: () =>
      faceBrightness(
        finished(own),
        depth,
        image.view!,
        entry.evaluator.evaluate(sceneFrame, { forRender: true, shot: shot.id }),
      ),
  };
}

export interface ShotExposure {
  frame: number;
  stats: PictureStats;
  faces: FaceBrightness[];
  findings: ExposureFinding[];
}

/** Renders a small picture of a shot at a scene frame and says how it is exposed. */
export function checkShotExposure(
  entry: ExportRenderDocument,
  shot: Pick<ShotData, 'id' | 'camera'>,
  sceneFrame: number,
): ShotExposure {
  const sample = sampleShot(entry, shot, sceneFrame);
  const stats = sample.stats();
  const faces = sample.faces();
  return { frame: sceneFrame, stats, faces, findings: exposureFindings(stats, faces) };
}

export const MATCH_PARTS = ['exposure', 'white_balance', 'contrast', 'saturation'] as const;
export type MatchPart = (typeof MATCH_PARTS)[number];

/** The fields a match may move: the part they belong to, how far, and how much a unit of them costs. */
const MATCH_FIELDS = [
  { key: 'exposure', part: 'exposure', reach: 6, cost: 0.012 },
  { key: 'temperature', part: 'white_balance', reach: 0.6, cost: 0.02 },
  { key: 'tint', part: 'white_balance', reach: 0.5, cost: 0.03 },
  { key: 'contrast', part: 'contrast', reach: 0.3, cost: 0.08 },
  { key: 'saturation', part: 'saturation', reach: 0.5, cost: 0.03 },
] as const satisfies readonly { key: keyof LookSettings; part: MatchPart; reach: number; cost: number }[];

/**
 * What two pictures are compared by: how much each number counts, and the difference that two shots of one
 * scene show without a fault. A number that starts within it only holds the others back a little.
 */
const MATCH_NUMBERS: readonly (readonly [keyof PictureStats, number, number])[] = [
  ['mean', 1.5, 0.025],
  ['p10', 0.8, 0.04],
  ['median', 1, 0.04],
  ['p90', 1, 0.04],
  ['warmth', 2.5, 0.012],
  ['magenta', 2.5, 0.012],
  ['colour', 1.2, 0.015],
];

export interface LookMatch {
  /** The fields that move, with their new values. */
  look: Partial<LookSettings>;
  before: PictureStats;
  after: PictureStats;
}

/** Solves A·x = b (small, positive definite: normal equations). */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const m = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = c + 1; r < n; r++) {
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let v = m[r][n];
    for (let k = r + 1; k < n; k++) v -= m[r][k] * x[k];
    x[r] = v / m[r][r];
  }
  return x;
}

/**
 * Moves the fields of `from` that belong to `parts` until the sample measures as close to `target` as it
 * can: least squares over the statistics, with a price on every change, since two shots never show the
 * same things and what is left between them is their contents. Shots that match already stay as they are.
 */
export function matchLook(
  sample: ShotSample,
  from: LookSettings,
  target: PictureStats,
  parts: readonly MatchPart[] = MATCH_PARTS,
): LookMatch {
  const fields = MATCH_FIELDS.filter((f) => parts.includes(f.part));
  const start = fields.map((f) => from[f.key]);
  const limits = fields.map((f, i) => {
    const range = lookField(f.key)!;
    return [Math.max(range.min, start[i] - f.reach), Math.min(range.max, start[i] + f.reach)];
  });
  const lookOf = (x: readonly number[]) => ({
    ...from,
    ...Object.fromEntries(fields.map((f, i) => [f.key, x[i]])),
  });
  const before = sample.stats(from);
  /** How far each number is off beyond what two shots differ by anyway (0…1). */
  const faults = (now: PictureStats) =>
    MATCH_NUMBERS.map(([k, , slack]) => Math.min(1, Math.max(0, Math.abs(now[k] - target[k]) / slack - 1)));
  let off = faults(before);
  if (!fields.length || !off.some((v) => v > 0)) return { look: {}, before, after: before };
  const measure = (x: readonly number[]) => {
    const s = sample.stats(lookOf(x));
    return MATCH_NUMBERS.map(([k, w], i) => w * (0.2 + 0.8 * off[i]) * (s[k] - target[k]));
  };
  const total = (r: readonly number[], x: readonly number[]) =>
    r.reduce((s, v) => s + v * v, 0) + x.reduce((s, v, i) => s + (fields[i].cost * (v - origin[i])) ** 2, 0);
  let x = [...start];
  // The brightness first, by halving: from far off, the other fields would try to stand in for light.
  const light = fields.findIndex((f) => f.key === 'exposure');
  if (light >= 0 && Math.abs(before.mean - target.mean) > 0.05) {
    let [lo, hi] = limits[light];
    for (let i = 0; i < 9; i++) {
      x[light] = (lo + hi) / 2;
      if (sample.stats(lookOf(x)).mean < target.mean) lo = x[light];
      else hi = x[light];
    }
    // colours and contrast are judged in the right light: a dark picture has little of either
    off = faults(sample.stats(lookOf(x)));
  }
  const origin = [...x];
  let r = measure(x);
  let best = total(r, x);
  for (let round = 0; round < 6; round++) {
    // how the statistics answer to a small change of each field
    const J = fields.map((_, i) => {
      const h = 0.04 * (x[i] + 0.04 > limits[i][1] ? -1 : 1);
      const moved = measure(x.map((v, k) => (k === i ? v + h : v)));
      return moved.map((v, k) => (v - r[k]) / h);
    });
    const A = fields.map((f, i) =>
      fields.map((_, k) => J[i].reduce((s, v, m) => s + v * J[k][m], 0) + (i === k ? f.cost ** 2 + 1e-9 : 0)),
    );
    const g = fields.map(
      (f, i) => -J[i].reduce((s, v, m) => s + v * r[m], 0) - f.cost ** 2 * (x[i] - origin[i]),
    );
    const step = solve(A, g);
    // the whole step, or half of it … when that is no better
    let better = false;
    for (let scale = 1; scale > 0.1; scale /= 2) {
      const next = x.map((v, i) => Math.min(limits[i][1], Math.max(limits[i][0], v + step[i] * scale)));
      const rNext = measure(next);
      const t = total(rNext, next);
      if (t < best) {
        better = best - t > 1e-7;
        [x, r, best] = [next, rNext, t];
        break;
      }
    }
    if (!better) break;
  }
  const rounded = x.map((v) => Math.round(v * 1000) / 1000);
  const look: Partial<LookSettings> = {};
  fields.forEach((f, i) => {
    if (Math.abs(rounded[i] - start[i]) >= 0.005) look[f.key] = rounded[i];
  });
  return { look, before, after: sample.stats({ ...from, ...look }) };
}
