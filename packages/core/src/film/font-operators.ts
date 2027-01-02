import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import { OperatorError } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { base64Decode } from '../util/json';
import { BUILT_IN_FACES } from './fonts/face';
import { FontError, MAX_FONT_BYTES, readFontFile, type FontFile } from './fonts/font-file';
import { keepCut, savedCuts } from './other-cuts';
import { asList, blockOf, refs } from './params';
import { titlePlain } from './title-layout';

/* The operators of typefaces: font files into the project for titles, and out of it. */

/** The mime type of a font file by its first bytes. */
function fontMime(b: Uint8Array): string {
  const tag = String.fromCharCode(...b.subarray(0, 4));
  return tag === 'wOFF'
    ? 'font/woff'
    : tag === 'OTTO'
      ? 'font/otf'
      : tag === 'ttcf'
        ? 'font/collection'
        : 'font/ttf';
}

/** The letters a film's titles use that a face lacks. */
function lacking(doc: SceneDoc, face: FontFile): string[] {
  const used = new Set<string>();
  for (const s of doc.listStrips())
    if (s.type === 'TITLE' || s.type === 'SUBTITLE') for (const ch of titlePlain(s.text)) used.add(ch);
  return [...used].filter((ch) => ch.trim() && !face.has(ch)).sort();
}

const fontImport = defineOperator({
  id: 'film.font_import',
  label: 'Import Font',
  description:
    'Brings a font file into the project: titles, credits and subtitles then name it in style.font. The file is saved ' +
    'with the project; its maker and licence go into the credits. The same file again gives the font that is there. ' +
    `Without files there are the built-in faces ${Object.keys(BUILT_IN_FACES).join(' and ')}.`,
  category: 'Film',
  schema: z.object({
    data_base64: z
      .string()
      .min(1)
      .max(Math.ceil((MAX_FONT_BYTES * 4) / 3) + 200)
      .describe(
        'The file as base64 (a data: URI works too): TrueType, OpenType, a collection (its first font) or WOFF 1, at ' +
          'most 32 MB. WOFF 2 is not read: take the .ttf or .otf',
      ),
    name: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe('What it is called here (default: as the file says)'),
    credit: z
      .string()
      .max(500)
      .optional()
      .describe("Its maker and licence for the credits (default: what the file says; '' = needs none)"),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    let bytes: Uint8Array;
    try {
      bytes = base64Decode(p.data_base64.trim().replace(/^data:[^,]{0,200},/, ''));
    } catch {
      throw new OperatorError('data_base64 is not valid base64', 'INVALID_PARAMS');
    }
    let face: FontFile;
    try {
      face = readFontFile(bytes);
    } catch (e) {
      if (!(e instanceof FontError)) throw e;
      throw new OperatorError(`The font cannot be read: ${e.message}`, 'INVALID_PARAMS');
    }
    const same = doc.listFonts().find((f) => {
      const b = doc.getFontBytes(f.id);
      return !!b && b.length === bytes.length && b.every((v, i) => v === bytes[i]);
    });
    const { family, style, credit } = face.names;
    const plain = [family || 'Font', style === 'Regular' ? '' : style].filter(Boolean).join(' ');
    const id =
      same?.id ??
      doc.addFont(
        { name: p.name ?? plain, family, style, mime: fontMime(bytes), credit: p.credit ?? credit },
        bytes,
      );
    if (same && (p.credit !== undefined || p.name !== undefined))
      doc.updateFont(id, {
        ...(p.credit !== undefined ? { credit: p.credit } : {}),
        ...(p.name !== undefined ? { name: p.name } : {}),
      });
    const missing = lacking(doc, face);
    if (missing.length)
      ctx.report(
        'WARNING',
        `The font has no ${missing.slice(0, 20).join(' ')}: where a title needs them, the built-in letters stand in`,
      );
    const f = doc.getFont(id)!;
    return {
      font: id,
      name: f.name,
      family,
      style,
      credit: f.credit,
      glyphs: face.glyphs,
      file_bytes: bytes.length,
      already_there: !!same,
      missing_letters: missing.slice(0, 100),
    };
  },
});

const fontRemove = defineOperator({
  id: 'film.font_remove',
  label: 'Remove Fonts',
  description:
    'Takes fonts out of the project, and their files with them. Titles that use one go back to the built-in face.',
  category: 'Film',
  schema: z.object({ font: refs('Name or id of the font, or a list', 200) }),
  execute(ctx, p) {
    const { doc } = ctx;
    const all = doc.listFonts();
    const ids = [...new Set(asList(p.font).map((r) => blockOf(all, r, 'Font', '')))];
    const titles: string[] = [];
    for (const s of doc.listStrips())
      if (s.style.font && ids.includes(s.style.font)) {
        titles.push(s.name);
        doc.updateStrip(s.id, { style: { ...s.style, font: null } });
      }
    for (const cut of savedCuts(doc)) {
      const hers = cut.strips.filter((s) => s.style.font && ids.includes(s.style.font));
      if (!hers.length) continue;
      titles.push(...hers.map((s) => `${s.name} (cut ${cut.name})`));
      for (const s of hers) s.style.font = null;
      keepCut(doc, cut);
    }
    for (const id of ids) doc.removeFont(id);
    return { removed: ids.length, left: all.length - ids.length, titles_changed: titles };
  },
});

export function registerFontOperators(reg: OperatorRegistry): void {
  reg.register(fontImport);
  reg.register(fontRemove);
}
