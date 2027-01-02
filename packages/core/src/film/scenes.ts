import type { FountainElement, FountainScript } from './fountain';
import { fountainPlain } from './fountain';
import {
  BeatReader,
  cueSpeakers,
  isGroupName,
  isNarratorName,
  nameBook,
  type NameBook,
  type ScriptBeat,
} from './beats';
import { speechSeconds } from './script-words';

/*
 * The scenes of a script: where and when each plays, who is in it, what is said and done, and how long
 * it takes. Shots, sounds and subtitles go by a scene's number, so scenes the script does not number
 * are counted here, always the same way.
 */

/** A line a character says: a cue's text, or the part of it before or after a parenthetical. */
export interface ScriptLine {
  /** Its place among the scene's lines, from 0. */
  index: number;
  /** The cue's name as the script has it, in capitals. */
  speaker: string;
  /** Who says it: more than one for a cue of several ('ANNA & BEN'). */
  who: string[];
  text: string;
  /** What stands in parentheses before it: how it is said. */
  parenthetical: string;
  /** 'V.O.', 'O.S.', "CONT'D". */
  extensions: string[];
  /** Heard over the picture, its speaker not seen (V.O., O.S., O.C.). */
  off: boolean;
  /** Said at the same time as the line before it. */
  dual: boolean;
  lyrics: boolean;
  /** Seconds it takes to say, and of silence before it ('(beat)'). */
  seconds: number;
  pause: number;
  /** Where the cue's text stands in the script. */
  from: number;
  to: number;
}

/** The parts of a scene in the order of the script. */
export type ScenePart =
  | {
      type: 'BEAT';
      beat: ScriptBeat;
      /** Where its paragraph stands in the script. */
      from: number;
      to: number;
    }
  | { type: 'LINE'; line: ScriptLine };

export const DAYTIMES = ['DAWN', 'DAY', 'DUSK', 'NIGHT'] as const;
export type Daytime = (typeof DAYTIMES)[number];

export interface ScriptScene {
  /** Its place among the scenes, from 0. */
  index: number;
  /** Its number; `numbered`: the script says so itself. */
  number: string;
  numbered: boolean;
  /** The heading without its number ('' for what stands before the first one). */
  heading: string;
  int_ext: 'INT' | 'EXT' | 'INT_EXT' | '';
  place: string;
  /** A part of the place: 'BACK ROOM' of 'OTTO'S SHED - BACK ROOM'. */
  area: string;
  /** The time as the heading has it, and which light that is ('' when nothing says). */
  time: string;
  daytime: Daytime | '';
  /** Everybody who speaks or is seen in it, in the order they come. */
  characters: string[];
  /** Those of them who are only heard. */
  voices: string[];
  lines: ScriptLine[];
  /** Its paragraphs of action. */
  action: string[];
  beats: ScriptBeat[];
  parts: ScenePart[];
  seconds: number;
  /** Length on the page, in eighths. */
  eighths: number;
  /** What the script says leads into it ('CUT TO:', 'DISSOLVE TO:'), '' without. */
  transition: string;
  /** What leads out of it: only the last scene has one ('FADE OUT.'). */
  ending: string;
  synopsis: string;
  /** The act or sequence it stands in. */
  section: string;
  /** Where it stands in the script: heading, and up to the next scene. */
  from: number;
  heading_to: number;
  to: number;
}

/** How long lines take: by a voice, or as long as a sound that speaks them. */
export interface ScriptTiming {
  /** Words a minute of a character's voice. */
  rate?: (speaker: string) => number;
  /** Seconds a sound or a voice takes for the line (`how`: the words in its brackets), null when none is known. */
  spoken?: (speaker: string, text: string, how: string) => number | null;
  /** Names known to be characters, besides those the script shows to be. */
  cast?: readonly string[];
}

const HEADING =
  /^\s*(INT\.?\s?\/\s?EXT|EXT\.?\s?\/\s?INT|I\s?\/\s?E|E\s?\/\s?I|INNEN\s?\/\s?AU(?:SS|ß)EN|I\s?\/\s?A|INT|EXT|EST|INNEN|AU(?:SS|ß)EN)(?:[.\s]+|$)(.*)$/i;
const TIMES: readonly [RegExp, Daytime | 'SAME'][] = [
  [/\b(?:DAWN|SUNRISE|DAYBREAK|MORGENGRAUEN|MORGENDÄMMERUNG|SONNENAUFGANG|AUBE|AMANECER)\b/, 'DAWN'],
  [
    /\b(?:DUSK|SUNSET|EVENING|MAGIC HOUR|GOLDEN HOUR|TWILIGHT|ABEND|SONNENUNTERGANG|SOIR|CRÉPUSCULE|ATARDECER)\b/,
    'DUSK',
  ],
  [/\b(?:NIGHT|MIDNIGHT|NACHT|MITTERNACHT|NUIT|NOCHE|MEDIANOCHE)\b/, 'NIGHT'],
  [
    /\b(?:DAY|MORNING|NOON|AFTERNOON|MIDDAY|TAG|MORGEN|MITTAG|VORMITTAG|NACHMITTAG|JOUR|MATIN|MIDI|APRÈS-MIDI|DÍA|DIA|MAÑANA|MEDIODÍA|TARDE)\b/,
    'DAY',
  ],
  [
    /\b(?:CONTINUOUS|SAME|LATER|MOMENTS|CONTINUED|SPÄTER|GLEICHZEITIG|PLUS TARD|MÁS TARDE|MOMENTOS)\b/,
    'SAME',
  ],
];
// \b knows only ASCII letters: words that begin or end with another one are looked for between spaces
/** The time of day a heading's words tell of, 'SAME' where they go on from the scene before (LATER), null for none. */
export const headingHour = (text: string): Daytime | 'SAME' | null => {
  const t = ` ${text.toUpperCase().replace(/[^\p{L}\p{N}-]+/gu, ' ')} `;
  for (const [re, d] of TIMES) {
    const words = re.source.slice(5, -3).split('|');
    if (words.some((w) => t.includes(` ${w} `))) return d;
  }
  return null;
};

/** Words of the weather, and what may stand with them: 'HEAVY RAIN', 'STORM AND FOG'. */
const WEATHER = new Set(
  (
    'STORM STORMY THUNDERSTORM TEMPEST HURRICANE RAIN RAINY RAINING DRIZZLE SNOW SNOWY SNOWING SNOWFALL BLIZZARD ' +
    'FOG FOGGY MIST MISTY OVERCAST CLOUDY WINDY SUNNY CLEAR ' +
    'STURM GEWITTER REGEN SCHNEE NEBEL ORAGE TEMPÊTE PLUIE NEIGE BROUILLARD TORMENTA LLUVIA NIEVE NIEBLA'
  ).split(' '),
);
const WITH_WEATHER = new Set(['HEAVY', 'LIGHT', 'POURING', 'THICK', 'DENSE', 'IN', 'THE', 'AND', 'WITH']);
const isWeather = (part: string): boolean => {
  const words = part.split(/[^\p{L}]+/u).filter(Boolean);
  return words.some((w) => WEATHER.has(w)) && words.every((w) => WEATHER.has(w) || WITH_WEATHER.has(w));
};

/** What a scene heading says. */
export function parseHeading(
  heading: string,
): Pick<ScriptScene, 'int_ext' | 'place' | 'area' | 'time'> & { light: Daytime | 'SAME' | null } {
  const m = HEADING.exec(heading);
  const at = (m?.[1] ?? '').toUpperCase();
  const int_ext = !m ? '' : at.includes('/') ? 'INT_EXT' : at.startsWith('I') ? 'INT' : 'EXT';
  let parts = (m ? m[2] : heading)
    .toUpperCase()
    .split(/\s+[-–—]+\s+|\s*[–—]\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  let time = '';
  let light: Daytime | 'SAME' | null = null;
  // the hour, and what is said of the weather: 'HARBOUR - DAY - RAIN', 'KITCHEN - NIGHT - CONTINUOUS'
  const hours = parts.map((p, i) => (i ? headingHour(p) : null));
  const named = hours.findLastIndex((l) => l && l !== 'SAME');
  const hour = named > 0 ? named : hours.lastIndexOf('SAME');
  const isTime = (p: string, i: number): boolean =>
    i > 0 && (i === hour || (i > hour && hours[i] === 'SAME') || isWeather(p));
  if (parts.some(isTime)) {
    light = hour > 0 ? hours[hour] : null;
    time = parts.filter(isTime).join(' - ');
    parts = parts.filter((p, i) => !isTime(p, i));
  }
  if (!light && !time && parts.length) {
    // 'INT. KITCHEN, NIGHT' and 'INT. KITCHEN (NIGHT)'
    const tail = /^(.*?)(?:[,.]\s*|\s*\()([^,.()]+)\)?\.?$/.exec(parts[parts.length - 1]);
    if (tail && tail[1] && (light = headingHour(tail[2]))) {
      time = tail[2].trim();
      parts[parts.length - 1] = tail[1].trim();
    }
  }
  return { int_ext, place: parts[0] ?? '', area: parts.slice(1).join(' - '), time, light };
}

/** 'A' … 'Z', 'AA' … for 0, 1 … */
function letters(n: number): string {
  let s = '';
  for (let k = n; k >= 0; k = Math.floor(k / 26) - 1) s = String.fromCharCode(65 + (k % 26)) + s;
  return s;
}

/**
 * The number of every scene of a list where some have one: they count on from the one before, a scene
 * between 4 and 5 is 4A, one before the first is A1. No two get the same, and none one of `gone`.
 */
export function sceneNumbers(
  given: readonly (string | null)[],
  gone: ReadonlySet<string> = new Set(),
): string[] {
  const used = new Set([...given.filter((n): n is string => !!n), ...gone]);
  const out: string[] = [];
  const whole = (n: string | null | undefined) => (n && /^\d+$/.test(n) ? Number(n) : null);
  const take = (number: (k: number) => string) => {
    let k = 0;
    while (used.has(number(k))) k++;
    used.add(number(k));
    out.push(number(k));
  };
  for (let i = 0; i < given.length;) {
    if (given[i]) {
      out.push(given[i++]!);
      continue;
    }
    // the scenes without a number up to the next that has one, counted together
    let j = i;
    while (j < given.length && !given[j]) j++;
    const before = out[i - 1] ?? null;
    const base = before === null ? 0 : whole(/^\d+/.exec(before)?.[0]);
    const next = whole(given[j]);
    const room = j === given.length ? Infinity : next === null || base === null ? 0 : next - base - 1;
    const free = room === Infinity || !given.slice(i, j).some((_n, k) => used.has(String(base! + 1 + k)));
    const counts = base !== null && j - i <= room && free;
    const stem = before === null ? '' : (/^(.*\d)[A-Z]*$/.exec(before)?.[1] ?? before);
    for (let first = i; i < j; i++) {
      if (counts) take((k) => String(base + 1 + (i - first) + k));
      else if (before === null) take((k) => `${letters(k)}${given[j] ?? 1}`);
      else take((k) => `${stem}${letters(k)}`);
    }
  }
  return out;
}

const OFF = /\b(?:V\.?\s?O|O\.?\s?S|O\.?\s?C|OFF|VOICE|FILTERED|ON (?:THE )?(?:PHONE|RADIO|TV))\b\.?/i;
const PAUSE = /\b(?:beat|pause|silence|hesitat\w+|long look|after a moment)\b/i;
/** Seconds of quiet between two who speak in turn. */
export const TURN_SECONDS = 0.25;

/** Lines a text takes on a page of `width` characters. */
const rows = (text: string, width: number): number =>
  text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / width)), 0);

/** Whether somebody is a voice alone: heard in every scene they are in, and seen in none. */
export const isOnlyHeard = (scenes: readonly ScriptScene[], name: string): boolean => {
  const own = scenes.filter((s) => s.characters.includes(name));
  return own.length > 0 && own.every((s) => s.voices.includes(name));
};

/** The scenes of a script. What stands before the first heading is a scene of its own, number 0. */
export function scriptScenes(script: FountainScript, timing: ScriptTiming = {}): ScriptScene[] {
  const book = nameBook(script.elements, timing.cast);
  return scenesOf(script, timing, book);
}

/** As scriptScenes, with the names already read (breakdown.ts). */
export function scenesOf(script: FountainScript, timing: ScriptTiming, book: NameBook): ScriptScene[] {
  const scenes: ScriptScene[] = [];
  const given: (string | null)[] = [];
  let scene: ScriptScene | null = null;
  let reader = new BeatReader(book);
  let transition = '';
  let section = '';
  let pageRows = 0;
  let daytime: Daytime | '' = '';
  let cue: FountainElement | null = null;
  let parenthetical = '';
  let pause = 0;

  const open = (e: FountainElement | null): ScriptScene => {
    const head = e ? parseHeading(fountainPlain(e.text)) : null;
    const s: ScriptScene = {
      index: scenes.length,
      number: '',
      numbered: !!e?.scene_number,
      heading: e ? fountainPlain(e.text) : '',
      int_ext: head?.int_ext ?? '',
      place: head?.place ?? '',
      area: head?.area ?? '',
      time: head?.time ?? '',
      daytime: '',
      characters: [],
      voices: [],
      lines: [],
      action: [],
      beats: [],
      parts: [],
      seconds: 0,
      eighths: 0,
      transition,
      ending: '',
      synopsis: '',
      section,
      from: e?.from ?? 0,
      heading_to: e?.to ?? 0,
      to: 0,
    };
    // without a word of the hour it is that of the scene before
    if (head?.light && head.light !== 'SAME') daytime = head.light;
    s.daytime = head?.light || !e ? daytime : '';
    if (scene) close(scene, s.from);
    transition = '';
    pageRows = 2;
    reader = new BeatReader(book, s.int_ext === 'EXT');
    cue = null;
    scenes.push(s);
    given.push(e ? (e.scene_number ?? null) : '0');
    scene = s;
    return s;
  };
  const close = (s: ScriptScene, to: number) => {
    s.to = to;
    s.eighths = s.parts.length ? Math.max(1, Math.round((pageRows * 8) / 55)) : 0;
    const onlyHeard = new Set(s.lines.filter((l) => l.off).flatMap((l) => l.who));
    for (const l of s.lines) if (!l.off) for (const n of l.who) onlyHeard.delete(n);
    for (const b of s.beats) for (const n of [b.by, ...b.others]) if (n) onlyHeard.delete(n);
    s.voices = s.characters.filter((n) => onlyHeard.has(n));
    s.seconds = s.beats.reduce((n, b) => n + b.seconds, 0);
    s.lines.forEach((l, i) => {
      if (!l.dual)
        s.seconds += l.seconds + l.pause + (i && l.who[0] !== s.lines[i - 1].who[0] ? TURN_SECONDS : 0);
    });
  };
  const seen = (s: ScriptScene, names: readonly (string | null)[]) => {
    for (const n of names) if (n && !isGroupName(n) && !s.characters.includes(n)) s.characters.push(n);
  };

  for (const e of script.elements) {
    switch (e.type) {
      case 'SCENE_HEADING':
        open(e);
        break;
      case 'TRANSITION':
        transition = fountainPlain(e.text);
        break;
      case 'SECTION':
        section = e.text;
        break;
      case 'SYNOPSIS':
        if (scene) (scene as ScriptScene).synopsis ||= e.text;
        break;
      case 'ACTION': {
        const s: ScriptScene = scene ?? open(null);
        const beats = reader.read(e.text);
        s.action.push(fountainPlain(e.text));
        pageRows += rows(e.text, 60) + 1;
        for (const beat of beats) {
          s.beats.push(beat);
          s.parts.push({ type: 'BEAT', beat, from: e.from ?? 0, to: e.to ?? 0 });
          seen(s, [beat.by, ...beat.others]);
        }
        break;
      }
      case 'CHARACTER':
        cue = e;
        parenthetical = '';
        pause = 0;
        pageRows += 2;
        break;
      case 'PARENTHETICAL':
        parenthetical = fountainPlain(e.text).replace(/\n/g, ' ');
        if (PAUSE.test(parenthetical)) pause += 1;
        pageRows += rows(e.text, 30);
        break;
      case 'DIALOGUE':
      case 'LYRICS': {
        // (a scene that opens here has nobody to speak yet)
        const said = cue as FountainElement | null;
        if (!said) break;
        const s: ScriptScene = scene ?? open(null);
        cue = said;
        const speaker = said.text.toUpperCase();
        const extensions = said.extensions ?? [];
        const text = fountainPlain(e.text)
          .replace(/\s*\n\s*/g, ' ')
          .trim();
        const who = cueSpeakers(speaker);
        const before = s.lines[s.lines.length - 1];
        const line: ScriptLine = {
          index: s.lines.length,
          speaker,
          who,
          text,
          parenthetical,
          extensions,
          off: extensions.some((x) => OFF.test(x)) || isNarratorName(speaker),
          dual: !!said.dual && !!before,
          lyrics: e.type === 'LYRICS',
          seconds:
            timing.spoken?.(speaker, text, parenthetical) ?? speechSeconds(text, timing.rate?.(speaker)),
          pause,
          from: e.from ?? 0,
          to: e.to ?? 0,
        };
        // sung slower than said
        if (line.lyrics) line.seconds *= 1.5;
        s.lines.push(line);
        s.parts.push({ type: 'LINE', line });
        seen(s, who);
        for (const n of who) reader.meet(n);
        parenthetical = '';
        pause = 0;
        pageRows += rows(e.text, 35);
        break;
      }
    }
  }
  if (scene) {
    close(scene, script.source.length);
    (scene as ScriptScene).ending = transition;
  }
  const numbers = sceneNumbers(given);
  scenes.forEach((s, i) => (s.number = numbers[i]));
  return scenes;
}
