import { describe, expect, it } from 'vitest';
import { readCharacterSpec, SceneEvaluator, type SceneDoc } from '../src';
import { peopleCues, treadsOf } from '../src/audio/picture/people';
import { PictureReader } from '../src/audio/picture/reader';
import { characterParts } from '../src/character/parts';
import { meantToWear } from '../src/character/outfits';
import { outfitInWords } from '../src/character/outfit-words';
import { withoutCostume } from '../src/character/ready-outfits';
import { wardrobeMeshes } from '../src/character/wardrobe';
import { shownOutfit, WORN_PROP, wornWith } from '../src/character/worn';
import { DeskScene } from '../src/desk/layout';
import { getShots } from '../src/desk/shots';
import { collectExport } from '../src/io/common';
import { scene } from './character-fixture';
import { dressed, KID, NIGHT, seen, shot, wardrobe, WINTER } from './outfit-fixture';

describe('a character with several outfits', () => {
  it('has on what the scene says, what the shot says, and its usual clothes where nobody says anything', () => {
    const { doc, run, kid } = wardrobe();
    const usual = seen(doc, kid, null);
    expect(usual).toContain('Head');
    expect(usual.some((n) => /\((night|winter)\)/.test(n))).toBe(false);
    expect(seen(doc, kid, 'A')).toEqual(usual);

    run('film.costume', { scene: '2', who: 'Mila', wears: 'night' });
    expect(seen(doc, kid, 'A')).toEqual(usual);
    const night = seen(doc, kid, 'B');
    expect(night).toContain('Head');
    expect(night.filter((n) => n.endsWith('(night)')).length).toBeGreaterThan(1);
    expect(night.some((n) => n.endsWith('(winter)'))).toBe(false);
    expect(night).not.toContain('Sneakers');

    run('film.costume', { shots: 'C', who: 'Mila', wears: 'winter' });
    expect(seen(doc, kid, 'B')).toEqual(night);
    expect(seen(doc, kid, 'C').filter((n) => n.endsWith('(winter)')).length).toBeGreaterThan(1);
    expect(seen(doc, kid, 'C').some((n) => n.endsWith('(night)'))).toBe(false);

    // nothing said any more: the shot is as its scene, the scene as always
    run('film.costume', { shots: 'C', who: 'Mila', wears: null });
    expect(seen(doc, kid, 'C')).toEqual(night);
    run('film.costume', { scene: '2', who: 'Mila', wears: null });
    expect(seen(doc, kid, 'C')).toEqual(usual);
  });

  it('shows an outfit in the scene itself without a word to the film', () => {
    const { doc, run, kid } = wardrobe();
    const usual = seen(doc, kid, 'A');
    expect(shownOutfit(doc, kid)).toBe('usual');
    run('character.outfit', { character: 'Mila', name: 'winter', show: true });
    expect(shownOutfit(doc, kid)).toBe('winter');
    expect(seen(doc, kid, null).some((n) => n.endsWith('(winter)'))).toBe(true);
    expect(seen(doc, kid, 'A')).toEqual(usual);
    // a change of the person leaves it on
    run('character.update', { character: 'Mila', skin: '#8d5a3c' });
    expect(shownOutfit(doc, kid)).toBe('winter');
    run('character.outfit', { character: 'Mila', name: 'usual', show: true });
    expect(seen(doc, kid, null)).toEqual(usual);
  });

  it('is one person in all of them: one face with its keys, one skeleton, one walk', () => {
    const { doc, run, kid } = wardrobe();
    const heads = [...characterParts(doc, kid).keys()].filter((n) => /^Head/.test(n));
    expect(heads).toEqual(['Head']);
    run('character.expression', { character: 'Mila', expression: 'joy', frame: 25 });
    run('desk.actor_move', { actor: 'Mila', points: [[1, 0, 0]], frame_start: 21, frame_end: 40 });
    run('film.costume', { scene: '2', who: 'Mila', wears: 'night' });
    const e = new SceneEvaluator(doc).evaluate(38, { forRender: true, shot: shot(doc, 'B').id });
    const at = (part: string): number => {
      const o = e.byId.get(part)!;
      const xs = o.mesh!.positions.filter((_, i) => i % 3 === 0);
      return o.worldMatrix[12] + (Math.min(...xs) + Math.max(...xs)) / 2;
    };
    const top = [...characterParts(doc, kid)].find(([n]) => n.endsWith('(night)'))![1];
    const head = characterParts(doc, kid).get('Head')!;
    expect(at(head)).toBeGreaterThan(0.5);
    expect(Math.abs(at(top) - at(head))).toBeLessThan(0.2);
    // (and what is off has no shape in the picture)
    const shirt = [...characterParts(doc, kid)].find(
      ([, id]) => doc.getObject(id)!.custom_props[WORN_PROP] === 'usual',
    )![1];
    expect(e.byId.get(shirt)?.mesh).toBeUndefined();
  });

  it('is for cameras and the staging what it has on, not all it owns', () => {
    const { doc, run, kid } = wardrobe();
    run('film.costume', { scene: '2', who: 'Mila', wears: 'winter' });
    const desk = new DeskScene(doc);
    const owned = [...characterParts(doc, kid).values()].map((id) =>
      wornWith(doc.getObject(id)!.custom_props),
    );
    const of = (name: string) => owned.filter((w) => !w || w.includes(name)).length;
    expect(of('winter')).not.toBe(of('usual'));
    expect(desk.bodyBoxes(kid, 1)).toHaveLength(of('usual'));
    expect(desk.bodyBoxes(kid, 21)).toHaveLength(of('winter'));
  });

  it('shares between outfits what comes out the same', () => {
    const one = wardrobeMeshes({ ...KID, detail: 0 } as never);
    const two = wardrobeMeshes({
      ...KID,
      detail: 0,
      outfits: { jacket: { clothes: [...KID.clothes, { item: 'scarf' }] } },
    } as never);
    const worn = (n: string) => two.parts.find((p) => p.name === n)?.worn;
    expect(worn('Head')).toBeUndefined();
    expect(worn('Sneakers')).toBeUndefined();
    expect(two.parts.length).toBeLessThan(one.parts.length * 2);
    expect(two.parts.some((p) => p.worn?.join() === 'jacket')).toBe(true);
  });
});

describe('an outfit and what is hidden by hand', () => {
  /** What of somebody the viewport shows, in the scene itself or in a shot. */
  const inView = (doc: SceneDoc, kid: string, name: string | null): string[] => {
    const at = name === null ? null : shot(doc, name);
    const e = new SceneEvaluator(doc).evaluate(at?.frame_start ?? 1, at ? { shot: at.id } : {});
    return [...characterParts(doc, kid)].flatMap(([n, id]) => (e.byId.get(id)!.visible ? [n] : [])).sort();
  };

  it('hides and reveals a character as one, in what it has on', () => {
    const { doc, ctx, run, kid } = wardrobe();
    run('film.costume', { scene: '2', who: 'Mila', wears: 'winter' });
    run('character.outfit', { character: 'Mila', name: 'night', show: true });
    const [night, winter] = [inView(doc, kid, null), inView(doc, kid, 'B')];
    expect(night.filter((n) => n.endsWith('(night)')).length).toBeGreaterThan(1);
    ctx.state.selectedIds = [kid];
    run('object.hide_view_set');
    expect(doc.getObject(kid)!.hide_viewport).toBe(true);
    // (also in the view of a shot, where she has other clothes on)
    expect([inView(doc, kid, null), inView(doc, kid, 'B'), inView(doc, kid, 'A')]).toEqual([[], [], []]);
    // pictures go by what renders show, and she still has on what she had
    expect(seen(doc, kid, 'B')).toEqual(winter);
    expect(shownOutfit(doc, kid)).toBe('night');

    const { selectedIds } = ctx.state;
    run('object.hide_view_clear');
    expect([inView(doc, kid, null), inView(doc, kid, 'B')]).toEqual([night, winter]);
    expect(ctx.state.selectedIds.length).toBe(selectedIds.length + night.length + 1);
    expect(seen(doc, kid, null)).toEqual(night);
  });

  it('leaves the body of who is chosen when everything else is hidden', () => {
    const { doc, ctx, run, kid } = wardrobe();
    const usual = inView(doc, kid, null);
    const { actor } = run('desk.actor_add', { kind: 'man', name: 'Ben', location: [2, 0, 0] });
    ctx.state.selectedIds = [kid];
    run('object.hide_view_set', { unselected: true });
    expect(inView(doc, kid, null)).toEqual(usual);
    const ben = doc.childrenOf(actor);
    expect(ben.length).toBeGreaterThan(0);
    expect(ben.every((o) => o.hide_viewport)).toBe(true);
    // one of the desk's own figures is hidden whole as well
    run('object.hide_view_clear');
    ctx.state.selectedIds = [actor];
    run('object.hide_view_set');
    expect(doc.childrenOf(actor).every((o) => o.hide_viewport && !o.hide_render)).toBe(true);
    expect(inView(doc, kid, null)).toEqual(usual);
  });

  it('leaves no clothes standing where a whole character is hidden from renders', () => {
    const { doc, run, kid } = wardrobe();
    run('film.costume', { scene: '2', who: 'Mila', wears: 'winter' });
    const parts = [...characterParts(doc, kid).values()].map((id) => doc.getObject(id)!);
    const shared = parts.filter((o) => !wornWith(o.custom_props));
    for (const o of shared) doc.updateObject(o.id, { hide_render: true });
    expect([seen(doc, kid, 'A'), seen(doc, kid, 'B')]).toEqual([[], []]);
    // (one part alone is hidden alone)
    for (const o of shared.slice(1)) doc.updateObject(o.id, { hide_render: false });
    expect(seen(doc, kid, 'B').some((n) => n.endsWith('(winter)'))).toBe(true);
  });

  it('goes with who is left out of a scene, and comes with who is shown in one of its shots', () => {
    const { doc, run, kid } = wardrobe();
    run('film.scene', { number: '2', hide: ['Mila'] });
    run('film.costume', { scene: '2', who: 'Mila', wears: 'winter' });
    expect([seen(doc, kid, 'B'), seen(doc, kid, 'C')]).toEqual([[], []]);
    run('film.shot', { shot: 'B', show: ['Mila'] });
    const shown = seen(doc, kid, 'B');
    expect(shown).toContain('Head');
    expect(shown.some((n) => n.endsWith('(winter)'))).toBe(true);
    expect(shown.some((n) => n.endsWith('(night)'))).toBe(false);
    expect(seen(doc, kid, 'C')).toEqual([]);
  });

  it('goes with a character that is exported alone', () => {
    const { doc, run, kid } = wardrobe();
    run('character.outfit', { character: 'Mila', name: 'night', show: true });
    const taken = collectExport(doc, { objectIds: ['Mila'] }).items.map((i) => i.ev.id);
    const names = [...characterParts(doc, kid)].flatMap(([n, id]) => (taken.includes(id) ? [n] : []));
    expect(taken).toContain(kid);
    expect(names.sort()).toEqual(seen(doc, kid, null));
    // a part is taken by its name, also one that is put away
    const coat = characterParts(doc, kid).get('Coat (winter)')!;
    expect(collectExport(doc, { objectIds: [coat] }).items.map((i) => i.ev.id)).toEqual([coat]);
  });

  it('is heard and leaves its prints in every shot as it is worn there', () => {
    const { doc, run, kid } = wardrobe();
    run('film.costume', { shots: 'B', who: 'Mila', wears: 'night' });
    run('film.costume', { shots: 'C', who: 'Mila', wears: 'winter' });
    run('desk.actor_move', { actor: 'Mila', points: [[6, 0, 0]], frame_start: 1, frame_end: 50 });
    const r = new PictureReader(doc);
    const cues = peopleCues(r, r.film.shots, { steps: true, clothes: true });
    const of = (part: string, field: string) =>
      Object.fromEntries(
        cues.flatMap((c) =>
          c.part === part
            ? [[getShots(doc).find((s) => s.id === c.shot)!.name, (c.source as any).params[field]]]
            : [],
        ),
      );
    expect(of('STEPS', 'shoe')).toEqual({ A: 'SNEAKER', B: 'BAREFOOT', C: 'BOOT' });
    expect(of('CLOTHES', 'fabric')).toMatchObject({ C: 'COAT' });
    const prints = treadsOf(r, r.film.shots, new Set([kid]));
    const shapes = (name: string) => [
      ...new Set(prints.filter((t) => t.shot === shot(doc, name).id).map((t) => t.shape)),
    ];
    expect(['A', 'B', 'C'].map(shapes)).toEqual([['SHOE'], ['BARE'], ['SHOE']]);
  });
});

describe('character.outfit', () => {
  it('makes, changes, renames and takes away an outfit, and the film follows', () => {
    const { doc, run, kid } = wardrobe();
    run('film.costume', { scene: '2', who: 'Mila', wears: 'night' });
    const list = (r: any) => r.outfits.map((o: any) => o.outfit);
    expect(list(run('character.outfit', { character: 'Mila' }))).toEqual(['usual', 'night', 'winter']);
    expect(run('character.outfit', { character: 'Mila' }).outfits[1].in_scenes).toEqual(['2']);

    run('character.outfit', { character: 'Mila', name: 'Night', words: 'a red nightgown' });
    const spec = () => readCharacterSpec(doc.getObject(kid)!.custom_props)!;
    expect(spec().outfits!.night.clothes.map((c) => c.item)).toEqual(['dress']);

    const r = run('character.outfit', { character: 'Mila', name: 'night', rename: 'in bed' });
    expect(list(r)).toEqual(['usual', 'in bed', 'winter']);
    expect(doc.getFilm().scenes['2'].wears).toEqual({ [kid]: 'in bed' });
    expect(seen(doc, kid, 'B').some((n) => n.endsWith('(in bed)'))).toBe(true);

    run('character.outfit', { character: 'Mila', name: 'in bed', remove: true });
    expect(doc.getFilm().scenes['2'].wears).toEqual({});
    expect(seen(doc, kid, 'B')).toEqual(seen(doc, kid, 'A'));
  });

  it('is called the same in the cuts put aside, and is gone from them too', () => {
    const { doc, run, kid } = wardrobe();
    run('film.costume', { shots: 'B', who: 'Mila', wears: 'winter' });
    run('film.cut_save', { name: 'Long' });
    run('film.cut_use', { name: 'Long' });
    run('character.outfit', { character: 'Mila', name: 'winter', rename: 'snow' });
    const inSnow = (): boolean => seen(doc, kid, 'B').includes('Coat (snow)');
    expect(inSnow()).toBe(true);
    run('film.cut_use', { name: 'Main' });
    expect(inSnow()).toBe(true);
    run('character.outfit', { character: 'Mila', name: 'snow', remove: true });
    run('film.cut_use', { name: 'Long' });
    expect(doc.getShotFilm(shot(doc, 'B').id).wears ?? {}).toEqual({});
    expect(run('film.check', {}).findings.filter((f: any) => f.code === 'costume_missing')).toEqual([]);
  });

  it('lays single garments over what is worn and takes some off', () => {
    const { doc, run, kid } = wardrobe();
    const items = (r: any, name: string) =>
      r.outfits.find((o: any) => o.outfit === name).wears.map((w: string) => w.split(' ')[0]);
    const r = run('character.outfit', { character: 'Mila', words: 'a red coat and boots', over: 'night' });
    expect(r.outfit).toBe('night, red coat and boots');
    expect(items(r, r.outfit).sort()).toEqual(['boots', 'coat', 'longsleeve', 'trousers']);
    const bare = run('character.outfit', { character: 'Mila', words: 'without her shoes' });
    expect(items(bare, bare.outfit).sort()).toEqual(['shorts', 'tshirt']);
    // the same clothes by other words are the same outfit
    expect(run('character.outfit', { character: 'Mila', words: 'barefoot' }).outfit).toBe(bare.outfit);
    expect(Object.keys(readCharacterSpec(doc.getObject(kid)!.custom_props)!.outfits!)).toHaveLength(4);
  });

  it('takes what is so already for done, and keeps the hair of the outfit it begins with', () => {
    const { doc, run, kid, reports } = dressed({ night: NIGHT });
    const night = () => readCharacterSpec(doc.getObject(kid)!.custom_props)!.outfits!.night;
    for (const words of ['with her hair in braids', 'with her hair in braids', 'barefoot', 'barefoot']) {
      run('character.outfit', { character: 'Mila', name: 'night', words, over: 'night' });
      expect(night().hair?.style).toBe('braids');
      expect(night().clothes.map((c) => c.item)).toEqual(['longsleeve', 'trousers']);
    }
    // another garment over it leaves the hair as it is done for the night, one over the usual clothes does not
    run('character.outfit', { character: 'Mila', name: 'night', words: 'a nightgown', over: 'night' });
    expect(night()).toMatchObject({ clothes: [{ item: 'dress' }], hair: { style: 'braids' } });
    run('character.outfit', { character: 'Mila', name: 'night', words: 'a nightgown' });
    expect(night().hair).toBeUndefined();
    expect(reports.filter((r) => r.startsWith('ERROR'))).toEqual([]);
  });

  it('refuses what it cannot do before it writes anything', () => {
    const { doc, ctx, reports, run, kid } = wardrobe();
    run('film.costume', { scene: '2', who: 'Mila', wears: 'night' });
    const reg = scene(doc);
    const state = () => JSON.stringify([doc.getObject(kid), doc.getFilm(), doc.listFCurves(kid)]);
    const before = state();
    const no = (p: object, op = 'character.outfit'): string => {
      try {
        reg.run(op, { character: 'Mila', ...p });
      } catch (e) {
        return String(e);
      }
      return 'done';
    };
    expect(no({ name: 'usual', words: 'a coat' })).toMatch(/character.update/);
    expect(no({ name: 'beach', remove: true })).toMatch(/no outfit 'beach'; it has night, winter/);
    expect(no({ words: 'the storm' })).toMatch(/nothing 'Mila' could put on/);
    expect(no({ name: 'x', clothes: [{ item: 'coat' }, { item: 'raincoat' }] })).toMatch(
      /both 'coat' and 'raincoat'/,
    );
    expect(no({ name: 'x', words: 'a coat', clothes: [{ item: 'coat' }] })).toMatch(/words or clothes/);
    expect(no({ name: 'night', rename: 'winter' })).toMatch(/winter/);
    expect(no({ clothes: [{ item: 'coat' }] })).toMatch(/name/);
    // (one goes, and what comes in its place cannot be worn)
    const outfits = { night: null, storm: { clothes: [{ item: 'coat' }, { item: 'raincoat' }] } };
    expect(no({ outfits }, 'character.update')).toMatch(/both 'coat' and 'raincoat'/);
    expect(state()).toBe(before);
    expect(ctx.doc).toBe(doc);
    expect(reports.filter((r) => r.startsWith('ERROR'))).toEqual([]);
  });

  it('goes by all the letters of its name, in any script', () => {
    const { run } = dressed({ 'Пальто 2': WINTER, 'Платье 2': { clothes: [{ item: 'dress' }] } });
    const has = (): string[] => {
      const told: { outfits: { outfit: string }[] } = run('character.describe', { character: 'Mila' });
      return told.outfits.map((o) => o.outfit);
    };
    expect(has()).toEqual(['Пальто 2', 'Платье 2']);
    run('character.outfit', { character: 'Mila', name: 'платье 2', clothes: [{ item: 'skirt' }] });
    expect(has()).toEqual(['Пальто 2', 'Платье 2']);
    run('character.outfit', { character: 'Mila', name: 'ПЛАТЬЕ 2', rename: 'платье' });
    expect(has()).toEqual(['Пальто 2', 'платье']);
  });

  it('is told by character.describe, with where it is worn', () => {
    const { run } = wardrobe();
    run('film.costume', { scene: '2', who: 'Mila', wears: 'night' });
    run('character.outfit', { character: 'Mila', name: 'winter', show: true });
    const told = run('character.describe', { character: 'Mila' });
    expect(told.in_the_scene).toBe('winter');
    expect(told.outfits).toMatchObject([{ outfit: 'night', in_scenes: ['2'] }, { outfit: 'winter' }]);
    expect(run('character.describe').characters[0]).toMatchObject({ in_the_scene: 'winter' });
    run('character.outfit', { character: 'Mila', name: 'night', remove: true });
    run('character.outfit', { character: 'Mila', name: 'winter', remove: true });
    expect(run('character.describe', { character: 'Mila' })).not.toHaveProperty('outfits');
  });

  it('comes back whole with undo', () => {
    const { doc, run, undo, kid } = wardrobe();
    const was = seen(doc, kid, null);
    const u = undo();
    run('character.outfit', { character: 'Mila', words: 'a yellow raincoat' });
    u.undo();
    expect(Object.keys(readCharacterSpec(doc.getObject(kid)!.custom_props)!.outfits!)).toEqual([
      'night',
      'winter',
    ]);
    expect(seen(doc, kid, null)).toEqual(was);
  });
});

describe('words for what somebody wears', () => {
  const person = { kind: 'child', clothes: KID.clothes } as never;
  const items = (words: string) =>
    outfitInWords(words, person, 'Mila')
      ?.clothes.map((c) => c.item)
      .sort() ?? null;
  it.each([
    ['striped pyjamas', ['longsleeve', 'trousers']],
    ['her nightgown', ['dress']],
    ['a red coat', ['coat', 'shorts', 'sneakers', 'tshirt']],
    ['winter clothes', ['beanie', 'boots', 'coat', 'gloves', 'scarf', 'sweater', 'trousers']],
    ['without her shoes', ['shorts', 'tshirt']],
    ['barefoot', ['shorts', 'tshirt']],
    ['the storm', null],
  ])('%s', (words, clothes) => expect(items(words)).toEqual(clothes));

  it('says nothing of what the wardrobe has no word for, whatever hair the person has', () => {
    const haired = { ...(person as object), hair: { style: 'ponytail', length: 0.3 } } as never;
    for (const words of ['a purple tutu', 'the storm'])
      expect(outfitInWords(words, haired, 'Mila')).toBeNull();
    // who has it done that way already is to wear just what they do
    expect(outfitInWords('her hair in a ponytail', haired, 'Mila')).toMatchObject({ clothes: KID.clothes });
    expect(outfitInWords('her hair in a ponytail', haired, 'Mila')).not.toHaveProperty('hair');
    expect(outfitInWords('her hair in a bun', haired, 'Mila')!.hair).toEqual({ style: 'bun' });
  });

  it('keeps the colour and the cloth that are said', () => {
    const [top] = outfitInWords('blue striped pyjamas', person, 'Mila')!.clothes;
    expect(top.pattern).toBe('stripes');
    expect(parseInt(top.color!.slice(5, 7), 16)).toBeGreaterThan(parseInt(top.color!.slice(1, 3), 16));
  });

  it("takes 'usual' and the names of outfits as they are, and tells what the wardrobe lacks", () => {
    const spec = { ...(person as object), outfits: { 'In Bed': NIGHT } } as never;
    expect(meantToWear(spec, 'Mila', 'her usual clothes').name).toBe('usual');
    expect(meantToWear(spec, 'Mila', 'in bed')).toEqual({ name: 'In Bed', make: null, lacks: [] });
    expect(meantToWear(spec, 'Mila', 'a party dress and a crown').lacks).toEqual(['crown']);
    // over the usual clothes, whatever is on
    const over = meantToWear(spec, 'Mila', 'usual, red coat', 'In Bed').make!;
    expect(over.clothes.map((c) => c.item).sort()).toEqual(['coat', 'shorts', 'sneakers', 'tshirt']);
  });

  it('leaves what is worn for one scene out of what a person looks like', () => {
    expect(withoutCostume('8, in her nightgown')).toBe('8');
    expect(withoutCostume('a knight in armour')).toBe('a knight in armour');
    expect(withoutCostume('40, in a yellow raincoat')).toBe('40, in a yellow raincoat');
  });
});
