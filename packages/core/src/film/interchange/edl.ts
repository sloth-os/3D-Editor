import type { CutList } from './cut-list';
import { readSmpte, smpteTimecode } from './timecode';

/*
 * CMX3600 edit decision lists, the oldest of the formats and read by every editing program: numbered events with
 * the reel, the track, where the piece lies in its file and where in the film. What the format has no room for (the
 * shot's id, its scene frames, how it begins) stands in comments, which other programs pass over.
 */

export interface EdlOptions {
  /** The timecode of the film's first frame. */
  start?: number;
  drop?: boolean;
}

/** A reel has eight letters or digits. */
const reelOf = (file: string): string =>
  file
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase()
    .slice(0, 8) || 'FILM';

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

export function writeEdl(cut: CutList, o: EdlOptions = {}): string {
  const drop = !!o.drop;
  const zero = o.start ?? 0;
  const code = (f: number) => smpteTimecode(f, cut.fps, drop);
  const out = [`TITLE: ${oneLine(cut.title).slice(0, 70)}`, `FCM: ${drop ? '' : 'NON-'}DROP FRAME`, ''];
  let n = 0;
  const event = (reel: string, track: string, source: number, start: number, length: number) => {
    const head = `${String(++n).padStart(3, '0')}  ${reel.padEnd(8)} ${track.padEnd(5)} C        `;
    out.push(
      `${head}${code(source)} ${code(source + length)} ${code(zero + start)} ${code(zero + start + length)}`,
    );
  };
  for (const p of cut.pieces) {
    event(p.file ? reelOf(p.file) : 'BL', 'V', p.source, p.start, p.length);
    if (p.file) out.push(`* FROM CLIP NAME: ${p.file}`);
    if (p.kind === 'BETWEEN') out.push(`* BETWEEN SHOTS: ${oneLine(p.name)}`);
    else {
      out.push(`* SHOT: ${oneLine(p.name)}`);
      out.push(`* SHOT ID: ${p.id} FROM ${p.source} FRAMES ${p.length}`);
      if (p.sceneFrames) out.push(`* SCENE FRAMES: ${p.sceneFrames.join('-')}`);
      if (p.transition) out.push(`* BEGINS WITH: ${p.transition.type} ${p.transition.length}`);
      if (p.ending) out.push(`* ENDS WITH: ${p.ending.type} ${p.ending.length}`);
      if (p.text) out.push(`* COMMENT: ${oneLine(p.text).slice(0, 200)}`);
    }
  }
  if (cut.media === 'FILM' && cut.length) {
    event(reelOf(cut.file), 'AA', 0, 0, cut.length);
    out.push(`* FROM CLIP NAME: ${cut.file}`);
  }
  return out.join('\n') + '\n';
}

/** A piece of a cut that was read: which frames of which file, and of which shot where the file says it. */
export interface ReadPiece {
  /** The name of the clip or its file. */
  name: string;
  /** Its first frame in the file and how many. */
  source: number;
  length: number;
  /** The shot as it was when the cut was written: its id and which frames of the file it was. */
  shot: { id: string; name: string; source: number; length: number } | null;
  /** Nothing is seen: black, a gap, or what lay between shots. */
  empty: boolean;
}

export interface ReadCut {
  pieces: ReadPiece[];
  notes: string[];
}

const EVENT =
  /^\s*(\d{1,6})\s+(\S+)\s+(\S+)\s+([A-Z]\w*)(?:\s+(\d+))?\s+(\d\d[:;]\d\d[:;]\d\d[:;.]\d\d)\s+(\d\d[:;]\d\d[:;]\d\d[:;.]\d\d)\s+(\d\d[:;]\d\d[:;]\d\d[:;.]\d\d)\s+(\d\d[:;]\d\d[:;]\d\d[:;.]\d\d)/;

/** Reads the picture track of an EDL; pieces lie in the order of the film, with the holes between them. */
export function readEdl(text: string, fps: number): ReadCut {
  const notes: string[] = [];
  const events: (ReadPiece & { at: number })[] = [];
  let drop = false;
  let now: (ReadPiece & { at: number }) | null = null;
  for (const line of text.split(/\r\n?|\n/)) {
    if (/^\s*FCM:/i.test(line)) drop = !/NON/i.test(line);
    const m = EVENT.exec(line);
    if (m) {
      now = null;
      if (!/V|^B$/.test(m[3].toUpperCase())) continue;
      const [a, b, from, to] = m.slice(6, 10).map((t) => readSmpte(t, fps, drop || /;/.test(t)));
      if (a === null || b === null || from === null || to === null) {
        notes.push(`Event ${m[1]} has a timecode that does not exist at ${fps} frames a second`);
        continue;
      }
      if (to <= from) continue;
      if (m[4] !== 'C')
        notes.push(`Event ${m[1]} is not a cut (${m[4]}): transitions are not read from an EDL`);
      if (Math.abs(b - a - (to - from)) > 1)
        notes.push(`Event ${m[1]} changes the speed: it is read at its own`);
      const empty = /^(?:BL|BLACK)$/i.test(m[2]);
      now = { name: m[2], source: a, length: to - from, shot: null, empty, at: from };
      events.push(now);
      continue;
    }
    if (!now) continue;
    const name = /^\*\s*FROM CLIP NAME:\s*(.+?)\s*$/i.exec(line);
    if (name) now.name = name[1];
    if (/^\*\s*BETWEEN SHOTS:/i.test(line)) now.empty = true;
    const called = /^\*\s*SHOT:\s*(.+?)\s*$/i.exec(line);
    if (called) now.name = called[1];
    const id = /^\*\s*SHOT ID:\s*(\S+) FROM (\d+) FRAMES (\d+)/i.exec(line);
    if (id) now.shot = { id: id[1], name: now.name, source: Number(id[2]), length: Number(id[3]) };
  }
  events.sort((x, y) => x.at - y.at);
  const pieces: ReadPiece[] = [];
  let end = events[0]?.at ?? 0;
  for (const { at, ...piece } of events) {
    if (at > end) pieces.push({ name: '', source: 0, length: at - end, shot: null, empty: true });
    pieces.push(piece);
    end = Math.max(end, at + piece.length);
  }
  return { pieces, notes };
}
