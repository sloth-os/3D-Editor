import { describe, expect, it } from 'vitest';
import {
  filmBreakdown,
  filmChecks,
  filmSteps,
  filmTimeline,
  readCharacterSpec,
  SceneDoc,
  type FilmCall,
} from '../src';
import { missingCostumes } from '../src/film/costume-calls';
import { scene } from './character-fixture';

/** What the script has people wear, as 'who: what', with the scene before and the beat behind where there is one. */
function told(text: string): string[] {
  const s = scene();
  s.run('film.script_set', { text });
  return filmBreakdown(s.doc).costumes.map(
    (c) => `${c.scene} ${c.who}: ${c.wears}${c.after === null ? '' : ` after ${c.after}`}`,
  );
}
const INT = (body: string, n = 1, time = 'NIGHT') => `INT. ROOM - ${time} #${n}#\n\n${body}\n\n`;

describe('what a script has people wear', () => {
  it.each([
    ['MILA (8), in her nightgown, sits on the bed.', ['1 MILA: nightgown']],
    ['MILA (8) yawns. She is wearing blue pyjamas and a hat.', ['1 MILA: blue pyjamas, hat']],
    ['MILA (8) and TOM (9) play in their swimsuits.', ['1 MILA: swimsuit', '1 TOM: swimsuit']],
    [
      'MILA (8) and TOM (9) stand there. They both wear winter clothes.',
      ['1 MILA: winter clothes', '1 TOM: winter clothes'],
    ],
    ['MILA (8) is dressed as a knight.', ['1 MILA: knight']],
    ['MILA (8) walks in, barefoot.', ['1 MILA: without shoes']],
    // the coat of somebody else, and a thing that is no clothing
    ['MILA (8) looks at a red coat on the chair.', []],
    ['MILA (8) sits in her boat.', []],
  ])('%s', (text, costumes) => expect(told(INT(text))).toEqual(costumes));

  it('knows from which moment on something is put on or taken off', () => {
    expect(
      told(
        INT('MILA (8), in striped pyjamas, yawns.\n\nMila puts on her red coat and boots.\n\nShe runs out.'),
      ),
    ).toEqual(['1 MILA: striped pyjamas', '1 MILA: red coat, boots after 1']);
    expect(told(INT('MILA (8) sits down.\n\nMila takes off her hat.'))).toEqual([
      '1 MILA: without hat after 1',
    ]);
  });

  it('goes on into the next scene while it is the same time of day, and no longer', () => {
    const night = INT('MILA (8), in striped pyjamas, yawns.');
    expect(told(night + INT('Mila runs along the corridor.', 2))).toEqual([
      '1 MILA: striped pyjamas',
      '2 MILA: striped pyjamas',
    ]);
    expect(told(night + INT('Mila runs along the corridor.', 2, 'DAY'))).toEqual(['1 MILA: striped pyjamas']);
    // a heading without an hour goes on, and so does the scene after it
    expect(
      told(`${night}INT. HALL #2#\n\nMila runs.\n\n${INT('Mila drinks.', 3)}${INT('Mila naps.', 4, 'DAY')}`),
    ).toEqual(['1 MILA: striped pyjamas', '2 MILA: striped pyjamas', '3 MILA: striped pyjamas']);
  });

  it('ends with the day: a morning after another hour is the next one', () => {
    const day = (time: string, n = 1) => INT('MILA (8) sits there.\n\nMila puts on her red coat.', n, time);
    expect(told(day('DAY') + INT('Mila wakes up.', 2, 'MORNING'))).toEqual(['1 MILA: red coat after 1']);
    expect(
      told(day('MORNING') + INT('Mila eats.', 2, 'LATER') + INT('Mila goes.', 3, 'MORNING')).map((c) => c[0]),
    ).toEqual(['1', '2', '3']);
    expect(told(day('MORNING') + INT('Mila eats.', 2, 'AFTERNOON')).map((c) => c[0])).toEqual(['1', '2']);
  });
});

const SCRIPT = `${INT('MILA (8), in striped pyjamas, yawns.\n\nMila puts on her red coat.\n\nMila opens the door.')}${INT('MILA sits down.', 2, 'DAY')}`;

/** The film of it: Mila, and a shot for each thing that happens. */
function late() {
  const s = scene(SceneDoc.create({ empty: true }));
  s.run('film.script_set', { text: SCRIPT });
  s.run('film.script_breakdown', { apply: true });
  const { character: mila } = s.create({
    name: 'Mila',
    kind: 'child',
    clothes: [{ item: 'tshirt' }, { item: 'shorts' }],
  });
  ['1-010', '1-020', '1-030', '2-010'].forEach((name, i) => {
    s.run('desk.shot_add', {
      name,
      frame_start: 1 + 24 * i,
      frame_end: 24 + 24 * i,
      from_view: { position: [0, -4, 1], target: [0, 0, 0.7], lens_mm: 35 },
    });
    s.run('film.shot', { shot: name, scene: name[0] });
  });
  for (const f of filmTimeline(s.doc).shots)
    if (f.film.scene === '1')
      s.doc.updateShotFilm(f.shot.id, {
        plan: {
          purpose: 'SINGLE',
          who: ['MILA'],
          what: '',
          lines: [],
          text: '',
          beats: [{ beat: f.index, text: '', frame: 0, length: 24 }],
        },
      });
  const call = (c: FilmCall) => s.run(c.operator, c.params);
  const worn = () =>
    filmTimeline(s.doc).shots.map(
      (f) => f.film.wears?.[mila] ?? s.doc.getFilm().scenes[f.film.scene]?.wears?.[mila] ?? 'usual',
    );
  return { ...s, mila: mila as string, call, worn };
}

describe('costumes in the film', () => {
  it('are told where the film lacks them, and put on by the calls of the finding', () => {
    const { doc, call, worn } = late();
    const found = () => filmChecks(doc, { desk: false }).filter((f) => f.code === 'costume_missing');
    expect(found().map((f) => [f.call?.params.wears, f.call?.params.scene ?? f.call?.params.shots])).toEqual([
      ['striped pyjamas', '1'],
      ['red coat', ['1-030']],
    ]);
    for (let k = 0; k < 3 && found().length; k++) call(found()[0].call!);
    expect(found()).toEqual([]);
    expect(worn()).toEqual(['striped pyjamas', 'striped pyjamas', 'striped pyjamas, red coat', 'usual']);
  });

  it('are steps of the film: what is worn from the beginning with its people, what is put on later with its shots', () => {
    const { doc, call, worn } = late();
    const step = (id: string) => filmSteps(doc).find((s) => s.id === id)!;
    expect(step('cast').state).toBe('partly');
    expect(step('cast').about).toMatch(/MILA in scene 1 \(striped pyjamas\)/);
    step('cast').calls.forEach(call);
    expect(step('cast').state).toBe('done');
    expect(step('shots').about).toMatch(/MILA from 1-030 on \(red coat\)/);
    step('shots')
      .calls.filter((c) => c.operator === 'film.costume')
      .forEach(call);
    expect(step('shots').about).not.toMatch(/not yet changed/);
    expect(worn()[2]).toBe('striped pyjamas, red coat');
  });

  it('count as decided once somebody has said what is worn', () => {
    const { doc, run } = late();
    run('film.costume', { scene: '1', who: 'MILA', wears: 'usual' });
    expect(missingCostumes(doc, filmBreakdown(doc)).map((c) => c.wears)).toEqual(['red coat']);
    run('film.costume', { shots: '1-030', who: 'MILA', wears: 'usual' });
    expect(missingCostumes(doc, filmBreakdown(doc))).toEqual([]);
  });

  it('are not asked for where somebody has them on anyway', () => {
    const { doc, run } = late();
    run('film.script_set', { text: INT('MILA (8), in a t-shirt and shorts, yawns.') });
    expect(missingCostumes(doc, filmBreakdown(doc))).toEqual([]);
  });
});

describe('film.costume', () => {
  it('dresses several people in several scenes, each in an outfit of their own', () => {
    const { doc, run, create, mila } = late();
    const { character: tom } = create({
      name: 'Tom',
      kind: 'elder',
      clothes: [{ item: 'shirt' }, { item: 'trousers' }],
    });
    const r = run('film.costume', { scene: ['1', '2'], who: ['MILA', 'Tom'], wears: 'winter clothes' });
    expect(r.worn.map((w: any) => [w.who, w.outfits[0].outfit, w.outfits[0].scenes])).toEqual([
      ['Mila', 'winter clothes', ['1', '2']],
      ['Tom', 'winter clothes', ['1', '2']],
    ]);
    expect(doc.getFilm().scenes['2'].wears).toEqual({ [mila]: 'winter clothes', [tom]: 'winter clothes' });
    // (the same words again make nothing new)
    run('film.costume', { scene: '1', who: 'Tom', wears: 'winter clothes' });
    expect(Object.keys(readCharacterSpec(doc.getObject(tom)!.custom_props)!.outfits!)).toEqual([
      'winter clothes',
    ]);
  });

  it('lays garments in a shot over what is worn in its scene', () => {
    const { run, worn } = late();
    run('film.costume', { scene: '1', who: 'MILA', wears: 'striped pyjamas' });
    run('film.costume', { shots: ['1-020', '2-010'], who: 'MILA', wears: 'a red coat' });
    expect(worn()).toEqual(['striped pyjamas', 'striped pyjamas, red coat', 'striped pyjamas', 'red coat']);
  });

  it('dresses them the same when it is asked for again, whatever the outfits are called', () => {
    const { run, worn } = late();
    const made = (name: string, words: string) => run('character.outfit', { character: 'Mila', name, words });
    made('Пижама', 'striped pyjamas');
    made('hat', 'a hat and a scarf');
    run('film.costume', { scene: '1', who: 'MILA', wears: 'hat' });
    run('film.costume', { scene: '2', who: 'MILA', wears: 'Пижама' });
    const rain = { shots: ['1-020', '2-010'], who: 'MILA', wears: 'raincoat' };
    run('film.costume', rain);
    const once = worn();
    expect(once).toEqual(['hat', 'hat, raincoat', 'hat', 'Пижама, raincoat']);
    run('film.costume', rain);
    expect(worn()).toEqual(once);
  });

  it('refuses before it writes anything', () => {
    const { doc, run, mila } = late();
    run('desk.actor_add', { kind: 'adult', name: 'Ben' });
    const before = JSON.stringify([doc.getFilm(), doc.getObject(mila)!.custom_props]);
    const no = (p: object): string => {
      try {
        run('film.costume', { scene: '1', who: 'MILA', wears: 'a red coat', ...p });
      } catch (e) {
        return String(e);
      }
      return 'done';
    };
    expect(no({ scene: '7' })).toMatch(/no scene 7; its scenes are 1, 2/);
    expect(no({ who: 'NORA' })).toMatch(/Nobody in the scene is 'NORA'/);
    expect(no({ who: ['MILA', 'Ben'] })).toMatch(/character.dress/);
    expect(no({ wears: 'the storm' })).toMatch(/nothing 'Mila' could put on/);
    expect(no({ scene: undefined })).toMatch(/one of the two/);
    expect(no({ shots: '1-010' })).toMatch(/one of the two/);
    run('film.approve', { shots: ['1-020'], by: 'Ada' });
    expect(no({})).toMatch(/Ada/);
    expect(no({ shots: '1-020', scene: undefined })).toMatch(/Ada/);
    expect(JSON.stringify([doc.getFilm(), doc.getObject(mila)!.custom_props])).toBe(before);
  });
});
