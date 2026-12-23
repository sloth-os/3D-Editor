/*
 * Sound as samples: what decoders give, generators make, the mixer adds up and the meters read.
 */

/** Samples per second of everything the film mixes and writes. */
export const SOUND_RATE = 48000;

/**
 * A sound as samples, one array per channel, all of one length; ±1 is full scale. Treat it as
 * immutable: caches hand the same arrays to everybody.
 */
export interface PcmSound {
  rate: number;
  channels: Float32Array[];
}

/** Samples per channel. */
export const soundSamples = (sound: PcmSound): number => sound.channels[0]?.length ?? 0;

export const soundSeconds = (sound: PcmSound): number => soundSamples(sound) / sound.rate;

/**
 * Speakers of a multichannel sound by the number of its channels, as WAV files order them (front left,
 * front right, centre, bass, back left, back right, side left, side right).
 */
const LAYOUTS: Readonly<Record<number, readonly number[]>> = {
  3: [0x1, 0x2, 0x4],
  4: [0x1, 0x2, 0x10, 0x20],
  5: [0x1, 0x2, 0x4, 0x10, 0x20],
  6: [0x1, 0x2, 0x4, 0x8, 0x10, 0x20],
  7: [0x1, 0x2, 0x4, 0x8, 0x100, 0x200, 0x400],
  8: [0x1, 0x2, 0x4, 0x8, 0x10, 0x20, 0x200, 0x400],
};

/** What a speaker adds to the left and right of a stereo sound (ITU-R BS.775: 0.707 for centre and back). */
function shares(speaker: number): [number, number] {
  const side = Math.SQRT1_2;
  if (speaker === 0x1) return [1, 0];
  if (speaker === 0x2) return [0, 1];
  if (speaker === 0x4) return [side, side];
  if (speaker === 0x8) return [0, 0]; // the bass channel is left out, as broadcasters do
  if (speaker === 0x10 || speaker === 0x200) return [side, 0];
  if (speaker === 0x20 || speaker === 0x400) return [0, side];
  return [0.5, 0.5];
}

/**
 * The sound with at most two channels: more are mixed down by their place (front, centre, back), at a
 * level where they cannot exceed full scale. `mask` says which speakers they are when the file does.
 */
export function atMostStereo(sound: PcmSound, mask = 0): PcmSound {
  const n = sound.channels.length;
  if (n <= 2) return sound;
  const bits: number[] = [];
  for (let b = 0; b < 18; b++) if (mask & (1 << b)) bits.push(1 << b);
  const layout = bits.length === n ? bits : (LAYOUTS[n] ?? []);
  const parts = sound.channels.map((_, i) => shares(layout[i] ?? (i % 2 ? 0x2 : 0x1)));
  const most = Math.max(...[0, 1].map((side) => parts.reduce((sum, p) => sum + p[side], 0)));
  const out = [0, 1].map((side) => {
    const mixed = new Float32Array(soundSamples(sound));
    sound.channels.forEach((c, i) => {
      const g = parts[i][side] / Math.max(1, most);
      if (g) for (let k = 0; k < mixed.length; k++) mixed[k] += c[k] * g;
    });
    return mixed;
  });
  return { rate: sound.rate, channels: out };
}
