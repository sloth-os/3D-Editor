import { describe, expect, it } from 'vitest';
import {
  CLOTHES_SLOT,
  filmSteps,
  parseFountain,
  randomCharacterSpec,
  roleLooks,
  roleSex,
  roleVoice,
  scriptBreakdown,
  wornIn,
} from '../src';
import { filmEditor } from './film-script-fixture';

/* What the people of a script look like, as far as it tells: film/role-looks.ts. */

const cast = (text: string) => scriptBreakdown(parseFountain(`INT. ROOM - DAY\n\n${text}\n`)).cast;
const looks = (text: string) => roleLooks(cast(text));

describe('the look of a role', () => {
  it.each([
    ['NORA (34) sits.\n\nNORA\nHello.', 'NORA', 'woman'],
    ['BEN sits.\n\nBEN\nHello.', 'BEN', 'man'],
    ['GRANDPA JOE (70) sits.\n\nGRANDPA JOE\nHello.', 'GRANDPA JOE', 'man'],
    ['QUILL sits. She smiles.\n\nQUILL\nHello.', 'QUILL', 'woman'],
    ['QUILL, a nurse, sits.\n\nQUILL\nHello.', 'QUILL', null],
  ])('%s', (text, name, sex) => {
    const role = cast(text).find((r) => r.name === name)!;
    expect(roleSex(role)).toBe(sex);
    // and it is heard: a man's voice is low
    if (sex) expect(roleVoice(role).pitch < 155).toBe(sex === 'man');
  });

  it('takes the clothes and their colours from the description', () => {
    expect(wornIn('40, a sailor in a yellow raincoat, a big red woolly hat and rubber boots')).toEqual([
      { item: 'raincoat', color: '#f2c230' },
      { item: 'beanie', color: '#c8322d' },
      { item: 'wellies' },
    ]);
    // the colour of the one is not that of the other, and a landscape is no cape
    expect(wornIn('a girl in a blue coat with a hat, from the escape')).toEqual([
      { item: 'coat', color: '#2f6fd0' },
      { item: 'hat' },
    ]);
    expect(wornIn('a tired nurse')).toEqual([]);
  });

  it('makes creatures of what is one, and leaves an animal that says nothing to the desk', () => {
    const l = looks(
      'MOSS, a small green creature, waits. REX, a dog, sleeps. RED, a fox in a blue scarf, sits.\n\nMOSS\nHello.\n\nRED\nHello.',
    );
    expect(l.get('MOSS')).toEqual({
      operator: 'character.create',
      params: { species: 'monster', skin: '#3d9a4f' },
    });
    expect(l.get('RED')!.params).toEqual({
      species: 'fox',
      clothes: [{ item: 'scarf', color: '#2f6fd0' }],
    });
    expect(l.has('REX')).toBe(false);
  });

  it('gives no two of a cast the same hair or the same colour of clothes, and the same each time', () => {
    const names = ['NORA', 'IDA', 'CLARA', 'LILY', 'MAYA', 'RUTH'];
    const text = names.map((n) => `${n} (30) sits.\n\n${n}\nHello.`).join('\n\n');
    const l = looks(text);
    const specs = names.map((n) => {
      const p = l.get(n)!.params as { seed: number; kind: 'woman' };
      expect(p.kind).toBe('woman');
      return randomCharacterSpec(p.seed, p.kind);
    });
    expect(new Set(specs.map((s) => s.hair!.style)).size).toBe(names.length);
    const top = (s: (typeof specs)[0]) =>
      (s.clothes!.find((c) => CLOTHES_SLOT[c.item] === 'outer') ?? s.clothes![0]).color;
    expect(new Set(specs.map(top)).size).toBe(names.length);
    expect(looks(text)).toEqual(l);
  });
});

describe('the step that brings the cast into the scene', () => {
  it('sends calls that make them as the script says', () => {
    const e = filmEditor();
    e.ok('film.script_set', {
      text: 'INT. ROOM - DAY\n\nNORA (34), in a red dress, sits.\n\nNORA\nHello.\n',
    });
    e.ok('film.script_breakdown', { apply: true });
    const { calls } = filmSteps(e.doc).find((s) => s.id === 'cast')!;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ operator: 'character.random', params: { name: 'Nora', kind: 'woman' } });
    const made = e.ok(calls[0].operator, calls[0].params) as { wears: string[] };
    expect(made.wears).toContain('dress #c8322d');
    expect(made.wears.some((w) => /trousers|shorts|skirt/.test(w))).toBe(false);
    expect(filmSteps(e.doc).find((s) => s.id === 'cast')!.state).toBe('done');
  });

  it('makes a boy or a girl of a child as asked', () => {
    const e = filmEditor();
    for (const sex of ['man', 'woman'] as const)
      expect(randomCharacterSpec(5, 'child', sex).kind, sex).toBe('child');
    const boys = Array.from({ length: 40 }, (_, i) => randomCharacterSpec(i, 'child', 'man'));
    expect(boys.some((s) => s.clothes!.some((c) => c.item === 'dress'))).toBe(false);
    expect(e.ok('character.random', { seed: 5, kind: 'elder', sex: 'man' })).toMatchObject({ kind: 'elder' });
  });
});
