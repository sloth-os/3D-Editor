import { describe, expect, it } from 'vitest';
import { Rng } from '../src/generate/random';
import {
  LoudnessMeter,
  atMostStereo,
  isWav,
  measureLoudness,
  readAt,
  readWav,
  readWavSamples,
  resampleSound,
  soundPeaks,
  soundSeconds,
  truePeakOf,
  wavHeader,
  wavInfo,
  wavSamples,
  writeWav,
  type PcmSound,
} from '../src/audio';

const sine = (rate: number, seconds: number, freq: number, level: number, phase = 0): Float32Array =>
  Float32Array.from(
    { length: Math.round(rate * seconds) },
    (_, i) => level * Math.sin((2 * Math.PI * freq * i) / rate + phase),
  );

const db = (x: number) => 10 ** (x / 20);

/** Largest difference between two runs of samples. */
const apart = (a: Float32Array, b: Float32Array, from = 0, to = a.length): number => {
  let most = 0;
  for (let i = from; i < to; i++) most = Math.max(most, Math.abs(a[i] - b[i]));
  return most;
};

/** A WAV file put together by hand: chunks of [id, bytes]. */
function chunks(...list: [string, number[]][]): Uint8Array {
  const body = list.flatMap(([id, data]) => [
    ...[...id].map((c) => c.charCodeAt(0)),
    data.length & 255,
    (data.length >> 8) & 255,
    (data.length >> 16) & 255,
    0,
    ...data,
    ...(data.length & 1 ? [0] : []),
  ]);
  const size = body.length + 4;
  return Uint8Array.from([
    ...[...'RIFF'].map((c) => c.charCodeAt(0)),
    size & 255,
    (size >> 8) & 255,
    (size >> 16) & 255,
    0,
    ...[...'WAVE'].map((c) => c.charCodeAt(0)),
    ...body,
  ]);
}

const format = (tag: number, channels: number, rate: number, bits: number, more: number[] = []): number[] => {
  const align = (channels * bits) / 8;
  const bytes = rate * align;
  return [
    tag & 255,
    tag >> 8,
    channels,
    0,
    rate & 255,
    (rate >> 8) & 255,
    (rate >> 16) & 255,
    0,
    bytes & 255,
    (bytes >> 8) & 255,
    (bytes >> 16) & 255,
    0,
    align,
    0,
    bits,
    0,
    ...more,
  ];
};

describe('WAV files', () => {
  const sound: PcmSound = {
    rate: 44100,
    channels: [sine(44100, 0.05, 440, 0.5), sine(44100, 0.05, 1200, 0.9)],
  };

  it('gives back what was written, as exactly as the format allows', () => {
    const steps = { S16: 1.6 / 32768, S24: 0.6 / 8388608, F32: 0 } as const;
    for (const f of ['S16', 'S24', 'F32'] as const) {
      const back = readWav(writeWav(sound, f));
      expect(back.rate).toBe(44100);
      expect(back.channels).toHaveLength(2);
      back.channels.forEach((c, i) => {
        expect(c.length).toBe(sound.channels[i].length);
        expect(apart(c, sound.channels[i])).toBeLessThanOrEqual(steps[f]);
      });
    }
  });

  it('writes the same bytes in blocks as at once', () => {
    for (const f of ['S16', 'S24', 'F32'] as const) {
      const whole = writeWav(sound, f);
      const n = sound.channels[0].length;
      const parts = [wavHeader(f, 44100, 2, n)];
      for (let at = 0; at < n; at += 700)
        parts.push(wavSamples(sound.channels, f, at, at, Math.min(700, n - at)));
      const joined = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
      let at = 0;
      for (const p of parts) {
        joined.set(p, at);
        at += p.length;
      }
      expect(whole.subarray(0, joined.length)).toEqual(joined);
    }
  });

  it('keeps silence silent and clips instead of wrapping round', () => {
    const quiet = writeWav({ rate: 48000, channels: [new Float32Array(64)] });
    expect(quiet.subarray(44).every((b) => b === 0)).toBe(true);
    const loud = readWav(writeWav({ rate: 48000, channels: [Float32Array.of(1.7, -1.7, 1, -1)] }));
    expect([...loud.channels[0]].map((v) => Math.sign(v))).toEqual([1, -1, 1, -1]);
    expect(Math.abs(loud.channels[0][0])).toBeGreaterThan(0.99);
  });

  it('reads 8-bit, A-law, µ-law, 32-bit and 64-bit samples', () => {
    const one = (tag: number, bits: number, data: number[]) => [
      ...readWav(chunks(['fmt ', format(tag, 1, 8000, bits)], ['data', data])).channels[0],
    ];
    expect(one(1, 8, [0, 128, 192])).toEqual([-1, 0, 0.5]);
    expect(one(1, 32, [0, 0, 0, 0x40, 0, 0, 0, 0x80])).toEqual([0.5, -1]);
    expect(one(3, 64, [...new Uint8Array(Float64Array.of(0.25, -0.75).buffer)])).toEqual([0.25, -0.75]);
    // both laws: full scale, and the smallest value on each side of nothing
    expect(one(6, 8, [0xaa, 0x2a, 0xd5])).toEqual([0.984375, -0.984375, 8 / 32768]);
    expect(one(7, 8, [0x80, 0x00, 0xff]).map((v) => Math.round(v * 32768) + 0)).toEqual([32124, -32124, 0]);
  });

  it('reads "extensible" headers and skips chunks it does not know', () => {
    const guid = [1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71];
    const file = chunks(
      ['LIST', [1, 2, 3]], // an odd size: the next chunk begins on an even byte
      ['fmt ', format(0xfffe, 2, 48000, 16, [22, 0, 16, 0, 3, 0, 0, 0, ...guid])],
      ['data', [0, 0x40, 0, 0xc0]],
    );
    const info = wavInfo(file);
    expect(info).toMatchObject({ channels: 2, rate: 48000, encoding: 'S16', frames: 1, mask: 3 });
    expect(readWav(file).channels.map((c) => c[0])).toEqual([0.5, -0.5]);
  });

  it('reads what is there of a file that was cut off', () => {
    const whole = writeWav(sound, 'S16');
    const cut = wavInfo(whole.subarray(0, whole.length - 1000));
    expect(cut.frames).toBe(sound.channels[0].length - 250);
  });

  it('says what is wrong with a file it cannot read', () => {
    expect(isWav(Uint8Array.of(1, 2, 3))).toBe(false);
    expect(() => wavInfo(Uint8Array.of(1, 2, 3))).toThrow(/no WAV file/);
    expect(() => wavInfo(chunks(['fmt ', format(0x55, 2, 48000, 16)], ['data', [0, 0]]))).toThrow(
      /compressed/,
    );
    expect(() => wavInfo(chunks(['fmt ', format(1, 1, 48000, 16)]))).toThrow(/no samples/);
    expect(() => wavInfo(chunks(['data', [0, 0]]))).toThrow(/broken/);
  });

  it('reads any stretch of a file alone, with silence around it', () => {
    const file = writeWav(sound, 'S16');
    const info = wavInfo(file);
    const all = readWav(file).channels[1];
    const part = new Float32Array(120).fill(9);
    readWavSamples(file, info, 1, -20, 100, part, 10);
    expect([...part.subarray(0, 10)]).toEqual(Array(10).fill(9));
    expect([...part.subarray(10, 30)]).toEqual(Array(20).fill(0));
    expect([...part.subarray(30, 110)]).toEqual([...all.subarray(0, 80)]);
    readWavSamples(file, info, 1, info.frames - 5, 20, part, 0);
    expect([...part.subarray(0, 5)]).toEqual([...all.subarray(info.frames - 5)]);
    expect([...part.subarray(5, 20)]).toEqual(Array(15).fill(0));
  });

  it('mixes more than two channels down to two without going over', () => {
    const ones = (n: number) => Array.from({ length: n }, () => Float32Array.of(1));
    const out = atMostStereo({ rate: 48000, channels: ones(6) }, 63);
    expect(out.channels).toHaveLength(2);
    for (const c of out.channels) expect(c[0]).toBeCloseTo(1, 6);
    // the centre is heard on both sides, a side only on its own
    const only = (k: number) => {
      const channels = Array.from({ length: 6 }, (_, i) => Float32Array.of(i === k ? 1 : 0));
      return atMostStereo({ rate: 48000, channels }).channels.map((c) => c[0]);
    };
    expect(only(2)[0]).toBeCloseTo(only(2)[1], 6);
    expect(only(0)[1]).toBe(0);
    expect(only(4)[1]).toBe(0);
    expect(only(3)).toEqual([0, 0]);
  });
});

describe('resampling', () => {
  it('keeps a tone at another rate', () => {
    for (const rate of [8000, 22050, 44100, 96000]) {
      const s = resampleSound({ rate, channels: [sine(rate, 0.5, 1000, 0.5)] });
      expect(s.rate).toBe(48000);
      expect(s.channels[0].length).toBe(24000);
      expect(apart(s.channels[0], sine(48000, 0.5, 1000, 0.5), 2000, 22000)).toBeLessThan(1e-4);
    }
  });

  it('takes away what the new rate cannot hold', () => {
    const x = resampleSound({ rate: 96000, channels: [sine(96000, 0.5, 30000, 0.9)] }).channels[0];
    expect(Math.max(...x.subarray(2000, 22000).map(Math.abs))).toBeLessThan(1e-3);
  });

  it('gives any block alone the samples it has in the whole', () => {
    const src = sine(48000, 0.2, 700, 0.8);
    for (const wrap of [false, true]) {
      const step = 1.37;
      const whole = new Float32Array(9000);
      readAt(src, 12.25, step, whole, 0, 9000, wrap);
      const blocks = new Float32Array(9000);
      for (let at = 0; at < 9000; at += 777)
        readAt(src, 12.25 + at * step, step, blocks, at, Math.min(777, 9000 - at), wrap);
      expect(apart(whole, blocks)).toBeLessThan(1e-6);
    }
  });

  it('copies exactly at the same speed, and goes round', () => {
    const src = Float32Array.of(1, 2, 3, 4, 5);
    const out = new Float32Array(12);
    readAt(src, -2, 1, out, 0, 12);
    expect([...out]).toEqual([0, 0, 1, 2, 3, 4, 5, 0, 0, 0, 0, 0]);
    out.fill(0);
    readAt(src, -2, 1, out, 0, 12, true);
    expect([...out]).toEqual([4, 5, 1, 2, 3, 4, 5, 1, 2, 3, 4, 5]);
  });
});

describe('loudness', () => {
  const stereo = (...parts: [number, number][]): PcmSound => {
    const x = Float32Array.from(
      parts.flatMap(([seconds, level]) => [...sine(48000, seconds, 1000, db(level))]),
    );
    return { rate: 48000, channels: [x, x] };
  };

  // the test signals of EBU Tech 3341 and 3342 (tones of 1 kHz in both channels)
  it('measures the standard test signals', () => {
    expect(measureLoudness(stereo([20, -23])).integrated).toBeCloseTo(-23, 1);
    expect(measureLoudness(stereo([20, -33])).integrated).toBeCloseTo(-33, 1);
    const quietEnds = measureLoudness(stereo([10, -36], [60, -23], [10, -36]));
    expect(Math.abs(quietEnds.integrated + 23)).toBeLessThan(0.1);
    const range = measureLoudness(stereo([20, -20], [20, -30]));
    expect(Math.abs(range.range - 10)).toBeLessThan(1);
    expect(Math.abs(measureLoudness(stereo([20, -20], [20, -15])).range - 5)).toBeLessThan(1);
  });

  it('measures the loudest moments of a short sound with silence around it', () => {
    const r = measureLoudness(stereo([0.2, -10]));
    // half of 400 ms: 3 dB less than the same tone going on
    expect(r.momentary).toBeCloseTo(-13, 0);
    expect(r.short_term).toBeCloseTo(-10 + 10 * Math.log10(0.2 / 3), 0);
    expect(r.seconds).toBeCloseTo(0.2, 6);
  });

  it('gives the same numbers whatever the blocks and nearly the same at other rates', () => {
    const rng = new Rng(3);
    const x = Float32Array.from({ length: 48000 * 6 }, () => rng.next() * 0.4 - 0.2);
    const whole = measureLoudness({ rate: 48000, channels: [x, x] });
    const meter = new LoudnessMeter(48000, 2);
    for (let at = 0; at < x.length; at += 1234) {
      const part = x.subarray(at, at + 1234);
      meter.add([part, part]);
    }
    const parts = meter.report();
    expect(parts.integrated).toBeCloseTo(whole.integrated, 6);
    expect(parts.true_peak).toBeCloseTo(whole.true_peak, 6);
    const tone = (rate: number) => measureLoudness({ rate, channels: [sine(rate, 5, 997, 0.5)] }).integrated;
    expect(tone(44100)).toBeCloseTo(tone(48000), 1);
    expect(tone(96000)).toBeCloseTo(tone(48000), 1);
  });

  it('finds the peak between the samples', () => {
    // a quarter of the rate, 45° off: no sample is above 0.707 of the wave's height
    const x = sine(48000, 0.1, 12000, 0.5, Math.PI / 4);
    expect(Math.max(...x)).toBeCloseTo(0.3536, 3);
    expect(measureLoudness({ rate: 48000, channels: [x] }).true_peak).toBeCloseTo(-6, 0);
    expect(truePeakOf(x, 11, x.length)).toBeGreaterThan(0.48);
    // a floor above every possible value saves the work and comes back
    expect(truePeakOf(x, 11, x.length, 2)).toBe(2);
  });

  it('calls silence silent', () => {
    const r = measureLoudness({ rate: 48000, channels: [new Float32Array(48000)] });
    expect(r).toMatchObject({ integrated: -70, momentary: -70, range: 0, true_peak: -120 });
    expect(measureLoudness({ rate: 48000, channels: [new Float32Array(0)] }).integrated).toBe(-70);
  });
});

describe('waveforms', () => {
  it('gives lowest, highest and mean level per column', () => {
    const x = new Float32Array(1000);
    x.fill(0.5, 250, 500);
    x.fill(-0.25, 500, 750);
    const p = soundPeaks({ rate: 1000, channels: [x] }, 4);
    expect([...p.max]).toEqual([0, 0.5, -0.25, 0]);
    expect([...p.min]).toEqual([0, 0.5, -0.25, 0]);
    expect([...p.rms]).toEqual([0, 0.5, 0.25, 0]);
  });

  it('draws a stretch, more columns than samples, and what lies outside', () => {
    const sound = { rate: 10, channels: [Float32Array.of(0.1, 0.2, 0.3, 0.4), Float32Array.of(0, 0, 0, -1)] };
    expect(soundSeconds(sound)).toBeCloseTo(0.4);
    const wide = soundPeaks(sound, 8);
    expect(wide.max[7]).toBeCloseTo(0.4);
    expect(wide.min[7]).toBe(-1);
    const part = soundPeaks(sound, 4, 0.2, 0.6);
    expect([...part.max].map((v) => Math.round(v * 10) / 10)).toEqual([0.3, 0.4, 0, 0]);
    expect(soundPeaks(sound, 0).min).toHaveLength(0);
  });
});
