import type { FilmVideoQuality } from '@3d-editor/core';
import { encoderArgs, type EncodeSettings, type EncodingSettings, type VideoQuality } from './ffmpeg';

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

/** The arguments that encode the film's frames (RGBA on stdin), a key frame at every cut. */
export function filmEncoderArgs(
  s: Omit<EncodeSettings, 'quality' | 'input' | 'encoding'> & { video_quality: FilmVideoQuality },
): string[] {
  return encoderArgs({
    ...s,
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
  codec: 'h264' | 'vp9';
  /** kbit/s. */
  audio_bitrate: number;
  title?: string;
  author?: string;
}

/** The arguments that put picture, sound and subtitles into one file; the picture is copied. */
export function filmMuxArgs(m: MuxSettings): string[] {
  const mp4 = m.codec === 'h264';
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', m.video];
  if (m.sound) args.push('-i', m.sound);
  if (m.subtitles) args.push('-f', 'srt', '-i', m.subtitles);
  args.push('-map', '0:v:0');
  if (m.sound) args.push('-map', '1:a:0');
  if (m.subtitles) args.push('-map', `${m.sound ? 2 : 1}:s:0`);
  args.push('-map_metadata', '-1', '-c:v', 'copy');
  if (m.sound)
    args.push(
      ...['-c:a', mp4 ? 'aac' : 'libopus', '-b:a', `${m.audio_bitrate}k`],
      ...['-ar', '48000', '-ac', '2'],
    );
  if (m.subtitles) args.push('-c:s', mp4 ? 'mov_text' : 'webvtt');
  const line = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (m.title?.trim()) args.push('-metadata', `title=${line(m.title)}`);
  if (m.author?.trim()) args.push('-metadata', `artist=${line(m.author)}`);
  // tracks are cut to whole units of the file's clock: samples, so that sound and picture end together
  if (mp4) args.push('-movflags', '+faststart', '-movie_timescale', '48000');
  args.push('-f', mp4 ? 'mp4' : 'webm', m.output);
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
