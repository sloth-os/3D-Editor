import type { Mat4, Vec3 } from '../math/types';
import { invert4, multiply4 } from '../math/mat4';
import { normalize3, transformDirection3, transformPoint3 } from '../math/vec3';
import type { SceneDoc } from '../doc/scene-doc';
import { FrameState } from '../eval/frame-state';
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
  const frames = Array.from({ length: n }, (_v, i) => {
    const fs = new FrameState(doc, o.from + i);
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
  for (const leg of legs) {
    const toe = leg.toe ? arm.bones.find((b) => b.name === leg.toe) : undefined;
    const points = solePoints(leg, (toe?.tail ?? leg.tip) as Vec3);
    const size = meta.height / 1.7;
    // the lowest point of the foot at each frame, in the world
    const seen = frames.map((f, i) => {
      const delta = (b: string) => multiply4(f.bones.get(b)!, invert4(rest.get(b)!.matrix));
      const foot = delta(leg.foot);
      const last = leg.toe ? delta(leg.toe) : foot;
      const at = points.map((p, j) => transformPoint3(f.world, transformPoint3(j === 2 ? last : foot, p)));
      const floor = o.ground ?? f.world[14];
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
          move[i][0] = (p[0] - mid[0]) * w;
          move[i][1] = (p[1] - mid[1]) * w;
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
    if (slid < 5e-4 && sunk < 5e-4) continue;
    const bones = [leg.upper, leg.lower, leg.foot, ...(leg.toe ? [leg.toe] : [])];
    const values: Record<string, Vec3[]> = Object.fromEntries(bones.map((b) => [b, []]));
    frames.forEach((f, i) => {
      const foot = f.bones.get(leg.foot)!;
      const shift = transformDirection3(f.inv, move[i]);
      const upper = f.bones.get(leg.upper)!;
      const s = solveLeg(
        leg,
        legFrame(leg, f.bones.get(leg.parent)!),
        vadd([foot[12], foot[13], foot[14]], shift),
        normalize3(col(foot, 1)),
        // square to the knee's axis
        [upper[1], -upper[0], 0],
        leg.toe ? normalize3(col(f.bones.get(leg.toe)!, 1)) : null,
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
  return { legs: out, keys };
}
