import { describe, expect, it } from 'vitest';
import { getShots, listMedia, readSubtitleFile, writeSrt, writeVtt, writeWav } from '../src';
import { encodePNG } from '../src/render/png';
import { filmEditor, undoManager } from './film-script-fixture';
import { tinyFont } from './font-helpers';

/* The files a project carries (film/media.ts) and subtitle files (film/subtitle-files.ts). */

const base64 = (b: Uint8Array): string => Buffer.from(b).toString('base64');
const png = (red: number) =>
  base64(encodePNG({ width: 2, height: 2, data: new Uint8Array(16).fill(255).fill(red, 0, 1) } as never));
const tone = () =>
  base64(
    writeWav({
      rate: 48000,
      channels: [Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i / 9))],
    } as never),
  );

function carrying() {
  const e = filmEditor();
  const image = (name: string, red: number) =>
    (e.ok('texture.image_import', { data_base64: png(red), name }) as { image: string }).image;
  const wall = image('Wall', 10);
  const card = image('Card', 20);
  const spare = image('Spare', 30);
  const sound = (e.ok('sound.import', { data_base64: tone(), name: 'Bell' }) as { sound: string }).sound;
  const font = (e.ok('film.font_import', { data_base64: base64(tinyFont('TTF')) }) as { font: string }).font;
  e.ok('mesh.primitive_cube_add', {});
  const box = e.doc.listObjects()[0];
  e.ok('texture.assign', { image: wall, object: box.id });
  e.ok('film.strip_add', { type: 'IMAGE', image: card, name: 'Board', frame_start: 0, frame_length: 24 });
  return { ...e, wall, card, spare, sound, font };
}

describe('the media of a project', () => {
  it('are listed with their size, length and what uses them', () => {
    const e = carrying();
    const all = new Map(listMedia(e.doc).map((x) => [x.id, x]));
    expect(all.get(e.wall)!.used_by).toEqual([expect.stringMatching(/^material /)]);
    expect(all.get(e.wall)).toMatchObject({ kind: 'IMAGE', name: 'Wall', width: 2, height: 2 });
    expect(all.get(e.card)!.used_by).toEqual(['strip Board']);
    expect(all.get(e.spare)!.used_by).toEqual([]);
    expect(all.get(e.sound)!.seconds).toBeCloseTo(0.1, 3);
    expect(all.get(e.font)!.bytes).toBeGreaterThan(100);
    const said = e.ok('film.media', { unused: true, kind: 'IMAGE' }) as { items: { name: string }[] };
    expect(said.items.map((x) => x.name)).toEqual(['Spare']);
  });

  it('are found used in titles, shots and scenes too', () => {
    const e = carrying();
    e.ok('film.title', { preset: 'CHAPTER', text: 'aa', frame: 0, style: { font: e.font } });
    e.ok('sound.place', { sound: e.sound, frame: 3 });
    e.ok('desk.shot_add', { name: 'One', frame_start: 1, frame_end: 24 });
    e.doc.updateShotFilm(getShots(e.doc)[0].id, { board: e.spare });
    const uses = new Map(listMedia(e.doc).map((x) => [x.id, x.used_by]));
    expect(uses.get(e.font)).toHaveLength(1);
    expect(uses.get(e.sound)).toHaveLength(1);
    expect(uses.get(e.spare)).toEqual(['shot One']);
  });

  it('are renamed and given a credit; a used one is not taken out, everything unused is, in one step', () => {
    const e = carrying();
    e.ok('film.media_set', { item: 'Bell', name: 'Church bell', credit: 'Ann, CC BY' });
    expect(e.doc.getSound(e.sound)).toMatchObject({ name: 'Church bell', credit: 'Ann, CC BY' });
    e.ok('film.media_set', { item: e.wall, name: 'Brick' });
    expect(e.doc.getImage(e.wall)!.name).toBe('Brick');
    expect(e.no('film.media_set', { item: 'Brick', remove: true })).toMatch(/is used by material/);
    expect(e.no('film.media_set', { item: 'Brick' })).toMatch(/Nothing to change/);
    expect(e.no('film.media_set', {})).toMatch(/Say which/);
    expect(e.no('film.media_set', { item: 'Brick', credit: 'Ann' })).toMatch(/film\.credits/);
    const undo = undoManager(e.doc);
    const r = e.ok('film.media_set', { remove: true }) as { removed: number; bytes_freed: number };
    expect(r.removed).toBe(3);
    expect(r.bytes_freed).toBeGreaterThan(9000);
    expect(e.doc.listImages().map((x) => x.name)).toEqual(['Brick', 'Card']);
    undo.undo();
    expect(listMedia(e.doc)).toHaveLength(5);
  });
});

describe('subtitle files', () => {
  const cues = [
    { from: 1500, to: 3250, text: 'Where is it?\nTell me.', speaker: 'Mira' },
    { from: 3_661_000, to: 3_662_500, text: 'Rain & <wind>', speaker: '' },
  ];

  it('are read back as they were written', () => {
    const lines = readSubtitleFile(writeVtt(cues));
    expect(lines).toEqual([
      { from: 1.5, to: 3.25, text: 'Where is it?\nTell me.', speaker: 'Mira' },
      { from: 3661, to: 3662.5, text: 'Rain & <wind>' },
    ]);
    expect(readSubtitleFile(writeSrt([cues[0]]))).toEqual([
      { from: 1.5, to: 3.25, text: 'Where is it?\nTell me.' },
    ]);
  });

  it('are read as other programs write them', () => {
    const srt =
      '\uFEFF1\r\n0:00:01,5 --> 0:00:02,000 X1:10 Y1:20\r\n{\\an8}<i>Hush.</i>\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n<font color="#fff">12</font>\r\n\r\n3\r\n00:00:05,000 --> 00:00:05,000\r\nno time\r\n';
    expect(readSubtitleFile(srt)).toEqual([
      { from: 1.5, to: 2, text: 'Hush.' },
      { from: 3, to: 4, text: '12' },
    ]);
    const vtt =
      'WEBVTT\n\nNOTE a word\n\nintro\n00:01.000 --> 00:02.000 align:start\n<v.loud Theo>Stop!</v>\n';
    expect(readSubtitleFile(vtt)).toEqual([{ from: 1, to: 2, text: 'Stop!', speaker: 'Theo' }]);
    expect(readSubtitleFile('Only words')).toEqual([]);
  });
});
