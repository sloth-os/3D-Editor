import { z } from 'zod';
import { OperatorError } from '../../operators/context';
import { ACTOR_POSES } from '../characters/types';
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

/** A member's mark in a shot: an opening mark and, optionally, where it walks to over the shot. */
export const BriefShotMarkSchema = BriefMarkSchema.extend({
  toX: Coord.nullable().default(null),
  toZ: Coord.nullable().default(null),
}).refine((m) => (m.toX === null) === (m.toZ === null), {
  message: 'toX and toZ go together (where the walk ends)',
  path: ['toX'],
});
export type BriefShotMark = z.infer<typeof BriefShotMarkSchema>;

const atMost = (max: number, what: string) =>
  [(r: Record<string, unknown>) => Object.keys(r).length <= max, `at most ${max} ${what}`] as const;

/** A host's blocking of a brief, as a whole (see the module comment; parseBriefBlocking checks it against its brief). */
export const BriefBlockingSchema = z.object({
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
});
export type BriefBlocking = z.infer<typeof BriefBlockingSchema>;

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
  for (const id of Object.keys(b.actors))
    if (!cast.has(id)) out.push({ path: ['actors', id], message: `no cast member '${id}'` });
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const s = shots.get(shotId);
    if (!s) {
      out.push({ path: ['shots', shotId], message: `no shot '${shotId}'` });
      continue;
    }
    const staged = new Set([...s.castIds, ...s.layout.map((e) => e.castId)]);
    for (const id of Object.keys(marks)) {
      if (!cast.has(id)) out.push({ path: ['shots', shotId, id], message: `no cast member '${id}'` });
      else if (!staged.has(id))
        out.push({
          path: ['shots', shotId, id],
          message: `shot '${shotId}' neither casts nor lays out '${id}' (a mark only for a member of its castIds or layout)`,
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

/** What a blocking gives a staging: opening marks, shots with marks, marks in them and walks among those. */
export interface BlockingCounts {
  actors: number;
  shots: number;
  marks: number;
  walks: number;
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
  };
}
