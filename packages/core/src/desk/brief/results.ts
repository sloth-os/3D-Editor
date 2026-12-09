import type { SceneDoc } from '../../doc/scene-doc';
import { OperatorError } from '../../operators/context';
import { OVERLAP_M, blockingLine, blockingMoves, checkShots, stepsKept } from '../checks';
import { DeskScene, projectPoint, type CameraView, type DeskSubject } from '../layout';
import { DESK_PROPS } from '../props';
import type { ShotData } from '../../doc/types';
import type { Vec3 } from '../../math/types';
import type { BriefRecord } from './record';
import { MATCH_HELD_X, keptOutOf, propsShown } from '../../operators/desk-shots';
import { HUG_NEAR_M } from './contact';
import { planCheckOver, reviewFrames, shotCameraView } from '../plan';
import { heldToSet, standTop } from '../stand';
import { RIDEO_PROPS } from '../rideo/import';
import { pieceLandmarkId } from './plan';
import { shotOutputFrames } from '../shots';
import { readBriefRecord } from './record';
import type { Move } from './schema';
import { hostShots } from './stage';

/*
 * shotResults: what the desk tells a host about each staged shot besides its files (the contract's
 * ShotResult without `references` and `still`, which an export adds): its frames and duration at the
 * brief's frame rate, counted as an export at that rate plans them (core's planExport: the shot's
 * scene frames resampled from the scene's rate), the staged camera's lens and move, where everyone
 * stands and faces through the camera at the shot's first frame (the blocking line), who walks where
 * during it, whether the camera shows the planned layout, and the desk's checks of it (errors and
 * warnings; notes left out). The shots come in brief order, whatever order they are asked in.
 *
 * Pure core: no DOM, no Node API, so it runs in a web worker as well as on the server.
 */

/** A shot's result as the contract's ShotResult has it, without the files of an export. */
export interface ShotResultMeta {
  /** The host's shot id. */
  shotId: string;
  /** The desk's shot id. */
  deskShotId: string;
  /**
   * The frames of the shot's clips at the brief's frame rate (or the `fps` asked): its scene frames
   * resampled as an export plans them, max(1, round(sceneFrames × fps / sceneFps)).
   */
  frames: number;
  /** frames / fps. */
  durationSec: number;
  /** The shot's frames in the scene (frame_end − frame_start + 1), at the scene's frame rate. */
  sceneFrames: number;
  /** The scene's frame rate. */
  sceneFps: number;
  /** The staged camera at the shot's first frame: its lens rounded to an integer 8–800, and the shot's move. */
  camera: { lensMm: number; move: Move | null };
  /** Where everyone stands and faces, in words, through the shot's camera at its first frame. */
  line: string;
  /** Who walks where during the shot, in words (null: nobody moves). */
  moves: string | null;
  /** Whether the camera shows the shot's planned layout (null: the shot has none). */
  planAgrees: boolean | null;
  issues: ShotIssue[];
}

/** One of the desk's checks of a shot: its code, severity and words, and how to answer it where the desk can say. */
export interface ShotIssue {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  /** How a host may move one of the shot's cast to answer it, where the desk measures it on the floor. */
  fix?: ShotIssueFix;
}

/**
 * A move a host may make to answer an issue of a shot (ShotIssue `fix`): one of its cast's blocking in the shot shifted
 * by (`dx`, `dz`) m, rideo's x and z: all of it (its mark and where its walk ends: `all`), the start of its walk alone
 * (its mark: `start`) or where its walk ends alone (`end`). Given for checks measured on the floor, whatever camera the
 * shot is staged with: the air between two of a pair (gapIssues), the surface one stands or ends a walk on
 * (surfaceIssues). Moved there, the one moved stands where the message says.
 */
export interface ShotIssueFix {
  /** The host's cast id. */
  castId: string;
  dx: number;
  dz: number;
  part: 'all' | 'start' | 'end';
}

/** The host's cast id of desk actor `id` (its characterId), else null. */
function castOf(scene: DeskScene, id: string): string | null {
  const c = scene.objects.get(id)?.custom_props?.[DESK_PROPS.characterId];
  return typeof c === 'string' && c ? c : null;
}

/** A fix shifting the `part` of desk actor `id`'s blocking by the editor's (dx, dy), as rideo's x and z, to the cm. */
function fixOf(
  scene: DeskScene,
  id: string,
  dx: number,
  dy: number,
  part: ShotIssueFix['part'],
): Pick<ShotIssue, 'fix'> {
  const castId = castOf(scene, id);
  const cm = (v: number) => Math.round(v * 100) / 100 || 0;
  return castId && Math.hypot(dx, dy) >= 0.005 ? { fix: { castId, dx: cm(dx), dz: cm(-dy), part } } : {};
}

export interface ShotResultsOptions {
  /** The host's shot ids to report (default: every staged shot); the results keep brief order. */
  shots?: readonly string[];
  /** The frame rate the frames and durations are counted at (default: the brief's, as staged). */
  fps?: number;
}

const clampLens = (mm: number) => Math.min(800, Math.max(8, Math.round(mm)));

/** The scene's frame rate as an export reads it (core's planExport). */
const sceneRate = (fps: number): number => (fps > 0 && Number.isFinite(fps) ? fps : 24);

/** Output frames of `sceneFrames` scene frames at another rate, as planExport counts them (at least 1). */
export const outputFramesAt = (sceneFrames: number, sceneFps: number, fps: number): number =>
  Math.max(1, Math.round((sceneFrames * fps) / sceneFps));

/**
 * The results of the shots of `doc` staged from a brief (stageBrief), in brief order, and the asked
 * shots that have none: the ids the staged brief does not have, or whose desk shot was deleted
 * (`missing`, in the order asked). Throws an OperatorError (INVALID_PARAMS) for a project not staged
 * from a brief.
 */
export function shotResultsOf(
  doc: SceneDoc,
  opts: ShotResultsOptions = {},
): { results: ShotResultMeta[]; missing: string[] } {
  const record = readBriefRecord(doc);
  if (!record)
    throw new OperatorError(
      'the project is not staged from a brief: stage one first (stageBrief)',
      'INVALID_PARAMS',
    );
  const desk = hostShots(doc, record.sceneId);
  const order = record.shots.map((s) => s.id);
  const asked = opts.shots?.length ? new Set(opts.shots) : null;
  const ids = order.filter((id) => desk.has(id) && (!asked || asked.has(id)));
  const missing = asked ? [...asked].filter((id) => !ids.includes(id)) : [];
  const shots = ids.map((id) => desk.get(id)!);
  const sceneFps = sceneRate(doc.getScene().fps);
  const fps = opts.fps !== undefined && opts.fps > 0 ? opts.fps : sceneRate(record.fps);
  const scene = new DeskScene(doc);
  const issues = shots.length ? checkShots(doc, { shots: shots.map((s) => s.id) }).issues : [];
  const results = ids.map((id, k): ShotResultMeta => {
    const s = shots[k];
    const sceneFrames = shotOutputFrames(s);
    const frames = outputFramesAt(sceneFrames, sceneFps, fps);
    const view = s.camera ? scene.camera(s.camera, s.frame_start) : null;
    const moves = blockingMoves(doc, s, scene);
    return {
      shotId: id,
      deskShotId: s.id,
      frames,
      durationSec: frames / fps,
      sceneFrames,
      sceneFps,
      camera: { lensMm: clampLens(view?.lens ?? s.lens_mm ?? 50), move: s.move },
      line: blockingLine(doc, s, s.frame_start, scene),
      moves: moves || null,
      // over the shot, its first frame and its last, by its bodies or its faces (plan.ts planCheckOver)
      planAgrees: s.layout.length
        ? planCheckOver(scene, s, (f) => (f === s.frame_start ? view : shotCameraView(scene, s, f))).agrees
        : null,
      issues: [
        ...issues
          .filter((i) => i.shot === s.id && i.severity !== 'info')
          .map((i) =>
            i.code === 'actors_overlap'
              ? overlapIssue(scene, s, i.objects, i.message)
              : { code: i.code, severity: i.severity as 'error' | 'warning', message: i.message },
          ),
        ...shareIssues(doc, scene, s, record, id),
        ...steadyIssues(doc, scene, s, record, id),
        ...matchIssues(doc, scene, s, record, id, desk),
        ...gapIssues(scene, s, record, id),
        ...abreastIssues(scene, s),
        ...keptOutIssues(scene, s),
        ...spreadIssues(scene, s, record, id),
        ...sizeIssues(scene, s, record, id),
        ...sizeAtMostIssues(doc, scene, s, record, id),
        ...emptyHugIssues(doc, s, record, id),
        ...emptySitIssues(doc, s, record, id),
        ...surfaceIssues(scene, s, record),
      ],
    };
  });
  return { results, missing };
}

/** How much more than OVERLAP_M (m) two of a shot's cast standing in one place are told to stand apart: a hand's width. */
const OVERLAP_ROOM_M = 0.1;

/**
 * Two of desk shot `s`'s cast standing in one place at its first frame (checks.ts actors_overlap, `message` as the
 * check gives it): with the way apart, the one further from the frame's middle moved away from the other along the line
 * between them, to OVERLAP_ROOM_M more than OVERLAP_M feet to feet, the start of its walk where it walks (the overlap
 * is at the first frame), else its mark; as data too (fix). The hiking film's round 60, C2·S1: Rosie following Sammy up
 * the trail, his walk started 0.2 m behind his mark, 0.34 m from her, "the pair overlap at the start of the trip", the
 * blocking told only that they stand in the same place.
 */
function overlapIssue(scene: DeskScene, s: ShotData, objects: readonly string[], message: string): ShotIssue {
  const plain: ShotIssue = { code: 'actors_overlap', severity: 'warning', message };
  const [a, b] = objects.map((id) => ({ id, sub: scene.subject(id, s.frame_start) }));
  if (objects.length !== 2 || !a?.sub || !b?.sub) return plain;
  const view = s.camera ? scene.camera(s.camera, s.frame_start) : null;
  const out = (x: NonNullable<typeof a.sub>) => (view ? Math.abs(projectPoint(view, x.chest).x) : 0);
  // the one not held to the set when the other is, else the one further from the frame's middle
  const [ha, hb] = [heldToSet(scene, a.id, s.frame_start), heldToSet(scene, b.id, s.frame_start)];
  const [mover, other] = ha !== hb ? (ha ? [b, a] : [a, b]) : out(b.sub) >= out(a.sub) ? [b, a] : [a, b];
  const [vx, vy] = [mover.sub!.feet[0] - other.sub!.feet[0], mover.sub!.feet[1] - other.sub!.feet[1]];
  const d = Math.hypot(vx, vy);
  // straight on top of each other: apart across the frame
  const [ux, uy] =
    d > 1e-3
      ? [vx / d, vy / d]
      : view
        ? [view.right[0], view.right[1]].map((v, _, r) => v / Math.hypot(...r))
        : [1, 0];
  const metres = OVERLAP_M + OVERLAP_ROOM_M - d;
  if (!(metres > 0)) return plain;
  const end = scene.subject(mover.id, s.frame_end);
  const walks =
    !!end && Math.hypot(end.feet[0] - mover.sub!.feet[0], end.feet[1] - mover.sub!.feet[1]) > SURFACE_WALK_M;
  const [dx, dy] = [ux! * metres, uy! * metres];
  const signed = (v: number) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(2)}`;
  return {
    ...plain,
    message:
      `${message}: move ${scene.name(mover.id)}${walks ? "'s walk's start" : ''} about ${metres.toFixed(2)} m ` +
      `away from ${scene.name(other.id)} (x ${signed(dx)}, z ${signed(-dy)}), ${(OVERLAP_M + OVERLAP_ROOM_M).toFixed(2)} m ` +
      `feet to feet`,
    ...fixOf(scene, mover.id, dx, dy, walks ? 'start' : 'all'),
  };
}

/**
 * Plan mismatches of host shot `id` (desk shot `s`) for each of its cast whose sit its staging found no seat for within
 * reach (the record's `emptySits`, contact.ts closeSits): each names the nearest set piece of seat height beyond that
 * reach, how far it stands from where the hips are and where, and where to stand it, else that none stands near. The
 * hiking film's round 70, C2·S4 to S6: the blocking moved the root seat to a far corner of the set, its words keeping it
 * out of C2·S3's frame, and Sammy sat on air three shots running ("Sammy sits on air"), the staging's warning never
 * reaching the blocking.
 */
function emptySitIssues(
  doc: SceneDoc,
  s: ShotData,
  record: BriefRecord,
  id: string,
): { code: string; severity: 'warning'; message: string }[] {
  const shot = record.shots.find((x) => x.id === id);
  return (shot?.emptySits ?? []).map(({ castId, at, near }) => {
    const name = record.cast.find((c) => c.id === castId)?.name ?? actorOfCast(doc, castId)?.name ?? castId;
    const under = `about (x ${at.x.toFixed(2)}, z ${at.z.toFixed(2)})`;
    const where = near
      ? `the ${near.label} stands ${near.off.toFixed(1)} m from where ${name} sits, at (x ${near.x.toFixed(2)}, z ${near.z.toFixed(2)}): stand it under ${name}, ${under}, or pose ${name} sit_ground`
      : `nothing of seat height stands near: stand a seat under ${name}, ${under}, or pose ${name} sit_ground`;
    return {
      code: 'plan_mismatch',
      severity: 'warning' as const,
      message: `${name} sits on nothing in shot '${s.name}': its blocking poses ${name} sitting, but no seat stands within reach of ${name}'s mark; ${where}`,
    };
  });
}

/**
 * Plan mismatches of host shot `id` (desk shot `s`) for each of its cast whose hug its staging closed on nothing within
 * reach (the record's `emptyHugs`, contact.ts closeHugs): its words hold on to something its mark stands off from. Each
 * names the nearest set piece it could hold and where to stand at its bark facing it, else that none stands near. The
 * hiking film's round 46, C2·S4: Sammy's hug of the pine on from C2·S2, re-marked 1.2 m off it beside Rosie, staged
 * upright hugging the air, "Opens upright, not braced", the blocking told only that the camera disagreed.
 */
function emptyHugIssues(
  doc: SceneDoc,
  s: ShotData,
  record: BriefRecord,
  id: string,
): { code: string; severity: 'warning'; message: string }[] {
  const shot = record.shots.find((x) => x.id === id);
  return (shot?.emptyHugs ?? []).map(({ castId, near }) => {
    const name = record.cast.find((c) => c.id === castId)?.name ?? actorOfCast(doc, castId)?.name ?? castId;
    const where = near
      ? `the ${near.label} stands ${near.off.toFixed(1)} m from it: stand ${name} at its bark, about (x ${near.x.toFixed(2)}, z ${near.z.toFixed(2)}), facingDeg ${Math.round(near.facingDeg)}, or pose ${name} otherwise`
      : `nothing ${name} could hold stands within ${HUG_NEAR_M} m of it: pose ${name} otherwise`;
    return {
      code: 'plan_mismatch',
      severity: 'warning' as const,
      message: `${name} hugs nothing in shot '${s.name}': its blocking poses ${name} hugging, but nothing stands within reach of ${name}'s mark; ${where}`,
    };
  });
}

/** Words a shot's walk ends on by its surface's name: "on the far gravel", "onto the flush far gravel". */
const ENDS_ON = /\b(?:onto|on to|on)\s+(?:the\s+)?((?:[a-z-]+\s+){0,3}[a-z-]+)/g;
/** Words of such a name that name no thing: how its top lies, and what follows it ("the same bank top as Rosie"). */
const SURFACE_QUALIFIERS: ReadonlySet<string> = new Set([
  'flush',
  'same',
  'top',
  'flat',
  'open',
  'clear',
  'solid',
  'firm',
  'dry',
  'level',
  'as',
]);
/** Words that end a surface's name in ENDS_ON's words: what follows it ("on the far gravel in the first second"). */
const SURFACE_STOPS: ReadonlySet<string> = new Set([
  'in',
  'at',
  'by',
  'and',
  'or',
  'with',
  'as',
  'the',
  'a',
  'an',
  'of',
  'to',
  'from',
  'for',
  'while',
  'until',
  'when',
  'then',
  'beside',
  'his',
  'her',
  'its',
  'their',
  'but',
]);
/**
 * Words of such a name that name the boards one stands on, a footbridge's or a pier's deck ("on the LAST BOARDS"): the
 * one thing of the set whose label names a footbridge, a pier or the like (DECKED), when no label has the words.
 */
const DECK_WORDS: ReadonlySet<string> = new Set(['deck', 'decking', 'board', 'plank', 'boardwalk']);
const DECKED = /\b(?:bridge|footbridge|pier|dock|jetty|boardwalk|wharf)\b/;
/** How far (m) one moves over a shot for surfaceIssues to read it as walking: a step, which steps.ts may keep it to. */
const SURFACE_WALK_M = 0.1;
/** How far on along its walk (m, at most, by SURFACE_STEP_M) surfaceIssues looks for the surface its words name. */
const SURFACE_AHEAD_M = 2;
const SURFACE_STEP_M = 0.05;
/** How far round one who stands (m, at most) surfaceIssues looks for the surface its words name. */
const SURFACE_ROUND_M = 2.5;
/** How far past that surface's edge (m, as far as its top goes) one who stands is told to stand: its boots on it. */
const SURFACE_INSIDE_M = 0.15;
/** The ways round one who stands (evenly) surfaceIssues looks for that surface when not off an end of its own. */
const SURFACE_WAYS = 24;
/** Words quoted from a shot's (stepsKept's `said`, cut at 60 characters) up to their last whole word. */
function saidShort(said: string): string {
  const cut =
    said.length < 60 ? said : said.slice(0, said.lastIndexOf(' ') > 0 ? said.lastIndexOf(' ') : said.length);
  return cut.replace(/[\s,;:.\u2014\u2013-]+$/, '') + (cut === said ? '' : ' …');
}
/**
 * Words that set a part of one on a surface, not the one ("leading boot on the root, trailing boot flat on the dirt":
 * the hiking film's round 56, C2·S2): what comes before a surface's name for one who stands.
 */
const PART_ON =
  /\b(?:boot|foot|paw|hoof|hand|palm|toe|heel|sole|knee|shin|elbow|cheek|chin|head|hip|weight|eyes?|eyeline|gaze)\b(?:\s+[a-z-]+)?\s*$/;

/**
 * Plan mismatches of desk shot `s` whose cast stand on another surface than its words set them on: "on the far
 * gravel", "onto the flush far gravel" (ENDS_ON), each word of the name but SURFACE_QUALIFIERS a word of one set
 * piece's or prop's label, singular (one only); what one stands on, the top under its feet (stand.ts standTop),
 * another.
 * - Its one walker, at the shot's last frame, by the words of a sentence naming it or none of the cast: how much
 *   further along its walk that surface's top is (SURFACE_AHEAD_M at most). The hiking film's round 48, C3·S7: "One
 *   step only … Sammy sets his leading boot flat on the far gravel", his walk kept to a step (steps.ts keptSteps) 0.8 m
 *   short of the footbridge's end, on its deck: "Sammy never reaches the far bank", the blocking told nothing.
 * - Each who stands (on its feet: no seat), at its first frame, by words naming it last before them in their sentence
 *   (the one of the shot's cast it shows when none is), not a part of it (PART_ON): where to stand, a step past the
 *   edge of that surface's top where it is nearest off an end of what it stands on (along its longer side), else
 *   round it (SURFACE_ROUND_M at most).
 *   Round 56's C3·S1: "Sammy frame LEFT on the NEAR GRAVEL, clearly off the deck", marked inside the end of the 6 m
 *   footbridge's deck, "Sammy is on the deck, not on the near gravel".
 */
function surfaceIssues(scene: DeskScene, s: ShotData, record: BriefRecord): ShotIssue[] {
  const shown = s.subjects.filter((id) => {
    if (!scene.isActor(id)) return false;
    const a = scene.subject(id, s.frame_start);
    const b = scene.subject(id, s.frame_end);
    return !!a && !!b && !a.hidden && !b.hidden;
  });
  const walks = (id: string) => {
    const a = scene.subject(id, s.frame_start)!;
    const b = scene.subject(id, s.frame_end)!;
    return Math.hypot(b.feet[0] - a.feet[0], b.feet[1] - a.feet[1]) > SURFACE_WALK_M;
  };
  const cast = record.cast.map((c) => c.name.toLowerCase());
  const named = (sentence: string, c: string) =>
    new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(sentence);
  const singular = (w: string) => (/[^s]s$/.test(w) ? w.slice(0, -1) : w);
  const labels = [
    ...scene.landmarks(s.frame_end).map((l) => l.label),
    ...[...scene.objects.keys()].filter((x) => scene.isProp(x)).map((x) => scene.name(x)),
  ];
  // the one of the cast named last in `words`
  const lastNamed = (words: string): string | null => {
    let who: string | null = null;
    let at = -1;
    for (const c of cast)
      for (const n of words.matchAll(new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g')))
        if (n.index > at) {
          at = n.index;
          who = c;
        }
    return who;
  };
  // the one set piece or prop the words set someone on, in the words `theirs` takes as theirs (the sentence, and the
  // words before the name in it); for a walk (`last`), the one they name last, a walk's words running as it goes
  // ("both boots on the near gravel … settles until both feet are flat on the deck": the deck), none when a name
  // names more than one
  const surfaceOf = (theirs: (sentence: string, before: string) => boolean, last = false): string | null => {
    const hit = new Set<string>();
    // what a deck's words name, heard only when no words name a label ("starts with both boots on the last boards …
    // onto the far gravel": the far gravel)
    const deck = new Set<string>();
    let latest: string | null = null;
    for (const sentence of s.notes.toLowerCase().split(/[.;!?\n]+/))
      for (const m of sentence.matchAll(ENDS_ON)) {
        if (!theirs(sentence, sentence.slice(0, m.index))) continue;
        // its name: the words up to the first that follows it (SURFACE_STOPS)
        const all = m[1]!.split(/\s+/);
        const stop = all.findIndex((w) => SURFACE_STOPS.has(w));
        const words = (stop < 0 ? all : all.slice(0, stop))
          .map(singular)
          .filter((w) => !SURFACE_QUALIFIERS.has(w));
        if (!words.length) continue;
        const hits = labels.filter((l) => {
          const lw = (l.toLowerCase().match(/[a-z]+/g) ?? []).map(singular);
          return words.every((w) => lw.includes(w));
        });
        if (hits.length === 1) hit.add(hits[0]!);
        // a deck's words: the one footbridge or pier, unless they set a part of one on it ("her trailing boot on the
        // last board")
        const decks =
          !hits.length && words.some((w) => DECK_WORDS.has(w)) && !PART_ON.test(sentence.slice(0, m.index))
            ? labels.filter((l) => DECKED.test(l.toLowerCase()))
            : [];
        if (decks.length === 1) deck.add(decks[0]!);
        if (hits.length || decks.length)
          latest = hits.length === 1 ? hits[0]! : decks.length === 1 ? decks[0]! : null;
      }
    if (last) return latest;
    return hit.size === 1 ? [...hit][0]! : !hit.size && deck.size === 1 ? [...deck][0]! : null;
  };
  const rays = scene.solidRays(s.frame_end);
  const on = (x: number, y: number) => standTop(rays, x, y)?.label ?? null;
  // the way to move the surface `label` names instead, when it is a piece of the host's blocking (the one landmark of
  // that label): `by` m against (ux, uy), with where its middle comes to
  const moved = (label: string, by: number, ux: number, uy: number, toward: string): string => {
    // a footbridge or a pier stays: it crosses the water, or meets it
    if (DECKED.test(label.toLowerCase())) return '';
    const all = scene.landmarks(s.frame_start).filter((l) => l.label === label);
    const o = all.length === 1 ? scene.objects.get(all[0]!.id) : undefined;
    if (!o || !String(o.custom_props?.[RIDEO_PROPS.id] ?? '').startsWith(pieceLandmarkId(''))) return '';
    const b = all[0]!.bounds;
    const [mx, my] = [(b.min[0] + b.max[0]) / 2 - ux * by, (b.min[1] + b.max[1]) / 2 - uy * by];
    return `; or move the ${label}, a piece of the blocking, ${by.toFixed(2)} m ${toward}: its middle at about (x ${mx.toFixed(2)}, z ${(-my).toFixed(2)})`;
  };
  const out: ShotIssue[] = [];
  const walkers = shown.filter(walks);
  if (walkers.length === 1) {
    const id = walkers[0]!;
    const name = scene.name(id);
    const own = name.toLowerCase();
    // its words: those after its name, or with none of the cast named before them in a sentence naming it or none
    const want = surfaceOf((sentence, before) => {
      const prior = lastNamed(before);
      if (prior) return prior === own;
      const who = cast.filter((c) => named(sentence, c));
      return !who.length || who.includes(own);
    }, true);
    const a = scene.subject(id, s.frame_start)!;
    const b = scene.subject(id, s.frame_end)!;
    const len = Math.hypot(b.feet[0] - a.feet[0], b.feet[1] - a.feet[1]);
    const [ux, uy] = [(b.feet[0] - a.feet[0]) / len, (b.feet[1] - a.feet[1]) / len];
    const now = want ? on(b.feet[0], b.feet[1]) : null;
    // its trailing boot, a boot back along the walk: on another surface, it ends on the edge of the one it names
    const heel = want ? on(b.feet[0] - ux * SURFACE_INSIDE_M, b.feet[1] - uy * SURFACE_INSIDE_M) : null;
    if (want && now === want && heel !== want) {
      // back along the walk as far as that top goes, for both boots to stand on it
      let back = 0;
      while (
        back + SURFACE_STEP_M < SURFACE_INSIDE_M - 1e-9 &&
        on(b.feet[0] - ux * (back + SURFACE_STEP_M), b.feet[1] - uy * (back + SURFACE_STEP_M)) === want
      )
        back += SURFACE_STEP_M;
      const by = SURFACE_INSIDE_M - back;
      const kept = stepsKept(
        s.notes,
        name,
        shown.map((x) => scene.name(x)),
      );
      const at = (p: readonly number[]) =>
        `(x ${(p[0]! + ux * by).toFixed(2)}, z ${(-(p[1]! + uy * by)).toFixed(2)})`;
      out.push({
        code: 'plan_mismatch',
        severity: 'warning',
        message:
          `${name} ends the walk in shot '${s.name}' with a boot on the edge of the ${want}, the other on ${heel ? `the ${heel}` : 'the ground'}, though its words set ${name} on the ${want}` +
          (kept && kept.steps > 0
            ? `; its words keep the walk to ${kept.steps < 1 ? 'half a step' : 'one step'} ("${saidShort(kept.said)}"), so start it ${by.toFixed(2)} m further on, at about ${at(a.feet)}, for it to end at about ${at(b.feet)}`
            : `: end it about ${by.toFixed(2)} m further on, at about ${at(b.feet)}, both boots on it`),
        ...(kept && kept.steps > 0
          ? fixOf(scene, id, ux * by, uy * by, 'all')
          : fixOf(scene, id, ux * by, uy * by, 'end')),
      });
    } else if (want && now !== want) {
      // further along the walk, the first place its top is the one its words name
      let found: [number, number, number] | null = null;
      for (let d = SURFACE_STEP_M; d <= SURFACE_AHEAD_M + 1e-9 && !found; d += SURFACE_STEP_M) {
        const [x, y] = [b.feet[0] + ux * d, b.feet[1] + uy * d];
        if (on(x, y) === want) found = [d, x, y];
      }
      // a walk its words keep to a step (steps.ts keptSteps) goes no further: the whole step on as far as that top is
      // and a step more
      const kept = found
        ? stepsKept(
            s.notes,
            name,
            shown.map((x) => scene.name(x)),
          )
        : null;
      const by = found ? found[0] + SURFACE_INSIDE_M : 0;
      const at = (p: readonly number[]) =>
        `(x ${(p[0]! + ux * by).toFixed(2)}, z ${(-(p[1]! + uy * by)).toFixed(2)})`;
      out.push({
        code: 'plan_mismatch',
        severity: 'warning',
        message:
          `${name} ends the walk in shot '${s.name}' on ${now ? `the ${now}` : 'the ground'}, though its words set ${name} on the ${want}${found ? `, whose top it reaches about ${found[0].toFixed(2)} m further on, at (x ${found[1].toFixed(2)}, z ${(-found[2]).toFixed(2)})` : ''}` +
          (kept && kept.steps > 0
            ? `; its words keep the walk to ${kept.steps < 1 ? 'half a step' : 'one step'} ("${saidShort(kept.said)}"), so start it ${by.toFixed(2)} m further on, at about ${at(a.feet)}, for it to end at about ${at(b.feet)}`
            : '') +
          // ended on the ground short of a piece of the blocking (a walk its words keep to a step goes no further)
          (found && !now
            ? moved(want, found[0] + SURFACE_INSIDE_M, ux, uy, `back toward where ${name} ends the walk`)
            : ''),
        // kept to a step: the whole walk on; else its end, as far as that top is and a step more
        ...(found
          ? kept && kept.steps > 0
            ? fixOf(scene, id, ux * by, uy * by, 'all')
            : fixOf(scene, id, ux * by, uy * by, 'end')
          : {}),
      });
    }
  }
  for (const id of shown) {
    if (walks(id) || scene.seat(id, s.frame_start)) continue;
    const name = scene.name(id);
    const own = name.toLowerCase();
    const want = surfaceOf((_, before) => {
      if (PART_ON.test(before)) return false;
      const who = lastNamed(before);
      return who === own || (who === null && shown.length === 1);
    });
    if (!want) continue;
    const a = scene.subject(id, s.frame_start)!;
    const top = standTop(rays, a.feet[0], a.feet[1]);
    if ((top?.label ?? null) === want) continue;
    // the nearest place its top is the one its words name: off an end of what it stands on (along its longer side,
    // the way off a footbridge or a pier), else round it
    const reach = (u: readonly [number, number]): number | null => {
      for (let d = SURFACE_STEP_M; d <= SURFACE_ROUND_M + 1e-9; d += SURFACE_STEP_M)
        if (on(a.feet[0] + u[0] * d, a.feet[1] + u[1] * d) === want) return d;
      return null;
    };
    const nearest = (ways: readonly (readonly [number, number])[]) =>
      ways
        .map((u) => ({ u, d: reach(u) }))
        .filter((w): w is { u: readonly [number, number]; d: number } => w.d !== null)
        .sort((p, q) => p.d - q.d)[0];
    const box = top ? scene.bounds(top.owner, s.frame_start) : null;
    const along: readonly [number, number] | null = box
      ? box.max[0] - box.min[0] >= box.max[1] - box.min[1]
        ? [1, 0]
        : [0, 1]
      : null;
    const best =
      (along ? nearest([along, [-along[0], -along[1]]]) : undefined) ??
      nearest(
        Array.from({ length: SURFACE_WAYS }, (_, k) => {
          const t = (2 * Math.PI * k) / SURFACE_WAYS;
          return [Math.cos(t), Math.sin(t)] as const;
        }),
      );
    if (!best) continue;
    // a step past its edge, as far as its top goes
    let d = best.d;
    while (
      d + SURFACE_STEP_M <= best.d + SURFACE_INSIDE_M + 1e-9 &&
      on(a.feet[0] + best.u[0] * (d + SURFACE_STEP_M), a.feet[1] + best.u[1] * (d + SURFACE_STEP_M)) === want
    )
      d += SURFACE_STEP_M;
    const [x, y] = [a.feet[0] + best.u[0] * d, a.feet[1] + best.u[1] * d];
    out.push({
      code: 'plan_mismatch',
      severity: 'warning',
      message:
        `${name} stands in shot '${s.name}' on ${top ? `the ${top.label}, ${top.z.toFixed(2)} m up` : 'the ground'}, ` +
        `though its words set ${name} on the ${want}, whose top begins about ${best.d.toFixed(2)} m away: ` +
        `stand ${name} at about (x ${x.toFixed(2)}, z ${(-y).toFixed(2)})` +
        // stood on the ground beside a piece of the blocking
        (top ? '' : moved(want, best.d + SURFACE_INSIDE_M, best.u[0], best.u[1], `toward ${name}`)),
      ...fixOf(scene, id, x - a.feet[0], y - a.feet[1], 'all'),
    });
  }
  return out;
}

/** How far (a share of the frame's width) one of a shot's cast may stand from where its words put it across the frame. */
export const SHARE_OFF = 0.1;
/** How far (m) one moves over a shot for its end to be a walk's. */
const SHARE_WALK_M = 0.3;
/** How much of its start's distance from the camera a walk may come nearer it or go from it before that is said. */
const SHARE_DEPTH_SHARE = 0.25;

/**
 * Where on the floor (the editor's x and y) a chest `chestZ` high stands `depth` along `view`'s forward and `share` of
 * its frame's width from the left border, or null for a view looking too near straight up or down to say.
 */
function markAcross(view: CameraView, chestZ: number, depth: number, share: number): [number, number] | null {
  const level = Math.hypot(view.forward[0], view.forward[1]);
  const side = Math.hypot(view.right[0], view.right[1]);
  if (level <= 0.2 || side <= 0.2 || depth <= 0) return null;
  const a = (depth - (chestZ - view.position[2]) * view.forward[2]) / level;
  const b = (2 * share - 1) * depth * view.tanH;
  return [
    view.position[0] + (a * view.forward[0]) / level + (b * view.right[0]) / side,
    view.position[1] + (a * view.forward[1]) / level + (b * view.right[1]) / side,
  ];
}

/** How far along `view`'s forward point `p` stands. */
const depthIn = (view: CameraView, p: Readonly<Vec3>) =>
  (p[0] - view.position[0]) * view.forward[0] +
  (p[1] - view.position[1]) * view.forward[1] +
  (p[2] - view.position[2]) * view.forward[2];

/** The actor staged for cast member `castId`, if any. */
const actorOfCast = (doc: SceneDoc, castId: string) =>
  doc
    .listObjects()
    .find(
      (o) =>
        o.custom_props?.[DESK_PROPS.role] === 'actor' && o.custom_props?.[DESK_PROPS.characterId] === castId,
    );

/**
 * Plan mismatches of host shot `id` (desk shot `s`) by the shares of the frame's width its words put its cast at (the
 * record's `shares`, words.ts frameSharesOf): one who stands more than SHARE_OFF across the frame from its start share
 * at the shot's first frame, or from its end share at its last, with the mark that would put it there as far from the
 * camera (rideo's x and z: the editor's x and −y), and for a walk that comes at the lens or goes from it by more than
 * SHARE_DEPTH_SHARE of its start's distance, how far: a walk at a camera off to one side (the hiking film's round 43,
 * C1·S5: Sammy, 0.28 to 0.68 in the words, went from 0.25 to 0.90 of the frame, "walks toward camera, not parallel").
 */
function shareIssues(
  doc: SceneDoc,
  scene: DeskScene,
  s: ShotData,
  record: BriefRecord,
  id: string,
): { code: string; severity: 'warning'; message: string }[] {
  const shares = record.shots.find((x) => x.id === id)?.shares;
  const steady = !!record.shots.find((x) => x.id === id)?.steady;
  if (!shares || !s.camera) return [];
  const out: { code: string; severity: 'warning'; message: string }[] = [];
  for (const [castId, want] of Object.entries(shares)) {
    const actor = doc
      .listObjects()
      .find(
        (o) =>
          o.custom_props?.[DESK_PROPS.role] === 'actor' &&
          o.custom_props?.[DESK_PROPS.characterId] === castId,
      );
    const name = record.cast.find((c) => c.id === castId)?.name ?? actor?.name ?? castId;
    if (!actor || !s.subjects.includes(actor.id)) continue;
    const first = scene.subject(actor.id, s.frame_start);
    const last = scene.subject(actor.id, s.frame_end);
    const walks =
      !!first &&
      !!last &&
      Math.hypot(last.feet[0] - first.feet[0], last.feet[1] - first.feet[1]) > SHARE_WALK_M;
    for (const end of [false, true]) {
      const share = end ? want.end : want.start;
      const frame = end ? s.frame_end : s.frame_start;
      const sub = end ? last : first;
      const view = scene.camera(s.camera, frame);
      if (share === null || !sub || sub.hidden || !view || view.ortho) continue;
      const p = projectPoint(view, sub.chest);
      if (!Number.isFinite(p.x)) continue;
      const now = (p.x + 1) / 2;
      if (Math.abs(now - share) <= SHARE_OFF) continue;
      // the mark at `share` across the frame, as far from the camera
      const at = markAcross(view, sub.chest[2], depthIn(view, sub.chest), share);
      let mark = at
        ? `: ${walks ? (end ? 'end the walk' : 'start the walk') : `move ${name}'s mark`} ${walks ? 'at' : 'to'} about (x ${at[0].toFixed(2)}, z ${(-at[1]).toFixed(2)}), as far from the camera`
        : '';
      // a walk that comes at the lens or goes from it (SHARE_DEPTH_SHARE), in metres from the camera; where the words
      // keep it at one size, steadyIssues says so whatever its share
      const away = (f: { feet: Readonly<Vec3> }) =>
        Math.hypot(f.feet[0] - view.position[0], f.feet[1] - view.position[1]);
      const nearer = end && walks && first && !steady ? away(first) - away(sub) : 0;
      if (first && Math.abs(nearer) > SHARE_DEPTH_SHARE * away(first))
        mark += `; the walk goes ${Math.abs(nearer).toFixed(1)} m ${nearer > 0 ? 'nearer' : 'further from'} the camera at (x ${view.position[0].toFixed(2)}, z ${(-view.position[1]).toFixed(2)}), ${away(first).toFixed(1)} to ${away(sub).toFixed(1)} m, ${nearer > 0 ? 'growing' : 'shrinking'} in the frame: as far from it at both ends, it crosses the frame`;
      out.push({
        code: 'plan_mismatch',
        severity: 'warning',
        message: `The camera of shot '${s.name}' disagrees with its plan: ${name} ${end ? 'ends' : 'stands'} at ${now.toFixed(2)} across the frame ${end ? 'at its last frame' : 'at its first frame'}, its words put ${name} at ${share}${mark}`,
      });
    }
  }
  return out;
}

/**
 * How much of its start's depth in the frame a walk its shot's words keep at one size may come nearer the camera or go
 * from it before that is said (steadyIssues): about a sixth larger or smaller in the frame.
 */
const STEADY_DEPTH_SHARE = 0.15;
/** How far (m) from the rest of the cast a walk's end or start steadyIssues names stands: a body's width and more. */
const STEADY_CLEAR_M = 0.6;

/**
 * Plan mismatches of host shot `id` (desk shot `s`) whose words keep its walks at one size in the frame (the record's
 * `steady`, words.ts steadyWalkAsked: "parallel to the sensor at constant scale"): for each of its cast who walks
 * there (SHARE_WALK_M) and ends more than STEADY_DEPTH_SHARE of its start's depth in the frame (along the camera's axis) nearer the
 * camera or further from it, how far, and the walk's end as deep as it starts, where it ends across the frame (its
 * words' end share, else where it does), or, where that stands on another of the cast (within STEADY_CLEAR_M of it),
 * its start as deep as it ends, where it starts across the frame (round 45's walk, started on Rosie's line rather than
 * nearer the camera than her, ended on her mark as deep as it started). The hiking film's round 45, C1·S5: Sammy's three strides "parallel to the
 * sensor at constant scale", 3.8 to 2.6 m from S2's camera off to one side, the end a hair within SHARE_OFF of its
 * words' share so that nothing was said: "Sammy walks toward camera … instead of parallel to the sensor".
 */
function steadyIssues(
  doc: SceneDoc,
  scene: DeskScene,
  s: ShotData,
  record: BriefRecord,
  id: string,
): { code: string; severity: 'warning'; message: string }[] {
  const shot = record.shots.find((x) => x.id === id);
  if (!shot?.steady || !s.camera) return [];
  const out: { code: string; severity: 'warning'; message: string }[] = [];
  for (const castId of shot.castIds) {
    const actor = actorOfCast(doc, castId);
    if (!actor || !s.subjects.includes(actor.id)) continue;
    const name = record.cast.find((c) => c.id === castId)?.name ?? actor.name;
    const first = scene.subject(actor.id, s.frame_start);
    const last = scene.subject(actor.id, s.frame_end);
    const was = scene.camera(s.camera, s.frame_start);
    const view = scene.camera(s.camera, s.frame_end);
    if (!first || !last || first.hidden || last.hidden || !was || !view || view.ortho) continue;
    if (Math.hypot(last.feet[0] - first.feet[0], last.feet[1] - first.feet[1]) <= SHARE_WALK_M) continue;
    // its depth in the frame (along the camera's axis: its size there goes as one over it)
    const from = depthIn(was, first.chest);
    const to = depthIn(view, last.chest);
    if (from <= 0 || to <= 0) continue;
    const nearer = from - to;
    if (Math.abs(nearer) <= STEADY_DEPTH_SHARE * from) continue;
    // where it ends across the frame (its words' share there) as deep as it starts, else where it starts across it
    // as deep as it ends: the first of them clear of the rest of the cast there (STEADY_CLEAR_M)
    const across = (cam: CameraView, sub: { chest: Readonly<Vec3> }, said: number | null | undefined) => {
      const q = projectPoint(cam, sub.chest);
      return said ?? (Number.isFinite(q.x) ? (q.x + 1) / 2 : null);
    };
    const said = shot.shares?.[castId];
    const clear = (at: [number, number], frame: number) =>
      s.subjects.every((other) => {
        if (other === actor.id || !scene.isActor(other)) return true;
        const o = scene.subject(other, frame);
        return !o || o.hidden || Math.hypot(o.feet[0] - at[0], o.feet[1] - at[1]) >= STEADY_CLEAR_M;
      });
    const endShare = across(view, last, said?.end);
    const startShare = across(was, first, said?.start);
    const options = [
      {
        at: endShare === null ? null : markAcross(view, last.chest[2], from, endShare),
        frame: s.frame_end,
        say: 'end the walk',
        deep: 'as deep as it starts',
      },
      {
        at: startShare === null ? null : markAcross(was, first.chest[2], to, startShare),
        frame: s.frame_start,
        say: 'start the walk',
        deep: 'as deep as it ends',
      },
    ].filter((o): o is { at: [number, number]; frame: number; say: string; deep: string } => !!o.at);
    const pick = options.find((o) => clear(o.at, o.frame)) ?? options[0];
    out.push({
      code: 'plan_mismatch',
      severity: 'warning',
      message: `The camera of shot '${s.name}' disagrees with its plan: its words keep the walk at one size in the frame, but ${name}'s comes ${Math.abs(nearer).toFixed(1)} m ${nearer > 0 ? 'nearer the camera' : 'further from the camera'} at (x ${view.position[0].toFixed(2)}, z ${(-view.position[1]).toFixed(2)}), ${from.toFixed(1)} to ${to.toFixed(1)} m deep in its frame, ${nearer > 0 ? 'growing' : 'shrinking'} in it${pick ? `: ${pick.say} at about (x ${pick.at[0].toFixed(2)}, z ${(-pick.at[1]).toFixed(2)}), ${pick.deep}, so it crosses the frame` : ''}`,
    });
  }
  return out;
}

/** Degrees a camera stood where another shot's stands may look away from where that one looks unsaid (matchIssues). */
const MATCH_AIM_DEG = 1;
/** How far inside MATCH_HELD_X (of the half-width) the mark matchIssues names holds one its words give no share. */
const MATCH_INSIDE = 0.05;

/**
 * Plan mismatches of host shot `id` (desk shot `s`, its camera still) whose words stand its camera where another shot's
 * stands (the record's `match`, words.ts cameraMatchOf) and whose camera, stood there, looks more than MATCH_AIM_DEG
 * away from where that one looks: the desk turns it so only while one of its cast stands further out than
 * MATCH_HELD_X of that frame's half-width where its review reads it (operators/desk-shots.ts matchCameras). For each
 * such member, where it stands across that frame and the mark (or the walk's start or end) that would hold it at its
 * words' share there, else just inside (MATCH_INSIDE), as far from the camera. The hiking film's round 45, C1·S7: "locked at the
 * exact meadow-side position, height and lens of S2 and S5", Sammy's two strides ending past S2's frame, the camera
 * turned off it with the post at 0.31 for 0.43: "S7 … is not on S2/S5's camera".
 */
function matchIssues(
  doc: SceneDoc,
  scene: DeskScene,
  s: ShotData,
  record: BriefRecord,
  id: string,
  desk: ReadonlyMap<string, ShotData>,
): { code: string; severity: 'warning'; message: string }[] {
  const shot = record.shots.find((x) => x.id === id);
  const ref = shot?.match ? desk.get(shot.match) : undefined;
  if (!shot || !ref?.camera || !s.camera || (s.move && s.move !== 'locked_off')) return [];
  const view = scene.camera(s.camera, s.frame_start);
  const there = scene.camera(ref.camera, ref.frame_start);
  if (!view || !there || view.ortho || there.ortho) return [];
  // stood where that one stands (else matchCameras stood it elsewhere: no aim held its cast in frame)
  const apart = Math.hypot(
    view.position[0] - there.position[0],
    view.position[1] - there.position[1],
    view.position[2] - there.position[2],
  );
  const cos =
    view.forward[0] * there.forward[0] +
    view.forward[1] * there.forward[1] +
    view.forward[2] * there.forward[2];
  const turned = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
  if (apart > 0.05 || turned <= MATCH_AIM_DEG) return [];
  const frames = reviewFrames(s);
  const out: { code: string; severity: 'warning'; message: string }[] = [];
  for (const castId of shot.castIds) {
    const actor = actorOfCast(doc, castId);
    if (!actor || !s.subjects.includes(actor.id)) continue;
    const name = record.cast.find((c) => c.id === castId)?.name ?? actor.name;
    // where its review reads it furthest out in that frame
    let worst: { k: number; x: number; chest: Readonly<Vec3> } | null = null;
    frames.forEach((f, k) => {
      const sub = scene.subject(actor.id, f);
      if (!sub || sub.hidden) return;
      const p = projectPoint(there, sub.chest);
      if (Number.isFinite(p.x) && (!worst || Math.abs(p.x) > Math.abs(worst.x)))
        worst = { k, x: p.x, chest: sub.chest };
    });
    const w = worst as { k: number; x: number; chest: Readonly<Vec3> } | null;
    if (!w || Math.abs(w.x) <= MATCH_HELD_X) continue;
    const first = scene.subject(actor.id, s.frame_start);
    const last = scene.subject(actor.id, s.frame_end);
    const walks =
      !!first &&
      !!last &&
      Math.hypot(last.feet[0] - first.feet[0], last.feet[1] - first.feet[1]) > SHARE_WALK_M;
    const end = w.k > 0;
    // its words' share there, while that frame holds it; else just inside
    const said = shot.shares?.[castId]?.[end ? 'end' : 'start'] ?? null;
    const share =
      said !== null && Math.abs(2 * said - 1) <= MATCH_HELD_X
        ? said
        : (Math.sign(w.x) * (MATCH_HELD_X - MATCH_INSIDE) + 1) / 2;
    const at = markAcross(there, w.chest[2], depthIn(there, w.chest), share);
    const where = w.k === 0 ? 'first' : w.k === frames.length - 1 ? 'last' : 'middle';
    out.push({
      code: 'plan_mismatch',
      severity: 'warning',
      message: `The camera of shot '${s.name}' disagrees with its plan: its words stand it where the camera of shot '${ref.name}' stands, but ${name} stands at ${((w.x + 1) / 2).toFixed(2)} across that one's frame at its ${where} frame, too far out for it to hold ${name}, so the camera turned ${turned.toFixed(0)}° off where that one looks${at ? `: ${walks ? (end ? 'end the walk' : 'start the walk') : `move ${name}'s mark`} ${walks ? 'at' : 'to'} about (x ${at[0].toFixed(2)}, z ${(-at[1]).toFixed(2)}), as far from the camera, ${share.toFixed(2)} across it` : ''}`,
    });
  }
  return out;
}

/** A body's width across the frame, per metre of its height: its shoulders and arms (checks.ts MERGE_HALF_WIDTH). */
const BODY_WIDTH_SHARE = 0.26;
/** A head's width, per metre of its height. */
const HEAD_WIDTH_SHARE = 0.15;
/** How many widths off its words' gap a pair may stand before that is said (gapIssues). */
const GAP_SLACK = 0.5;
/** How much further apart (m) than checks.ts OVERLAP_M gapIssues keeps a pair it moves together, feet to feet. */
const GAP_OVERLAP_ROOM_M = 0.02;

/**
 * A plan mismatch of host shot `id` (desk shot `s`) of two of the cast whose words keep a number of body or head widths
 * of air between them (the record's `gap`, words.ts pairGap): where its review reads them (plan.ts reviewFrames), the
 * frame they stand furthest from it across the frame (their chests, or their heads, apart along the camera's right,
 * less a width: BODY_WIDTH_SHARE, HEAD_WIDTH_SHARE of their heights), when more than GAP_SLACK widths off: how many
 * show, and how far to move the one further from the frame's middle toward or away from the other across the frame.
 * The hiking film's round 45: C2·S7, "only HALF a body-width of clear air between silhouettes", walked 0.9 m apart,
 * "Sammy is a full stride ahead … roughly two body-widths of clear air"; C3·S8, "heads exactly ONE head-width apart",
 * stood 0.65 m apart, "split by dead space".
 */
function gapIssues(scene: DeskScene, s: ShotData, record: BriefRecord, id: string): ShotIssue[] {
  const gap = record.shots.find((x) => x.id === id)?.gap;
  if (!gap || !s.camera) return [];
  const pair = s.subjects.filter((x) => scene.isActor(x));
  if (pair.length !== 2) return [];
  type Seen = NonNullable<ReturnType<DeskScene['subject']>>;
  const share = gap.unit === 'head' ? HEAD_WIDTH_SHARE : BODY_WIDTH_SHARE;
  const frames = reviewFrames(s);
  // where its review reads them, the frame they stand furthest from the words' gap
  let worst: {
    k: number;
    now: number;
    width: number;
    across: [number, number];
    view: CameraView;
    at: [Seen, Seen];
  } | null = null;
  for (let k = 0; k < frames.length; k++) {
    const view = scene.camera(s.camera, frames[k]!);
    const a = scene.subject(pair[0]!, frames[k]!);
    const b = scene.subject(pair[1]!, frames[k]!);
    if (!view || view.ortho || !a || !b || a.hidden || b.hidden) continue;
    const n = Math.hypot(view.right[0], view.right[1]);
    if (n < 0.2) continue;
    const across: [number, number] = [view.right[0] / n, view.right[1] / n];
    const pa = gap.unit === 'head' ? a.eyes : a.chest;
    const pb = gap.unit === 'head' ? b.eyes : b.chest;
    const apart = Math.abs((pb[0] - pa[0]) * across[0] + (pb[1] - pa[1]) * across[1]);
    const width = (share * (a.height + b.height)) / 2;
    const now = (apart - width) / width;
    if (!worst || Math.abs(now - gap.count) > Math.abs(worst.now - gap.count))
      worst = { k, now, width, across, view, at: [a, b] };
  }
  if (!worst || Math.abs(worst.now - gap.count) <= GAP_SLACK) return [];
  const w = worst;
  // the one further from the frame's middle moves, toward the other to close the gap, away to open it; the one not
  // held to the set when the other is (seated on a piece, braced on its bark)
  const out = (x: Seen) => Math.abs(projectPoint(w.view, x.chest).x);
  const held = pair.map((x) => heldToSet(scene, x, frames[w.k]!));
  const k = held[0] !== held[1] ? (held[0] ? 1 : 0) : out(w.at[0]) >= out(w.at[1]) ? 0 : 1;
  const mover = w.at[k];
  const other = w.at[1 - k]!;
  const names = pair.map((x) => scene.name(x));
  const toward =
    Math.sign(
      (other.chest[0] - mover.chest[0]) * w.across[0] + (other.chest[1] - mover.chest[1]) * w.across[1],
    ) || 1;
  // toward the other no nearer than OVERLAP_M feet to feet, with GAP_OVERLAP_ROOM_M to spare (two in one place:
  // actors_overlap); none when they stand as near already (the hiking film's round 47, C3·S8: heads "ONE head-width
  // apart" for two pandas 0.6 m apart, told to close 0.27 m, to 0.33 m)
  let metres = (w.now - gap.count) * w.width;
  let kept = false;
  if (metres > 0) {
    const [ux, uy] = [w.across[0] * toward, w.across[1] * toward];
    const [vx, vy] = [other.feet[0] - mover.feet[0], other.feet[1] - mover.feet[1]];
    const along = vx * ux + vy * uy;
    const room = OVERLAP_M + GAP_OVERLAP_ROOM_M;
    const disc = along * along - (vx * vx + vy * vy) + room * room;
    const most = disc >= 0 ? along - Math.sqrt(disc) : Infinity;
    if (most < metres) {
      if (most < GAP_OVERLAP_ROOM_M) return [];
      metres = most;
      kept = true;
    }
  }
  const dx = w.across[0] * toward * metres;
  const dy = w.across[1] * toward * metres;
  const signed = (v: number) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(2)}`;
  const when = w.k === 0 ? 'first' : w.k === frames.length - 1 ? 'last' : 'middle';
  const unit = `${gap.unit}-width${gap.count === 1 ? '' : 's'}`;
  return [
    {
      code: 'plan_mismatch',
      severity: 'warning',
      message: `The camera of shot '${s.name}' disagrees with its plan: its words keep ${gap.count} ${unit} of air between ${names[0]} and ${names[1]}, but ${Math.max(0, w.now).toFixed(1)} show between them at its ${when} frame: move ${names[k]} about ${Math.abs(metres).toFixed(2)} m ${metres > 0 ? 'toward' : 'away from'} ${names[1 - k]} across the frame (x ${signed(dx)}, z ${signed(-dy)})${kept ? `, no nearer than ${OVERLAP_M} m feet to feet (nearer, they stand in one place)` : ''}`,
      ...fixOf(scene, pair[k]!, dx, dy, 'all'),
    },
  ];
}

/** Two walks alike within this (m, the two walks' difference), for abreastIssues to read as one walk. */
const ABREAST_SAME_WALK_M = 0.4;
/** How far apart along their walk (per metre of their mean height) abreastIssues stands two who walk abreast. */
const FILE_SPACING_SHARE = 0.5;

/**
 * A plan mismatch of desk shot `s` whose plan sets two of its cast on the two sides of its frame facing the same side
 * (left or right), where the two walk one walk abreast (further apart across it than along it at its first frame,
 * SHARE_WALK_M and more, alike within ABREAST_SAME_WALK_M): beside them one hides the other, ahead of them they walk at
 * it (solver.ts: a camera that follows two walking abreast leads them from ahead), whichever its camera does. How far
 * to walk the one its plan puts on the side they face ahead of the other, on the other's line, FILE_SPACING_SHARE of
 * their height apart (at least as far as they stand), so that a camera beside them sees them cross the frame side by
 * side, its whole walk moved (`all`). The hiking film's round 70, C2·S7: "Rosie left-of-centre and Sammy
 * right-of-centre at exactly the same camera depth … both in clean three-quarter profile toward frame right", blocked
 * abreast and led from 25° off straight ahead: "Closing walk goes toward the lens, not left to right".
 */
function abreastIssues(scene: DeskScene, s: ShotData): ShotIssue[] {
  const pair = s.subjects.filter((x) => scene.isActor(x));
  if (pair.length !== 2) return [];
  const plan = pair.map((x) => s.layout.find((l) => l.subject === x));
  const facing = plan[0]?.facing;
  if (!plan[0] || !plan[1] || (facing !== 'left' && facing !== 'right') || plan[1].facing !== facing)
    return [];
  if (new Set([plan[0].side, plan[1].side]).size !== 2 || plan.some((l) => l!.side === 'centre')) return [];
  const first = pair.map((x) => scene.subject(x, s.frame_start));
  const last = pair.map((x) => scene.subject(x, s.frame_end));
  if ([...first, ...last].some((x) => !x || x.hidden)) return [];
  const [a, b] = first as [DeskSubject, DeskSubject];
  const walk = (k: number): [number, number] => [
    last[k]!.feet[0] - first[k]!.feet[0],
    last[k]!.feet[1] - first[k]!.feet[1],
  ];
  const [wa, wb] = [walk(0), walk(1)];
  if (Math.hypot(...wa) < SHARE_WALK_M || Math.hypot(...wb) < SHARE_WALK_M) return [];
  if (Math.hypot(wa[0] - wb[0], wa[1] - wb[1]) > ABREAST_SAME_WALK_M) return [];
  const n = Math.hypot(wa[0] + wb[0], wa[1] + wb[1]);
  const u: [number, number] = [(wa[0] + wb[0]) / n, (wa[1] + wb[1]) / n];
  const off = [b.feet[0] - a.feet[0], b.feet[1] - a.feet[1]];
  const along = off[0]! * u[0] + off[1]! * u[1];
  const across = off[1]! * u[0] - off[0]! * u[1];
  if (Math.abs(across) <= Math.abs(along)) return [];
  // the one its plan puts on the side they face leads, on the other's line
  const k = plan[0].side === facing ? 0 : 1;
  const [mover, other] = [first[k]!, first[1 - k]!];
  const spacing = Math.max(Math.hypot(off[0]!, off[1]!), (FILE_SPACING_SHARE * (a.height + b.height)) / 2);
  const dx = other.feet[0] + u[0] * spacing - mover.feet[0];
  const dy = other.feet[1] + u[1] * spacing - mover.feet[1];
  const signed = (v: number) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(2)}`;
  const [lead, follow] = [scene.name(pair[k]!), scene.name(pair[1 - k]!)];
  return [
    {
      code: 'plan_mismatch',
      severity: 'warning',
      message: `The camera of shot '${s.name}' disagrees with its plan: ${follow} and ${lead} walk abreast, side by side across their walk, so a camera beside them shows one behind the other and one ahead of them sees them walk at it: to cross the frame side by side as planned, walk ${lead} ${spacing.toFixed(2)} m ahead of ${follow}, on ${follow}'s line (x ${signed(dx)}, z ${signed(-dy)})`,
      ...fixOf(scene, pair[k]!, dx, dy, 'all'),
    },
  ];
}

/** The room (m) kept beside each end of a pair a shot's words size, for it to fit the frame (spreadIssues). */
const SPREAD_ROOM_M = 0.4;

/**
 * A plan mismatch of host shot `id` (desk shot `s`) whose words give its figures a share of the frame's height (the
 * record's `figureShare`, words.ts figureShare) where two of its cast stand further apart across the frame, at its
 * first frame, than a frame that close shows with SPREAD_ROOM_M beside each: how far apart they stand, and within how
 * much they would fit. No camera shows them that large (the hiking film's round 44, C3·S1: Sammy and Rosie at the two
 * ends of the footbridge, 6.3 m apart, the words asking each at least half the frame's height, "Establishing is a
 * wide, not the planned medium").
 */
function spreadIssues(
  scene: DeskScene,
  s: ShotData,
  record: BriefRecord,
  id: string,
): { code: string; severity: 'warning'; message: string }[] {
  const share = record.shots.find((x) => x.id === id)?.figureShare;
  if (share === undefined || !s.camera) return [];
  const view = scene.camera(s.camera, s.frame_start);
  if (!view || view.ortho) return [];
  const cast = s.subjects
    .filter((x) => scene.isActor(x))
    .map((x) => ({ id: x, sub: scene.subject(x, s.frame_start) }))
    .filter((x) => x.sub && !x.sub.hidden);
  if (cast.length < 2) return [];
  // across the frame (m, along its right), and the tallest figure
  const across = (p: Readonly<Vec3>) =>
    (p[0] - view.position[0]) * view.right[0] + (p[1] - view.position[1]) * view.right[1];
  const sorted = [...cast].sort((a, b) => across(a.sub!.chest) - across(b.sub!.chest));
  const [left, right] = [sorted[0]!, sorted[sorted.length - 1]!];
  const apart = across(right.sub!.chest) - across(left.sub!.chest);
  const tall = Math.max(...cast.map((x) => x.sub!.height));
  // the frame's width where the figures fill `share` of its height
  const wide = (tall / share) * (view.tanH / view.tanV);
  const fits = wide - 2 * SPREAD_ROOM_M;
  if (apart <= fits) return [];
  // or the share of the frame's height that shows them as they stand (whole per cent, down)
  const asIs = Math.floor((100 * tall * (view.tanH / view.tanV)) / (apart + 2 * SPREAD_ROOM_M));
  return [
    {
      code: 'plan_mismatch',
      severity: 'warning',
      message: `The camera of shot '${s.name}' disagrees with its plan: its words give the figures ${Math.round(share * 100)} % of the frame's height, but ${scene.name(left.id)} and ${scene.name(right.id)} stand ${apart.toFixed(1)} m apart across it, wider than a frame that close shows: within ${Math.max(0, fits).toFixed(1)} m of each other they would fit, or at ${asIs} % of the frame's height as they stand`,
    },
  ];
}

/**
 * How much larger (a share) one of a pair its words keep at one size may show in the frame than the other
 * (sizeIssues).
 */
const SAME_SIZE_SLACK = 0.08;

/**
 * A plan mismatch of host shot `id` (desk shot `s`) whose words keep its pair at one size in the frame (the record's
 * `sameSize`, words.ts sameSizeAsked) where, at a frame its review reads (its first, middle or last: the one where
 * it shows most), one of the two shows more than SAME_SIZE_SLACK larger than the other, its height over its depth
 * along the camera's axis: which, by how much, how tall and how far from the camera each stands, and how far nearer
 * the camera the other would stand to show as large, along the floor toward the camera (the hiking film's round 54,
 * C3·S8: Sammy 1.2 m tall and Rosie 1.1 m at one depth, "Sammy's head is markedly larger than Rosie's and sits about
 * a third of a head-height above hers"; C3·S7: "Rosie renders smaller and higher than Sammy on the same bank").
 */
function sizeIssues(
  scene: DeskScene,
  s: ShotData,
  record: BriefRecord,
  id: string,
): { code: string; severity: 'warning'; message: string }[] {
  if (!record.shots.find((x) => x.id === id)?.sameSize || !s.camera) return [];
  const actors = s.subjects.filter((x) => scene.isActor(x));
  if (actors.length !== 2) return [];
  type Stood = { id: string; sub: DeskSubject; depth: number };
  let worst: { larger: number; k: number; view: CameraView; big: Stood; small: Stood } | null = null;
  const frames = reviewFrames(s);
  for (let k = 0; k < frames.length; k++) {
    const view = scene.camera(s.camera, frames[k]!);
    if (!view || view.ortho) continue;
    const depth = (p: Readonly<Vec3>) =>
      (p[0] - view.position[0]) * view.forward[0] +
      (p[1] - view.position[1]) * view.forward[1] +
      (p[2] - view.position[2]) * view.forward[2];
    const at: Stood[] = [];
    for (const a of actors) {
      const sub = scene.subject(a, frames[k]!);
      if (sub && !sub.hidden) at.push({ id: a, sub, depth: depth(sub.chest) });
    }
    if (at.length !== 2 || at.some((x) => x.depth < 0.3)) continue;
    const [p, q] = at as [Stood, Stood];
    const [a, b] = [p.sub.height / p.depth, q.sub.height / q.depth];
    const larger = Math.max(a, b) / Math.min(a, b) - 1;
    if (larger > SAME_SIZE_SLACK && (!worst || larger > worst.larger))
      worst = { larger, k, view, big: a >= b ? p : q, small: a >= b ? q : p };
  }
  if (!worst) return [];
  const { larger, k, view, big, small } = worst;
  // as deep as shows it as large as the other, along the floor toward the camera (each metre there nearer by the
  // floor's share of the camera's axis)
  const want = (small.sub.height * big.depth) / big.sub.height;
  const along = Math.hypot(view.forward[0], view.forward[1]);
  if (along < 0.2) return [];
  const metres = (small.depth - want) / along;
  const at = [
    small.sub.feet[0] - (view.forward[0] / along) * metres,
    small.sub.feet[1] - (view.forward[1] / along) * metres,
  ];
  const when = k === 0 ? 'first' : k === frames.length - 1 ? 'last' : 'middle';
  const name = (x: { id: string }) => scene.name(x.id);
  return [
    {
      code: 'plan_mismatch',
      severity: 'warning',
      message: `The camera of shot '${s.name}' disagrees with its plan: its words keep ${name(big)} and ${name(small)} at one size in the frame, but ${name(big)} shows ${Math.round(larger * 100)} % larger at its ${when} frame (${big.sub.height.toFixed(2)} m tall, ${big.depth.toFixed(1)} m from the camera; ${name(small)} ${small.sub.height.toFixed(2)} m tall, ${small.depth.toFixed(1)} m from it): stand ${name(small)} about ${Math.abs(metres).toFixed(2)} m ${metres > 0 ? 'nearer the camera' : 'further from the camera'}, about (x ${at[0]!.toFixed(2)}, z ${(-at[1]!).toFixed(2)})`,
    },
  ];
}

/** How far over the share its words keep it at, of another's height in the frame, one of the cast may show. */
const SIZE_AT_MOST_SLACK = 0.04;

/**
 * Plan mismatches of host shot `id` (desk shot `s`) whose words keep one of its cast at most a share of another's
 * height in the frame (the record's `sizesAtMost`, words.ts sizesAtMost) where, at a frame its review reads (the one
 * it shows largest at), it shows more than that share (and SIZE_AT_MOST_SLACK) of the other's, each its height over
 * its depth along the camera's axis: at what share, how tall and how far from the camera each stands, and how much
 * further from the camera it would stand to show at the share, along the floor on the camera's line through its
 * feet, so it keeps its place across the frame (the hiking film's rounds 53 to 55, C1·S1: "Rosie on the far grass
 * line … reading no more than three-quarters of Sammy's height", staged on his line, "Rosie reads about 85% of
 * Sammy's height").
 */
function sizeAtMostIssues(
  doc: SceneDoc,
  scene: DeskScene,
  s: ShotData,
  record: BriefRecord,
  id: string,
): { code: string; severity: 'warning'; message: string }[] {
  const asked = record.shots.find((x) => x.id === id)?.sizesAtMost;
  if (!asked?.length || !s.camera) return [];
  const out: { code: string; severity: 'warning'; message: string }[] = [];
  const frames = reviewFrames(s);
  for (const { who, of, share } of asked) {
    const a = actorOfCast(doc, who)?.id;
    const b = actorOfCast(doc, of)?.id;
    if (!a || !b || !s.subjects.includes(a) || !s.subjects.includes(b)) continue;
    type Shown = {
      ratio: number;
      k: number;
      view: CameraView;
      sa: DeskSubject;
      sb: DeskSubject;
      da: number;
      db: number;
    };
    let worst: Shown | null = null;
    for (let k = 0; k < frames.length; k++) {
      const view = scene.camera(s.camera, frames[k]!);
      const sa = scene.subject(a, frames[k]!);
      const sb = scene.subject(b, frames[k]!);
      if (!view || view.ortho || !sa || !sb || sa.hidden || sb.hidden) continue;
      const depth = (p: Readonly<Vec3>) =>
        (p[0] - view.position[0]) * view.forward[0] +
        (p[1] - view.position[1]) * view.forward[1] +
        (p[2] - view.position[2]) * view.forward[2];
      const [da, db] = [depth(sa.chest), depth(sb.chest)];
      if (da < 0.3 || db < 0.3) continue;
      const ratio = sa.height / da / (sb.height / db);
      if (ratio > share + SIZE_AT_MOST_SLACK && (!worst || ratio > worst.ratio))
        worst = { ratio, k, view, sa, sb, da, db };
    }
    if (!worst) continue;
    const { ratio, k, view, sa, sb, da, db } = worst;
    // as deep as shows it at the share, on the floor along the camera's line through its feet
    const want = (sa.height * db) / (share * sb.height);
    const line = [sa.feet[0] - view.position[0], sa.feet[1] - view.position[1]];
    const len = Math.hypot(line[0]!, line[1]!);
    const deeper = len > 1e-6 ? (line[0]! * view.forward[0] + line[1]! * view.forward[1]) / len : 0;
    if (deeper < 0.2) continue;
    const metres = (want - da) / deeper;
    const at = [sa.feet[0] + (line[0]! / len) * metres, sa.feet[1] + (line[1]! / len) * metres];
    const when = k === 0 ? 'first' : k === frames.length - 1 ? 'last' : 'middle';
    const [A, B] = [scene.name(a), scene.name(b)];
    out.push({
      code: 'plan_mismatch',
      severity: 'warning',
      message:
        `The camera of shot '${s.name}' disagrees with its plan: its words keep ${A} at no more than ` +
        `${Math.round(share * 100)} % of ${B}'s height in the frame, but ${A} shows at ${Math.round(ratio * 100)} % ` +
        `of it at its ${when} frame (${A} ${sa.height.toFixed(2)} m tall, ${da.toFixed(1)} m from the camera; ${B} ` +
        `${sb.height.toFixed(2)} m tall, ${db.toFixed(1)} m from it): ` +
        `stand ${A} about ${metres.toFixed(2)} m further from the camera on its line through ${A}, ` +
        `about (x ${at[0]!.toFixed(2)}, z ${(-at[1]!).toFixed(2)})`,
    });
  }
  return out;
}

/**
 * Plan mismatches of desk shot `s` whose words keep props out of the frame (desk-shots.ts SINGLE_KEEP_OUT: "No post or
 * trunk in any border"), or things they name (words.ts keptOutNames: "no root or boulder in frame", the set's pieces
 * and props a word of whose label names one, or its kin: desk-shots.ts keptOutOf): each it does not frame that shows in it
 * (propsShown's sight lines) at its first, middle or last frame, with where it (the middle of its bounds) and the
 * camera stand (rideo's x and z). A prop between the camera and the cast is in any camera of the shot's framing: the
 * cast must stand clear of it (the hiking film's round 43, C1·S3: an over-the-shoulder behind Sammy, the trail sign
 * between him and Rosie, "framed through the signpost, not over Sammy's shoulder"; rounds 45 to 47, C2·S3, "no root or
 * boulder in frame", the pine's root and the rock beside it filling the right of Rosie's frame, its words keeping no
 * prop out: "Root and boulder still in Rosie's frame"). And those whose labels hold a word they list out of the frame
 * (words.ts keptOutListed), that word alone: round 53's C2·S3, "hero root, boulder and trunk out of frame", read as
 * keeping props out only, the pine root in the right of Rosie's frame.
 */
function keptOutIssues(
  scene: DeskScene,
  s: ShotData,
): { code: string; severity: 'warning'; message: string }[] {
  if (!s.camera) return [];
  // every prop, the set's pieces and props its words name or list out of it (desk-shots.ts keptOutOf)
  const { ids, every, things } = keptOutOf(scene, s, s.frame_start);
  if (!ids.length) return [];
  const kept = [...(every ? ['props'] : []), ...things.map((n) => `the ${n}`)]
    .join(', ')
    .replace(/, ([^,]*)$/, ' and $1');
  const out: { code: string; severity: 'warning'; message: string }[] = [];
  const frames = [s.frame_start, Math.round((s.frame_start + s.frame_end) / 2), s.frame_end];
  const xz = (p: Readonly<Vec3>) => `(x ${p[0].toFixed(2)}, z ${(-p[1]).toFixed(2)})`;
  for (const id of ids) {
    if (s.subjects.includes(id)) continue;
    for (const [k, f] of frames.entries()) {
      const view = scene.camera(s.camera, f);
      const b = scene.bounds(id, f);
      if (!view || !b) continue;
      const target: Vec3 = [
        view.position[0] + view.forward[0],
        view.position[1] + view.forward[1],
        view.position[2] + view.forward[2],
      ];
      if (propsShown(scene, [id], { position: view.position, target, lens: view.lens }, f) === 0) continue;
      const mid: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
      out.push({
        code: 'plan_mismatch',
        severity: 'warning',
        message: `The camera of shot '${s.name}' disagrees with its plan: its words keep ${kept} out of the frame, and the ${scene.name(id)} standing at ${xz(mid)} shows in it at its ${['first', 'middle', 'last'][k]} frame, the camera at ${xz(view.position)}: move the cast so the camera's view of them passes clear of it`,
      });
      break;
    }
  }
  return out;
}

/**
 * The results of the shots of `doc` staged from a brief (see shotResultsOf), in brief order;
 * `shots` (host shot ids) narrows them. Throws an OperatorError: INVALID_PARAMS for a project not
 * staged from a brief, NOT_FOUND naming every asked shot the staged brief does not have (or whose desk
 * shot was deleted).
 */
export function shotResults(doc: SceneDoc, opts: ShotResultsOptions = {}): ShotResultMeta[] {
  const { results, missing } = shotResultsOf(doc, opts);
  if (missing.length) {
    const sceneId = readBriefRecord(doc)!.sceneId;
    throw new OperatorError(
      `${missing.length === 1 ? 'shot' : 'shots'} ${missing.map((id) => `'${id}'`).join(', ')} ${
        missing.length === 1 ? 'is not a shot' : 'are not shots'
      } of the brief staged in the project (scene '${sceneId}')`,
      'NOT_FOUND',
    );
  }
  return results;
}
