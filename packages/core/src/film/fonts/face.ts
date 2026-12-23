import type { SceneDoc } from '../../doc/scene-doc';
import {
  FONT_ASCENT,
  FONT_DESCENT,
  FONT_UNITS_PER_EM,
  glyphAdvance,
  glyphOutline,
  hasGlyph,
} from '../../curve/font';
import { readFontFile } from './font-file';
import { opticalKerning } from './kerning';
import {
  ACCENTED_LETTERS,
  ROUNDED_ASCENT,
  ROUNDED_DESCENT,
  hasRounded,
  roundedAdvance,
  roundedOutline,
  thinStroke,
} from './rounded';

/*
 * The typefaces titles are set in: the built-in ones, and the font files of the project. Measuring,
 * checking and drawing a title all take its letters' widths from the same face (`titleFace`).
 */

/** What the layout needs of a typeface, in its own units. */
export interface TitleMetrics {
  units_per_em: number;
  ascent: number;
  descent: number;
  advance(ch: string): number;
  /** Added between two letters (negative: closer). */
  kern?(left: string, right: string): number;
}

/** A typeface with its letters' shapes. */
export interface Typeface extends TitleMetrics {
  family: string;
  has(ch: string): boolean;
  /**
   * The letter's closed outlines [x0, y0, x1, y1, …] in the face's units, y up from the baseline. What
   * is inside is wound the other way than its holes; curves are parted finely enough for a letter as
   * high as the picture.
   */
  outline(ch: string): readonly Float64Array[];
}

/** Segments of a quarter circle: a letter 600 pixels high is off a true circle by less than 0.15. */
const SEGMENTS = 22;

function flat(contours: readonly (readonly [number, number])[][]): Float64Array[] {
  return contours.map((c) => {
    const out = new Float64Array(c.length * 2);
    c.forEach((p, i) => {
      // on a fixed grid: the last bit of a cosine must not reach the picture
      out[i * 2] = Math.round(p[0] * 64) / 64;
      out[i * 2 + 1] = Math.round(p[1] * 64) / 64;
    });
    return out;
  });
}

/** A face whose shapes are made once, when they are first drawn, and whose pairs are kerned by eye. */
export function drawnFace(o: {
  family: string;
  ascent: number;
  descent: number;
  has(ch: string): boolean;
  advance(ch: string): number;
  contours(ch: string, segments: number): readonly (readonly [number, number])[][];
}): Typeface {
  const shapes = new Map<string, Float64Array[]>();
  const kern = opticalKerning({
    units: FONT_UNITS_PER_EM,
    advance: o.advance,
    contours: (ch) => (o.has(ch) ? o.contours(ch, 8) : []),
  });
  return {
    family: o.family,
    units_per_em: FONT_UNITS_PER_EM,
    ascent: o.ascent,
    descent: o.descent,
    advance: o.advance,
    kern: (a, b) => (o.has(a) && o.has(b) ? kern(a, b) : 0),
    has: o.has,
    outline(ch) {
      const key = o.has(ch) ? ch : '';
      let s = shapes.get(key);
      if (!s) {
        s = flat(o.contours(ch, SEGMENTS) as [number, number][][]);
        shapes.set(key, s);
      }
      return s;
    },
  };
}

type Outlines = readonly (readonly [number, number])[][];
const moved = (c: Outlines, dx: number, dy: number): [number, number][][] =>
  c.map((o) => o.map(([x, y]): [number, number] => [x + dx, y + dy]));
const turned = (c: Outlines, cx: number, cy: number): [number, number][][] =>
  c.map((o) => o.map(([x, y]): [number, number] => [2 * cx - x, 2 * cy - y]));
const box = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/** The marks of printed text the built-in font does not have, made of those it has. */
const MARKS: Readonly<Record<string, { adv: number; draw(seg: number): Outlines }>> = (() => {
  const comma = (seg: number): Outlines => glyphOutline(',', seg).contours;
  const dot = (seg: number): Outlines => glyphOutline('.', seg).contours;
  const [c, d] = [glyphAdvance(','), glyphAdvance('.')];
  const up = 618;
  // a turned comma stands as high as an upright one
  const open = (seg: number): Outlines => moved(turned(comma(seg), c / 2, 0), 0, up - 20);
  const gap = c * 0.72;
  return {
    '\u2019': { adv: c, draw: (s) => moved(comma(s), 0, up) },
    '\u2018': { adv: c, draw: open },
    '\u201a': { adv: c, draw: comma },
    '\u201d': { adv: c + gap, draw: (s) => [...moved(comma(s), 0, up), ...moved(comma(s), gap, up)] },
    '\u201c': { adv: c + gap, draw: (s) => [...open(s), ...moved(open(s), gap, 0)] },
    '\u201e': { adv: c + gap, draw: (s) => [...comma(s), ...moved(comma(s), gap, 0)] },
    '\u2026': { adv: d * 3, draw: (s) => [0, 1, 2].flatMap((i) => moved(dot(s), i * d, 0)) },
    '\u2013': { adv: 560, draw: () => [box(40, 226, 520, 300)] },
    '\u2014': { adv: 900, draw: () => [box(40, 226, 860, 300)] },
    Œ: {
      adv: 1090,
      draw: (s) => [...glyphOutline('O', s).contours, ...moved(glyphOutline('E', s).contours, 520, 0)],
    },
    œ: {
      adv: 1002,
      draw: (s) => [...glyphOutline('o', s).contours, ...moved(glyphOutline('e', s).contours, 420, 0)],
    },
    '\u2022': { adv: 380, draw: (s) => scaled(dot(s), d / 2, 52, 190, 290, 1.7) },
  };
})();

function scaled(c: Outlines, cx: number, cy: number, x: number, y: number, k: number): Outlines {
  return c.map((o) => o.map(([a, b]): [number, number] => [x + (a - cx) * k, y + (b - cy) * k]));
}

/** Accents of the built-in sans serif, taken off letters that wear them, over a small letter's middle. */
const accents = (() => {
  const cache = new Map<string, Outlines>();
  const off = (from: string, seg: number): [number, number][][] =>
    moved(
      glyphOutline(from, seg).contours.filter((c) => c.every((p) => p[1] > 530)),
      -glyphAdvance(from) / 2,
      0,
    );
  const make = (kind: string, seg: number): Outlines => {
    const nib = [27, 24] as const;
    switch (kind) {
      case 'acute':
        return off('é', seg);
      case 'circumflex':
        return off('ê', seg);
      case 'caron': {
        const c = off('ê', seg);
        const ys = c.flatMap((o) => o.map((p) => p[1]));
        return turned(c, 0, (Math.min(...ys) + Math.max(...ys)) / 2);
      }
      case 'ring':
        return off('å', seg);
      case 'diaeresis':
        return off('ë', seg);
      case 'dot':
        return moved(off('ë', seg).slice(0, 1), 100, 0);
      case 'double':
        return [...moved(off('é', seg), -70, 0), ...moved(off('é', seg), 70, 0)];
      case 'breve':
        return thinStroke(
          [
            [-80, 690],
            [-56, 634],
            [0, 612],
            [56, 634],
            [80, 690],
          ],
          nib,
          seg,
        );
      case 'cedilla':
        return thinStroke(
          [
            [0, 6],
            [-6, -70],
            [44, -84],
            [64, -128],
            [28, -172],
            [-50, -176],
          ],
          nib,
          seg,
        );
      case 'ogonek':
        return thinStroke(
          [
            [10, 10],
            [-34, -50],
            [-46, -110],
            [-20, -156],
            [44, -158],
          ],
          nib,
          seg,
        );
      default:
        return [];
    }
  };
  return (kind: string, seg: number): Outlines => {
    const key = `${kind}${seg}`;
    if (!cache.has(key)) cache.set(key, make(kind, seg));
    return cache.get(key)!;
  };
})();

const bar = (x0: number, y0: number, x1: number, y1: number, seg: number): Outlines =>
  thinStroke(
    [
      [x0, y0],
      [x1, y1],
    ],
    [36, 34],
    seg,
  );
/** Letters of European names the built-in font lacks: another letter with something over it. */
const JOINED: Readonly<Record<string, { base: string; draw(seg: number): Outlines }>> = {
  Ł: { base: 'L', draw: (s) => bar(30, 270, 300, 420, s) },
  ł: { base: 'l', draw: (s) => bar(24, 300, glyphAdvance('l') - 24, 400, s) },
  Đ: { base: 'D', draw: (s) => bar(20, 350, 340, 350, s) },
  đ: { base: 'd', draw: (s) => bar(glyphAdvance('d') - 330, 610, glyphAdvance('d') - 20, 610, s) },
};

const lent = (ch: string): [string, string] | null => {
  const a = ACCENTED_LETTERS[ch];
  if (!a) return null;
  // (the font's own accents are over its own i)
  const base = a[0] === 'ı' ? 'i' : a[0];
  return hasGlyph(base) && a[0] !== 'ı' ? [base, a[1]] : null;
};

function sansOutline(ch: string, seg: number): Outlines {
  if (hasGlyph(ch)) return glyphOutline(ch, seg).contours;
  if (ch in MARKS) return MARKS[ch].draw(seg);
  const j = JOINED[ch];
  if (j) return [...glyphOutline(j.base, seg).contours, ...j.draw(seg)];
  const a = lent(ch);
  if (!a) return glyphOutline(ch, seg).contours;
  const [base, kind] = a;
  const under = kind === 'cedilla' || kind === 'ogonek';
  const adv = glyphAdvance(base);
  return [
    ...glyphOutline(base, seg).contours,
    ...moved(
      accents(kind, seg),
      kind === 'ogonek' ? adv - 110 : adv / 2,
      !under && base !== base.toLowerCase() ? 195 : 0,
    ),
  ];
}

const sansHas = (ch: string): boolean => hasGlyph(ch) || ch in MARKS || ch in JOINED || lent(ch) !== null;
const sansAdvance = (ch: string): number =>
  hasGlyph(ch) ? glyphAdvance(ch) : (MARKS[ch]?.adv ?? glyphAdvance(JOINED[ch]?.base ?? lent(ch)?.[0] ?? ch));

/** The built-in sans serif (curve/font.ts), with the marks and accented letters titles need. */
export const SANS_FACE: Typeface = drawnFace({
  family: 'Sans',
  ascent: FONT_ASCENT,
  descent: FONT_DESCENT,
  has: sansHas,
  advance: sansAdvance,
  contours: sansOutline,
});

/** The built-in title face (rounded.ts); what it lacks comes from the sans serif. */
export const ROUNDED_FACE: Typeface = drawnFace({
  family: 'Rounded',
  ascent: ROUNDED_ASCENT,
  descent: ROUNDED_DESCENT,
  has: (ch) => hasRounded(ch) || SANS_FACE.has(ch),
  advance: (ch) => (hasRounded(ch) || !SANS_FACE.has(ch) ? roundedAdvance(ch) : SANS_FACE.advance(ch)),
  contours: (ch, segments) =>
    hasRounded(ch) || !SANS_FACE.has(ch) ? roundedOutline(ch, segments) : sansOutline(ch, segments),
});

/** The built-in faces by the name a title's style gives them (`TitleStyle.font`; null is SANS). */
export const BUILT_IN_FACES: Readonly<Record<string, Typeface>> = { SANS: SANS_FACE, ROUNDED: ROUNDED_FACE };

/** A file's face with the built-in letters for those it lacks: better than empty boxes. */
function lending(face: Typeface): Typeface {
  const k = face.units_per_em / SANS_FACE.units_per_em;
  const lent = new Map<string, Float64Array[]>();
  const borrows = (ch: string): boolean => !face.has(ch) && SANS_FACE.has(ch);
  return {
    ...face,
    has: (ch) => face.has(ch) || SANS_FACE.has(ch),
    advance: (ch) => (borrows(ch) ? SANS_FACE.advance(ch) * k : face.advance(ch)),
    outline: (ch) => {
      if (!borrows(ch)) return face.outline(ch);
      let o = lent.get(ch);
      if (!o) lent.set(ch, (o = SANS_FACE.outline(ch).map((c) => c.map((v) => v * k))));
      return o;
    },
  };
}

const files = new WeakMap<Uint8Array, Typeface | null>();

/** The face of a font datablock, null when it is gone or damaged. */
export function fontFace(doc: SceneDoc, id: string): Typeface | null {
  const bytes = doc.getFontBytes(id);
  if (!bytes) return null;
  let face = files.get(bytes);
  if (face === undefined) {
    try {
      face = lending(readFontFile(bytes));
    } catch {
      face = null;
    }
    files.set(bytes, face);
  }
  return face;
}

/** The face a title is set in: its font, or the built-in sans serif when it has none or it is gone. */
export function titleFace(doc: SceneDoc, style: { font: string | null }): Typeface {
  if (!style.font) return SANS_FACE;
  return BUILT_IN_FACES[style.font] ?? fontFace(doc, style.font) ?? SANS_FACE;
}
