import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createOperatorRegistry } from '../src/index';

const PAGE = readFileSync(new URL('../../../docs/film-effects.md', import.meta.url), 'utf8');
const registry = createOperatorRegistry();

/** The objects of a block of examples, each with the operator its last comment names. */
function examples(block: string): { id: string; params: unknown }[] {
  const out: { id: string; params: unknown }[] = [];
  let id = '';
  let text = '';
  for (const line of block.split('\n')) {
    const named = /^\/\/ (fx\.[a-z_]+)/.exec(line);
    if (named) id = named[1];
    if (/^\s*\/\//.test(line)) continue;
    text += `${line}\n`;
    try {
      out.push({ id, params: JSON.parse(text) });
      text = '';
    } catch {
      // goes on in the next line
    }
  }
  expect(text.trim(), 'an example that is no JSON').toBe('');
  return out;
}

describe('docs/film-effects.md', () => {
  it('shows calls that the operators take', () => {
    const blocks = [...PAGE.matchAll(/```jsonc\n([\s\S]*?)```/g)].map((m) => m[1]);
    const all = blocks.flatMap(examples);
    expect(all.length).toBeGreaterThan(15);
    for (const { id, params } of all) {
      const parsed = registry.get(id)!.schema.safeParse(params);
      expect(parsed.error?.message, `${id} ${JSON.stringify(params)}`).toBeUndefined();
    }
  });

  it('names every parameter of the operators of wind, water, cloth, ropes, soft things, swarms, crowds and energy', () => {
    for (const id of [
      'fx.wind',
      'fx.ocean_add',
      'fx.ocean_update',
      'fx.float',
      'fx.cloth_add',
      'fx.cloth_update',
      'fx.rope_add',
      'fx.soft_add',
      'fx.swarm',
      'fx.shatter',
      'fx.crowd',
      'fx.bolt',
      'fx.trail',
      'fx.dissolve',
    ]) {
      const at = PAGE.indexOf(`### \`${id}\``);
      expect(at, id).toBeGreaterThan(0);
      const section = PAGE.slice(at, PAGE.indexOf('\n#', at + 5));
      const { shape } = registry.get(id)!.schema as unknown as { shape: Record<string, unknown> };
      const known = id === 'fx.ocean_update' ? PAGE.slice(PAGE.indexOf('### `fx.ocean_add`')) : section;
      for (const name of Object.keys(shape)) expect(known, `${id}.${name}`).toContain(`\`${name}\``);
    }
  });
});
