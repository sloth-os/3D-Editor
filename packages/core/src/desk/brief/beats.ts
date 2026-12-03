import type { SceneDoc } from '../../doc/scene-doc';
import type { ObjectData } from '../../doc/types';
import { FrameState } from '../../eval/frame-state';
import type { Vec3 } from '../../math/types';
import { faceTo, refreshAttached } from '../characters';
import { keyPose } from '../characters/actor';
import { lookAtObject } from '../characters/attach';
import { KeyWriter } from '../characters/keys';
import type { RideoImportResult } from '../rideo/import';
import { editorPose } from '../rideo/rules';
import type { BriefBlocking } from './blocking';
import { pieceLandmarkId } from './plan';
import { DESK_PROPS } from '../props';
import { DeskScene } from '../layout';

/*
 * A host's beats (blocking.ts): the moments of its shots, keyed over the marks the import keyed. Each
 * beat is at its shot's first frame plus atSec at the scene's rate (inside the shot): its pose
 * (keyPose, the pose the member's kind takes: rideo/rules.ts editorPose), its turn (faceTo: a heading,
 * or toward where its target is then) and its look (lookAtObject; null looks ahead; a look behind a
 * member on its feet and free turns it round to its target too: LOOK_TURN_DEG). A target is an
 * actor (its cast id), a set piece's landmark (`p:<id>`), the prop or landmark staged for an element
 * of the brief (its id), or a landmark of the set by its id (`l<n>`).
 * A beat's pose holds to the next pose's blend, else to its shot's end (keyPose hold_frames: what was
 * keyed there, a walk's settling steps after it arrives, gives way). A shot's next cut keys its marks
 * again, so a beat lasts to the end of its shot at most. What cannot be keyed is a warning, never a
 * failure of the staging.
 */

/** Frames a beat's pose blends in over, and a turn takes. */
const BLEND_FRAMES = 6;
const TURN_FRAMES = 8;

/**
 * How far round from where an actor faces (degrees, about its feet) a look's target may be before the
 * actor turns to it: past the head's turn (its look limit's 80°) and its neck's share, a look behind
 * turns the body, as one called from behind turns round (the hiking film's round 18: Rosie looking back
 * at Sammy with her head alone, "her skull is rotated backward"). Only on its feet and free: a pose of
 * LOOK_TURN_POSES, not walking, seated, holding on or hugging.
 */
const LOOK_TURN_DEG = 100;
const LOOK_TURN_POSES: ReadonlySet<string> = new Set([
  'stand',
  'idle',
  'talk',
  'look_up',
  'point',
  'wave',
  'arms_crossed',
  'hands_on_hips',
  'carry',
]);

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
      const sorted = [...m.beats].sort((x, y) => x.atSec - y.atSec);
      const frameOf = (beat: { atSec: number }) =>
        Math.min(shot.frame_end, shot.frame_start + Math.round(beat.atSec * fps));
      // the pose the member holds at a beat: its own, else the last before it, else its mark's; and
      // whether it still walks then (a walk without an arrival walks the whole shot)
      const poseAt = (beat: (typeof sorted)[number]) =>
        beat.pose ?? [...sorted].reverse().find((x) => x.atSec < beat.atSec && x.pose)?.pose ?? m.pose;
      const walking = (beat: { atSec: number }) =>
        m.toX !== null && m.toZ !== null && (m.arriveSec === undefined || beat.atSec < m.arriveSec);
      for (const beat of sorted) {
        const frame = frameOf(beat);
        try {
          if (beat.pose) {
            // held to the next pose's blend, else to the shot's end: what was keyed there (a walk's
            // settling steps after it arrives) gives way, so a trip after a walk stays a trip
            const next = sorted.find((x) => x.atSec > beat.atSec && x.pose);
            const until = next ? frameOf(next) - BLEND_FRAMES : shot.frame_end;
            const hold = Math.max(0, until - frame);
            const r2 = keyPose(doc, actor.id, editorPose(beat.pose, actor.kind), {
              frame,
              blend_frames: BLEND_FRAMES,
              ...(hold ? { hold_frames: hold } : {}),
            });
            refreshAttached(doc, actor.id);
            if (r2.warning) warnings.push(`${actor.name} in ${shot.name}: ${r2.warning}`);
          }
          if (beat.facingDeg !== undefined) {
            faceTo(doc, actor.id, { facing_deg: beat.facingDeg, frame, turn_frames: TURN_FRAMES });
            holdTurn(doc, actor.id, frame, shot.frame_end);
          } else if (beat.faceTo) {
            const target = objectOf(beat.faceTo);
            const at = target ? placeOf(target, frame) : null;
            if (at) {
              faceTo(doc, actor.id, { target: at, frame, turn_frames: TURN_FRAMES });
              holdTurn(doc, actor.id, frame, shot.frame_end);
            } else
              warnings.push(`${actor.name} in ${shot.name}: nothing staged as '${beat.faceTo}' to turn to`);
          }
          if (beat.lookAt !== undefined) {
            const target = beat.lookAt === null ? null : objectOf(beat.lookAt);
            if (beat.lookAt !== null && !target)
              warnings.push(`${actor.name} in ${shot.name}: nothing staged as '${beat.lookAt}' to look at`);
            else if (target && isActorObject(doc, target))
              // another actor: its head, not the feet its origin stands on
              lookAtObject(doc, actor.id, target, { frame, blend_frames: BLEND_FRAMES, subtarget: 'head' });
            else
              lookAtObject(doc, actor.id, target && lookPoint(doc, target, frame), {
                frame,
                blend_frames: BLEND_FRAMES,
              });
            // a look behind (past LOOK_TURN_DEG) turns the body to it, when the beat turns it no other way
            if (
              target &&
              beat.facingDeg === undefined &&
              !beat.faceTo &&
              !walking(beat) &&
              LOOK_TURN_POSES.has(poseAt(beat))
            ) {
              const at = placeOf(target, frame);
              const self = new FrameState(doc, frame).world(actor.id);
              if (at && self && lookBehind(self, at)) {
                const end = Math.min(shot.frame_end, frame + TURN_FRAMES);
                if (end > frame) {
                  // a turn round (past ROUND_TURN_DEG) goes by the audience's side (editor −y): it faces the
                  // front of the set halfway, not its back
                  const mid = Math.round((frame + end) / 2);
                  const via = roundVia(self, at);
                  if (via !== null && mid > frame && mid < end) {
                    faceTo(doc, actor.id, { facing_deg: via, frame: mid, turn_frames: mid - frame });
                    faceTo(doc, actor.id, { target: at, frame: end, turn_frames: end - mid });
                  } else faceTo(doc, actor.id, { target: at, frame: end, turn_frames: end - frame });
                  holdTurn(doc, actor.id, end, shot.frame_end);
                }
              }
            }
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

/** How far round (degrees) a look's turn must go before it goes by the audience's side (roundVia). */
const ROUND_TURN_DEG = 150;

/**
 * The heading (degrees, as faceTo takes a facing_deg: the actor's yaw) halfway round a turn from where the actor
 * whose world matrix is `m` faces to the target at `at`, on the audience's side (editor −y) of the actor; null for a
 * turn of less than ROUND_TURN_DEG (the nearer way round is the turn).
 */
function roundVia(m: ArrayLike<number>, at: Vec3): number | null {
  const from = Math.atan2(-m[4], m[5]);
  const to = Math.atan2(at[0] - m[12], -(at[1] - m[13]));
  let d = to - from;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d <= -Math.PI) d += 2 * Math.PI;
  if (Math.abs(d) < (ROUND_TURN_DEG * Math.PI) / 180) return null;
  // the two halfway headings; the one facing the audience (its facing's y the lower)
  const a = from + d / 2;
  const b = a + Math.PI;
  const y = (yaw: number) => -Math.cos(yaw);
  return ((y(a) <= y(b) ? a : b) * 180) / Math.PI;
}

/**
 * Holds the heading a beat's turn ends at (`frame`) to its shot's last frame (`until`): the key after it (the
 * next shot's marks) would turn the actor back before the cut otherwise (Rosie, turned to Sammy at 2.4 s,
 * facing away again by the shot's end). A later turn of the shot takes the held key with it (turnActor).
 */
function holdTurn(doc: SceneDoc, actorId: string, frame: number, until: number): void {
  if (until <= frame) return;
  const o = new FrameState(doc, frame).get<ObjectData>('object', actorId);
  if (!o) return;
  const w = new KeyWriter();
  w.key(actorId, 'rotation_euler', 2, until, o.rotation_euler[2]);
  w.commit(doc);
}

/**
 * Whether a target at `at` stands more than LOOK_TURN_DEG round from where the actor whose world matrix is
 * `m` faces (its −Y, as the desk reads a facing: layout.ts DeskScene.facing), about its feet.
 */
function lookBehind(m: ArrayLike<number>, at: Vec3): boolean {
  const fx = -m[4];
  const fy = -m[5];
  const dx = at[0] - m[12];
  const dy = at[1] - m[13];
  const f = Math.hypot(fx, fy);
  const d = Math.hypot(dx, dy);
  if (f < 1e-6 || d < 1e-6) return false;
  const cos = (fx * dx + fy * dy) / (f * d);
  return cos < Math.cos((LOOK_TURN_DEG * Math.PI) / 180);
}

/** Whether object `id` is an actor (a look tracks its head bone). */
function isActorObject(doc: SceneDoc, id: string): boolean {
  return doc.getObject(id)?.custom_props?.[DESK_PROPS.role] === 'actor';
}

/**
 * What a look at a thing tracks: an empty at the middle of its bounds at `frame` (a pine's crown, a sign's
 * board, a stream's surface), made once per thing, not its origin (a pine's base, the floor under a prop).
 */
function lookPoint(doc: SceneDoc, id: string, frame: number): string {
  const made = doc
    .listObjects()
    .find((o) => o.custom_props?.[DESK_PROPS.role] === 'look' && o.custom_props?.[LOOK_OF] === id);
  if (made) return made.id;
  const b = new DeskScene(doc, { physics: false }).bounds(id, frame);
  const at: Vec3 = b
    ? [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]
    : (() => {
        const m = new FrameState(doc, frame).world(id);
        return m ? ([m[12], m[13], m[14]] as Vec3) : ([0, 0, 0] as Vec3);
      })();
  return doc.addObject({
    type: 'EMPTY',
    name: `Look point: ${doc.getObject(id)?.name ?? id}`,
    location: at,
    custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: id },
  });
}

/** The custom property naming the thing a look point stands for. */
const LOOK_OF = 'desk_look_of';
