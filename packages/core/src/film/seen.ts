import type { ExportRenderDocument } from '../export/document';
import { checkShotExposure } from '../look/match';
import type { ExposureCode, ExposureFinding } from '../look/measure';
import { finalLook } from '../look/picture';
import { filmCall, type FilmCall } from './calls';
import type { FilmFinding, FilmSeverity } from './checks';
import { sceneFrameOf, type FilmShot } from './timeline';

/*
 * What only looking at the film's pictures finds: a small render of every shot, measured. A dim picture is
 * a night as long as something in it is lit; what counts is whether faces can be read and whether dark and
 * light still have drawing in them.
 */

export const FILM_SEEN_SEVERITY = {
  picture_dark: 'warning',
  picture_bright: 'warning',
  picture_pale: 'info',
  picture_burnt: 'warning',
  picture_crushed: 'info',
  picture_flat: 'info',
  face_dark: 'warning',
  face_bright: 'warning',
} as const satisfies Record<string, FilmSeverity>;
export type FilmSeenCode = keyof typeof FILM_SEEN_SEVERITY;

const CODES: Readonly<Record<ExposureCode, FilmSeenCode>> = {
  TOO_DARK: 'picture_dark',
  TOO_BRIGHT: 'picture_bright',
  PALE: 'picture_pale',
  CLIPPED: 'picture_burnt',
  CRUSHED: 'picture_crushed',
  FLAT: 'picture_flat',
  FACE_DARK: 'face_dark',
  FACE_BRIGHT: 'face_bright',
};

/** How far a finding moves a field of the look, in the direction that mends it. */
const MOVES: Partial<
  Record<ExposureCode, (mean: number) => readonly ['exposure' | 'contrast' | 'fade', number]>
> = {
  // display values go with the light to the power of about 1 / 2.2
  TOO_DARK: (mean) => ['exposure', Math.min(3, Math.max(0.7, 2.2 * Math.log2(0.2 / Math.max(0.02, mean))))],
  TOO_BRIGHT: () => ['exposure', -1],
  PALE: () => ['exposure', -0.5],
  CLIPPED: () => ['exposure', -0.7],
  CRUSHED: () => ['fade', 0.12],
  FLAT: () => ['contrast', 0.15],
  FACE_BRIGHT: () => ['exposure', -0.7],
};

/** Looks at a small picture of a shot (default: its middle) and tells what is wrong with it. */
export function seenFindings(entry: ExportRenderDocument, s: FilmShot, filmFrame?: number): FilmFinding[] {
  if (!s.shot.camera || !entry.doc.getObject(s.shot.camera)) return [];
  const frame = filmFrame ?? s.start + Math.floor(s.length / 2);
  const seen = checkShotExposure(entry, s.shot, Math.round(sceneFrameOf(s, frame)));
  const look = finalLook(entry.doc, s.shot.id);
  const mend = (f: ExposureFinding): FilmCall | undefined => {
    const move = MOVES[f.code]?.(seen.stats.mean);
    if (!move) return undefined;
    const [field, by] = move;
    const value = Math.round((Number(look[field]) + by) * 100) / 100;
    return filmCall('look.set', { target: 'shot', id: s.shot.id, [field]: value });
  };
  return seen.findings.map((f) => {
    const call = mend(f);
    const code = CODES[f.code];
    return {
      code,
      severity: FILM_SEEN_SEVERITY[code],
      shot: s.shot.id,
      strip: null,
      frame,
      message: `Shot ${s.shot.name}: ${f.message.charAt(0).toLowerCase()}${f.message.slice(1)}`,
      fix: f.fix,
      ...(call ? { call } : {}),
    };
  });
}
