import type { ObjectData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { isDeformedBy } from './edit';

/*
 * Which objects belong to a rig: the armature a character's part follows, and the parts of an armature.
 */

/** The armature an object is, is deformed by, or hangs on (at any depth); null when there is none. */
export function armatureOf(doc: SceneDoc, o: ObjectData): ObjectData | null {
  const seen = new Set<string>();
  for (let at: ObjectData | null = o; at && !seen.has(at.id);) {
    if (at.type === 'ARMATURE') return at;
    seen.add(at.id);
    for (const m of at.modifiers ?? []) {
      const id = m.type === 'ARMATURE' ? (m.params as { object?: unknown }).object : null;
      const rig = typeof id === 'string' ? doc.getObject(id) : null;
      if (rig?.type === 'ARMATURE') return rig;
    }
    at = at.parent ? doc.getObject(at.parent) : null;
  }
  return null;
}

/** The objects that move with an armature: those its bones deform, and those that hang on it. */
export function rigMembers(doc: SceneDoc, armature: string): string[] {
  const objects = doc.listObjects();
  const users = new Set([armature]);
  const inside = new Set<string>([armature]);
  for (const o of objects) if (isDeformedBy(o, users)) inside.add(o.id);
  for (let more = true; more;) {
    more = false;
    for (const o of objects)
      if (o.parent && inside.has(o.parent) && !inside.has(o.id)) {
        inside.add(o.id);
        more = true;
      }
  }
  inside.delete(armature);
  return [...inside];
}
