import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  BvhError,
  LONGEST_RECORDING,
  MAX_SOUND_BYTES,
  OPENEXR_MIME,
  RADIANCE_MIME,
  SOUND_RATE,
  base64Decode,
  base64Encode,
  isOpenEXR,
  isRadiance,
  looksLikeBvh,
  openEXRSize,
  parseBvh,
  readImageInfo,
  cuesInSeconds,
  readSubtitles,
  looksLikeFbx,
  sniffImageMime,
  soundMime,
  wavInfo,
} from '@3d-editor/core';
import { ToolError } from '../mcp/agent';
import { MAX_IMPORT_BYTES, fetchLimited } from '../mcp/fetch-limited';
import { errorMessage } from '../observability/tracing';
import { hasFfmpeg, runFfmpeg } from '../video/ffmpeg';
import { DECODE_TIMEOUT_MS, SOUND_DEMUXERS } from '../video/sound-decode';

/*
 * Files for a film, from an address or sent along: they are made into what the editor reads (a WebP picture
 * a PNG, an MP3's length measured) and become the call of the operator that takes them. The files come from
 * anywhere: ffmpeg is told what each is by its first bytes and may open nothing but that one file.
 */

export const MEDIA_KINDS = [
  'image',
  'sound',
  'font',
  'lut',
  'script',
  'subtitles',
  'motion',
  'panorama',
  'movie',
] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/** The operator every kind ends in. */
export const MEDIA_OPERATORS: Readonly<Record<MediaKind, string>> = {
  image: 'texture.image_import',
  panorama: 'world.environment_set',
  sound: 'sound.import',
  font: 'film.font_import',
  lut: 'look.lut_import',
  script: 'film.script_set',
  subtitles: 'film.subtitles',
  motion: 'mocap.import',
  movie: 'film.movie_add',
};

/** The operator a recorded voice for a line of the script ends in. */
export const VOICE_OPERATOR = 'sound.take';

export interface MediaRequest {
  kind?: MediaKind;
  url?: string;
  data_base64?: string;
  text?: string;
  name?: string;
  credit?: string;
  /** Longer side of a picture at most: larger ones are made smaller. */
  max_side?: number;
  /** A recorded voice: number and scene of the script's line that it says. */
  line?: number;
  scene?: string;
}

export interface MediaCall {
  kind: MediaKind;
  operator: string;
  params: Record<string, unknown>;
  /** What the file was, and what became of it. */
  file: Record<string, unknown>;
  notes: string[];
}

/** Sides of pictures the editor reads, and what larger ones are brought down to. */
const MAX_IMAGE_SIDE = 8192;
const LARGE_IMAGE_SIDE = 4096;
/** PNG and JPEG files above this are packed again (operators take 32 MB). */
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
/** A WAV file above this is kept as FLAC: the same samples in about half the room. */
const PACK_WAV_BYTES = 1024 * 1024;

const TEXT_KINDS: readonly MediaKind[] = ['lut', 'script', 'subtitles', 'motion'];
const BY_ENDING: Readonly<Record<string, MediaKind>> = {
  ...Object.fromEntries(
    'png jpg jpeg webp gif bmp tif tiff avif heic qoi psd svg'.split(' ').map((e) => [e, 'image' as const]),
  ),
  ...Object.fromEntries(
    'wav mp3 ogg oga opus flac m4a aac aif aiff weba webm'.split(' ').map((e) => [e, 'sound' as const]),
  ),
  ...Object.fromEntries('ttf otf ttc woff woff2'.split(' ').map((e) => [e, 'font' as const])),
  hdr: 'panorama',
  exr: 'panorama',
  cube: 'lut',
  fountain: 'script',
  srt: 'subtitles',
  vtt: 'subtitles',
  bvh: 'motion',
  fbx: 'motion',
};

const ascii = (b: Uint8Array, at: number, n: number): string =>
  String.fromCharCode(...b.subarray(at, at + n));

/** ffmpeg's reader for a picture, by its first bytes. */
function pictureDemuxer(b: Uint8Array): string | null {
  const known: Record<string, string> = {
    'image/png': 'png_pipe',
    'image/jpeg': 'jpeg_pipe',
    'image/webp': 'webp_pipe',
    'image/gif': 'gif',
    'image/bmp': 'bmp_pipe',
  };
  const mime = sniffImageMime(b);
  if (mime) return known[mime] ?? null;
  if (ascii(b, 0, 4) === 'II*\0' || ascii(b, 0, 4) === 'MM\0*') return 'tiff_pipe';
  if (ascii(b, 0, 4) === 'qoif') return 'qoi_pipe';
  if (ascii(b, 0, 4) === '8BPS') return 'psd_pipe';
  if (ascii(b, 4, 4) === 'ftyp' && /^(avi[fs]|mif1|msf1|hei[cxs])$/.test(ascii(b, 8, 4))) return 'mov';
  return null;
}

/** What pictures are that only ffmpeg reads. */
const PICTURE_TYPES: Readonly<Record<string, string>> = {
  tiff_pipe: 'image/tiff',
  qoi_pipe: 'image/qoi',
  psd_pipe: 'image/vnd.adobe.photoshop',
  mov: 'image/avif',
};

/** What a file is, by what it holds. */
export function mediaKindOf(b: Uint8Array, name = ''): MediaKind | null {
  const ending = /\.([a-z0-9]{2,8})$/i.exec(name.trim())?.[1].toLowerCase() ?? '';
  if (isRadiance(b) || isOpenEXR(b)) return 'panorama';
  if (pictureDemuxer(b)) return 'image';
  const trueType = b.length > 12 && b[0] === 0 && b[1] === 1 && b[2] === 0 && b[3] === 0;
  if (trueType || /^(OTTO|true|ttcf|wOF[F2])/.test(ascii(b, 0, 4))) return 'font';
  if (soundMime(b)) return 'sound';
  const start = new TextDecoder().decode(b.subarray(0, 4000)).replace(/^\uFEFF/, '');
  if (/^WEBVTT/.test(start) || /^\s*\d+\s*\r?\n\s*\d{1,2}:\d{2}:\d{2}[,.]\d+\s*-->/.test(start))
    return 'subtitles';
  if (looksLikeBvh(start) || looksLikeFbx(b)) return 'motion';
  if (/^\s*(#|TITLE|LUT_[13]D_SIZE|DOMAIN_)/m.test(start) && /LUT_[13]D_SIZE\s+\d+/.test(start)) return 'lut';
  if (BY_ENDING[ending]) return BY_ENDING[ending];
  if (/^\s*(INT|EXT|EST|INT\.?\/EXT|I\/E)[. ]/im.test(start) || /^Title:/im.test(start)) return 'script';
  return null;
}

export interface Received {
  bytes: Uint8Array;
  /** The file's own name, as far as it is known. */
  file: string;
  from: string | null;
}

/** The bytes of a file that is sent along or lies at an address, its name and where it came from. */
export async function receive(req: MediaRequest, fetchImpl: typeof fetch): Promise<Received> {
  const given = [req.url, req.data_base64, req.text].filter((v) => v !== undefined).length;
  if (given !== 1) throw new ToolError('Pass exactly one of url, data_base64 or text.', 'INVALID_PARAMS');
  if (req.url !== undefined) {
    const r = await fetchLimited(req.url, { fetchImpl }).catch((err: unknown) => {
      throw new ToolError(`Could not download ${req.url}: ${errorMessage(err)}`, 'NOT_DOWNLOADABLE');
    });
    const last = r.url.pathname.split('/').pop() ?? '';
    let file = last;
    try {
      file = decodeURIComponent(last);
    } catch {
      // the name as it stands
    }
    if (/^text\/html/i.test(r.contentType ?? ''))
      throw new ToolError(
        `${req.url} is a web page, not a file: give the address of the file itself.`,
        'NOT_DOWNLOADABLE',
      );
    return { bytes: r.data, file, from: r.url.origin + r.url.pathname };
  }
  if (req.text !== undefined) return { bytes: new TextEncoder().encode(req.text), file: '', from: null };
  const coded = req.data_base64!.trim().replace(/^data:[^,]{0,200},/, '');
  // decoding skips what does not belong there: a path sent by mistake would become a small wild file
  if (/[^A-Za-z0-9+/_=\s-]/.test(coded.slice(0, 4000)))
    throw new ToolError('data_base64 is not valid base64: send the bytes of the file.', 'INVALID_PARAMS');
  const bytes = base64Decode(coded);
  if (bytes.byteLength > MAX_IMPORT_BYTES)
    throw new ToolError(`The file has more than ${MAX_IMPORT_BYTES / 1048576} MB.`, 'INVALID_PARAMS');
  return { bytes, file: '', from: null };
}

const mb = (bytes: number): number => Math.round(bytes / 10485.76) / 100;

/** Runs a job in a folder of its own that is gone afterwards. */
async function inFolder<T>(job: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), '3d-media-'));
  try {
    return await job(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const SAFE_INPUT = ['-hide_banner', '-nostdin', '-y', '-threads', '1', '-protocol_whitelist', 'file,pipe'];

/** Any picture ffmpeg can read as a PNG, its longer side at most `side`. */
async function toPng(
  ffmpegPath: string,
  bytes: Uint8Array,
  demuxer: string,
  side: number,
): Promise<Uint8Array> {
  return inFolder(async (dir) => {
    const [input, output] = [path.join(dir, 'in'), path.join(dir, 'out.png')];
    await writeFile(input, bytes);
    const fit = `scale='min(iw,${side})':'min(ih,${side})':force_original_aspect_ratio=decrease:flags=lanczos`;
    await runFfmpeg(
      ffmpegPath,
      [
        ...SAFE_INPUT,
        ...['-loglevel', 'error', '-f', demuxer, '-i', input, '-map', '0:v:0', '-frames:v', '1'],
        ...['-vf', fit, '-pix_fmt', 'rgba', '-map_metadata', '-1', '-c:v', 'png', '-f', 'image2', output],
      ],
      { signal: AbortSignal.timeout(60_000) },
    );
    return new Uint8Array(await readFile(output));
  });
}

/** What ffmpeg says of a sound: its length, rate, channels and loudness. */
export interface SoundFacts {
  seconds: number;
  sample_rate: number;
  channels: number;
  /** LUFS (null: silent) and dBTP. */
  loudness: number | null;
  peak: number | null;
}

export function parseSoundFacts(text: string): SoundFacts | null {
  const stream = /Stream #0:\d+[^\n]*?: Audio: [^\n]*?(\d+) Hz, ([^,\n]+)/.exec(text.split(/^Output #0/m)[0]);
  const times = [...text.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop();
  if (!stream || !times) return null;
  const layout = stream[2].trim();
  const counted = /^(\d+) channels/.exec(layout)?.[1] ?? { mono: 1, stereo: 2 }[layout];
  const surround = /^(\d+)\.(\d+)/.exec(layout);
  const end = text.slice(text.lastIndexOf('Integrated loudness:'));
  const value = (re: RegExp) => {
    const v = Number(re.exec(end)?.[1] ?? NaN);
    return Number.isFinite(v) ? v : null;
  };
  const loudness = value(/I:\s+(-?[\d.]+) LUFS/);
  const rate = Number(stream[1]);
  // counted to the sample; the running time is rounded
  const samples = Number(/Number of samples: (\d+)/.exec(text)?.[1] ?? 0);
  return {
    seconds: samples ? samples / rate : Number(times[1]) * 3600 + Number(times[2]) * 60 + Number(times[3]),
    sample_rate: rate,
    channels: Number(counted ?? (surround ? Number(surround[1]) + Number(surround[2]) : 2)),
    // the meter's own floor: nothing was heard
    loudness: loudness !== null && loudness > -70 ? loudness : null,
    peak: value(/Peak:\s+(-?[\d.]+) dBFS/),
  };
}

/** Counts the samples and measures the loudness. */
const MEASURED =
  'astats=measure_perchannel=none:measure_overall=Number_of_samples,ebur128=peak=true:framelog=quiet';

function stderrOf(ffmpegPath: string, args: string[], signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, signal });
    let text = '';
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (s: string) => {
      text += s;
      if (text.length > 2_000_000) text = text.slice(0, 500_000) + text.slice(-1_000_000);
    });
    p.once('error', reject);
    p.once('close', (code) => {
      if (code === 0) resolve(text);
      else reject(new Error(text.trim().split('\n').slice(-2).join(' | ') || `ffmpeg ended with ${code}`));
    });
  });
}

/** Measures a sound and packs a large WAV file without loss. */
async function readSound(
  ffmpegPath: string,
  bytes: Uint8Array,
  demuxer: string,
  pack: boolean,
): Promise<{ facts: SoundFacts; packed: Uint8Array | null }> {
  return inFolder(async (dir) => {
    const [input, output] = [path.join(dir, 'in'), path.join(dir, 'out.flac')];
    await writeFile(input, bytes);
    const text = await stderrOf(
      ffmpegPath,
      [
        ...SAFE_INPUT,
        ...['-f', demuxer, '-i', input, '-map', '0:a:0', '-vn', '-sn', '-dn', '-map_metadata', '-1'],
        ...['-af', MEASURED, '-f', 'null', '-'],
        ...(pack ? ['-map', '0:a:0', '-map_metadata', '-1', '-c:a', 'flac', '-f', 'flac', output] : []),
      ],
      AbortSignal.timeout(DECODE_TIMEOUT_MS),
    );
    const facts = parseSoundFacts(text);
    if (!facts || !(facts.seconds > 0)) throw new Error('it holds no sound');
    const packed =
      pack && (await stat(output)).size < bytes.byteLength * 0.9
        ? new Uint8Array(await readFile(output))
        : null;
    return { facts, packed };
  });
}

/** A recording as sound.take reads it: one channel at the film's rate. */
async function toVoice(ffmpegPath: string, bytes: Uint8Array, demuxer: string): Promise<Uint8Array> {
  return inFolder(async (dir) => {
    const [input, output] = [path.join(dir, 'in'), path.join(dir, 'out.wav')];
    await writeFile(input, bytes);
    await runFfmpeg(
      ffmpegPath,
      [
        ...SAFE_INPUT,
        ...['-loglevel', 'error', '-f', demuxer, '-i', input, '-map', '0:a:0', '-vn', '-sn', '-dn'],
        // (a second more than is taken: a recording that is too long is refused, not cut short)
        ...['-t', String(LONGEST_RECORDING + 1), '-ac', '1', '-ar', String(SOUND_RATE)],
        ...['-map_metadata', '-1', '-c:a', 'pcm_s24le', '-f', 'wav', output],
      ],
      { signal: AbortSignal.timeout(DECODE_TIMEOUT_MS) },
    );
    return new Uint8Array(await readFile(output));
  });
}

/** Makes the operator call that brings a file into a project. Throws a ToolError when it cannot be read. */
export async function mediaCall(
  req: MediaRequest,
  env: { ffmpegPath: string; fetch: typeof fetch },
  received?: Received,
): Promise<MediaCall> {
  const { bytes, file, from } = received ?? (await receive(req, env.fetch));
  if (!bytes.byteLength) throw new ToolError('The file is empty.', 'INVALID_PARAMS');
  if ((req.line === undefined) !== (req.scene === undefined))
    throw new ToolError(
      'A recorded voice needs both `scene` (its number in the script) and `line` (counted from 1 within it): sound.lines lists them.',
      'INVALID_PARAMS',
    );
  const voice = req.line !== undefined;
  if (voice && req.kind !== undefined && req.kind !== 'sound')
    throw new ToolError('Only a sound can say a line of the script: leave `kind` out.', 'INVALID_PARAMS');
  const kind = voice ? 'sound' : (req.kind ?? mediaKindOf(bytes, file || req.name));
  if (!kind)
    throw new ToolError(
      `What this file is for cannot be seen: pass kind (${MEDIA_KINDS.join(', ')}).`,
      'INVALID_PARAMS',
    );
  if (kind === 'movie') throw new ToolError('This is no moving picture this server knows.', 'INVALID_PARAMS');
  const notes: string[] = [];
  const name = req.name?.trim() || file.replace(/\.[a-z0-9]{2,8}$/i, '').trim();
  const about: Record<string, unknown> = { bytes: bytes.byteLength, ...(from ? { from } : {}) };
  const call = (params: Record<string, unknown>): MediaCall => ({
    kind,
    operator: MEDIA_OPERATORS[kind],
    params,
    file: about,
    notes,
  });
  const ffmpeg = async (why: string): Promise<string> => {
    if (await hasFfmpeg(env.ffmpegPath)) return env.ffmpegPath;
    throw new ToolError(`${why}, and this server has no ffmpeg to do it with.`, 'FFMPEG_UNAVAILABLE');
  };
  const readable = async <T>(what: string, job: Promise<T>): Promise<T> => {
    try {
      return await job;
    } catch (err) {
      if (err instanceof ToolError) throw err;
      throw new ToolError(`The ${what} cannot be read: ${errorMessage(err)}`, 'INVALID_PARAMS');
    }
  };

  if (kind === 'motion' && looksLikeFbx(bytes)) {
    notes.push('only the motion was taken: import_model brings in the figure and its meshes');
    return call({ data: base64Encode(bytes), ...(name ? { name: name.slice(0, 200) } : {}) });
  }

  if (TEXT_KINDS.includes(kind)) {
    const text = req.text ?? new TextDecoder().decode(bytes);
    // eslint-disable-next-line no-control-regex
    if (/[\0-\x08]/.test(text.slice(0, 4000)))
      throw new ToolError(
        `This is no text file, so it cannot be ${kind === 'lut' ? 'a .cube table' : kind === 'motion' ? 'motion capture: BVH and FBX files are read' : `a ${kind}`}.`,
        'INVALID_PARAMS',
      );
    if (kind === 'script') return call({ text });
    if (kind === 'lut') return call({ cube: text, ...(name ? { name } : {}) });
    if (kind === 'motion') {
      try {
        const take = parseBvh(text);
        Object.assign(about, {
          joints: take.joints.length,
          frames: take.frames,
          seconds: Math.round(take.frames * take.frameTime * 1000) / 1000,
        });
      } catch (err) {
        if (err instanceof BvhError) throw new ToolError(`${err.message}.`, 'INVALID_PARAMS');
        throw err;
      }
      return call({ data: text, ...(name ? { name: name.slice(0, 200) } : {}) });
    }
    const cues = readSubtitles(text);
    if (!cues.length)
      throw new ToolError(
        'There are no subtitles in it: SubRip (.srt) and WebVTT (.vtt) are read.',
        'INVALID_PARAMS',
      );
    about.cues = cues.length;
    return call({ from: 'CUES', cues: cuesInSeconds(cues) });
  }

  if (kind === 'font')
    return call({
      data_base64: base64Encode(bytes),
      ...(name ? { name } : {}),
      ...(req.credit === undefined ? {} : { credit: req.credit }),
    });

  if (kind === 'image' || kind === 'panorama') {
    const named = name || (kind === 'panorama' ? 'Environment' : 'Image');
    if (isRadiance(bytes) || isOpenEXR(bytes)) {
      const size = isOpenEXR(bytes) ? openEXRSize(bytes) : readImageInfo(bytes);
      const type = isOpenEXR(bytes) ? OPENEXR_MIME : RADIANCE_MIME;
      Object.assign(about, { type, width: size?.width, height: size?.height });
      return call({
        data_base64: base64Encode(bytes),
        name: named,
        // (the operator makes it smaller itself: ffmpeg would lose what is brighter than white)
        ...(kind === 'panorama' && req.max_side ? { max_width: Math.max(64, req.max_side) } : {}),
      });
    }
    const demuxer = pictureDemuxer(bytes);
    if (!demuxer)
      throw new ToolError(
        /<svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 2000)))
          ? 'This is an SVG drawing: save it as a PNG picture first.'
          : 'This is no picture this server knows (PNG, JPEG, WebP, GIF, BMP, TIFF, AVIF, QOI, PSD, .hdr, .exr).',
        'INVALID_PARAMS',
      );
    const info = readImageInfo(bytes);
    const longer = Math.max(info?.width ?? 0, info?.height ?? 0);
    const side = Math.min(
      MAX_IMAGE_SIDE,
      req.max_side ?? (longer > MAX_IMAGE_SIDE ? LARGE_IMAGE_SIDE : MAX_IMAGE_SIDE),
    );
    const asIs =
      (info?.mime === 'image/png' || info?.mime === 'image/jpeg') &&
      longer > 0 &&
      longer <= side &&
      bytes.byteLength <= MAX_IMAGE_BYTES;
    about.type = info?.mime ?? PICTURE_TYPES[demuxer] ?? 'image';
    if (info) Object.assign(about, { width: info.width, height: info.height });
    if (asIs) return call({ data_base64: base64Encode(bytes), name: named });
    const png = await readable(
      'picture',
      toPng(await ffmpeg('The picture has to be converted'), bytes, demuxer, side),
    );
    const now = readImageInfo(png);
    notes.push(`converted to a PNG of ${now?.width} × ${now?.height} pixels (${mb(png.byteLength)} MB)`);
    return call({ data_base64: base64Encode(png), name: named });
  }

  // a sound
  const mime = soundMime(bytes);
  const demuxer = mime && SOUND_DEMUXERS[mime];
  if (!demuxer)
    throw new ToolError(
      'This is no sound file this server knows (WAV, MP3, Ogg, Opus, FLAC, M4A, AAC, AIFF, WebM).',
      'INVALID_PARAMS',
    );
  about.type = mime;
  const wav = mime === 'audio/wav';
  if (voice) {
    const data = wav
      ? bytes
      : await readable(
          'recording',
          toVoice(await ffmpeg('The recording has to be converted to WAV'), bytes, demuxer),
        );
    const info = await readable(
      'recording',
      Promise.resolve().then(() => wavInfo(data)),
    );
    about.seconds = Math.round((info.frames / info.rate) * 1000) / 1000;
    return {
      ...call({
        scene: req.scene,
        line: req.line,
        data_base64: base64Encode(data),
        ...(req.credit === undefined ? {} : { credit: req.credit }),
      }),
      operator: VOICE_OPERATOR,
    };
  }
  const large = wav && bytes.byteLength > PACK_WAV_BYTES;
  const sound = (data: Uint8Array, extra: Record<string, unknown>) =>
    call({
      data_base64: base64Encode(data),
      name: name || 'Sound',
      ...(req.credit === undefined ? {} : { credit: req.credit }),
      ...extra,
    });
  // a WAV file is measured by the operator itself
  if (wav && !(large && (await hasFfmpeg(env.ffmpegPath)))) {
    const info = await readable(
      'sound',
      Promise.resolve().then(() => wavInfo(bytes)),
    );
    Object.assign(about, {
      seconds: info.frames / info.rate,
      sample_rate: info.rate,
      channels: info.channels,
    });
    return sound(bytes, {});
  }
  const { facts, packed } = await readable(
    'sound',
    readSound(await ffmpeg('The sound has to be measured'), bytes, demuxer, wav || mime === 'audio/aiff'),
  );
  const { seconds, sample_rate, channels } = facts;
  Object.assign(about, facts);
  if (packed) notes.push(`kept without loss as FLAC (${mb(packed.byteLength)} MB)`);
  if (facts.loudness === null) notes.push('nothing can be heard in it');
  const data = packed ?? bytes;
  if (data.byteLength > MAX_SOUND_BYTES)
    throw new ToolError(
      `The sound has ${mb(data.byteLength)} MB, more than the ${MAX_SOUND_BYTES / 1048576} MB a project takes: cut it, or store it as Ogg or MP3.`,
      'INVALID_PARAMS',
    );
  return sound(data, { seconds, sample_rate, channels });
}
