import { z } from 'zod';
import { OperatorError } from '../../operators/context';
import { ACTOR_POSES } from '../characters/types';
import { getCatalogEntry } from '../../store/catalog';
import { BRIEF_LIMITS, BriefIdSchema, briefProblems, type SceneBrief } from './schema';

/*
 * A host's blocking of a brief (BriefBlocking): where each cast member stands, faces and how it is
 * posed, at the scene's opening and per shot, with an optional walk over a shot, in SceneBlocking v1
 * coordinates (metres, y up, x to the right, z toward the audience; a facing of 0° looks at the
 * audience, 90° to the right: docs/director-desk.md "Coordinates"). A host whose own step plans the
 * blocking (rideo's) hands it to desk.stage_brief / desk_stage_brief with the brief; staging then puts
 * the cast on these marks instead of the opening marks it plans from the shots' layouts, and keys the
 * walks. It names no camera: every shot's camera is solved from its framing and fitted to its planned
 * layout, as without a blocking.
 *
 * - The opening mark of a member: its `actors` mark, else its mark in the first shot (brief order)
 *   that gives one, else the opening mark staging plans from the layouts (the brief without blocking).
 * - A shot's mark of a member stands for that shot (SceneBlocking's markFor); a member the shot casts
 *   with no mark in it stands on its opening mark (so a host gives every member a mark in every shot
 *   that casts it, or it jumps back to its opening mark at that shot's cut).
 * - toX/toZ (both or neither): the member walks there over the shot, from its mark (runs for 'run', an
 *   animal gallops for 'run' and 'gallop' and trots for 'trot').
 * - Poses: SceneBlocking's ten, and the desk's own for people and animals (ACTOR_POSES): each is keyed
 *   as the member's kind takes it (rideo/rules.ts editorPose: a person's own pose on an animal is the
 *   nearest an animal takes, an animal's own on a person the nearest a person takes).
 * - Beats (a shot mark's `beats`, at most six): moments of the shot, `atSec` after its first frame,
 *   each a new pose, a turn (`facingDeg`, or `faceTo` a target) or a look (`lookAt` a target, null:
 *   ahead again), keyed after the import (beats.ts applyBeats). A target is another cast member, a set
 *   piece, an element of the brief (the prop or the landmark staged for it) or a landmark of the
 *   staged set by its id (`l<n>`: the water its words give). A member that walks in the shot faces its
 *   path while it walks: a turn comes at or after its walk's arrival (`arriveSec`; a walk without one
 *   walks the whole shot).
 * - A walk's arrival (`arriveSec`): when it reaches its end, before the shot's; the member holds there
 *   after (stops dead at the crown of a footbridge and stays). Only for a walk, and inside its shot.
 * - Set pieces (`pieces`, at most 32): objects the host's story needs that the brief's set has not (a
 *   pine to hug, a root to trip on), landmarks of the set: the built-in model `model` names (the model
 *   store's id), else the one its label names, else a box (or a cylinder, a wall: `shape`) of its size,
 *   centred on x, z. Solid for the checks and the cameras.
 * - Props (`props`, by element id): where a prop nobody holds stands, x and z, and how far it is
 *   turned about its foot (`rotationDeg`, as a landmark's: a trail sign's plank points along heading
 *   90 + rotationDeg). A host that blocked round a staging of the brief without its blocking gives each
 *   such prop where that staging put it, so the prop stays under the marks blocked onto it (a
 *   footbridge's deck); without a pin a prop stands beside its first cast member's mark in the first
 *   shot that lists it, unturned, as always.
 *
 * Validated as a whole (BriefBlockingSchema) and against its brief (parseBriefBlocking): an unknown
 * shot or cast id, or a mark of a member the shot neither casts nor lays out, is refused with
 * INVALID_PARAMS naming the first problems. Limits: the brief's (16 cast members, 200 shots).
 */

/** The poses a blocking's mark may name: SceneBlocking's ten first, then the desk's own (people's, then animals'). */
export const BRIEF_BLOCKING_POSES = ACTOR_POSES;
export type BriefBlockingPose = (typeof BRIEF_BLOCKING_POSES)[number];

/** SceneBlocking's coordinate range (m). */
const Coord = z.number().min(-500).max(500);

/** A member's opening mark: where it stands, which way it faces (degrees) and how it is posed. */
export const BriefMarkSchema = z.object({
  x: Coord,
  z: Coord,
  facingDeg: z.number().min(-3600).max(3600).default(0),
  pose: z.enum(BRIEF_BLOCKING_POSES).default('stand'),
});
export type BriefMark = z.infer<typeof BriefMarkSchema>;

/** The id of a landmark a brief's staging makes of its set's words (plan.ts: `l1`, the water), a beat's target. */
const SET_LANDMARK_ID = /^l\d+$/;

/** Most beats a shot mark has, and set pieces a blocking. */
export const BRIEF_BLOCKING_LIMITS = { beats: 6, pieces: 32 } as const;

/** A moment of a shot: a new pose, a turn or a look, `atSec` after the shot's first frame. */
export const BriefBeatSchema = z
  .object({
    atSec: z.number().min(0).max(600),
    pose: z.enum(BRIEF_BLOCKING_POSES).optional(),
    facingDeg: z.number().min(-3600).max(3600).optional(),
    /** A cast member's or a set piece's id to turn toward. */
    faceTo: BriefIdSchema.optional(),
    /** A cast member's or a set piece's id to look at; null: ahead again. */
    lookAt: BriefIdSchema.nullable().optional(),
  })
  .refine((b) => b.facingDeg === undefined || b.faceTo === undefined, {
    message: 'a turn is facingDeg or faceTo, not both',
    path: ['faceTo'],
  })
  .refine(
    (b) =>
      b.pose !== undefined || b.facingDeg !== undefined || b.faceTo !== undefined || b.lookAt !== undefined,
    { message: 'a beat gives a pose, a turn or a look', path: ['atSec'] },
  );
export type BriefBeat = z.infer<typeof BriefBeatSchema>;

/** A member's mark in a shot: an opening mark, optionally where it walks to over the shot, and its beats. */
export const BriefShotMarkSchema = BriefMarkSchema.extend({
  toX: Coord.nullable().default(null),
  toZ: Coord.nullable().default(null),
  /** When a walk arrives (s after the shot's first frame; absent: at its last): it holds there after. */
  arriveSec: z.number().min(0.2).max(600).optional(),
  beats: z.array(BriefBeatSchema).max(BRIEF_BLOCKING_LIMITS.beats).default([]),
}).refine((m) => (m.toX === null) === (m.toZ === null), {
  message: 'toX and toZ go together (where the walk ends)',
  path: ['toX'],
});
export type BriefShotMark = z.infer<typeof BriefShotMarkSchema>;

const atMost = (max: number, what: string) =>
  [(r: Record<string, unknown>) => Object.keys(r).length <= max, `at most ${max} ${what}`] as const;

/** An object of the set a host's story needs (a landmark: its model, else a primitive of its size). */
export const BriefPieceSchema = z.object({
  /** At most 38 characters (its landmark's id is `p:<id>`). */
  id: BriefIdSchema.refine((v) => v.length <= 38, 'at most 38 characters'),
  label: z.string().trim().min(1).max(80),
  /** A built-in model of the model store, by id (else the one its label names, else the primitive). */
  model: z.string().max(80).optional(),
  shape: z.enum(['box', 'cylinder', 'wall']).default('box'),
  x: Coord,
  z: Coord,
  width: z.number().min(0.05).max(200),
  depth: z.number().min(0.05).max(200),
  height: z.number().min(0.01).max(200),
  rotationDeg: z.number().min(-3600).max(3600).default(0),
});
export type BriefPiece = z.infer<typeof BriefPieceSchema>;

/** A host's blocking of a brief, as a whole (see the module comment; parseBriefBlocking checks it against its brief). */
export const BriefBlockingSchema = z.object({
  /** Set pieces, landmarks of the set (optional). */
  pieces: z.array(BriefPieceSchema).max(BRIEF_BLOCKING_LIMITS.pieces).default([]),
  /** Opening marks by cast id (optional per member). */
  actors: z
    .record(BriefIdSchema, BriefMarkSchema)
    .refine(...atMost(BRIEF_LIMITS.cast, 'cast members'))
    .default({}),
  /** Marks per shot by shot id, each by cast id. */
  shots: z
    .record(
      BriefIdSchema,
      z.record(BriefIdSchema, BriefShotMarkSchema).refine(...atMost(BRIEF_LIMITS.cast, 'cast members')),
    )
    .refine(...atMost(BRIEF_LIMITS.shots, 'shots'))
    .default({}),
  /** Where props nobody holds stand, by element id (optional per prop), and how far each is turned. */
  props: z
    .record(
      BriefIdSchema,
      z.object({ x: Coord, z: Coord, rotationDeg: z.number().min(-3600).max(3600).optional() }),
    )
    .refine(...atMost(BRIEF_LIMITS.elements, 'props'))
    .default({}),
});
export type BriefBlocking = z.infer<typeof BriefBlockingSchema>;
/** A host's blocking as a host writes it (defaults left out). */
export type BriefBlockingInput = z.input<typeof BriefBlockingSchema>;

/** A problem of a blocking with its brief: where (path) and what. */
interface BlockingIssue {
  path: (string | number)[];
  message: string;
}

/** What a blocking names that its brief does not have, or marks a shot does not stage (see the module comment). */
function issuesWith(b: BriefBlocking, brief: SceneBrief): BlockingIssue[] {
  const out: BlockingIssue[] = [];
  const cast = new Set(brief.cast.map((c) => c.id));
  const shots = new Map(brief.shots.map((s) => [s.id, s]));
  // set pieces: their own ids, none a cast member's; a model the store has
  const pieces = new Set<string>();
  b.pieces.forEach((p, i) => {
    if (pieces.has(p.id) || cast.has(p.id))
      out.push({ path: ['pieces', i, 'id'], message: `'${p.id}' names another piece or a cast member` });
    pieces.add(p.id);
    if (p.model !== undefined) {
      const entry = getCatalogEntry(p.model);
      if (!entry) out.push({ path: ['pieces', i, 'model'], message: `no built-in model '${p.model}'` });
      else if (entry.rig === 'actor')
        out.push({
          path: ['pieces', i, 'model'],
          message: `'${p.model}' is a cast member's model, not a set piece's`,
        });
    }
  });
  const elements = new Set(brief.elements.map((e) => e.id));
  const target = (id: string) =>
    cast.has(id) || pieces.has(id) || elements.has(id) || SET_LANDMARK_ID.test(id);
  for (const id of Object.keys(b.actors))
    if (!cast.has(id)) out.push({ path: ['actors', id], message: `no cast member '${id}'` });
  for (const id of Object.keys(b.props))
    if (!elements.has(id)) out.push({ path: ['props', id], message: `no element '${id}'` });
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const s = shots.get(shotId);
    if (!s) {
      out.push({ path: ['shots', shotId], message: `no shot '${shotId}'` });
      continue;
    }
    const staged = new Set([...s.castIds, ...s.layout.map((e) => e.castId)]);
    for (const [id, m] of Object.entries(marks)) {
      if (!cast.has(id)) out.push({ path: ['shots', shotId, id], message: `no cast member '${id}'` });
      else if (!staged.has(id))
        out.push({
          path: ['shots', shotId, id],
          message: `shot '${shotId}' neither casts nor lays out '${id}' (a mark only for a member of its castIds or layout)`,
        });
      const walks = m.toX !== null && m.toZ !== null;
      if (m.arriveSec !== undefined && (!walks || m.arriveSec >= s.durationSec))
        out.push({
          path: ['shots', shotId, id, 'arriveSec'],
          message: walks
            ? `arrives at ${m.arriveSec} s, past the shot's ${s.durationSec} s`
            : `'${id}' does not walk in the shot: arriveSec times a walk (toX, toZ)`,
        });
      m.beats.forEach((beat, k) => {
        const at = ['shots', shotId, id, 'beats', k];
        if (beat.atSec >= s.durationSec)
          out.push({
            path: [...at, 'atSec'],
            message: `at ${beat.atSec} s, past the shot's ${s.durationSec} s`,
          });
        for (const key of ['faceTo', 'lookAt'] as const) {
          const t = beat[key];
          if (typeof t === 'string' && (t === id || !target(t)))
            out.push({
              path: [...at, key],
              message: `'${t}' is no other cast member, set piece, element of the brief or landmark of the set`,
            });
        }
        if (
          walks &&
          (m.arriveSec === undefined || beat.atSec < m.arriveSec) &&
          (beat.faceTo !== undefined || beat.facingDeg !== undefined)
        )
          out.push({
            path: at,
            message:
              m.arriveSec === undefined
                ? `'${id}' walks the whole shot: its walk faces its path, it takes no turn`
                : `'${id}' walks until ${m.arriveSec} s: its walk faces its path, a turn comes at its arrival or after`,
          });
      });
    }
  }
  return out;
}

/**
 * A host's blocking validated as a whole (BriefBlockingSchema) and against brief `brief` (validated):
 * INVALID_PARAMS naming its first problems ("invalid blocking: shots.sht_1.chr_9: no cast member …").
 * Unknown fields are left out of the result.
 */
export function parseBriefBlocking(raw: unknown, brief: SceneBrief): BriefBlocking {
  const r = BriefBlockingSchema.safeParse(raw);
  if (!r.success)
    throw new OperatorError(`invalid blocking: ${briefProblems(r.error, 5, '(blocking)')}`, 'INVALID_PARAMS');
  const issues = issuesWith(r.data, brief);
  if (issues.length)
    throw new OperatorError(
      `invalid blocking: ${issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`,
      'INVALID_PARAMS',
    );
  return r.data;
}

/**
 * The opening mark a blocking gives each member of `cast` (staged members, in staging order): its
 * `actors` mark, else its mark in the first shot of the brief (brief order) that gives one; members it
 * gives none are left out (staging plans theirs from the layouts).
 */
export function blockingOpeningMarks(
  b: BriefBlocking,
  brief: SceneBrief,
  cast: readonly string[],
): Map<string, BriefMark> {
  const out = new Map<string, BriefMark>();
  for (const id of cast) {
    const own = b.actors[id];
    if (own) {
      out.set(id, own);
      continue;
    }
    for (const s of brief.shots) {
      const m = b.shots[s.id]?.[id];
      if (m) {
        out.set(id, { x: m.x, z: m.z, facingDeg: m.facingDeg, pose: m.pose });
        break;
      }
    }
  }
  return out;
}

/** What a blocking gives a staging: opening marks, shots with marks, marks in them, walks, beats and set pieces. */
export interface BlockingCounts {
  actors: number;
  shots: number;
  marks: number;
  walks: number;
  beats: number;
  pieces: number;
}

/** The counts of blocking `b` (validated against its brief) as staging uses it. */
export function blockingCounts(b: BriefBlocking): BlockingCounts {
  const shots = Object.values(b.shots).filter((m) => Object.keys(m).length > 0);
  const marks = shots.flatMap((m) => Object.values(m));
  return {
    actors: Object.keys(b.actors).length,
    shots: shots.length,
    marks: marks.length,
    walks: marks.filter((m) => m.toX !== null && m.toZ !== null).length,
    beats: marks.reduce((n, m) => n + m.beats.length, 0),
    pieces: b.pieces.length,
  };
}
