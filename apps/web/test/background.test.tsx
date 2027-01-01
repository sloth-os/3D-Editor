import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { SceneDoc, createEditorState, createOperatorRegistry, getShots } from '@3d-editor/core';
import { dialog, dialogProps, session as openSession, toasts } from '../src/app/store';
import { backgroundRun, isSlow, runInBackground } from '../src/editor/background/run';
import { registry, run } from '../src/editor/editor';
import { lastRun } from '../src/editor/runner';
import { BackgroundCard } from '../src/ui/BackgroundCard';
import { NewFilm } from '../src/film/story/NewFilm';
import type { ProjectSession } from '../src/project/session';
import { filmSession } from './film-session';

/* Operators that run in a worker (docs/film-interface.md, "What takes long"); here its stand-in on the page. */

const SCRIPT = 'INT. HUT - NIGHT\n\nMARA (40) sits by the stove.\n\nMARA\nIt is late.\n';

let s: ProjectSession;
beforeEach(() => {
  s = filmSession(SceneDoc.create({ empty: true }));
  openSession.value = s;
});
afterEach(() => {
  cleanup();
  openSession.value = null;
  dialog.value = null;
});

describe('an operator in the background', () => {
  it('leaves what it leaves on the page: the same change, answer and selection, one step of the undo', async () => {
    const before = s.undo.undoStack.length;
    const r = await runInBackground(s, 'set.create', { kind: 'STAGE', variant: 'STUDIO', name: 'Hut' });
    expect(r).toMatchObject({ ok: true, params: { kind: 'STAGE', name: 'Hut' } });
    const { root } = r!.result as { root: string };
    expect(s.doc.getObject(root)?.name).toBe('Hut');
    expect(s.undo.undoStack.length).toBe(before + 1);
    expect(lastRun.value).toMatchObject({ id: 'set.create', undoStep: true });
    expect(lastRun.value!.created).toContain(root);

    const reg = createOperatorRegistry();
    const doc = SceneDoc.create({ empty: true });
    const state = createEditorState();
    reg.run({ doc, state, origin: doc.origin, source: 'test', report: () => undefined }, 'set.create', {
      kind: 'STAGE',
      variant: 'STUDIO',
      name: 'Hut',
    });
    const names = (d: SceneDoc) =>
      d
        .listObjects()
        .map((o) => o.name)
        .sort();
    expect(names(s.doc)).toEqual(names(doc));

    s.undo.undo();
    expect(s.doc.listObjects()).toEqual([]);
    s.undo.redo();
    expect(names(s.doc)).toEqual(names(doc));
  });

  it('keeps what was done meanwhile, and its own step is undone alone', async () => {
    const made = runInBackground(s, 'set.create', { kind: 'STAGE', variant: 'STUDIO', name: 'Hut' });
    run('mesh.primitive_cube_add');
    const cube = s.doc.listObjects()[0].id;
    await made;
    expect(s.doc.listObjects().length).toBeGreaterThan(2);
    s.undo.undo();
    expect(s.doc.listObjects().map((o) => o.id)).toEqual([cube]);
  });

  it('runs one at a time, says what it is at, and changes nothing when it is stopped', async () => {
    render(<BackgroundCard />);
    const first = runInBackground(s, 'set.create', { kind: 'STAGE', variant: 'STUDIO' });
    await waitFor(() => screen.getByTestId('background-run'));
    expect(screen.getByTestId('background-run').textContent).toContain('Set');
    expect(await runInBackground(s, 'film.check')).toBeNull();
    expect(toasts.value.at(-1)?.message).toContain('still at work');
    fireEvent.click(screen.getByTestId('background-stop'));
    expect(await first).toBeNull();
    expect(backgroundRun.value).toBeNull();
    await new Promise((r) => setTimeout(r, 30));
    expect(s.doc.listObjects()).toEqual([]);
    expect(s.undo.undoStack.length).toBe(0);
  });

  it('tells what an operator refuses, and why a worker failed', async () => {
    const r = await runInBackground(s, 'film.perform');
    expect(r).toMatchObject({ ok: false });
    expect(r!.error).toContain('no script');
    const broken = () =>
      ({
        onmessage: null,
        onerror: null,
        postMessage: () => {
          throw new Error('no memory');
        },
        terminate: () => undefined,
      }) as never;
    expect(await runInBackground(s, 'film.check', {}, 'ui', broken)).toMatchObject({
      ok: false,
      error: expect.stringContaining('no memory'),
    });
    expect(backgroundRun.value).toBeNull();
  });

  it('is for operators there are', () => {
    for (const id of ['film.quickstart', 'texture.dress', 'light_rig.auto']) expect(isSlow(id)).toBe(true);
    expect(isSlow('film.quickstart') && registry.has('film.quickstart')).toBe(true);
    expect(isSlow('film.title')).toBe(false);
  });
});

describe('the window New film', () => {
  it('makes the film of the script there is, as far as one says', { timeout: 60_000 }, async () => {
    run('film.script_set', { text: SCRIPT });
    dialogProps.value = { here: true };
    dialog.value = 'new-film';
    render(<NewFilm here />);
    expect(screen.getByTestId('new-film').textContent).toContain('1 scene, 1 person');
    fireEvent.change(screen.getByTestId('new-film-to'), { target: { value: 'SHOTS' } });
    expect(screen.queryByTestId('new-film-look')).toBeNull();
    fireEvent.click(screen.getByTestId('new-film-make'));
    await waitFor(() => expect(getShots(s.doc).length).toBeGreaterThan(0), { timeout: 50_000 });
    expect(dialog.value).toBeNull();
    expect(s.doc.getFilm().scenes['1'].set).toBeTruthy();
  });
  it('offers the ready stories and an empty page', () => {
    render(<NewFilm />);
    fireEvent.click(screen.getByTestId('new-film-own'));
    expect(screen.queryByTestId('new-film-to')).toBeNull();
    expect(screen.getByTestId('new-film-make').textContent).toBe('Begin to write');
    fireEvent.click(screen.getByTestId('new-film-space'));
    expect(screen.getByTestId('new-film-make').textContent).toBe('Make it');
  });
});
