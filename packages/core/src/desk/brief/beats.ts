import type { SceneDoc } from '../../doc/scene-doc';
import { fcurveKey } from '../../doc/scene-doc';
import type { ObjectData, ShotData } from '../../doc/types';
import { FrameState } from '../../eval/frame-state';
import type { Vec3 } from '../../math/types';
import { faceTo, refreshAttached } from '../characters';
import { keyPose } from '../characters/actor';
import { lookAtObject, looksOver, redirectLook } from '../characters/attach';
import { KeyWriter } from '../characters/keys';
import { MIN_WALK_M, type RideoImportResult } from '../rideo/import';
import { editorPose } from '../rideo/rules';
import type { BriefBlocking } from './blocking';
import { pieceLandmarkId } from './plan';
import { DESK_PROPS } from '../props';
import { DeskScene } from '../layout';
import { getShots } from '../shots';
import {
  OPEN_DEG,
  OPEN_POSES,
  OPEN_STANCES,
  THREE_QUARTER_DEG,
  acrossTheSet,
  headingTo,
  openedHeading,
} from './open';
import { FACING_TOWARD_DEG, facingAgrees, layoutView } from '../plan';
import { isGesture } from '../characters/layers';

/*
 * A host's beats (blocking.ts): the moments of its shots, keyed over the marks the import keyed. Each
 * beat is at its shot's first frame plus atSec at the scene's rate (inside the shot): its pose
 * (keyPose, the pose the member's kind takes: rideo/rules.ts editorPose), its turn (faceTo: a heading,
 * or toward where its target is then: another of the cast across the set from it opened to the audience, open.ts)
 * and its look (lookAtObject; null looks ahead; a `look_up` beat's at what is less than LOOK_UP_DEG above its
 * eyes looks that far up toward it: upLookPoint; a look behind a
 * member on its feet and free turns it round to its target too: LOOK_TURN_DEG; one it does not turn round to
 * goes over the shoulder: shoulderLookPoint). A target is an
 * actor (its cast id), a set piece's landmark (`p:<id>`), the prop or landmark staged for an element
 * of the brief (its id), or a landmark of the set by its id (`l<n>`).
 * A beat's pose holds to the next pose's blend, else to its shot's end (keyPose hold_frames: what was
 * keyed there, a walk's settling steps after it arrives, gives way), a frame at least; one posed to walk or run while
 * its member walks keys no pose, the walk's gait keying its legs as it goes (GAIT_POSES); a beat posed as the
 * pose before it keeps that one on (it is not keyed again, only turned and looked with): a pose keyed with
 * no hold takes over the next key that held the pose before it, however far on (the hiking film's round
 * 21: a stand 3 frames after a jump, and Sammy's arms rising through the next two shots to the jump's).
 * A pose blends in over BLEND_FRAMES, never back past the pose before it; one at its shot's last frame
 * is never seen, and not keyed. A shot's next cut keys its marks
 * again, so a beat lasts to the end of its shot at most; a look ends at the next shot's first frame
 * unless that shot's first look is at the same target, and a look at a shot's first frame is there at the
 * cut (a later one blends in over BLEND_FRAMES from its beat), as is the turn round of a look behind
 * there (in the shot's pre-roll, else at once). A beat's turn ends at its beat and never starts before
 * its shot's key frame: one at or near its first frame turns in its pre-roll, else on the cut, never over
 * the shot before's last frames (the hiking film's round 45, C2·S3: Rosie, held in profile to the cut,
 * turned to C2·S4's first facing over its last 8 frames, "ends with her back to the lens"). A target put
 * away at the beat's frame (no shot
 * casts it then) is where it was last seen. What cannot be keyed is a warning, never a failure of the
 * staging.
 */

/**
 * The poses a walk's own gait keys while it goes (rideo/import.ts moveAlongPath): a beat posed so before its member's
 * walk arrives keys no pose, the one before it held to there. Keyed in full over the gait, a walk's pose held one
 * stride and slid it along the walk (the hiking film's round 65, C1·S5 and C1·S7: Sammy, set off from a stand and posed
 * to walk 0.2 s and 0.05 s in, slid through both walks with his boots 0.52 m apart from the first frame, "S7 does not
 * pick up where S5 ended").
 */
const GAIT_POSES: ReadonlySet<string> = new Set(['walk', 'run']);

/** Frames a beat's pose blends in over, and a turn takes. */
const BLEND_FRAMES = 6;
/**
 * How near its shot's first frame (s) a look is there at the cut: blocked a beat after it ("atSec" 0.1), it blended in
 * over the frames a review reads first (stage.ts turnedHeads moves a look the words turn the head to further on).
 */
const LOOK_AT_CUT_SEC = 0.2;
const TURN_FRAMES = 8;

/**
 * How far round from where an actor faces (degrees, about its feet) a look's target may be before the
 * actor turns to it: past the head's turn (its look limit's 80°) and its neck's share, a look behind
 * turns the body, as one called from behind turns round (the hiking film's round 18: Rosie looking back
 * at Sammy with her head alone, "her skull is rotated backward"). Only on its feet and free: a pose of
 * LOOK_TURN_POSES, not walking, seated, holding on or hugging; and only for a look that holds (LOOK_TURN_MIN_SEC).
 */
const LOOK_TURN_DEG = 100;
/**
 * The least a look behind holds (s) before the next look ends it for the body to turn to it: a glance shorter turns
 * the head alone (the hiking film's round 29, C3·S8: Rosie's 0.15 s glance at the pines behind her turned her round,
 * and she stayed turned: "Rosie ends turned away").
 */
const LOOK_TURN_MIN_SEC = 0.6;
const LOOK_TURN_POSES: ReadonlySet<string> = new Set([
  'stand',
  'idle',
  'check',
  'freeze',
  'talk',
  'look_up',
  'point',
  'point_up',
  'wave',
  'arms_crossed',
  'hands_on_hips',
  'carry',
]);

/**
 * The object a beat's target names in staging import result `r` (see the module comment): an actor by its cast id,
 * a set piece's landmark, the prop or landmark staged for an element, a landmark of the set by its id; else null.
 */
export function beatTargets(r: RideoImportResult): (id: string) => string | null {
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const landmarks = new Map(r.landmarks.map((l) => [l.rideo_id, l.id]));
  // an element of the brief: the prop staged for it, else its landmark
  const elements = new Map<string, string>();
  for (const x of [...r.props, ...r.landmarks])
    if (x.element_id && !elements.has(x.element_id)) elements.set(x.element_id, x.id);
  return (id) =>
    actors.get(id)?.id ??
    landmarks.get(pieceLandmarkId(id)) ??
    elements.get(id) ??
    (/^l\d+$/.test(id) ? (landmarks.get(id) ?? null) : null);
}

/** Keys every beat of blocking `b` over the staging import result `r` made in `doc`; returns the warnings. */
export function applyBeats(
  doc: SceneDoc,
  b: BriefBlocking,
  r: RideoImportResult,
  o: {
    headDown?: ReadonlySet<string>;
    headKept?: ReadonlySet<string>;
    opened?: ReadonlyMap<string, ReadonlySet<string>>;
    /** How far each shot's turns to another open (open.ts openDegOf; OPEN_DEG for one not given). */
    openBy?: ReadonlyMap<string, number>;
    /** The cheek each shot's words lay on what one holds (words.ts cheekLaid), by shot id. */
    cheek?: ReadonlyMap<string, 'left' | 'right' | 'either'>;
    /** The shots whose words open the faces to the camera (words.ts opensToCamera): a look given up looks ahead. */
    openFaces?: ReadonlySet<string>;
    /**
     * The cast ids each shot's words turn the head of back over a shoulder (words.ts shoulderLookers) or keep the looks
     * of to the head (words.ts headOnlyLooks), by shot id: a look of theirs behind them goes over the shoulder, the body
     * not turned round to it.
     */
    shoulderLooks?: ReadonlyMap<string, ReadonlySet<string>>;
  } = {},
): string[] {
  const warnings: string[] = [];
  const fps = Math.max(1, r.settings.fps);
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const objectOf = beatTargets(r);
  const overShoulder = new Set(
    getShots(doc)
      .filter((s) => s.framing === 'over_shoulder')
      .map((s) => s.id),
  );
  const placeOf = (id: string, frame: number): Vec3 | null => {
    const m = new FrameState(doc, frame).world(id);
    return m ? [m[12], m[13], m[14]] : null;
  };
  // the shots in the cut's order: where a look ends, and where one put away was last seen, are read along it
  const timeline = [...r.shots].sort((x, y) => x.frame_start - y.frame_start);
  // an actor a beat at `frame` aims at, put away then (no shot casts it: the import parks it on its opening
  // mark, shrunk to a point): where it was last seen, at the end of the latest earlier shot that shows it,
  // else at the start of the next that does; null when it is in the picture (or never is)
  const lastSeen = (id: string, frame: number): Seen | null => {
    if (!isActorObject(doc, id)) return null;
    const scene = new DeskScene(doc, { physics: false });
    const now = scene.subject(id, frame);
    if (!now?.hidden) return null;
    const seenAt = (f: number): Seen | null => {
      const s = scene.subject(id, f);
      return s && !s.hidden ? { frame: f, feet: s.feet, eyes: s.eyes } : null;
    };
    for (const s of [...timeline].reverse()) {
      const x = s.frame_end < frame ? seenAt(s.frame_end) : null;
      if (x) return x;
    }
    for (const s of timeline) {
      const x = s.frame_start > frame ? seenAt(s.frame_start) : null;
      if (x) return x;
    }
    return null;
  };
  // where a turn to a target faces: where it is, or where one put away was last seen
  const turnPlace = (id: string, frame: number): Vec3 | null =>
    lastSeen(id, frame)?.feet ?? placeOf(id, frame);
  // what a look tracks: its target, or where one put away was last seen (the frame it was seen at)
  const lookKey = (target: string, seen: Seen | null): string => (seen ? `${target}@${seen.frame}` : target);
  // the look each actor holds after the shots keyed so far (lookKey)
  const looking = new Map<string, string>();
  for (const shot of timeline) {
    const marks = b.shots[shot.rideo_shot] ?? {};
    // a look ends at the cut (the shot's first frame: the head ahead again), unless the shot's first look
    // tracks the same, held through the cut (not one who is put away from this cut on: its head is a point
    // on the floor)
    for (const a of r.actors) {
      const on = looking.get(a.id);
      if (on === undefined) continue;
      const first = [...(marks[a.character_id]?.beats ?? [])]
        .sort((x, y) => x.atSec - y.atSec)
        .find((x) => x.lookAt !== undefined);
      const target = first?.lookAt ? objectOf(first.lookAt) : null;
      const at = first ? Math.min(shot.frame_end, shot.frame_start + Math.round(first.atSec * fps)) : 0;
      if (target && lookKey(target, lastSeen(target, at)) === on) continue;
      looking.delete(a.id);
      try {
        lookAtObject(doc, a.id, null, { frame: shot.frame_start, blend_frames: 0 });
      } catch (err) {
        warnings.push(
          `${a.name} in ${shot.name}: the look was not ended at the cut (${(err as Error).message})`,
        );
      }
    }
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
      // the stance it holds at a beat: the last pose before it that is no gesture over another, else its mark's (a
      // reach from a seat is seated)
      const gesture = (pose: string) => isGesture(actor.kind, pose);
      const stanceAt = (beat: (typeof sorted)[number]) =>
        [...sorted].reverse().find((x) => x.atSec <= beat.atSec && x.pose && !gesture(x.pose))?.pose ??
        (gesture(m.pose) ? 'stand' : m.pose);
      const walking = (beat: { atSec: number }) =>
        m.toX !== null && m.toZ !== null && (m.arriveSec === undefined || beat.atSec < m.arriveSec);
      // whether its walk's gait keys it at a beat: a walk the import makes (MIN_WALK_M long at least), not yet arrived
      const gaitAt = (beat: { atSec: number }) =>
        walking(beat) && Math.hypot(m.toX! - m.x, m.toZ! - m.z) >= MIN_WALK_M;
      // its poses in order, and each one's blend: never back past the pose before it (a stand blended
      // over 6 frames, 3 after a jump, would clear the jump's key before it peaked); a beat posed as the one
      // before it keeps that pose on, not keyed again (the hiking film's round 22: Sammy's hug held into a
      // look back keyed again over his arms alone, his legs back in the stumble the shot's end still held)
      const poses = sorted.filter(
        (x, i) => x.pose && x.pose !== [...sorted.slice(0, i)].reverse().find((y) => y.pose)?.pose,
      );
      const blendOf = (beat: (typeof sorted)[number]) => {
        const k = poses.indexOf(beat);
        if (k < 1) return BLEND_FRAMES;
        return Math.max(0, Math.min(BLEND_FRAMES, frameOf(beat) - frameOf(poses[k - 1]!) - 1));
      };
      // a turn's frames, never back past the shot's key frame (its pre-roll's start, else its first frame)
      const turnFrames = (frame: number) =>
        Math.max(0, Math.min(TURN_FRAMES, frame - (shot.frame_start - shot.pre_roll)));
      for (const beat of sorted) {
        const frame = frameOf(beat);
        try {
          if (beat.pose && poses.includes(beat) && !(GAIT_POSES.has(beat.pose) && gaitAt(beat))) {
            // held to the next pose's blend, else to the shot's end: what was keyed there (a walk's
            // settling steps after it arrives) gives way, so a trip after a walk stays a trip; and held a
            // frame at least, inside the shot (see the module comment)
            const next = poses[poses.indexOf(beat) + 1];
            const until = next ? frameOf(next) - blendOf(next) : shot.frame_end;
            const hold = Math.min(Math.max(1, until - frame), shot.frame_end - frame);
            if (hold < 1)
              warnings.push(
                `${actor.name} in ${shot.name}: the ${beat.pose} at ${beat.atSec} s is at the shot's last frame, never seen; not keyed`,
              );
            else {
              const r2 = keyPose(doc, actor.id, editorPose(beat.pose, actor.kind), {
                frame,
                blend_frames: blendOf(beat),
                hold_frames: hold,
              });
              refreshAttached(doc, actor.id);
              if (r2.warning) warnings.push(`${actor.name} in ${shot.name}: ${r2.warning}`);
            }
          }
          if (beat.facingDeg !== undefined) {
            faceTo(doc, actor.id, { facing_deg: beat.facingDeg, frame, turn_frames: turnFrames(frame) });
            holdTurn(doc, actor.id, frame, shot.frame_end, !walking(beat));
          } else if (beat.faceTo) {
            const target = objectOf(beat.faceTo);
            const at = target ? turnPlace(target, frame) : null;
            const self = at ? new FrameState(doc, frame).world(actor.id) : null;
            // to another of the cast across the set from it, on its feet, in a shot not over a shoulder: opened
            // to the audience (open.ts)
            const opens =
              !!at &&
              !!self &&
              !!target &&
              isActorObject(doc, target) &&
              !overShoulder.has(shot.id) &&
              OPEN_POSES.has(poseAt(beat)) &&
              OPEN_STANCES.has(stanceAt(beat)) &&
              acrossTheSet(self[12]!, -self[13]!, at[0], -at[1]);
            if (at && opens) {
              const heading = headingTo(self![12]!, -self![13]!, at[0], -at[1]);
              faceTo(doc, actor.id, {
                facing_deg: openedHeading(heading, o.openBy?.get(shot.rideo_shot) ?? OPEN_DEG),
                frame,
                turn_frames: turnFrames(frame),
              });
              holdTurn(doc, actor.id, frame, shot.frame_end, !walking(beat));
            } else if (at) {
              faceTo(doc, actor.id, { target: at, frame, turn_frames: turnFrames(frame) });
              holdTurn(doc, actor.id, frame, shot.frame_end, !walking(beat));
            } else
              warnings.push(`${actor.name} in ${shot.name}: nothing staged as '${beat.faceTo}' to turn to`);
          }
          if (beat.lookAt !== undefined) {
            const target = beat.lookAt === null ? null : objectOf(beat.lookAt);
            const seen = target ? lastSeen(target, frame) : null;
            // a look at the shot's first frame, or within LOOK_AT_CUT_SEC of it (blocked a beat after the cut), is there
            // at the cut, as one ended there goes (the frame its review reads first: round 23's Rosie, her look at
            // Sammy blending in after the cut, "starts in profile facing frame RIGHT"; round 66's C1·S6, Rosie's
            // look at Sammy, off screen, at 0.1 s, "In the first frame her muzzle points frame RIGHT, toward the
            // pines, and only turns left later"); a later one blends in from its beat
            const atCut = frame - shot.frame_start <= Math.round(LOOK_AT_CUT_SEC * fps);
            const lookFrom = atCut ? shot.frame_start : frame;
            const blend_frames = atCut ? 0 : BLEND_FRAMES;
            // looking up at it: its chin lifted, LOOK_UP_DEG at least
            const up =
              target && poseAt(beat) === 'look_up'
                ? upLookPoint(doc, actor.id, target, frame, seen?.eyes)
                : null;
            // one of the cast looked at where the words keep the head down through it: low too, toward it
            const kept = !up && !!target && isActorObject(doc, target) && !!o.headKept?.has(shot.rideo_shot);
            // a look behind (past LOOK_TURN_DEG) turns the body to it, when the beat turns it no other way and
            // the look holds (a glance a look elsewhere ends within LOOK_TURN_MIN_SEC turns the head alone), and
            // the shot's words do not keep the head over the shoulder or the look to the head (the hiking film's
            // rounds 67 and 69, C3·S7)
            const glance = sorted.find(
              (x) => x.atSec > beat.atSec && x.lookAt !== undefined && x.lookAt !== beat.lookAt,
            );
            const turns =
              !!target &&
              beat.facingDeg === undefined &&
              !beat.faceTo &&
              !walking(beat) &&
              LOOK_TURN_POSES.has(poseAt(beat)) &&
              !(glance && glance.atSec - beat.atSec < LOOK_TURN_MIN_SEC) &&
              !o.shoulderLooks?.get(shot.rideo_shot)?.has(castId);
            const at = target ? (seen?.feet ?? placeOf(target, frame)) : null;
            // behind where it faces once the beat's own turn is done
            const self = new FrameState(
              doc,
              beat.facingDeg !== undefined || beat.faceTo
                ? Math.min(shot.frame_end, frame + TURN_FRAMES)
                : frame,
            ).world(actor.id);
            // a thing it hugs (no one of the cast: a look at another's head stays one)
            const hugs = !!target && !seen && !isActorObject(doc, target) && poseAt(beat) === 'hug';
            // a thing underfoot is looked down at ahead, never turned round to
            const under =
              !!target && !seen && !isActorObject(doc, target) && underfoot(doc, actor.id, target, frame);
            const behind = !!at && !!self && !under && lookBehind(self, at);
            // a look behind the body does not turn to (a hugger's, a walker's, a glance): over the shoulder
            const over =
              behind && !turns && target
                ? shoulderLookPoint(
                    doc,
                    actor.id,
                    self!,
                    lookedAt(doc, target, frame, seen),
                    lookKey(target, seen),
                    frame,
                  )
                : null;
            let ahead: string | null = null;
            if (beat.lookAt !== null && !target)
              warnings.push(`${actor.name} in ${shot.name}: nothing staged as '${beat.lookAt}' to look at`);
            else if (over) lookAtObject(doc, actor.id, over, { frame: lookFrom, blend_frames });
            else if (up) lookAtObject(doc, actor.id, up, { frame: lookFrom, blend_frames });
            else if (kept)
              lookAtObject(doc, actor.id, lowLookPoint(doc, actor.id, target!, frame, seen?.eyes), {
                frame: lookFrom,
                blend_frames,
              });
            else if (seen && target)
              // one put away: its eyes where it was last seen, not the point it is shrunk to on the floor
              lookAtObject(doc, actor.id, seenPoint(doc, target, seen), { frame: lookFrom, blend_frames });
            else if (target && isActorObject(doc, target)) {
              // two opened to the audience (open.ts): the face opened with the body, three-quarters
              const open = o.opened?.get(shot.rideo_shot);
              const other = r.actors.find((x) => x.id === target)?.character_id;
              const cheat =
                open?.has(castId) && other && open.has(other)
                  ? openLookPoint(doc, actor.id, target, frame)
                  : null;
              if (cheat) lookAtObject(doc, actor.id, cheat, { frame: lookFrom, blend_frames });
              // another actor: its head, not the feet its origin stands on
              else lookAtObject(doc, actor.id, target, { frame: lookFrom, blend_frames, subtarget: 'head' });
            } else if (target && under)
              lookAtObject(doc, actor.id, aheadLookPoint(doc, actor.id, target, frame), {
                frame: lookFrom,
                blend_frames,
              });
            else if (target && hugs)
              // what it hugs: level into it, not up at its crown; on the cheek the words lay on it
              lookAtObject(
                doc,
                actor.id,
                cheekLookPoint(doc, actor.id, target, frame, o.cheek?.get(shot.rideo_shot)),
                {
                  frame: lookFrom,
                  blend_frames,
                },
              );
            else if (target && o.headDown?.has(shot.rideo_shot))
              // a thing, in a shot whose words lower the head: the floor ahead toward it, when it is far off
              lookAtObject(doc, actor.id, lowLookPoint(doc, actor.id, target, frame), {
                frame: lookFrom,
                blend_frames,
              });
            else if (
              (ahead =
                beat.lookAt === null && !!o.openFaces?.has(shot.rideo_shot) && !overShoulder.has(shot.id)
                  ? facedLookPoint(
                      doc,
                      actor.id,
                      beat.facingDeg !== undefined || beat.faceTo
                        ? Math.min(shot.frame_end, frame + TURN_FRAMES)
                        : frame,
                    )
                  : null)
            )
              // a look given up where the words open the faces: ahead, for openLooksToCamera to open
              lookAtObject(doc, actor.id, ahead, { frame: lookFrom, blend_frames });
            else
              lookAtObject(doc, actor.id, target && lookPoint(doc, target, frame), {
                frame: lookFrom,
                blend_frames,
              });
            if (ahead) looking.set(actor.id, String(doc.getObject(ahead)?.custom_props?.[LOOK_OF]));
            else if (beat.lookAt === null) looking.delete(actor.id);
            else if (target)
              looking.set(
                actor.id,
                lookKey(target, seen) +
                  (over
                    ? '~shoulder'
                    : up
                      ? '~up'
                      : kept
                        ? '~down'
                        : seen
                          ? ''
                          : isActorObject(doc, target)
                            ? o.opened?.get(shot.rideo_shot)?.has(castId)
                              ? '~open'
                              : ''
                            : hugs
                              ? '~cheek'
                              : under
                                ? '~ahead'
                                : o.headDown?.has(shot.rideo_shot)
                                  ? '~down'
                                  : ''),
              );
            if (turns && behind && target && at && self) {
              const end = Math.min(shot.frame_end, frame + TURN_FRAMES);
              // to another of the cast across the set, in a shot not over a shoulder: opened to the audience
              // as a turn to it by a beat is (open.ts; round 23's Rosie, turned round on the far bank to Sammy
              // in profile: "ends S3 facing away from Sammy")
              const opens =
                isActorObject(doc, target) &&
                !overShoulder.has(shot.id) &&
                OPEN_STANCES.has(stanceAt(beat)) &&
                acrossTheSet(self[12]!, -self[13]!, at[0], -at[1]);
              const to = opens
                ? {
                    facing_deg: openedHeading(
                      headingTo(self[12]!, -self[13]!, at[0], -at[1]),
                      o.openBy?.get(shot.rideo_shot) ?? OPEN_DEG,
                    ),
                  }
                : { target: at };
              if (frame <= shot.frame_start) {
                // at the shot's first frame: turned round at the cut, in the pre-roll before it when it has
                // one (the frame its review reads first, where the turn after it still faced away)
                faceTo(doc, actor.id, {
                  ...to,
                  frame,
                  turn_frames: Math.max(0, Math.min(TURN_FRAMES, shot.pre_roll)),
                });
                holdTurn(doc, actor.id, frame, shot.frame_end, true);
              } else if (end > frame) {
                // a turn round (past ROUND_TURN_DEG) goes by the audience's side (editor −y): it faces the
                // front of the set halfway, not its back
                const mid = Math.round((frame + end) / 2);
                const via = roundVia(self, at);
                if (via !== null && mid > frame && mid < end) {
                  faceTo(doc, actor.id, { facing_deg: via, frame: mid, turn_frames: mid - frame });
                  faceTo(doc, actor.id, { ...to, frame: end, turn_frames: end - mid });
                } else faceTo(doc, actor.id, { ...to, frame: end, turn_frames: end - frame });
                holdTurn(doc, actor.id, end, shot.frame_end, true);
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
 * facing away again by the shot's end). `over` (one no longer walking): the keys between take it too, so the
 * settling steps a walk is keyed with after it arrives do not turn it back to its path (the hiking film's round
 * 22: Sammy turned to the pine he trips against, back on his path a few frames on). A later turn of the shot
 * takes the held key with it (turnActor).
 */
export function holdTurn(doc: SceneDoc, actorId: string, frame: number, until: number, over = false): void {
  if (until <= frame) return;
  const o = new FrameState(doc, frame).get<ObjectData>('object', actorId);
  if (!o) return;
  const held = o.rotation_euler[2];
  const fc = over
    ? doc.getFCurve(
        fcurveKey({ target_type: 'object', target_id: actorId, path: 'rotation_euler', index: 2 }),
      )
    : null;
  if (fc)
    doc.setFCurve({
      ...fc,
      keyframes: fc.keyframes.map((k) =>
        k.frame > frame + 1e-6 && k.frame < until - 1e-6 ? { ...k, value: held } : k,
      ),
    });
  const w = new KeyWriter();
  w.key(actorId, 'rotation_euler', 2, until, held);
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

/**
 * How steeply down from the eyes (degrees) what a look tracks may lie and still be behind the looker: further down,
 * it is underfoot, looked down at with the head and never turned round to (the hiking film's round 33, C3·S5: Sammy
 * on the footbridge's crown looking at the stream, its middle 0.17 m behind his heels and 1.9 m down, turned round
 * to it: "the crown freeze is played with his back to camera").
 */
const LOOK_UNDERFOOT_DEG = 60;

/** Where thing `id`'s look point (lookPoint) stands: the empty's own place (it has no parent). */
function thingPoint(doc: SceneDoc, id: string, frame: number): Vec3 {
  const l = doc.getObject(lookPoint(doc, id, frame))!.location;
  return [l[0], l[1], l[2]];
}

/** Whether thing `id`'s look point (lookPoint) lies more than LOOK_UNDERFOOT_DEG below actor `actorId`'s eyes at `frame`. */
function underfoot(doc: SceneDoc, actorId: string, id: string, frame: number): boolean {
  const eyes = new DeskScene(doc, { physics: false }).subject(actorId, frame)?.eyes;
  if (!eyes) return false;
  const p = thingPoint(doc, id, frame);
  const d = Math.hypot(p[0] - eyes[0], p[1] - eyes[1]);
  return eyes[2] - p[2] > d * Math.tan((LOOK_UNDERFOOT_DEG * Math.PI) / 180);
}

/**
 * What a look at thing `id` underfoot (underfoot) tracks: a point at the height of its look point, ahead of actor
 * `actorId`'s feet where it faces at `frame` as far as that height is below its eyes (45° down: the chin lowered,
 * not buried), an empty made once per thing, looker and frame (the hiking film's round 33, C3·S5: Sammy on the
 * footbridge's crown, "chin lowered toward the water but not buried", his head bowed straight down at the stream's
 * middle under him). A shot whose words open the faces turns it toward the lens (openLooksToCamera).
 */
function aheadLookPoint(doc: SceneDoc, actorId: string, id: string, frame: number): string {
  const sub = new DeskScene(doc, { physics: false }).subject(actorId, frame);
  const p = thingPoint(doc, id, frame);
  if (!sub) return lookPoint(doc, id, frame);
  const key = `${id}~ahead~${actorId}@${frame}`;
  const made = doc
    .listObjects()
    .find((x) => x.custom_props?.[DESK_PROPS.role] === 'look' && x.custom_props?.[LOOK_OF] === key);
  if (made) return made.id;
  const f = Math.hypot(sub.facing[0], sub.facing[1]) || 1;
  const reach = Math.max(0.2, sub.eyes[2] - p[2]);
  return doc.addObject({
    type: 'EMPTY',
    name: `Look point: ${doc.getObject(id)?.name ?? id}, looked down at ahead`,
    location: [sub.feet[0] + (sub.facing[0] / f) * reach, sub.feet[1] + (sub.facing[1] / f) * reach, p[2]],
    custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: key },
  });
}

/** How far ahead (m) of one whose beat gives its look up the point it looks at stands (facedLookPoint). */
const FACED_LOOK_M = 10;

/**
 * What one whose beat gives its look up (lookAt null) looks at in a shot whose words open the faces to the camera
 * (words.ts opensToCamera): a point FACED_LOOK_M straight ahead of where actor `actorId` faces at `frame`, at its eyes'
 * height, an empty made once per looker and frame, which openLooksToCamera turns toward the lens with the other
 * looks. Looking ahead, the head goes where the body faces, and a body its plan leaves on its side shows a profile:
 * the hiking film's round 43, C3·S8, both faces "rotated three-quarter OPEN to the downstream camera so neither goes
 * to profile" asked, the pair blocked looking ahead, their bodies 43° off the lens: "both figures are in profile
 * facing each other". Null when the actor or its facing cannot be read.
 */
function facedLookPoint(doc: SceneDoc, actorId: string, frame: number): string | null {
  const sub = new DeskScene(doc, { physics: false }).subject(actorId, frame);
  const f = sub ? Math.hypot(sub.facing[0], sub.facing[1]) : 0;
  if (!sub || f < 1e-6) return null;
  const key = `ahead~${actorId}@${frame}`;
  const made = doc
    .listObjects()
    .find((x) => x.custom_props?.[DESK_PROPS.role] === 'look' && x.custom_props?.[LOOK_OF] === key);
  if (made) return made.id;
  return doc.addObject({
    type: 'EMPTY',
    name: `Look point: ${doc.getObject(actorId)?.name ?? actorId}, ahead`,
    location: [
      sub.eyes[0] + (sub.facing[0] / f) * FACED_LOOK_M,
      sub.eyes[1] + (sub.facing[1] / f) * FACED_LOOK_M,
      sub.eyes[2],
    ],
    custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: key },
  });
}

/** How far round from what it hugs (degrees) a hugger's face turns to lay a cheek on it: the head on its side. */
const CHEEK_TURN_DEG = 45;

/**
 * What a hugger's look at thing `id` it hugs tracks (actor `actorId` at `frame`): a point at its eyes' height, not
 * the middle of the thing's bounds (a pine's crown, 2.75 m up: the head thrown back, its cheek off the bark), straight
 * into the thing, or, with a cheek its shot's words lay on it (`cheek`, words.ts cheekLaid), turned CHEEK_TURN_DEG
 * away from that cheek (the left cheek on it: the face to its right), the audience's way (editor −y) for 'either'; an
 * empty made once per thing, hugger and frame. The hiking film's round 35, C2·S2: Sammy hugging the pine, "chest and
 * LEFT CHEEK flat on the bark", looking at the pine: "The chest and cheek are held off the wood by a visible gap".
 */
function cheekLookPoint(
  doc: SceneDoc,
  actorId: string,
  id: string,
  frame: number,
  cheek?: 'left' | 'right' | 'either',
): string {
  const sub = new DeskScene(doc, { physics: false }).subject(actorId, frame);
  const p = thingPoint(doc, id, frame);
  if (!sub) return lookPoint(doc, id, frame);
  const key = `${id}~cheek~${actorId}@${frame}`;
  const made = doc
    .listObjects()
    .find((x) => x.custom_props?.[DESK_PROPS.role] === 'look' && x.custom_props?.[LOOK_OF] === key);
  if (made) return made.id;
  // into the thing from the eyes, else where it faces
  const far = Math.hypot(p[0] - sub.eyes[0], p[1] - sub.eyes[1]);
  const into: [number, number] =
    far > 0.05 ? [(p[0] - sub.eyes[0]) / far, (p[1] - sub.eyes[1]) / far] : [sub.facing[0], sub.facing[1]];
  // its right, as it faces the thing (z up)
  const right: [number, number] = [into[1], -into[0]];
  const side =
    cheek === 'left' ? 1 : cheek === 'right' ? -1 : cheek === 'either' ? (right[1] < 0 ? 1 : -1) : 0;
  const a = (side * CHEEK_TURN_DEG * Math.PI) / 180;
  const dir = [
    Math.cos(a) * into[0] + Math.sin(a) * right[0],
    Math.cos(a) * into[1] + Math.sin(a) * right[1],
  ];
  const d = Math.max(0.5, far);
  return doc.addObject({
    type: 'EMPTY',
    name: `Look point: ${doc.getObject(id)?.name ?? id}, hugged`,
    location: [sub.eyes[0] + dir[0]! * d, sub.eyes[1] + dir[1]! * d, sub.eyes[2]],
    custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: key },
  });
}

/**
 * How far round from where an actor faces (degrees) a look behind it that it does not turn to goes: over the
 * shoulder, its head and neck turned about as far as they go (characters/attach.ts LOOK_LIMIT).
 */
const SHOULDER_LOOK_DEG = 90;
/** How near straight behind (degrees) a look's target stands for the look to go over the audience's shoulder. */
const STRAIGHT_BEHIND_DEG = 3;

/**
 * Where a look behind an actor that does not turn round to it goes (a hugger's back at the one it hugged for, a
 * walker's, a glance): an empty SHOULDER_LOOK_DEG round from where the actor whose world matrix is `m` faces, on
 * the side its target `at` stands (one straight behind, STRAIGHT_BEHIND_DEG: the audience's side, editor −y), as
 * far off as the target and at its height, made once per look (`key`) and beat. The head tracking the target
 * itself, behind, turns the shortest way round, about whatever axis that is: the hiking film's round 30, C2·S2,
 * Sammy leaned into the trunk he hugs and looking back at Rosie 172° round, his head dipped toward the bark
 * and turned 11° ("in the end frame the head is still turned into the trunk"). Null when the actor or its
 * facing cannot be read.
 */
function shoulderLookPoint(
  doc: SceneDoc,
  actorId: string,
  m: ArrayLike<number>,
  at: Vec3,
  key: string,
  frame: number,
): string | null {
  const me = new DeskScene(doc, { physics: false }).subject(actorId, frame);
  const fx = -m[4]!;
  const fy = -m[5]!;
  const f = Math.hypot(fx, fy);
  if (!me || f < 1e-6) return null;
  const dx = at[0] - me.eyes[0];
  const dy = at[1] - me.eyes[1];
  const d = Math.max(0.5, Math.hypot(dx, dy));
  const turned = (deg: number): Vec3 => {
    const a = (deg * Math.PI) / 180;
    return [
      me.eyes[0] + ((fx * Math.cos(a) - fy * Math.sin(a)) / f) * d,
      me.eyes[1] + ((fx * Math.sin(a) + fy * Math.cos(a)) / f) * d,
      at[2],
    ];
  };
  // its left is round counter-clockwise from above (+z); straight behind, the side toward the audience
  const left = turned(SHOULDER_LOOK_DEG);
  const right = turned(-SHOULDER_LOOK_DEG);
  const side = (fx * dy - fy * dx) / (f * Math.max(1e-6, Math.hypot(dx, dy)));
  const p =
    Math.abs(side) < Math.sin((STRAIGHT_BEHIND_DEG * Math.PI) / 180)
      ? left[1] <= right[1]
        ? left
        : right
      : side > 0
        ? left
        : right;
  const id = `${key}~shoulder~${actorId}@${frame}`;
  const made = doc
    .listObjects()
    .find((x) => x.custom_props?.[DESK_PROPS.role] === 'look' && x.custom_props?.[LOOK_OF] === id);
  if (made) return made.id;
  // how far round from where it faces its target stands (turnShoulderLooksToLens)
  const round = (Math.atan2(fx * dy - fy * dx, fx * dx + fy * dy) * 180) / Math.PI;
  return doc.addObject({
    type: 'EMPTY',
    name: `Look point: ${doc.getObject(actorId)?.name ?? actorId}, over the shoulder`,
    location: p,
    custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: id, [LOOK_ROUND]: Math.round(round * 10) / 10 },
  });
}

/**
 * How near straight behind one of the cast (degrees) the one it looks back at over its shoulder stands for the look to
 * go round either shoulder: there, over the one its shot's camera sees (turnShoulderLooksToLens).
 */
export const BEHIND_EITHER_WAY_DEG = 30;

/**
 * How far round from where it faces (degrees) a look back over the shoulder at one nearly straight behind may go
 * past its camera's lens (turnShoulderLooksToLens): a person's neck turning half the way, its head its limit's 80°
 * (characters/attach.ts), the face kept up.
 */
const SHOULDER_REACH_DEG = 125;

/**
 * Puts back the looks over the shoulder (shoulderLookPoint) once the cast's contacts have moved them and the cameras
 * are solved: in each of `shots` not framed over a shoulder, a look of one of its cast keyed in its frames (or its
 * pre-roll) goes SHOULDER_LOOK_DEG round from where the looker faces, from its eyes there, on the side it went, as
 * far off and as high: made where it stood before a hug or a trip stepped it in to what it holds, the point stood
 * further round from where it ends (the hiking film's round 54: a hug stepped to its post looking back 114° round;
 * C2·S2, Sammy's trip 0.39 m to the pine, 130°). One at one within BEHIND_EITHER_WAY_DEG of straight behind goes
 * round the shoulder the shot's camera sees, either way round being about as near and only that side showing the
 * face (round 43's C2·S2: Sammy, pitched into the trunk with the camera 92° to his right, looked back at Rosie 167°
 * round over his left shoulder, the back of his head to the lens: "the 90-degree head turn never happens"):
 * SHOULDER_LOOK_DEG round, or, where that would bring the face within CAMERA_LOOK_DEG of the lens, CAMERA_LOOK_DEG
 * past the lens toward where the one looked at stands, within SHOULDER_REACH_DEG, else as far short of it (round
 * 54's C2·S2: stopped short of a lens 93° to his right, his face would have turned frame right, away from Rosie).
 * Returns the shots whose looks moved.
 */
export function turnShoulderLooksToLens(
  doc: SceneDoc,
  shots: readonly ShotData[],
  worded: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): string[] {
  const out = new Set<string>();
  const looks = doc.listObjects().filter((o) => o.custom_props?.[DESK_PROPS.role] === 'look');
  for (const s of shots) {
    if (s.framing === 'over_shoulder' || !s.camera) continue;
    const scene = new DeskScene(doc, { physics: false });
    for (const o of looks) {
      const key = String(o.custom_props?.[LOOK_OF] ?? '').match(/~shoulder~(.+)@(\d+)$/);
      const round = Number(o.custom_props?.[LOOK_ROUND]);
      if (!key || !Number.isFinite(round)) continue;
      const id = key[1]!;
      const frame = Number(key[2]);
      if (!s.subjects.includes(id) || frame < s.frame_start - s.pre_roll || frame > s.frame_end) continue;
      const at = Math.min(s.frame_end, Math.max(s.frame_start, frame));
      const sub = scene.subject(id, at);
      const cam = scene.camera(s.camera, at);
      const f = sub ? Math.hypot(sub.facing[0], sub.facing[1]) : 0;
      if (!sub || sub.hidden || !cam || f < 1e-6) continue;
      const [fx, fy] = [sub.facing[0] / f, sub.facing[1] / f];
      // how far round from where it faces (degrees, counter-clockwise from above: its left)
      const bearing = (x: number, y: number) =>
        (Math.atan2(fx * y - fy * x, fx * x + fy * y) * 180) / Math.PI;
      const lens = bearing(cam.position[0] - sub.eyes[0], cam.position[1] - sub.eyes[1]);
      const [dx, dy] = [o.location[0] - sub.eyes[0], o.location[1] - sub.eyes[1]];
      const now = bearing(dx, dy);
      // nearly straight behind, or kept over the shoulder by its shot's words, which tell what the camera shows
      const behind =
        (180 - Math.abs(round) <= BEHIND_EITHER_WAY_DEG || !!worded.get(s.id)?.has(id)) &&
        Math.abs(lens) >= 1;
      const side = behind ? Math.sign(lens) : Math.sign(now) || 1;
      const past = Math.abs(lens) + CAMERA_LOOK_DEG;
      // SHOULDER_LOOK_DEG round would bring the face within CAMERA_LOOK_DEG of a lens on its side: past the lens toward
      // the one looked at, within SHOULDER_REACH_DEG, else short of it, wherever that one stands (one 120° round with
      // the lens 93° round on its side looked 3° off it)
      const nearLens =
        Math.sign(lens) === side && Math.abs(SHOULDER_LOOK_DEG - Math.abs(lens)) < CAMERA_LOOK_DEG;
      const by = !nearLens
        ? SHOULDER_LOOK_DEG
        : past <= SHOULDER_REACH_DEG
          ? past
          : Math.abs(lens) - CAMERA_LOOK_DEG;
      const want = side * by;
      if (Math.abs(want - now) < 1) continue;
      const a = (want * Math.PI) / 180;
      const d = Math.hypot(dx, dy);
      doc.updateObject(o.id, {
        location: [
          sub.eyes[0] + (fx * Math.cos(a) - fy * Math.sin(a)) * d,
          sub.eyes[1] + (fx * Math.sin(a) + fy * Math.cos(a)) * d,
          o.location[2],
        ],
      });
      out.add(s.id);
    }
  }
  return [...out];
}

/**
 * Where a look at `id` at `frame` aims: another of the cast's eyes (where one put away was last seen: `seen`), a
 * thing's look point (lookPoint).
 */
function lookedAt(doc: SceneDoc, id: string, frame: number, seen: Seen | null): Vec3 {
  if (seen) return seen.eyes;
  const s = isActorObject(doc, id) ? new DeskScene(doc, { physics: false }).subject(id, frame) : null;
  if (s) return s.eyes;
  const m = new FrameState(doc, frame).world(lookPoint(doc, id, frame));
  return m ? [m[12]!, m[13]!, m[14]!] : [0, 0, 0];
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

/** How far round from the other's eyes toward the audience one of a pair opened to it looks (degrees). */
export const OPEN_LOOK_DEG = 40;

/**
 * What a look at the other of a pair opened to the audience tracks (open.ts openedMarks): a point OPEN_LOOK_DEG
 * round from the other's eyes toward the audience (rideo's heading 0, the editor's −Y) about the looker's eyes,
 * at the other's eye height, so the face turns as the body did, three-quarters to a camera from the audience's
 * side, not back to a profile (the hiking film's round 24, C3·S8: the bodies opened, the heads on each other,
 * "both figures are near-profile facing each other rather than three-quarter open to camera"): an empty made
 * once per looker, other and frame; null when either is not where it can be measured.
 */
function openLookPoint(doc: SceneDoc, actorId: string, otherId: string, frame: number): string | null {
  const scene = new DeskScene(doc, { physics: false });
  const me = scene.subject(actorId, frame);
  const other = scene.subject(otherId, frame);
  if (!me || !other || other.hidden) return null;
  const vx = other.eyes[0] - me.eyes[0];
  const vy = other.eyes[1] - me.eyes[1];
  if (Math.hypot(vx, vy) < 1e-6) return null;
  const turned = (deg: number): Vec3 => {
    const a = (deg * Math.PI) / 180;
    return [
      me.eyes[0] + vx * Math.cos(a) - vy * Math.sin(a),
      me.eyes[1] + vx * Math.sin(a) + vy * Math.cos(a),
      other.eyes[2],
    ];
  };
  // the way round that comes toward the audience (−Y)
  const [p, q] = [turned(OPEN_LOOK_DEG), turned(-OPEN_LOOK_DEG)];
  const at = p[1] <= q[1] ? p : q;
  const key = `${otherId}~open~${actorId}@${frame}`;
  const made = doc
    .listObjects()
    .find((x) => x.custom_props?.[DESK_PROPS.role] === 'look' && x.custom_props?.[LOOK_OF] === key);
  if (made) return made.id;
  return doc.addObject({
    type: 'EMPTY',
    name: `Look point: ${doc.getObject(otherId)?.name ?? otherId}, opened`,
    location: at,
    custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: key },
  });
}

/** How far round (degrees) from the near one's head, about the far one's eyes, an over-the-shoulder's far look goes. */
export const SHOULDER_CHEAT_DEG = 25;

/**
 * Cheats the eyelines of a host's over-the-shoulder shots off the lens, once their cameras are solved: in each of
 * `shots` framed over the shoulder with two of the cast, the far one's look at the near one's head (the one nearer
 * the camera) moves, over the shot's frames, to a point beside that head SHOULDER_CHEAT_DEG round about the far
 * one's eyes, on the side away from the camera (characters/attach.ts redirectLook), so the far face turns
 * three-quarters past the near shoulder rather than into the lens (the hiking film's round 26: "Sammy looks
 * straight down the lens", "Rosie addresses the lens, not Sammy's near eye"; behind the near shoulder the camera
 * stands only about 14° off that eyeline). An empty made once per pair and shot. Returns the shots cheated.
 */
export function cheatShoulderLooks(doc: SceneDoc, shots: readonly ShotData[]): string[] {
  const out: string[] = [];
  for (const s of shots) {
    if (s.framing !== 'over_shoulder' || !s.camera) continue;
    const scene = new DeskScene(doc, { physics: false });
    const mid = Math.round((s.frame_start + s.frame_end) / 2);
    const cam = scene.camera(s.camera, mid);
    const cast = s.subjects
      .filter((id) => scene.isActor(id))
      .map((id) => ({ id, sub: scene.subject(id, mid) }))
      .filter((x) => x.sub && !x.sub.hidden);
    if (!cam || cast.length < 2) continue;
    const off = (p: Readonly<Vec3>) => Math.hypot(p[0] - cam.position[0], p[1] - cam.position[1]);
    const [near, far] = cast.slice(0, 2).sort((x, y) => off(x.sub!.chest) - off(y.sub!.chest));
    const m = new FrameState(doc, mid).boneMatrix(near!.id, 'head')?.matrix;
    if (!m) continue;
    const head: Vec3 = [m[12]!, m[13]!, m[14]!];
    const eyes = far!.sub!.eyes;
    const dx = head[0] - eyes[0];
    const dy = head[1] - eyes[1];
    const d = Math.hypot(dx, dy);
    if (d < 0.2) continue;
    // across the eyeline, away from the camera
    let [lx, ly] = [-dy / d, dx / d];
    if ((cam.position[0] - head[0]) * lx + (cam.position[1] - head[1]) * ly > 0) [lx, ly] = [-lx, -ly];
    const by = Math.tan((SHOULDER_CHEAT_DEG * Math.PI) / 180) * d;
    const key = `${near!.id}~ots~${far!.id}@${s.id}`;
    const made = doc
      .listObjects()
      .find((x) => x.custom_props?.[DESK_PROPS.role] === 'look' && x.custom_props?.[LOOK_OF] === key);
    const point =
      made?.id ??
      doc.addObject({
        type: 'EMPTY',
        name: `Look point: ${doc.getObject(near!.id)?.name ?? near!.id}, cheated off the lens`,
        location: [head[0] + lx * by, head[1] + ly * by, head[2]],
        custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: key },
      });
    if (
      redirectLook(doc, far!.id, { target: near!.id, subtarget: 'head' }, point, s.frame_start, s.frame_end)
    )
      out.push(s.id);
    else if (!made) doc.removeObject(point);
  }
  return out;
}

/**
 * How far off the lens (degrees) a face its shot's words open to the camera looks at most (openLooksToCamera): a
 * three-quarter, both eyes seen, as the review's model reads one, the body left on its side for the plan. The hiking
 * film's round 42, C3·S6: Rosie's face opened to 41°, "her head is in near-profile"; asked only which way each face
 * points at the review's size, the model read half the faces at 40° as profiles and none at 25°.
 */
export const CAMERA_LOOK_DEG = 25;
/** How far off the lens (degrees) a look may be for its face to open: further round, the face is turned away. */
const CAMERA_LOOK_MOST_DEG = 110;
/**
 * How far from where its body faces (degrees) a face its words open to the camera may be turned to open, past
 * CAMERA_LOOK_MOST_DEG: a body in profile on the look's side opens its face to the lens over its shoulder, a turn the
 * neck makes (the hiking film's round 44, C3·S4: Sammy side-on, his look at the stream 126° off the lens, "Sammy in
 * pure profile … face closed to camera").
 */
const OPEN_NECK_DEG = 70;
/**
 * How near the lens (degrees) a look in a shot whose words open the faces to the camera may turn a face before it is
 * turned out of it, to CAMERA_LOOK_DEG toward the side the body faces: eyes into the lens are no three-quarter (the
 * hiking film's round 44, C3·S5: Sammy's look at Rosie off-screen 5° off the lens).
 */
const LENS_NEAR_DEG = 10;
/**
 * How far below the lens (degrees, from the eyes) a face its shot's words open to the camera looks at most: lowered
 * further under a camera above it, the face turns its crown to the lens (the hiking film's round 35, C3·S4 and S5:
 * Sammy, "head lowered" to the stream 45° below his eyes under a camera 35° to 46° above them, his face 87° to 98° off
 * the lens, "we read the top and back of his head"; round 44's, lowered 45° below the lens, turned no nearer it than
 * 41° to 44°, the head's turn limited as far down, "a closed profile"). Never raised above level for it.
 */
export const FACE_BELOW_LENS_DEG = 30;
/**
 * How far off the lens (degrees) the face of one who looks at another of the cast in its shot looks at most where the
 * shot's words open the faces to the camera (openLooksToCamera): one of a pair opened to the audience (open.ts
 * openedMarks), opened by the pair's turn, its face 45° to 50° off a lens square to them, read as a profile (the
 * hiking film's rounds 32 and 33, C3·S8: "both heads are in profile (eye bands pointing at each other), not
 * three-quarter open to camera"); one who walks up to the other, never opened, in profile at the end (round 33's
 * C3·S7: "both figures are in near-profile facing each other"). The bodies stay as they were, on their sides for the
 * plan. Opened to 33° in round 42's C3·S8, still "both faces are in profile toward each other": asked only which way
 * each face points at the review's size, the review's model read a quarter of the faces at 32° as profiles, none at 20°
 * (some at 10° as frontal).
 */
export const OPENED_FACE_DEG = 20;

/** A look a host's shot's words send off to a side of its frame at one of the cast it does not show (sideEyelines). */
export interface SidedLook {
  shot: ShotData;
  /** The looker's actor id. */
  looker: string;
  /** The actor id of the one it looks at. */
  target: string;
  side: 'left' | 'right';
}

/**
 * Turns each of `looks` (a look a host's shot's words send off a side of its frame at one of the cast the shot does not
 * show: words.ts eyelineSideOf, "eyes off frame right after Sammy") to that side, once its camera is solved: each look of
 * its looker at that one (where it was last seen) whose point stands on the other side of the looker's head across the
 * frame (its camera's right, the middle of the look) is looked at, over the shot, mirrored across the camera's view
 * through the head: as far off, as deep and as high, on the words' side (the hiking film's round 48, C1·S6: Rosie, "eyes
 * off frame right after Sammy", looking at where Sammy's walk ended, on her left: "Rosie turns the wrong way"). One shown
 * in the shot is looked at where it stands. An empty made once per look and shot. Returns the shots turned.
 */
export function sideEyelines(doc: SceneDoc, looks: readonly SidedLook[]): string[] {
  const out = new Set<string>();
  for (const { shot: s, looker, target, side } of looks) {
    if (!s.camera) continue;
    const scene = new DeskScene(doc, { physics: false });
    if (s.subjects.includes(target)) continue;
    for (const look of looksOver(doc, looker, s.frame_start, s.frame_end)) {
      // a look at that one: its look point's (its key starts with that one's id), or that one itself
      const of = String(doc.getObject(look.target)?.custom_props?.[LOOK_OF] ?? look.target).split(/[~@]/)[0]!;
      if (of !== target) continue;
      const at = Math.round((look.from + look.to) / 2);
      if (scene.subject(looker, at)?.hidden) continue;
      const cam = scene.camera(s.camera, at);
      const fs = new FrameState(doc, at);
      const m = fs.boneMatrix(looker, 'head')?.matrix;
      const t = look.subtarget ? fs.boneMatrix(look.target, look.subtarget)?.matrix : fs.world(look.target);
      if (!cam || !m || !t) continue;
      const n = Math.hypot(cam.right[0], cam.right[1]);
      if (n < 0.2) continue;
      const right = [cam.right[0] / n, cam.right[1] / n] as const;
      const across = (t[12]! - m[12]!) * right[0] + (t[13]! - m[13]!) * right[1];
      if (Math.abs(across) < SIDE_LOOK_M || Math.sign(across) === (side === 'right' ? 1 : -1)) continue;
      const key = `${target}~side~${looker}@${s.id}~${look.target}`;
      const made = doc
        .listObjects()
        .find((x) => x.custom_props?.[DESK_PROPS.role] === 'look' && x.custom_props?.[LOOK_OF] === key);
      const point =
        made?.id ??
        doc.addObject({
          type: 'EMPTY',
          name: `Look point: ${doc.getObject(target)?.name ?? target}, off frame ${side}`,
          location: [t[12]! - 2 * across * right[0], t[13]! - 2 * across * right[1], t[14]!],
          custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: key },
        });
      const from = { target: look.target, ...(look.subtarget ? { subtarget: look.subtarget } : {}) };
      if (redirectLook(doc, looker, from, point, s.frame_start, s.frame_end)) out.add(s.id);
      else if (!made) doc.removeObject(point);
    }
  }
  return [...out];
}

/** How far (m) across the frame from the looker's head a look's point stands for sideEyelines to say which side it is on. */
const SIDE_LOOK_M = 0.05;

/**
 * Opens the faces of a host's shots to their cameras, once those are solved: in each of `shots` (whose words open
 * the faces to the camera: words.ts opensToCamera) not framed over a shoulder, each of its cast whose look at a
 * thing, or at one out of the shot, turns its face more than CAMERA_LOOK_DEG (and at most CAMERA_LOOK_MOST_DEG, or
 * further where its body faces within THREE_QUARTER_MOST_DEG of the lens on the look's side: round 36's C3·S3,
 * Rosie's look back at Sammy 128° off the lens, "her back three-quarter to the lens") off the lens looks, over the
 * shot's frames, at a point turned round its head toward the lens to CAMERA_LOOK_DEG, as far
 * off and as high as what it looks at (a lowered head stays lowered; characters/attach.ts redirectLook). A look at a
 * thing it frames keeps its eyeline; one at another of the cast in the shot opens further, to OPENED_FACE_DEG off the
 * lens (one of a pair opened to the audience: its opened look point, beats.ts openLookPoint, moved round). The hiking
 * film's round 31, C3·S2: "his FACE rotated three-quarter open to camera so both eyes read", his look at the
 * stream 62° off the lens, "three-quarter AWAY, not open to camera". Under a camera above, any of its looks, at a
 * thing it frames too, looks no further below the lens than FACE_BELOW_LENS_DEG (never above level for that): its
 * point raised, as far off and on the same bearing. An empty made once per look and shot. Returns the shots opened.
 */
export function openLooksToCamera(doc: SceneDoc, shots: readonly ShotData[]): string[] {
  const out = new Set<string>();
  for (const s of shots) {
    if (s.framing === 'over_shoulder' || !s.camera) continue;
    const scene = new DeskScene(doc, { physics: false });
    const cast = s.subjects.filter((id) => scene.isActor(id));
    for (const id of cast)
      for (const look of looksOver(doc, id, s.frame_start, s.frame_end)) {
        const at = Math.round((look.from + look.to) / 2);
        // what the look stands for: a look point's thing (its key starts with that thing's id)
        const of = String(doc.getObject(look.target)?.custom_props?.[LOOK_OF] ?? look.target).split(
          /[~@]/,
        )[0]!;
        // a thing it frames: an eyeline the picture shows; another of the cast in the shot (a pair's opened to the
        // audience: beats.ts openLookPoint), opened further, to OPENED_FACE_DEG
        const seen = (x: string) => s.subjects.includes(x) && !scene.subject(x, at)?.hidden;
        const pair = String(doc.getObject(look.target)?.custom_props?.[LOOK_OF] ?? '').includes('~open~');
        const cast = pair || (scene.isActor(of) && seen(of));
        const framed = !cast && (seen(of) || seen(look.target));
        if (scene.subject(id, at)?.hidden) continue;
        const most = cast ? OPENED_FACE_DEG : CAMERA_LOOK_DEG;
        const cam = scene.camera(s.camera, at);
        const fs = new FrameState(doc, at);
        const m = fs.boneMatrix(id, 'head')?.matrix;
        const t = look.subtarget ? fs.boneMatrix(look.target, look.subtarget)?.matrix : fs.world(look.target);
        if (!cam || !m || !t) continue;
        const head: Vec3 = [m[12]!, m[13]!, m[14]!];
        const d = Math.hypot(t[12]! - head[0], t[13]! - head[1]);
        if (d < 0.2) continue;
        const lens = Math.atan2(cam.position[1] - head[1], cam.position[0] - head[0]);
        const toward = Math.atan2(t[13]! - head[1], t[12]! - head[0]);
        const off = ((((toward - lens) * 180) / Math.PI + 540) % 360) - 180;
        // round toward the lens (a thing it frames keeps its eyeline), and no further below it than FACE_BELOW_LENS_DEG
        // under a camera above, though never above level for that
        // past CAMERA_LOOK_MOST_DEG, only with a body turned three-quarters to the lens on the look's side (faceThreeQuarters):
        // the face opens with it, not back over its shoulder
        const body = scene.subject(id, at);
        const bodyOff = body
          ? ((((Math.atan2(body.facing[1], body.facing[0]) - lens) * 180) / Math.PI + 540) % 360) - 180
          : 180;
        const withBody = Math.sign(bodyOff) === Math.sign(off) && Math.abs(bodyOff) <= THREE_QUARTER_MOST_DEG;
        // or a body in profile on the look's side, the face opened over its shoulder (OPEN_NECK_DEG)
        const neck = Math.sign(bodyOff) === Math.sign(off) && Math.abs(bodyOff) - most <= OPEN_NECK_DEG;
        // or one into the lens (LENS_NEAR_DEG), turned out of it to the side the body faces
        const near = !framed && Math.abs(off) < LENS_NEAR_DEG && Math.abs(bodyOff) > LENS_NEAR_DEG;
        const opens =
          (!framed && Math.abs(off) > most && (Math.abs(off) <= CAMERA_LOOK_MOST_DEG || withBody || neck)) ||
          near;
        const side = near ? Math.sign(bodyOff) : Math.sign(off);
        const turned = opens ? lens + (side * most * Math.PI) / 180 : toward;
        const above = Math.atan2(
          cam.position[2] - head[2],
          Math.hypot(cam.position[0] - head[0], cam.position[1] - head[1]),
        );
        const least = Math.min(0, above - (FACE_BELOW_LENS_DEG * Math.PI) / 180);
        const lifts = Math.atan2(t[14]! - head[2], d) < least;
        if (!opens && !lifts) continue;
        const z = lifts ? head[2] + Math.tan(least) * d : t[14]!;
        // a pair's opened look point is this look's own (one per looker and beat): moved round, as keepOpenedOffLens
        // turns it with the body
        if (pair) {
          doc.updateObject(look.target, {
            location: [head[0] + Math.cos(turned) * d, head[1] + Math.sin(turned) * d, z],
          });
          out.add(s.id);
          continue;
        }
        const key = `${of}~camera~${id}@${s.id}~${look.target}`;
        const made = doc
          .listObjects()
          .find((x) => x.custom_props?.[DESK_PROPS.role] === 'look' && x.custom_props?.[LOOK_OF] === key);
        const point =
          made?.id ??
          doc.addObject({
            type: 'EMPTY',
            name: `Look point: ${doc.getObject(id)?.name ?? id}, opened to the camera`,
            location: [head[0] + Math.cos(turned) * d, head[1] + Math.sin(turned) * d, z],
            custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: key },
          });
        const from = { target: look.target, ...(look.subtarget ? { subtarget: look.subtarget } : {}) };
        if (redirectLook(doc, id, from, point, s.frame_start, s.frame_end)) out.add(s.id);
        else if (!made) doc.removeObject(point);
      }
  }
  return [...out];
}

/**
 * Keeps three-quarters off the lens the looks of a host's shots whose words keep the faces off it (words.ts
 * lensRefused: "never frontal and never to lens"), once the cameras are solved: in each of `shots` not framed over a
 * shoulder, each look of one of its cast at one of the cast it does not show (where that one was last seen; not one
 * over the shoulder, which turnShoulderLooksToLens turns) that turns the face nearer the lens than OPENED_LENS_MIN_DEG
 * looks, over the shot's frames, at a point turned round its head to OPENED_LENS_DEG off the lens on the side it was
 * on (the side the body faces, for one within LENS_NEAR_DEG of it), as far off and as high (the hiking film's round
 * 67, C1·S6: Rosie alone in profile, looking at Sammy off frame left 25° off the lens, "her chest and muzzle have
 * swung toward camera, so the palm-up 'slow down' is played to the lens"). An empty made once per look and shot.
 * Returns the shots whose looks moved (stage.ts reaches their reaches again).
 */
export function keepLooksOffLens(doc: SceneDoc, shots: readonly ShotData[]): string[] {
  const out = new Set<string>();
  for (const s of shots) {
    if (s.framing === 'over_shoulder' || !s.camera) continue;
    const scene = new DeskScene(doc, { physics: false });
    for (const id of s.subjects.filter((x) => scene.isActor(x)))
      for (const look of looksOver(doc, id, s.frame_start, s.frame_end)) {
        const key = String(doc.getObject(look.target)?.custom_props?.[LOOK_OF] ?? look.target);
        const of = key.split(/[~@]/)[0]!;
        // one of the cast the shot does not show, not looked at over the shoulder
        if (!scene.isActor(of) || s.subjects.includes(of) || key.includes('~shoulder~')) continue;
        const at = Math.round((look.from + look.to) / 2);
        const body = scene.subject(id, at);
        if (!body || body.hidden) continue;
        const cam = scene.camera(s.camera, at);
        const fs = new FrameState(doc, at);
        const m = fs.boneMatrix(id, 'head')?.matrix;
        const t = look.subtarget ? fs.boneMatrix(look.target, look.subtarget)?.matrix : fs.world(look.target);
        if (!cam || !m || !t) continue;
        const head: Vec3 = [m[12]!, m[13]!, m[14]!];
        const d = Math.hypot(t[12]! - head[0], t[13]! - head[1]);
        if (d < 0.2) continue;
        const lens = Math.atan2(cam.position[1] - head[1], cam.position[0] - head[0]);
        const deg = (a: number) => ((((a - lens) * 180) / Math.PI + 540) % 360) - 180;
        const off = deg(Math.atan2(t[13]! - head[1], t[12]! - head[0]));
        if (Math.abs(off) >= OPENED_LENS_MIN_DEG) continue;
        const side =
          Math.abs(off) < LENS_NEAR_DEG
            ? Math.sign(deg(Math.atan2(body.facing[1], body.facing[0]))) || 1
            : Math.sign(off);
        const turned = lens + (side * OPENED_LENS_DEG * Math.PI) / 180;
        const made = `${of}~offlens~${id}@${s.id}~${look.target}`;
        const was = doc
          .listObjects()
          .find((x) => x.custom_props?.[DESK_PROPS.role] === 'look' && x.custom_props?.[LOOK_OF] === made);
        const point =
          was?.id ??
          doc.addObject({
            type: 'EMPTY',
            name: `Look point: ${doc.getObject(of)?.name ?? of}, off the lens`,
            location: [head[0] + Math.cos(turned) * d, head[1] + Math.sin(turned) * d, t[14]!],
            custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: made },
          });
        const from = { target: look.target, ...(look.subtarget ? { subtarget: look.subtarget } : {}) };
        if (redirectLook(doc, id, from, point, s.frame_start, s.frame_end)) out.add(s.id);
        else if (!was) doc.removeObject(point);
      }
  }
  return [...out];
}

/** How near its shot's lens (degrees) a face opened to the audience may come: nearer reads front-on (plan.ts 35°). */
const OPENED_LENS_MIN_DEG = 35;
/** How far off its shot's lens (degrees) an opened face too near it turns back to: a three-quarter on its side. */
export const OPENED_LENS_DEG = 40;
/** Poses whose hands hold or reach for something: a body turned under them would leave their hands behind. */
const HANDS_POSES: ReadonlySet<string> = new Set(['reach', 'offer_hand']);

/**
 * Turns back toward each other the members of a host's pairs opened to the audience (open.ts openedMarks) that the
 * opening brought nearer their shot's lens than OPENED_LENS_MIN_DEG, once the cameras are solved: in each of `shots`
 * not framed over a shoulder, each opened member of the pair whose hands reach for nothing there (HANDS_POSES) and
 * whose body faces that near the lens at the shot's first frame turns, over the whole shot, back toward the heading
 * blocking `b` (as blocked, before the opening) gave it, until it faces OPENED_LENS_DEG off the lens on that side, no
 * further than that heading: its body's keys and its opened looks at the other (openLookPoint) alike. The opening
 * turns toward the audience, and a camera off to one side looks straight at one of the two (the hiking film's round
 * 32, C3·S1: Rosie, blocked 36° off a wide's lens looking at Sammy, opened 40° to 5° off it, "Rosie faces camera
 * rather than back over her shoulder at Sammy, so no eyeline connects the two figures"). An opened look of either still
 * nearer the lens than OPENED_LENS_MIN_DEG then (its face opened OPEN_LOOK_DEG, further than its body), turned or not,
 * turns back to OPENED_LENS_DEG off it toward the other, no further round than the other's eyes (round 62's C1·S2:
 * Rosie's body turned back 40° off the lens, her look at Sammy left 25° off it, "Rosie faces the lens"). `actors`: the
 * actor of each cast id. Returns the shots turned back.
 */
export function keepOpenedOffLens(
  doc: SceneDoc,
  b: BriefBlocking,
  opened: ReadonlyMap<string, ReadonlySet<string>>,
  shots: readonly ShotData[],
  actors: ReadonlyMap<string, string>,
): string[] {
  const out = new Set<string>();
  // rideo headings (degrees: 0 faces the audience, 90 faces +x) of an editor direction, and the turn from one to another
  const headingOf = (x: number, y: number) => (Math.atan2(x, -y) * 180) / Math.PI;
  const turnTo = (a: number, c: number) => ((((c - a) % 360) + 540) % 360) - 180;
  for (const s of shots) {
    const rideo = s.external?.shot;
    const open = rideo ? opened.get(rideo) : undefined;
    const marks = rideo ? b.shots[rideo] : undefined;
    if (!open || !marks || !s.camera || s.framing === 'over_shoulder') continue;
    for (const castId of open) {
      const id = actors.get(castId);
      const m = marks[castId];
      if (!id || !m || HANDS_POSES.has(m.pose) || m.beats.some((x) => x.pose && HANDS_POSES.has(x.pose)))
        continue;
      const scene = new DeskScene(doc, { physics: false });
      const sub = scene.subject(id, s.frame_start);
      const cam = scene.camera(s.camera, s.frame_start);
      if (!sub || sub.hidden || !cam) continue;
      const heading = headingOf(sub.facing[0], sub.facing[1]);
      const lens = headingOf(cam.position[0] - sub.eyes[0], cam.position[1] - sub.eyes[1]);
      // back toward the blocked heading's side of the lens, to OPENED_LENS_DEG off it, no further than that heading
      let rad = 0;
      if (Math.abs(turnTo(lens, heading)) < OPENED_LENS_MIN_DEG) {
        const side = Math.sign(turnTo(lens, m.facingDeg)) || 1;
        const back = turnTo(heading, m.facingDeg);
        const want = turnTo(heading, lens + side * OPENED_LENS_DEG);
        const by = Math.sign(want) * Math.min(Math.abs(want), Math.abs(back));
        if (Math.sign(want) === Math.sign(back) && Math.abs(by) >= 1) {
          rad = (by * Math.PI) / 180;
          turnBodyOver(doc, id, s, rad);
          out.add(s.id);
        }
      }
      const from = s.frame_start - s.pre_roll;
      // its opened looks at the other over the shot: their points turned as far round its eyes; and one that looks
      // nearer the lens than OPENED_LENS_MIN_DEG then (a face opened further than its body) turned back to
      // OPENED_LENS_DEG off it, toward the other, no further round than the other's eyes (round 62's C1·S2: Rosie's
      // body turned back 40° off the lens, her look at Sammy, opened 15° more, 25° off it: "Rosie faces the lens")
      for (const o of doc.listObjects()) {
        const key = String(o.custom_props?.[LOOK_OF] ?? '');
        const at = key.match(new RegExp(`^(.+)~open~${id}@(\\d+)$`));
        if (o.custom_props?.[DESK_PROPS.role] !== 'look' || !at) continue;
        const f = Number(at[2]);
        if (f < from || f > s.frame_end) continue;
        const eyes = scene.subject(id, f)?.eyes ?? sub.eyes;
        let [dx, dy] = [o.location[0] - eyes[0], o.location[1] - eyes[1]];
        if (rad)
          [dx, dy] = [dx * Math.cos(rad) - dy * Math.sin(rad), dx * Math.sin(rad) + dy * Math.cos(rad)];
        const view = scene.camera(s.camera, Math.max(s.frame_start, f)) ?? cam;
        const lensAt = headingOf(view.position[0] - eyes[0], view.position[1] - eyes[1]);
        const other = scene.subject(at[1]!, f);
        const d = Math.hypot(dx, dy);
        if (other && d > 1e-6 && Math.abs(turnTo(lensAt, headingOf(dx, dy))) < OPENED_LENS_MIN_DEG) {
          const otherAt = headingOf(other.eyes[0] - eyes[0], other.eyes[1] - eyes[1]);
          const off = turnTo(lensAt, otherAt);
          const want =
            Math.abs(off) <= OPENED_LENS_DEG ? otherAt : lensAt + (Math.sign(off) || 1) * OPENED_LENS_DEG;
          const w = (want * Math.PI) / 180;
          [dx, dy] = [Math.sin(w) * d, -Math.cos(w) * d];
        } else if (!rad) continue;
        doc.updateObject(o.id, { location: [eyes[0] + dx, eyes[1] + dy, o.location[2]] });
        out.add(s.id);
      }
    }
  }
  return [...out];
}

/**
 * Turns actor `id`'s body `rad` round (counter-clockwise from above: its heading higher) over shot `s` and its pre-roll:
 * keyed where they start and where the shot ends, then every key between turned.
 */
function turnBodyOver(doc: SceneDoc, id: string, s: ShotData, rad: number): void {
  const from = s.frame_start - s.pre_roll;
  const w = new KeyWriter();
  for (const f of [from, s.frame_end]) {
    const o = new FrameState(doc, f).get<ObjectData>('object', id);
    if (o) w.key(id, 'rotation_euler', 2, f, o.rotation_euler[2]!);
  }
  w.commit(doc);
  const fc = doc.getFCurve(
    fcurveKey({ target_type: 'object', target_id: id, path: 'rotation_euler', index: 2 }),
  );
  if (fc)
    doc.setFCurve({
      ...fc,
      keyframes: fc.keyframes.map((k) =>
        k.frame >= from - 1e-6 && k.frame <= s.frame_end + 1e-6 ? { ...k, value: k.value + rad } : k,
      ),
    });
}

/** How far (m) one's feet go, or (degrees) it turns, over its shot for faceThePlan to leave it to its blocking. */
const PLAN_TURN_WALK_M = 0.3;
const PLAN_TURN_HELD_DEG = 20;
/** Within how far (the cosine of 60°) of where one faces another stands for it to face that one (faceThePlan). */
const PLAN_TURN_FACES_COS = 0.5;
/**
 * How far past side-on to the audience (the cosine of 120° off it) faceThePlan turns one to a side at most: a camera off
 * to one side of the audience's front sees a three-quarter there (the hiking film's round 68, C1·S4: the lens 69° round
 * to Sammy's right, "three-quarters RIGHT toward the pines" 114° off the audience, held at 10° past side-on, left
 * facing the lens: "S4 faces the lens and points across his own body").
 */
const PLAN_TURN_AWAY_COS = Math.cos((60 * Math.PI) / 180);
/**
 * Poses one stands in with its hands free, which faceThePlan turns (not one walking, seated, holding on or hugging):
 * and a crouch or a hop on the spot (the hiking film's round 52, C1·S2: "ONE small weighted hop on the spot", Sammy
 * blocked with his back to the lens, "facing right" asked).
 */
const PLAN_TURN_POSES: ReadonlySet<string> = new Set([
  ...[...OPEN_POSES].filter((x) => !HANDS_POSES.has(x)),
  'crouch',
  'half_crouch',
  'jump',
]);

/**
 * Turns those of a host's shots' planned cast who keep their mark and heading through the shot but face otherwise
 * than its plan through its camera at its first frame to face as planned (checks.ts facingTurns tells a blocking the
 * same turn): on the planned side ('left', 'right') square to the lens where the shot's words ask for a profile
 * (`profiled`, its rideo shot ids: words.ts profileAsked), else THREE_QUARTER_DEG off it, a three-quarter (the hiking
 * film's round 38, C3·S5: "body three-quarter to frame RIGHT … never profile", turned to a dead profile, "the explicit
 * 'never profile' is violated"), and no further round than PLAN_TURN_AWAY_COS past side-on to the audience (round 40's
 * C3·S5, through a camera down the deck from its far end, turned upstream: "we see Sammy's back"); toward it ('camera')
 * or away from
 * it ('away'), over the whole shot, its body's keys alike; kept only where the plan then agrees (plan.ts facingAgrees,
 * by the body or the face). In each of `shots` not framed over a shoulder with every planned one in frame (a camera
 * where the plan's is), each who stands with its hands free (PLAN_TURN_POSES) and is not one of a pair facing each
 * other across the set (open.ts opens those to the audience: acrossTheSet; one behind the other, it opens none, the
 * near one's back to the audience: round 52's C1·S2, Sammy 1.3 m in front of Rosie facing her, "facing right" and
 * Rosie "three-quarters left" asked, "Sammy back to camera, Rosie frontal"; nor a pair one of whom walks). Told the turn, a blocking did not take
 * it through eight rounds (the
 * hiking film's rounds 26 to 33, C1·S5: "Rosie planted ... in TRUE RIGHT profile", her heading between −59° and 26°;
 * round 33: "her chest and both shoulders are square to the lens"). `actors`: the actor of each cast id. Returns the
 * shots turned.
 */
export function faceThePlan(
  doc: SceneDoc,
  b: BriefBlocking,
  shots: readonly ShotData[],
  actors: ReadonlyMap<string, string>,
  profiled: ReadonlySet<string> = new Set(),
): string[] {
  const out = new Set<string>();
  const castOf = new Map([...actors].map(([castId, id]) => [id, castId]));
  const headingOf = (x: number, y: number) => (Math.atan2(x, -y) * 180) / Math.PI;
  const turnTo = (a: number, c: number) => ((((c - a) % 360) + 540) % 360) - 180;
  const unit = (x: number, y: number): [number, number] => {
    const n = Math.hypot(x, y) || 1;
    return [x / n, y / n];
  };
  for (const s of shots) {
    const marks = s.external?.shot ? b.shots[s.external.shot] : undefined;
    if (
      s.external?.source !== 'host' ||
      !marks ||
      !s.camera ||
      !s.layout.length ||
      s.framing === 'over_shoulder'
    )
      continue;
    const scene = new DeskScene(doc, { physics: false });
    const view = scene.camera(s.camera, s.frame_start);
    const seen = view
      ? (layoutView(scene, s, s.frame_start, view, { subjectsOnly: true })?.subjects ?? [])
      : [];
    if (!view || s.layout.some((p) => !seen.find((x) => x.subject === p.subject)?.in_frame)) continue;
    for (const p of s.layout) {
      const castId = castOf.get(p.subject);
      const m = castId ? marks[castId] : undefined;
      const c = seen.find((x) => x.subject === p.subject)!;
      // a reach nobody in the shot offers a hand to take, held out toward what it looks at (reach.ts aimReach), turns
      // too: stage.ts reaches it again from the body turned (the hiking film's round 67, C1·S7: Rosie's palm-up paw
      // held out at Sammy, "Rosie frontal again in S7")
      const taken = Object.entries(marks).some(
        ([id, x]) =>
          id !== castId && (x.pose === 'offer_hand' || x.beats.some((y) => y.pose === 'offer_hand')),
      );
      const turns = (pose: string) => PLAN_TURN_POSES.has(pose) || (pose === 'reach' && !taken);
      if (!m || facingAgrees(p.facing, c) || !turns(m.pose)) continue;
      if (m.beats.some((x) => x.pose && !turns(x.pose))) continue;
      const sub = scene.subject(p.subject, s.frame_start);
      const end = scene.subject(p.subject, s.frame_end);
      if (!sub || !end || sub.hidden) continue;
      // it keeps its mark and its heading (a walk faces its path, a beat's turn its own)
      if (Math.hypot(end.feet[0] - sub.feet[0], end.feet[1] - sub.feet[1]) > PLAN_TURN_WALK_M) continue;
      const now = headingOf(sub.facing[0], sub.facing[1]);
      if (Math.abs(turnTo(now, headingOf(end.facing[0], end.facing[1]))) > PLAN_TURN_HELD_DEG) continue;
      // one of a pair facing each other across the set keeps the pair's eyeline (the desk's y is rideo's z negated)
      const faces = (a: typeof sub, o: typeof sub) => {
        const [dx, dy] = unit(o.feet[0] - a.feet[0], o.feet[1] - a.feet[1]);
        return a.facing[0] * dx + a.facing[1] * dy > PLAN_TURN_FACES_COS;
      };
      // but one who walks faces its path, not the other, and open.ts opens no pair with a walker (the hiking film's
      // round 67, C1·S5: Sammy walking past Rosie toward her side of the frame, "Rosie faces the lens through the walk")
      const walks = (o: typeof sub, id: string) => {
        const e = scene.subject(id, s.frame_end);
        return !!e && Math.hypot(e.feet[0] - o.feet[0], e.feet[1] - o.feet[1]) > PLAN_TURN_WALK_M;
      };
      const paired = s.subjects.some((id) => {
        const o = id !== p.subject && scene.isActor(id) ? scene.subject(id, s.frame_start) : null;
        return (
          !!o &&
          !o.hidden &&
          !walks(o, id) &&
          acrossTheSet(sub.feet[0], -sub.feet[1], o.feet[0], -o.feet[1]) &&
          faces(sub, o) &&
          faces(o, sub)
        );
      });
      if (paired) continue;
      const right = unit(view.right[0], view.right[1]);
      const lens = unit(view.position[0] - sub.feet[0], view.position[1] - sub.feet[1]);
      // a side asked in profile square to the lens, else a three-quarter
      const a = ((profiled.has(s.external.shot ?? '') ? 90 : THREE_QUARTER_DEG) * Math.PI) / 180;
      const side = (k: 1 | -1) => [
        Math.cos(a) * lens[0] + k * Math.sin(a) * right[0],
        Math.cos(a) * lens[1] + k * Math.sin(a) * right[1],
      ];
      const to =
        p.facing === 'right'
          ? side(1)
          : p.facing === 'left'
            ? side(-1)
            : p.facing === 'camera'
              ? lens
              : [-lens[0], -lens[1]];
      // a side no further round than side-on to the audience (rideo 90 or 270): through a camera down a deck from its
      // far end, frame right lies upstream, the back to the audience (the hiking film's round 40, C3·S5: "S5 reverses
      // Sammy's facing and the camera station", "we see Sammy's back")
      const target = headingOf(to[0]!, to[1]!);
      if (
        (p.facing === 'left' || p.facing === 'right') &&
        Math.cos((target * Math.PI) / 180) < -PLAN_TURN_AWAY_COS
      )
        continue;
      const by = turnTo(now, target);
      if (Math.abs(by) < 1) continue;
      const rad = (by * Math.PI) / 180;
      turnBodyOver(doc, p.subject, s, rad);
      // kept where the plan agrees now, by the body or by the face
      const after = new DeskScene(doc, { physics: false });
      const agrees = [false, true].some((faced) => {
        const e = layoutView(after, s, s.frame_start, view, {
          subjectsOnly: true,
          faces: faced,
        })?.subjects.find((x) => x.subject === p.subject);
        return !!e && facingAgrees(p.facing, e);
      });
      if (agrees) out.add(s.id);
      else turnBodyOver(doc, p.subject, s, -rad);
    }
  }
  return [...out];
}

/**
 * Turns the one a host's over-the-shoulder shot looks at past the near one's shoulder to a three-quarter on the side
 * its plan faces it, once the cameras are solved: in each of `shots` framed over a shoulder whose planned far one (a
 * planned subject facing left or right, not away) is in frame at its first frame, keeps its mark until its first
 * turn in the shot (within 0.3 m; its heading within TURN_DONE_DEG) and stands with its hands free until then
 * (PLAN_TURN_POSES), but faces otherwise than planned there, square to the lens: its body turns until that turn,
 * else over the whole shot, to face open.ts THREE_QUARTER_DEG off the lens on the planned side (a beat's later turn
 * kept as blocked: round 35's C2·S4, Sammy facing the lens until he turns to sit at 1.4 s), kept only where the plan
 * then agrees, by the body or by the face; its looks stay on the near one (cheatShoulderLooks cheats them off the
 * lens). Facing the near one, it faces a camera just past the near
 * one's shoulder (the hiking film's round 35, C1·S3: Rosie, blocked facing Sammy 14° off the lens behind his
 * shoulder, asked "three-quarters toward lens-LEFT and Sammy's near eye — never chest to lens": "Her shoulders and
 * hips read chest-to-camera with only the head turned left"). `actors`: the actor of each cast id. Returns the shots
 * turned.
 */
export function faceOverShoulder(
  doc: SceneDoc,
  b: BriefBlocking,
  shots: readonly ShotData[],
  actors: ReadonlyMap<string, string>,
): string[] {
  const out = new Set<string>();
  const castOf = new Map([...actors].map(([castId, id]) => [id, castId]));
  const headingOf = (x: number, y: number) => (Math.atan2(x, -y) * 180) / Math.PI;
  const turnTo = (a: number, c: number) => ((((c - a) % 360) + 540) % 360) - 180;
  const unit = (x: number, y: number): [number, number] => {
    const n = Math.hypot(x, y) || 1;
    return [x / n, y / n];
  };
  const fps = doc.getScene().fps > 0 ? doc.getScene().fps : 24;
  for (const s of shots) {
    const marks = s.external?.shot ? b.shots[s.external.shot] : undefined;
    if (s.external?.source !== 'host' || !marks || !s.camera || s.framing !== 'over_shoulder') continue;
    const scene = new DeskScene(doc, { physics: false });
    const view = scene.camera(s.camera, s.frame_start);
    if (!view) continue;
    const seen = layoutView(scene, s, s.frame_start, view, { subjectsOnly: true })?.subjects ?? [];
    for (const p of s.layout) {
      if (p.facing !== 'left' && p.facing !== 'right') continue;
      const castId = castOf.get(p.subject);
      const m = castId ? marks[castId] : undefined;
      const c = seen.find((x) => x.subject === p.subject);
      if (!m || !c?.in_frame || facingAgrees(p.facing, c) || !PLAN_TURN_POSES.has(m.pose)) continue;
      const sub = scene.subject(p.subject, s.frame_start);
      if (!sub || sub.hidden) continue;
      const now = headingOf(sub.facing[0], sub.facing[1]);
      // to the start of its first turn in the shot (a beat's: kept as blocked), else to its end
      const headingAt = (f: number) => {
        const x = scene.subject(p.subject, f);
        return x ? headingOf(x.facing[0], x.facing[1]) : now;
      };
      let until = s.frame_start;
      while (until < s.frame_end && Math.abs(turnTo(now, headingAt(until + 1))) <= TURN_DONE_DEG) until++;
      const end = scene.subject(p.subject, until);
      if (!end) continue;
      if (
        m.beats.some((x) => x.pose && !PLAN_TURN_POSES.has(x.pose) && s.frame_start + x.atSec * fps <= until)
      )
        continue;
      if (Math.hypot(end.feet[0] - sub.feet[0], end.feet[1] - sub.feet[1]) > PLAN_TURN_WALK_M) continue;
      const lens = unit(view.position[0] - sub.feet[0], view.position[1] - sub.feet[1]);
      // square to the lens only: one turned off it otherwise is left as blocked
      if (sub.facing[0] * lens[0] + sub.facing[1] * lens[1] < Math.cos((OPENED_LENS_MIN_DEG * Math.PI) / 180))
        continue;
      const right = unit(view.right[0], view.right[1]);
      const a = (THREE_QUARTER_DEG * Math.PI) / 180;
      const sign = p.facing === 'right' ? 1 : -1;
      const by = turnTo(
        now,
        headingOf(
          Math.cos(a) * lens[0] + sign * Math.sin(a) * right[0],
          Math.cos(a) * lens[1] + sign * Math.sin(a) * right[1],
        ),
      );
      if (Math.abs(by) < 1) continue;
      const rad = (by * Math.PI) / 180;
      const from = s.frame_start - s.pre_roll;
      turnBodyBetween(doc, p.subject, from, until, rad);
      const after = new DeskScene(doc, { physics: false });
      const agrees = [false, true].some((faced) => {
        const e = layoutView(after, s, s.frame_start, view, {
          subjectsOnly: true,
          faces: faced,
        })?.subjects.find((x) => x.subject === p.subject);
        return !!e && facingAgrees(p.facing, e);
      });
      if (agrees) out.add(s.id);
      else turnBodyBetween(doc, p.subject, from, until, -rad);
    }
  }
  return [...out];
}

/**
 * Turns actor `id`'s body `rad` round (counter-clockwise from above) from frame `from` to frame `to`: keyed where they
 * are, then every key between turned (a turn keyed after `to` turns from where this one leaves the body).
 */
function turnBodyBetween(doc: SceneDoc, id: string, from: number, to: number, rad: number): void {
  const w = new KeyWriter();
  for (const f of [from, to]) {
    const o = new FrameState(doc, f).get<ObjectData>('object', id);
    if (o) w.key(id, 'rotation_euler', 2, f, o.rotation_euler[2]!);
  }
  w.commit(doc);
  const fc = doc.getFCurve(
    fcurveKey({ target_type: 'object', target_id: id, path: 'rotation_euler', index: 2 }),
  );
  if (fc)
    doc.setFCurve({
      ...fc,
      keyframes: fc.keyframes.map((k) =>
        k.frame >= from - 1e-6 && k.frame <= to + 1e-6 ? { ...k, value: k.value + rad } : k,
      ),
    });
}

/**
 * How far off its shot's lens (degrees) one its words turn three-quarters toward a side of the frame may end facing
 * it for faceThreeQuarters to leave it be: further round, the turn reads as a profile, or away.
 */
const THREE_QUARTER_MOST_DEG = 55;
/**
 * How near its shot's lens (degrees) one its words turn three-quarters toward a side of the frame may end facing it
 * for faceThreeQuarters to turn it out: nearer, it reads square to the lens, as the plan reads one facing the camera
 * (plan.ts FACING_TOWARD_DEG; the hiking film's round 62, C2·S6: Sammy, opened to 45° and so 26° off a lens 19° round,
 * left as he was, "Sammy ends facing the lens, not up-trail").
 */
const THREE_QUARTER_LEAST_DEG = FACING_TOWARD_DEG;
/** How near (degrees) one's heading stays to where a turn ends, or to the frame before, to be done turning, or still. */
const TURN_DONE_DEG = 2;
const TURN_STILL_DEG = 0.2;

/**
 * Turns those a host's shots' words turn three-quarters toward a side of the frame (open.ts threeQuarterSides) to a
 * three-quarter through the camera, once the cameras are solved: in each of `shots` not framed over a shoulder, each
 * so turned that ends the shot facing that side of the frame more than THREE_QUARTER_MOST_DEG off the lens, or within
 * THREE_QUARTER_LEAST_DEG of the lens, or facing the other side not away from the lens, its hands free (its last pose
 * not HANDS_POSES: a body turned under them would leave them behind; a hand held on through a later pose is reached
 * again once turned: stage.ts), turns from the start of its last turn in the shot to the cut until it faces open.ts
 * THREE_QUARTER_DEG off the lens on that side, its body's keys alike. A turn round to one behind is opened toward the
 * audience, and a camera off to one side sees it near a profile (the hiking film's round 35, C3·S3: Rosie, her body
 * 67° off the lens toward frame left and her face opened to 40°, "she ends facing out of the scene"); a turn up the
 * trail opened toward a lens square to the set, by one off to the other side, ends near it (round 45's C2·S6: "both
 * rotate three-quarters to face up-trail frame RIGHT", opened to 45° and ended 18° off the lens toward frame left,
 * "The turn up-trail ends front-on to the lens"). `turned`: by the host's shot id, the side each cast id is turned
 * toward; `actors`: the actor of each cast id. Returns the shots turned.
 */
export function faceThreeQuarters(
  doc: SceneDoc,
  b: BriefBlocking,
  turned: ReadonlyMap<string, ReadonlyMap<string, 'left' | 'right'>>,
  shots: readonly ShotData[],
  actors: ReadonlyMap<string, string>,
): string[] {
  const out = new Set<string>();
  const unit = (x: number, y: number): [number, number] => {
    const n = Math.hypot(x, y) || 1;
    return [x / n, y / n];
  };
  // the angle (degrees, −180 to 180) from one editor direction to another, counter-clockwise from above
  const angleOf = (x: number, y: number) => (Math.atan2(y, x) * 180) / Math.PI;
  const turnTo = (a: number, c: number) => ((((c - a) % 360) + 540) % 360) - 180;
  for (const s of shots) {
    const rideo = s.external?.shot;
    const sides = rideo ? turned.get(rideo) : undefined;
    const marks = rideo ? b.shots[rideo] : undefined;
    if (!sides || !marks || !s.camera || s.framing === 'over_shoulder') continue;
    for (const [castId, side] of sides) {
      const id = actors.get(castId);
      const m = marks[castId];
      const last = m ? (m.beats.findLast((x) => x.pose)?.pose ?? m.pose) : undefined;
      if (!id || !last || HANDS_POSES.has(last)) continue;
      const scene = new DeskScene(doc, { physics: false });
      const end = scene.subject(id, s.frame_end);
      const cam = scene.camera(s.camera, s.frame_end);
      if (!end || end.hidden || !cam) continue;
      const lens = unit(cam.position[0] - end.feet[0], cam.position[1] - end.feet[1]);
      // the camera's right as it looks at the one turned
      const right: [number, number] = [-lens[1], lens[0]];
      const toward = end.facing[0] * right[0] + end.facing[1] * right[1];
      const off = Math.acos(Math.max(-1, Math.min(1, end.facing[0] * lens[0] + end.facing[1] * lens[1])));
      const offDeg = (off * 180) / Math.PI;
      const onItsSide = side === 'right' ? toward > 0 : toward < 0;
      // a three-quarter on its side already, or facing away on the other
      if (onItsSide ? offDeg > THREE_QUARTER_LEAST_DEG && offDeg <= THREE_QUARTER_MOST_DEG : offDeg > 90)
        continue;
      // the start of its last turn: back from the cut past where it is done turning, to where it was still
      const heading = (f: number) => {
        const x = scene.subject(id, f);
        return x ? angleOf(x.facing[0], x.facing[1]) : null;
      };
      const ends = angleOf(end.facing[0], end.facing[1]);
      let f = s.frame_end;
      while (f > s.frame_start && Math.abs(turnTo(heading(f - 1) ?? ends, ends)) <= TURN_DONE_DEG) f--;
      if (f <= s.frame_start) continue;
      while (
        f > s.frame_start &&
        Math.abs(turnTo(heading(f - 1) ?? ends, heading(f) ?? ends)) > TURN_STILL_DEG
      )
        f--;
      const a = (THREE_QUARTER_DEG * Math.PI) / 180;
      const sign = side === 'right' ? 1 : -1;
      const to = angleOf(
        Math.cos(a) * lens[0] + sign * Math.sin(a) * right[0],
        Math.cos(a) * lens[1] + sign * Math.sin(a) * right[1],
      );
      turnBodyFrom(doc, id, f, s.frame_end, (turnTo(ends, to) * Math.PI) / 180);
      out.add(s.id);
    }
  }
  return [...out];
}

/**
 * Turns actor `id`'s body `rad` round (counter-clockwise from above) from after frame `from` to frame `to`: keyed where
 * they are, then every key after `from` to `to` turned.
 */
function turnBodyFrom(doc: SceneDoc, id: string, from: number, to: number, rad: number): void {
  const w = new KeyWriter();
  for (const f of [from, to]) {
    const o = new FrameState(doc, f).get<ObjectData>('object', id);
    if (o) w.key(id, 'rotation_euler', 2, f, o.rotation_euler[2]!);
  }
  w.commit(doc);
  const fc = doc.getFCurve(
    fcurveKey({ target_type: 'object', target_id: id, path: 'rotation_euler', index: 2 }),
  );
  if (fc)
    doc.setFCurve({
      ...fc,
      keyframes: fc.keyframes.map((k) =>
        k.frame > from + 1e-6 && k.frame <= to + 1e-6 ? { ...k, value: k.value + rad } : k,
      ),
    });
}

/** How far above the eyes' level (degrees) a `look_up` beat's look rises at least: its chin lifted. */
const LOOK_UP_DEG = 20;

/**
 * What a `look_up` beat's look at `id` tracks when that is less than LOOK_UP_DEG above the looker's eyes at
 * `frame` (another's eyes, `seen` when it is put away then, a thing's look point): a point straight above it at that rise, an empty made once per
 * target, looker and frame; null when it looks up that far already (the hiking film's round 25: Rosie, "her chin
 * lifts a clear 20 degrees and her eyes angle up toward frame right at Sammy", her look at him at the trunk
 * level: "her head is level and her gaze is straight ahead").
 */
function upLookPoint(
  doc: SceneDoc,
  actorId: string,
  id: string,
  frame: number,
  seen?: Readonly<Vec3>,
): string | null {
  const scene = new DeskScene(doc, { physics: false });
  const sub = scene.subject(actorId, frame);
  if (!sub) return null;
  // one put away: where its eyes were last seen
  let aim: readonly number[] | null = seen ?? null;
  if (!aim && isActorObject(doc, id)) aim = scene.subject(id, frame)?.eyes ?? null;
  else if (!aim) {
    const m = new FrameState(doc, frame).world(lookPoint(doc, id, frame));
    aim = m ? [m[12]!, m[13]!, m[14]!] : null;
  }
  if (!aim) return null;
  const d = Math.hypot(aim[0]! - sub.eyes[0], aim[1]! - sub.eyes[1]);
  if (d < 1e-6) return null;
  const rise = Math.tan((LOOK_UP_DEG * Math.PI) / 180) * d;
  if (aim[2]! - sub.eyes[2] >= rise) return null;
  const key = `${id}~up~${actorId}@${frame}`;
  const made = doc
    .listObjects()
    .find((x) => x.custom_props?.[DESK_PROPS.role] === 'look' && x.custom_props?.[LOOK_OF] === key);
  if (made) return made.id;
  return doc.addObject({
    type: 'EMPTY',
    name: `Look point: ${doc.getObject(id)?.name ?? id}, looked up at`,
    location: [aim[0]!, aim[1]!, sub.eyes[2] + rise],
    custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: key },
  });
}

/** How far ahead of a lowered head's feet its look meets the floor, in its eye heights: 45° down. */
const HEAD_DOWN_REACH = 1;

/**
 * What a look at a thing tracks in a shot whose words lower the head (words.ts headLowered), or at one of the cast
 * where they keep it down through the look (words.ts headKeptDown): its look point (lookPoint) when the head dips
 * at least 45° to it (the water under a footbridge's deck); else the floor HEAD_DOWN_REACH eye heights ahead of
 * the looker's feet at `frame`, toward the thing (toward `at` when given: where one put away was last seen), an
 * empty made once per thing, looker and frame (the hiking film's round 24: Sammy, "head clearly lowered to the
 * water", looking at the stream's middle four metres off: "his chin is level and his snout points horizontally";
 * round 26: "only his eyes lift toward off-screen right while the head stays down", his head raised to Rosie).
 */
function lowLookPoint(
  doc: SceneDoc,
  actorId: string,
  id: string,
  frame: number,
  at?: Readonly<Vec3>,
): string {
  const thing = lookPoint(doc, id, frame);
  const sub = new DeskScene(doc, { physics: false }).subject(actorId, frame);
  const m = new FrameState(doc, frame).world(thing);
  const p = at ?? (m ? [m[12]!, m[13]!, m[14]!] : null);
  if (!sub || !p) return thing;
  const dx = p[0]! - sub.feet[0];
  const dy = p[1]! - sub.feet[1];
  const d = Math.hypot(dx, dy);
  if (d < 1e-6 || sub.eyes[2] - p[2]! >= d) return thing;
  const key = `${id}~down~${actorId}@${frame}`;
  const made = doc
    .listObjects()
    .find((x) => x.custom_props?.[DESK_PROPS.role] === 'look' && x.custom_props?.[LOOK_OF] === key);
  if (made) return made.id;
  const reach = HEAD_DOWN_REACH * (sub.eyes[2] - sub.feet[2]);
  return doc.addObject({
    type: 'EMPTY',
    name: `Look point: ${doc.getObject(id)?.name ?? id}, head down`,
    location: [sub.feet[0] + (dx / d) * reach, sub.feet[1] + (dy / d) * reach, sub.feet[2]],
    custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: key },
  });
}

/** The custom property naming the thing a look point stands for. */
const LOOK_OF = 'desk_look_of';
/**
 * How far round from where a looker faces (degrees, its left positive) the one it looks back at over its shoulder
 * stood.
 */
const LOOK_ROUND = 'desk_look_round';

/** Where an actor put away at a beat's frame was last seen: the frame, its mark and its eyes then. */
interface Seen {
  frame: number;
  feet: Vec3;
  eyes: Vec3;
}

/**
 * What a look at an actor put away at its frame tracks: an empty at its eyes where it was last seen (`seen`),
 * made once per actor and frame seen.
 */
function seenPoint(doc: SceneDoc, id: string, seen: Seen): string {
  const key = `${id}@${seen.frame}`;
  const made = doc
    .listObjects()
    .find((o) => o.custom_props?.[DESK_PROPS.role] === 'look' && o.custom_props?.[LOOK_OF] === key);
  if (made) return made.id;
  return doc.addObject({
    type: 'EMPTY',
    name: `Look point: ${doc.getObject(id)?.name ?? id}, last seen`,
    location: [seen.eyes[0], seen.eyes[1], seen.eyes[2]],
    custom_props: { [DESK_PROPS.role]: 'look', [LOOK_OF]: key },
  });
}
