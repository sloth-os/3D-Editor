import { z } from 'zod';
import { carrierOfCamera } from '../desk/aboard';
import { isActor } from '../desk/characters';
import { shotPace } from '../desk/free-view';
import { DeskScene, viewFromPose, type DeskSubject } from '../desk/layout';
import type { CameraPose } from '../desk/moves';
import { SHOT_LENS_MAX, SHOT_LENS_MIN, getShots } from '../desk/shots';
import { FOLLOW_MOVES, FRAMING_TABLE, followedPose, followMap } from '../desk/solver';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { DESK_FRAMINGS, DESK_MOVES, type ShotData } from '../doc/types';
import { invert4, multiply4 } from '../math/mat4';
import type { Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { suggestNames } from '../operators/params-check';
import { cameraRide, Carriers, rideOn } from './aboard';
import {
  aimAside,
  aimOf,
  cameraFaults,
  framingFrom,
  framingShown,
  holdFocus,
  placeRound,
  putCamera,
  seenIn,
  type SeenInShot,
} from './camera-place';
import { listed, refuse, shotOf } from './params';
import { movedTo, stageMarks } from './set-marks';
import { keepApproved } from './settled';
import { lookedAt, setCameraSpots } from './stage-shots';
import { saidOf, thingIn, type Said } from './things';

/* The camera of a shot by hand, in a director's words (docs/film-editing.md, "The camera by hand"). */

const metres = z.number().min(-100_000).max(100_000);
const point = z.tuple([metres, metres, metres]);
const aside = z.number().min(-0.95).max(0.95);

const round = (v: number, n = 2): number => Math.round(v * 10 ** n) / 10 ** n || 0;
const rounded = (p: Readonly<Vec3>): Vec3 => [round(p[0]), round(p[1]), round(p[2])];

/** What the words of an operator mean in a shot: people by the script's names, things, marks. */
class ShotWords {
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
}

const camera = defineOperator({
  id: 'film.camera',
  label: 'Place the Camera',
  description:
    'Puts the camera of a shot where a director says: before somebody (who, with framing or distance, side_deg, ' +
    'height), to a camera place of its set (spot), or to a point (at); looking at a face, a thing, a mark or a ' +
    'point (look), which x and y lay in the picture; with a lens, a move, and the focus on somebody for the whole ' +
    'shot. On a boat, a cart or a lift, or close to somebody who is on it, it goes along with that (aboard). Without ' +
    'a place it stays where it is and only what is given changes. It answers what the picture then ' +
    'shows at the start and the end of the shot: who, how large, where, and what is before them. film.perform and ' +
    'the planner leave a camera placed so alone.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    shot: z.string().min(1).max(200).describe('Name or id of the shot'),
    who: z
      .string()
      .min(1)
      .max(200)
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
    at: point.optional().describe('Where the camera stands (m)'),
    look: z
      .union([z.string().min(1).max(200), point])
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
    lens_mm: z
      .number()
      .min(SHOT_LENS_MIN)
      .max(SHOT_LENS_MAX)
      .optional()
      .describe('Focal length on 36 mm film'),
    move: z.enum(DESK_MOVES).nullable().optional().describe('How it moves from there over the shot'),
    amount: z
      .number()
      .min(0)
      .max(20)
      .optional()
      .describe('How much of that move (1: the usual); without it as much as has room'),
    focus: z
      .union([z.string().min(1).max(200), point, z.number().min(0.05).max(100_000)])
      .nullable()
      .optional()
      .describe('What stays sharp: somebody (their eyes), a thing, a point, metres; null: everything'),
    f_stop: z.number().min(0.1).max(64).optional().describe('Small numbers blur the rest more: 1.4 … 16'),
    aboard: z
      .string()
      .min(1)
      .max(200)
      .nullable()
      .optional()
      .describe(
        'A thing the camera goes along with, by its name: points given with it are those on the thing as it was ' +
          'built. null: it stays where it is',
      ),
    when: z
      .number()
      .min(0)
      .max(1)
      .default(0.5)
      .describe('When in the shot who and look are measured: 0 its first frame, 1 its last'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const s: ShotData = { ...shotOf(doc, p.shot) };
    keepApproved(doc, [s.id], 'PICTURE', 'its camera stays');
    const words = new ShotWords(doc, s);
    const scene = new DeskScene(doc);
    const frame = Math.round(s.frame_start + p.when * (s.frame_end - s.frame_start));
    const places = [p.who, p.spot, p.at].filter((v) => v !== undefined).length;
    if (places > 1) refuse('Give the camera one place: who, spot or at');
    if (p.who === undefined)
      for (const k of ['framing', 'distance', 'side_deg', 'height'] as const)
        if (p[k] !== undefined) refuse(`${k} is measured from somebody: give who with it`);
    if (p.framing && p.distance) refuse('Give framing or distance, not both');

    const boat = typeof p.aboard === 'string' ? words.object(p.aboard) : null;
    if (typeof p.aboard === 'string' && (!boat || isActor(doc, boat)))
      refuse(boat ? `'${p.aboard}' carries no camera` : `Nothing is called '${p.aboard}'`, 'NOT_FOUND');
    /** A point given by hand, where it is at the frame. */
    const given = (v: Readonly<Vec3>): Vec3 =>
      boat ? transformPoint3(movedTo(doc, boat, scene.world(boat, frame)), [...v]) : [...v];

    const spots = setCameraSpots(doc, words.said.set, { scene, frame });
    const spot = p.spot === undefined ? null : spots.find((x) => x.name === p.spot);
    if (spot === undefined)
      refuse(
        spots.length
          ? `The set has no camera place '${p.spot}'; there are ${listed(
              spots.map((x) => x.name),
              30,
            )}`
          : `The set of shot ${s.name} has no camera places: give at or who`,
        'NOT_FOUND',
      );
    const now = s.camera ? scene.camera(s.camera, s.frame_start) : null;
    const moves = [p.look, p.x, p.y, p.lens_mm, p.move, p.amount].some((v) => v !== undefined);
    if (!places && !now && (moves || p.focus !== undefined || p.f_stop !== undefined || boat))
      refuse(`Shot ${s.name} has no camera yet: say where it stands with who, spot or at`);

    const about = p.who === undefined ? null : words.subject(p.who, scene, frame);
    const framing = p.framing ?? (p.distance === undefined && about ? (s.framing ?? 'medium') : null);
    const asked = framing ? FRAMING_TABLE[framing].lens_mm : null;
    const lens = p.lens_mm ?? spot?.pose.lens ?? asked ?? now?.lens ?? 35;
    // from so far, the picture is aimed at what it then holds of them
    const holds =
      framing ?? (about && p.distance ? framingFrom(about.p, p.distance, lens, scene.aspect) : null);

    if (places || moves || p.aboard !== undefined) {
      const with_ = carrierOfCamera(doc, s.camera);
      // where the camera stands on what carries it, at the frame the rest is measured at
      const along =
        !places && now && with_
          ? multiply4(scene.world(with_, frame), invert4(scene.world(with_, s.frame_start)))
          : null;
      const position: Vec3 = about
        ? placeRound(
            about.p,
            { side: p.side_deg ?? 0, framing: holds, distance: p.distance ?? null, height: p.height ?? null },
            lens,
            scene.aspect,
          )
        : p.at
          ? given(p.at)
          : spot
            ? [...spot.pose.position]
            : along
              ? transformPoint3(along, now!.position)
              : [...now!.position];
      const ahead = (v: { position: Vec3; forward: Vec3 }): Vec3 => {
        const q = v.position.map((c, i) => c + 5 * v.forward[i]) as Vec3;
        return along ? transformPoint3(along, q) : q;
      };
      const seen =
        typeof p.look === 'string' ? words.place(p.look)(frame, scene) : p.look ? given(p.look) : null;
      if (typeof p.look === 'string' && !seen)
        refuse(`'${p.look}' is not there at frame ${frame} of the scene`, 'FAILED');
      // who is to be at some height of the picture is so with their face
      const face = about && p.y !== undefined ? words.place(p.who!)(frame, scene) : null;
      const aim: Vec3 =
        seen ??
        face ??
        (about ? aimOf(about.p, holds) : (spot?.pose.target ?? (now ? ahead(now) : [0, 0, 1])));
      if (Math.hypot(...aim.map((v, i) => v - position[i])) < 0.01)
        refuse('The camera stands where it is to look: give look another place');
      const laid = (from: Vec3): Vec3 => aimAside(from, aim, lens, scene.aspect, [p.x ?? 0, p.y ?? 0]);
      const target = laid(position);
      if (p.move !== undefined) s.move = p.move;
      s.lens_mm = lens;
      const view = viewFromPose(position, target, lens, scene.aspect);
      const there = scene
        .actorIds()
        .flatMap((id) => {
          const x = seenIn(scene, view, id, frame);
          return x ? [{ id, size: x.size }] : [];
        })
        .sort((a, b) => b.size - a.size)
        .map((x) => x.id);
      // it goes along with the one it is put before or looks at, whoever else is in the picture and stays there
      const looked = typeof p.look === 'string' ? words.object(p.look) : null;
      const one = about?.id ?? (looked && isActor(doc, looked) ? looked : null);
      const goes = !!one && !!s.move && FOLLOW_MOVES.has(s.move);
      const subjects = goes ? [one] : about ? [about.id, ...there.filter((id) => id !== about.id)] : there;
      if (subjects.length) s.subjects = subjects.slice(0, 16);
      const main = about?.p ?? (subjects[0] ? scene.subject(subjects[0], frame) : null);
      if (framing) s.framing = framing;
      else if (main) {
        const far = Math.hypot(...main.chest.map((v, i) => v - position[i]));
        s.framing = framingShown(main, 2 * far * view.tanV);
      }
      s.angle = null;
      s.height = null;
      s.layout = [];
      // one that goes along with somebody has the picture asked for at the frame it is measured at, and starts from
      // where that puts it at the first: before them it is there at that frame, at a place it is there at the first
      const back = followMap(scene, s.subjects, s.move, s);
      const on = followedPose(scene, s.subjects, s.move, s);
      const pose: CameraPose =
        !back || !on
          ? { position, target, lens }
          : about
            ? { position: back(position, frame), target: back(target, frame), lens }
            : { position, target: back(laid(on(position, frame)), frame), lens };
      const kept = p.aboard === undefined ? with_ : boat;
      const ride = back
        ? null
        : p.aboard === undefined && places
          ? cameraRide(scene, s, position, frame, new Carriers(doc, words.said.set).marked)
          : kept && rideOn(scene, kept, position, frame);
      const amount = putCamera(
        doc,
        s,
        pose,
        p.amount ?? null,
        ride ? { ...ride, at: scene.world(ride.on, frame) } : null,
      );
      const room = amount / shotPace(scene, s);
      if (s.move && p.amount === undefined && room < 0.95)
        ctx.report('INFO', `There is room for ${Math.round(100 * room)} % of the move ${s.move}`);
    }

    const data = s.camera ? doc.getObject(s.camera)?.data : null;
    if (data && p.focus === null) {
      const c = { target_type: 'camera' as const, target_id: data, path: 'dof_focus_distance', index: 0 };
      doc.removeFCurve(fcurveKey(c));
      doc.updateCamera(data, { dof_use: false });
    } else if (data && p.focus !== undefined && p.focus !== null) {
      const { focus } = p;
      const at =
        typeof focus === 'string'
          ? words.place(focus)
          : typeof focus === 'number'
            ? (f: number, sc: DeskScene): Vec3 | null => {
                const v = sc.camera(s.camera!, f);
                return v && (v.position.map((c, i) => c + focus * v.forward[i]) as Vec3);
              }
            : (f: number, sc: DeskScene): Vec3 =>
                boat ? transformPoint3(movedTo(doc, boat, sc.world(boat, f)), [...focus]) : [...focus];
      holdFocus(doc, s, at, p.f_stop ?? null);
    } else if (data && p.f_stop !== undefined)
      doc.updateCamera(data, { dof_use: true, dof_aperture_fstop: p.f_stop });

    // what there is now, read anew
    const after = new DeskScene(doc);
    const shot = getShots(doc).find((x) => x.id === s.id)!;
    const see = (f: number): SeenInShot[] => {
      const v = after.camera(shot.camera!, f);
      return v ? after.actorIds().flatMap((id) => seenIn(after, v, id, f) ?? []) : [];
    };
    const view = after.camera(shot.camera!, shot.frame_start)!;
    const last = after.camera(shot.camera!, shot.frame_end)!;
    /** A point ahead of the lens, as far off as whom the shot is of: nearer than them is before them. */
    const reach = (v: typeof view, f: number): Vec3 => {
      const chest = shot.subjects.map((id) => after.subject(id, f)?.chest).find((c) => !!c);
      const far = chest ? Math.hypot(...chest.map((c, i) => c - v.position[i])) : 1;
      return v.position.map((c, i) => c + far * v.forward[i]) as Vec3;
    };
    for (const why of new Set([
      ...cameraFaults(after, view, reach(view, shot.frame_start), shot.frame_start),
      ...cameraFaults(after, last, reach(last, shot.frame_end), shot.frame_end),
    ]))
      ctx.report('WARNING', `Shot ${shot.name}: ${why}`);
    const cam = doc.getCamera(doc.getObject(shot.camera!)!.data!)!;
    const carrier = carrierOfCamera(doc, shot.camera);
    return {
      shot: shot.name,
      camera: doc.getObject(shot.camera!)!.name,
      ...(carrier ? { aboard: doc.getObject(carrier)!.name } : {}),
      at: rounded(view.position),
      looks: rounded(view.forward),
      lens_mm: round(view.lens, 1),
      framing: shot.framing,
      move: shot.move,
      ...(cam.dof_use ? { focus_m: round(cam.dof_focus_distance), f_stop: cam.dof_aperture_fstop } : {}),
      start: see(shot.frame_start),
      end: see(shot.frame_end),
    };
  },
});

export function registerCameraOperators(reg: OperatorRegistry): void {
  reg.register(camera);
}
