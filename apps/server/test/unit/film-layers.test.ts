import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { unzipSync } from 'fflate';
import { SceneDoc, type FilmLayerShot } from '@3d-editor/core';
import type { FilmLayersResult } from '../../src/render/film';
import { LayerArchives, layerPictures } from '../../src/video/film-layers';
import { ZipFile } from '../../src/video/zip-file';

/*
 * The archives a film export writes the layers of its shots into (docs/film-export.md "Further work in other
 * programs").
 */

const dirs: string[] = [];
const temp = async () => {
  const d = await mkdtemp(path.join(tmpdir(), 'film-layers-'));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const text = (s: string) => new TextEncoder().encode(s);
const read = async (file: string) => unzipSync(new Uint8Array(await readFile(file)));

describe('archives', () => {
  it('hold their files as they were given', async () => {
    const file = path.join(await temp(), 'a.zip');
    const zip = await ZipFile.create(file, new Date(2026, 11, 31, 16, 40, 2));
    const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => (i * i) >> 3);
    for (const [name, data] of [
      ['leer', new Uint8Array(0)],
      ['Küche.0001.exr', bytes],
      ['shot.json', text('{}')],
    ] as const)
      await zip.add(name, data, crc32(data));
    await zip.close();
    await zip.close();
    const back = await read(file);
    expect(Object.keys(back)).toEqual(['leer', 'Küche.0001.exr', 'shot.json']);
    expect(back['Küche.0001.exr']).toEqual(bytes);
    // not packed again, dated, and with the sums other programs check
    const raw = await readFile(file);
    expect(raw.readUInt16LE(8)).toBe(0);
    expect(raw.length).toBeLessThan(bytes.length + 600);
    const [time, date] = [raw.readUInt16LE(10), raw.readUInt16LE(12)];
    expect([(date >> 9) + 1980, (date >> 5) & 15, date & 31, time >> 11, (time >> 5) & 63]).toEqual([
      2026, 12, 31, 16, 40,
    ]);
    const second = raw.indexOf('Küche') - 30;
    expect(raw.readUInt32LE(second + 14)).toBe(crc32(bytes));
  });

  it('take no more than they can count', async () => {
    const zip = await ZipFile.create(path.join(await temp(), 'a.zip'), new Date(), 300);
    expect(zip.fits(300)).toBe(true);
    expect(zip.fits(301)).toBe(false);
    await zip.add('a', new Uint8Array(100), 0);
    // (with its name in front of it and in the list at the end)
    expect(zip.fits(122)).toBe(true);
    expect(zip.fits(123)).toBe(false);
    await expect(zip.add('b', new Uint8Array(123), 0)).rejects.toThrow(/does not fit/);
    await zip.leave();
    const large = await ZipFile.create(path.join(await temp(), 'b.zip'));
    expect(large.fits(0xffffffff)).toBe(false);
    await large.leave();
  });
});

describe('the layers of shots', () => {
  const shot = (file: string, scene: number[], number = 1001): FilmLayerShot => ({
    id: `id-${file}`,
    name: file.toUpperCase(),
    file,
    frames: scene.map((scene_frame, i) => ({ number: number + i, frame: 40 + i, scene_frame })),
  });
  const picture = (n: number, bytes = 50): FilmLayersResult => {
    const data = new Uint8Array(bytes).fill(n);
    return {
      data,
      crc: crc32(data),
      camera: { lens_mm: 35, sensor_mm: 36, focus_m: null, f_stop: null, shutter: 0.5, motion_shutter: 0.5 },
      ms: 1,
    };
  };

  it('are drawn once where a shot is held', () => {
    const [a, b] = [shot('a', [1, 2, 3, 3, 3]), shot('b', [3, 1, 3])];
    const pictures = layerPictures([a, b]);
    expect(pictures.map((p) => [p.shot.file, p.frames.map((f) => f.number)])).toEqual([
      ['a', [1001]],
      ['a', [1002]],
      ['a', [1003, 1004, 1005]],
      ['b', [1001]],
      ['b', [1002]],
      ['b', [1003]],
    ]);
  });

  it('lie in an archive for each shot, with what belongs to them', async () => {
    const dir = await temp();
    const doc = SceneDoc.create({ empty: true });
    doc.updateFilm({ title: 'Small' });
    doc.updateRender({ exposure: 0.5, view_transform: 'FILMIC' });
    const made: unknown[] = [];
    const plan = { fps: 24, width: 64, height: 36 };
    const into = new LayerArchives(dir, doc, plan, ['DEPTH'], async (name, f) => void made.push([name, f]));
    const pictures = layerPictures([shot('2-010', [7, 7, 8]), shot('2-020', [1], 1005)]);
    for (const [i, p] of pictures.entries()) await into.add(p, picture(i + 1));
    expect(made).toEqual([['layers-2-010.zip', { kind: 'layers', shot: 'id-2-010', frames: 3 }]]);
    await into.finish();
    expect(made).toHaveLength(2);
    const first = await read(path.join(dir, 'layers-2-010.zip'));
    expect(Object.keys(first)).toEqual(['2-010.1001.exr', '2-010.1002.exr', '2-010.1003.exr', 'shot.json']);
    expect([1, 2, 3].map((n) => first[`2-010.100${n}.exr`][0])).toEqual([1, 1, 2]);
    expect(JSON.parse(new TextDecoder().decode(first['shot.json']))).toEqual({
      ...{ film: 'Small', shot: '2-010', shot_id: 'id-2-010', ...plan, layers: ['DEPTH'] },
      light: 'linear, primaries of Rec. 709, white D65',
      ...{ exposure_stops: 0.5, view_transform: 'FILMIC' },
      frames: [7, 7, 8].map((scene_frame, i) => ({
        ...{ file: `2-010.${1001 + i}.exr`, film_frame: 40 + i, scene_frame },
        ...picture(1).camera,
      })),
      // (by which a shot that comes back is known to be of an older state)
      shown: [],
    });
    expect(Object.keys(await read(path.join(dir, 'layers-2-020.zip')))).toEqual([
      '2-020.1005.exr',
      'shot.json',
    ]);
    doc.destroy();
  });

  it('go on in another archive when one is full', async () => {
    const dir = await temp();
    const doc = SceneDoc.create({ empty: true });
    const made: string[] = [];
    const limit = 3 * 5000 + 4096 + 3 * 400 + 600;
    const into = new LayerArchives(
      dir,
      doc,
      { fps: 24, width: 64, height: 36 },
      ['LIGHT'],
      async (name) => void made.push(name),
      limit,
    );
    for (const p of layerPictures([shot('a', [1, 2, 3, 4, 5, 6, 7])])) await into.add(p, picture(1, 5000));
    await into.finish();
    expect(made).toEqual(['layers-a.zip', 'layers-a.2.zip', 'layers-a.3.zip']);
    const all = await Promise.all(made.map((n) => read(path.join(dir, n))));
    expect(all.flatMap((z) => Object.keys(z).filter((k) => k.endsWith('.exr')))).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((n) => `a.100${n}.exr`),
    );
    for (const z of all) {
      const about = JSON.parse(new TextDecoder().decode(z['shot.json']));
      expect(about.frames.map((f: { file: string }) => f.file)).toEqual(
        Object.keys(z).filter((k) => k.endsWith('.exr')),
      );
    }
    doc.destroy();
  });

  it('can be left when the export is stopped', async () => {
    const dir = await temp();
    const doc = SceneDoc.create({ empty: true });
    const into = new LayerArchives(dir, doc, { fps: 24, width: 64, height: 36 }, ['LIGHT'], async () => {
      throw new Error('not finished');
    });
    await into.leave();
    await into.add(layerPictures([shot('a', [1])])[0], picture(1));
    await into.leave();
    expect(await readdir(dir)).toEqual(['layers-a.zip']);
    await writeFile(path.join(dir, 'layers-a.zip'), '');
    doc.destroy();
  });
});
