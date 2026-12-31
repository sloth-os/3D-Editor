import { filmTimecode, type FilmCodec, type FilmVideoQuality } from '@3d-editor/core';
import {
  bt709Args,
  encoderArgs,
  rawInputArgs,
  type EncodeSettings,
  type EncodingSettings,
  type VideoQuality,
} from './ffmpeg';

/*
 * The ffmpeg command lines of a film export: the picture on its own first, then the sound and the
 * subtitles beside it without encoding the picture again (docs/film-export.md).
 */

/** Rate control of a film: finer than that of the reference clips, for it is what is watched in the end. */
export const FILM_ENCODING: Readonly<Record<FilmVideoQuality, EncodingSettings>> = {
  small: { preset: 'medium', crf: 26, vp9Crf: 38, vp9Speed: 4 },
  good: { preset: 'medium', crf: 19, vp9Crf: 30, vp9Speed: 3 },
  best: { preset: 'slow', crf: 15, vp9Crf: 22, vp9Speed: 2 },
};

/** The quality whose encoder takes as much memory (memory.ts). */
export const FILM_ENCODER_MEMORY: Readonly<Record<FilmVideoQuality, VideoQuality>> = {
  small: 'standard',
  good: 'standard',
  best: 'high',
};

/** Masters: ProRes 422, 422 HQ and 4444, 10 bits, every frame on its own. */
const PRORES: Readonly<Record<FilmVideoQuality, { profile: number; pixels: string }>> = {
  small: { profile: 2, pixels: 'yuv422p10le' },
  good: { profile: 3, pixels: 'yuv422p10le' },
  best: { profile: 4, pixels: 'yuv444p10le' },
};

/** The container of a film. */
export const filmExtension = (codec: FilmCodec): 'mp4' | 'webm' | 'mov' =>
  codec === 'vp9' ? 'webm' : codec === 'prores' ? 'mov' : 'mp4';

/** The codec a film is written with by an ffmpeg with these encoders. */
export function filmCodec(codec: FilmCodec, encoders: ReadonlySet<string>): FilmCodec {
  const needs = codec === 'vp9' ? 'libvpx-vp9' : codec === 'prores' ? 'prores_ks' : null;
  return needs && !encoders.has(needs) ? 'h264' : codec;
}

/** The arguments that encode the film's frames (RGBA on stdin), a key frame at every cut. */
export function filmEncoderArgs({
  codec,
  ...s
}: Omit<EncodeSettings, 'quality' | 'input' | 'encoding' | 'codec'> & {
  codec: FilmCodec;
  video_quality: FilmVideoQuality;
}): string[] {
  if (codec === 'prores') {
    const { profile, pixels } = PRORES[s.video_quality];
    return [
      ...rawInputArgs({ ...s, input: 'rgba' }),
      // (the maker's mark some programs look for)
      ...['-c:v', 'prores_ks', '-profile:v', String(profile), '-vendor', 'apl0'],
      ...bt709Args(pixels),
      ...['-f', 'mov', s.output],
    ];
  }
  return encoderArgs({
    ...s,
    codec,
    input: 'rgba',
    quality: FILM_ENCODER_MEMORY[s.video_quality],
    encoding: FILM_ENCODING[s.video_quality],
  });
}

export interface MuxSettings {
  /** The encoded picture. */
  video: string;
  /** The mix as WAV, null for a film without a sound track. */
  sound: string | null;
  /** SubRip subtitles for a track viewers can switch on. */
  subtitles?: string | null;
  output: string;
  codec: FilmCodec;
  /** kbit/s; the sound of a master is not packed. */
  audio_bitrate: number;
  /** Film frame a master begins with, and frames a second: its timecode is the film's. */
  from?: number;
  fps?: number;
  title?: string;
  author?: string;
}

/** The arguments that put picture, sound and subtitles into one file; the picture is copied. */
export function filmMuxArgs(m: MuxSettings): string[] {
  const webm = m.codec === 'vp9';
  const master = m.codec === 'prores';
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', m.video];
  if (m.sound) args.push('-i', m.sound);
  if (m.subtitles) args.push('-f', 'srt', '-i', m.subtitles);
  args.push('-map', '0:v:0');
  if (m.sound) args.push('-map', '1:a:0');
  if (m.subtitles) args.push('-map', `${m.sound ? 2 : 1}:s:0`);
  args.push('-map_metadata', '-1', '-c:v', 'copy');
  if (m.sound)
    args.push(
      ...(master ? ['-c:a', 'pcm_s24le'] : ['-c:a', webm ? 'libopus' : 'aac', '-b:a', `${m.audio_bitrate}k`]),
      ...['-ar', '48000', '-ac', '2'],
    );
  if (m.subtitles) args.push('-c:s', webm ? 'webvtt' : 'mov_text');
  const line = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (m.title?.trim()) args.push('-metadata', `title=${line(m.title)}`);
  if (m.author?.trim()) args.push('-metadata', `artist=${line(m.author)}`);
  if (master && m.fps) args.push('-timecode', filmTimecode(m.from ?? 0, m.fps));
  // tracks are cut to whole units of the file's clock: samples, so that sound and picture end together
  if (!webm) args.push('-movie_timescale', '48000');
  // (a master is opened from a disk: its index may stand at its end)
  if (m.codec === 'h264') args.push('-movflags', '+faststart');
  args.push('-f', filmExtension(m.codec), m.output);
  return args;
}

/** Shortest stretch without light, and without motion, that is reported (seconds). */
export const BLACK_SECONDS = 0.4;
export const STILL_SECONDS = 1.5;

/**
 * The arguments that decode a finished film once and measure it: its frames (`-progress`), its streams,
 * stretches that are black or do not move, the loudness and peak of its sound (all on stderr).
 */
export function filmCheckArgs(input: string, sound: boolean): string[] {
  const args = ['-hide_banner', '-nostats', '-nostdin', '-i', input, '-map', '0:v:0'];
  args.push(
    '-vf',
    `scale=w=min(iw\\,480):h=-2,blackdetect=d=${BLACK_SECONDS}:pix_th=0.05:pic_th=0.995,freezedetect=n=0.0002:d=${STILL_SECONDS}`,
  );
  if (sound) args.push('-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=quiet');
  args.push('-progress', 'pipe:2', '-f', 'null', '-');
  return args;
}
