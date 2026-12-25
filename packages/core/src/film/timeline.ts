import type { SceneDoc } from '../doc/scene-doc';
import type { MarkerData, ShotData, ShotFilmData, StripData, TransitionData } from '../doc/types';
import { getShots, shotOutputFrames } from '../desk/shots';

/*
 * The film as time: its shots one after the other (the cut, desk/shots.ts), what is shown and heard at
 * each of its frames, and where its strips and markers lie. Everything that plays, draws, mixes or
 * writes the film reads it from here, so they agree on every frame.
 *
 * A film frame is one frame of the film at the scene's rate, from 0. Between the shots there can be
 * frames with nothing in them (a shot's `gap`, the film's `tail`): cards, titles and credits stand
 * there. A shot can run slower or faster than the scene (`speed`) and stay on its last frame (`hold`).
 *
 * Transitions never change the film's length: a dissolve of 24 frames shows the last 12 frames before
 * the cut and the first 12 after it as a mix. The frames the other shot lacks come from beyond its range
 * in the scene as far as no other shot plays there (its handles, FilmShot.free): the marks of the next
 * shot must not show in this one. Where there are none, the shot holds the last frame it has. Across a
 * gap a transition goes through nothing: the first half ends the shot before it, the second begins this
 * one (a fade out and in, an iris closing and opening). A shot can also end by itself (`transition_out`), over its
 * last frames: into the gap after it, at the end of the film, or before a hard cut.
 */

/** A shot of the film. */
export interface FilmShot {
  /** Its place among the film's shots (disabled ones are not counted). */
  index: number;
  shot: ShotData;
  film: ShotFilmData;
  /** Film frames with nothing in them right before it. */
  gap: number;
  /** Its first film frame and how many it lasts: its range at its speed, then `hold`. */
  start: number;
  length: number;
  /** Film frames it stays on its last scene frame at its end (counted in `length`). */
  hold: number;
  /** Scene frames per film frame. */
  speed: number;
  /** The first and last scene frame it can show: its range, and the handles free around it. */
  free: [number, number];
  /** How it begins, clamped to what the shots have (null: a cut). */
  transition: TransitionData | null;
  /** How it ends by itself, over its last `length` frames (null: it does not). */
  ending: TransitionData | null;
}

export interface FilmTimeline {
  shots: FilmShot[];
  /** Film frames in all, the tail included. */
  length: number;
  /** Film frames after the last shot (the end credits' place). */
  tail: number;
  /** The scene's frame rate. */
  fps: number;
}

/** What one shot shows at a film frame. */
export interface FilmView {
  shot: FilmShot;
  /** The scene frame (fractional between film frames and at other speeds than 1). */
  sceneFrame: number;
}

/**
 * The picture of a film frame: one shot, nothing (null: a gap, the tail), or in a transition two of
 * these, of which either may be nothing.
 */
export interface FilmPicture {
  view: FilmView | null;
  /** In a transition: what comes in, and how far the transition is (0…1). */
  mix: { to: FilmView | null; transition: TransitionData; t: number } | null;
}

/** A strip of the edit with its place in the film. */
export interface FilmStrip {
  strip: StripData;
  /** First film frame (negative: it began before the film), and frames (Infinity: until the sound ends). */
  start: number;
  length: number;
}

/** The slowest and fastest a shot can run. */
export const SHOT_SPEEDS = [0.05, 20] as const;

const whole = (v: number, min = 0): number => (Number.isFinite(v) ? Math.max(min, Math.round(v)) : min);

/** The speed of a shot, within SHOT_SPEEDS. */
function speedOf(film: ShotFilmData): number {
  const v = film.speed;
  return Number.isFinite(v) && v > 0 ? Math.min(SHOT_SPEEDS[1], Math.max(SHOT_SPEEDS[0], v)) : 1;
}

/** Film frames a shot lasts without its hold. */
export function playedFrames(shot: Pick<ShotData, 'frame_start' | 'frame_end'>, speed: number): number {
  const n = shotOutputFrames(shot);
  return n ? Math.max(1, Math.round(n / speed)) : 0;
}

/**
 * The scene frames each shot of the list can show by index: its range and the frames around it that no
 * other shot plays in. A shot whose action continues from the one before it (continuity 'continuous')
 * is no border: the marks do not jump there. Shots that overlap in the scene show the same action, so
 * only the ends of shots wholly before or after it count. At a frame of `cuts` everybody is put elsewhere
 * (film.stage): no shot goes on over it.
 */
export function shotHandles(
  shots: readonly ShotData[],
  sceneStart: number,
  cuts: readonly number[] = [],
): [number, number][] {
  const at = shots.map((s) => {
    const start = Math.round(s.frame_start);
    return {
      start,
      from: start - whole(s.pre_roll),
      end: Math.max(start, Math.round(s.frame_end)),
      joined: s.continuity === 'continuous',
    };
  });
  const lower = (i: number, seen: Set<number>): number => {
    const s = at[i];
    let before = -1;
    at.forEach((o, j) => {
      if (j !== i && o.end < s.start && (before < 0 || o.end > at[before].end)) before = j;
    });
    if (before < 0) return Math.min(s.from, Math.round(sceneStart));
    // the action goes on from the shot before it: its frames can be shown too, and its handles
    if (s.joined && !seen.has(before)) return lower(before, seen.add(before));
    return Math.min(s.start, at[before].end + 1);
  };
  return at.map((s, i) => {
    let last = Infinity;
    at.forEach((o, j) => {
      if (j !== i && o.start > s.end && !o.joined) last = Math.min(last, Math.max(s.end, o.from - 1));
    });
    let first = lower(i, new Set([i]));
    for (const c of cuts)
      if (c <= s.start) first = Math.max(first, c);
      else if (c > s.end) last = Math.min(last, c - 1);
    return [first, last];
  });
}

/** What the film's timeline is laid from: the cut with what the film adds to its shots. */
export interface FilmCut {
  shots: readonly { shot: ShotData; film: ShotFilmData }[];
  fps: number;
  /** The scene's first frame, and the frames at which everybody is put elsewhere (film.stage). */
  sceneStart: number;
  jumps: readonly number[];
  tail: number;
}

/** The cut of a document, read anew at each call. */
export function filmCut(doc: SceneDoc): FilmCut {
  const scene = doc.getScene();
  const film = doc.getFilm();
  return {
    shots: getShots(doc).map((shot) => ({ shot, film: doc.getShotFilm(shot.id) })),
    fps: scene.fps > 0 && Number.isFinite(scene.fps) ? scene.fps : 24,
    sceneStart: scene.frame_start,
    jumps: Object.values(film.scenes).flatMap((s) => s.staging?.frame ?? []),
    tail: whole(film.tail),
  };
}

/** The timeline of a document's film (read anew at each call). */
export const filmTimeline = (doc: SceneDoc): FilmTimeline => layFilm(filmCut(doc));

/** The timeline a cut makes: that of a document, or of one as it would be after an edit. */
export function layFilm(cut: FilmCut): FilmTimeline {
  const { fps } = cut;
  const handles = shotHandles(
    cut.shots.map((s) => s.shot),
    cut.sceneStart,
    cut.jumps,
  );
  const shots: FilmShot[] = [];
  let at = 0;
  cut.shots.forEach(({ shot, film }, i) => {
    if (!shot.enabled) return;
    const speed = speedOf(film);
    const played = playedFrames(shot, speed);
    if (!played) return;
    const gap = whole(film.gap);
    const hold = whole(film.hold);
    const length = played + hold;
    const before = gap || !shots.length ? null : shots[shots.length - 1].length;
    const transition = film.transition && clampTransition(film.transition, before, length);
    at += gap;
    shots.push({
      index: shots.length,
      shot,
      film,
      gap,
      start: at,
      length,
      hold,
      speed,
      free: handles[i],
      transition,
      ending: film.transition_out ?? null,
    });
    at += length;
  });
  // a shot must hold the end of one transition and the start of the next
  for (let i = 0; i + 1 < shots.length; i++) {
    const a = shots[i].transition;
    const b = shots[i + 1].transition;
    if (!b) continue;
    const over = halfOf(a) + halfOf(b) - shots[i].length;
    if (over > 0) b.length = Math.max(0, b.length - Math.ceil(over) * 2);
    if (b.length < 2) shots[i + 1].transition = null;
  }
  // what a shot ends with goes before the first half of a transition over a gap, but not over a cut
  shots.forEach((s, i) => {
    if (!s.ending) return;
    const next = shots[i + 1];
    const length = Math.min(whole(s.ending.length), Math.floor(s.length - halfOf(s.transition)));
    s.ending = length < 1 || (next?.transition && !next.gap) ? null : { ...s.ending, length };
  });
  const tail = shots.length ? cut.tail : 0;
  return { shots, length: at + tail, tail, fps };
}

/** Film frames a transition takes on each side of the cut. */
const halfOf = (t: TransitionData | null): number => (t ? t.length / 2 : 0);

/**
 * A transition as long as the shots allow (each gives half of it; `before` null: nothing lies before
 * it), null when nothing is left.
 */
function clampTransition(t: TransitionData, before: number | null, after: number): TransitionData | null {
  const length = Math.min(whole(t.length), before === null ? Infinity : 2 * before, 2 * after);
  return length >= 2 ? { ...t, length } : null;
}

/** The shot that shows at a film frame by the cut (null: outside the film, in a gap or the tail). */
export function filmShotAt(film: FilmTimeline, frame: number): FilmShot | null {
  if (!(frame >= 0 && frame < film.length) || !film.shots.length) return null;
  let lo = 0;
  let hi = film.shots.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (film.shots[mid].start <= frame) lo = mid;
    else hi = mid - 1;
  }
  const s = film.shots[lo];
  return frame >= s.start && frame < s.start + s.length ? s : null;
}

/**
 * The scene frame of a shot at a film frame, also outside the shot, where it goes on into its handles
 * (never into frames of another shot).
 */
export function sceneFrameOf(shot: FilmShot, frame: number): number {
  const first = Math.round(shot.shot.frame_start);
  const at = frame - shot.start;
  const end = Math.max(first, Math.round(shot.shot.frame_end));
  // held on its last frame, and after that too
  if (shot.hold > 0 && at > shot.length - shot.hold - 1) return end;
  return Math.min(shot.free[1], Math.max(shot.free[0], first + at * shot.speed));
}

/** What the film shows at a film frame, which may be fractional (null outside the film). */
export function filmPictureAt(film: FilmTimeline, frame: number): FilmPicture | null {
  if (!(frame >= 0 && frame < film.length)) return null;
  const view = (s: FilmShot | undefined): FilmView | null =>
    s ? { shot: s, sceneFrame: sceneFrameOf(s, frame) } : null;
  const shot = filmShotAt(film, frame);
  if (!shot) return { view: null, mix: null };
  // the frames of a transition of n frames are at (1/2 … n − 1/2) / n of it
  const part = (from: number, n: number) => Math.min(1, Math.max(0, (frame - Math.ceil(from) + 0.5) / n));
  const t = shot.transition;
  const alone = shot.gap > 0 || shot.index === 0;
  if (t && frame < shot.start + t.length / 2) {
    const half = t.length / 2;
    return alone
      ? { view: null, mix: { to: view(shot), transition: t, t: part(shot.start, half) } }
      : {
          view: view(film.shots[shot.index - 1]),
          mix: { to: view(shot), transition: t, t: part(shot.start - half, t.length) },
        };
  }
  const next = film.shots[shot.index + 1];
  const end = shot.start + shot.length;
  const { ending } = shot;
  if (ending) {
    const from = end - ending.length;
    if (frame < from) return { view: view(shot), mix: null };
    // without empty frames after it, its own last frame is the one with nothing left
    const last = (next ? next.gap : film.tail) ? 0.5 : 1;
    return {
      view: view(shot),
      // (a transition out of the picture is half of one)
      mix: {
        to: null,
        transition: { ...ending, length: 2 * ending.length },
        t: Math.min(1, Math.max(0, (frame - from + last) / ending.length)),
      },
    };
  }
  const n = next?.transition;
  if (n) {
    const half = n.length / 2;
    if (frame >= end - half)
      return next.gap > 0
        ? { view: view(shot), mix: { to: null, transition: n, t: part(end - half, half) } }
        : { view: view(shot), mix: { to: view(next), transition: n, t: part(end - half, n.length) } };
  }
  return { view: view(shot), mix: null };
}

/**
 * How much of the shots' picture shows at a film frame through the film's opening and closing fades
 * (1 = all of it, 0 = none): over the first frames of the first shot and the last of the last one, unless that
 * one ends in a way of its own.
 */
export function filmFade(film: FilmTimeline, fades: { fade_in: number; fade_out: number }, frame: number) {
  const first = film.shots[0];
  const last = film.shots[film.shots.length - 1];
  if (!first) return 1;
  const end = last.start + last.length;
  let v = 1;
  // a fade of n frames goes through (1 … n) / (n + 1), as the strips' fades do
  if (fades.fade_in > 0) v *= Math.min(1, Math.max(0, frame - first.start + 1) / (fades.fade_in + 1));
  if (fades.fade_out > 0 && !last.ending) v *= Math.min(1, Math.max(0, end - frame) / (fades.fade_out + 1));
  return v;
}

/** The film frame at which a scene frame is shown first (null: the film does not show it). */
export function filmFrameOfScene(film: FilmTimeline, sceneFrame: number): number | null {
  for (const s of film.shots) {
    const at = sceneFrame - Math.round(s.shot.frame_start);
    if (at >= 0 && at < shotOutputFrames(s.shot))
      return s.start + Math.min(at / s.speed, s.length - s.hold - (s.speed === 1 ? 0 : 1));
  }
  return null;
}

/** Where a strip starts in the film; null when it belongs to a shot the film does not show. */
export function stripStart(
  film: FilmTimeline,
  strip: Pick<StripData, 'shot' | 'frame_start'>,
): number | null {
  if (!strip.shot) return strip.frame_start;
  const s = film.shots.find((x) => x.shot.id === strip.shot);
  return s ? s.start + strip.frame_start : null;
}

/** Film frames a strip lasts (a sound without a length: until it ends). */
export function stripLength(
  film: FilmTimeline,
  strip: StripData,
  soundSeconds: number | null = null,
): number {
  if (strip.type !== 'SOUND' || strip.frame_length > 0) return Math.max(0, strip.frame_length);
  if (strip.loop) return Infinity;
  if (soundSeconds === null) return 0;
  return Math.max(0, ((soundSeconds - strip.offset) / Math.max(0.01, strip.speed)) * film.fps);
}

/** The film's strips with their places, in drawing order (channel, then start); muted ones left out. */
export function filmStrips(
  doc: SceneDoc,
  film: FilmTimeline = filmTimeline(doc),
  opts: { muted?: boolean } = {},
): FilmStrip[] {
  const out: FilmStrip[] = [];
  const seconds = new Map<string, number>();
  for (const strip of doc.listStrips()) {
    if (strip.mute && !opts.muted) continue;
    const start = stripStart(film, strip);
    if (start === null) continue;
    let duration: number | null = null;
    if (strip.type === 'SOUND' && strip.sound) {
      if (!seconds.has(strip.sound)) seconds.set(strip.sound, doc.getSound(strip.sound)?.duration ?? 0);
      duration = seconds.get(strip.sound)!;
    }
    out.push({ strip, start, length: stripLength(film, strip, duration) });
  }
  return out.sort((a, b) => a.strip.channel - b.strip.channel || a.start - b.start);
}

/** How much a strip shows at a film frame: its opacity through its fades, 0 outside it. */
export function stripOpacity(s: FilmStrip, frame: number): number {
  const t = frame - s.start;
  if (t < 0 || t >= s.length) return 0;
  let v = Math.min(1, Math.max(0, s.strip.opacity));
  // a fade of n frames goes through (1 … n) / (n + 1): neither end is lost
  if (s.strip.fade_in > 0) v *= Math.min(1, (t + 1) / (s.strip.fade_in + 1));
  if (s.strip.fade_out > 0) v *= Math.min(1, (s.length - t) / (s.strip.fade_out + 1));
  return v;
}

/** Where a marker lies in the film (null: the film does not show its scene frame). */
export function markerFilmFrame(film: FilmTimeline, m: Pick<MarkerData, 'space' | 'frame'>): number | null {
  return m.space === 'FILM' ? m.frame : filmFrameOfScene(film, m.frame);
}

/** Timecode of a film frame, hh:mm:ss:ff (non-drop). */
export function filmTimecode(frame: number, fps: number): string {
  const rate = Math.max(1, Math.round(fps));
  const f = Math.max(0, Math.round(frame));
  const s = Math.floor(f / rate);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}:${two(f % rate)}`;
}

/**
 * The film frame of a time as people write it: seconds (72.5), minutes and seconds ('1:12.5', '0:01:12'), or a
 * timecode whose last part is frames ('00:01:12:05'). Null when it is none.
 */
export function readFilmTime(time: number | string, fps: number): number | null {
  if (typeof time === 'number') return Number.isFinite(time) && time >= 0 ? Math.round(time * fps) : null;
  const parts = time.trim().split(/[:;]/);
  if (
    parts.length > 4 ||
    !parts.every((p, i) => (i === parts.length - 1 ? /^\d+(\.\d+)?$/ : /^\d+$/).test(p))
  )
    return null;
  const n = parts.map(Number);
  // a timecode counts whole seconds of round(fps) frames, as filmTimecode writes it
  const frames = n.length === 4 ? n.pop()! : 0;
  const seconds = n.reduce((sum, v) => sum * 60 + v, 0);
  return parts.length === 4
    ? seconds * Math.max(1, Math.round(fps)) + Math.round(frames)
    : Math.round(seconds * fps);
}
