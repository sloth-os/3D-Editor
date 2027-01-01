import { describe, expect, it } from 'vitest';
import {
  checkShotExposure,
  createExportRenderDocument,
  FILM_TEMPLATES,
  filmStrips,
  filmTimeline,
  getShots,
  lookPreset,
  parseFountain,
  roleActor,
  scriptScenes,
  SET_KINDS,
} from '../src/index';
import { filmEditor, undoManager } from './film-script-fixture';

const SCRIPT = `Title: The Last Bun

INT. KITCHEN - MORNING

ROSA (40) stands at the table.

ROSA
Who ate the last bun?

EXT. SOMEWHERE STRANGE - DAY

Nothing stirs.
`;

describe('the ready stories', () => {
  it.each(FILM_TEMPLATES.map((t) => [t.id, t] as const))('%s has everybody and every place', (_, t) => {
    const scenes = scriptScenes(parseFountain(t.script)).filter((s) => s.heading);
    expect(Object.keys(t.scenes)).toEqual(scenes.map((s) => s.number));
    const people = new Set(scenes.flatMap((s) => [...s.characters, ...s.lines.map((l) => l.speaker)]));
    expect([...people].sort()).toEqual(Object.keys(t.cast).sort());
    expect(lookPreset(t.look)).toBeDefined();
    for (const s of Object.values(t.scenes))
      if (typeof s.set === 'object')
        expect(SET_KINDS[s.set.kind as keyof typeof SET_KINDS].variants).toHaveProperty(
          s.set.variant as string,
        );
    if (t.ending?.center) expect(Object.keys(t.cast)).toContain(t.ending.center);
    // about a minute
    const seconds = scenes.reduce((n, s) => n + s.seconds, 0);
    expect(seconds).toBeGreaterThan(25);
    expect(seconds).toBeLessThan(75);
  });
});

describe('film.quickstart', () => {
  it('gives sets and people surfaces when asked to', { timeout: 240_000 }, () => {
    const e = filmEditor();
    const script = 'INT. KITCHEN - DAY\n\nROSA stands at the table.\n';
    const r = e.ok('film.quickstart', { script, surfaces: true });
    const steps = new Map(r.steps.map((s: { step: string; state: string }) => [s.step, s.state]));
    expect(steps.get('surfaces')).toBe('done');
    // what was made last is not what somebody works on
    expect(e.ctx.state).toMatchObject({ selectedIds: [], activeId: null });
    expect(r.made_by.map((c: { operator: string }) => c.operator)).toContain('texture.dress');
  });

  it('makes a script into a film that moves and sounds, in one step', { timeout: 240_000 }, () => {
    const e = filmEditor();
    const undo = undoManager(e.doc);
    const r = e.ok('film.quickstart', { script: SCRIPT, author: 'Somebody' });
    const { doc } = e;
    expect(r.title).toBe('The Last Bun');
    expect(r.made_by.filter((c: { failed?: string }) => c.failed)).toEqual([]);
    // everybody was watched as they move, and nobody does anything nobody can
    expect(r.movement).toEqual([]);
    const film = filmTimeline(doc);
    expect(film.shots.every((s) => s.shot.camera)).toBe(true);
    expect(roleActor(doc, 'ROSA')).toBeTruthy();
    const steps = new Map(r.steps.map((s: { step: string; state: string }) => [s.step, s.state]));
    for (const k of [
      'cast',
      'sets',
      'shots',
      'voices',
      'acting',
      'light',
      'titles',
      'music',
      'ambience',
      'subtitles',
    ])
      expect([k, steps.get(k)]).toEqual([k, 'done']);
    // the title has gone before the first cut
    const title = filmStrips(doc, film).find((s) => s.strip.type === 'TITLE')!;
    expect(title.start + title.length).toBeLessThanOrEqual(film.shots[0].length);
    // a meadow at noon is no paler than the kitchen, nor pale at all
    const mean = (scene: string) => {
      const { shot } = film.shots.find((x) => x.film.scene === scene)!;
      return checkShotExposure(createExportRenderDocument(doc), shot, shot.frame_end - 10).stats.mean;
    };
    expect(mean('2')).toBeLessThan(0.68);
    expect(doc.getFilm().scenes['2'].look?.exposure).toBeLessThan(doc.getFilm().look.exposure);
    // the music goes to the end
    const music = filmStrips(doc, film).filter((s) => s.strip.bus === 'MUSIC');
    expect(Math.max(...music.map((s) => s.start + s.length))).toBeGreaterThan(film.length - film.fps * 2);
    expect(e.reports.join()).toMatch(/Nobody knows the place of scene 2/);

    // it does not write over a film
    expect(e.no('film.quickstart', { template: 'cosy' })).toMatch(/replace: true/);
    undo.undo();
    expect(getShots(doc)).toHaveLength(0);
    expect(doc.getScript()).toBe('');
  });

  it('goes as far as it is told, and on from there', { timeout: 120_000 }, () => {
    const e = filmEditor();
    const r = e.ok('film.quickstart', { template: 'space', to: 'SCRIPT', title: 'Leaf' });
    expect(r.title).toBe('Leaf');
    expect(r.scenes.map((s: { shots: number }) => s.shots)).toEqual([0, 0]);
    expect(e.doc.listObjects()).toHaveLength(0);
    const on = e.ok('film.quickstart', { to: 'SHOTS' });
    expect(on.title).toBe('Leaf');
    expect(on.scenes.every((s: { shots: number }) => s.shots > 0)).toBe(true);
    // the voice of the ship has no body, the plant stands on the table
    expect(roleActor(e.doc, 'SHIP')).toBeNull();
    expect(roleActor(e.doc, 'ZURI')).toBeTruthy();
    expect(e.doc.listObjects().find((o) => o.name === 'Plant')!.location[2]).toBeGreaterThan(0.5);
  });

  it('asks for a story', () => {
    const e = filmEditor();
    expect(e.no('film.quickstart')).toMatch(/cosy/);
    expect(e.no('film.quickstart', { template: 'opera' })).toMatch(/There are cosy/);
    expect(e.no('film.quickstart', { template: 'cosy', script: SCRIPT })).toMatch(/not both/);
    expect(e.no('film.quickstart', { script: 'Once upon a time.' })).toMatch(/no scene/);
  });
});
