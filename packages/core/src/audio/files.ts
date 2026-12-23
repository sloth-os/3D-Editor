import type { SoundBus } from '../doc/film-types';
import { isWav } from './wav';

/** Largest sound file a project takes. */
export const MAX_SOUND_BYTES = 48 * 1024 * 1024;

/** The kind of a sound file by its first bytes. */
export function soundMime(b: Uint8Array): string | null {
  const text = (at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
  if (isWav(b)) return 'audio/wav';
  if (text(0, 4) === 'OggS') return 'audio/ogg';
  if (text(0, 4) === 'fLaC') return 'audio/flac';
  if (text(4, 4) === 'ftyp') return 'audio/mp4';
  if (text(0, 4) === 'FORM' && text(8, 3) === 'AIF') return 'audio/aiff';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'audio/webm';
  if (text(0, 3) === 'ID3') return 'audio/mpeg';
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'audio/aac';
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'audio/mpeg';
  return null;
}

/**
 * The lowest channel a sound of `bus` can lie on from film frame `from` to `to`: channels hold one bus
 * each, and nothing overlaps on one.
 */
export function freeSoundChannel(
  taken: readonly { channel: number; bus: SoundBus | null; from: number; to: number }[],
  bus: SoundBus,
  from: number,
  to: number,
): number {
  for (let channel = 1; ; channel++) {
    const on = taken.filter((t) => t.channel === channel);
    if (on.every((t) => t.bus === bus && (t.to <= from || t.from >= to))) return channel;
  }
}
