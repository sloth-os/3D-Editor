import { docChangeToken } from '../doc/change-token';
import type { SceneDoc } from '../doc/scene-doc';
import { DeskScene } from '../desk/layout';
import type { FilmSettings, ShotData, StripData, TransitionData } from '../doc/types';
import type { ExportRenderDocument } from '../export/document';
import { hashString } from '../export/passes';
import { estimateFinishBytes, gradePicture, lookMovesWithFilm } from '../look/finish';
import { lookLut, type LookLut } from '../look/lut';
import {
  estimateShotPictureBytes,
  finalLook,
  renderShotPicture,
  type FilmQuality,
  type ShotPictureOptions,
} from '../look/picture';
import { completeLook } from '../look/settings';
import { decodeImage } from '../paint/decode';
import type { RenderedImage } from '../render';
import {
  blendColor,
  blendLayer,
  colorBytes,
  coverColor,
  coverLayer,
  drawBars,
  flatPicture,
  irisInto,
  smooth,
  straighten,
  transitionInto,
  weight,
  type FilmImage,
  type Layer,
  type PixelRect,
} from './compose';
import { titleFace } from './fonts/face';
import { imageLayer, imageLevels, imagePlaceAt, type ImageLevels } from './image-layer';
import { drawNotes, filmNotes, noteMeant, type FilmNote, type OpenNotes } from './notes';
import { slateLayers } from './slate';
import { placeCorrections } from './correction-place';
import { placeInPicture } from './stage-shots';
import {
  filmFade,
  filmPictureAt,
  filmStrips,
  filmTimeline,
  stripOpacity,
  type FilmPicture,
  type FilmStrip,
  type FilmTimeline,
  type FilmView,
} from './timeline';
import { drawTitle, fadesInWhole, titleLayoutOf, titlePose, type TitleShow } from './title-picture';
import type { TitleLayout } from './title-layout';
import { frameShape, type FilmFrame } from './titles';

/*
 * A frame of the film, any of them, alone and in any order (docs/film.md "A frame of the film"): the
 * shot or the two shots of a transition, the film's opening and closing, the strips over it, the bars
 * of its shape, and the subtitles last. `filmFramePlan` says beforehand what a frame needs and which
 * frames show the same picture.
 */

/** Whether a shot shows its storyboard panel: never, when it has no camera yet, or whenever it has one. */
export const BOARD_MODES = ['NEVER', 'MISSING', 'ALWAYS'] as const;
export type BoardMode = (typeof BOARD_MODES)[number];

export interface FilmFrameOptions {
  width: number;
  height: number;
  /** How well the shots are drawn (default 'standard'). */
  quality?: FilmQuality;
  /** Default 'MISSING': a shot without a camera shows its board, or a slate with its name. */
  boards?: BoardMode;
  /** False leaves out titles, images, colours and look changes over the edit. */
  strips?: boolean;
  /** Draw the subtitles (default: the film's `burn_subtitles`). */
  subtitles?: boolean;
  /** Lays what was drawn for open notes of this frame over it, with their numbers (`filmNotes`). */
  notes?: OpenNotes;
  /** Leaves out motion blur, lens blur and grain: a quick look at a frame. */
  plain?: boolean;
  /**
   * Stands between the frame and the drawing of its shots (`draw`): an exporter that keeps pictures gives
   * back one it has. The picture is written into: it must be the caller's own.
   */
  shotPicture?(want: WantedShotPicture, draw: (entry?: ExportRenderDocument) => RenderedImage): RenderedImage;
}

/** A shot's picture as a film frame asks for it: the arguments of `renderShotPicture`. */
export interface WantedShotPicture {
  shot: ShotData;
  sceneFrame: number;
  opts: ShotPictureOptions;
}

/** What a frame needs of one shot. */
export interface FilmFrameShot {
  shot: string;
  name: string;
  /** The scene frame it is seen at (fractional at other speeds than 1). */
  scene_frame: number;
  /** What is shown: the rendered shot, its storyboard panel, or a slate with its name. */
  source: 'SHOT' | 'BOARD' | 'SLATE';
}

export interface FilmFramePlan {
  frame: number;
  /** The same for frames that show the same picture (with the same options, in the same document). */
  key: string;
  /** The shots drawn for it: none in a gap, two in a transition. Only `SHOT` ones evaluate the scene. */
  shots: FilmFrameShot[];
  /** The strips that show in it, from the lowest up. */
  strips: string[];
}

// ---------------------------------------------------------------------------- the film of a document

interface FilmIndex {
  timeline: FilmTimeline;
  strips: FilmStrip[];
  film: FilmSettings;
  /** Whether a shot's look has noise that moves from frame to frame. */
  moving: Map<string, boolean>;
  /** The notes of the review, read when a picture asks for them. */
  notes?: FilmNote[];
}

/** Whether the look of an adjustment strip is another one from frame to frame: its grain, or a correction's place. */
const movesOver = (look: StripData['look'], plain: boolean): boolean =>
  (!plain && lookMovesWithFilm(look)) ||
  !!look?.corrections?.some(
    (c) => c.from !== undefined || c.to !== undefined || (c.where.shape?.keys.length ?? 0) > 1,
  );

/** An adjustment strip lies over the cut: nothing of a scene can be followed in it. */
const NO_SHOT = { id: '', camera: null };

const indexes = new WeakMap<SceneDoc, { token: string; index: FilmIndex }>();

/** The timeline, strips and settings of a document, read again when it has changed. */
function filmIndex(doc: SceneDoc): FilmIndex {
  const token = docChangeToken(doc);
  const hit = indexes.get(doc);
  if (hit && token !== null && hit.token === token) return hit.index;
  const timeline = filmTimeline(doc);
  const strips = filmStrips(doc, timeline).filter((s) => s.strip.type !== 'SOUND');
  const index: FilmIndex = { timeline, strips, film: doc.getFilm(), moving: new Map() };
  if (token !== null) indexes.set(doc, { token, index });
  return index;
}

/** The open notes that stand at a film frame, of those meant. */
const openNotesAt = (index: FilmIndex, frame: number, which: OpenNotes): FilmNote[] =>
  (index.notes ??= filmNotes(index.timeline)).filter((n) => noteMeant(n, which) && n.frame === frame);

function movesWithFilm(doc: SceneDoc, index: FilmIndex, shot: string): boolean {
  let v = index.moving.get(shot);
  if (v === undefined) index.moving.set(shot, (v = lookMovesWithFilm(finalLook(doc, shot))));
  return v;
}

/** The colour of frames with nothing in them: black, or what the picture faded to or comes from. */
function emptyColor(index: FilmIndex, frame: number): readonly number[] {
  const { timeline: t, film } = index;
  const next = t.shots.find((s) => s.start > frame);
  const before = t.shots[(next?.index ?? t.shots.length) - 1];
  if (before?.ending) {
    const from = before.ending.color;
    if (!next?.transition) return from;
    // from the colour one ended in to the one the next comes from
    const w = (frame - before.start - before.length + 0.5) / next.gap;
    return next.transition.color.map((v, k) => from[k] + (v - from[k]) * Math.min(1, Math.max(0, w)));
  }
  if (!next) return t.shots.length && film.fade_out > 0 ? film.fade_color : [0, 0, 0];
  if (next.index === 0 && film.fade_in > 0) return film.fade_color;
  return next.transition ? next.transition.color : [0, 0, 0];
}

/** The colour a film frame with no shot in it shows, 0…1. */
export const filmEmptyColor = (doc: SceneDoc, frame: number): readonly number[] =>
  emptyColor(filmIndex(doc), frame);

function sourceOf(view: FilmView, doc: SceneDoc, boards: BoardMode): FilmFrameShot['source'] {
  const { shot, film } = view.shot;
  const filmed = !!shot.camera && !!doc.getObject(shot.camera);
  const board = !!film.board && !!doc.getImage(film.board);
  if (boards === 'NEVER') return 'SHOT';
  if (board && (boards === 'ALWAYS' || !filmed)) return 'BOARD';
  return filmed ? 'SHOT' : 'SLATE';
}

/** A strip as it stands at a frame. */
interface StripShow {
  s: FilmStrip;
  /** 0…256. */
  share: number;
  at: number;
}

interface Draft extends FilmFramePlan {
  picture: FilmPicture | null;
  views: { from: FilmFrameShot | null; to: FilmFrameShot | null };
  fade: number;
  /** Under this strip nothing shows. */
  covered: number;
  over: StripShow[];
  subtitles: StripShow[];
}

const short = (v: number): string => String(Math.round(v * 1000) / 1000);

function draftFrame(
  doc: SceneDoc,
  frame: number,
  o: Pick<FilmFrameOptions, 'boards' | 'strips' | 'subtitles' | 'plain' | 'notes'>,
): Draft {
  const index = filmIndex(doc);
  const { timeline: film } = index;
  const picture = filmPictureAt(film, frame);
  const boards = o.boards ?? 'MISSING';
  const over: StripShow[] = [];
  const subtitles: StripShow[] = [];
  const burn = o.subtitles ?? index.film.burn_subtitles;
  if (picture)
    for (const s of index.strips) {
      const { strip } = s;
      const sub = strip.type === 'SUBTITLE';
      if (sub ? !burn : o.strips === false) continue;
      if (frame < s.start || frame >= s.start + s.length) continue;
      const whole = strip.type !== 'TITLE' || fadesInWhole(strip.style);
      const share = weight(stripOpacity(whole ? s : { ...s, strip: { ...strip, fade_in: 0 } }, frame));
      if (share) (sub ? subtitles : over).push({ s, share, at: frame - s.start });
    }
  // a colour over everything hides what is under it
  let covered = -1;
  over.forEach((x, i) => {
    const { strip } = x.s;
    if (strip.type === 'COLOR' && strip.blend === 'OVER' && x.share === 256 && strip.color[3] >= 1)
      covered = i;
  });
  const shotOf = (v: FilmView | null | undefined): FilmFrameShot | null =>
    v && covered < 0
      ? {
          shot: v.shot.shot.id,
          name: v.shot.shot.name,
          scene_frame: v.sceneFrame,
          source: sourceOf(v, doc, boards),
        }
      : null;
  const views = { from: shotOf(picture?.view), to: shotOf(picture?.mix?.to) };
  const fade = covered < 0 && picture ? filmFade(film, index.film, frame) : 1;
  const shown = over.slice(Math.max(0, covered));

  const key: string[] = [];
  if (!picture) key.push('-');
  else if (covered < 0) {
    for (const v of [views.from, views.to])
      if (!v) key.push('.');
      else if (v.source !== 'SHOT') key.push(`${v.source}:${v.shot}`);
      else {
        const noise = !o.plain && movesWithFilm(doc, index, v.shot) ? `@${short(frame)}` : '';
        key.push(`${v.shot}:${short(v.scene_frame)}${noise}`);
      }
    if (picture.mix) key.push(`mix ${short(picture.mix.t)} ${picture.mix.transition.type}`);
    if (!views.from && !views.to) key.push(colorBytes(emptyColor(index, frame)).join(','));
    if (fade < 1) key.push(`fade ${short(fade)}`);
  }
  for (const x of [...shown, ...subtitles]) {
    const { strip } = x.s;
    let state = '';
    if (strip.type === 'ADJUSTMENT' && movesOver(strip.look, !!o.plain)) state = `@${short(frame)}`;
    else if (strip.type === 'IMAGE' && strip.motion) state = `+${short(x.at)}`;
    else if ((strip.type === 'TITLE' || strip.type === 'SUBTITLE') && titleMoves(doc, x, film.fps))
      state = `+${short(x.at)}`;
    key.push(`${strip.id}*${x.share}${state}`);
  }
  if (o.notes)
    for (const n of openNotesAt(index, Math.round(frame), o.notes))
      key.push(`note ${n.number} ${hashString(JSON.stringify(n.note.drawing ?? null))}`);
  return {
    frame,
    key: key.join('|'),
    shots: [views.from, views.to].filter((v) => v !== null),
    strips: [...shown, ...subtitles].map((x) => x.s.strip.id),
    picture,
    views,
    fade,
    covered,
    over,
    subtitles,
  };
}

const showOf = (doc: SceneDoc, x: StripShow, picture: FilmFrame, fps: number): TitleShow => {
  const { strip, length } = x.s;
  return {
    text: strip.text,
    style: strip.style,
    face: titleFace(doc, strip.style),
    picture,
    at: x.at,
    length,
    fade_in: strip.fade_in,
    fps,
  };
};

/** Whether a title looks different at the next frame, apart from its opacity. */
function titleMoves(doc: SceneDoc, x: StripShow, fps: number): boolean {
  const { style } = x.s.strip;
  if (style.animation === 'NONE' || style.animation === 'FADE') return false;
  if (style.animation === 'ROLL' || style.animation === 'TRACK') return true;
  const show = showOf(doc, x, { aspect: 16 / 9, x0: 0, y0: 0, x1: 1, y1: 1 }, fps);
  return !titlePose(show, titleLayoutOf(show)).still;
}

/**
 * What a frame of the film needs, without drawing it: the shots and their scene frames (to simulate
 * them beforehand, to spread the work), the strips over them, and a key that is the same for frames
 * with the same picture (holds, gaps, cards), which an exporter draws once. Outside the film the plan
 * is empty with the key '-'.
 */
export function filmFramePlan(
  doc: SceneDoc,
  frame: number,
  opts: Pick<FilmFrameOptions, 'boards' | 'strips' | 'subtitles' | 'plain' | 'notes'> = {},
): FilmFramePlan {
  const { key, shots, strips } = draftFrame(doc, frame, opts);
  return { frame, key, shots, strips };
}

/** The key of `filmFramePlan` alone. */
export const filmFrameKey = (
  doc: SceneDoc,
  frame: number,
  opts: Pick<FilmFrameOptions, 'boards' | 'strips' | 'subtitles' | 'plain' | 'notes'> = {},
): string => draftFrame(doc, frame, opts).key;

// ---------------------------------------------------------------------------- drawing

/** Bytes of unpacked images, and of finished titles, a render thread keeps. */
const MAX_IMAGE_BYTES = 192 * 1024 * 1024;
const MAX_LAYER_BYTES = 64 * 1024 * 1024;

/** What a render thread keeps between frames, for speed alone: everything in it can be made again. */
interface FrameCache {
  token: string | null;
  images: Map<Uint8Array, ImageLevels | null>;
  layers: Map<string, Layer | null>;
  layouts: Map<string, TitleLayout>;
  luts: Map<string, LookLut | null>;
  /** What the cameras see, for an iris that follows somebody. */
  scene?: DeskScene;
}

const caches = new WeakMap<SceneDoc, FrameCache>();

function cacheOf(doc: SceneDoc): FrameCache {
  const token = docChangeToken(doc);
  let c = caches.get(doc);
  if (!c) {
    c = { token, images: new Map(), layers: new Map(), layouts: new Map(), luts: new Map() };
    caches.set(doc, c);
  }
  if (c.token !== token || token === null) {
    // images go by their bytes and stay
    c.layers.clear();
    c.layouts.clear();
    c.luts.clear();
    c.scene = undefined;
    c.token = token;
  }
  return c;
}

/** Drops the oldest of a cache until `bytes` of all it holds are at most `most`. */
function trim<K, V>(m: Map<K, V>, most: number, bytes: (v: V) => number): void {
  let sum = 0;
  for (const v of m.values()) sum += bytes(v);
  for (const [k, v] of m) {
    if (sum <= most || m.size <= 1) return;
    sum -= bytes(v);
    m.delete(k);
  }
}

function imageOf(doc: SceneDoc, cache: FrameCache, id: string | null): ImageLevels | null {
  const bytes = id ? doc.getImageBytes(id) : null;
  if (!bytes) return null;
  let im = cache.images.get(bytes);
  if (im === undefined) {
    const picture = decodeImage(bytes);
    im = picture && imageLevels(picture);
  } else cache.images.delete(bytes);
  // the last one used stands last
  cache.images.set(bytes, im);
  trim(cache.images, MAX_IMAGE_BYTES, (x) => x?.bytes ?? 0);
  return im;
}

/** Keeps a layer that looks the same at other frames. */
function kept(cache: FrameCache, key: string, make: () => Layer | null): Layer | null {
  let l = cache.layers.get(key);
  if (l === undefined) {
    l = make();
    cache.layers.set(key, l);
    trim(cache.layers, MAX_LAYER_BYTES, (x) => x?.data.length ?? 64);
  }
  return l;
}

/** The picture inside the bars, in whole pixels. */
function rectOf(shape: FilmFrame, width: number, height: number): PixelRect {
  const [mx, my] = [Math.round(shape.x0 * width), Math.round(shape.y0 * height)];
  return { x0: mx, y0: my, x1: width - mx, y1: height - my };
}

/**
 * Draws frame `frame` of the film (from 0, may be fractional): opaque display pixels of
 * `opts.width` × `opts.height`. Outside the film it is black. A film with rigid bodies simulates them
 * for the shots of the frame, unless `entry.physics` holds the scene frame (`filmFramePlan` names it).
 */
export function renderFilmFrame(
  entry: ExportRenderDocument,
  frame: number,
  opts: FilmFrameOptions,
): RenderedImage {
  const { doc } = entry;
  const { width, height } = opts;
  const index = filmIndex(doc);
  const { film, timeline } = index;
  const plan = draftFrame(doc, frame, opts);
  const cache = cacheOf(doc);
  const stage = stageOf(doc, index, width, height);
  const { shape, rect } = stage;
  if (!plan.picture) return flatPicture(width, height, [0, 0, 0]);
  const empty = emptyColor(index, frame);

  const shotPicture = (v: FilmView, what: FilmFrameShot): FilmImage => {
    if (what.source === 'SHOT') {
      const { shot } = v.shot;
      const how: ShotPictureOptions = {
        width,
        height,
        quality: opts.quality,
        range: v.shot.free,
        plain: opts.plain,
        // counted from the shot, not from the film: its grain stays when the shots before it change
        filmFrame: Math.round(shot.frame_start) + Math.round(frame - v.shot.start),
      };
      const draw = (e: ExportRenderDocument = entry) => renderShotPicture(e, shot, v.sceneFrame, how);
      return opts.shotPicture
        ? opts.shotPicture({ shot, sceneFrame: v.sceneFrame, opts: how }, draw)
        : draw();
    }
    const image = flatPicture(width, height, [0, 0, 0]);
    const board = what.source === 'BOARD' ? imageOf(doc, cache, v.shot.film.board) : null;
    const layers = board
      ? [
          kept(cache, `board ${v.shot.film.board} ${width}x${height}`, () =>
            imageLayer(board, { fit: 'CONTAIN', scale: 1, shift: [0, 0] }, rect, height),
          ),
        ]
      : slateLayers(v.shot, timeline.fps, shape, width, height);
    for (const l of layers) if (l) blendLayer(image, l, 256);
    return image;
  };

  // 1–3: the shot, or the two of a transition
  let out: FilmImage;
  const { mix, view } = plan.picture;
  if (plan.covered >= 0) out = flatPicture(width, height, [0, 0, 0]);
  else {
    const side = (v: FilmView | null, what: FilmFrameShot | null, color: readonly number[]): FilmImage =>
      v && what ? shotPicture(v, what) : flatPicture(width, height, color);
    out = side(view, plan.views.from, mix ? mix.transition.color : empty);
    // the renderer's picture belongs to us: it makes a new one each time
    if (mix) {
      const b = side(mix.to, plan.views.to, mix.transition.color);
      const center = irisCenter(doc, cache, mix.to ?? view, mix.transition, rect, width, height);
      transitionInto(out, b, mix.transition, mix.t, rect, view ? (mix.to ? null : 'B') : 'A', center);
    }
    // 4: the film's opening and closing
    if (plan.fade < 1) {
      if (film.fade_shape === 'IRIS') {
        const was: FilmImage = { ...out, data: new Uint8ClampedArray(out.data) };
        out = flatPicture(width, height, film.fade_color);
        irisInto(out, was, smooth(plan.fade), 0.02, rect);
      } else blendColor(out, film.fade_color, 256 - weight(plan.fade));
    }
  }

  // 5: the strips
  plan.over.forEach((x, i) => {
    if (i >= plan.covered) drawStrip(x);
  });
  // 6 and 7: the bars, and the subtitles over them
  if (rect.x0 || rect.y0) drawBars(out, rect);
  for (const x of plan.subtitles) drawStrip(x);
  // 8: the notes of a review
  if (opts.notes) drawNotes(out, openNotesAt(index, Math.round(frame), opts.notes));
  return out;

  function drawStrip(x: StripShow): void {
    const s: StripData = x.s.strip;
    switch (s.type) {
      case 'COLOR':
        return blendColor(out, s.color, weight((x.share / 256) * s.color[3]), s.blend);
      case 'ADJUSTMENT': {
        if (!s.look) return;
        const look = completeLook(s.look);
        if (!cache.luts.has(s.id)) cache.luts.set(s.id, lookLut(doc, look));
        return gradePicture(out as RenderedImage, look, x.share / 256, Math.round(frame), {
          lut: cache.luts.get(s.id),
          plain: opts.plain,
          corrections:
            look.corrections && placeCorrections(doc, look, NO_SHOT, Math.round(frame), width / height),
        });
      }
      default: {
        const layer = stripLayer(doc, cache, x, stage);
        if (layer) blendLayer(out, layer, x.share, s.blend);
      }
    }
  }
}

/**
 * The pixel an iris closes on or opens from, null for the middle of the picture. An object is followed as the shot's
 * camera sees it, an actor by the face; what is out of the picture draws the circle to its edge.
 */
function irisCenter(
  doc: SceneDoc,
  cache: FrameCache,
  view: FilmView | null,
  tr: TransitionData,
  r: PixelRect,
  width: number,
  height: number,
): [number, number] | null {
  const { center } = tr;
  if (tr.type !== 'IRIS' || !center) return null;
  if (typeof center !== 'string') return [r.x0 + center[0] * (r.x1 - r.x0), r.y0 + center[1] * (r.y1 - r.y0)];
  const camera = view?.shot.shot.camera;
  if (!camera || !doc.getObject(center)) return null;
  const scene = (cache.scene ??= new DeskScene(doc));
  const at = placeInPicture(scene, camera, center, view.sceneFrame, view.shot.shot);
  if (!at) return null;
  // on a grid, for the last bit of a turned camera differs between machines
  const within = (v: number, lo: number, hi: number): number =>
    Math.min(hi, Math.max(lo, Math.round(v * 16) / 16));
  return [within(at[0] * width, r.x0, r.x1), within(at[1] * height, r.y0, r.y1)];
}

/** Where strips are drawn: the picture's size, the film's shape in it, and its frames a second. */
interface Stage {
  width: number;
  height: number;
  shape: FilmFrame;
  rect: PixelRect;
  fps: number;
}

/** What an image, a title or a subtitle lays over the picture at a frame, without its opacity. */
function stripLayer(doc: SceneDoc, cache: FrameCache, x: StripShow, on: Stage): Layer | null {
  const { strip: s, length } = x.s;
  const { width, height, shape, rect } = on;
  const key = `${s.id} ${width}x${height}`;
  if (s.type === 'IMAGE') {
    const im = imageOf(doc, cache, s.image);
    if (!im) return null;
    const make = (): Layer | null =>
      imageLayer(im, imagePlaceAt(s, x.at / Math.max(1, length - 1)), rect, height);
    return s.motion ? make() : kept(cache, key, make);
  }
  if (s.type !== 'TITLE' && s.type !== 'SUBTITLE') return null;
  const show = showOf(doc, x, shape, on.fps);
  const at = `${s.id} ${shape.aspect}`;
  let layout = cache.layouts.get(at);
  if (!layout) cache.layouts.set(at, (layout = titleLayoutOf(show)));
  const l = layout;
  const make = (): Layer | null => drawTitle(show, width, height, l);
  return s.style.animation !== 'ROLL' && titlePose(show, l).still ? kept(cache, key, make) : make();
}

function stageOf(doc: SceneDoc, index: FilmIndex, width: number, height: number): Stage {
  const r = doc.getRender();
  const shape = frameShape(width, height, r.resolution_x / r.resolution_y, index.film.aspect);
  return { width, height, shape, rect: rectOf(shape, width, height), fps: index.timeline.fps };
}

export interface FilmOverlay {
  /** Straight RGBA, clear where the shot shows: what lies over a viewport's picture of the shot. */
  image: FilmImage;
  /** False when the frame holds what cannot be laid over: a look change, a blend other than OVER. */
  exact: boolean;
}

/**
 * What `renderFilmFrame` lays over the shot at a frame, for a view that draws the shot itself: the
 * film's fades, colours, images and titles, the bars and the subtitles, letter for letter as in the
 * finished picture. Null when nothing lies over it. A transition is not in it.
 */
export function renderFilmOverlay(
  doc: SceneDoc,
  frame: number,
  opts: Pick<FilmFrameOptions, 'width' | 'height' | 'strips' | 'subtitles' | 'boards'>,
): FilmOverlay | null {
  const { width, height } = opts;
  const index = filmIndex(doc);
  const plan = draftFrame(doc, frame, opts);
  if (!plan.picture) return null;
  const stage = stageOf(doc, index, width, height);
  const { rect } = stage;
  const over = plan.over.slice(Math.max(0, plan.covered));
  const barred = rect.x0 > 0 || rect.y0 > 0;
  if (plan.fade >= 1 && !over.length && !plan.subtitles.length && !barred) return null;
  const cache = cacheOf(doc);
  const image: FilmImage = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  let exact = true;
  const color = (c: readonly number[], share: number): void => coverColor(image, c, share);
  if (plan.covered < 0 && plan.fade < 1) {
    if (index.film.fade_shape === 'IRIS') exact = false;
    color(index.film.fade_color, 256 - weight(plan.fade));
  }
  const lay = (x: StripShow): void => {
    const { strip: s } = x.s;
    if (s.type === 'ADJUSTMENT' || s.blend !== 'OVER') exact = false;
    if (s.type === 'COLOR') return color(s.color, weight((x.share / 256) * s.color[3]));
    const layer = stripLayer(doc, cache, x, stage);
    if (layer) coverLayer(image, layer, x.share);
  };
  over.forEach(lay);
  if (barred) drawBars(image, rect);
  plan.subtitles.forEach(lay);
  straighten(image);
  return { image, exact };
}

/**
 * Bytes one render thread needs to draw frames of the film, besides the document and what the evaluator
 * keeps: its dearest shot with the renderer's buffers, the pictures of a transition, and what lies over
 * them.
 */
export function estimateFilmFrameBytes(
  doc: SceneDoc,
  opts: Pick<FilmFrameOptions, 'width' | 'height' | 'quality'>,
): number {
  const { timeline, strips } = filmIndex(doc);
  const picture = opts.width * opts.height * 4;
  let shots = 0;
  const boards = new Set<string>();
  for (const s of timeline.shots) {
    shots = Math.max(shots, estimateShotPictureBytes(doc, s.shot.id, opts));
    if (s.film.board) boards.add(s.film.board);
  }
  // the two shots and the flat colour between them
  let bytes = shots + picture * 3;
  if (strips.some((s) => s.strip.type === 'TITLE' || s.strip.type === 'SUBTITLE'))
    // layer, masks of letters, outline and shadow, and the blur's whole numbers
    bytes += picture * 3;
  const looks = strips.filter((s) => s.strip.type === 'ADJUSTMENT' && s.strip.look);
  if (looks.length)
    bytes += Math.max(
      ...looks.map((s) => estimateFinishBytes(completeLook(s.strip.look), opts.width, opts.height)),
    );
  for (const s of strips) if (s.strip.type === 'IMAGE' && s.strip.image) boards.add(s.strip.image);
  let images = 0;
  let largest = 0;
  for (const id of boards) {
    const im = doc.getImage(id);
    if (!im) continue;
    // with its halves
    const b = Math.ceil((im.width * im.height * 16) / 3);
    images += b;
    largest = Math.max(largest, b);
  }
  if (images) bytes += Math.max(largest, Math.min(images, MAX_IMAGE_BYTES)) + picture;
  if (strips.length) bytes += Math.min(MAX_LAYER_BYTES, picture * strips.length);
  return bytes;
}
