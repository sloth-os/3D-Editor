import type { Vec3 } from '../../math/types';
import type { ExpressionName } from '../../character/face-controls';
import type { HandShape } from '../../character/hand-shape';

/*
 * How a clip of the library is written down: what each part of a body aims at, when. A part has keys of
 * its own, and a key gives only the numbers that change there, so that the parts overlap as they do in
 * a living body. Nothing in a clip is a joint angle of a certain figure: hands go to places on the body
 * or in reach of the arm, feet stand on the ground, heights are shares of the leg. The figure that plays
 * it solves its own joints (body.ts, perform.ts).
 *
 * Seconds at normal speed; degrees; lengths in arm lengths for hands and in leg lengths for hips and
 * feet. Signs: + is to the figure's own left, forward and up; a bow, a nod and a bent joint are +.
 */

/** How the part gets to a key: evenly (default), late and hard, at once, or straight. */
export type KeyEase = 'smooth' | 'hit' | 'jump' | 'even';

export interface PartKey {
  /** Seconds from the start of the clip. */
  t: number;
  ease?: KeyEase;
  /** Goes too far by this share of the way, and comes back within `settle` seconds. */
  over?: number;
  settle?: number;
}

/** What carries the hips down to something: they are set to the height at which it touches. */
export type HipsRest = 'seat' | 'ground' | 'knees' | 'kneeL' | 'kneeR' | 'back' | 'side';

export interface HipsKey extends PartKey {
  /** Aside and ahead of where the figure stands. */
  x?: number;
  y?: number;
  /** Height over the ground, 1 standing upright. */
  z?: number;
  on?: HipsRest;
  /** Bow (+) or lean back of the pelvis, its turn and its lean to the left. */
  pitch?: number;
  turn?: number;
  roll?: number;
}

/** The back over the pelvis. */
export interface ChestKey extends PartKey {
  lean?: number;
  side?: number;
  turn?: number;
}

/** Where the face points, whatever the back does under it. */
export interface HeadKey extends PartKey {
  nod?: number;
  turn?: number;
  tilt?: number;
  /** The neck pushed forward (+) or drawn in, degrees; the face keeps its direction. */
  poke?: number;
}

export interface ShoulderKey extends PartKey {
  /** Both shoulders raised, degrees; `L` and `R` for one. */
  up?: number;
  L?: number;
  R?: number;
}

/**
 * Places on the body a hand can go to, on its own side unless the name says otherwise. 'hang' is the arm
 * as the pose under a gesture has it (hanging, in the lap, folded), 'free' always hangs. 'table' is the top of
 * what is before the figure (PerformOptions.table), the lap where there is none.
 */
export const HAND_PLACES = [
  'hang',
  'free',
  'hip',
  'folded',
  'lap',
  'mouth',
  'chin',
  'cheek',
  'nose',
  'eye',
  'brow',
  'face',
  'temple',
  'ear',
  'crown',
  'nape',
  'heart',
  'belly',
  'middle',
  'shoulder',
  'other_shoulder',
  'elbow',
  'thigh',
  'knee',
  'table',
] as const;
export type HandPlace = (typeof HAND_PLACES)[number];

/** Which way a palm faces: towards the other side, away, … or a direction [out, forward, up]. */
export type PalmDirection = 'in' | 'out' | 'up' | 'down' | 'forward' | 'back' | 'self' | Vec3;

export interface ArmKey extends PartKey {
  /**
   * A place on the body, or [out, forward, up] from the shoulder in arm lengths, turning with the
   * chest; `ground` the same from the middle between the feet on the ground, in leg lengths.
   */
  to?: HandPlace | Vec3;
  ground?: Vec3;
  /** Added to a place: [out, forward, up] in arm lengths. */
  by?: Vec3;
  /** What gets there: 0 the wrist, 0.5 the palm, 1 the fingertips. */
  touch?: number;
  /** The elbow: 0 hangs under the arm, 90 stands out to the side, above that it is over the arm. */
  elbow?: number;
  palm?: PalmDirection;
  /** The wrist: bent to the palm (+) or back, and towards the thumb (+). */
  bend?: number;
  thumb?: number;
}

export interface FootKey extends PartKey {
  /** Out, ahead and up from where the foot stands, in leg lengths. */
  x?: number;
  y?: number;
  z?: number;
  /** Turned out. */
  turn?: number;
  /** The heel up (+: on the ball; from 90 on the back of the foot lies down) or the toes up. */
  heel?: number;
  /** The knee turned out from where the foot points. */
  knee?: number;
}

export interface HandKey extends PartKey {
  shape: HandShape;
  amount?: number;
}

export interface FaceAct {
  t: number;
  expression?: ExpressionName;
  amount?: number;
  /** Seconds: coming in, held (left out: until the end of the clip; null: it stays), going. */
  in?: number;
  hold?: number | null;
  out?: number;
  /** The eyes shut at `t`, for this many seconds. */
  blink?: number;
  /** Controls of the face at `t`, reached in `in` seconds. */
  controls?: Record<string, number>;
}

/** When a hand of a clip has hold of something, or touches it: there the thing itself must be. */
export interface ClipContact {
  hand: 'L' | 'R';
  /** Seconds; without `to` it touches for a moment and the clip's own movement goes on around it. */
  t: number;
  to?: number;
  /** What gets there: 0.5 the palm (default), 1 the fingertips. */
  touch?: number;
  /** 'grip': the hand closes round it; 'palm': it lies flat on it; 'tip': as the clip has the hand. */
  how?: 'grip' | 'palm' | 'tip';
}

/** What the body stands on before and after a clip. */
export type Stance = 'stand' | 'sit' | 'kneel' | 'ground' | 'lie';

export interface ClipParts {
  hips?: HipsKey[];
  chest?: ChestKey[];
  head?: HeadKey[];
  shoulders?: ShoulderKey[];
  armL?: ArmKey[];
  armR?: ArmKey[];
  footL?: FootKey[];
  footR?: FootKey[];
  handL?: HandKey[];
  handR?: HandKey[];
}

export type ClipGroup =
  'idle' | 'talk' | 'gesture' | 'feeling' | 'stance' | 'action' | 'reaction' | 'move' | 'dance' | 'animal';

export interface HumanClip extends ClipParts {
  id: string;
  family: 'humanoid';
  /** What is seen, in one sentence. */
  about: string;
  group: ClipGroup;
  /** Verbs of a script it stands for, base form; with a word that must stand by: 'look around'. */
  verbs: string[];
  tags: string[];
  seconds: number;
  /** Its end leads into its start. */
  loop?: boolean;
  /** Stance it starts from and ends in; both 'stand' when left out. */
  from?: Stance;
  to?: Stance;
  /** What it ends with stays (a thing lifted, a head raised): it does not go back to the pose before. */
  keeps?: boolean;
  /** Second at which it can be stopped to last longer (ApplyClipOptions.hold). */
  holdAt?: number;
  /** Seconds at which something is heard or felt: a clap, a step, a knock (for sound and effects). */
  hits?: { t: number; what: string }[];
  /** When the hands have hold of what the clip is about (ApplyClipOptions.reach). */
  contacts?: ClipContact[];
  /** Small life under the acting: breath and sway (1 usual, 0 none). */
  life?: number;
  face?: FaceAct[];
  /** The head is given relative to the chest: for bodies that lie. */
  headWithChest?: boolean;
  /** How far it carries the body ahead (+) or back, in leg lengths, by default. */
  travel?: number;
}
