import type { EvaluatedScene } from '../eval/evaluate';
import { projectToScreen, viewDepth, type Projection } from '../export/screen';
import { transformPoint3 } from '../math/vec3';
import { multiply4 } from '../math/mat4';
import type { Vec3 } from '../math/types';

/*
 * A finished picture in numbers: how bright it is, how much of it is black or burnt out, which way its
 * colours lean, how light the faces in it are, and what a colourist would say about that. For those who
 * cannot look at it, for the checks of a film, and for matching two shots.
 */

/** Statistics of display pixels; every number is a share of the full range (0…1). */
export interface PictureStats {
  /** Mean brightness, and the brightness half of the picture is darker than. */
  mean: number;
  median: number;
  /** Brightness that 5, 10, 90 and 95 of a hundred pixels stay below. */
  p5: number;
  p10: number;
  p90: number;
  p95: number;
  /** Share of the picture that is as good as black, and that is burnt out to white. */
  crushed: number;
  clipped: number;
  /** Mean strength of the colours (largest minus smallest channel). */
  colour: number;
  /** Lean of the pale colours: above 0 to yellow and to magenta, below 0 to blue and to green. */
  warmth: number;
  magenta: number;
}

/** Brightness below which a pixel shows nothing, and channel value above which it is paper white. */
const BLACK = 0.03;
const WHITE = 0.975;

/** Measures display pixels (RGBA8). */
export function pictureStats(image: {
  width: number;
  height: number;
  data: ArrayLike<number>;
}): PictureStats {
  const { width, height, data } = image;
  const n = width * height;
  const bins = new Float64Array(256);
  let sum = 0;
  let clipped = 0;
  let colour = 0;
  // lean of the pixels that are neither black nor white: yellow against blue, magenta against green
  const lean = new Float32Array(n * 2);
  let leaning = 0;
  for (let p = 0; p < n * 4; p += 4) {
    const r = data[p] / 255;
    const g = data[p + 1] / 255;
    const b = data[p + 2] / 255;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sum += l;
    bins[Math.min(255, Math.floor(l * 256))]++;
    const lo = Math.min(r, g, b);
    if (lo >= WHITE) clipped++;
    colour += Math.max(r, g, b) - lo;
    if (l < 0.04 || l > 0.97) continue;
    lean[leaning++] = (r + g) / 2 - b;
    lean[leaning++] = (r + b) / 2 - g;
  }
  // Pale things show the colour of the light, strong colours their own: the mean of the lean moves to
  // where most of the pale pixels are, those far from it counting next to nothing.
  let warmth = 0;
  let magenta = 0;
  for (const reach of [0.14, 0.09, 0.07, 0.07]) {
    let a = 0;
    let m = 0;
    let weights = 0;
    for (let i = 0; i < leaning; i += 2) {
      const d = ((lean[i] - warmth) ** 2 + (lean[i + 1] - magenta) ** 2) / (reach * reach);
      const w = 1 / (1 + d * d);
      weights += w;
      a += w * lean[i];
      m += w * lean[i + 1];
    }
    if (!(weights > 0)) break;
    warmth = a / weights;
    magenta = m / weights;
  }
  /** Brightness that a share of the pixels stays below, between the bins in a straight line. */
  const below = (share: number) => {
    let rest = share * n;
    for (let i = 0; i < 256; i++) {
      if (rest <= bins[i]) return (i + (bins[i] ? rest / bins[i] : 0)) / 256;
      rest -= bins[i];
    }
    return 1;
  };
  let black = 0;
  for (let i = 0; i < Math.floor(BLACK * 256); i++) black += bins[i];
  return {
    mean: sum / n,
    median: below(0.5),
    p5: below(0.05),
    p10: below(0.1),
    p90: below(0.9),
    p95: below(0.95),
    crushed: black / n,
    clipped: clipped / n,
    colour: colour / n,
    warmth,
    magenta,
  };
}

/** A face in a picture. */
export interface FaceBrightness {
  /** The figure it belongs to (its armature object). */
  object: string;
  name: string;
  /** Mean brightness of what is seen of it (0…1). */
  brightness: number;
  /** Height of the head as a share of the picture's. */
  size: number;
}

/**
 * The faces of a picture and how light they are: of every figure with a skeleton whose head is turned to
 * the camera and stands free. Needs the render's depth pass and view, and the scene it shows.
 */
export function faceBrightness(
  image: { width: number; height: number; data: ArrayLike<number> },
  depth: Float32Array,
  view: Omit<Projection, 'width' | 'height'> & { eye: Vec3 },
  scene: EvaluatedScene,
): FaceBrightness[] {
  const { width, height, data } = image;
  const p: Projection = {
    viewProj: view.viewProj,
    view: view.view,
    ortho: view.ortho,
    near: view.near,
    width,
    height,
  };
  const out: FaceBrightness[] = [];
  for (const o of scene.objects) {
    const head = o.pose?.bones.get('head');
    // (the head of an animal's skeleton lies along its muzzle and has no flat face)
    if (!head || !o.renderVisible || !o.pose!.bones.has('hand.L')) continue;
    const world = multiply4(o.worldMatrix, head.matrix);
    const middle = transformPoint3(world, [0, head.length * 0.5, 0]);
    const front = transformPoint3(world, [0, head.length * 0.5, head.length]);
    const top = transformPoint3(world, [0, head.length, 0]);
    const long = 2 * Math.hypot(top[0] - middle[0], top[1] - middle[1], top[2] - middle[2]);
    // turned to the camera: its front is nearer than its middle by a third of the way at least
    if (viewDepth(p, middle) - viewDepth(p, front) < long * 0.3) continue;
    const at = projectToScreen(p, middle);
    if (!at) continue;
    const across: Vec3 = [
      middle[0] + (view.view[1] as number) * long * 0.5,
      middle[1] + (view.view[5] as number) * long * 0.5,
      middle[2] + (view.view[9] as number) * long * 0.5,
    ];
    const edge = projectToScreen(p, across);
    if (!edge) continue;
    const radius = Math.abs(edge.y - at.y);
    if (radius < 1.5) continue;
    let sum = 0;
    let n = 0;
    let seen = 0;
    const r = radius * 0.6;
    for (let y = Math.max(0, Math.floor(at.y - r)); y <= Math.min(height - 1, at.y + r); y++)
      for (let x = Math.max(0, Math.floor(at.x - r)); x <= Math.min(width - 1, at.x + r); x++) {
        if ((x + 0.5 - at.x) ** 2 + (y + 0.5 - at.y) ** 2 > r * r) continue;
        n++;
        if (Math.abs(depth[y * width + x] - at.depth) > long * 0.9) continue;
        const q = (y * width + x) * 4;
        sum += (0.2126 * data[q] + 0.7152 * data[q + 1] + 0.0722 * data[q + 2]) / 255;
        seen++;
      }
    if (seen < 4 || seen < n * 0.4) continue;
    out.push({ object: o.id, name: o.name, brightness: sum / seen, size: (2 * radius) / height });
  }
  return out.sort((a, b) => b.size - a.size);
}

export type ExposureCode =
  'TOO_DARK' | 'TOO_BRIGHT' | 'PALE' | 'CRUSHED' | 'CLIPPED' | 'FLAT' | 'FACE_DARK' | 'FACE_BRIGHT';

export interface ExposureFinding {
  code: ExposureCode;
  message: string;
  /** What to do about it. */
  fix: string;
}

const percent = (v: number) => `${Math.round(v * 100)} %`;

/** What is wrong with a picture's exposure, worst first; empty when nothing is. */
export function exposureFindings(s: PictureStats, faces: readonly FaceBrightness[] = []): ExposureFinding[] {
  const out: ExposureFinding[] = [];
  for (const f of faces) {
    if (f.size < 0.06) continue;
    if (f.brightness < 0.18)
      out.push({
        code: 'FACE_DARK',
        message: `The face of ${f.name} is hard to read: ${percent(f.brightness)} bright`,
        fix: 'Turn the figure to the light, add a soft light near the camera, or raise the exposure',
      });
    else if (f.brightness > 0.9)
      out.push({
        code: 'FACE_BRIGHT',
        message: `The face of ${f.name} is burnt out: ${percent(f.brightness)} bright`,
        fix: 'Dim the light on it or lower the exposure',
      });
  }
  // a dim picture is a night as long as something in it is lit; without that it is only dark
  const dark = s.mean < 0.09 || (s.mean < 0.16 && s.p95 < 0.3);
  const bright = s.mean > 0.8;
  if (dark) {
    // display values go with the light to the power of about 1 / 2.2
    const stops = Math.min(6, Math.max(1, Math.round(2.2 * Math.log2(0.25 / Math.max(0.02, s.mean)))));
    out.push({
      code: 'TOO_DARK',
      message: `The picture is very dark: ${percent(s.mean)} bright on average`,
      fix: `Raise the exposure by about ${stops} stop${stops === 1 ? '' : 's'}, or add light; a night still needs something to see`,
    });
  } else if (bright)
    out.push({
      code: 'TOO_BRIGHT',
      message: `The picture is very bright: ${percent(s.mean)} bright on average`,
      fix: 'Lower the exposure by one stop, then check again',
    });
  else if (s.mean > 0.68)
    out.push({
      code: 'PALE',
      message: `The picture is pale: ${percent(s.mean)} bright on average`,
      fix: 'Lower the exposure by half a stop; light_rig.auto does it for the shots of a scene together',
    });
  if (s.clipped > 0.06)
    out.push({
      code: 'CLIPPED',
      message: `${percent(s.clipped)} of the picture is burnt out to white`,
      fix: 'Lower the exposure or the brightest light, or use the AGX view transform',
    });
  if (s.crushed > 0.4)
    out.push({
      code: 'CRUSHED',
      message: `${percent(s.crushed)} of the picture is black without any drawing`,
      fix: 'Add a dim fill light or a lighter world, or lower the contrast; a little fade also opens blacks',
    });
  if (!dark && !bright && s.p95 - s.p5 < 0.16)
    out.push({
      code: 'FLAT',
      message: 'The picture has hardly any contrast',
      fix: 'Raise the contrast, or light it more from one side',
    });
  return out;
}
