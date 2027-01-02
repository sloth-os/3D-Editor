import { spawn } from 'node:child_process';
import { link, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_MOVIE_FRAMES,
  MAX_SOUND_BYTES,
  OPENEXR_MIME,
  SMALL_MOVIE_WIDTH,
  base64Encode,
  isOpenEXR,
  movieFileName,
  openEXRInfo,
  pictureRows,
  readImageInfo,
  sniffImageMime,
  type MovieData,
  type PictureRow,
  type ShotNote,
} from '@3d-editor/core';
import { ToolError } from '../mcp/agent';
import { errorMessage } from '../observability/tracing';
import { freeDisk } from '../render/picture-store';
import {
  ZipError,
  fileZipSource,
  readZipEntries,
  readZipEntry,
  safeArchivePath,
  type ZipEntry,
} from '../store/zip';
import { ffmpegEncoders } from '../video/ffmpeg';

/*
 * Takes moving pictures apart (docs/film-editing.md "Moving pictures"): a film file, an animated GIF or PNG, or an
 * archive of numbered pictures become a folder with one file per picture, a small copy of each for playing, its light
 * when it was OpenEXR, and the mean colour of each. The files come from anywhere: ffmpeg is told what each is by its
 * first bytes, opens nothing but that one file, gets no shell, and is stopped when it takes too long or writes too much.
 */

/** Longest side of a picture that is kept; larger ones are made smaller. */
export const MAX_MOVIE_SIDE = 4096;
/** Bytes of a file that is sent in one piece to the REST route. */
export const MAX_MOVIE_UPLOAD = 8 * 1024 ** 3;
/** Bytes that one of them may become. */
const MAX_TAKEN_APART = 24 * 1024 ** 3;
/** Left free on the disk for everything else. */
const MIN_FREE = 2 * 1024 ** 3;
const LONGEST_JOB_MS = 30 * 60_000;
const MAX_SIDE_READ = 16_384;

const ONE_FILE = ['-hide_banner', '-nostdin', '-y', '-protocol_whitelist', 'file,pipe'];

const refuse = (message: string): never => {
  throw new ToolError(message, 'INVALID_PARAMS');
};
const ascii = (b: Uint8Array, at: number, n: number): string =>
  String.fromCharCode(...b.subarray(at, at + n));

export type MovieContainer = 'mov' | 'matroska' | 'avi' | 'gif' | 'apng' | 'webp' | 'zip';

/** What kind of moving picture begins like this; null: none that is known. */
export function movieContainer(b: Uint8Array): MovieContainer | null {
  const mov = ascii(b, 4, 4);
  if (mov === 'ftyp') return /^(avi[fs]|mif1|msf1|hei[cxs]|M4[AB] )$/.test(ascii(b, 8, 4)) ? null : 'mov';
  if (/^(moov|mdat|wide|free|skip)$/.test(mov)) return 'mov';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'matroska';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'AVI ') return 'avi';
  if (/^GIF8[79]a/.test(ascii(b, 0, 6))) return gifPictures(b) > 1 ? 'gif' : null;
  if (ascii(b, 0, 4) === 'PK\x03\x04') return 'zip';
  // an animated PNG says so before its first picture, an animated WebP in its first block
  if (ascii(b, 1, 3) === 'PNG') return /acTL/.test(ascii(b, 0, Math.min(b.length, 4096))) ? 'apng' : null;
  if (ascii(b, 8, 8) === 'WEBPVP8X' && b[20] & 2) return 'webp';
  return null;
}

/** About how many pictures the beginning of a GIF holds (2: more than one). */
function gifPictures(b: Uint8Array): number {
  let n = 0;
  for (let i = 0; i + 8 < b.length && n < 2; i++)
    if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 4) n++;
  return n;
}

const DEMUXER: Readonly<Record<Exclude<MovieContainer, 'zip' | 'webp'>, string>> = {
  mov: 'mov',
  matroska: 'matroska',
  avi: 'avi',
  gif: 'gif',
  apng: 'apng',
};

/** What ffmpeg says of a film file. */
export interface FilmFacts {
  codec: string;
  width: number;
  height: number;
  fps: number;
  /** Null: the file does not say. */
  seconds: number | null;
  alpha: boolean;
  /** ffmpeg's own reader leaves the clear parts of these out. */
  decoder: string | null;
  /** Nobody says which colours it has, and it is as large as those of Rec. 709 are. */
  rec709: boolean;
  sound: boolean;
}

/** A rate as it was meant: what is written with two digits is one of the known ones. */
export function exactRate(fps: number): number {
  for (const n of [24, 30, 48, 60, 120])
    if (Math.abs(fps - (n * 1000) / 1001) < 0.006) return (n * 1000) / 1001;
  const whole = Math.round(fps);
  return Math.abs(fps - whole) < 0.006 ? whole : fps;
}

export function parseFilmFacts(text: string): FilmFacts | null {
  const input = text.split(/^(?:Output #0|Stream mapping)/m)[0];
  const line = /Stream #0:\d+[^\n]*?: Video: ([^\n]+)/.exec(input)?.[1];
  const size = line && /, (\d{1,5})x(\d{1,5})[\s,]/.exec(`${line},`);
  if (!line || !size) return null;
  const rate = (word: string) => {
    const m = new RegExp(`([\\d.]+)(k?) ${word}\\b`).exec(line);
    return m ? Number(m[1]) * (m[2] ? 1000 : 1) : 0;
  };
  const time = /Duration: (\d+):(\d+):([\d.]+)/.exec(input);
  const [fps, tbr] = [rate('fps'), rate('tbr')];
  // pictures of uneven lengths: taken as often as the shortest of them asks for
  const uneven = fps > 0 && tbr > 0 && Math.abs(tbr - fps) > fps * 0.02;
  const codec = /^\w+/.exec(line)?.[0] ?? '';
  const clear = /alpha_mode\s*:\s*1/i.test(input);
  return {
    codec,
    width: Number(size[1]),
    height: Number(size[2]),
    fps: exactRate(uneven ? Math.min(60, tbr) : fps || tbr),
    seconds: time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : null,
    alpha: clear || /\b(yuva\w+|[argb]{4}(64\w*)?|gbrap\w*|ya8|ya16\w*|pal8)\b/.test(line),
    decoder: clear && codec === 'vp9' ? 'libvpx-vp9' : clear && codec === 'vp8' ? 'libvpx' : null,
    rec709: Number(size[2]) >= 720 && !/bt709|bt601|smpte170m|bt470bg|bt2020/.test(line),
    sound: /Stream #0:\d+[^\n]*?: Audio: /.test(input),
  };
}

/** Runs ffmpeg and gives what it said; `watch` may end it with a sentence. */
function run(
  ffmpegPath: string,
  args: readonly string[],
  o: { signal: AbortSignal; fails?: boolean; watch?: () => Promise<string | null> },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let text = '';
    let why: string | null = null;
    const stop = (words: string) => {
      why ??= words;
      p.kill('SIGKILL');
    };
    const late = setTimeout(() => stop('it takes too long to be taken apart'), LONGEST_JOB_MS);
    const watching =
      o.watch &&
      setInterval(
        () =>
          void o.watch!().then(
            (w) => w && stop(w),
            () => undefined,
          ),
        1500,
      );
    const gone = () => stop('nobody waits for it any more');
    o.signal.addEventListener('abort', gone, { once: true });
    if (o.signal.aborted) gone();
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (s: string) => {
      text += s;
      if (text.length > 400_000) text = text.slice(0, 100_000) + text.slice(-200_000);
    });
    const end = (err: Error | null) => {
      clearTimeout(late);
      clearInterval(watching);
      o.signal.removeEventListener('abort', gone);
      if (err) reject(err);
      else resolve(text);
    };
    p.once('error', end);
    p.once('close', (code) => {
      if (why) end(new Error(why));
      else if (code === 0 || o.fails) end(null);
      else end(new Error(saidLast(text) || `ffmpeg ended with ${code}`));
    });
  });
}

/** The last thing ffmpeg complained of, without addresses and folders. */
const saidLast = (text: string): string =>
  text
    .trim()
    .split('\n')
    .slice(-2)
    .join(' | ')
    .replace(/\[[^\]]*@ 0x[0-9a-f]+\]\s*/g, '')
    .replace(/\/[^\s':]*\//g, '')
    .slice(0, 300);

/** What a folder of pictures is, as film.movie_add wants it, without its name. */
export type MovieFacts = Pick<
  MovieData,
  'frames' | 'fps' | 'width' | 'height' | 'alpha' | 'type' | 'means'
> & {
  light: boolean;
};

export interface TakeApart {
  ffmpegPath: string;
  signal: AbortSignal;
  /** Bytes there is still room for. */
  room: number;
}

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

/** The size pictures are kept at. */
function keptSize(width: number, height: number): [number, number] {
  const k = Math.min(1, MAX_MOVIE_SIDE / Math.max(width, height));
  return k < 1 ? [even(width * k), even(height * k)] : [width, height];
}

/** Writes the pictures of an input into `dir`, as files, small copies and mean colours. */
async function writePictures(
  input: readonly string[],
  f: { width: number; height: number; alpha: boolean; fps: number | null; matrix?: string },
  dir: string,
  env: TakeApart,
): Promise<MovieFacts> {
  const [width, height] = keptSize(f.width, f.height);
  const type = f.alpha ? 'PNG' : 'JPEG';
  const named = { type, width } as const;
  const pattern = (file: 'FULL' | 'SMALL') =>
    path.join(dir, movieFileName(named, 0, file).replace('000000', '%06d'));
  // JPEG files mean full range and the matrix of Rec. 601, whatever the film had
  const into = f.alpha ? 'format=rgba' : 'format=yuvj444p';
  const scale = (w: number, h: number) =>
    `scale=${w}:${h}:flags=lanczos+accurate_rnd+full_chroma_int${f.matrix ? `:in_color_matrix=${f.matrix}` : ''}` +
    (f.alpha ? '' : ':out_color_matrix=bt601:out_range=pc');
  const small = width > SMALL_MOVIE_WIDTH;
  const smallHeight = Math.max(1, Math.round((height * SMALL_MOVIE_WIDTH) / width));
  const outs = ['[full]', ...(small ? ['[small]'] : []), '[mean]'];
  const graph = [
    `[0:v:0]${f.fps ? `fps=${f.fps},` : ''}split=${outs.length}${outs.map((o) => `${o.slice(0, -1)}_]`).join('')}`,
    `[full_]${scale(width, height)},${into}[full]`,
    ...(small ? [`[small_]${scale(SMALL_MOVIE_WIDTH, smallHeight)},${into}[small]`] : []),
    `[mean_]${scale(Math.min(64, width), Math.min(36, height))},format=rgb24,scale=1:1:flags=area[mean]`,
  ].join(';');
  const files = (q: string) =>
    f.alpha
      ? ['-c:v', 'png', '-compression_level', '3', '-pred', 'mixed']
      : ['-c:v', 'mjpeg', '-q:v', q, '-huffman', 'optimal'];
  const means = path.join(dir, 'means.rgb');
  const images = ['-map_metadata', '-1', '-fps_mode', 'passthrough', '-start_number', '0', '-f', 'image2'];
  const most = String(MAX_MOVIE_FRAMES + 1);
  let room = Math.min(env.room, MAX_TAKEN_APART);
  const watch = async (): Promise<string | null> => {
    if ((await freeDisk(dir)) < MIN_FREE) return 'the disk of the server is nearly full';
    const names = await readdir(dir);
    // (a look at a few tells the size of all)
    let [bytes, n] = [0, 0];
    for (let i = 0; i < names.length; i += Math.max(1, Math.floor(names.length / 40)), n++)
      bytes += (await stat(path.join(dir, names[i])).catch(() => null))?.size ?? 0;
    return n && (bytes / n) * names.length > room ? 'its pictures take more room than there is' : null;
  };
  if (!(room > 0)) room = 1;
  await run(
    env.ffmpegPath,
    [
      ...[...ONE_FILE, '-loglevel', 'error', ...input, '-filter_complex', graph],
      ...['-map', '[full]', '-frames:v', most, ...files('2'), ...images, pattern('FULL')],
      ...(small ? ['-map', '[small]', '-frames:v', most, ...files('4'), ...images, pattern('SMALL')] : []),
      ...[
        '-map',
        '[mean]',
        '-frames:v',
        most,
        '-fps_mode',
        'passthrough',
        '-c:v',
        'rawvideo',
        '-f',
        'rawvideo',
        means,
      ],
    ],
    { signal: env.signal, watch },
  );
  const colours = await readFile(means);
  await rm(means, { force: true });
  const frames = colours.length / 3;
  if (!frames) refuse('There is no picture in it that can be read.');
  if (frames > MAX_MOVIE_FRAMES)
    refuse(
      `It has more than ${MAX_MOVIE_FRAMES} pictures, the most a moving picture may have (${MAX_MOVIE_FRAMES / 24 / 60} minutes of 24 a second): cut it into parts.`,
    );
  const first = readImageInfo(new Uint8Array(await readFile(path.join(dir, movieFileName(named, 0)))));
  return {
    frames,
    fps: 0,
    width: first?.width ?? width,
    height: first?.height ?? height,
    alpha: f.alpha,
    type,
    means: base64Encode(new Uint8Array(colours)),
    light: false,
  };
}

const readable = async <T>(what: string, job: Promise<T>): Promise<T> => {
  try {
    return await job;
  } catch (err) {
    if (err instanceof ToolError) throw err;
    throw new ToolError(`${what} cannot be read: ${errorMessage(err)}.`, 'INVALID_PARAMS');
  }
};

/** Takes a film file apart into `dir`; its sound, when it has one and it is wanted, as the bytes of a file. */
export async function takeFilmApart(
  file: string,
  container: Exclude<MovieContainer, 'zip'>,
  dir: string,
  o: TakeApart & { fps?: number; sound: boolean },
): Promise<{ facts: MovieFacts; codec: string; sound: Uint8Array | null; notes: string[] }> {
  if (container === 'webp')
    return refuse('An animated WebP picture cannot be taken apart here: save it as GIF, PNG, WebM or MP4.');
  const input = ['-f', DEMUXER[container], '-i', file];
  const about = parseFilmFacts(
    await readable('The film', run(o.ffmpegPath, [...ONE_FILE, ...input], { signal: o.signal, fails: true })),
  );
  if (!about || !(about.width > 0 && about.height > 0))
    return refuse(
      'There is no picture in this file that can be read (MP4, MOV, WebM, MKV, AVI, GIF and animated PNG).',
    );
  if (about.width > MAX_SIDE_READ || about.height > MAX_SIDE_READ)
    refuse(
      `Its pictures have ${about.width} × ${about.height} pixels; at most ${MAX_SIDE_READ} a side are read.`,
    );
  const fps = about.fps > 0 && Number.isFinite(about.fps) ? about.fps : 25;
  if (about.seconds && about.seconds * fps > MAX_MOVIE_FRAMES * 1.01)
    refuse(
      `It has ${Math.round(about.seconds * fps)} pictures; a moving picture may have ${MAX_MOVIE_FRAMES}: cut it into parts.`,
    );
  const notes: string[] = [];
  const facts = await readable(
    'The film',
    writePictures(
      [...(about.decoder ? ['-c:v', about.decoder] : []), ...input],
      { ...about, fps, ...(about.rec709 && { matrix: 'bt709' }) },
      dir,
      o,
    ),
  );
  if (Math.max(about.width, about.height) > MAX_MOVIE_SIDE)
    notes.push(`its pictures were made smaller, from ${about.width} × ${about.height} pixels`);
  let sound: Uint8Array | null = null;
  if (about.sound && o.sound) {
    sound = await soundOf(o.ffmpegPath, input, dir, o.signal).catch((err: unknown) => {
      notes.push(`its sound could not be read: ${errorMessage(err)}`);
      return null;
    });
  }
  return { facts: { ...facts, fps: o.fps ?? fps }, codec: about.codec, sound, notes };
}

/** The sound of a film file: without loss where that is small enough, else packed. */
async function soundOf(
  ffmpegPath: string,
  input: readonly string[],
  dir: string,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const out = path.join(dir, 'sound');
  try {
    for (const how of [
      ['-c:a', 'flac', '-f', 'flac'],
      (await ffmpegEncoders(ffmpegPath)).has('libopus')
        ? ['-c:a', 'libopus', '-b:a', '192k', '-f', 'ogg']
        : ['-c:a', 'aac', '-b:a', '192k', '-f', 'adts'],
    ]) {
      const sound = ['-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '2', '-map_metadata', '-1'];
      // (from the first picture on, so that it lies under it as it did in the file)
      await run(
        ffmpegPath,
        [
          ...ONE_FILE,
          '-loglevel',
          'error',
          ...input,
          ...sound,
          '-af',
          'aresample=async=1:first_pts=0',
          ...how,
          out,
        ],
        { signal },
      );
      if ((await stat(out)).size <= MAX_SOUND_BYTES * 0.9) return new Uint8Array(await readFile(out));
    }
    throw new Error('it is too long for one sound');
  } finally {
    await rm(out, { force: true });
  }
}

// ---------------------------------------------------------------------------- numbered pictures

/** An archive of numbered pictures, opened. */
export interface PictureArchive {
  rows: PictureRow[];
  /** The note (shot.json) that lies beside a row. */
  note(row: PictureRow): Promise<ShotNote | null>;
  /** Writes the pictures of a row into a folder and takes them apart. */
  take(
    row: PictureRow,
    dir: string,
    o: TakeApart & { fps: number },
  ): Promise<{ facts: MovieFacts; notes: string[] }>;
  close(): Promise<void>;
}

const MAX_ARCHIVE_FILES = 65_000;

export async function openPictureArchive(file: string): Promise<PictureArchive> {
  const src = await fileZipSource(file);
  try {
    const entries = new Map<string, ZipEntry>();
    for (const e of await readZipEntries(src, MAX_ARCHIVE_FILES)) {
      const name = e.directory ? null : safeArchivePath(e.name);
      if (name) entries.set(name, e);
    }
    const rows = pictureRows([...entries.keys()]).filter((r) => r.files.length);
    return {
      rows,
      close: () => src.close(),
      async note(row) {
        const e = entries.get(row.folder ? `${row.folder}/shot.json` : 'shot.json');
        if (!e) return null;
        try {
          const v: unknown = JSON.parse(new TextDecoder().decode(await readZipEntry(src, e, 32 * 1024 ** 2)));
          return v && typeof v === 'object' ? (v as ShotNote) : null;
        } catch {
          return null;
        }
      },
      take: (row, dir, o) =>
        takeRow(row, (name) => readZipEntry(src, entries.get(name)!, 512 * 1024 ** 2), dir, o),
    };
  } catch (err) {
    await src.close();
    if (err instanceof ZipError) throw new ToolError(`${err.message}.`, 'INVALID_PARAMS');
    throw err;
  }
}

/** Numbers in words: 3, 7 to 9. */
function inWords(list: readonly number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const from = list[i];
    while (list[i + 1] === list[i] + 1) i++;
    parts.push(list[i] > from ? `${from} to ${list[i]}` : `${from}`);
  }
  return parts.length > 8 ? `${parts.slice(0, 8).join(', ')} …` : parts.join(', ');
}

async function takeRow(
  row: PictureRow,
  read: (name: string) => Promise<Uint8Array>,
  dir: string,
  o: TakeApart & { fps: number },
): Promise<{ facts: MovieFacts; notes: string[] }> {
  const { files, first } = row;
  const count = files[files.length - 1].number - first + 1;
  if (count > MAX_MOVIE_FRAMES)
    refuse(
      `The pictures ${row.name} go over ${count} numbers; a moving picture may have ${MAX_MOVIE_FRAMES}.`,
    );
  if (files.length < count / 2)
    refuse(
      `Of the pictures ${row.name} more than half are missing between ${first} and ${first + count - 1}: these are ${files.length} single ones, no moving picture.`,
    );
  const notes: string[] = [];
  const missing: number[] = [];
  const numbers = new Map(files.map((f) => [f.number, f.file]));
  const ending = row.ending === 'exr' ? 'exr' : row.ending;
  const at = (i: number) => path.join(dir, `in-${String(i).padStart(6, '0')}.${ending}`);
  let size: { width: number; height: number; alpha: boolean; layer: string | null } | null = null;
  let bytes = 0;
  try {
    for (let i = 0; i < count; i++) {
      const name = numbers.get(first + i);
      if (!name) {
        // the one before stands in for it
        missing.push(first + i);
        await link(at(i - 1), at(i));
        continue;
      }
      if (o.signal.aborted) throw new ToolError('Nobody waits for it any more.', 'INVALID_PARAMS');
      const data = await readable(`The picture ${name}`, read(name));
      const seen = pictureFacts(data, name, ending);
      if (size && (seen.width !== size.width || seen.height !== size.height))
        refuse(
          `${name} has ${seen.width} × ${seen.height} pixels, those before it ${size.width} × ${size.height}: all must be of one size.`,
        );
      size ??= seen;
      bytes += data.byteLength;
      if (bytes > Math.min(o.room, MAX_TAKEN_APART))
        throw new ToolError(
          'These pictures take more room than there is for moving pictures.',
          'MOVIES_FULL',
        );
      await writeFile(at(i), data);
    }
    if (missing.length)
      notes.push(
        `${row.name}: ${missing.length === 1 ? 'number' : 'numbers'} ${inWords(missing)} ${missing.length === 1 ? 'is' : 'are'} missing: the picture before stands in`,
      );
    const light = row.ending === 'exr';
    const input = [
      // (the light as a screen shows it, for everybody who only looks at it)
      ...(light ? ['-apply_trc', 'iec61966_2_1', ...(size!.layer ? ['-layer', size!.layer] : [])] : []),
      ...[
        '-f',
        'image2',
        '-framerate',
        '24',
        '-start_number',
        '0',
        '-i',
        path.join(dir, `in-%06d.${ending}`),
      ],
    ];
    const facts = await readable(
      `The pictures ${row.name}`,
      writePictures(input, { ...size!, fps: null }, dir, { ...o, room: o.room - bytes }),
    );
    if (facts.frames !== count)
      refuse(
        `Of the ${count} pictures ${row.name} only ${facts.frames} can be read: number ${first + facts.frames} is damaged.`,
      );
    if (light)
      for (let i = 0; i < count; i++) await link(at(i), path.join(dir, movieFileName(facts, i, 'LIGHT')));
    return { facts: { ...facts, fps: o.fps, light }, notes };
  } finally {
    for (const name of await readdir(dir).catch(() => [] as string[]))
      if (name.startsWith('in-')) await rm(path.join(dir, name), { force: true });
  }
}

const ENDINGS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  [OPENEXR_MIME]: 'exr',
};

/** Size and kind of a numbered picture; one that is not what its name says is refused. */
function pictureFacts(b: Uint8Array, name: string, ending: string) {
  const bad = (): never => refuse(`${name} is no ${ending.toUpperCase()} picture, or a damaged one.`);
  if (ending === 'exr') {
    if (!isOpenEXR(b)) return bad();
    try {
      const { width, height, names } = openEXRInfo(b);
      if (width > MAX_SIDE_READ || height > MAX_SIDE_READ) return bad();
      const has = new Set(names);
      const layers = names.filter((n) => n.endsWith('.R')).map((n) => n.slice(0, -2));
      const layer = has.has('R')
        ? null
        : (layers.find((l) => /combined|beauty|rgba/i.test(l)) ?? layers[0] ?? null);
      if (!has.has('R') && !layer && !has.has('Y')) refuse(`${name} has no colours (R, G, B).`);
      return { width, height, alpha: false, layer };
    } catch (err) {
      if (err instanceof ToolError) throw err;
      return bad();
    }
  }
  if (ending === 'tif') {
    if (!/^(II\*\0|MM\0\*)/.test(ascii(b, 0, 4))) return bad();
    return refuse(
      `${name} is a TIFF picture: numbered pictures are read as PNG, JPEG, WebP, BMP and OpenEXR.`,
    );
  }
  const mime = sniffImageMime(b);
  const info = readImageInfo(b);
  if (!mime || ENDINGS[mime] !== ending || !info || !(info.width > 0 && info.height > 0)) return bad();
  if (info.width > MAX_SIDE_READ || info.height > MAX_SIDE_READ) return bad();
  // colour types 4 and 6 of PNG have clear parts, and a palette may
  const alpha = mime === 'image/png' && (b[25] === 4 || b[25] === 6);
  return { width: info.width, height: info.height, alpha, layer: null };
}

/** The first bytes of a file. */
export async function beginning(file: string, bytes = 65_536): Promise<Uint8Array> {
  const h = await open(file, 'r');
  try {
    const b = new Uint8Array(bytes);
    const { bytesRead } = await h.read(b, 0, bytes, 0);
    return b.subarray(0, bytesRead);
  } finally {
    await h.close();
  }
}

/** Whether a file that nobody says anything of is a moving picture: WebM, MP4 and MOV files may hold sound alone. */
export function isMovie(b: Uint8Array, name = ''): boolean {
  const what = movieContainer(b);
  if (!what) return false;
  if (/\.(weba|m4a|aac|mp3|ogg|opus)$/i.test(name)) return false;
  return what !== 'matroska' && what !== 'mov' ? true : hasVideo(b);
}

/** Looks for the mark of a picture track: 'vide' in MP4 and MOV, the track type 1 or a picture codec in WebM. */
function hasVideo(b: Uint8Array): boolean {
  const text = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  return ['vide', 'V_VP', 'V_AV1', 'V_MPEG', 'V_PRORES'].some((w) => text.includes(w));
}
