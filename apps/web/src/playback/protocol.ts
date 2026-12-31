import type { MixMeasurement, SoundBus, SoundRecipe } from '@3d-editor/core';
import type { DocPayload } from '../render/protocol';
import type { Answer } from './doc-thread';

/*
 * Messages between the page and the workers that make the film's sound (docs/film-interface.md, "How the
 * film plays"). A worker keeps the document it was sent, a mixer of it, and the sounds it made.
 */

export interface PeaksWish {
  /** The sound's id in the document. */
  sound: string;
  /** Columns a second. */
  rate: number;
}

/** The waveform of a sound, one byte per column: its highest and its mean level, 255 = full scale. */
export interface Peaks {
  rate: number;
  top: Uint8Array;
  body: Uint8Array;
}

export type SoundRequest = { id: number } & (
  | { type: 'doc'; doc: DocPayload }
  /**
   * The mix of film samples `start` to `start + count`, 48 kHz stereo, with the levels of its buses.
   * `buses`: only these are heard, at the level they have in the whole; `without`: strips left out, by id.
   */
  | { type: 'mix'; start: number; count: number; buses?: SoundBus[]; without?: string[] }
  /** Loudness and limiter of the whole film; answers null when another document came meanwhile. */
  | { type: 'measure' }
  | { type: 'levels'; levels: MixMeasurement | null }
  | { type: 'peaks'; wish: PeaksWish }
  /** What is heard to be wrong in the whole film: FilmFinding[]; null when another document came. */
  | { type: 'listen' }
  /** The sound of a recipe that is not in the document. */
  | { type: 'sound'; recipe: SoundRecipe }
  /** The page decoded a file the worker asked for (null: it could not). */
  | { type: 'decoded'; file: number; rate: number; channels: Float32Array[]; error?: string }
);

/** Samples of the film a reading of a meter stands for. */
export const METER_STEP = 1600;

export interface MixBlock {
  start: number;
  left: Float32Array;
  right: Float32Array;
  /**
   * The highest sample of each bus in every METER_STEP samples, and of what is heard at the left and the
   * right: for the meters. A bus without a sound is left out.
   */
  levels: Partial<Record<SoundBus | 'LEFT' | 'RIGHT', Float32Array>>;
}

/** The worker cannot decode a compressed file: the page does (`decoded` answers). */
export interface DecodeRequest {
  type: 'decode';
  file: number;
  bytes: Uint8Array;
  mime: string;
}

export type SoundResponse = Answer | DecodeRequest;
