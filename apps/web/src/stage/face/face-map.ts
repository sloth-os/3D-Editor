import type { FaceControlName } from '@3d-editor/core';

/*
 * The face as something to take hold of (docs/film-interface.md, "The face"): points on its picture that
 * are dragged, and which controls of the face each way of a point stands for.
 */

/** What a way of the hand does: one control up to `most`. */
interface Way {
  control: FaceControlName;
  most: number;
}

export interface FacePoint {
  id: string;
  label: string;
  sided: boolean;
  up?: Way;
  down?: Way;
  /** Away from the middle of the face; of a point in the middle, to the character's left. */
  out?: Way;
  into?: Way;
}

/** By the places the studio finds on a face it has drawn (studio/engine.ts, `headPlaces`). */
export const FACE_POINTS: readonly FacePoint[] = [
  {
    id: 'brow',
    label: 'Brow: up, or down and angry',
    sided: true,
    up: { control: 'browRaise', most: 1 },
    down: { control: 'browAngry', most: 1 },
  },
  {
    id: 'inner',
    label: 'Inner end of the brow: up is worry, grief',
    sided: true,
    up: { control: 'browSad', most: 1 },
  },
  {
    id: 'lid',
    label: 'Lids: up is wide open, down is shut',
    sided: true,
    up: { control: 'wide', most: 1 },
    down: { control: 'blink', most: 1 },
  },
  {
    id: 'cheek',
    label: 'Cheek: up as in a real smile',
    sided: true,
    up: { control: 'cheekRaise', most: 1 },
  },
  {
    id: 'corner',
    label: 'Corner of the mouth: up smiles, down frowns, outwards stretches',
    sided: true,
    up: { control: 'smile', most: 1 },
    down: { control: 'frown', most: 1 },
    out: { control: 'stretch', most: 1 },
  },
  {
    id: 'gaze',
    label: 'Where the eyes look',
    sided: false,
    up: { control: 'eyesY', most: 1 },
    down: { control: 'eyesY', most: -1 },
    out: { control: 'eyesX', most: 1 },
    into: { control: 'eyesX', most: -1 },
  },
  {
    id: 'jaw',
    label: 'Jaw: down opens the mouth, sideways moves it',
    sided: false,
    down: { control: 'jawOpen', most: 1 },
    out: { control: 'jawSide', most: 1 },
    into: { control: 'jawSide', most: -1 },
  },
  {
    id: 'lips',
    label: 'Lips: up pushes them out, down presses them together',
    sided: false,
    up: { control: 'pucker', most: 1 },
    down: { control: 'press', most: 1 },
  },
];

/** How far the hand goes for the whole of a control, as a share of the picture's width. */
const TRAVEL = 0.13;

/**
 * The values of the controls after a point was dragged by (dx, dy) shares of the picture (right, down) from
 * where it was taken hold of. `side`: which half of a sided point; `both`: the other half goes along.
 */
export function dragFace(
  p: FacePoint,
  side: 'L' | 'R' | null,
  both: boolean,
  from: Readonly<Record<string, number>>,
  dx: number,
  dy: number,
): Record<string, number> {
  const out: Record<string, number> = {};
  const sides = p.sided ? (both ? (['L', 'R'] as const) : [side!]) : [null];
  const outward = (side === 'R' ? -dx : dx) / TRAVEL;
  for (const s of sides) {
    const name = (w: Way) => (s ? `${w.control}.${s}` : w.control);
    const axis = (plus: Way | undefined, minus: Way | undefined, d: number) => {
      // where it stands now, along the way of the hand: a point goes on from there
      const was =
        plus && minus && plus.control === minus.control
          ? (from[name(plus)] ?? 0)
          : (plus ? (from[name(plus)] ?? 0) / plus.most : 0) -
            (minus ? (from[name(minus)] ?? 0) / minus.most : 0);
      const now = Math.max(minus ? -1 : 0, Math.min(plus ? 1 : 0, was + d));
      const round = (v: number) => Math.round(v * 100) / 100 || 0;
      if (plus && minus && plus.control === minus.control) out[name(plus)] = round(now);
      else {
        if (plus) out[name(plus)] = round(Math.max(0, now) * plus.most);
        if (minus) out[name(minus)] = round(Math.max(0, -now) * minus.most);
      }
    };
    if (p.up || p.down) axis(p.up, p.down, -dy / TRAVEL);
    if (p.out || p.into) axis(p.out, p.into, outward);
  }
  return out;
}

/** The controls by the part of the face, for the sliders. */
export const FACE_PARTS: readonly { title: string; controls: readonly FaceControlName[] }[] = [
  {
    title: 'Mouth',
    controls: [
      'smile',
      'frown',
      'stretch',
      'upperLip',
      'lowerLip',
      'mouthO',
      'pucker',
      'press',
      'lipsIn',
      'biteLip',
      'pout',
      'mouthSide',
    ],
  },
  { title: 'Jaw and tongue', controls: ['jawOpen', 'jawSide', 'jawOut', 'tongueOut', 'tongueUp'] },
  { title: 'Brows', controls: ['browRaise', 'browSad', 'browOuter', 'browAngry'] },
  {
    title: 'Eyes',
    controls: ['eyesX', 'eyesY', 'blink', 'wide', 'squint', 'smileEyes', 'lidDrop', 'lidAngle'],
  },
  { title: 'Cheeks and nose', controls: ['cheekRaise', 'puff', 'sneer'] },
];
