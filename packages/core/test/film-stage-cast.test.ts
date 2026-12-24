import { describe, expect, it } from 'vitest';
import { DeskScene, checkShots, evaluateScene, getShots, projectPoint } from '../src';
import { apart, yardFilm, type Yard } from './film-yard-fixture';

/*
 * The characters of a film (character.create) on the marks of a set and before its cameras: a body in one
 * piece with clothes, whose pose is worked out from its own proportions, not from a figure of the desk.
 */

const SCRIPT = `EXT. YARD - DAY

AMARA (30) waits at the gate. JUN (8) sits on the bench.

AMARA
There you are.

JUN
I was here all the time.

EXT. YARD - NIGHT

Jun stands alone at the gate.
`;

function cast(): Yard & { amara: string; jun: string } {
  const y = yardFilm(SCRIPT, ['1', '2']);
  y.mark('Gate', [-1.2, 0, 0], 90);
  y.box('Bench', [1.2, 0.2, 0.2], [1.2, 0.4, 0.4]);
  y.mark('Bench seat', [1.2, 0.1, 0.4], -40);
  const make = (name: string, preset: string) => {
    y.ok('character.create', { preset, name, location: [8, 8, 0] });
    return y.id(name);
  };
  return { ...y, amara: make('Amara', 'amara'), jun: make('Jun', 'jun') };
}

describe('film characters on the marks of a set', () => {
  it('stand, sit and are put away like the figures of the desk', () => {
    const { doc, ok, amara, jun } = cast();
    ok('film.shots_from_script', { cameras: 'NONE' });
    for (const scene of ['1', '2']) ok('film.stage', { scene });
    const [first, second] = ['1', '2'].map((n) => doc.getFilm().scenes[n].staging!);
    const scene = new DeskScene(doc);
    const a = scene.subject(amara, first.start!)!;
    const j = scene.subject(jun, first.start!)!;
    expect(apart(a.feet, [-1.2, 0, 0])).toBeLessThan(0.3);
    expect(Math.abs(a.feet[2])).toBeLessThan(0.02);
    // he sits on the bench: his seat on it, his head lower than standing
    const seat = scene.seat(jun, first.start!)!;
    expect(seat).toBeTruthy();
    expect(j.head[2]).toBeLessThan(j.stature * 0.95 + 0.4);
    expect(apart(j.chest, [1.2, 0.1, 0])).toBeLessThan(0.45);
    // the next scene is without her, and he stands
    expect(scene.hidden(amara, second.start!)).toBe(true);
    expect(scene.seat(jun, second.start!)).toBeFalsy();
    expect(apart(scene.subject(jun, second.start!)!.feet, [-1.2, 0, 0])).toBeLessThan(0.3);
  });

  it('are filmed by their own faces, and nothing is wrong with the shots', () => {
    const { doc, ok, amara, jun } = cast();
    const r = ok('film.shots_from_script', {});
    expect(r.no_camera ?? []).toEqual([]);
    const scene = new DeskScene(doc);
    const ids: Record<string, string> = { AMARA: amara, JUN: jun };
    let faces = 0;
    for (const s of getShots(doc)) {
      const { who } = doc.getShotFilm(s.id).plan!;
      if (!['close_up', 'medium_close'].includes(s.framing ?? '') || who.length !== 1) continue;
      const v = scene.camera(s.camera!, s.frame_start)!;
      const eyes = projectPoint(v, scene.subject(ids[who[0]], s.frame_start)!.eyes);
      expect(eyes.depth, s.name).toBeGreaterThan(0);
      expect(Math.abs(eyes.x), s.name).toBeLessThan(0.5);
      expect(eyes.y, s.name).toBeGreaterThan(-0.1);
      expect(eyes.y, s.name).toBeLessThan(0.75);
      faces++;
    }
    expect(faces).toBeGreaterThan(0);
    const wrong = checkShots(doc).issues.filter((i) => i.severity !== 'info');
    expect(wrong.map((i) => `${i.code}: ${i.message}`)).toEqual([]);
  });

  it('are away where a scene has nobody, also when it is the first one', () => {
    const y = yardFilm(
      'EXT. YARD - DAY\n\nWind over an empty yard.\n\nEXT. YARD - NIGHT\n\nANNA waits at the gate.\n\n' +
        'EXT. YARD - DAWN\n\nNobody is there any more.\n',
      ['1', '2', '3'],
    );
    y.mark('Gate', [-1.2, 0, 0], 90);
    const anna = y.actor('Anna', 'woman');
    y.ok('film.shots_from_script', {});
    const scene = new DeskScene(y.doc);
    const there = ['1', '2', '3'].map((n) =>
      getShots(y.doc)
        .filter((s) => y.doc.getShotFilm(s.id).scene === n)
        .every((s) => !scene.hidden(anna, s.frame_start) && !scene.hidden(anna, s.frame_end)),
    );
    expect(there).toEqual([false, true, false]);
  });

  it('take their clothes along', () => {
    const { doc, ok, amara } = cast();
    ok('film.shots_from_script', { cameras: 'NONE' });
    ok('film.stage', { scene: '1' });
    const start = doc.getFilm().scenes['1'].staging!.start!;
    const seen = evaluateScene(doc, start, { forRender: true }).objects.filter(
      (o) => o.data.parent === amara && o.mesh && o.renderVisible,
    );
    expect(seen.length).toBeGreaterThan(1);
    for (const { mesh, worldMatrix: m, name } of seen) {
      const p = mesh!.positions;
      let x = 0;
      for (let i = 0; i < p.length; i += 3) x += m[0] * p[i] + m[4] * p[i + 1] + m[8] * p[i + 2] + m[12];
      expect(Math.abs(x / (p.length / 3) + 1.2), name).toBeLessThan(0.6);
    }
  });
});
