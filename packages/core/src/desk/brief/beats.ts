import type { SceneDoc } from '../../doc/scene-doc';
import { FrameState } from '../../eval/frame-state';
import type { Vec3 } from '../../math/types';
import { faceTo, refreshAttached } from '../characters';
import { keyPose } from '../characters/actor';
import { lookAtObject } from '../characters/attach';
import type { RideoImportResult } from '../rideo/import';
import { editorPose } from '../rideo/rules';
import type { BriefBlocking } from './blocking';
import { pieceLandmarkId } from './plan';

/*
 * A host's beats (blocking.ts): the moments of its shots, keyed over the marks the import keyed. Each
 * beat is at its shot's first frame plus atSec at the scene's rate (inside the shot): its pose
 * (keyPose, the pose the member's kind takes: rideo/rules.ts editorPose), its turn (faceTo: a heading,
 * or toward where its target is then) and its look (lookAtObject; null looks ahead). A target is an
 * actor (its cast id), a set piece's landmark (`p:<id>`), the prop or landmark staged for an element
 * of the brief (its id), or a landmark of the set by its id (`l<n>`).
 * A shot's next cut keys its marks again, so a beat lasts to the end of its shot at most. What cannot
 * be keyed is a warning, never a failure of the staging.
 */

/** Frames a beat's pose blends in over, and a turn takes. */
const BLEND_FRAMES = 6;
const TURN_FRAMES = 8;

/** Keys every beat of blocking `b` over the staging import result `r` made in `doc`; returns the warnings. */
export function applyBeats(doc: SceneDoc, b: BriefBlocking, r: RideoImportResult): string[] {
  const warnings: string[] = [];
  const fps = Math.max(1, r.settings.fps);
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const shots = new Map(r.shots.map((s) => [s.rideo_shot, s]));
  const landmarks = new Map(r.landmarks.map((l) => [l.rideo_id, l.id]));
  // an element of the brief: the prop staged for it, else its landmark
  const elements = new Map<string, string>();
  for (const x of [...r.props, ...r.landmarks])
    if (x.element_id && !elements.has(x.element_id)) elements.set(x.element_id, x.id);
  const objectOf = (id: string): string | null =>
    actors.get(id)?.id ??
    landmarks.get(pieceLandmarkId(id)) ??
    elements.get(id) ??
    (/^l\d+$/.test(id) ? (landmarks.get(id) ?? null) : null);
  const placeOf = (id: string, frame: number): Vec3 | null => {
    const m = new FrameState(doc, frame).world(id);
    return m ? [m[12], m[13], m[14]] : null;
  };
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const shot = shots.get(shotId);
    if (!shot) continue;
    for (const [castId, m] of Object.entries(marks)) {
      const actor = actors.get(castId);
      if (!actor || !m.beats.length) continue;
      for (const beat of [...m.beats].sort((x, y) => x.atSec - y.atSec)) {
        const frame = Math.min(shot.frame_end, shot.frame_start + Math.round(beat.atSec * fps));
        try {
          if (beat.pose) {
            const r2 = keyPose(doc, actor.id, editorPose(beat.pose, actor.kind), {
              frame,
              blend_frames: BLEND_FRAMES,
            });
            refreshAttached(doc, actor.id);
            if (r2.warning) warnings.push(`${actor.name} in ${shot.name}: ${r2.warning}`);
          }
          if (beat.facingDeg !== undefined)
            faceTo(doc, actor.id, { facing_deg: beat.facingDeg, frame, turn_frames: TURN_FRAMES });
          else if (beat.faceTo) {
            const target = objectOf(beat.faceTo);
            const at = target ? placeOf(target, frame) : null;
            if (at) faceTo(doc, actor.id, { target: at, frame, turn_frames: TURN_FRAMES });
            else
              warnings.push(`${actor.name} in ${shot.name}: nothing staged as '${beat.faceTo}' to turn to`);
          }
          if (beat.lookAt !== undefined) {
            const target = beat.lookAt === null ? null : objectOf(beat.lookAt);
            if (beat.lookAt !== null && !target)
              warnings.push(`${actor.name} in ${shot.name}: nothing staged as '${beat.lookAt}' to look at`);
            else lookAtObject(doc, actor.id, target, { frame, blend_frames: BLEND_FRAMES });
          }
        } catch (err) {
          warnings.push(
            `${actor.name} in ${shot.name}: the beat at ${beat.atSec} s was not staged (${(err as Error).message})`,
          );
        }
      }
    }
  }
  return warnings;
}
