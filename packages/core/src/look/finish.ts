import type { LookSettings, ViewTransform } from '../doc/types';
import type { RenderedImage } from '../render';
import { pooledFloat32 } from '../render/buffers';
import { srgbToLinear, linearToSrgb } from '../render/color';
import { filmToDisplayValues, filmToRGBA8 } from '../render/pathtrace/display';
import { whiteBalanceMatrix } from './balance';
import { addGlow, glowBufferBytes, planGlow, type GlowPlan } from './glow';
import { applyGrade, applySharpen, planGrade, type GradePlan } from './grade';
import { displayToBytes, grainRows, planGrain, rowToBytes, type GrainPlan } from './grain';
import { applyLens, applyVignette, planLens, vignetteTable, type LensPlan } from './lens';
import type { LookLut } from './lut';
import { correctLight, correctionBytes, type PlacedCorrection } from './corrections';
import { completeLook } from './settings';
import type { KeptLight } from './shot-light';

/*
 * The finish: from the scene-linear film of the renderer (`renderSceneSoftware({ linear: true })`) to the
 * picture on the screen, as a look asks for it. In order:
 *
 *   corrections with a place → lens (distortion, colour fringes) → exposure, white balance → bloom,
 *   halation, diffusion → vignette → the scene's view transform → grade (curves, colours, toning, fade,
 *   look-up table) → sharpen → grain → dither, bytes
 *
 * `planFinish` turns a look into the numbers and tables of each step, null for a step that does nothing;
 * `finishFilm` runs them. A drawing on a graphics card can upload the same tables. Sizes in a look are
 * shares of the picture's height or pixels of 1080 lines, so a small preview shows the large picture.
 */

export interface FinishOptions {
  /** Factor on the film's light: the render settings' exposure (2^stops). Default 1. */
  exposure?: number;
  /** Default STANDARD. */
  view?: ViewTransform;
  /** Film frame the grain is drawn for. Default 0. */
  filmFrame?: number;
  /** The table `look.lut` names (lut.ts `lookLut`). */
  lut?: LookLut | null;
  /** Leaves out the grain. */
  plain?: boolean;
  /**
   * The corrections of the look as they lie in this picture, and the light the film came from: its distances and
   * things. The list a look itself holds names places of a scene, which the finish does not know.
   */
  corrected?: { light: KeptLight; list: readonly PlacedCorrection[] };
}

/** The steps of a finish for a picture of one size; null where a step does nothing. */
export interface FinishPlan {
  lens: LensPlan | null;
  /** Factor on the light, and the white balance (3 × 3, row by row). */
  exposure: number;
  balance: Float32Array | null;
  glow: GlowPlan | null;
  vignette: Float32Array | null;
  grade: GradePlan | null;
  /** 0…1. */
  sharpen: number;
  grain: GrainPlan | null;
}

/** What a look asks of the finish, in the numbers of a picture of this size. */
export function planFinish(
  look: LookSettings,
  _width: number,
  height: number,
  opts: FinishOptions = {},
): FinishPlan {
  return {
    lens: planLens(look),
    exposure: (opts.exposure ?? 1) * Math.fround(Math.pow(2, look.exposure)),
    balance: whiteBalanceMatrix(look.temperature, look.tint),
    glow: planGlow(look, height),
    vignette: vignetteTable(look),
    grade: planGrade(look, opts.lut),
    sharpen: look.sharpen,
    grain: opts.plain ? null : planGrain(look, height, opts.filmFrame ?? 0),
  };
}

/** Whether a finish only exposes the picture and shows it. */
export function isPlainFinish(p: FinishPlan): boolean {
  return !(p.lens || p.balance || p.glow || p.vignette || p.grade || p.sharpen > 0 || p.grain);
}

/** Whether a look gives the same shot picture another face at every film frame (its grain moves). */
export function lookMovesWithFilm(look: Partial<LookSettings> | null): boolean {
  return completeLook(look).grain > 0;
}

/** Light no pixel goes past: an infinite one would spread over the whole picture. */
const LIGHT_LIMIT = 1e9;

/** Exposure and white balance: premultiplied film → straight light, in place. */
function applyLight(film: Float32Array, count: number, exposure: number, m: Float32Array | null): void {
  for (let p = 0, end = count * 4; p < end; p += 4) {
    const a = film[p + 3];
    const k = a > 0 ? (a < 1 ? exposure / a : exposure) : 0;
    let r = film[p] * k;
    let g = film[p + 1] * k;
    let b = film[p + 2] * k;
    if (m) {
      const x = r;
      const y = g;
      r = m[0] * x + m[1] * y + m[2] * b;
      g = m[3] * x + m[4] * y + m[5] * b;
      b = m[6] * x + m[7] * y + m[8] * b;
    }
    film[p] = r > 0 ? (r < LIGHT_LIMIT ? r : LIGHT_LIMIT) : 0;
    film[p + 1] = g > 0 ? (g < LIGHT_LIMIT ? g : LIGHT_LIMIT) : 0;
    film[p + 2] = b > 0 ? (b < LIGHT_LIMIT ? b : LIGHT_LIMIT) : 0;
    if (a > 1) film[p + 3] = 1;
  }
}

/** The steps in scene-linear light: returns the buffer that holds the result (`film` or a pooled one). */
function finishLight(film: Float32Array, width: number, height: number, plan: FinishPlan): Float32Array {
  let px = film;
  if (plan.lens) {
    px = pooledFloat32('look lens', width * height * 4);
    applyLens(film, width, height, plan.lens, px);
  }
  applyLight(px, width * height, plan.exposure, plan.balance);
  if (plan.glow) addGlow(px, width, height, plan.glow);
  if (plan.vignette) applyVignette(px, width, height, plan.vignette);
  return px;
}

/** The steps in display values before the grain, in place. */
function finishDisplay(px: Float32Array, width: number, height: number, plan: FinishPlan): void {
  if (plan.grade) applyGrade(px, width * height, plan.grade);
  if (plan.sharpen > 0)
    applySharpen(
      px,
      width,
      height,
      plan.sharpen,
      pooledFloat32('look luma', width * height),
      pooledFloat32('look soft', width * height),
    );
}

/**
 * Finishes the film of a render: display pixels, RGBA8 with straight alpha. A look that asks for nothing
 * gives exactly the renderer's own conversion. The film is worked on in place: its contents are lost.
 */
export function finishFilm(
  film: Float32Array,
  width: number,
  height: number,
  look: Partial<LookSettings> | null,
  opts: FinishOptions = {},
): Uint8ClampedArray {
  const plan = planFinish(completeLook(look), width, height, opts);
  const view = opts.view ?? 'STANDARD';
  const { corrected } = opts;
  if (corrected) correctLight(film, corrected.light, corrected.list, { exposure: plan.exposure, view });
  if (isPlainFinish(plan)) return filmToRGBA8(film, width, height, plan.exposure, view, null, true);
  const px = finishLight(film, width, height, plan);
  filmToDisplayValues(px, width * height, view);
  finishDisplay(px, width, height, plan);
  const out = new Uint8ClampedArray(width * height * 4);
  displayToBytes(px, width, height, plan.grain, out);
  return out;
}

/** Bytes of the pooled buffers a finish works in besides the film, and of its picture. */
export function estimateFinishBytes(
  look: Partial<LookSettings> | null,
  width: number,
  height: number,
): number {
  const whole = completeLook(look);
  const plan = planFinish(whole, width, height);
  const n = width * height;
  return (
    n * 4 +
    (plan.lens ? n * 16 : 0) +
    glowBufferBytes(plan.glow, width, height) +
    (plan.sharpen > 0 ? n * 8 : 0) +
    correctionBytes(whole.corrections, width, height)
  );
}

/*
 * Grading a picture that is finished already (an adjustment strip, a still): the light part needs light,
 * which display bytes no longer have. They are taken for a picture shown through a soft shoulder: white
 * stands for light eight times as bright as a white surface, the midtones for what they are; afterwards
 * the same shoulder brings it back, so what a look leaves alone comes out as it went in.
 */
const SHOULDER_POWER = 1.5;
const SHOULDER_WHITE = 8;
const SHOULDER = Math.pow(1 - Math.pow(SHOULDER_WHITE, -SHOULDER_POWER), 1 / SHOULDER_POWER);

/** Byte → scene-like light. */
let lightOfByte: Float32Array | null = null;
/** Light → display value over its logarithm: `SHOW_STEPS` a stop from 2^`SHOW_FROM` on. */
let shownLight: Float32Array | null = null;
const SHOW_FROM = -12;
const SHOW_STEPS = 128;
const SHOW_LENGTH = 24 * SHOW_STEPS;

function byteLight(): Float32Array {
  if (!lightOfByte) {
    lightOfByte = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const y = srgbToLinear(i / 255);
      lightOfByte[i] = y / Math.pow(1 - Math.pow(SHOULDER * y, SHOULDER_POWER), 1 / SHOULDER_POWER);
    }
  }
  return lightOfByte;
}

function lightTable(): Float32Array {
  if (!shownLight) {
    shownLight = new Float32Array(SHOW_LENGTH + 2);
    for (let i = 0; i < shownLight.length; i++) {
      const x = Math.pow(2, SHOW_FROM + i / SHOW_STEPS);
      shownLight[i] = linearToSrgb(
        x / Math.pow(1 + Math.pow(SHOULDER * x, SHOULDER_POWER), 1 / SHOULDER_POWER),
      );
    }
  }
  return shownLight;
}

const DARKEST = Math.pow(2, SHOW_FROM);

/** The display value of scene-like light, by the table. */
function showLight(T: Float32Array, x: number): number {
  if (!(x > DARKEST)) return x > 0 ? x * 12.92 : 0;
  const t = (Math.log2(x) - SHOW_FROM) * SHOW_STEPS;
  if (t >= SHOW_LENGTH) return T[SHOW_LENGTH];
  const i = t | 0;
  return T[i] + (T[i + 1] - T[i]) * (t - i);
}

/** Colours whose grade is remembered (a power of two). */
const KEPT_COLOURS = 1 << 14;

/**
 * `gradePicture` for a look that makes of a colour the same colour everywhere: row by row, every colour
 * once as long as it is remembered.
 */
function gradeColours(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  plan: FinishPlan,
  share: number,
): void {
  const light = !!plan.balance || plan.exposure !== 1;
  const T = byteLight();
  const S = lightTable();
  // colour → its place here, the row it was met in, and its place in that row's list
  const keys = new Int32Array(KEPT_COLOURS).fill(-1);
  const met = new Int32Array(KEPT_COLOURS).fill(-1);
  const place = new Int32Array(KEPT_COLOURS);
  const kept = new Float32Array(KEPT_COLOURS * 3);
  // the colours of the row that have to be graded, and for each pixel which of them it has (−1: none)
  const list = new Float32Array(width * 4);
  const homes = new Int32Array(width);
  const which = new Int32Array(width);
  const row = new Float32Array(width * 4);
  const noise = plan.grain && grainRows(width, height, plan.grain);
  const strength = plan.grain ? plan.grain.strength * share : 0;
  for (let y = 0; y < height; y++) {
    const at = y * width * 4;
    let count = 0;
    for (let x = 0, p = at, o = 0; x < width; x++, p += 4, o += 4) {
      const key = (data[p] << 16) | (data[p + 1] << 8) | data[p + 2];
      const home = (Math.imul(key, 0x9e3779b1) >>> 18) & (KEPT_COLOURS - 1);
      if (keys[home] === key) {
        if (met[home] === y) which[x] = place[home];
        else {
          which[x] = -1;
          row[o] = kept[home * 3];
          row[o + 1] = kept[home * 3 + 1];
          row[o + 2] = kept[home * 3 + 2];
        }
        continue;
      }
      keys[home] = key;
      met[home] = y;
      place[home] = count;
      which[x] = count;
      homes[count] = home;
      const q = count++ * 4;
      list[q] = light ? T[data[p]] : data[p] / 255;
      list[q + 1] = light ? T[data[p + 1]] : data[p + 1] / 255;
      list[q + 2] = light ? T[data[p + 2]] : data[p + 2] / 255;
      list[q + 3] = 1;
    }
    if (light) {
      applyLight(list, count, plan.exposure, plan.balance);
      for (let q = 0; q < count * 4; q += 4) {
        list[q] = showLight(S, list[q]);
        list[q + 1] = showLight(S, list[q + 1]);
        list[q + 2] = showLight(S, list[q + 2]);
      }
    }
    if (plan.grade) applyGrade(list, count, plan.grade);
    for (let c = 0; c < count; c++) {
      const home = homes[c];
      if (place[home] !== c) continue;
      met[home] = -1;
      kept[home * 3] = list[c * 4];
      kept[home * 3 + 1] = list[c * 4 + 1];
      kept[home * 3 + 2] = list[c * 4 + 2];
    }
    for (let x = 0, p = at, o = 0; x < width; x++, p += 4, o += 4) {
      const q = which[x] * 4;
      if (q >= 0) {
        row[o] = list[q];
        row[o + 1] = list[q + 1];
        row[o + 2] = list[q + 2];
      }
      if (share < 1)
        for (let k = 0; k < 3; k++) {
          const was = data[p + k] / 255;
          row[o + k] = was + (row[o + k] - was) * share;
        }
      row[o + 3] = data[p + 3] / 255;
    }
    rowToBytes(row, 0, width, y, noise && noise(y), strength, data);
  }
}

/**
 * Lays a look over a finished picture, in place: over the edit under an adjustment strip, over a still.
 * `amount` mixes it in (0…1, the grain with it), `filmFrame` moves its grain. The light part of the look
 * works on light worked out from the display values. `opts.lut` is the table `look.lut` names, `corrections`
 * are its corrections as they lie in the picture (areas and colours: a finished picture has no things). Alpha stays;
 * drawing and air (toon, outline, shafts) need the scene and do nothing here.
 */
export function gradePicture(
  image: RenderedImage,
  look: Partial<LookSettings> | null,
  amount: number,
  filmFrame: number,
  opts: Pick<FinishOptions, 'lut' | 'plain'> & { corrections?: readonly PlacedCorrection[] } = {},
): void {
  const share = amount > 0 ? Math.min(1, amount) : 0;
  if (!share) return;
  const { width, height, data } = image;
  const plan = planFinish(completeLook(look), width, height, { ...opts, filmFrame });
  const corrections = opts.corrections?.some((c) => c.amount > 0) ? opts.corrections : null;
  if (isPlainFinish(plan) && plan.exposure === 1 && !corrections) return;
  if (!corrections && !plan.lens && !plan.glow && !plan.vignette && !(plan.sharpen > 0))
    return gradeColours(data, width, height, plan, share);
  const n = width * height * 4;
  const picture = pooledFloat32('look picture', n);
  let px = picture;
  if (corrections || plan.lens || plan.balance || plan.glow || plan.vignette || plan.exposure !== 1) {
    const T = byteLight();
    for (let p = 0; p < n; p += 4) {
      picture[p] = T[data[p]];
      picture[p + 1] = T[data[p + 1]];
      picture[p + 2] = T[data[p + 2]];
      picture[p + 3] = 1;
    }
    if (corrections)
      correctLight(picture, { width, height, depth: null, things: null }, corrections, {
        exposure: plan.exposure,
        view: 'STANDARD',
      });
    px = finishLight(picture, width, height, plan);
    const S = lightTable();
    for (let p = 0; p < n; p += 4) {
      px[p] = showLight(S, px[p]);
      px[p + 1] = showLight(S, px[p + 1]);
      px[p + 2] = showLight(S, px[p + 2]);
    }
  } else for (let p = 0; p < n; p++) picture[p] = data[p] / 255;
  finishDisplay(px, width, height, plan);
  for (let p = 0; p < n; p += 4) {
    if (share < 1)
      for (let k = 0; k < 3; k++) {
        const was = data[p + k] / 255;
        px[p + k] = was + (px[p + k] - was) * share;
      }
    px[p + 3] = data[p + 3] / 255;
  }
  const grain = plan.grain && { ...plan.grain, strength: plan.grain.strength * share };
  displayToBytes(px, width, height, grain, data);
}
