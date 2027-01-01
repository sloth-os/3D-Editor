import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import {
  correctionMask,
  createExportRenderDocument,
  filmOfLight,
  finalLook,
  getShots,
  placeCorrections,
  renderShotPicture,
  setShots,
  type LookCorrection,
} from '@3d-editor/core';
import { session as sessionSignal } from '../src/app/store';
import { runResult } from '../src/editor/editor';
import { serveFrames } from '../src/film/frames/engine';
import { lightStore, packLight, unpackLight } from '../src/film/frames/light-store';
import type { Picture } from '../src/film/frames/protocol';
import type { Answer } from '../src/playback/doc-thread';
import type { ProjectSession } from '../src/project/session';
import {
  areaOf,
  dragged,
  freeName,
  keysAt,
  middleDepth,
  newCorrections,
  withArea,
  withValues,
} from '../src/stage/look/correction-edit';
import { CorrectionArea } from '../src/stage/look/CorrectionArea';
import { LookPanel } from '../src/stage/look/LookPanel';
import { finished, lookAt, reddened, type ShotLightPicture } from '../src/stage/look/shown-shot';
import { filmSession } from './film-session';

/*
 * Corrections of a part of the picture in the Look panel (docs/film-interface.md, "Look"): what the panel
 * shows is what the film's pictures have, and a change is one operator and one undo step.
 */

let s: ProjectSession;
const SIZE = { width: 64, height: 36 };
const steps = () => s.undo.undoStack.length;
const op = (id: string, p: Record<string, unknown>) => {
  const r = runResult(id, p);
  if (!r?.ok) throw new Error(`${id}: ${JSON.stringify(r)}`);
};
const shot = () => getShots(s.doc)[0];
const mine = (): LookCorrection[] => finalLook(s.doc, shot().id).corrections ?? [];

beforeEach(() => {
  s = filmSession();
  sessionSignal.value = s;
  const camera = s.doc.getScene().camera!;
  setShots(s.doc, [{ id: 'AAAAAAAAAAAAAAAA', name: '1-010', camera, frame_start: 1, frame_end: 21 }]);
  s.doc.updateShotFilm('AAAAAAAAAAAAAAAA', { scene: '1' });
  s.doc.updateRender({ resolution_x: 1280, resolution_y: 720 });
});
afterEach(() => {
  cleanup();
  sessionSignal.value = null;
});

/** The light of the shot as a frame worker hands it over. */
async function lightOf(): Promise<ShotLightPicture> {
  const answers: Answer[] = [];
  const serve = serveFrames((a) => answers.push(a));
  await serve({
    id: 1,
    type: 'doc',
    doc: { kind: 'full', key: 'a', update: Y.encodeStateAsUpdate(s.doc.ydoc) },
  } as never);
  const place = { id: shot().id, name: '1-010', camera: shot().camera!, frame: 11, scene: '1' };
  await serve({
    id: 2,
    type: 'picture',
    wish: {
      frame: 0,
      ...SIZE,
      quality: 'draft',
      light: { shot: place.id, camera: place.camera, frame: place.frame },
    },
  });
  const a = answers[1] as Answer & { ok: boolean; result: Picture; error?: string };
  if (!a.ok) throw new Error(a.error);
  const light = a.result.light!;
  return { place, ...SIZE, light, film: filmOfLight(light, new Float32Array(64 * 36 * 4)) };
}

describe('the picture of the panel', () => {
  it('shows corrections as the film does, and in red where one is', async () => {
    const light = await lightOf();
    const before = finished(s.doc, light, lookAt(s.doc, light.place, null));
    op('look.correction_set', { id: '1-010', name: 'Cube', who: 'Cube', exposure: 1, measure: false });
    const look = lookAt(s.doc, light.place, null);
    const data = finished(s.doc, light, look);
    expect(data).not.toEqual(before);
    const entry = createExportRenderDocument(s.doc);
    const film = renderShotPicture(entry, shot(), 11, { ...SIZE, quality: 'draft', plain: true });
    expect(data).toEqual(new Uint8ClampedArray(film.data));
    const red = data.slice();
    reddened(s.doc, light, look, 'Cube', red);
    const [c] = placeCorrections(s.doc, look, light.place, 11, 64 / 36);
    const mask = correctionMask(c, light.film.slice(), light.light, { exposure: 1, view: 'STANDARD' });
    const at = mask.findIndex((v) => v === 1);
    const out = mask.findIndex((v) => v === 0);
    expect(red[at * 4] - red[at * 4 + 1]).toBeGreaterThan(data[at * 4] - data[at * 4 + 1] + 50);
    expect(red.slice(out * 4, out * 4 + 4)).toEqual(data.slice(out * 4, out * 4 + 4));
    expect(middleDepth(light)).toBeGreaterThan(1);
  });
});

describe('the light the preview keeps', () => {
  it('is packed without a loss, and found again by another look but not by another scene', async () => {
    const bytes = new Map<string, Uint8Array>();
    const asked: string[] = [];
    const store = lightStore({
      get: async (k) => (asked.push(bytes.has(k) ? 'found' : 'missing'), bytes.get(k) ?? null),
      put: async (k, v) => void bytes.set(k, v),
    });
    /** The first frame of the film, drawn by a worker of its own with the store. */
    const drawn = async (kept: typeof store | null) => {
      const answers: Answer[] = [];
      const serve = serveFrames((a) => answers.push(a), kept);
      const update = Y.encodeStateAsUpdate(s.doc.ydoc);
      await serve({ id: 1, type: 'doc', doc: { kind: 'full', key: 'a', update } } as never);
      await serve({ id: 2, type: 'picture', wish: { frame: 0, ...SIZE, quality: 'draft' } });
      const a = answers[1] as Answer & { ok: boolean; result: Picture; error?: string };
      if (!a.ok) throw new Error(a.error);
      return a.result.data!;
    };
    const first = await drawn(store);
    await waitFor(() => expect(bytes.size).toBe(1));
    expect(first).toEqual(await drawn(null));
    op('look.correction_set', { id: '1-010', name: 'Cube', who: 'Cube', exposure: 1, measure: false });
    op('look.set', { contrast: 1.3 });
    const graded = await drawn(store);
    expect(asked).toEqual(['missing', 'found']);
    expect(graded).not.toEqual(first);
    expect(graded).toEqual(await drawn(null));
    const cube = s.doc.resolveObject('Cube')!;
    s.doc.updateObject(cube.id, { location: [0.5, 0, 0] });
    await drawn(store);
    expect(asked.at(-1)).toBe('missing');
    const [one] = bytes.values();
    const light = await unpackLight(one);
    expect(await packLight(light)).toEqual(one);
    // what cannot be read is drawn again
    const broken = lightStore({
      get: async () => new Uint8Array([0, 0, 0, 9, 1]),
      put: async () => undefined,
    });
    expect(await broken.get('x')).toBeNull();
  });
});

describe('the changes of a hand', () => {
  it('are seen as the operator writes them', () => {
    op('look.correction_set', { id: '1-010', name: 'Area', shape: { follow: 'Cube' }, measure: false });
    const place = { id: shot().id, camera: shot().camera!, frame: 5 };
    const aspect = 16 / 9;
    const at = areaOf(s.doc, mine()[0], place, aspect)!;
    const to = dragged(at, 0.1, -0.05, false);
    expect(to.x).toBeCloseTo(at.x + 0.1, 3);
    const shown = areaOf(s.doc, withArea(mine(), 'Area', 5, to)[0], place, aspect)!;
    op('look.correction_set', {
      id: '1-010',
      name: 'Area',
      frame: 5,
      shape: { x: to.x, y: to.y, width: to.width, height: to.height },
      measure: false,
    });
    const written = areaOf(s.doc, mine()[0], place, aspect)!;
    for (const k of ['x', 'y', 'width', 'height'] as const) expect(written[k]).toBeCloseTo(shown[k], 2);
    expect(mine()[0].where.shape!.follow).toBeTruthy();
    expect(keysAt(mine()[0], 5)).toEqual({ count: 1, here: true });
    // one stays large enough to be held
    expect(dragged(at, -3, -3, true)).toMatchObject({ width: 0.03, height: 0.03 });
    const [c] = withValues(mine(), 'Area', { adjust: { exposure: 2 } });
    expect(c.adjust).toEqual({ exposure: 2 });
  });

  it('have names of their own and begin with what is there', () => {
    const list = [{ name: 'Area' }, { name: 'Area 2' }] as LookCorrection[];
    expect(freeName(list, 'Area')).toBe('Area 3');
    expect(freeName(list, 'Far')).toBe('Far');
    const cube = s.doc.resolveObject('Cube')!.id;
    expect(newCorrections(s.doc, cube, null).map((c) => c.value)).toEqual(['area', 'thing', 'far', 'colour']);
  });
});

describe('the area over the picture', () => {
  it('moves with the arrows, and grows with Shift', () => {
    const seen: unknown[] = [];
    const area = { kind: 'ELLIPSE', x: 0.5, y: 0.5, width: 0.4, height: 0.4, angle: 0 } as const;
    render(
      <CorrectionArea name="Face" area={area} aspect={2} onChange={(a, final) => seen.push([a, final])} />,
    );
    const g = screen.getByTestId('look-area');
    fireEvent.keyDown(g, { key: 'ArrowRight' });
    fireEvent.keyDown(g, { key: 'ArrowDown', shiftKey: true });
    fireEvent.keyDown(g, { key: 'a' });
    expect(seen).toEqual([
      [expect.objectContaining({ x: 0.51, width: 0.4 }), true],
      [expect.objectContaining({ x: 0.5, height: 0.42 }), true],
    ]);
  });
});

describe('the list of corrections', () => {
  it('adds, switches, turns round and removes one, each in one undo step', async () => {
    render(<LookPanel s={s} />);
    const from = steps();
    fireEvent.change(screen.getByTestId('look-correction-add'), { target: { value: 'area' } });
    await waitFor(() => expect(screen.getAllByTestId('look-correction')).toHaveLength(1));
    expect(steps()).toBe(from + 1);
    expect(mine()[0]).toMatchObject({ name: 'Area', amount: 1, where: { shape: { kind: 'ELLIPSE' } } });
    // what was added is open to be worked on, with red over the picture
    expect(screen.getByTestId('look-correction-mask').className).toContain('on');
    fireEvent.click(screen.getByTestId('look-correction-not-shape'));
    expect(mine()[0].where.not).toEqual(['shape']);
    fireEvent.click(screen.getByTestId('look-correction-not-shape'));
    expect(mine()[0].where.not).toBeUndefined();
    fireEvent.click(screen.getByTestId('look-correction-on-Area'));
    expect(mine()[0].amount).toBe(0);
    expect(steps()).toBe(from + 4);
    fireEvent.change(screen.getByTestId('look-correction-kind'), { target: { value: 'RECTANGLE' } });
    expect(mine()[0].where.shape!.kind).toBe('RECTANGLE');
    fireEvent.click(screen.getByLabelText('Remove Area'));
    expect(mine()).toEqual([]);
    await waitFor(() => expect(screen.queryByTestId('look-correction')).toBeNull());
  });

  it('says which are of the scene or the film, and changes them for the shot alone', async () => {
    op('look.correction_set', { target: 'film', name: 'Far', depth: { from: 5 }, exposure: -1 });
    render(<LookPanel s={s} />);
    const row = screen.getByTestId('look-correction');
    expect(row.textContent).toContain('Above');
    fireEvent.click(screen.getByTestId('look-correction-on-Far'));
    expect(mine()).toEqual([expect.objectContaining({ name: 'Far', amount: 0 })]);
    expect(s.doc.getFilm().look.corrections![0].amount).toBe(1);
    await waitFor(() => expect(screen.getByLabelText('Remove Far')).toBeTruthy());
  });
});
