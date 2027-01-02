import * as Y from 'yjs';
import {
  Meanwhile,
  applyPatch,
  patchIsEmpty,
  readPatch,
  type DocPatch,
  type FilmCompared,
  type Told,
} from '@3d-editor/core';
import { apiUrl, authHeaders } from '../app/server-config';
import { requestJson, responseError } from '../io/store-client';
import type { ProjectSession } from '../project/session';

/*
 * The versions of the open project, kept by the editor server (docs/storage-and-sync.md "Versions"). What goes back
 * is worked out there and written here, into this tab's document, so that Ctrl+Z takes it back.
 */

/** A state of the project, as the server tells of it. */
export interface Version {
  id: string;
  /** ISO time. */
  time: string;
  name: string | null;
  why: string;
  who: string[];
  shots: number;
  seconds: number;
  objects: number;
  /** Goes by its age; false: stays until somebody removes it. */
  passing: boolean;
}

export type Compared = FilmCompared & { from: Version };
export type GoBack = { restore: { approved?: boolean } } | { take: { things?: string[]; shots?: string[] } };

/** How long the server gets to take what was changed here last. */
const HOLDS_MS = 10_000;
/** Times what goes back is asked for anew because the project changed meanwhile. */
const TRIES = 3;

const path = (s: ProjectSession, rest = ''): string =>
  `/api/projects/${encodeURIComponent(s.id)}/history${rest}`;
const of = (s: ProjectSession, v: string, rest = ''): string => path(s, `/${encodeURIComponent(v)}${rest}`);

/** The server has what was changed here: it answers about the project as it is shown. */
async function told(s: ProjectSession): Promise<void> {
  const p = s.provider;
  if (!p?.enabled || !(await p.serverHolds(Y.encodeStateVector(s.doc.ydoc), HOLDS_MS)))
    throw new Error('The editor server cannot be reached now: try again when the project is connected');
}

export const listVersions = (s: ProjectSession, signal?: AbortSignal) =>
  requestJson<{ states: Version[]; total: number }>(path(s, '?limit=1000'), 'Reading the versions', {
    signal,
  });

export async function saveVersion(s: ProjectSession, name: string): Promise<Version> {
  await told(s);
  return requestJson(path(s), 'Keeping the version', { method: 'POST', body: { name, who: nameOf(s) } });
}

export const renameVersion = (s: ProjectSession, v: string, name: string | null): Promise<Version> =>
  requestJson(of(s, v), 'Naming the version', { method: 'PATCH', body: { name } });

export const removeVersion = (s: ProjectSession, v: string): Promise<Version> =>
  requestJson(of(s, v), 'Removing the version', { method: 'DELETE' });

export async function compareVersion(s: ProjectSession, v: string, signal?: AbortSignal): Promise<Compared> {
  await told(s);
  return requestJson(of(s, v, '/compare'), 'Comparing the version', { signal });
}

export const openVersion = (s: ProjectSession, v: string): Promise<{ id: string; name: string }> =>
  requestJson(of(s, v, '/open'), 'Opening the version', { method: 'POST', body: {} });

/** Pictures of a shot in a version, or as it is (`v` null). */
export const shotPictures = (s: ProjectSession, v: string | null, shot: string): string =>
  apiUrl(
    `/api/projects/${encodeURIComponent(s.id)}/film/sheet?${new URLSearchParams({
      shots: shot,
      per_shot: '2',
      columns: '2',
      width: '320',
      ...(v ? { state: v } : {}),
    })}`,
  );

const nameOf = (s: ProjectSession): string | undefined =>
  (s.awareness.getLocalState() as { user?: { name?: string } } | null)?.user?.name || undefined;

/** Brings all of a version back, or some of it, as one step of this tab's undo. */
export async function goBack(s: ProjectSession, v: string, what: GoBack): Promise<Told> {
  const [kind, body] = 'restore' in what ? ['/restore', what.restore] : ['/take', what.take];
  const meanwhile = new Meanwhile(s.doc);
  try {
    for (let tries = 1; tries <= TRIES; tries++) {
      await told(s);
      meanwhile.start();
      const res = await fetch(apiUrl(of(s, v, kind)), {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, patch: true, who: nameOf(s) }),
      });
      if (!res.ok) throw await responseError(res, 'Going back');
      const r = readPatch<Told>(new Uint8Array(await res.arrayBuffer()), s.id);
      // somebody changed the same part of the project meanwhile: what was worked out would take that away
      if (meanwhile.meets(r.patch)) continue;
      write(s, r.patch);
      return r.told;
    }
  } finally {
    meanwhile.stop();
  }
  throw new Error(
    'Somebody is changing the same part of the project right now, and going back would undo that. Nothing was written: try again in a moment',
  );
}

function write(s: ProjectSession, patch: DocPatch): void {
  if (patchIsEmpty(patch)) return;
  s.undo.stopCapturing();
  applyPatch(s.doc, patch, s.doc.origin);
  s.undo.stopCapturing();
  s.state.selectedIds = s.state.selectedIds.filter((id) => s.doc.getObject(id));
  if (s.state.activeId && !s.doc.getObject(s.state.activeId)) s.state.activeId = null;
}
