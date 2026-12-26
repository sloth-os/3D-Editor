import { describe, expect, it } from 'vitest';
import {
  CLOTHES_SLOT,
  filmSteps,
  parseFountain,
  describedCharacterSpec,
  randomCharacterSpec,
  roleLooks,
  roleVoice,
  scriptBreakdown,
} from '../src';
import { filmEditor } from './film-script-fixture';

/* What the people of a script look like, as far as it tells: film/role-looks.ts. */

const cast = (text: string) => scriptBreakdown(parseFountain(`INT. ROOM - DAY\n\n${text}\n`)).cast;
const looks = (text: string) => roleLooks(cast(text));

describe('the look of a role', () => {
  it.each([
    ['NORA (34) sits.\n\nNORA\nHello.', 'NORA', 'she'],
    ['BEN sits.\n\nBEN\nHello.', 'BEN', 'he'],
    ['GRANDPA JOE (70) sits.\n\nGRANDPA JOE\nHello.', 'GRANDPA JOE', 'he'],
    ['QUILL sits. She smiles.\n\nQUILL\nHello.', 'QUILL', 'she'],
    ['QUILL, a nurse, sits.\n\nQUILL\nHello.', 'QUILL', null],
  ])('%s', (text, name, sex) => {
    const role = cast(text).find((r) => r.name === name)!;
    expect(role.called).toBe(sex);
    // and it is heard: a man's voice is low
    if (sex) expect(roleVoice(role).pitch < 155).toBe(sex === 'he');
  });

  it('makes creatures of what is one, and leaves an animal that says nothing to the desk', () => {
    const l = looks(
      'MOSS, a small green creature, waits. REX, a dog, sleeps. RED, a fox in a blue scarf, sits.\n\nMOSS\nHello.\n\nRED\nHello.',
    );
    expect(l.get('MOSS')).toEqual({ about: 'a small green creature' });
    expect(l.get('RED')).toEqual({ about: 'a fox in a blue scarf' });
    expect(l.has('REX')).toBe(false);
    // who has a toy bear is none
    expect(looks('PIM, 6, a boy with a toy bear, sits.\n\nPIM\nHello.').get('PIM')).toMatchObject({
      kind: 'child',
    });
  });

  it('gives no two of a cast the same hair or the same colour of clothes, and the same each time', () => {
    const names = ['NORA', 'IDA', 'CLARA', 'LILY', 'MAYA', 'RUTH'];
    const text = names.map((n) => `${n} (30) sits.\n\n${n}\nHello.`).join('\n\n');
    const l = looks(text);
    const specs = names.map((n) => {
      const p = l.get(n) as { about: string; seed?: number; kind: 'woman' };
      expect(p.kind).toBe('woman');
      return describedCharacterSpec(p.about, { ...p, name: n });
    });
    expect(new Set(specs.map((s) => s.hair!.style)).size).toBe(names.length);
    const top = (s: (typeof specs)[0]) =>
      (
        s.clothes!.find((c) => CLOTHES_SLOT[c.item] === 'outer') ??
        s.clothes!.find((c) => CLOTHES_SLOT[c.item] === 'top')
      )?.color;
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
    expect(calls[0]).toMatchObject({ operator: 'character.create', params: { name: 'Nora', kind: 'woman' } });
    const made = e.ok(calls[0].operator, calls[0].params) as { wears: string[] };
    expect(made.wears).toContain('dress #c8322d');
    expect(made.wears.some((w) => /trousers|shorts|skirt/.test(w))).toBe(false);
    expect(filmSteps(e.doc).find((s) => s.id === 'cast')!.state).toBe('done');
  });

  it('makes a boy or a girl of a child as asked', () => {
    for (const sex of ['he', 'she'] as const)
      expect(randomCharacterSpec(5, 'child', sex).kind, sex).toBe('child');
    const boys = Array.from({ length: 40 }, (_, i) => randomCharacterSpec(i, 'child', 'he'));
    expect(boys.some((s) => s.clothes!.some((c) => c.item === 'dress'))).toBe(false);
  });
});
