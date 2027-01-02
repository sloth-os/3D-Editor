import {
  anchorAt,
  layCut,
  stripsAfterTrim,
  trimShot,
  trimStripEnd,
  trimStripStart,
  type FilmCut,
  type FilmShot,
  type FilmStrip,
  type FilmTimeline,
  type SceneDoc,
  type ShotTrim,
  type StripData,
} from '@3d-editor/core';
import { sortedFrames } from '../../ui/time/time-view';

/*
 * The edit timeline without its canvas (docs/film-interface.md, "The edit timeline"): its rows, what lies
 * under a place, and what a drag comes to. A drag is shown as a changed cut and changed strips; the
 * operator that stores it gives the same.
 */

// ---------------------------------------------------------------- rows

export type RowKind = 'SUBTITLE' | 'PICTURE' | 'SHOTS' | 'SOUND';

export interface EditRow {
  /** 'SHOTS', or the kind with the channel. */
  id: string;
  kind: RowKind;
  channel: number;
  /** Pixels from the top of the first row. */
  top: number;
  height: number;
  label: string;
  /** The strips on it, in time order. */
  strips: FilmStrip[];
}

export const ROW_HEIGHT: Readonly<Record<RowKind, number>> = {
  SUBTITLE: 24,
  PICTURE: 28,
  SHOTS: 64,
  SOUND: 38,
};
const BUS_NAMES = { DIALOGUE: 'Dialogue', EFFECTS: 'Effects', AMBIENCE: 'Ambience', MUSIC: 'Music' } as const;
const TYPE_NAMES = {
  TITLE: 'Titles',
  IMAGE: 'Images',
  CLIP: 'Clips',
  COLOR: 'Colour',
  ADJUSTMENT: 'Look',
} as const;

export const kindOf = (s: Pick<StripData, 'type'>): Exclude<RowKind, 'SHOTS'> =>
  s.type === 'SOUND' ? 'SOUND' : s.type === 'SUBTITLE' ? 'SUBTITLE' : 'PICTURE';

/** Subtitles, pictures (the upper channel covers the lower), the shots, then the sounds. */
export function editRows(strips: readonly FilmStrip[]): { rows: EditRow[]; height: number } {
  const by = new Map<string, FilmStrip[]>();
  for (const s of strips) {
    const key = `${kindOf(s.strip)}:${s.strip.channel}`;
    const list = by.get(key);
    if (list) list.push(s);
    else by.set(key, [s]);
  }
  const of = (kind: Exclude<RowKind, 'SHOTS'>, up: boolean) =>
    [...by.entries()]
      .filter(([k]) => k.startsWith(`${kind}:`))
      .map(([id, list]) => ({ id, kind, channel: list[0].strip.channel, strips: list }))
      .sort((a, b) => (up ? b.channel - a.channel : a.channel - b.channel));
  const all = [
    ...of('SUBTITLE', true),
    ...of('PICTURE', true),
    { id: 'SHOTS', kind: 'SHOTS' as const, channel: 0, strips: [] as FilmStrip[] },
    ...of('SOUND', false),
  ];
  let top = 0;
  const rows = all.map((r): EditRow => {
    const height = ROW_HEIGHT[r.kind];
    const row = { ...r, top, height, label: labelOf(r.kind, r.strips) };
    row.strips.sort((a, b) => a.start - b.start);
    top += height;
    return row;
  });
  // several rows of one sort: counted from the shots outwards
  const named = new Map<string, number>();
  const middle = rows.findIndex((r) => r.kind === 'SHOTS');
  for (const r of [...rows.slice(0, middle).reverse(), ...rows.slice(middle + 1)]) {
    const n = (named.get(r.label) ?? 0) + 1;
    named.set(r.label, n);
    if (n > 1) r.label = `${r.label} ${n}`;
  }
  return { rows, height: top };
}

/** What a row is called: by what lies on it, when that is of one sort. */
function labelOf(kind: RowKind, strips: readonly FilmStrip[]): string {
  if (kind === 'SHOTS') return 'Shots';
  if (kind === 'SUBTITLE') return 'Subtitles';
  const names = new Set(
    strips.map(({ strip: s }) =>
      s.type === 'SOUND' ? BUS_NAMES[s.bus] : TYPE_NAMES[s.type as keyof typeof TYPE_NAMES],
    ),
  );
  return names.size === 1 ? [...names][0] : kind === 'SOUND' ? 'Sounds' : 'Pictures';
}

export const rowAt = (rows: readonly EditRow[], y: number): EditRow | null =>
  rows.find((r) => y >= r.top && y < r.top + r.height) ?? null;

// ---------------------------------------------------------------- what lies under a place

export type EditHit =
  | { on: 'SHOT'; shot: FilmShot; part: 'BODY' | 'START' | 'END' }
  | { on: 'GAP'; shot: FilmShot }
  | { on: 'TRANSITION'; shot: FilmShot; part: 'BODY' | 'START' | 'END' }
  | { on: 'FADE'; side: 'fade_in' | 'fade_out' }
  | { on: 'MARK'; shot: FilmShot; mark: number; part: 'THERE' | 'LEAVES' }
  | { on: 'STRIP'; strip: FilmStrip; row: EditRow; part: StripPart; point?: number };
export type StripPart = 'BODY' | 'START' | 'END' | 'FADE_IN' | 'FADE_OUT' | 'LEVEL' | 'POINT';

/** Height of a transition's mark at the foot of the shots. */
export const TRANSITION_H = 17;
/** Height of the shots' name bar. */
export const SHOT_BAR = 16;
/** Height of the line under it with the marks of their cameras, and how wide a shot is that shows them. */
export const MARKS_H = 15;
export const MARKS_FROM = 34;
/** Loudest and quietest level a strip's height shows, in dB; 0 dB lies at a quarter. */
const LEVELS = [12, -36] as const;

export const levelY = (row: { height: number }, db: number): number =>
  4 +
  ((LEVELS[0] - Math.max(LEVELS[1], Math.min(LEVELS[0], db))) / (LEVELS[0] - LEVELS[1])) * (row.height - 8);
export const levelDb = (row: { height: number }, y: number): number =>
  Math.round(
    Math.max(
      LEVELS[1],
      Math.min(LEVELS[0], LEVELS[0] - ((y - 4) / (row.height - 8)) * (LEVELS[0] - LEVELS[1])),
    ) * 2,
  ) / 2;

/** A mark of a shot's camera on the film's time, in film frames. */
export interface MarkPlace {
  /** Its number, from 1. */
  mark: number;
  /** When the camera sets off for it, and when it is there. */
  leaves: number;
  there: number;
}

/** A mark as a drag has it, in scene frames from the shot's first one. */
export interface MovedMark {
  shot: string;
  mark: number;
  from: number;
  to: number;
}

/** Where the marks of a shot's camera are in the film. */
export const markPlaces = (shot: FilmShot, moved?: MovedMark): MarkPlace[] =>
  (shot.film.camera_marks?.marks ?? []).map((m, i) => {
    const { from, to } = moved?.shot === shot.shot.id && moved.mark === i + 1 ? moved : m;
    return { mark: i + 1, leaves: shot.start + from / shot.speed, there: shot.start + to / shot.speed };
  });

/** The last frame of a shot's scene, counted from its first one. */
export const lastFrame = (shot: FilmShot): number => shot.shot.frame_end - shot.shot.frame_start;

/** Scene frames in which the moment of a mark can lie, between those beside it (film.camera_mark). */
export function markRoom(shot: FilmShot, mark: number): [number, number] {
  const marks = shot.film.camera_marks?.marks ?? [];
  const next = marks[mark];
  return [(marks[mark - 2]?.from ?? -1) + 1, Math.min(lastFrame(shot), next ? next.to - 3 : Infinity)];
}

/** The mark nearest to a frame, or the beginning of the way to it where that has room for a handle of its own. */
function hitMarks(shots: readonly FilmShot[], frame: number, ppf: number, reach: number): EditHit | null {
  const near = reach / ppf;
  let best: EditHit | null = null;
  let least = near;
  for (const shot of shots) {
    if (shot.length * ppf < MARKS_FROM) continue;
    if (frame < shot.start - near || frame > shot.start + shot.length + near) continue;
    // (the first one is where the shot begins: there its end is taken)
    for (const { mark, leaves, there } of markPlaces(shot).slice(1)) {
      const wide = (there - leaves) * ppf > 2 * reach;
      for (const part of wide ? (['THERE', 'LEAVES'] as const) : (['THERE'] as const)) {
        const off = Math.abs(frame - (part === 'THERE' ? there : leaves));
        if (off >= least) continue;
        least = off;
        best = { on: 'MARK', shot, mark, part };
      }
    }
  }
  return best;
}

/** What of the film lies at a frame of the shots' row; `reach` and `ppf` in pixels. */
export function hitShots(
  film: FilmTimeline,
  fades: { fade_in: number; fade_out: number },
  frame: number,
  y: number,
  ppf: number,
  reach: number,
): EditHit | null {
  const { shots } = film;
  if (!shots.length) return null;
  const near = reach / ppf;
  const last = shots[shots.length - 1];
  if (y <= SHOT_BAR) {
    if (Math.abs(frame - shots[0].start - fades.fade_in) < near) return { on: 'FADE', side: 'fade_in' };
    if (Math.abs(frame - last.start - last.length + fades.fade_out) < near)
      return { on: 'FADE', side: 'fade_out' };
  }
  if (y >= ROW_HEIGHT.SHOTS - TRANSITION_H - 3)
    for (const s of shots) {
      const t = s.transition;
      if (!t) continue;
      const half = Math.max(t.length / 2, 5 / ppf);
      if (frame < s.start - half - near / 2 || frame > s.start + half + near / 2) continue;
      const edge = Math.min(near, half / 2);
      return {
        on: 'TRANSITION',
        shot: s,
        part: frame < s.start - half + edge ? 'START' : frame > s.start + half - edge ? 'END' : 'BODY',
      };
    }
  // (a finger may miss the line of the marks by a little)
  const miss = Math.max(0, reach - 7) / 2;
  if (y >= SHOT_BAR + 2 - miss && y <= SHOT_BAR + 2 + MARKS_H + miss) {
    const mark = hitMarks(shots, frame, ppf, reach);
    if (mark) return mark;
  }
  // the shot under the pointer; its ends reach a little past it
  let lo = 0;
  let hi = shots.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (shots[mid].start - (shots[mid].gap ? near : 0) <= frame) lo = mid;
    else hi = mid - 1;
  }
  const s = shots[lo];
  const end = s.start + s.length;
  // a narrow shot keeps a middle to take it by
  const edge = Math.min(near, s.length / 3);
  if (frame < s.start)
    return s.gap && frame >= s.start - near ? { on: 'SHOT', shot: s, part: 'START' } : gapAt(s, frame);
  if (frame < end) {
    const part = frame < s.start + edge ? 'START' : frame >= end - edge ? 'END' : 'BODY';
    return { on: 'SHOT', shot: s, part };
  }
  if (frame < end + near) return { on: 'SHOT', shot: s, part: 'END' };
  const next = shots[lo + 1];
  return next ? gapAt(next, frame) : null;
}

const gapAt = (s: FilmShot, frame: number): EditHit | null =>
  s.gap && frame >= s.start - s.gap ? { on: 'GAP', shot: s } : null;

/** What of a strip lies at a place of its row, `y` from the row's top. */
export function hitStrips(
  row: EditRow,
  frame: number,
  y: number,
  ppf: number,
  reach: number,
  filmEnd: number,
): EditHit | null {
  const near = reach / ppf;
  let best: EditHit | null = null;
  // the one painted last lies on top
  for (const s of row.strips) {
    const length = Number.isFinite(s.length) ? s.length : Math.max(1, filmEnd - s.start);
    const end = s.start + length;
    if (frame < s.start - near || frame > end + near) continue;
    const wide = length * ppf;
    const hit = (part: StripPart, point?: number): EditHit => ({ on: 'STRIP', strip: s, row, part, point });
    const edge = Math.min(near, length / 3);
    const { strip } = s;
    if (wide > 30 && !strip.lock) {
      if (y < 11) {
        if (Math.abs(frame - s.start - strip.fade_in) < near && frame > s.start + edge / 2)
          return hit('FADE_IN');
        if (Math.abs(frame - end + strip.fade_out) < near && frame < end - edge / 2) return hit('FADE_OUT');
      }
      if (strip.type === 'SOUND' && row.height > 30) {
        const i = strip.envelope.findIndex(
          ([f, db]) =>
            Math.abs(s.start + f - frame) < near && Math.abs(levelY(row, strip.gain_db + db) - y) < reach + 2,
        );
        if (i >= 0) return hit('POINT', i);
      }
    }
    if (frame < s.start || frame >= end) {
      best ??= hit(frame < s.start ? 'START' : 'END');
      continue;
    }
    const part = frame < s.start + edge ? 'START' : frame > end - edge ? 'END' : 'BODY';
    if (part === 'BODY' && strip.type === 'SOUND' && !strip.envelope.length && wide > 30 && !strip.lock)
      if (Math.abs(levelY(row, strip.gain_db) - y) < Math.min(4, reach)) {
        best = hit('LEVEL');
        continue;
      }
    best = hit(part);
  }
  return best;
}

// ---------------------------------------------------------------- drags

/** What a drag shows before it is stored. */
export interface EditDraft {
  shots?: FilmCut['shots'];
  /** Changed strips; new ones (a copy being dragged) are not needed: they come with the release. */
  strips?: ReadonlyMap<string, Partial<StripData>>;
}

/** The film and its strips with a draft in it. */
export function layDraft(
  cut: FilmCut,
  strips: readonly FilmStrip[],
  draft: EditDraft,
  seconds: (sound: string) => number,
): { film: FilmTimeline; strips: FilmStrip[] } {
  const film = layCut(cut, draft.shots ?? cut.shots);
  const at = new Map(film.shots.map((s) => [s.shot.id, s.start]));
  const out: FilmStrip[] = [];
  for (const s of strips) {
    const patch = draft.strips?.get(s.strip.id);
    const strip = patch ? { ...s.strip, ...patch } : s.strip;
    const base = strip.shot ? at.get(strip.shot) : 0;
    if (base === undefined) continue;
    let { length } = s;
    if (patch && ('frame_length' in patch || 'offset' in patch))
      length =
        strip.type !== 'SOUND' || strip.frame_length > 0
          ? strip.frame_length
          : strip.loop
            ? Infinity
            : Math.max(
                0,
                (((strip.sound ? seconds(strip.sound) : 0) - strip.offset) / strip.speed) * film.fps,
              );
    out.push({ strip, start: base + strip.frame_start, length });
  }
  return { film, strips: out };
}

/** A trim of a shot as it is shown: the cut, and the strips that go with the action. */
export function draftTrim(
  cut: FilmCut,
  strips: readonly FilmStrip[],
  shot: string,
  trim: ShotTrim,
): EditDraft & { start_by: number; end_by: number } {
  const r = trimShot(cut, shot, trim);
  const moved = stripsAfterTrim(
    strips.map((s) => s.strip).filter((s) => !s.lock),
    r.action,
  );
  return {
    shots: r.shots,
    strips: new Map([...moved].map(([id, frame_start]) => [id, { frame_start }])),
    start_by: r.start_by,
    end_by: r.end_by,
  };
}

/** The cut with a shot at another place; `before`: the id of the shot it comes before, null: the end. */
export function reorder(shots: FilmCut['shots'], id: string, before: string | null): FilmCut['shots'] {
  const me = shots.find((x) => x.shot.id === id);
  if (!me || before === id) return shots;
  const rest = shots.filter((x) => x !== me);
  const i = before === null ? rest.length : rest.findIndex((x) => x.shot.id === before);
  return [...rest.slice(0, i), me, ...rest.slice(i)];
}

/** Between which shots a dragged one would come: the id of the one after it, null at the end. */
export function placeInCut(film: FilmTimeline, frame: number): string | null {
  for (const s of film.shots) if (frame < s.start + s.length / 2) return s.shot.id;
  return null;
}

export interface StripMove {
  by: number;
  /** Channels up. */
  up: number;
}

/** Strips moved together: where they stand then, and whether they come to belong to other shots. */
export function moveStrips(
  film: FilmTimeline,
  list: readonly FilmStrip[],
  { by, up }: StripMove,
): { strips: Map<string, Partial<StripData>>; retie: boolean } {
  const starts = new Map(film.shots.map((s) => [s.shot.id, s.start]));
  let retie = list.length > 0;
  for (const s of list) {
    const to = anchorAt(film, s.strip.shot, s.start + by, Number.isFinite(s.length) ? s.length : 1);
    if (to === s.strip.shot) retie = false;
  }
  const strips = new Map<string, Partial<StripData>>();
  for (const s of list) {
    const start = s.start + by;
    const shot = retie
      ? anchorAt(film, s.strip.shot, start, Number.isFinite(s.length) ? s.length : 1)
      : s.strip.shot;
    strips.set(s.strip.id, {
      shot,
      frame_start: start - (shot ? (starts.get(shot) ?? 0) : 0),
      ...(up ? { channel: s.strip.channel + up } : {}),
    });
  }
  return { strips, retie };
}

/** An end of a strip dragged by `by` frames: the fields that change. */
export function trimStrip(
  s: FilmStrip,
  side: 'START' | 'END',
  by: number,
  o: { fps: number; sound_seconds?: number },
): Partial<StripData> {
  return (
    side === 'START' ? trimStripStart(s.strip, by, s.length, o) : trimStripEnd(s.strip, by, s.length, o)
  ).patch;
}

/** Channels a strip can go up or down by, so that all of them stay within 1 … 64. */
export function channelRoom(list: readonly FilmStrip[], up: number): number {
  const channels = list.map((s) => s.strip.channel);
  return Math.max(1 - Math.min(...channels), Math.min(64 - Math.max(...channels), up));
}

/** Whether every strip would find its place free: a sound over a sound is mixed, a picture is covered. */
export function free(
  strips: readonly FilmStrip[],
  moving: ReadonlySet<string>,
  s: Pick<FilmStrip, 'start' | 'length'> & { channel: number; kind: RowKind },
): boolean {
  return !strips.some(
    (o) =>
      !moving.has(o.strip.id) &&
      o.strip.channel === s.channel &&
      kindOf(o.strip) === s.kind &&
      o.start < s.start + s.length - 1e-6 &&
      o.start + o.length > s.start + 1e-6,
  );
}

/** Frames things snap to: cuts, ends of strips, markers, the ends of the film, `more`. */
export function snapTargets(
  film: FilmTimeline,
  strips: readonly FilmStrip[],
  without: ReadonlySet<string>,
  more: Iterable<number> = [],
): number[] {
  const out: number[] = [0, film.length, ...more];
  for (const s of film.shots) if (!without.has(s.shot.id)) out.push(s.start, s.start + s.length);
  for (const s of strips) {
    if (without.has(s.strip.id)) continue;
    out.push(s.start);
    if (Number.isFinite(s.length)) out.push(s.start + s.length);
  }
  return sortedFrames(out);
}

/** The strips a shot carries. */
export const stripsOfShot = (strips: readonly FilmStrip[], shot: string): FilmStrip[] =>
  strips.filter((s) => s.strip.shot === shot);

/** Seconds of the document's sounds, read once for a drag. */
export function soundSeconds(doc: SceneDoc): (sound: string) => number {
  const known = new Map<string, number>();
  return (id) => {
    let v = known.get(id);
    if (v === undefined) known.set(id, (v = doc.getSound(id)?.duration ?? 0));
    return v;
  };
}

/** The level changes of a sound with a point at a frame of the strip, on the line they make already. */
export function withPoint(
  strip: Pick<StripData, 'envelope'>,
  at: number,
): { envelope: [number, number][]; point: number } {
  const frame = Math.max(0, Math.round(at));
  const old = strip.envelope;
  const there = old.findIndex(([f]) => f === frame);
  if (there >= 0) return { envelope: old.map((e): [number, number] => [...e]), point: there };
  const next = old.findIndex(([f]) => f > frame);
  const point = next < 0 ? old.length : next;
  const [a, b] = [old[point - 1], old[point]];
  const db = !a ? (b?.[1] ?? 0) : !b ? a[1] : a[1] + ((b[1] - a[1]) * (frame - a[0])) / (b[0] - a[0]);
  const envelope = old.map((e): [number, number] => [...e]);
  envelope.splice(point, 0, [frame, Math.round(db * 10) / 10]);
  return { envelope, point };
}
