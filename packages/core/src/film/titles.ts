import type { SceneDoc } from '../doc/scene-doc';
import type { StripData, TitleStyle } from '../doc/types';
import { defaultTitleStyle } from '../doc/film-defaults';
import { credits as modelCredits } from '../export/manifest';
import { BUILT_IN_FACES, SANS_FACE, type Typeface } from './fonts/face';
import {
  layoutTitle,
  titlePlain,
  titleReadSeconds,
  titleWidth,
  TITLE_SAFE,
  type TitleLayout,
} from './title-layout';

/*
 * The titles a film needs, as presets of the title strip, and the text of its credits. Sizes are made
 * for the shape of the film's picture: what stands low keeps clear of the bars of a wide one.
 */

export const TITLE_PRESETS = [
  'OPENING',
  'CHAPTER',
  'LOWER_THIRD',
  'CAPTION',
  'BIG_WORD',
  'CARD',
  'CREDIT',
  'THE_END',
] as const;
export type TitlePreset = (typeof TITLE_PRESETS)[number];

/** Where the film's picture is inside the frame: all of it, or what the bars of its aspect leave free. */
export interface FilmFrame {
  /** Width / height of the whole frame. */
  aspect: number;
  /** The picture: shares of the frame from the left and from the top. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function filmFrameShape(doc: SceneDoc): FilmFrame {
  const r = doc.getRender();
  return frameShape(Number(r.resolution_x), Number(r.resolution_y), 0, doc.getFilm().aspect);
}

/**
 * The shape of a picture `width` × `height` of a film: with bars for `want` (width / height, null: the
 * whole of it). A small copy of a frame of shape `whole`, off it by a rounded pixel, keeps that shape,
 * so that titles break the same way at every size.
 */
export function frameShape(width: number, height: number, whole: number, want: number | null): FilmFrame {
  let aspect = width > 0 && height > 0 ? width / height : 16 / 9;
  if (whole > 0 && Math.abs(whole / aspect - 1) < 0.01) aspect = whole;
  const out = { aspect, x0: 0, y0: 0, x1: 1, y1: 1 };
  if (!want || !(want > 0) || Math.abs(want / aspect - 1) < 0.005) return out;
  if (want > aspect) {
    out.y0 = (1 - aspect / want) / 2;
    out.y1 = 1 - out.y0;
  } else {
    out.x0 = (1 - want / aspect) / 2;
    out.x1 = 1 - out.x0;
  }
  return out;
}

interface Preset {
  style: Partial<TitleStyle>;
  /** Size of the second line, a share of the first; and how much larger the first is without one. */
  second: number;
  alone?: number;
  /** Shortest time it stands, and its fades (seconds). */
  seconds: number;
  fade: number;
  /** Longest it may be before its size goes down: lines. */
  lines: number;
}

/** The names of films and people are set in the heavy round face, what is read in the light one. */
const TITLE_FACE = { font: 'ROUNDED' } as const;

const PRESETS: Readonly<Record<TitlePreset, Preset>> = {
  OPENING: {
    style: {
      ...TITLE_FACE,
      size: 0.17,
      tracking: 0.03,
      y: 0.46,
      leading: 1.12,
      shadow: 0.045,
      animation: 'TRACK',
    },
    second: 0.3,
    seconds: 4,
    fade: 0.75,
    lines: 2,
  },
  CHAPTER: {
    style: { ...TITLE_FACE, size: 0.06, tracking: 0.04, leading: 1.3, shadow: 0.05, animation: 'FADE' },
    second: 1.9,
    alone: 1.9,
    seconds: 3,
    fade: 0.6,
    lines: 1,
  },
  LOWER_THIRD: {
    style: {
      ...TITLE_FACE,
      size: 0.068,
      align: 'LEFT',
      x: 0.07,
      y: 0.91,
      leading: 1.15,
      shadow: 0.06,
      animation: 'RISE',
    },
    second: 0.62,
    seconds: 3.5,
    fade: 0.5,
    lines: 1,
  },
  CAPTION: {
    style: { size: 0.048, align: 'LEFT', x: 0.07, y: 0.91, tracking: 0.05, shadow: 0.08, animation: 'TYPE' },
    second: 0.85,
    seconds: 3,
    fade: 0.4,
    lines: 2,
  },
  BIG_WORD: {
    style: { ...TITLE_FACE, size: 0.3, leading: 1, shadow: 0.03, animation: 'NONE' },
    second: 0.3,
    seconds: 1.5,
    fade: 0,
    lines: 1,
  },
  CARD: {
    style: { size: 0.062, leading: 1.5, shadow: 0.05, animation: 'FADE' },
    second: 0.7,
    seconds: 3,
    fade: 0.6,
    lines: 8,
  },
  CREDIT: {
    style: { size: 0.044, y: 0.86, tracking: 0.03, leading: 1.25, shadow: 0.07, animation: 'FADE' },
    second: 1.6,
    alone: 1.6,
    seconds: 2.5,
    fade: 0.5,
    lines: 2,
  },
  THE_END: {
    style: { ...TITLE_FACE, size: 0.15, tracking: 0.01, shadow: 0.045, animation: 'FADE' },
    second: 0.35,
    seconds: 3,
    fade: 0.8,
    lines: 1,
  },
};

/** A title strip of a preset: its text with the second line, its style, its length and fades in frames. */
export function presetTitle(
  preset: TitlePreset,
  text: string,
  o: {
    second?: string;
    style?: Partial<TitleStyle>;
    frame: FilmFrame;
    fps: number;
    length?: number;
    face?: Typeface;
  },
): Pick<StripData, 'text' | 'style' | 'frame_length' | 'fade_in' | 'fade_out'> {
  const p = PRESETS[preset];
  const style: TitleStyle = { ...defaultTitleStyle('TITLE'), ...p.style };
  const f = o.frame;
  const face = o.face ?? BUILT_IN_FACES[o.style?.font ?? p.style.font ?? 'SANS'] ?? SANS_FACE;
  // the picture inside the bars: its height gives the size, its edges the place
  const high = f.y1 - f.y0;
  // (what is small already must stay readable in a wide picture)
  style.size *= Math.max(style.size < 0.1 ? 0.88 : 0.75, high) * (o.second ? 1 : (p.alone ?? 1));
  style.x = f.x0 + style.x * (f.x1 - f.x0);
  style.y = f.y0 + style.y * high;
  Object.assign(style, o.style);
  const wanted = style.size;
  // a long title gets smaller, the line under it stays readable
  const both = (): string => {
    const k = Math.min(p.second * (wanted / style.size), Math.max(0.6, p.second));
    return o.second ? `${text}\n{${Math.round(k * 100) / 100}}${o.second}` : text;
  };
  if (o.style?.size === undefined) {
    const room = Math.max(0.2, f.x1 - f.x0 - 2 * TITLE_SAFE) * f.aspect;
    if (preset === 'BIG_WORD') {
      // as wide as the picture has room for, and never taller than half of it
      const widest = Math.max(...text.split('\n').map((l) => titleWidth(l, style.tracking, face)), 0.1);
      style.size = Math.min(0.55 * high, (room * 0.94) / widest);
    } else {
      // smaller until it stands in few enough lines
      // (an upright picture has room for more of them)
      const upright = (f.x1 - f.x0) * f.aspect < high;
      const few = p.lines + (p.lines > 1 && upright ? 1 : 0);
      const most = Math.max(few, text.split('\n').length) + (o.second ? o.second.split('\n').length : 0);
      for (let i = 0; i < 12; i++) {
        const l = layoutTitle(both(), style, f, face);
        const tall = l.box ? l.box.y1 - l.box.y0 : 0;
        if (l.lines <= most && !l.too_wide && tall < high * 0.8) break;
        style.size *= 0.92;
      }
    }
  }
  style.size = Math.round(style.size * 1e4) / 1e4;
  const whole = both();
  const fade = Math.round(p.fade * o.fps);
  const reads = titleReadSeconds(whole) + p.fade;
  const length = o.length ?? Math.round(Math.max(p.seconds, reads) * o.fps);
  const f2 = Math.min(fade, Math.floor(length / 3));
  // a text typed letter by letter comes by itself
  return {
    text: whole,
    style,
    frame_length: length,
    fade_in: style.animation === 'TYPE' ? 0 : f2,
    fade_out: f2,
  };
}

// ---------------------------------------------------------------------------- credits

export interface CreditEntry {
  /** What they did ('' = the names alone). */
  role?: string;
  names: readonly string[];
}

export interface CreditSection {
  heading?: string;
  entries: readonly CreditEntry[];
}

/** A character's name as a credit has it: 'OTTO' is Otto, 'MRS. O'NEILL' is Mrs. O'Neill. */
export function nameCase(name: string): string {
  if (name !== name.toUpperCase()) return name;
  return name
    .toLowerCase()
    .replace(/(^|[\s\-.'’(])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase())
    .replace(/(['’])S(?=\s|$)/g, '$1s');
}

/** What the film itself knows to credit: its maker, its characters, and what others made. */
export function autoCredits(doc: SceneDoc, o: { characters?: readonly string[] } = {}): CreditSection[] {
  const film = doc.getFilm();
  const out: CreditSection[] = [];
  if (film.author.trim()) out.push({ heading: 'A film by', entries: [{ names: [film.author.trim()] }] });
  const names = o.characters ?? film.cast.map((r) => r.name);
  if (names.length) out.push({ heading: 'Characters', entries: [{ names: names.map((n) => nameCase(n)) }] });
  const sources = creditsOwed(doc);
  const by = (kind: OwedCredit['kind']) => [
    ...new Set(sources.filter((s) => s.kind === kind).map((s) => s.credit)),
  ];
  const kinds: [string, string[]][] = [
    ['Sound and music', by('SOUND')],
    ['Models', by('MODEL')],
    ['Typefaces', by('FONT')],
    ['Moving pictures', by('MOVIE')],
  ];
  for (const [heading, list] of kinds) if (list.length) out.push({ heading, entries: [{ names: list }] });
  return out;
}

/** Something in the project whose maker or licence is to be named. */
export interface OwedCredit {
  kind: 'SOUND' | 'FONT' | 'MOVIE' | 'MODEL';
  id: string;
  name: string;
  /** The words for the credits. */
  credit: string;
}

/** Licences that ask for nothing: what is under them need not be named. */
const FREE = /^(?:cc0|cc0-1\.0|public domain|pdm|unlicense|0bsd|mit-0|wtfpl)\b/i;

export function creditsOwed(doc: SceneDoc): OwedCredit[] {
  const out: OwedCredit[] = [];
  for (const s of doc.listSounds())
    if (s.credit.trim()) out.push({ kind: 'SOUND', id: s.id, name: s.name, credit: s.credit.trim() });
  for (const m of doc.listMovies())
    if (m.credit.trim()) out.push({ kind: 'MOVIE', id: m.id, name: m.name, credit: m.credit.trim() });
  for (const f of doc.listFonts())
    if (f.credit.trim()) out.push({ kind: 'FONT', id: f.id, name: f.name, credit: f.credit.trim() });
  const seen = new Set<string>();
  for (const m of modelCredits(doc)) {
    if (!m.author && (!m.license || FREE.test(m.license))) continue;
    const name = m.name.replace(/\.\d+$/, '');
    const credit = `${name}${m.author ? ` by ${m.author}` : ''}${m.license ? ` (${m.license})` : ''}`;
    if (seen.has(credit)) continue;
    seen.add(credit);
    out.push({ kind: 'MODEL', id: m.object, name, credit });
  }
  return out;
}

/** The credits' text in the marks of title-layout.ts, by section. */
export function creditTexts(sections: readonly CreditSection[]): string[] {
  const one = (t: string) => t.replace(/\s+/g, ' ').trim();
  return sections
    .map((s) => {
      const lines: string[] = [];
      if (s.heading) lines.push(`{0.62}${one(s.heading).toUpperCase()}`, '{0.2}');
      for (const e of s.entries) {
        const names = e.names.map(one).filter(Boolean);
        if (e.role?.trim()) names.forEach((n, i) => lines.push(`${i ? '' : one(e.role!)}\t${n}`));
        else lines.push(...names);
      }
      return lines.join('\n');
    })
    .filter((t) => titlePlain(t).trim());
}

/** The way of a roll, in heights of the picture: from below it until its last line is out at the top. */
export function rollWay(l: TitleLayout): number {
  return 1 + (l.box ? l.box.y1 - l.box.y0 : 0);
}

/** Heights of the picture a roll moves in a second: four lines of 1080 a frame at 24. */
const ROLL_SPEED = (4 * 24) / 1080;

/** The strips of a film's credits: one roll, or cards one after the other. Lengths in film frames. */
export function creditStrips(
  sections: readonly CreditSection[],
  o: {
    title: string;
    style: 'ROLL' | 'CARDS';
    title_style?: Partial<TitleStyle>;
    frame: FilmFrame;
    fps: number;
    length?: number;
    face?: Typeface;
    /** Lines of the film's pictures: a roll moves by whole ones, or it would shiver. */
    lines?: number;
  },
): Pick<StripData, 'text' | 'style' | 'frame_length' | 'fade_in' | 'fade_out'>[] {
  const texts = creditTexts(sections);
  if (!texts.length) return [];
  const f = o.frame;
  const high = f.y1 - f.y0;
  const style: TitleStyle = {
    ...defaultTitleStyle('TITLE'),
    // an upright picture has room for less in a line
    size: 0.05 * Math.max(0.86, high) * Math.min(1, Math.max(0.6, ((f.x1 - f.x0) * f.aspect) / 1.2)),
    leading: 1.5,
    shadow: 0,
    x: (f.x0 + f.x1) / 2,
    ...o.title_style,
  };
  const face = o.face ?? BUILT_IN_FACES[style.font ?? 'SANS'] ?? SANS_FACE;
  // no name so long that it leaves its column
  if (o.title_style?.size === undefined)
    for (let i = 0; i < 8 && layoutTitle(texts.join('\n'), style, f, face).too_wide; i++) style.size *= 0.92;
  if (o.style === 'ROLL') {
    const text = [
      ...(o.title ? [`{2.1${o.title_style?.font === undefined ? ' ROUNDED' : ''}}${o.title}`] : []),
      ...texts,
    ].join('\n\n\n');
    const rolls: TitleStyle = { ...style, animation: 'ROLL' };
    const way = rollWay(layoutTitle(text, rolls, f, face));
    const lines = o.lines && o.lines > 0 ? o.lines : 1080;
    const step = Math.max(1, Math.round((ROLL_SPEED * lines) / o.fps));
    return [
      {
        text,
        style: rolls,
        frame_length: o.length ?? Math.ceil((way * lines) / step),
        fade_in: 0,
        fade_out: 0,
      },
    ];
  }
  // short sections share a card
  const cards: string[] = [];
  for (const t of texts) {
    const lines = t.split('\n');
    const head = lines[0].startsWith('{') ? lines.slice(0, 2) : [];
    for (let i = head.length; i < lines.length; i += 9)
      cards.push([...head, ...lines.slice(i, i + 9)].join('\n'));
  }
  const times = cards.map((t) => Math.max(2.5, titleReadSeconds(t) + 1));
  const sum = times.reduce((a, b) => a + b, 0);
  const fit = o.length ? o.length / (sum * o.fps) : 1;
  return cards.map((text, i) => {
    const length = Math.max(2, Math.floor(times[i] * o.fps * fit));
    const fade = Math.min(Math.round(0.5 * o.fps), Math.floor(length / 3));
    return {
      text,
      style: { ...style, animation: 'FADE' as const },
      frame_length: length,
      fade_in: fade,
      fade_out: fade,
    };
  });
}
