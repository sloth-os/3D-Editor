import type { Quat, Vec3 } from '../../math/types';
import type { SceneDoc } from '../../doc/scene-doc';
import { multiplyQuat, rotateVec3ByQuat } from '../../math/quat';
import { add3, sub3 } from '../../math/vec3';
import { nearestEuler } from '../../anim/nla';
import { OperatorError } from '../../operators/context';
import { HUMAN_GAITS, type BodyAt, type GaitDef, type LegTiming } from '../../desk/characters/gait';
import { isHumanoidKind } from '../../desk/characters/kinds';
import { requireActor } from '../../desk/characters/rig';
import { ACTOR_GAITS } from '../../desk/characters/types';
import {
  bonesOf,
  carryOver,
  closeMotion,
  cutMotion,
  frameGap,
  motionRig,
  plantFeet,
  repeatMotion,
  splitWay,
  type BodyMotion,
  type LoopedMotion,
  type MotionRig,
} from './carry';
import { motionSource, skeletonOf } from './retarget';
import { missingSlots, type Slot } from './slots';

/*
 * A clip as a way of walking: one round of it, from a landing of the left foot to the next, read as the numbers of a
 * gait (when each foot stands, how long the steps are, how feet roll) with the body as it goes in the clip. The
 * footsteps are then planned along a path like those of any walk.
 */

const SIDES = ['L', 'R'] as const;
type Side = (typeof SIDES)[number];

/** Steps of the grid one round is keyed on. */
const GRID = 16;
/** Frames of a take that are looked through. */
const MAX_FRAMES = 3000;
/** The shortest way two steps make, by the height. */
const LEAST_STRIDE = 0.12;
const DEG = Math.PI / 180;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const mean = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
const middle = (v: readonly number[]) => [...v].sort((a, b) => a - b)[v.length >> 1] ?? 0;
const fraction = (x: number) => x - Math.floor(x);
const onGrid = (x: number) => Math.round(x * GRID) / GRID;

/** Where an ankle is, and what its foot is pitched (+: toes up) and turned out by against standing, radians. */
interface FootAt {
  at: Vec3;
  pitch: number;
  out: number;
}

function footOf(m: BodyMotion, rig: MotionRig, S: Side, i: number): FootAt {
  const head = (s: string) => rig.by.get(rig.slots.get(`${s}.${S}` as Slot)!)!.head as Vec3;
  const turn = (s: string): Quat => m.turns.get((s === 'hips' ? s : `${s}.${S}`) as Slot)![i];
  const [hip, knee, ankle] = [head('thigh'), head('shin'), head('foot')];
  let at = add3(m.mid[i], rotateVec3ByQuat(turn('hips'), sub3(hip, rig.mid)));
  at = add3(at, rotateVec3ByQuat(turn('thigh'), sub3(knee, hip)));
  at = add3(at, rotateVec3ByQuat(turn('shin'), sub3(ankle, knee)));
  const ahead = rotateVec3ByQuat(turn('foot'), [0, -1, 0]);
  const yaw = Math.atan2(ahead[0], -ahead[1]);
  return { at, pitch: Math.asin(clamp(ahead[2], -1, 1)), out: S === 'L' ? yaw : -yaw };
}

/** A take in which the ground runs back under somebody who stays where they are, as the way they would go. */
function offTheBelt(m: BodyMotion, rig: MotionRig): BodyMotion {
  const back: number[] = [];
  const feet = SIDES.map((S) => m.mid.map((_p, i) => footOf(m, rig, S, i).at));
  const low = Math.min(...feet.flatMap((f) => f.map((p) => p[2])));
  for (const f of feet)
    for (let i = 1; i + 1 < m.frames; i++) {
      const by = (f[i + 1][1] - f[i - 1][1]) / 2;
      // (before it sets off it stands)
      if (f[i][2] < low + 0.02 * rig.height && Math.abs(by) > 0.002 * rig.height) back.push(by);
    }
  const step = middle(back);
  if (step * m.frames < 0.15 * rig.height) return m;
  return { ...m, mid: m.mid.map((p, i): Vec3 => [p[0], p[1] - step * i, p[2]]) };
}

interface Round {
  /** Three rounds and a margin on both sides, seen from the figure as it goes. */
  m: BodyMotion;
  frames: number;
  /** Frames the feet stand in the middle one, first and last. */
  stands: Record<Side, [number, number]>;
  way: Vec3[];
}

/** One round of a loop, its feet set down; the stands of the middle one of several. */
function roundsOf(l: LoopedMotion, rig: MotionRig, fps: number) {
  const n = l.motion.frames - 1;
  const margin = n * Math.ceil((1.5 * fps) / n);
  const m = repeatMotion(l, 3 * n + 1 + 2 * margin);
  const { stands } = plantFeet(m, rig, fps, { lift: true });
  const from = margin + n;
  const of = (S: Side) => stands[S].filter(([a]) => a >= from && a < from + n);
  return { m, n, margin, stands: { L: of('L'), R: of('R') } };
}

const noSteps = (name: string, why: string) =>
  new OperatorError(
    `'${name}' cannot be walked along a path: ${why}. A clip for a gait goes ahead step by step; give it as it is ` +
      'with action.apply or mocap.retarget',
    'INVALID_PARAMS',
  );

/**
 * The round of a take that fits best onto itself: from one landing of the left foot to the next with a landing of the
 * right one between. Standing about, setting off and stopping are passed over.
 */
function roundOf(name: string, take: BodyMotion, rig: MotionRig, fps: number): Round {
  const planted = cutMotion(take, 0, take.frames - 1);
  const { stands } = plantFeet(planted, rig, fps, { lift: true });
  const lands = stands.L.map(([a]) => a).filter((a) => a > 1);
  const gap = frameGap(take);
  let best: { from: number; to: number; gap: number } | null = null;
  let hops = false;
  lands.slice(1).forEach((to, i) => {
    const from = lands[i];
    const between = stands.R.filter(([a]) => a >= from && a < to);
    const far = Math.hypot(take.mid[to][0] - take.mid[from][0], take.mid[to][1] - take.mid[from][1]);
    if (far < LEAST_STRIDE * rig.height || to - from < 5) return;
    if (between.length !== 1) hops = true;
    else if (!best || gap(from, to) < best.gap) best = { from, to, gap: gap(from, to) };
  });
  const { from, to } = (best ?? { from: 0, to: take.frames - 1 }) as { from: number; to: number };
  if (!best && hops) throw noSteps(name, 'its feet do not take turns');
  let r = roundsOf(closeMotion(cutMotion(take, from, to)), rig, fps);
  // a clip that is one round, or several, from wherever it begins
  const { L } = r.stands;
  if (!best && L.length > 1) r = roundsOf(closeMotion(cutMotion(r.m, L[0][0], L[1][0])), rig, fps);
  const [l, f] = SIDES.map((S) => r.stands[S]);
  if (!l.length || !f.length) throw noSteps(name, 'no step of each foot that repeats was found in it');
  if (l.length > 1 || f.length > 1) throw noSteps(name, 'its feet do not take turns');
  return { m: r.m, frames: r.n, stands: { L: l[0], R: f[0] }, way: splitWay(r.m, rig, fps).at };
}

/** A clip (of the project, an armature or the library) as the gait of somebody. */
export function clipGait(doc: SceneDoc, actorId: string, clip: string): GaitDef {
  const meta = requireActor(doc, actorId);
  if (!isHumanoidKind(meta.kind))
    throw new OperatorError(
      `Clips to walk by are for people: '${meta.name}' is a ${meta.kind} (gaits: walk, trot, gallop or auto)`,
      'INVALID_PARAMS',
    );
  const source = motionSource(doc, clip);
  const rig = motionRig(skeletonOf(doc, doc.getObject(meta.id)!));
  if (missingSlots(source.rig.slots).length)
    throw new OperatorError(
      `The bones of '${source.name}' are not recognised: put it on a figure with mocap.retarget and a source_map, ` +
        'then name that figure here',
      'INVALID_PARAMS',
    );
  const fps = doc.getScene().fps;
  const frames = Math.min(MAX_FRAMES, Math.round(source.to - source.from) + 1);
  if (frames < 8) throw noSteps(source.name, 'it is too short for two steps');
  let take = carryOver(source.read(source.from, frames), source.rig, rig);
  const gone = take.mid[take.frames - 1];
  if (Math.hypot(gone[0] - take.mid[0][0], gone[1] - take.mid[0][1]) < 0.2 * rig.height)
    take = offTheBelt(take, rig);
  const { m, frames: n, stands, way } = roundOf(source.name, take, rig, fps);

  const t0 = stands.L[0];
  const [dx, dy] = [0, 1].map((c) => way[t0 + n][c] - way[t0][c]);
  const travel = Math.hypot(dx, dy);
  if (travel < LEAST_STRIDE * rig.height) throw noSteps(source.name, 'it does not get anywhere');
  const turned = Math.atan2(way[t0 + 1][0] - way[t0 - 1][0], -(way[t0 + 1][1] - way[t0 - 1][1]));
  if (Math.abs(turned) > 50 * DEG) throw noSteps(source.name, 'it goes sideways or backwards');

  // the numbers of each leg
  const hipWide = Math.abs((rig.by.get(rig.slots.get('thigh.L' as Slot)!)!.head[0] as number) - rig.mid[0]);
  const widths: number[] = [];
  const held: number[] = [];
  const legs = {} as Record<Side, LegTiming>;
  const offsets: Record<string, number> = {};
  for (const S of SIDES) {
    const [a, b] = stands[S];
    offsets[S] = S === 'L' ? 0 : onGrid((a - t0) / n) % 1;
    const duty = clamp(onGrid((b - a + 1) / n), 3 / GRID, 13 / GRID);
    const foot = (i: number) => footOf(m, rig, S, i);
    const stand = Array.from({ length: b - a + 1 }, (_v, i) => foot(a + i));
    const air = Array.from({ length: Math.max(1, n - (b - a) - 1) }, (_v, i) => foot(b + 1 + i));
    const rest = rig.by.get(rig.slots.get(`foot.${S}` as Slot)!)!.head as Vec3;
    // the body is over the foot where the ankle is as far ahead of the hips as in standing
    const over = stand.findIndex((f) => -(f.at[1] - rig.mid[1]) <= -(rest[1] - rig.mid[1]));
    const inner = stand.slice(Math.floor(stand.length * 0.3), Math.ceil(stand.length * 0.6));
    const up = -middle(inner.map((f) => f.pitch));
    held.push(up > 8 * DEG ? up : 0);
    widths.push(Math.abs(mean(inner.map((f) => f.at[0])) - rig.mid[0]));
    const flat = (f: FootAt) => Math.abs(f.pitch + up) < 5 * DEG;
    const down = stand.findIndex(flat);
    const rolls = stand.findLastIndex(flat);
    const phase = (i: number) => onGrid(i / n);
    const high = Math.max(...air.map((f) => f.at[2])) - mean(inner.map((f) => f.at[2]));
    legs[S] = {
      duty,
      mid: clamp(over < 0 ? duty / 2 : over / n, 1 / GRID, duty - 1 / GRID),
      heelEnd: clamp(phase(Math.max(0, down)), 1 / GRID, duty / 2),
      toeStart: clamp(phase(rolls < 0 ? stand.length / 2 : rolls), duty / 2, duty - 2 / GRID),
      contactPitch: clamp(stand[0].pitch, -45 * DEG, 32 * DEG),
      liftPitch: clamp(-stand[stand.length - 1].pitch - Math.max(0, up), 8 * DEG, 70 * DEG),
      // (the swing of a step rises to about 0.72 of its handles)
      lift: clamp(high / 0.72 / rig.leg, 0.04, 0.6),
      kick: HUMAN_GAITS[duty < 0.5 ? 'run' : 'walk'].kick,
      toeOut: clamp(mean(inner.map((f) => f.out)), -20 * DEG, 45 * DEG),
    };
  }
  const size = meta.height;
  const heelUp = clamp(mean(held), 0, 45 * DEG);
  return {
    ...HUMAN_GAITS[legs.L.duty < 0.5 ? 'run' : 'walk'],
    ...legs.L,
    grid: GRID,
    offsets,
    legs,
    ...(heelUp ? { heelUp } : {}),
    width: clamp(mean(widths) / Math.max(0.01, hipWide), 0.1, 2.6),
    drop: 0,
    bob: 0,
    stride: travel / size,
    speed: ((travel / n) * fps) / Math.sqrt(size / HUMAN_SIZE),
    sampled: bodyOf(m, rig, t0, n),
  };
}

/** The height the speeds of the gaits are given for (desk/characters/gait.ts). */
const HUMAN_SIZE = 1.7;

const BODY = /^(hips|spine|chest|neck|head|shoulder|upper_arm|forearm|hand)/;

/** How the body goes through one round, by the phase. */
function bodyOf(m: BodyMotion, rig: MotionRig, from: number, n: number): (phi: number) => BodyAt {
  const own = cutMotion(m, from, from + n);
  const bones = bonesOf(own, rig);
  const slotOf = new Map([...rig.slots].map(([s, b]) => [b, s]));
  const turns = [...bones.rot].filter(([b]) => BODY.test(slotOf.get(b) ?? ''));
  for (const [, v] of turns) for (let i = 1; i <= n; i++) v[i] = nearestEuler(v[i], v[i - 1]) as Vec3;
  const hips = bones.location.map((p) => rotateVec3ByQuat(rig.rest.get(bones.hips)!.q, p));
  const beside = mean(hips.slice(0, n).map((p) => p[0]));
  const between = (v: readonly Vec3[], phi: number): Vec3 => {
    const x = fraction(phi) * n;
    const i = Math.min(n - 1, Math.floor(x));
    return [0, 1, 2].map((c) => v[i][c] + (v[i + 1][c] - v[i][c]) * (x - i)) as Vec3;
  };
  return (phi) => {
    const p = between(hips, phi);
    return {
      rot: Object.fromEntries(turns.map(([b, v]) => [b, between(v, phi)])),
      side: (p[0] - beside) / rig.leg,
      up: p[2] / rig.leg,
    };
  };
}

/** What `gait` of a movement names: a gait, or a clip to go by. */
export function gaitNamed(doc: SceneDoc, actorId: string, gait: string): { gait: string; steps?: GaitDef } {
  if ((ACTOR_GAITS as readonly string[]).includes(gait)) return { gait };
  return { gait: 'walk', steps: clipGait(doc, actorId, gait) };
}
