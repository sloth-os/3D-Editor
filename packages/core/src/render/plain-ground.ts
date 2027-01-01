import type { GroundState } from '../doc/types';

/*
 * The simple form of wet ground and snow (WorldSettings.ground) for the path tracer and the browser's viewport: what
 * looks up is white from a certain amount on, everything drinks by its roughness, gets darker and smoother, and level
 * ground gets smoother than the rest. Without puddles as shapes, prints of drops and a sheet of snow: those are the
 * film renderer's (render/film-ground.ts). The viewport has the same lines in GLSL (apps/web viewport/ground.ts),
 * held together by a test.
 */

/** Colour of snow, and how rough it is. */
export const PLAIN_SNOW = [0.83, 0.87, 0.93] as const;
export const PLAIN_SNOW_ROUGH = 0.8;

const soft = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface PlainSurface {
  baseR: number;
  baseG: number;
  baseB: number;
  roughness: number;
  metallic: number;
}

/** Whether a picture has to look at the ground at all. */
export const groundSeenIn = (g: GroundState | null | undefined): g is GroundState =>
  !!g && (g.wet > 0 || g.puddles > 0 || g.snow > 0);

/** Whether it may at some time: what drops on panes alone do not. */
export const leavesAnything = (g: GroundState): boolean =>
  !!(g.wet || g.puddles || g.snow || g.falls || g.people || g.keys?.length);

/** Wets a surface whose normal looks up by `nz`, and lays snow on it; `open`: the share of the sky over it. */
export function wetPlainly(s: PlainSurface, g: GroundState, nz: number, open: number): void {
  const wet = g.wet * open * (nz > 0.5 ? 1 : 0.75);
  const drinks = (1 - s.metallic) * soft(0.28, 0.72, s.roughness) * wet;
  const dark = 1 - 0.58 * drinks;
  s.baseR *= dark;
  s.baseG *= dark;
  s.baseB *= dark;
  const level = g.puddles * open * soft(0.97, 0.995, nz);
  const smooth = (0.1 + 0.14 * s.roughness) * (1 - 0.6 * level);
  if (smooth < s.roughness) s.roughness += (smooth - s.roughness) * Math.max(wet, level);
  const from = 0.9 - 0.52 * g.snow;
  const lies = soft(0, 0.5, g.snow) * soft(from, from + 0.13, nz) * open;
  s.baseR += (PLAIN_SNOW[0] - s.baseR) * lies;
  s.baseG += (PLAIN_SNOW[1] - s.baseG) * lies;
  s.baseB += (PLAIN_SNOW[2] - s.baseB) * lies;
  s.roughness += (PLAIN_SNOW_ROUGH - s.roughness) * lies;
  s.metallic *= 1 - lies;
}
