import { getShots } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import type { GroundCover, GroundKey, GroundState, ObjectData, WorldSettings } from '../doc/types';
import { frameInput } from './frame-input';
import type { ShotScene } from './shot-scene';

/*
 * How wet and how snowed in a place is at a frame of the scene: what was written (WorldSettings.ground, with or
 * without keys), and what the rain and the snow of the scene have done by then. Rain and snow are effects with a
 * first frame and a length, so what they have done is a function of the frame, and no frame needs the one before.
 */

const DRY: GroundCover = { wet: 0, puddles: 0, snow: 0 };
export const GROUND_PARTS = ['wet', 'puddles', 'snow'] as const;

/** Effects that fall from the sky: how hard it rains and snows at an intensity of 1. */
export const FALLING: Readonly<Record<string, { rain: number; snow: number }>> = {
  rain: { rain: 0.5, snow: 0 },
  downpour: { rain: 1, snow: 0 },
  snow: { rain: 0, snow: 0.5 },
  blizzard: { rain: 0, snow: 1 },
};
/** Seconds after which two thirds of what there will be is there, in a rain or a snowfall of 1. */
const WET_IN = 3;
const PUDDLES_IN = 30;
const SNOW_IN = 30;
/** Seconds in which a place dries after the rain, and its puddles do. */
const DRIES_IN = 240;
const PUDDLES_LAST = 900;

const unit = (x: unknown): number => (typeof x === 'number' && x > 0 ? Math.min(1, x) : 0);
const smooth = (t: number): number => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};

/** What is written for a frame: the keys, straight from one to the next, or the values that stay. */
export function groundAtFrame(g: GroundState, frame: number): GroundCover {
  const keys = g.keys;
  if (!keys?.length) return { wet: unit(g.wet), puddles: unit(g.puddles), snow: unit(g.snow) };
  const next = keys.findIndex((k) => k.frame > frame);
  const b = keys[next < 0 ? keys.length - 1 : next];
  const a = next > 0 ? keys[next - 1] : b;
  const t = a === b ? 0 : (frame - a.frame) / (b.frame - a.frame);
  const mix = (k: (typeof GROUND_PARTS)[number]) => unit(a[k] + (b[k] - a[k]) * t);
  return { wet: mix('wet'), puddles: mix('puddles'), snow: mix('snow') };
}

/** `keys` with others put among them, by frame; one at the same frame is replaced. */
export function withGroundKeys(keys: readonly GroundKey[], more: readonly GroundKey[]): GroundKey[] {
  const at = new Map<number, GroundKey>();
  for (const k of [...keys, ...more]) at.set(k.frame, k);
  return [...at.values()].sort((a, b) => a.frame - b.frame);
}

/** A rain or a snowfall: how hard, and how many seconds ago it began and ended (Infinity: always, −1: not yet). */
export interface Fall {
  rain: number;
  snow: number;
  since: number;
  /** Seconds since it ended; −1 while it falls. */
  over: number;
}

/** What one fall has left by now. */
export function leftBy(f: Fall): GroundCover {
  if (f.since < 0) return DRY;
  const fell = f.over > 0 ? f.since - f.over : f.since;
  const after = Math.max(0, f.over);
  const by = (amount: number, seconds: number) => (amount > 0 ? 1 - Math.exp((-fell * amount) / seconds) : 0);
  return {
    wet: by(f.rain, WET_IN) * (1 - smooth(after / DRIES_IN)),
    puddles: by(f.rain, PUDDLES_IN) * Math.min(1, 0.45 + 0.4 * f.rain) * (1 - smooth(after / PUDDLES_LAST)),
    snow: by(f.snow, SNOW_IN) * Math.min(1, 0.6 + 0.5 * f.snow),
  };
}

/** The rain and the snow of the scene as a shot sees it. */
export function fallsAt(
  doc: SceneDoc,
  frame: number,
  shot: string | null | undefined,
  hidden: (o: ObjectData) => boolean,
): Fall[] {
  const fps = doc.getScene().fps || 24;
  let first: number | null = null;
  const out: Fall[] = [];
  for (const o of frameInput(doc).raw) {
    const kind = o.effect && Object.hasOwn(FALLING, o.effect.preset) ? FALLING[o.effect.preset] : null;
    if (!kind || hidden(o)) continue;
    const { frame: from = null, length = null, intensity = 1 } = o.effect!.options ?? {};
    const much = typeof intensity === 'number' && intensity > 0 ? intensity : 1;
    // (what begins with the scene has been falling for long: nobody saw it begin)
    first ??= firstFrame(doc, shot);
    const always = typeof from !== 'number' || (from <= first && from <= frame);
    const end = typeof from === 'number' && typeof length === 'number' ? from + length : Infinity;
    const over = frame >= end ? (frame - end) / fps : -1;
    out.push({
      rain: Math.min(1, kind.rain * much),
      snow: Math.min(1, kind.snow * much),
      since: always ? 3600 + Math.max(0, over) : (frame - (from as number)) / fps,
      over,
    });
  }
  return out;
}

/** The first frame of the script scene a shot belongs to, or of the whole scene. */
function firstFrame(doc: SceneDoc, shot: string | null | undefined): number {
  const scene = shot ? doc.getShotFilm(shot).scene : '';
  const own = scene ? getShots(doc).filter((s) => s.enabled && doc.getShotFilm(s.id).scene === scene) : [];
  return own.length ? Math.min(...own.map((s) => s.frame_start)) : doc.getScene().frame_start;
}

/** The world with what weather has left on it by a frame, as numbers alone; without any: as it is, or dry. */
export function groundedWorld(
  doc: SceneDoc,
  world: WorldSettings,
  frame: number,
  shot?: string | null,
  view?: ShotScene | null,
): WorldSettings {
  const { ground: g, ...rest } = world;
  if (!g) return g === undefined ? world : rest;
  const now: GroundState = groundAtFrame(g, frame);
  const fps = doc.getScene().fps || 24;
  if (g.falls) {
    const falls = fallsAt(doc, frame, shot, (o) => {
      const rule = view?.hidden(o) ?? null;
      return !!view?.hides(o) || (rule ?? o.hide_render);
    });
    for (const f of falls) {
      const left = leftBy(f);
      for (const k of GROUND_PARTS) now[k] = Math.max(now[k], left[k]);
      if (f.since < 0 || f.over >= 0) continue;
      if (f.rain > 0) now.rain = Math.max(now.rain ?? 0, f.rain);
      if (f.snow > 0) now.snowing = Math.max(now.snowing ?? 0, f.snow);
    }
  }
  if (unit(g.people) > 0) now.people = unit(g.people);
  if (g.panes && unit(g.panes.amount) > 0) {
    const { from, ...panes } = g.panes;
    // (what has run for long has done so by another number of seconds in every scene frame)
    const seconds = from === undefined ? 600 + frame / fps : (frame - from) / fps;
    if (seconds > 0) now.panes = { ...panes, seconds };
  }
  if (g.prints?.length) {
    const prints = g.prints
      .map((t) => {
        const fills = !!t.fades || !!now.snowing;
        const steps = t.steps.filter((s) => s[0] <= frame);
        return { ...t, steps: steps.map((s) => [fills ? (frame - s[0]) / fps : 0, ...s.slice(1)]) };
      })
      .filter((t) => t.steps.length);
    if (prints.length) now.prints = prints;
  }
  // (rings in the puddles move; without them every frame has the same ground)
  if (now.rain) now.time = (frame - doc.getScene().frame_start) / fps;
  return now.wet || now.puddles || now.snow || now.people || now.panes || now.prints
    ? { ...rest, ground: now }
    : rest;
}
