import {
  computePose,
  identity4,
  type ArmatureData,
  type PoseBone,
  type PoseChannels,
  type Vec3,
} from '@3d-editor/core';
import { roleOf, sideOf, type BoneRole } from './bone-shapes';

/*
 * Small pictures of poses: the rig's bones as thick strokes, the near side lighter. Drawn from the bones
 * alone, so a library of poses and a moving clip cost nothing to show.
 */

export interface Limb {
  bone: string;
  role: BoneRole;
  side: 'L' | 'R' | null;
  a: Vec3;
  b: Vec3;
}

const IDENTITY = identity4();

/** The bones of a rig in a pose, in the armature's space; those that only follow others are left out. */
export function limbsOf(arm: ArmatureData, pose: PoseChannels, skip: (bone: string) => boolean): Limb[] {
  const posed = computePose({ ...arm, pose_position: 'POSE' }, pose as Record<string, PoseBone>, {
    frame: 1,
    armatureMatrix: IDENTITY,
    getWorldMatrix: () => null,
  });
  const out: Limb[] = [];
  for (const name of posed.order) {
    const role = roleOf(name);
    if (role === 'root' || skip(name)) continue;
    const b = posed.bones.get(name)!;
    const m = b.matrix;
    const a: Vec3 = [m[12], m[13], m[14]];
    out.push({
      bone: name,
      role,
      side: sideOf(name),
      a,
      b: [a[0] + m[4] * b.length, a[1] + m[5] * b.length, a[2] + m[6] * b.length],
    });
  }
  return out;
}

/**
 * One hand by itself, seen from the palm with the fingers up and turned enough that the way they bend
 * shows.
 */
export function handLimbs(
  arm: ArmatureData,
  pose: PoseChannels,
  skip: (bone: string) => boolean,
  side: 'L' | 'R',
): Limb[] {
  const posed = computePose({ ...arm, pose_position: 'POSE' }, pose as Record<string, PoseBone>, {
    frame: 1,
    armatureMatrix: IDENTITY,
    getWorldMatrix: () => null,
  });
  const palm = posed.order.find((b) => /^hand/i.test(b) && sideOf(b) === side);
  if (!palm) return [];
  const m = posed.bones.get(palm)!.matrix;
  const local = (p: Vec3): Vec3 => {
    const d = [p[0] - m[12], p[1] - m[13], p[2] - m[14]];
    const along = (c: number) => d[0] * m[c] + d[1] * m[c + 1] + d[2] * m[c + 2];
    return [along(8), along(0), along(4)];
  };
  const list = limbsOf(arm, pose, skip)
    .filter((l) => l.side === side && (l.bone === palm || (l.role === 'digit' && !/toe/i.test(l.bone))))
    .map((l) => ({ ...l, a: local(l.a), b: local(l.b) }));
  // the palm ends where the fingers begin
  const knuckle = list.filter((l) => /^(index|middle|ring|pinky)[._]?1/i.test(l.bone)).map((l) => l.a);
  const mean = (i: number) => knuckle.reduce((t, p) => t + p[i], 0) / knuckle.length;
  if (knuckle.length) for (const l of list) if (l.bone === palm) l.b = [mean(0), mean(1), mean(2) * 0.75];
  return list;
}

/** Turns the figure a little, so that what reaches forward shows: from the front, a third to its side. */
const turn = 0.62;
export const project = (p: Vec3): [number, number, number] => [
  p[0] * Math.cos(turn) + p[1] * Math.sin(turn),
  -p[2] - 0.12 * (p[1] * Math.cos(turn) - p[0] * Math.sin(turn)),
  p[1] * Math.cos(turn) - p[0] * Math.sin(turn),
];

/** Stroke widths by role, in body heights. */
const WIDTH: Record<BoneRole, number> = {
  root: 0,
  trunk: 0.13,
  head: 0.06,
  limb: 0.062,
  end: 0.05,
  digit: 0.018,
  other: 0.05,
};

export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A frame that holds figures, with a margin; as high as `least` at least, so that a crouch looks low. */
export function frameOf(
  figures: readonly (readonly Limb[])[],
  least: number,
  aspect = 0.82,
  floor = true,
): Frame {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const limbs of figures)
    for (const l of limbs)
      for (const p of [l.a, l.b]) {
        const [x, y] = project(p);
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
  if (!(x1 >= x0)) return { x: 0, y: 0, w: 1, h: 1 };
  const pad = floor ? least * 0.09 : (y1 - y0) * 0.2;
  y1 = (floor ? Math.max(y1, 0) : y1) + pad;
  y0 = Math.min(y0 - pad, y1 - least);
  const h = Math.max(y1 - y0, (x1 - x0 + 2 * pad) / aspect);
  const w = h * aspect;
  return { x: (x0 + x1) / 2 - w / 2, y: y1 - h, w, h };
}

const mid = (a: Vec3, b: Vec3, t: number): Vec3 => a.map((v, i) => v + (b[i] - v) * t) as Vec3;

const depth = (l: Limb) => project(l.a)[2] + project(l.b)[2];

const TONE = { L: '#8fbdf2', R: '#eb9a93', mid: '#d9d2c3' } as const;

/** The strokes of a figure, far ones first and darker. */
export function strokes(limbs: readonly Limb[], height: number, digits = false) {
  const list = limbs.filter((l) => digits || l.role !== 'digit').sort((a, b) => depth(b) - depth(a));
  const palm = digits ? limbs.find((l) => l.role !== 'digit') : undefined;
  const unit = palm ? Math.hypot(...palm.a.map((v, i) => palm.b[i] - v)) : height;
  return list.map((l) => {
    const skull = /^head/i.test(l.bone);
    const [x1, y1] = project(l.a);
    const [x2, y2] = project(skull ? mid(l.a, l.b, 0.72) : l.b);
    // a hand by itself is drawn in the measure of its palm
    const share = digits ? (l.role === 'digit' ? 0.3 : 0.95) : skull ? 0.135 : WIDTH[l.role];
    const w = share * unit;
    return { l, x1, y1, x2, y2, w, color: TONE[l.side ?? 'mid'] };
  });
}

/** The figure as a small picture. */
export function Figure({
  limbs,
  height,
  digits,
  aspect,
}: {
  limbs: readonly Limb[];
  height: number;
  digits?: boolean;
  aspect?: number;
}) {
  const f = frameOf([limbs], digits ? 0 : height * 1.02, aspect, !digits);
  const list = strokes(limbs, height, digits);
  return (
    <svg viewBox={`${f.x} ${f.y} ${f.w} ${f.h}`} aria-hidden="true">
      {/* the edge of all first, so that the parts of the body join */}
      <g stroke="#17191c" stroke-linecap="round">
        {list.map((s) => (
          <line
            key={s.l.bone}
            x1={s.x1}
            y1={s.y1}
            x2={s.x2}
            y2={s.y2}
            stroke-width={s.w + f.h * (digits ? 0.05 : 0.028)}
          />
        ))}
      </g>
      <g stroke-linecap="round">
        {list.map((s) => (
          <line key={s.l.bone} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} stroke={s.color} stroke-width={s.w} />
        ))}
      </g>
    </svg>
  );
}

export const figureHeight = (limbs: readonly Limb[]): number =>
  limbs.reduce((h, l) => Math.max(h, l.a[2], l.b[2]), 0.1);
