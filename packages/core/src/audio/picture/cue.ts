import type { SoundBus, SoundRoom } from '../../doc/film-types';

/*
 * A sound the picture asks for, before it is a strip: what makes it, where it lies in the film, and how it is
 * heard from the camera.
 */

/** What a cue belongs to: the parts of `sound.design` that can be asked for one by one. */
export const DESIGN_PARTS = [
  'PLACES',
  'STEPS',
  'CLOTHES',
  'TOUCHES',
  'EFFECTS',
  'IMPACTS',
  'SCRIPT',
] as const;
export type DesignPart = (typeof DESIGN_PARTS)[number];

export interface SoundSource {
  generator: string;
  params: Record<string, unknown>;
  seed?: number;
}

/** How something is heard from the camera. */
export interface Heard {
  /** dB over the time of the cue: [film frame from its start, dB]. */
  envelope: [number, number][];
  pan: number;
  pan_curve?: [number, number][];
  lowpass?: number;
}

export interface SoundCue {
  part: DesignPart;
  /** Names it among all cues of the film: making it again replaces it. */
  key: string;
  name: string;
  /** Number of its script scene ('' = none). */
  scene: string;
  source: SoundSource;
  /** Shot it moves with, and the film frame from that shot's start its main moment is at. */
  shot: string | null;
  at: number;
  /** Whether `at` is its accent rather than its beginning. */
  accent?: boolean;
  /** Film frames it lasts; absent: to its end. */
  length?: number;
  loop?: boolean;
  bus: SoundBus;
  gain: number;
  heard?: Heard;
  /** Hertz above which it is softened, whatever the camera does. */
  lowpass?: number;
  room?: SoundRoom | null;
  fade_in?: number;
  fade_out?: number;
}

/** A number for a text, for seeds that stay the same as long as what they are for does. */
export function seedOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0) % 100_000;
}
