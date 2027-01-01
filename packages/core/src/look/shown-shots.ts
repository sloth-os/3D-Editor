import { docChangeToken } from '../doc/change-token';
import { movingImageAt, movingOnSurfaces, parseMovingId, type DrawnShot } from '../doc/moving';
import type { SceneDoc } from '../doc/scene-doc';
import type { ShotData } from '../doc/types';
import { getShots } from '../desk/shots';
import { shotScene } from '../eval/shot-scene';
import type { ExportRenderDocument } from '../export/document';
import { srgbToLinear } from '../render/color';
import { encodePNG } from '../render/png';
import {
  estimateShotPictureBytes,
  pictureMoments,
  renderShotPicture,
  type ShotPictureOptions,
} from './picture';

/*
 * Shots of the film that screens inside of another shot show (docs/film-editing.md "On a screen"): a television, a
 * telephone, and the lamp in front of it. Their pictures are drawn before that shot is, small, and given to the renderer
 * as images with the ids `shot:<shot>:<scene frame>` (doc/moving.ts). They are kept while the document stays as it is, a
 * few at a time; which one is asked for first changes nothing, for each follows from its shot and its frame alone.
 */

/** Width of a picture on a screen. */
const SCREEN_WIDTH = 640;
/** Pictures kept. */
const MOST = 48;
/** A shot on a screen in a shot on a screen …: beyond that the innermost screen stays dark. */
const DEEPEST = 3;

const tokens = new WeakMap<SceneDoc, ReturnType<typeof docChangeToken>>();
/** The shots being drawn, from the outermost in. */
const open: string[] = [];

/** The screens and lamps of a shot that show other shots: whatever its sets do not hide. */
function screensOf(doc: SceneDoc, shot: string) {
  const all = movingOnSurfaces(doc).filter((m) => m.moving.shot);
  if (!all.length) return all;
  const view = shotScene(doc, shot);
  if (!view) return all;
  const seen = new Set<string>();
  for (const o of doc.listObjects())
    if (!view.hides(o)) for (const id of [...o.material_slots, o.data]) if (id) seen.add(id);
  return all.filter((m) => seen.has(m.id));
}

/** The size of a picture on a screen. */
function screenSize(doc: SceneDoc): { width: number; height: number } {
  const r = doc.getRender();
  const aspect = Number(r.resolution_x) / Math.max(1, Number(r.resolution_y)) || 16 / 9;
  return { width: SCREEN_WIDTH, height: Math.max(16, Math.round(SCREEN_WIDTH / aspect / 2) * 2) };
}

function meanOf(data: ArrayLike<number>): [number, number, number] {
  const sum = [0, 0, 0];
  let n = 0;
  // (every fifth pixel each way tells it as well as all of them)
  for (let i = 0; i < data.length; i += 4 * 13, n++)
    for (let k = 0; k < 3; k++) sum[k] += srgbToLinear(data[i + k] / 255);
  return [sum[0] / n, sum[1] / n, sum[2] / n];
}

/** Draws what the screens of a shot show at a scene frame, as far as it is not there yet. */
export function drawShownShots(
  entry: ExportRenderDocument,
  shot: Pick<ShotData, 'id'>,
  sceneFrame: number,
  opts: Pick<ShotPictureOptions, 'quality' | 'plain' | 'range'>,
): void {
  const { doc } = entry;
  const screens = screensOf(doc, shot.id);
  if (!screens.length) return;
  const token = docChangeToken(doc);
  if (tokens.get(doc) !== token) {
    doc.drawnShots.clear();
    tokens.set(doc, token);
  }
  const { fps } = doc.getScene();
  const ids = new Set(
    pictureMoments(doc, sceneFrame, opts).flatMap((at) =>
      screens.flatMap((s) => movingImageAt(doc, s.moving, at, fps) ?? []),
    ),
  );
  const shots = getShots(doc);
  for (const id of ids) {
    const kept = doc.drawnShots.get(id);
    if (kept) {
      // (the order of a map is that of insertion: the longest unused goes first)
      doc.drawnShots.delete(id);
      doc.drawnShots.set(id, kept);
      continue;
    }
    const at = parseMovingId(id);
    const shown = at && 'shot' in at ? shots.find((s) => s.id === at.shot) : undefined;
    if (!shown || !at || !('frame' in at) || shown.id === shot.id) continue;
    if (open.includes(shown.id) || open.length >= DEEPEST) continue;
    doc.drawnShots.set(id, drawn(entry, shot.id, shown, at.frame, opts));
  }
  const spare = [...doc.drawnShots.keys()].filter((id) => !ids.has(id));
  while (doc.drawnShots.size > MOST && spare.length) doc.drawnShots.delete(spare.shift()!);
}

function drawn(
  entry: ExportRenderDocument,
  inside: string,
  shot: ShotData,
  frame: number,
  opts: Pick<ShotPictureOptions, 'quality' | 'plain'>,
): DrawnShot {
  const size = screenSize(entry.doc);
  const { physics } = entry;
  // (the rigid bodies that came with the outer frame are of another moment)
  entry.physics = null;
  open.push(inside);
  try {
    const { data } = renderShotPicture(entry, shot, frame, {
      ...size,
      quality: 'draft',
      plain: opts.plain,
      range: [Math.round(shot.frame_start), Math.round(shot.frame_end)],
    });
    return { bytes: encodePNG({ ...size, data }), ...size, mean: meanOf(data) };
  } finally {
    open.pop();
    entry.physics = physics;
  }
}

/** Bytes that drawing the shots on the screens of a shot takes at most, one after the other. */
export function estimateShownShotsBytes(doc: SceneDoc, shot: string): number {
  if (open.length) return 0;
  const shown = new Set(screensOf(doc, shot).map((s) => s.moving.shot!));
  if (!shown.size) return 0;
  const size = screenSize(doc);
  open.push(shot);
  try {
    let most = 0;
    for (const id of shown)
      most = Math.max(most, estimateShotPictureBytes(doc, id, { ...size, quality: 'draft' }));
    return most + MOST * size.width * size.height * 2;
  } finally {
    open.pop();
  }
}
