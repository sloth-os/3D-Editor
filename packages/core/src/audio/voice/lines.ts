import type { SoundData, SoundTake } from '../../doc/film-types';
import type { SceneDoc } from '../../doc/scene-doc';
import { filmBreakdown, spokenKey } from '../../film/breakdown';
import type { ScriptScene } from '../../film/scenes';
import { heardLines, scriptLinePlaces, type ScriptLinePlace } from '../../film/script-lines';
import { filmStrips, filmTimeline, type FilmTimeline } from '../../film/timeline';

/*
 * The lines of the script with the voices they have: who says what where, whether a made voice or a
 * recording says it, and which takes there are. A take belongs to a line by its words; when the line was
 * reworded since, by its place in the scene.
 */

/** A recording of a line. */
export interface LineTake {
  sound: string;
  number: number;
  /** Seconds that are heard. */
  seconds: number;
  /** The script's words have changed since it was recorded: what it says instead. */
  says: string | null;
  clipped: boolean;
}

/** What a line of the film is said by. */
export type LineVoice = 'NOTHING' | 'VOICE' | 'TAKE';

export interface VoiceLine {
  /** Its scene's number and heading, and its place among the scene's lines, from 1. */
  scene: string;
  heading: string;
  line: number;
  speaker: string;
  text: string;
  /** What stands in brackets before it: how it is said. */
  how: string;
  /** Heard over the picture, its speaker not seen; said at the same time as the line before it. */
  off: boolean;
  dual: boolean;
  /** Where the script has it in the film (film frames), and the shot it begins in; null: its scene has no shots. */
  place: { start: number; length: number; shot: string | null } | null;
  /** The strip that says it and where it is heard now; null: none. */
  strip: { id: string; sound: string; start: number; length: number; speech: number } | null;
  voice: LineVoice;
  /** Number of the take that is heard; null: none. */
  take: number | null;
  /** All recordings of it, the first one first. */
  takes: LineTake[];
  /** The made voice's sound, whether it is heard or not; null: there is none. */
  made: string | null;
  /**
   * Film frames from where it begins to the end of its picture (the last shot that has it, `last_shot`) and to
   * the next line of the scene (null: none); null: no shots.
   */
  until: { shot: number; next: number | null; last_shot: string } | null;
}

const scriptWordsOf = (l: { speaker: string; text: string }): string => spokenKey(l.speaker, l.text);

/** Seconds of a sound that are heard when it is played by itself: a take's between its ends. */
export const heardSeconds = (s: Pick<SoundData, 'duration' | 'take'>): number =>
  s.take ? Math.max(0, s.take.to - s.take.from) : s.duration;

/** Seconds of a sound at which its first word begins. */
export const speechBegins = (s: Pick<SoundData, 'take' | 'speech'>): number =>
  s.take ? s.take.said[0] : (s.speech?.words[0]?.start ?? 0);

interface Row {
  scene: ScriptScene;
  index: number;
  key: string;
}

/** Words of a line that may well be said again elsewhere. */
const COMMON_WORDS = 3;

/** Which line a take is a recording of now: that with its words nearest to its place, else that at its place. */
function lineOfTake(rows: readonly Row[], s: SoundData, take: SoundTake): { row: Row; same: boolean } | null {
  const key = spokenKey(s.speech?.speaker ?? '', s.speech?.text ?? '');
  const far = (r: Row): number =>
    (r.scene.number === take.scene ? 0 : 1000) + Math.abs(r.index + 1 - take.line);
  const said = rows.filter((r) => r.key === key);
  const best = said.length ? said.reduce((a, b) => (far(b) < far(a) ? b : a)) : null;
  const there = rows.find((r) => r.scene.number === take.scene && r.index + 1 === take.line);
  const speaker = (s.speech?.speaker ?? '').toUpperCase();
  const reworded = !!there && there.scene.lines[there.index].speaker.toUpperCase() === speaker;
  // a "No." is said in many scenes: only words of some length tell a line that went to another scene
  const common = (s.speech?.text ?? '').trim().split(/\s+/).length <= COMMON_WORDS;
  if (best && !(reworded && common && best.scene.number !== take.scene)) return { row: best, same: true };
  return reworded ? { row: there, same: false } : null;
}

/** The lines of the film in its order, scene by scene; `lost`: recordings whose line is not in the script any more. */
export function voiceLines(
  doc: SceneDoc,
  given: { film?: FilmTimeline; scenes?: readonly ScriptScene[] } = {},
): { lines: VoiceLine[]; lost: SoundData[] } {
  const scenes = given.scenes ?? filmBreakdown(doc).scenes;
  const rows: Row[] = scenes.flatMap((scene) =>
    scene.lines.map((l, index) => ({ scene, index, key: scriptWordsOf(l) })),
  );
  if (!rows.length) return { lines: [], lost: doc.listSounds().filter((s) => s.take) };
  const film = given.film ?? filmTimeline(doc);
  const sounds = new Map(doc.listSounds().map((s) => [s.id, s]));
  const idOf = (r: { scene: ScriptScene; index: number }): string => `${r.scene.number}#${r.index}`;

  const takes = new Map<string, LineTake[]>();
  const lost: SoundData[] = [];
  const lineOfSound = new Map<string, string>();
  const made = new Map<string, string>();
  for (const s of sounds.values()) {
    if (s.recipe && s.speech?.text) {
      const key = scriptWordsOf(s.speech);
      if (!made.has(key)) made.set(key, s.id);
    }
    if (!s.take) continue;
    const at = lineOfTake(rows, s, s.take);
    if (!at) {
      lost.push(s);
      continue;
    }
    const id = idOf(at.row);
    lineOfSound.set(s.id, id);
    const list = takes.get(id) ?? [];
    list.push({
      sound: s.id,
      number: s.take.number,
      seconds: heardSeconds(s),
      says: at.same ? null : (s.speech?.text ?? ''),
      clipped: !!s.take.clipped,
    });
    takes.set(id, list);
  }

  const strips = filmStrips(doc, film).filter((s) => s.strip.type === 'SOUND' && s.strip.sound);
  const byId = new Map(strips.map((s) => [s.strip.id, s]));
  const places = new Map(
    scriptLinePlaces(doc, film, scenes).map((p): [string, ScriptLinePlace] => [`${p.scene}#${p.line}`, p]),
  );
  const said = new Map<string, string>();
  for (const scene of scenes)
    for (const [index, h] of heardLines(doc, scene, film)) said.set(`${scene.number}#${index}`, h.strip);
  // a take of a line that was reworded is still what the film has of it
  const used = new Set(said.values());
  for (const s of strips) {
    const id = lineOfSound.get(s.strip.sound!);
    if (id && !said.has(id) && !used.has(s.strip.id)) said.set(id, s.strip.id);
  }

  const { fps } = film;
  const lines = rows.map((r): VoiceLine => {
    const l = r.scene.lines[r.index];
    const id = idOf(r);
    const p = places.get(id) ?? null;
    const s = byId.get(said.get(id) ?? '') ?? null;
    const sound = s ? sounds.get(s.strip.sound!)! : null;
    const mine = (takes.get(id) ?? []).sort((a, b) => a.number - b.number);
    // recorded before there are shots: the last take is the one that will be heard
    const waiting = !s && !p ? mine[mine.length - 1] : undefined;
    const start = s?.start ?? p?.start ?? 0;
    const shots = p ? film.shots.filter((x) => p.parts.some((q) => q.shot === x.shot.id)) : [];
    const next = p
      ? r.scene.lines
          .slice(r.index + 1)
          .filter((x) => !x.dual)
          .map((x) => `${r.scene.number}#${x.index}`)
          .flatMap((n) => byId.get(said.get(n) ?? '')?.start ?? places.get(n)?.start ?? [])
          .find((at) => at > start)
      : undefined;
    return {
      scene: r.scene.number,
      heading: r.scene.heading,
      line: r.index + 1,
      speaker: l.speaker,
      text: l.text,
      how: l.parenthetical,
      off: l.off,
      dual: l.dual,
      place: p && { start: p.start, length: p.length, shot: p.parts[0]?.shot ?? null },
      strip:
        s && sound
          ? {
              id: s.strip.id,
              sound: sound.id,
              start: s.start,
              length: s.length,
              speech:
                s.start + ((speechBegins(sound) - s.strip.offset) / Math.max(0.01, s.strip.speed)) * fps,
            }
          : null,
      voice: waiting || sound?.take ? 'TAKE' : s ? 'VOICE' : 'NOTHING',
      take: waiting?.number ?? sound?.take?.number ?? null,
      takes: mine,
      made: made.get(r.key) ?? null,
      until: shots.length
        ? {
            shot: shots[shots.length - 1].start + shots[shots.length - 1].length - start,
            next: next === undefined ? null : next - start,
            last_shot: shots[shots.length - 1].shot.id,
          }
        : null,
    };
  });
  // scenes in the order the film shows them; one without shots stays behind the scene the script has before it
  const order = new Map<string, number>();
  let at = -1;
  for (const scene of scenes) {
    const first = film.shots.find((s) => s.film.scene === scene.number)?.start;
    at = first ?? at;
    order.set(scene.number, at);
  }
  return { lines: lines.sort((a, b) => order.get(a.scene)! - order.get(b.scene)!), lost };
}

/** Seconds a line is too long for its picture (negative: that much is left); null: nothing is known of it. */
export function overPicture(l: Pick<VoiceLine, 'strip' | 'until'>, fps: number): number | null {
  return l.strip && l.until ? (l.strip.length - l.until.shot) / fps : null;
}

/** Seconds a picture goes on after a line it was made longer for. */
const AFTER_S = 0.15;

/**
 * What film.shot_time is called with so that a line that is too long has its picture to the end; null: it has.
 * The time goes in at the end of the shot: put in before the line, it would only move the line along.
 */
export function timeForLine(
  l: Pick<VoiceLine, 'strip' | 'until'>,
  film: FilmTimeline,
): { shot: string; by: number; at: number } | null {
  const { fps } = film;
  const over = overPicture(l, fps);
  const last = film.shots.find((s) => s.shot.id === l.until?.last_shot);
  if (over === null || over <= 0.04 || !last) return null;
  return {
    shot: last.shot.id,
    by: Math.round((Math.ceil((over + AFTER_S) * fps) / fps) * 1000) / 1000,
    at: Math.round((Math.max(0, last.length - 2) / fps) * 1000) / 1000,
  };
}

// ------------------------------------------------------------------------------------ files

const plain = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** The name a recording of a line is best given, without its ending: '02-05 BEN What are you looking at'. */
export function lineFileName(l: Pick<VoiceLine, 'scene' | 'line' | 'speaker' | 'text'>): string {
  const two = (v: string | number) => String(v).padStart(2, '0');
  const words = plain(l.text).split(' ').slice(0, 6).join(' ');
  return `${two(l.scene)}-${two(l.line)} ${l.speaker.replace(/[^\p{L}\p{N} ]+/gu, ' ').trim()} ${words}`.trim();
}

/**
 * The line a file belongs to by its name: '3-02 BEN.wav', 's03_l02 take 4.wav', 'scene 3 line 2.wav', else the
 * words of the line in it ('ben what are you looking at.wav'); null: none, or several.
 */
export function lineOfFileName<T extends Pick<VoiceLine, 'scene' | 'line' | 'speaker' | 'text'>>(
  name: string,
  lines: readonly T[],
): T | null {
  const base = name.replace(/^.*[/\\]/, '').replace(/\.[a-z0-9]{2,5}$/i, '');
  const number =
    /^[\W_]*(?:s(?:c(?:ene)?)?)?[\s_.-]*0*(\d+[a-z]?)(?:[\s_.-]+|(?=l))(?:l(?:ine)?)?[\s_.-]*0*(\d+)(?!\d)/i.exec(
      base,
    );
  if (number) {
    const [, scene, line] = number;
    const at = lines.filter((l) => l.scene.toUpperCase() === scene.toUpperCase() && l.line === Number(line));
    if (at.length === 1) return at[0];
  }
  const words = ` ${plain(base)} `;
  const fits = lines
    .map((l) => {
      const text = plain(l.text);
      const own = text.split(' ');
      const head = own.slice(0, Math.min(own.length, 6)).join(' ');
      const speaker = words.includes(` ${plain(l.speaker)} `);
      const said = text && words.includes(` ${head} `);
      return { l, points: said ? head.length + (speaker ? 100 : 0) : 0 };
    })
    .filter((f) => f.points > 3)
    .sort((a, b) => b.points - a.points);
  return fits.length && fits[0].points > (fits[1]?.points ?? 0) ? fits[0].l : null;
}
