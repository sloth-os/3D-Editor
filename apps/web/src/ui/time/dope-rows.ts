import {
  channelsIn,
  shiftedFrame,
  type AnimChannel,
  type ChannelGroup,
  type ChannelGroupKind,
  type FCurve,
  type KeyShift,
} from '@3d-editor/core';
import { sortedFrames, type FrameRange } from './time-view';

/*
 * The rows of the Dope Sheet and what is chosen in them, without a page: rows from the channel tree of
 * the document (core channelsOf), where a row has keys, and sets of chosen keys. Curves are the
 * document's own and are only read.
 */

export interface DopeRow {
  id: string;
  kind: 'summary' | 'channel' | ChannelGroupKind;
  label: string;
  depth: number;
  /** null: nothing to open. */
  open: boolean | null;
  /** The channels whose keys it shows. */
  channels: readonly AnimChannel[];
  /** A driver sets it (all of its channels), so that keys do nothing. */
  driven: boolean;
  muted: boolean;
}

/** Groups with more channels than this start closed, as bones do. */
const MANY = 12;

/** Whether a group is open when nobody has opened or closed it. */
export const opensByDefault = (g: ChannelGroup): boolean => g.kind !== 'bone' && g.channels.length <= MANY;

const driven = (c: AnimChannel) => !!c.driver && !c.driver.mute;

/** The rows to list: a summary of all, then the groups with what the open ones hold. */
export function dopeRows(groups: readonly ChannelGroup[], isOpen: (g: ChannelGroup) => boolean): DopeRow[] {
  if (!groups.length) return [];
  const row = (r: Omit<DopeRow, 'driven' | 'muted'>): DopeRow => ({
    ...r,
    driven: r.channels.length > 0 && r.channels.every(driven),
    muted: r.channels.length > 0 && r.channels.every((c) => !!c.curve?.mute),
  });
  const out: DopeRow[] = [
    row({
      id: 'summary',
      kind: 'summary',
      label: 'Summary',
      depth: 0,
      open: null,
      channels: channelsIn(groups),
    }),
  ];
  const add = (g: ChannelGroup, depth: number) => {
    const open = isOpen(g);
    out.push(row({ id: g.id, kind: g.kind, label: g.label, depth, open, channels: channelsIn([g]) }));
    if (!open) return;
    for (const sub of g.groups) add(sub, depth + 1);
    for (const c of g.channels)
      out.push(
        row({
          id: `${g.id}|${c.key}`,
          kind: 'channel',
          label: c.label,
          depth: depth + 1,
          open: null,
          channels: [c],
        }),
      );
  };
  for (const g of groups) add(g, 0);
  return out;
}

// ------------------------------------------------------------------ where a row has keys

export interface KeyColumns {
  /** Ascending. */
  frames: readonly number[];
  /** For each frame but the last: nothing changes until the next one (a hold). */
  held: readonly boolean[];
}

function curvesOf(channels: readonly AnimChannel[]): Readonly<FCurve>[] {
  const out = new Set<Readonly<FCurve>>();
  for (const c of channels) if (c.curve) out.add(c.curve);
  return [...out];
}

export function keyColumns(channels: readonly AnimChannel[]): KeyColumns {
  const curves = curvesOf(channels);
  const all = new Set<number>();
  for (const fc of curves) for (const k of fc.keyframes) all.add(k.frame);
  const frames = sortedFrames(all);
  const place = new Map(frames.map((f, i) => [f, i]));
  // the stretches in which some curve moves, as a count that rises and falls along the columns
  const moving = new Int32Array(frames.length + 1);
  for (const fc of curves)
    for (let i = 1; i < fc.keyframes.length; i++) {
      const a = fc.keyframes[i - 1];
      const b = fc.keyframes[i];
      if (a.value === b.value || a.interpolation === 'CONSTANT') continue;
      moving[place.get(a.frame)!]++;
      moving[place.get(b.frame)!]--;
    }
  const held: boolean[] = [];
  let n = 0;
  for (let i = 0; i + 1 < frames.length; i++) held.push((n += moving[i]) === 0);
  return { frames, held };
}

// ------------------------------------------------------------------ chosen keys

/** Keys by the key of their curve (fcurveKey) and their frame. */
export type KeySelection = ReadonlyMap<string, ReadonlySet<number>>;
export const NO_KEYS: KeySelection = new Map();

/** How a new choice joins the one there is. */
export type ChoiceMode = 'set' | 'add' | 'remove' | 'toggle';

const hasAll = (sel: KeySelection, more: KeySelection): boolean => {
  for (const [key, frames] of more) {
    const has = sel.get(key);
    for (const f of frames) if (!has?.has(f)) return false;
  }
  return more.size > 0;
};

/** Whether every key of `more` is chosen (false for none). */
export const choosesAll = hasAll;

export function choose(sel: KeySelection, more: KeySelection, mode: ChoiceMode): KeySelection {
  if (mode === 'set') return more;
  // several keys at once (a column of a row): taken out when all are chosen, else all are
  const away = mode === 'remove' || (mode === 'toggle' && hasAll(sel, more));
  const out = new Map(sel);
  for (const [key, frames] of more) {
    const next = new Set(out.get(key));
    for (const f of frames)
      if (away) next.delete(f);
      else next.add(f);
    if (next.size) out.set(key, next);
    else out.delete(key);
  }
  return out;
}

/** The keys of the channels whose frame `takes`. */
export function keysOf(
  channels: readonly AnimChannel[],
  takes: (frame: number) => boolean = () => true,
): KeySelection {
  const out = new Map<string, Set<number>>();
  for (const c of channels) {
    if (!c.curve || out.has(c.key)) continue;
    const frames = new Set<number>();
    for (const k of c.curve.keyframes) if (takes(k.frame)) frames.add(k.frame);
    if (frames.size) out.set(c.key, frames);
  }
  return out;
}

/** Of the chosen keys those the channels have now (others changed or removed the rest). */
export function presentKeys(channels: readonly AnimChannel[], sel: KeySelection): KeySelection {
  const out = new Map<string, ReadonlySet<number>>();
  for (const c of channels) {
    const chosen = sel.get(c.key);
    if (!chosen || !c.curve || out.has(c.key)) continue;
    const frames = new Set<number>();
    for (const k of c.curve.keyframes) if (chosen.has(k.frame)) frames.add(k.frame);
    if (frames.size) out.set(c.key, frames.size === chosen.size ? chosen : frames);
  }
  return out;
}

/** The chosen keys as the key operators take them (anim.keyframes_move, anim.keyframes_remove). */
export function keyRefs(sel: KeySelection): { fcurve: string; frame: number }[] {
  const out: { fcurve: string; frame: number }[] = [];
  for (const [fcurve, frames] of sel) for (const frame of frames) out.push({ fcurve, frame });
  return out;
}

export interface KeyExtent extends FrameRange {
  keys: number;
  /** The frames they stand on, ascending. */
  frames: number[];
}

/** From which to which frame the chosen keys reach; null without any. */
export function extentOf(sel: KeySelection): KeyExtent | null {
  const all = new Set<number>();
  let keys = 0;
  for (const frames of sel.values())
    for (const f of frames) {
      all.add(f);
      keys++;
    }
  if (!keys) return null;
  const frames = sortedFrames(all);
  return { keys, frames, start: frames[0], end: frames[frames.length - 1] };
}

/** The chosen keys where a shift (shiftedFrame) puts them. */
export function shiftedKeys(sel: KeySelection, shift: KeyShift): KeySelection {
  const out = new Map<string, Set<number>>();
  for (const [key, frames] of sel) out.set(key, new Set([...frames].map((f) => shiftedFrame(f, shift))));
  return out;
}

/** The frames of a row's chosen keys: those where every key is chosen, and those where some are. */
export function chosenColumns(
  channels: readonly AnimChannel[],
  sel: KeySelection,
): { all: number[]; some: number[] } {
  const chosen = new Map<number, number>();
  let any = false;
  const curves = new Map<string, Readonly<FCurve>>();
  for (const c of channels) if (c.curve) curves.set(c.key, c.curve);
  for (const key of curves.keys())
    for (const f of sel.get(key) ?? []) {
      chosen.set(f, (chosen.get(f) ?? 0) + 1);
      any = true;
    }
  if (!any) return { all: [], some: [] };
  const there = new Map<number, number>();
  for (const fc of curves.values())
    for (const k of fc.keyframes) if (chosen.has(k.frame)) there.set(k.frame, (there.get(k.frame) ?? 0) + 1);
  const all: number[] = [];
  const some: number[] = [];
  for (const [f, n] of chosen) (n >= (there.get(f) ?? 0) ? all : some).push(f);
  const up = (a: number, b: number) => a - b;
  return { all: all.sort(up), some: some.sort(up) };
}

/**
 * The stretch that puts one end of the chosen keys on frame `to` and leaves the other where it is: the
 * keys keep their order and a frame between the ends at least.
 */
export function stretchTo(extent: FrameRange, edge: 'start' | 'end', to: number): KeyShift {
  const pivot = edge === 'start' ? extent.end : extent.start;
  const from = edge === 'start' ? extent.start : extent.end;
  const span = from - pivot;
  if (!span) return { scale: 1, pivot };
  const sign = Math.sign(span);
  return { scale: Math.max(1, (to - pivot) * sign) / Math.abs(span), pivot };
}
