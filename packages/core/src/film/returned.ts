import type { SceneDoc } from '../doc/scene-doc';
import type { ShownPart } from '../doc/types';
import { FIRST_NUMBER, firstFrame } from '../export/film-layers';
import { slugify } from '../export/plan';
import { filmTimeline } from './timeline';

/*
 * Numbered pictures that come from another program: told apart by their names, and put back to the shots of the film
 * they were made of (docs/film-editing.md "A shot finished elsewhere"). What a film export writes as layers is called
 * `<shot>.<number>.exr`, beside a shot.json that says which scene frame each number is.
 */

/** Numbered pictures of one name, in the order of their numbers. */
export interface PictureRow {
  /** Where they lie in the archive, '' at its top. */
  folder: string;
  /** Their name without number and ending. */
  name: string;
  ending: string;
  first: number;
  files: { file: string; number: number }[];
}

const NUMBERED = /^(.*?)[._ -]?(\d+)\.(png|jpe?g|exr|tiff?|webp|bmp)$/i;

/** The rows of numbered pictures among some files, the longest first. */
export function pictureRows(files: readonly string[]): PictureRow[] {
  const rows = new Map<string, PictureRow>();
  for (const file of files) {
    const cut = file.lastIndexOf('/');
    const m = NUMBERED.exec(file.slice(cut + 1));
    if (!m) continue;
    const folder = cut < 0 ? '' : file.slice(0, cut);
    const ending = m[3].toLowerCase().replace('jpeg', 'jpg').replace('tiff', 'tif');
    const key = `${folder}\n${m[1]}\n${ending}`;
    let row = rows.get(key);
    if (!row) rows.set(key, (row = { folder, name: m[1], ending, first: 0, files: [] }));
    row.files.push({ file, number: Number(m[2]) });
  }
  const out = [...rows.values()];
  for (const r of out) {
    r.files.sort((a, b) => a.number - b.number || (a.file < b.file ? -1 : 1));
    r.first = r.files[0].number;
  }
  return out.sort((a, b) => b.files.length - a.files.length);
}

/** What shot.json of an archive with layers says (anything may be missing: it comes from outside). */
export interface ShotNote {
  shot?: unknown;
  shot_id?: unknown;
  shown?: unknown;
  frames?: unknown;
}

/** A shot some pictures belong to. */
export interface ReturnedShot {
  shot: string;
  name: string;
  /** Which of the pictures, from 0, its first frame shows. */
  from: number;
  /** What it showed when it went out. */
  shown?: ShownPart[];
}

const shownOf = (v: unknown): ShownPart[] | undefined =>
  Array.isArray(v) &&
  v.length <= 5000 &&
  v.every(
    (x) => Array.isArray(x) && x.length === 3 && x.every((s) => typeof s === 'string' && s.length <= 400),
  )
    ? (v as ShownPart[])
    : undefined;

/** The shot of the film a row of pictures belongs to, by the note beside it or by its name; null: none. */
export function shotOfRow(doc: SceneDoc, row: PictureRow, note: ShotNote | null = null): ReturnedShot | null {
  const { shots } = filmTimeline(doc);
  const names = [row.name, row.folder.split('/').pop() ?? ''].map((n) =>
    slugify(n.replace(/^layers-/i, '').replace(/\.\d+$/, '')),
  );
  const s =
    shots.find((x) => x.shot.id === note?.shot_id) ??
    names
      .filter(Boolean)
      .flatMap((n) => shots.find((x) => slugify(x.shot.name) === n) ?? [])
      .at(0);
  if (!s) return null;
  const first = Math.round(s.shot.frame_start);
  const told = (Array.isArray(note?.frames) ? (note!.frames as Record<string, unknown>[]) : [])
    .map((f) => ({
      number: Number(
        NUMBERED.exec(
          String(f?.file ?? '')
            .split('/')
            .pop()!,
        )?.[2] ?? NaN,
      ),
      scene: Number(f?.scene_frame ?? NaN),
    }))
    .filter((f) => Number.isFinite(f.number) && Number.isFinite(f.scene));
  // the scene frame a number stands for holds also when the shot was trimmed since; a held picture does not count on
  const at = told.find((f) => f.scene >= first) ?? told[0];
  const from =
    at && row.first >= Math.min(...told.map((f) => f.number))
      ? at.number - row.first - (at.scene - first) / s.speed
      : s.start - firstFrame(s) + (row.first >= FIRST_NUMBER - 100 ? FIRST_NUMBER - row.first : 0);
  const shown = shownOf(note?.shown);
  return { shot: s.shot.id, name: s.shot.name, from, ...(shown && { shown }) };
}
