import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  SceneDoc,
  createEditorState,
  createOperatorRegistry,
  getModifierDef,
  isClosedManifold,
  listModifierDefs,
  validateMesh,
  type OperatorContext,
} from '@3d-editor/core';

/*
 * docs/modelling.md against the code: the tools and parameters of its tables exist, no tool of Edit Mode is
 * missing, its links lead somewhere, and its example makes what it says.
 */

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const page = readFileSync(path.join(ROOT, 'docs/modelling.md'), 'utf8');
const registry = createOperatorRegistry();
const rows = page
  .split('\n')
  .filter((l) => l.startsWith('| `'))
  .map((l) =>
    l
      .split(' | ')
      .slice(0, 2)
      .map((cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!)),
  );
const keysOf = (schema: unknown): string[] =>
  Object.keys((schema as { shape?: Record<string, unknown> }).shape ?? {});

describe('the page on modelling', () => {
  it('names tools and parameters that exist', () => {
    let tools = 0;
    for (const [names, params] of rows) {
      const known = new Set<string>();
      for (const name of names!) {
        const op = registry.get(name);
        const modifier = getModifierDef(name);
        expect(Boolean(op ?? modifier), name).toBe(true);
        for (const k of keysOf(op?.schema ?? modifier?.schema)) known.add(k);
        tools++;
      }
      for (const p of params!) expect(known.has(p), `${names!.join(', ')}: ${p}`).toBe(true);
    }
    expect(tools).toBeGreaterThan(70);
  });

  it('leaves out no tool of Edit Mode', () => {
    const missing = registry
      .list()
      .map((o) => o.id)
      .filter((id) => /^(mesh|transform)\.(?!primitive_)/.test(id) && !page.includes(`\`${id}\``));
    expect(missing).toEqual([]);
  });

  it('has links that lead somewhere, and is linked itself', () => {
    const anchors = [...page.matchAll(/^#+ (.+)$/gm)].map((m) => m[1]!.toLowerCase().replace(/[^\w]+/g, '-'));
    for (const [, target] of page.matchAll(/\]\(([^)\s]+)\)/g)) {
      const [file, hash] = target!.split('#');
      if (file) expect(existsSync(path.join(ROOT, 'docs', file)), target).toBe(true);
      else expect(anchors, target).toContain(hash);
    }
    for (const doc of ['README.md', 'docs/features.md', 'docs/agent-guide.md'])
      expect(readFileSync(path.join(ROOT, doc), 'utf8'), doc).toContain('modelling.md)');
  });

  it('has an example that makes a wall with an opening', () => {
    const [, code] = /```json\n([\s\S]*?)```/.exec(page)!;
    const doc = SceneDoc.create({ empty: true });
    const ctx: OperatorContext = {
      doc,
      state: createEditorState(),
      origin: doc.origin,
      source: 'test',
      report: () => undefined,
    };
    for (const { op, params } of JSON.parse(code!) as { op: string; params?: unknown }[]) {
      const r = registry.run(ctx, op, params);
      expect(r.ok ? '' : `${op}: ${r.error}`).toBe('');
    }
    const mesh = doc.getMesh(doc.resolveObject('Wall')!.data!)!;
    expect(validateMesh(mesh)).toEqual([]);
    expect(isClosedManifold(mesh)).toBe(true);
    // nothing stands in the opening, and its rim in front is wider than at the back
    const inside = (y: number) => {
      const xs: number[] = [];
      for (let v = 0; v < mesh.positions.length; v += 3)
        if (Math.abs(mesh.positions[v + 1]! - y) < 1e-6 && Math.abs(mesh.positions[v]!) < 1)
          xs.push(mesh.positions[v]!);
      return Math.max(...xs);
    };
    expect(inside(0.2)).toBeCloseTo(0.5, 6);
    expect(inside(-0.2)).toBeCloseTo(0.56, 6);
  });

  it('counts the types of modifiers right where other pages do', () => {
    const n = listModifierDefs().length;
    for (const doc of ['README.md', 'docs/features.md', 'docs/mcp.md', 'docs/agent-guide.md']) {
      const said = /(\d+)\s+(?:modifier\s+)?types(?:,| above| with label)/.exec(
        readFileSync(path.join(ROOT, doc), 'utf8'),
      );
      expect(Number(said?.[1]), doc).toBe(n);
    }
  });
});
