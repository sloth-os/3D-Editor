// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/preact';
import { SceneDoc, compareFilms, packPatch, takeBack } from '@3d-editor/core';
import { closeDialog, serverConfig, session, toasts } from '../src/app/store';
import type { ServerConfig } from '../src/app/server-config';
import { registry } from '../src/editor/editor';
import { FILE_MENU, availableItems } from '../src/editor/menus';
import { runOperator } from '../src/editor/runner';
import { VersionsDialog } from '../src/history/VersionsDialog';
import { registerVersionsUi } from '../src/history/ui-operators';
import { goBack, type Version } from '../src/history/versions';
import { dayLabel, differences, reason } from '../src/history/words';
import type { ProjectSession } from '../src/project/session';
import { filmSession } from './film-session';

/*
 * File > Versions in the browser, against the answers of the server (apps/server/test/integration/versions.test.ts);
 * both together in e2e/tests/versions.spec.ts.
 */

const run = (s: ProjectSession, id: string, params: unknown = {}) => {
  const r = runOperator(s, registry, id, params);
  if (!r.ok) throw new Error(`${id}: ${r.error}`);
};
const names = (s: ProjectSession) =>
  s.doc
    .listObjects()
    .filter((o) => !o.parent)
    .map((o) => o.name);

function connected(s: ProjectSession) {
  const keep = vi.fn();
  Object.assign(s, {
    provider: { enabled: true, keep, serverHolds: () => Promise.resolve(true) },
    awareness: { getLocalState: () => ({ user: { name: 'Ana P.' } }) },
  });
  return keep;
}

afterEach(() => {
  cleanup();
  closeDialog();
  session.value = null;
  serverConfig.value = null;
  toasts.value = [];
  vi.unstubAllGlobals();
});

const at = (time: string, more: Partial<Version> = {}): Version => ({
  id: 'a1b2c3d4e5f60718',
  time,
  name: null,
  why: 'auto',
  who: ['Ana P.'],
  shots: 34,
  seconds: 145.17,
  objects: 772,
  passing: true,
  ...more,
});

describe('what the window says', () => {
  it('names days and reasons', () => {
    const now = new Date(2026, 11, 28, 14, 5);
    const day = (d: number, h: number) => new Date(2026, 11, d, h).toISOString();
    expect(dayLabel(day(28, 0), now)).toBe('Today');
    expect(dayLabel(day(27, 23), now)).toBe('Yesterday');
    expect(dayLabel(day(24, 12), now)).toMatch(/24/);
    const label = (op: string) => (op === 'object.delete' ? 'Delete' : undefined);
    expect(reason('before object.delete', label)).toBe('Before “Delete”');
    expect(reason('before restore', label)).toBe('Before restore');
    expect(reason('approved 1-010, 1-020', label)).toBe('Approved 1-010, 1-020');
  });

  it('gives a row to each difference, once', () => {
    const s = filmSession(SceneDoc.create({ name: 'Film', empty: true }));
    run(s, 'desk.actor_add', { kind: 'woman', name: 'Mila' });
    for (const name of ['1-010', '1-020'])
      run(s, 'desk.shot_add', {
        name,
        from_view: { position: [0, -4, 1.5], target: [0, 0, 1], lens_mm: 35 },
        solve: false,
      });
    const was = SceneDoc.fromUpdate(s.doc.encodeState());
    run(s, 'object.delete', { objects: ['Mila'] });
    run(s, 'desk.shot_remove', { shots: ['1-020'] });
    const rows = differences({ ...compareFilms(was, s.doc), from: at('2026-12-28T14:05:00Z') });
    expect(rows.slice(0, 3).map((r) => [r.name, r.take])).toEqual([
      ['Mila', { things: ['Mila'] }],
      ['1-020', { shots: ['1-020'] }],
      ['1-010', { shots: ['1-010'] }],
    ]);
    expect(rows[2]!.text).toMatch(/no longer shows Mila/);
    expect(rows.filter((r) => r.text.includes('1-020'))).toEqual([]);
  });
});

describe('before an operator that replaces much', () => {
  it('the server is told to keep the project', () => {
    const s = filmSession(SceneDoc.create({ empty: true }));
    const keep = connected(s);
    run(s, 'desk.actor_add', { kind: 'woman', name: 'Mila' });
    run(s, 'mesh.primitive_cube_add', { name: 'Box' });
    run(s, 'object.delete', { objects: ['Box'] });
    expect(keep).not.toHaveBeenCalled();
    let there = false;
    keep.mockImplementation(() => (there = names(s).includes('Mila')));
    run(s, 'object.delete', { objects: ['Mila'] });
    expect(keep).toHaveBeenCalledWith('before object.delete');
    expect(there).toBe(true);
  });
});

describe('the window', () => {
  it('is in the File menu, and needs a server', () => {
    registerVersionsUi(registry);
    session.value = filmSession();
    const labels = () => availableItems(FILE_MENU()).map((i) => ('label' in i ? i.label : ''));
    expect(labels()).toContain('Versions…');
    expect(runOperator(session.value, registry, 'wm.versions').error).toMatch(/editor server/);
  });

  it('brings somebody back, and Ctrl+Z takes it away again', async () => {
    const s = filmSession(SceneDoc.create({ name: 'Film', empty: true }));
    connected(s);
    run(s, 'desk.actor_add', { kind: 'woman', name: 'Mila' });
    const was = SceneDoc.fromUpdate(s.doc.encodeState());
    run(s, 'object.delete', { objects: ['Mila'] });
    session.value = s;
    serverConfig.value = { features: {} } as ServerConfig;
    const v = at(new Date().toISOString(), { name: 'Good one', why: 'named' });
    const asked: [string, unknown][] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      const { pathname } = new URL(url, 'http://localhost');
      asked.push([`${init.method ?? 'GET'} ${pathname.split('/history')[1]}`, body]);
      if (pathname.endsWith('/compare'))
        return Promise.resolve(Response.json({ ...compareFilms(was, s.doc), from: v }));
      if (pathname.endsWith('/take')) {
        const r = takeBack(s.doc, was, { things: ['Mila'] }, (u) => SceneDoc.fromUpdate(u));
        return Promise.resolve(new Response(packPatch(r.patch, r.told, s.id) as Uint8Array<ArrayBuffer>));
      }
      return Promise.resolve(Response.json({ states: [v], total: 1 }));
    });
    const w = render(<VersionsDialog />);
    fireEvent.click(await w.findByTestId('versions-row'));
    await w.findByTestId('versions-changes');
    fireEvent.click(w.getByLabelText('Take back Mila'));
    await waitFor(() => expect(names(s)).toContain('Mila'), { timeout: 10_000 });
    expect(asked.find(([p]) => p.startsWith('POST'))).toEqual([
      `POST /${v.id}/take`,
      { things: ['Mila'], patch: true, who: 'Ana P.' },
    ]);
    await waitFor(() => expect(w.getByTestId('versions-summary').textContent).toMatch(/as it was then/));
    expect(toasts.value.at(-1)!.message).toMatch(/^Back: Mila/);
    s.undo.undo();
    expect(names(s)).not.toContain('Mila');
    s.undo.redo();
    expect(names(s)).toContain('Mila');
  });

  it('gives way to somebody who changes the same part of the project all the time', async () => {
    const s = filmSession(SceneDoc.create({ name: 'Film', empty: true }));
    connected(s);
    run(s, 'desk.actor_add', { kind: 'woman', name: 'Mila' });
    const was = SceneDoc.fromUpdate(s.doc.encodeState());
    const mila = s.doc.listObjects().find((o) => o.name === 'Mila')!.id;
    s.doc.updateObject(mila, { location: [1, 0, 0] });
    let asked = 0;
    let most = Infinity;
    vi.stubGlobal('fetch', () => {
      const r = takeBack(s.doc, was, { things: ['Mila'] }, (u) => SceneDoc.fromUpdate(u));
      if (++asked <= most) s.doc.updateObject(mila, { location: [1 + asked, 0, 0] });
      return Promise.resolve(new Response(packPatch(r.patch, r.told, s.id) as Uint8Array<ArrayBuffer>));
    });
    await expect(goBack(s, 'then', { take: { things: ['Mila'] } })).rejects.toThrow(/Nothing was written/);
    expect(asked).toBe(3);
    expect(s.doc.getObject(mila)!.location).toEqual([4, 0, 0]);
    most = asked + 1;
    expect((await goBack(s, 'then', { take: { things: ['Mila'] } })).taken).toEqual(['Mila']);
    expect(s.doc.getObject(mila)!.location).toEqual([0, 0, 0]);
  });
});
