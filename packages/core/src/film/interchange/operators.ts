import { z } from 'zod';
import {
  filmCreditsText,
  filmCues,
  filmShotList,
  cuesInSeconds,
  readSubtitles,
  writeSrt,
  writeVtt,
} from '../../export/film-files';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { CallRunner } from '../call-runner';
import { filmCall } from '../calls';
import { refuse } from '../params';
import { filmTimeline } from '../timeline';
import { applyCut } from './apply';
import { tableCsv } from './csv';
import { CUT_MEDIA, cutList, fileName } from './cut-list';
import { readEdl, writeEdl, type ReadCut } from './edl';
import { writeFcpxml } from './fcpxml';
import { breakdownTables, shotTable, tableMarkdown } from './lists';
import { readOtio, writeOtio } from './otio';
import { droppedNumbers, readSmpte } from './timecode';

/*
 * The film in the files of other programs: film.export_text gives them as text, film.import_text reads them.
 */

/** What film.export_text writes: the ending of its file and what it is. */
export const FILM_TEXTS = {
  FOUNTAIN: ['.fountain', 'the script'],
  SRT: ['.srt', 'subtitles'],
  VTT: ['.vtt', 'subtitles with speakers, for the web'],
  EDL: ['.edl', 'the cut as CMX3600, for every editing program'],
  OTIO: ['.otio', 'the cut as OpenTimelineIO; film.import_text takes over what was changed in it'],
  FCPXML: ['.fcpxml', 'the cut for Final Cut Pro and DaVinci Resolve'],
  SHOT_LIST: ['-shots.md', 'the shots as a table to read'],
  SHOT_LIST_CSV: ['-shots.csv', 'the shots for a spreadsheet'],
  BREAKDOWN: ['-breakdown.md', 'scenes and cast with what they need'],
  BREAKDOWN_CSV: ['-breakdown.csv', 'the scenes for a spreadsheet'],
  CREDITS: ['-credits.txt', 'makers and licences'],
} as const;
export type FilmTextKind = keyof typeof FILM_TEXTS;
const KINDS = Object.keys(FILM_TEXTS) as [FilmTextKind, ...FilmTextKind[]];

export const IMPORT_TEXTS = ['AUTO', 'FOUNTAIN', 'SUBTITLES', 'OTIO', 'EDL'] as const;
type ImportText = (typeof IMPORT_TEXTS)[number];

/** What a text is, by what stands in it. */
export function filmTextKind(text: string): Exclude<ImportText, 'AUTO'> {
  const start = text.replace(/^\uFEFF/, '').trimStart();
  if (start.startsWith('{')) return 'OTIO';
  if (/^WEBVTT/.test(start) || /^[\d:]+[,.]\d{1,3}\s*-->/m.test(start)) return 'SUBTITLES';
  if (/^\s*\d+\s+\S+\s+\S+\s+[A-Z]\w*.*(?:\s\d\d[:;]\d\d[:;]\d\d[:;.]\d\d){4}/m.test(start)) return 'EDL';
  return 'FOUNTAIN';
}

const exportText = defineOperator({
  id: 'film.export_text',
  label: 'Film as Text',
  description:
    'Gives the film as the text of a file for people or other programs: script, subtitles, cut lists, tables. A cut list ' +
    'speaks of the picture files of film_export: the whole film as one file whose cuts it knows, or one file for each shot.',
  category: 'Film',
  undo: false,
  schema: z.object({
    what: z.enum(KINDS).describe(KINDS.map((k) => `${k}: ${FILM_TEXTS[k][1]}`).join('. ')),
    media: z
      .enum(CUT_MEDIA)
      .default('FILM')
      .describe(
        'EDL, OTIO, FCPXML. FILM: every shot is a piece of the exported film, titles and transitions are in it. SHOTS: ' +
          'every shot is a file of its own, the frames between shots are empty',
      ),
    file: z
      .string()
      .min(1)
      .max(300)
      .optional()
      .describe("Name of that file (default: the title .mp4); with SHOTS {shot} stands for the shot's name"),
    start: z
      .string()
      .max(20)
      .default('01:00:00:00')
      .describe('EDL, OTIO, FCPXML: timecode of the first frame of the film'),
    drop_frame: z
      .boolean()
      .default(false)
      .describe('EDL, FCPXML: drop-frame timecode, at 29.97 and 59.94 frames a second'),
    sounds: z
      .boolean()
      .default(false)
      .describe(
        'OTIO: also every line, sound and piece of music, on tracks of their own, as clips without files',
      ),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const film = filmTimeline(doc);
    const title = doc.getFilm().title.trim();
    const isCut = p.what === 'EDL' || p.what === 'OTIO' || p.what === 'FCPXML';
    if (!film.shots.length && (isCut || p.what.startsWith('SHOT_LIST')))
      refuse('The film has no shots yet: film.shots_from_script or desk.shot_add makes them');
    if (p.drop_frame && !droppedNumbers(film.fps))
      refuse(`There is no drop-frame timecode at ${film.fps} frames a second, only at 29.97 and 59.94`);
    const start = readSmpte(p.start, film.fps, p.drop_frame);
    if (start === null) refuse(`start is a timecode such as 01:00:00:00, not '${p.start}'`);
    if (p.media === 'SHOTS' && p.file && !p.file.includes('{shot}'))
      refuse("With SHOTS the file name needs {shot}, e.g. 'pictures/{shot}.mov'");
    const cut = () => cutList(doc, { media: p.media, ...(p.file ? { file: p.file } : {}) }, film);
    const { resolution_x: width, resolution_y: height } = doc.getRender();
    const write: Record<FilmTextKind, () => string> = {
      FOUNTAIN: () => doc.getScript(),
      SRT: () => writeSrt(filmCues(doc)),
      VTT: () => writeVtt(filmCues(doc)),
      EDL: () => writeEdl(cut(), { start: start!, drop: p.drop_frame }),
      OTIO: () => writeOtio(cut(), { start: start!, sounds: p.sounds }),
      FCPXML: () => writeFcpxml(cut(), { width, height, start: start!, drop: p.drop_frame }),
      SHOT_LIST: () => tableMarkdown(shotTable(doc)),
      SHOT_LIST_CSV: () => filmShotList(doc),
      BREAKDOWN: () => breakdownTables(doc).map(tableMarkdown).join('\n'),
      BREAKDOWN_CSV: () => {
        const [scenes] = breakdownTables(doc);
        return tableCsv([scenes.head, ...scenes.rows]);
      },
      CREDITS: () => filmCreditsText(doc),
    };
    if ((p.what === 'SRT' || p.what === 'VTT') && !filmCues(doc).length)
      refuse('The film has no subtitles yet: film.subtitles makes them from the script');
    if ((p.what === 'FOUNTAIN' || p.what.startsWith('BREAKDOWN')) && !doc.getScript().trim())
      refuse('The film has no script: film.script_set gives it one');
    if (isCut && p.media === 'SHOTS' && film.shots.some((s) => s.transition || s.ending))
      ctx.report(
        'WARNING',
        'Some shots begin or end with a transition: files of single shots have none in the picture, and the cut list notes them only',
      );
    const text = write[p.what]();
    return { name: `${fileName(title || 'film')}${FILM_TEXTS[p.what][0]}`, what: p.what, text };
  },
});

function importText(reg: OperatorRegistry) {
  return defineOperator({
    id: 'film.import_text',
    label: 'Read Film Text',
    description:
      'Takes a text file of a film over into this one: a script in Fountain, subtitles (SRT, VTT), or a cut this editor wrote ' +
      'as OTIO or EDL and somebody changed elsewhere: order, beginnings and ends of the shots, pauses, shots cut in two.',
    category: 'Film',
    schema: z.object({
      text: z.string().min(1).max(20_000_000).describe('The text of the file'),
      what: z.enum(IMPORT_TEXTS).default('AUTO').describe('What it is; AUTO: by what stands in it'),
      remove_missing: z
        .boolean()
        .default(false)
        .describe('A cut: also remove the shots it does not have, with their cameras (off: they stay)'),
    }),
    execute(ctx, p) {
      const { doc } = ctx;
      const what = p.what === 'AUTO' ? filmTextKind(p.text) : p.what;
      const run = new CallRunner(reg, ctx);
      if (what === 'FOUNTAIN')
        return { what, ...(run.run(filmCall('film.script_set', { text: p.text }), true) as object) };
      if (what === 'SUBTITLES') {
        const cues = cuesInSeconds(readSubtitles(p.text));
        if (!cues.length)
          refuse('There are no subtitles in it: times are written 00:00:01,000 --> 00:00:03,000');
        return { what, ...(run.run(filmCall('film.subtitles', { from: 'CUES', cues }), true) as object) };
      }
      const { fps, shots } = filmTimeline(doc);
      if (!shots.length) refuse('The film has no shots a cut could put in order');
      let cut: ReadCut;
      try {
        cut = what === 'OTIO' ? readOtio(p.text, fps) : readEdl(p.text, fps);
      } catch (err) {
        return refuse(err instanceof Error ? err.message : String(err));
      }
      if (!cut.pieces.some((x) => !x.empty)) refuse('There is no clip in it');
      const done = applyCut(doc, run, cut, { removeMissing: p.remove_missing });
      if (done.missing.length === shots.length)
        refuse('None of its clips is a shot of this film: only a cut this editor wrote can be read back');
      for (const n of done.notes.slice(0, 20)) ctx.report('WARNING', n);
      for (const l of run.log) {
        if (l.failed) ctx.report('WARNING', `${l.operator}: ${l.failed}`);
        for (const w of l.warnings) ctx.report('WARNING', w);
      }
      if (done.missing.length && !p.remove_missing)
        ctx.report(
          'WARNING',
          `The cut does not have ${done.missing.slice(0, 8).join(', ')}: kept behind the shots they followed (remove_missing takes them out)`,
        );
      const film = filmTimeline(doc);
      return { what, ...done, shots: film.shots.map((s) => s.shot.name), film_frames: film.length };
    },
  });
}

/** Registers film.export_text and film.import_text, which runs other operators of `reg`. */
export function registerInterchange(reg: OperatorRegistry): void {
  reg.register(exportText);
  reg.register(importText(reg));
}
