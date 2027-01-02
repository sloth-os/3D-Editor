import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import type { ClipKey, ClipWindow, ShotData, StripData } from '../doc/types';
import { defaultStrip } from '../doc/film-defaults';
import { DeskScene } from '../desk/layout';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { smooth } from './compose';
import { freeStripChannel, MAX_STRIPS } from './edit';
import { colorParam, filmFrame, frames, refuse, rgba, shotOf } from './params';
import { lookedAt, placeInPicture } from './stage-shots';
import { filmShotAt, filmStrips, filmTimeline, type FilmTimeline } from './timeline';
import { filmFrameShape } from './titles';

/*
 * Two shots in one picture: a telephone call, two places at once. Both lie over the cut as CLIP strips, each moved so
 * that its person stands in the middle of their half: the left one whole, the right one over it in a window that is one
 * side of a line, so nothing shows between them. The line comes in and slides away by keys of that window.
 */

export const SPLIT_SHAPES = ['VERTICAL', 'SLANTED', 'ROUND'] as const;
/** How far the line of SLANTED leans, in degrees, and how round ROUND is: shares of the frame's height. */
const LEAN = 10;
const ROUND_SIZE = 0.5;
/** The line beyond the edge of the frame: nothing of the other side shows. */
const AWAY = 0.62;

interface Side {
  shot: ShotData;
  /** Film frame its first frame lies at, when it is in the cut there. */
  cut: number | null;
  /** Where its person stands in its picture, from the left and the top. */
  at: [number, number];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const even = (v: number) => Math.round(v * 1e4) / 1e4;

/** Whom a shot is about: whoever is named, else the first its plan or its camera names that can be found. */
function personIn(doc: SceneDoc, scene: DeskScene, shot: ShotData, who?: string): [number, number] {
  const names = who ? [who] : [...(shot.subjects ?? []), ...(doc.getShotFilm(shot.id).plan?.who ?? [])];
  for (const name of names) {
    const id =
      doc.resolveObject(name)?.id ??
      doc.listObjects().find((o) => o.name.toLowerCase() === name.toLowerCase())?.id;
    if (!id) {
      if (who) refuse(`'${who}' is nobody in this project: give an object by name or id`, 'NOT_FOUND');
      continue;
    }
    const mid = Math.round((shot.frame_start + shot.frame_end) / 2);
    const p =
      shot.camera && lookedAt(scene, id, mid, shot)
        ? placeInPicture(scene, shot.camera, id, mid, shot)
        : null;
    if (p && p[0] > -0.2 && p[0] < 1.2) return [clamp(p[0], 0, 1), clamp(p[1], 0, 1)];
  }
  return [0.5, 0.45];
}

const split = defineOperator({
  id: 'film.split_screen',
  label: 'Split Screen',
  description:
    'Shows two shots of the film side by side for a while, each moved so that its person is in the middle of their half: ' +
    'a telephone call. The line between them can slide in and, with wipe, away at the end. The sound of both stays. Made ' +
    'of two CLIP strips.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    left: z.string().min(1).max(200).describe('The shot on the left (name or id)'),
    right: z
      .string()
      .min(1)
      .max(200)
      .describe('The shot on the right; with ROUND in a circle over the left one'),
    shape: z
      .enum(SPLIT_SHAPES)
      .default('VERTICAL')
      .describe('An upright line, a leaning one, or the right shot in a circle'),
    from: filmFrame('First film frame (default: where the one of them that is in the cut begins)').optional(),
    to: filmFrame('Last film frame (default: the last one of that shot)').optional(),
    come: frames('Frames over which the second picture slides in (0: a cut)', 0, 240).default(0),
    wipe: z
      .enum(['LEFT', 'RIGHT', 'NONE'])
      .default('NONE')
      .describe('Who goes out at the end, the line sliding over them: whoever hangs up'),
    wipe_frames: frames('Frames that takes', 2, 240).default(18),
    left_who: z
      .string()
      .max(200)
      .optional()
      .describe('Whom the left half shows (default: whom the shot is about)'),
    right_who: z.string().max(200).optional().describe('Whom the right half shows'),
    line: z
      .number()
      .min(0)
      .max(0.1)
      .default(0.006)
      .describe('Width of the line between, a share of the height'),
    line_color: colorParam('Its colour (default: a warm white)').optional(),
    sound: z
      .boolean()
      .default(true)
      .describe('The sounds of a shot that is not in the cut are laid here too'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const film = filmTimeline(doc);
    const shots = { left: shotOf(doc, p.left), right: shotOf(doc, p.right) };
    if (shots.left.id === shots.right.id) refuse('left and right are the same shot: give two');
    if (p.left_who) personKnown(doc, p.left_who);
    if (p.right_who) personKnown(doc, p.right_who);
    const placed = [shots.left, shots.right].flatMap((s) => film.shots.find((x) => x.shot.id === s.id) ?? []);
    if (!film.length) refuse('The film has no shots that show: enable one with desk.shot_update');
    const host = placed.sort((a, b) => a.start - b.start)[0];
    if (!host && p.from === undefined)
      refuse('Neither of the two is in the cut: give from, the film frame at which the split screen begins');
    const from = Math.round(p.from ?? host.start);
    const under = filmShotAt(film, from);
    if (!under) return refuse(`The film shows no shot at frame ${from}; it has ${film.length} frames`);
    const to = Math.round(p.to ?? under.start + under.length - 1);
    const length = to - from + 1;
    const wipe = p.wipe === 'NONE' ? 0 : p.wipe_frames;
    if (length < Math.max(2, p.come + wipe))
      refuse(
        `From ${from} to ${to} are ${length} frames, too few for what comes (${p.come}) and goes (${wipe}): give a later to, or fewer frames`,
      );
    const scene = new DeskScene(doc);
    const side = (shot: ShotData, who?: string): Side => {
      const s = film.shots.find((x) => x.shot.id === shot.id);
      const seen = s && s.start + s.length > from && s.start <= to;
      return { shot, cut: seen ? s.start : null, at: personIn(doc, scene, shot, who) };
    };
    const left = side(shots.left, p.left_who);
    const right = side(shots.right, p.right_who);
    const r = doc.getRender();
    const shape = filmFrameShape(doc);
    const aspect =
      ((shape.x1 - shape.x0) * (r.resolution_x / r.resolution_y)) / Math.max(0.01, shape.y1 - shape.y0);
    const round = p.shape === 'ROUND';
    const lean = p.shape === 'SLANTED' ? LEAN : 0;
    const spread = lean ? Math.tan((lean * Math.PI) / 180) / 2 / aspect : 0;
    // as far as its picture reaches: no edge of it may show in its half
    const reach = 0.5 - spread;
    const leftShift = round ? 0 : even(clamp(0.25 - left.at[0], -reach, 0) * aspect);
    const rightShift = round ? 0 : even(clamp(0.75 - right.at[0], 0, reach) * aspect);

    const out = length - 1 - wipe;
    const keys: { left: ClipKey[]; right: ClipKey[] } = { left: [], right: [] };
    /**
     * The frame, on the way from `frame` (one side alone) to `other` (both there), up to which the picture of who is
     * alone stands in its own place: it has to cover its half in every frame, and the line goes past its edge.
     */
    const ownPlace = (alone: 'LEFT' | 'RIGHT', frame: number, other: number): number => {
      const shift = Math.abs(alone === 'LEFT' ? leftShift : rightShift) / aspect;
      const way = Math.sign(other - frame);
      const eased = (v: number) => smooth(Math.min(1, Math.max(0, v)));
      const covers = (at: number): boolean => {
        for (let f = frame; f !== other; f += way) {
          const half = 0.5 - AWAY * eased((other - f) / (other - frame)) - spread;
          if (shift * eased((f - at) / (other - at)) > Math.max(0, half)) return false;
        }
        return true;
      };
      let at = frame;
      while (at + way !== other && !covers(at)) at += way;
      return at;
    };
    /** Who is alone on the picture before the line comes, and after it has gone; `other`: where both are there. */
    const stays = (alone: 'LEFT' | 'RIGHT', frame: number, other: number): void => {
      if (round) {
        // (the circle closes; or it grows over everything)
        const big = alone === 'RIGHT';
        keys.right.push({
          frame,
          ...(big
            ? { x: 0.5, y: 0.5, width: 1.5, height: 1.5, scale: 1 / 1.5, shift: [0, 0] }
            : { width: 0, height: 0 }),
        });
        return;
      }
      keys.right.push({
        frame,
        x: 0.5 + (alone === 'LEFT' ? AWAY : -AWAY),
        shift: alone === 'RIGHT' ? [0, 0] : [rightShift, 0],
      });
      keys.left.push({ frame, shift: alone === 'LEFT' ? [0, 0] : [leftShift, 0] });
      const own = ownPlace(alone, frame, other);
      if (own !== frame) keys[alone === 'LEFT' ? 'left' : 'right'].push({ frame: own, shift: [0, 0] });
    };
    const size = { width: even(ROUND_SIZE / aspect), height: ROUND_SIZE };
    const zoom = 1.15;
    const middle: ClipWindow = {
      shape: round ? 'ELLIPSE' : 'LINE',
      x: round ? even(1 - size.width / 2 - 0.05) : 0.5,
      y: round ? even(size.height / 2 + 0.07) : 0.5,
      width: round ? size.width : 1,
      height: round ? size.height : 1,
      angle: -lean,
      soft: 0,
      line: p.line,
      line_color: p.line_color ? rgba(p.line_color) : [0.96, 0.94, 0.9, 1],
    };
    const roundShift: [number, number] = [
      even(
        clamp((0.5 - right.at[0]) * aspect, -(aspect * zoom - 1) / 2, (aspect * zoom - 1) / 2) *
          ROUND_SIZE *
          zoom,
      ),
      even(clamp(right.at[1] - 0.5, -(zoom - 1) / 2, (zoom - 1) / 2) * ROUND_SIZE * zoom),
    ];
    const open = (frame: number): void => {
      if (round)
        keys.right.push({
          frame,
          x: middle.x,
          y: middle.y,
          width: middle.width,
          height: middle.height,
          scale: zoom,
          shift: roundShift,
        });
      else {
        keys.right.push({ frame, x: middle.x, shift: [rightShift, 0] });
        keys.left.push({ frame, shift: [leftShift, 0] });
      }
    };
    const base = under.shot.id === right.shot.id ? 'RIGHT' : 'LEFT';
    if (p.come) stays(base, -1, p.come - 1);
    open(p.come ? p.come - 1 : 0);
    if (wipe) {
      open(out);
      stays(p.wipe === 'LEFT' ? 'RIGHT' : 'LEFT', length - 1, out);
    }

    const has = doc.listStrips().length;
    const sounds = p.sound ? soundsOf(doc, film, [left, right], from, to) : [];
    if (has + 2 + sounds.length > MAX_STRIPS)
      refuse(`The film would have ${has + 2 + sounds.length} strips; it holds at most ${MAX_STRIPS}`);
    const { fps } = film;
    const lay = (
      s: Side,
      name: string,
      k: ClipKey[],
      window: ClipWindow | null,
      shift: [number, number],
    ): string => {
      const seconds = s.cut === null ? 0 : Math.max(0, (from - s.cut) / fps);
      const strip: Omit<StripData, 'id'> = {
        ...defaultStrip('CLIP', '', `${name}: ${s.shot.name}`),
        shot: under.shot.id,
        frame_start: from - under.start,
        frame_length: length,
        channel: freeStripChannel(doc, 'CLIP', { start: from, length }, film),
        fit: 'COVER',
        offset: seconds,
        shift,
        ...(round && window ? { scale: zoom } : {}),
        clip: { shot: s.shot.id, end: 'HOLD', turn: 0, window, ...(k.length > 1 ? { keys: k } : {}) },
      };
      const { id: _id, ...data } = strip as StripData;
      return doc.addStrip(data);
    };
    for (const k of [keys.left, keys.right]) k.sort((x, y) => x.frame - y.frame);
    const a = lay(left, 'Left', keys.left, null, [leftShift, 0]);
    const b = lay(right, 'Right', keys.right, middle, round ? roundShift : [rightShift, 0]);
    const laid = sounds.map((x) => {
      const start = from + x.at;
      const lasts = x.strip.frame_length || Math.ceil((doc.getSound(x.strip.sound!)?.duration ?? 1) * fps);
      const { id: _id, ...rest } = x.strip;
      return doc.addStrip({
        ...rest,
        shot: under.shot.id,
        frame_start: start - under.start,
        channel: freeStripChannel(doc, 'SOUND', { start, length: lasts }, film),
      });
    });
    for (const s of [left, right]) {
      const own = film.shots.find((x) => x.shot.id === s.shot.id);
      if (own && s.cut === null)
        ctx.report(
          'WARNING',
          `${s.shot.name} is in the film by itself too, at film frame ${own.start}: it is seen twice, and its sound stays there. desk.shot_update {"enabled": false} takes it out`,
        );
      const lasts = own ? own.length : s.shot.frame_end - s.shot.frame_start + 1;
      const needs = s.cut === null ? length : to - s.cut + 1;
      if (needs > lasts + 1)
        ctx.report(
          'WARNING',
          `${s.shot.name} ends ${needs - lasts} frames before the split screen: its last picture stays`,
        );
    }
    return {
      strips: { left: a, right: b },
      film_frames: [from, to],
      seconds: even(length / fps),
      sounds: laid.length,
      shifts: { left: leftShift, right: round ? roundShift : rightShift },
    };
  },
});

function personKnown(doc: SceneDoc, name: string): void {
  if (!doc.resolveObject(name) && !doc.listObjects().some((o) => o.name.toLowerCase() === name.toLowerCase()))
    refuse(`'${name}' is nobody in this project: give an object by name or id`, 'NOT_FOUND');
}

/** The sounds of shots that are not in the film at all: `at` frames after the split screen begins. */
function soundsOf(
  doc: SceneDoc,
  film: FilmTimeline,
  sides: readonly Side[],
  from: number,
  to: number,
): { strip: StripData; at: number }[] {
  const out: { strip: StripData; at: number }[] = [];
  const heard = new Set(filmStrips(doc, film, { muted: true }).map((s) => s.strip.id));
  for (const s of sides) {
    if (film.shots.some((x) => x.shot.id === s.shot.id)) continue;
    for (const strip of doc.listStrips())
      if (strip.type === 'SOUND' && strip.shot === s.shot.id && !heard.has(strip.id) && !strip.mute)
        if (from + strip.frame_start <= to) out.push({ strip, at: strip.frame_start });
  }
  return out;
}

export function registerSplitScreen(reg: OperatorRegistry): void {
  reg.register(split);
}
