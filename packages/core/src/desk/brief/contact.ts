import type { SceneDoc } from '../../doc/scene-doc';
import { fcurveKey } from '../../doc/scene-doc';
import type { Vec3 } from '../../math/types';
import { DeskScene } from '../layout';
import type { RideoImportResult } from '../rideo/import';
import type { BriefBlocking } from './blocking';

/*
 * A host's hugs touch what they hug (blocking.ts: a shot mark posed `hug`). The host places the mark
 * by a piece's box, which says nothing of where a pine's bark is; the desk has its geometry: a ray from
 * the hugger's chest along its facing finds the first surface within HUG_REACH_M, and the actor is
 * moved along its facing, for the whole shot (its keys from the shot's pre-roll to its end), until its
 * chest is a body's depth (CHEST_DEPTH of its height) from that surface. Nothing within reach is a
 * warning; a hug that walks is left alone.
 */

/** How far in front of the middle of the chest the body's front is, per metre of height. */
const CHEST_DEPTH = 0.09;
/** How far ahead of the chest a hug looks for what it hugs (m). */
const HUG_REACH_M = 1.2;
/** A hug this close to its contact already (m) is not moved. */
const CONTACT_TOLERANCE_M = 0.02;

/** Moves each `hug` mark of blocking `b` to touch what is in front of it (see above); returns the warnings. */
export function closeHugs(doc: SceneDoc, b: BriefBlocking, r: RideoImportResult): string[] {
  const warnings: string[] = [];
  const actors = new Map(r.actors.map((a) => [a.character_id, a]));
  const shots = new Map(r.shots.map((s) => [s.rideo_shot, s]));
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const shot = shots.get(shotId);
    if (!shot) continue;
    for (const [castId, m] of Object.entries(marks)) {
      if (m.pose !== 'hug' || (m.toX !== null && m.toZ !== null)) continue;
      const actor = actors.get(castId);
      if (!actor) continue;
      const scene = new DeskScene(doc, { physics: false });
      const sub = scene.subject(actor.id, shot.frame_start);
      if (!sub) continue;
      const rays = scene.solidRays(shot.frame_start);
      const holds = (owner: string) =>
        (scene.objects.get(owner)?.constraints ?? []).some(
          (c) => c.type === 'CHILD_OF' && c.target === actor.id,
        );
      const dir: Vec3 = [sub.facing[0], sub.facing[1], 0];
      const hit = rays.rc.cast(sub.chest, dir, HUG_REACH_M, {
        skip: (t) => {
          const own = rays.owners.get(t.id);
          return !own || holds(own.owner);
        },
      });
      if (!hit) {
        warnings.push(`${actor.name} hugs nothing within reach in ${shot.name}`);
        continue;
      }
      const move = hit.distance - CHEST_DEPTH * sub.height;
      if (Math.abs(move) <= CONTACT_TOLERANCE_M) continue;
      shiftLocation(doc, actor.id, shot.frame_start - shot.pre_roll, shot.frame_end, [
        dir[0] * move,
        dir[1] * move,
      ]);
    }
  }
  return warnings;
}

/** Moves an object's location keys in [from, to] (and its stored location without keys) by (dx, dy). */
function shiftLocation(
  doc: SceneDoc,
  id: string,
  from: number,
  to: number,
  [dx, dy]: [number, number],
): void {
  const o = doc.getObject(id);
  if (!o) return;
  let keyed = false;
  for (const [index, d] of [
    [0, dx],
    [1, dy],
  ] as const) {
    const key = fcurveKey({ target_type: 'object', target_id: id, path: 'location', index });
    const fc = doc.getFCurve(key);
    if (!fc) continue;
    keyed = true;
    doc.setFCurve({
      ...fc,
      keyframes: fc.keyframes.map((k) =>
        k.frame >= from - 1e-6 && k.frame <= to + 1e-6 ? { ...k, value: k.value + d } : k,
      ),
    });
  }
  if (!keyed) doc.updateObject(id, { location: [o.location[0] + dx, o.location[1] + dy, o.location[2]] });
}
