import {
  libraryWork,
  openDocument,
  openProjectFile,
  packProjectFile,
  type LibraryWork,
  type SceneDoc,
} from '@3d-editor/core';
import type { Answer } from '../playback/doc-thread';

/*
 * What the page asks of the library's worker: to hold a document (a stored project or a project file), to list its
 * things or take some out of it, to pack a project, to open a file. What the editor server does in its render
 * processes, for projects and libraries it does not have.
 */

export type LibraryRequest = { id: number } & (
  | { type: 'hold'; key: string; bytes: Uint8Array }
  | { type: 'work'; key: string; work: LibraryWork }
  | { type: 'pack'; state: Uint8Array; name: string; picture: Uint8Array | null; savedWith: string }
  | { type: 'open'; bytes: Uint8Array }
);

const buffersOf = (v: object): ArrayBuffer[] => [
  ...new Set(
    Object.values(v)
      .filter((x): x is Uint8Array => x instanceof Uint8Array)
      .map((x) => x.buffer as ArrayBuffer),
  ),
];

/** Answers the requests: in the worker, and on the page where there are no workers. */
export function serveLibrary(
  post: (a: Answer, transfer: Transferable[]) => void,
): (r: LibraryRequest) => void {
  let held: { key: string; doc: SceneDoc } | null = null;
  const answer = (r: LibraryRequest): object => {
    switch (r.type) {
      case 'hold': {
        held?.doc.destroy();
        held = null;
        const { doc, card } = openDocument(r.bytes);
        held = { key: r.key, doc };
        return { name: card?.name ?? doc.name };
      }
      case 'work':
        if (held?.key !== r.key) throw new Error('The project is not held any more: try again');
        return libraryWork(held.doc, r.work);
      case 'pack':
        return {
          file: packProjectFile(r.state, { name: r.name, picture: r.picture, savedWith: r.savedWith }),
        };
      case 'open':
        return openProjectFile(r.bytes);
    }
  };
  return (r) => {
    try {
      const result = answer(r);
      if ('refused' in result) post({ id: r.id, ok: false, error: String(result.refused) }, []);
      else post({ id: r.id, ok: true, result }, buffersOf(result));
    } catch (err) {
      post({ id: r.id, ok: false, error: err instanceof Error ? err.message : String(err) }, []);
    }
  };
}
