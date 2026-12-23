import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_FACES,
  FontError,
  ROUNDED_FACE,
  SANS_FACE,
  createExportRenderDocument,
  layoutTitle,
  readFontFile,
  renderFilmFrame,
  titleFace,
  titleWidth,
} from '../src';
import { defaultTitleStyle } from '../src/doc/film-defaults';
import { filmEditor, undoManager } from './film-script-fixture';
import { ADVANCES, tinyFont } from './font-helpers';

/* The typefaces of titles: the built-in ones and font files (film/fonts/). */

const KINDS = ['TTF', 'CFF', 'WOFF'] as const;
const base64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');
const bounds = (outline: readonly Float64Array[]): number[] => {
  const xs = outline.flatMap((c) => [...c].filter((_, i) => i % 2 === 0));
  const ys = outline.flatMap((c) => [...c].filter((_, i) => i % 2 === 1));
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map((v) => Math.round(v));
};
const area = (outline: readonly Float64Array[]): number => {
  let a = 0;
  for (const c of outline)
    for (let i = 0, k = c.length - 2; i < c.length; k = i, i += 2)
      a += (c[k] * c[i + 1] - c[i] * c[k + 1]) / 2;
  return Math.abs(a);
};

describe('font files', () => {
  it('give their letters, widths, pairs and names, in every kind of file', () => {
    for (const kind of KINDS) {
      const f = readFontFile(tinyFont(kind));
      expect([f.units_per_em, f.glyphs, f.family, f.names.style], kind).toEqual([1000, 6, 'Tiny', 'Regular']);
      expect(f.names.credit).toBe('Tiny by A. Hand (free for tests)');
      expect(f.advance('O')).toBe(ADVANCES[2]);
      expect(f.advance('x')).toBe(ADVANCES[0]);
      expect([f.has('A'), f.has('Ä'), f.has('x')]).toEqual([true, true, false]);
      expect([f.kern!('A', 'V'), f.kern!('V', 'A')]).toEqual([-120, 0]);
      expect(bounds(f.outline('A'))).toEqual([50, 0, 650, 700]);
      expect(area(f.outline('A'))).toBeCloseTo(210_000, 0);
      expect(bounds(f.outline('O'))).toEqual([50, 0, 750, 700]);
      expect(f.outline('O').length).toBe(kind === 'CFF' ? 1 : 2);
      // curves, not corners
      expect(f.outline('O')[0].length).toBeGreaterThan(30);
    }
    expect(bounds(readFontFile(tinyFont()).outline('Ä'))).toEqual([50, 0, 650, 900]);
  });

  it('do not hang on a letter made of itself: it ends or is left out, the others stay', () => {
    for (const kind of KINDS) {
      const f = readFontFile(tinyFont(kind));
      expect(f.outline('Ö').length).toBeLessThan(200);
      expect(f.outline('A')).toHaveLength(1);
    }
  });

  it('that are damaged, cut off or something else are refused, never thrown about', () => {
    const say = (b: Uint8Array) => {
      try {
        const f = readFontFile(b);
        for (const ch of 'AOVÄÖ') {
          f.outline(ch);
          f.advance(ch);
          f.kern!(ch, 'V');
        }
        return 'read';
      } catch (e) {
        expect(e).toBeInstanceOf(FontError);
        return (e as Error).message;
      }
    };
    expect(say(new Uint8Array(3))).toMatch(/no font file/);
    expect(say(new Uint8Array(400))).toMatch(/no TrueType/);
    expect(say(Uint8Array.from('wOF2............', (c) => c.charCodeAt(0)))).toMatch(/WOFF2/);
    for (const kind of KINDS) {
      const whole = tinyFont(kind);
      for (let n = 0; n < whole.length; n += 7) say(whole.slice(0, n));
      // every byte wrong once, by a fixed rule
      for (let i = 0; i < whole.length; i++) {
        const b = whole.slice();
        b[i] ^= 1 + ((i * 73) % 255);
        say(b);
      }
    }
  });
});

describe('film.font_import', () => {
  it('brings a file in once; titles are measured and drawn in it', () => {
    const e = filmEditor();
    e.ok('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 24 });
    const t = e.ok('film.strip_add', {
      type: 'TITLE',
      text: 'AVO',
      frame_length: 20,
      style: { size: 0.3, shadow: 0, animation: 'NONE' },
    });
    const draw = () =>
      Uint8ClampedArray.from(
        renderFilmFrame(createExportRenderDocument(e.doc), 4, { width: 160, height: 90, quality: 'draft' })
          .data,
      );
    const before = draw();
    const undo = undoManager(e.doc);
    const r = e.ok('film.font_import', { data_base64: `data:font/ttf;base64,${base64(tinyFont())}` });
    expect(r).toMatchObject({
      name: 'Tiny',
      family: 'Tiny',
      glyphs: 6,
      already_there: false,
      missing_letters: [],
    });
    expect(e.doc.getFont(r.font)).toMatchObject({
      mime: 'font/ttf',
      credit: 'Tiny by A. Hand (free for tests)',
    });
    expect(e.ok('film.font_import', { data_base64: base64(tinyFont()) })).toMatchObject({
      font: r.font,
      already_there: true,
    });
    e.ok('film.strip_update', { strip: t.strip, style: { font: 'Tiny' } });
    const s = e.doc.getStrip(t.strip)!;
    const face = titleFace(e.doc, s.style);
    expect(face.family).toBe('Tiny');
    expect(titleWidth('AVO', 0, face)).toBeCloseTo((700 + 700 + 800 - 120) / 1000, 9);
    expect(draw()).not.toEqual(before);
    // its maker is named in the credits
    expect(e.ok('film.credits', { style: 'CARDS' }).strips.length).toBeGreaterThan(0);
    expect(e.doc.listStrips().some((x) => x.text.includes('A. Hand'))).toBe(true);
    undo.undo();
    undo.undo();
    undo.undo();
    expect(e.doc.listFonts()).toEqual([]);
  });

  it('says which letters of the titles a font lacks, and lends them', () => {
    const e = filmEditor();
    e.ok('film.strip_add', { type: 'TITLE', text: 'A big VOW', frame_length: 20 });
    const r = e.ok('film.font_import', { data_base64: base64(tinyFont('WOFF')), name: 'Mine', credit: '' });
    expect(r.missing_letters).toEqual(['W', 'b', 'g', 'i']);
    expect(e.reports.join()).toMatch(/built-in letters/);
    const face = titleFace(e.doc, { font: r.font });
    expect(face.outline('W').length).toBeGreaterThan(0);
    expect(face.advance('W') / face.units_per_em).toBeCloseTo(
      SANS_FACE.advance('W') / SANS_FACE.units_per_em,
      9,
    );
  });

  it('refuses what is no font, and removal leaves titles in the built-in face', () => {
    const e = filmEditor();
    expect(e.no('film.font_import', { data_base64: base64(new Uint8Array(100)) })).toMatch(/cannot be read/);
    const { font } = e.ok('film.font_import', { data_base64: base64(tinyFont('CFF')) });
    e.ok('film.strip_add', { type: 'TITLE', text: 'AV', frame_length: 20, style: { font: 'Tiny' } });
    expect(e.ok('film.font_remove', { font })).toMatchObject({ removed: 1, left: 0, titles_changed: ['AV'] });
    expect(e.doc.listStrips()[0].style.font).toBeNull();
  });
});

describe('the built-in faces', () => {
  const LETTERS =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,:;!?&()-–—’“”…ÄÖÜäöüßÅåØøÆæÉéèêçñŁłŚśřžŠ';

  it('have a shape and a width for the letters of the languages of Europe', () => {
    for (const [name, face] of Object.entries(BUILT_IN_FACES))
      for (const ch of LETTERS) {
        expect(face.has(ch), `${name} ${ch}`).toBe(true);
        expect(face.outline(ch).length, `${name} ${ch}`).toBeGreaterThan(0);
        expect(face.advance(ch)).toBeGreaterThan(100);
        const [x0, , x1] = bounds(face.outline(ch));
        // no letter reaches far into its neighbours
        expect(x0, `${name} ${ch}`).toBeGreaterThan(-120);
        expect(x1, `${name} ${ch}`).toBeLessThan(face.advance(ch) + 120);
      }
  });

  it('set open pairs closer and straight ones as they are', () => {
    for (const face of [SANS_FACE, ROUNDED_FACE]) {
      expect(face.kern!('A', 'V')).toBeLessThan(-20);
      expect(face.kern!('T', 'o')).toBeLessThan(-20);
      expect(Math.abs(face.kern!('H', 'H'))).toBeLessThan(12);
    }
  });

  it('can be named by a line of a title, and are measured there', () => {
    const style = { ...defaultTitleStyle('TITLE'), size: 0.1 };
    const l = layoutTitle('{1 ROUNDED}Boat\n{1}Boat\n{1 NOPE}Boat', style, 2);
    expect(l.runs.map((r) => r.face)).toEqual(['ROUNDED', null, null]);
    expect(l.runs[0].width).toBeCloseTo(titleWidth('Boat', style.tracking, ROUNDED_FACE) * 0.1, 9);
    expect(l.runs[1].width).toBeCloseTo(l.runs[2].width, 9);
  });
});
