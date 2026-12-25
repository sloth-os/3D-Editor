import type { Vec3 } from '../../math/types';
import { createMesh, type MeshData } from '../../mesh/types';
import { base64Encode } from '../../util/json';
import { CROWD_PARTS, packMatrices, type CrowdBody, type CrowdLoop, type CrowdPart } from './data';

/*
 * Small animals that fly and swim together: a light mesh of a few hundred faces, a handful of bones and a
 * beat of the wings or the tail written as a formula. All look along −Y, with their middle at the origin.
 */

interface Making {
  positions: number[];
  faces: number[][];
  slots: number[];
  colors: number[];
  parts: number[];
  /** Up to two bones and the share of the second for each vertex. */
  hold: [number, number, number][];
}

const making = (): Making => ({ positions: [], faces: [], slots: [], colors: [], parts: [], hold: [] });

type Hold = [number, number, number];

function vertex(m: Making, p: Vec3, color: Vec3, hold: Hold, part: CrowdPart = 'SKIN'): number {
  m.positions.push(...p);
  m.colors.push(...color, 1);
  m.parts.push(CROWD_PARTS.indexOf(part));
  m.hold.push(hold);
  return m.positions.length / 3 - 1;
}

/** A body of rings along Y: `rings` are [y, half width, half height, z of the middle]. */
function tube(
  m: Making,
  rings: readonly (readonly number[])[],
  sides: number,
  color: (y: number, up: number) => Vec3,
  hold: (y: number) => Hold,
  slot = 0,
) {
  const rows = rings.map(([y, w, h, z]) =>
    Array.from({ length: sides }, (_, i) => {
      const a = (i / sides) * Math.PI * 2;
      return vertex(m, [Math.cos(a) * w, y, z + Math.sin(a) * h], color(y, Math.sin(a)), hold(y));
    }),
  );
  const face = (f: number[]) => {
    m.faces.push(f);
    m.slots.push(slot);
  };
  for (let r = 0; r + 1 < rows.length; r++)
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      face([rows[r][i], rows[r + 1][i], rows[r + 1][j], rows[r][j]].reverse());
    }
  face([...rows[0]]);
  face([...rows[rows.length - 1]].reverse());
}

/** A thin sheet with two sides: rows of points, each row from the front to the back. */
function sheet(
  m: Making,
  rows: readonly (readonly Vec3[])[],
  color: (row: number, col: number) => Vec3,
  hold: (row: number) => Hold,
  thick: number,
  slot = 1,
) {
  const side = (z: number) =>
    rows.map((r, i) =>
      r.map((p, k) =>
        vertex(
          m,
          [p[0], p[1], p[2] + z * (k === 0 || k === r.length - 1 || i === rows.length - 1 ? 0.15 : 1)],
          color(i, k),
          hold(i),
        ),
      ),
    );
  const top = side(thick / 2);
  const low = side(-thick / 2);
  const right = rows[rows.length - 1][0][0] > rows[0][0][0];
  for (let i = 0; i + 1 < rows.length; i++)
    for (let k = 0; k + 1 < rows[i].length; k++) {
      const f = [top[i][k], top[i + 1][k], top[i + 1][k + 1], top[i][k + 1]];
      const g = [low[i][k], low[i][k + 1], low[i + 1][k + 1], low[i + 1][k]];
      m.faces.push(right ? f : f.reverse(), right ? g : g.reverse());
      m.slots.push(slot, slot);
    }
}

const turnY = (a: number, at: Vec3): number[] => {
  // about an axis along Y through `at`
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return [c, 0, s, at[0] - c * at[0] - s * at[2], 0, 1, 0, 0, -s, 0, c, at[2] + s * at[0] - c * at[2]];
};
const turnZ = (a: number, y: number): number[] => {
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return [c, -s, 0, s * y, s, c, 0, y - c * y, 0, 0, 1, 0];
};
const turnX = (a: number, at: Vec3): number[] => {
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return [1, 0, 0, 0, 0, c, -s, at[1] - c * at[1] + s * at[2], 0, s, c, at[2] - s * at[1] - c * at[2]];
};
/** a · b of matrices of three rows. */
function times(a: readonly number[], b: readonly number[]): number[] {
  const out: number[] = [];
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 4; c++)
      out.push(
        a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0),
      );
  return out;
}
const lifted = (z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, z];

const TAU = Math.PI * 2;
const loop = (name: string, seconds: number, steps: number, pose: (t: number) => number[][]): CrowdLoop => ({
  name,
  seconds,
  steps,
  data: packMatrices(Array.from({ length: steps }, (_, k) => pose(k / steps).flat()).flat()),
});

function done(
  m: Making,
  bones: number,
  loops: CrowdLoop[],
  height: number,
): { mesh: MeshData; body: CrowdBody } {
  const skin = m.hold.flatMap(([a, b, w]) => {
    const q = Math.round(w * 255);
    return [a, b, 0, 0, 255 - q, q, 0, 0];
  });
  return {
    mesh: createMesh({
      positions: m.positions,
      faces: m.faces,
      faceMaterials: m.slots,
      faceSmooth: m.faces.map(() => true),
      colors: m.colors,
    }),
    body: {
      kind: 'BODY',
      bones,
      skin: base64Encode(Uint8Array.from(skin)),
      parts: base64Encode(Uint8Array.from(m.parts)),
      loops,
      height,
    },
  };
}

interface BirdLook {
  span: number;
  back: Vec3;
  belly: Vec3;
  wing: Vec3;
  tip: Vec3;
  beak: Vec3;
  /** Share of the span the wing is deep at the shoulder. */
  chord: number;
  /** Beats a second, and how far up and down (radians). */
  beat: number;
  swing: number;
  fork?: number;
}

function bird(b: BirdLook) {
  const m = making();
  const s = b.span;
  const long = s * 0.42;
  const w = s * 0.055;
  // beak, head, neck, breast, belly, root of the tail
  const rings = [
    [-0.6, 0.02, 0.02, 0.32],
    [-0.52, 0.2, 0.18, 0.36],
    [-0.5, 0.5, 0.52, 0.42],
    [-0.42, 0.68, 0.7, 0.42],
    [-0.33, 0.6, 0.62, 0.28],
    [-0.2, 0.92, 0.95, 0.06],
    [-0.02, 1.05, 1.05, 0],
    [0.18, 0.8, 0.78, 0.04],
    [0.36, 0.38, 0.34, 0.12],
    [0.46, 0.2, 0.12, 0.16],
  ].map(([y, a, h, z]) => [y * long, a * w, h * w, z * w]);
  const blend = (u: number): Vec3 => [0, 1, 2].map((k) => b.belly[k] + (b.back[k] - b.belly[k]) * u) as never;
  tube(
    m,
    rings,
    10,
    (y, up) => (y < -0.505 * long ? b.beak : blend(Math.min(1, Math.max(0, up * 1.4 + 0.5)))),
    () => [0, 0, 0],
  );
  // eyes
  for (const q of [-1, 1]) {
    tube(
      m,
      [-0.445, -0.43, -0.415].map((y, i) => [
        y * long,
        w * (i === 1 ? 0.13 : 0.03),
        w * (i === 1 ? 0.13 : 0.03),
        w * 0.62,
      ]),
      6,
      () => [0.01, 0.01, 0.012],
      () => [0, 0, 0],
      2,
    );
    shift(m, 18, q * w * 0.58);
  }
  // tail
  const fan = [-1, -0.45, 0, 0.45, 1].map((q): Vec3[] =>
    [0, 0.5, 1].map((u) => [
      q * w * (0.35 + 1.25 * u),
      long * (0.36 + 0.36 * u * (1 - (b.fork ?? 0) * (1 - Math.abs(q)))),
      w * 0.12,
    ]),
  );
  sheet(
    m,
    fan,
    (_, k) => (k > 1 ? b.tip : b.wing),
    () => [5, 0, 0],
    w * 0.08,
  );
  // wings: shoulder, wrist, tip
  const half = s / 2;
  const shoulder = w * 0.7;
  const wrist = half * 0.45;
  const cols = [0, 0.2, 0.6, 1];
  const stations = [
    [shoulder * 0.4, 0, 1],
    [half * 0.22, -0.06, 1],
    [wrist, -0.16, 0.92],
    [half * 0.62, -0.08, 0.76],
    [half * 0.8, 0.12, 0.56],
    [half * 0.94, 0.38, 0.32],
    [half, 0.6, 0.1],
  ];
  for (const q of [1, -1]) {
    const [inner, outer] = q > 0 ? [1, 2] : [3, 4];
    const rows = stations.map(([x, front, deep]): Vec3[] =>
      cols.map((u) => [
        q * x,
        s * b.chord * (front - 0.45 + u * deep) - long * 0.12,
        w * (0.35 + 0.16 * Math.sin(Math.PI * Math.min(1, u * 1.15))),
      ]),
    );
    sheet(
      m,
      rows,
      (i, k) => (i >= 5 || (i >= 3 && k === 3) ? b.tip : k === 0 ? blendTo(b.wing, b.back, 0.5) : b.wing),
      (i) =>
        i === 0
          ? [0, inner, 0.35]
          : i === 1
            ? [inner, inner, 0]
            : i === 2
              ? [inner, outer, 0.5]
              : [outer, outer, 0],
      w * 0.1,
    );
  }
  const pose = (up: number, bend: number, bob: number, tail: number): number[][] => {
    const base = lifted(bob);
    const wing = (q: number) => {
      const inner = times(base, turnY(-q * up, [q * shoulder, 0, w * 0.35]));
      return [inner, times(inner, turnY(-q * bend, [q * wrist, 0, w * 0.4]))];
    };
    return [base, ...wing(1), ...wing(-1), times(base, turnX(tail, [0, long * 0.36, w * 0.12]))];
  };
  const flap = loop('flap', 1 / b.beat, 12, (t) => {
    // down fast with a stretched wing, up with a bent one
    const a = TAU * (t + 0.09 * Math.sin(TAU * t));
    const up = 0.12 + b.swing * Math.cos(a - Math.PI / 2 + 0.2);
    const bend = -0.12 - b.swing * 0.75 * Math.max(-0.35, Math.cos(a + 0.1));
    return pose(up, bend, -Math.sin(a) * w * 0.35 * b.swing, 0.06 * Math.sin(a));
  });
  const glide = loop('glide', 1 / b.beat, 4, (t) => pose(0.16 + 0.015 * Math.sin(TAU * t), -0.1, 0, 0));
  return done(m, 6, [flap, glide], s * 0.4);
}

const blendTo = (a: Vec3, b: Vec3, t: number): Vec3 =>
  [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * t) as never;

/** Moves the last `n` vertices sideways. */
function shift(m: Making, n: number, x: number): void {
  for (let v = m.positions.length / 3 - n; v < m.positions.length / 3; v++) m.positions[v * 3] += x;
}

interface FishLook {
  length: number;
  back: Vec3;
  side: Vec3;
  belly: Vec3;
  fin: Vec3;
  /** Half height and half width of the body, shares of its length. */
  high: number;
  wide: number;
  stripes?: Vec3;
  beat: number;
}

function fish(f: FishLook) {
  const m = making();
  const L = f.length;
  const N = 6;
  const hold = (y: number): Hold => {
    const u = Math.min(N - 1.001, Math.max(0, (y / L + 0.5) * (N - 1)));
    return [Math.floor(u), Math.floor(u) + 1, u - Math.floor(u)];
  };
  const shape = [
    [-0.5, 0.12, 0.14],
    [-0.44, 0.5, 0.45],
    [-0.34, 0.85, 0.75],
    [-0.2, 1, 1],
    [-0.04, 0.95, 0.98],
    [0.1, 0.72, 0.78],
    [0.22, 0.45, 0.5],
    [0.32, 0.2, 0.28],
  ];
  tube(
    m,
    shape.map(([y, w, h]) => [y * L, w * f.wide * L, h * f.high * L, 0]),
    12,
    (y, up) => {
      if (f.stripes && [-0.34, -0.04, 0.22].some((q) => Math.abs(y / L - q) < 0.01)) return f.stripes;
      return up > 0.55 ? f.back : up > -0.5 ? f.side : f.belly;
    },
    hold,
    2,
  );
  for (const q of [-1, 1]) {
    tube(
      m,
      [-0.42, -0.4, -0.38].map((y, i) => [
        y * L,
        L * (i === 1 ? 0.018 : 0.004),
        L * (i === 1 ? 0.018 : 0.004),
        L * f.high * 0.22,
      ]),
      6,
      () => [0.01, 0.01, 0.01],
      () => [0, 0, 0],
      2,
    );
    shift(m, 18, q * L * f.wide * 0.55);
  }
  // tail, back and belly fins stand upright: sheets laid over X are turned up
  const upright = (rows: Vec3[][], color: Vec3) => {
    const before = m.positions.length / 3;
    sheet(
      m,
      rows,
      () => color,
      () => [0, 0, 0],
      L * 0.012,
      1,
    );
    for (let v = before; v < m.positions.length / 3; v++) {
      const [x, y, z] = m.positions.slice(v * 3, v * 3 + 3);
      m.positions.splice(v * 3, 3, -z, y, x);
      m.hold[v] = hold(y);
    }
  };
  const h = f.high * L;
  upright(
    [-1, -0.5, 0, 0.5, 1].map((q) => [
      [q * h * 0.22, 0.3 * L, 0],
      [q * h * 0.7, (0.37 + 0.03 * Math.abs(q)) * L, 0],
      [q * h * 1.25, (0.4 + 0.12 * Math.abs(q)) * L, 0],
    ]),
    f.fin,
  );
  upright(
    [0, 1].map((q) => [
      [h * (0.9 + 0.1 * q), -0.2 * L, 0],
      [h * (0.92 + 0.62 * q), -0.02 * L, 0],
      [h * (0.62 + 0.75 * q), 0.16 * L, 0],
    ]),
    f.fin,
  );
  upright(
    [0, 1].map((q) => [
      [-h * (0.62 + 0.62 * q), 0.12 * L, 0],
      [-h * (0.72 + 0.55 * q), 0.06 * L, 0],
      [-h * (0.9 + 0.1 * q), 0, 0],
    ]),
    f.fin,
  );
  const swim = (name: string, much: number) =>
    loop(name, 1 / f.beat, 12, (t) => {
      // a wave runs from the head to the tail and grows on its way
      const out: number[][] = [];
      let m0 = turnZ(0.05 * much * Math.sin(TAU * t + 0.6), -0.25 * L);
      for (let i = 0; i < N; i++) {
        const y = (i / (N - 1) - 0.5) * L;
        const grow = 0.03 + 0.17 * (i / (N - 1)) ** 1.4;
        if (i) m0 = times(m0, turnZ(much * grow * Math.sin(TAU * (t - i * 0.13)), y - L / (N - 1) / 2));
        out.push(m0);
      }
      return out;
    });
  return done(m, N, [swim('flap', 1), swim('glide', 0.25)], f.high * 2 * L);
}

interface FlyLook {
  span: number;
  wing: Vec3;
  edge: Vec3;
  body: Vec3;
  beat: number;
}

function butterfly(f: FlyLook) {
  const m = making();
  const s = f.span / 2;
  tube(
    m,
    [
      [-0.42, 0.02, 0.02, 0],
      [-0.36, 0.07, 0.07, 0],
      [-0.2, 0.08, 0.08, 0],
      [0, 0.06, 0.06, 0],
      [0.42, 0.02, 0.02, 0],
    ].map((r) => r.map((x) => x * s)),
    6,
    () => f.body,
    () => [0, 0, 0],
  );
  const fore = [
    [0, -0.18, 0.12],
    [0.4, -0.5, 0.05],
    [0.8, -0.78, -0.05],
    [1, -0.72, -0.2],
  ];
  const hind = [
    [0, 0.0, 0.2],
    [0.35, -0.05, 0.62],
    [0.62, 0.02, 0.72],
    [0.78, 0.15, 0.5],
  ];
  for (const q of [1, -1])
    for (const [list, z] of [
      [fore, 0.02],
      [hind, 0],
    ] as const)
      sheet(
        m,
        list.map(([x, a, b]): Vec3[] =>
          [0, 0.4, 0.8, 1].map((u) => [q * x * s, (a + (b - a) * u) * s, z * s]),
        ),
        (i, k) => (i === 3 || k === 3 || k === 0 ? f.edge : f.wing),
        () => [q > 0 ? 1 : 2, 0, 0],
        s * 0.01,
      );
  const pose = (up: number): number[][] => {
    const base = times(lifted(-Math.sin(up) * s * 0.14), turnX(-0.25 + 0.12 * up, [0, 0, 0]));
    return [base, times(base, turnY(-up, [0, 0, 0])), times(base, turnY(up, [0, 0, 0]))];
  };
  return done(
    m,
    3,
    [
      loop('flap', 1 / f.beat, 10, (t) => pose(0.45 + 0.95 * Math.cos(TAU * (t + 0.05 * Math.sin(TAU * t))))),
      loop('glide', 1 / f.beat, 4, () => pose(0.3)),
    ],
    f.span,
  );
}

interface CreatureKind {
  what: string;
  make: () => { mesh: MeshData; body: CrowdBody }[];
  /** Metres a second, half sizes of a flock for each cube root of their number, stray, share of gliding, bank. */
  speed: number;
  room: Vec3;
  wander: number;
  rate: number;
  glide: number;
  bank: number;
  steep: number;
  shape: 'BALL' | 'V' | 'LOOSE';
}

const BIRDS = { wander: 0.5, rate: 0.35, bank: 1, steep: 0.9 } as const;

export const CREATURES = {
  GULLS: {
    what: 'white gulls: slow beats, long glides',
    make: () => [
      bird({
        span: 1.25,
        back: [0.42, 0.46, 0.52],
        belly: [0.85, 0.85, 0.83],
        wing: [0.5, 0.54, 0.6],
        tip: [0.04, 0.04, 0.05],
        beak: [0.75, 0.4, 0.04],
        chord: 0.17,
        beat: 2.4,
        swing: 0.62,
      }),
    ],
    speed: 8,
    room: [2.4, 2.4, 1],
    glide: 0.45,
    shape: 'LOOSE',
    ...BIRDS,
    wander: 1.6,
    rate: 0.22,
  },
  CROWS: {
    what: 'black crows, a loose dark band',
    make: () => [
      bird({
        span: 0.95,
        back: [0.012, 0.012, 0.016],
        belly: [0.02, 0.02, 0.024],
        wing: [0.014, 0.014, 0.02],
        tip: [0.006, 0.006, 0.01],
        beak: [0.02, 0.02, 0.02],
        chord: 0.22,
        beat: 3.4,
        swing: 0.72,
      }),
    ],
    speed: 8.5,
    room: [1.7, 2, 0.7],
    glide: 0.2,
    shape: 'BALL',
    ...BIRDS,
    wander: 0.9,
  },
  PIGEONS: {
    what: 'grey and white pigeons, close together, quick turns',
    make: () =>
      [
        { back: [0.2, 0.23, 0.29], wing: [0.3, 0.33, 0.38], tip: [0.05, 0.055, 0.07] },
        { back: [0.7, 0.69, 0.66], wing: [0.78, 0.77, 0.74], tip: [0.5, 0.5, 0.5] },
      ].map((c) =>
        bird({
          span: 0.66,
          belly: [0.32, 0.34, 0.4],
          beak: [0.12, 0.1, 0.1],
          chord: 0.24,
          beat: 5.5,
          swing: 0.8,
          ...(c as { back: Vec3; wing: Vec3; tip: Vec3 }),
        }),
      ),
    speed: 11,
    room: [0.75, 0.95, 0.4],
    glide: 0.12,
    shape: 'BALL',
    ...BIRDS,
    wander: 0.35,
  },
  SONGBIRDS: {
    what: 'small dark birds in great numbers: a cloud that is drawn out and folds',
    make: () => [
      bird({
        span: 0.36,
        back: [0.07, 0.055, 0.045],
        belly: [0.24, 0.18, 0.12],
        wing: [0.08, 0.06, 0.05],
        tip: [0.03, 0.025, 0.02],
        beak: [0.3, 0.2, 0.05],
        chord: 0.23,
        beat: 8,
        swing: 0.85,
        fork: 0.25,
      }),
    ],
    speed: 9,
    room: [0.55, 0.75, 0.3],
    glide: 0.2,
    shape: 'BALL',
    ...BIRDS,
    wander: 0.4,
  },
  GEESE: {
    what: 'geese in a V, high up',
    make: () => [
      bird({
        span: 1.6,
        back: [0.17, 0.13, 0.1],
        belly: [0.5, 0.46, 0.4],
        wing: [0.2, 0.17, 0.14],
        tip: [0.04, 0.035, 0.03],
        beak: [0.6, 0.22, 0.04],
        chord: 0.18,
        beat: 2.8,
        swing: 0.55,
      }),
    ],
    speed: 13,
    room: [1.35, 1.6, 0.12],
    glide: 0,
    shape: 'V',
    ...BIRDS,
    wander: 0.25,
    rate: 0.2,
  },
  BATS: {
    what: 'bats at dusk: jerky, never straight',
    make: () => [
      bird({
        span: 0.42,
        back: [0.03, 0.022, 0.02],
        belly: [0.06, 0.045, 0.04],
        wing: [0.028, 0.02, 0.02],
        tip: [0.02, 0.014, 0.014],
        beak: [0.03, 0.02, 0.02],
        chord: 0.3,
        beat: 7,
        swing: 0.95,
      }),
    ],
    speed: 5.5,
    room: [0.8, 1, 0.5],
    glide: 0,
    shape: 'LOOSE',
    ...BIRDS,
    wander: 1.1,
    rate: 0.8,
  },
  FISH: {
    what: 'a school of silver fish',
    make: () => [
      fish({
        length: 0.26,
        back: [0.05, 0.12, 0.2],
        side: [0.45, 0.55, 0.6],
        belly: [0.8, 0.82, 0.8],
        fin: [0.18, 0.25, 0.3],
        high: 0.13,
        wide: 0.065,
        beat: 2.6,
      }),
    ],
    speed: 0.9,
    room: [0.17, 0.32, 0.12],
    wander: 0.1,
    rate: 0.35,
    glide: 0.3,
    bank: 0.4,
    steep: 0.5,
    shape: 'BALL',
  },
  REEF_FISH: {
    what: 'orange and yellow fish with bands, about a reef',
    make: () =>
      [
        {
          side: [0.85, 0.2, 0.02],
          back: [0.7, 0.13, 0.02],
          fin: [0.9, 0.3, 0.04],
          stripes: [0.85, 0.85, 0.85],
        },
        { side: [0.85, 0.6, 0.03], back: [0.8, 0.5, 0.03], fin: [0.05, 0.08, 0.2] },
      ].map((c) =>
        fish({
          length: 0.15,
          belly: [0.85, 0.6, 0.35],
          high: 0.22,
          wide: 0.09,
          beat: 3,
          ...(c as unknown as { side: Vec3; back: Vec3; fin: Vec3; stripes?: Vec3 }),
        }),
      ),
    speed: 0.35,
    room: [0.2, 0.25, 0.15],
    wander: 0.35,
    rate: 0.25,
    glide: 0.45,
    bank: 0.3,
    steep: 0.6,
    shape: 'LOOSE',
  },
  BUTTERFLIES: {
    what: 'butterflies: each flutters on a way of its own',
    make: () =>
      [
        { wing: [0.85, 0.25, 0.02], edge: [0.03, 0.015, 0.01] },
        { wing: [0.85, 0.72, 0.12], edge: [0.6, 0.4, 0.05] },
        { wing: [0.12, 0.3, 0.8], edge: [0.02, 0.03, 0.08] },
        { wing: [0.82, 0.82, 0.76], edge: [0.35, 0.35, 0.33] },
      ].map((c) =>
        butterfly({ span: 0.11, body: [0.03, 0.02, 0.015], beat: 6, ...(c as { wing: Vec3; edge: Vec3 }) }),
      ),
    speed: 0.5,
    room: [0.55, 0.55, 0.22],
    wander: 0.7,
    rate: 0.4,
    glide: 0.25,
    bank: 0.6,
    steep: 0.6,
    shape: 'LOOSE',
  },
} as const satisfies Record<string, CreatureKind>;

export type CreatureName = keyof typeof CREATURES;
export const CREATURE_NAMES = Object.keys(CREATURES) as [CreatureName, ...CreatureName[]];
