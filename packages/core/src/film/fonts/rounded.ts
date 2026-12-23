import type { Vec2 } from '../../math/types';
import { difference, polygon, shapeContours, union, type Shape } from '../../curve/csg2d';

/*
 * The built-in title face "Rounded": an original heavy sans serif with soft ends, for the names of
 * animated films. Every letter is written with a flat round nib along the lines and curves given
 * here, wider across than up, so that uprights are heavier than bars; strokes that grow out of a stem
 * begin thinner, or the joints would clot. Units: 1000 per em, capitals 700, small letters 510.
 */

type Pt = readonly [number, number];
/** A smooth run of points with the nib's share at its start and end. */
interface Stroke {
  points: Pt[];
  from: number;
  to: number;
  closed?: boolean;
}
type Nib = readonly [number, number];

const CAPITAL: Nib = [75, 62];
const SMALL: Nib = [69, 56];
const DEG = Math.PI / 180;

/** What draws at a given number of segments per quarter circle. */
interface Hand {
  seg: number;
}

/** A curve a little squarer than an ellipse, as heavy round letters are; angles in degrees. */
function arc(h: Hand, cx: number, cy: number, rx: number, ry: number, a0: number, a1: number): Pt[] {
  const n = Math.max(2, Math.ceil((Math.abs(a1 - a0) / 90) * h.seg));
  const out: Pt[] = [];
  const e = 2 / 2.18;
  for (let i = 0; i <= n; i++) {
    const a = (a0 + ((a1 - a0) * i) / n) * DEG;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const x = Math.abs(c) < 1e-9 ? 0 : Math.sign(c) * Math.pow(Math.abs(c), e);
    const y = Math.abs(s) < 1e-9 ? 0 : Math.sign(s) * Math.pow(Math.abs(s), e);
    out.push([cx + rx * x, cy + ry * y]);
  }
  return out;
}

function bend(h: Hand, a: Pt, b: Pt, c: Pt, d: Pt): Pt[] {
  const n = Math.max(3, h.seg);
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const u = 1 - t;
    const [p, q, r, s] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return [p * a[0] + q * b[0] + r * c[0] + s * d[0], p * a[1] + q * b[1] + r * c[1] + s * d[1]] as const;
  });
}

const run = (points: Pt[], from = 1, to = 1): Stroke => ({ points, from, to });
/** Straight strokes from point to point, each with its own round ends: soft corners. */
const lines = (...p: Pt[]): Stroke[] => p.slice(1).map((q, i) => run([p[i], q]));
const ring = (h: Hand, cx: number, cy: number, rx: number, ry: number): Stroke => ({
  points: arc(h, cx, cy, rx, ry, 0, 360).slice(0, -1),
  from: 1,
  to: 1,
  closed: true,
});

/** The outline of a nib moved along a stroke. */
function ink(h: Hand, s: Stroke, nib: Nib): Shape {
  const pts = s.points;
  const n = pts.length;
  const side = (i: number, sign: 1 | -1): Vec2 => {
    const a = pts[s.closed ? (i + n - 1) % n : Math.max(0, i - 1)];
    const b = pts[s.closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
    const [nx, ny] = [-(b[1] - a[1]) * sign, (b[0] - a[0]) * sign];
    const k = s.from + ((s.to - s.from) * i) / Math.max(1, n - 1);
    const len = Math.hypot(nib[0] * nx, nib[1] * ny) || 1;
    return [pts[i][0] + (nib[0] * nib[0] * nx * k) / len, pts[i][1] + (nib[1] * nib[1] * ny * k) / len];
  };
  const left = pts.map((_, i) => side(i, 1));
  const right = pts.map((_, i) => side(i, -1));
  if (s.closed) return difference(polygon(right), polygon(left));
  // half the nib round each end
  const cap = (i: number, k: number, away: Pt): Vec2[] => {
    const from = Math.atan2(nib[1] * -away[0], nib[0] * away[1]);
    const n = h.seg * 2;
    return Array.from({ length: n - 1 }, (_, j): Vec2 => {
      const a = from + ((j + 1) / n) * Math.PI;
      return [pts[i][0] + nib[0] * k * Math.cos(a), pts[i][1] + nib[1] * k * Math.sin(a)];
    });
  };
  const [p, q, y, z] = [pts[0], pts[1], pts[n - 2], pts[n - 1]];
  return polygon([
    ...right,
    ...cap(n - 1, s.to, [z[0] - y[0], z[1] - y[1]]),
    ...left.reverse(),
    ...cap(0, s.from, [p[0] - q[0], p[1] - q[1]]),
  ]);
}

function dot(h: Hand, x: number, y: number, rx: number, ry = rx): Shape {
  const n = h.seg * 4;
  return polygon(
    Array.from({ length: n }, (_, i): Vec2 => {
      const a = (i / n) * 2 * Math.PI;
      return [x + rx * Math.cos(a), y + ry * Math.sin(a)];
    }),
  );
}

interface Letter {
  adv: number;
  nib?: Nib;
  strokes?(h: Hand): Stroke[];
  /** What is no stroke: dots. */
  more?(h: Hand): Shape[];
}

// ---------------------------------------------------------------------------- shared parts

/** Skeletons: baseline and top of the capitals; of the small letters; ascenders and descenders. */
const [B, T] = [62, 638];
const [b0, x0, a0, d0] = [56, 454, 684, -148];
const thin = 0.74;

const bowl = (h: Hand, cx: number): Stroke => ring(h, cx, 255, 184, 208);
const arch = (h: Hand, x: number, w: number): Stroke[] => [
  run(arc(h, x + w / 2, 285, w / 2, 178, 172, 0), thin, 1),
  ...lines([x + w, 285], [x + w, b0]),
];
const tittle = (h: Hand, x: number): Shape => dot(h, x, 652, 82, 76);
/** A drop, as commas and quotes are: heavy at one end, thin at the other. */
const drop = (h: Hand, x: number, y: number, up = false): Stroke =>
  up
    ? run(bend(h, [x, y], [x - 12, y + 40], [x + 6, y + 88], [x + 40, y + 122]), 1.02, 0.42)
    : run(bend(h, [x, y], [x + 12, y - 40], [x - 6, y - 88], [x - 40, y - 122]), 1.02, 0.42);

const LETTERS: Record<string, Letter> = {
  ' ': { adv: 250 },
  '\u00a0': { adv: 250 },
  A: {
    adv: 700,
    strokes: () => [
      ...lines([106, B], [350, T], [594, B]),
      run(
        [
          [190, 216],
          [510, 216],
        ],
        0.9,
        0.9,
      ),
    ],
  },
  B: {
    adv: 660,
    strokes: (h) => [
      ...lines([137, B], [137, T], [335, T]),
      run(arc(h, 335, 502, 148, 136, 90, -90)),
      ...lines([335, 366], [137, 366]),
      ...lines([340, 366], [350, 366]),
      run(arc(h, 350, 214, 180, 152, 90, -90)),
      ...lines([350, B], [137, B]),
    ],
  },
  C: { adv: 690, strokes: (h) => [run(arc(h, 390, 350, 268, 298, 46, 314))] },
  D: {
    adv: 735,
    strokes: (h) => [
      ...lines([320, B], [137, B], [137, T], [320, T]),
      run(arc(h, 320, 350, 280, 288, 90, -90)),
    ],
  },
  E: {
    adv: 575,
    strokes: () => [...lines([455, T], [137, T], [137, B], [465, B]), ...lines([137, 356], [415, 356])],
  },
  F: { adv: 545, strokes: () => [...lines([455, T], [137, T], [137, B]), ...lines([137, 346], [410, 346])] },
  G: {
    adv: 765,
    strokes: (h) => [run(arc(h, 390, 350, 268, 298, 48, 338)), ...lines([640, 245], [640, 322], [440, 322])],
  },
  H: {
    adv: 730,
    strokes: () => [
      ...lines([137, B], [137, T]),
      ...lines([593, B], [593, T]),
      ...lines([137, 356], [593, 356]),
    ],
  },
  I: { adv: 274, strokes: () => lines([137, B], [137, T]) },
  J: {
    adv: 540,
    strokes: (h) => [...lines([403, T], [403, 230]), run(arc(h, 243, 230, 160, 178, 360, 192))],
  },
  K: {
    adv: 670,
    strokes: () => [
      ...lines([137, B], [137, T]),
      ...lines([545, T], [215, 330]),
      ...lines([290, 392], [570, B]),
    ],
  },
  L: { adv: 540, strokes: () => lines([137, T], [137, B], [440, B]) },
  M: { adv: 850, strokes: () => lines([133, B], [140, T], [425, 215], [710, T], [717, B]) },
  N: { adv: 740, strokes: () => lines([137, B], [137, T], [603, B], [603, T]) },
  O: { adv: 780, strokes: (h) => [ring(h, 390, 350, 272, 298)] },
  P: {
    adv: 630,
    strokes: (h) => [
      ...lines([137, B], [137, T], [335, T]),
      run(arc(h, 335, 456, 172, 182, 90, -90)),
      ...lines([335, 274], [137, 274]),
    ],
  },
  Q: { adv: 780, strokes: (h) => [ring(h, 390, 350, 272, 298), ...lines([465, 190], [630, 38])] },
  R: {
    adv: 665,
    strokes: (h) => [
      ...lines([137, B], [137, T], [335, T]),
      run(arc(h, 335, 462, 170, 176, 90, -90)),
      ...lines([335, 286], [137, 286]),
      ...lines([345, 286], [555, B]),
    ],
  },
  S: {
    adv: 640,
    strokes: (h) => [
      run([
        ...arc(h, 322, 494, 184, 154, 26, 180),
        ...bend(h, [138, 494], [138, 330], [508, 392], [508, 212]).slice(1),
        ...arc(h, 314, 212, 194, 160, 0, -152).slice(1),
      ]),
    ],
  },
  T: { adv: 620, strokes: () => [...lines([102, T], [518, T]), ...lines([310, T], [310, B])] },
  U: {
    adv: 725,
    strokes: (h) => [run([[134, T], ...arc(h, 362, 290, 228, 238, 180, 360), [590, T]])],
  },
  V: { adv: 680, strokes: () => lines([98, T], [340, B], [582, T]) },
  W: { adv: 960, strokes: () => lines([98, T], [278, B], [480, 560], [682, B], [862, T]) },
  X: { adv: 680, strokes: () => [...lines([108, T], [572, B]), ...lines([560, T], [120, B])] },
  Y: { adv: 660, strokes: () => [...lines([98, T], [330, 318], [562, T]), ...lines([330, 318], [330, B])] },
  Z: { adv: 645, strokes: () => lines([115, T], [525, T], [112, B], [540, B]) },

  a: { adv: 610, nib: SMALL, strokes: (h) => [bowl(h, 298), ...lines([482, x0], [482, b0])] },
  b: { adv: 610, nib: SMALL, strokes: (h) => [bowl(h, 312), ...lines([128, a0], [128, b0])] },
  c: { adv: 535, nib: SMALL, strokes: (h) => [run(arc(h, 298, 255, 184, 208, 46, 314))] },
  d: { adv: 610, nib: SMALL, strokes: (h) => [bowl(h, 298), ...lines([482, a0], [482, b0])] },
  e: {
    adv: 595,
    nib: SMALL,
    strokes: (h) => [
      run(
        [
          [125, 228],
          [474, 284],
        ],
        0.84,
        0.84,
      ),
      run(arc(h, 298, 255, 184, 208, 8, 318)),
    ],
  },
  f: {
    adv: 400,
    nib: SMALL,
    strokes: (h) => [
      run([...bend(h, [372, 676], [270, 706], [190, 660], [190, 540]), [190, b0]]),
      ...lines([82, 440], [330, 440]),
    ],
  },
  g: {
    adv: 610,
    nib: SMALL,
    strokes: (h) => [bowl(h, 298), run([[482, x0], ...arc(h, 300, 10, 182, 162, 0, -146)])],
  },
  h: { adv: 602, nib: SMALL, strokes: (h) => [...lines([128, a0], [128, b0]), ...arch(h, 128, 346)] },
  i: { adv: 256, nib: SMALL, strokes: () => lines([128, x0], [128, b0]), more: (h) => [tittle(h, 128)] },
  j: {
    adv: 262,
    nib: SMALL,
    strokes: (h) => [run([[134, x0], ...arc(h, 24, -30, 110, 122, 0, -92)])],
    more: (h) => [tittle(h, 134)],
  },
  k: {
    adv: 560,
    nib: SMALL,
    strokes: () => [
      ...lines([128, a0], [128, b0]),
      ...lines([446, x0], [196, 238]),
      ...lines([262, 292], [470, b0]),
    ],
  },
  l: {
    adv: 292,
    nib: SMALL,
    strokes: (h) => [run([[128, a0], ...bend(h, [128, 190], [128, 96], [150, 62], [212, 58])])],
  },
  m: {
    adv: 900,
    nib: SMALL,
    strokes: (h) => [...lines([128, x0], [128, b0]), ...arch(h, 128, 322), ...arch(h, 450, 322)],
  },
  n: { adv: 602, nib: SMALL, strokes: (h) => [...lines([128, x0], [128, b0]), ...arch(h, 128, 346)] },
  o: { adv: 596, nib: SMALL, strokes: (h) => [bowl(h, 298)] },
  p: { adv: 610, nib: SMALL, strokes: (h) => [bowl(h, 312), ...lines([128, x0], [128, d0])] },
  q: { adv: 610, nib: SMALL, strokes: (h) => [bowl(h, 298), ...lines([482, x0], [482, d0])] },
  r: {
    adv: 425,
    nib: SMALL,
    strokes: (h) => [...lines([128, x0], [128, b0]), run(arc(h, 312, 270, 184, 190, 170, 68), thin, 1)],
  },
  s: {
    adv: 505,
    nib: SMALL,
    strokes: (h) => [
      run(
        [
          ...arc(h, 254, 350, 134, 112, 24, 180),
          ...bend(h, [120, 350], [120, 230], [390, 282], [390, 156]).slice(1),
          ...arc(h, 246, 156, 144, 110, 0, -154).slice(1),
        ],
        0.95,
        0.95,
      ),
    ],
  },
  t: {
    adv: 420,
    nib: SMALL,
    strokes: (h) => [
      run([[196, 600], ...bend(h, [196, 200], [196, 90], [240, 46], [338, 64])]),
      ...lines([82, 440], [334, 440]),
    ],
  },
  u: {
    adv: 602,
    nib: SMALL,
    strokes: (h) => [
      ...lines([128, x0], [128, 225]),
      run(arc(h, 301, 225, 173, 178, 180, 352), 1, thin),
      ...lines([474, x0], [474, b0]),
    ],
  },
  v: { adv: 556, nib: SMALL, strokes: () => lines([90, x0], [278, b0], [466, x0]) },
  w: { adv: 800, nib: SMALL, strokes: () => lines([90, x0], [240, b0], [400, 400], [560, b0], [710, x0]) },
  x: {
    adv: 562,
    nib: SMALL,
    strokes: () => [...lines([100, x0], [464, b0]), ...lines([456, x0], [106, b0])],
  },
  y: {
    adv: 560,
    nib: SMALL,
    strokes: (h) => [
      ...lines([90, x0], [284, 82]),
      run([[470, x0], [300, 60], ...bend(h, [284, 20], [244, -86], [208, -146], [112, -142]).slice(1)]),
    ],
  },
  z: { adv: 540, nib: SMALL, strokes: () => lines([108, x0], [420, x0], [108, b0], [436, b0]) },

  '0': { adv: 640, strokes: (h) => [ring(h, 320, 350, 206, 298)] },
  '1': { adv: 440, strokes: () => lines([106, 516], [280, T], [280, B]) },
  '2': {
    adv: 610,
    strokes: (h) => [
      run([
        ...arc(h, 298, 456, 184, 190, 158, 0),
        ...bend(h, [482, 456], [482, 330], [330, 250], [112, B]).slice(1),
      ]),
      ...lines([112, B], [505, B]),
    ],
  },
  '3': {
    adv: 610,
    strokes: (h) => [
      run(arc(h, 286, 498, 162, 148, 146, -90)),
      ...lines([250, 356], [290, 356]),
      run(arc(h, 288, 208, 194, 154, 88, -150)),
    ],
  },
  '4': {
    adv: 650,
    strokes: () => [...lines([352, T], [100, 208], [556, 208]), ...lines([420, 400], [420, B])],
  },
  '5': {
    adv: 610,
    strokes: (h) => [
      ...lines([468, T], [164, T], [142, 372]),
      run([[142, 372], ...arc(h, 292, 240, 198, 186, 118, -150).slice(2)]),
    ],
  },
  '6': {
    adv: 630,
    strokes: (h) => [
      ring(h, 318, 240, 192, 186),
      run([...bend(h, [418, T], [250, 560], [126, 420], [126, 240])]),
    ],
  },
  '7': { adv: 570, strokes: () => lines([98, T], [470, T], [215, B]) },
  '8': { adv: 630, strokes: (h) => [ring(h, 315, 502, 156, 142), ring(h, 315, 210, 194, 156)] },
  '9': {
    adv: 630,
    strokes: (h) => [
      ring(h, 312, 460, 192, 186),
      run([...bend(h, [212, B], [380, 140], [504, 280], [504, 460])]),
    ],
  },

  '.': { adv: 246, more: (h) => [dot(h, 123, 78, 82, 78)] },
  ',': { adv: 246, strokes: (h) => [drop(h, 132, 76)] },
  ':': { adv: 256, more: (h) => [dot(h, 128, 78, 82, 78), dot(h, 128, 400, 82, 78)] },
  ';': { adv: 256, strokes: (h) => [drop(h, 137, 76)], more: (h) => [dot(h, 128, 400, 82, 78)] },
  '!': {
    adv: 270,
    strokes: () => [
      run(
        [
          [135, T],
          [135, 272],
        ],
        1.05,
        0.72,
      ),
    ],
    more: (h) => [dot(h, 135, 80, 82, 80)],
  },
  '?': {
    adv: 560,
    strokes: (h) => [
      run([
        ...arc(h, 272, 486, 170, 156, 160, -30),
        ...bend(h, [418, 402], [380, 344], [272, 346], [272, 262]).slice(1),
      ]),
    ],
    more: (h) => [dot(h, 272, 80, 82, 80)],
  },
  '-': { adv: 400, strokes: () => lines([125, 262], [275, 262]) },
  '\u2013': { adv: 600, strokes: () => lines([125, 262], [475, 262]) },
  '\u2014': { adv: 860, strokes: () => lines([125, 262], [735, 262]) },
  '\u2026': { adv: 780, more: (h) => [130, 390, 650].map((x) => dot(h, x, 78, 82, 78)) },
  '\u2022': { adv: 380, more: (h) => [dot(h, 190, 320, 104, 100)] },
  '·': { adv: 260, more: (h) => [dot(h, 130, 300, 80, 76)] },
  "'": {
    adv: 240,
    strokes: () => [
      run(
        [
          [120, T],
          [120, 500],
        ],
        0.98,
        0.62,
      ),
    ],
  },
  '"': {
    adv: 440,
    strokes: () => [
      run(
        [
          [122, T],
          [122, 500],
        ],
        0.98,
        0.62,
      ),
      run(
        [
          [318, T],
          [318, 500],
        ],
        0.98,
        0.62,
      ),
    ],
  },
  '\u2019': { adv: 246, strokes: (h) => [drop(h, 134, 624)] },
  '\u2018': { adv: 246, strokes: (h) => [drop(h, 112, 506, true)] },
  '\u201d': { adv: 456, strokes: (h) => [drop(h, 134, 624), drop(h, 344, 624)] },
  '\u201c': { adv: 456, strokes: (h) => [drop(h, 112, 506, true), drop(h, 322, 506, true)] },
  '\u201a': { adv: 246, strokes: (h) => [drop(h, 132, 76)] },
  '\u201e': { adv: 456, strokes: (h) => [drop(h, 134, 76), drop(h, 344, 76)] },
  '(': { adv: 370, strokes: (h) => [run(bend(h, [280, 706], [90, 520], [90, 110], [280, -76]), 0.86, 0.86)] },
  ')': { adv: 370, strokes: (h) => [run(bend(h, [90, 706], [280, 520], [280, 110], [90, -76]), 0.86, 0.86)] },
  '/': {
    adv: 480,
    strokes: () => [
      run(
        [
          [100, -20],
          [380, 706],
        ],
        0.86,
        0.86,
      ),
    ],
  },
  '+': { adv: 600, strokes: () => [...lines([124, 310], [476, 310]), ...lines([300, 142], [300, 478])] },
  '=': { adv: 600, strokes: () => [...lines([124, 412], [476, 412]), ...lines([124, 206], [476, 206])] },
  '%': {
    adv: 900,
    nib: SMALL,
    strokes: (h) => [
      ring(h, 235, 500, 112, 134),
      ring(h, 665, 196, 112, 134),
      run(
        [
          [620, 654],
          [280, 46],
        ],
        0.86,
        0.86,
      ),
    ],
  },
  '#': {
    adv: 680,
    nib: [58, 50],
    strokes: () => [
      ...lines([265, 640], [195, 60]),
      ...lines([485, 640], [415, 60]),
      ...lines([110, 455], [600, 455]),
      ...lines([80, 245], [570, 245]),
    ],
  },
  '*': {
    adv: 440,
    nib: [50, 46],
    strokes: () => [
      ...lines([220, 650], [220, 410]),
      ...lines([116, 590], [324, 470]),
      ...lines([324, 590], [116, 470]),
    ],
  },
  '&': {
    adv: 745,
    strokes: (h) => [
      run(
        [
          [640, B] as Pt,
          ...bend(h, [240, 440], [150, 540], [210, T + 4], [320, T + 4]),
          ...bend(h, [320, T + 4], [452, T + 4], [470, 500], [350, 420]).slice(1),
          ...bend(h, [350, 420], [250, 354], [120, 320], [120, 206]).slice(1),
          ...bend(h, [120, 206], [120, 20], [520, -40], [612, 330]).slice(1),
        ].slice(1),
        0.88,
        0.88,
      ),
      run(
        [
          [240, 440],
          [636, B],
        ],
        0.88,
        0.88,
      ),
    ],
  },
  ß: {
    adv: 640,
    nib: SMALL,
    strokes: (h) => [
      run(
        [
          [128, b0],
          [128, 500],
          ...bend(h, [128, 520], [128, 740], [466, 740], [452, 540]).slice(1),
          ...bend(h, [452, 540], [446, 440], [330, 440], [330, 380]).slice(1),
          ...bend(h, [330, 380], [330, 300], [520, 300], [520, 170]).slice(1),
          ...bend(h, [520, 170], [520, 40], [380, 30], [290, 70]).slice(1),
        ],
        1,
        0.92,
      ),
    ],
  },
  Æ: {
    adv: 960,
    strokes: () => [
      ...lines([845, T], [470, T], [100, B]),
      ...lines([520, T], [520, B], [850, B]),
      ...lines([520, 356], [800, 356]),
      ...lines([210, 210], [520, 210]),
    ],
  },
  æ: {
    adv: 940,
    nib: SMALL,
    strokes: (h) => [
      bowl(h, 298),
      run(
        [
          [482, 228],
          [820, 284],
        ],
        0.84,
        0.84,
      ),
      run(arc(h, 654, 255, 172, 208, 8, 318)),
      ...lines([482, x0 - 60], [482, b0 + 60]),
    ],
  },
  Ø: {
    adv: 780,
    strokes: (h) => [
      ring(h, 390, 350, 272, 298),
      run(
        [
          [140, 20],
          [640, 680],
        ],
        0.62,
        0.62,
      ),
    ],
  },
  ø: {
    adv: 596,
    nib: SMALL,
    strokes: (h) => [
      bowl(h, 298),
      run(
        [
          [116, 0],
          [480, 510],
        ],
        0.62,
        0.62,
      ),
    ],
  },
  Œ: {
    adv: 1010,
    strokes: (h) => [
      run(arc(h, 390, 350, 272, 298, 78, 282)),
      ...lines([895, T], [560, T], [560, B], [905, B]),
      ...lines([400, T + 8], [560, T]),
      ...lines([400, B - 8], [560, B]),
      ...lines([560, 356], [850, 356]),
    ],
  },
  œ: {
    adv: 950,
    nib: SMALL,
    strokes: (h) => [
      bowl(h, 298),
      run(
        [
          [482, 228],
          [832, 284],
        ],
        0.84,
        0.84,
      ),
      run(arc(h, 662, 255, 178, 208, 8, 318)),
    ],
  },
  Ł: {
    adv: 560,
    strokes: () => [
      ...lines([157, T], [157, B], [460, B]),
      run(
        [
          [80, 280],
          [330, 410],
        ],
        0.8,
        0.8,
      ),
    ],
  },
  ł: {
    adv: 320,
    nib: SMALL,
    strokes: (h) => [
      run([[146, a0], ...bend(h, [146, 190], [146, 96], [168, 62], [230, 58])]),
      run(
        [
          [66, 306],
          [230, 396],
        ],
        0.8,
        0.8,
      ),
    ],
  },
  Đ: {
    adv: 755,
    strokes: (h) => [
      ...lines([340, B], [157, B], [157, T], [340, T]),
      run(arc(h, 340, 350, 280, 288, 90, -90)),
      run(
        [
          [80, 350],
          [330, 350],
        ],
        0.86,
        0.86,
      ),
    ],
  },
  ı: { adv: 256, nib: SMALL, strokes: () => lines([128, x0], [128, b0]) },
  ȷ: { adv: 262, nib: SMALL, strokes: (h) => [run([[134, x0], ...arc(h, 24, -30, 110, 122, 0, -92)])] },
};

// ---------------------------------------------------------------------------- accents

const A: Nib = [54, 48];
/** An accent over (or under) a letter: its middle, and the lowest its ink may come. */
const ACCENTS: Record<string, (h: Hand, x: number, y: number) => Shape[]> = {
  acute: (h, x, y) => [
    ink(
      h,
      run(
        [
          [x - 32, y + 46],
          [x + 48, y + 112],
        ],
        0.86,
        1.05,
      ),
      A,
    ),
  ],
  grave: (h, x, y) => [
    ink(
      h,
      run(
        [
          [x + 32, y + 46],
          [x - 48, y + 112],
        ],
        0.86,
        1.05,
      ),
      A,
    ),
  ],
  circumflex: (h, x, y) =>
    lines([x - 92, y + 46], [x, y + 116], [x + 92, y + 46]).map((s) => ink(h, s, [48, 44])),
  caron: (h, x, y) =>
    lines([x - 92, y + 116], [x, y + 46], [x + 92, y + 116]).map((s) => ink(h, s, [48, 44])),
  tilde: (h, x, y) => [
    ink(h, run(bend(h, [x - 112, y + 50], [x - 50, y + 150], [x + 50, y - 16], [x + 112, y + 88])), [46, 42]),
  ],
  diaeresis: (h, x, y) => [dot(h, x - 104, y + 68, 66, 62), dot(h, x + 104, y + 68, 66, 62)],
  dot: (h, x, y) => [dot(h, x, y + 72, 74, 70)],
  breve: (h, x, y) => [
    ink(h, run(bend(h, [x - 84, y + 108], [x - 66, y + 26], [x + 66, y + 26], [x + 84, y + 108])), [46, 42]),
  ],
  double: (h, x, y) => [
    ink(
      h,
      run(
        [
          [x - 98, y + 46],
          [x - 42, y + 116],
        ],
        0.86,
        1.02,
      ),
      [48, 44],
    ),
    ink(
      h,
      run(
        [
          [x + 58, y + 46],
          [x + 114, y + 116],
        ],
        0.86,
        1.02,
      ),
      [48, 44],
    ),
  ],
  ring: (h, x, y) => [ink(h, ring(h, x, y + 84, 58, 54), [38, 34])],
  cedilla: (h, x) => [
    ink(
      h,
      run([
        [x - 4, 10],
        [x - 14, -56],
        ...bend(h, [x + 12, -58], [x + 96, -66], [x + 84, -176], [x - 62, -156]),
      ]),
      [36, 32],
    ),
  ],
  ogonek: (h, x) => [
    ink(h, run(bend(h, [x + 10, 30], [x - 70, -60], [x - 60, -170], [x + 70, -146]), 0.9, 1), [42, 36]),
  ],
};

/** Letter → the letter under the accent, the accent, and how far its middle is right of the letter's. */
const ACCENTED: Record<string, [string, string, number]> = {};
const accent = (kind: string, pairs: string, shift = 0): void => {
  const c = Array.from(pairs);
  for (let i = 0; i + 1 < c.length; i += 2) ACCENTED[c[i]] = [c[i + 1], kind, shift];
};
accent('acute', 'ÁAÉEÍIÓOÚUÝYáaéeíıóoúuýyĆCćcŃNńnŚSśsŹZźz', 14);
accent('grave', 'ÀAÈEÌIÒOÙUàaèeìıòoùu', -14);
accent('circumflex', 'ÂAÊEÎIÔOÛUâaêeîıôoûuŴWŵwŶYŷy');
accent('caron', 'ČCčcŠSšsŽZžzŘRřrĚEěeŇNňnĎD');
accent('tilde', 'ÃAÑNÕOãañnõo');
accent('diaeresis', 'ÄAËEÏIÖOÜUŸYäaëeïıöoüuÿy');
accent('dot', 'ŻZżzĖEėeİI');
accent('breve', 'ĞGğgĂAăa');
accent('double', 'ŐOőoŰUűu');
accent('ring', 'ÅAåaŮUůu');
accent('cedilla', 'ÇCçcŞSşs');
accent('ogonek', 'ĄAąaĘEęe');

const isCapital = (ch: string): boolean => ch !== ch.toLowerCase();

/** Points a letter's strokes run through: all of them have to be inked. */
function skeleton(ch: string, h: Hand): Pt[] {
  const l = LETTERS[ch] ?? LETTERS[ACCENTED[ch]?.[0]];
  return (l?.strokes?.(h) ?? []).flatMap((s) => {
    const n = s.points.length;
    return [0.1, 0.35, 0.65, 0.9].map((t): Pt => {
      const i = Math.min(n - 2, Math.floor(t * (n - 1)));
      const f = t * (n - 1) - i;
      const [a, b] = [s.points[i], s.points[i + 1]];
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    });
  });
}

function shapeOf(ch: string, h: Hand): Shape[] {
  const l = LETTERS[ch];
  if (l) return [...(l.strokes?.(h) ?? []).map((s) => ink(h, s, l.nib ?? CAPITAL)), ...(l.more?.(h) ?? [])];
  const a = ACCENTED[ch];
  if (!a) return [];
  const [base, kind, shift] = a;
  const under = kind === 'cedilla' || kind === 'ogonek';
  const middle = LETTERS[base].adv / 2;
  const at = kind === 'ogonek' ? LETTERS[base].adv - (isCapital(base) ? 130 : 128) : middle + shift;
  return [...shapeOf(base, h), ...ACCENTS[kind](h, at, under ? 0 : isCapital(base) ? 742 : 552)];
}

export const ROUNDED_ASCENT = 750;
export const ROUNDED_DESCENT = 250;

export function hasRounded(ch: string): boolean {
  return ch in LETTERS || ch in ACCENTED;
}

export function roundedAdvance(ch: string): number {
  return (LETTERS[ch] ?? LETTERS[ACCENTED[ch]?.[0]] ?? LETTERS.n).adv;
}

function inside(c: readonly Vec2[][], [x, y]: Pt): boolean {
  let odd = false;
  for (const o of c)
    for (let i = 0, j = o.length - 1; i < o.length; j = i++) {
      const [a, b] = [o[i], o[j]];
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) odd = !odd;
    }
  return odd;
}

/** The outlines of a letter, `segments` to a quarter circle. */
export function roundedOutline(ch: string, segments: number): Vec2[][] {
  const h = { seg: Math.max(4, segments) };
  const parts = shapeOf(ch, h);
  if (!parts.length) return [];
  try {
    const one = shapeContours(union(...parts));
    if (one.length && skeleton(ch, h).every((p) => inside(one, p))) return one;
  } catch {
    // (below)
  }
  // strokes that cannot be joined into one outline are laid over each other: it looks the same
  return parts.flatMap((p) => shapeContours(p));
}

/** Thin strokes for the accents another face lacks: a nib `nib` along the points. */
export function thinStroke(points: readonly Pt[], nib: Nib, segments: number): Vec2[][] {
  return shapeContours(ink({ seg: Math.max(4, segments) }, run([...points]), nib));
}

export { ACCENTED as ACCENTED_LETTERS };
