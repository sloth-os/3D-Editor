import { yawOf } from '../desk/characters/locomotion';
import type { SceneDoc } from '../doc/scene-doc';
import { collectionMembers } from '../instancing/collections';
import { readSet } from '../sets/write';
import type { StageMark } from './stage-marks';

/** The marks of a set: those set.create gave it, and empties of its collection called 'Mark …'. */
export function stageMarks(doc: SceneDoc, set: string | null): StageMark[] {
  if (!set || !doc.getCollection(set)) return [];
  const own = (readSet(doc, set)?.spots ?? [])
    .filter((s) => s.kind === 'mark')
    .map((s) => ({ name: s.name, at: s.at, yaw: s.yaw, radius: s.radius ?? 0.5, note: s.note }));
  const byHand: StageMark[] = [];
  for (const o of collectionMembers(doc, set)) {
    const name = o.type === 'EMPTY' ? /^mark\b[\s:._-]*(.+)$/i.exec(o.name)?.[1] : undefined;
    if (!name) continue;
    const m = doc.worldMatrix(o.id);
    byHand.push({
      name,
      at: [m[12], m[13], m[14]],
      yaw: yawOf([-m[4], -m[5], 0]),
      radius: /\bseat\b/i.test(name) ? 0 : 1,
      note: '',
    });
  }
  // by name: the order of a document's objects tells nothing
  return [...own, ...byHand.sort((a, b) => (a.name < b.name ? -1 : 1))];
}
