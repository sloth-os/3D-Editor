import { hash32 } from '../generate/random';
import type { PcmSound } from './pcm';

/*
 * WAV files: reading the ones people have (8 to 32 bits, float, A-law and µ-law, "extensible" headers,
 * files over 4 GB) and writing the ones players read. Reading walks the file's chunks and never
 * trusts its numbers: sizes are checked against the bytes there are.
 */

export type WavEncoding = 'U8' | 'S16' | 'S24' | 'S32' | 'F32' | 'F64' | 'ALAW' | 'MULAW';

/** What a WAV file's header says, and where its samples are. */
export interface WavInfo {
  rate: number;
  channels: number;
  /** Samples per channel. */
  frames: number;
  encoding: WavEncoding;
  /** Byte offset of the first sample, and bytes from one frame (a sample of every channel) to the next. */
  offset: number;
  stride: number;
  /** Which speaker each channel is, as bits (0: the file does not say). */
  mask: number;
}

const BYTES: Readonly<Record<WavEncoding, number>> = {
  U8: 1,
  S16: 2,
  S24: 3,
  S32: 4,
  F32: 4,
  F64: 8,
  ALAW: 1,
  MULAW: 1,
};

const tag = (b: Uint8Array, at: number): string =>
  at + 4 <= b.length ? String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]) : '';

/** Whether the bytes begin as a WAV file does. */
export function isWav(bytes: Uint8Array): boolean {
  const t = tag(bytes, 0);
  return (t === 'RIFF' || t === 'RF64' || t === 'BW64') && tag(bytes, 8) === 'WAVE';
}

function encodingOf(format: number, bits: number): WavEncoding | null {
  if (format === 1)
    return bits === 8 ? 'U8' : bits === 16 ? 'S16' : bits === 24 ? 'S24' : bits === 32 ? 'S32' : null;
  if (format === 3) return bits === 32 ? 'F32' : bits === 64 ? 'F64' : null;
  if (format === 6 && bits === 8) return 'ALAW';
  if (format === 7 && bits === 8) return 'MULAW';
  return null;
}

/** Reads a WAV file's header. Throws an error that says what is wrong with a file it cannot read. */
export function wavInfo(bytes: Uint8Array): WavInfo {
  if (!isWav(bytes)) throw new Error('This is no WAV file (it does not begin with RIFF … WAVE)');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let info: Omit<WavInfo, 'frames' | 'offset'> | null = null;
  let long: number | null = null;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = tag(bytes, at);
    const body = at + 8;
    let size = v.getUint32(at + 4, true);
    if (id === 'ds64' && body + 16 <= bytes.length) {
      // files over 4 GB: the 64-bit size of the data
      long = v.getUint32(body + 8, true) + v.getUint32(body + 12, true) * 4294967296;
    } else if (id === 'fmt ' && size >= 16 && body + 16 <= bytes.length) {
      let format = v.getUint16(body, true);
      const channels = v.getUint16(body + 2, true);
      const rate = v.getUint32(body + 4, true);
      const align = v.getUint16(body + 12, true);
      const bits = v.getUint16(body + 14, true);
      let mask = 0;
      if (format === 0xfffe && size >= 40 && body + 26 <= bytes.length) {
        mask = v.getUint32(body + 20, true);
        format = v.getUint16(body + 24, true);
      }
      const encoding = encodingOf(format, bits);
      if (!encoding)
        throw new Error(
          `This WAV file is compressed or unusual (format ${format}, ${bits} bits): save it as 16-bit or 24-bit PCM`,
        );
      if (!(channels >= 1 && channels <= 64) || !(rate >= 1000 && rate <= 768000))
        throw new Error(`This WAV file's header is broken (${channels} channels at ${rate} Hz)`);
      info = { rate, channels, encoding, stride: Math.max(align, channels * BYTES[encoding]), mask };
    } else if (id === 'data') {
      if (!info) throw new Error("This WAV file's samples come before its format: it is broken");
      if (size === 0xffffffff && long !== null) size = long;
      // a recorder that was cut off leaves a size of 0 or one that is too large
      const there = bytes.length - body;
      const used = size === 0 || size > there ? there : size;
      return { ...info, offset: body, frames: Math.floor(used / info.stride) };
    }
    at = body + size + (size & 1);
  }
  throw new Error(info ? 'This WAV file has no samples in it' : 'This WAV file has no format in it');
}

/** Samples `start` … `start + n` of one channel into `out` from `at` on; what lies outside the file is 0. */
export function readWavSamples(
  bytes: Uint8Array,
  info: WavInfo,
  channel: number,
  start: number,
  n: number,
  out: Float32Array,
  at = 0,
): void {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const from = Math.max(0, start);
  const to = Math.min(info.frames, start + n);
  if (from >= to) {
    out.fill(0, at, at + n);
    return;
  }
  out.fill(0, at, at + from - start);
  out.fill(0, at + to - start, at + n);
  let p = info.offset + from * info.stride + channel * BYTES[info.encoding];
  let k = at + from - start;
  const end = at + to - start;
  const step = info.stride;
  switch (info.encoding) {
    case 'U8':
      for (; k < end; k++, p += step) out[k] = (v.getUint8(p) - 128) / 128;
      return;
    case 'S16':
      for (; k < end; k++, p += step) out[k] = v.getInt16(p, true) / 32768;
      return;
    case 'S24':
      for (; k < end; k++, p += step) out[k] = ((v.getInt8(p + 2) << 16) | v.getUint16(p, true)) / 8388608;
      return;
    case 'S32':
      for (; k < end; k++, p += step) out[k] = v.getInt32(p, true) / 2147483648;
      return;
    case 'F32':
      for (; k < end; k++, p += step) out[k] = finite(v.getFloat32(p, true));
      return;
    case 'F64':
      for (; k < end; k++, p += step) out[k] = finite(v.getFloat64(p, true));
      return;
    case 'ALAW':
      for (; k < end; k++, p += step) out[k] = alaw(v.getUint8(p));
      return;
    case 'MULAW':
      for (; k < end; k++, p += step) out[k] = mulaw(v.getUint8(p));
      return;
  }
}

/** A float sample that can be mixed: broken files hold NaN and huge values. */
const finite = (x: number): number => (x > -64 && x < 64 ? x : 0);

function alaw(byte: number): number {
  const b = byte ^ 0x55;
  const e = (b >> 4) & 7;
  const m = ((b & 15) << 4) + 8;
  const v = e ? (m + 256) << (e - 1) : m;
  return (b & 0x80 ? v : -v) / 32768;
}

function mulaw(byte: number): number {
  const b = ~byte & 0xff;
  const v = ((((b & 15) << 3) + 132) << ((b >> 4) & 7)) - 132;
  return (b & 0x80 ? -v : v) / 32768;
}

/** The samples of a WAV file, with all its channels, at its own rate. */
export function readWav(bytes: Uint8Array): PcmSound {
  const info = wavInfo(bytes);
  const channels: Float32Array[] = [];
  for (let c = 0; c < info.channels; c++) {
    const out = new Float32Array(info.frames);
    readWavSamples(bytes, info, c, 0, info.frames, out);
    channels.push(out);
  }
  return { rate: info.rate, channels };
}

/** How written samples are stored: 16-bit (dithered), 24-bit, or 32-bit float. */
export type WavFormat = 'S16' | 'S24' | 'F32';

/**
 * The header of a WAV file of `frames` samples per channel, everything before the samples: for writing a
 * long file in blocks (wavSamples).
 */
export function wavHeader(format: WavFormat, rate: number, channels: number, frames: number): Uint8Array {
  const bytes = BYTES[format];
  const data = frames * channels * bytes;
  const pad = data & 1;
  const float = format === 'F32';
  const fmt = float ? 18 : 16;
  const fact = float ? 12 : 0;
  const big = data + pad + 100 > 0xffffffff;
  const size = 12 + (big ? 36 : 0) + 8 + fmt + fact + 8;
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  let at = 0;
  const text = (s: string) => {
    for (let i = 0; i < 4; i++) out[at++] = s.charCodeAt(i);
  };
  const u32 = (x: number) => {
    v.setUint32(at, x, true);
    at += 4;
  };
  const u16 = (x: number) => {
    v.setUint16(at, x, true);
    at += 2;
  };
  const u64 = (x: number) => {
    u32(x % 4294967296);
    u32(Math.floor(x / 4294967296));
  };
  text(big ? 'RF64' : 'RIFF');
  u32(big ? 0xffffffff : size - 8 + data + pad);
  text('WAVE');
  if (big) {
    text('ds64');
    u32(28);
    u64(size - 8 + data + pad);
    u64(data);
    u64(frames);
    u32(0);
  }
  text('fmt ');
  u32(fmt);
  u16(float ? 3 : 1);
  u16(channels);
  u32(rate);
  u32(rate * channels * bytes);
  u16(channels * bytes);
  u16(bytes * 8);
  if (float) {
    u16(0);
    text('fact');
    u32(4);
    u32(Math.min(frames, 0xffffffff));
  }
  text('data');
  u32(big ? 0xffffffff : data);
  return out;
}

/**
 * Samples as the bytes of a WAV file, channels interleaved. `position` is the first one's place in the
 * file: the dither of 16-bit files goes by it, so that a file written in blocks is the one written at once.
 */
export function wavSamples(
  channels: readonly Float32Array[],
  format: WavFormat,
  position = 0,
  start = 0,
  n = (channels[0]?.length ?? 0) - start,
): Uint8Array {
  const count = channels.length;
  const bytes = BYTES[format];
  const out = new Uint8Array(n * count * bytes);
  const v = new DataView(out.buffer);
  for (let c = 0; c < count; c++) {
    const src = channels[c];
    let p = c * bytes;
    const step = count * bytes;
    if (format === 'F32') for (let i = 0; i < n; i++, p += step) v.setFloat32(p, src[start + i], true);
    else if (format === 'S24')
      for (let i = 0; i < n; i++, p += step) {
        const x = Math.max(-8388608, Math.min(8388607, Math.round(src[start + i] * 8388608)));
        v.setInt16(p, x & 0xffff, true);
        v.setInt8(p + 2, x >> 16);
      }
    else
      for (let i = 0; i < n; i++, p += step) {
        // two uniform random numbers (their sum is triangular) keep quiet passages free of distortion
        const r = hash32((position + i) * 2 + c + 0x5bd1e995);
        const s = src[start + i];
        const x = s === 0 ? 0 : s * 32768 + ((r & 0xffff) + (r >>> 16)) / 65536 - 1;
        v.setInt16(p, Math.max(-32768, Math.min(32767, Math.round(x))), true);
      }
  }
  return out;
}

/** A sound as a WAV file. */
export function writeWav(sound: PcmSound, format: WavFormat = 'S16'): Uint8Array {
  const frames = sound.channels[0]?.length ?? 0;
  const header = wavHeader(format, sound.rate, sound.channels.length, frames);
  const data = wavSamples(sound.channels, format);
  const out = new Uint8Array(header.length + data.length + (data.length & 1));
  out.set(header);
  out.set(data, header.length);
  return out;
}
