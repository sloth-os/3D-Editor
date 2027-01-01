import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryFileStore, SceneDoc, type FileStore } from '@3d-editor/core';
import {
  HistoryStore,
  newStateId,
  packState,
  shownStates,
  stateFile,
  unpackState,
  type StateLine,
} from '../../src/history/store';
import { tooMany, within, without } from '../../src/history/thin';
import { openState } from '../../src/history/work';
import { DiskFileStore } from '../../src/persistence';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 28, 14, 5);
const LIMIT = 1e9;

const state = (age: number, more: Partial<StateLine> = {}): StateLine => {
  const id = newStateId();
  const time = NOW - age;
  return {
    id,
    time,
    name: null,
    why: 'auto',
    who: [],
    bytes: 100,
    file: stateFile(time, id),
    mark: id,
    shots: 1,
    seconds: 1,
    objects: 1,
    ...more,
  };
};
const ages = (lines: readonly StateLine[]) => lines.map((s) => NOW - s.time).sort((a, b) => a - b);

describe('which states stay', () => {
  it('keeps all of two hours, one an hour of a day, one a day of a month, one a week after', () => {
    // a state every ten minutes for a hundred days
    const all = Array.from({ length: (100 * DAY) / (10 * MIN) }, (_, i) => state(i * 10 * MIN));
    const gone = tooMany(all, NOW);
    const left = ages(all.filter((s) => !gone.has(s.id)));
    const count = (from: number, to: number) => left.filter((a) => a > from && a <= to).length;
    expect(count(-1, 2 * HOUR)).toBe(13);
    expect(count(2 * HOUR, DAY)).toBeGreaterThanOrEqual(22);
    expect(count(2 * HOUR, DAY)).toBeLessThanOrEqual(23);
    expect(count(DAY, 30 * DAY)).toBeGreaterThanOrEqual(29);
    expect(count(DAY, 30 * DAY)).toBeLessThanOrEqual(30);
    expect(count(30 * DAY, 100 * DAY)).toBeGreaterThanOrEqual(10);
    expect(count(30 * DAY, 100 * DAY)).toBeLessThanOrEqual(11);
  });

  it('thinned again and again comes to the same', () => {
    let lines: StateLine[] = [];
    for (let age = 3 * DAY; age >= 0; age -= 15 * MIN) {
      lines.push(state(age));
      lines = without(lines, tooMany(lines, NOW - age));
    }
    expect(tooMany(lines, NOW).size).toBe(0);
    expect(lines.length).toBeLessThan(9 + 23 + 3);
  });

  it('never lets go of what was named, published or approved', () => {
    const all = [
      state(40 * DAY, { name: 'First cut' }),
      state(40 * DAY + 1, { why: 'published Small Lights 1' }),
      state(40 * DAY + 2, { why: 'approved 1-010' }),
      state(40 * DAY + 3),
      state(40 * DAY + 4),
    ];
    expect(tooMany(all, NOW).size).toBe(1);
    expect(within(all, 1).map((s) => s.why)).toEqual(['auto', 'published Small Lights 1', 'approved 1-010']);
  });

  it('keeps a whole state that others are changes to, hidden', () => {
    const base = state(5 * DAY, { sv: 'AA==' });
    const next = state(1, { base: base.id });
    const left = without([base, next], new Set([base.id]));
    expect(left.map((s) => [s.id, !!s.hidden])).toEqual([
      [base.id, true],
      [next.id, false],
    ]);
    const newer = state(0, { sv: 'AA==' });
    expect(without([...left, newer], new Set([next.id])).map((s) => s.id)).toEqual([newer.id]);
  });

  it('lets the oldest go until all fit', () => {
    const all = [state(3), state(2), state(1)];
    expect(ages(within(all, 250))).toEqual([1, 2]);
    expect(within(all, 300)).toHaveLength(3);
  });
});

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

/** Storage that, as some WebDAV servers do, takes no notice of conditions. */
class Careless extends MemoryFileStore {
  override readonly atomicConditionalWrites = false as unknown as true;
  override write(p: string, data: Uint8Array) {
    return super.write(p, data);
  }
}

const stores: [string, () => Promise<FileStore>][] = [
  ['memory', () => Promise.resolve(new MemoryFileStore())],
  [
    'a folder',
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'history-'));
      dirs.push(dir);
      return new DiskFileStore(dir);
    },
  ],
  ['storage without conditions', () => Promise.resolve(new Careless())],
];

describe.each(stores)('states in %s', (_name, make) => {
  const folder = (id: string) => `/projects/${id}`;
  const doc = SceneDoc.create({ name: 'Film' });
  const add = async (store: HistoryStore, s: StateLine, update = doc.encodeState(), limit = LIMIT) => {
    const file = await packState(s, update);
    return store.add('p1', { ...s, bytes: file.length }, file, limit, NOW);
  };

  it('come back as they were, a change on top of a whole one', async () => {
    const store = new HistoryStore(await make(), folder);
    expect(await store.lines('p1')).toEqual([]);
    const scene = SceneDoc.create({ name: 'Film' });
    const base = state(2, { sv: Buffer.from(Y.encodeStateVector(scene.ydoc)).toString('base64') });
    await add(store, base, scene.encodeState());
    const vector = Y.encodeStateVector(scene.ydoc);
    scene.setScript('INT. SHED - DAY');
    const next = state(1, { base: base.id });
    await add(store, next, Y.encodeStateAsUpdate(scene.ydoc, vector));
    const lines = await store.lines('p1');
    expect(shownStates(lines).map((s) => s.id)).toEqual([next.id, base.id]);
    const then = await openState({ files: await store.files('p1', lines[1]!, lines) });
    expect(then.getScript()).toBe('INT. SHED - DAY');
    const first = await openState({ files: await store.files('p1', lines[0]!, lines) });
    expect(first.getScript()).toBe('');
  });

  it('of two servers that write at once are both there', async () => {
    const fs = await make();
    const [a, b] = [new HistoryStore(fs, folder), new HistoryStore(fs, folder)];
    const all = Array.from({ length: 8 }, (_, i) => state(i));
    await Promise.all(all.map((s, i) => add(i % 2 ? a : b, s)));
    await a.mend('p1', NOW + DAY);
    expect((await b.lines('p1')).map((s) => s.id).sort()).toEqual(all.map((s) => s.id).sort());
  });

  it('are not kept twice by two servers that see the same', async () => {
    const fs = await make();
    const store = new HistoryStore(fs, folder);
    await add(store, state(2, { mark: 'same' }));
    expect(await add(store, state(1, { mark: 'same' }))).toBeNull();
    expect((await fs.list('/projects/p1/history')).map((f) => f.name)).toHaveLength(2);
  });

  it('go with their files, and a lost line is found again', async () => {
    const fs = await make();
    const store = new HistoryStore(fs, folder);
    const [old, lost] = [state(3 * HOUR), state(HOUR)];
    await add(store, old);
    await add(store, lost);
    await store.change('p1', (lines) => lines.filter((s) => s.id !== old.id));
    const names = async () => (await fs.list('/projects/p1/history')).map((f) => f.name).sort();
    expect(await names()).toEqual([lost.file, 'index.json'].sort());
    // another server writes over the line
    const index = { version: 1, states: [] };
    await fs.write('/projects/p1/history/index.json', new TextEncoder().encode(JSON.stringify(index)));
    expect((await store.mend('p1', NOW)).map((s) => s.id)).toEqual([lost.id]);
    expect((await store.lines('p1')).map((s) => s.id)).toEqual([lost.id]);
  });

  it('reads the lines from the files when the list is broken', async () => {
    const fs = await make();
    const store = new HistoryStore(fs, folder);
    const s = state(HOUR);
    await add(store, s);
    await fs.write('/projects/p1/history/index.json', new TextEncoder().encode('{"version": 1, "sta'));
    expect((await store.lines('p1')).map((x) => x.id)).toEqual([s.id]);
  });
});

it('packs a state with its line, under a name every storage takes', async () => {
  const s = state(0);
  expect(s.file).toMatch(/^20261228T140500Z-[\da-f]{16}\.gz$/);
  const { line, update } = await unpackState(await packState(s, new Uint8Array([1, 2, 3])));
  expect(line).toEqual(s);
  expect([...update]).toEqual([1, 2, 3]);
});
