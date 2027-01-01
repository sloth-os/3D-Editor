import type { SceneDoc } from '../doc/scene-doc';
import type { ShotData } from '../doc/types';
import { filmScenes, spokenKey } from './breakdown';
import type { ScriptScene } from './scenes';
import { sceneChanges, type ScriptChange } from './script-changes';
import { filmStrips, filmTimeline, type FilmShot, type FilmStrip, type FilmTimeline } from './timeline';

/*
 * Where in the film each line of the script is heard. Shots made from the script know their lines
 * (ShotFilmData.plan); in scenes whose shots know nothing, the lines are laid out over the shots in the
 * script's order, spread as the script spreads them. Subtitles, spoken lines and the checks go by it.
 */

/** A line of the script, or the part of it heard in one shot, in film frames. */
export interface ScriptLinePart {
  shot: string;
  start: number;
  length: number;
  text: string;
}

export interface ScriptLinePlace {
  /** Its scene's number, and its place among the scene's lines, from 0. */
  scene: string;
  line: number;
  speaker: string;
  text: string;
  /** Heard over the picture, its speaker not seen. */
  off: boolean;
  /** Said at the same time as the line before it. */
  dual: boolean;
  /** First film frame, and how many frames it is heard. */
  start: number;
  length: number;
  /** By shot: more than one when the picture is cut while it is said. */
  parts: ScriptLinePart[];
  /** Whether a shot says so; false: laid out by the script's own timing. */
  planned: boolean;
}

/** Film frames of a shot's range at its speed: what plays, without its hold. */
const played = (s: FilmShot): number => s.length - s.hold;

/** The film frame at which something begins `frame` scene frames into a shot. */
const intoFilm = (s: FilmShot, frame: number): number => s.start + frame / s.speed;

/** The lines of every scene that has shots in the film, in the order of the script. */
export function scriptLinePlaces(
  doc: SceneDoc,
  film: FilmTimeline = filmTimeline(doc),
  scenes: readonly ScriptScene[] = filmScenes(doc),
): ScriptLinePlace[] {
  const out: ScriptLinePlace[] = [];
  for (const scene of scenes) {
    if (!scene.lines.length) continue;
    const shots = film.shots.filter((s) => s.film.scene === scene.number);
    if (!shots.length) continue;
    out.push(
      ...(shots.some((s) => s.film.plan?.lines.length)
        ? plannedLines(doc, scene, shots)
        : spreadLines(scene, shots, film.fps)),
    );
  }
  return out;
}

const place = (
  scene: ScriptScene,
  line: number,
  parts: ScriptLinePart[],
  planned: boolean,
): ScriptLinePlace => {
  const l = scene.lines[line];
  const start = Math.min(...parts.map((p) => p.start));
  return {
    scene: scene.number,
    line,
    speaker: l.speaker,
    text: l.text,
    off: l.off,
    dual: l.dual,
    start,
    length: Math.max(...parts.map((p) => p.start + p.length)) - start,
    parts,
    planned,
  };
};

/** The lines as the scene's shots know them. A line changed in the script since keeps its place. */
function plannedLines(doc: SceneDoc, scene: ScriptScene, shots: readonly FilmShot[]): ScriptLinePlace[] {
  const parts = new Map<number, ScriptLinePart[]>();
  const now = partsOfShots(
    doc,
    scene,
    shots.map((s) => s.shot),
  );
  for (const s of shots)
    for (const [i, l] of (s.film.plan?.lines ?? []).entries()) {
      const line = now('LINE', s.shot.id, i);
      if (line === null) continue;
      const start = Math.round(intoFilm(s, l.frame));
      const length = Math.max(1, Math.min(Math.round(l.length / s.speed), s.start + s.length - start));
      if (start >= s.start + s.length) continue;
      const list = parts.get(line) ?? [];
      list.push({ shot: s.shot.id, start, length, text: l.text });
      parts.set(line, list);
    }
  return [...parts]
    .sort((a, b) => a[0] - b[0])
    .map(([line, p]) => {
      const whole = place(scene, line, p, true);
      // reworded in the script since: the shot's place, the script's words
      if (p.length === 1) p[0].text = whole.text;
      return whole;
    });
}

/**
 * Which line, or sentence of the action, of the script the shots of a scene mean by those in their plans (their place
 * there): where it stands now, null when it is gone.
 */
export function partsOfShots(
  doc: SceneDoc,
  scene: ScriptScene,
  shots: readonly ShotData[],
): (what: ScriptChange['what'], shot: string, entry: number) => number | null {
  const now = new Map<string, number>();
  for (const p of sceneChanges(doc, scene, shots)?.parts ?? [])
    if (p.index !== null && !p.title)
      for (const x of p.places) now.set(`${p.what} ${x.shot} ${x.entry}`, p.index);
  return (what, shot, entry) => now.get(`${what} ${shot} ${entry}`) ?? null;
}

const quotedLine = (text: string): string => `'${text.length > 40 ? `${text.slice(0, 39)}…` : text}'`;

/**
 * Lines of scenes that have shots, but none that has them: a warning for whoever goes by the lines of the film. Null:
 * there are none. `places`: where the others are.
 */
export function unheardLines(
  places: readonly Pick<ScriptLinePlace, 'scene' | 'line'>[],
  scenes: readonly ScriptScene[],
  film: FilmTimeline,
  which: (scene: string, speaker: string) => boolean = () => true,
): string | null {
  const has = new Set(places.map((p) => `${p.scene} ${p.line}`));
  const shown = new Set(film.shots.map((s) => s.film.scene));
  const left = scenes.flatMap((s) =>
    shown.has(s.number)
      ? s.lines
          .filter((l) => which(s.number, l.speaker) && !has.has(`${s.number} ${l.index}`))
          .map((l) => ({ scene: s.number, text: l.text }))
      : [],
  );
  if (!left.length) return null;
  const numbers = [...new Set(left.map((l) => l.scene))];
  const quotes = left.slice(0, 3).map((l) => quotedLine(l.text));
  const more = left.length > quotes.length ? ` and ${left.length - quotes.length} more` : '';
  const scene = JSON.stringify(numbers.length > 1 ? numbers.slice(0, 20) : numbers[0]);
  return (
    `No shot of scene ${numbers.slice(0, 8).join(', ')} has ${quotes.join(', ')}${more}: ` +
    `film.conform {"scene": ${scene}, "apply": true} gives what was written since a place in the shots`
  );
}

/** The lines spread over the shots of a scene as the script's own timing spreads them. */
function spreadLines(scene: ScriptScene, shots: readonly FilmShot[], fps: number): ScriptLinePlace[] {
  // the frames the scene's shots play in, joined: gaps and shots of other scenes between them do not count
  const total = shots.reduce((n, s) => n + played(s), 0);
  const starts: { line: number; at: number; seconds: number }[] = [];
  let t = 0;
  for (const p of scene.parts) {
    if (p.type === 'BEAT') {
      t += p.beat.seconds;
      continue;
    }
    t += p.line.pause;
    const with_ = p.line.dual ? starts[starts.length - 1] : undefined;
    starts.push({ line: p.line.index, at: with_ ? with_.at : t, seconds: p.line.seconds });
    if (!with_) t += p.line.seconds;
  }
  const scale = t > 0 ? Math.min(1.5, total / (t * fps)) : 1;
  const filmFrame = (at: number): { shot: FilmShot; frame: number } => {
    let rest = Math.min(at, total - 1);
    for (const s of shots) {
      if (rest < played(s)) return { shot: s, frame: s.start + rest };
      rest -= played(s);
    }
    const last = shots[shots.length - 1];
    return { shot: last, frame: last.start + last.length - 1 };
  };
  return starts.map((l, i) => {
    const at = l.at * fps * scale;
    const next = starts.slice(i + 1).find((x) => x.at > l.at);
    const room = (next ? next.at * fps * scale : total) - at;
    const { shot, frame } = filmFrame(at);
    const length = Math.max(1, Math.round(Math.min(l.seconds * fps, Math.max(room, 1))));
    const part = { shot: shot.shot.id, start: Math.round(frame), length, text: scene.lines[l.line].text };
    return place(scene, l.line, [part], false);
  });
}

/** A sound strip that says a line of a scene: scene frames in which it is heard, `to` the first one after it. */
export interface HeardLine {
  strip: string;
  from: number;
  to: number;
}

/** A sound this far beside a scene's shots still belongs to it (s): a line that begins before the picture does. */
const BESIDE_S = 1;

/** The scene frame the shots of a scene show at a film frame, their first or last one outside of them. */
function sceneFrameAt(shots: readonly FilmShot[], frame: number): number {
  const s = shots.findLast((x) => x.start <= frame) ?? shots[0];
  const into = Math.max(0, Math.min(played(s), frame - s.start));
  return Math.round(s.shot.frame_start + into * s.speed);
}

/** What is said in the shots of a scene, strip by strip: each of them says one line only. */
export class SceneVoices {
  private readonly shots: readonly FilmShot[];
  private readonly strips: (FilmStrip & { key: string })[] = [];

  constructor(doc: SceneDoc, number: string, film: FilmTimeline = filmTimeline(doc)) {
    this.shots = film.shots.filter((s) => s.film.scene === number);
    if (!this.shots.length || !doc.listStrips().length) return;
    const near = BESIDE_S * film.fps;
    for (const s of filmStrips(doc, film)) {
      const speech = s.strip.type === 'SOUND' && s.strip.sound ? doc.getSound(s.strip.sound)?.speech : null;
      if (speech && this.shots.some((x) => s.start >= x.start - near && s.start < x.start + x.length + near))
        this.strips.push({ ...s, key: spokenKey(speech.speaker, speech.text) });
    }
  }

  /** The strip with these words that begins the nearest to a film frame, taken from the others, and its scene frames. */
  take(speaker: string, text: string, near: number): (FilmStrip & { from: number; to: number }) | null {
    const key = spokenKey(speaker, text);
    const mine = this.strips.filter((s) => s.key === key);
    if (!mine.length) return null;
    const s = mine.reduce((a, b) => (Math.abs(b.start - near) < Math.abs(a.start - near) ? b : a));
    this.strips.splice(this.strips.indexOf(s), 1);
    const from = sceneFrameAt(this.shots, s.start);
    return { ...s, from, to: Math.max(from + 1, sceneFrameAt(this.shots, s.start + s.length)) };
  }
}

/**
 * The sounds that say a scene's lines, by the line's place in it: of the strips with its words that lie in the scene's
 * shots the nearest to where it belongs.
 */
export function heardLines(
  doc: SceneDoc,
  scene: ScriptScene,
  film: FilmTimeline = filmTimeline(doc),
): Map<number, HeardLine> {
  const out = new Map<number, HeardLine>();
  if (!scene.lines.length || !doc.listStrips().length) return out;
  const voices = new SceneVoices(doc, scene.number, film);
  for (const p of scriptLinePlaces(doc, film, [scene])) {
    const s = voices.take(p.speaker, p.text, p.start);
    if (s) out.set(p.line, { strip: s.strip.id, from: s.from, to: s.to });
  }
  return out;
}
