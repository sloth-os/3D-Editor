import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { z } from 'zod';
import { SceneDoc } from '../doc/scene-doc';
import { OperatorError } from '../operators/context';
import { crc32 } from '../render/png';
import { DOCUMENT_ENTRY } from './directory';
import { THING_KINDS, type Thing } from './kinds';

/*
 * A project as one file, `.3dproject`: a ZIP archive with the document as it is stored, a card that says what it
 * is, and a small picture. The items of the library are such files with one thing in them (docs/library.md).
 */

export const PROJECT_FILE_EXTENSION = '.3dproject';
export const PROJECT_FILE_MIME = 'application/vnd.3d-editor.project+zip';
const FORMAT = '3d-editor-project';
/** Raised when an older editor could no longer read what a newer one writes. */
const VERSION = 1;

/** The largest document a project file may hold: more could not be opened in a browser. */
export const MAX_PROJECT_BYTES = 1024 * 1024 * 1024;
const MAX_CARD_BYTES = 1024 * 1024;
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;

const thingSchema = z.object({
  kind: z.enum(THING_KINDS),
  id: z.string().min(1).max(64),
  name: z.string().max(400),
  about: z.string().max(1000).default(''),
  objects: z.number().int().min(0).default(0),
});

const cardSchema = z.object({
  format: z.literal(FORMAT),
  version: z.number().int().min(1),
  name: z.string().max(400),
  saved_at: z.string().max(40).default(''),
  saved_with: z.string().max(100).default(''),
  document: z.object({ bytes: z.number().int().min(0), crc32: z.number().int().min(0) }),
  /** What the file offers; absent: a whole project. */
  things: z.array(thingSchema).max(1000).optional(),
});
export type ProjectCard = z.infer<typeof cardSchema>;

export interface ProjectFile {
  card: ProjectCard;
  /** The document's state (SceneDoc.fromUpdate). */
  update: Uint8Array;
  /** PNG. */
  picture: Uint8Array | null;
}

const refuse = (why: string): never => {
  throw new OperatorError(why, 'INVALID_PARAMS');
};

export function packProjectFile(
  update: Uint8Array,
  o: { name: string; things?: readonly Thing[]; picture?: Uint8Array | null; savedWith?: string; now?: Date },
): Uint8Array {
  const now = o.now ?? new Date();
  const card: ProjectCard = {
    format: FORMAT,
    version: VERSION,
    name: o.name,
    saved_at: now.toISOString(),
    saved_with: o.savedWith ?? '3d-editor',
    document: { bytes: update.length, crc32: crc32(update) },
    ...(o.things
      ? { things: o.things.map(({ kind, id, name, about, objects }) => ({ kind, id, name, about, objects })) }
      : {}),
  };
  const files: Zippable = {
    'project.json': [strToU8(JSON.stringify(card, null, 2)), { level: 6 }],
    [DOCUMENT_ENTRY]: [update, { level: 6 }],
    ...(o.picture ? { 'picture.png': [o.picture, { level: 0 }] as const } : {}),
  };
  return zipSync(files, { mtime: now });
}

/** Whether bytes begin as a ZIP archive does. */
export const isProjectFile = (bytes: Uint8Array): boolean =>
  bytes.length > 22 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;

const LIMITS: Readonly<Record<string, number>> = {
  'project.json': MAX_CARD_BYTES,
  [DOCUMENT_ENTRY]: MAX_PROJECT_BYTES,
  'picture.png': MAX_PICTURE_BYTES,
};

const OTHER_DOCUMENT = 'The project file is damaged: its document is not the one that was saved';

/** What a project file says of itself and its picture, without unpacking the document in it. */
export function readProjectCard(bytes: Uint8Array): Omit<ProjectFile, 'update'> {
  const files = entries(bytes, (name) => name !== DOCUMENT_ENTRY);
  return { card: cardOf(files['project.json']), picture: files['picture.png'] ?? null };
}

/** Reads a project file; refuses what is none, a damaged one, and one of a later version. */
export function readProjectFile(bytes: Uint8Array): ProjectFile {
  // the card first: a document of another size than it says is not worth unpacking
  const { card } = readProjectCard(bytes);
  const files = entries(bytes, (name, size) => {
    if (name === DOCUMENT_ENTRY && size !== card.document.bytes) refuse(OTHER_DOCUMENT);
    return name !== 'project.json';
  });
  const update = files[DOCUMENT_ENTRY];
  if (!update) return refuse(`This archive is no project file: it has no ${DOCUMENT_ENTRY}`);
  const { document } = card;
  if (document.bytes !== update.length || document.crc32 !== crc32(update)) refuse(OTHER_DOCUMENT);
  return { card, update, picture: files['picture.png'] ?? null };
}

/** The entries of a project file that are asked for, unpacked. */
function entries(
  bytes: Uint8Array,
  wanted: (name: string, size: number) => boolean,
): Record<string, Uint8Array> {
  if (!isProjectFile(bytes)) refuse(`This is no project file (${PROJECT_FILE_EXTENSION})`);
  const seen = new Set<string>();
  try {
    // an entry is unpacked into as many bytes as it says it has, and never into more
    return unzipSync(bytes, {
      filter: (f) => {
        const most = LIMITS[f.name];
        if (most === undefined || !wanted(f.name, f.originalSize)) return false;
        if (f.originalSize > most)
          refuse(`'${f.name}' of the project file is too large: ${Math.round(f.originalSize / 1e6)} MB`);
        // a name that comes a thousand times, or much packed for little, is there to keep the reader busy
        if (seen.has(f.name) || f.size > f.originalSize * 1.01 + 1000)
          refuse('The project file is damaged: its directory is wrong');
        seen.add(f.name);
        return true;
      },
    });
  } catch (e) {
    if (e instanceof OperatorError) throw e;
    return refuse('The project file is damaged: it cannot be unpacked');
  }
}

function cardOf(text: Uint8Array | undefined): ProjectCard {
  if (!text) return refuse('This archive is no project file: it has no project.json');
  let raw: unknown;
  try {
    raw = JSON.parse(strFromU8(text));
  } catch {
    return refuse('The project file is damaged: its card cannot be read');
  }
  const said = raw as { format?: unknown; version?: unknown };
  if (said?.format !== FORMAT) refuse('This archive is no project file of the editor');
  if (typeof said.version === 'number' && said.version > VERSION)
    refuse(
      `The project file was saved by a later version of the editor (format ${said.version}): update this one to open it`,
    );
  const card = cardSchema.safeParse(raw);
  if (!card.success) return refuse('The project file is damaged: its card is not complete');
  return card.data;
}

/** The document of a project file, or of a stored state without one. */
export function openDocument(bytes: Uint8Array): { doc: SceneDoc; card: ProjectCard | null } {
  const file = isProjectFile(bytes) ? readProjectFile(bytes) : null;
  try {
    const doc = SceneDoc.fromUpdate(file ? file.update : bytes);
    if (!doc.map('meta').get('schema_version')) throw new Error('empty');
    return { doc, card: file?.card ?? null };
  } catch {
    return refuse('This is neither a project file nor the stored state of a project');
  }
}
