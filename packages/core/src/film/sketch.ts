import type { TitleStyle } from '../doc/types';
import { blendLayer, flatPicture, type FilmImage } from './compose';
import { SANS_FACE } from './fonts/face';
import { drawTitle } from './title-picture';

/*
 * A simple pencil drawing from data: figures in a pose, arrows, lines, grey tones and words on paper, enough to read
 * who is where, how large, and what moves where. Places are shares of the picture from its left and from its top; the
 * same data give the same bytes everywhere (only + − × ÷ and square roots).
 */

export type Point = [number, number];

export const SKETCH_POSES = [
  'stand',
  'walk',
  'run',
  'sit',
  'crouch',
  'lie',
  'point',
  'wave',
  'talk',
  'carry',
] as const;
export type SketchPose = (typeof SKETCH_POSES)[number];
export const SKETCH_FACINGS = ['left', 'right', 'front', 'back'] as const;
export type SketchFacing = (typeof SKETCH_FACINGS)[number];

export type SketchItem =
  | {
      kind: 'FIGURE';
      /** Where the feet stand; below the picture for a close shot. */
      at: Point;
      /** Height of the standing figure, a share of the picture's height. */
      height: number;
      pose: SketchPose;
      facing: SketchFacing;
      name: string;
      /** 0 paper … 1 black. */
      tone: number;
    }
  | { kind: 'ARROW'; from: Point; to: Point; width: number }
  | { kind: 'LINE'; points: Point[]; width: number; closed: boolean; fill: number | null; tone: number }
  | { kind: 'TONE'; area: [number, number, number, number]; tone: number }
  | { kind: 'TEXT'; at: Point; text: string; size: number; align: 'LEFT' | 'CENTER' | 'RIGHT' };

export const PAPER = [0.93, 0.915, 0.87] as const;
const PENCIL = [0.13, 0.14, 0.18] as const;
/** Width of a usual line, a share of the picture's height. */
const LINE = 0.0055;

const greyOf = (tone: number): [number, number, number] => [
  PAPER[0] + (PENCIL[0] - PAPER[0]) * tone,
  PAPER[1] + (PENCIL[1] - PAPER[1]) * tone,
  PAPER[2] + (PENCIL[2] - PAPER[2]) * tone,
];

const clamp = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Lays paint where `cover` (0…1) says, within a box of pixels. */
function paint(
  into: FilmImage,
  box: [number, number, number, number],
  color: readonly number[],
  cover: (x: number, y: number) => number,
): void {
  const { width: W, height: H, data: d } = into;
  const x0 = Math.max(0, Math.floor(box[0]));
  const y0 = Math.max(0, Math.floor(box[1]));
  const x1 = Math.min(W, Math.ceil(box[2]));
  const y1 = Math.min(H, Math.ceil(box[3]));
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const a = cover(x + 0.5, y + 0.5);
      if (a <= 0) continue;
      const p = (y * W + x) * 4;
      for (let k = 0; k < 3; k++) d[p + k] = Math.round(d[p + k] + (color[k] * 255 - d[p + k]) * a);
    }
}

const boxOf = (points: readonly Point[], r: number): [number, number, number, number] => {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0 - r - 1, y0 - r - 1, x1 + r + 1, y1 + r + 1];
};

function toSegment(x: number, y: number, a: Point, b: Point): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const l = dx * dx + dy * dy;
  const t = l ? clamp(((x - a[0]) * dx + (y - a[1]) * dy) / l) : 0;
  const [ex, ey] = [x - a[0] - t * dx, y - a[1] - t * dy];
  return Math.sqrt(ex * ex + ey * ey);
}

/** A line of `width` pixels with round ends. */
function strokeLine(
  into: FilmImage,
  points: readonly Point[],
  width: number,
  color: readonly number[],
): void {
  const r = width / 2;
  if (points.length === 1) points = [points[0], points[0]];
  paint(into, boxOf(points, r), color, (x, y) => {
    let d = Infinity;
    for (let i = 1; i < points.length; i++) d = Math.min(d, toSegment(x, y, points[i - 1], points[i]));
    return clamp(r + 0.5 - d);
  });
}

/** A closed shape, `grow` pixels larger all round. */
function fillShape(into: FilmImage, points: readonly Point[], color: readonly number[], grow = 0): void {
  if (points.length < 3) return;
  paint(into, boxOf(points, Math.max(0, grow)), color, (x, y) => {
    let inside = false;
    let d = Infinity;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [a, b] = [points[i], points[j]];
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
      d = Math.min(d, toSegment(x, y, a, b));
    }
    return clamp((inside ? d : -d) + grow + 0.5);
  });
}

/** A circle (`r` across, `s` down) with a filled inside. */
function oval(into: FilmImage, c: Point, r: number, s: number, color: readonly number[]): void {
  paint(into, [c[0] - r - 1, c[1] - s - 1, c[0] + r + 1, c[1] + s + 1], color, (x, y) => {
    const [dx, dy] = [(x - c[0]) / r, (y - c[1]) / s];
    return clamp((1 - Math.sqrt(dx * dx + dy * dy)) * Math.min(r, s) + 0.5);
  });
}

/**
 * Where the joints are, in heights of the standing figure: x to where it faces, y up from the feet. `n`: the near
 * side of the body, `f` the far one.
 */
interface Joints {
  head: Point;
  neck: Point;
  hip: Point;
  elbowN: Point;
  handN: Point;
  elbowF: Point;
  handF: Point;
  kneeN: Point;
  footN: Point;
  kneeF: Point;
  footF: Point;
}

const STAND: Joints = {
  head: [0.01, 0.89],
  neck: [0, 0.77],
  hip: [0, 0.48],
  elbowN: [-0.03, 0.61],
  handN: [0.02, 0.46],
  elbowF: [0.03, 0.61],
  handF: [0.06, 0.47],
  kneeN: [-0.01, 0.25],
  footN: [-0.02, 0.02],
  kneeF: [0.03, 0.25],
  footF: [0.03, 0.02],
};
const JOINTS: Readonly<Record<SketchPose, Joints>> = {
  stand: STAND,
  walk: {
    ...{ head: [0.05, 0.88], neck: [0.03, 0.76], hip: [0, 0.47] },
    ...{ elbowN: [-0.07, 0.62], handN: [-0.09, 0.48], elbowF: [0.12, 0.62], handF: [0.19, 0.52] },
    ...{ kneeN: [0.09, 0.27], footN: [0.15, 0.03], kneeF: [-0.03, 0.25], footF: [-0.16, 0.06] },
  },
  run: {
    ...{ head: [0.17, 0.84], neck: [0.11, 0.73], hip: [0, 0.48] },
    ...{ elbowN: [-0.05, 0.63], handN: [-0.13, 0.53], elbowF: [0.2, 0.6], handF: [0.28, 0.69] },
    ...{ kneeN: [0.18, 0.4], footN: [0.16, 0.18], kneeF: [-0.09, 0.28], footF: [-0.28, 0.32] },
  },
  sit: {
    ...{ head: [0.02, 0.67], neck: [0, 0.55], hip: [-0.02, 0.26] },
    ...{ elbowN: [0.02, 0.4], handN: [0.14, 0.31], elbowF: [0.05, 0.4], handF: [0.18, 0.31] },
    ...{ kneeN: [0.2, 0.28], footN: [0.2, 0.02], kneeF: [0.23, 0.28], footF: [0.26, 0.02] },
  },
  crouch: {
    ...{ head: [0.14, 0.55], neck: [0.08, 0.45], hip: [-0.06, 0.22] },
    ...{ elbowN: [0.1, 0.3], handN: [0.2, 0.2], elbowF: [0.13, 0.31], handF: [0.24, 0.23] },
    ...{ kneeN: [0.13, 0.26], footN: [0.02, 0.02], kneeF: [0.15, 0.24], footF: [0.08, 0.02] },
  },
  lie: {
    ...{ head: [0.42, 0.08], neck: [0.3, 0.06], hip: [0.02, 0.06] },
    ...{ elbowN: [0.17, 0.05], handN: [0.04, 0.05], elbowF: [0.2, 0.11], handF: [0.08, 0.12] },
    ...{ kneeN: [-0.2, 0.07], footN: [-0.42, 0.04], kneeF: [-0.2, 0.1], footF: [-0.42, 0.08] },
  },
  point: { ...STAND, elbowN: [0.13, 0.72], handN: [0.27, 0.77] },
  wave: { ...STAND, elbowN: [0.13, 0.8], handN: [0.15, 0.97] },
  talk: { ...STAND, elbowN: [0.05, 0.6], handN: [0.17, 0.64], elbowF: [0.06, 0.6], handF: [0.17, 0.57] },
  carry: { ...STAND, elbowN: [0.05, 0.58], handN: [0.18, 0.56], elbowF: [0.08, 0.59], handF: [0.2, 0.58] },
};
/** Half the width of the shoulders and of the hips seen from in front. */
const SHOULDER = 0.095;
const HIP = 0.05;
const LIMB = 0.032;
const HEAD: Point = [0.082, 0.098];

function figure(into: FilmImage, o: Extract<SketchItem, { kind: 'FIGURE' }>): void {
  const { width: W, height: H } = into;
  const size = o.height * H;
  const flip = o.facing === 'left' ? -1 : 1;
  const open = o.facing === 'front' || o.facing === 'back';
  const j = JOINTS[o.pose];
  /** From heights of the figure to pixels; `side` moves the near and far side apart when seen from in front. */
  const px = ([x, y]: Point, side = 0): Point => [
    o.at[0] * W + (open ? x * 0.45 + side : x * flip) * size,
    o.at[1] * H - y * size,
  ];
  const s = (n: number) => (open ? n : n * 0.35);
  const line = Math.max(1.5, Math.min(LINE * 1.3, LINE * 0.7 + o.height * 0.0025) * H);
  const skin = greyOf(clamp(o.tone));
  const dark = greyOf(0.92);
  const far = greyOf(clamp(o.tone + 0.12));
  const limb = (points: Point[], color: readonly number[]) => {
    strokeLine(into, points, LIMB * 2 * size + line * 2, dark);
    strokeLine(into, points, LIMB * 2 * size, color);
  };
  const leg = (n: boolean) =>
    limb(
      [
        px(j.hip, s(n ? -HIP : HIP)),
        px(n ? j.kneeN : j.kneeF, s(n ? -HIP : HIP)),
        px(n ? j.footN : j.footF, s(n ? -HIP : HIP)),
      ],
      n ? skin : far,
    );
  const shoulder = (n: boolean) => px([j.neck[0], j.neck[1] - 0.02], s(n ? -SHOULDER : SHOULDER));
  const arm = (n: boolean) =>
    limb(
      [
        shoulder(n),
        px(n ? j.elbowN : j.elbowF, s(n ? -SHOULDER : SHOULDER) * 1.25),
        px(n ? j.handN : j.handF, s(n ? -SHOULDER : SHOULDER) * 1.25),
      ],
      n ? skin : far,
    );
  leg(false);
  arm(false);
  leg(true);
  const deep = open ? 1 : 0.62;
  // across the back, whichever way it leans
  const [nx, ny] = px(j.neck);
  const [hx, hy] = px(j.hip);
  const len = Math.max(1, Math.sqrt((hx - nx) ** 2 + (hy - ny) ** 2));
  const [ax, ay] = [(-(hy - ny) / len) * size, ((hx - nx) / len) * size];
  const body: Point[] = [
    [nx + ax * SHOULDER * deep, ny + ay * SHOULDER * deep],
    [nx - ax * SHOULDER * deep, ny - ay * SHOULDER * deep],
    [hx - ax * (HIP + LIMB) * deep, hy - ay * (HIP + LIMB) * deep],
    [hx + ax * (HIP + LIMB) * deep, hy + ay * (HIP + LIMB) * deep],
  ];
  fillShape(into, body, dark, 0.022 * size + line);
  fillShape(into, body, skin, 0.022 * size);
  const c = px(j.head);
  strokeLine(into, [px(j.neck), c], 0.05 * size + line * 2, dark);
  strokeLine(into, [px(j.neck), c], 0.05 * size, skin);
  arm(true);
  const [r, q] = [HEAD[0] * size, HEAD[1] * size];
  oval(into, c, r + line, q + line, dark);
  oval(into, c, r, q, o.facing === 'back' ? greyOf(clamp(o.tone + 0.35)) : skin);
  if (o.facing !== 'back') {
    // the cross that says where a face looks
    const turn = o.facing === 'front' ? 0 : 0.55 * flip;
    const eye = (dx: number) => {
      const at: Point = [c[0] + (turn + dx) * r, c[1] - 0.02 * q];
      oval(into, at, Math.max(1, r * 0.09), Math.max(1.2, q * 0.13), dark);
    };
    eye(o.facing === 'front' ? -0.36 : -0.28 * flip);
    eye(o.facing === 'front' ? 0.36 : 0.2 * flip);
    const talks = o.pose === 'talk';
    const mouth: Point = [c[0] + turn * 0.9 * r, c[1] + 0.5 * q];
    if (talks) oval(into, mouth, r * 0.16, q * 0.13, dark);
    else
      strokeLine(
        into,
        [
          [mouth[0] - 0.2 * r, mouth[1]],
          [mouth[0] + 0.2 * r, mouth[1]],
        ],
        line * 0.8,
        dark,
      );
  }
  if (o.name)
    words(
      into,
      o.name,
      [clamp(c[0] / W), Math.min(0.92, Math.max(0.015, (c[1] - q) / H - 0.075))],
      0.044,
      'CENTER',
    );
}

function words(
  into: FilmImage,
  text: string,
  at: Point,
  size: number,
  align: 'LEFT' | 'CENTER' | 'RIGHT',
): void {
  const style: TitleStyle = {
    ...{
      font: null,
      size,
      color: [...greyOf(0.95), 1],
      align,
      x: at[0],
      y: at[1],
      tracking: 0,
      leading: 1.25,
    },
    ...{
      outline: 0.12,
      outline_color: [...greyOf(0), 1],
      shadow: 0,
      background: [0, 0, 0, 0],
      animation: 'NONE',
    },
  };
  const picture = { aspect: into.width / into.height, x0: 0, y0: 0, x1: 1, y1: 1 };
  const layer = drawTitle(
    { text, style, face: SANS_FACE, picture, at: 0, length: 1, fade_in: 0, fps: 24 },
    into.width,
    into.height,
  );
  if (layer) blendLayer(into, layer, 256);
}

function arrow(into: FilmImage, o: Extract<SketchItem, { kind: 'ARROW' }>): void {
  const { width: W, height: H } = into;
  const a: Point = [o.from[0] * W, o.from[1] * H];
  const b: Point = [o.to[0] * W, o.to[1] * H];
  const l = Math.max(1, Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2));
  const [ux, uy] = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  const w = o.width * H;
  const head = Math.min(l * 0.6, w * 3.2);
  const at = (along: number, aside: number): Point => [
    a[0] + ux * along - uy * aside,
    a[1] + uy * along + ux * aside,
  ];
  const shape = [
    ...[at(0, w / 2), at(l - head, w / 2), at(l - head, w * 1.5), at(l, 0)],
    ...[at(l - head, -w * 1.5), at(l - head, -w / 2), at(0, -w / 2)],
  ];
  fillShape(into, shape, greyOf(0.92), LINE * H);
  fillShape(into, shape, greyOf(0));
}

/** Draws a sketch, the items one over the other in their order. */
export function drawSketch(items: readonly SketchItem[], width: number, height: number): FilmImage {
  const out = flatPicture(width, height, PAPER);
  for (const o of items) {
    if (o.kind === 'FIGURE') figure(out, o);
    else if (o.kind === 'ARROW') arrow(out, o);
    else if (o.kind === 'TEXT') words(out, o.text, o.at, o.size, o.align);
    else if (o.kind === 'TONE') {
      const [x0, y0, x1, y1] = o.area;
      const box: [number, number, number, number] = [x0 * width, y0 * height, x1 * width, y1 * height];
      paint(out, box, greyOf(o.tone), (x, y) =>
        x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3] ? 1 : 0,
      );
    } else {
      const points = o.points.map(([x, y]): Point => [x * width, y * height]);
      if (o.fill !== null) fillShape(out, points, greyOf(o.fill));
      strokeLine(out, o.closed ? [...points, points[0]] : points, o.width * height, greyOf(o.tone));
    }
  }
  return out;
}

/** Steps of grey of a penciled picture, from its darkest part to its lightest. */
const TONES = [0.78, 0.52, 0.3, 0.13, 0] as const;

/** A picture as a pencil drawing: its edges as lines and its light in a few tones, the darker ones hatched. */
export function penciled(p: FilmImage): FilmImage {
  const { width: W, height: H, data: d } = p;
  const light = new Float32Array(W * H);
  let [low, high] = [1, 0];
  for (let i = 0; i < light.length; i++) {
    light[i] = (0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]) / 255;
    if (light[i] < low) low = light[i];
    if (light[i] > high) high = light[i];
  }
  const range = Math.max(0.05, high - low);
  const out = flatPicture(W, H, PAPER);
  const step = Math.max(3, Math.round(H / 110));
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const at = (dx: number, dy: number) =>
        light[Math.min(H - 1, Math.max(0, y + dy)) * W + Math.min(W - 1, Math.max(0, x + dx))];
      const gx = at(1, -1) + 2 * at(1, 0) + at(1, 1) - at(-1, -1) - 2 * at(-1, 0) - at(-1, 1);
      const gy = at(-1, 1) + 2 * at(0, 1) + at(1, 1) - at(-1, -1) - 2 * at(0, -1) - at(1, -1);
      const edge = clamp((Math.sqrt(gx * gx + gy * gy) / range - 0.22) * 2.2);
      const l = (at(0, 0) - low) / range;
      const k = Math.min(TONES.length - 1, Math.floor(l * TONES.length));
      const hatch = k < 2 && (x + y) % step === 0 ? 0.16 : 0;
      const c = greyOf(Math.min(0.95, Math.max(TONES[k] * 0.75 + hatch, edge * 0.95)));
      const q = (y * W + x) * 4;
      for (let n = 0; n < 3; n++) out.data[q + n] = Math.round(c[n] * 255);
    }
  return out;
}
