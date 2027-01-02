import type { Mat4, Vec3 } from '../math/types';
import { invert4, multiply4 } from '../math/mat4';
import { normalize3, transformDirection3, transformPoint3 } from '../math/vec3';
import type { SceneDoc } from '../doc/scene-doc';
import type { ArmatureData, ObjectData } from '../doc/types';
import { treadUnder, type GroundUnder } from '../desk/characters/tread';
import { FrameState, withoutFixes } from '../eval/frame-state';
import { poseBonePath } from '../armature/edit';
import { nearestEuler } from '../anim/nla';
import { OperatorError } from '../operators/context';
import { HUMANOID_KINDS, type ActorKind } from '../desk/characters/types';
import { legFrame, legRigs, solveLeg, type LegRig } from '../desk/characters/gait';
import { restMatrices, vadd, type ActorMeta } from '../desk/characters/rig';
import { writeValues } from './act/apply';

/*
 * Feet that stand: after clips were blended, layered or played on a figure they were not made for,
 * feet sink into the ground or slide on it. For every leg the frames are found in which it stands;
 * there its foot is held where it first stood and never lower than the ground, and the knee follows.
 */

export interface GroundOptions {
  from: number;
  to: number;
  /** World height of the ground; without it the figure's own origin. */
  ground?: number;
  /** What is under a foot at a place (a film's sets): every stand is set on that, the body goes along (people). */
  under?: GroundUnder;
  /** Changes nothing where that is flat, at the height the figure stands on. */
  uneven?: boolean;
  /** Hold standing feet in place (else only sinking feet are lifted). */
  hold: boolean;
  /** Fastest a foot may slide and still count as standing, m/s for a figure of 1.7 m. */
  slide: number;
  /** Frames in which the correction comes and goes beside a stand. */
  ease: number;
}

export interface GroundedLeg {
  foot: string;
  /** Stands found: first and last frame. */
  stands: [number, number][];
  /** Farthest a foot was moved to stand still, and deepest it was under the ground (m). */
  slid: number;
  sunk: number;
}

const smooth = (u: number) => u * u * (3 - 2 * u);
const col = (m: Readonly<Mat4>, i: number): Vec3 => [m[4 * i], m[4 * i + 1], m[4 * i + 2]];

/** Points of a foot that touch the ground at rest: heel, ball and tip (character space). */
export function solePoints(leg: LegRig, tip: Vec3): Vec3[] {
  const behind = 0.45 * leg.footLen;
  return [
    [leg.end[0], leg.end[1] + (leg.toe ? behind : 0), 0],
    [leg.tip[0], leg.tip[1], 0],
    [tip[0], tip[1], 0],
  ];
}

export function groundFeet(
  doc: SceneDoc,
  meta: ActorMeta,
  o: GroundOptions,
): { legs: GroundedLeg[]; keys: number } {
  const arm = doc.getArmature(meta.armature)!;
  const family = HUMANOID_KINDS.includes(meta.kind as ActorKind) ? 'humanoid' : 'quadruped';
  const legs = legRigs(arm, family);
  if (!legs.length)
    throw new OperatorError(`'${meta.name}' has no legs that can be set down`, 'INVALID_PARAMS');
  const rest = restMatrices(arm.bones);
  const fps = doc.getScene().fps;
  const n = o.to - o.from + 1;
  // (what is keyed here lies under the corrections again)
  const beneath = { preview: withoutFixes(meta.id) };
  const frames = Array.from({ length: n }, (_v, i) => {
    const fs = new FrameState(doc, o.from + i, null, beneath);
    const world = fs.world(meta.id)!;
    const inv = invert4(world);
    const bones = new Map<string, Mat4>();
    for (const leg of legs)
      for (const b of [leg.parent, leg.upper, leg.lower, leg.foot, leg.toe])
        if (b && !bones.has(b)) bones.set(b, multiply4(inv, fs.boneMatrix(meta.id, b)!.matrix));
    return { world, inv, bones };
  });
  const out: GroundedLeg[] = [];
  let keys = 0;
  const treads =
    o.under && family === 'humanoid' ? onTreads(legs, frames, rest, arm, meta, fps, o.under, o.slide) : null;
  if (o.uneven && !treads) return { legs: out, keys };
  // the body goes up and down with its feet, as far as both can still stand
  const lift = treads?.lift;
  const bodyOf = (i: number): Vec3 => transformDirection3(frames[i].inv, [0, 0, lift?.[i] ?? 0]);
  const moved = (m: Mat4, by: Vec3): Mat4 =>
    Object.assign([...m], { 12: m[12] + by[0], 13: m[13] + by[1], 14: m[14] + by[2] }) as unknown as Mat4;
  for (const leg of legs) {
    const set = treads?.legs.get(leg.id);
    const toe = leg.toe ? arm.bones.find((b) => b.name === leg.toe) : undefined;
    const points = solePoints(leg, (toe?.tail ?? leg.tip) as Vec3);
    const size = meta.height / 1.7;
    // the lowest point of the foot at each frame, in the world
    const seen = frames.map((f, i) => {
      const delta = (b: string) => multiply4(f.bones.get(b)!, invert4(rest.get(b)!.matrix));
      const foot = delta(leg.foot);
      const last = leg.toe ? delta(leg.toe) : foot;
      const at = points.map((p, j) => transformPoint3(f.world, transformPoint3(j === 2 ? last : foot, p)));
      const floor = (o.ground ?? f.world[14]) + (set?.base[i] ?? 0);
      const low = at.reduce((a, p) => (p[2] < a[2] ? p : a));
      return { i, at, floor, low };
    });
    const speed = (i: number): number => {
      const a = seen[Math.max(0, i - 1)];
      const b = seen[Math.min(n - 1, i + 1)];
      const span = b.i - a.i;
      if (!span) return 0;
      // the slowest of the points: a foot that rolls over its ball stands on it
      return Math.min(...a.at.map((p, j) => (Math.hypot(b.at[j][0] - p[0], b.at[j][1] - p[1]) * fps) / span));
    };
    const down = seen.map(
      (s) => s.low[2] < s.floor + 0.012 * size && (!o.hold || speed(s.i) < o.slide * size),
    );
    const stands: [number, number][] = [];
    for (let i = 0; i < n; i++)
      if (down[i]) {
        const a = i;
        while (i + 1 < n && down[i + 1]) i++;
        if (i - a >= 2 || a === 0 || i === n - 1) stands.push([a, i]);
      }
    // how far each frame's foot is moved
    const move: Vec3[] = seen.map((s) => [0, 0, Math.max(0, s.floor - s.low[2])]);
    const sunk = Math.max(0, ...move.map((m) => m[2]));
    if (set)
      move.forEach((m, i) => {
        m[0] += set.move[i][0];
        m[1] += set.move[i][1];
        m[2] += set.move[i][2];
      });
    let slid = 0;
    if (o.hold) {
      const share = new Float64Array(n);
      for (const [a, b] of stands) {
        // the point it stands on may change from heel to ball: the pull adds up what each point slides
        const pull: [number, number][] = [[0, 0]];
        for (let i = a + 1; i <= b; i++) {
          const [p, q] = [seen[i - 1], seen[i]];
          const j = q.at.reduce((best, x, k) => (x[2] < q.at[best][2] - 1e-4 ? k : best), 0);
          const last = pull[pull.length - 1];
          pull.push([last[0] - (q.at[j][0] - p.at[j][0]), last[1] - (q.at[j][1] - p.at[j][1])]);
        }
        // so that neither end of a stand is torn far away, the middle one stays where it was
        const mid = pull[a === 0 ? 0 : b === n - 1 ? pull.length - 1 : pull.length >> 1];
        const put = (i: number, p: readonly [number, number], w: number) => {
          if (i < 0 || i >= n || w <= share[i]) return;
          share[i] = w;
          move[i][0] = (set?.move[i][0] ?? 0) + (p[0] - mid[0]) * w;
          move[i][1] = (set?.move[i][1] ?? 0) + (p[1] - mid[1]) * w;
        };
        pull.forEach((p, k) => {
          put(a + k, p, 1);
          slid = Math.max(slid, Math.hypot(p[0] - mid[0], p[1] - mid[1]));
        });
        for (let e = 1; e <= o.ease; e++) {
          const w = smooth(1 - e / (o.ease + 1));
          put(a - e, pull[0], w);
          put(b + e, pull[pull.length - 1], w);
        }
      }
    }
    out.push({ foot: leg.foot, stands: stands.map(([a, b]) => [o.from + a, o.from + b]), slid, sunk });
    if (slid < 5e-4 && sunk < 5e-4 && !set) continue;
    const bones = [leg.upper, leg.lower, leg.foot, ...(leg.toe ? [leg.toe] : [])];
    const values: Record<string, Vec3[]> = Object.fromEntries(bones.map((b) => [b, []]));
    frames.forEach((f, i) => {
      const foot = f.bones.get(leg.foot)!;
      const shift = transformDirection3(f.inv, move[i]);
      const upper = f.bones.get(leg.upper)!;
      const tipped = (d: Vec3): Vec3 =>
        set && set.slope[i]
          ? transformDirection3(f.inv, tip(transformDirection3(f.world, d), set.slope[i]))
          : d;
      const s = solveLeg(
        leg,
        legFrame(leg, lift ? moved(f.bones.get(leg.parent)!, bodyOf(i)) : f.bones.get(leg.parent)!),
        vadd([foot[12], foot[13], foot[14]], shift),
        normalize3(tipped(col(foot, 1))),
        // square to the knee's axis
        [upper[1], -upper[0], 0],
        leg.toe ? normalize3(tipped(col(f.bones.get(leg.toe)!, 1))) : null,
      );
      const now: Record<string, Vec3> = { [leg.upper]: s.upper, [leg.lower]: s.lower, [leg.foot]: s.foot };
      if (leg.toe) now[leg.toe] = s.toe;
      for (const b of bones) {
        const list = values[b];
        list.push(nearestEuler(now[b], list.length ? list[list.length - 1] : now[b]));
      }
    });
    for (const b of bones)
      for (let i = 0; i < 3; i++)
        keys += writeValues(
          doc,
          { target_id: meta.id, path: poseBonePath(b, 'rotation_euler'), index: i },
          o.from,
          values[b].map((v) => v[i]),
          0.0015,
        );
  }
  const hips = lift && rest.get('hips');
  if (hips && lift.some((v) => Math.abs(v) > 5e-4)) {
    const inv = invert4(hips.matrix);
    const at = frames.map((_f, i): Vec3 => {
      const now = (new FrameState(doc, o.from + i).get<ObjectData>('object', meta.id)?.pose?.bones.hips
        ?.location ?? [0, 0, 0]) as Vec3;
      return vadd(now, transformDirection3(inv, bodyOf(i)));
    });
    for (let i = 0; i < 3; i++)
      keys += writeValues(
        doc,
        { target_id: meta.id, path: poseBonePath('hips', 'location'), index: i },
        o.from,
        at.map((v) => v[i]),
        0.0006 * meta.height,
      );
  }
  return { legs: out, keys };
}

/** A direction tipped up by so much where it points. */
function tip(d: Vec3, a: number): Vec3 {
  const along = Math.hypot(d[0], d[1]);
  if (along < 1e-6) return d;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  const go = (along * c - d[2] * s) / along;
  return [d[0] * go, d[1] * go, along * s + d[2] * c];
}

interface LegOnTreads {
  /** How much higher than the figure's own ground a foot stands that is already where it should be. */
  base: Float64Array;
  /** How far the foot goes, and how it is tipped, at every frame. */
  move: Vec3[];
  slope: Float64Array;
}

/**
 * The treads under the stands of some legs; null where everybody stands on flat ground at their own height already. A
 * foot that was recorded on a stair is set on the tread it is near, one that was recorded on a floor on what is there
 * now.
 */
function onTreads(
  legs: readonly LegRig[],
  frames: readonly { world: Mat4; bones: Map<string, Mat4> }[],
  rest: ReturnType<typeof restMatrices>,
  arm: ArmatureData,
  meta: ActorMeta,
  fps: number,
  under: GroundUnder,
  slide: number,
): { lift: Float64Array; legs: Map<string, LegOnTreads> } | null {
  const n = frames.length;
  const size = meta.height / 1.7;
  const out = new Map<string, LegOnTreads>();
  const rises: Float64Array[] = [];
  const short: Float64Array[] = [];
  let uneven = false;
  for (const leg of legs) {
    const toe = leg.toe ? arm.bones.find((b) => b.name === leg.toe) : undefined;
    const points = solePoints(leg, (toe?.tail ?? leg.tip) as Vec3);
    const inv = invert4(rest.get(leg.foot)!.matrix);
    const toeInv = leg.toe ? invert4(rest.get(leg.toe)!.matrix) : inv;
    const at = frames.map((f) => {
      const foot = multiply4(f.world, multiply4(f.bones.get(leg.foot)!, inv));
      const last = leg.toe ? multiply4(f.world, multiply4(f.bones.get(leg.toe)!, toeInv)) : foot;
      return points.map((p, j) => transformPoint3(j === 2 ? last : foot, p));
    });
    const low = at.map((p) => Math.min(...p.map((q) => q[2])));
    // (looked for from step to step: a take recorded on a floor may go up a whole hill)
    let was = Math.max(low[0], frames[0].world[14]);
    const height = at.map((p) => {
      const h = under(p[1][0], p[1][1], was);
      if (h !== null) was = h;
      return h;
    });
    const still = (i: number): boolean => {
      const [a, b] = [Math.max(0, i - 1), Math.min(n - 1, i + 1)];
      return at[a].some(
        (p, j) => (Math.hypot(at[b][j][0] - p[0], at[b][j][1] - p[1]) * fps) / (b - a) < slide * size,
      );
    };
    const near = (i: number): 'own' | 'tread' | null => {
      if (height[i] !== null && Math.abs(low[i] - height[i]!) < 0.03 * size) return 'tread';
      return low[i] < frames[i].world[14] + 0.02 * size ? 'own' : null;
    };
    const stands: { a: number; b: number; base: number; move: Vec3; slope: number }[] = [];
    for (let i = 0; i < n; i++) {
      if (n < 2 || !near(i) || !still(i)) continue;
      const a = i;
      while (i + 1 < n && near(i + 1) && still(i + 1)) i++;
      if (i - a < 2 && a > 0 && i < n - 1) continue;
      const mid = (a + i) >> 1;
      const [heel, ball, tipAt] = at[mid];
      const along = Math.hypot(tipAt[0] - heel[0], tipAt[1] - heel[1]);
      if (along < 1e-6) continue;
      const fwd: Vec3 = [(tipAt[0] - heel[0]) / along, (tipAt[1] - heel[1]) / along, 0];
      const ankle = transformPoint3(
        frames[mid].world,
        [12, 13, 14].map((k) => frames[mid].bones.get(leg.foot)![k]) as Vec3,
      );
      const far = (p: Vec3): number => (p[0] - ankle[0]) * fwd[0] + (p[1] - ankle[1]) * fwd[1];
      const sole = { heel: Math.max(0.01, -far(heel)), ball: far(ball), tip: far(tipAt) };
      const own = frames[mid].world[14];
      const foot: Vec3 = [ankle[0], ankle[1], near(mid) === 'tread' ? low[mid] : (height[mid] ?? own)];
      const t = treadUnder(under, foot, fwd, sole, 0.9 * Math.max(0.05, sole.ball));
      if (!t) continue;
      const base = near(mid) === 'tread' ? low[mid] - own : 0;
      const up = ankle[2] - low[mid];
      const on = t.shift - up * Math.sin(t.slope);
      const z = t.z - (own + base) + up * (Math.cos(t.slope) - 1);
      if (Math.abs(t.z - own) > 0.005 || t.slope) uneven = true;
      stands.push({ a, b: i, base, move: [fwd[0] * on, fwd[1] * on, z], slope: t.slope });
    }
    const set: LegOnTreads = {
      base: new Float64Array(n),
      move: at.map((): Vec3 => [0, 0, 0]),
      slope: new Float64Array(n),
    };
    for (let i = 0; i < n && stands.length; i++) {
      const k = stands.findIndex((s) => i <= s.b);
      const b = stands[k < 0 ? stands.length - 1 : k];
      const a = k > 0 && i < b.a ? stands[k - 1] : b;
      const u = a === b ? 1 : smooth((i - a.b) / (b.a - a.b));
      const mix = (p: number, q: number) => p + (q - p) * u;
      set.base[i] = mix(a.base, b.base);
      set.slope[i] = mix(a.slope, b.slope);
      set.move[i] = [0, 1, 2].map((c) => mix(a.move[c], b.move[c])) as Vec3;
      // a foot in the air goes over the edge before it
      if (a !== b && u > 0 && u < 1)
        set.move[i][2] += overEdges(at[i], set.move[i], under, 0.01 * size) * 4 * u * (1 - u);
    }
    out.set(leg.id, set);
    rises.push(Float64Array.from(set.move, (m) => m[2]));
    short.push(
      Float64Array.from(frames, (f, i) => {
        const hip = transformPoint3(f.world, transformPoint3(f.bones.get(leg.upper)!, [0, 0, 0]));
        const end = transformPoint3(f.world, transformPoint3(f.bones.get(leg.foot)!, [0, 0, 0]));
        const flat = Math.hypot(hip[0] - end[0] - set.move[i][0], hip[1] - end[1] - set.move[i][1]);
        const long = 0.998 * (leg.L1 + leg.L2) * Math.hypot(f.world[0], f.world[1], f.world[2]);
        // the highest the hips may go with this foot where it is
        return end[2] + set.move[i][2] + Math.sqrt(Math.max(0, long * long - flat * flat)) - hip[2];
      }),
    );
  }
  if (!uneven) return null;
  const mean = Float64Array.from(frames, (_f, i) => rises.reduce((s, r) => s + r[i], 0) / rises.length);
  const most = Float64Array.from(frames, (_f, i) =>
    Math.min(mean[i], ...short.map((r) => Math.max(r[i], mean[i] - 0.15 * size))),
  );
  // evened out over a few frames: a body has weight
  const w = Math.max(1, Math.round(fps / 8));
  const lift = most.map((_v, i) => {
    let [sum, k] = [0, 0];
    for (let j = Math.max(0, i - w); j <= Math.min(n - 1, i + w); j++, k++) sum += most[j];
    return sum / k;
  });
  return { lift, legs: out };
}

/** How much higher a foot has to be at a frame to pass over what is under it. */
function overEdges(points: readonly Vec3[], by: Vec3, under: GroundUnder, gap: number): number {
  let more = 0;
  for (const p of points) {
    const [x, y, z] = vadd(p, by);
    const h = under(x, y, z);
    if (h !== null) more = Math.max(more, h + gap - z);
  }
  return more;
}
