import { beforeAll, describe, expect, it } from 'vitest';
import { curveValue, exportScene, filmBreakdown, heardLines, type FilmFinding, type SceneDoc } from '../src';
import { characterParts } from '../src/character/parts';
import { importGLTF } from '../src/io/gltf-import';
import { yardFilm, type Yard } from './film-yard-fixture';
import { foreignFigure, type ForeignOptions } from './model-fixture';

/* A figure from another program in a role of a film: staged, played and heard like the film's own people. */

const SCRIPT =
  'EXT. YARD - DAY\n\nANNA (9) sits on the bench.\n\nBEN walks to the bench.\n\n' +
  'BEN\nWhat are you looking at, my dear?\n\n' +
  'ANNA\nThe light! It is gone.\n\n' +
  'Anna gets up and walks to the gate.\n';

/** The yard with Anna from a glTF file. */
function filmed(o: ForeignOptions = {}): { y: Yard; doc: SceneDoc; anna: string } {
  const file = exportScene(foreignFigure(o).there.doc, 'glb', {});
  const y = yardFilm(SCRIPT);
  const { doc } = y;
  y.box('Bench', [0, 3, 0.225], [2, 0.5, 0.45]);
  y.box('Gate', [6, 3, 0.6], [1.4, 0.1, 1.2]);
  y.mark('Middle', [0, 0, 0]);
  const { objects } = importGLTF(doc, file.data, { rigs: true });
  const rig = objects.find((id) => doc.getObject(id)!.type === 'ARMATURE')!;
  y.ok('character.from_model', { model: rig, name: 'Anna', location: [2, -2, 0], facing_deg: 0 });
  y.ok('character.create', { preset: 'ben', name: 'Ben' });
  y.ok('film.script_breakdown', { apply: true });
  y.ok('film.shots_from_script', {});
  y.ok('sound.speak_script', {});
  y.ok('film.perform', {});
  return { y, doc, anna: y.id('Anna') };
}

describe('a figure from another program in a role', () => {
  let f: ReturnType<typeof filmed>;
  beforeAll(() => {
    f = filmed();
  });

  it('is the role that has its name', () => {
    const role = f.doc.getFilm().cast.find((r) => r.name === 'ANNA')!;
    expect(role.actor).toBe(f.anna);
  });

  it('sits, gets up and walks', () => {
    const own = f.doc.listFCurves(f.anna).map((c) => c.path);
    expect(own).toContain('location');
    expect(own.some((p) => p.includes('thigh.L'))).toBe(true);
    const hips = f.doc
      .listFCurves(f.anna)
      .find((c) => c.path === 'pose.bones["hips"].location' && c.index === 1);
    const z = Array.from({ length: 400 }, (_, i) => curveValue(hips!, i + 1)!);
    expect(Math.max(...z) - Math.min(...z)).toBeGreaterThan(0.1);
  });

  it('moves its mouth to what it says', () => {
    const [scene] = filmBreakdown(f.doc).scenes;
    const line = scene.lines.findIndex((l) => l.speaker === 'ANNA');
    const { from, to } = heardLines(f.doc, scene).get(line)!;
    const jaw = f.doc.listFCurves(f.anna).find((c) => /\["jaw"\]\.rotation/.test(c.path) && c.index === 0)!;
    const head = f.doc.getObject(characterParts(f.doc, f.anna).get('Head')!)!.data!;
    const lips = f.doc.listFCurves(head).filter((c) => /^shape_keys\["mouth/.test(c.path));
    expect(lips.length).toBeGreaterThan(2);
    const range = (c: (typeof lips)[number], a: number, b: number) => {
      const at = Array.from({ length: b - a }, (_, i) => curveValue(c, a + i)!);
      return Math.max(...at) - Math.min(...at);
    };
    expect(range(jaw, from, to)).toBeGreaterThan(0.05);
    expect(Math.max(...lips.map((c) => range(c, from, to)))).toBeGreaterThan(0.1);
  });

  it('leaves the film check nothing to say about it', () => {
    const { findings } = f.y.ok('film.check', {}) as { findings: FilmFinding[] };
    const serious = findings.filter((i) => i.severity === 'error' || i.code === 'acting_fault');
    expect(serious.map((i) => i.message)).toEqual([]);
  });

  it('plays without a face as well', () => {
    const plain = filmed({ shapes: {} });
    expect(plain.doc.listFCurves(plain.anna).length).toBeGreaterThan(20);
    const channels = plain.doc.listFCurves(plain.anna).map((c) => c.path);
    expect(channels.some((p) => p.includes('"jaw"'))).toBe(false);
  });
});
