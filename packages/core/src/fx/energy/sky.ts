import { getShots } from '../../desk/shots';
import type { SceneDoc } from '../../doc/scene-doc';
import type { ShotData } from '../../doc/types';
import { cameraFovY } from '../../eval/camera';
import { FrameState } from '../../eval/frame-state';
import type { Vec3 } from '../../math/types';

/*
 * Where lightning strikes when nobody says it: far off in the sky of a picture, beside its middle, so that the shot
 * which speaks of it shows it from the cloud to the ground.
 */

/** How far from the camera (m). */
const FAR_M = 160;
/** How far beside the middle of the picture, as a share of half its width. */
const BESIDE = 0.34;
/** How high in the picture it begins, as a share of half its height: out of the top. */
const TOP = 1.15;
/** So long after the picture begins it strikes (s). */
const AFTER_S = 0.5;
/** A view that looks farther down than this shows no sky (z of its direction). */
const DOWN = -0.35;

export interface SkyStrike {
  from: Vec3;
  to: Vec3;
  frame: number;
  /** Name of the shot whose picture shows it. */
  shot: string;
  /** Whether that picture has sky. */
  sky: boolean;
}

/** A place in the sky of the shots of some script scenes (none: of the whole film); null without a camera. */
export function skyStrike(doc: SceneDoc, scenes: readonly string[], frame?: number): SkyStrike | null {
  const { fps } = doc.getScene();
  const render = doc.getRender();
  const views = getShots(doc).flatMap((s) => {
    if (!s.enabled || (scenes.length && !scenes.includes(doc.getShotFilm(s.id).scene))) return [];
    if (frame !== undefined && (frame < s.frame_start || frame > s.frame_end)) return [];
    const at = frame ?? strikesAt(s, fps);
    const o = s.camera ? doc.getObject(s.camera) : undefined;
    const cam = o?.data ? doc.getCamera(o.data) : undefined;
    const m = o && cam && new FrameState(doc, at).world(o.id);
    if (!m) return [];
    const said = /\blightning\b|\bthunder|\bstorm\b/i.test(doc.getShotFilm(s.id).plan?.text ?? '');
    return [{ s, at, cam, m, down: -m[10], said }];
  });
  // the shot that speaks of it; among those with sky, if any has
  const best = views.sort(
    (a, b) => Number(b.down > DOWN) - Number(a.down > DOWN) || Number(b.said) - Number(a.said),
  )[0];
  if (!best) return null;
  const aspect = render.resolution_x / render.resolution_y;
  const half = Math.tan(cameraFovY(best.cam, aspect) / 2);
  const eye: Vec3 = [best.m[12], best.m[13], best.m[14]];
  // over the ground: the way the camera looks, turned a little to its right
  const [x, y] = [-best.m[8], -best.m[9]];
  const level = Math.hypot(x, y) || 1;
  const turn = -Math.atan(half * aspect * BESIDE);
  const [ux, uy] = level < 1e-3 ? [0, 1] : [x / level, y / level];
  const [dx, dy] = [ux * Math.cos(turn) - uy * Math.sin(turn), ux * Math.sin(turn) + uy * Math.cos(turn)];
  const up = Math.asin(Math.max(-1, Math.min(1, best.down))) + Math.atan(half * TOP);
  const height = eye[2] + FAR_M * Math.tan(Math.max(0.2, Math.min(1, up)));
  return {
    from: [eye[0] + dx * FAR_M, eye[1] + dy * FAR_M, Math.max(35, height)],
    // a little nearer: it leans towards the viewer
    to: [eye[0] + dx * FAR_M * 0.94, eye[1] + dy * FAR_M * 0.94, 0],
    frame: best.at,
    shot: best.s.name,
    sky: best.down > DOWN,
  };
}

const strikesAt = (s: ShotData, fps: number): number =>
  Math.round(Math.min(s.frame_start + AFTER_S * fps, (s.frame_start + s.frame_end) / 2));
