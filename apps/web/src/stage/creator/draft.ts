import { signal, type Signal } from '@preact/signals';
import {
  CHARACTER_PRESETS,
  CLOTHES_ITEMS,
  CLOTHES_SLOT,
  USUAL_OUTFIT,
  mergeCharacterSpec,
  modelFigures,
  modelOf,
  randomCharacterSpec,
  readCharacterSpec,
  resolveCharacter,
  type CharacterSpec,
  type ClothesItem,
  type ClothesSlot,
  type ModelFacts,
  type ModelFigure,
  type ObjectData,
  type SceneDoc,
} from '@3d-editor/core';
import { figureLook } from '../studio/figures';
import type { PersonLook } from '../studio/protocol';

/*
 * A person that is being made in the Creator, before it is in the project: its fields, the steps back,
 * and what of a person that stands in the scene already has been changed.
 */

export interface Draft {
  /**
   * The character of the scene it changes, the actor it takes the place of, or the figure from another
   * program that is looked at; null: a new one.
   */
  of: string | null;
  spec: CharacterSpec;
  /** The spec the draft began with: what differs is what has been changed. */
  from: CharacterSpec;
  name: string;
  past: CharacterSpec[];
  /** Which of its outfits is looked at, and changed under Hair and Clothes. */
  outfit: string;
}

export const newDraft = (preset: keyof typeof CHARACTER_PRESETS = 'mila'): Draft => {
  const p = CHARACTER_PRESETS[preset];
  return { of: null, spec: p.spec, from: p.spec, name: p.label, past: [], outfit: USUAL_OUTFIT };
};

const drafts = new WeakMap<object, Signal<Draft>>();

/** The draft of a project's Creator (kept with its view state: it is no part of the document). */
export function draftOf(view: object): Signal<Draft> {
  let d = drafts.get(view);
  if (!d) drafts.set(view, (d = signal(newDraft())));
  return d;
}

/**
 * Somebody who acts: a film character by its `spec`, a figure from another program by what is known of its
 * `model`, a mannequin by neither.
 */
export interface ActorRow {
  id: string;
  name: string;
  spec: CharacterSpec | null;
  model: ModelFacts | null;
}

function rowOf(o: ObjectData): ActorRow | null {
  if (o.type !== 'ARMATURE') return null;
  const spec = readCharacterSpec(o.custom_props);
  const model = spec ? null : modelOf(o);
  if (!spec && !model && o.custom_props?.desk_role !== 'actor') return null;
  return { id: o.id, name: o.name, spec, model };
}

/** Everybody of the scene who acts. */
export const actorsIn = (doc: SceneDoc): ActorRow[] => doc.listObjects().flatMap((o) => rowOf(o) ?? []);

/** What is found first among an object and those above it. */
function above<T>(doc: SceneDoc, id: string | null | undefined, find: (o: ObjectData) => T | null): T | null {
  let o = id ? doc.getObject(id) : null;
  for (let i = 0; o && i < 64; i++) {
    const found = find(o);
    if (found) return found;
    o = o.parent ? doc.getObject(o.parent) : null;
  }
  return null;
}

/** The actor an object belongs to, by the parents above it. */
export const actorOf = (doc: SceneDoc, id: string | null | undefined): ActorRow | null =>
  above(doc, id, rowOf);

/** The figure from another program an object belongs to that is no actor yet. */
export function figureAt(doc: SceneDoc, id: string | null | undefined): ModelFigure | null {
  const figures = modelFigures(doc);
  if (!figures.length) return null;
  return above(
    doc,
    id,
    (o) =>
      figures.find(
        (f) => f.id === o.id || o.modifiers.some((m) => m.type === 'ARMATURE' && m.params.object === f.id),
      ) ?? null,
  );
}

/** Somebody of the scene with the look of the hair written down: who has none there has sculpted locks. */
export const withHair = (spec: CharacterSpec): CharacterSpec =>
  spec.hair?.look ? spec : { ...spec, hair: { ...spec.hair, look: 'SCULPTED' } };

/** What the studio draws an actor by; null for a mannequin. */
export function lookOf(doc: SceneDoc, a: ActorRow): PersonLook | null {
  return a.spec ? { spec: withHair(a.spec) } : a.model ? figureLook(doc, a.id) : null;
}

/** Whether an actor has a face that does something. */
export const hasFace = (a: ActorRow): boolean => !!a.spec || !!a.model?.acts.length;

/** A step of the draft that can be taken back; `quiet` while a slider moves. */
export function stepped(d: Draft, spec: CharacterSpec, quiet = false): Draft {
  return quiet ? { ...d, spec } : { ...d, spec, past: [...d.past, d.spec].slice(-60) };
}

type Group = 'build' | 'face' | 'eyes' | 'hair' | 'coat';

/** A field of one of the groups set. */
export const withField = (spec: CharacterSpec, group: Group, field: string, value: unknown): CharacterSpec =>
  mergeCharacterSpec(spec, { [group]: { ...spec[group], [field]: value } });

/** The parts of the body in the order one dresses. */
export const SLOTS: readonly { slot: ClothesSlot; label: string }[] = [
  { slot: 'top', label: 'Top' },
  { slot: 'bottom', label: 'Legs' },
  { slot: 'outer', label: 'Over it' },
  { slot: 'feet', label: 'Feet' },
  { slot: 'head', label: 'Head' },
  { slot: 'neck', label: 'Neck' },
  { slot: 'eyes', label: 'Eyes' },
  { slot: 'hands', label: 'Hands' },
  { slot: 'back', label: 'Back' },
  { slot: 'cape', label: 'Cape' },
  { slot: 'apron', label: 'Apron' },
];
export const itemsOf = (slot: ClothesSlot): ClothesItem[] =>
  CLOTHES_ITEMS.filter((i) => CLOTHES_SLOT[i] === slot);

/** What a character wears, as a list that can be changed: what its kind brings when it names nothing. */
export function wornOf(spec: CharacterSpec): NonNullable<CharacterSpec['clothes']> {
  if (spec.clothes) return spec.clothes;
  return resolveCharacter(spec).clothes.map((c) => ({ item: c.item, color: c.color, trim: c.trim }));
}

/** Another item (or none) for a part of the body; it keeps the colours of what was worn there. */
export function wear(spec: CharacterSpec, slot: ClothesSlot, item: ClothesItem | null): CharacterSpec {
  const worn = wornOf(spec);
  const at = worn.findIndex((c) => CLOTHES_SLOT[c.item] === slot);
  if (!item) return { ...spec, clothes: worn.filter((_, i) => i !== at) };
  if (at < 0) return { ...spec, clothes: [...worn, { item }] };
  return { ...spec, clothes: worn.map((c, i) => (i === at ? { ...c, item } : c)) };
}

export function wearLike(
  spec: CharacterSpec,
  slot: ClothesSlot,
  how: Partial<NonNullable<CharacterSpec['clothes']>[number]>,
): CharacterSpec {
  return {
    ...spec,
    clothes: wornOf(spec).map((c) => (CLOTHES_SLOT[c.item] === slot ? { ...c, ...how } : c)),
  };
}

/** The outfit that is looked at: one the draft has lost is the usual one. */
export const outfitOn = (d: Draft): string => (d.spec.outfits?.[d.outfit] ? d.outfit : USUAL_OUTFIT);

/**
 * A spec with what was changed on somebody in one of their outfits: the clothes and the cut are that outfit's, a beard
 * and the kind of hair are there in all of them.
 */
export function putIn(spec: CharacterSpec, outfit: string, worn: CharacterSpec): CharacterSpec {
  const { outfits: _, ...person } = worn;
  if (!spec.outfits?.[outfit]) return { ...person, ...(spec.outfits ? { outfits: spec.outfits } : {}) };
  const { beard, beard_color, look, ...cut } = worn.hair ?? {};
  const everywhere = Object.fromEntries(Object.entries({ beard, beard_color, look }).filter(([, v]) => v));
  const own = Object.entries(cut).filter(([k, v]) => v !== spec.hair?.[k as keyof typeof cut]);
  return {
    ...spec,
    ...(Object.keys(everywhere).length ? { hair: { ...spec.hair, ...everywhere } } : {}),
    outfits: {
      ...spec.outfits,
      [outfit]: {
        clothes: worn.clothes ?? [],
        ...(own.length ? { hair: Object.fromEntries(own) as NonNullable<CharacterSpec['hair']> } : {}),
      },
    },
  };
}

/** An outfit under another name, or taken away, in a spec. */
export function renamed(spec: CharacterSpec, name: string, to: string | null): CharacterSpec {
  if (!spec.outfits?.[name]) return spec;
  const list = Object.entries(spec.outfits).flatMap(([n, o]) =>
    n !== name ? [[n, o] as const] : to === null ? [] : [[to, o] as const],
  );
  return { ...spec, outfits: Object.fromEntries(list) };
}

export type Chance = 'all' | 'body' | 'face' | 'hair' | 'clothes';

/** The draft with some of it left to chance; a creature keeps its coat and gets another build and face. */
export function byChance(spec: CharacterSpec, what: Chance, seed: number): CharacterSpec {
  const r = randomCharacterSpec(seed, spec.kind);
  if (what === 'all') return spec.species && spec.species !== 'person' ? { ...spec, build: r.build } : r;
  if (what === 'body') return { ...spec, build: r.build, height: r.height };
  if (what === 'face') return { ...spec, face: r.face, eyes: { ...spec.eyes, ...r.eyes } };
  if (what === 'hair')
    return { ...spec, hair: { ...r.hair, ...(spec.hair?.look ? { look: spec.hair.look } : {}) } };
  return { ...spec, clothes: r.clothes };
}

/** The fields of a spec that differ from another one: what `character.update` is given. */
export function changesOf(from: CharacterSpec, to: CharacterSpec): CharacterSpec {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(to))
    if (v !== undefined && JSON.stringify(v) !== JSON.stringify(from[k as keyof CharacterSpec])) out[k] = v;
  return out as CharacterSpec;
}
