import type { SceneDoc } from '../doc/scene-doc';
import { attachedTo } from '../desk/characters/estimate';
import { deskProp, projectPoint, viewFromPose, type CameraView, type DeskScene } from '../desk/layout';
import { DESK_PROPS } from '../desk/props';
import type { RaycastTarget } from '../generate/spatial';
import type { Vec3 } from '../math/types';
import { bodyHit, footingOn, joinCasters, type SetSpace, type SolidCaster } from '../sets/space';
import { isCalled } from './stage-marks';
import { bodyCircles, type StageBox, type StageRoom, type StageThing } from './stage-plan';
import { setCameraSpots, showsPlace } from './stage-shots';

/*
 * The room of a set for the people of a scene (stage-plan.ts): where they can stand, sit and lie, what is in
 * their way, and how they show in the picture that shows the whole place.
 */

/** What stands higher over the ground than this is a table or a wall, not a step (m). */
const STEP_ON_M = 0.22;
/** The most the ground rises to somebody's side: over their own step, and per metre away (m). */
const RISE_M = 0.3;
const SLOPE = 0.5;
/** Water deeper than this keeps feet out (m). */
const WET_M = 0.12;
/** A surface one can sit or lie on is at least this much level. */
const LEVEL = 0.9;

/** Things nobody sits on, whatever their height. */
const NO_SEAT = new RegExp(
  `\\b(?:${[
    'tables?|desks?|counter|worktop|stove|cooker|oven|sink|refrigerator|fire\\w*|hearth|lamps?|lights?|candles?|lantern',
    'plants?|flowers?|pots?|tubs?|bush(?:es)?|trees?|pines?|shel(?:f|ves)|bookshelf|cabinets?|cupboards?|drawers|dresser',
    'sideboard|wardrobe|books?|baskets?|bicycle|bike|clock|cradle|radio|gramophone|globe|toolbox|toy|teddy|horse|vase',
    'kettle|cart|well|tins|papers|jars?|bowls?|plates?|fence|post',
  ].join('|')})\\b`,
  'i',
);

/** A seat ends where its top goes down more than this, and is looked along so far (m). */
const EDGE_DROP_M = 0.14;
const EDGE_REACH_M = 1.2;

/** What lets a look through between its bars, but nobody: looked for in small steps of height (m). */
const BARS = /\b(?:fence|gate|railings?|handrail|banisters?|balustrade|hedge)\b/i;
const BAR_M = 0.07;

/**
 * The camera place of a set that shows where a scene plays, `at`: the first wide one that sees somebody there,
 * else the first. Its picture is what the places are arranged for.
 */
function wideView(
  doc: SceneDoc,
  scene: DeskScene,
  set: string | null,
  frame: number,
  at: Readonly<Vec3> | null,
) {
  const views = setCameraSpots(doc, set)
    .filter((s) => s.shot === 'WIDE')
    .map((s) => viewFromPose(s.pose.position, s.pose.target, s.pose.lens, scene.aspect));
  if (!at || views.length < 2) return views[0] ?? null;
  const shows = (aside: number) => (v: CameraView) => showsPlace(scene, v, at, aside, frame);
  // near the middle of the picture, else anywhere in it
  return views.find(shows(0.7)) ?? views.find(shows(0.95)) ?? views[0];
}

/**
 * The room of a set at a frame, for bodies: what the desk knows (landmarks, props nobody holds) and the set.
 * `plays`: where in it the scene plays.
 */
export function stageRoom(
  doc: SceneDoc,
  scene: DeskScene,
  set: string | null,
  frame: number,
  plays: Readonly<Vec3> | null = null,
): StageRoom & { camera: Vec3 | null } {
  const desk = scene.solidRays(frame);
  const space = set ? scene.setSpace(frame, [set]) : scene.setSpace(frame);
  const rays: SolidCaster = space ? joinCasters(desk.rc, space) : desk.rc;
  const held = new Set(scene.actorIds().flatMap((id) => attachedTo(doc, id)));
  /** Doors that stand open. */
  const open = new Set<string>();
  const skip = (t: RaycastTarget): boolean =>
    open.has(t.objectId) || held.has(desk.owners.get(t.id)?.owner ?? '');
  const label = (id: string): string =>
    desk.owners.get(id)?.label ?? space?.owners.get(id)?.label ?? 'something';
  /** How high a place lies over the ground: on a table, a bridge. */
  const over = (x: number, y: number, z: number): number => z - (space?.groundAt(x, y) ?? 0);
  const bare = !space?.hasGround;
  let bars: { min: Vec3; max: Vec3 }[] | null = null;
  const nearBars = (a: Readonly<Vec3>, b: Readonly<Vec3>): boolean => {
    bars ??= space?.pieces((l) => BARS.test(l)) ?? [];
    return bars.some((p) =>
      [0, 1].every((i) => Math.max(a[i], b[i]) > p.min[i] - 0.1 && Math.min(a[i], b[i]) < p.max[i] + 0.1),
    );
  };
  const view = wideView(doc, scene, set, frame, plays);
  return {
    camera: view ? [...view.position] : null,
    open: (door, is) => void (is ? open.add(door) : open.delete(door)),
    stand(x, y, from, step) {
      // who is in a room is not in the garden before its window
      if (space?.indoors && !space.inRoom([x, y, from[2] + 0.5], open.size > 0)) return null;
      // on the open sea there is nothing to stand on beside the boat
      const z =
        footingOn(rays, x, y, from[2], skip) ??
        (bare && !(space && space.groundAt(x, y, true) !== null) ? 0 : null);
      if (z === null) return null;
      const rise = Math.abs(z - from[2]);
      if (step !== undefined) {
        if (rise > step) return null;
      } else {
        if (over(x, y, z) > STEP_ON_M && over(from[0], from[1], from[2]) <= STEP_ON_M) return null;
        if (rise > RISE_M + SLOPE * Math.hypot(x - from[0], y - from[1])) return null;
      }
      const wet = space?.groundAt(x, y, true) ?? null;
      const ground = space?.groundAt(x, y) ?? null;
      if (wet !== null && ground !== null && wet - ground > WET_M && z < wet) return null;
      return z;
    },
    taken(at, yaw, b) {
      for (const c of bodyCircles(at, yaw, b)) {
        const hit = bodyHit(rays, c, b.height, b.radius, skip);
        if (hit) return label(hit.target.id);
      }
      return null;
    },
    sees(a, b) {
      const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const far = Math.hypot(...d);
      return far < 1e-6 || !rays.cast(a, d, far, { skip });
    },
    barred(a, b, height) {
      const n = nearBars(a, b) ? Math.ceil((0.75 * height) / BAR_M) : 2;
      for (let k = 0; k <= n; k++) {
        const up = (0.22 + (0.72 * k) / n) * height;
        const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        if (rays.cast([a[0], a[1], a[2] + up], d, Math.hypot(...d), { skip })) return true;
      }
      return false;
    },
    edge(at, yaw) {
      const [dx, dy] = [Math.sin(yaw), -Math.cos(yaw)];
      for (let r = 0; r < EDGE_REACH_M; r += 0.03) {
        const over: Vec3 = [at[0] + dx * r, at[1] + dy * r, at[2] + 0.25];
        if (!rays.cast(over, [0, 0, -1], 0.25 + EDGE_DROP_M, { skip })) return r;
      }
      return null;
    },
    things: (word) => thingsCalled(doc, scene, set, frame, word),
    ledge: (at, height, towards, free, word) => {
      const fits = (name: string) => (word ? isCalled(name, word) > 0 : !NO_SEAT.test(name));
      return ledgeNear(rays, skip, (id) => fits(label(id)), at, height, towards, free);
    },
    bed: (at, yaw, height) => bedAt(rays, skip, at, yaw, height),
    ...(view
      ? {
          picture(at: Readonly<Vec3>, height: number, radius: number): StageBox | null {
            const low = projectPoint(view, at);
            const high = projectPoint(view, [at[0], at[1], at[2] + height]);
            if (!(Math.abs(low.x) < 0.9 && Math.abs(high.x) < 0.9 && high.y < 0.95 && high.y > -0.7))
              return null;
            const chest: Vec3 = [at[0], at[1], at[2] + 0.7 * height];
            const to: Vec3 = [0, 1, 2].map((i) => chest[i] - view.position[i]) as Vec3;
            if (rays.cast(view.position, to, Math.hypot(...to) - radius, { skip })) return null;
            const half = radius / (high.depth * view.tanH);
            return {
              left: Math.min(low.x, high.x) - half,
              right: Math.max(low.x, high.x) + half,
              top: high.y,
              bottom: low.y,
            };
          },
        }
      : {}),
  };
}

/** The things a script may mean by a noun: pieces of the set and what the desk put there, the best called first. */
function thingsCalled(
  doc: SceneDoc,
  scene: DeskScene,
  set: string | null,
  frame: number,
  word: string,
): StageThing[] {
  const space = set ? scene.setSpace(frame, [set]) : scene.setSpace(frame);
  const found: { how: number; label: string; min: Vec3; max: Vec3 }[] = [];
  for (const p of space?.pieces((l) => isCalled(l, word) > 0) ?? [])
    found.push({ how: isCalled(p.label, word), label: p.label, min: p.min, max: p.max });
  for (const o of doc.listObjects()) {
    if (o.type === 'ARMATURE' || o.hide_render || !deskProp(o, DESK_PROPS.role)) continue;
    const name = deskProp(o, DESK_PROPS.label) ?? o.name;
    const how = isCalled(name, word);
    if (!how || scene.isActor(o.id) || scene.hidden(o.id, frame)) continue;
    const b = scene.bounds(o.id, frame);
    if (b.min.every(Number.isFinite)) found.push({ how, label: name, min: b.min, max: b.max });
  }
  const best = Math.max(0, ...found.map((f) => f.how));
  return found
    .filter((f) => f.how === best)
    .map(({ label, min, max }) => {
      return { label, min, max, floor: floorOf(space, min, max) };
    });
}

/** The height of the floor one stands on at a thing: what hangs on a wall or lies on a table is over it. */
export function floorOf(space: SetSpace | null, min: Vec3, max: Vec3): number {
  const ground = space?.groundAt((min[0] + max[0]) / 2, (min[1] + max[1]) / 2) ?? 0;
  const near = Math.abs(min[2] - ground) < 0.5 && !(space && overFloor(space, min, max, ground));
  return near ? min[2] : ground;
}

/** Whether a thing is higher than a step over the ground that most of its surroundings are level with. */
function overFloor(space: SetSpace, min: Vec3, max: Vec3, ground: number): boolean {
  if (min[2] - ground < 0.25) return false;
  let low = 0;
  for (let k = 0; k < 8; k++) {
    const [c, s] = [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)];
    const x = (min[0] + max[0]) / 2 + c * ((max[0] - min[0]) / 2 + 0.9);
    const y = (min[1] + max[1]) / 2 + s * ((max[1] - min[1]) / 2 + 0.9);
    const at = space.footing(x, y, min[2] + 0.1);
    if (at !== null && at < ground + 0.15) low++;
  }
  return low >= 4;
}

// ---------------------------------------------------------------------------- what one sits and lies on

/** Heights round a place, by rays down on a grid. */
interface Relief {
  /** Height of the surface at a place; null where something taller stands, −Infinity where nothing is. */
  at(x: number, y: number): number | null;
  /** The target of the ray there. */
  of(x: number, y: number): string;
}

const CELL_M = 0.15;

function reliefOf(
  rays: SolidCaster,
  skip: (t: RaycastTarget) => boolean,
  [cx, cy, cz]: Readonly<Vec3>,
  reach: number,
  above: number,
): Relief {
  const known = new Map<string, { z: number | null; id: string }>();
  const cell = (x: number, y: number) => {
    const [i, j] = [Math.round((x - cx) / CELL_M), Math.round((y - cy) / CELL_M)];
    const key = `${i},${j}`;
    let c = known.get(key);
    if (!c) {
      const from: Vec3 = [cx + i * CELL_M, cy + j * CELL_M, cz + above];
      const hit =
        Math.hypot(i, j) * CELL_M > reach + 1 ? null : rays.cast(from, [0, 0, -1], above + 3, { skip });
      c = {
        // from inside of something its back is met first
        z: !hit ? -Infinity : hit.front ? (hit.normal[2] >= LEVEL ? hit.point[2] : null) : null,
        id: hit?.target.id ?? '',
      };
      known.set(key, c);
    }
    return c;
  };
  return { at: (x, y) => cell(x, y).z, of: (x, y) => cell(x, y).id };
}

/** How far round a place something to sit on is looked for (m). */
const SEAT_REACH_M = 1.6;

/**
 * The edge of something near a place that somebody `height` tall can sit on: a step, the rim of a fountain, a
 * rock, a low wall; the legs hang down where there is floor before it. `towards`: the way they would face best.
 */
function ledgeNear(
  rays: SolidCaster,
  skip: (t: RaycastTarget) => boolean,
  fits: (id: string) => boolean,
  at: Readonly<Vec3>,
  height: number,
  towards: readonly [number, number],
  free: (p: Readonly<Vec3>) => boolean,
): { at: Vec3; yaw: number; floor: number } | null {
  const [least, most] = [0.17 * height, 0.46 * height];
  // from over the lap: under a table is no seat, and what is higher is no lower one
  const relief = reliefOf(rays, skip, at, SEAT_REACH_M, most + 0.5);
  const n = Math.floor(SEAT_REACH_M / CELL_M);
  const found: { at: Vec3; yaw: number; floor: number; score: number }[] = [];
  for (let i = -n; i <= n; i++)
    for (let j = -n; j <= n; j++) {
      const [x, y] = [at[0] + i * CELL_M, at[1] + j * CELL_M];
      const far = Math.hypot(i, j) * CELL_M;
      const z = relief.at(x, y);
      if (far > SEAT_REACH_M || z === null || z - at[2] < least || z - at[2] > most) continue;
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4;
        const [dx, dy] = [Math.cos(a), Math.sin(a)];
        const near = (along: number, across: number): number | null =>
          relief.at(x + dx * along - dy * across, y + dy * along + dx * across);
        const level = (v: number | null, by: number): boolean => v !== null && Math.abs(v - z) <= by;
        // room for the thighs at both sides and behind, and the floor before it for the feet
        if (!level(near(0, CELL_M), 0.05) || !level(near(0, -CELL_M), 0.05)) continue;
        const back = near(-CELL_M, 0);
        if (back !== null && back < z - 0.08) continue;
        const floor = [near(2 * CELL_M, 0), near(3 * CELL_M, 0)];
        if (floor.some((f) => f === null || f > z - least || f < z - most - 0.05)) continue;
        const facing = dx * towards[0] + dy * towards[1];
        found.push({
          at: [x, y, z],
          yaw: Math.atan2(dx, -dy),
          floor: floor[0]!,
          score: 0.35 * facing - far,
        });
      }
    }
  found.sort((p, q) => q.score - p.score);
  for (const { score: _score, ...seat } of found) {
    if (!free(seat.at) || !fits(relief.of(seat.at[0], seat.at[1]))) continue;
    if (bodyHit(rays, [seat.at[0], seat.at[1], seat.at[2] + 0.02], 0.55 * height, 0.1 * height, skip))
      continue;
    return seat;
  }
  return null;
}

/** How far from a seat's place somebody lies who lies on it (m). */
const BED_REACH_M = 1.2;

/** The place of the hips, and the way the feet point, of somebody who lies on what the seat `at` belongs to. */
function bedAt(
  rays: SolidCaster,
  skip: (t: RaycastTarget) => boolean,
  at: Readonly<Vec3>,
  yaw: number,
  height: number,
): { at: Vec3; yaw: number } | null {
  const relief = reliefOf(rays, skip, at, BED_REACH_M + 0.6 * height, 0.45);
  const n = Math.floor(BED_REACH_M / CELL_M);
  let best: { at: Vec3; yaw: number; score: number } | null = null;
  /** How well what lies at a place carries a body: level with the seat, a pillow, open air, or something in the way. */
  const carries = (z: number | null): number => {
    if (z === null || z - at[2] > 0.3) return -1.5;
    return z - at[2] > 0.1 ? 0.6 : z - at[2] >= -0.1 ? 1 : -0.7;
  };
  for (let i = -n; i <= n; i++)
    for (let j = -n; j <= n; j++) {
      const far = Math.hypot(i, j) * CELL_M;
      if (far > BED_REACH_M) continue;
      const [x, y] = [at[0] + i * CELL_M, at[1] + j * CELL_M];
      if (carries(relief.at(x, y)) < 1) continue;
      for (let k = 0; k < 8; k++) {
        const a = yaw + (k * Math.PI) / 4;
        const [fx, fy] = [Math.sin(a), -Math.cos(a)];
        const along = (share: number, side = 0): number =>
          carries(relief.at(x + (fx * share - fy * side) * height, y + (fy * share + fx * side) * height));
        let score = -0.4 * far;
        for (let t = -4; t <= 4; t++) score += along(t / 8);
        score += 0.5 * (along(-0.25, 0.13) + along(-0.25, -0.13) + along(0.1, 0.1) + along(0.1, -0.1));
        // the head at the pillow, or at the arm of a sofa
        const crown = relief.at(x - fx * 0.44 * height, y - fy * 0.44 * height);
        const beyond = relief.at(x - fx * 0.64 * height, y - fy * 0.64 * height);
        if (crown !== null && crown - at[2] > 0.02) score += 0.5;
        if (beyond === null || beyond - at[2] > 0.15) score += 0.4;
        if (!best || score > best.score + 1e-9) best = { at: [x, y, relief.at(x, y)!], yaw: a, score };
      }
    }
  return best && best.score > 5 ? { at: best.at, yaw: best.yaw } : null;
}
