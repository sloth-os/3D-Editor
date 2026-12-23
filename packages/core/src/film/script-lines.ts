import type { SceneDoc } from '../doc/scene-doc';
import type { ShotLine } from '../doc/types';
import { filmScenes } from './breakdown';
import type { ScriptScene } from './scenes';
import { filmTimeline, type FilmShot, type FilmTimeline } from './timeline';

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
        ? plannedLines(scene, shots)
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
function plannedLines(scene: ScriptScene, shots: readonly FilmShot[]): ScriptLinePlace[] {
  const parts = new Map<number, ScriptLinePart[]>();
  for (const s of shots)
    for (const l of s.film.plan?.lines ?? []) {
      const line = lineNow(scene, l);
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
      const now = place(scene, line, p, true);
      // reworded in the script since: the shot's place, the script's words
      if (p.length === 1) p[0].text = now.text;
      return now;
    });
}

const plain = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** The line of the script a shot means: at its number, or where its words stand now. */
export function lineNow(scene: ScriptScene, l: ShotLine): number | null {
  const at = scene.lines[l.line];
  const words = plain(l.text);
  const says = (x: { speaker: string; text: string } | undefined) =>
    !!x && x.speaker === l.speaker && plain(x.text).includes(words);
  if (says(at)) return l.line;
  const moved = scene.lines.findIndex(says);
  if (moved >= 0) return moved;
  return at && at.speaker === l.speaker ? l.line : null;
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
