import {
  mirroredName,
  multiply4,
  transformPoint3,
  type ArmaturePose,
  type Mat4,
  type PoseBone,
  type Vec3,
} from '@3d-editor/core';

/*
 * What the viewport draws of a rig to take hold of: rings round the trunk, boxes at hands and feet, slim
 * bones for the limbs, small ones for fingers. As lines in world space; a projection makes them pixels,
 * and the same pixels are what a click is measured against.
 */

export type BoneRole = 'root' | 'trunk' | 'head' | 'limb' | 'end' | 'digit' | 'other';

export interface BoneShape {
  name: string;
  role: BoneRole;
  side: 'L' | 'R' | null;
  /** Closed or open lines, in world space. */
  lines: { points: Vec3[]; closed: boolean }[];
  head: Vec3;
  tail: Vec3;
}

const ROLES: [RegExp, BoneRole][] = [
  [/^root$/i, 'root'],
  [/^(?:hips|pelvis|spine|chest|torso|abdomen|belly)(?![a-z])/i, 'trunk'],
  [/^(?:head|neck|jaw)(?![a-z])/i, 'head'],
  [/^(?:hand|foot|paw|hoof|wrist|ankle)(?![a-z])/i, 'end'],
  [/^(?:thumb|index|middle|ring|pinky|finger|toe)/i, 'digit'],
  [/arm|leg|thigh|shin|calf|elbow|knee|shoulder/i, 'limb'],
];

export const roleOf = (bone: string): BoneRole => ROLES.find(([re]) => re.test(bone))?.[1] ?? 'other';

export function sideOf(bone: string): 'L' | 'R' | null {
  if (mirroredName(bone) === bone) return null;
  return /(^|[._\- ])[fbrh]?l(?:eft)?([._\- ]|$)|left/i.test(bone) ? 'L' : 'R';
}

/** The bone a helper follows (it is only turned by constraints on its own rig); null for a bone to pose. */
export function followedBone(rig: string, bone: Pick<PoseBone, 'constraints'> | undefined): string | null {
  const list = (bone?.constraints ?? []).filter((c) => !c.mute);
  if (!list.length || !list.every((c) => c.type.startsWith('COPY') && c.target === rig)) return null;
  return list[0].subtarget || null;
}

const circle = (m: Mat4, y: number, r: number, rz = r, n = 40): Vec3[] =>
  Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return transformPoint3(m, [Math.cos(a) * r, y, Math.sin(a) * rz]);
  });

/** Half widths of a ring round the body and where along the bone it lies, in body heights. */
const RINGS: Record<string, [number, number, number]> = {
  hips: [0.125, 0.095, 0.1],
  spine: [0.1, 0.078, 0.5],
  chest: [0.128, 0.09, 0.55],
  neck: [0.045, 0.045, 0.5],
  head: [0.078, 0.085, 0.55],
};

/**
 * The shapes of a posed rig in world space. `height`: that of the body at rest, for the sizes of the rings.
 * Bones for which `hidden` says so are left out.
 */
export function boneShapes(
  world: Readonly<Mat4>,
  pose: ArmaturePose,
  hidden: (name: string) => boolean = () => false,
): BoneShape[] {
  let height = 0;
  for (const b of pose.bones.values())
    if (!hidden(b.name)) height = Math.max(height, b.rest[14], (b.restTail ?? b.tail)[2]);
  const out: BoneShape[] = [];
  for (const name of pose.order) {
    if (hidden(name)) continue;
    const b = pose.bones.get(name)!;
    const m = multiply4(world, b.matrix);
    const at = (x: number, y: number, z: number) => transformPoint3(m, [x, y, z]);
    const l = b.length;
    const role = roleOf(name);
    const lines: BoneShape['lines'] = [];
    const ring = RINGS[name.toLowerCase()];
    if (role === 'root') {
      const r = Math.max(l, height * 0.17);
      lines.push({ points: circle(m, 0, 0, 0, 1), closed: false });
      // a ring on the floor with a point to the front (the built rigs look along −y; root lies along +y)
      const flat = Array.from({ length: 44 }, (_, i) => {
        const a = (i / 44) * 2 * Math.PI;
        return at(Math.cos(a) * r, Math.sin(a) * r, 0);
      });
      lines[0] = { points: flat, closed: true };
      lines.push({ points: [at(-r * 0.16, -r, 0), at(0, -r * 1.3, 0), at(r * 0.16, -r, 0)], closed: false });
    } else if (ring && height > 0) {
      lines.push({ points: circle(m, l * ring[2], ring[0] * height, ring[1] * height), closed: true });
    } else if (role === 'end') {
      // a box round the hand or the foot, a little longer than the bone
      const w = l * 0.3;
      const t = l * 0.2;
      const [y0, y1] = [l * 0.04, l * 1.12];
      const face = (y: number): Vec3[] => [at(-w, y, -t), at(w, y, -t), at(w, y, t), at(-w, y, t)];
      const [a, c] = [face(y0), face(y1)];
      lines.push({ points: a, closed: true }, { points: c, closed: true });
      a.forEach((p, i) => lines.push({ points: [p, c[i]], closed: false }));
    } else {
      // a slim octahedron from head to tail
      const w = l * (role === 'digit' ? 0.09 : 0.07);
      const waist = [at(w, l * 0.14, 0), at(0, l * 0.14, w), at(-w, l * 0.14, 0), at(0, l * 0.14, -w)];
      lines.push({ points: [at(0, 0, 0), waist[0], at(0, l, 0), waist[2]], closed: true });
      lines.push({ points: [at(0, 0, 0), waist[1], at(0, l, 0), waist[3]], closed: true });
    }
    out.push({ name, role, side: sideOf(name), lines, head: at(0, 0, 0), tail: at(0, l, 0) });
  }
  return out;
}

export interface Pixel {
  x: number;
  y: number;
  /** Outside −1…1: behind the camera or beyond the far plane. */
  z: number;
}

export interface ProjectedShape {
  name: string;
  lines: { points: Pixel[]; closed: boolean }[];
  head: Pixel;
  tail: Pixel;
}

const seen = (p: Pixel) => p.z > -1 && p.z < 1;

export function projectShapes(shapes: readonly BoneShape[], project: (p: Vec3) => Pixel): ProjectedShape[] {
  return shapes.map((s) => ({
    name: s.name,
    lines: s.lines.map((l) => ({ closed: l.closed, points: l.points.map(project) })),
    head: project(s.head),
    tail: project(s.tail),
  }));
}

function segment(px: number, py: number, a: Pixel, b: Pixel): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = dx * dx + dy * dy;
  const t = l > 0 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / l)) : 0;
  return Math.hypot(a.x + dx * t - px, a.y + dy * t - py);
}

/** The shape nearest to a place on the screen, within `reach` pixels. */
export function nearestShape(
  shapes: readonly ProjectedShape[],
  x: number,
  y: number,
  reach: number,
): { name: string; distance: number } | null {
  let best: { name: string; distance: number } | null = null;
  for (const s of shapes)
    for (const { points, closed } of s.lines)
      for (let i = closed ? 0 : 1; i < points.length; i++) {
        const a = points[(i + points.length - 1) % points.length];
        const b = points[i];
        if (!seen(a) || !seen(b)) continue;
        const d = segment(x, y, a, b);
        if (d <= reach && (!best || d < best.distance)) best = { name: s.name, distance: d };
      }
  return best;
}

/** The bone whose middle line is nearest to a place, within `reach` pixels: a click inside its shape. */
export function nearestMiddle(
  shapes: readonly ProjectedShape[],
  x: number,
  y: number,
  reach: number,
): string | null {
  const far = shapes
    .filter((s) => seen(s.head) && seen(s.tail))
    .map((s) => ({ name: s.name, distance: segment(x, y, s.head, s.tail) }))
    .sort((a, b) => a.distance - b.distance);
  return far.length && far[0].distance <= reach ? far[0].name : null;
}

/**
 * The chosen shape at a place of the screen: it goes before its neighbours there, so that what was chosen is
 * what a drag moves. A hand or a foot counts at its joint too, which it shares with the limb.
 */
export function chosenShapeAt(
  shapes: readonly ProjectedShape[],
  chosen: readonly string[],
  x: number,
  y: number,
  reach: number,
): string | null {
  const mine = shapes.filter((s) => chosen.includes(s.name));
  const joint = mine.find(
    (s) => roleOf(s.name) === 'end' && seen(s.head) && Math.hypot(s.head.x - x, s.head.y - y) <= reach * 1.5,
  );
  return joint?.name ?? nearestShape(mine, x, y, reach)?.name ?? null;
}

/** The shapes whose bone lies in a rectangle of the screen: its middle, or either end. */
export function shapesInRect(
  shapes: readonly ProjectedShape[],
  r: { x0: number; y0: number; x1: number; y1: number },
): string[] {
  const inside = (p: Pixel) => seen(p) && p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
  return shapes
    .filter(({ head: a, tail: b }) =>
      inside({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: Math.max(a.z, b.z) }),
    )
    .map((s) => s.name);
}
