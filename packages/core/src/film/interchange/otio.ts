import { z } from 'zod';
import { MAX_SHOT_FRAME } from '../../desk/shots';
import type { CutList, CutPiece, CutSound } from './cut-list';
import type { ReadCut, ReadPiece } from './edl';

/*
 * OpenTimelineIO: the open JSON format of a cut. The shot's id, its scene and its frames stand in the metadata under
 * METADATA, which other programs keep, so a cut that was changed elsewhere can be read back.
 */

export const OTIO_METADATA = 'animated_film';

type Json = Record<string, unknown>;

export interface OtioOptions {
  /** Film frame number of the film's first frame. */
  start?: number;
  /** Also every sound of the edit, on tracks of their own. */
  sounds?: boolean;
}

export function writeOtio(cut: CutList, o: OtioOptions = {}): string {
  const time = (value: number): Json => ({ OTIO_SCHEMA: 'RationalTime.1', rate: cut.fps, value });
  const range = (start: number, length: number): Json => ({
    OTIO_SCHEMA: 'TimeRange.1',
    start_time: time(start),
    duration: time(length),
  });
  const media = (file: string, frames: number): Json => ({
    OTIO_SCHEMA: 'ExternalReference.1',
    metadata: {},
    name: file,
    available_range: range(0, frames),
    target_url: encodeURI(file),
  });
  const gap = (length: number, metadata: Json = {}): Json => ({
    OTIO_SCHEMA: 'Gap.1',
    metadata,
    name: '',
    source_range: range(0, length),
    effects: [],
    markers: [],
    enabled: true,
  });
  const clip = (name: string, reference: Json, source: Json, metadata: Json): Json => ({
    OTIO_SCHEMA: 'Clip.2',
    metadata,
    name,
    source_range: source,
    effects: [],
    markers: [],
    enabled: true,
    media_references: { DEFAULT_MEDIA: reference },
    active_media_reference_key: 'DEFAULT_MEDIA',
  });
  const track = (name: string, kind: 'Video' | 'Audio', children: Json[]): Json => ({
    OTIO_SCHEMA: 'Track.1',
    metadata: {},
    name,
    source_range: null,
    effects: [],
    markers: [],
    enabled: true,
    children,
    kind,
  });
  const about = (p: CutPiece): Json => ({
    [OTIO_METADATA]:
      p.kind === 'BETWEEN'
        ? { between: p.name }
        : {
            shot: p.id,
            name: p.name,
            scene: p.scene,
            source: p.source,
            length: p.length,
            scene_frames: p.sceneFrames,
            camera: p.camera,
            ...(p.transition ? { begins_with: `${p.transition.type} ${p.transition.length}` } : {}),
            ...(p.ending ? { ends_with: `${p.ending.type} ${p.ending.length}` } : {}),
            ...(p.text ? { shows: p.text } : {}),
          },
  });
  const pictures = cut.pieces.map((p) =>
    p.file
      ? clip(p.name, media(p.file, p.available), range(p.source, p.length), about(p))
      : gap(p.length, about(p)),
  );
  const tracks = [track('Picture', 'Video', pictures)];
  if (cut.media === 'FILM' && cut.length)
    tracks.push(
      track('Mix', 'Audio', [clip(cut.title, media(cut.file, cut.length), range(0, cut.length), {})]),
    );
  if (o.sounds)
    for (const lane of soundLanes(cut.sounds)) {
      const children: Json[] = [];
      let end = 0;
      for (const { strip, start, length } of lane.sounds) {
        if (start > end) children.push(gap(start - end));
        const missing = { OTIO_SCHEMA: 'MissingReference.1', metadata: {}, name: '', available_range: null };
        children.push(
          clip(strip.name, missing, range(0, length), {
            [OTIO_METADATA]: { strip: strip.id, bus: strip.bus, gain_db: strip.gain_db },
          }),
        );
        end = start + length;
      }
      tracks.push(track(lane.name, 'Audio', children));
    }
  return `${JSON.stringify(
    {
      OTIO_SCHEMA: 'Timeline.1',
      metadata: { [OTIO_METADATA]: { media: cut.media, film_frames: cut.length } },
      name: cut.title,
      global_start_time: time(o.start ?? 0),
      tracks: {
        OTIO_SCHEMA: 'Stack.1',
        metadata: {},
        name: 'tracks',
        source_range: null,
        effects: [],
        markers: [],
        enabled: true,
        children: tracks,
      },
    },
    null,
    1,
  )}\n`;
}

/** Sounds by bus on as few tracks as they need: on a track none lies over another. */
function soundLanes(sounds: readonly CutSound[]): { name: string; sounds: CutSound[] }[] {
  const lanes: { name: string; bus: string; end: number; sounds: CutSound[] }[] = [];
  for (const s of [...sounds].sort((a, b) => a.start - b.start)) {
    let lane = lanes.find((l) => l.bus === s.strip.bus && l.end <= s.start);
    if (!lane) {
      const { bus } = s.strip;
      const k = lanes.filter((l) => l.bus === bus).length + 1;
      lane = { name: `${bus[0]}${bus.slice(1).toLowerCase()} ${k}`, bus, end: 0, sounds: [] };
      lanes.push(lane);
    }
    lane.sounds.push(s);
    lane.end = s.start + s.length;
  }
  return lanes.sort((a, b) => a.bus.localeCompare(b.bus));
}

const frameNumber = z.number().min(-MAX_SHOT_FRAME).max(MAX_SHOT_FRAME);
const timeSchema = z.object({ rate: z.number().positive().max(1000), value: z.number().finite() });
const itemSchema = z.object({
  OTIO_SCHEMA: z.string(),
  name: z.string().nullish(),
  source_range: z.object({ start_time: timeSchema, duration: timeSchema }).nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
  media_reference: z.unknown().optional(),
  media_references: z.record(z.string(), z.unknown()).nullish(),
  effects: z.array(z.unknown()).nullish(),
});
const timelineSchema = z.object({
  OTIO_SCHEMA: z.string().startsWith('Timeline.'),
  tracks: z.object({
    children: z
      .array(z.object({ kind: z.string().nullish(), children: z.array(itemSchema).max(20_000).default([]) }))
      .max(1000),
  }),
});
const shotSchema = z.object({
  shot: z.string().min(1).max(200),
  name: z.string().max(200).default(''),
  source: frameNumber,
  length: frameNumber.min(1),
});

/** Reads the first picture track of an OpenTimelineIO file; throws with what is wrong when it is none. */
export function readOtio(text: string, fps: number): ReadCut {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('The text is not JSON');
  }
  const read = timelineSchema.safeParse(raw);
  if (!read.success) {
    const [issue] = read.error.issues;
    throw new Error(`It is not an OpenTimelineIO timeline: ${issue.path.join('.')} ${issue.message}`);
  }
  const notes: string[] = [];
  const videos = read.data.tracks.children.filter((t) => t.kind === 'Video');
  const track = videos[0];
  if (!track) throw new Error('The timeline has no picture track');
  if (videos.length > 1) notes.push(`Only the first of ${videos.length} picture tracks is read`);
  const pieces: ReadPiece[] = [];
  for (const item of track.children) {
    const schema = item.OTIO_SCHEMA.split('.')[0];
    if (schema === 'Transition') {
      notes.push('A transition was passed over: film.transition makes them');
      continue;
    }
    if (schema !== 'Clip' && schema !== 'Gap') {
      notes.push(`${schema} '${item.name ?? ''}' was passed over: only clips and gaps are read`);
      continue;
    }
    if (!item.source_range) {
      notes.push(`Clip '${item.name ?? ''}' says not which part of its file it is and was passed over`);
      continue;
    }
    const frames = (t: { rate: number; value: number }) => Math.round((t.value / t.rate) * fps);
    const about = item.metadata?.[OTIO_METADATA];
    const shot = shotSchema.safeParse(about);
    const length = frames(item.source_range.duration);
    if (length < 1) continue;
    if (item.effects?.length) notes.push(`Effects of clip '${item.name ?? ''}' are not read`);
    pieces.push({
      name: item.name ?? '',
      source: frames(item.source_range.start_time),
      length,
      shot: shot.success
        ? {
            id: shot.data.shot,
            name: shot.data.name,
            source: shot.data.source,
            length: shot.data.length,
          }
        : null,
      empty: schema === 'Gap' || (typeof about === 'object' && about !== null && 'between' in about),
    });
  }
  return { pieces, notes };
}
