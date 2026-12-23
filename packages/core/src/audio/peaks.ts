import { soundSamples, type PcmSound } from './pcm';

/** The shape of a sound for drawing it: per column its lowest and highest sample and its level. */
export interface SoundPeaks {
  min: Float32Array;
  max: Float32Array;
  /** Root mean square: the body of the waveform inside its peaks. */
  rms: Float32Array;
}

/**
 * The waveform of a sound in `count` columns, over all its channels. `from` and `to` are the seconds
 * they cover (default: the whole sound); columns outside the sound are 0.
 */
export function soundPeaks(
  sound: PcmSound,
  count: number,
  from = 0,
  to = soundSamples(sound) / sound.rate,
): SoundPeaks {
  const columns = Math.max(0, Math.floor(count));
  const out = {
    min: new Float32Array(columns),
    max: new Float32Array(columns),
    rms: new Float32Array(columns),
  };
  const n = soundSamples(sound);
  const start = from * sound.rate;
  const width = ((to - from) * sound.rate) / Math.max(1, columns);
  if (!(width > 0)) return out;
  for (let c = 0; c < columns; c++) {
    const a = Math.max(0, Math.floor(start + c * width));
    // a column narrower than a sample still shows the sample it is in
    const b = Math.min(n, Math.max(a + 1, Math.floor(start + (c + 1) * width)));
    if (a >= b) continue;
    let lo = Infinity;
    let hi = -Infinity;
    let sum = 0;
    for (const ch of sound.channels)
      for (let i = a; i < b; i++) {
        const x = ch[i];
        if (x < lo) lo = x;
        if (x > hi) hi = x;
        sum += x * x;
      }
    out.min[c] = lo;
    out.max[c] = hi;
    out.rms[c] = Math.sqrt(sum / ((b - a) * sound.channels.length));
  }
  return out;
}
