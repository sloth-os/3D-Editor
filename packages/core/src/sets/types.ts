import type { Vec3 } from '../math/types';
import type { WorldSettings } from '../doc/types';

/*
 * The plan of a set: everything the planner decides (sets/kinds/*.ts), as plain data. The same kind,
 * parameters and seed always give the same plan; the writer (sets/write.ts) turns it into objects, and
 * nothing it writes is decided there. Coordinates are the set's own: metres, Z up, the audience side at
 * −Y, the middle of the playing area at the origin.
 */

/** The sub-collections of a set. */
export const SET_LAYERS = ['ground', 'structures', 'dressing', 'scatter', 'backdrop'] as const;
export type SetLayer = (typeof SET_LAYERS)[number];

/** What stands in the sky of a set, by its key in the plan: it throws no shadows on the ground. */
export const SKY_KEYS = /^(stars|moon|aurora|cloud)(_\d+)?$/;

/** Which palette colour each material slot of a model takes, when not its own (slot token → token). */
export type TokenSwap = Readonly<Record<string, string>>;

/** A prop of the catalogue with its parameters. */
export interface PropUse {
  model: string;
  params: Record<string, unknown>;
}

/** One object of the set. */
export interface SetPiece {
  /** Its name in the plan, unique in the set and stable while the parameters around it change. */
  key: string;
  /** Name of the object. */
  label: string;
  layer: SetLayer;
  /** A model of SET_PROPS and its parameters, or one of the film's own (`own:<object id>`, sets/own.ts). */
  model: string;
  params: Record<string, unknown>;
  tokens?: TokenSwap;
  /** Where its base centre stands. */
  at: Vec3;
  /** Turn about Z (radians; 0: its front faces −Y). */
  yaw: number;
  /** Lean about its own X and Y axes (radians). */
  tilt?: readonly [number, number];
  scale: number | Vec3;
  /** The prop of the catalogue a model of the film's own stands for here (sets/swap.ts). */
  instead?: PropUse;
  /** Key of an earlier piece it hangs from and moves with; `at` stays a place of the set. */
  on?: string;
}

/** Many copies of one model, drawn as instances. */
export interface SetScatter {
  key: string;
  label: string;
  layer: 'scatter' | 'backdrop';
  model: string;
  params: Record<string, unknown>;
  tokens?: TokenSwap;
  /** Foot of every copy: x, y, z … */
  points: number[];
  /** Size of the largest copies; the others are smaller by up to `size_random` (a share). */
  size: number;
  size_random: number;
  seed: number;
  /** Strewn by hand: the turn of every copy (about x, y and z, radians) and its size, in place of chance. */
  frames?: number[];
  instead?: PropUse;
}

/** A surface built for this set alone: its ground, a street, a river, the shell of a room. */
export interface SetSurface {
  key: string;
  label: string;
  layer: SetLayer;
  positions: number[];
  faces: number[][];
  /** Slot of each face. */
  face_slots: number[];
  /** Palette token of each slot. */
  slots: string[];
  /** Shade or colour per vertex, multiplied with the slot's colour: r, g, b … */
  shades: number[];
  /** Opacity per vertex, for materials one sees through. */
  opacity?: number[];
  smooth: boolean;
  /** Faces of a smooth surface that are drawn flat all the same: broken rock. */
  flat?: boolean[];
  /** Texture coordinates in metres (top view). */
  uv?: boolean;
  /** Faces are seen from their front only: a wall that is no obstacle for a camera behind it. */
  one_sided?: boolean;
}

/** A lamp of the set: practical (seen in the picture) or motivated by a window. */
export interface SetLamp {
  key: string;
  label: string;
  type: 'POINT' | 'SPOT' | 'AREA' | 'SUN';
  at: Vec3;
  /** Euler XYZ (radians); a lamp shines along its −Z. */
  rotation: Vec3;
  /** Watts at full strength. */
  energy: number;
  color: Vec3;
  /** Size of an area lamp, radius of the others (m). */
  size: number;
  spot_deg?: number;
  shadow?: boolean;
  /** Only fills: it stands for the light of a whole place and shows in no highlight. */
  fill?: boolean;
  /** Burns at night only (street lamps, windows); the planner lights it when the set is dark. */
  night?: boolean;
  /**
   * Key of the piece it burns in (a hand lamp, the lantern of a boat): its object hangs from that piece, so
   * that its light goes where the piece goes. `at` and `rotation` are the set's all the same.
   */
  on?: string;
}

/**
 * A named place of the set. Marks are free places on the ground for actors; camera spots are places
 * with a good view.
 */
export interface SetSpot {
  name: string;
  kind: 'mark' | 'camera';
  /** A mark on the ground, or the eye of a camera. */
  at: Vec3;
  /** Which way somebody on the mark faces (radians about Z; 0: towards −Y, the audience). */
  yaw: number;
  /** Free room around a mark (m). */
  radius?: number;
  /** What the camera looks at. */
  look?: Vec3;
  /** Focal length on a 36 mm film (mm). */
  lens?: number;
  /** Key of the piece the place belongs to (a seat in a boat): it moves with it. */
  on?: string;
  /** Size of the shot it is meant for. */
  shot?: 'WIDE' | 'MEDIUM' | 'LOW' | 'HIGH' | 'REVERSE' | 'DETAIL';
  note: string;
}

/**
 * A part of a larger piece that a script calls by a name of its own: the lamp of a lighthouse, the clock of a
 * church. It is an empty in the scene, so that looks, pictures and the focus of a camera find it.
 */
export interface SetPart {
  key: string;
  label: string;
  /** Its middle. */
  at: Vec3;
  /** Half its size (m). */
  radius: number;
}

/** A way through the set: its middle line and width. */
export interface SetWay {
  key: string;
  kind: 'path' | 'road' | 'stream' | 'river';
  /** x, y pairs. */
  points: [number, number][];
  width: number;
}

/** Open water of a set: a plane that a moving sea can take the place of. */
export interface SetWater {
  /** Key of its surface. */
  key: string;
  /** Height of its level (m). */
  level: number;
}

export interface SetPlan {
  kind: string;
  variant: string;
  seed: number;
  /** All parameters, defaults filled in. */
  params: Record<string, unknown>;
  /** The playing area, width and depth (m). */
  size: [number, number];
  /** Palette token → '#rrggbb'. */
  palette: Record<string, string>;
  surfaces: SetSurface[];
  pieces: SetPiece[];
  scatters: SetScatter[];
  lamps: SetLamp[];
  spots: SetSpot[];
  parts: SetPart[];
  ways: SetWay[];
  /** The sea, lakes and ponds; rivers fall and are not among them. */
  waters: SetWater[];
  /** Light, sky and mist that suit the set. */
  world: Partial<WorldSettings>;
  warnings: string[];
}
