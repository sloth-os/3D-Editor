import type { ActorMeta } from '../desk/characters/rig';
import { bonePath } from '../desk/characters/keys';
import type { SceneDoc } from '../doc/scene-doc';
import type { FCurve, PoseFix } from '../doc/types';
import type { Vec3 } from '../math/types';

/* What an actor's animation needs when it gets a body with other legs. */

/**
 * Scales the hips' keys and pose, and the shifts of corrections, when the legs got longer or shorter. Returns whether
 * keys were changed.
 */
export function refitHips(doc: SceneDoc, meta: Pick<ActorMeta, 'id'>, k: number): boolean {
  if (Math.abs(k - 1) < 1e-4) return false;
  const o = doc.getObject(meta.id)!;
  const { bones, fixes } = o.pose;
  const sized = (v: Readonly<Vec3>): Vec3 => v.map((x) => x * k) as Vec3;
  if (bones.hips || fixes)
    doc.updateObject(meta.id, {
      pose: {
        ...o.pose,
        ...(bones.hips
          ? { bones: { ...bones, hips: { ...bones.hips, location: sized(bones.hips.location) } } }
          : {}),
        ...(fixes ? { fixes: fixes.map((f) => sizedFix(f, sized)) } : {}),
      },
    });
  const path = bonePath('hips', 'location');
  const curves = doc.listFCurves(meta.id).filter((c) => c.path === path);
  for (const c of curves)
    doc.setFCurve({
      ...c,
      keyframes: c.keyframes.map((key) => ({
        ...key,
        value: key.value * k,
        ...(key.handle_left ? { handle_left: [key.handle_left[0], key.handle_left[1] * k] } : {}),
        ...(key.handle_right ? { handle_right: [key.handle_right[0], key.handle_right[1] * k] } : {}),
      })),
    } as FCurve);
  return curves.length > 0;
}

/** A correction whose shifts are as much larger as the body. */
const sizedFix = (f: PoseFix, sized: (v: Readonly<Vec3>) => Vec3): PoseFix => ({
  ...f,
  keys: f.keys.map((key) => ({
    ...key,
    bones: Object.fromEntries(
      Object.entries(key.bones).map(([n, b]) => [n, b.move ? { ...b, move: sized(b.move) } : b]),
    ),
  })),
});

/** Whether the object itself is carried along (a walk). */
export const travels = (doc: SceneDoc, id: string): boolean =>
  doc.listFCurves(id).some((c) => {
    if (c.path !== 'location' || c.index > 1) return false;
    const v = c.keyframes.map((k) => k.value);
    return Math.max(...v) - Math.min(...v) > 0.05;
  });

/** What is said when the legs of somebody who walks got `k` times as long. */
export const feetSlide = (name: string, k: number): string =>
  `${name}'s legs are ${Math.round(Math.abs(k - 1) * 100)}% ${k > 1 ? 'longer' : 'shorter'} than when its walks were ` +
  'made, so its feet slide a little: make them again with desk.actor_move';
