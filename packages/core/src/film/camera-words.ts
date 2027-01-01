import { z } from 'zod';
import { DeskScene, type DeskSubject } from '../desk/layout';
import { SHOT_LENS_MAX, SHOT_LENS_MIN } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import { DESK_FRAMINGS, MARK_PATHS, MARK_STAYS, type ShotData } from '../doc/types';
import type { Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { suggestNames } from '../operators/params-check';
import { listed, refuse } from './params';
import { movedTo, stageMarks } from './set-marks';
import { lookedAt, setCameraSpots, type CameraSpot } from './stage-shots';
import { saidOf, thingIn, type Said } from './things';

/* The words a director places a camera with (film.camera): their schemas, and what they mean in a shot. */

const metres = z.number().min(-100_000).max(100_000);
export const pointParam = z.tuple([metres, metres, metres]);
const aside = z.number().min(-0.95).max(0.95);
const named = z.string().min(1).max(200);

/** Where a camera is and what it sees from there. */
export const cameraPlaceShape = {
  who: named
    .optional()
    .describe('Somebody of the cast, or a thing by its name, that the camera is put before'),
  framing: z
    .enum(DESK_FRAMINGS)
    .optional()
    .describe('How much of them the picture shows; the distance follows from it and the lens'),
  distance: z.number().min(0.1).max(10_000).optional().describe('Metres from them, instead of framing'),
  side_deg: z
    .number()
    .min(-180)
    .max(180)
    .optional()
    .describe(
      'How far round them: 0 before their face, 90 at their left hand, -90 at their right, 180 behind',
    ),
  height: z
    .number()
    .min(-1000)
    .max(1000)
    .optional()
    .describe('Metres over the floor they are on; without it as high as what it looks at'),
  spot: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe("A camera place of the shot's set by its name, looking where it looks"),
  at: pointParam.optional().describe('Where the camera stands (m)'),
  look: z
    .union([named, pointParam])
    .optional()
    .describe('What it looks at: somebody (their face), a thing, a mark of the set, or a point'),
  x: aside
    .optional()
    .describe('Where that (without look: who) lies across the picture: -1 left, 0 the middle, 1 right'),
  y: aside
    .optional()
    .describe(
      'Where it (without look: the face of who) lies up the picture: -1 the bottom, 0 the middle, 1 the top',
    ),
  lens_mm: z.number().min(SHOT_LENS_MIN).max(SHOT_LENS_MAX).optional().describe('Focal length on 36 mm film'),
};

export const focusParam = z.union([named, pointParam, z.number().min(0.05).max(100_000)]);

/** A mark of a camera as film.camera takes it. */
export const cameraMarkParam = z
  .object({
    time: z
      .number()
      .min(0)
      .max(36_000)
      .optional()
      .describe(
        'Seconds of the film from the beginning of the shot at which the camera sets off for this mark',
      ),
    on: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('Or the words at which it does: of a line heard in the shot, or of an action in it'),
    lands: z
      .boolean()
      .optional()
      .describe('true: it is there at that moment, and sets off before; false: it sets off then'),
    travel: z
      .number()
      .min(0.05)
      .max(600)
      .optional()
      .describe('Seconds on the way; without it as long as an operator takes for it'),
    ...cameraPlaceShape,
    focus: focusParam
      .optional()
      .describe('What is sharp there: somebody (their eyes), a thing, a point, metres'),
    path: z
      .enum(MARK_PATHS)
      .optional()
      .describe('ARC: round whom both marks are on; STRAIGHT; without it whichever is free'),
    then: z
      .enum(MARK_STAYS)
      .optional()
      .describe(
        'Once there: STAY stands still; TURN turns with whom it looks at (so without it); FOLLOW goes along beside them',
      ),
  })
  .strict();
export type CameraMarkWords = z.infer<typeof cameraMarkParam>;

/** What the words of an operator mean in a shot: people by the script's names, things, marks. */
export class ShotWords {
  readonly said: Said;
  constructor(
    private readonly doc: SceneDoc,
    private readonly shot: ShotData,
  ) {
    this.said = saidOf(doc, doc.getShotFilm(shot.id));
  }

  /** The object somebody or something is; null when nothing is called so. */
  object(ref: string): string | null {
    return thingIn(this.doc, ref, this.said);
  }

  /** Where a name is, as something to look at: a face, the middle of a thing, somebody at a mark. */
  place(ref: string): (frame: number, scene: DeskScene) => Vec3 | null {
    const id = this.object(ref);
    if (id) return (f, scene) => lookedAt(scene, id, f, this.shot);
    const marks = stageMarks(this.doc, this.said.set);
    const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_');
    const mark = marks.find((m) => plain(m.name) === plain(ref));
    if (mark)
      return (f, scene) => {
        const over: Vec3 = [mark.at[0], mark.at[1], mark.at[2] + 1.3];
        return mark.on ? transformPoint3(movedTo(this.doc, mark.on, scene.world(mark.on, f)), over) : over;
      };
    const names = [
      ...this.doc.getFilm().cast.map((r) => r.name),
      ...this.doc.listObjects().map((o) => o.name),
      ...marks.map((m) => m.name),
    ];
    const like = suggestNames(ref, names);
    return refuse(
      `Nobody, nothing and no mark is called '${ref}'${like.length ? `; did you mean ${listed(like)}?` : ''}`,
      'NOT_FOUND',
    );
  }

  subject(ref: string, scene: DeskScene, frame: number): { id: string; p: DeskSubject } {
    const id = this.object(ref);
    const p = id ? scene.subject(id, frame) : null;
    if (!id || !p) this.place(ref);
    if (!p || p.hidden) refuse(`'${ref}' is not there at frame ${frame} of the scene`, 'FAILED');
    return { id: id!, p: p! };
  }

  /** A camera place of the shot's set by its name, as it is at a frame. */
  spot(name: string, scene: DeskScene, frame: number): CameraSpot {
    const spots = setCameraSpots(this.doc, this.said.set, { scene, frame });
    return (
      spots.find((x) => x.name === name) ??
      refuse(
        spots.length
          ? `The set has no camera place '${name}'; there are ${listed(
              spots.map((x) => x.name),
              30,
            )}`
          : `The set of shot ${this.shot.name} has no camera places: give at or who`,
        'NOT_FOUND',
      )
    );
  }
}
