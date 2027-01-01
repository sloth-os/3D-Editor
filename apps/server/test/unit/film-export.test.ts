import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { KeptLight } from '@3d-editor/core';
import { judgeFilm, parseCheck, type CheckOutput, type CheckWanted } from '../../src/video/film-check';
import {
  FILM_ENCODING,
  filmCheckArgs,
  filmCodec,
  filmEncoderArgs,
  filmExtension,
  filmMuxArgs,
} from '../../src/video/film-ffmpeg';
import { decodeSound, decodeSoundArgs } from '../../src/video/sound-decode';
import {
  cleanPictures,
  lightFile,
  packPicture,
  pictureFile,
  readLight,
  readPicture,
  rendererVersion,
  unpackPicture,
  writeLight,
  writePicture,
} from '../../src/render/picture-store';
import { makeTempDir } from '../helpers/app';

/*
 * The parts of a film export without ffmpeg: its command lines, the pictures kept on disk and their
 * clean-up, what is read from ffmpeg's report on the finished file and what is made of it.
 */

const dirs: string[] = [];
const temp = async () => {
  const d = await makeTempDir('film-export-');
  dirs.push(d);
  return d;
};
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const key = (n: number) => n.toString(16).padStart(32, '0');
const picture = (seed: number, width = 33, height = 17) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : (i * seed + (i >> 5)) & 255;
  return { width, height, data };
};

describe('kept pictures', () => {
  it('come back to the byte', () => {
    for (const p of [picture(1), picture(97), picture(0, 1, 1), picture(13, 2, 300)])
      expect(unpackPicture(packPicture(p))).toEqual(p);
  });

  it('are found by their key, and drawn again when their file is damaged', async () => {
    const dir = path.join(await temp(), 'project');
    expect(readPicture(dir, key(1))).toBeNull();
    const bytes = writePicture(dir, key(1), picture(5));
    const file = pictureFile(dir, key(1));
    expect((await stat(file)).size).toBe(bytes);
    expect(readPicture(dir, key(1))).toEqual(picture(5));
    // nothing half written stays
    expect(await readdir(path.dirname(file))).toEqual([key(1)]);
    const whole = await readFile(file);
    for (const broken of [
      whole.subarray(0, 9),
      whole.subarray(0, whole.length - 5),
      Buffer.from('nonsense'),
    ]) {
      await writeFile(file, broken);
      expect(readPicture(dir, key(1))).toBeNull();
      // the damaged file is gone, the next export keeps a new one
      await expect(stat(file)).rejects.toThrow();
    }
    const turned = Buffer.from(whole);
    turned[whole.length - 3] ^= 4;
    await writeFile(file, turned);
    expect(readPicture(dir, key(1))).toBeNull();
    expect(() => pictureFile(dir, '../../etc/passwd')).toThrow(/no picture key/);
  });

  it('are deleted by the time of their last use when they take too much', async () => {
    const root = await temp();
    const [a, b] = [path.join(root, 'a'), path.join(root, 'b')];
    const size = writePicture(a, key(1), picture(5));
    writePicture(a, key(2), picture(5));
    writePicture(b, key(3), picture(5));
    const at = (minutes: number) => new Date(Date.UTC(2030, 0, 1, 0, minutes));
    await utimes(pictureFile(a, key(1)), at(1), at(1));
    await utimes(pictureFile(a, key(2)), at(2), at(2));
    await utimes(pictureFile(b, key(3)), at(3), at(3));
    // used: now the newest
    expect(readPicture(a, key(1), at(4))).not.toBeNull();
    const now = at(5).getTime();
    expect(await cleanPictures(root, size * 3, { now })).toMatchObject({ files: 3, deleted: 0 });
    expect(await cleanPictures(root, 0, { now, stop: () => true })).toMatchObject({ files: 3, deleted: 0 });
    expect(await cleanPictures(root, size * 1.5, { now })).toEqual({
      files: 1,
      bytes: size,
      deleted: 2,
      freed: size * 2,
    });
    expect(readPicture(a, key(1))).not.toBeNull();
    // a project without pictures leaves no folder
    expect(await readdir(root)).toEqual(['a']);
    expect(await cleanPictures(path.join(root, 'nothing'), 0)).toMatchObject({ files: 0, bytes: 0 });
  });

  it('come with their light, which goes before them when they take too much', async () => {
    const root = await temp();
    const dir = path.join(root, 'a');
    const light: KeptLight = {
      width: 3,
      height: 2,
      rgb: Uint16Array.from({ length: 18 }, (_, i) => (i * 4001) & 0xffff),
      alpha: null,
      depth: Uint16Array.of(1, 2, 0, 65535, 9, 1),
      things: null,
    };
    const size = writePicture(dir, key(1), picture(5));
    const bytes = writeLight(dir, key(1), light);
    expect((await stat(lightFile(dir, key(1)))).size).toBe(bytes);
    expect(readLight(dir, key(1))).toEqual(light);
    expect(readLight(dir, key(2))).toBeNull();
    const now = Date.UTC(2030, 0, 1);
    await utimes(pictureFile(dir, key(1)), new Date(now - 9e6), new Date(now - 9e6));
    expect(await cleanPictures(root, size + bytes - 1, { now })).toMatchObject({ files: 1, freed: bytes });
    expect(readPicture(dir, key(1))).toEqual(picture(5));
    // a file that is not whole is no light
    writeLight(dir, key(1), light);
    const whole = await readFile(lightFile(dir, key(1)));
    whole[whole.length - 2] ^= 1;
    await writeFile(lightFile(dir, key(1)), whole);
    expect(readLight(dir, key(1))).toBeNull();
    await expect(stat(lightFile(dir, key(1)))).rejects.toThrow();
  });

  it('loses the pictures of projects that are gone, whatever room there is', async () => {
    const root = await temp();
    const [a, b] = [path.join(root, 'a'), path.join(root, 'b')];
    const size = writePicture(a, key(1), picture(5));
    writePicture(b, key(2), picture(5));
    writePicture(b, key(3), picture(5));
    const asked: string[] = [];
    const exists = async (project: string) => {
      asked.push(project);
      return project === 'a';
    };
    // while a film is exported nothing goes
    expect(await cleanPictures(root, 1e9, { exists, stop: () => true })).toMatchObject({ files: 3 });
    // theirs make the room, so nothing of the others has to go
    expect(await cleanPictures(root, size, { exists })).toEqual({
      files: 1,
      bytes: size,
      deleted: 2,
      freed: size * 2,
    });
    expect(asked).toEqual(['a', 'b', 'a', 'b']);
    expect(await readdir(root)).toEqual(['a']);
    expect(readPicture(a, key(1))).not.toBeNull();
  });

  it('loses what a stopped process left half written', async () => {
    const root = await temp();
    const dir = path.join(root, 'a', '00');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${key(1)}.1.ab.tmp`), 'x');
    const now = Date.now();
    expect(await cleanPictures(root, 1e9, { now })).toMatchObject({ deleted: 0 });
    expect(await cleanPictures(root, 1e9, { now: now + 2 * 3_600_000 })).toMatchObject({ deleted: 1 });
  });

  it('belong to one renderer', async () => {
    const v = await rendererVersion();
    expect(v).toMatch(/^[0-9a-f]{32}$/);
    expect(await rendererVersion()).toBe(v);
  });
});

describe('the command lines of a film export', () => {
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it('encodes with a key frame at every cut and at the quality asked for', () => {
    const args = filmEncoderArgs({
      width: 1280,
      height: 720,
      fps: 24,
      codec: 'h264',
      video_quality: 'best',
      keyframes: [0, 90, 143],
      output: 'p.mp4',
    });
    expect(after(args, '-crf')).toBe(String(FILM_ENCODING.best.crf));
    expect(after(args, '-preset')).toBe(FILM_ENCODING.best.preset);
    expect(after(args, '-force_key_frames')).toBe('expr:eq(n,0)+eq(n,90)+eq(n,143)');
    expect(after(args, '-s') ?? after(args, '-video_size')).toBe('1280x720');
  });

  it('puts sound and subtitles beside the picture without encoding it again', () => {
    const mp4 = filmMuxArgs({
      video: 'p.mp4',
      sound: 'mix.wav',
      subtitles: 's.srt',
      output: 'film.mp4',
      codec: 'h264',
      audio_bitrate: 192,
      title: 'A\nfilm ',
      author: '',
    });
    expect(after(mp4, '-c:v')).toBe('copy');
    expect(after(mp4, '-c:a')).toBe('aac');
    expect(after(mp4, '-b:a')).toBe('192k');
    expect(after(mp4, '-c:s')).toBe('mov_text');
    expect(mp4).toContain('title=A film');
    expect(mp4.filter((a, i) => mp4[i - 1] === '-map')).toEqual(['0:v:0', '1:a:0', '2:s:0']);
    expect(mp4).toContain('+faststart');
    const webm = filmMuxArgs({ video: 'p', sound: null, output: 'o', codec: 'vp9', audio_bitrate: 96 });
    expect(webm).not.toContain('-c:a');
    expect(webm.filter((a, i) => webm[i - 1] === '-map')).toEqual(['0:v:0']);
    expect(webm.slice(-3)).toEqual(['-f', 'webm', 'o']);
  });

  it('writes a master in ten bits with its sound as it is, and the timecode of the film', () => {
    const encode = (video_quality: 'small' | 'good' | 'best') =>
      filmEncoderArgs({
        ...{ width: 640, height: 360, fps: 24, codec: 'prores', video_quality },
        ...{ keyframes: [0, 9], output: 'p.mov' },
      });
    expect((['small', 'good', 'best'] as const).map((q) => after(encode(q), '-profile:v'))).toEqual([
      '2',
      '3',
      '4',
    ]);
    const args = encode('good');
    expect(after(args, '-pix_fmt')).toBe('rgba');
    expect(after(args, '-vf')).toMatch(/out_color_matrix=bt709.*format=yuv422p10le.*color_trc=bt709/);
    expect(after(encode('best'), '-vf')).toContain('format=yuv444p10le');
    expect(args).not.toContain('-crf');
    const mux = filmMuxArgs({
      ...{ video: 'p.mov', sound: 'mix.wav', subtitles: 's.srt', output: 'film.mov' },
      ...{ codec: 'prores', audio_bitrate: 256, from: 1500, fps: 24 },
    });
    expect(after(mux, '-c:a')).toBe('pcm_s24le');
    expect(mux).not.toContain('-b:a');
    expect(after(mux, '-c:s')).toBe('mov_text');
    expect(after(mux, '-timecode')).toBe('00:01:02:12');
    expect(mux).not.toContain('+faststart');
    expect(mux.slice(-3)).toEqual(['-f', 'mov', 'film.mov']);
  });

  it('writes MP4 where the encoder of another codec is missing', () => {
    const has = (...names: string[]) => new Set(['libx264', ...names]);
    expect(filmCodec('prores', has('prores_ks'))).toBe('prores');
    expect(filmCodec('prores', has('libvpx-vp9'))).toBe('h264');
    expect(filmCodec('vp9', has('libvpx-vp9'))).toBe('vp9');
    expect(filmCodec('vp9', has())).toBe('h264');
    expect(filmCodec('h264', has())).toBe('h264');
    expect((['h264', 'vp9', 'prores'] as const).map(filmExtension)).toEqual(['mp4', 'webm', 'mov']);
  });

  it('decodes a sound as what its first bytes say it is, and opens nothing else', async () => {
    const args = decodeSoundArgs('mp3', 'in', 'out');
    expect(after(args, '-protocol_whitelist')).toBe('file,pipe');
    expect(args.indexOf('-f')).toBeLessThan(args.indexOf('-i'));
    expect(after(args, '-f')).toBe('mp3');
    // a playlist is no sound, whatever it calls itself
    const list = new TextEncoder().encode('#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n');
    await expect(decodeSound('/nonexistent/ffmpeg', list, 'audio/mpeg', await temp())).rejects.toThrow(
      /no sound file/,
    );
  });

  it('measures the finished file once', () => {
    expect(filmCheckArgs('f.mp4', true).join(' ')).toMatch(/blackdetect.*freezedetect.*ebur128/);
    expect(filmCheckArgs('f.mp4', false)).not.toContain('-af');
  });
});

describe('the check of the finished file', () => {
  const REPORT = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'film.mp4':
  Duration: 00:00:04.00, start: 0.000000, bitrate: 1205 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p, 640x360, 24 fps (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 78 kb/s (default)
  Stream #0:2[0x3](und): Subtitle: mov_text (tx3g / 0x67337874), 0 kb/s
Output #0, null, to 'pipe:':
  Stream #0:0(und): Video: wrapped_avframe, yuv420p, 480x270
frame=50
progress=continue
[blackdetect @ 0x55] black_start:1 black_end:2 black_duration:1
[freezedetect @ 0x55] lavfi.freezedetect.freeze_start: 2
[freezedetect @ 0x55] lavfi.freezedetect.freeze_duration: 1.75
[freezedetect @ 0x55] lavfi.freezedetect.freeze_end: 3.75
frame=96
progress=end
[Parsed_ebur128_0 @ 0x55] Summary:

  Integrated loudness:
    I:         -16.3 LUFS
    Threshold: -26.6 LUFS

  True peak:
    Peak:       -1.4 dBFS
`;

  it('reads what ffmpeg reports', () => {
    expect(parseCheck(REPORT)).toMatchObject({
      frames: 96,
      duration: 4,
      video: expect.stringMatching(/^h264 .*640x360/),
      audio: expect.stringMatching(/^aac .*78 kb\/s$/),
      subtitles: expect.stringMatching(/^mov_text/),
      loudness: -16.3,
      peak: -1.4,
      black: [[1, 2]],
      still: [[2, 3.75]],
    });
    const silent = parseCheck(REPORT.replace('-16.3', '-70.0').replace('-1.4 dBFS', '-inf dBFS'));
    expect(silent).toMatchObject({ loudness: null, peak: null });
    expect(parseCheck('')).toMatchObject({ frames: 0, duration: 0, video: null, loudness: null });
  });

  /** 96 frames of two shots that both move. */
  const want = (more: Partial<CheckWanted> = {}): CheckWanted => ({
    plan: { from: 100, frames: 96, fps: 24, sampleFrom: 0 } as CheckWanted['plan'],
    frames: Array.from({ length: 96 }, (_, i) => ({
      key: `picture ${i}`,
      shots: [
        {
          shot: i < 60 ? 'a' : 'b',
          name: i < 60 ? 'A' : 'B',
          scene_frame: i + 1,
          source: 'SHOT' as const,
        },
      ],
    })) as unknown as CheckWanted['frames'],
    audio: true,
    subtitles: true,
    target: -16,
    ...more,
  });
  const got = (more: Partial<CheckOutput> = {}): CheckOutput => ({
    ...parseCheck(REPORT),
    black: [],
    still: [],
    ...more,
  });

  it('finds nothing in a film as it was planned', () => {
    expect(judgeFilm(got(), want()).findings).toEqual([]);
  });

  it('names missing frames, tracks and sound', () => {
    const f = judgeFilm(
      got({ frames: 95, duration: 3.5, audio: null, subtitles: null, loudness: null }),
      want(),
    );
    expect(f.findings.join('\n')).toMatch(/95 frames instead of 96/);
    expect(f.findings.join('\n')).toMatch(/3\.50 s instead of 4\.00 s/);
    expect(f.findings.join('\n')).toMatch(/no sound track[^]*no subtitle track[^]*silent/);
    // a film that has no sounds is silent rightly
    expect(judgeFilm(got({ loudness: null, peak: null }), want({ target: null })).findings).toEqual([]);
    expect(judgeFilm(got({ loudness: -30 }), want()).findings[0]).toMatch(/quiet: -30\.0 LUFS/);
  });

  it('names the shots that are black or stand still, but not what is meant to be', () => {
    const f = judgeFilm(got({ black: [[1, 3]], still: [[0, Infinity]] }), want());
    expect(f.black).toEqual([
      { from: 124, to: 159, shot: 'A' },
      { from: 160, to: 171, shot: 'B' },
    ]);
    expect(f.still.map((s) => s.shot)).toEqual(['A', 'B']);
    expect(f.findings[0]).toMatch(/black from 00:00:05:04 \(frame 124\) .* in shot 'A'/);
    // frames that were planned to be the same, and a gap without a shot
    const held = want();
    const quiet = {
      ...held,
      frames: held.frames.map((x, i) => (i < 60 ? { ...x, key: 'held' } : { key: 'gap', shots: [] })),
    } as CheckWanted;
    expect(judgeFilm(got({ black: [[2.5, 4]], still: [[0, 4]] }), quiet).findings).toEqual([]);
  });
});
