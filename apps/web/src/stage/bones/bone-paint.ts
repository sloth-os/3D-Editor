import {
  boneJoints,
  boneRestMatrix,
  multiply4,
  transformPoint3,
  type BoneData,
  type BoneEnd,
  type Mat4,
  type Vec3,
} from '@3d-editor/core';
import { sideOf, type Pixel } from '../bone-shapes';
import { bonesIn, endKey } from './bone-state';

/* A skeleton at rest on the screen: bones as slim octahedra, joints as dots to take hold of. */

export interface FlatBone {
  name: string;
  head: Pixel;
  tail: Pixel;
  /** The four corners near the head. */
  waist: Pixel[];
  /** The ends of its X and Z axes, drawn from the middle. */
  axes: [Pixel, Pixel, Pixel];
}
export interface FlatJoint {
  ends: BoneEnd[];
  at: Pixel;
}
export interface FlatSkeleton {
  bones: FlatBone[];
  joints: FlatJoint[];
}

export function flatten(
  bones: readonly BoneData[],
  world: Readonly<Mat4>,
  project: (p: Vec3) => Pixel,
): FlatSkeleton {
  const flat = bones.map((b): FlatBone => {
    const { matrix, length: l } = boneRestMatrix(b.head, b.tail, b.roll);
    const m = multiply4(world, matrix);
    const at = (x: number, y: number, z: number) => project(transformPoint3(m, [x, y, z]));
    const w = l * 0.085;
    return {
      name: b.name,
      head: at(0, 0, 0),
      tail: at(0, l, 0),
      waist: [at(w, l * 0.14, 0), at(0, l * 0.14, w), at(-w, l * 0.14, 0), at(0, l * 0.14, -w)],
      axes: [at(0, l * 0.5, 0), at(l * 0.25, l * 0.5, 0), at(0, l * 0.5, l * 0.25)],
    };
  });
  const joints = boneJoints(bones).map((j) => ({ ends: j.ends, at: project(transformPoint3(world, j.at)) }));
  return { bones: flat, joints };
}

export const seen = (p: Pixel) => p.z > -1 && p.z < 1;

/** The joint nearest to a place, within `reach` pixels; chosen ones go first where several lie together. */
export function jointAt(
  s: FlatSkeleton,
  x: number,
  y: number,
  reach: number,
  chosen: ReadonlySet<string> = new Set(),
): FlatJoint | null {
  let best: { joint: FlatJoint; far: number } | null = null;
  for (const joint of s.joints) {
    if (!seen(joint.at)) continue;
    const mine = joint.ends.some((e) => chosen.has(endKey(e.bone, e.end)));
    const far = Math.hypot(joint.at.x - x, joint.at.y - y);
    if (far <= reach && (!best || far - (mine ? 3 : 0) < best.far))
      best = { joint, far: far - (mine ? 3 : 0) };
  }
  return best?.joint ?? null;
}

/** The bone nearest to a place, within `reach` pixels of its middle line. */
export function boneAt(s: FlatSkeleton, x: number, y: number, reach: number): string | null {
  let best: { name: string; far: number } | null = null;
  for (const { name, head: a, tail: b, waist } of s.bones) {
    if (!seen(a) || !seen(b)) continue;
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const l = dx * dx + dy * dy;
    const t = l > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l)) : 0;
    // (thick bones are hit within their shape)
    const w = Math.max(...waist.map((q) => Math.hypot(q.x - a.x - dx * 0.14, q.y - a.y - dy * 0.14)));
    const thick = w * (t < 0.14 ? t / 0.14 : 1 - (t - 0.14) / 0.86);
    const far = Math.max(0, Math.hypot(a.x + dx * t - x, a.y + dy * t - y) - thick);
    if (far <= reach && (!best || far < best.far)) best = { name, far };
  }
  return best?.name ?? null;
}

const SIDE = { L: '#5ea7ff', R: '#ff7a70', mid: '#ffd166' } as const;
const CHOSEN = '#ffffff';
const ACTIVE = '#ff9a3c';

export function paintSkeleton(
  g: CanvasRenderingContext2D,
  s: FlatSkeleton,
  bones: readonly BoneData[],
  o: {
    ends: ReadonlySet<string>;
    active: string | null;
    hover: string | null;
    names: boolean;
    axes: boolean;
  },
): void {
  g.lineJoin = g.lineCap = 'round';
  const at = new Map(s.bones.map((b) => [b.name, b]));
  const whole = new Set(bonesIn(bones, o.ends));
  // what hangs on a bone without touching it
  g.setLineDash([3, 4]);
  g.lineWidth = 1;
  g.strokeStyle = '#c8c8c8';
  g.globalAlpha = 0.55;
  g.beginPath();
  for (const b of bones) {
    const parent = b.parent !== null && !b.use_connect ? at.get(b.parent) : undefined;
    const mine = at.get(b.name);
    if (!parent || !mine || !seen(parent.tail) || !seen(mine.head)) continue;
    g.moveTo(parent.tail.x, parent.tail.y);
    g.lineTo(mine.head.x, mine.head.y);
  }
  g.stroke();
  g.setLineDash([]);
  const rank = (n: string) => (n === o.active && whole.has(n) ? 2 : whole.has(n) ? 1 : 0);
  for (const b of [...s.bones].sort((p, q) => rank(p.name) - rank(q.name))) {
    if (!seen(b.head) || !seen(b.tail)) continue;
    const side = sideOf(b.name);
    const on = rank(b.name);
    const colour = on === 2 ? ACTIVE : on ? CHOSEN : side ? SIDE[side] : SIDE.mid;
    const hover = b.name === o.hover;
    g.fillStyle = colour;
    g.globalAlpha = on ? 0.3 : hover ? 0.28 : 0.16;
    for (let i = 0; i < 4; i++) {
      const [p, q] = [b.waist[i], b.waist[(i + 1) % 4]];
      g.beginPath();
      g.moveTo(b.head.x, b.head.y);
      g.lineTo(p.x, p.y);
      g.lineTo(b.tail.x, b.tail.y);
      g.lineTo(q.x, q.y);
      g.closePath();
      g.fill();
    }
    const line = () => {
      g.beginPath();
      for (const p of b.waist) {
        g.moveTo(b.head.x, b.head.y);
        g.lineTo(p.x, p.y);
        g.lineTo(b.tail.x, b.tail.y);
      }
      b.waist.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      g.closePath();
      g.stroke();
    };
    const w = on || hover ? 1.8 : 1.2;
    g.globalAlpha = 0.5;
    g.strokeStyle = '#101010';
    g.lineWidth = w + 1.8;
    line();
    g.globalAlpha = on || hover ? 1 : 0.85;
    g.strokeStyle = colour;
    g.lineWidth = w;
    line();
    if (o.axes || (on === 2 && !o.names)) {
      const [mid, x, z] = b.axes;
      for (const [to, c, name] of [
        [x, '#ff5a5a', 'X'],
        [z, '#6aa8ff', 'Z'],
      ] as const) {
        g.strokeStyle = c;
        g.fillStyle = c;
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(mid.x, mid.y);
        g.lineTo(to.x, to.y);
        g.stroke();
        g.font = '10px system-ui, sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const l = Math.hypot(to.x - mid.x, to.y - mid.y) || 1;
        g.fillText(name, to.x + ((to.x - mid.x) / l) * 8, to.y + ((to.y - mid.y) / l) * 8);
      }
    }
  }
  g.globalAlpha = 1;
  for (const j of s.joints) {
    if (!seen(j.at)) continue;
    const on = j.ends.some((e) => o.ends.has(endKey(e.bone, e.end)));
    g.beginPath();
    g.arc(j.at.x, j.at.y, on ? 5 : 3.8, 0, 7);
    g.fillStyle = '#101010';
    g.globalAlpha = 0.8;
    g.fill();
    g.beginPath();
    g.arc(j.at.x, j.at.y, on ? 3.8 : 2.5, 0, 7);
    g.fillStyle = on ? ACTIVE : '#d8d8d8';
    g.globalAlpha = 1;
    g.fill();
  }
  const named = o.names ? s.bones : s.bones.filter((b) => b.name === o.hover || b.name === o.active);
  for (const b of named) {
    if (!seen(b.head) || !seen(b.tail)) continue;
    label(g, b.name, (b.head.x + b.tail.x) / 2 + 10, (b.head.y + b.tail.y) / 2);
  }
}

function label(g: CanvasRenderingContext2D, text: string, at: number, y: number): void {
  g.font = '11px system-ui, sans-serif';
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  const w = g.measureText(text).width + 10;
  // (whole at the edge of the picture too)
  const x = Math.max(4, Math.min(at, g.canvas.width / (window.devicePixelRatio || 1) - w - 4));
  g.fillStyle = 'rgba(16,16,16,0.82)';
  g.beginPath();
  g.roundRect(x, y - 9, w, 18, 4);
  g.fill();
  g.fillStyle = '#eee';
  g.fillText(text, x + 5, y + 0.5);
}
