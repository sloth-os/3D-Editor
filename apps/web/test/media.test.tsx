// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import {
  base64Encode,
  createOperatorRegistry,
  encodeOpenEXR,
  encodeRadiance,
  exportScene,
  modelFigures,
  writeWav,
} from '@3d-editor/core';
import { session, toasts } from '../src/app/store';
import { registry } from '../src/editor/editor';
import { runOperator } from '../src/editor/runner';
import { importFiles } from '../src/io/import-export';
import { MEDIA, importMedia, jpegOrientation, mediaRowOf, readText, readsAsItIs } from '../src/io/media';
import { MEDIA_EXTENSIONS, mediaImport } from '../src/io/media-hook';
import type { ProjectSession } from '../src/project/session';
import { MediaBrowser } from '../src/ui/media/MediaBrowser';
import { closeOperator, operatorWindow } from '../src/ui/operators/state';
import { encodePNG } from '../../../packages/core/src/render/png';
import { tinyFont } from '../../../packages/core/test/font-helpers';
import { PLAIN_NAMES, fbxCrate, fbxFigure } from '../../../packages/core/test/fbx-fixture';
import { foreignFigure } from '../../../packages/core/test/model-fixture';
import { filmSession } from './film-session';

/* Files brought in by hand (io/media.ts) and the panel that shows what a project carries. */

let s: ProjectSession;
beforeEach(() => {
  s = filmSession();
  session.value = s;
  toasts.value = [];
});
afterEach(() => {
  cleanup();
  closeOperator();
  session.value = null;
  mediaImport.load = null;
  vi.restoreAllMocks();
});

const said = () => toasts.value.map((t) => `${t.level}: ${t.message}`);
const file = (name: string, content: string | Uint8Array, type = '') =>
  new File([content as BlobPart], name, { type });
const png = (red = 10) => encodePNG({ width: 2, height: 2, data: new Uint8Array(16).fill(red) } as never);
/** A picture of a place: an even sky with a sun of two pixels, `width` wide. */
const place = (width = 64) => {
  const height = width / 2;
  const data = new Float32Array(width * height * 3).fill(0.3);
  data.fill(4000, (8 * width + 20) * 3, (8 * width + 22) * 3);
  return encodeRadiance({ width, height, data });
};
const wav = () => writeWav({ rate: 48000, channels: [new Float32Array(4800).fill(0.5)] } as never);

describe('the table of files', () => {
  it('has a registered operator for every kind but those still to come, and every extension once', () => {
    const missing = MEDIA.filter((r) => !registry.has(r.operator)).map((r) => r.operator);
    expect(missing.filter((x) => x !== 'mocap.import')).toEqual([]);
    expect(createOperatorRegistry().has('film.subtitles')).toBe(true);
    const all = Object.values(MEDIA_EXTENSIONS).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(MEDIA.map((r) => r.kind).sort()).toEqual(Object.keys(MEDIA_EXTENSIONS).sort());
  });

  it('takes a file by its extension, else by its type', () => {
    expect(mediaRowOf({ name: 'A.JPG', type: '' })?.kind).toBe('image');
    expect(mediaRowOf({ name: 'voice', type: 'audio/ogg' })?.kind).toBe('sound');
    expect(mediaRowOf({ name: 'film.srt', type: '' })?.kind).toBe('subtitles');
    expect(mediaRowOf({ name: 'drawing.svg', type: 'image/svg+xml' })).toBeNull();
    expect(mediaRowOf({ name: 'a.zip', type: '' })).toBeNull();
    expect(mediaRowOf({ name: 'quarry.HDR', type: '' })?.kind).toBe('panorama');
    expect(mediaRowOf({ name: 'quarry', type: 'image/vnd.radiance' })?.kind).toBe('panorama');
  });

  it('reads texts of every encoding', () => {
    expect(readText(new TextEncoder().encode('\uFEFFÄpfel'))).toBe('Äpfel');
    expect(readText(new Uint8Array([0xff, 0xfe, 0x41, 0, 0xc4, 0]))).toBe('AÄ');
    expect(readText(new Uint8Array([0x41, 0xc4]))).toBe('AÄ');
  });

  it('knows which pictures the project reads as they are', () => {
    const start = (...more: number[]) => new Uint8Array([0xff, 0xd8, ...more]);
    const frame = (marker: number, colours: number) =>
      start(0xff, marker, 0, 17, 8, 0, 2, 0, 2, colours, 0, 0, 0, 0, 0, 0, 0);
    expect(readsAsItIs(png())).toBe(true);
    expect(readsAsItIs(frame(0xc0, 3))).toBe(true);
    expect(readsAsItIs(frame(0xc2, 1))).toBe(true);
    expect(readsAsItIs(frame(0xc0, 4))).toBe(false); // CMYK
    expect(readsAsItIs(new TextEncoder().encode('RIFF....WEBP'))).toBe(false);
    // held sideways: orientation 6 in the EXIF block
    const exif = [...'Exif\0\0MM\0*'].map((c) => c.charCodeAt(0));
    const dir = [0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
    const turned = start(0xff, 0xe1, 0, 2 + exif.length + dir.length, ...exif, ...dir);
    expect(jpegOrientation(turned)).toBe(6);
    expect(jpegOrientation(frame(0xc0, 3))).toBe(1);
  });
});

describe('bringing files in', () => {
  it('stores pictures, sounds, fonts, scripts and subtitles through their operators, a step each', async () => {
    await importMedia(file('wall.png', png()));
    await importMedia(file('bell.wav', wav()));
    await importMedia(file('tiny.ttf', tinyFont('TTF')));
    await importMedia(file('kite.fountain', 'INT. ATTIC - DAY\n\nMira finds a kite.\n'));
    expect(s.doc.listImages().map((x) => x.name)).toEqual(['wall']);
    expect(s.doc.listSounds()[0]).toMatchObject({ name: 'bell' });
    expect(s.doc.listSounds()[0].duration).toBeCloseTo(0.1);
    expect(s.doc.listFonts()).toHaveLength(1);
    expect(s.doc.getScript()).toContain('ATTIC');
    expect(s.undo.undoStack).toHaveLength(4);
    expect(said().join('\n')).toMatch(/wall\.png is in the project \(2 × 2\)/);
    expect(said().join('\n')).toMatch(/bell\.wav is in the project \(0\.1 s\)/);
    expect(said().join('\n')).toMatch(/script: 1 scene\./);
  });

  it('lays a sound and a picture dropped into the cut at the frame, file and strip as one step', async () => {
    await importMedia(file('bell.wav', wav()), { frame: 30 });
    await importMedia(file('card.png', png()), { frame: 10 });
    const strips = s.doc.listStrips();
    expect(strips.map((x) => x.type).sort()).toEqual(['IMAGE', 'SOUND']);
    expect(strips.find((x) => x.type === 'IMAGE')).toMatchObject({ frame_start: 10, frame_length: 72 });
    expect(s.undo.undoStack).toHaveLength(2);
    s.undo.undo();
    expect(s.doc.listImages()).toHaveLength(0);
    expect(s.doc.listStrips()).toHaveLength(1);
  });

  it('puts the subtitles of a file into the film', async () => {
    s.doc.updateScene({ frame_start: 1, frame_end: 240 });
    runOperator(s, registry, 'desk.shot_add', { name: 'One', frame_start: 1, frame_end: 240 });
    await importMedia(file('en.srt', '1\n00:00:01,000 --> 00:00:02,000\nWhere is it?\n'));
    const titles = s.doc.listStrips().filter((x) => x.type === 'SUBTITLE');
    expect(said().join()).not.toMatch(/error/);
    expect(titles.map((x) => x.text)).toEqual(['Where is it?']);
  });

  it('lights the world with the picture of a place, in one step', async () => {
    const before = s.doc.getWorld().environment;
    await importMedia(file('quarry.hdr', place()));
    expect(said()).toEqual([
      'info: quarry.hdr lights the world, with the sun that is in it. Undo brings the light before back',
    ]);
    const image = s.doc.listImages()[0];
    expect(image).toMatchObject({ name: 'quarry', mime: 'image/vnd.radiance', width: 64, height: 32 });
    expect(s.doc.getWorld()).toMatchObject({ environment: 'IMAGE', environment_image: image.id });
    s.undo.undo();
    expect(s.doc.getWorld().environment).toBe(before);
    expect(s.doc.listImages()).toHaveLength(0);
    // an ordinary picture that is meant as one, and OpenEXR
    toasts.value = [];
    await importMedia(file('room.png', png()), { as: 'panorama' });
    expect(s.doc.getWorld().environment).toBe('IMAGE');
    const light = new Float32Array(64 * 32 * 3).fill(0.3).fill(4000, 1596, 1602);
    const channels = ['R', 'G', 'B'].map((name, offset) => ({
      name,
      type: 'HALF' as const,
      data: light,
      stride: 3,
      offset,
    }));
    await importMedia(file('bridge.exr', encodeOpenEXR({ width: 64, height: 32, channels })));
    expect(said().at(-1)).toMatch(/info: bridge\.exr lights the world, with the sun that is in it/);
    expect(s.doc.getImage(s.doc.getWorld().environment_image!)).toMatchObject({
      name: 'bridge',
      mime: 'image/vnd.radiance',
    });
    await importMedia(file('quarry.exr', 'v/1'));
    expect(said().at(-1)).toMatch(/error: quarry\.exr/);
  });

  it('makes a clip of a motion capture file', async () => {
    const take = `HIERARCHY
ROOT Hips
{
  OFFSET 0 0 0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
  End Site { OFFSET 0 10 0 }
}
MOTION
Frames: 2
Frame Time: 0.05
0 90 0 0 0 0
0 91 0 5 0 0
`;
    await importMedia(file('walk.bvh', take));
    expect(said().join()).toContain('walk.bvh is a clip of the project');
    expect(s.doc.listActions().map((a) => a.name)).toEqual(['walk']);
  });

  it('refuses with a sentence that says what to do, and writes nothing', async () => {
    const big = file('huge.png', png());
    Object.defineProperty(big, 'size', { value: 40 * 1024 * 1024 });
    const read = vi.spyOn(big, 'arrayBuffer');
    await importMedia(big);
    const first = said();
    toasts.value = [];
    expect(read).not.toHaveBeenCalled();
    await importMedia(file('a.woff2', 'wOF2'));
    await importMedia(file('walk.bvh', 'HIERARCHY'));
    await importMedia(file('notes.txt', 'Buy milk.'));
    await importMedia(file('empty.png', ''));
    await importMedia(file('a.zip', 'PK'));
    await importMedia(file('bad.mp3', 'no sound'));
    const all = [...first, ...said()];
    expect(all.every((x) => x.startsWith('error: '))).toBe(true);
    for (const [i, part] of [
      'huge.png has 40.0 MB; a picture may have 32 MB: save it smaller',
      '.ttf, .otf or .woff',
      'cut off',
      'INT. KITCHEN - DAY',
      'empty.png is empty',
      'is not a file the editor takes',
      'no sound this browser can read',
    ].entries())
      expect(all[i]).toContain(part);
    expect(s.undo.undoStack).toHaveLength(0);
  });

  it('brings an FBX file in with the pictures dropped beside it, and one that is a motion as a clip', async () => {
    mediaImport.load = () => import('../src/io/media');
    // (the picture first: it goes with the model that names it all the same)
    await importFiles([file('Wood.png', png()), file('crate.fbx', fbxCrate('maps\\wood.png'))]);
    expect(said()).toEqual(['info: Imported crate.fbx']);
    expect(s.doc.listObjects().some((o) => o.name === 'Crate')).toBe(true);
    expect(s.doc.listImages()).toHaveLength(1);
    expect(s.undo.undoStack).toHaveLength(1);
    const objects = s.doc.listObjects().length;
    const walk = fbxFigure(PLAIN_NAMES, ['Left', 'Right']).binary({ packed: true });
    await importFiles([file('Walk Forward.fbx', walk)]);
    expect(s.doc.listObjects()).toHaveLength(objects);
    expect(s.doc.listActions().map((a) => a.name)).toEqual(['Walk Forward']);
    expect(said().at(-1)).toContain('Walk Forward.fbx is a clip of the project');
    // with a figure in it, it comes whole
    const figure = fbxFigure(PLAIN_NAMES, ['Left', 'Right'], { mesh: true }).binary();
    await importFiles([file('dancer.fbx', figure)]);
    expect(s.doc.listObjects()).toHaveLength(objects + 2);
  });

  it('keeps the skeleton of a figure where films are made, and says who makes an actor of it', async () => {
    const { doc } = foreignFigure({ preset: 'pip', units: 1, shapes: {} }).there;
    const ana = file('Ana.vrm', new Uint8Array(exportScene(doc, 'glb').data));
    // the desk of a host: it stands as it was stored
    await importFiles([ana]);
    expect(s.doc.listObjects().length).toBeGreaterThan(0);
    expect(modelFigures(s.doc)).toHaveLength(0);
    expect(said().at(-1)).toBe('info: Imported Ana.vrm');
    mediaImport.load = () => import('../src/io/media');
    await importFiles([ana]);
    const [figure] = modelFigures(s.doc);
    expect(figure.lacks).toEqual([]);
    expect(said().at(-1)).toBe(`info: Imported Ana.vrm: the Creator makes an actor of '${figure.name}'`);
    expect(s.undo.undoStack).toHaveLength(2);
  }, 60_000);

  it('goes the way of models where the page has it, and is refused where it has not (the desk)', async () => {
    await importFiles([file('wall.png', png())]);
    expect(s.doc.listImages()).toHaveLength(0);
    expect(said()[0]).toMatch(/^error/);
    mediaImport.load = () => import('../src/io/media');
    await importFiles([file('wall.png', png())]);
    expect(s.doc.listImages()).toHaveLength(1);
  });
});

describe('the media browser', () => {
  const card = (name: string) => document.querySelector<HTMLElement>(`[data-name="${name}"]`)!;

  it('offers the picture of a place for the light of the world only', async () => {
    runOperator(s, registry, 'texture.image_import', {
      data_base64: base64Encode(place()),
      name: 'Quarry',
    });
    await importMedia(file('wall.png', png()));
    render(<MediaBrowser s={s} />);
    const buttons = (name: string) =>
      [...card(name).querySelectorAll('.media-actions button')].map((b) => b.getAttribute('data-testid'));
    expect(buttons('Quarry')).toEqual(['media-to-world', 'media-remove']);
    expect(buttons('wall')).toEqual(['media-to-film', 'media-to-surface', 'media-remove']);
    expect(card('Quarry').querySelector('canvas')).not.toBeNull();
    fireEvent.click(card('Quarry').querySelector('[data-testid=media-to-world]')!);
    expect(s.doc.getWorld().environment_image).toBe(s.doc.listImages().find((x) => x.name === 'Quarry')!.id);
    await waitFor(() => expect(card('Quarry').textContent).toContain('The world'));
  });

  it('shows what the project carries, renames, lays into the film and takes out what nothing uses', async () => {
    URL.createObjectURL ??= () => 'blob:x';
    await importMedia(file('wall.png', png(10)));
    await importMedia(file('card.png', png(20)));
    await importMedia(file('bell.wav', wav()));
    await importMedia(file('tiny.ttf', tinyFont('TTF')));
    render(<MediaBrowser s={s} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(card('bell').textContent).toContain('0.1 s');
    expect(card('wall').textContent).toContain('2 × 2');
    expect(card('wall').textContent).toContain('Not used');

    fireEvent.click(card('wall').querySelector('[data-testid=media-rename]')!);
    const name = await screen.findByTestId('media-name');
    fireEvent.input(name, { target: { value: 'Brick' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    await waitFor(() => expect(s.doc.listImages().map((x) => x.name)).toContain('Brick'));

    fireEvent.click(card('card').querySelector('[data-testid=media-to-film]')!);
    await waitFor(() => expect(card('card').textContent).toMatch(/Strip /));
    expect(card('card').querySelector<HTMLButtonElement>('[data-testid=media-remove]')!.disabled).toBe(true);

    fireEvent.click(card('Brick').querySelector('[data-testid=media-to-surface]')!);
    expect(operatorWindow.value).toMatchObject({ id: 'texture.assign' });

    fireEvent.click(screen.getByTestId('media-kind-sounds'));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    fireEvent.click(screen.getByTestId('media-kind-all'));
    fireEvent.input(screen.getByTestId('media-search'), { target: { value: 'tin' } });
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    fireEvent.input(screen.getByTestId('media-search'), { target: { value: '' } });

    await act(() => void fireEvent.click(screen.getByTestId('media-remove-unused')));
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    expect(s.doc.listImages().map((x) => x.name)).toEqual(['card']);
    await act(() => void s.undo.undo());
    expect(s.doc.listImages()).toHaveLength(2);
  });
});
