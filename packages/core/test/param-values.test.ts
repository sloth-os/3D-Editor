import { describe, expect, it } from 'vitest';
import { filmEditor } from './film-script-fixture';
import { createOperatorRegistry, hexLinear } from '../src';

const reg = createOperatorRegistry();
const parsed = (id: string, params: object) => reg.parseParams(id, params) as Record<string, any>;
const refused = (id: string, params: object): string => {
  try {
    reg.parseParams(id, params);
  } catch (err) {
    return (err as Error).message;
  }
  throw new Error('it was taken');
};

describe('colours of operators', () => {
  it('are taken as #rrggbb where linear numbers are kept', () => {
    const { color } = parsed('fx.cloth_add', { preset: 'SCARF', wearer: 'A', color: '#c8102e' });
    expect(color).toEqual(hexLinear('#c8102e'));
    expect(parsed('fx.bolt', { from: [0, 0, 1], to: [0, 0, 0], color: '#80ff66' }).color).toEqual(
      hexLinear('#80ff66'),
    );
  });

  it('are taken as linear numbers where #rrggbb is kept, also deep inside', () => {
    const p = parsed('character.create', {
      hair: { color: [1, 1, 1] },
      clothes: [{ item: 'apron', color: hexLinear('#3f6b45') }],
    });
    expect(p.hair.color).toBe('#ffffff');
    expect(p.clothes[0].color).toBe('#3f6b45');
  });

  it('get the alpha a channel needs', () => {
    const four = parsed('material.properties_set', { base_color: '#ffffff' });
    expect(four.base_color).toEqual([1, 1, 1, 1]);
  });

  it('does not read a colour out of what is none', () => {
    expect(refused('object.empty_add', { location: '#ffffff' })).toMatch(/location/);
    expect(refused('character.create', { name: [1, 0, 0] })).toMatch(/name/);
  });

  it('say how a colour is written', () => {
    const said = refused('character.create', { clothes: [{ item: 'apron', color: 'green' }] });
    expect(said).toContain('#rrggbb');
    expect(said).not.toContain('pattern');
  });
});

describe('refusals', () => {
  it('names what is like a wrong choice, and what there is', () => {
    const said = refused('character.create', { clothes: [{ item: 'boot' }] });
    expect(said).toMatch(/there is no 'boot'; did you mean boots\?/);
    expect(refused('character.create', { clothes: [{ item: 'shoes' }] })).toContain('sneakers');
  });

  it('tells of a placeholder that nobody filled in', () => {
    const e = filmEditor();
    const r = reg.run(e.ctx, 'fx.bolt', { from: '<[x, y, z]>', to: [0, 0, 0] });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/`from` is still <\[x, y, z\]>/);
  });
});
