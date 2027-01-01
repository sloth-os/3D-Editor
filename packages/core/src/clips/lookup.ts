import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import { EASING_INTERPOLATIONS } from '../doc/types';
import type { ActionData, NlaStripData, NlaTrackData, ObjectData } from '../doc/types';
import type { OperatorContext } from '../operators/context';
import { OperatorError } from '../operators/context';
import { nameList } from '../operators/datablocks';
import { resolveObjectIds } from '../operators/helpers';
import { tracksOf } from './action';
import { CHANNELS_HELP } from './channels';
import { sortedTrack } from './strips';

/* What the operators of clips and keys share: finding things by name, parameters, warnings. */

export const objectRef = z.string().describe('Object name or id');
export const objectRefs = z
  .array(z.string())
  .max(500)
  .optional()
  .describe('Object names or ids; without them the selected objects');
export const channelList = z.array(z.string().min(1)).max(300).optional();
export const channelsParam = (without: string) => channelList.describe(`${CHANNELS_HELP}. ${without}`);
export const frameNumber = z.number().min(-1_000_000).max(1_000_000);
/** A frame something begins or ends at: between two (the arrival of a walk) it is the nearer one. */
export const wholeFrame = frameNumber.overwrite(Math.round);

export const KEY_INTERPOLATIONS = ['CONSTANT', 'LINEAR', 'BEZIER', ...EASING_INTERPOLATIONS] as const;
export const KEY_EASINGS = ['AUTO', 'EASE_IN', 'EASE_OUT', 'EASE_IN_OUT'] as const;

export const round3 = (v: number): number => Math.round(v * 1000) / 1000;

export function findObject(ctx: OperatorContext, ref: string): ObjectData {
  const o = ctx.doc.resolveObject(ref);
  if (!o) throw new OperatorError(`Object '${ref}' not found`, 'NOT_FOUND');
  return o;
}

export function findObjects(ctx: OperatorContext, refs: string[] | undefined): ObjectData[] {
  const ids = [...new Set(resolveObjectIds(ctx, refs))];
  if (!ids.length)
    throw new OperatorError("No objects: name them in 'objects', or select them", 'INVALID_PARAMS');
  return ids.map((id) => ctx.doc.getObject(id)!);
}

export function findAction(doc: SceneDoc, ref: string): ActionData {
  const direct = doc.getAction(ref);
  if (direct) return direct;
  const all = doc.listActions();
  const found =
    all.find((a) => a.name === ref) ?? all.find((a) => a.name.toLowerCase() === ref.toLowerCase());
  if (found) return found;
  throw new OperatorError(
    `No clip '${ref}'${all.length ? `. There are: ${nameList(all.map((a) => a.name))}` : ' (the project has none yet: action.create_from or action.add make one)'}`,
    'NOT_FOUND',
  );
}

export const trackRef = z.union([z.string(), z.number().int()]);

/** A track by id, name or number (0 is the lowest, −1 the highest). */
export function findTrack(o: ObjectData, ref: string | number): NlaTrackData {
  const tracks = tracksOf(o);
  const t =
    typeof ref === 'number'
      ? tracks.at(ref)
      : (tracks.find((x) => x.id === ref) ?? tracks.find((x) => x.name === ref));
  if (t) return t;
  throw new OperatorError(
    `'${o.name}' has no track ${typeof ref === 'number' ? ref : `'${ref}'`}${tracks.length ? `; its tracks, lowest first: ${nameList(tracks.map((x) => x.name))}` : ' (it has none yet)'}`,
    'NOT_FOUND',
  );
}

export interface FoundStrip {
  track: NlaTrackData;
  strip: NlaStripData;
}

/** A strip by id or name; a name several strips have is refused with their ids. */
export function findStrip(o: ObjectData, ref: string): FoundStrip {
  const all = tracksOf(o).flatMap((track) => track.strips.map((strip) => ({ track, strip })));
  const byId = all.find((s) => s.strip.id === ref);
  if (byId) return byId;
  const named = all.filter((s) => s.strip.name === ref);
  if (named.length === 1) return named[0];
  if (named.length > 1)
    throw new OperatorError(
      `'${o.name}' has ${named.length} strips named '${ref}'; use an id: ${named
        .slice(0, 8)
        .map((s) => `${s.strip.id} (frames ${round3(s.strip.frame_start)}-${round3(s.strip.frame_end)})`)
        .join(', ')}`,
      'INVALID_PARAMS',
    );
  throw new OperatorError(
    `'${o.name}' has no strip '${ref}'${all.length ? `. It has ${nameList([...new Set(all.map((s) => s.strip.name))])}` : ' (nothing is on its tracks)'}`,
    'NOT_FOUND',
  );
}

/** Stores an object's tracks (none: takes the field away again). */
export function storeTracks(doc: SceneDoc, o: ObjectData, tracks: NlaTrackData[]): ObjectData {
  if (tracks.length > MAX_TRACKS)
    throw new OperatorError(`'${o.name}' would have more than ${MAX_TRACKS} tracks`, 'INVALID_PARAMS');
  const full = tracks.find((t) => t.strips.length > MAX_STRIPS);
  if (full)
    throw new OperatorError(
      `Track '${full.name}' would have more than ${MAX_STRIPS} strips: put some on another track`,
      'INVALID_PARAMS',
    );
  if (tracks.length) doc.updateObject(o.id, { nla_tracks: tracks.map(sortedTrack) });
  else doc.clearFields('objects', o.id, ['nla_tracks']);
  return doc.getObject(o.id)!;
}

export const MAX_TRACKS = 100;
export const MAX_STRIPS = 500;

/** A name no strip of the object has yet: `wave`, `wave.002`. */
export function freeStripName(tracks: readonly NlaTrackData[], name: string): string {
  const taken = new Set(tracks.flatMap((t) => t.strips.map((s) => s.name)));
  return freeName(taken, name);
}

export function freeName(taken: ReadonlySet<string>, name: string): string {
  if (!taken.has(name)) return name;
  const base = name.replace(/\.\d{3,}$/, '');
  for (let i = 1; ; i++) {
    const n = `${base}.${String(i).padStart(3, '0')}`;
    if (!taken.has(n)) return n;
  }
}

/** Collects warnings: they are reported, and part of the result under `warnings`. */
export class Warnings {
  readonly list: string[] = [];
  constructor(private readonly ctx: OperatorContext) {}
  add(text: string | null | undefined): void {
    if (!text || this.list.includes(text) || this.list.length >= 20) return;
    this.list.push(text);
    this.ctx.report('WARNING', text);
  }
  get result(): { warnings?: string[] } {
    return this.list.length ? { warnings: this.list } : {};
  }
}

/** What a strip is, for results. */
export function stripSummary(track: NlaTrackData, s: NlaStripData, actionName?: string) {
  return {
    strip: s.name,
    strip_id: s.id,
    track: track.name,
    ...(actionName !== undefined ? { action: actionName } : {}),
    frame_start: round3(s.frame_start),
    frame_end: round3(s.frame_end),
    ...(s.repeat !== 1 ? { repeat: round3(s.repeat) } : {}),
    ...(s.scale !== 1 ? { scale: round3(s.scale) } : {}),
    ...(s.blend_type !== 'REPLACE' ? { blend_type: s.blend_type } : {}),
    ...(s.influence !== 1 ? { influence: s.influence } : {}),
    ...(s.blend_in ? { blend_in: round3(s.blend_in) } : {}),
    ...(s.blend_out ? { blend_out: round3(s.blend_out) } : {}),
    extrapolation: s.extrapolation,
    ...(s.use_reverse ? { reverse: true } : {}),
    ...(s.mute ? { mute: true } : {}),
  };
}
