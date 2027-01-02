import { z } from 'zod';
import { getShots } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import { OperatorError } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { savedUses } from './other-cuts';
import { blockOf } from './params';

/*
 * The files a project carries: pictures, sounds, typefaces, and the moving pictures beside it. What uses each of them, their names, and
 * taking out what nothing uses.
 */

export const MEDIA_KINDS = ['IMAGE', 'SOUND', 'FONT', 'MOVIE'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export interface MediaItem {
  id: string;
  kind: MediaKind;
  name: string;
  mime: string;
  /** Bytes in the project (0: a sound made by a generator, which is a recipe); of a moving picture, beside it. */
  bytes: number;
  /** Pixels of a picture. */
  width?: number;
  height?: number;
  /** Seconds of a sound or a moving picture, and how many pictures that one has, at what rate. */
  seconds?: number;
  frames?: number;
  fps?: number;
  credit?: string;
  /** What uses it, in words ("material Wood", "strip Door"); empty: nothing does. */
  used_by: string[];
}

/** Lists longer than this in a value are numbers of a curve or a stroke, never names of media. */
const LONGEST_LIST = 4096;

/** What the ids found in `value` stand for is used by `user`. */
function note(uses: Map<string, Set<string>>, value: unknown, user: string, depth = 0): void {
  if (typeof value === 'string') uses.get(value)?.add(user);
  else if (depth > 12 || value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) return;
  else if (Array.isArray(value)) {
    if (value.length > LONGEST_LIST || typeof value[0] === 'number') return;
    for (const v of value) note(uses, v, user, depth + 1);
  } else for (const v of Object.values(value)) note(uses, v, user, depth + 1);
}

/** What uses each picture, sound and typeface of the project, by id. */
export function mediaUses(doc: SceneDoc): Map<string, string[]> {
  const uses = new Map<string, Set<string>>();
  for (const list of [doc.listImages(), doc.listSounds(), doc.listFonts(), doc.listMovies()])
    for (const x of list) uses.set(x.id, new Set());
  if (!uses.size) return new Map();
  for (const m of doc.listMaterials()) note(uses, m, `material ${m.name}`);
  for (const s of doc.listStrips()) note(uses, s, `strip ${s.name}`);
  for (const c of doc.listCurves()) note(uses, c, `text ${c.name}`);
  for (const l of doc.listLights()) note(uses, l, `light ${l.name}`);
  for (const o of doc.listObjects()) note(uses, o, `object ${o.name}`);
  note(uses, doc.getWorld(), 'the world');
  const { scenes, ...film } = doc.getFilm();
  note(uses, film, 'the film');
  for (const [n, scene] of Object.entries(scenes)) note(uses, scene, `scene ${n}`);
  for (const m of doc.listMovies()) if (m.sound) uses.get(m.sound)?.add(`moving picture ${m.name}`);
  const names = new Map(getShots(doc).map((s) => [s.id, s.name]));
  for (const id of doc.shotFilmIds())
    if (names.has(id)) note(uses, doc.getShotFilm(id), `shot ${names.get(id)}`);
  for (const [id, cuts] of savedUses(doc)) for (const c of cuts) uses.get(id)?.add(`cut ${c}`);
  return new Map([...uses].map(([id, of]) => [id, [...of]]));
}

/** The pictures, sounds and typefaces of the project with what uses them. */
export function listMedia(doc: SceneDoc): MediaItem[] {
  const uses = mediaUses(doc);
  return [
    ...doc.listImages().map((x): MediaItem => ({
      id: x.id,
      kind: 'IMAGE',
      name: x.name,
      mime: x.mime,
      bytes: doc.getImageBytes(x.id)?.length ?? 0,
      width: x.width,
      height: x.height,
      used_by: uses.get(x.id) ?? [],
    })),
    ...doc.listSounds().map((x): MediaItem => ({
      id: x.id,
      kind: 'SOUND',
      name: x.name,
      mime: x.mime,
      bytes: doc.getSoundBytes(x.id)?.length ?? 0,
      seconds: x.duration,
      ...(x.credit ? { credit: x.credit } : {}),
      used_by: uses.get(x.id) ?? [],
    })),
    ...doc.listFonts().map((x): MediaItem => ({
      id: x.id,
      kind: 'FONT',
      name: x.name,
      mime: x.mime,
      bytes: doc.getFontBytes(x.id)?.length ?? 0,
      ...(x.credit ? { credit: x.credit } : {}),
      used_by: uses.get(x.id) ?? [],
    })),
    ...doc.listMovies().map((x): MediaItem => ({
      id: x.id,
      kind: 'MOVIE',
      name: x.name,
      mime: x.type === 'PNG' ? 'image/png' : 'image/jpeg',
      bytes: x.bytes,
      width: x.width,
      height: x.height,
      seconds: x.frames / x.fps,
      frames: x.frames,
      fps: x.fps,
      ...(x.credit ? { credit: x.credit } : {}),
      used_by: uses.get(x.id) ?? [],
    })),
  ];
}

const kindParam = z
  .enum(MEDIA_KINDS)
  .optional()
  .describe('Only pictures, sounds, typefaces or moving pictures');

const describe = defineOperator({
  id: 'film.media',
  label: 'List Media',
  description:
    'The pictures, sounds, typefaces and moving pictures of the project: name, size, length, and what uses each of them (materials, strips, shots, the world).',
  category: 'Film',
  undo: false,
  schema: z.object({
    kind: kindParam,
    unused: z.boolean().default(false).describe('Only what nothing uses'),
  }),
  execute(ctx, p) {
    const all = listMedia(ctx.doc);
    const items = all.filter((x) => (!p.kind || x.kind === p.kind) && (!p.unused || !x.used_by.length));
    return {
      count: items.length,
      bytes: items.reduce((n, x) => n + x.bytes, 0),
      unused: items.filter((x) => !x.used_by.length).length,
      items: items.slice(0, 500).map((x) => ({
        ...x,
        used_by: x.used_by.slice(0, 20),
        uses: x.used_by.length,
      })),
    };
  },
});

const change = defineOperator({
  id: 'film.media_set',
  label: 'Change Media',
  description:
    'Names a picture, sound or typeface of the project, writes whose it is for the credits, or takes it out with its file. ' +
    'What is used stays: film.media says where. With remove and no item everything goes that nothing uses.',
  category: 'Film',
  schema: z.object({
    item: z
      .string()
      .max(200)
      .optional()
      .describe('The picture, sound or typeface, by name or id (film.media)'),
    kind: kindParam,
    name: z.string().trim().min(1).max(200).optional().describe('Its new name'),
    credit: z
      .string()
      .max(2000)
      .optional()
      .describe('Author, source and licence of a sound or typeface; listed in the credits'),
    remove: z
      .boolean()
      .default(false)
      .describe('Take it out of the project; without `item`: everything that nothing uses (of this kind)'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const all = listMedia(doc).filter((x) => !p.kind || x.kind === p.kind);
    const drop = (x: MediaItem) =>
      x.kind === 'IMAGE'
        ? doc.removeImage(x.id)
        : x.kind === 'SOUND'
          ? doc.removeSound(x.id)
          : x.kind === 'MOVIE'
            ? doc.removeMovie(x.id)
            : doc.removeFont(x.id);
    if (!p.item) {
      if (!p.remove || p.name !== undefined || p.credit !== undefined)
        throw new OperatorError(
          'Say which picture, sound or typeface with `item`, or `remove: true` for all that nothing uses.',
          'INVALID_PARAMS',
        );
      const gone = all.filter((x) => !x.used_by.length);
      gone.forEach(drop);
      return {
        removed: gone.length,
        names: gone.slice(0, 100).map((x) => x.name),
        bytes_freed: gone.reduce((n, x) => n + x.bytes, 0),
        kept: all.length - gone.length,
      };
    }
    const id = blockOf(all, p.item, 'Picture, sound or typeface', 'film.media lists them.');
    const item = all.find((x) => x.id === id)!;
    if (p.remove) {
      if (item.used_by.length)
        throw new OperatorError(
          `'${item.name}' is used by ${item.used_by.slice(0, 5).join(', ')}${
            item.used_by.length > 5 ? ` and ${item.used_by.length - 5} more` : ''
          }: take it out there first.`,
          'INVALID_PARAMS',
        );
      drop(item);
      return { removed: 1, names: [item.name], bytes_freed: item.bytes, kept: all.length - 1 };
    }
    if (p.name === undefined && p.credit === undefined)
      throw new OperatorError('Nothing to change: give `name`, `credit` or `remove`.', 'INVALID_PARAMS');
    if (item.kind === 'IMAGE') {
      if (p.credit !== undefined)
        throw new OperatorError('A picture has no credit: add its line with film.credits.', 'INVALID_PARAMS');
      doc.updateImage(id, { name: p.name });
    } else {
      const patch = {
        ...(p.name !== undefined ? { name: p.name } : {}),
        ...(p.credit !== undefined ? { credit: p.credit } : {}),
      };
      if (item.kind === 'SOUND') doc.updateSound(id, patch);
      else if (item.kind === 'MOVIE') doc.updateMovie(id, patch);
      else doc.updateFont(id, patch);
    }
    return {
      item: id,
      kind: item.kind,
      name: p.name ?? item.name,
      ...(p.credit !== undefined ? { credit: p.credit } : {}),
    };
  },
});

export function registerMediaOperators(reg: OperatorRegistry): void {
  reg.register(describe);
  reg.register(change);
}
