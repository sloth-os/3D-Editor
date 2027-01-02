import { getShots } from '../desk/shots';
import type { SceneDirection } from '../doc/film-types';
import type { SceneDoc } from '../doc/scene-doc';

/*
 * Directions given for a time of their scene count its seconds from the first frame its shots show. They are about a
 * moment: whatever moves that moment, or the beginning of the scene, moves the seconds.
 */

/** A direction is given by seconds read off a picture: so near a cut (s) it means the cut. */
const NEAR_S = 0.1;

/** The first scene frame of every scene the shots show. */
export function sceneBeginnings(doc: SceneDoc): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of getShots(doc)) {
    const { scene } = doc.getShotFilm(s.id);
    if (s.enabled && scene) out.set(scene, Math.min(out.get(scene) ?? Infinity, s.frame_start));
  }
  return out;
}

const timed = (d: SceneDirection): boolean => d.from !== undefined || d.to !== undefined;

/** The directions of a scene that began at `was` and begins at `now`, their moments where `goes` has them. */
export function movedDirections(
  list: readonly SceneDirection[],
  was: number,
  now: number,
  fps: number,
  goes: { start: (frame: number) => number; end: (frame: number) => number },
  /** Time came in: what begins just before it begins after it, and what ends just after it ends before it. */
  parted: boolean,
): SceneDirection[] {
  const near = parted ? NEAR_S * fps : 0;
  const second = (frame: number) => Math.round(((frame - now) / fps) * 1000) / 1000;
  return list.map((d) => {
    if (!timed(d)) return d;
    const [a, b] = [was + (d.from ?? 0) * fps, d.to === undefined ? null : was + d.to * fps];
    const from = goes.start(a + near) - near;
    const to = b === null ? null : goes.end(b - 1 - near) + 1 + near;
    if (Math.abs(from - now - (a - was)) < 0.01 && (to === null || Math.abs(to - now - (b! - was)) < 0.01))
      return d;
    return {
      ...d,
      ...(d.from === undefined ? {} : { from: second(from) }),
      ...(to === null ? {} : { to: second(to > from ? to : from + b! - a) }),
    };
  });
}

/** Changes the cut, and has the directions given for a time stay at their moments when a scene begins elsewhere then. */
export function keepingDirections<T>(doc: SceneDoc, change: () => T): T {
  const any = Object.values(doc.getFilm().scenes).some((s) => s.directions?.some(timed));
  if (!any) return change();
  const were = sceneBeginnings(doc);
  const out = change();
  const are = sceneBeginnings(doc);
  const { scenes } = doc.getFilm();
  const same = { start: (f: number) => f, end: (f: number) => f };
  const moved = Object.entries(scenes).flatMap(([n, s]) => {
    const [was, now] = [were.get(n), are.get(n)];
    if (was === undefined || now === undefined || was === now || !s.directions?.some(timed)) return [];
    const directions = movedDirections(s.directions, was, now, doc.getScene().fps, same, false);
    return [[n, { ...s, directions }] as const];
  });
  if (moved.length) doc.updateFilm({ scenes: { ...scenes, ...Object.fromEntries(moved) } });
  return out;
}
