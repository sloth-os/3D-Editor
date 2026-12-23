import type { Vec3 } from '@3d-editor/core';
import type { BoneShape, Pixel, ProjectedShape } from './bone-shapes';
import type { MotionPath } from './paths';

/** Colours by side, as animators know them: left blue, right red, the middle yellow. */
const SIDE = { L: '#5ea7ff', R: '#ff7a70', mid: '#ffd166' } as const;
const CHOSEN = '#ffffff';
const ACTIVE = '#ff9a3c';
const PAST = '#6fb1ff';
const FUTURE = '#ffab66';

const seen = (p: Pixel) => p.z > -1 && p.z < 1;

function trace(g: CanvasRenderingContext2D, points: readonly Pixel[], closed: boolean): void {
  let down = false;
  const all = closed ? [...points, points[0]] : points;
  for (const p of all) {
    if (!seen(p)) down = false;
    else if (down) g.lineTo(p.x, p.y);
    else {
      g.moveTo(p.x, p.y);
      down = true;
    }
  }
}

export function paintBones(
  g: CanvasRenderingContext2D,
  shapes: readonly BoneShape[],
  pixels: readonly ProjectedShape[],
  state: { chosen: readonly string[]; hover: string | null; pinned: readonly string[] },
): void {
  g.lineJoin = g.lineCap = 'round';
  const active = state.chosen[state.chosen.length - 1];
  const order = shapes
    .map((s, i) => ({ s, p: pixels[i], on: s.name === active ? 3 : state.chosen.includes(s.name) ? 2 : 0 }))
    .sort((a, b) => a.on - b.on);
  for (const { s, p, on } of order) {
    const hover = s.name === state.hover;
    const fine = s.role === 'digit' && !on && !hover;
    g.beginPath();
    for (const l of p.lines) trace(g, l.points, l.closed);
    // a dark edge under the line keeps it readable on any picture
    g.globalAlpha = fine ? 0.25 : 0.45;
    g.strokeStyle = '#101010';
    g.lineWidth = (fine ? 1 : on || hover ? 2.2 : 1.5) + 1.6;
    g.stroke();
    g.globalAlpha = fine ? 0.6 : on || hover ? 1 : 0.85;
    g.strokeStyle = on === 3 ? ACTIVE : on ? CHOSEN : s.side ? SIDE[s.side] : SIDE.mid;
    g.lineWidth = fine ? 1 : on || hover ? 2.2 : 1.5;
    g.stroke();
    if ((on || hover) && s.role !== 'root') {
      g.globalAlpha = on ? 0.16 : 0.1;
      g.fillStyle = g.strokeStyle;
      g.fill();
    }
  }
  g.globalAlpha = 1;
  // a pin on what stays planted
  for (const p of pixels) {
    if (!state.pinned.includes(p.name) || !seen(p.head)) continue;
    g.fillStyle = '#101010';
    g.beginPath();
    g.arc(p.head.x, p.head.y, 4.4, 0, 7);
    g.fill();
    g.fillStyle = '#7ee081';
    g.beginPath();
    g.arc(p.head.x, p.head.y, 3, 0, 7);
    g.fill();
  }
  const named = pixels.find((p) => p.name === state.hover);
  if (named && seen(named.tail)) label(g, named.name, named.tail.x + 10, named.tail.y);
}

function label(g: CanvasRenderingContext2D, text: string, x: number, y: number): void {
  g.font = '11px system-ui, sans-serif';
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  const w = g.measureText(text).width + 10;
  g.fillStyle = 'rgba(16,16,16,0.82)';
  g.beginPath();
  g.roundRect(x, y - 9, w, 18, 4);
  g.fill();
  g.fillStyle = '#eee';
  g.fillText(text, x + 5, y + 0.5);
}

/** Paths with a dot a frame, so that their spacing shows the speed, and a diamond at every key. */
export function paintPaths(
  g: CanvasRenderingContext2D,
  paths: readonly MotionPath[],
  project: (p: Vec3) => Pixel,
  frame: number,
): void {
  g.lineCap = g.lineJoin = 'round';
  for (const path of paths) {
    const n = path.at.length / 3;
    const points: Pixel[] = [];
    for (let i = 0; i < n; i++) {
      const x = path.at[i * 3];
      points.push(
        Number.isNaN(x) ? { x: 0, y: 0, z: 2 } : project([x, path.at[i * 3 + 1], path.at[i * 3 + 2]]),
      );
    }
    const at = Math.max(0, Math.min(n - 1, Math.round(frame - path.from)));
    for (const [from, to, color] of [
      [0, at + 1, PAST],
      [at, n, FUTURE],
    ] as const) {
      g.beginPath();
      trace(g, points.slice(from, to), false);
      g.strokeStyle = 'rgba(16,16,16,0.5)';
      g.lineWidth = 3.2;
      g.stroke();
      g.strokeStyle = color;
      g.globalAlpha = 0.9;
      g.lineWidth = 1.5;
      g.stroke();
      g.globalAlpha = 1;
    }
    points.forEach((p, i) => {
      if (!seen(p)) return;
      const key = path.keys.has(path.from + i);
      const now = i === at;
      g.fillStyle = now ? '#ffffff' : i < at ? PAST : FUTURE;
      if (key || now) {
        const r = now ? 5 : 4;
        g.strokeStyle = '#101010';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(p.x, p.y - r);
        g.lineTo(p.x + r, p.y);
        g.lineTo(p.x, p.y + r);
        g.lineTo(p.x - r, p.y);
        g.closePath();
        g.fill();
        g.stroke();
      } else {
        g.beginPath();
        g.arc(p.x, p.y, 1.7, 0, 7);
        g.fill();
      }
    });
  }
}
