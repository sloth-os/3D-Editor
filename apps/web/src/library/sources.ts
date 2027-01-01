import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import { THING_KINDS, type Thing } from '@3d-editor/core';
import { requestBytes, requestJson } from '../io/store-client';
import { projectDbName } from '../project/local-index';
import type { ProjectListEntry } from '../project/manager';
import { resolveWebDAV } from '../storage/webdav';
import { SAVED_WITH, libraryThread, type Held } from './thread';

/*
 * What things are appended from: another project, read where it is (on the editor server, which then does the work,
 * on the WebDAV server, in this browser), or a project file.
 */

/** Things listed at the most: a large film has some hundred materials. */
const MOST = 5000;

export interface Source {
  key: string;
  /** Kept with what comes from it (library.append `from`). */
  name: string;
  things(): Promise<Thing[]>;
  /** Some of its things as a project file, and what was left behind. */
  take(things: string[], motion: boolean): Promise<{ file: Uint8Array; warnings: string[] }>;
}

/** What the editor server says it left behind (api/library.ts warningsHeader). */
function warningsOf(headers: Headers): string[] {
  try {
    const said: unknown = JSON.parse(decodeURIComponent(headers.get('x-warnings') ?? '[]'));
    return Array.isArray(said) ? said.map(String) : [];
  } catch {
    return [];
  }
}

const heldSource = (name: string, doc: Held): Source => ({
  key: doc.key,
  name,
  things: async () =>
    (await libraryThread.work(doc, { do: 'things', kinds: THING_KINDS, limit: MOST })).things,
  take: (things, motion) =>
    libraryThread.work(doc, { do: 'take', things, motion, name, picture: false, savedWith: SAVED_WITH }),
});

const serverSource = (p: ProjectListEntry): Source => {
  const path = `/api/projects/${encodeURIComponent(p.id)}`;
  return {
    key: `server ${p.id}`,
    name: p.name,
    things: async () =>
      (
        await requestJson<{ things: Thing[] }>(
          `${path}/things?kinds=${THING_KINDS.join(',')}&limit=${MOST}`,
          `Reading '${p.name}'`,
        )
      ).things,
    take: async (things, motion) => {
      const q = new URLSearchParams(things.map((t) => ['things', t]));
      q.set('picture', '0');
      if (motion) q.set('motion', '1');
      const { data, headers } = await requestBytes(`${path}/file?${q}`, `Taking things out of '${p.name}'`);
      return { file: data, warnings: warningsOf(headers) };
    },
  };
};

/** The state of a project this browser stores. */
async function storedHere(id: string): Promise<Uint8Array> {
  const doc = new Y.Doc();
  const idb = new IndexeddbPersistence(projectDbName(id), doc);
  try {
    await idb.whenSynced;
    return Y.encodeStateAsUpdate(doc);
  } finally {
    await idb.destroy();
    doc.destroy();
  }
}

export function projectSource(p: ProjectListEntry): Source {
  if (p.sources.includes('server')) return serverSource(p);
  return heldSource(p.name, {
    key: `project ${p.id}`,
    bytes: async () => {
      if (p.sources.includes('local')) return storedHere(p.id);
      const stored = await resolveWebDAV()?.store.loadDocument(p.id);
      if (!stored) throw new Error(`'${p.name}' has nothing stored yet`);
      return stored.update;
    },
  });
}

let files = 0;
export const fileSource = (file: File): Source =>
  heldSource(file.name.replace(/\.[^.]+$/, ''), {
    key: `file ${++files}`,
    bytes: async () => new Uint8Array(await file.arrayBuffer()),
  });
