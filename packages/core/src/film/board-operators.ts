import { z } from 'zod';
import { getShots } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import type { ShotData } from '../doc/types';
import { createExportRenderDocument } from '../export/document';
import { renderShotPicture } from '../look/picture';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { ordinaryPicture } from '../paint/assign';
import { encodePNG } from '../render/png';
import { releaseRenderBuffers } from '../render/buffers';
import { imageBy, plannedSketch } from './boards';
import { filmBreakdown } from './breakdown';
import type { FilmImage } from './compose';
import { asList, refs, refuse, shotOf } from './params';
import { drawSketch, penciled, SKETCH_FACINGS, SKETCH_POSES, type SketchItem } from './sketch';
import { savedUses } from './other-cuts';
import { filmTimeline } from './timeline';

/*
 * film.board: the storyboard panels of shots. They stand for a shot in the film until it has a camera (boards MISSING
 * of the film's picture), or all the time (ALWAYS): the film as an animatic.
 */

/** Height of a panel in pixels; its width goes by the shape of the picture. */
export const BOARD_HEIGHT = 540;
export const MAX_SKETCH_ITEMS = 60;
export const MAX_BOARD_VIEWS = 40;
/** Names of the panels this operator made: they go when another takes their place. */
const MADE = 'Board ';

const share = z.number().min(-2).max(3);
const point = z.tuple([share, share]);
const tone = z.number().min(0).max(1);
const sketchItem = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('FIGURE'),
    at: point.describe('Where the feet stand; [0.5, 1.6] with height 1.5 shows the upper body'),
    height: z.number().min(0.02).max(10).default(0.6).describe('Height standing, in heights of the picture'),
    pose: z.enum(SKETCH_POSES).default('stand'),
    facing: z.enum(SKETCH_FACINGS).default('right'),
    name: z.string().max(60).default('').describe('Written over the head'),
    tone: tone.default(0.08),
  }),
  z.object({
    kind: z.literal('ARROW'),
    from: point,
    to: point,
    width: z.number().min(0.002).max(0.2).default(0.014),
  }),
  z.object({
    kind: z.literal('LINE'),
    points: z.array(point).min(2).max(200),
    width: z.number().min(0.001).max(0.2).default(0.006),
    closed: z.boolean().default(false),
    fill: tone.nullable().default(null).describe('Tone of its inside'),
    tone: tone.default(0.9),
  }),
  z.object({ kind: z.literal('TONE'), area: z.tuple([share, share, share, share]), tone: tone.default(0.3) }),
  z.object({
    kind: z.literal('TEXT'),
    at: point,
    text: z.string().min(1).max(300),
    size: z.number().min(0.01).max(0.5).default(0.05),
    align: z.enum(['LEFT', 'CENTER', 'RIGHT']).default('LEFT'),
  }),
]);

const board = defineOperator({
  id: 'film.board',
  label: 'Storyboard',
  description:
    'Gives shots a storyboard panel: drawn from what the script and the framing say (nothing else needed, so a script ' +
    'becomes an animatic before there are people and sets), from your own drawing in figures, arrows, lines and tones, ' +
    "from an image, or from the shot's camera. Shots without a camera show it; film_export {boards: ALWAYS} plays all.",
  category: 'Film',
  redoable: true,
  schema: z.object({
    shot: refs(
      'Name or id of the shot, or a list (default: every shot without a camera and without a panel)',
    ).optional(),
    image: z
      .string()
      .min(1)
      .max(200)
      .nullable()
      .optional()
      .describe('An image of the project (name or id); null takes the panel away'),
    draw: z
      .array(sketchItem)
      .min(1)
      .max(MAX_SKETCH_ITEMS)
      .optional()
      .describe(
        'Your own drawing, one thing over the other. Places are shares of the picture from the left and from the top; ' +
          'tones go from 0 paper to 1 black',
      ),
    from_view: z
      .boolean()
      .default(false)
      .describe("What the shot's camera sees now: keeps a view before it is changed"),
    at: z.number().min(0).max(1).default(0.5).describe('from_view: how far into the shot'),
    pencil: z.boolean().default(true).describe('from_view: as a pencil drawing instead of as it is'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    if (Number(p.image !== undefined) + Number(!!p.draw) + Number(p.from_view) > 1)
      refuse('Give one of image, draw and from_view');
    const all = getShots(doc);
    const targets: ShotData[] = p.shot
      ? asList(p.shot).map((r) => shotOf(doc, r, all))
      : all.filter((s) => !(s.camera && doc.getObject(s.camera)) && !doc.getShotFilm(s.id).board);
    if (!targets.length)
      refuse(
        all.length
          ? 'Every shot has a camera or a panel: name the shots that are to get one'
          : 'The film has no shots yet: film.shots_from_script makes them from the script',
      );
    if (p.draw && targets.length > 1) refuse('A drawing is for one shot: give a single shot');

    if (p.image !== undefined) {
      const id = p.image === null ? null : imageBy(doc, p.image);
      if (p.image !== null && !id)
        refuse(
          `There is no image '${p.image}' (or several of that name): texture.image_import brings one in`,
          'NOT_FOUND',
        );
      if (id) ordinaryPicture(doc, id, 'Storyboards');
      for (const s of targets) setBoard(doc, s, id);
      return { shots: targets.map((s) => ({ shot: s.name, image: id && doc.getImage(id)!.name })) };
    }

    if (p.from_view) {
      const blind = targets.filter((s) => !s.camera || !doc.getObject(s.camera));
      if (blind.length) refuse(`Shot ${blind[0].name} has no camera to look through`);
      if (targets.length > MAX_BOARD_VIEWS)
        refuse(`At most ${MAX_BOARD_VIEWS} shots at once from their cameras`);
    }
    const { resolution_x, resolution_y } = doc.getRender();
    const height = BOARD_HEIGHT;
    const width = Math.max(16, Math.round((height * Number(resolution_x)) / Number(resolution_y)));
    const scenes = p.draw || p.from_view ? [] : filmBreakdown(doc).scenes;
    const entry = p.from_view ? createExportRenderDocument(doc) : null;
    const made: { shot: string; image: string }[] = [];
    try {
      for (const s of targets) {
        const film = doc.getShotFilm(s.id);
        let picture: FilmImage;
        if (entry) {
          const frame = Math.round(s.frame_start + p.at * (s.frame_end - s.frame_start));
          const seen = renderShotPicture(entry, s, frame, { width, height, quality: 'draft' });
          picture = { width, height, data: Uint8ClampedArray.from(seen.data) };
          if (p.pencil) picture = penciled(picture);
        } else {
          const scene = scenes.find((x) => x.number === film.scene) ?? null;
          const items: SketchItem[] = p.draw ?? plannedSketch({ shot: s, film, scene });
          picture = drawSketch(items, width, height);
        }
        const data = encodePNG(picture);
        // (the old panel goes first: the new one takes its name)
        setBoard(doc, s, null);
        const id = doc.addImage({ name: `${MADE}${s.name}`, mime: 'image/png', width, height, data });
        setBoard(doc, s, id);
        made.push({ shot: s.name, image: doc.getImage(id)!.name });
      }
    } finally {
      if (entry) releaseRenderBuffers();
    }
    const film = filmTimeline(doc);
    const hidden = targets.filter((s) => s.camera && doc.getObject(s.camera)).length;
    return {
      shots: made,
      size: [width, height],
      ...(hidden ? { note: `${hidden} of them have a camera: their panel shows with boards ALWAYS` } : {}),
      film_seconds: Math.round((film.length / film.fps) * 10) / 10,
    };
  },
});

/** Gives a shot its panel; the one this operator made before goes when nothing else shows it. */
function setBoard(doc: SceneDoc, shot: ShotData, id: string | null): void {
  const old = doc.getShotFilm(shot.id).board;
  doc.updateShotFilm(shot.id, { board: id });
  if (!old || old === id || !doc.getImage(old)?.name.startsWith(MADE)) return;
  const used =
    getShots(doc).some((s) => doc.getShotFilm(s.id).board === old) ||
    doc.listStrips().some((s) => s.image === old) ||
    savedUses(doc).has(old);
  if (!used) doc.removeImage(old);
}

export function registerBoardOperators(reg: OperatorRegistry): void {
  reg.register(board);
}
