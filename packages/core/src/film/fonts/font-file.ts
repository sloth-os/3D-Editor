import { unzlibSync } from 'fflate';
import type { Typeface } from './face';
import { cffOutlines } from './cff';
import { pairKerning } from './gpos';
import { FontError, Pen, type OutlineSource } from './pen';

/*
 * Font files: TrueType (glyf) and OpenType (CFF) outlines, bare, in a collection (its first font) or
 * packed as WOFF 1. Files come from anyone: every offset is checked by the reader itself (a DataView
 * throws beyond its end), and what a file can make us do is limited by counts, not by trust.
 */

/** Largest font file, packed and unpacked. */
export const MAX_FONT_BYTES = 32 * 1024 * 1024;
/** Letters that are kept in shape; most fonts have fewer, and a film uses a hundred. */
const MAX_SHAPES = 4000;

export { FontError } from './pen';

const tagAt = (v: DataView, at: number): string =>
  String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));

/** The tables of a font by their names. */
export type FontTables = Map<string, DataView>;

function readTables(bytes: Uint8Array): FontTables {
  if (bytes.length > MAX_FONT_BYTES) throw new FontError('the file is larger than 32 MB');
  const file = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12) throw new FontError('it is no font file');
  const out: FontTables = new Map();
  let start = 0;
  let kind = tagAt(file, 0);
  if (kind === 'wOF2') throw new FontError('WOFF2 files are not read: convert it to TTF, OTF or WOFF');
  if (kind === 'wOFF') {
    const count = file.getUint16(12);
    let all = 0;
    for (let i = 0; i < count; i++) {
      const at = 44 + i * 20;
      const offset = file.getUint32(at + 4);
      const packed = file.getUint32(at + 8);
      const length = file.getUint32(at + 12);
      all += length;
      if (all > MAX_FONT_BYTES) throw new FontError('it unpacks to more than 32 MB');
      if (offset + packed > bytes.length) throw new FontError('the file is cut off');
      const raw = bytes.subarray(offset, offset + packed);
      // what is unpacked goes into a buffer of the length the file gave: more than that is an error
      const table = packed < length ? unzlibSync(raw, { out: new Uint8Array(length) }) : raw;
      if (table.length !== length) throw new FontError('one of its tables is damaged');
      out.set(tagAt(file, at), new DataView(table.buffer, table.byteOffset, table.byteLength));
    }
    return out;
  }
  if (kind === 'ttcf') {
    start = file.getUint32(12);
    kind = tagAt(file, start);
  }
  if (kind !== 'OTTO' && kind !== 'true' && file.getUint32(start) !== 0x00010000)
    throw new FontError('it is no TrueType, OpenType or WOFF font');
  const count = file.getUint16(start + 4);
  for (let i = 0; i < count; i++) {
    const at = start + 12 + i * 16;
    const offset = file.getUint32(at + 8);
    const length = file.getUint32(at + 12);
    if (offset > bytes.length) continue;
    out.set(
      tagAt(file, at),
      new DataView(bytes.buffer, bytes.byteOffset + offset, Math.min(length, bytes.length - offset)),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------- letters → glyphs

function characterMap(cmap: DataView): (code: number) => number {
  const n = cmap.getUint16(2);
  let best = -1;
  let score = 0;
  for (let i = 0; i < n; i++) {
    const at = 4 + i * 8;
    const platform = cmap.getUint16(at);
    const encoding = cmap.getUint16(at + 2);
    const offset = cmap.getUint32(at + 4);
    if (offset + 4 > cmap.byteLength) continue;
    const format = cmap.getUint16(offset);
    const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
    const symbol = platform === 3 && encoding === 0;
    const s = !(unicode || symbol)
      ? 0
      : format === 12
        ? 4
        : format === 4
          ? symbol
            ? 1
            : 3
          : format === 6
            ? 2
            : 0;
    if (s > score) {
      score = s;
      best = offset;
    }
  }
  if (best < 0) throw new FontError('it has no table of Unicode letters');
  const format = cmap.getUint16(best);
  if (format === 12) {
    const groups = Math.min(cmap.getUint32(best + 12), Math.floor((cmap.byteLength - best - 16) / 12));
    return (code) => {
      let [lo, hi] = [0, groups - 1];
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const at = best + 16 + mid * 12;
        if (code < cmap.getUint32(at)) hi = mid - 1;
        else if (code > cmap.getUint32(at + 4)) lo = mid + 1;
        else return cmap.getUint32(at + 8) + code - cmap.getUint32(at);
      }
      return 0;
    };
  }
  if (format === 6) {
    const first = cmap.getUint16(best + 6);
    const count = cmap.getUint16(best + 8);
    return (code) =>
      code >= first && code < first + count ? cmap.getUint16(best + 10 + (code - first) * 2) : 0;
  }
  const x2 = cmap.getUint16(best + 6);
  const ends = best + 14;
  const starts = ends + x2 + 2;
  const deltas = starts + x2;
  const ranges = deltas + x2;
  const look = (code: number): number => {
    let [lo, hi] = [0, x2 / 2 - 1];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cmap.getUint16(ends + mid * 2) < code) lo = mid + 1;
      else hi = mid;
    }
    const at = lo * 2;
    const start = cmap.getUint16(starts + at);
    if (code < start || code > cmap.getUint16(ends + at)) return 0;
    const range = cmap.getUint16(ranges + at);
    const delta = cmap.getUint16(deltas + at);
    if (!range) return (code + delta) & 0xffff;
    const g = cmap.getUint16(ranges + at + range + (code - start) * 2);
    return g ? (g + delta) & 0xffff : 0;
  };
  // symbol fonts keep their letters in a private place
  return (code) =>
    code > 0xffff ? 0 : look(code) || (score === 1 && code < 0x100 ? look(0xf000 + code) : 0);
}

// ---------------------------------------------------------------------------- TrueType outlines

/** Parts in parts in parts: as deep as they may be, and how many letters one may be made of. */
const MAX_DEPTH = 6;
const MAX_PARTS = 128;

function trueTypeOutlines(tables: FontTables, long: boolean, glyphs: number): OutlineSource {
  const loca = tables.get('loca')!;
  const glyf = tables.get('glyf')!;
  const place = (g: number): [number, number] =>
    long
      ? [loca.getUint32(g * 4), loca.getUint32(g * 4 + 4)]
      : [loca.getUint16(g * 2) * 2, loca.getUint16(g * 2 + 2) * 2];
  type M = [number, number, number, number, number, number];

  const draw = (g: number, m: M, pen: Pen, depth: number, parts: { left: number }): void => {
    if (g >= glyphs || depth > MAX_DEPTH || parts.left-- <= 0) return;
    const [from, to] = place(g);
    if (to <= from || from + 10 > glyf.byteLength) return;
    const contours = glyf.getInt16(from);
    let at = from + 10;
    if (contours < 0) {
      for (;;) {
        const flags = glyf.getUint16(at);
        const part = glyf.getUint16(at + 2);
        at += 4;
        let [dx, dy] = [0, 0];
        if (flags & 1) {
          if (flags & 2) [dx, dy] = [glyf.getInt16(at), glyf.getInt16(at + 2)];
          at += 4;
        } else {
          if (flags & 2) [dx, dy] = [glyf.getInt8(at), glyf.getInt8(at + 1)];
          at += 2;
        }
        const f = (): number => {
          at += 2;
          return glyf.getInt16(at - 2) / 16384;
        };
        let [a, b, c, d] = [1, 0, 0, 1];
        if (flags & 8) a = d = f();
        else if (flags & 0x40) [a, d] = [f(), f()];
        else if (flags & 0x80) [a, b, c, d] = [f(), f(), f(), f()];
        const n: M = [
          m[0] * a + m[2] * b,
          m[1] * a + m[3] * b,
          m[0] * c + m[2] * d,
          m[1] * c + m[3] * d,
          m[0] * dx + m[2] * dy + m[4],
          m[1] * dx + m[3] * dy + m[5],
        ];
        draw(part, n, pen, depth + 1, parts);
        if (!(flags & 0x20)) return;
      }
    }
    if (!contours) return;
    const ends: number[] = [];
    for (let i = 0; i < contours; i++, at += 2) ends.push(glyf.getUint16(at));
    const count = ends[ends.length - 1] + 1;
    at += 2 + glyf.getUint16(at);
    // a point takes at least the bits of a flag that may repeat 255 times
    if (count > (glyf.byteLength - at) * 256) throw new FontError('one of its letters is damaged');
    const flags = new Uint8Array(count);
    for (let i = 0; i < count;) {
      const f = glyf.getUint8(at++);
      flags[i++] = f;
      if (f & 8) for (let r = glyf.getUint8(at++); r > 0 && i < count; r--) flags[i++] = f;
    }
    const read = (short: number, same: number): Float64Array => {
      const out = new Float64Array(count);
      let v = 0;
      for (let i = 0; i < count; i++) {
        if (flags[i] & short) v += flags[i] & same ? glyf.getUint8(at++) : -glyf.getUint8(at++);
        else if (!(flags[i] & same)) {
          v += glyf.getInt16(at);
          at += 2;
        }
        out[i] = v;
      }
      return out;
    };
    const xs = read(2, 16);
    const ys = read(4, 32);
    let first = 0;
    for (const last of ends) {
      const n = last - first + 1;
      if (n >= 2) {
        const X = (i: number): number => m[0] * xs[first + (i % n)] + m[2] * ys[first + (i % n)] + m[4];
        const Y = (i: number): number => m[1] * xs[first + (i % n)] + m[3] * ys[first + (i % n)] + m[5];
        const on = (i: number): boolean => (flags[first + (i % n)] & 1) === 1;
        let s = 0;
        while (s < n && !on(s)) s++;
        // without a point on the curve it begins between two of its handles
        const none = s === n;
        if (none) s = 0;
        const [sx, sy] = none ? [(X(0) + X(n - 1)) / 2, (Y(0) + Y(n - 1)) / 2] : [X(s), Y(s)];
        pen.move(sx, sy);
        // once around, over the points after the start and back to it
        const stop = none ? n - 1 : n;
        for (let k = none ? 0 : 1; k <= stop; k++) {
          const i = s + k;
          if (on(i)) pen.line(X(i), Y(i));
          else if (none && k === stop) pen.quad(X(i), Y(i), sx, sy);
          else if (on(i + 1)) {
            pen.quad(X(i), Y(i), X(i + 1), Y(i + 1));
            k++;
          } else pen.quad(X(i), Y(i), (X(i) + X(i + 1)) / 2, (Y(i) + Y(i + 1)) / 2);
        }
        pen.close();
      }
      first = last + 1;
    }
  };
  return (g, pen) => draw(g, [1, 0, 0, 1, 0, 0], pen, 0, { left: MAX_PARTS });
}

// ---------------------------------------------------------------------------- names

/** What the file says about itself. */
export interface FontNames {
  family: string;
  style: string;
  /** Its author, copyright and licence, as far as it names them. */
  credit: string;
}

function fontNames(tables: FontTables): FontNames {
  const t = tables.get('name');
  const found = new Map<number, { score: number; text: string }>();
  if (t && t.byteLength >= 6) {
    const n = Math.min(t.getUint16(2), Math.floor((t.byteLength - 6) / 12));
    const strings = t.getUint16(4);
    for (let i = 0; i < n; i++) {
      const at = 6 + i * 12;
      const platform = t.getUint16(at);
      const language = t.getUint16(at + 4);
      const id = t.getUint16(at + 6);
      const length = Math.min(t.getUint16(at + 8), 2000);
      const offset = strings + t.getUint16(at + 10);
      if (offset + length > t.byteLength) continue;
      const score =
        platform === 3 ? (language === 0x409 ? 3 : 1) : platform === 0 ? 2 : platform === 1 ? 1.5 : 0;
      if (score <= (found.get(id)?.score ?? 0)) continue;
      let text = '';
      if (platform === 1)
        for (let k = 0; k < length; k++) text += String.fromCharCode(t.getUint8(offset + k));
      else for (let k = 0; k + 1 < length; k += 2) text += String.fromCharCode(t.getUint16(offset + k));
      // eslint-disable-next-line no-control-regex
      text = text.replace(/[\u0000-\u001f]+/g, ' ').trim();
      if (text) found.set(id, { score, text });
    }
  }
  const name = (...ids: number[]): string => ids.map((i) => found.get(i)?.text).find(Boolean) ?? '';
  const by = name(9, 8);
  const licence = name(13) || name(0);
  const family = name(16, 1).slice(0, 120);
  return {
    family,
    style: name(17, 2).slice(0, 80) || 'Regular',
    credit: [family, by && `by ${by}`, licence && `(${licence.slice(0, 160)})`].filter(Boolean).join(' '),
  };
}

// ---------------------------------------------------------------------------- the face

export interface FontFile extends Typeface {
  names: FontNames;
  /** Glyphs in the file. */
  glyphs: number;
}

/** Reads a font file, or throws a FontError that says in words why it cannot. */
export function readFontFile(bytes: Uint8Array): FontFile {
  try {
    return openFont(readTables(bytes));
  } catch (e) {
    if (e instanceof FontError) throw e;
    // a reader beyond the end of a table, or a packed table that does not unpack
    throw new FontError('the file is damaged');
  }
}

/** What a table says, or 0 where it points outside itself: a damaged font still draws the rest. */
function orZero(read: () => number): number {
  try {
    return read();
  } catch {
    return 0;
  }
}

function openFont(tables: FontTables): FontFile {
  const need = (tag: string): DataView => {
    const t = tables.get(tag);
    if (!t) throw new FontError(`it has no '${tag}' table: it is damaged, or a kind that is not read`);
    return t;
  };
  const head = need('head');
  const units = head.getUint16(18);
  if (units < 16 || units > 16384) throw new FontError('its size of the em makes no sense');
  const glyphs = need('maxp').getUint16(4);
  const map = characterMap(need('cmap'));
  const hmtx = need('hmtx');
  const metrics = Math.max(1, Math.min(need('hhea').getUint16(34), Math.floor(hmtx.byteLength / 4)));
  let draw: OutlineSource;
  if (tables.has('glyf') && tables.has('loca'))
    draw = trueTypeOutlines(tables, head.getInt16(50) === 1, glyphs);
  else if (tables.has('CFF ')) draw = cffOutlines(tables.get('CFF ')!);
  else throw new FontError('it has no outlines that can be read (only TrueType and CFF are)');

  const glyphOf = (ch: string): number => {
    const code = ch.codePointAt(0) ?? 0;
    const g = orZero(() => map(code));
    return g < glyphs ? g : 0;
  };
  const glyphWidth = (g: number): number => orZero(() => hmtx.getUint16(Math.min(g, metrics - 1) * 4));
  const shapes = new Map<number, Float64Array[]>();
  const shape = (g: number): Float64Array[] => {
    let s = shapes.get(g);
    if (!s) {
      const pen = new Pen(units / 4000);
      try {
        draw(g, pen);
        s = pen.done();
      } catch {
        // one damaged letter is left out, the others stay
        s = [];
      }
      if (shapes.size >= MAX_SHAPES) shapes.clear();
      shapes.set(g, s);
    }
    return s;
  };
  const letters = new Map<string, number>();
  const glyph = (ch: string): number => {
    let g = letters.get(ch);
    if (g === undefined) letters.set(ch, (g = glyphOf(ch)));
    return g;
  };
  const kern = pairKerning(tables, glyphs);

  // lines of every face stand the same way: from its tallest letters down to its lowest, plus a little
  // (what files say of their ascent differs wildly between makers)
  const reach = (chars: string, side: 1 | -1): number => {
    let most = 0;
    for (const ch of chars)
      if (glyph(ch))
        for (const c of shape(glyph(ch)))
          for (let i = 1; i < c.length; i += 2) most = Math.max(most, side * c[i]);
    return most;
  };
  const hhea = need('hhea');
  const up = reach('HTdhl', 1);
  const down = reach('pgyq', -1);
  const names = fontNames(tables);
  return {
    family: names.family,
    names,
    glyphs,
    units_per_em: units,
    ascent: up ? Math.round(up + units * 0.02) : Math.abs(hhea.getInt16(4)) || units * 0.75,
    descent: down ? Math.round(down + units * 0.02) : Math.abs(hhea.getInt16(6)) || units * 0.25,
    has: (ch) => glyph(ch) > 0,
    advance: (ch) => glyphWidth(glyph(ch)),
    kern: (a, b) => {
      const [l, r] = [glyph(a), glyph(b)];
      return l && r ? orZero(() => kern(l, r)) : 0;
    },
    outline: (ch) => shape(glyph(ch)),
  };
}
