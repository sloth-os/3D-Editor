import { describe, expect, it } from 'vitest';
import {
  characterSpecSchema,
  checkCharacterSpec,
  creatureIn,
  describedCharacterSpec,
  kindInWords,
  readCharacterSpec,
} from '../src/index';
import { filmEditor } from './film-script-fixture';

const read = (about: string, o: Parameters<typeof describedCharacterSpec>[1] = {}) => {
  const spec = describedCharacterSpec(about, { name: 'Bo', ...o });
  characterSpecSchema.parse(spec);
  checkCharacterSpec(spec);
  const wears = (item: string) => spec.clothes!.find((c) => c.item === item);
  return { ...spec, wears };
};

describe('a person in words', () => {
  it('reads age, hair, beard, build and clothes with their colours', () => {
    const bo = read('60, a tall, stout bearded man in a thick grey coat and a striped red scarf');
    expect(bo.kind).toBe('man');
    expect(bo.hair).toMatchObject({ beard: 'full', color: '#a8a29a' });
    expect(bo.build!.weight).toBeGreaterThan(0.5);
    expect(bo.height).toBeGreaterThan(1.8);
    expect(bo.wears('coat')).toMatchObject({ color: '#8d9096' });
    expect(bo.wears('scarf')).toMatchObject({ color: '#c8322d', pattern: 'stripes' });

    const nuri = read('11, a small girl with long black braids, in a yellow raincoat and red boots');
    expect(nuri.kind).toBe('child');
    expect(nuri.hair).toMatchObject({ style: 'braids', color: '#1c1616' });
    expect(nuri.wears('raincoat')!.color).toBe('#f2c230');
    expect(nuri.wears('boots')!.color).toBe('#c8322d');
    // a colour belongs to the thing it stands before
    expect(read('a red-haired woman in a green dress').hair!.color).toBe('#b5502a');
    expect(read('a red-haired woman in a green dress').wears('dress')!.color).toBe('#3d9a4f');
  });

  it('keeps apart what is said of a coat and of who is in it', () => {
    const plain = read('a man', { kind: 'man' });
    const coat = read('a man in a long heavy coat and a short jacket', { kind: 'man' });
    expect(coat.height).toBe(plain.height);
    expect(coat.build).toEqual(plain.build);
    expect(coat.wears('coat')).toMatchObject({ length: 0.6 });
    // only one thing over the shirt
    expect(coat.wears('jacket')).toBeUndefined();
    expect(read('an old man with a short white beard').hair).toMatchObject({
      beard: 'short',
      beard_color: '#ece6da',
    });
    expect(read('a clean-shaven man').hair!.beard).toBe('none');
    expect(read('a knight without a helmet').wears('helmet')).toBeUndefined();
  });

  it('shows what the words tell: no jacket over the sweater, no hat over the bun, no beard on a boy', () => {
    for (const name of ['Leo', 'Ada', 'Bo', 'Cy', 'Dee', 'Eli', 'Fay', 'Gil']) {
      const leo = read('19, a lanky boy with curly red hair in a striped sweater', { name });
      expect(leo.kind).toBe('man');
      expect(leo.hair).toMatchObject({ style: 'curls', beard: 'none' });
      expect(leo.clothes!.map((c) => c.item)).not.toContain('jacket');
      expect(leo.wears('sweater')!.pattern).toBe('stripes');
      expect(read('a girl', { name, kind: 'child' }).hair!.style).not.toMatch(/tousled|short|spiky/);
    }
    const oda = read('45, a stout baker with a grey bun');
    expect(oda.hair).toMatchObject({ style: 'bun', color: '#a8a29a' });
    expect(oda.clothes!.map((c) => c.item)).toContain('apron');
    expect(oda.clothes!.some((c) => /hat|cap|beanie|headband/.test(c.item))).toBe(false);
  });

  it('dresses a trade as one knows it, and in the colour the words have', () => {
    expect(read('a knight').wears('helmet')).toBeDefined();
    expect(read('a baker').wears('apron')).toBeDefined();
    const mourner = read('a woman all in black');
    expect(new Set(mourner.clothes!.map((c) => c.color))).toEqual(new Set(['#222222']));
  });

  it('leaves the rest to chance by the name, and puts on no hat nobody spoke of', () => {
    expect(read('a man')).toMatchObject(describedCharacterSpec('a man', { name: 'BO' }));
    const looks = ['Ada', 'Bo', 'Cy', 'Dee', 'Eli', 'Fay'].map((name) => {
      const { clothes, skin, hair } = read('a grown-up', { name, kind: 'adult' });
      expect(clothes!.some((c) => /hat|cap|beanie|scarf|glasses|backpack/.test(c.item))).toBe(false);
      return JSON.stringify([clothes, skin, hair]);
    });
    expect(new Set(looks).size).toBe(looks.length);
  });

  it('reads creatures by what somebody is, not by what they have', () => {
    expect(read('60, a sailor in a big red woolly hat and rubber boots, from the escape')).toMatchObject({
      clothes: expect.arrayContaining([
        expect.objectContaining({ item: 'beanie', color: '#c8322d' }),
        expect.objectContaining({ item: 'wellies' }),
      ]),
    });
    expect(describedCharacterSpec('a small green creature in a blue scarf')).toEqual({
      species: 'monster',
      skin: '#3d9a4f',
      clothes: [{ item: 'scarf', color: '#2f6fd0' }],
    });
    expect(creatureIn('a girl with a black cat')).toBeNull();
    expect(creatureIn('9, an old fox')).toBe('fox');
    expect([
      kindInWords("a girl in her father's coat"),
      kindInWords('an old fisherman'),
      kindInWords('a nurse'),
    ]).toEqual(['child', 'elder', undefined]);
  });

  it('has another one for each seed, whom the words fit as well', () => {
    const [a, b] = [read('a woman in a red coat', { seed: 1 }), read('a woman in a red coat', { seed: 2 })];
    expect([a.wears('coat')!.color, b.wears('coat')!.color]).toEqual(['#c8322d', '#c8322d']);
    expect(JSON.stringify([a.skin, a.hair, a.face])).not.toBe(JSON.stringify([b.skin, b.hair, b.face]));
  });

  it('takes any text', () => {
    for (const about of [
      '',
      '???',
      'no hat no coat no boots',
      `${'very '.repeat(75)}old`,
      '7',
      'in in in with a a',
    ])
      expect(() => read(about)).not.toThrow();
  });
});

describe('character.create {about}', () => {
  it('counts the other fields over the words, and the words over a preset', { timeout: 120_000 }, () => {
    const e = filmEditor();
    const r = e.ok('character.create', {
      name: 'Bo',
      about: 'a bearded man in a red coat',
      height: 1.5,
      detail: 0,
    });
    expect(r.height_m).toBe(1.5);
    expect(r.wears).toContain('coat #c8322d');
    const p = e.ok('character.create', { preset: 'walter', about: 'in a blue scarf', detail: 0 });
    const spec = readCharacterSpec(e.doc.getObject(p.character)!.custom_props)!;
    expect(spec.skin).toBe(
      readCharacterSpec(
        e.doc.getObject(e.ok('character.create', { preset: 'walter', detail: 0 }).character)!.custom_props,
      )!.skin,
    );
    expect(spec.clothes!.find((c) => c.item === 'scarf')!.color).toBe('#2f6fd0');
  });

  it(
    'is what the steps of a film send for a role, so that nobody looks like the other',
    { timeout: 120_000 },
    () => {
      const e = filmEditor();
      e.ok('film.script_set', {
        text: 'INT. HALL - DAY\n\nNURI, 11, a girl with a red scarf, kneels. BO, 60, a bearded man in a thick coat, waits. TESS nods.\n',
      });
      const cast = e
        .ok('film.quickstart', { to: 'SHOTS' })
        .made_by.filter((c: { operator: string }) => c.operator === 'character.create');
      expect(cast.map((c: { params: unknown }) => c.params)).toEqual([
        { name: 'Nuri', kind: 'child', about: '11, a girl with a red scarf' },
        { name: 'Bo', kind: 'man', about: '60, a bearded man in a thick coat' },
        { name: 'Tess', kind: 'woman', about: 'a woman', seed: 1 },
      ]);
    },
  );
});
