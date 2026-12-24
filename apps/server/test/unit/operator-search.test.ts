import { describe, expect, it } from 'vitest';
import { createOperatorRegistry, libraryOperators } from '@3d-editor/core';
import { firstSentence, operatorSignature, searchOperators } from '../../src/mcp/operator-search';

const registry = createOperatorRegistry();
const all = registry.describe();
const search = (text: string) =>
  searchOperators(all, text, { named: libraryOperators(text) }).map((o) => o.id);

describe('searchOperators', () => {
  it('leads from plain words to the operator', () => {
    for (const [words, id] of [
      ['somebody waves', 'action.apply'],
      ['it rains', 'fx.add'],
      ['he walks to the door', 'desk.actor_move'],
      ['sad music', 'sound.score'],
      ['motion blur', 'data.set_property'],
      ['depth of field', 'camera.properties_set'],
      ['delete an object', 'object.delete'],
      ['bevel', 'mesh.bevel'],
      ['subtitles', 'film.subtitles'],
      ['lip sync', 'character.lipsync'],
      ['she smiles', 'character.expression'],
      ['rename', 'object.rename'],
    ])
      expect(search(words)[0], words).toBe(id);
  });

  it('puts an id first that is given as it is, and everything that begins with a piece of one after it', () => {
    expect(search('fx.add')[0]).toBe('fx.add');
    const fx = search('fx.');
    const every = all.filter((o) => o.id.startsWith('fx.')).map((o) => o.id);
    expect(new Set(fx.slice(0, every.length))).toEqual(new Set(every));
    expect(search('mesh.primitive_cu')[0]).toBe('mesh.primitive_cube_add');
  });

  it('takes a word inside another for nothing much: rain is no constraint', () => {
    const rain = search('rain');
    // still found, as a piece of an id always was, but behind what rains
    expect(rain.indexOf('fx.add')).toBe(0);
    expect(rain.indexOf('object.constraint_add')).toBeGreaterThan(5);
  });

  it('looks only among those it is asked to, and finds nothing for nonsense', () => {
    const only = searchOperators(all, 'add', { among: (o) => o.category === 'Film' });
    expect(only.length).toBeGreaterThan(1);
    expect(only.every((o) => o.category === 'Film')).toBe(true);
    expect(
      searchOperators(all, 'somebody waves', {
        among: (o) => o.category === 'Film',
        named: [{ operator: 'action.apply', score: 20 }],
      }).map((o) => o.id),
    ).not.toContain('action.apply');
    expect(search('qwertz')).toEqual([]);
    expect(searchOperators(all, '  ')).toHaveLength(all.length);
  });
});

describe('operatorSignature', () => {
  it('tells names, types, choices and defaults, and what may be left out', () => {
    expect(
      operatorSignature({
        type: 'object',
        properties: {
          object: { type: 'string' },
          kind: { enum: ['A', 'B'], default: 'A' },
          at: { type: 'array', prefixItems: [{ type: 'number' }, { type: 'number' }] },
          names: { type: 'array', items: { type: 'string' } },
          either: { anyOf: [{ type: 'number' }, { type: 'null' }] },
          many: { type: 'array', items: { anyOf: [{ type: 'number' }, { type: 'string' }] } },
          values: { type: 'object', additionalProperties: { type: 'number' } },
          only: { const: 3 },
        },
        required: ['object', 'kind', 'at'],
      }),
    ).toBe(
      'object: string, kind?: A|B = A, at: [number, number], names?: string[], either?: number or null, ' +
        'many?: (number or string)[], values?: {name: number}, only?: 3',
    );
    expect(operatorSignature(undefined)).toBe('');
    const long = operatorSignature({
      properties: { x: { enum: Array.from({ length: 80 }, (_, i) => `c${i}`) } },
    });
    expect(long).toMatch(/\|… 20 more$/);
  });

  it('is there for every operator, far shorter than its schema', () => {
    let [short, long] = [0, 0];
    for (const o of all) {
      const s = operatorSignature(o.parameters);
      expect(s, o.id).not.toMatch(/undefined|\[object/);
      short += s.length;
      long += JSON.stringify(o.parameters).length;
    }
    expect(short).toBeLessThan(long / 4);
  });
});

describe('firstSentence', () => {
  it('ends at the first full stop or colon that ends something', () => {
    expect(firstSentence('Adds 1.5 m of rope. It hangs.')).toBe('Adds 1.5 m of rope.');
    expect(firstSentence('Kinds: a, b')).toBe('Kinds:');
    expect(firstSentence('No end')).toBe('No end');
  });
});
