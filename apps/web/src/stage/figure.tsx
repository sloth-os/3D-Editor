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
  trunk: 0.15,
  head: 0.1,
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
export function frameOf(figures: readonly (readonly Limb[])[], least: number, aspect = 0.82): Frame {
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
  const pad = least * 0.09;
  y1 = Math.max(y1, 0) + pad;
  y0 = Math.min(y0 - pad, y1 - least);
  const h = Math.max(y1 - y0, (x1 - x0 + 2 * pad) / aspect);
  const w = h * aspect;
  return { x: (x0 + x1) / 2 - w / 2, y: y1 - h, w, h };
}

const depth = (l: Limb) => project(l.a)[2] + project(l.b)[2];

const TONE = { L: '#8fbdf2', R: '#eb9a93', mid: '#d9d2c3' } as const;

/** The strokes of a figure, far ones first and darker. */
export function strokes(limbs: readonly Limb[], height: number, digits = false) {
  const list = limbs.filter((l) => digits || l.role !== 'digit').sort((a, b) => depth(b) - depth(a));
  return list.map((l) => {
    const [x1, y1] = project(l.a);
    const [x2, y2] = project(l.b);
    return { l, x1, y1, x2, y2, w: WIDTH[l.role] * height, color: TONE[l.side ?? 'mid'] };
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
  const f = frameOf([limbs], digits ? 0 : height * 1.02, aspect);
  const thick = digits ? 2.6 : 1;
  return (
    <svg viewBox={`${f.x} ${f.y} ${f.w} ${f.h}`} aria-hidden="true">
      {strokes(limbs, height, digits).map((s) => (
        <g key={s.l.bone} stroke-linecap="round">
          <line
            x1={s.x1}
            y1={s.y1}
            x2={s.x2}
            y2={s.y2}
            stroke="#1b1b1b"
            stroke-width={s.w * thick + (digits ? 0.004 : 0.02) * height}
          />
          <line x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} stroke={s.color} stroke-width={s.w * thick * 0.92} />
        </g>
      ))}
    </svg>
  );
}

export const figureHeight = (limbs: readonly Limb[]): number =>
  limbs.reduce((h, l) => Math.max(h, l.a[2], l.b[2]), 0.1);
