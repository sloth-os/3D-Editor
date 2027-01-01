// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import {
  createOperatorRegistry,
  originOf,
  packProjectFile,
  readProjectFile,
  SceneDoc,
  type LibraryItem,
} from '@3d-editor/core';
import type { ServerConfig } from '../src/app/server-config';
import { closeDialog, dialog, dialogProps, serverConfig, session, toasts } from '../src/app/store';
import { registry } from '../src/editor/editor';
import { runOperator } from '../src/editor/runner';
import { FILE_MENU, OBJECT_MENU, availableItems } from '../src/editor/menus';
import { importFiles } from '../src/io/import-export';
import { dropItem, ITEM_DRAG_TYPE } from '../src/library/bring';
import { assetView, libraryModule } from '../src/library/hook';
import { LibraryDialog, type LibraryDialogProps } from '../src/library/LibraryDialogs';
import { LibraryRow } from '../src/library/LibraryRow';
import { LibraryShelf } from '../src/library/LibraryShelf';
import { refreshShelf, shelf, shelfState } from '../src/library/shelf';
import { projectSource } from '../src/library/sources';
import { registerLibraryUi } from '../src/library/ui-operators';
import type { ProjectListEntry } from '../src/project/manager';
import type { ProjectSession } from '../src/project/session';
import { BrowserFileStore } from '../src/storage/idb-files';
import { AssetBrowser } from '../src/ui/assets/AssetBrowser';
import { filmSession } from './film-session';

/*
 * The library in the browser without an editor server: kept in IndexedDB (fake-indexeddb), its worker's code run on
 * the page. With the server: apps/server/test/integration/library.test.ts and e2e/tests/library.spec.ts.
 */

const run = (s: ProjectSession, id: string, params: unknown = {}) => {
  const r = runOperator(s, registry, id, params);
  if (!r.ok) throw new Error(`${id}: ${r.error}`);
  return r.result as Record<string, unknown>;
};
const names = (s: ProjectSession) => s.doc.listObjects().map((o) => o.name);
const find = (s: ProjectSession, name: string) => s.doc.listObjects().find((o) => o.name === name)!;
const said = () => toasts.value.map((t) => `${t.level}: ${t.message}`);
const long = { timeout: 30_000 };

/** A project with somebody in it. */
function village(): ProjectSession {
  const s = filmSession(SceneDoc.create({ name: 'The Village', empty: true }));
  run(s, 'desk.actor_add', { kind: 'woman', name: 'Mila' });
  run(s, 'mesh.primitive_cube_add', { name: 'Chest', location: [3, 0, 0.5], size: 1 });
  return s;
}

const open = (props: LibraryDialogProps) => render(<LibraryDialog {...props} />);

async function emptyLibrary(): Promise<void> {
  await new BrowserFileStore().remove('library');
  shelfState.value = { items: null, error: null, loading: false };
  await refreshShelf();
}

beforeEach(async () => {
  toasts.value = [];
  await emptyLibrary();
});
afterEach(() => {
  cleanup();
  closeDialog();
  session.value = null;
  assetView.value = 'models';
  libraryModule.load = null;
  vi.restoreAllMocks();
});

/** Keeps what is active of `s` in the library through the window. */
async function keep(s: ProjectSession, name: string, tags = '', over = false): Promise<LibraryItem> {
  session.value = s;
  const w = open({ view: 'save' });
  await refreshShelf();
  if (name) fireEvent.input(w.getByTestId('library-save-name'), { target: { value: name } });
  fireEvent.input(w.getByTestId('library-save-tags'), { target: { value: tags } });
  if (over) fireEvent.click(await w.findByTestId('library-save-replace'));
  fireEvent.click(w.getByTestId('library-save-run'));
  await waitFor(() => expect(w.getByTestId('library-saved')).toBeTruthy(), long);
  w.unmount();
  return shelfState.value.items!.find((i) => !name || i.name === name)!;
}

describe('files kept in the browser', () => {
  it('are listed by folder, read, replaced and removed with their folder', async () => {
    const fs = new BrowserFileStore();
    await fs.write('/a/one/x.txt', new Uint8Array([1]));
    await fs.write('/a/one/y.txt', new Uint8Array([2]));
    await fs.write('/a/two.txt', new Uint8Array([3]));
    await fs.write('/ab/three.txt', new Uint8Array([4]));
    expect(await fs.list('/a')).toEqual([
      { name: 'one', isDir: true },
      { name: 'two.txt', isDir: false },
    ]);
    await fs.write('/a/one/x.txt', new Uint8Array([9]));
    expect([...(await fs.read('a/one/x.txt'))!.data]).toEqual([9]);
    await fs.remove('/a/one');
    expect(await fs.read('/a/one/x.txt')).toBeNull();
    expect((await fs.list('/a')).map((e) => e.name)).toEqual(['two.txt']);
    expect(await fs.list('/ab')).toHaveLength(1);
    await fs.remove('/a');
    await fs.remove('/ab');
  });
});

describe('a browser that keeps no files', () => {
  it('says so, and is asked again the next time', async () => {
    const real = globalThis.indexedDB;
    vi.resetModules();
    const fresh = new (await import('../src/storage/idb-files')).BrowserFileStore();
    const no = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
    vi.stubGlobal('indexedDB', { open: no });
    await expect(fresh.list('/library')).rejects.toThrow(/keeps no files for this page.*insecure/);
    vi.stubGlobal('indexedDB', real);
    expect(await fresh.list('/library')).toEqual([]);
    vi.unstubAllGlobals();
  });
});

describe('the library', () => {
  it('keeps the whole figure for a part of it, shows it as a card and adds it at the 3D cursor', async () => {
    const s = village();
    // a part of her is selected
    const part = s.doc.listObjects().find((o) => o.parent === find(s, 'Mila').id)!;
    s.state.selectedIds = [part.id];
    s.state.activeId = part.id;
    session.value = s;
    const w = open({ view: 'save' });
    expect((w.getByTestId('library-save-name') as HTMLInputElement).value).toBe('Mila');
    w.unmount();
    const item = await keep(s, 'Mila', 'Village, people');
    expect(item).toMatchObject({
      kind: 'CHARACTER',
      tags: ['village', 'people'],
      picture: true,
      revision: 1,
    });

    const other = filmSession(SceneDoc.create({ name: 'Another Film', empty: true }));
    other.state.cursorLocation = [2, 1, 0];
    session.value = other;
    render(<LibraryShelf />);
    fireEvent.input(screen.getByTestId('library-search'), { target: { value: 'nobody' } });
    expect(screen.getByTestId('library-none')).toBeTruthy();
    fireEvent.input(screen.getByTestId('library-search'), { target: { value: 'village' } });
    fireEvent.click(screen.getByTestId('library-add-Mila'));
    await waitFor(() => expect(said()).toContain('info: Added Mila'), long);
    const mila = find(other, 'Mila');
    expect(mila.location.slice(0, 2)).toEqual([2, 1]);
    expect(originOf(mila)).toMatchObject({ project: 'The Village', item: item.id, revision: 1 });
    other.undo.undo();
    expect(names(other)).toEqual([]);

    // dropped into the viewport: without one here, at the cursor
    const data = JSON.stringify(item);
    const dt = { getData: (t: string) => (t === ITEM_DRAG_TYPE ? data : '') };
    expect(dropItem({ dataTransfer: dt } as unknown as DragEvent)).toBe(true);
    await waitFor(() => expect(names(other)).toContain('Mila'), long);
    expect(dropItem({ dataTransfer: { getData: () => '' } } as unknown as DragEvent)).toBe(false);
  }, 60_000);

  it('asks before it replaces, and brings a project up to date with what was replaced', async () => {
    const s = village();
    s.state.selectedIds = [find(s, 'Chest').id];
    s.state.activeId = find(s, 'Chest').id;
    await keep(s, '');
    const film = filmSession(SceneDoc.create({ name: 'Film', empty: true }));
    session.value = film;
    const shown = render(<LibraryShelf />);
    fireEvent.click(shown.getByTestId('library-add-Chest'));
    await waitFor(() => expect(names(film)).toContain('Chest'), long);
    shown.unmount();
    const chest = () => find(film, 'Chest');
    const row = () => render(<LibraryRow s={film} root={chest().id} origin={originOf(chest())!} />);
    let r = row();
    await waitFor(() =>
      expect(r.getByTestId('object-library').textContent).toMatch(/The Village.*up to date/),
    );
    r.unmount();

    // the name is taken: it is kept again only when that is wanted
    session.value = s;
    run(s, 'object.modifier_add', { type: 'BEVEL' });
    const w = open({ view: 'save' });
    await w.findByTestId('library-save-replace');
    expect((w.getByTestId('library-save-run') as HTMLButtonElement).disabled).toBe(true);
    w.unmount();
    expect((await keep(s, '', '', true)).revision).toBe(2);

    session.value = film;
    r = row();
    fireEvent.click(await r.findByTestId('object-library-update'));
    await waitFor(() => expect(said()).toContain('info: Chest is up to date with the library'), long);
    expect(chest().modifiers.map((m) => m.type)).toEqual(['BEVEL']);
    expect(originOf(chest())!.revision).toBe(2);
  }, 60_000);

  it('gives an item another name and tags, saves it as a file, and throws it away after asking', async () => {
    const s = village();
    s.state.activeId = find(s, 'Chest').id;
    const item = await keep(s, 'Chest');
    const shown = render(<LibraryShelf />);
    const entry = async (name: string, label: string) => {
      fireEvent.click(shown.getByTestId(`library-menu-${name}`));
      fireEvent.click(within(await shown.findByRole('menu')).getByText(label));
    };
    await entry('Chest', 'Rename and Tags…');
    expect(dialogProps.value).toMatchObject({ view: 'item', item: { id: item.id } });
    const d = open({ view: 'item', item });
    fireEvent.input(d.getByTestId('library-item-name'), { target: { value: 'Sea Chest' } });
    fireEvent.input(d.getByTestId('library-item-tags'), { target: { value: 'Sea, wood, sea' } });
    fireEvent.click(d.getByTestId('library-item-save'));
    await waitFor(() => expect(shelfState.value.items![0].name).toBe('Sea Chest'));
    expect(shelfState.value.items![0].tags).toEqual(['sea', 'wood']);
    d.unmount();
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    await entry('Sea Chest', 'Throw Away…');
    expect(ask).toHaveBeenCalledOnce();
    expect(await shelf().list()).toHaveLength(1);
    ask.mockReturnValue(true);
    await entry('Sea Chest', 'Throw Away…');
    await waitFor(() => expect(shown.getByTestId('library-empty')).toBeTruthy());
    vi.unstubAllGlobals();
  }, 60_000);
});

describe('where the library is', () => {
  it('is read again when the editor server is found later', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(String(url));
      return new Response(JSON.stringify({ items: [], total: 0, more: 0 }));
    });
    expect(shelf().where).toBe('in this browser');
    serverConfig.value = { version: '1', features: {}, webdav: null } as unknown as ServerConfig;
    expect(shelf().where).toBe('on the editor server');
    await waitFor(() => expect(asked.some((u) => u.includes('/api/library'))).toBe(true));
    // what the server does not have as it is here is not kept from there
    await expect(
      shelf().save(village(), { thing: 'x', name: 'x', tags: [], replace: false }),
    ).rejects.toThrow(/not synced with the editor server/);
    serverConfig.value = null;
    vi.unstubAllGlobals();
  });
});

describe('another project on the editor server', () => {
  it('is read there, without a picture, and what it leaves behind is said', async () => {
    const asked: string[] = [];
    const said = ["The movement of 'Mila' has to do with 'Jörg'"];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(String(url));
      const headers = { 'x-warnings': encodeURIComponent(JSON.stringify(said)) };
      return new Response(Uint8Array.of(1, 2), { headers });
    });
    const p = { id: 'p1', name: 'The Village', sources: ['server'] } as unknown as ProjectListEntry;
    const taken = await projectSource(p).take(['Mila', 'Chest, red'], true);
    expect(taken).toEqual({ file: Uint8Array.of(1, 2), warnings: said });
    const q = new URL(asked[0], 'http://x').searchParams;
    expect(q.getAll('things')).toEqual(['Mila', 'Chest, red']);
    expect([q.get('motion'), q.get('picture')]).toEqual(['1', '0']);
    vi.unstubAllGlobals();
  });
});

describe('a project file', () => {
  const file = (s: ProjectSession) =>
    new File([packProjectFile(s.doc.encodeState(), { name: s.doc.name }) as BlobPart], 'village.3dproject');

  it('offers what is in it by kind; several things come in as one step', async () => {
    const film = filmSession(SceneDoc.create({ name: 'Film', empty: true }));
    session.value = film;
    const w = open({ view: 'append', file: file(village()) });
    fireEvent.click(within(await w.findByTestId('append-thing-Mila', {}, long)).getByRole('checkbox'));
    fireEvent.input(w.getByTestId('append-search'), { target: { value: 'chest' } });
    expect(w.queryByTestId('append-thing-Mila')).toBeNull();
    fireEvent.click(within(w.getByTestId('append-thing-Chest')).getByRole('checkbox'));
    expect(w.getByTestId('append-count').textContent).toBe('2 chosen');
    fireEvent.click(w.getByTestId('append-run'));
    await waitFor(() => expect(names(film)).toEqual(expect.arrayContaining(['Mila', 'Chest'])), long);
    expect(originOf(find(film, 'Chest'))).toMatchObject({ project: 'village', kind: 'OBJECT' });
    film.undo.undo();
    expect(names(film)).toEqual([]);
  }, 60_000);

  it('is asked about when it is dropped, and never read as a model', async () => {
    const f = file(village());
    await importFiles([f]);
    expect(dialog.value).toBeNull();
    libraryModule.load = () => import('../src/library');
    await importFiles([f]);
    expect(dialog.value).toBe('library');
    expect(dialogProps.value).toEqual({ view: 'open', file: f });
    const w = open({ view: 'open', file: f });
    await waitFor(() =>
      expect(w.getByTestId('library-open').textContent).toMatch(/The Village: a whole project/),
    );
    // nothing is open that could take something from it
    expect((w.getByTestId('open-file-take') as HTMLButtonElement).disabled).toBe(true);
    const bad = open({ view: 'open', file: new File(['nothing'], 'x.3dproject') });
    await waitFor(() => expect(bad.getAllByTestId('library-dialog-error').length).toBe(1));
  });

  it('is what Save a Copy saves: the project as it is here', async () => {
    const s = village();
    const saved: Blob[] = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => (saved.push(b as Blob), 'blob:x'));
    const { saveCopy } = await import('../src/library/bring');
    await saveCopy(s);
    const r = readProjectFile(new Uint8Array(await saved[0].arrayBuffer()));
    expect(r.card.name).toBe('The Village');
    expect(SceneDoc.fromUpdate(r.update).listObjects()).toHaveLength(s.doc.listObjects().length);
  });
});

describe('the editor with and without the library', () => {
  it('offers it in the menus and the Assets tab only where the page has it', async () => {
    session.value = village();
    const labels = () =>
      [...availableItems(FILE_MENU()), ...availableItems(OBJECT_MENU())].map((i) => i.label);
    expect(labels()).not.toContain('Append…');
    const bare = render(<AssetBrowser />);
    expect(bare.queryByTestId('asset-views')).toBeNull();
    bare.unmount();

    const reg = createOperatorRegistry();
    registerLibraryUi(reg);
    for (const id of ['library.save_dialog', 'wm.append', 'wm.save_copy', 'wm.open_file'])
      expect(reg.get(id)?.uiOnly).toBe(true);
    libraryModule.load = () => import('../src/library');
    const w = render(<AssetBrowser />);
    fireEvent.click(w.getByTestId('asset-view-library'));
    await waitFor(() => expect(w.getByTestId('library-empty')).toBeTruthy(), long);
    expect(w.queryByTestId('asset-search')).toBeNull();
  });
});
