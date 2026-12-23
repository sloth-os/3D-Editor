import type { Viseme } from '../doc/film-types';
import type { FaceMeasures } from './face-measures';
import { LID_FOLLOWS, LID_KEYS, LID_OVER as OVER, LID_WIDE, LID_WIDE_KEYS, lidTurns } from './face-skin';

/*
 * What a face is acted with: named controls, each a number, and what they do to the shape keys of the
 * head and to the bones of lids, eyes and jaw. A control of one side is written 'smile.L', without a
 * side it is both. Everything that animates a face goes through `faceChannels`.
 */

export interface FaceControl {
  about: string;
  /** Has a left and a right of its own. */
  sided: boolean;
  min: number;
  /** Shape keys (without 'Left' / 'Right' for a sided one) and how far they go at 1; for negative values `less`. */
  keys?: Readonly<Record<string, number>>;
  less?: Readonly<Record<string, number>>;
  /** Degrees and shares of the bones, see `faceChannels`. */
  bones?: Readonly<Partial<Record<BoneEffect, number>>>;
  /** Belongs to the mouth: speech takes it over. */
  mouth?: boolean;
}

/** Bone movements a control can cause: degrees, for `jaw_side` and `jaw_out` head heights. */
type BoneEffect =
  'lid_upper' | 'lid_lower' | 'lid_tilt' | 'jaw' | 'jaw_side' | 'jaw_out' | 'eye_side' | 'eye_up';

export const FACE_CONTROLS = {
  smile: {
    about: 'corners of the mouth up and out, the cheeks with them',
    sided: true,
    min: 0,
    keys: { mouthSmile: 1, cheekSquint: 0.18 },
    bones: { lid_lower: -4 },
    mouth: true,
  },
  frown: { about: 'corners of the mouth down', sided: true, min: 0, keys: { mouthFrown: 1 }, mouth: true },
  stretch: {
    about: 'mouth wide, corners pulled back',
    sided: true,
    min: 0,
    keys: { mouthStretch: 1 },
    mouth: true,
  },
  upperLip: {
    about: 'upper lip raised, the teeth show',
    sided: true,
    min: 0,
    keys: { mouthUpperUp: 1 },
    mouth: true,
  },
  lowerLip: {
    about: 'lower lip down, the lower teeth show',
    sided: true,
    min: 0,
    keys: { mouthLowerDown: 1 },
    mouth: true,
  },
  sneer: {
    about: 'nose wrinkled, the lip under it raised',
    sided: true,
    min: 0,
    keys: { noseSneer: 1 },
    bones: { lid_lower: -2 },
  },
  cheekRaise: {
    about: 'cheeks pushed up under the eyes, as in a real smile',
    sided: true,
    min: 0,
    keys: { cheekSquint: 1 },
    bones: { lid_lower: -8 },
  },
  squint: {
    about: 'lids drawn together',
    sided: true,
    min: 0,
    keys: { cheekSquint: 0.35 },
    bones: { lid_upper: 13, lid_lower: -10 },
  },
  wide: { about: 'lids wide open', sided: true, min: 0, bones: { lid_upper: -12, lid_lower: 5 } },
  smileEyes: {
    about: 'eyes laughed shut: the lower lids pushed up into arcs',
    sided: true,
    min: 0,
    keys: { cheekSquint: 0.6 },
    bones: { lid_upper: 25, lid_lower: -29 },
  },
  lidDrop: { about: 'upper lids hang: tired, bored', sided: true, min: 0, bones: { lid_upper: 24 } },
  lidAngle: {
    about: 'upper lids slanted: 1 towards the nose (anger), −1 towards the temples (grief)',
    sided: true,
    min: -1,
    bones: { lid_tilt: 13 },
  },
  blink: { about: 'eye shut', sided: true, min: 0 },
  browRaise: { about: 'whole brow up', sided: true, min: 0, keys: { browInnerUp: 0.62, browOuterUp: 0.8 } },
  browSad: { about: 'inner end of the brow up: worry, grief', sided: true, min: 0, keys: { browInnerUp: 1 } },
  browOuter: {
    about: 'outer half of the brow up: the raised eyebrow',
    sided: true,
    min: 0,
    keys: { browOuterUp: 1 },
  },
  browAngry: {
    about: 'brow down and in',
    sided: true,
    min: 0,
    keys: { browDown: 1 },
    bones: { lid_upper: 3, lid_tilt: 6 },
  },
  jawOpen: { about: 'mouth open', sided: false, min: 0, bones: { jaw: 25 }, mouth: true },
  jawSide: {
    about: 'jaw to the side: 1 to the character’s left, −1 to the right',
    sided: false,
    min: -1,
    bones: { jaw_side: 0.05 },
    mouth: true,
  },
  jawOut: { about: 'jaw pushed forward', sided: false, min: 0, bones: { jaw_out: 0.045 }, mouth: true },
  mouthO: { about: 'lips rounded, open', sided: false, min: 0, keys: { mouthFunnel: 1 }, mouth: true },
  pucker: {
    about: 'lips pushed out: a kiss, a whistle, u',
    sided: false,
    min: 0,
    keys: { mouthPucker: 1 },
    mouth: true,
  },
  press: { about: 'lips pressed together', sided: false, min: 0, keys: { mouthPress: 1 }, mouth: true },
  lipsIn: {
    about: 'both lips drawn in over the teeth',
    sided: false,
    min: 0,
    keys: { mouthRollUpper: 1, mouthRollLower: 1 },
    mouth: true,
  },
  biteLip: {
    about: 'lower lip under the upper teeth, f and v',
    sided: false,
    min: 0,
    keys: { mouthRollLower: 1, mouthRollUpper: -0.15 },
    mouth: true,
  },
  pout: {
    about: 'lower lip pushed up and out, chin tight',
    sided: false,
    min: 0,
    keys: { mouthShrugLower: 1 },
    mouth: true,
  },
  mouthSide: {
    about: 'mouth to the side: 1 to the character’s left, −1 to the right',
    sided: false,
    min: -1,
    keys: { mouthLeft: 1 },
    less: { mouthRight: 1 },
    mouth: true,
  },
  puff: { about: 'cheeks blown up', sided: false, min: 0, keys: { cheekPuff: 1 } },
  tongueOut: {
    about: 'tongue out (with jawOpen)',
    sided: false,
    min: 0,
    keys: { tongueOut: 1 },
    mouth: true,
  },
  tongueUp: {
    about: 'tip of the tongue behind the upper teeth: l, th',
    sided: false,
    min: 0,
    keys: { tongueUp: 1 },
    mouth: true,
  },
  eyesX: {
    about: 'eyes to the side: 1 to the character’s left, −1 to the right',
    sided: false,
    min: -1,
    bones: { eye_side: 33 },
  },
  eyesY: { about: 'eyes up (1) and down (−1)', sided: false, min: -1, bones: { eye_up: 24 } },
} as const satisfies Record<string, FaceControl>;

export type FaceControlName = keyof typeof FACE_CONTROLS;
export const FACE_CONTROL_NAMES = Object.keys(FACE_CONTROLS) as FaceControlName[];
const controlOf = (name: string): FaceControl => (FACE_CONTROLS as Record<string, FaceControl>)[name];

/** Values of controls, by name: 'smile' for both sides, 'smile.L' for one. */
export type FaceValues = Readonly<Record<string, number>>;

/** A control's name and side ('smile.L' → smile, L), or null when there is none of that name. */
export function parseControl(name: string): { control: FaceControlName; side: 'L' | 'R' | null } | null {
  const m = /^(\w+)(?:\.([LR]))?$/.exec(name);
  if (!m || !Object.hasOwn(FACE_CONTROLS, m[1])) return null;
  const control = m[1] as FaceControlName;
  if (m[2] && !FACE_CONTROLS[control].sided) return null;
  return { control, side: (m[2] as 'L' | 'R' | undefined) ?? null };
}

/** The same values with every sided control given for each side, in the range of the control. */
export function bothSides(values: FaceValues): Map<string, number> {
  const out = new Map<string, number>();
  const put = (name: string, v: number, min: number) => out.set(name, Math.min(1, Math.max(min, v)));
  // the general ones first: a value for one side goes over them
  for (const pass of [false, true])
    for (const [name, v] of Object.entries(values)) {
      const c = parseControl(name);
      if (!c || (c.side !== null) !== pass) continue;
      const { sided, min } = FACE_CONTROLS[c.control];
      if (c.side) put(name, v, min);
      else if (sided) for (const S of ['L', 'R']) put(`${name}.${S}`, v, min);
      else put(name, v, min);
    }
  return out;
}

/**
 * What the head's shape keys and the face's bones are set to: 'mouthSmileLeft' … for keys,
 * 'lid_upper.L:x' for a turn (radians) and 'jaw:tx' for a shift (metres) of a bone about or along its
 * own axes.
 */
export type FaceChannels = Map<string, number>;

const DEG = Math.PI / 180;
/** Channels of the bones, always there: what is at rest is 0. */
export const FACE_BONE_CHANNELS = [
  ...(['L', 'R'] as const).flatMap((S) => [
    `lid_upper.${S}:x`,
    `lid_upper.${S}:y`,
    `lid_lower.${S}:x`,
    `lid_lower.${S}:y`,
    `eye.${S}:x`,
    `eye.${S}:z`,
  ]),
  'jaw:x',
  'jaw:tx',
  'jaw:ty',
] as const;

export function faceChannels(m: FaceMeasures, values: ReadonlyMap<string, number>): FaceChannels {
  const out: FaceChannels = new Map();
  const add = (k: string, v: number) => {
    if (v) out.set(k, (out.get(k) ?? 0) + v);
  };
  const shut = { L: 0, R: 0 };
  for (const [name, v] of values) {
    if (!v) continue;
    const { control, side } = parseControl(name)!;
    const c = controlOf(control);
    if (control === 'blink') {
      shut[side!] = v;
      continue;
    }
    const keys = v < 0 && c.less ? c.less : c.keys;
    const long = side === 'L' ? 'Left' : side === 'R' ? 'Right' : '';
    for (const [k, w] of Object.entries(keys ?? {})) add(k + long, (c.less ? Math.abs(v) : v) * w);
    for (const [k, w] of Object.entries(c.bones ?? {}) as [BoneEffect, number][])
      switch (k) {
        case 'lid_upper':
        case 'lid_lower':
          add(`${k}.${side}:x`, v * w * DEG);
          break;
        case 'lid_tilt':
          add(`lid_upper.${side}:y`, (side === 'L' ? 1 : -1) * v * w * DEG);
          add(`lid_lower.${side}:y`, (side === 'L' ? 0.25 : -0.25) * v * w * DEG);
          break;
        case 'jaw':
          add('jaw:x', v * w * DEG);
          break;
        case 'jaw_side':
          add('jaw:tx', v * w * m.H);
          break;
        case 'jaw_out':
          add('jaw:ty', v * w * m.H);
          break;
        case 'eye_side':
          for (const S of ['L', 'R']) add(`eye.${S}:z`, -v * w * DEG);
          break;
        case 'eye_up':
          for (const S of ['L', 'R']) add(`eye.${S}:x`, -v * w * DEG);
      }
  }
  const turns = lidTurns(m.lids);
  for (const S of ['L', 'R'] as const) {
    // a raised lower lid and a dropped upper one stop where they meet
    const u = `lid_upper.${S}:x`;
    const l = `lid_lower.${S}:x`;
    const upper = Math.min(turns.upper + OVER, out.get(u) ?? 0);
    const lower = Math.max(turns.lower - 28 * DEG, out.get(l) ?? 0);
    const b = shut[S];
    const put = (k: string, v: number) => (v ? out.set(k, v) : out.delete(k));
    put(u, upper + (turns.upper + OVER - upper) * b);
    // the lower lid comes up to the edge of the upper one, which stays in sight with its lashes
    put(l, lower + (Math.min(lower, 0.74 * turns.lower) - lower) * b);
    // the lids go along with the eye by their constraint: the skin has to know
    const turn = (out.get(u) ?? 0) + LID_FOLLOWS.upper * (out.get(`eye.${S}:x`) ?? 0);
    put(LID_KEYS[S], Math.max(0, turn / (turns.upper + OVER)));
    put(LID_WIDE_KEYS[S], Math.max(0, -turn / LID_WIDE));
    put(`lid_upper.${S}:y`, (out.get(`lid_upper.${S}:y`) ?? 0) * (1 - 0.7 * b));
  }
  for (const [k, v] of out) if (!k.includes(':')) out.set(k, Math.min(1.3, Math.max(-0.3, v)));
  return out;
}

/** The face as it is acted: what each expression does with the controls. Lopsided where a living face is. */
export const EXPRESSIONS = {
  neutral: { about: 'at rest', controls: {} },
  joy: {
    about: 'a warm, open smile',
    controls: {
      smile: 0.85,
      'smile.L': 0.92,
      cheekRaise: 0.45,
      smileEyes: 0.2,
      upperLip: 0.7,
      jawOpen: 0.32,
      browRaise: 0.4,
    },
  },
  laugh: {
    about: 'a big laugh, eyes nearly shut',
    controls: {
      smile: 1,
      cheekRaise: 0.5,
      smileEyes: 1,
      upperLip: 0.85,
      lowerLip: 0.2,
      jawOpen: 0.95,
      browRaise: 0.6,
      'browRaise.L': 0.7,
    },
  },
  content: {
    about: 'a small closed smile',
    controls: { smile: 0.55, 'smile.R': 0.62, cheekRaise: 0.3, squint: 0.15, browRaise: 0.15 },
  },
  sad: {
    about: 'sorrow: brows up in the middle, corners down',
    controls: { browSad: 0.95, frown: 0.75, pout: 0.35, lidDrop: 0.35, lidAngle: -0.8, eyesY: -0.3 },
  },
  crying: {
    about: 'weeping, the mouth pulled open and down',
    controls: {
      browSad: 1,
      browAngry: 0.25,
      frown: 0.9,
      stretch: 0.55,
      lowerLip: 0.55,
      jawOpen: 0.42,
      squint: 0.95,
      blink: 0.45,
      lidAngle: -0.7,
      cheekRaise: 0.6,
      sneer: 0.25,
    },
  },
  anger: {
    about: 'angry, lips tight',
    controls: {
      browAngry: 1,
      squint: 0.3,
      lidAngle: 0.8,
      frown: 0.55,
      press: 0.75,
      sneer: 0.35,
      jawOut: 0.4,
    },
  },
  rage: {
    about: 'shouting with anger, teeth bared',
    controls: {
      browAngry: 1,
      wide: 0.3,
      lidAngle: 1,
      sneer: 0.9,
      upperLip: 0.75,
      lowerLip: 0.85,
      stretch: 0.6,
      frown: 0.45,
      jawOpen: 0.62,
    },
  },
  fear: {
    about: 'afraid: brows up and drawn together, mouth drawn wide',
    controls: {
      browSad: 0.9,
      browOuter: 0.35,
      wide: 0.85,
      lidAngle: -0.25,
      stretch: 0.8,
      frown: 0.4,
      lowerLip: 0.45,
      jawOpen: 0.16,
    },
  },
  terror: {
    about: 'horror, screaming',
    controls: {
      browSad: 1,
      browOuter: 0.6,
      wide: 1,
      stretch: 0.6,
      frown: 0.35,
      upperLip: 0.35,
      lowerLip: 0.6,
      jawOpen: 1,
    },
  },
  surprise: {
    about: 'startled: brows high, mouth an o',
    controls: { browRaise: 1, browOuter: 0.35, wide: 0.9, jawOpen: 0.5, mouthO: 0.65 },
  },
  wonder: {
    about: 'marvelling, mouth a little open',
    controls: { browRaise: 0.75, wide: 0.5, jawOpen: 0.26, smile: 0.35, mouthO: 0.25, eyesY: 0.35 },
  },
  disgust: {
    about: 'disgusted: nose wrinkled, lip curled',
    controls: {
      sneer: 0.95,
      'sneer.R': 0.7,
      browAngry: 0.6,
      squint: 0.55,
      frown: 0.65,
      upperLip: 0.35,
      'upperLip.R': 0.15,
      pout: 0.25,
      tongueOut: 0.1,
      eyesX: -0.25,
    },
  },
  doubt: {
    about: 'sceptical: one brow up, mouth to the side',
    controls: {
      'browOuter.L': 0.95,
      'browSad.L': 0.45,
      'browAngry.R': 0.6,
      'squint.R': 0.45,
      mouthSide: -0.6,
      'frown.L': 0.35,
      press: 0.3,
      eyesX: 0.35,
    },
  },
  smug: {
    about: 'pleased with oneself: half a smile, heavy lids',
    controls: {
      'smile.L': 0.85,
      'smile.R': 0.2,
      lidDrop: 0.6,
      'browOuter.L': 0.6,
      'browRaise.R': 0.2,
      mouthSide: 0.3,
      press: 0.2,
      eyesX: 0.3,
    },
  },
  tired: {
    about: 'worn out',
    controls: { lidDrop: 0.95, browSad: 0.35, frown: 0.3, lidAngle: -0.45, eyesY: -0.35, jawOpen: 0.05 },
  },
  sleepy: {
    about: 'falling asleep, one eye still open',
    controls: {
      blink: 0.78,
      'blink.L': 0.6,
      browRaise: 0.5,
      'browRaise.L': 0.7,
      jawOpen: 0.22,
      mouthO: 0.2,
      eyesY: -0.3,
    },
  },
  asleep: { about: 'eyes shut, face loose', controls: { blink: 1, jawOpen: 0.08, frown: 0.08 } },
  yawn: {
    about: 'a wide yawn',
    controls: { jawOpen: 1, mouthO: 0.55, blink: 0.85, browRaise: 0.55, squint: 0.5, sneer: 0.2 },
  },
  love: {
    about: 'smitten: soft eyes, a dreamy smile',
    controls: {
      smile: 0.7,
      browSad: 0.55,
      browOuter: 0.15,
      lidDrop: 0.35,
      cheekRaise: 0.45,
      eyesY: 0.2,
      lidAngle: -0.35,
    },
  },
  kiss: { about: 'lips pursed, eyes closed', controls: { pucker: 1, blink: 1, browRaise: 0.35 } },
  pain: {
    about: 'hurt: everything drawn together, teeth clenched',
    controls: {
      browAngry: 1,
      'browAngry.R': 0.85,
      smileEyes: 1,
      blink: 0.15,
      lidAngle: 0.5,
      cheekRaise: 0.4,
      sneer: 0.8,
      stretch: 0.85,
      upperLip: 0.75,
      lowerLip: 0.6,
      frown: 0.25,
      jawOpen: 0.08,
    },
  },
  thinking: {
    about: 'pondering, eyes up and away',
    controls: {
      eyesX: 0.7,
      eyesY: 0.75,
      'browOuter.L': 0.5,
      'browAngry.R': 0.35,
      mouthSide: 0.65,
      pucker: 0.25,
      press: 0.25,
    },
  },
  determined: {
    about: 'resolved: brows set, jaw firm',
    controls: { browAngry: 0.65, squint: 0.35, press: 0.55, jawOut: 0.35, 'smile.L': 0.12, lidAngle: 0.35 },
  },
  embarrassed: {
    about: 'caught out: a crooked smile, eyes away',
    controls: {
      smile: 0.5,
      'smile.R': 0.75,
      browSad: 0.8,
      press: 0.35,
      eyesX: -0.75,
      eyesY: -0.4,
      stretch: 0.35,
      squint: 0.2,
    },
  },
  proud: {
    about: 'proud: chest out in the face',
    controls: { smile: 0.55, lidDrop: 0.42, browRaise: 0.5, pout: 0.2, press: 0.3, jawOut: 0.2 },
  },
  bored: {
    about: 'bored: lids half down, mouth slack to one side',
    controls: {
      lidDrop: 0.85,
      eyesX: 0.55,
      eyesY: 0.25,
      mouthSide: 0.4,
      'frown.R': 0.3,
      browRaise: 0.12,
      puff: 0.12,
    },
  },
  shy: {
    about: 'shy: eyes down, a small smile',
    controls: {
      smile: 0.42,
      'smile.L': 0.55,
      browSad: 0.5,
      eyesY: -0.75,
      eyesX: -0.35,
      press: 0.4,
      lidDrop: 0.2,
    },
  },
  mischief: {
    about: 'up to something: a grin under low brows',
    controls: {
      smile: 0.85,
      'smile.R': 1,
      browAngry: 0.6,
      'browAngry.R': 0.25,
      'browOuter.R': 0.75,
      squint: 0.35,
      upperLip: 0.3,
      jawOpen: 0.08,
      lidAngle: 0.4,
    },
  },
  relief: {
    about: 'relieved: a breath out, brows loosening',
    controls: { smile: 0.5, browSad: 0.7, blink: 0.55, jawOpen: 0.24, mouthO: 0.3, cheekRaise: 0.2 },
  },
  confused: {
    about: 'puzzled',
    controls: {
      'browAngry.L': 0.7,
      'browOuter.R': 0.75,
      'browSad.R': 0.5,
      'squint.L': 0.4,
      jawOpen: 0.12,
      'frown.L': 0.45,
      mouthSide: -0.2,
    },
  },
  dizzy: {
    about: 'knocked silly, tongue out',
    controls: {
      blink: 0.55,
      'blink.R': 0.2,
      'browRaise.R': 0.8,
      'browAngry.L': 0.4,
      jawOpen: 0.45,
      tongueOut: 0.75,
      smile: 0.35,
      eyesY: 0.6,
    },
  },
} as const satisfies Record<string, { about: string; controls: FaceValues }>;
export type ExpressionName = keyof typeof EXPRESSIONS;
export const EXPRESSION_NAMES = Object.keys(EXPRESSIONS) as [ExpressionName, ...ExpressionName[]];

/** An expression's controls at a strength of 0…1 (up to 1.3: overdone). */
export function expressionValues(name: ExpressionName, amount = 1): Map<string, number> {
  return new Map([...bothSides(EXPRESSIONS[name].controls)].map(([k, v]) => [k, v * amount]));
}

/** The mouth of each viseme at full strength. */
const VISEME_CONTROLS: Readonly<Record<Viseme, FaceValues>> = {
  REST: {},
  MBP: { press: 0.8, jawOpen: 0 },
  AI: { jawOpen: 0.72, upperLip: 0.3, lowerLip: 0.32, stretch: 0.12, smile: 0.12 },
  E: { jawOpen: 0.3, stretch: 0.55, smile: 0.25, upperLip: 0.42, lowerLip: 0.42 },
  O: { jawOpen: 0.5, mouthO: 0.95 },
  U: { jawOpen: 0.17, pucker: 0.85, mouthO: 0.35 },
  FV: { biteLip: 1, upperLip: 0.38, jawOpen: 0.06, smile: 0.08 },
  L: { jawOpen: 0.36, tongueUp: 1, upperLip: 0.3, lowerLip: 0.2 },
  ETC: { jawOpen: 0.16, stretch: 0.22, upperLip: 0.32, lowerLip: 0.42 },
};

/** The controls of a mouth shape of speech at a strength of 0…1. Closed lips stay closed however soft it is said. */
export function visemeControls(viseme: Viseme, strength = 1): Record<string, number> {
  const k = viseme === 'MBP' || viseme === 'FV' ? Math.max(0.75, strength) : strength;
  return Object.fromEntries(Object.entries(VISEME_CONTROLS[viseme]).map(([c, v]) => [c, v * k]));
}

/** The bone and the axis of a bone channel ('lid_upper.L:x' → the bone, rotation or location, index). */
export function boneChannel(id: string): {
  bone: string;
  prop: 'rotation_euler' | 'location';
  index: number;
} {
  const [bone, axis] = id.split(':');
  const shift = axis.length > 1;
  return { bone, prop: shift ? 'location' : 'rotation_euler', index: 'xyz'.indexOf(axis[axis.length - 1]) };
}
