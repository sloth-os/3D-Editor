import { getShots, setShots } from '../../desk/shots';
import type { SceneDoc } from '../../doc/scene-doc';
import type { CallRunner } from '../call-runner';
import { filmCall } from '../calls';
import { keepApproved } from '../settled';
import { filmTimeline, type FilmTimeline } from '../timeline';
import type { ReadCut, ReadPiece } from './edl';

/*
 * Takes over a cut that was changed in another program: the order of the shots, how they begin and end, the pauses
 * between them, a shot cut in two. What it does not know (its own clips, effects, speeds) is told and left alone.
 */

/** A shot, or a part of one, of the cut that was read. */
interface Part {
  id: string;
  /** Film frames after the shot's first one, and how many. */
  from: number;
  length: number;
  /** Empty frames before it. */
  gap: number;
}

export interface AppliedCut {
  trimmed: { shot: string; start_by: number; end_by: number }[];
  split: string[];
  reordered: boolean;
  pauses: number;
  /** Shots of the film the cut does not have. */
  missing: string[];
  notes: string[];
}

const bare = (name: string): string =>
  name
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .trim()
    .toLowerCase();

/** What a piece shows of the film as it is now; empty frames have no id. */
function partsOf(piece: ReadPiece, film: FilmTimeline): Omit<Part, 'gap'>[] {
  const named = (name: string) => film.shots.filter((s) => bare(s.shot.name) === bare(name));
  if (piece.shot) {
    const { id, name, source } = piece.shot;
    const s = film.shots.find((x) => x.shot.id === id) ?? named(name)[0];
    return s ? [{ id: s.shot.id, from: piece.source - source, length: piece.length }] : [];
  }
  const [own] = piece.name ? named(piece.name) : [];
  if (own) return [{ id: own.shot.id, from: piece.source, length: piece.length }];
  // a piece of the whole film: whatever lies there
  const end = piece.source + piece.length;
  const out: Omit<Part, 'gap'>[] = [];
  let at = piece.source;
  for (const s of film.shots) {
    const a = Math.max(piece.source, s.start);
    const b = Math.min(end, s.start + s.length);
    if (b <= a) continue;
    if (a > at) out.push({ id: '', from: 0, length: a - at });
    out.push({ id: s.shot.id, from: a - s.start, length: b - a });
    at = b;
  }
  const rest = Math.min(end, film.length) - at;
  if (rest > 0) out.push({ id: '', from: 0, length: rest });
  return out;
}

/** The shots a cut list changes: trims, splits, takes out, or puts at another place among the others it has. */
function changedBy(parts: readonly Part[], film: FilmTimeline, removes: boolean): string[] {
  const listed = [...new Set(parts.map((p) => p.id))];
  const order = film.shots.map((s) => s.shot.id).filter((id) => listed.includes(id));
  return film.shots
    .filter((s) => {
      const own = parts.filter((p) => p.id === s.shot.id);
      if (!own.length) return removes;
      const [p] = own;
      const whole = own.length === 1 && p!.from === 0 && p!.length === s.length && p!.gap === s.gap;
      return !whole || order.indexOf(s.shot.id) !== listed.indexOf(s.shot.id);
    })
    .map((s) => s.shot.id);
}

export function applyCut(
  doc: SceneDoc,
  run: CallRunner,
  cut: ReadCut,
  o: { removeMissing?: boolean } = {},
): AppliedCut {
  const film = filmTimeline(doc);
  const notes = [...cut.notes];
  const parts: Part[] = [];
  let gap = 0;
  for (const piece of cut.pieces) {
    if (piece.empty) {
      gap += piece.length;
      continue;
    }
    const found = partsOf(piece, film);
    if (!found.length) notes.push(`Clip '${piece.name}' is no shot of this film and was passed over`);
    for (const p of found) {
      if (!p.id) gap += p.length;
      else {
        parts.push({ ...p, gap });
        gap = 0;
      }
    }
  }
  const out: AppliedCut = { trimmed: [], split: [], reordered: false, pauses: 0, missing: [], notes };
  if (!parts.length) return out;
  keepApproved(
    doc,
    changedBy(parts, film, o.removeMissing === true),
    'TIMING',
    'the cut list would change it',
  );

  const nameOf = (id: string) => getShots(doc).find((s) => s.id === id)?.name ?? id;
  /** The film frames of its shot each part has now. */
  const has = new Map<Part, [number, number]>();
  const left = new Set(parts);
  for (const s of film.shots) {
    const own = parts.filter((p) => p.id === s.shot.id).sort((a, b) => a.from - b.from);
    let end = s.length;
    // the last part is cut off first, so what lies before it stays where it was
    for (let k = own.length - 1; k > 0; k--) {
      const p = own[k];
      const before = own[k - 1];
      const at = film.shots.length ? filmTimeline(doc).shots.find((x) => x.shot.id === s.shot.id)! : s;
      const done =
        p.from >= before.from + before.length && p.from > 0 && p.from < end
          ? (run.run(filmCall('film.shot_split', { frame: at.start + p.from })) as {
              shots: { id: string }[];
            } | null)
          : null;
      if (!done) {
        notes.push(`A second piece of shot ${s.shot.name} shows what another one shows and was passed over`);
        left.delete(p);
        continue;
      }
      p.id = done.shots[1].id;
      has.set(p, [p.from, end]);
      end = p.from;
      out.split.push(nameOf(p.id));
    }
    if (own.length) has.set(own[0], [0, end]);
  }

  for (const p of left) {
    const [from, to] = has.get(p)!;
    const start_by = p.from - from;
    const end_by = p.from + p.length - to;
    if (!start_by && !end_by) continue;
    run.run(filmCall('film.trim', { shot: p.id, start_by, end_by }));
    out.trimmed.push({ shot: nameOf(p.id), start_by, end_by });
  }

  const wanted = [...left].map((p) => p.id);
  const inFilm = new Set(filmTimeline(doc).shots.map((s) => s.shot.id));
  const lost = getShots(doc).filter((s) => inFilm.has(s.id) && !wanted.includes(s.id));
  out.missing = lost.map((s) => s.name);
  if (lost.length && o.removeMissing)
    run.run(filmCall('desk.shot_remove', { shots: lost.map((s) => s.id), delete_cameras: true }));

  // shots the cut does not have stay behind the one they followed
  const now = getShots(doc);
  const order = [...wanted];
  now.forEach((s, i) => {
    if (!order.includes(s.id)) order.splice(i ? order.indexOf(now[i - 1].id) + 1 : 0, 0, s.id);
  });
  if (now.some((s, i) => s.id !== order[i])) {
    setShots(
      doc,
      order.map((id) => now.find((s) => s.id === id)!),
    );
    out.reordered = true;
  }
  for (const p of left)
    if (doc.getShotFilm(p.id).gap !== p.gap) {
      run.run(filmCall('film.shot', { shot: p.id, gap: p.gap }));
      out.pauses++;
    }
  return out;
}
