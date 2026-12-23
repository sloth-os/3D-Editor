import { filmPictureAt, filmTimeline, type SceneDoc } from '@3d-editor/core';
import { shotsOf } from '../../viewport/follow-shots';
import type { RulerMarker, RulerMarks, RulerShot } from './paint';

/*
 * What stands on a ruler that counts the scene's frames: the shots of the cut and the markers of the
 * scene, and those of the film (a beat of the music) at the scene frame that shows them.
 */

/** Rows for shots that show the same scene frames; more share the last one. */
const LANES = 2;

export function sceneMarks(doc: SceneDoc): RulerMarks {
  const ends: number[] = [];
  const shots: RulerShot[] = [];
  for (const s of shotsOf(doc)) {
    if (!s.enabled || s.frame_end < s.frame_start) continue;
    let lane = ends.findIndex((end) => end < s.frame_start);
    if (lane < 0) lane = Math.min(LANES - 1, ends.length);
    ends[lane] = Math.max(ends[lane] ?? -Infinity, s.frame_end);
    shots.push({ id: s.id, name: s.name, start: s.frame_start, end: s.frame_end, lane });
  }
  const all = doc.listMarkers();
  const film = all.some((k) => k.space === 'FILM') ? filmTimeline(doc) : null;
  const markers: RulerMarker[] = [];
  for (const k of all) {
    const frame = k.space === 'FILM' ? filmPictureAt(film!, k.frame)?.view?.sceneFrame : k.frame;
    if (frame !== undefined) markers.push({ id: k.id, name: k.name, frame, color: k.color });
  }
  return { shots, markers: markers.sort((a, b) => a.frame - b.frame) };
}
