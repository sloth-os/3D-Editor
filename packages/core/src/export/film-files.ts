import type { SceneDoc } from '../doc/scene-doc';
import { filmStrips, filmTimecode, filmTimeline } from '../film/timeline';
import { autoCredits, creditsOwed } from '../film/titles';
import { titlePlain } from '../film/title-layout';
import { fpsRational } from './timing';
import type { FilmExportPlan } from './film-plan';

/*
 * The files of words beside a film: its subtitles as SubRip and WebVTT, its shots as a table, its
 * credits as text. Times count from the first frame of the export.
 */

/** A subtitle in the file: milliseconds from its first frame. */
export interface FilmCue {
  from: number;
  to: number;
  text: string;
  speaker: string;
}

type Part = Pick<FilmExportPlan, 'from' | 'frames'>;

/** The subtitles that show in a part of the film, in the order they come. */
export function filmCues(doc: SceneDoc, part?: Part): FilmCue[] {
  const film = filmTimeline(doc);
  const { from, frames } = part ?? { from: 0, frames: film.length };
  const { num, den } = fpsRational(film.fps);
  const ms = (frame: number) => Math.round((frame * 1000 * den) / num);
  const out: FilmCue[] = [];
  for (const { strip, start, length } of filmStrips(doc, film)) {
    if (strip.type !== 'SUBTITLE') continue;
    const text = titlePlain(strip.text)
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join('\n');
    const a = Math.max(0, start - from);
    const b = Math.min(frames, start + length - from);
    if (text && b > a) out.push({ from: ms(a), to: ms(b), text, speaker: strip.speaker.trim() });
  }
  return out.sort((a, b) => a.from - b.from || a.to - b.to);
}

function clock(ms: number, point: string): string {
  const two = (v: number) => String(Math.floor(v)).padStart(2, '0');
  return `${two(ms / 3_600_000)}:${two((ms / 60_000) % 60)}:${two((ms / 1000) % 60)}${point}${String(ms % 1000).padStart(3, '0')}`;
}

/** SubRip (.srt). */
export function writeSrt(cues: readonly FilmCue[]): string {
  return cues
    .map((c, i) => `${i + 1}\n${clock(c.from, ',')} --> ${clock(c.to, ',')}\n${c.text}\n`)
    .join('\n');
}

/** WebVTT (.vtt), with the speakers as voices. */
export function writeVtt(cues: readonly FilmCue[]): string {
  const safe = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const blocks = cues.map((c) => {
    const who = c.speaker.replace(/\s+/g, ' ');
    return `${clock(c.from, '.')} --> ${clock(c.to, '.')}\n${who ? `<v ${safe(who)}>` : ''}${safe(c.text)}\n`;
  });
  return ['WEBVTT\n', ...blocks].join('\n');
}

const CLOCK = String.raw`(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})`;
const TIMES = new RegExp(`^\\s*${CLOCK}\\s*-->\\s*${CLOCK}`);
const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: ' ',
  lrm: '',
  rlm: '',
  quot: '"',
};

/**
 * Reads subtitles written as SubRip or WebVTT, in the order they come. Marks of style are left out; WebVTT's
 * voices, and a name before a colon in capitals, are the speakers. A block that cannot be read is left out.
 */
export function readSubtitles(text: string): FilmCue[] {
  const out: FilmCue[] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = TIMES.exec(lines[i]);
    if (!m) continue;
    const ms = (k: number) =>
      (Number(m[k] ?? 0) * 3600 + Number(m[k + 1]) * 60 + Number(m[k + 2])) * 1000 +
      Number(m[k + 3].padEnd(3, '0'));
    const said: string[] = [];
    // up to the empty line; a file without empty lines goes on with a number and a time
    while (i + 1 < lines.length && lines[i + 1].trim()) {
      if (TIMES.test(lines[i + 1])) break;
      if (/^\s*\d+\s*$/.test(lines[i + 1]) && TIMES.test(lines[i + 2] ?? '')) break;
      said.push(lines[++i]);
    }
    const voice = /<v(?:\.[^\s>]*)?\s+([^>]+)>/i.exec(said.join('\n'));
    let words = said
      .map((line) =>
        line
          .replace(/<[^>]{0,200}>|\{\\[^}]{0,200}\}/g, '')
          .replace(/&([a-z]+);/g, (all, name: string) => ENTITIES[name] ?? all)
          .trim(),
      )
      .filter(Boolean)
      .join('\n');
    let speaker = voice ? voice[1].trim() : '';
    const named = speaker ? null : /^([\p{Lu}][\p{Lu}\d .'’-]{0,40}):\s+(?=\S)/u.exec(words);
    if (named) {
      speaker = named[1].trim();
      words = words.slice(named[0].length);
    }
    const [from, to] = [ms(1), ms(5)];
    if (words && to > from) out.push({ from, to, text: words, speaker });
  }
  return out.sort((a, b) => a.from - b.from || a.to - b.to);
}

/** Subtitles as film.subtitles takes them (CUES): in seconds, a speaker only where there is one. */
export const cuesInSeconds = (
  cues: readonly FilmCue[],
): { from: number; to: number; text: string; speaker?: string }[] =>
  cues.map(({ from, to, text, speaker }) => ({
    from: from / 1000,
    to: to / 1000,
    text,
    ...(speaker ? { speaker } : {}),
  }));

/** The shots of the film as a table: comma-separated values with a heading. */
export function filmShotList(doc: SceneDoc, part?: Part): string {
  const film = filmTimeline(doc);
  const { from, frames } = part ?? { from: 0, frames: film.length };
  // a leading = + - @ would be a formula to a spreadsheet
  const cell = (v: string | number) => {
    const s = typeof v === 'string' ? v.replace(/^(?=[=+\-@\t])/, "'") : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows: (string | number)[][] = [
    [
      'number',
      'shot',
      'scene',
      'from',
      'to',
      'seconds',
      'film_frame',
      'frames',
      'scene_frame_start',
      'scene_frame_end',
      'speed',
      'camera',
      'transition',
      'status',
      'shows',
    ],
  ];
  for (const s of film.shots) {
    if (s.start + s.length <= from || s.start >= from + frames) continue;
    const camera = s.shot.camera ? doc.getObject(s.shot.camera)?.name : '';
    const plan = s.film.plan as { what?: string; text?: string } | undefined;
    rows.push([
      s.index + 1,
      s.shot.name,
      s.film.scene,
      filmTimecode(s.start - from, film.fps),
      filmTimecode(s.start - from + s.length, film.fps),
      Math.round((s.length / film.fps) * 100) / 100,
      s.start - from,
      s.length,
      s.shot.frame_start,
      s.shot.frame_end,
      s.speed,
      camera ?? '',
      s.transition ? `${s.transition.type} ${s.transition.length}` : 'CUT',
      s.film.status,
      plan?.text || plan?.what || '',
    ]);
  }
  return rows.map((r) => r.map(cell).join(',')).join('\n') + '\n';
}

/** Who made the film and what is in it, with the makers and licences that are to be named. */
export function filmCreditsText(doc: SceneDoc): string {
  const film = doc.getFilm();
  const lines = [film.title.trim() || 'Untitled'];
  for (const s of autoCredits(doc)) {
    if (/^(?:Sound and music|Models|Typefaces)$/.test(s.heading ?? '')) continue;
    lines.push('', s.heading ?? '', ...s.entries.flatMap((e) => e.names.map((n) => `  ${n}`)));
  }
  const owed = creditsOwed(doc);
  if (owed.length) {
    lines.push('', 'Used in this film');
    for (const o of owed) lines.push(`  ${o.name}: ${o.credit}`);
  }
  return lines.join('\n') + '\n';
}
