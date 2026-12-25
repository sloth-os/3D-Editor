import { signal, type Signal } from '@preact/signals';
import { windAt, type SceneDoc, type Vec3 } from '@3d-editor/core';

/* The wind over the viewport: arrows on a grid of the ground, as long as the air is fast there. */

const shown = new WeakMap<object, Signal<boolean>>();
/** Whether the arrows are drawn, for a viewport's view state. */
export function windShown(view: object): Signal<boolean> {
  let v = shown.get(view);
  if (!v) shown.set(view, (v = signal(false)));
  return v;
}

const EACH_SIDE = 5;
/** Arrows shorter than this say nothing (pixels): those far away, those seen end on. */
const SHORTEST = 14;

type Project = (p: Vec3) => { x: number; y: number; z: number };

/** Draws them about a point; `reach`: how far the view is from it. Returns how many. */
export function paintWind(
  g: CanvasRenderingContext2D,
  doc: SceneDoc,
  frame: number,
  about: Readonly<Vec3>,
  reach: number,
  project: Project,
): number {
  const gap = Math.max(0.25, Math.min(8, reach / 6));
  let drawn = 0;
  g.lineCap = 'round';
  for (let i = -EACH_SIDE; i <= EACH_SIDE; i++)
    for (let j = -EACH_SIDE; j <= EACH_SIDE; j++) {
      const at: Vec3 = [
        (Math.round(about[0] / gap) + i) * gap,
        (Math.round(about[1] / gap) + j) * gap,
        about[2],
      ];
      const w = windAt(doc, at, frame);
      const speed = Math.hypot(...w);
      if (speed < 0.05) continue;
      // twice as fast is not twice as long: a storm still fits between its neighbours
      const k = (gap * 0.85 * Math.min(1, Math.sqrt(speed / 16) + 0.12)) / speed;
      const a = project(at);
      const b = project([at[0] + w[0] * k, at[1] + w[1] * k, at[2] + w[2] * k]);
      if (a.z > 1 || b.z > 1 || a.z < -1 || b.z < -1) continue;
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const long = Math.hypot(dx, dy);
      if (long < SHORTEST || long > 600) continue;
      const [ux, uy] = [dx / long, dy / long];
      const head = Math.min(7, long * 0.4);
      drawn++;
      for (const [style, width] of [
        ['rgba(10,16,24,0.55)', 4],
        [`hsl(${200 - Math.min(1, speed / 16) * 190} 85% 68%)`, 1.8],
      ] as const) {
        g.strokeStyle = style;
        g.lineWidth = width;
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        g.moveTo(b.x - (ux + uy * 0.6) * head, b.y - (uy - ux * 0.6) * head);
        g.lineTo(b.x, b.y);
        g.lineTo(b.x - (ux - uy * 0.6) * head, b.y - (uy + ux * 0.6) * head);
        g.stroke();
      }
    }
  return drawn;
}
