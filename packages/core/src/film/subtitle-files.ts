/*
 * Reads subtitle files: SubRip (.srt) and WebVTT (.vtt), what export/film-files.ts writes and other
 * programs give. Styles and positions are left out: the film's own style is used.
 */

/** One subtitle of a file; times in seconds from its start. */
export interface SubtitleLine {
  from: number;
  to: number;
  text: string;
  /** Who says it, where the file tells (a voice tag of WebVTT). */
  speaker?: string;
}

const TIME = String.raw`(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})`;
const ARROW = new RegExp(String.raw`^\s*${TIME}\s*-->\s*${TIME}`);

const seconds = (h: string | undefined, m: string, s: string, ms: string): number =>
  Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  nbsp: ' ',
  lrm: '',
  rlm: '',
  quot: '"',
};

function plainText(line: string): string {
  return line
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<\/?[a-z\d][^>]*>/gi, '')
    .replace(/&([a-z]+);/g, (all, name: string) => ENTITIES[name] ?? all)
    .trim();
}

/** The subtitles of a file, in the order they come; empty when it holds none. */
export function readSubtitleFile(text: string): SubtitleLine[] {
  const out: SubtitleLine[] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = ARROW.exec(lines[i]);
    if (!m) continue;
    const from = seconds(m[1], m[2], m[3], m[4]);
    const to = seconds(m[5], m[6], m[7], m[8]);
    const said: string[] = [];
    // up to the empty line; a file without empty lines goes on with a number and a time
    while (i + 1 < lines.length && lines[i + 1].trim()) {
      if (ARROW.test(lines[i + 1])) break;
      if (/^\s*\d+\s*$/.test(lines[i + 1]) && ARROW.test(lines[i + 2] ?? '')) break;
      said.push(lines[++i]);
    }
    const speaker = /<v(?:\.[^\s>]*)?\s+([^>]+)>/i.exec(said[0] ?? '')?.[1].trim();
    const words = said.map(plainText).filter(Boolean).join('\n');
    if (words && to > from) out.push({ from, to, text: words, ...(speaker ? { speaker } : {}) });
  }
  return out.sort((a, b) => a.from - b.from || a.to - b.to);
}
