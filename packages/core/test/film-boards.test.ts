import { describe, expect, it } from 'vitest';
import {
  BOARD_HEIGHT,
  createExportRenderDocument,
  decodePNG,
  drawSketch,
  filmBreakdown,
  getShots,
  plannedSketch,
  renderFilmFrame,
  type SceneDoc,
  type SketchItem,
} from '../src/index';
import { filmEditor, undoManager } from './film-script-fixture';

const SCRIPT = `EXT. STREET - NIGHT

ANNA (9) stands under a lamp. BEN (10) runs to Anna.

BEN
Wait for me!

INT. SHOP - DAY

Anna and Ben sit on the counter.
`;

function planned() {
  const e = filmEditor();
  e.ok('film.script_set', { text: SCRIPT });
  e.ok('film.script_breakdown', { apply: true });
  e.ok('film.shots_from_script', { cameras: 'NONE' });
  return e;
}

const itemsOf = (doc: SceneDoc, k: (text: string) => boolean): SketchItem[] => {
  const shot = getShots(doc).find((s) => k(doc.getShotFilm(s.id).plan?.text ?? ''))!;
  const film = doc.getShotFilm(shot.id);
  const scene = filmBreakdown(doc).scenes.find((s) => s.number === film.scene)!;
  return plannedSketch({ shot, film, scene });
};
const figures = (items: SketchItem[]) =>
  items.flatMap((x) => (x.kind === 'FIGURE' ? [`${x.name} ${x.pose} ${x.facing}`] : []));

const darkest = (d: Uint8ClampedArray): number => {
  let m = 255;
  for (let i = 0; i < d.length; i += 4) if (d[i] < m) m = d[i];
  return m;
};

describe('a sketch from data', () => {
  it('draws the same bytes from the same data, and people where they stand', () => {
    const item: SketchItem = {
      ...{ kind: 'FIGURE', at: [0.25, 0.9], height: 0.7, pose: 'stand', facing: 'front', name: '', tone: 0 },
    };
    const a = drawSketch([item], 320, 180);
    expect(drawSketch([item], 320, 180).data).toEqual(a.data);
    const dark = (x0: number, x1: number) => {
      let n = 0;
      for (let y = 0; y < 180; y++) for (let x = x0; x < x1; x++) if (a.data[(y * 320 + x) * 4] < 100) n++;
      return n;
    };
    expect(dark(40, 120)).toBeGreaterThan(200);
    expect(dark(140, 320)).toBe(0);
  });

  it('gives a pose only to whom the sentence is about', () => {
    const { doc } = planned();
    expect(figures(itemsOf(doc, (t) => /runs/.test(t)))).toEqual(
      expect.arrayContaining([expect.stringMatching(/^ANNA stand/), expect.stringMatching(/^BEN run/)]),
    );
    const sitting = figures(itemsOf(doc, (t) => /sit on/.test(t)));
    expect(sitting.length).toBeGreaterThan(0);
  });
});

describe('film.board', () => {
  it('draws every shot of a script that has no camera, in one step', () => {
    const e = planned();
    const undo = undoManager(e.doc);
    const r = e.ok('film.board');
    const shots = getShots(e.doc);
    expect(r.shots).toHaveLength(shots.length);
    expect(r.size).toEqual([960, BOARD_HEIGHT]);
    const entry = createExportRenderDocument(e.doc);
    const seen = renderFilmFrame(entry, 10, { width: 320, height: 180 });
    // the panel, not the dark slate of a shot nobody has drawn
    expect(seen.data[0]).toBeGreaterThan(100);
    expect(e.no('film.board')).toMatch(/Every shot has a camera or a panel/);
    undo.undo();
    expect(shots.every((s) => !e.doc.getShotFilm(s.id).board)).toBe(true);
    expect(e.doc.listImages()).toHaveLength(0);
  });

  it('takes a drawing and an image, and leaves no old panels behind', () => {
    const e = planned();
    const [a, b] = getShots(e.doc);
    e.ok('film.board', { shot: a.name });
    e.ok('film.board', {
      shot: a.name,
      draw: [
        { kind: 'TONE', area: [0, 0, 1, 1], tone: 0.4 },
        { kind: 'FIGURE', at: [0.5, 1.4], height: 1.3, pose: 'wave', name: 'Anna' },
        { kind: 'ARROW', from: [0.1, 0.5], to: [0.3, 0.5] },
        {
          kind: 'LINE',
          points: [
            [0, 0.8],
            [1, 0.8],
          ],
        },
        { kind: 'TEXT', at: [0.1, 0.1], text: 'Night' },
      ],
    });
    expect(e.doc.listImages()).toHaveLength(1);
    const id = e.doc.getShotFilm(a.id).board!;
    expect(darkest(Uint8ClampedArray.from(decodePNG(e.doc.getImageBytes(id)!).data))).toBeLessThan(60);
    e.ok('film.board', { shot: b.name, image: `Board ${a.name}` });
    expect(e.doc.getShotFilm(b.id).board).toBe(id);
    e.ok('film.board', { shot: a.name, image: null });
    expect(e.doc.getShotFilm(a.id).board).toBeNull();
    // still shown by the other shot
    expect(e.doc.getImage(id)).not.toBeNull();
  });

  it('keeps what a camera sees as a drawing', () => {
    const e = filmEditor();
    e.ok('mesh.primitive_cube_add', { size: 2 });
    e.ok('desk.shot_add', { name: '010', frame_start: 1, frame_end: 24, framing: 'wide', solve: true });
    e.ok('film.board', { shot: '010', from_view: true });
    const id = e.doc.getShotFilm(getShots(e.doc)[0].id).board!;
    const { data } = decodePNG(e.doc.getImageBytes(id)!);
    expect(darkest(Uint8ClampedArray.from(data))).toBeLessThan(110);
  });

  it('says what to do instead', () => {
    const e = planned();
    const { name } = getShots(e.doc)[0];
    expect(e.no('film.board', { shot: name, from_view: true })).toMatch(/no camera to look through/);
    expect(e.no('film.board', { shot: name, image: 'nothing' })).toMatch(/texture.image_import/);
    expect(e.no('film.board', { shot: name, image: null, from_view: true })).toMatch(/one of/);
    expect(filmEditor().no('film.board')).toMatch(/no shots yet/);
  });
});
