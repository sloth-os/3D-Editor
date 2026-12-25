import type { Vec2, Vec3 } from '../../math/types';
import { clampNum, smoothstep } from '../../generate/builder';
import { choice, count, flag, metres, share } from '../props/define';
import type { FlatForm } from '../props/stage';
import { hexLinear, makePalette, mixHex } from '../palette';
import { Planner, daylight } from '../planner';
import { Shape, addBevelBox, addDrum, addPanel, arc } from '../shape';
import type { SetPlan } from '../types';
import { finish, r2, setKind, type SetBasics } from './define';

/*
 * STAGE: a place that shows itself as one. A theatre with curtain, painted backdrop and flats, a concert
 * under coloured light, or the seamless sweep of a photo studio, made for titles and for showing one thing.
 */

const params = {
  place: choice(
    ['THEATRE', 'CONCERT', 'STUDIO'] as const,
    'THEATRE',
    'A theatre with a curtain, a concert stage under a truss, or a photo studio with a seamless sweep',
  ),
  curtain: share(0.85, 'How far the curtain is open: 0 closed, 1 drawn to the sides'),
  backdrop: choice(
    ['SKY', 'SUNSET', 'NIGHT', 'FOREST', 'TOWN', 'SEA', 'PLAIN'] as const,
    'SKY',
    'What is painted at the back; in a studio only its colours count',
  ),
  flats: count(0, 12, 6, 'Cut-outs of painted board on the stage, that go with the backdrop'),
  hung: count(0, 10, 3, 'Clouds, stars or a moon on strings'),
  floor: choice(['BOARDS', 'BLACK', 'CHECK'] as const, 'BOARDS', 'The floor of the stage'),
  height: metres(3, 12, 5.4, 'Height of the opening'),
  lamps: count(0, 14, 6, 'Lamps that hang over the stage'),
  spot: share(0.7, 'A spot of light on the middle of the stage'),
  colored: choice(
    ['WARM', 'WHITE', 'BLUE', 'PINK', 'SHOW'] as const,
    'WARM',
    'Colour of the light; SHOW: every lamp another',
  ),
  footlights: flag(true, 'Lamps along the edge of the stage'),
  seats: count(0, 8, 4, 'Rows of seats before the stage, seen from the stage'),
  music: flag(false, 'Loudspeakers, a microphone and drums'),
};

export const STAGE = setKind({
  id: 'STAGE',
  name: 'Stage',
  own_sky: 'lies in a hall: `backdrop` and `colored` of set.update change it',
  description:
    'A theatre stage with a red curtain, painted backdrop and flats, a concert stage under coloured ' +
    'light, or a photo studio with a seamless sweep for titles and for showing one thing',
  variants: {
    THEATRE: { note: 'red curtain, painted sky, hills and trees of board, clouds on strings' },
    CLOSED_CURTAIN: {
      note: 'before the closed curtain, one spot of light: for openings and titles',
      params: { curtain: 0, flats: 0, hung: 0, spot: 1, backdrop: 'PLAIN' },
    },
    STARRY_NIGHT: {
      note: 'a night of paint and paper: moon and stars on strings, waves of board',
      params: { backdrop: 'NIGHT', hung: 8, colored: 'BLUE', floor: 'BLACK' },
    },
    CONCERT: {
      note: 'a truss with lamps in all colours, loudspeakers, a microphone, drums',
      params: {
        place: 'CONCERT',
        backdrop: 'PLAIN',
        flats: 0,
        hung: 0,
        floor: 'BLACK',
        lamps: 10,
        colored: 'SHOW',
        music: true,
        footlights: false,
      },
      basics: { size: 14 },
    },
    STUDIO: {
      note: 'a seamless sweep in one colour with soft light: titles, credits, one thing on show',
      params: {
        place: 'STUDIO',
        flats: 0,
        hung: 0,
        seats: 0,
        footlights: false,
        lamps: 2,
        spot: 0.2,
        colored: 'WHITE',
      },
      basics: { size: 12 },
    },
  },
  basics: { size: 11, season: 'SUMMER', density: 1, age: 0.2, mist: 0 },
  size: [5, 30],
  params,
  plan: (b, p) => (p.place === 'STUDIO' ? studio(b, p) : theatre(b, p)),
});

interface Params {
  place: 'THEATRE' | 'CONCERT' | 'STUDIO';
  curtain: number;
  backdrop: 'SKY' | 'SUNSET' | 'NIGHT' | 'FOREST' | 'TOWN' | 'SEA' | 'PLAIN';
  flats: number;
  hung: number;
  floor: 'BOARDS' | 'BLACK' | 'CHECK';
  height: number;
  lamps: number;
  spot: number;
  colored: 'WARM' | 'WHITE' | 'BLUE' | 'PINK' | 'SHOW';
  footlights: boolean;
  seats: number;
  music: boolean;
}

const COLORS: Record<Params['colored'], string[]> = {
  WARM: ['#ffdcae', '#ffc98c'],
  WHITE: ['#fff4e6', '#eaf2ff'],
  BLUE: ['#a9c4ff', '#6f9cff'],
  PINK: ['#ffc2d6', '#ff8fc0'],
  SHOW: ['#ff4f6d', '#4f8dff', '#ffb52e', '#b04fff', '#2fe0b0'],
};

const SHOW_BEAMS = ['beam_red', 'beam_blue', 'beam', 'beam_violet', 'beam_green'];

/** Colours from the floor up, and the forms painted over them. */
const PAINTINGS: Record<
  Params['backdrop'],
  { up: string[]; layers: string[]; flats: FlatForm[]; hung: FlatForm[] }
> = {
  SKY: {
    up: ['#e4f2ee', '#a8dcf0', '#63b2e2'],
    layers: ['#a9c9a4', '#7fb07a'],
    flats: ['HILLS', 'TREE', 'BUSH', 'TREE', 'HOUSE', 'BUSH'],
    hung: ['CLOUD', 'SUN', 'CLOUD'],
  },
  SUNSET: {
    up: ['#ffe0a3', '#ff9d6e', '#a65a9a'],
    layers: ['#c0688a', '#7d4a7c'],
    flats: ['HILLS', 'FIR', 'BUSH', 'FIR'],
    hung: ['CLOUD', 'CLOUD', 'SUN'],
  },
  NIGHT: {
    up: ['#4f6fae', '#2b3f82', '#141d4d'],
    layers: ['#2c447a', '#1d2f5c'],
    flats: ['WAVES', 'HILLS', 'FIR', 'WAVES'],
    hung: ['MOON', 'STAR', 'STAR', 'CLOUD', 'STAR', 'STAR', 'STAR', 'CLOUD', 'STAR', 'STAR'],
  },
  FOREST: {
    up: ['#e6f0b4', '#a5d08c', '#4f8f72'],
    layers: ['#7db07c', '#4a7f60'],
    flats: ['TREE', 'FIR', 'BUSH', 'FIR', 'TREE', 'BUSH'],
    hung: ['CLOUD', 'SUN'],
  },
  TOWN: {
    up: ['#ffeccb', '#f7c9a8', '#7fb6d9'],
    layers: ['#c99a8f', '#a37482'],
    flats: ['HOUSE', 'TREE', 'HOUSE', 'BUSH', 'HOUSE', 'TREE'],
    hung: ['CLOUD', 'CLOUD', 'SUN'],
  },
  SEA: {
    up: ['#eafaf2', '#9fe0ec', '#4aa5dc'],
    layers: ['#4fa8c9', '#2f80ac'],
    flats: ['WAVES', 'WAVES', 'HILLS', 'WAVES'],
    hung: ['CLOUD', 'SUN', 'CLOUD'],
  },
  PLAIN: {
    up: ['#6a5a86', '#4a4070', '#2b2850'],
    layers: [],
    flats: ['BUSH', 'HOUSE', 'TREE'],
    hung: ['STAR'],
  },
};

const paint = (b: Shape, hex: string, k = 1): void => {
  const c = hexLinear(hex);
  b.tint(Math.min(1, c[0] * k), Math.min(1, c[1] * k), Math.min(1, c[2] * k));
};

/** Cloth in folds between two edges that may lie anywhere at each height. */
function drape(
  b: Shape,
  o: {
    left: (t: number) => number;
    right: (t: number) => number;
    z0: number;
    z1: number;
    y: number;
    folds: number;
    deep: number;
    mat: number;
    rows?: number;
  },
): void {
  const n = o.folds * 8;
  const m = o.rows ?? 14;
  const base = b.vertexCount;
  for (let j = 0; j <= m; j++) {
    const t = j / m;
    const [l, r] = [o.left(t), o.right(t)];
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const f = Math.sin(u * o.folds * Math.PI * 2 + 0.35 * Math.sin(t * 5 + u * 9));
      const deep = o.deep * (0.55 + 0.6 * (1 - t));
      b.tint(0.52 + 0.48 * smoothstep(-0.7, 0.8, -f));
      b.vert([l + (r - l) * u, o.y + f * deep, o.z0 + (o.z1 - o.z0) * t]);
    }
  }
  for (let j = 0; j < m; j++)
    for (let i = 0; i < n; i++) {
      const a = base + j * (n + 1) + i;
      b.face([a, a + 1, a + n + 2, a + n + 1], o.mat, true);
    }
  b.tint(1);
}

function theatre(b: SetBasics, p: Params): SetPlan {
  const show = p.place === 'CONCERT';
  const palette = makePalette(
    {
      floor: p.floor === 'BLACK' ? '#3a3a44' : p.floor === 'CHECK' ? '#efe6d6' : '#b98654',
      floor_b: p.floor === 'BLACK' ? '#33333c' : p.floor === 'CHECK' ? '#7d3b3f' : '#a5744a',
      stone_c: '#efe3cf',
      cloth: '#b3242f',
    },
    b.palette,
  );
  const pl = new Planner(b.seed);
  const s = pl.rng(0x7374).chance(0.5) ? 1 : -1;
  const rng = pl.rng(0x7375);
  // half of the opening, depth from the curtain line at y = 0 to the backdrop
  const hx = b.size / 2;
  const deep = clampNum(b.size * 0.62, 3.6, 16);
  const H = Math.min(p.height, b.size * 0.8);
  const lip = clampNum(b.size * 0.13, 1.1, 2.6);
  const step = 0.9;

  // ------------------------------------------------------------ the stage
  const floor = new Shape();
  const [x1, y0, y1] = [hx + 2.4, -lip, deep + 0.5];
  if (p.floor === 'CHECK') {
    const n = Math.round((2 * x1) / 0.9);
    const m = Math.round((y1 - y0) / 0.9);
    for (let j = 0; j < m; j++)
      for (let i = 0; i < n; i++) {
        const [a, c, d, e] = [
          -x1 + (2 * x1 * i) / n,
          -x1 + (2 * x1 * (i + 1)) / n,
          y0 + ((y1 - y0) * j) / m,
          y0 + ((y1 - y0) * (j + 1)) / m,
        ];
        floor.tint(rng.range(0.92, 1));
        floor.face(
          [floor.vert([a, d, 0]), floor.vert([c, d, 0]), floor.vert([c, e, 0]), floor.vert([a, e, 0])],
          (i + j) % 2,
        );
      }
  } else {
    // boards that run to the back, joined at different depths
    const n = Math.round((2 * x1) / 0.2);
    for (let i = 0; i < n; i++) {
      const [a, c] = [-x1 + (2 * x1 * i) / n + 0.004, -x1 + (2 * x1 * (i + 1)) / n - 0.004];
      let y = y0;
      let k = 0;
      while (y < y1 - 0.01) {
        const e = Math.min(y1, y + (k ? 3 : 1 + 2 * rng.next()));
        floor.tint(rng.range(0.8, 1));
        floor.face(
          [
            floor.vert([a, y + 0.004, 0]),
            floor.vert([c, y + 0.004, 0]),
            floor.vert([c, e, 0]),
            floor.vert([a, e, 0]),
          ],
          rng.next() < 0.4 ? 1 : 0,
        );
        y = e;
        k++;
      }
    }
    floor.tint(0.35);
    floor.face(
      [
        floor.vert([-x1, y0, -0.006]),
        floor.vert([x1, y0, -0.006]),
        floor.vert([x1, y1, -0.006]),
        floor.vert([-x1, y1, -0.006]),
      ],
      1,
    );
  }
  floor.tint(1);
  pl.shape({
    key: 'floor',
    label: 'Stage Floor',
    layer: 'ground',
    shape: floor,
    slots: ['floor', 'floor_b'],
  });
  const front = new Shape();
  addBevelBox(front, [-x1, y0 - 0.1, -0.1], [x1, y0 + 0.02, 0.02], 0.02, { mat: 1 });
  addBevelBox(front, [-x1, y0 - 0.05, -step], [x1, y0, -0.08], 0.01, { mat: 0 });
  for (let i = 0; i <= Math.round(x1); i++) {
    const x = -x1 + (2 * x1 * i) / Math.round(x1);
    addBevelBox(front, [x - 0.07, y0 - 0.09, -step], [x + 0.07, y0 - 0.02, -0.1], 0.015, { mat: 1 });
  }
  pl.shape({
    key: 'stage_front',
    label: 'Front of the Stage',
    shape: front,
    slots: show ? ['black', 'steel'] : ['wood_b', 'brass'],
  });
  // the hall before it
  const hall = new Shape();
  const far = -lip - 9;
  hall.face(
    [
      hall.vert([-x1 - 3, far - 3, -step]),
      hall.vert([x1 + 3, far - 3, -step]),
      hall.vert([x1 + 3, y0, -step]),
      hall.vert([-x1 - 3, y0, -step]),
    ],
    0,
  );
  hall.tint(0.7);
  for (const q of [-1, 1]) {
    const v = [
      [y0, -step],
      [far - 3, -step],
      [far - 3, H + 2.6],
      [y0, H + 2.6],
    ].map(([y, z]) => hall.vert([q * (x1 + 3), y, z]));
    hall.face(q > 0 ? v.reverse() : v, 1, false);
  }
  hall.face(
    [
      [-x1 - 3, -step],
      [x1 + 3, -step],
      [x1 + 3, H + 2.6],
      [-x1 - 3, H + 2.6],
    ]
      .map(([x, z]) => hall.vert([x, far - 3, z]))
      .reverse(),
    1,
    false,
  );
  pl.shape({
    key: 'hall_floor',
    label: 'Floor of the Hall',
    layer: 'ground',
    shape: hall,
    slots: ['curtain_b', 'wood_b'],
    one_sided: true,
  });

  // ------------------------------------------------------------ frame and curtain
  const frame = new Shape();
  if (!show) {
    const w = 0.75;
    const top = H + 0.75;
    for (const q of [-1, 1]) {
      addBevelBox(frame, [q > 0 ? hx : -hx - w, -0.45, 0], [q > 0 ? hx + w : -hx, 0, H + 0.02], 0.03, {
        mat: 0,
      });
      addBevelBox(
        frame,
        [q > 0 ? hx + 0.14 : -hx - w + 0.14, -0.52, 0.55],
        [q > 0 ? hx + w - 0.14 : -hx - 0.14, -0.44, H - 0.4],
        0.02,
        { mat: 1 },
      );
      addBevelBox(
        frame,
        [q > 0 ? hx - 0.06 : -hx - w - 0.06, -0.55, 0],
        [q > 0 ? hx + w + 0.06 : -hx + 0.06, 0.02, 0.4],
        0.04,
        { mat: 1 },
      );
      // what lies beyond the frame
      addPanel(
        frame,
        q > 0
          ? [
              [hx + w, -step],
              [x1 + 3, -step],
              [x1 + 3, H + 2.6],
              [hx + w, H + 2.6],
            ]
          : [
              [-x1 - 3, -step],
              [-hx - w, -step],
              [-hx - w, H + 2.6],
              [-x1 - 3, H + 2.6],
            ],
        -0.3,
        -0.05,
        { mat: 2 },
      );
    }
    // a flat arch with a shield
    addPanel(
      frame,
      [
        [-hx - w, H],
        [hx + w, H],
        [hx + w, top],
        ...arc(0, top, hx * 0.5, 0, Math.PI, 16, 0.45),
        [-hx - w, top],
      ],
      -0.45,
      0,
      { mat: 0 },
    );
    addBevelBox(frame, [-hx - w - 0.05, -0.53, H - 0.03], [hx + w + 0.05, 0.02, H + 0.12], 0.03, { mat: 1 });
    addPanel(
      frame,
      [
        [-x1 - 3, H + 0.7],
        [x1 + 3, H + 0.7],
        [x1 + 3, H + 2.6],
        [-x1 - 3, H + 2.6],
      ],
      -0.3,
      -0.05,
      { mat: 2 },
    );
    const round = (r: number, points: number, sharp: number): Vec2[] =>
      Array.from({ length: points }, (_, i): Vec2 => {
        const a = Math.PI / 2 + (i / points) * Math.PI * 2;
        const e = i % 2 ? r * sharp : r;
        return [Math.cos(a) * e, top + 0.02 + Math.sin(a) * e];
      });
    addPanel(frame, round(0.46, 32, 1), -0.56, -0.44, { mat: 1 });
    addPanel(frame, round(0.38, 32, 1), -0.565, -0.55, { mat: 2 });
    addPanel(frame, round(0.31, 10, 0.44), -0.6, -0.56, { mat: 1 });
    pl.shape({
      key: 'frame',
      label: 'Frame of the Stage',
      shape: frame,
      slots: ['stone_c', 'brass', 'wood_b'],
    });

    const open = p.curtain;
    for (const q of [-1, 1]) {
      // two objects: scaled about their outer edges they open and close
      const cloth = new Shape();
      // the inner edge: a straight fall when closed, bound to the side when open
      const inner = (t: number): number => {
        const bound = 0.34 + 0.66 * smoothstep(0.3, 1, t) ** 1.2 + 0.16 * smoothstep(0.26, 0, t);
        const w0 = hx * (1 - open * (1 - 0.42 * bound));
        return q * (hx + 0.3 - w0 - 0.3 * (1 - open));
      };
      const outer = (): number => q * (hx + 0.3);
      drape(cloth, {
        left: q < 0 ? outer : inner,
        right: q < 0 ? inner : outer,
        z0: 0.02,
        z1: H + 0.15,
        y: 0.42 + 0.02 * q,
        folds: Math.max(5, Math.round(hx * 2.2)),
        deep: 0.07 + 0.05 * open,
        mat: 0,
        rows: 20,
      });
      if (open > 0.4) {
        const [i0, i1] = [inner(0.3), outer()];
        const z = H * 0.31;
        addBevelBox(
          cloth,
          [Math.min(i0, i1) - 0.03, 0.24, z - 0.07],
          [Math.max(i0, i1) + 0.03, 0.6, z + 0.07],
          0.03,
          { mat: 1 },
        );
      }
      pl.shape({
        key: q < 0 ? 'curtain_left' : 'curtain_right',
        label: q < 0 ? 'Left Curtain' : 'Right Curtain',
        layer: 'dressing',
        shape: cloth,
        slots: ['stage_curtain', 'brass'],
      });
    }
    const cloth = new Shape();
    // the short curtain on top, in bows with a golden hem
    const bows = Math.max(3, Math.round(hx * 0.9)) | 1;
    for (let i = 0; i < bows; i++) {
      const [a, c2] = [
        -hx - 0.2 + ((2 * hx + 0.4) * i) / bows,
        -hx - 0.2 + ((2 * hx + 0.4) * (i + 1)) / bows,
      ];
      const n = 14;
      const m = 7;
      const base = cloth.vertexCount;
      for (let j = 0; j <= m; j++)
        for (let k = 0; k <= n; k++) {
          const [u, t] = [k / n, j / m];
          const sag = 0.5 + 0.42 * Math.sin(u * Math.PI);
          const f = Math.sin(t * 13 - 2.2 * Math.sin(u * Math.PI));
          cloth.tint(0.6 + 0.4 * smoothstep(-1, 0.8, f));
          cloth.vert([
            a + (c2 - a) * u,
            0.12 - 0.09 * Math.sin(u * Math.PI) - 0.025 * f,
            H + 0.15 - sag * t * Math.min(1.1, H * 0.2) * 1.25,
          ]);
        }
      for (let j = 0; j < m; j++)
        for (let k = 0; k < n; k++) {
          const v = base + j * (n + 1) + k;
          cloth.face([v + n + 1, v + n + 2, v + 1, v], j === m - 1 ? 1 : 0, true);
        }
      cloth.tint(1);
    }
    pl.shape({
      key: 'valance',
      label: 'Short Curtain',
      layer: 'dressing',
      shape: cloth,
      slots: ['stage_curtain', 'brass'],
    });
  }

  // ------------------------------------------------------------ side curtains, backdrop
  const legs = new Shape();
  const rows = show ? 1 : Math.max(2, Math.round(deep / 2.6));
  for (let i = 0; i < rows; i++) {
    const y = show ? deep : 1.5 + ((deep - 2) * i) / Math.max(1, rows - 1);
    const inner = hx * (0.98 - 0.05 * i);
    if (show)
      drape(legs, {
        left: () => -x1,
        right: () => x1,
        z0: 0,
        z1: H + 1.4,
        y,
        folds: Math.round(x1 * 2.4),
        deep: 0.07,
        mat: 0,
      });
    else {
      for (const q of [-1, 1])
        drape(legs, {
          left: () => (q < 0 ? -x1 : inner),
          right: () => (q < 0 ? -inner : x1),
          z0: 0,
          z1: H + 1.2,
          y,
          folds: 5,
          deep: 0.06,
          mat: 0,
          rows: 8,
        });
      drape(legs, {
        left: () => -x1,
        right: () => x1,
        z0: H - 0.25 - 0.1 * i,
        z1: H + 1.4,
        y: y - 0.1,
        folds: Math.round(x1 * 1.6),
        deep: 0.05,
        mat: 0,
        rows: 3,
      });
    }
  }
  pl.shape({ key: 'side_curtains', label: 'Side Curtains', shape: legs, slots: ['curtain_b'] });
  const art = PAINTINGS[p.backdrop];
  if (!show) {
    const cloth = new Shape();
    const [n, m] = [36, 22];
    const w = x1 - 0.2;
    const yB = deep + 0.35;
    const top = H + 1.2;
    const base = cloth.vertexCount;
    for (let j = 0; j <= m; j++) {
      const t = j / m;
      const c =
        t < 0.4 ? mixHex(art.up[0], art.up[1], t / 0.4) : mixHex(art.up[1], art.up[2], (t - 0.4) / 0.6);
      for (let i = 0; i <= n; i++) {
        const x = -w + (2 * w * i) / n;
        // brush strokes
        paint(cloth, c, 0.95 + 0.05 * Math.sin(i * 1.9 + j * 2.7) * Math.sin(i * 0.7 - j));
        cloth.vert([x, yB + 0.03 * Math.sin(x * 2.2), top * t]);
      }
    }
    for (let j = 0; j < m; j++)
      for (let i = 0; i < n; i++) {
        const a = base + j * (n + 1) + i;
        cloth.face([a, a + 1, a + n + 2, a + n + 1], 0, true);
      }
    art.layers.forEach((c, k) => {
      const ph = rng.range(0, 6);
      const h = (x: number): number =>
        H * (0.36 - 0.13 * k) +
        H * 0.09 * Math.sin((x / hx) * 2.6 + ph) +
        H * 0.035 * Math.sin((x / hx) * 7.1 + ph * 2);
      const steps = 40;
      for (let i = 0; i < steps; i++) {
        const [a, e] = [-w + (2 * w * i) / steps, -w + (2 * w * (i + 1)) / steps];
        const y = yB - 0.06 - 0.03 * k;
        paint(cloth, c, 0.72);
        const v0 = [cloth.vert([a, y, 0]), cloth.vert([e, y, 0])];
        paint(cloth, c);
        cloth.face([...v0, cloth.vert([e, y, h(e)]), cloth.vert([a, y, h(a)])], 0, false);
      }
    });
    cloth.tint(1);
    pl.shape({
      key: 'backdrop',
      label: 'Painted Backdrop',
      layer: 'backdrop',
      shape: cloth,
      slots: ['canvas'],
    });
  }

  // ------------------------------------------------------------ flats and what hangs
  const free = hx * 0.42;
  for (let i = 0; i < p.flats && !show; i++) {
    const form = art.flats[i % art.flats.length];
    const wide = form === 'HILLS' || form === 'WAVES';
    const q = i % 2 ? 1 : -1;
    const row = Math.floor(i / 2);
    const y = wide
      ? deep - 0.4 - Math.min(0.75, deep * 0.09) * (i % 3)
      : clampNum(deep * (0.82 - 0.17 * row) - 0.2 * (i % 2), 1.9, deep - 1.2);
    const h = r2(
      { HILLS: H * 0.36, WAVES: H * 0.17, TREE: H * 0.62, FIR: H * 0.58, HOUSE: H * 0.52, BUSH: 0.75 }[
        form as 'TREE'
      ] *
        (1 - 0.06 * row),
    );
    const half =
      { HILLS: 1.6, WAVES: 1.6, TREE: 0.36, FIR: 0.3, HOUSE: 0.44, BUSH: 0.95 }[form as 'TREE'] * h;
    const x = wide
      ? q * hx * 0.42 * (p.flats > 3 ? 1 : 0.4)
      : q * Math.max(free + half * 0.6, hx * (0.86 - 0.05 * row) - half * 0.5);
    pl.put('flat', 'stage_flat', { form, height: h, seed: 1 + i }, x, y, {
      label: 'Painted Flat',
      layer: 'dressing',
      yaw: wide ? 0 : -q * 0.1,
    });
  }
  for (let i = 0; i < p.hung && !show; i++) {
    const form = art.hung[i % art.hung.length];
    const h = r2(H * { CLOUD: 0.17, STAR: 0.1, MOON: 0.24, SUN: 0.24 }[form as 'STAR']);
    const u = ((i * 0.618 + 0.2) % 1) * 2 - 1;
    const z = H * (0.62 + 0.2 * ((i * 0.37) % 1)) - h * 0.5;
    pl.put(
      'hung_flat',
      'stage_flat',
      { form, height: h, strings: r2(H + 1 - z - h * 0.72), seed: 1 + i },
      u * hx * 0.8,
      deep - 0.5 - 0.35 * (i % 3),
      {
        label: { CLOUD: 'Cloud', STAR: 'Star', MOON: 'Moon', SUN: 'Sun' }[form as 'STAR'],
        layer: 'dressing',
        z,
      },
    );
  }

  // ------------------------------------------------------------ music
  if (p.music) {
    for (const q of [-1, 1])
      pl.put('speaker', 'speaker', { height: r2(Math.min(2.6, H * 0.5)), stack: 2 }, q * (hx - 0.55), 0.5, {
        label: 'Loudspeaker',
        layer: 'structures',
        yaw: -q * 0.25,
      });
    pl.put('microphone', 'microphone', {}, 0, -lip * 0.45 - 0.45 + 0.3, {
      label: 'Microphone',
      layer: 'dressing',
    });
    const riser = new Shape();
    addBevelBox(riser, [-1.5, deep * 0.52, 0], [1.5, deep * 0.52 + 2.2, 0.38], 0.03, { mat: 0 });
    addBevelBox(riser, [-1.52, deep * 0.52 - 0.02, 0.3], [1.52, deep * 0.52 + 0.02, 0.35], 0.01, { mat: 1 });
    const dy = deep * 0.52 + 0.9;
    const drum = (x: number, y: number, z: number, r: number, h: number, lie = false) => {
      const v = riser.vertexCount;
      addDrum(riser, [0, 0, -h / 2], r, r, h, 20, { mat: 2 });
      for (const e of [-h / 2, h / 2 - 0.03])
        addDrum(riser, [0, 0, e], r * 1.03, r * 1.03, 0.03, 20, { mat: 3 });
      for (const e of [-h / 2 - 0.004, h / 2])
        addDrum(riser, [0, 0, e], r * 0.96, r * 0.96, 0.004, 20, { mat: 4 });
      riser.move(
        v,
        lie
          ? [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, x, y, z, 1]
          : [1, 0, 0, 0, 0, 0.94, -0.34, 0, 0, 0.34, 0.94, 0, x, y, z, 1],
      );
    };
    drum(0, dy, 0.38 + 0.31, 0.3, 0.42, true);
    drum(-0.24, dy + 0.02, 1.12, 0.17, 0.2);
    drum(0.24, dy + 0.02, 1.12, 0.17, 0.2);
    drum(0.58, dy + 0.42, 0.72, 0.21, 0.34);
    drum(-0.55, dy + 0.42, 0.88, 0.19, 0.14);
    for (const [x, y, z] of [
      [-0.75, dy + 0.1, 1.35],
      [0.8, dy + 0.1, 1.42],
    ]) {
      addDrum(riser, [x, y, 0.38], 0.012, 0.012, z - 0.38, 6, { mat: 3 });
      addDrum(riser, [x, y, z], 0.27, 0.05, 0.03, 22, { mat: 1 });
    }
    pl.shape({
      key: 'drums',
      label: 'Drums',
      layer: 'dressing',
      shape: riser,
      slots: ['black', 'brass', 'cloth', 'steel', 'canvas'],
    });
    pl.mark('drums', 0, deep * 0.52 + 1.75, { z: 0.38, radius: 0.35, note: 'behind the drums' });
  }

  // ------------------------------------------------------------ lamps
  const colors = COLORS[p.colored];
  const trussY = show ? [1, deep * 0.6] : [1];
  trussY.forEach((y) =>
    pl.put('truss', 'truss', { length: r2(2 * hx + (show ? 1.4 : 0)), size: 0.3 }, 0, y, {
      label: 'Truss',
      layer: 'structures',
      z: H + (show ? 0.35 : -0.05),
    }),
  );
  if (show)
    for (const q of [-1, 1])
      for (const y of trussY)
        pl.put('truss_post', 'truss', { length: r2(H + 0.5), size: 0.3 }, q * (hx + 0.55), y, {
          label: 'Truss',
          layer: 'structures',
          z: (H + 0.5) / 2,
          tilt: [0, Math.PI / 2],
        });
  for (let i = 0; i < p.lamps; i++) {
    const row = i % trussY.length;
    const n = Math.ceil(p.lamps / trussY.length);
    const u = n > 1 ? (Math.floor(i / trussY.length) / (n - 1)) * 2 - 1 : 0;
    const [x, y, z] = [u * hx * 0.86, trussY[row], H + (show ? 0.2 : -0.2)];
    const back = show && row === 1;
    const lamp = pl.put('stage_lamp', 'stage_lamp', { stand: 0, tilt: 0.95 }, x, y, {
      label: 'Stage Lamp',
      layer: 'dressing',
      z,
      yaw: back ? 0 : Math.PI,
    });
    if (i < 8) {
      const color = colors[i % colors.length];
      const to: Vec3 = back ? [x * 0.3, -lip * 0.4, 0] : [x * 0.55, deep * 0.5, 0.6];
      pl.lamp({
        key: 'stage_light',
        label: 'Stage Light',
        type: 'SPOT',
        at: [x, y, z - 0.35],
        rotation: aim([x, y, z - 0.35], to),
        energy: (show ? 700 : 330) * (H / 5) ** 2,
        color,
        size: 0.15,
        spot_deg: show ? 34 : 62,
        shadow: i % 3 === 0,
        on: lamp.key,
      });
      if (show) {
        // the light one sees in the air
        const [dx, dy, dz] = [to[0] - x, to[1] - y, to[2] - z];
        pl.put(
          'light_beam',
          'light_beam',
          { length: r2(Math.hypot(dx, dy, dz) * 0.95), spread: 15, start: 0.12 },
          x,
          y,
          {
            label: 'Beam of Light',
            layer: 'backdrop',
            z: z - 0.4,
            tilt: [Math.atan2(-dz, Math.hypot(dx, dy)), 0],
            yaw: Math.atan2(dx, -dy),
            tokens: { beam: p.colored === 'SHOW' ? SHOW_BEAMS[i % 5] : 'beam' },
          },
        );
      }
    }
  }
  if (p.spot > 0) {
    const from: Vec3 = [-s * hx * 0.5, -lip - 7, H + 2.2];
    pl.lamp({
      key: 'follow_spot',
      label: 'Spot Light',
      type: 'SPOT',
      at: from,
      rotation: aim(from, [
        0,
        p.curtain < 0.1 && !show ? -0.2 : deep * 0.22,
        p.curtain < 0.1 && !show ? 1.4 : 0.8,
      ]),
      energy: 5200 * p.spot * (H / 5) ** 1.2,
      color: colors.length > 2 ? '#fff2dc' : colors[0],
      size: 0.1,
      spot_deg: 21,
    });
  }
  if (p.footlights) {
    const bar = new Shape();
    const n = Math.round(hx * 1.8);
    for (let i = 0; i < n; i++) {
      const x = -hx * 0.92 + (1.84 * hx * (i + 0.5)) / n;
      addPanel(bar, arc(x, 0, 0.13, 0, Math.PI, 10), -lip + 0.06, -lip + 0.1, { mat: 0 });
      addDrum(bar, [x, -lip + 0.16, 0.02], 0.045, 0.045, 0.06, 8, { mat: 1 });
    }
    pl.shape({
      key: 'footlights',
      label: 'Footlights',
      layer: 'dressing',
      shape: bar,
      slots: ['brass', 'lamp'],
    });
    for (const u of [-0.6, 0, 0.6])
      pl.lamp({
        key: 'footlight',
        label: 'Light of the Footlights',
        at: [u * hx, -lip + 0.3, 0.25],
        energy: 46 * (hx / 5.5) ** 2,
        color: '#ffcf94',
        size: 0.4,
        shadow: false,
      });
  }
  if (!show && p.curtain > 0.1) {
    // battens that light the painting
    const at: Vec3 = [0, deep * 0.62, H + 0.9];
    pl.lamp({
      key: 'backdrop_light',
      label: 'Light on the Backdrop',
      type: 'AREA',
      at,
      rotation: aim(at, [0, deep + 0.4, H * 0.45]),
      energy: (p.backdrop === 'NIGHT' ? 420 : 620) * (hx / 5.5) ** 2,
      color: '#fff3e2',
      size: hx,
      shadow: false,
    });
  }
  pl.lamp({
    key: 'fill_light',
    label: 'Light from the Hall',
    type: 'AREA',
    at: [0, -lip - 6, H * 0.9],
    rotation: aim([0, -lip - 6, H * 0.9], [0, deep * 0.5, H * 0.35]),
    energy: (show ? 90 : 560) * (hx / 5.5) ** 2 * (p.curtain < 0.1 && !show ? 0.45 : 1),
    color: colors.length > 2 ? '#8d8fd0' : mixHex(colors[0], '#ffffff', 0.3),
    size: 5,
    shadow: false,
  });

  // ------------------------------------------------------------ the audience
  for (let i = 0; i < p.seats; i++) {
    const n = Math.min(14, Math.round((2 * hx * 0.9) / 0.58));
    for (const q of [-1, 1]) {
      const c = Math.max(1, Math.floor(n / 2));
      const row = pl.put(
        'seats',
        'theatre_seats',
        { seats: c },
        q * ((c * 0.58) / 2 + 0.5),
        -lip - 3 - i * 1.05,
        { label: 'Theatre Seats', layer: 'dressing', z: -step },
      );
      if (i === 0 && q === 1)
        pl.mark('audience', q * ((c * 0.58) / 2 + 0.5) - ((c - 1) / 2) * 0.58, row.at[1] + 0.08, {
          z: -step + 0.5,
          radius: 0,
          yaw: Math.PI,
          note: 'on a seat in the first row, looking to the stage',
        });
    }
  }

  // ------------------------------------------------------------ places and views
  const closed = p.curtain < 0.25 && !show;
  const mid = closed ? -lip * 0.5 : Math.min(deep * 0.24, 1.6);
  const side = Math.min(hx * 0.5, 2.6);
  pl.mark('center', 0, show && p.music ? 0.35 : mid, {
    radius: closed ? 0.6 : 0.9,
    note: closed ? 'in the middle, before the closed curtain' : 'in the middle of the stage',
  });
  pl.mark('left', -side, closed ? -lip * 0.5 : mid + 0.4, {
    radius: 0.6,
    yaw: 0.35,
    note: 'on the left side of the picture',
  });
  pl.mark('right', side, closed ? -lip * 0.5 : mid + 0.4, {
    radius: 0.6,
    yaw: -0.35,
    note: 'on the right side of the picture',
  });
  if (!closed && !show)
    pl.mark('back', 0, Math.min(deep - 1.9, deep * 0.55), {
      radius: 0.8,
      note: 'at the back, before the painted hills',
    });
  pl.mark('wings', s * (hx + (show ? 1.6 : 0.75)), 0.95, {
    radius: 0.45,
    yaw: -s * 1.4,
    note: 'in the wings, where one waits to come on',
  });
  const dist = hx * 1.65 + 1.2;
  pl.camera('wide', [0, -lip - dist, 1.5], [0, 0.5, H * 0.44], {
    shot: 'WIDE',
    lens: show ? 34 : 27,
    note: 'the whole stage from the hall',
  });
  pl.camera('medium', [-s * 0.7, mid - 4.6, 1.35], [0, mid, 1.3], {
    shot: 'MEDIUM',
    lens: 40,
    note: 'somebody in the middle',
  });
  pl.camera('low', [s * hx * 0.4, -lip - 1.5, 0.12], [-s * hx * 0.06, deep * 0.3, H * 0.4], {
    shot: 'LOW',
    lens: 24,
    note: 'from the first row up to the stage',
  });
  pl.camera(
    'reverse',
    [s * hx * 0.24, closed ? 0.1 : Math.min(deep * 0.7, 3.4), 1.95],
    [-s * 0.4, -lip - 5, 0.2],
    { shot: 'REVERSE', lens: 24, note: 'from the stage out into the hall' },
  );
  pl.camera('high', [-s * hx * 0.85, -lip - dist * 0.55, H * 0.95], [s * 0.3, deep * 0.3, 0.8], {
    shot: 'HIGH',
    lens: 27,
    note: 'from a box',
  });
  const world = daylight({
    azimuth: 0,
    elevation: 60,
    zenith: '#1a1a26',
    horizon: '#20202c',
    ground: '#17151c',
    intensity: 0,
    ambient: show ? 0.8 : 1.3,
    mist: 0,
  });
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * deep], world);
}

/** Euler angles of a lamp at `a` that shines on `b`. */
function aim(a: Vec3, b: Vec3): Vec3 {
  const [dx, dy, dz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const flat = Math.hypot(dx, dy);
  return [Math.atan2(flat, -dz), 0, Math.atan2(-dx, dy)];
}

// ---------------------------------------------------------------- the studio

function studio(b: SetBasics, p: Params): SetPlan {
  const art = PAINTINGS[p.backdrop];
  const palette = makePalette(
    { sweep: mixHex(art.up[1], '#ffffff', 0.28), floor: '#4d5059', floor_b: '#454850' },
    b.palette,
  );
  const pl = new Planner(b.seed);
  const s = pl.rng(0x7374).chance(0.5) ? 1 : -1;
  const hx = b.size / 2;
  const hy = b.size * 0.42;
  const H = Math.min(p.height, b.size * 0.7);
  // the sweep: floor, a wide curve, a wall
  const sweep = new Shape();
  const r = Math.min(1.8, H * 0.4);
  const line: Vec2[] = [
    [-hy * 1.5, 0],
    [-hy, 0],
    [0, 0],
    [hy - r, 0],
    ...arc(hy - r, r, r, -Math.PI / 2, 0, 14).slice(1),
    [hy, H * 0.7],
    [hy, H * 1.5],
  ];
  const w = hx * 1.7;
  const n = 20;
  const base = sweep.vertexCount;
  line.forEach(([y, z]) => {
    for (let i = 0; i <= n; i++) sweep.vert([-w + (2 * w * i) / n, y, z]);
  });
  for (let j = 0; j + 1 < line.length; j++)
    for (let i = 0; i < n; i++) {
      const a = base + j * (n + 1) + i;
      sweep.face([a, a + 1, a + n + 2, a + n + 1], 0, true);
    }
  pl.shape({ key: 'floor', label: 'Studio Sweep', layer: 'ground', shape: sweep, slots: ['sweep'] });
  const room = new Shape();
  room.face(
    [
      room.vert([-hx * 3, -hy * 5, -0.03]),
      room.vert([hx * 3, -hy * 5, -0.03]),
      room.vert([hx * 3, hy * 1.2, -0.03]),
      room.vert([-hx * 3, hy * 1.2, -0.03]),
    ],
    0,
  );
  pl.shape({ key: 'room_floor', label: 'Floor of the Room', layer: 'ground', shape: room, slots: ['floor'] });
  const walls = new Shape();
  const [wx, wy, wz] = [hx * 3, hy * 5, H * 1.6];
  walls.face(
    [
      [-wx, 0],
      [wx, 0],
      [wx, wz],
      [-wx, wz],
    ]
      .map(([x, z]) => walls.vert([x, -wy, z]))
      .reverse(),
    0,
    false,
  );
  for (const q of [-1, 1]) {
    const v = [
      [-wy, 0],
      [hy * 1.2, 0],
      [hy * 1.2, wz],
      [-wy, wz],
    ].map(([y, z]) => walls.vert([q * wx, y, z]));
    walls.face(q > 0 ? v : v.reverse(), 0, false);
  }
  pl.shape({
    key: 'room_walls',
    label: 'Walls of the Room',
    shape: walls,
    slots: ['floor_b'],
    one_sided: true,
  });
  const c = COLORS[p.colored];
  const tone = (i: number): string => c[i % c.length];
  const flat: Vec3 = [0, 0, 1];
  // stands with soft boxes, out of the picture
  for (let i = 0; i < Math.min(4, p.lamps); i++) {
    const q = i % 2 ? 1 : -1;
    const at: Vec3 = [q * hx * 1.02, -hy * (0.75 - 0.9 * Math.floor(i / 2)), 2.5];
    pl.put('stage_lamp', 'stage_lamp', { stand: 2.4, tilt: 0.4 }, at[0], at[1], {
      label: 'Studio Lamp',
      layer: 'dressing',
      yaw: Math.atan2(-at[0], at[1] + 0.001) + (at[1] > 0 ? 0 : 0),
    });
  }
  const from: Vec3 = [-s * hx * 0.9, -hy * 1.1, H * 0.95];
  pl.lamp({
    key: 'key_light',
    label: 'Key Light',
    type: 'AREA',
    at: from,
    rotation: aim(from, [0, 0, 0.9]),
    energy: 1100 * (hx / 6) ** 2,
    color: tone(0),
    size: 2.4,
  });
  const other: Vec3 = [s * hx, -hy * 0.9, H * 0.6];
  pl.lamp({
    key: 'fill_light',
    label: 'Fill Light',
    type: 'AREA',
    at: other,
    rotation: aim(other, flat),
    energy: 420 * (hx / 6) ** 2,
    color: tone(1),
    size: 3,
    shadow: false,
  });
  // a soft round light on the wall, behind what is shown
  const behind: Vec3 = [0, hy * 0.2, H * 1.25];
  pl.lamp({
    key: 'wall_light',
    label: 'Light on the Wall',
    type: 'SPOT',
    at: behind,
    rotation: aim(behind, [0, hy, H * 0.42]),
    energy: 1000 * (0.4 + p.spot) * (hx / 6) ** 2,
    color: tone(2),
    size: 0.6,
    spot_deg: 150,
    shadow: false,
  });
  pl.mark('center', 0, 0, { radius: 1.3, note: 'in the middle of the sweep' });
  pl.mark('left', -hx * 0.42, 0.2, { radius: 0.8, yaw: 0.3, note: 'on the left side of the picture' });
  pl.mark('right', hx * 0.42, 0.2, { radius: 0.8, yaw: -0.3, note: 'on the right side of the picture' });
  pl.mark('title', 0, hy - r - 0.4, { radius: 0.4, note: 'before the wall: where letters stand' });
  pl.camera('wide', [0, -hy * 1.5 - 2.6, 1.5], [0, 0.6, H * 0.36], {
    shot: 'WIDE',
    lens: 32,
    note: 'the sweep, nothing else',
  });
  pl.camera('medium', [-s * 0.7, -5, 1.4], [0, 0, 1.2], {
    shot: 'MEDIUM',
    lens: 42,
    note: 'somebody in the middle',
  });
  pl.camera('low', [s * 0.9, -4.2, 0.25], [0, 0.2, 1.25], { shot: 'LOW', lens: 28, note: 'from the floor' });
  pl.camera('reverse', [s * 0.8, hy - 0.5, 1.9], [0, -hy * 1.2, 0.8], {
    shot: 'REVERSE',
    lens: 28,
    note: 'from the wall into the dark room',
  });
  pl.camera('high', [-s * hx * 0.5, -hy * 1.2, H], [0, 0.2, 0.5], {
    shot: 'HIGH',
    lens: 32,
    note: 'from above',
  });
  const world = daylight({
    azimuth: -s * 40,
    elevation: 55,
    zenith: '#c9d3e2',
    horizon: '#dfe5ec',
    ground: '#8f8f98',
    intensity: 0,
    ambient: 0.75,
    mist: 0,
  });
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], world);
}
