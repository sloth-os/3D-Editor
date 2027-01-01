import { createFCurve, evaluateFCurve } from '../anim/fcurve';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { FCurve, Keyframe } from '../doc/types';

/*
 * What an effect takes the place of is seen until a frame and not after it (or the other way round): keys on
 * the two switches every object has. What was keyed before the frame stays.
 */

const SWITCHES = ['hide_viewport', 'hide_render'] as const;
/** Custom property: the keys an object had before an effect took its place, to give them back. */
export const HIDDEN_PROP = 'fx_hidden';

function baseOf(id: string, path: string) {
  return { target_type: 'object' as const, target_id: id, path, index: 0 };
}

/** Has an object seen up to `frame` alone (`from`: only from there on). */
export function showUntil(doc: SceneDoc, id: string, frame: number, from = false): void {
  const o = doc.getObject(id);
  if (!o) return;
  const had: Record<string, unknown> = {};
  for (const path of SWITCHES) {
    const old = doc.getFCurve(fcurveKey(baseOf(id, path)));
    had[path] = old ? old.keyframes.map((k) => [k.frame, k.value]) : null;
    const hidden = Number(o[path]);
    const early: Keyframe[] = old
      ? old.keyframes.filter((k) => k.frame < frame)
      : [
          {
            frame: Math.min(frame - 1, doc.getScene().frame_start),
            value: from ? 1 : hidden,
            interpolation: 'CONSTANT',
          },
        ];
    const curve: FCurve = {
      ...(old ?? createFCurve(baseOf(id, path))),
      keyframes: [...early, { frame, value: from ? hidden : 1, interpolation: 'CONSTANT' }],
      extrapolation: 'CONSTANT',
    };
    doc.setFCurve(curve);
  }
  if (!from)
    doc.updateObject(id, { custom_props: { ...o.custom_props, [HIDDEN_PROP]: JSON.stringify(had) } });
}

/** Undoes showUntil. */
export function showAgain(doc: SceneDoc, id: string): void {
  const o = doc.getObject(id);
  const text = o?.custom_props[HIDDEN_PROP];
  if (!o || typeof text !== 'string') return;
  let had: Record<string, unknown> = {};
  try {
    had = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // (edited by hand: the curves go, the object is seen)
  }
  for (const path of SWITCHES) {
    const key = fcurveKey(baseOf(id, path));
    const old = doc.getFCurve(key);
    const keys = had[path];
    if (old && Array.isArray(keys))
      doc.setFCurve({
        ...old,
        keyframes: (keys as [number, number][]).map(([frame, value]) => ({
          frame,
          value,
          interpolation: 'CONSTANT' as const,
        })),
      });
    else if (old) doc.removeFCurve(key);
  }
  const { [HIDDEN_PROP]: _gone, ...props } = o.custom_props;
  doc.updateObject(id, { custom_props: props });
}

/** Whether an object is hidden at a frame by its own switch for renders. */
export function hiddenAt(doc: SceneDoc, id: string, frame: number): boolean {
  const curve = doc.getFCurve(fcurveKey(baseOf(id, 'hide_render')));
  const v = curve ? evaluateFCurve(curve, frame) : null;
  return v == null ? !!doc.getObject(id)?.hide_render : v >= 0.5;
}
