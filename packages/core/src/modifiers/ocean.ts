import type { Mat4 } from '../math/types';
import { invert4, multiply4 } from '../math/mat4';
import type { MeshData } from '../mesh/types';
import { waterGrid, waterMesh, movedMesh, type WaterArea } from '../fx/water/mesh';
import { hullAt } from '../fx/water/hull';
import { seabedMap } from '../fx/water/seabed';
import { oceanSchema, waterSettings, type OceanParams } from '../fx/water/settings';
import { OpenWater } from '../fx/water/surface';
import { WAKE_SECONDS, wakeMap, type WakePoint, type WakeTrack } from '../fx/water/wake';
import type { ModifierContext, ModifierDef } from './registry';

/*
 * Water that moves: the sea to the horizon, a lake, a pond, a river (fx/water/).
 */

/**
 * Where the boats were in the water, which a stream carries along: every quarter of a second back in time, on
 * whole frames, and now.
 */
function tracksOf(p: OceanParams, ctx: ModifierContext, inv: Mat4): WakeTrack[] {
  const { history } = ctx;
  if (!history) return [];
  const fps = ctx.fps ?? 24;
  const step = Math.max(1, Math.round(fps / 4));
  const { flow, speed } = waterSettings(p);
  return p.wakes.flatMap((id, i): WakeTrack[] => {
    const places: { x: number; y: number; frame: number }[] = [];
    const add = (frame: number, m: Mat4 | null) => {
      if (!m) return;
      const w = multiply4(inv, m);
      const t = (frame / fps) * speed;
      places.push({ x: w[12] - flow[0] * t, y: w[13] - flow[1] * t, frame });
    };
    add(ctx.frame, ctx.getObjectMatrix?.(id) ?? null);
    const first = Math.floor((ctx.frame - 1e-6) / step) * step;
    for (let f = first; f > ctx.frame - WAKE_SECONDS * fps; f -= step) add(f, history.worldAt(id, f));
    if (places.length < 3) return [];
    const points: WakePoint[] = [];
    for (let k = 0; k < places.length; k++) {
      const a = places[Math.max(0, k - 1)];
      const b = places[Math.min(places.length - 1, k + 1)];
      const seconds = (a.frame - b.frame) / fps;
      const [vx, vy] = [(a.x - b.x) / seconds, (a.y - b.y) / seconds];
      const fast = Math.hypot(vx, vy);
      // a boat that jumps to another place leaves nothing between the two
      if (fast > 60) break;
      points.push({
        x: places[k].x,
        y: places[k].y,
        age: (ctx.frame - places[k].frame) / fps,
        speed: fast,
        hx: fast > 1e-6 ? vx / fast : 0,
        hy: fast > 1e-6 ? vy / fast : 0,
      });
    }
    const [length, width] = p.wake_sizes[i] ?? [4, 1.6];
    return points.length > 1 ? [{ points, length, width }] : [];
  });
}

/** The water of these parameters at the moment of `ctx`. */
export function waterAt(p: OceanParams, ctx: ModifierContext, area: WaterArea | null): OpenWater {
  const inv = invert4(ctx.objectMatrix) ?? ctx.objectMatrix;
  const items = p.ground.flatMap((id) => {
    const o = ctx.getObjectMesh(id);
    return o ? [{ mesh: o.mesh, matrix: multiply4(inv, o.matrix) }] : [];
  });
  const map = area && items.length ? seabedMap(items, area) : null;
  const hulls = p.hulls.flatMap((id) => {
    const o = ctx.getObjectMesh(id);
    return (o && hullAt(o.mesh, multiply4(inv, o.matrix))) ?? [];
  });
  const tracks = p.wakes.length ? tracksOf(p, ctx, inv) : [];
  return new OpenWater(
    waterSettings(p),
    ctx.frame / (ctx.fps ?? 24),
    map,
    tracks.length ? wakeMap(tracks) : null,
    hulls,
  );
}

export const oceanModifier: ModifierDef<typeof oceanSchema> = {
  type: 'OCEAN',
  label: 'Ocean',
  category: 'GENERATE',
  description: 'Moving water: a sea to the horizon, or waves on the surface it is given',
  schema: oceanSchema,
  timeDependent: true,
  dependencies: (p) => [...p.ground, ...p.wakes, ...p.hulls],
  history: (p) => (p.wakes.length ? { objects: p.wakes, input: false } : null),
  apply(mesh, p, ctx): MeshData {
    if (p.shape === 'MESH') return movedMesh(mesh, (area) => waterAt(p, ctx, area));
    const grid = waterGrid(p.areas as [number, number, number, number][], p.cell, p.reach);
    return waterMesh(grid, waterAt(p, ctx, grid.area));
  },
};
