import {
  lensTangents,
  projectPoint,
  viewFromPose,
  type Box,
  type CameraView,
  type DeskScene,
} from '../desk/layout';
import type { CameraPose } from '../desk/moves';
import type { Vec3 } from '../math/types';
import { headNoun } from './script-words';
import type { CameraSpot } from './stage-shots';

/*
 * Pictures of what is far away or larger than a picture: what somebody sees who looks out to sea, where no
 * object stands for it, and a thing nobody can stand before, a beam of light or the sea itself.
 */

/** A look that goes farther than this meets nothing near (m), and one up meets the sky. */
const FAR_M = 25;
const SKY_M = 120;
/** The part of a picture that lies about the horizon: across it (of its half), and up and down (degrees). */
const ACROSS = [-0.8, -0.4, 0, 0.4, 0.8] as const;
const ABOUT_HORIZON = [-4, 1, 6, 11] as const;
/** So many ways round somebody are looked along, besides those they are likely to look. */
const ROUND = 24;
/** What the first and the second of those count for, in shares of an open view: only a much better one is taken instead. */
const LIKELY = [0.35, 0.2] as const;
/** Less open than this is no view: a wall. */
const SHUT = 0.15;
/** Eyes go this far ahead of a head (m), and up to a window as far as this. */
const AHEAD_M = 0.2;
const UP_TO_WINDOW_M = 3;
/** Where a body meets the wall under a window: beside its middle and below its eyes (m). */
const BODY_M = [-0.25, 0, 0.25].flatMap((side) => [0.5, 1].map((down) => [side, down] as const));
/** From this high over what lies below, one looks a little down on it: the way a look down goes there (m). */
const HIGH_M = 60;

const rad = (deg: number): number => (deg * Math.PI) / 180;

/** How far a look goes, up to `most`. */
function reach(scene: DeskScene, from: Readonly<Vec3>, dir: Readonly<Vec3>, frame: number, most: number) {
  return scene.viewRays(frame).rc.cast(from, dir, most)?.distance ?? most;
}

/** How much of the horizon in a picture (0 … 1) lies far away. */
export function openness(
  scene: DeskScene,
  from: Readonly<Vec3>,
  [x, y]: readonly [number, number],
  lens: number,
  frame: number,
): number {
  const half = lensTangents(lens, scene.aspect).tanH;
  let open = 0;
  for (const a of ACROSS)
    for (const up of ABOUT_HORIZON) {
      const [dx, dy, dz] = [x - y * a * half, y + x * a * half, Math.tan(rad(up))];
      if (reach(scene, from, [dx, dy, dz], frame, FAR_M) >= FAR_M) open++;
    }
  return open / (ACROSS.length * ABOUT_HORIZON.length);
}

/**
 * The picture of what somebody sees who looks at something far away that no object stands for (the horizon, a sail):
 * from their eyes the first of the ways `likely` that is open, else another one that is; in a room out of the
 * window, up to which they go.
 */
export function outlook(
  scene: DeskScene,
  eyes: Readonly<Vec3>,
  likely: readonly (readonly [number, number])[],
  lens: number,
  frame: number,
): CameraPose {
  const [first] = likely;
  const ways = [
    ...likely.map((d, i) => ({ d, bonus: LIKELY[i] ?? 0 })),
    ...Array.from({ length: ROUND }, (_, k) => {
      const a = Math.atan2(first[1], first[0]) + (k * 2 * Math.PI) / ROUND;
      return { d: [Math.cos(a), Math.sin(a)] as const, bonus: 0 };
    }),
  ];
  const from = ([x, y]: readonly [number, number], far: number): Vec3 => [
    eyes[0] + x * far,
    eyes[1] + y * far,
    eyes[2],
  ];
  /** The most open place on the way to what is before the eyes, the nearest to them. */
  const along = (d: readonly [number, number]): { at: Vec3; open: number } => {
    let best = { at: from(d, AHEAD_M), open: openness(scene, from(d, AHEAD_M), d, lens, frame) };
    const wall = Math.min(
      ...BODY_M.map(([side, down]) =>
        reach(scene, [eyes[0] - d[1] * side, eyes[1] + d[0] * side, eyes[2] - down], [...d, 0], frame, FAR_M),
      ),
    );
    if (wall >= FAR_M || best.open < SHUT) return best;
    for (
      let far = AHEAD_M + 0.3;
      far < Math.min(UP_TO_WINDOW_M, wall - 0.25) && best.open < 0.95;
      far += 0.3
    ) {
      const open = openness(scene, from(d, far), d, lens, frame);
      if (open > best.open + 0.04) best = { at: from(d, far), open };
    }
    return best;
  };
  let best: { at: Vec3; open: number; d: readonly [number, number]; score: number } | null = null;
  for (const { d, bonus } of ways) {
    const v = along(d);
    const turned = Math.acos(Math.max(-1, Math.min(1, d[0] * first[0] + d[1] * first[1]))) / Math.PI;
    const score = v.open + bonus - 0.1 * turned;
    if (!best || score > best.score + 1e-9) best = { ...v, d, score };
  }
  const { at, d } = best && best.open >= SHUT ? best : { at: from(first, AHEAD_M), d: first };
  // from high up the far lies below; else a little up: it lies above the middle of the picture
  const below = reach(scene, at, [d[0], d[1], -Math.tan(rad(8))], frame, HIGH_M) >= HIGH_M;
  return { position: at, target: [at[0] + d[0] * 10, at[1] + d[1] * 10, at[2] + (below ? -0.8 : 0.4)], lens };
}

/** What hangs above everybody's head: who looks at it looks up. */
const OVERHEAD = /^(?:sky|heavens?|stars?|moon|sun|clouds?|lightning|rain|snow|snowflakes?|comet|rainbow)$/i;
export const isOverhead = (what: string): boolean =>
  OVERHEAD.test(headNoun(what.split(/\s+(?:over|above|between|through)\s+/i)[0]));
/** How steeply one looks up, the likeliest first (degrees): with the roofs and tree tops at the lower edge. */
const UPWARD = [38, 48, 58, 68] as const;
/** Where nothing stands that high the picture would be one plain colour: the clouds low over the land instead. */
const OVER_LAND = 17;
/** The part of such a picture that is to be sky, and the least there may be. */
const SKY_PART = [0.55, 0.3] as const;

/**
 * The picture of somebody who looks up at the sky: from their eyes, up as far as roofs and trees let see it, the
 * first of the ways `likely` where that goes; null where there is no sky above them, under a ceiling.
 */
export function skyView(
  scene: DeskScene,
  eyes: Readonly<Vec3>,
  likely: readonly (readonly [number, number])[],
  lens: number,
  frame: number,
): CameraPose | null {
  const { tanH, tanV } = lensTangents(lens, scene.aspect);
  const [first] = likely;
  const ways = [
    ...likely,
    ...Array.from({ length: ROUND / 2 }, (_, k) => {
      const a = Math.atan2(first[1], first[0]) + (k * 4 * Math.PI) / ROUND;
      return [Math.cos(a), Math.sin(a)] as const;
    }),
  ];
  const { rc } = scene.viewRays(frame);
  const look = ([x, y]: readonly [number, number], up: number) => {
    const [c, z] = [Math.cos(rad(up)), Math.sin(rad(up))];
    const at: Vec3 = [eyes[0] + x * c * AHEAD_M, eyes[1] + y * c * AHEAD_M, eyes[2] + z * AHEAD_M];
    let open = 0;
    let bare = true;
    for (const a of ACROSS)
      for (const b of ACROSS) {
        const [side, rise] = [a * tanH, b * tanV];
        const dir: Vec3 = [x * (c - z * rise) - y * side, y * (c - z * rise) + x * side, z + c * rise];
        const hit = rc.cast(at, dir, SKY_M);
        if (hit) bare = false;
        if (!hit || isOverhead(scene.doc.getObject(hit.target.objectId)?.name ?? '')) open++;
      }
    const target: Vec3 = [at[0] + 10 * x * c, at[1] + 10 * y * c, at[2] + 10 * z];
    return { pose: { position: at, target, lens }, part: open / ACROSS.length ** 2, bare };
  };
  let best: { pose: CameraPose; part: number } | null = null;
  for (const way of ways)
    for (const up of UPWARD) {
      const seen = look(way, up);
      if (seen.part >= SKY_PART[0]) {
        const lower = seen.bare ? look(way, OVER_LAND) : null;
        return lower && lower.part >= SKY_PART[0] ? lower.pose : seen.pose;
      }
      if (seen.part >= SKY_PART[1] && (!best || seen.part > best.part + 0.05)) best = seen;
    }
  return best?.pose ?? null;
}

/** The sun itself, not the light of it ('the sunlight'). */
export const isSun = (what: string): boolean => /^sun$/i.test(headNoun(what));
/** Up to this high (radians) the sun is seen with the land below it, a third of the way up the picture. */
const LOW_SUN = 0.35;

/** What somebody sees who looks at the sun, `sun` the way to it: a low one over the land, a high one alone. */
export function sunView(eyes: Readonly<Vec3>, sun: Readonly<Vec3>, lens: number, aspect: number): CameraPose {
  const height = Math.asin(Math.max(-1, Math.min(1, sun[2])));
  const up = height < LOW_SUN ? height - lensTangents(lens, aspect).tanV / 3 : height;
  const l = Math.hypot(sun[0], sun[1]) || 1;
  const dir = [(sun[0] / l) * Math.cos(up), (sun[1] / l) * Math.cos(up), Math.sin(up)];
  return {
    position: eyes.map((v, i) => v + dir[i] * AHEAD_M) as Vec3,
    target: eyes.map((v, i) => v + dir[i] * 10) as Vec3,
    lens,
  };
}

/** Longer than this nothing is stood before (m): a beam of light, the sea, a row of hills. */
const VAST_M = 40;

/** Whether a thing is larger than any picture of it. */
export const isVast = (b: Box): boolean => Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]) > VAST_M;

/** The order in which a set's camera places are asked whether they show where a vast thing comes from. */
const VAST_VIEWS = ['DETAIL', 'MEDIUM', 'LOW', 'WIDE', 'REVERSE', 'HIGH'];
/** Something so near to where it comes from is part of it: the lens before the lamp (m). */
const ABOUT_IT_M = 3;
/** Where it comes from lies so near to the middle of the picture (of its half). */
const MIDDLE = 0.6;
/** Rays over a picture, across and down. */
const [COLUMNS, ROWS] = [12, 7];
/** The least of a picture a vast thing fills, to be what it shows. */
const FILLS = 0.2;

/**
 * The camera place of its set that shows a vast thing: the one it fills most of, else one that looks at where
 * it comes from (its origin). Null when it is in none. `there`: the ones that show where the scene plays; what
 * is everywhere (grass, water) is shown there.
 */
export function vastSpot(
  scene: DeskScene,
  spots: readonly CameraSpot[],
  id: string,
  frame: number,
  there: readonly CameraSpot[] = [],
): CameraSpot | null {
  const m = scene.world(id, frame);
  const origin: Vec3 = [m[12], m[13], m[14]];
  const { rc } = scene.viewRays(frame);
  const viewOf = (s: CameraSpot): CameraView =>
    viewFromPose(s.pose.position, s.pose.target, s.pose.lens, scene.aspect);
  const fills = (s: CameraSpot): number => {
    const v = viewOf(s);
    let n = 0;
    for (let i = 0; i < COLUMNS; i++)
      for (let j = 0; j < ROWS; j++) {
        const x = ((2 * i + 1) / COLUMNS - 1) * v.tanH;
        const y = ((2 * j + 1) / ROWS - 1) * v.tanV;
        const d = v.forward.map((f, k) => f + v.right[k] * x + v.up[k] * y) as Vec3;
        if (rc.cast(v.position, d)?.target.objectId === id) n++;
      }
    return n / (COLUMNS * ROWS);
  };
  const filled = spots
    .map((s) => ({ s, n: fills(s) }))
    .filter((x) => x.n >= FILLS)
    .sort((a, b) => b.n - a.n);
  const most = filled.find((x) => there.includes(x.s)) ?? filled[0];
  if (most) return most.s;
  const shows = (s: CameraSpot): boolean => {
    const v = viewOf(s);
    const p = projectPoint(v, origin);
    if (!(p.depth > 0.5 && Math.abs(p.x) < MIDDLE && Math.abs(p.y) < MIDDLE)) return false;
    const d = origin.map((c, k) => c - v.position[k]) as Vec3;
    const far = Math.hypot(...d);
    const hit = rc.cast(v.position, d, far);
    return !hit || hit.distance > far - ABOUT_IT_M;
  };
  return VAST_VIEWS.flatMap((v) => spots.filter((s) => s.shot === v)).find(shows) ?? null;
}
