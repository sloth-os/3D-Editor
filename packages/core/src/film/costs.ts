import type { SceneDoc } from '../doc/scene-doc';
import type { DeskMove } from '../doc/types';
import { outfitCost } from '../character/costs';
import { cameraMoveKeys } from '../desk/moves';
import { getShots, MAX_SHOTS } from '../desk/shots';
import {
  OPERATOR_FIXED_BYTES,
  keyframeEstimate,
  withObjects,
  type Estimator,
  type OperatorCosts,
} from '../operators/memory-base';
import { estimateRenderMemory } from '../export/memory';
import { estimateRenderBufferBytes } from '../render';
import { frameSamplingBytes, newKeyframesWrites } from '../operators/memory-keyframes';
import { setRayBytes } from '../sets/ray-cost';
import { filmBreakdown } from './breakdown';
import { FOCUS_STEP } from './camera-place';
import { COVERAGE_STYLES, planCoverage, type CoverageStyle } from './coverage';
import { rewrittenScenes } from './script-changes';
import { sceneCast } from './staging';

/*
 * What the operators of the film cost (operators/memory-base.ts OperatorCosts). Most write a few values
 * or a text; shots_from_script makes a camera per shot and keys it, check reads the scene at frames of
 * every shot.
 */

/** Channels a camera is keyed on: location, rotation, lens, focus. */
const CAMERA_CHANNELS = 8;
/** Frames the solver reads of a shot, with those that judge the cut into it. */
const FRAMES_PER_SHOT = 8;

/** So much longer an action may get than its words say, once people have walked through it (s). */
const ACTED_S = 2;

/** The most a call makes: every wanted scene planned anew in its style and pace, with time for all that is done. */
function plannedShots(
  doc: SceneDoc,
  p: Record<string, unknown>,
): { move: DeskMove | null; frames: number }[] {
  const scenes = filmBreakdown(doc).scenes;
  const wanted = (Array.isArray(p.scene) ? p.scene : p.scene === undefined ? [] : [p.scene]).map((n) =>
    String(n).trim().toUpperCase(),
  );
  const fps = doc.getScene().fps || 24;
  const style = COVERAGE_STYLES.includes(p.style as CoverageStyle) ? (p.style as CoverageStyle) : 'CLASSIC';
  const pace = typeof p.pace === 'number' && p.pace > 0 ? p.pace : 1;
  const out: { move: DeskMove | null; frames: number }[] = [];
  for (const s of scenes) {
    if (wanted.length && !wanted.includes(s.number.toUpperCase())) continue;
    const plan = planCoverage(s, {
      style,
      pace,
      before: scenes[s.index - 1] ?? null,
      last: s.index === scenes.length - 1,
      takes: new Map(s.beats.map((b, i) => [i, b.by ? b.seconds + ACTED_S : 0])),
    });
    for (const x of plan) out.push({ move: x.move ?? null, frames: Math.ceil(x.seconds * fps) });
    if (out.length > MAX_SHOTS) break;
  }
  return out.slice(0, MAX_SHOTS);
}

/** Channels of somebody placed: location, turn, scale and the bones of a pose; and the keys a cut leaves in each. */
const PLACE_CHANNELS = 9 + 22 * 6;
const KEYS_PER_CUT = 2;
/** Frames read to place the people of a scene: its first, and the cut before and after they are moved. */
const FRAMES_PER_SCENE = 3;

/** What placing `people` in `scenes` scenes keys. */
const placeWrites = (people: number, scenes: number, lower: string) =>
  newKeyframesWrites(KEYS_PER_CUT * PLACE_CHANNELS * people * scenes, PLACE_CHANNELS * people, lower);

/** The people of the film's largest scene, and of all of its cast. */
function peopleOf(doc: SceneDoc): number {
  const names = new Set(doc.getFilm().cast.map((r) => r.name.toUpperCase()));
  for (const s of filmBreakdown(doc).scenes) for (const n of s.characters) names.add(n);
  return names.size;
}

const stageCost: Estimator = (ctx, p) => {
  if (p.clear === true) return null;
  const scenes = Object.values(ctx.doc.getFilm().scenes).filter((s) => s.staging).length + 1;
  const e = keyframeEstimate(placeWrites(peopleOf(ctx.doc), scenes, 'the characters of the cast'))!;
  const frames = FRAMES_PER_SCENE * scenes;
  return { ...e, bytes: e.bytes + frameSamplingBytes(ctx.doc, frames) + setRayBytes(ctx.doc) };
};

const shotsFromScriptCost: Estimator = (ctx, p) => {
  if (p.apply === false || p.cameras === 'NONE') return null;
  const shots = plannedShots(ctx.doc, p);
  if (!shots.length) return null;
  const keys = shots.reduce((n, s) => n + cameraMoveKeys(s.move, s.frames).keys, 0);
  const lower = 'the scenes made at a time (scene), or pace';
  const scenes = filmBreakdown(ctx.doc).scenes.length;
  const people = p.stage === 'NONE' ? 0 : peopleOf(ctx.doc);
  const places = placeWrites(people, scenes, lower);
  const cameras = newKeyframesWrites(keys, CAMERA_CHANNELS * shots.length, lower);
  const base = keyframeEstimate({
    bytes: cameras.bytes + places.bytes,
    keys: cameras.keys + places.keys,
    stored: cameras.stored + places.stored,
    save: cameras.save + places.save,
    lower,
  })!;
  const frames = FRAMES_PER_SHOT * shots.length + (people ? FRAMES_PER_SCENE * scenes : 0);
  return withObjects(
    { ...base, bytes: base.bytes + frameSamplingBytes(ctx.doc, frames) + setRayBytes(ctx.doc) },
    { objects: shots.length, datablocks: { cameras: shots.length } },
    lower,
  );
};

/** New shots are of the coverage its scenes have now: at the most all of them. */
const conformCost: Estimator = (ctx, p) => {
  if (p.apply !== true) return null;
  const scene = p.scene ?? rewrittenScenes(ctx.doc, filmBreakdown(ctx.doc).scenes).map((r) => r.scene.number);
  if (Array.isArray(scene) && !scene.length) return null;
  return shotsFromScriptCost(ctx, { style: p.style, pace: p.pace, scene });
};

/** Channels of somebody who acts: the places, turns and scales of the bones and of the root, looks and the face. */
const ACTOR_CHANNELS = 60 + 12;
/** Keys a frame of somebody who runs all through a scene has, all channels together: nothing else writes more. */
const KEYS_PER_FRAME = 36;
/** Keys a channel has besides: where the scene begins and ends, and where the picture is cut. */
const KEYS_AT_CUTS = 4;
/** Bytes a frame of a clip takes for a bone while it is fitted to a body. */
const BONE_FRAME_BYTES = 200;

const performCost: Estimator = (ctx, p) => {
  const { doc } = ctx;
  const wanted = (Array.isArray(p.scene) ? p.scene : p.scene === undefined ? [] : [p.scene]).map((n) =>
    String(n).trim().toUpperCase(),
  );
  const lower = 'the scenes acted at a time (scene), or the people (who)';
  let keys = 0;
  let channels = 0;
  let bytes = 0;
  let shots = 0;
  let cameraKeys = 0;
  for (const s of filmBreakdown(doc).scenes) {
    if (wanted.length && !wanted.includes(s.number.toUpperCase())) continue;
    const mine = getShots(doc).filter((x) => x.enabled && doc.getShotFilm(x.id).scene === s.number);
    if (!mine.length) continue;
    const frames =
      Math.max(...mine.map((x) => x.frame_end)) - Math.min(...mine.map((x) => x.frame_start)) + 1;
    for (const { actor } of sceneCast(doc, s)) {
      const bones = Object.keys((actor && doc.getObject(actor)?.pose?.bones) || {}).length;
      if (!bones) continue;
      const own = 3 * bones + ACTOR_CHANNELS;
      channels += own;
      keys += KEYS_PER_FRAME * frames + KEYS_AT_CUTS * own;
      bytes += frames * bones * BONE_FRAME_BYTES;
    }
    if (p.cameras === 'KEEP') continue;
    shots += mine.length;
    for (const x of mine) cameraKeys += cameraMoveKeys(x.move, x.frame_end - x.frame_start + 1).keys;
  }
  const read = FRAMES_PER_SHOT * shots + FRAMES_PER_SCENE;
  const scene = frameSamplingBytes(doc, read) + setRayBytes(doc);
  if (p.apply === false) return { bytes: OPERATOR_FIXED_BYTES + scene, faces: 0, addedStoredBytes: 0, lower };
  const e = keyframeEstimate(
    newKeyframesWrites(keys + cameraKeys, channels + CAMERA_CHANNELS * shots, lower),
  );
  return e && { ...e, bytes: e.bytes + bytes + scene };
};

/** A camera that goes through marks has at most a key at every other frame, and reads its people at every frame. */
const MARKED_KEYS = 0.5;

/** One camera: the keys of its move and of its focus, and the frames of the shot read for them. */
const cameraCost: Estimator = (ctx, p) => {
  const shot = getShots(ctx.doc).find((s) => s.id === p.shot || s.name === p.shot);
  if (!shot) return null;
  const frames = shot.frame_end - shot.frame_start + 1;
  const move = (p.move === undefined ? shot.move : p.move) as DeskMove | null;
  const focus = Math.ceil(frames / FOCUS_STEP) + 1;
  const marked = p.marks !== undefined;
  const keys = marked
    ? CAMERA_CHANNELS * Math.ceil(frames * MARKED_KEYS)
    : cameraMoveKeys(move, frames).keys + focus;
  const e = keyframeEstimate(newKeyframesWrites(keys, CAMERA_CHANNELS, 'the length of the shot'))!;
  return {
    ...e,
    bytes:
      e.bytes + frameSamplingBytes(ctx.doc, marked ? frames : FRAMES_PER_SHOT + focus) + setRayBytes(ctx.doc),
  };
};

/** One mark changed: the camera goes its whole way anew. */
const cameraMarkCost: Estimator = (ctx, p) => cameraCost(ctx, { ...p, marks: [], move: undefined });

/** Pixels of the widest panel, as a picture there is; stored it is a PNG of a few flat tones. */
const PANEL = { width: 1300, height: 540, engine: 'RASTER', samples: 1 } as const;
const PANEL_STORED_BYTES = 0.6 * PANEL.width * PANEL.height;

const boardCost: Estimator = (ctx, p) => {
  const { doc } = ctx;
  const n =
    p.image !== undefined ? 0 : Array.isArray(p.shot) ? p.shot.length : p.shot ? 1 : getShots(doc).length;
  const stored = n * PANEL_STORED_BYTES;
  const render = p.from_view ? estimateRenderMemory(doc).bytes + estimateRenderBufferBytes(PANEL, doc) : 0;
  return {
    bytes: OPERATOR_FIXED_BYTES + render + PANEL.width * PANEL.height * 16 + stored * 2,
    faces: 0,
    addedStoredBytes: stored,
    addedSaveBytes: stored,
    lower: 'the shots at a time (shot)',
  };
};

const checkCost: OperatorCosts['estimates'][string] = (ctx) => ({
  bytes:
    OPERATOR_FIXED_BYTES +
    frameSamplingBytes(ctx.doc, FRAMES_PER_SHOT * getShots(ctx.doc).length) +
    setRayBytes(ctx.doc),
  faces: 0,
  addedStoredBytes: 0,
  lower: 'the shots checked (shots, scene)',
});

/** People get at most one outfit for scenes, and one for what is worn in each scene the shots belong to. */
const costumeCost: Estimator = (ctx, p) => {
  const { cast } = ctx.doc.getFilm();
  const who = (Array.isArray(p.who) ? p.who : [p.who]).map(
    (ref: unknown) => cast.find((r) => r.name === ref)?.actor ?? ref,
  );
  const shots = Array.isArray(p.shots) ? p.shots.length : 1;
  return outfitCost(ctx.doc, who, p.wears === null ? 0 : Math.min(shots, 4), 'who');
};

const FEW_VALUES = 'writes a few values of the film, no geometry';
const PLACE = 'the frame something stands at; nothing is made per frame';
const LENGTH = 'how long something lasts; nothing is made per frame';
const READS = 'reads the document, changes nothing';
const MOVING = 'a fact about files that lie beside the project: its pictures are not in the document';
const SHARE = 'a share of the frame, not a count';
/** The fields of a CLIP strip that only look like counts. */
const clipGrowth = (op: string): Record<string, string> => ({
  [`${op}.keys`]: 'at most 200, a few numbers each',
  [`${op}.keys.frame`]: PLACE,
  ...Object.fromEntries(
    ['window.width', 'window.height', 'keys.width', 'keys.height'].map((k) => [`${op}.${k}`, SHARE]),
  ),
});

export const FILM_COSTS: OperatorCosts = {
  estimates: {
    'film.shots_from_script': shotsFromScriptCost,
    'film.conform': conformCost,
    'film.stage': stageCost,
    'film.costume': costumeCost,
    'film.camera': cameraCost,
    'film.camera_mark': cameraMarkCost,
    'film.perform': performCost,
    // (it acts the scene)
    'film.take_use': performCost,
    'film.board': boardCost,
    'film.check': checkCost,
    // (it looks for what it accepts)
    'film.finding_accept': checkCost,
    // (it looks at every shot it approves, as the check does)
    'film.approve': checkCost,
  },
  unestimated: [
    { match: 'film.settings', reason: FEW_VALUES },
    { match: 'film.script_set', reason: 'stores a text of at most a million characters' },
    { match: 'film.script_breakdown', reason: 'reads the script; applied, it adds its roles and scenes' },
    { match: 'film.role', reason: FEW_VALUES },
    { match: 'film.scene', reason: FEW_VALUES },
    { match: 'film.shot', reason: FEW_VALUES },
    { match: 'film.transition', reason: FEW_VALUES },
    { match: 'film.note_set', reason: 'writes one note' },
    { match: 'film.note_answer', reason: 'writes one answer' },
    { match: 'film.note_remove', reason: 'takes notes out' },
    { match: 'film.describe', reason: READS },
    { match: 'film.media', reason: READS },
    { match: 'film.media_set', reason: 'names a file of the project or takes files out' },
    { match: 'film.strip_add', reason: 'adds one strip that points to a sound or an image' },
    { match: 'film.split_screen', reason: 'adds two strips, and copies of those with the sound of a shot' },
    {
      match: 'film.movie_add',
      reason: 'adds one record with at most 58 KB of colours; the pictures lie outside of the project',
    },
    { match: 'film.movie_update', reason: FEW_VALUES },
    { match: 'film.screen', reason: 'adds a sheet of one face, its material and a lamp' },
    { match: 'film.strip_update', reason: FEW_VALUES },
    { match: 'film.strip_move', reason: FEW_VALUES },
    { match: 'film.strip_split', reason: 'adds one strip' },
    {
      match: 'film.strip_copy',
      reason: 'adds strips that point to sounds and images there are, at most 2000',
    },
    { match: 'film.trim', reason: FEW_VALUES },
    {
      match: 'film.shot_time',
      reason: 'moves the keys there are and adds at most two to a curve where time goes in or out',
    },
    { match: 'film.pacing', reason: READS },
    { match: 'film.reorder', reason: FEW_VALUES },
    { match: 'film.export_text', reason: 'writes a text about the shots and lines there are' },
    {
      match: 'film.import_text',
      reason:
        'reads a text of at most 20 million characters; the operators it calls are asked for their own cost',
    },
    {
      match: 'film.quickstart',
      reason: 'calls other operators one after the other, each asked for its own cost before it runs',
    },
    { match: 'film.cuts', reason: READS },
    { match: 'film.cut_save', reason: 'copies the shots, strips and markers there are, at most 20 times' },
    { match: 'film.cut_use', reason: 'puts shots, strips and markers in the place of others' },
    { match: 'film.cut_remove', reason: 'takes a cut out' },
    { match: 'film.shot_split', reason: 'adds one shot' },
    { match: 'film.strip_remove', reason: 'takes strips out' },
    { match: 'film.title', reason: 'adds one strip with a short text' },
    {
      match: 'film.font_import',
      reason: 'stores the given file, at most 32 MB; a packed one unpacks to no more',
    },
    { match: 'film.font_remove', reason: 'takes fonts out' },
    { match: 'film.credits', reason: 'adds a strip for a card, at most 60 blocks of names' },
    { match: 'film.subtitles', reason: 'adds a strip with a short text for each cue, at most 2000' },
    {
      match: 'film.direction',
      reason: 'lists what is kept with a scene, at most 200 directions, or takes it out',
    },
    { match: 'film.marker_set', reason: 'writes one marker' },
    { match: 'film.marker_remove', reason: 'takes markers out' },
  ],
  boundedGrowth: {
    'film.credits.sections.entries.names': 'the lines of one title',
    'film.credits.length': LENGTH,
    'film.marker_set.frame': PLACE,
    'film.movie_add.frames': MOVING,
    'film.movie_add.width': MOVING,
    'film.movie_add.height': MOVING,
    'film.note_set.frame': PLACE,
    'film.note_set.drawing.width': 'how thick a line is drawn',
    'film.note_set.drawing.points': 'kept as they come; the parameter says how many there may be',
    'film.split_screen.wipe_frames': LENGTH,
    ...clipGrowth('film.strip_add'),
    ...clipGrowth('film.strip_update'),
    'film.strip_add.frame_start': PLACE,
    'film.strip_add.frame_length': LENGTH,
    'film.strip_split.frame': PLACE,
    'film.shot_split.frame': PLACE,
    'film.strip_update.frame_start': PLACE,
    'film.strip_update.frame_length': LENGTH,
    'film.title.frame': PLACE,
    'film.title.length': LENGTH,
    'film.transition.length': LENGTH,
  },
};
