import { deflateSync } from 'node:zlib';

/*
 * Tiny font files made by hand: A (a triangle), O (a ring of curves), V, Ä (put together of two others),
 * and Ö, which is made of itself, as a hostile file has it. 1000 units to the em.
 */

const u16 = (...v: number[]): number[] => v.flatMap((x) => [(x >> 8) & 255, x & 255]);
const u32 = (...v: number[]): number[] =>
  v.flatMap((x) => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]);
const text = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));
const even = (b: number[]): number[] => (b.length % 2 ? [...b, 0] : b);

/** A simple glyph: contours of [x, y, on the curve]. */
function glyph(contours: [number, number, boolean?][][]): number[] {
  const pts = contours.flat();
  const [xs, ys] = [pts.map((p) => p[0]), pts.map((p) => p[1])];
  let end = -1;
  const ends = contours.map((c) => (end += c.length));
  const deltas = (v: number[]): number[] => v.map((x, i) => x - (i ? v[i - 1] : 0));
  return even([
    ...u16(contours.length, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)),
    ...u16(...ends, 0),
    ...pts.map((p) => (p[2] === false ? 0 : 1)),
    ...u16(...deltas(xs), ...deltas(ys)),
  ]);
}
/** A glyph put together of others: [glyph, dx, dy]. */
const parts = (list: [number, number, number][]): number[] => [
  ...u16(-1, 0, 0, 0, 0),
  ...list.flatMap(([g, dx, dy], i) => u16(0x0003 | (i < list.length - 1 ? 0x20 : 0), g, dx, dy)),
];

export const ADVANCES = [500, 700, 800, 700, 700, 800];
const LETTERS: [string, number][] = [
  ['A', 1],
  ['O', 2],
  ['V', 3],
  ['Ä', 4],
  ['Ö', 5],
];

function cmap(): number[] {
  const segs = [...LETTERS.map(([c, g]) => [c.charCodeAt(0), g]), [0xffff, 0]];
  const body = [
    ...u16(segs.length * 2, 0, 0, 0),
    ...u16(...segs.map((s) => s[0]), 0),
    ...u16(...segs.map((s) => s[0])),
    ...u16(...segs.map((s) => (s[1] - s[0]) & 0xffff)),
    ...u16(...segs.map(() => 0)),
  ];
  return [...u16(0, 1, 3, 1), ...u32(12), ...u16(4, body.length + 6, 0), ...body];
}
function names(): number[] {
  const list: [number, string][] = [
    [0, '(c) nobody'],
    [1, 'Tiny'],
    [2, 'Regular'],
    [9, 'A. Hand'],
    [13, 'free for tests'],
  ];
  let at = 0;
  const strings: number[] = [];
  const records = list.flatMap(([id, s]) => {
    const b = Array.from(s).flatMap((c) => u16(c.charCodeAt(0)));
    strings.push(...b);
    at += b.length;
    return u16(3, 1, 0x409, id, b.length, at - b.length);
  });
  return [...u16(0, list.length, 6 + list.length * 12), ...records, ...strings];
}

/** Compact font outlines: every number as three bytes, no subroutines but one. */
function cff(): number[] {
  const n = (...v: number[]): number[] => v.flatMap((x) => [28, ...u16(x)]);
  const index = (items: number[][]): number[] => {
    if (!items.length) return u16(0);
    let o = 1;
    return [...u16(items.length), 2, ...u16(o, ...items.map((i) => (o += i.length))), ...items.flat()];
  };
  const triangle = (dir: 1 | -1) =>
    dir === 1
      ? [...n(50, 0), 21, ...n(600, 0, -300, 700), 5, 14]
      : [...n(50, 700), 21, ...n(600, 0, -300, -700), 5, 14];
  const k = 193;
  const ring = [
    ...[...n(400, 0), 21],
    ...[...n(k, 0, 350 - k, 157, 0, 193), 8, ...n(0, k, -157, 157, -k, 0), 8],
    ...[...n(-k, 0, -157, -157, 0, -k), 8, ...n(0, -k, 157, -157, k, 0), 8, 14],
  ];
  const loop = [...n(-107), 10, 14]; // calls subroutine 0, which calls itself
  const glyphs = [[14], triangle(1), ring, triangle(-1), triangle(1), loop];
  const header = [1, 0, 4, 2];
  const name = index([text('Tiny')]);
  const subrs = index([[...n(-107), 10]]);
  const priv = [...n(6), 19].slice(0, 4); // Subrs right after the dictionary
  priv.splice(0, 4, ...n(4), 19);
  const top = (chars: number, p: number) => [...n(chars), 17, ...n(4, p), 18];
  const fixed = header.length + name.length + index([top(0, 0)]).length + 2 + 2;
  const chars = index(glyphs);
  return [
    ...header,
    ...name,
    ...index([top(fixed, fixed + chars.length)]),
    ...u16(0, 0),
    ...chars,
    ...priv,
    ...subrs,
  ];
}

function tables(kind: 'TTF' | 'CFF'): [string, number[]][] {
  const glyphs = [
    [],
    glyph([
      [
        [50, 0],
        [350, 700],
        [650, 0],
      ],
    ]),
    glyph([
      [
        [400, 0],
        [50, 0, false],
        [50, 350],
        [50, 700, false],
        [400, 700],
        [750, 700, false],
        [750, 350],
        [750, 0, false],
      ],
      [
        [400, 100],
        [650, 100, false],
        [650, 350],
        [650, 600, false],
        [400, 600],
        [150, 600, false],
        [150, 350],
        [150, 100, false],
      ],
    ]),
    glyph([
      [
        [50, 700],
        [650, 700],
        [350, 0],
      ],
    ]),
    parts([
      [1, 0, 0],
      [1, 0, 200],
    ]),
    parts([
      [5, 0, 0],
      [2, 0, 0],
    ]),
  ];
  let at = 0;
  const loca = u32(0, ...glyphs.map((g) => (at += g.length)));
  const head = [...u16(1, 0, 0, 0), ...u32(0, 0x5f0f3cf5), ...u16(0, 1000), ...Array<number>(16).fill(0)];
  head.push(...u16(0, 0, 800, 900, 0, 8, 2, 1, 0));
  return [
    ['head', head],
    ['maxp', [...u32(0x00010000), ...u16(glyphs.length)]],
    [
      'hhea',
      [
        ...u32(0x00010000),
        ...u16(900, -200, 0, 800, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
        ...u16(ADVANCES.length),
      ],
    ],
    ['hmtx', ADVANCES.flatMap((a) => u16(a, 50))],
    ['cmap', cmap()],
    ['name', names()],
    // A before V: 120 units closer
    ['kern', [...u16(0, 1), ...u16(0, 20, 1), ...u16(1, 6, 0, 0), ...u16(1, 3, -120)]],
    ...(kind === 'TTF'
      ? ([
          ['loca', loca],
          ['glyf', glyphs.flat()],
        ] as [string, number[]][])
      : ([['CFF ', cff()]] as [string, number[]][])),
  ];
}

/** A font file of the letters above. */
export function tinyFont(kind: 'TTF' | 'CFF' | 'WOFF' = 'TTF'): Uint8Array {
  const list = tables(kind === 'CFF' ? 'CFF' : 'TTF');
  const woff = kind === 'WOFF';
  const directory: number[] = [];
  const data: number[] = [];
  const start = woff ? 44 + 20 * list.length : 12 + 16 * list.length;
  for (const [tag, body] of list) {
    const packed = woff ? [...deflateSync(Uint8Array.from(body))] : body;
    const stored = woff && packed.length < body.length ? packed : body;
    directory.push(...text(tag));
    if (woff) directory.push(...u32(start + data.length, stored.length, body.length, 0));
    else directory.push(...u32(0, start + data.length, body.length));
    data.push(...stored);
    while (data.length % 4) data.push(0);
  }
  const head = woff
    ? [
        ...text('wOFF'),
        ...u32(0x00010000, start + data.length),
        ...u16(list.length, 0),
        ...Array<number>(28).fill(0),
      ]
    : [...(kind === 'CFF' ? text('OTTO') : u32(0x00010000)), ...u16(list.length, 0, 0, 0)];
  return Uint8Array.from([...head, ...directory, ...data]);
}
