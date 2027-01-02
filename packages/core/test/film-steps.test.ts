import { describe, expect, it } from 'vitest';
import {
  FILM_STEPS,
  MAX_STEP_CALLS,
  createOperatorRegistry,
  filmChecks,
  filmSteps,
  nextFilmStep,
  type FilmStep,
  type FilmStepId,
  type SceneDoc,
} from '../src';
import { filmEditor } from './film-script-fixture';

const KETTLE = `Title: The Kettle

INT. KITCHEN - MORNING

PIP, 9, a boy in a striped shirt, sits at the table and waits. Steam rises from the kettle. It WHISTLES.

PIP
Is it ready?

EXT. MEADOW - DAY

It rains. Pip runs through the grass and laughs.
`;

/** What stands in angle brackets in the calls, filled in. */
const FILL: Record<string, unknown> = {
  '<mood>': 'TENDER',
  '<look>': 'storybook',
  '<[x, y, z]>': [0.6, 0.9, 1],
};
const filled = (params: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(params).map(([k, v]) => {
      if (typeof v !== 'string' || !v.startsWith('<')) return [k, v];
      if (!(v in FILL)) throw new Error(`Nothing for ${v}`);
      return [k, FILL[v]];
    }),
  );
const step = (doc: SceneDoc, id: FilmStepId): FilmStep => filmSteps(doc).find((s) => s.id === id)!;
const states = (doc: SceneDoc) => Object.fromEntries(filmSteps(doc).map((s) => [s.id, s.state]));

describe('the steps of a film', () => {
  it('come in the order of the work, each with what is there and calls the operators take', () => {
    const e = filmEditor();
    const steps = filmSteps(e.doc);
    expect(steps.map((s) => s.id)).toEqual(Object.keys(FILM_STEPS));
    expect(nextFilmStep(steps)!.id).toBe('settings');
    for (const s of steps) {
      expect(s.label).toBe(FILM_STEPS[s.id]);
      expect(s.about.length, s.id).toBeGreaterThan(3);
      expect(s.calls.length).toBeLessThanOrEqual(MAX_STEP_CALLS);
    }
    expect(steps.find((s) => s.id === 'cast')).toMatchObject({ state: 'none', calls: [] });
    const reg = createOperatorRegistry();
    for (const s of steps) for (const c of s.calls) expect(reg.has(c.operator), c.operator).toBe(true);
  });

  it('lead from an empty project to a film when they are followed', { timeout: 120_000 }, () => {
    const e = filmEditor();
    e.ok('film.settings', { title: 'The Kettle' });
    e.ok('film.script_set', { text: KETTLE });
    const went: string[] = [];
    let next = nextFilmStep(filmSteps(e.doc));
    for (let round = 0; next && round < 30; round++) {
      went.push(next.id);
      expect(next.calls.length, `${next.id}: ${next.about}`).toBeGreaterThan(0);
      for (const c of next.calls) e.ok(c.operator, filled(c.params));
      const after = nextFilmStep(filmSteps(e.doc));
      // a step may take two rounds (credits need an author first), no more
      expect(went.slice(-3).every((id) => id === after?.id) && went.length > 2, after?.about).toBe(false);
      next = after;
    }
    expect(next).toBeNull();
    expect([...new Set(went)]).toEqual([
      'breakdown',
      'cast',
      'sets',
      'shots',
      'voices',
      'acting',
      'effects',
      'light',
      'look',
      'titles',
      'music',
      // sound.design makes the sounds of what happens with those of the places
      'ambience',
    ]);
    expect(states(e.doc)).toMatchObject({
      settings: 'done',
      script: 'done',
      subtitles: 'optional',
      check: 'done',
    });
    // each scene has the place its heading names, and what is heard there
    const kinds = new Set(
      e.doc
        .listStrips()
        .flatMap((s) =>
          s.bus === 'AMBIENCE' && s.sound ? [e.doc.getSound(s.sound)!.recipe!.generator] : [],
        ),
    );
    expect(kinds).toContain('ambience.rain');
    expect(kinds).toContain('ambience.room');
    expect(filmChecks(e.doc).filter((f) => f.severity === 'error')).toEqual([]);
  });

  it('say what a film made of shots alone lacks, without asking for a script', () => {
    const e = filmEditor();
    e.ok('film.settings', { title: 'Night Bus' });
    for (const name of ['010', '020']) e.ok('desk.shot_add', { name, framing: 'wide', solve: true });
    expect(states(e.doc)).toMatchObject({
      script: 'optional',
      breakdown: 'none',
      cast: 'none',
      sets: 'optional',
      shots: 'done',
      voices: 'none',
      acting: 'none',
      effects: 'optional',
      light: 'optional',
      look: 'open',
      music: 'open',
      titles: 'open',
    });
    expect(step(e.doc, 'music').calls[0].params).toEqual({ mood: '<mood>' });
    e.ok('film.title', { preset: 'OPENING' });
    expect(step(e.doc, 'titles')).toMatchObject({
      state: 'partly',
      calls: [{ operator: 'film.settings', params: { author: '<who makes it>' } }],
    });
    e.ok('film.settings', { author: 'Ada' });
    expect(step(e.doc, 'titles').calls).toEqual([{ operator: 'film.credits', params: {} }]);
  });

  it('give a room no cave, however well its light fits one', () => {
    const e = filmEditor();
    const kind = (place: string) => {
      e.ok('film.script_set', { text: `INT. ${place} - NIGHT\n\nDust.\n` });
      return step(e.doc, 'sets').calls[0].params.kind;
    };
    expect(kind('LIGHTHOUSE')).toBe('INTERIOR');
    expect(kind('CRYSTAL CAVE')).toBe('CAVE');
  });

  it('offer boards, stone and cloth for sets and people in plain colours', { timeout: 60_000 }, () => {
    const e = filmEditor();
    expect(step(e.doc, 'surfaces')).toMatchObject({ state: 'none', calls: [] });
    e.ok('film.script_set', { text: 'INT. HUT - NIGHT\n\nMARA, 40, sits by the stove.\n' });
    e.ok('film.script_breakdown', { apply: true });
    e.ok('character.create', { name: 'Mara', preset: 'kara' });
    e.ok('film.role', { name: 'MARA', actor: 'Mara' });
    e.ok('set.create', { kind: 'STAGE', variant: 'STUDIO', name: 'Hut' });
    const [call] = step(e.doc, 'surfaces').calls;
    expect(step(e.doc, 'surfaces')).toMatchObject({ state: 'optional', about: 'Plain colours on Hut, Mara' });
    expect(call).toEqual({ operator: 'texture.dress', params: { on: ['Hut', 'Mara'] } });
    e.ok(call.operator, { ...call.params, on: ['Mara'], resolution: 256 });
    expect(step(e.doc, 'surfaces').about).toBe('Boards, stone, cloth on Mara. Plain colours on Hut');
    e.ok(call.operator, { ...call.params, resolution: 256 });
    expect(step(e.doc, 'surfaces')).toMatchObject({ state: 'done', calls: [] });
  });

  it('take the pictures of hair and leaves for no cloth and no boards', { timeout: 60_000 }, () => {
    const e = filmEditor();
    e.ok('film.script_set', { text: 'EXT. WOOD - DAY\n\nMARA, 40, stands under a tree.\n' });
    e.ok('film.script_breakdown', { apply: true });
    e.ok('character.create', { name: 'Mara', preset: 'kara', detail: 0 });
    e.ok('film.role', { name: 'MARA', actor: 'Mara' });
    e.ok('set.create', { kind: 'FOREST', name: 'Wood', size: 18, leaves: 'PICTURES' });
    const pictures = () =>
      e.doc.listMaterials().flatMap((m) => (m.strands || m.textures?.alpha ? [[m.name, m.textures]] : []));
    const had = pictures();
    expect(had.length).toBeGreaterThan(2);
    expect(step(e.doc, 'surfaces').about).toBe('Plain colours on Wood, Mara');
    // and new pictures for all of them leave those as they are
    e.ok('texture.dress', { on: ['Wood', 'Mara'], resolution: 256, replace: true });
    expect(step(e.doc, 'surfaces').state).toBe('done');
    expect(pictures()).toEqual(had);
  });

  it('go on with what the editor can do before what only a person can', () => {
    const [a, b] = filmSteps(filmEditor().doc);
    const calls = [{ operator: 'film.describe', params: {} }];
    expect(
      nextFilmStep([
        { ...a, state: 'open', calls: [] },
        { ...b, state: 'partly', calls },
      ])?.id,
    ).toBe(b.id);
    expect(nextFilmStep([{ ...a, state: 'open', calls: [] }])?.id).toBe(a.id);
    expect(nextFilmStep([{ ...a, state: 'optional', calls }])).toBeNull();
  });

  it('ask no body for who is a voice alone', () => {
    const e = filmEditor();
    const script = (cue: string) =>
      `INT. BRIDGE - NIGHT\n\nZURI (35) stands there.\n\n${cue}\nGood morning.\n\nZURI\nIs anybody there?\n`;
    const cast = () => filmSteps(e.doc).find((s) => s.id === 'cast')!;
    e.ok('film.script_set', { text: script('SHIP (V.O.)') });
    expect(cast().about).toMatch(/ZURI/);
    expect(cast().about).not.toMatch(/SHIP/);
    expect(cast().calls).toHaveLength(1);
    expect(filmChecks(e.doc).find((f) => f.code === 'role_not_cast')?.message).toMatch(/^ZURI has/);
    e.ok('film.script_set', { text: script('SHIP') });
    expect(cast().about).toMatch(/SHIP/);
  });

  it('have the music last as long as the film, credits and all', () => {
    const e = filmEditor();
    e.ok('film.settings', { title: 'Night Bus', author: 'Ada' });
    e.ok('desk.shot_add', { name: '010', framing: 'wide', duration_s: 6, solve: true });
    e.ok('sound.score', { mood: 'TENDER' });
    expect(step(e.doc, 'music')).toMatchObject({ state: 'done', calls: [] });
    e.ok('film.credits');
    const short = step(e.doc, 'music');
    expect(short.state).toBe('partly');
    expect(short.about).toMatch(/ends \d+\.\d s before the film does/);
    e.ok(short.calls[0].operator, filled(short.calls[0].params));
    expect(step(e.doc, 'music').state).toBe('done');
    expect(e.doc.listStrips().filter((s) => s.bus === 'MUSIC')).toHaveLength(1);
  });

  it('hear the weather of a scene: outside, and from inside', () => {
    const e = filmEditor();
    const hears = (heading: string, action: string) => {
      e.ok('film.script_set', { text: `${heading}\n\n${action}\n` });
      e.ok('film.shots_from_script', { cameras: 'NONE' });
      const [call] = step(e.doc, 'ambience').calls;
      // what is proposed can be sent
      e.ok(call.operator, call.params);
      const beds = e.doc.listStrips().filter((s) => s.bus === 'AMBIENCE' && s.loop);
      const heard = beds.map((s) => e.doc.getSound(s.sound!)!.recipe!);
      e.ok('film.strip_remove', { strip: e.doc.listStrips().map((s) => s.id) });
      return Object.fromEntries(heard.map((r) => [r.generator, r.params]));
    };
    expect(hears('EXT. SQUARE - DUSK', 'It snows.')['ambience.wind']).toMatchObject({ kind: 'SNOW' });
    expect(hears('INT. HUT - NIGHT', 'A blizzard rages outside.')['ambience.wind']).toMatchObject({
      kind: 'HOWL',
    });
    expect(hears('INT. KITCHEN - DAY', 'Rain on the panes.')['ambience.rain']).toMatchObject({
      on: 'WINDOW',
    });
    expect(hears('EXT. SQUARE - DAY', 'Nobody is there.')).not.toHaveProperty('ambience.rain');
  });

  it('see which effect a script asks for, and take a like one for it', () => {
    const e = filmEditor();
    const asks = (action: string) => {
      e.ok('film.script_set', { text: `EXT. HILL - NIGHT\n\n${action}\n` });
      return step(e.doc, 'effects').calls.map((c) => c.params.preset);
    };
    expect(asks('Heavy rain. It is raining.')).toEqual(['downpour']);
    expect(asks('He puts on his raincoat and trains for the race.')).toEqual([]);
    expect(asks('Fireflies over the grass. A bonfire.')).toEqual(['fireflies', 'campfire']);
    expect(asks('The steamboat passes. Leaves lie on the path.')).toEqual([]);
    expect(asks('Snow falls. An explosion.')).toEqual(['snow', 'explosion']);
    e.ok('fx.add', { preset: 'blizzard' });
    expect(step(e.doc, 'effects')).toMatchObject({ state: 'partly' });
    expect(step(e.doc, 'effects').calls.map((c) => c.params.preset)).toEqual(['explosion']);
  });

  it('ask for crowds, flocks and lightning with the calls that make them', () => {
    const e = filmEditor();
    const asks = (action: string) => {
      e.ok('film.script_set', { text: `EXT. SQUARE - NIGHT\n\n${action}\n` });
      return step(e.doc, 'effects').calls.map((c) => [c.operator, c.params.preset ?? c.params.kind ?? '']);
    };
    expect(asks('Lightning. The thunderstorm is over them.')).toEqual([['fx.bolt', '']]);
    expect(asks('A crowd fills the square. Gulls circle above.')).toEqual([
      ['fx.crowd', ''],
      ['fx.crowd', 'GULLS'],
    ]);
    expect(asks('Out of a bank of fog comes a ship.')).toEqual([['fx.add', 'fog_bank']]);
    // words that only look like them
    expect(asks('The cock crows. A bat and a ball. Mia bats her eyes. A gull lands on the rail.')).toEqual(
      [],
    );
    e.ok('film.script_set', { text: 'EXT. SQUARE - NIGHT\n\nSpectators wait. Fireflies. Butterflies.\n' });
    e.ok('fx.crowd', { at: [0, 0, 0], count: 3, variants: 1 });
    e.ok('fx.swarm', { path: [{ frame: 1, at: [0, 0, 1] }], count: 5 });
    const now = step(e.doc, 'effects');
    expect(now).toMatchObject({ state: 'partly' });
    expect(now.about).toBe('The script speaks of butterflies (scene 1)');
    e.ok('fx.crowd', { kind: 'BUTTERFLIES', at: [0, 0, 1], count: 3 });
    expect(step(e.doc, 'effects')).toMatchObject({ state: 'done', calls: [] });
  });

  it('ask for an effect in the scenes that speak of it, one for all where it is all around', () => {
    const e = filmEditor();
    e.ok('film.script_set', {
      text:
        'EXT. HILL - NIGHT #1#\n\nRain. A campfire.\n\nEXT. HILL - DAY #2#\n\nDry grass. A campfire.\n\n' +
        'EXT. ROAD - NIGHT #3#\n\nRain.\n',
    });
    const place = '<[x, y, z]>';
    expect(step(e.doc, 'effects').calls).toEqual([
      { operator: 'fx.add', params: { preset: 'rain', scene: ['1', '3'] } },
      { operator: 'fx.add', params: { preset: 'campfire', location: place, scene: '1' } },
      { operator: 'fx.add', params: { preset: 'campfire', location: place, scene: '2' } },
    ]);
    e.ok('fx.add', { preset: 'campfire', scene: '1' });
    e.ok('fx.add', { preset: 'rain', scene: '3' });
    expect(step(e.doc, 'effects')).toMatchObject({ state: 'partly' });
    expect(step(e.doc, 'effects').calls.map((c) => [c.params.preset, c.params.scene])).toEqual([
      ['rain', '1'],
      ['campfire', '2'],
    ]);
    // one that is seen everywhere does for all
    e.ok('fx.add', { preset: 'fire' });
    e.ok('fx.add', { preset: 'downpour' });
    expect(step(e.doc, 'effects')).toMatchObject({ state: 'done', calls: [] });
  });

  it('have the people of a scene lit, again when it has changed, and leave lamps set by hand alone', () => {
    const e = filmEditor();
    e.ok('film.script_set', { text: 'EXT. YARD - NIGHT #1#\n\nPIP, 9, waits and looks up.\n' });
    expect(step(e.doc, 'light')).toMatchObject({ state: 'open', calls: [] });
    e.ok('character.create', { name: 'Pip', preset: 'jun' });
    e.ok('film.shots_from_script', {});
    const auto = { operator: 'light_rig.auto', params: {} };
    expect(step(e.doc, 'light')).toMatchObject({ state: 'open', calls: [auto] });
    e.ok(auto.operator, auto.params);
    expect(step(e.doc, 'light')).toMatchObject({ state: 'done', calls: [] });
    // for another mood the light is another
    e.ok('film.scene', { number: '1', mood: 'tense, a threat' });
    expect(step(e.doc, 'light')).toMatchObject({
      state: 'open',
      about: 'Scene 1 has changed since it was lit',
      calls: [auto],
    });
    e.ok(auto.operator, auto.params);
    expect(step(e.doc, 'light').state).toBe('done');
    e.ok('light_rig.remove', { all: true });
    expect(step(e.doc, 'light').state).toBe('open');
    e.ok('light_rig.add', { rig: 'CAMPFIRE', subject: 'Pip', scene: '1' });
    expect(step(e.doc, 'light')).toMatchObject({ state: 'done', calls: [] });
  });

  it('give a second scene at a place the set of the first', () => {
    const e = filmEditor();
    e.ok('film.script_set', { text: 'INT. ATTIC - DAY #1#\n\nDust.\n\nINT. ATTIC - NIGHT #2#\n\nDark.\n' });
    const [first, ...more] = step(e.doc, 'sets').calls;
    expect(more).toEqual([]);
    expect(first).toEqual({
      operator: 'set.create',
      params: { kind: 'INTERIOR', variant: 'ATTIC', scene: '1' },
    });
    const { collection } = e.ok(first.operator, first.params);
    expect(step(e.doc, 'sets')).toMatchObject({
      state: 'partly',
      calls: [{ operator: 'film.scene', params: { number: '2', set: collection } }],
    });
  });

  it('take the findings they are given', () => {
    const e = filmEditor();
    e.ok('desk.shot_add', { name: '010', framing: 'wide', solve: true });
    const [check] = filmSteps(e.doc, {
      findings: [
        {
          code: 'picture_dark',
          severity: 'warning',
          shot: null,
          strip: null,
          frame: 3,
          message: 'Dark',
          fix: 'More light',
          call: { operator: 'look.set', params: { exposure: 1 } },
        },
      ],
    }).slice(-1);
    expect(check).toMatchObject({
      id: 'check',
      state: 'partly',
      about: '0 errors, 1 warning, 0 hints',
      calls: [{ operator: 'look.set', params: { exposure: 1 } }],
    });
  });
});
