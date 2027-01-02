import {
  OperatorError,
  SceneDoc,
  compareFilms,
  packPatch,
  restoreState,
  takeBack,
  type FilmCompared,
  type Refused,
  type TakeBack,
  type Told,
} from '@3d-editor/core';
import { unpackState } from './store';

/*
 * What is done with a kept state in a render process (render/worker.ts): a film of a hundred megabytes is unpacked,
 * opened and looked through there, and the event loop that serves everybody goes on. What changes a project comes back
 * as the difference to it (core history/patch.ts), for the one who asked to write.
 */

/** The files of a state, in the order they are applied in. */
export interface StateFiles {
  files: Uint8Array[];
}

export type HistoryWork =
  /** The document of the state as one update. */
  | { do: 'open'; state: StateFiles }
  /** From a state to another one, or to the project as it is. */
  | { do: 'compare'; state: StateFiles; with?: StateFiles }
  /** `project`: whose change it is, by id. */
  | { do: 'restore'; state: StateFiles; project: string; approved: boolean }
  | ({ do: 'take'; state: StateFiles; project: string } & TakeBack);

export interface HistoryAnswers {
  open: { update: Uint8Array; name: string };
  compare: FilmCompared;
  /** `patch`: core packPatch; empty: nothing was otherwise. */
  restore: { patch: Uint8Array; told: Told };
  take: { patch: Uint8Array; told: Told };
}
export type HistoryAnswer = HistoryAnswers[keyof HistoryAnswers] | Refused;

/** The updates of a state. */
const stateUpdates = (s: StateFiles): Promise<Uint8Array[]> =>
  Promise.all(s.files.map(async (f) => (await unpackState(f)).update));

/** The document of a state. */
export async function openState(s: StateFiles): Promise<SceneDoc> {
  const [first, ...rest] = await stateUpdates(s);
  const doc = SceneDoc.fromUpdate(first!);
  for (const u of rest) doc.applyUpdate(u, 'history');
  return doc;
}

/** Works on a state; `project`: the project as it is (for all but `open`, and `compare` with another state). */
export async function historyWork(project: SceneDoc | null, work: HistoryWork): Promise<HistoryAnswer> {
  const now = (): SceneDoc => {
    if (!project) throw new Error(`'${work.do}' needs the project as it is`);
    return project;
  };
  const then = await openState(work.state);
  let other: SceneDoc | null = null;
  try {
    switch (work.do) {
      case 'open':
        return { update: then.encodeState(), name: then.name };
      case 'compare':
        if (work.with) other = await openState(work.with);
        return compareFilms(then, other ?? now());
      case 'restore': {
        const r = restoreState(now(), then, { approved: work.approved });
        return { patch: packPatch(r.patch, r.told, work.project), told: r.told };
      }
      default: {
        const r = takeBack(now(), then, work, (u) => SceneDoc.fromUpdate(u));
        return { patch: packPatch(r.patch, r.told, work.project), told: r.told };
      }
    }
  } catch (err) {
    if (err instanceof OperatorError) return { refused: err.message, code: err.code };
    throw err;
  } finally {
    then.destroy();
    other?.destroy();
  }
}
