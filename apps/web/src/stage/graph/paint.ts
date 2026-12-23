import { keyframeHandle, sortedKeyframes, type FCurve, type HandleSide } from '@3d-editor/core';
import type { TimeMap } from '../../ui/time/time-canvas';
import { bends, samplesOf, toScale, type GraphCurve } from './model';

/** Pixels from the top of the canvas for a place on the scale. */
export type ToY = (v: number) => number;

const CHOSEN = '#ffffff';
const HANDLE = '#ffb45e';

function line(
  g: CanvasRenderingContext2D,
  points: readonly { frame: number; value: number }[],
  c: Pick<GraphCurve, 'norm'>,
  m: TimeMap,
  y: ToY,
): void {
  g.beginPath();
  points.forEach((p, i) => {
    const at: [number, number] = [m.toX(p.frame), y(toScale(c.norm, p.value))];
    if (i) g.lineTo(...at);
    else g.moveTo(...at);
  });
  g.stroke();
}

/** A curve over the frames in the picture: dashed beyond its keys, thin without its modifiers under them. */
export function paintCurve(
  g: CanvasRenderingContext2D,
  c: GraphCurve,
  fc: Readonly<FCurve>,
  m: TimeMap,
  y: ToY,
  strong: boolean,
): void {
  const keys = sortedKeyframes(fc as FCurve);
  if (!keys.length) return;
  const from = m.toFrame(0);
  const to = m.toFrame(m.width);
  g.lineJoin = 'round';
  g.strokeStyle = c.color;
  const alpha = c.locked || fc.mute ? 0.35 : strong ? 1 : 0.8;
  const [a, b] = [keys[0].frame, keys[keys.length - 1].frame];
  if (fc.modifiers?.some((x) => !x.mute)) {
    g.globalAlpha = alpha * 0.45;
    g.lineWidth = 1;
    g.setLineDash([2, 3]);
    line(g, samplesOf({ ...fc, modifiers: [] }, Math.max(from, a), Math.min(to, b), m.view.ppf), c, m, y);
  }
  g.globalAlpha = alpha * 0.6;
  g.lineWidth = 1;
  g.setLineDash([5, 4]);
  if (from < a) line(g, samplesOf(fc, from, Math.min(a, to), m.view.ppf), c, m, y);
  if (to > b) line(g, samplesOf(fc, Math.max(b, from), to, m.view.ppf), c, m, y);
  g.setLineDash([]);
  g.globalAlpha = alpha;
  g.lineWidth = strong ? 2 : 1.5;
  if (b > from && a < to) line(g, samplesOf(fc, Math.max(from, a), Math.min(to, b), m.view.ppf), c, m, y);
  g.globalAlpha = 1;
}

export interface HandlePlace {
  side: HandleSide;
  frame: number;
  /** From the key: frames, value. */
  at: [number, number];
  x: number;
  y: number;
}

/** The handles of a key that bend the curve, and where they lie. */
export function handlesOf(
  c: GraphCurve,
  fc: Readonly<FCurve>,
  frame: number,
  m: Pick<TimeMap, 'toX'>,
  y: ToY,
): HandlePlace[] {
  const keys = sortedKeyframes(fc as FCurve);
  const i = keys.findIndex((k) => k.frame === frame);
  if (i < 0) return [];
  return (['left', 'right'] as const)
    .filter((side) => bends(keys, i, side))
    .map((side) => {
      const at = keyframeHandle(keys, i, side);
      return {
        side,
        frame,
        at,
        x: m.toX(frame + at[0]),
        y: y(toScale(c.norm, keys[i].value + at[1])),
      };
    });
}

/** The keys of a curve; those chosen with their handles. */
export function paintCurveKeys(
  g: CanvasRenderingContext2D,
  c: GraphCurve,
  fc: Readonly<FCurve>,
  chosen: ReadonlySet<number> | undefined,
  m: TimeMap,
  y: ToY,
  handles: boolean,
): void {
  const lo = m.toFrame(-60);
  const hi = m.toFrame(m.width + 60);
  // keys closer than they can be told apart would only cover the curve
  const seen = fc.keyframes.filter((k) => k.frame >= lo && k.frame <= hi);
  const crowded = seen.length > m.width / 5;
  for (const k of seen) {
    const on = chosen?.has(k.frame);
    if (crowded && !on) continue;
    const x = m.toX(k.frame);
    const at = y(toScale(c.norm, k.value));
    if (on && handles)
      for (const h of handlesOf(c, fc, k.frame, m, y)) {
        g.strokeStyle = HANDLE;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(x, at);
        g.lineTo(h.x, h.y);
        g.stroke();
        g.fillStyle = '#1d1d1d';
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(h.x, h.y, 3.4, 0, 7);
        g.fill();
        g.stroke();
      }
    g.fillStyle = on ? CHOSEN : c.color;
    g.strokeStyle = on ? HANDLE : '#151515';
    g.lineWidth = on ? 2 : 1;
    g.globalAlpha = c.locked ? 0.45 : 1;
    g.beginPath();
    g.arc(x, at, on ? 4.2 : 3.4, 0, 7);
    g.fill();
    g.stroke();
    g.globalAlpha = 1;
  }
}
