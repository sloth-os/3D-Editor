import type { SceneDoc } from '../doc/scene-doc';
import type { DeskMove } from '../doc/types';
import { cameraMoveKeys } from '../desk/moves';
import { getShots, MAX_SHOTS } from '../desk/shots';
import {
  OPERATOR_FIXED_BYTES,
  keyframeEstimate,
  withObjects,
  type Estimator,
  type OperatorCosts,
} from '../operators/memory-base';
import { frameSamplingBytes, newKeyframesWrites } from '../operators/memory-keyframes';
import { filmBreakdown } from './breakdown';
import { COVERAGE_STYLES, planCoverage, type CoverageStyle } from './coverage';

/*
 * What the operators of the film cost (operators/memory-base.ts OperatorCosts). Most write a few values
 * or a text; shots_from_script makes a camera per shot and keys it, check reads the scene at frames of
 * every shot.
 */

/** Channels a camera is keyed on: location, rotation, lens, focus. */
const CAMERA_CHANNELS = 8;
/** Frames the solver reads of a shot, with those that judge the cut into it. */
const FRAMES_PER_SHOT = 8;

/** The most a call makes: every wanted scene planned anew in its style and pace. */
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
    });
    for (const x of plan) out.push({ move: x.move ?? null, frames: Math.ceil(x.seconds * fps) });
    if (out.length > MAX_SHOTS) break;
  }
  return out.slice(0, MAX_SHOTS);
}

const shotsFromScriptCost: Estimator = (ctx, p) => {
  if (p.apply === false || p.cameras === 'NONE') return null;
  const shots = plannedShots(ctx.doc, p);
  if (!shots.length) return null;
  const keys = shots.reduce((n, s) => n + cameraMoveKeys(s.move, s.frames).keys, 0);
  const lower = 'the scenes made at a time (scene), or pace';
  const base = keyframeEstimate(newKeyframesWrites(keys, CAMERA_CHANNELS * shots.length, lower))!;
  return withObjects(
    { ...base, bytes: base.bytes + frameSamplingBytes(ctx.doc, FRAMES_PER_SHOT * shots.length) },
    { objects: shots.length, datablocks: { cameras: shots.length } },
    lower,
  );
};

const FEW_VALUES = 'writes a few values of the film, no geometry';
const PLACE = 'the frame something stands at; nothing is made per frame';
const LENGTH = 'how long something lasts; nothing is made per frame';
const READS = 'reads the document, changes nothing';

export const FILM_COSTS: OperatorCosts = {
  estimates: {
    'film.shots_from_script': shotsFromScriptCost,
    'film.check': (ctx) => ({
      bytes: OPERATOR_FIXED_BYTES + frameSamplingBytes(ctx.doc, FRAMES_PER_SHOT * getShots(ctx.doc).length),
      faces: 0,
      addedStoredBytes: 0,
      lower: 'the shots checked (shots, scene)',
    }),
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
    { match: 'film.note_remove', reason: 'takes notes out' },
    { match: 'film.describe', reason: READS },
    { match: 'film.strip_add', reason: 'adds one strip that points to a sound or an image' },
    { match: 'film.strip_update', reason: FEW_VALUES },
    { match: 'film.strip_move', reason: FEW_VALUES },
    { match: 'film.strip_split', reason: 'adds one strip' },
    { match: 'film.strip_remove', reason: 'takes strips out' },
    { match: 'film.title', reason: 'adds one strip with a short text' },
    {
      match: 'film.font_import',
      reason: 'stores the given file, at most 32 MB; a packed one unpacks to no more',
    },
    { match: 'film.font_remove', reason: 'takes fonts out' },
    { match: 'film.credits', reason: 'adds a strip for a card, at most 60 blocks of names' },
    { match: 'film.subtitles', reason: 'adds a strip with a short text for each cue, at most 2000' },
    { match: 'film.marker_set', reason: 'writes one marker' },
    { match: 'film.marker_remove', reason: 'takes markers out' },
  ],
  boundedGrowth: {
    'film.credits.sections.entries.names': 'the lines of one title',
    'film.credits.length': LENGTH,
    'film.marker_set.frame': PLACE,
    'film.note_set.frame': PLACE,
    'film.strip_add.frame_start': PLACE,
    'film.strip_add.frame_length': LENGTH,
    'film.strip_split.frame': PLACE,
    'film.strip_update.frame_start': PLACE,
    'film.strip_update.frame_length': LENGTH,
    'film.title.frame': PLACE,
    'film.title.length': LENGTH,
    'film.transition.length': LENGTH,
  },
};
