import type { CharacterSpec } from '@3d-editor/core';

/*
 * Pictures of what is not in the project yet: a person before it is made, a set with another seed, an
 * effect of the list, a light rig on a face. The page asks for them by a wish; a worker makes a small
 * scene of its own for it and draws it with the renderer of the film (engine.ts).
 */

export type PersonView = 'body' | 'bust' | 'face';

export interface PersonWish {
  kind: 'person';
  /** Fields of a character over the kind's own. */
  spec: CharacterSpec;
  view: PersonView;
  /** Degrees the person is turned to the right of the picture. */
  turn?: number;
  expression?: string;
  /** Controls of the face (character.face_key), in place of an expression. */
  controls?: Record<string, number>;
  /** The rig that lights it (light_rig.add), in place of the studio's light. */
  rig?: string;
}

export interface SetWish {
  kind: 'set';
  /** Parameters of `set.create`. */
  params: Record<string, unknown> & { kind: string };
  /** Which of its camera spots; 0 is the first. */
  camera?: number;
}

export interface EffectWish {
  kind: 'effect';
  /** Parameters of `fx.add`. */
  params: Record<string, unknown> & { preset: string };
  /** Moment of a moving picture, 0…1 of its length. */
  at?: number;
}

export interface PropWish {
  kind: 'prop';
  /** Parameters of `set.prop`. */
  params: Record<string, unknown> & { model: string };
}

export type StudioWish = PersonWish | SetWish | EffectWish | PropWish;

export interface StudioRequest {
  id: number;
  wish: StudioWish;
  width: number;
  height: number;
}

export interface StudioPicture {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  /** Of a set: what it has, for the caption. */
  facts?: { cameras: number; marks: number; warnings: string[] };
  /**
   * Of a face: where its parts are on the picture, 0 … 1 from the upper left; `.L` and `.R` are its own left
   * and right.
   */
  places?: Record<string, [number, number]>;
}
