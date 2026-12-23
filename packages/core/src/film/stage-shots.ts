import type { SceneDoc } from '../doc/scene-doc';
import type { Vec3 } from '../math/types';
import type { DeskAngle, DeskFraming, ShotData, ShotPlan, TransitionData } from '../doc/types';
import { ROOT_COLLECTION_ID } from '../doc/types';
import { defaultTransition } from '../doc/film-defaults';
import { DeskScene, deskProp } from '../desk/layout';
import { linePointsAt, lineOfAction, type LineOfAction } from '../desk/line';
import { applyCameraMove } from '../desk/moves';
import { DESK_PROPS } from '../desk/props';
import { getDeskSettings, getShots, newShotId, setDeskSettings, setShots } from '../desk/shots';
import {
  COMPOSED_THREE_QUARTER_DEG,
  DESK_SENSOR_WIDTH_MM,
  FRAMING_TABLE,
  clearView,
  lineSide,
} from '../desk/solver';
import type { OperatorContext } from '../operators/context';
import { solveShotCameras, type SolvedShot } from '../operators/desk-shots';
import type { CoverageShot } from './coverage';
import { actorNamed } from './breakdown';
import { scriptWords } from './script-words';

/*
 * From a plan in names and seconds (coverage.ts) to shots of the scene: who plays the names, which
 * object is the thing in capitals, which scene frames, and a camera for each shot whose people stand in
 * the scene. The cameras are the desk's (operators/desk-shots.ts solveShotCameras); this module only
 * tells it which of its angles keeps to the scene's side of the line, and where in the frame a face
 * needs room to look into.
 */

/** What a planned shot shows, as objects of the scene. */
export interface StagedCast {
  /** Actors in the order of the plan's names. */
  actors: string[];
  /** Names nobody plays, or whose actor is not in the scene at that frame. */
  absent: string[];
  /** The object that is the thing the shot shows, null without one. */
  thing: string | null;
}

/** The actor object that plays a character: as cast, else the actor of its name. */
export function roleActor(doc: SceneDoc, name: string): string | null {
  const role = doc.getFilm().cast.find((r) => r.name.toUpperCase() === name.toUpperCase());
  if (role?.actor && doc.has('objects', role.actor)) return role.actor;
  return actorNamed(doc, name);
}

const NOISE = new Set(['a', 'an', 'the', 'his', 'her', 'its', 'their', 'of', 'on', 'in', 'at', 'to']);
const wordsOf = (text: string): string[] =>
  scriptWords(text.replace(/[_.\d]+/g, ' '))
    .map((w) => w.word.toLowerCase().replace(/['’]s$/, ''))
    .filter((w) => w && !NOISE.has(w));

/**
 * The object the script means by a thing: 'the PAPER BOAT' is 'Paper Boat', 'Boat.002' or a landmark
 * labelled 'paper boat'. An object of the scene's own set is preferred. Null when none fits.
 */
export function thingNamed(doc: SceneDoc, thing: string, set: string | null = null): string | null {
  const want = wordsOf(thing);
  if (!want.length) return null;
  const last = want[want.length - 1];
  let best: { id: string; score: number } | null = null;
  for (const o of doc.listObjects()) {
    if (o.type === 'CAMERA' || o.type === 'LIGHT' || o.hide_render) continue;
    // a part of a model is no thing of its own when the whole one fits as well
    const has = new Set([...wordsOf(o.name), ...wordsOf(deskProp(o, DESK_PROPS.label) ?? '')]);
    if (!has.has(last)) continue;
    const hits = want.filter((w) => has.has(w)).length;
    const score =
      hits * 4 -
      (has.size - hits) * 0.5 -
      (o.parent ? 1 : 0) +
      (set && inCollection(doc, o.collection, set) ? 1 : 0);
    if (!best || score > best.score) best = { id: o.id, score };
  }
  return best?.id ?? null;
}

function inCollection(doc: SceneDoc, id: string, set: string): boolean {
  const seen = new Set<string>();
  for (let cur: string | null = id; cur && cur !== ROOT_COLLECTION_ID && !seen.has(cur);) {
    if (cur === set) return true;
    seen.add(cur);
    cur = doc.getCollection(cur)?.parent ?? null;
  }
  return false;
}

/** Who and what of a plan is in the scene. `scene`: a reading of it, `frame`: when. */
export function castPlan(
  doc: SceneDoc,
  plan: Pick<ShotPlan, 'who' | 'what'>,
  o: { set?: string | null; scene?: DeskScene; frame?: number } = {},
): StagedCast {
  const out: StagedCast = { actors: [], absent: [], thing: null };
  for (const name of plan.who) {
    const id = roleActor(doc, name);
    const away = !!id && !!o.scene && (doc.getObject(id)!.hide_render || o.scene.hidden(id, o.frame ?? 0));
    if (!id || away) out.absent.push(name);
    else if (!out.actors.includes(id)) out.actors.push(id);
  }
  if (plan.what) out.thing = thingNamed(doc, plan.what, o.set ?? null);
  return out;
}

/** Shots of one script scene, to be put in the cut and in the scene's timeline. */
export interface StagedScene {
  number: string;
  plan: readonly CoverageShot[];
  /** First scene frame. */
  start: number;
  names: readonly string[];
}

/** Frames of planned shots: their ends are rounded from the scene's start, so nothing adds up. */
export function planFrames(plan: readonly CoverageShot[], fps: number): { start: number; frames: number }[] {
  const out: { start: number; frames: number }[] = [];
  let t = 0;
  let at = 0;
  for (const p of plan) {
    t += p.seconds;
    const end = Math.max(at + 1, Math.round(t * fps));
    out.push({ start: at, frames: end - at });
    at = end;
  }
  return out;
}

const PURPOSES: Readonly<Record<CoverageShot['purpose'], string>> = {
  ESTABLISH: 'Establishing shot',
  MASTER: 'Master',
  TWO_SHOT: 'Two-shot',
  OVER_SHOULDER: 'Over the shoulder',
  SINGLE: 'Single',
  REACTION: 'Reaction',
  INSERT: 'Insert',
  POV: 'Point of view',
  ACTION: 'Action',
};

/** A planned shot in words, for its notes. */
export function describePlan(p: CoverageShot): string {
  const who = p.who.join(' and ');
  const shows = [who, p.what && p.purpose !== 'ESTABLISH' ? p.what : ''].filter(Boolean).join(', ');
  return `${PURPOSES[p.purpose]}${shows ? ` (${shows})` : ''}. ${p.text}`.trim().slice(0, 2000);
}

/** A plan's transition in film frames, an even number of them. */
export function planTransition(p: CoverageShot, fps: number): TransitionData | null {
  if (!p.transition) return null;
  return {
    ...defaultTransition(p.transition.type),
    length: Math.max(2, Math.round((p.transition.seconds * fps) / 2) * 2),
    color: p.transition.color,
  };
}

/** The shots of a planned scene, without cameras, and what the film knows of each. */
export function shotsOfPlan(
  s: StagedScene,
  fps: number,
): { shot: ShotData; plan: ShotPlan; transition: TransitionData | null; planned: CoverageShot }[] {
  const frames = planFrames(s.plan, fps);
  return s.plan.map((p, i) => ({
    planned: p,
    transition: planTransition(p, fps),
    plan: {
      purpose: p.purpose,
      who: [...p.who],
      what: p.what,
      text: p.text,
      lines: p.lines.map((l) => ({
        line: l.line,
        speaker: l.speaker,
        text: l.text,
        frame: Math.round(l.at * fps),
        length: Math.max(1, Math.round(l.length * fps)),
        skip: Math.round(l.skip * fps),
      })),
    },
    shot: {
      id: newShotId(),
      name: s.names[i],
      enabled: true,
      camera: null,
      frame_start: s.start + frames[i].start,
      frame_end: s.start + frames[i].start + frames[i].frames - 1,
      notes: describePlan(p),
      framing: p.framing,
      angle: p.angle === 'toward' ? null : p.angle,
      height: p.height,
      move: p.move,
      lens_mm: null,
      subjects: [],
      layout: [],
      // the action goes on over the cuts of a scene
      continuity: i ? 'continuous' : 'cut',
      pre_roll: 0,
      external: null,
    },
  }));
}

/** Metres of the scene a picture must be high to hold a whole thing with some air round it. */
export function heightOfThing(scene: DeskScene, id: string, frame: number): number {
  const b = scene.bounds(id, frame);
  const wide = Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 1.6;
  const size = Math.max(wide, b.max[2] - b.min[2]) * 1.65;
  return Number.isFinite(size) ? Math.max(0.12, size) : FRAMING_TABLE.insert.coverage_m;
}

/** The size of a shot of something so large: a table fills an insert's frame, a ship is a wide shot. */
function framingOfThing(high: number): DeskFraming {
  return high <= 2.4 ? 'insert' : high <= 7 ? 'wide' : 'extreme_wide';
}

/**
 * The three-quarter angle of one figure that keeps to the scene's side of the line, or, without a line,
 * that lies on the side its partner is on; and where in the picture its face leaves room to look into.
 */
export function towardAngle(
  scene: DeskScene,
  id: string,
  partner: string | null,
  frame: number,
  line: { a: readonly number[]; b: readonly number[]; side: 1 | -1 } | null,
): { angle: DeskAngle; place: number } {
  const s = scene.subject(id, frame);
  if (!s) return { angle: 'three_quarter_left', place: 0.5 };
  const other = partner ? scene.subject(partner, frame) : null;
  const [fx, fy] = s.facing;
  const turned = (deg: number): [number, number] => {
    const r = (deg * Math.PI) / 180;
    return [fx * Math.cos(r) - fy * Math.sin(r), fx * Math.sin(r) + fy * Math.cos(r)];
  };
  const score = (deg: number): number => {
    const [dx, dy] = turned(deg);
    const at = [s.feet[0] + dx * 2, s.feet[1] + dy * 2, 1.5] as [number, number, number];
    let v = 0;
    if (line) v += lineSide(line.a as never, line.b as never, at) === line.side ? 10 : 0;
    if (other) {
      const [ox, oy] = [other.feet[0] - s.feet[0], other.feet[1] - s.feet[1]];
      const l = Math.hypot(ox, oy);
      if (l > 0.05) v += (dx * ox + dy * oy) / l;
    }
    // else from the front of the set, where its light and its open side are
    return v - dy * 0.1;
  };
  const left = score(COMPOSED_THREE_QUARTER_DEG) >= score(-COMPOSED_THREE_QUARTER_DEG);
  // seen from its left, a figure looks to the left of the picture
  return { angle: left ? 'three_quarter_left' : 'three_quarter_right', place: left ? 0.58 : 0.42 };
}

/** Metres on the floor between two subjects (Infinity when one is not there). */
function distance(scene: DeskScene, a: string, b: string, frame: number): number {
  const p = scene.subject(a, frame);
  const q = scene.subject(b, frame);
  if (!p || !q || p.hidden || q.hidden) return Infinity;
  return Math.hypot(p.feet[0] - q.feet[0], p.feet[1] - q.feet[1]);
}

/** Turns round a thing, nearest first (degrees from the front of the set's side), until one sees it. */
const THING_TURNS = [25, -25, 0, 50, -50, 80, -80] as const;

/**
 * A picture of a thing, `high` metres of the scene high: from the side the scene is filmed from, a little
 * round its corner; what lies low is looked down at, what hangs or stands tall is met at its height.
 */
function thingView(
  ctx: OperatorContext,
  scene: DeskScene,
  s: ShotData,
  high: number,
  line: LineOfAction | null,
  people: readonly string[],
): void {
  if (!s.camera) return;
  const b = scene.bounds(s.subjects[0], s.frame_start);
  const c: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  const lens = high < 0.7 ? 85 : high < 1.6 ? 50 : 35;
  const reach = (high * lens * scene.aspect) / DESK_SENSOR_WIDTH_MM;
  const [bx, by] = audienceSide(scene, line, s.frame_start) ?? [0, -1];
  const down = b.min[2] > 1.2 ? 4 : high > 1.6 ? 12 : 32;
  const poses = THING_TURNS.map((deg) => {
    const r = (deg * Math.PI) / 180;
    const e = (down * Math.PI) / 180;
    const [x, y] = [bx * Math.cos(r) - by * Math.sin(r), bx * Math.sin(r) + by * Math.cos(r)];
    const position: Vec3 = [
      c[0] + x * Math.cos(e) * reach,
      c[1] + y * Math.cos(e) * reach,
      Math.max(0.12, c[2] + Math.sin(e) * reach),
    ];
    return { position, target: c, lens };
  });
  const bodies = people.flatMap((id): Vec3[] => {
    const f = s.subjects.includes(id) ? null : scene.subject(id, s.frame_start);
    return f && !f.hidden ? [f.feet, f.chest, f.eyes] : [];
  });
  /** Whether nobody else stands in the picture, half cut off at its edge. */
  const alone = (p: Vec3): boolean => {
    const f: Vec3 = [c[0] - p[0], c[1] - p[1], c[2] - p[2]];
    const l = Math.hypot(...f) || 1;
    const reachX = (DESK_SENSOR_WIDTH_MM / 2 / lens) * 1.15;
    return bodies.every((q) => {
      const d: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
      const depth = (d[0] * f[0] + d[1] * f[1] + d[2] * f[2]) / l;
      const across = (d[0] * f[1] - d[1] * f[0]) / (Math.hypot(f[0], f[1]) || 1);
      const up = Math.sqrt(Math.max(0, d[0] ** 2 + d[1] ** 2 + d[2] ** 2 - depth ** 2 - across ** 2));
      return depth < 0 || Math.abs(across) > reachX * depth || up > (reachX / scene.aspect) * depth;
    });
  };
  const seen = poses.filter((p) =>
    clearView(scene, { position: p.position, target: p.target, lens_mm: lens, end: null }, s.frame_start),
  );
  const best = seen.find((p) => alone(p.position)) ?? seen[0] ?? poses[0];
  applyCameraMove(ctx.doc, s.camera, s.move, {
    frame_start: s.frame_start,
    frame_end: s.frame_end,
    seed: s.id,
    subjects: s.subjects,
    start: best,
  });
}

/** The side of the line the scene is filmed from, as a direction on the floor; null without a line. */
function audienceSide(scene: DeskScene, line: LineOfAction | null, frame: number): [number, number] | null {
  const pts = linePointsAt(scene, line, frame);
  if (!pts) return null;
  const [ux, uy] = [pts.b[0] - pts.a[0], pts.b[1] - pts.a[1]];
  const l = Math.hypot(ux, uy);
  if (l < 0.05) return null;
  const [x, y] = [-uy / l, ux / l];
  const at: Vec3 = [pts.a[0] + x * 3, pts.a[1] + y * 3, 0];
  return lineSide(pts.a, pts.b, at) === pts.side ? [x, y] : [-x, -y];
}

/**
 * What somebody sees who looks at something far away that no object stands for (the horizon, the sky): from
 * its eyes past the others, to the side of the line where the background of the scene's shots is.
 */
function farView(ctx: OperatorContext, scene: DeskScene, s: ShotData, line: LineOfAction | null): void {
  const eyes = s.camera ? scene.subject(s.subjects[0], s.frame_start) : null;
  if (!eyes) return;
  const from = audienceSide(scene, line, s.frame_start);
  const [dx, dy] = from ? [-from[0], -from[1]] : eyes.facing;
  const position: Vec3 = [eyes.eyes[0] + dx * 0.2, eyes.eyes[1] + dy * 0.2, eyes.eyes[2]];
  applyCameraMove(ctx.doc, s.camera!, s.move, {
    frame_start: s.frame_start,
    frame_end: s.frame_end,
    seed: s.id,
    subjects: [],
    // a little up: the far lies above the middle of the picture
    start: {
      position,
      target: [position[0] + dx * 10, position[1] + dy * 10, position[2] + 0.4],
      lens: FRAMING_TABLE.pov.lens_mm,
    },
  });
}

/** What became of the shots given to stageCameras. */
export interface StagedCameras {
  solved: SolvedShot[];
  /** Shots left without a camera, and why. */
  planned: { id: string; name: string; why: string }[];
}

/**
 * Gives the shots `ids` of one script scene their subjects and cameras. Only the shots of the scene
 * count for the line of action and for jump cuts: other scenes play elsewhere.
 */
export function stageCameras(
  ctx: OperatorContext,
  ids: readonly string[],
  o: { set: string | null; everybody: readonly string[] },
): StagedCameras {
  const { doc } = ctx;
  const all = getShots(doc);
  const number = ids.length ? doc.getShotFilm(ids[0]).scene : '';
  const mine = all.filter((s) => s.enabled && (ids.includes(s.id) || doc.getShotFilm(s.id).scene === number));
  const scene = new DeskScene(doc);
  const out: StagedCameras = { solved: [], planned: [] };
  const free = new Set(ids);
  const partners = new Map<string, string | null>();
  const toward = new Set<string>();
  /** Shots of a thing, and how many metres of the scene their pictures are high. */
  const things = new Map<string, number>();
  /** Shots of what somebody sees far away, with no object that is it. */
  const views = new Set<string>();

  for (const s of mine) {
    if (!free.has(s.id)) continue;
    const plan = doc.getShotFilm(s.id).plan;
    if (!plan) continue;
    const cast = castPlan(doc, plan, { set: o.set, scene, frame: s.frame_start });
    const why = (text: string) => {
      free.delete(s.id);
      out.planned.push({ id: s.id, name: s.name, why: text });
    };
    if (plan.purpose === 'INSERT' || (!plan.who.length && !!plan.what)) {
      if (cast.thing) {
        s.subjects = [cast.thing];
        s.angle = null;
        const high = heightOfThing(scene, cast.thing, s.frame_start);
        if (plan.purpose === 'INSERT') {
          things.set(s.id, high);
          s.framing = framingOfThing(high);
        }
        // it does something: seen whole, with the place it does it in
        else things.set(s.id, Math.min(high * 3, 60));
        continue;
      }
      if (plan.purpose === 'INSERT') {
        why(`no object is called '${plan.what}'`);
        continue;
      }
    }
    if (cast.absent.length && plan.purpose !== 'ESTABLISH') {
      why(`${cast.absent.join(' and ')} ${cast.absent.length > 1 ? 'are' : 'is'} not in the scene`);
      continue;
    }
    let subjects = cast.actors;
    if (!subjects.length) {
      // the place, or something no object stands for: everybody who is there gives it its scale
      subjects = castPlan(doc, { who: [...o.everybody], what: '' }, { scene, frame: s.frame_start }).actors;
      if (s.framing !== 'extreme_wide') s.framing = 'wide';
      if (!subjects.length)
        subjects = scene
          .landmarks(s.frame_start)
          .filter((l) => !o.set || inCollection(doc, doc.getObject(l.id)?.collection ?? '', o.set))
          .slice(0, 3)
          .map((l) => l.id);
      if (!subjects.length) {
        why('nobody and nothing it could be framed on is in the scene');
        continue;
      }
    }
    s.subjects = subjects;
    if (plan.purpose === 'POV') {
      if (cast.thing) s.subjects = [...subjects, cast.thing];
      else if (plan.what) views.add(s.id);
    }
    if (subjects.length === 1 && plan.purpose !== 'POV') {
      // its partner: whom it is in the picture with most often
      const other = o.everybody.find((n) => !plan.who.includes(n));
      const partner = other ? roleActor(doc, other) : null;
      partners.set(s.id, partner);
      // the whole of one who stands beside the other shows both: better both whole than one cut in half,
      // and closer on the one where the shot before shows both whole already
      if (partner && s.framing === 'full' && distance(scene, subjects[0], partner, s.frame_start) < 2) {
        const before = mine[mine.indexOf(s) - 1];
        if (before?.framing === 'full' && before.subjects.length > 1) {
          s.framing = 'medium';
          toward.add(s.id);
        } else {
          s.subjects = [...subjects, partner];
          if (s.angle === 'front') s.angle = null;
        }
      } else if (!s.angle || s.angle === 'front') toward.add(s.id);
    } else if (subjects.length > 1 && s.angle === 'front') s.angle = null;
  }

  const people = o.everybody.flatMap((n) => roleActor(doc, n) ?? []);
  const solve = mine.filter((s) => free.has(s.id) && s.subjects.length);
  if (!solve.length) return out;
  const pairs = getDeskSettings(doc).main_pair;
  const foreign = !!pairs && !pairs.every((id) => mine.some((s) => s.subjects.includes(id)));
  // the desk's solver sees the shots of this scene alone, as cuts: it turns a camera off a jump cut
  const kept = new Map(mine.map((s) => [s.id, s.continuity]));
  const line = lineOfAction(scene, mine);
  const place: Record<string, number> = {};
  for (const s of mine) {
    if (toward.has(s.id)) {
      const pts = linePointsAt(scene, line, s.frame_start);
      const t = towardAngle(scene, s.subjects[0], partners.get(s.id) ?? null, s.frame_start, pts);
      s.angle = t.angle;
      const partner = partners.get(s.id);
      const close = !!partner && distance(scene, s.subjects[0], partner, s.frame_start) < 1.6;
      // room to look into, but not so much that the one beside it comes into the picture's edge
      if (s.framing === 'medium' || s.framing === 'medium_close' || s.framing === 'close_up')
        place[s.id] = s.framing === 'medium' && close ? 0.5 : t.place;
    }
    s.continuity = 'cut';
  }
  if (foreign) setDeskSettings(doc, { main_pair: null });
  try {
    setShots(doc, mine);
    out.solved = solveShotCameras(
      ctx,
      solve.map((s) => s.id),
      { enforce_line: true, fit_plan: false, keep_lens: false, compose: true, clear_view: true, place },
    );
    for (const s of getShots(doc)) {
      if (!free.has(s.id)) continue;
      if (views.has(s.id)) farView(ctx, scene, s, line);
      else if (things.has(s.id)) thingView(ctx, scene, s, things.get(s.id)!, line, people);
    }
  } finally {
    const done = new Map(getShots(doc).map((s) => [s.id, s]));
    setShots(
      doc,
      all.map((s) => {
        const d = done.get(s.id);
        return d ? { ...d, continuity: kept.get(s.id) ?? d.continuity } : s;
      }),
    );
    if (foreign) setDeskSettings(doc, { main_pair: pairs });
  }
  return out;
}
