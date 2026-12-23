import type { SceneDoc } from '../doc/scene-doc';

/** Custom property of a character's parts: which part of it the mesh is ('Body', 'Head', 'T-shirt', …). */
export const CHARACTER_PART_PROP = 'character_part';

/** The parts a character has in the document, by what they are. */
export function characterParts(doc: SceneDoc, actor: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of doc.childIds(actor)) {
    const part = doc.getObject(id)?.custom_props?.[CHARACTER_PART_PROP];
    if (typeof part === 'string') out.set(part, id);
  }
  return out;
}
