import type { SceneDoc } from '../../doc/scene-doc';
import { fcurveKey } from '../../doc/scene-doc';
import type { Keyframe, ObjectData, ShotData } from '../../doc/types';
import { FrameState } from '../../eval/frame-state';
import { DeskScene, projectPoint } from '../layout';
import { getShots } from '../shots';
import { TIMED_PACE } from './steps';

/*
 * A walk a host's shot's words take out of the frame past one of its sides by the shot's end (words.ts frameExits:
 * "three easy strides frame right so she is fully OUT of frame past the right edge on the final frame") that its still
 * camera shows ending inside the frame goes on out of it: its path, from where the walker stands at the shot's first
 * frame, stretched until the walker's near edge stands past that side's border at the frame the review reads last. The
 * blocking puts the walk's end on the set, where it cannot see the frame (the hiking film's rounds 66 and 67, C2·S3:
 * Rosie's three strides ended at 0.9 across a locked medium, "Rosie never clears the right edge").
 */

/** How far past its side's border (the picture's x, its borders at ±1) a walk out of frame leaves the walker's near edge. */
export const EXIT_PAST = 0.05;
/** A walker's half-width across the frame, per metre of its height (checks.ts MERGE_HALF_WIDTH). */
const EXIT_HALF_WIDTH = 0.13;
/** How many times as long at most a walk out of frame is made. */
export const EXIT_STRETCH_MOST = 2;
/** How far (m) one's feet go over its shot for its walk to be one. */
const EXIT_WALK_M = 0.3;
/** How far (m, and the cosine of 1°) a camera may move or turn over its shot and still hold still. */
const STILL_M = 0.01;
const STILL_COS = Math.cos(Math.PI / 180);
/** The steps (times as long) the stretch is tried at. */
const EXIT_STEP = 0.02;

/** A walk its shot's words take out of the frame (words.ts frameExits), on the desk. */
export interface FrameExit {
  shot: ShotData;
  /** The walker's actor id. */
  actor: string;
  side: 'left' | 'right';
}

/**
 * Stretches each of `exits` (see above): in a shot whose camera holds still over it (a follow keeps its walker in
 * frame) and whose next shot does not carry the walker on (continuous), a walker whose feet go EXIT_WALK_M or more
 * over the shot and whose near edge (EXIT_HALF_WIDTH of its height across the frame from its chest) the frame the
 * review reads last (rideo's clipStrip: the shot's last but one) still shows short of EXIT_PAST past the side's border
 * has its location keys over the shot stretched about where it stands at the shot's first frame, at the least stretch
 * that takes it there, at most EXIT_STRETCH_MOST times as long and no faster over the frames it walks than a brisk walk
 * (steps.ts TIMED_PACE of its height a second). `fps`: the scene's frame rate. Returns the shots whose walks went out.
 */
export function walkOutOfFrame(doc: SceneDoc, exits: readonly FrameExit[], fps: number): string[] {
  const out = new Set<string>();
  const shots = [...getShots(doc)].sort((a, b) => a.frame_start - b.frame_start);
  for (const { shot: s, actor, side } of exits) {
    if (!s.camera) continue;
    const next = shots.find((x) => x.frame_start >= s.frame_end);
    if (next?.continuity === 'continuous' && next.subjects.includes(actor)) continue;
    const scene = new DeskScene(doc, { physics: false });
    const last = Math.max(s.frame_start, s.frame_end - 1);
    const [a, b] = [scene.camera(s.camera, s.frame_start), scene.camera(s.camera, last)];
    if (!a || !b) continue;
    const moved = Math.hypot(...([0, 1, 2] as const).map((i) => b.position[i] - a.position[i]));
    const turned = a.forward[0] * b.forward[0] + a.forward[1] * b.forward[1] + a.forward[2] * b.forward[2];
    if (moved > STILL_M || turned < STILL_COS) continue;
    const first = scene.subject(actor, s.frame_start);
    const end = scene.subject(actor, last);
    if (!first || !end || first.hidden || end.hidden) continue;
    const walked = Math.hypot(end.feet[0] - first.feet[0], end.feet[1] - first.feet[1]);
    if (walked < EXIT_WALK_M) continue;
    // its near edge past the border: how far, in the picture's x, toward the side
    const way = side === 'right' ? 1 : -1;
    const n = Math.hypot(b.right[0], b.right[1]);
    if (n < 0.2) continue;
    const across = [b.right[0] / n, b.right[1] / n] as const;
    const past = (chest: readonly number[], height: number) => {
      const w = EXIT_HALF_WIDTH * height;
      const p = projectPoint(b, [
        chest[0]! - way * across[0] * w,
        chest[1]! - way * across[1] * w,
        chest[2]!,
      ]);
      return Number.isFinite(p.x) ? way * p.x : -Infinity;
    };
    if (past(end.chest, end.height) > 1 + EXIT_PAST) continue;
    // the frames it walks over (its feet off where they start), and the fastest its walk may go
    const start = new FrameState(doc, s.frame_start).get<ObjectData>('object', actor)?.location;
    if (!start) continue;
    let from = -1;
    let to = -1;
    for (let f = s.frame_start; f <= last; f++) {
      const at = new FrameState(doc, f).get<ObjectData>('object', actor)?.location;
      if (!at || Math.hypot(at[0]! - start[0]!, at[1]! - start[1]!) < 0.01) continue;
      if (from < 0) from = f - 1;
      to = f;
    }
    if (from < 0 || to <= from) continue;
    const most = Math.min(
      EXIT_STRETCH_MOST,
      (TIMED_PACE * end.height * ((to - from) / Math.max(1, fps))) / walked,
    );
    // the least stretch that takes it out, by its chest's path
    let k = 1;
    const chestAt = (kk: number) => first.chest.map((v, i) => v + kk * (end.chest[i]! - v));
    while (k < most && past(chestAt(k), end.height) <= 1 + EXIT_PAST) k += EXIT_STEP;
    if (k > most || past(chestAt(k), end.height) <= 1 + EXIT_PAST) continue;
    const curves = ([0, 1] as const).map((index) => {
      const key = fcurveKey({ target_type: 'object', target_id: actor, path: 'location', index });
      return { key, fc: doc.getFCurve(key) };
    });
    if (curves.some((c) => !c.fc)) continue;
    const stretch = (kf: Keyframe, i: 0 | 1): Keyframe =>
      kf.frame >= s.frame_start - 1e-6 && kf.frame <= s.frame_end + 1e-6
        ? { ...kf, value: start[i]! + k * (kf.value - start[i]!) }
        : kf;
    curves.forEach(({ fc }, i) =>
      doc.setFCurve({ ...fc!, keyframes: fc!.keyframes.map((kf) => stretch(kf, i as 0 | 1)) }),
    );
    out.add(s.id);
  }
  return [...out];
}
