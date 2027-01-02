import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exactRate, movieContainer, parseFilmFacts } from '../../src/film/movie-import';
import { MovieStore } from '../../src/film/movie-store';

let root = '';
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'movie-store-'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const DAY = 24 * 3_600_000;

describe('MovieStore', () => {
  const fill = async (s: MovieStore, text: string) => {
    const dir = await s.workshop();
    await writeFile(path.join(dir, '000000.jpg'), text);
    await writeFile(path.join(dir, 'evil.sh'), 'x');
    return dir;
  };

  it('names a movie after its contents, keeps it once, and only its pictures', async () => {
    const s = new MovieStore(root, 1e9);
    const a = await s.keep(await fill(s, 'one'), 'p1', 1);
    const b = await s.keep(await fill(s, 'one'), 'p2', 1);
    const c = await s.keep(await fill(s, 'two'), 'p1', 1);
    expect(b).toEqual(a);
    expect(c.files).not.toBe(a.files);
    expect(await s.bytes()).toBe(6);
    expect((await readdir(path.dirname(s.file(a.files, '000000.jpg')!))).sort()).toEqual([
      '000000.jpg',
      'movie.json',
    ]);
    expect((await readdir(root)).filter((n) => n.startsWith('.'))).toEqual([]);
    for (const name of ['movie.json', '../000000.jpg', '000000.jpg/..', '0.jpg'])
      expect(s.file(a.files, name)).toBeNull();
    expect(s.file('../../etc', '000000.jpg')).toBeNull();
  });

  it('deletes only what was long unused and no project holds', async () => {
    const s = new MovieStore(root, 1e9);
    const held = await s.keep(await fill(s, 'held'), 'p1', 1);
    const gone = await s.keep(await fill(s, 'gone'), 'p1', 1);
    const fresh = await s.keep(await fill(s, 'fresh'), 'p1', 1);
    const unknown = await s.keep(await fill(s, 'unknown'), 'p2', 1);
    const now = Date.now();
    const old = new Date(now - 40 * DAY);
    for (const { files } of [held, gone, unknown])
      await utimes(path.join(path.dirname(s.file(files, '000000.jpg')!), 'movie.json'), old, old);
    const r = await s.sweep(
      async (project, files) => {
        if (project === 'p2') throw new Error('storage does not answer');
        return files === held.files;
      },
      { now, unusedMs: 30 * DAY },
    );
    expect(r).toMatchObject({ kept: 3, deleted: 1, freed: 4 });
    expect(await s.use(gone.files, 'p1')).toBe(false);
    for (const { files } of [held, fresh, unknown]) expect(await s.use(files, 'p1')).toBe(true);
  });
});

describe('what ffmpeg says of a film', () => {
  const said = (video: string, more = '') =>
    `Input #0, mov,mp4, from 'x':\n  Duration: 00:01:02.50, start: 0.000000, bitrate: 1 kb/s\n  Stream #0:0[0x1](und): Video: ${video}\n${more}`;
  it('is read: size, rate, length, clear parts, sound', () => {
    expect(
      parseFilmFacts(
        said(
          'h264 (High) (avc1 / 0x31637661), yuv420p(tv, progressive), 1920x1080 [SAR 1:1 DAR 16:9], 5000 kb/s, 29.97 fps, 29.97 tbr, 30k tbn (default)',
          '  Stream #0:1: Audio: aac (LC), 48000 Hz, stereo, fltp\n',
        ),
      ),
    ).toEqual({
      codec: 'h264',
      width: 1920,
      height: 1080,
      fps: 30000 / 1001,
      seconds: 62.5,
      alpha: false,
      decoder: null,
      rec709: true,
      sound: true,
    });
    expect(
      parseFilmFacts(
        said('vp9 (Profile 0), yuv420p(tv), 640x360, 25 fps, 25 tbr, 1k tbn\n  Metadata:\n   alpha_mode : 1'),
      ),
    ).toMatchObject({ alpha: true, decoder: 'libvpx-vp9', sound: false });
    expect(parseFilmFacts(said('prores (4444), yuva444p12le(bt709), 64x36, 24 fps, 24 tbr'))?.alpha).toBe(
      true,
    );
    // pictures of uneven lengths are taken as often as the shortest asks for
    expect(parseFilmFacts(said('gif, bgra, 64x36, 9.5 fps, 20 tbr, 100 tbn'))?.fps).toBe(20);
    expect(parseFilmFacts('x: Invalid data found when processing input')).toBeNull();
  });
  it('rates written with two digits are the known ones', () => {
    expect([23.98, 29.97, 59.94, 25, 24, 12.5].map(exactRate)).toEqual([
      24000 / 1001,
      30000 / 1001,
      60000 / 1001,
      25,
      24,
      12.5,
    ]);
  });
  it('files are known by their first bytes, not by their names', () => {
    const b = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
    expect(movieContainer(b('\0\0\0\x20ftypisom....'))).toBe('mov');
    expect(movieContainer(b('\0\0\0\x20ftypavif....'))).toBeNull();
    expect(movieContainer(b('\x1a\x45\xdf\xa3........'))).toBe('matroska');
    expect(movieContainer(b('#EXTM3U\n'))).toBeNull();
    expect(movieContainer(b('\x89PNG\r\n\x1a\n....IHDR'))).toBeNull();
    expect(movieContainer(b('PK\x03\x04....'))).toBe('zip');
  });
});
