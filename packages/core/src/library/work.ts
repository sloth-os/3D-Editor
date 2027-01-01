import type { SceneDoc } from '../doc/scene-doc';
import { OperatorError } from '../operators/context';
import { openDocument, packProjectFile, type ProjectCard } from './file';
import type { Thing, ThingKind } from './kinds';
import { thingsOf } from './operators';
import { thingPicture } from './picture';
import { takeThings } from './take';
import { findThing, Holdings, listThings } from './things';

/*
 * What is done for the library (docs/library.md) in a render process of the server and in a worker of the browser: it
 * lists the things of a project, takes some out of it into a file with their picture, packs a whole project, and
 * opens a project file. Each takes a second or ten on a film, far too long for the thread that serves everybody or
 * draws the editor.
 */

export interface ListThingsRequest {
  do: 'things';
  kinds?: readonly ThingKind[];
  query?: string;
  limit: number;
}

export interface TakeThingsRequest {
  do: 'take';
  /** Names, ids or KIND:name; empty: refused with what there is. */
  things: readonly string[];
  motion: boolean;
  /** What the file is called (default: the project). */
  name: string;
  /** Draw the picture of the first thing. */
  picture: boolean;
  savedWith: string;
}

export interface PackProjectRequest {
  do: 'pack';
  name: string;
  /** PNG. */
  picture?: Uint8Array | null;
  savedWith: string;
}

/** Work on a project; opening a file needs none. */
export type LibraryWork = ListThingsRequest | TakeThingsRequest | PackProjectRequest;

export interface ThingsListed {
  counts: Partial<Record<ThingKind, number>>;
  things: Thing[];
  more: number;
}
export interface ThingsTaken {
  file: Uint8Array;
  things: Thing[];
  picture: Uint8Array | null;
  warnings: string[];
}
export interface ProjectPacked {
  file: Uint8Array;
}
export interface ProjectOpened {
  update: Uint8Array;
  card: ProjectCard | null;
}

/** A refusal with its code: the errors of a render process lose theirs on the way. */
export interface Refused {
  refused: string;
  code: OperatorError['code'];
}

export interface LibraryWorkAnswers {
  things: ThingsListed;
  take: ThingsTaken;
  pack: ProjectPacked;
}
export type LibraryWorkAnswer = LibraryWorkAnswers[keyof LibraryWorkAnswers] | ProjectOpened | Refused;

const orRefused = <T>(work: () => T): T | Refused => {
  try {
    return work();
  } catch (err) {
    if (err instanceof OperatorError) return { refused: err.message, code: err.code };
    throw err;
  }
};

/** The kinds a list of what there is leaves out: a film has a hundred surfaces. */
const MANY: ReadonlySet<ThingKind> = new Set(['MATERIAL', 'CLIP', 'SOUND']);

function take(doc: SceneDoc, req: TakeThingsRequest): ThingsTaken {
  const h = new Holdings(doc);
  const all = listThings(doc, h);
  if (!req.things.length) {
    const offers = all.filter((t) => !MANY.has(t.kind)).slice(0, 30);
    throw new OperatorError(
      `Say in \`things\` what to bring. The project has ${offers.map((t) => `${t.kind}:${t.name}`).join(', ') || 'nothing to offer'}`,
      'INVALID_PARAMS',
    );
  }
  const things = [
    ...new Map(
      req.things.map((r) => findThing(doc, r, h, all)).map((t) => [`${t.kind}:${t.id}`, t]),
    ).values(),
  ];
  const taken = takeThings(doc, things, { motion: req.motion });
  try {
    const update = taken.doc.encodeState();
    let picture: Uint8Array | null = null;
    if (req.picture) {
      // somebody in the middle of a step makes a poor portrait: people are shown at rest
      const posed = req.motion && things[0].kind !== 'SET' ? takeThings(doc, [things[0]]) : taken;
      try {
        picture = thingPicture(posed.doc, posed.things[0]);
      } finally {
        if (posed !== taken) posed.doc.destroy();
      }
    }
    return {
      file: packProjectFile(update, {
        name: req.name,
        things: taken.things,
        picture,
        savedWith: req.savedWith,
      }),
      things: taken.things.map(({ kind, id, name, about, objects }) => ({ kind, id, name, about, objects })),
      picture,
      warnings: taken.warnings,
    };
  } finally {
    taken.doc.destroy();
  }
}

export function libraryWork(doc: SceneDoc, req: LibraryWork): LibraryWorkAnswer {
  return orRefused(() => {
    switch (req.do) {
      case 'things':
        return thingsOf(listThings(doc), req);
      case 'take':
        return take(doc, req);
      case 'pack':
        return {
          file: packProjectFile(doc.encodeState(), {
            name: req.name,
            picture: req.picture,
            savedWith: req.savedWith,
          }),
        };
    }
  });
}

/** Reads a project file, or the stored state of a project, and makes sure that it opens. */
export function openProjectFile(bytes: Uint8Array): ProjectOpened | Refused {
  return orRefused(() => {
    const { doc, card } = openDocument(bytes);
    try {
      return { update: doc.encodeState(), card };
    } finally {
      doc.destroy();
    }
  });
}
