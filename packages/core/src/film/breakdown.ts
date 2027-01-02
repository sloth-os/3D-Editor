import { lineSeconds } from '../audio/voice/saying';
import type { SceneDoc } from '../doc/scene-doc';
import type { FilmRole, VoiceSettings } from '../doc/types';
import { defaultRole, defaultSceneInfo, defaultVoice } from '../doc/film-defaults';
import { beings, kindInWords } from '../character/described';
import { ACTOR_PALETTE, type ActorKind } from '../desk/characters/types';
import { DESK_PROPS } from '../desk/props';
import { isGroupName, isNarratorName, nameBook, type NameBook } from './beats';
import { scriptCostumes, type ScriptCostume } from './costumes';
import { fountainPlain, parseFountain, type FountainScript } from './fountain';
import { withSet } from './scene-set';
import { scenesOf, type Daytime, type ScriptScene, type ScriptTiming } from './scenes';
import { scriptWords } from './script-words';

/*
 * What a script calls for: its cast with their lines, its places, the things and sounds it names, its
 * length. And what of it the film keeps: the cast, a record for each scene, the scenes' numbers in the
 * script itself, on which shots, sounds and subtitles hang.
 */

/** A character of the script. */
export interface RoleBreakdown {
  name: string;
  /** Whether it says anything: others are only seen. */
  speaks: boolean;
  lines: number;
  words: number;
  /** Seconds it speaks. */
  seconds: number;
  /** Numbers of the scenes it is in. */
  scenes: string[];
  /** What the script says of it where it comes in first: '70, a fisherman with a pipe'. */
  description: string;
  age: number | null;
  called: 'he' | 'she' | null;
  /** The kind of desk actor that comes close (desk.actor_add), null when none does. */
  kind: ActorKind | null;
}

export interface PlaceBreakdown {
  place: string;
  int_ext: ScriptScene['int_ext'][];
  areas: string[];
  daytimes: Daytime[];
  scenes: string[];
  seconds: number;
}

/** A thing or a sound the script names in capitals. */
export interface NamedThing {
  name: string;
  scenes: string[];
}

export interface ScriptBreakdown {
  title: string;
  author: string;
  logline: string;
  scenes: ScriptScene[];
  /** By how much they say, then in the order they come. */
  cast: RoleBreakdown[];
  places: PlaceBreakdown[];
  things: NamedThing[];
  sounds: NamedThing[];
  /** What its people have on where the script says something of it. */
  costumes: ScriptCostume[];
  words: number;
  seconds: number;
  /** Length on the page, in eighths. */
  eighths: number;
}

const ANIMALS: readonly [RegExp, ActorKind | null][] = [
  [/\b(?:puppy|small dog|little dog|terrier|dachshund)\b/i, 'small_dog'],
  [/\b(?:dog|wolf|fox|hound)\b/i, 'dog'],
  [/\b(?:cat|kitten)\b/i, 'cat'],
  [/\b(?:pony|foal)\b/i, 'pony'],
  [/\bhorse\b/i, 'horse'],
  [/\bdonkey\b/i, 'donkey'],
  [/\bcow\b/i, 'cow'],
  [/\b(?:sheep|lamb|goat)\b/i, 'sheep'],
  [/\bpig(?:let)?\b/i, 'pig'],
  [/\b(?:deer|fawn|moose)\b/i, 'deer'],
  [/\bbear\b/i, 'bear'],
  [/\b(?:bird|gull|crow|owl|duck|mouse|rabbit|fish|whale|snail|frog|bee|butterfly|spider)\b/i, null],
];

function ageOf(words: string): number | null {
  const n = /\b(\d{1,2})(?:s\b|\b(?!\s*(?:cm|m|feet|foot|kg)\b))/.exec(words);
  if (n) return Number(n[1]);
  if (/\b(?:baby|toddler)\b/i.test(words)) return 2;
  if (/\b(?:boy|girl|child|kid|son|daughter)\b/i.test(words)) return 9;
  if (/\bteen(?:s|age[rd]?)?\b/i.test(words)) return 15;
  if (/\b(?:old|elderly|grand\w+)\b/i.test(words)) return 70;
  return null;
}

/** What the script says of a character where it brings it in: the brackets and what follows them. */
function introductions(script: FountainScript, book: NameBook): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of script.elements) {
    if (e.type !== 'ACTION') continue;
    const text = fountainPlain(e.text).replace(/\s+/g, ' ');
    const words = scriptWords(text);
    for (const hit of book.find(words.map((w) => w.word))) {
      if (out.has(hit.name) || hit.owns) continue;
      const last = words[hit.to - 1];
      out.set(hit.name, introduction(text.slice(last.at + last.word.length)));
    }
  }
  return out;
}

/**
 * What follows a name to say who it is: '(40)', ', a keeper', ', 8, a girl in a red scarf'. How somebody is
 * dressed counts only after the age: ', in the doorway,' says where they are.
 */
function introduction(rest: string): string {
  const m = /^\s*(?:\(([^)]*)\))?(?:,\s*((?:(?:an?|the|his|her|their)\b|\d)[^,.;:]*)(?=[,.;:]))?/i.exec(rest);
  const parts = [m?.[1], m?.[2]].filter((p): p is string => !!p);
  const more = /^,\s*((?:an?|the|his|her|their|in|with|wearing|dressed)\b[^,.;:]*)(?=[,.;:])/i;
  let left = rest.slice(m?.[0].length ?? 0);
  while (parts.length && parts.length < 4 && /^\d/.test(parts[0].trim())) {
    const next = more.exec(left);
    if (!next) break;
    parts.push(next[1]);
    left = left.slice(next[0].length);
  }
  return parts.map((p) => p.trim()).join(', ');
}

/** The kind of actor that comes close to a character. */
function kindOf(
  name: string,
  words: string,
  age: number | null,
  called: 'he' | 'she' | null,
): ActorKind | null {
  const all = `${name}, ${words}`;
  const who = beings(all).join(', ');
  if (isNarratorName(name) || isGroupName(name)) return null;
  for (const [re, kind] of ANIMALS) if (re.test(who)) return kind;
  const told = kindInWords(all, age);
  if (told && told !== 'man' && told !== 'woman') return told;
  // (how the script calls somebody counts over a word)
  return called ? (called === 'she' ? 'woman' : 'man') : (told ?? 'adult');
}

/** Breaks a script down. */
export function scriptBreakdown(script: FountainScript, timing: ScriptTiming = {}): ScriptBreakdown {
  const book = nameBook(script.elements, timing.cast);
  const scenes = scenesOf(script, timing, book);
  const intro = introductions(script, book);
  const field = (...keys: string[]) =>
    script.title_page
      .find((f) => keys.includes(f.key.toLowerCase()))
      ?.value.split('\n')
      .map((l) => fountainPlain(l).trim())
      .filter(Boolean)
      .join(' ') ?? '';

  const cast = new Map<string, RoleBreakdown>();
  const role = (name: string): RoleBreakdown => {
    let r = cast.get(name);
    if (!r) {
      const description = intro.get(name) ?? '';
      const age = ageOf(`${name} ${description}`.toLowerCase());
      const called = book.called.get(name) ?? null;
      r = {
        name,
        speaks: false,
        lines: 0,
        words: 0,
        seconds: 0,
        scenes: [],
        description,
        age,
        called,
        kind: kindOf(name, description, age, called),
      };
      cast.set(name, r);
    }
    return r;
  };
  const places = new Map<string, PlaceBreakdown>();
  const named = (list: Map<string, NamedThing>, name: string, scene: string) => {
    const x = list.get(name) ?? { name, scenes: [] };
    if (!x.scenes.includes(scene)) x.scenes.push(scene);
    list.set(name, x);
  };
  const things = new Map<string, NamedThing>();
  const sounds = new Map<string, NamedThing>();
  const once = <T>(list: T[], v: T) => v && !list.includes(v) && list.push(v);
  let words = 0;
  for (const s of scenes) {
    for (const name of s.characters) once(role(name).scenes, s.number);
    for (const l of s.lines) {
      const n = scriptWords(l.text).length;
      words += n;
      for (const name of l.who) {
        const r = role(name);
        r.speaks = true;
        r.lines++;
        r.words += n;
        r.seconds += l.seconds;
        once(r.scenes, s.number);
      }
    }
    for (const b of s.beats) {
      for (const t of b.things) named(things, t, s.number);
      for (const t of b.sounds) named(sounds, t, s.number);
    }
    if (!s.place) continue;
    const p = places.get(s.place) ?? {
      place: s.place,
      int_ext: [],
      areas: [],
      daytimes: [],
      scenes: [],
      seconds: 0,
    };
    once(p.int_ext, s.int_ext);
    once(p.areas, s.area);
    if (s.daytime) once(p.daytimes, s.daytime);
    p.scenes.push(s.number);
    p.seconds += s.seconds;
    places.set(s.place, p);
  }
  return {
    title: field('title', 'titel', 'titre', 'título'),
    author: field('author', 'authors', 'written by', 'autor', 'autorin', 'auteur', 'autrice'),
    logline: field('logline'),
    scenes,
    cast: [...cast.values()].sort((a, b) => b.seconds - a.seconds),
    places: [...places.values()],
    things: [...things.values()],
    sounds: [...sounds.values()],
    costumes: scriptCostumes(scenes, book),
    words,
    seconds: scenes.reduce((n, s) => n + s.seconds, 0),
    eighths: scenes.reduce((n, s) => n + s.eighths, 0),
  };
}

// ---------------------------------------------------------------------------- the film's script

/** Words of a line, to tell whether a sound says it. */
export const spokenKey = (speaker: string, text: string): string =>
  `${speaker.toUpperCase()}|${scriptWords(text)
    .map((w) => w.word.toLowerCase())
    .join(' ')}`;

/** Whether a text (what a shot is to show) already holds the words of a line, whatever stands between them. */
export function tellsLine(text: string, line: string): boolean {
  const words = (t: string): string => ` ${(t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')} `;
  const said = words(line);
  return said.trim() !== '' && words(text).includes(said);
}

/** How long lines take in a film: as the sounds that say them, or else as the voices of its cast would. */
export function filmScriptTiming(doc: SceneDoc): ScriptTiming {
  const { cast } = doc.getFilm();
  const voices = new Map(cast.map((r) => [r.name.toUpperCase(), r.voice]));
  const voiceOf = (speaker: string): VoiceSettings => voices.get(speaker) ?? defaultVoice();
  const spoken = new Map<string, number>();
  // of several that say a line the one the film plays counts
  const played = new Set(doc.listStrips().map((s) => s.sound));
  for (const s of doc.listSounds().sort((a, b) => Number(played.has(a.id)) - Number(played.has(b.id)))) {
    const seconds = s.take ? s.take.to - s.take.from : s.duration;
    if (s.speech && seconds > 0) spoken.set(spokenKey(s.speech.speaker, s.speech.text), seconds);
  }
  return {
    rate: (speaker) => voiceOf(speaker).rate,
    spoken: (speaker, text, how) =>
      spoken.get(spokenKey(speaker, text)) ?? lineSeconds(voiceOf(speaker), speaker, text, how),
    cast: [...cast.map((r) => r.name), ...actorNames(doc)],
  };
}

/** The names of the actors in the scene: whom the script may speak of, even if it never says who they are. */
const actorNames = (doc: SceneDoc): string[] =>
  doc
    .listObjects()
    .filter((o) => o.type === 'ARMATURE' && o.custom_props[DESK_PROPS.role] === 'actor')
    .map((o) => o.name.replace(/\.\d+$/, ''));

/** The film's script, broken down with its voices and sounds. */
export function filmBreakdown(doc: SceneDoc): ScriptBreakdown {
  return scriptBreakdown(parseFountain(doc.getScript()), filmScriptTiming(doc));
}

/** The scenes of the film's script. */
export function filmScenes(doc: SceneDoc): ScriptScene[] {
  return filmBreakdown(doc).scenes;
}

/** A script with the number of one of its scenes written into the heading. */
export function withSceneNumber(
  text: string,
  s: Pick<ScriptScene, 'from' | 'heading_to'>,
  number: string,
): string {
  const line = text.slice(s.from, s.heading_to);
  const hidden = line.search(/\[\[|\/\*/);
  const at = s.from + (hidden < 0 ? line : line.slice(0, hidden)).trimEnd().length;
  return `${text.slice(0, at)} #${number}#${text.slice(at)}`;
}

/**
 * Writes the scenes' numbers into the headings that have none, each as a small insertion, so that what
 * others type meanwhile stays. Gives the numbers written.
 */
export function numberScenes(doc: SceneDoc, scenes: readonly ScriptScene[] = filmScenes(doc)): string[] {
  const written: string[] = [];
  // from the last to the first: the places of the others stay right
  for (const s of [...scenes].reverse()) {
    if (s.numbered || !s.heading) continue;
    doc.setScript(withSceneNumber(doc.getScript(), s, s.number));
    written.unshift(s.number);
  }
  return written;
}

/** Pitches of a low, a high and a child's voice, with the size of the vocal tract and the pace. */
const VOICES = [
  { pitch: 115, size: 1.05, rate: 155 },
  { pitch: 200, size: 0.93, rate: 160 },
  { pitch: 270, size: 0.78, rate: 165 },
] as const;
const voiceGroup = (pitch: number): number => (pitch < 155 ? 0 : pitch < 235 ? 1 : 2);

/** A voice for a character: by what it is, and a little different from those the cast has already. */
export function roleVoice(
  role: Pick<RoleBreakdown, 'kind' | 'age' | 'called'>,
  others: readonly VoiceSettings[] = [],
): VoiceSettings {
  const low = role.kind === 'man' || role.called === 'he';
  const group = role.kind === 'child' || role.kind === 'toddler' ? 2 : low ? 0 : 1;
  const base = VOICES[group];
  const like = others.filter((v) => voiceGroup(v.pitch) === group).length;
  // two of a kind are told apart by a tone up or down
  const step = [0, 1, -1, 2, -2][like % 5];
  const old = role.age !== null && role.age >= 65;
  return {
    ...defaultVoice(),
    pitch: Math.round(base.pitch * (1 + step * 0.07)),
    size: Math.round(base.size * (1 - step * 0.03) * 100) / 100,
    rate: old ? 140 : base.rate,
    ...(old ? { breath: 0.3, rough: 0.4 } : {}),
  };
}

/** The actor object that bears a character's name: 'Mila', 'MILA', 'Mila Rig'. */
export function actorNamed(doc: SceneDoc, name: string): string | null {
  const key = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const want = key(name);
  if (!want) return null;
  const actors = doc.listObjects().filter((o) => o.type === 'ARMATURE');
  return (
    (actors.find((o) => key(o.name) === want) ?? actors.find((o) => key(o.name).startsWith(`${want} `)))
      ?.id ?? null
  );
}

/** What applyBreakdown wrote. */
export interface AppliedBreakdown {
  title: string | null;
  author: string | null;
  logline: string | null;
  numbered: string[];
  roles: { name: string; actor: string | null }[];
  scenes: { number: string; set: string | null }[];
}

/** Keeps in the film what a breakdown found; what the film has already stays as it is. */
export function applyBreakdown(
  doc: SceneDoc,
  b: ScriptBreakdown,
  o: { number_scenes?: boolean; max_roles?: number } = {},
): AppliedBreakdown {
  const film = doc.getFilm();
  const out: AppliedBreakdown = {
    title: null,
    author: null,
    logline: null,
    numbered: o.number_scenes === false ? [] : numberScenes(doc, b.scenes),
    roles: [],
    scenes: [],
  };
  for (const k of ['title', 'author', 'logline'] as const)
    if (!film[k] && b[k]) {
      out[k] = b[k];
      doc.updateFilm({ [k]: b[k] });
    }

  const cast = [...film.cast];
  const has = new Set(cast.map((r) => r.name.toUpperCase()));
  const colors = ACTOR_PALETTE.filter((c) => !cast.some((r) => r.color.toLowerCase() === c));
  for (const r of b.cast) {
    if (isGroupName(r.name) || has.has(r.name) || cast.length >= (o.max_roles ?? Infinity)) continue;
    const role: FilmRole = {
      ...defaultRole(r.name),
      actor: actorNamed(doc, r.name),
      voice: roleVoice(
        r,
        cast.map((x) => x.voice),
      ),
      color: colors.shift() ?? ACTOR_PALETTE[cast.length % ACTOR_PALETTE.length],
      notes: r.description,
    };
    cast.push(role);
    out.roles.push({ name: role.name, actor: role.actor });
  }
  if (out.roles.length) doc.updateFilm({ cast });

  const key = (s: string) =>
    s
      .toUpperCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const sets = new Map(
    film.sets.flatMap((id) => {
      const c = doc.getCollection(id);
      return c ? [[key(c.name).replace(/^SET | SET$/g, ''), id] as [string, string]] : [];
    }),
  );
  const scenes = { ...film.scenes };
  for (const s of b.scenes) {
    if (!s.heading) continue;
    const set = sets.get(key(s.place)) ?? sets.get(key(`${s.place} ${s.area}`)) ?? null;
    const old = scenes[s.number];
    if (old && (old.set || !set)) continue;
    scenes[s.number] = withSet(doc, { ...defaultSceneInfo(), ...old }, set);
    out.scenes.push({ number: s.number, set });
  }
  if (out.scenes.length) doc.updateFilm({ scenes });
  return out;
}

/** A character's new name everywhere in a script, in capitals where the old one stood so. */
export function renameInScript(text: string, from: string, to: string): { text: string; count: number } {
  const escaped = from
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[ \\t]+');
  const title = (s: string) =>
    s.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
  let count = 0;
  const out = text.replace(new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'giu'), (hit) => {
    // 'will' the verb is no Will
    if (hit === hit.toLowerCase() && hit !== hit.toUpperCase()) return hit;
    count++;
    return hit === hit.toUpperCase() ? to.toUpperCase() : title(to);
  });
  return { text: out, count };
}
