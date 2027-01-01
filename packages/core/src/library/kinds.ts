/** What a thing of a project may be (docs/library.md). */
export const THING_KINDS = [
  'CHARACTER',
  'SET',
  'OBJECT',
  'EFFECT',
  'LIGHT',
  'COLLECTION',
  'MATERIAL',
  'CLIP',
  'SOUND',
  'LOOK',
] as const;
export type ThingKind = (typeof THING_KINDS)[number];

export interface Thing {
  kind: ThingKind;
  /** Its object (of a set: the collection), collection, material, clip or sound; the look has 'look'. */
  id: string;
  name: string;
  /** What it is, in a few words. */
  about: string;
  /** Objects it consists of; 0 for what is none. */
  objects: number;
}
