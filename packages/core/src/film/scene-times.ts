import type { SceneDoc } from '../doc/scene-doc';
import type { ShotData } from '../doc/types';
import { getShots } from '../desk/shots';
import type { ScriptScene } from './scenes';
import { lineNow } from './script-lines';

/*
 * When in the scene each sentence of the action happens and each line is said, in frames of the scene's
 * timeline. Shots made from the script know it (ShotPlan.beats, lines); what they do not know, and all of a
 * scene whose shots were made by hand, lies between what is known in the script's order, spread by its length.
 */

/** Frames of a sentence of the action, or of a line: `to` is the first frame after it. */
export interface ScriptTime {
  from: number;
  to: number;
  /** Whether a shot says so; false: spread between the others. */
  planned: boolean;
}

/** A shot of a scene, by its frames. */
export interface SceneShot {
  id: string;
  /** First and last frame. */
  start: number;
  end: number;
  /** Whom the script wants in it; `all`: it shows the place, with everybody who is there. */
  who: string[];
  all: boolean;
}

export interface SceneTimes {
  /** First and last frame of the scene's shots. */
  start: number;
  end: number;
  fps: number;
  /** By the place of a beat among ScriptScene.beats, of a line among its lines. */
  beats: ScriptTime[];
  lines: ScriptTime[];
  /** In the order of their frames. */
  shots: SceneShot[];
}

/** What is said and done may take this much longer than the script has it, where shots were made by hand. */
const STRETCH = 1.5;

/**
 * The frames of a scene's action and lines; null while it has no shots. `heard`: lines that sounds say
 * (script-lines.ts heardLines) are when they are heard, wherever the shots have them.
 */
export function sceneTimes(
  doc: SceneDoc,
  scene: ScriptScene,
  heard?: ReadonlyMap<number, { from: number; to: number }>,
): SceneTimes | null {
  const mine = getShots(doc)
    .filter((s) => s.enabled && doc.getShotFilm(s.id).scene === scene.number)
    .sort((a, b) => a.frame_start - b.frame_start);
  if (!mine.length) return null;
  const fps = doc.getScene().fps || 24;
  const start = mine[0].frame_start;
  const end = Math.max(...mine.map((s) => s.frame_end));
  const beats = new Map<number, ScriptTime>();
  const lines = new Map<number, ScriptTime>();
  const add = (to: Map<number, ScriptTime>, at: number, s: ShotData, frame: number, length: number): void => {
    const from = s.frame_start + frame;
    if (from > s.frame_end) return;
    const until = Math.min(s.frame_end + 1, from + Math.max(1, length));
    const was = to.get(at);
    if (was) Object.assign(was, { from: Math.min(was.from, from), to: Math.max(was.to, until) });
    else to.set(at, { from, to: until, planned: true });
  };
  for (const s of mine) {
    const { plan } = doc.getShotFilm(s.id);
    for (const b of plan?.beats ?? []) {
      // a sentence that was reworded since is none of the scene's
      const at =
        scene.beats[b.beat]?.text === b.text ? b.beat : scene.beats.findIndex((x) => x.text === b.text);
      if (at >= 0) add(beats, at, s, b.frame, b.length);
    }
    for (const l of plan?.lines ?? []) {
      const at = lineNow(scene, l);
      if (at !== null) add(lines, at, s, l.frame, l.length);
    }
  }
  for (const [line, { from, to }] of heard ?? [])
    if (from <= end) lines.set(line, { from, to: Math.min(end + 1, to), planned: true });
  return {
    start,
    end,
    fps,
    ...spread(scene, start, end, fps, beats, lines),
    shots: mine.map((s) => {
      const { plan } = doc.getShotFilm(s.id);
      const all = !plan || !plan.purpose || plan.purpose === 'ESTABLISH' || plan.purpose === 'MASTER';
      return { id: s.id, start: s.frame_start, end: s.frame_end, who: plan?.who ?? [], all };
    }),
  };
}

/** Gives the parts of a scene nobody has placed the time between those that have one. */
function spread(
  scene: ScriptScene,
  start: number,
  end: number,
  fps: number,
  beats: ReadonlyMap<number, ScriptTime>,
  lines: ReadonlyMap<number, ScriptTime>,
): Pick<SceneTimes, 'beats' | 'lines'> {
  const beatAt = new Map(scene.beats.map((b, i) => [b, i]));
  const parts = scene.parts.map((p) =>
    p.type === 'BEAT'
      ? { beat: beatAt.get(p.beat)!, line: -1, seconds: p.beat.seconds, dual: false }
      : { beat: -1, line: p.line.index, seconds: p.line.pause + p.line.seconds, dual: p.line.dual },
  );
  const known = parts.map((p) => (p.beat >= 0 ? beats.get(p.beat) : lines.get(p.line)) ?? null);
  const times: ScriptTime[] = [];
  let at = start;
  for (let i = 0; i < parts.length; i++) {
    const own = known[i];
    if (own) {
      times.push(own);
      at = Math.max(at, own.to);
      continue;
    }
    const before = times[i - 1];
    if (parts[i].dual && before) {
      times.push({ ...before, planned: false });
      continue;
    }
    let last = i;
    while (last + 1 < parts.length && !known[last + 1]) last++;
    const until = Math.max(at + 1, known[last + 1]?.from ?? end + 1);
    const seconds = parts.slice(i, last + 1).reduce((n, p) => n + (p.dual ? 0 : p.seconds), 0);
    const share = parts[i].seconds / (seconds || 1);
    const length = Math.min(share * (until - at), parts[i].seconds * fps * STRETCH);
    const to = Math.max(at + 1, Math.round(at + length));
    times.push({ from: at, to, planned: false });
    at = Math.min(to, end);
  }
  const out: Pick<SceneTimes, 'beats' | 'lines'> = { beats: [], lines: [] };
  parts.forEach((p, i) => {
    if (p.beat >= 0) out.beats[p.beat] = times[i];
    else out.lines[p.line] = times[i];
  });
  return out;
}

/** The shot a frame is in, null between shots. */
export const shotAt = (t: Pick<SceneTimes, 'shots'>, frame: number): SceneShot | null =>
  t.shots.find((s) => frame >= s.start && frame <= s.end) ?? null;

/** Whether the picture is cut right before a frame, or up to `near` frames beside it. */
export const cutAt = (t: Pick<SceneTimes, 'shots'>, frame: number, near = 1): boolean =>
  t.shots.some((s) => Math.abs(s.start - frame) <= near);
