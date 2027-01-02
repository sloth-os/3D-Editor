import { signal } from '@preact/signals';
import {
  PROJECT_FILE_EXTENSION,
  PROJECT_FILE_MIME,
  SceneDoc,
  type LibraryItem,
  type RunResult,
  type Vec3,
} from '@3d-editor/core';
import { serverConfig, session, toast } from '../app/store';
import { apiUrl, authHeaders } from '../app/server-config';
import { runResult, viewport } from '../editor/editor';
import { downloadBytes } from '../io/import-export';
import { responseError } from '../io/store-client';
import { openProject, openStoredProject } from '../project/manager';
import type { ProjectSession } from '../project/session';
import { telemetry } from '../telemetry/telemetry';
import { dropPlace } from '../ui/assets/drop';
import { shelf } from './shelf';
import { libraryThread } from './thread';

/*
 * What is done with items and project files: bringing them into the open project (the operators library.append and
 * library.update run here, so that Ctrl+Z takes back what they did), and saving and opening whole projects.
 */

/** The items being brought in, by id. */
export const busyItems = signal<ReadonlySet<string>>(new Set());

function busy(id: string, on: boolean): void {
  const next = new Set(busyItems.peek());
  if (on) next.add(id);
  else next.delete(id);
  busyItems.value = next;
}

/** Lets the page show that something is at work before it holds the thread. */
export const painted = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'function') return void setTimeout(resolve, 0);
    // (a page in the background draws nothing and would wait for ever)
    const late = setTimeout(resolve, 100);
    requestAnimationFrame(() =>
      setTimeout(() => {
        clearTimeout(late);
        resolve();
      }, 0),
    );
  });

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Says what went wrong; for what a click started. */
export async function attempt<T>(what: string, run: () => Promise<T>): Promise<T | null> {
  const span = telemetry.startSpan(`library ${what}`);
  try {
    const out = await run();
    span.setOk();
    return out;
  } catch (err) {
    span.setError(messageOf(err));
    toast(`${what} failed: ${messageOf(err)}`, 'error', 6000);
    return null;
  } finally {
    span.end();
  }
}

interface AppendAnswer {
  things: { kind: string; name: string }[];
}

/** Runs library.append on a project file. The operator says itself why it refuses. */
export async function append(
  s: ProjectSession,
  file: Uint8Array,
  params: Record<string, unknown>,
): Promise<RunResult | null> {
  await painted();
  if (session.peek() !== s) throw new Error('the project was closed meanwhile');
  const res = runResult('library.append', params, 'ui', file);
  if (res?.ok) toast(`Added ${(res.result as AppendAnswer).things.map((t) => t.name).join(', ')}`);
  return res;
}

const origin = (item: LibraryItem) => ({
  from: item.from || item.name,
  item: item.id,
  revision: item.revision,
});

/** Brings an item in: to the 3D cursor, to `at`, or with its acting where it stood. */
export async function bringItem(item: LibraryItem, o: { at?: Vec3; motion?: boolean } = {}): Promise<void> {
  const s = session.peek();
  if (!s) return toast('Open a project first', 'warning');
  if (busyItems.peek().has(item.id)) return;
  busy(item.id, true);
  await attempt(`Adding ${item.name}`, async () => {
    const file = await shelf().file(item);
    // a set stays where it stood, a lamp at its height
    const at = item.kind === 'SET' ? undefined : o.at;
    const hangs = item.kind === 'LIGHT' || item.kind === 'EFFECT';
    await append(s, file, {
      ...origin(item),
      ...(o.motion ? { motion: true } : {}),
      ...(at ? { at, ...(hangs ? { keep_height: true } : {}) } : {}),
    });
  });
  busy(item.id, false);
}

/** Brings in the item a result of the model store names. */
export const bringStored = (id: string, at?: Vec3): Promise<unknown> =>
  attempt('Adding', async () => {
    const item = (await shelf().list()).find((i) => i.id === id);
    if (!item) throw new Error('the library does not have it any more');
    await bringItem(item, { at });
  });

/** Puts the item's version in the place of what the project has of it. */
export async function bringUpToDate(s: ProjectSession, object: string, item: LibraryItem): Promise<void> {
  if (busyItems.peek().has(item.id)) return;
  busy(item.id, true);
  await attempt(`Bringing ${item.name} up to date`, async () => {
    const file = await shelf().file(item);
    await painted();
    if (session.peek() !== s) return;
    const res = runResult('library.update', { object, ...origin(item) }, 'ui', file);
    if (res?.ok) toast(`${(res.result as { name: string }).name} is up to date with the library`);
  });
  busy(item.id, false);
}

/** The drag data of an item. */
export const ITEM_DRAG_TYPE = 'application/x-3d-editor-library';

/** The viewport's drop: an item lands where it is dropped. */
export function dropItem(e: DragEvent): boolean {
  const data = e.dataTransfer?.getData(ITEM_DRAG_TYPE);
  if (!data) return false;
  const item = JSON.parse(data) as LibraryItem;
  const engine = viewport.engine;
  const cursor = session.peek()?.state.cursorLocation ?? [0, 0, 0];
  const s = session.peek();
  if (!engine || !s) {
    void bringItem(item, { at: [cursor[0], cursor[1], cursor[2]] });
    return true;
  }
  const r = engine.canvas.getBoundingClientRect();
  const { location: at, settle } = dropPlace(s, engine, e.clientX - r.left, e.clientY - r.top);
  const was = s.state.selectedIds.join();
  void bringItem(item, { at }).then(() => {
    // (a set stays where it stood, a lamp at its height)
    if (['SET', 'LIGHT', 'EFFECT'].includes(item.kind) || s.state.selectedIds.join() === was) return;
    settle();
  });
  return true;
}

const fileName = (name: string): string =>
  `${name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').trim() || 'project'}${PROJECT_FILE_EXTENSION}`;

export const saveItemFile = (item: LibraryItem): Promise<unknown> =>
  attempt(`Saving ${item.name}`, async () =>
    downloadBytes(await shelf().file(item), fileName(item.name), PROJECT_FILE_MIME),
  );

/** The open project as a file, as it is in this browser now. */
export const saveCopy = (s: ProjectSession): Promise<unknown> =>
  attempt('Saving a copy', async () => {
    const shown = s.thumbnailProvider?.();
    const picture = shown?.startsWith('data:image/png;base64,')
      ? Uint8Array.from(atob(shown.slice(shown.indexOf(',') + 1)), (c) => c.charCodeAt(0))
      : null;
    const { file } = await libraryThread.pack(s.doc, picture);
    downloadBytes(file, fileName(s.doc.name), PROJECT_FILE_MIME);
  });

/** Opens a project file as a project of its own: made on the editor server when there is one, else here. */
export async function openFileAsProject(file: File): Promise<void> {
  if (serverConfig.peek()) {
    const res = await fetch(apiUrl('/api/projects/file'), {
      method: 'POST',
      headers: { ...authHeaders(), 'Content-Type': PROJECT_FILE_MIME },
      body: file,
    });
    if (!res.ok) throw await responseError(res, 'Opening the file');
    await openProject(((await res.json()) as { id: string }).id);
    return;
  }
  const { update, card } = await libraryThread.open(new Uint8Array(await file.arrayBuffer()));
  const doc = SceneDoc.fromUpdate(update);
  if (!doc.name || doc.name === 'Untitled')
    doc.setName(card?.name.trim() || file.name.replace(/\.[^.]+$/, '') || 'Untitled');
  await openStoredProject(doc);
}
