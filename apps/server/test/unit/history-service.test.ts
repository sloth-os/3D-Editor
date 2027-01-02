import { beforeEach, describe, expect, it } from 'vitest';
import {
  SceneDoc,
  applyPatch,
  createEditorState,
  createOperatorRegistry,
  getShots,
  packPatch,
  takeBack,
  type OperatorContext,
} from '@3d-editor/core';
import { HistoryService, type BackTo } from '../../src/history/service';
import type { Room } from '../../src/sync/room';

/* Going back while others work on the project: finding, keeping and the render process are stood in for. */

const registry = createOperatorRegistry();
let doc: SceneDoc;
const run = (operator: string, params: object) => {
  const ctx = { doc, state: createEditorState(), origin: doc.origin, source: 'mcp', report: () => {} };
  const r = registry.run(ctx as unknown as OperatorContext, operator, params);
  if (!r.ok) throw new Error(r.error);
};
const addShot = (name: string, from: number) =>
  run('desk.shot_add', {
    name,
    from_view: { position: [0, -4, 1.5], target: [0, 0, 1], lens_mm: 35 },
    frame_start: from,
    frame_end: from + 47,
    solve: false,
  });
const names = () => getShots(doc).map((s) => s.name);
const open = (u: Uint8Array) => SceneDoc.fromUpdate(u);

/** The service for a project, with `during` done by somebody each time a change is worked out. */
function serviceWith(old: SceneDoc, during: (tries: number) => void) {
  let tries = 0;
  const service = Object.create(HistoryService.prototype) as HistoryService;
  Object.assign(service, {
    ctx: { log: { info: () => {} } },
    keptBefore: () => Promise.resolve({ id: 'then', before: { id: 'before' } }),
    workOut: async (_room: Room, _id: string, what: BackTo) => {
      const r = takeBack(doc, old, 'take' in what ? what.take : {}, open);
      await Promise.resolve();
      during(++tries);
      return { patch: packPatch(r.patch, r.told, 'p'), told: r.told, state: { id: 'then' } };
    },
  });
  const room = { id: 'p', scene: doc, destroyed: false } as unknown as Room;
  const what = { take: { shots: ['2'] } };
  return {
    tries: () => tries,
    goBack: () => service.goBack(room, 'then', what, (p) => applyPatch(doc, p)),
    patch: () => service.goBackPatch(room, 'then', what),
  };
}

beforeEach(() => {
  doc = SceneDoc.create({ name: 'Film', empty: true });
  addShot('1', 1);
  addShot('2', 49);
});

describe('going back while somebody works on the project', () => {
  it('writes what it worked out when they change something else', async () => {
    const old = open(doc.encodeState());
    run('film.shot', { shot: '2', speed: 2 });
    const s = serviceWith(old, () => run('object.light_add', { type: 'POINT', name: 'Lamp' }));
    const done = await s.goBack();
    expect(done.taken).toEqual(['shot 2']);
    expect(s.tries()).toBe(1);
    expect(doc.getShotFilm(getShots(doc)[1]!.id).speed).toBe(1);
    expect(doc.listObjects().some((o) => o.name === 'Lamp')).toBe(true);
  });

  it('works it out again when they change the same, and keeps what they did', async () => {
    const old = open(doc.encodeState());
    run('film.trim', { shot: '2', end_by: -8 });
    const s = serviceWith(old, (tries) => tries < 3 && addShot(`new ${tries}`, 100 + tries * 50));
    await s.goBack();
    expect(s.tries()).toBe(3);
    expect(names()).toEqual(['1', '2', 'new 1', 'new 2']);
    expect(getShots(doc)[1]!.frame_end).toBe(96);
  });

  it.each(['goBack', 'patch'] as const)(
    'is refused after the third time, with nothing written (%s)',
    async (way) => {
      const old = open(doc.encodeState());
      run('film.trim', { shot: '2', end_by: -8 });
      const s = serviceWith(old, (tries) => addShot(`new ${tries}`, 100 + tries * 50));
      await expect(s[way]()).rejects.toMatchObject({ code: 'CHANGED_MEANWHILE' });
      expect(names()).toEqual(['1', '2', 'new 1', 'new 2', 'new 3']);
      expect(getShots(doc)[1]!.frame_end).toBe(88);
    },
  );

  it('writes nothing into a shot that was approved meanwhile', async () => {
    const old = open(doc.encodeState());
    run('film.trim', { shot: '2', end_by: -8 });
    const s = serviceWith(old, (tries) => tries < 2 && run('film.approve', { shots: ['2'], by: 'Mara' }));
    await expect(s.goBack()).rejects.toThrow(/approved by Mara/);
    expect(getShots(doc)[1]!.frame_end).toBe(88);
  });
});
