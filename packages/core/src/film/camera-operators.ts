import { z } from 'zod';
import { carrierOfCamera } from '../desk/aboard';
import { isActor } from '../desk/characters';
import { shotPace } from '../desk/moving';
import { DeskScene, viewFromPose } from '../desk/layout';
import type { CameraPose } from '../desk/moves';
import { getShots, SHOT_LENS_MAX, SHOT_LENS_MIN } from '../desk/shots';
import { FOLLOW_MOVES, FRAMING_TABLE, followedPose, followMap } from '../desk/solver';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { DESK_MOVES, type DeskMove, type ShotData } from '../doc/types';
import { invert4, multiply4 } from '../math/mat4';
import type { Vec3 } from '../math/types';
import { transformDirection3, transformPoint3 } from '../math/vec3';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import type { OperatorContext } from '../operators/context';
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
  turnCamera,
  type SeenInShot,
} from './camera-place';
import { cameraMark, marksStand } from './camera-mark';
import { layMarks, layMarksAgain, MOST_MARKS } from './camera-marks';
import {
  cameraMarkParam,
  cameraPlaceShape,
  focusParam,
  pointParam,
  ShotWords,
  type CameraMarkWords,
} from './camera-words';
import { cutHeadsTold, turnForHeads } from './cut-heads';
import { changeMark, MARK_CLEAR } from './mark-change';
import { listed, refuse, shotOf } from './params';
import { movedTo } from './set-marks';
import { keepApproved } from './settled';

/* The camera of a shot by hand, in a director's words (docs/film-editing.md, "The camera by hand"). */

const round = (v: number, n = 2): number => Math.round(v * 10 ** n) / 10 ** n || 0;
const rounded = (p: Readonly<Vec3>): Vec3 => [round(p[0]), round(p[1]), round(p[2])];

/** What a camera is to go along with, by its name; null: nothing was named. */
function carrierNamed(doc: SceneDoc, words: ShotWords, name: string | null | undefined): string | null {
  if (typeof name !== 'string') return null;
  const id = words.object(name);
  if (!id || isActor(doc, id))
    refuse(id ? `'${name}' carries no camera` : `Nothing is called '${name}'`, 'NOT_FOUND');
  return id;
}

/** What of a call is one picture, and so belongs into a mark when there are some. */
const OF_A_PICTURE = [
  'who',
  'framing',
  'distance',
  'side_deg',
  'height',
  'spot',
  'at',
  'look',
  'x',
  'y',
  'lens_mm',
  'focus',
] as const;

/** A camera that goes through several pictures in one shot (camera-marks.ts). */
function throughMarks(
  ctx: OperatorContext,
  s: ShotData,
  words: ShotWords,
  p: {
    marks?: CameraMarkWords[] | 'AGAIN';
    move?: DeskMove | null;
    amount?: number;
    f_stop?: number;
    aboard?: string | null;
  } & Partial<Record<(typeof OF_A_PICTURE)[number], unknown>>,
): Record<string, unknown> {
  const { doc } = ctx;
  const one = OF_A_PICTURE.filter((k) => p[k] !== undefined);
  if (one.length) refuse(`${listed(one)}: with marks this belongs into one of them`);
  if (p.move && p.move !== 'handheld')
    refuse(
      `With marks the marks are the move: give ${p.move} as a mark of its own; only handheld goes with them`,
    );
  if (p.amount !== undefined && p.move !== 'handheld')
    refuse('amount goes with a move: give move: handheld with it');
  const again = p.marks === 'AGAIN';
  if (again && (p.move !== undefined || p.aboard !== undefined))
    refuse('AGAIN lays the marks as they are kept: give them anew to change more');
  const r = again
    ? layMarksAgain(doc, s, { f_stop: p.f_stop ?? null })
    : layMarks(doc, s, {
        marks: p.marks as CameraMarkWords[],
        handheld: p.move === 'handheld' ? (p.amount ?? 1) : null,
        ...(p.aboard === undefined
          ? {}
          : { aboard: p.aboard === null ? null : carrierNamed(doc, words, p.aboard) }),
        f_stop: p.f_stop ?? null,
      });
  for (const why of r.warnings) ctx.report('WARNING', `Shot ${s.name}: ${why}`);
  const shot = getShots(doc).find((x) => x.id === s.id)!;
  return {
    shot: shot.name,
    camera: doc.getObject(r.camera)!.name,
    ...(r.aboard ? { aboard: doc.getObject(r.aboard)!.name } : {}),
    framing: shot.framing,
    move: shot.move,
    keys: r.keys,
    marks: r.marks,
  };
}

/** Where the camera of a shot stands at the end that is nearer to another shot of the film. */
function poseOf(doc: SceneDoc, scene: DeskScene, like: ShotData, s: ShotData): CameraPose {
  if (like.id === s.id) refuse('`as` names another shot than the one whose camera is placed');
  const order = getShots(doc).map((x) => x.id);
  const before = order.indexOf(like.id) < order.indexOf(s.id);
  const v = like.camera ? scene.camera(like.camera, before ? like.frame_end : like.frame_start) : null;
  if (!v) return refuse(`Shot ${like.name} has no camera that could be taken`);
  return {
    position: [...v.position],
    target: v.position.map((c, i) => c + 5 * v.forward[i]) as Vec3,
    lens: v.lens,
  };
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
    'the planner leave a camera placed so alone. marks: several pictures in one shot, each in these words, and when ' +
    'the camera sets off for them: hold, push in on a word of a line, turn to somebody, rest.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    shot: z.string().min(1).max(200).describe('Name or id of the shot'),
    ...cameraPlaceShape,
    as: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe(
        'Another shot whose picture this one has: its camera where that one ends (one that comes later: where it ' +
          'begins), for the same place in another season or at another hour, with a dissolve between them',
      ),
    marks: z
      .union([z.array(cameraMarkParam).min(2).max(MOST_MARKS), z.literal('AGAIN')])
      .optional()
      .describe(
        'Several pictures in the shot, instead of one place: the first is where it begins, each other one says when ' +
          '(time or on) and what is new then; what it does not say stays as it was. AGAIN: lays those it has anew, ' +
          'where the people are now',
      ),
    move: z
      .enum(DESK_MOVES)
      .nullable()
      .optional()
      .describe('How it moves from there over the shot; with marks only handheld'),
    amount: z
      .number()
      .min(0)
      .max(20)
      .optional()
      .describe('How much of that move (1: the usual); without it as much as has room'),
    focus: focusParam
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
    if (p.marks) return throughMarks(ctx, s, words, p);
    const scene = new DeskScene(doc);
    const frame = Math.round(s.frame_start + p.when * (s.frame_end - s.frame_start));
    const places = [p.who, p.spot, p.at, p.as].filter((v) => v !== undefined).length;
    if (places > 1) refuse('Give the camera one place: who, spot, at or as');
    if (p.who === undefined)
      for (const k of ['framing', 'distance', 'side_deg', 'height'] as const)
        if (p[k] !== undefined) refuse(`${k} is measured from somebody: give who with it`);
    if (p.framing && p.distance) refuse('Give framing or distance, not both');

    const boat = carrierNamed(doc, words, p.aboard);
    /** A point given by hand, where it is at the frame. */
    const given = (v: Readonly<Vec3>): Vec3 =>
      boat ? transformPoint3(movedTo(doc, boat, scene.world(boat, frame)), [...v]) : [...v];

    const spot =
      p.as !== undefined
        ? { pose: poseOf(doc, scene, shotOf(doc, p.as), s) }
        : p.spot === undefined
          ? null
          : words.spot(p.spot, scene, frame);
    if (p.as !== undefined && p.move === undefined) p.move = null;
    const now = s.camera ? scene.camera(s.camera, s.frame_start) : null;
    const moves = [p.look, p.x, p.y, p.lens_mm, p.move, p.amount].some((v) => v !== undefined);
    const marked = doc.getShotFilm(s.id).camera_marks;
    if (marked && !places && (moves || boat || (p.focus !== undefined && p.focus !== null)))
      refuse(
        `The camera of shot ${s.name} goes through ${marked.marks.length} marks: give marks anew, or one place ` +
          '(who, spot or at) for a camera without them',
        'FAILED',
      );
    const stood = marked && !places && marksStand(doc, s);
    if (!places && !now && (moves || p.focus !== undefined || p.f_stop !== undefined || boat))
      refuse(`Shot ${s.name} has no camera yet: say where it stands with who, spot, at or as`);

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
      const looked = typeof p.look === 'string' ? words.object(p.look) : null;
      // whom it is put before it frames as it is asked to, also when it is told to look at them
      const look = about && looked === about.id ? undefined : p.look;
      const seen = typeof look === 'string' ? words.place(look)(frame, scene) : look ? given(look) : null;
      if (typeof look === 'string' && !seen)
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
      // one that is only turned, or gets another lens, goes the way it went
      const turns = !places && !back && [p.look, p.move, p.amount, p.aboard].every((v) => v === undefined);
      const was = turns && (along ? transformDirection3(along, now!.forward) : now!.forward);
      if (!was || !turnCamera(doc, s, { forward: was, lens: now!.lens }, pose)) {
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

    if (marked && places) doc.updateShotFilm(s.id, { camera_marks: null });
    else if (stood)
      doc.updateShotFilm(s.id, { camera_marks: { ...marked, made: cameraMark(doc, s.camera) ?? '' } });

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
    const cut = cutHeadsTold(after, shot);
    if (cut) {
      const turn = turnForHeads(after, shot);
      const call = turn && JSON.stringify({ shot: shot.name, ...turn });
      ctx.report(
        'WARNING',
        `Shot ${shot.name}: ${cut}${call ? `; film.camera ${call} turns it away from that` : ''}`,
      );
    }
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

const one = defineOperator({
  id: 'film.camera_mark',
  label: 'Change a Camera Mark',
  description:
    'Changes one of the marks the camera of a shot goes through (film.camera marks), puts another in, or takes one ' +
    'out. mark: its number; without it the moment (time, on) says which: the one that is there then, else a new one. ' +
    'The marks beside it stay where they are in time and show what they showed. What it shows: the words of a mark, or ' +
    'from_view, a view as it is: whom it shows then stays at that place of the picture. A camera without marks gets ' +
    'its first one from what it shows as the shot begins; the move it had goes.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    shot: z.string().min(1).max(200).describe('Name or id of the shot'),
    mark: z
      .number()
      .int()
      .min(1)
      .max(MOST_MARKS)
      .optional()
      .describe('Which one: 1 is where the shot begins'),
    remove: z.boolean().default(false).describe('true: takes that mark out'),
    from_view: z
      .object({
        position: pointParam.describe('Where the camera stands (m)'),
        target: pointParam.describe('What it looks at (m)'),
        lens_mm: z.number().min(SHOT_LENS_MIN).max(SHOT_LENS_MAX).default(35),
      })
      .optional()
      .describe('The picture as a view shows it, instead of who, spot, at, look, x, y and lens_mm'),
    clear: z
      .array(z.enum(MARK_CLEAR))
      .max(MARK_CLEAR.length)
      .default([])
      .describe('Words it no longer says: there it is as the mark before it'),
    ...cameraMarkParam.shape,
  }),
  execute(ctx, { shot: ref, mark, remove, from_view, clear, ...words }) {
    const { doc } = ctx;
    const s: ShotData = { ...shotOf(doc, ref) };
    keepApproved(doc, [s.id], 'PICTURE', 'its camera stays');
    const byHand = !!doc.getShotFilm(s.id).camera_marks && !marksStand(doc, s);
    const r = changeMark(doc, s, { mark, remove, words, clear, ...(from_view ? { view: from_view } : {}) });
    if (byHand) ctx.report('INFO', `Shot ${s.name}: what was changed by hand on its camera went with that`);
    if (r.began === 'MOVED')
      ctx.report(
        'INFO',
        `Shot ${s.name}: its camera goes by marks now: from the picture it began with to the one it ended with`,
      );
    for (const why of r.warnings) ctx.report('WARNING', `Shot ${s.name}: ${why}`);
    return {
      shot: s.name,
      camera: doc.getObject(r.camera)!.name,
      mark: r.mark,
      keys: r.keys,
      marks: r.marks,
    };
  },
});

export function registerCameraOperators(reg: OperatorRegistry): void {
  reg.register(camera);
  reg.register(one);
}
