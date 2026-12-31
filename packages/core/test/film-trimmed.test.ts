import { describe, expect, it } from 'vitest';
import {
  createExportRenderDocument,
  createMesh,
  evaluateScene,
  getShots,
  ROOT_COLLECTION_ID,
  setShots,
  shotPictureKey,
  type SceneDoc,
  type SeenInShot,
  type Vec3,
} from '../src';
import { yardFilm, type Yard } from './film-yard-fixture';

/*
 * Plants before the lens (docs/film-editing.md): what a set scatters is left out of a shot where it stands before the
 * face or the breast of those the shot is of, or round the lens.
 */

const SCRIPT = 'EXT. YARD - DAY\n\nANNA stands in the reeds.\n\nANNA\nIs anybody there?\n';

interface Reeds extends Yard {
  /** Scatters copies of a thing with their feet at points; answers the emitter. */
  scatter: (name: string, points: Vec3[], size: Vec3, more?: object) => string;
  shot: string;
}

/** Anna at the middle of the yard, looking to −Y, and the first shot of the scene. */
function reeds(): Reeds {
  const y = yardFilm(SCRIPT);
  y.actor('Anna', 'woman');
  y.ok('film.stage', { scene: '1', places: [{ who: 'Anna', at: [0, 0, 0], facing: 0 }] });
  y.ok('film.shots_from_script', {});
  const { doc } = y;
  const scatter = (name: string, points: Vec3[], size: Vec3, more: object = {}): string => {
    const source = y.box(`${name} Source`, [0, 0, 0], [1, 1, 1]);
    const mesh = createMesh({ ...doc.getMesh(doc.getObject(source)!.data!)! });
    // it stands on its foot
    mesh.positions = mesh.positions.map((v, i) => (i % 3 === 2 ? (v + 0.5) * size[2] : v * size[i % 3]));
    doc.updateObject(source, { data: doc.addMesh(name, mesh), hide_render: true, hide_viewport: true });
    const data = doc.addMesh(`${name} Points`, createMesh({ positions: points.flat() }));
    return doc.addObject({
      type: 'MESH',
      name,
      data,
      collection: y.yard,
      particle_systems: [
        {
          id: 'scatter',
          name: 'Scatter',
          show_viewport: true,
          show_render: true,
          settings: {
            count: points.length,
            emit_from: 'VERT',
            distribution: 'JITTERED',
            instance_type: 'OBJECT',
            instance_object: source,
            particle_size: 1,
            rotation_mode: 'GLOBAL_Z',
          },
        },
      ],
      ...more,
    });
  };
  return { ...y, scatter, shot: getShots(doc)[0].name };
}

const shotOf = (doc: SceneDoc, name: string) => getShots(doc).find((s) => s.name === name)!;
/** Where the copies stand that a shot shows, by their feet. */
function standing(doc: SceneDoc, name: string, frame = shotOf(doc, name).frame_start): string[] {
  const ev = evaluateScene(doc, frame, { noPhysics: true, forRender: true, shot: shotOf(doc, name).id });
  return ev.instances.map((i) => [12, 13].map((k) => +i.matrix[k].toFixed(2)).join(' ')).sort();
}
const anna = (r: { start: SeenInShot[] }): SeenInShot => r.start.find((x) => x.name === 'Anna')!;

const BEFORE: Vec3 = [0.05, -1, 0];
const ASIDE: Vec3 = [1.6, -1, 0];
const BEHIND: Vec3 = [0.1, 1.2, 0];

describe('plants before the lens', () => {
  it('are left out of the shot, those beside and behind stay', () => {
    const y = reeds();
    y.scatter('Reeds', [BEFORE, ASIDE, BEHIND], [0.3, 0.3, 1.8]);
    const r = y.ok('film.camera', { shot: y.shot, who: 'Anna', framing: 'medium', lens_mm: 50, move: null });
    expect(anna(r).hidden_by).toBeUndefined();
    expect(standing(y.doc, y.shot)).toEqual(['0.1 1.2', '1.6 -1']);
    // the set itself keeps them, for whoever walks there and for all other shots
    expect(evaluateScene(y.doc, 1, { noPhysics: true }).instances).toHaveLength(3);
    // from her other side it is the one behind her that is in the way
    y.ok('film.camera', { shot: y.shot, who: 'Anna', framing: 'medium', side_deg: 180, move: null });
    expect(standing(y.doc, y.shot)).toEqual(['0.05 -1', '1.6 -1']);
  });

  it('stay when they are lower than what is to be seen', () => {
    const y = reeds();
    y.scatter('Grass', [BEFORE], [0.4, 0.4, 0.5]);
    y.ok('film.camera', { shot: y.shot, who: 'Anna', framing: 'medium', height: 1.4, move: null });
    expect(standing(y.doc, y.shot)).toHaveLength(1);
    // from down there it is before her
    y.ok('film.camera', { shot: y.shot, who: 'Anna', distance: 1.4, height: 0.25, look: 'Anna', move: null });
    expect(standing(y.doc, y.shot)).toHaveLength(0);
  });

  it('go where the lens stands in them, also when nobody is in the picture', () => {
    const y = reeds();
    y.scatter('Reeds', [[4, -4, 0], ASIDE], [0.6, 0.6, 1.6]);
    y.ok('film.camera', { shot: y.shot, at: [4.1, -4.1, 1.2], look: [9, -9, 1.2], move: null });
    setShots(
      y.doc,
      getShots(y.doc).map((s) => ({ ...s, subjects: [] })),
    );
    expect(standing(y.doc, y.shot)).toEqual(['1.6 -1']);
  });

  it('do not count as what covers the picture, nor as what the lens stands in', () => {
    const y = reeds();
    const o = { shot: y.shot, at: [0, -3, 1.4], look: 'Anna', lens_mm: 50, move: null };
    const faults = () => {
      y.reports.length = 0;
      y.ok('film.camera', o);
      return y.reports.filter((r) => /before the lens|camera stands in/.test(r));
    };
    // a stem all but before the whole lens, and one it stands in
    y.scatter('Reeds', [[0, -2.5, 0]], [0.45, 0.1, 2]);
    expect(faults()).toEqual([]);
    y.scatter('More Reeds', [[0, -3, 0]], [0.3, 0.3, 2]);
    expect(faults()).toEqual([]);
    expect(standing(y.doc, y.shot)).toEqual([]);
    // a post of the same size stays, and is told of
    y.box('Post', [0, -2.5, 1], [0.45, 0.1, 2]);
    expect(faults()).toHaveLength(1);
  });

  it('are the same at every frame of a shot whose camera goes along them', () => {
    const y = reeds();
    // a hedge she is seen past: 0.25 m from stem to stem
    const hedge = Array.from({ length: 25 }, (_, i): Vec3 => [-3 + i * 0.25, -1.2, 0]);
    y.scatter('Hedge', hedge, [0.2, 0.2, 1.8]);
    const o = { shot: y.shot, who: 'Anna', distance: 3, lens_mm: 35 };
    y.ok('film.camera', { ...o, move: null });
    const still = standing(y.doc, y.shot);
    y.ok('film.camera', { ...o, move: 'dolly_left', amount: 1 });
    const s = shotOf(y.doc, y.shot);
    const all = [0, 0.3, 0.5, 0.77, 1].map((t) =>
      standing(y.doc, y.shot, Math.round(s.frame_start + t * (s.frame_end - s.frame_start))),
    );
    for (const at of all) expect(at).toEqual(all[0]);
    expect(all[0].length).toBeLessThan(still.length);
    expect(all[0].length).toBeGreaterThan(10);
  });

  it('do not come and go with the wind', () => {
    const y = reeds();
    const field = Array.from({ length: 60 }, (_, i): Vec3 => [-1.5 + (i % 12) * 0.27, -2 + 0.3 * (i % 5), 0]);
    y.scatter('Reeds', field, [0.2, 0.2, 1.6], { custom_props: { sway: 0.4 } });
    y.ok('film.camera', { shot: y.shot, who: 'Anna', distance: 3.5, lens_mm: 50, move: null });
    const s = shotOf(y.doc, y.shot);
    const first = standing(y.doc, y.shot);
    expect(first.length).toBeLessThan(60);
    for (let f = s.frame_start; f <= s.frame_end; f += 7) expect(standing(y.doc, y.shot, f)).toEqual(first);
  });

  it('trees, single things and what is scattered outside of the sets are left as they are', () => {
    const y = reeds();
    const camera = { shot: y.shot, who: 'Anna', framing: 'medium', lens_mm: 50, move: null };
    const trees = y.scatter('Trees', [BEFORE], [0.3, 0.3, 6]);
    expect(anna(y.ok('film.camera', camera)).hidden_by).toBe('Trees');
    expect(standing(y.doc, y.shot)).toHaveLength(1);
    y.doc.removeObject(trees);
    y.scatter('Confetti', [BEFORE], [0.3, 0.3, 1.8], { collection: ROOT_COLLECTION_ID });
    y.ok('film.camera', camera);
    expect(standing(y.doc, y.shot)).toHaveLength(1);
    y.box('Post', [BEFORE[0], BEFORE[1], 0.9], [0.3, 0.3, 1.8]);
    expect(anna(y.ok('film.camera', camera)).hidden_by).toBe('Post');
  });

  it('stay in a shot that is meant to look through them', () => {
    const y = reeds();
    y.scatter('Reeds', [BEFORE], [0.3, 0.3, 1.8]);
    const camera = { shot: y.shot, who: 'Anna', framing: 'medium', lens_mm: 50, move: null };
    y.ok('film.camera', camera);
    const { frame_start } = shotOf(y.doc, y.shot);
    const key = (): string =>
      shotPictureKey(createExportRenderDocument(y.doc), shotOf(y.doc, y.shot), frame_start, {
        width: 64,
        height: 36,
      }).key;
    const trimmed = key();
    expect(y.ok('film.shot', { shot: y.shot, through_plants: true }).shots[0].through_plants).toBe(true);
    expect(standing(y.doc, y.shot)).toHaveLength(1);
    expect(anna(y.ok('film.camera', camera)).hidden_by).toBe('Reeds');
    expect(key()).not.toBe(trimmed);
    y.ok('film.shot', { shot: y.shot, through_plants: false });
    expect(standing(y.doc, y.shot)).toHaveLength(0);
    expect(key()).toBe(trimmed);
  });
});
