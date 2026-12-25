import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as core from '@3d-editor/core';
import { createOperatorRegistry } from '@3d-editor/core';

/*
 * The pages on making a film (docs/film.md and docs/film-*.md) against the project: their links lead
 * somewhere, the operators and source files they name exist, and the Markdown keeps to the rules the
 * formatter does not check (*.md is prettier-ignored).
 */

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const DOCS = path.join(ROOT, 'docs');
const read = (file: string) => readFileSync(file, 'utf8');
const pages = readdirSync(DOCS)
  .filter((f) => /^film(-[a-z]+)?\.md$/.test(f))
  .map((f): [string, string] => [f, read(path.join(DOCS, f))]);

/** GitHub's anchor of a heading. */
const anchor = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/`|\*|\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-');
const anchorsOf = (doc: string) => new Set([...doc.matchAll(/^#+ (.+)$/gm)].map((m) => anchor(m[1])));
/** The page without its fenced code. */
const prose = (doc: string) => doc.replace(/^\s*```[\s\S]*?^\s*```\s*$/gm, '');
const codeSpans = (doc: string) => [...prose(doc).matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);

describe('the pages on making a film', () => {
  it('are all listed on the first one and in the README', () => {
    const first = read(path.join(DOCS, 'film.md'));
    const readme = read(path.join(ROOT, 'README.md'));
    expect(pages.length).toBeGreaterThan(1);
    for (const [name] of pages) {
      if (name !== 'film.md') expect(first, name).toContain(`](${name})`);
      expect(readme, name).toContain(`](docs/${name})`);
    }
  });

  it.each(pages)('%s: links lead to pages and headings that exist', (name, doc) => {
    for (const [, target] of prose(doc).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https?:/.test(target)) continue;
      const [file, hash] = target.split('#');
      const at = file ? path.resolve(DOCS, file) : path.join(DOCS, name);
      expect(existsSync(at), `${name}: ${target}`).toBe(true);
      if (hash) expect([...anchorsOf(read(at))], `${name}: ${target}`).toContain(hash);
    }
  });

  it.each(pages)('%s: names operators and files that exist', (name, doc) => {
    const ids = new Set(
      createOperatorRegistry()
        .list()
        .map((o) => o.id),
    );
    for (const code of codeSpans(doc)) {
      if (
        /^(film|sound|action|nla|mocap|character|fx|look|set|light_rig|texture|anim|pose)\.[a-z0-9_]+$/.test(
          code,
        ) &&
        // settings are named like that too: film.sets, film.tail
        !/^film\.(title|look|sets|aspect|tail|fade_\w+|mix|cast|scenes|burn_subtitles)$/.test(code)
      )
        expect(ids.has(code), `${name}: operator ${code}`).toBe(true);
      if (/^(packages|apps|examples|scripts|docs|e2e)\/[\w./-]+$/.test(code))
        expect(existsSync(path.join(ROOT, code)), `${name}: ${code}`).toBe(true);
    }
  });

  it.each(pages)('%s: the calls of its examples are what the operators take', (name, doc) => {
    const reg = createOperatorRegistry();
    for (const [, code] of doc.matchAll(/^\s*```json\n([\s\S]*?)^\s*```/gm)) {
      let calls: unknown;
      try {
        calls = JSON.parse(code!);
      } catch {
        continue; // shortened with …
      }
      if (!Array.isArray(calls)) continue;
      for (const { op, params, ...flat } of calls as { op?: string; params?: unknown }[]) {
        if (typeof op !== 'string') continue;
        const known = reg.get(op);
        expect(known, `${name}: ${op}`).toBeTruthy();
        const read = known!.schema.safeParse(params ?? flat);
        expect(read.success ? '' : `${name}: ${op}: ${read.error.message}`).toBe('');
      }
    }
  });

  it('names operators and functions of the departments that the code gives', () => {
    const page = read(path.join(DOCS, 'film.md'));
    const at = page.indexOf('| Folder ');
    const rows = page.slice(at, page.indexOf('\n\n', at)).split('\n').slice(2);
    expect(rows.length).toBeGreaterThan(6);
    const ids = createOperatorRegistry()
      .list()
      .map((o) => o.id);
    for (const row of rows) {
      const [folder, operators, given] = row
        .split('|')
        .slice(1)
        .map((c) => c.trim());
      expect(existsSync(path.join(ROOT, 'packages/core/src', folder!.replaceAll('`', ''))), folder).toBe(
        true,
      );
      for (const [, prefix] of operators!.matchAll(/`(\w+\.)\*`/g))
        expect(
          ids.some((id) => id.startsWith(prefix!)),
          `${folder}: ${prefix}*`,
        ).toBe(true);
      for (const [, name] of given!.matchAll(/`([A-Za-z_]\w*)`/g))
        expect(name! in core, `${folder}: ${name}`).toBe(true);
    }
  });

  it('counts what is ready-made as the code has it', () => {
    const size = (o: object) => Object.keys(o).length;
    const variants = Object.values(core.SET_KINDS).reduce((n, k) => n + size(k.variants), 0);
    const clips = [core.HUMAN_CLIPS.length, core.ANIMAL_CLIPS.length];
    const says: [doc: string, words: RegExp, numbers: number[]][] = [
      ['README.md', /(\d+) ready characters/, [size(core.CHARACTER_PRESETS)]],
      ['README.md', /(\d+) kinds of places in (\d+) variants/, [size(core.SET_KINDS), variants]],
      ['README.md', /(\d+) ready movements/, [clips[0]! + clips[1]!]],
      ['README.md', /(\d+) finished looks/, [size(core.LOOK_PRESETS)]],
      ['docs/features.md', /with (\d+) ready effects/, [size(core.EFFECT_PRESETS)]],
      ['docs/features.md', /(\d+) presets and numbers/, [size(core.CHARACTER_PRESETS)]],
      ['docs/features.md', /(\d+) haircuts/, [core.HAIR_STYLES.length - 1]],
      ['docs/features.md', /(\d+) kinds of places in (\d+) variants/, [size(core.SET_KINDS), variants]],
      [
        'docs/features.md',
        /one of (\d+) rigs, (\d+) ready looks/,
        [size(core.LIGHT_RIGS), size(core.LOOK_PRESETS)],
      ],
    ];
    for (const [doc, words, numbers] of says) {
      const said = words.exec(read(path.join(ROOT, doc)).replace(/\s+/g, ' '));
      expect(said?.slice(1).map(Number), `${doc}: ${words}`).toEqual(numbers);
    }
    // about as many operators as there are
    const [, about] = /about (\d+) operators/.exec(read(path.join(ROOT, 'README.md')))!;
    expect(Math.abs(Number(about) - createOperatorRegistry().list().length)).toBeLessThan(10);
  });

  it.each(pages)('%s: aligned tables, code spans on one line, prose within 100 columns', (_name, doc) => {
    let table: string[] = [];
    let fence = false;
    [...doc.split('\n'), ''].forEach((line, i) => {
      if (/^\s*```/.test(line)) fence = !fence;
      if (!fence && line.startsWith('|')) table.push(line);
      else {
        expect(new Set(table.map((l) => Array.from(l).length)).size, table[0]).toBeLessThanOrEqual(1);
        table = [];
      }
      if (fence || /^\s*```/.test(line) || line.startsWith('|')) return;
      expect((line.match(/`/g) ?? []).length % 2, `line ${i + 1}: ${line}`).toBe(0);
      if (Array.from(line).length <= 100) return;
      const rest = line.replace(/^\s*(?:[-*]|\d+\.)?\s*/, '').replace(/(`+)[\s\S]*?\1/g, 'x');
      expect(rest.trim(), `line ${i + 1}: ${line}`).not.toMatch(/ /);
    });
  });
});
