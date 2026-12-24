import { randomBytes } from 'node:crypto';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readWav, soundMime, type PcmSound } from '@3d-editor/core';
import { runFfmpeg } from './ffmpeg';

/*
 * Decodes the sound files of a project (MP3, Ogg, FLAC, M4A …) with ffmpeg. They come from anywhere, so
 * ffmpeg is told what the file is by its first bytes and never guesses: a playlist that calls itself a
 * song could make it read other files or addresses. It may open nothing but that one file, and a sound
 * may not be longer than MAX_DECODED_SECONDS or take longer than DECODE_TIMEOUT_MS.
 */

/** ffmpeg's demuxers by the kind of file core finds in its first bytes. */
export const SOUND_DEMUXERS: Readonly<Record<string, string>> = {
  'audio/wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/mp4': 'mov',
  'audio/aiff': 'aiff',
  'audio/webm': 'matroska',
  'audio/mpeg': 'mp3',
  'audio/aac': 'aac',
};

export const MAX_DECODED_SECONDS = 3600;
export const DECODE_TIMEOUT_MS = 120_000;

/** The arguments that decode the first sound track of `input` to a WAV file of 32-bit numbers. */
export function decodeSoundArgs(demuxer: string, input: string, output: string): string[] {
  return [
    ...['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-threads', '1'],
    ...['-protocol_whitelist', 'file,pipe', '-f', demuxer, '-i', input],
    ...['-map', '0:a:0', '-vn', '-sn', '-dn', '-map_metadata', '-1'],
    ...['-t', String(MAX_DECODED_SECONDS), '-c:a', 'pcm_f32le', '-f', 'wav', output],
  ];
}

/** The samples of a sound file, at its own rate and with its own channels. `dir`: for the files between. */
export async function decodeSound(
  ffmpegPath: string,
  bytes: Uint8Array,
  mime: string,
  dir: string,
): Promise<PcmSound> {
  const kind = soundMime(bytes);
  const demuxer = kind && SOUND_DEMUXERS[kind];
  if (!demuxer) throw new Error(`it is no sound file this server knows${mime ? ` (${mime})` : ''}`);
  const base = path.join(dir, `.sound-${randomBytes(6).toString('hex')}`);
  const [input, output] = [`${base}.in`, `${base}.wav`];
  const timeout = AbortSignal.timeout(DECODE_TIMEOUT_MS);
  try {
    await writeFile(input, bytes);
    await runFfmpeg(ffmpegPath, decodeSoundArgs(demuxer, input, output), { signal: timeout });
    if ((await stat(output)).size < 45) throw new Error('it holds no sound');
    return readWav(new Uint8Array(await readFile(output)));
  } catch (err) {
    if (timeout.aborted)
      throw new Error(`decoding took longer than ${DECODE_TIMEOUT_MS / 1000} s`, { cause: err });
    throw err;
  } finally {
    await rm(input, { force: true });
    await rm(output, { force: true });
  }
}
