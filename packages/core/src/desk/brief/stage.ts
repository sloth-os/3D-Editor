import type { Vec3 } from '../../math/types';
import { SceneDoc } from '../../doc/scene-doc';
import type { ObjectData, ShotData } from '../../doc/types';
import { createEditorState, OperatorError, type OperatorContext } from '../../operators/context';
import { MATCH_HELD_X, solveShotCameras } from '../../operators/desk-shots';
import type { ActorKind } from '../characters/types';
import {
  OVERLAP_M,
  checkShots,
  figureBox,
  figuresMerge,
  type DeskIssue,
  type DeskIssueSeverity,
} from '../checks';
import { getShots, setShots } from '../shots';
import { isActor } from '../characters';
import { isGesture } from '../characters/layers';
import { DESK_PROPS } from '../props';
import { getCatalogEntry } from '../../store';
import { DeskScene, projectPoint } from '../layout';
import { CHEST_UP, FRAMING_TABLE, TIGHT_SHARE, figureShareSize, type FrameSize } from '../solver';
import {
  RIDEO_PROPS,
  importRideoBlocking,
  recordMotionOf,
  type RideoImportResult,
  type StagedFigure,
  type StagedProp,
} from '../rideo/import';
import { insertUnit } from '../units/insert';
import { oldLook, type LaterWarning } from '../units/remove';
import { setUnitRoot } from '../set';
import { writeLineage } from '../state';
import {
  applyBeats,
  cheatShoulderLooks,
  faceOverShoulder,
  faceThePlan,
  faceThreeQuarters,
  keepOpenedOffLens,
  keepLooksOffLens,
  openLooksToCamera,
  sideEyelines,
  turnShoulderLooksToLens,
  type SidedLook,
} from './beats';
import {
  closeHugs,
  closeSits,
  freeLegs,
  closeTrips,
  freeMarks,
  keepRisenApart,
  leanReaches,
  stepToSeated,
  type EmptyHug,
  type EmptySit,
  type Risen,
} from './contact';
import {
  openDegOf,
  openPairs,
  openedMarks,
  seatedOverShoulder,
  threeQuarterBeats,
  threeQuarterSides,
} from './open';
import { quietHands } from './hands';
import { bracedTrips, heldTrips } from './held';
import { eyelinesKept } from './eyes';
import {
  arrivedAt,
  carriedStances,
  continuedStarts,
  keptSteps,
  kneltStances,
  stoodStarts,
  stoppedWalks,
  timedWalks,
} from './steps';
import { reachHands } from './reach';
import { walkOutOfFrame, type FrameExit } from './exits';
import {
  askedWhole,
  belowLinesOf,
  cheekLaid,
  placedInFrame,
  pulledBackFor,
  cameraMatchOf,
  steadyWalkAsked,
  pairGap,
  cameraTilt,
  frameShareOf,
  opensOnLastOf,
  frameSharesOf,
  thingSharesOf,
  figureShare,
  halfCrouched,
  claspHolder,
  claspedFromFrameOne,
  contactHeld,
  forearmPinned,
  offerKeptClear,
  armRiseOf,
  chestUp,
  eyelineSideOf,
  eyelinesOf,
  tightWide,
  headKeptDown,
  headOnlyLooks,
  headLowered,
  faceProfileAsked,
  leanedIn,
  leanedInBy,
  moveAmount,
  opensToCamera,
  lensRefused,
  profileAsked,
  railBelowFeet,
  nearHeadCut,
  nearHeadWhole,
  sameDepthAsked,
  sameSizeAsked,
  strideCheckers,
  fearFrozen,
  headTurners,
  frameExits,
  shoulderLookers,
  sizesAtMost,
  shotFraming,
  type CameraTilt,
} from './words';
import {
  BRIEF_BLOCKING_LIMITS,
  parseBriefBlocking,
  type BlockingCounts,
  type BriefBlocking,
  type BriefShotMark,
} from './blocking';
import { pieceLandmarkId, planBrief, shotCast } from './plan';
import {
  briefFrames,
  briefHash,
  castDigest,
  digest,
  elementDigest,
  readBriefRecord,
  setDigest,
  shotCameraDigest,
  shotTextDigest,
  writeBriefRecord,
  type BriefRecord,
  type BriefRecordShot,
  type RecordPin,
} from './record';
import { SceneBriefSchema, briefProblems, type BriefChanges, type SceneBrief } from './schema';
import {
  KIND_WORD,
  UNIT_FACTS_PROP,
  afterOf,
  decodeHeld,
  failSlot,
  heldPropFacts,
  planUnitsOf,
  recordPinOf,
  reportRowOf,
  resolveUnits,
  unitWarnings,
  type PropPlanInfo,
  type FigurePlanInfo,
  type ResolvedUnits,
  type SetPlanInfo,
  type SlotUnit,
  type StageUnitRow,
  type UnitSource,
} from './units';

/*
 * stageBrief: a host's SceneBrief (schema.ts) staged in an empty project, in one transaction (one
 * undo step): the scene's frame rate and render size, the set, the cast as actors, the props, a
 * shot per brief shot (round(durationSec × fps) frames, at least one, in brief order from the scene's
 * first frame; a cut where a rider gets on or off a mount between two shots gets a pre-roll before
 * it, `preRollFrames` long, where the import animates the change; the host's ids kept as the shots'
 * external reference, source 'host', and as the actors' character ids), each
 * camera solved from its framing and fitted to its planned layout, the actors not cast in a shot
 * hidden in it, and the desk's checks run. plan.ts decides what the brief's words leave open; the
 * SceneBlocking import (desk/rideo/import.ts) is the staging engine. A record of the brief is kept
 * in the document (record.ts) for later updates (update.ts).
 *
 * A host's blocking (blocking.ts, `blocking`): the cast stands on its marks instead of the opening
 * marks planned from the layouts, per shot, and walks where it says; the cameras are solved and fitted
 * as without it. With `lineage`, the staging's lineage goes into the document's meta in the same
 * transaction (state.ts LINEAGE_KEY: a desk state of the document then replaces a local copy of
 * another staging instead of merging with it).
 *
 * Library pins (brief/units.ts): with `units`, the library units the desk holds, a pinned set unit is
 * placed as the scene's set before the import (its cameras are solved with the set there), a figure
 * as its cast member's actor and a prop unit as its element's prop; a pin whose unit is not held, or
 * cannot be used, is staged from the words (a warning says so) and recorded 'pending' or 'refused'.
 *
 * Pure core: no DOM, no Node API, so it runs in a web worker as well as on the server.
 */

/** A desk check of the staged scene, with the host's shot id when it concerns a shot. */
export interface BriefIssue {
  code: string;
  severity: DeskIssueSeverity;
  message: string;
  /** The host's shot id (null: the whole scene, or a shot not from the brief). */
  shotId: string | null;
}

/**
 * What staging (or updating) a brief did:
 * - `sceneId`, `hash`: the brief now staged (briefRecord gives the same);
 * - `shots`: every shot of the brief, in brief order, with the desk's shot id, its frames and camera;
 * - `cast`: every cast member staged, with its actor object, name, kind and why that kind;
 * - `props`: every element staged as a prop, with its object and the cast member holding it;
 * - `changes`: how the brief differed from the one staged before (updateFromBrief; null otherwise);
 * - `solved`: the host shots whose cameras were solved by this call;
 * - `units`: per library pin of the brief, whether the scene holds it;
 * - `blocking`: what a host's blocking gave the staging (absent without one);
 * - `lineage`: the lineage written into the document (absent when none was asked for);
 * - `warnings`: what the desk read differently from the brief, or could not stage as it says;
 * - `issues`: the desk's checks of the brief's shots after staging.
 */
export interface StageBriefReport {
  sceneId: string;
  hash: string;
  shots: { shotId: string; deskShotId: string; frames: number; camera: string | null }[];
  cast: { castId: string; object: string; name: string; kind: ActorKind; reason: string }[];
  props: { elementId: string; object: string; heldBy: string | null }[];
  changes: BriefChanges | null;
  solved: string[];
  /**
   * The brief's library pins, one row per slot it pins (the set, a cast member staged, a prop or
   * 'other' element): whether the scene holds the pinned version ('unit') or not ('words', with why).
   * [] for a brief without pins.
   */
  units: StageUnitRow[];
  /**
   * What a host's blocking gave the staging: opening marks, shots with marks, the marks in them and
   * the walks among those (blocking.ts blockingCounts). Absent without a blocking.
   */
  blocking?: BlockingCounts;
  /** The lineage written into the document with the staging (absent when none was asked for). */
  lineage?: string;
  warnings: string[];
  issues: BriefIssue[];
}

/** Options of staging a brief. */
export interface StageBriefOptions {
  /** The gap before a cut where marks jump (see stageBrief). */
  preRollFrames?: number;
  /** The library units the desk holds (brief/units.ts unitSourceOf); without it every pin is staged from the words. */
  units?: UnitSource;
  /**
   * A host's blocking of the brief (blocking.ts BriefBlockingSchema, checked against the brief:
   * INVALID_PARAMS naming its first problems); undefined or null: none.
   */
  blocking?: unknown;
  /** The lineage to write into the document's meta with the staging (state.ts newLineage); none when absent. */
  lineage?: string;
  /**
   * false: a host's walks in shots whose words stand their camera where another's stands staged as blocked, not ended
   * inside that camera's frame (framedWalks' own staging aside, which sees where those cameras stand).
   */
  frameWalks?: boolean;
}

/** A brief validated by SceneBriefSchema, or INVALID_PARAMS naming its first problems. */
export function parseBrief(raw: unknown): SceneBrief {
  const r = SceneBriefSchema.safeParse(raw);
  if (!r.success) throw new OperatorError(`invalid brief: ${briefProblems(r.error)}`, 'INVALID_PARAMS');
  return r.data;
}

/**
 * The operator context brief staging runs the solver in: `ctx`'s document, state and origin, with
 * its reports kept in `warnings` (the solver warns of shots whose camera widens or loses its plan).
 */
export function briefContext(ctx: OperatorContext, warnings: string[]): OperatorContext {
  return {
    ...ctx,
    report: (level, message) => {
      if (level !== 'INFO') warnings.push(message);
    },
  };
}

/** A context for `doc` alone (the functions' callers have no operator context: a worker, a tool). */
export function docContext(doc: SceneDoc): OperatorContext {
  return { doc, state: createEditorState(), origin: doc.origin, source: 'api', report: () => {} };
}

/** The shots of `doc` staged from the scene `sceneId` (source 'host'), by host shot id. */
export function hostShots(doc: SceneDoc, sceneId: string): Map<string, ShotData> {
  const out = new Map<string, ShotData>();
  for (const s of getShots(doc))
    if (
      s.external?.source === 'host' &&
      s.external.clip === sceneId &&
      s.external.shot &&
      !out.has(s.external.shot)
    )
      out.set(s.external.shot, s);
  return out;
}

/** A role's objects staged from scene `sceneId` (`desk_role`, `rideo_clip`), by key (the first of each key). */
export function stagedBy(
  doc: SceneDoc,
  role: string,
  sceneId: string,
  key: (o: ObjectData) => unknown,
): Map<string, ObjectData> {
  const out = new Map<string, ObjectData>();
  for (const o of doc.listObjects()) {
    if (o.custom_props?.[DESK_PROPS.role] !== role || o.custom_props?.[RIDEO_PROPS.clip] !== sceneId)
      continue;
    const k = key(o);
    if (typeof k === 'string' && k && !out.has(k)) out.set(k, o);
  }
  return out;
}

/** The actors staged from `sceneId`, by cast id. */
export const stagedActors = (doc: SceneDoc, sceneId: string): Map<string, ObjectData> =>
  new Map(
    [...stagedBy(doc, 'actor', sceneId, (o) => o.custom_props?.[DESK_PROPS.characterId])].filter(([, o]) =>
      isActor(doc, o.id),
    ),
  );

/** The issues of `issues` with the host's shot ids. */
export function briefIssues(issues: readonly DeskIssue[], hostOf: ReadonlyMap<string, string>): BriefIssue[] {
  return issues.map((i) => ({
    code: i.code,
    severity: i.severity,
    message: i.message,
    shotId: i.shot ? (hostOf.get(i.shot) ?? null) : null,
  }));
}

/**
 * The record of brief `b` staged with the desk shots `desk` (by host shot id), the cast's kinds and
 * the names the desk gave their actors (`actorName`: what an actor renamed in the desk is told from),
 * the held elements' holders and the set as planned. `notes`: the digest to keep for shots whose notes
 * were edited in the desk (the staged notes' digest, so that a later update still keeps them).
 * `removed`: the recorded shots that were removed in the desk and stay removed (an update keeps them
 * in the record, with the brief's values, so that only a later change of the brief stages them
 * again). A shot's frames are the brief's (its duration at the brief's frame rate), whatever length
 * the desk gave it.
 */
/** The share of the frame's height shot `s`'s words give its figures (words.ts figureShare), for its record. */
function figureShareOf(b: SceneBrief, s: SceneBrief['shots'][number]): { figureShare?: number } {
  const share = figureShare(
    s.description,
    b.cast.map((c) => c.name),
  );
  return share === null ? {} : { figureShare: share };
}

/**
 * Where shot `s`'s words put its cast across the frame (words.ts frameSharesOf: its description and its action), for
 * its record; {} for none.
 */
function sharesOf(
  b: SceneBrief,
  s: SceneBrief['shots'][number],
): { shares?: Record<string, { start: number | null; end: number | null }> } {
  const names = b.cast.map((c) => c.name);
  const out: Record<string, { start: number | null; end: number | null }> = {};
  for (const c of b.cast) {
    if (!shotCast(s).includes(c.id)) continue;
    // its description and its action (where a walk ends: "settling at the right third"), alone in the shot its
    // sentences that name nobody too
    const r = frameSharesOf(
      c.name,
      `${s.description}\n${s.action}`,
      names.filter((x) => x !== c.name),
      shotCast(s).length === 1,
    );
    if (r.start !== null || r.end !== null) out[c.id] = r;
  }
  return Object.keys(out).length ? { shares: out } : {};
}

/** Who of shot `s`'s cast its words keep at most a share of another's height (words.ts sizesAtMost), by cast id. */
function sizesAtMostOf(
  b: SceneBrief,
  s: SceneBrief['shots'][number],
): { sizesAtMost?: { who: string; of: string; share: number }[] } {
  const cast = b.cast.filter((c) => shotCast(s).includes(c.id));
  const idOf = (name: string) => cast.find((c) => c.name === name)!.id;
  const out = sizesAtMost(
    s.description,
    s.action,
    cast.map((c) => c.name),
  ).map((x) => ({ who: idOf(x.who), of: idOf(x.of), share: x.share }));
  return out.length ? { sizesAtMost: out } : {};
}

/** The widths of air shot `s`'s words keep between two of its cast (words.ts pairGap), as the record keeps them. */
function gapOf(s: SceneBrief['shots'][number]): { gap?: { unit: 'body' | 'head'; count: number } } {
  const gap = pairGap(s.description, s.action);
  return gap ? { gap } : {};
}

/** The brief's shot whose camera shot `s`'s words stand its own at (words.ts cameraMatchOf), as the record keeps it. */
function matchOf(b: SceneBrief, s: SceneBrief['shots'][number]): { match?: string } {
  const n = cameraMatchOf(s.description);
  const other = n !== null ? b.shots[n - 1] : undefined;
  return other && other.id !== s.id ? { match: other.id } : {};
}

export function recordOf(
  b: SceneBrief,
  desk: ReadonlyMap<string, ShotData>,
  kinds: ReadonlyMap<string, { kind: ActorKind; actorName?: string }>,
  holders: ReadonlyMap<string, string>,
  plannedSet: unknown,
  notes: ReadonlyMap<string, string> = new Map(),
  removed: ReadonlyMap<string, BriefRecordShot> = new Map(),
  pins: RecordPins = {},
): BriefRecord {
  return {
    version: 1,
    sceneId: b.id,
    hash: briefHash(b),
    fps: b.fps,
    width: b.width,
    height: b.height,
    set: setDigest(plannedSet),
    ...(pins.set ? { setUnit: pins.set } : {}),
    shots: b.shots
      .filter((s) => desk.has(s.id) || removed.has(s.id))
      .map((s) => {
        const d = desk.get(s.id);
        const was = removed.get(s.id);
        return {
          id: s.id,
          desk: d?.id ?? was!.desk,
          index: s.index,
          durationSec: s.durationSec,
          frames: briefFrames(s.durationSec, b.fps),
          castIds: shotCast(s),
          elementIds: [...s.elementIds],
          text: shotTextDigest(s),
          notes: notes.get(s.id) ?? (d ? digest(d.notes) : was!.notes),
          camera: shotCameraDigest(s),
          lensMm: s.lensMm,
          move: s.move,
          ...sharesOf(b, s),
          ...figureShareOf(b, s),
          ...(steadyWalkAsked(s.description, s.action) ? { steady: true } : {}),
          ...(sameSizeAsked(s.description, s.action) ? { sameSize: true } : {}),
          ...sizesAtMostOf(b, s),
          ...matchOf(b, s),
          ...gapOf(s),
        };
      }),
    cast: b.cast.map((c) => {
      const actorName = kinds.get(c.id)?.actorName;
      return {
        id: c.id,
        name: c.name,
        kind: kinds.get(c.id)?.kind ?? null,
        heightM: c.heightM,
        ...(actorName === undefined ? {} : { actorName }),
        digest: castDigest(c),
        ...(pins.cast?.get(c.id) ? { unit: pins.cast.get(c.id) } : {}),
      };
    }),
    elements: b.elements.map((e) => ({
      id: e.id,
      kind: e.kind,
      name: e.name,
      holder: holders.get(e.id) ?? null,
      digest: elementDigest(e),
      ...(pins.elements?.get(e.id) ? { unit: pins.elements.get(e.id) } : {}),
    })),
  };
}

/** The pins a record keeps per slot (record.ts RecordPin). */
export interface RecordPins {
  set?: RecordPin;
  cast?: ReadonlyMap<string, RecordPin>;
  elements?: ReadonlyMap<string, RecordPin>;
}

/** The record pins of resolved slots (`done`: the slots whose place, update or replace was carried out). */
export function recordPinsOf(resolved: ResolvedUnits, done: ReadonlySet<string>): RecordPins {
  const pin = (s: SlotUnit | undefined) => (s ? recordPinOf(s, done.has(s.key)) : undefined);
  const cast = new Map<string, RecordPin>();
  for (const [cid, s] of resolved.cast) {
    const p = pin(s);
    if (p) cast.set(cid, p);
  }
  const elements = new Map<string, RecordPin>();
  for (const [eid, s] of resolved.elements) {
    const p = pin(s);
    if (p) elements.set(eid, p);
  }
  return { set: pin(resolved.set ?? undefined), cast, elements };
}

/** The members a brief stages (cast in a shot, or in a shot's planned layout), in brief order of first shot. */
export function stagedCast(brief: SceneBrief): Set<string> {
  const ids = new Set(brief.cast.map((c) => c.id));
  return new Set(brief.shots.flatMap((s) => shotCast(s)).filter((id) => ids.has(id)));
}

/**
 * Puts the set unit of slot `s` (placing, its unit decoded) in as the scene's set: the instance with
 * key 'set', its root an EMPTY at the origin stamped with desk_role 'set', the scene (desk_rideo_clip),
 * the ground's name and its planning facts. `remove`: what it takes the place of (the words' set, the
 * library set before), taken out in the same transaction once it is sure to go in (insertUnit's
 * `remove`): a set that does not go in throws and leaves them as they are. What the person put on
 * what goes (objects of their own below it, not its look: remove.ts oldLook) stays, hung from the
 * set's root where it is in the world (insertUnit's `keep`), and the warnings name it; those naming
 * `held.unnamed` (what a later step of the update may take out) wait in `held.later` (insertUnit's
 * `unnamed` and `later`). Returns the set's root and the warnings.
 */
export function insertSetUnit(
  doc: SceneDoc,
  sceneId: string,
  s: SlotUnit,
  remove: readonly string[] = [],
  held: { unnamed?: Iterable<string>; later?: LaterWarning[] } = {},
): { root: string; warnings: string[] } {
  const info = s.held!.info as SetPlanInfo;
  const keep = remove.flatMap((id) => (doc.has('objects', id) ? oldLook(doc, id).kept : []));
  const r = insertUnit(doc, s.payload!, {
    ...s.pin!,
    key: s.key,
    name: info.name,
    ...(remove.length ? { remove, keep } : {}),
    unnamed: held.unnamed,
    later: held.later,
    rootProps: {
      [DESK_PROPS.role]: 'set',
      [RIDEO_PROPS.clip]: sceneId,
      [RIDEO_PROPS.ground]: info.ground,
      [UNIT_FACTS_PROP]: JSON.stringify(info),
    },
  });
  return { root: r.root, warnings: r.warnings };
}

/**
 * Slot `s` (of a staging or an update) whose unit did not go in: it keeps what it has, staged from
 * the words, with why (failSlot), and is no longer done. Returns the warning naming why (a slot
 * the brief pins nothing in, whose instance was to go, says that it stays until the next update).
 */
export function slotFailed(s: SlotUnit, err: unknown, done: Set<string>): string[] {
  failSlot(s, err);
  done.delete(s.key);
  const said = unitWarnings({ set: null, cast: new Map(), elements: new Map(), all: [s] });
  if (said.length || s.pin) return said;
  const whose = s.name === 'the set' ? 'The set' : s.name;
  return [
    `${whose}'s library ${KIND_WORD[s.kind]} could not be taken out this time (${s.problem!.message}): it stays until the next update`,
  ];
}

/** The import's figure for slot `s` when it places one (its unit decoded), else undefined. */
export function figureHook(s: SlotUnit | undefined): StagedFigure | undefined {
  if (
    !s ||
    !s.payload ||
    !s.held ||
    (s.action !== 'place' && s.action !== 'replace' && s.action !== 'update')
  )
    return undefined;
  const f = (s.held.info as FigurePlanInfo).figure;
  return {
    key: s.key,
    pin: s.pin!,
    unit: s.payload,
    kind: f.kind as StagedFigure['kind'],
    heightM: f.heightM,
    color: f.color,
  };
}

/**
 * The height of the cast member of slot `s` when the slot pins a figure (placed or not): the brief's
 * heightM, which a host gives as the figure's own (the desk's height of its kind: an animal's
 * withers), so that the mannequin standing in for a figure not placed has the figure's rig and
 * height (the figure's arrival is a look swap). Undefined without a figure pin or a height.
 */
export function pinnedFigureHeight(brief: SceneBrief, s: SlotUnit | undefined): number | undefined {
  if (!s?.pin || !('castId' in s.slot)) return undefined;
  const id = s.slot.castId;
  const h = brief.cast.find((c) => c.id === id)?.heightM;
  return h !== null && h !== undefined && h > 0 ? h : undefined;
}

/**
 * The import's prop unit for slot `s`: the unit to place, update or replace (decoded), or the slot's
 * instance kept as it is (only placed again: a version not held, or one made local); undefined for
 * the words' prop.
 */
export function propHook(
  doc: SceneDoc,
  s: SlotUnit | undefined,
  root: string | null,
): StagedProp | undefined {
  if (!s) return undefined;
  if (s.payload && s.held && (s.action === 'place' || s.action === 'update' || s.action === 'replace')) {
    const info = s.held.info as PropPlanInfo;
    return { key: s.key, pin: s.pin!, unit: s.payload, base: info.base, facts: JSON.stringify(info) };
  }
  const a = afterOf(s);
  if (!a || a.from === 'held' || !root) return undefined;
  const facts = heldPropFacts(doc, root);
  const z = doc.getObject(root)?.location[2] ?? 0;
  return { key: s.key, pin: a.pin, unit: null, base: facts ? facts.base : -z, facts: null };
}

/** The longest pre-roll a staging puts before a cut: the SceneBlocking import's limit (rideo/schema.ts preRollFrames). */
export const MAX_BRIEF_PRE_ROLL = 1000;

/**
 * Stages brief `raw` in `ctx.doc` inside the caller's transaction (desk.stage_brief's execute; see
 * stageBrief). INVALID_PARAMS for a brief that does not validate, or a document already staged
 * from a brief or holding shots.
 */
export function stageBriefIn(
  ctx: OperatorContext,
  raw: unknown,
  opts: StageBriefOptions = {},
): StageBriefReport {
  const brief = parseBrief(raw);
  // a host's trips its words hold to the end kept on their feet and those its words brace on a tree or a piece faced to
  // it (held.ts), those its words kneel kneeling (steps.ts), before its gestures carried on lowered from
  // the shot before are kept so (steps.ts), its two who face each other opened to the audience (open.ts), as its turns
  // its words make three-quarters are and the one an over-the-shoulder looks at who sits there, its talk with the
  // hands its words keep down left out (hands.ts), the looks its words aim at another of the cast kept on that one
  // (eyes.ts), its walks its words keep to a step kept to one, those its words open standing set off from a stand,
  // those they time arriving then, and its walks that arrive stood there (steps.ts)
  const parsed =
    opts.blocking === undefined || opts.blocking === null
      ? null
      : carriedStances(
          continuedStarts(
            kneltStances(
              bracedTrips(
                heldTrips(
                  halfCrouches(
                    heldContacts(claspedStarts(parseBriefBlocking(opts.blocking, brief), brief), brief),
                    brief,
                  ),
                  brief,
                ),
                brief,
              ),
              brief,
            ),
            brief,
          ),
          brief,
        );
  const opening = parsed
    ? seatedOverShoulder(threeQuarterBeats(openPairs(parsed, brief), brief), brief)
    : null;
  const settled = opening
    ? turnedHeads(
        frozenStances(
          checkedStrides(
            stoppedWalks(
              timedWalks(
                stoodStarts(keptSteps(eyelinesKept(quietHands(opening, brief), brief), brief), brief),
                brief,
              ),
            ),
            brief,
          ),
          brief,
        ),
        brief,
      )
    : null;
  // and its walks in still shots whose words stand their camera where another's stands ended inside that camera's
  // frame, and those in still shots that would end one of the cast behind another in the picture ended clear of them:
  // the brief staged aside first, with them as blocked, to see where those cameras stand (framedWalks, clearedWalks)
  const aside =
    settled && opts.frameWalks !== false && (walksAtStations(settled, brief) || walksBeside(settled, brief))
      ? stagedAside(raw, opts)
      : null;
  const framed =
    aside && settled && walksAtStations(settled, brief) ? framedWalks(settled, brief, aside) : null;
  const cleared = aside && settled ? clearedWalks(framed?.blocking ?? settled, settled, brief, aside) : null;
  const ended = cleared ?? framed;
  const blocking = ended ? stoppedWalks(ended.blocking) : settled;
  // the pairs opened so: their looks at each other open too (beats.ts)
  const opened = parsed ? openedMarks(parsed, brief) : new Map<string, Set<string>>();
  const pre = opts.preRollFrames;
  if (pre !== undefined && !(Number.isInteger(pre) && pre >= 0 && pre <= MAX_BRIEF_PRE_ROLL))
    throw new OperatorError(
      `the pre-roll must be a whole number of frames from 0 to ${MAX_BRIEF_PRE_ROLL} (got ${pre})`,
      'INVALID_PARAMS',
    );
  const doc = ctx.doc;
  const staged = readBriefRecord(doc);
  if (staged)
    throw new OperatorError(
      staged.sceneId !== brief.id
        ? `the project is staged from scene '${staged.sceneId}', not '${brief.id}': stage this brief in another project`
        : blocking
          ? `the project is already staged from scene '${brief.id}': an update takes no blocking, so stage the blocking in a new project`
          : `the project is already staged from scene '${brief.id}': update it (updateFromBrief, desk.update_from_brief)`,
      'INVALID_PARAMS',
    );
  if (getShots(doc).length)
    throw new OperatorError(
      'the project already has shots: a brief is staged in an empty project (one without shots)',
      'INVALID_PARAMS',
    );
  // the library units: what is held of each pin, decoded for the slots that place them
  const source = opts.units ?? null;
  const castStaged = stagedCast(brief);
  const resolved = resolveUnits(doc, brief, null, source, {
    stageable: {
      cast: (cid) => castStaged.has(cid),
      element: (eid) => brief.elements.some((e) => e.id === eid && e.kind !== 'location'),
    },
  });
  decodeHeld(resolved, source);
  // a library set is the scene's set before the import, so that the cameras it solves see it; one
  // that does not go in is not used (the words' set is staged, the slot says why), the rest goes on
  const done = new Set<string>();
  const setWarnings: string[] = [];
  if (resolved.set?.action === 'place' && resolved.set.payload) {
    try {
      const placed = insertSetUnit(doc, brief.id, resolved.set);
      setWarnings.push(...placed.warnings.map((w) => `the library set: ${w}`));
      done.add(resolved.set.key);
    } catch (err) {
      failSlot(resolved.set, err);
    }
  }
  const plan = planBrief(brief, {
    preRollFrames: opts.preRollFrames,
    units: planUnitsOf(doc, resolved),
    ...(blocking ? { blocking } : {}),
  });
  const warnings = [
    ...plan.warnings,
    ...unitWarnings(resolved),
    ...setWarnings,
    ...(framed?.warnings ?? []),
    ...(cleared?.warnings ?? []),
  ];
  // a figure or prop that does not go in is staged from the words, its slot saying why (the others
  // and the shots stage as planned)
  const failed: string[] = [];
  // the cameras solved as any import's, but turned to see past a set piece that blocks one; and, for a
  // host's blocking (its previz), composed: heads and arms held out whole in the frame
  const solveWith: typeof solveShotCameras = (c, ids, so) =>
    solveShotCameras(c, ids, {
      ...so,
      clear_view: true,
      compose: !!blocking,
      // a host's hug is filmed from its side, the audience's: the hugger whole against what it hugs; and a
      // profile its words ask for, from the same side
      ...(blocking
        ? hugsKept(
            hugsFromTheSide(c.doc, blocking, brief.id, brief.fps),
            profilesFromWords(c.doc, blocking, brief),
          )
        : {}),
      // a host's camera tilted as its words tilt it ("tilted down 15° so no sky band"), and framed as close as
      // they frame it ("Chest-up medium close")
      ...(blocking
        ? {
            tilt: tiltsFromWords(c.doc, brief),
            size: sizesFromWords(c.doc, brief),
            match: matchesFromWords(c.doc, brief),
            amount: amountsFromWords(c.doc, brief),
            level: levelsFromWords(c.doc, brief),
            feet: feetFromWords(c.doc, brief),
            near_whole: nearWholeFromWords(c.doc, brief),
            near_cut: nearCutFromWords(c.doc, brief),
            below: belowsFromWords(c.doc, brief),
            place: placesFromWords(c.doc, brief),
            shares: sharesFromWords(c.doc, brief),
          }
        : {}),
    });
  // a host's blocking: the import's solve is a first pass that reports nothing; the cameras are solved again
  // once the beats and contacts are keyed (below)
  let firstPass: { ids: string[]; so: Parameters<typeof solveShotCameras>[2] } | null = null;
  const solve: typeof solveShotCameras = (c, ids, so) => {
    if (!blocking) return solveWith(c, ids, so);
    firstPass = { ids: [...ids], so };
    return solveWith({ ...c, report: () => {} }, ids, so);
  };
  const r = importRideoBlocking(briefContext(ctx, warnings), plan.input, solve, {
    // marks and walks on the flat tops under them (a footbridge's deck): stand.ts standTop
    standOn: true,
    // a host's blocking: a wide shot frames the shot's elements too (the sign, the footbridge), the
    // place it establishes
    frameElements: !!blocking,
    // a host's wide shot frames the set pieces its words name too (the pine and the root of a trip)
    ...(blocking ? { frameAlso: (sid: string) => namedPieces(brief, blocking, sid) } : {}),
    // and a host's shot of any framing the props its words ask for whole ("the ENTIRE sign")
    ...(blocking ? { frameWhole: (sid: string) => wholeProps(brief, sid) } : {}),
    // a host's walk that arrives before its shot ends (and holds there)
    ...(blocking ? { arrive: (cid: string, sid: string) => blocking.shots[sid]?.[cid]?.arriveSec } : {}),
    ...(plan.units.set ? { marks: plan.marks } : {}),
    figure: (cid) => {
      const f = figureHook(resolved.cast.get(cid));
      if (f) done.add(f.key);
      return f;
    },
    figureHeight: (cid) => pinnedFigureHeight(brief, resolved.cast.get(cid)),
    prop: (p) => {
      const u = p.elementId ? propHook(doc, resolved.elements.get(p.elementId), null) : undefined;
      if (u) done.add(u.key);
      return u;
    },
    failed: (key, err) => {
      const s = resolved.all.find((x) => x.key === key);
      if (s) failed.push(...slotFailed(s, err, done));
    },
    // a host blocking's marks may name any of the desk's poses (its JSON carries the nearest of rideo's)
    ...(plan.poses ? { pose: (cid: string, sid: string) => plan.poses!.get(sid)?.get(cid) } : {}),
  });
  warnings.push(...failed, ...r.warnings);
  // a host's beats: the moments of its shots, over the marks the import keyed (beats.ts)
  if (blocking)
    warnings.push(
      ...applyBeats(doc, blocking, r, {
        // the shots whose words lower the head: a look at a thing bows it (beats.ts lowLookPoint); and those that
        // keep it down through a look: one at the cast bows it too
        headDown: new Set(brief.shots.filter((s) => headLowered(s.description, s.action)).map((s) => s.id)),
        headKept: new Set(brief.shots.filter((s) => headKeptDown(s.description, s.action)).map((s) => s.id)),
        opened,
        openBy: new Map(brief.shots.map((s) => [s.id, openDegOf(s)])),
        // the shots whose words open the faces to the camera: a look given up looks ahead (beats.ts facedLookPoint)
        openFaces: new Set(
          brief.shots.filter((s) => opensToCamera(s.description, s.action)).map((s) => s.id),
        ),
        // the cheek the words lay on what one hugs (beats.ts cheekLookPoint)
        cheek: new Map(
          brief.shots.flatMap((s) => {
            const c = cheekLaid(s.description, s.action);
            return c ? [[s.id, c] as const] : [];
          }),
        ),
        // those the words turn the head of back over a shoulder, or keep the looks of to the head: a look behind them
        // goes over it (beats.ts)
        shoulderLooks: castOfWords(brief, shoulderLookers, headOnlyLooks),
      }),
    );
  // a host's marks out of the pieces they stand in, then its hugs touch what they hug, its trips land on what
  // they fall against, its sits rest on a seat and its legs stand clear of the set (contact.ts), and
  // the hands of its hugs and offered hands hold on (reach.ts); the hugs that hold nothing, for the record
  const emptyHugs: EmptyHug[] = [];
  const emptySits: EmptySit[] = [];
  if (blocking) {
    const risen: Risen[] = [];
    // the shots whose words lean a hug or a trip in (words.ts leanedIn)
    const leans = new Map(
      brief.shots.flatMap((s) => {
        const deg = leanedIn(s.description, s.action);
        return deg === null ? [] : [[s.id, deg] as const];
      }),
    );
    warnings.push(
      ...freeMarks(doc, blocking, r),
      ...closeHugs(doc, blocking, r, { lean: leans, empty: emptyHugs }),
      // and its trips, braced on what they fall against
      ...closeTrips(doc, blocking, r, { lean: leans }),
      ...closeSits(doc, blocking, r, risen, emptySits),
    );
    // a hand held out to one seated, stepped in to it once the seats are found, and one helped up kept from standing
    // into the helper (contact.ts)
    stepToSeated(doc, blocking, r);
    warnings.push(...keepRisenApart(doc, blocking, r, risen), ...freeLegs(doc, blocking, r));
    // a hand held out by one its shot's words lean in, leaned in from the feet before it reaches (contact.ts)
    const names = r.actors.map((a) => a.name);
    leanReaches(doc, blocking, r, (shotId, name) => {
      const s = brief.shots.find((x) => x.id === shotId);
      return s ? (leanedInBy(s.description, s.action, names).get(name) ?? null) : null;
    });
    warnings.push(
      ...reachHands(
        doc,
        blocking,
        r,
        new Set(brief.shots.filter((s) => forearmPinned(s.description, s.action)).map((s) => s.id)),
        armRises(brief),
        offersKeptClear(brief),
      ),
    );
  }
  // then its cameras solved again, seeing what the beats and contacts did (a sit, a trip, an arm held out, a
  // turn round, a hug's step to its trunk): solved before them, a camera framed where a body no longer was (the
  // hiking film's round 20: an over-the-shoulder aimed where Sammy stood hugging the pine, in a shot he sits down
  // in); and the shots checked again
  let issues = r.issues;
  const again = firstPass as { ids: string[]; so: Parameters<typeof solveShotCameras>[2] } | null;
  if (blocking && again) {
    solveWith(briefContext(ctx, warnings), again.ids, again.so);
    // a walk its words take out of the frame, ending inside its still camera's frame, gone on out of it (exits.ts)
    walkOutOfFrame(doc, exitsOf(doc, brief, r, again.ids), brief.fps);
    // with its cameras where they stand: the far one's look in an over-the-shoulder cheated off the lens, and the
    // looks in shots whose words open the faces to the camera turned toward it (beats.ts)
    cheatShoulderLooks(
      doc,
      getShots(doc).filter((s) => again.ids.includes(s.id)),
    );
    // the members of pairs opened to the audience whom the opening turned onto a lens to their side, turned back
    keepOpenedOffLens(
      doc,
      parsed!,
      opened,
      getShots(doc).filter((s) => again.ids.includes(s.id)),
      new Map(r.actors.map((a) => [a.character_id, a.id])),
    );
    // and those who stand where they are facing otherwise than their shot's plan, turned as it faces them (in profile
    // where the shot's words ask for one)
    const planned = faceThePlan(
      doc,
      parsed!,
      getShots(doc).filter((s) => again.ids.includes(s.id)),
      new Map(r.actors.map((a) => [a.character_id, a.id])),
      new Set(brief.shots.filter((s) => profileAsked(s.description, s.action)).map((s) => s.id)),
    );
    // the one an over-the-shoulder looks at, square to its lens, turned three-quarters to its planned side
    faceOverShoulder(
      doc,
      parsed!,
      getShots(doc).filter((s) => again.ids.includes(s.id)),
      new Map(r.actors.map((a) => [a.character_id, a.id])),
    );
    // and those its words turn three-quarters toward a side of the frame, turned so through their cameras, their
    // hands held on through the turn reached again from the bodies turned (reach.ts)
    const quartered = faceThreeQuarters(
      doc,
      parsed!,
      threeQuarterSides(brief),
      getShots(doc).filter((s) => again.ids.includes(s.id)),
      new Map(r.actors.map((a) => [a.character_id, a.id])),
    );
    // the hands of the desk's shots `ids` reached again from the bodies and looks as they now are (reach.ts)
    const reachAgain = (ids: readonly string[]) => {
      const redo = new Set(
        getShots(doc)
          .filter((s) => ids.includes(s.id))
          .map((s) => s.external?.shot),
      );
      if (redo.size)
        warnings.push(
          ...reachHands(
            doc,
            {
              ...blocking,
              shots: Object.fromEntries(Object.entries(blocking.shots).filter(([id]) => redo.has(id))),
            },
            r,
            new Set(brief.shots.filter((s) => forearmPinned(s.description, s.action)).map((s) => s.id)),
            armRises(brief),
            offersKeptClear(brief),
          ),
        );
    };
    // whether a desk shot's blocking holds out a reach (reach.ts aims one nobody takes at what it looks at)
    const reaching = (id: string) => {
      const shot = getShots(doc).find((s) => s.id === id)?.external?.shot;
      return Object.values(shot ? (blocking.shots[shot] ?? {}) : {}).some(
        (m) => m.pose === 'reach' || m.beats.some((x) => x.pose === 'reach'),
      );
    };
    // and those faceThePlan turned holding out a reach (beats.ts), reached again from the bodies turned
    reachAgain([...quartered, ...planned.filter(reaching)]);
    // a look its words send off a side of the frame at one the shot does not show, turned to that side
    sideEyelines(doc, sidedLooks(doc, brief, r, again.ids));
    // a look back over the shoulder at one nearly straight behind, or one the words keep over the shoulder, round
    // the shoulder its camera sees
    const byHost = hostShots(doc, brief.id);
    const actorOf = new Map(r.actors.map((a) => [a.character_id, a.id]));
    turnShoulderLooksToLens(
      doc,
      getShots(doc).filter((s) => again.ids.includes(s.id)),
      new Map(
        [...castOfWords(brief, shoulderLookers)].flatMap(([shotId, cast]) => {
          const shot = byHost.get(shotId);
          return shot
            ? [
                [
                  shot.id,
                  new Set([...cast].flatMap((c) => (actorOf.has(c) ? [actorOf.get(c)!] : []))),
                ] as const,
              ]
            : [];
        }),
      ),
    );
    const opens = new Set(
      brief.shots.filter((s) => opensToCamera(s.description, s.action)).map((s) => byHost.get(s.id)?.id),
    );
    openLooksToCamera(
      doc,
      getShots(doc).filter((s) => again.ids.includes(s.id) && opens.has(s.id)),
    );
    // a look at one the shot does not show in a shot whose words keep the faces off the lens, three-quarters off it,
    // and the reaches held out toward those looks reached again
    const offLens = new Set(
      brief.shots.filter((s) => lensRefused(s.description, s.action)).map((s) => byHost.get(s.id)?.id),
    );
    reachAgain(
      keepLooksOffLens(
        doc,
        getShots(doc).filter((s) => again.ids.includes(s.id) && offLens.has(s.id)),
      ).filter(reaching),
    );
    for (const s of getShots(doc)) if (again.ids.includes(s.id) && s.camera) recordMotionOf(doc, s.camera);
    issues = checkShots(doc, { shots: r.shots.map((s) => s.id) }).issues;
  }
  for (const s of plan.skipped) {
    const e = brief.elements.find((x) => x.id === s.id)!;
    warnings.push(`${e.name} ${s.why}`);
  }
  const desk = hostShots(doc, brief.id);
  // the names the import gave the actors ("Guard.001" beside another "Guard"): a later update renames
  // an actor that still has it, and keeps a name given in the desk
  const actors = stagedActors(doc, brief.id);
  const kinds = new Map(
    [...plan.cast].map(([cid, k]) => [cid, { kind: k.kind, actorName: actors.get(cid)?.name }]),
  );
  const record = recordOf(
    brief,
    desk,
    kinds,
    plan.holders,
    plan.set,
    new Map(),
    new Map(),
    recordPinsOf(resolved, done),
  );
  // the hugs its blocking closed on nothing (contact.ts closeHugs) and the sits it found no seat for (closeSits), for
  // the shot results to say so
  for (const shot of record.shots) {
    const empty = emptyHugs.filter((e) => e.shotId === shot.id).map(({ castId, near }) => ({ castId, near }));
    if (empty.length) shot.emptyHugs = empty;
    const seatless = emptySits
      .filter((e) => e.shotId === shot.id)
      .map(({ castId, at, near }) => ({ castId, at, near }));
    if (seatless.length) shot.emptySits = seatless;
  }
  writeBriefRecord(doc, record);
  if (opts.lineage) writeLineage(doc, opts.lineage);
  const propObjects = new Map(r.props.filter((p) => p.element_id).map((p) => [p.element_id!, p.id]));
  const objectOf = (s: SlotUnit): string | null =>
    'set' in s.slot
      ? setUnitRoot(doc)
      : 'castId' in s.slot
        ? (actors.get(s.slot.castId)?.id ?? null)
        : (propObjects.get(s.slot.elementId) ?? null);
  const units = resolved.all
    .filter((s) => s.stageable || s.pin)
    .map((s) => reportRowOf(s, objectOf(s), done.has(s.key)))
    .filter((x): x is StageUnitRow => x !== null);
  const hostOf = new Map([...desk].map(([host, s]) => [s.id, host]));
  return {
    sceneId: brief.id,
    hash: briefHash(brief),
    shots: brief.shots
      .filter((s) => desk.has(s.id))
      .map((s) => {
        const d = desk.get(s.id)!;
        return { shotId: s.id, deskShotId: d.id, frames: d.frame_end - d.frame_start + 1, camera: d.camera };
      }),
    cast: r.actors.map((a) => ({
      castId: a.character_id,
      object: a.id,
      name: a.name,
      kind: a.kind,
      reason: plan.cast.get(a.character_id)?.reason ?? a.reason,
    })),
    props: r.props
      .filter((p) => p.element_id)
      .map((p) => ({
        elementId: p.element_id!,
        object: p.id,
        heldBy: plan.holders.get(p.element_id!) ?? null,
      })),
    changes: null,
    solved: r.shots.filter((s) => s.camera_from === 'solved').map((s) => s.rideo_shot),
    units,
    ...(plan.blocking ? { blocking: plan.blocking } : {}),
    ...(opts.lineage ? { lineage: opts.lineage } : {}),
    warnings,
    issues: briefIssues(issues, hostOf),
  };
}

/** How short (m) a walk framedWalks ends inside a station's frame may be before it is left out, its walker standing. */
const FRAMED_WALK_LEAST_M = 0.15;
/** How far inside MATCH_HELD_X (of the half-width) framedWalks ends a walk whose words give no share where it ends. */
const FRAMED_INSIDE = 0.05;
/** How near (m) a later mark of its walker stands to where a walk framedWalks ends sooner ended, to stand where it ends. */
const FRAMED_SAME_MARK_M = 0.05;

/** Whether a brief's blocking walks anyone in a shot whose words stand its camera where another's stands. */
function walksAtStations(b: BriefBlocking, brief: SceneBrief): boolean {
  return brief.shots.some(
    (s) =>
      cameraMatchOf(s.description) !== null &&
      Object.values(b.shots[s.id] ?? {}).some((m) => m.toX !== null && m.toZ !== null),
  );
}

/**
 * Blocking `b` with the walks of `brief`'s still shots whose words stand their camera where another still shot's stands
 * (words.ts cameraMatchOf) ended inside that camera's frame, as `doc` (the brief staged aside with `b`) stands it: one
 * that starts inside MATCH_HELD_X of the frame's half-width and whose walker's chest, there at the shot's last frame,
 * stands further out ends, along its own path and at its own pace (arriving as much sooner, the beats at its arrival
 * with it: steps.ts arrivedAt), where its words or notes put it across the frame (words.ts frameSharesOf, its end share)
 * while that frame holds it there, else FRAMED_INSIDE inside
 * MATCH_HELD_X; shorter than FRAMED_WALK_LEAST_M, it is left out, its walker standing where it starts. Its walker's
 * marks in the shots after it that stood where it ended (within FRAMED_SAME_MARK_M) stand where it ends now, to the
 * first that walks off from there. With the warnings saying so. Else matchCameras turns that camera off where the other
 * looks, to hold the walker (the hiking film's round 51, C1·S7: "locked at the exact meadow-side position, height and
 * lens of S2 and S5", Sammy's two strides ending past S2's frame, turned 12° and still clipping him: "S7 does not pick
 * up where S5 ended, on a different camera", critical, as in rounds 43, 45 and 46; "Sammy clipped by the right border
 * at S7's end").
 */
function framedWalks(
  b: BriefBlocking,
  brief: SceneBrief,
  doc: SceneDoc,
): { blocking: BriefBlocking; warnings: string[] } {
  const byHost = hostShots(doc, brief.id);
  const actors = stagedActors(doc, brief.id);
  const matches = matchesFromWords(doc, brief);
  const desk = new Map(getShots(doc).map((s) => [s.id, s]));
  const scene = new DeskScene(doc);
  const still = (s: ShotData) => !s.move || s.move === 'locked_off';
  const shots: BriefBlocking['shots'] = { ...b.shots };
  const warnings: string[] = [];
  let changed = false;
  for (const [i, s] of brief.shots.entries()) {
    const ds = byHost.get(s.id);
    const ref = ds ? desk.get(matches[ds.id] ?? '') : undefined;
    if (!ds || !ref?.camera || !still(ds) || !still(ref)) continue;
    const view = scene.camera(ref.camera, ref.frame_start);
    if (!view || view.ortho) continue;
    for (const [castId, m] of Object.entries(shots[s.id] ?? {})) {
      if (m.toX === null || m.toZ === null) continue;
      const actor = actors.get(castId);
      const first = actor ? scene.subject(actor.id, ds.frame_start) : null;
      const last = actor ? scene.subject(actor.id, ds.frame_end) : null;
      if (!actor || !first || !last || first.hidden || last.hidden) continue;
      const x0 = projectPoint(view, first.chest).x;
      const x1 = projectPoint(view, last.chest).x;
      if (
        !Number.isFinite(x0) ||
        !Number.isFinite(x1) ||
        Math.abs(x0) > MATCH_HELD_X ||
        Math.abs(x1) <= MATCH_HELD_X
      )
        continue;
      // where its words (its notes too: "settles boots-planted at 0.82") end it across that frame while the frame holds
      // it there, else just inside
      const name = brief.cast.find((c) => c.id === castId)?.name ?? actor.name;
      const said = frameSharesOf(
        name,
        `${s.description}\n${s.action}`,
        brief.cast.map((c) => c.name).filter((n) => n !== name),
      ).end;
      const want =
        said !== null && Math.abs(2 * said - 1) <= MATCH_HELD_X
          ? 2 * said - 1
          : Math.sign(x1) * (MATCH_HELD_X - FRAMED_INSIDE);
      // the share of its path (its chest's, first to last) at which it shows there
      const across = (t: number) =>
        projectPoint(view, [
          first.chest[0] + (last.chest[0] - first.chest[0]) * t,
          first.chest[1] + (last.chest[1] - first.chest[1]) * t,
          first.chest[2] + (last.chest[2] - first.chest[2]) * t,
        ]).x;
      const way = Math.sign(x1 - x0);
      let [lo, hi] = [0, 1];
      if ((across(0) - want) * way >= 0) hi = 0;
      for (let k = 0; k < 40 && hi > lo; k++) {
        const mid = (lo + hi) / 2;
        if ((across(mid) - want) * way < 0) lo = mid;
        else hi = mid;
      }
      const far = Math.hypot(m.toX - m.x, m.toZ - m.z);
      const kept = lo * far >= FRAMED_WALK_LEAST_M;
      const { arriveSec: _arrive, ...rest } = m;
      const ended: BriefShotMark = kept
        ? {
            ...arrivedAt(m, Math.max(0.2, (m.arriveSec ?? s.durationSec) * lo), s.durationSec),
            toX: m.x + (m.toX - m.x) * lo,
            toZ: m.z + (m.toZ - m.z) * lo,
          }
        : {
            ...rest,
            toX: null,
            toZ: null,
            pose: m.pose === 'walk' || m.pose === 'run' ? 'stand' : m.pose,
            beats: m.beats.map((x) => (x.pose === 'walk' || x.pose === 'run' ? { ...x, pose: 'stand' } : x)),
          };
      shots[s.id] = { ...shots[s.id], [castId]: ended };
      changed = true;
      // the marks after it that stood where it ended, where it ends now
      const [nx, nz] = kept ? [ended.toX!, ended.toZ!] : [m.x, m.z];
      for (const later of brief.shots.slice(i + 1)) {
        const lm = shots[later.id]?.[castId];
        if (!lm) continue;
        if (Math.hypot(lm.x - m.toX, lm.z - m.toZ) > FRAMED_SAME_MARK_M) break;
        shots[later.id] = { ...shots[later.id], [castId]: { ...lm, x: nx, z: nz } };
        if (lm.toX !== null) break;
      }
      warnings.push(
        `Shot '${ds.name}': its words stand its camera where shot '${ref.name}''s stands, and ${name}'s walk left that frame: ${
          kept
            ? `ended at ${((want + 1) / 2).toFixed(2)} across it, ${(lo * far).toFixed(2)} m of its ${far.toFixed(2)}`
            : `left out, ${name} standing where it started`
        }`,
      );
    }
  }
  return { blocking: changed ? { ...b, shots } : b, warnings };
}

/** The gap (of the narrower figure's width across the frame) a walk clearedWalks ends sooner leaves by the other. */
const CLEARED_GAP_SHARE = 0.5;
/** Poses with which one walks up to another to meet it: clearedWalks leaves its walk be. */
const MEETING_POSES: ReadonlySet<string> = new Set(['hug', 'reach', 'offer_hand']);

/** Whether a brief's blocking walks anyone in a shot of two or more of its cast. */
function walksBeside(b: BriefBlocking, brief: SceneBrief): boolean {
  return brief.shots.some(
    (s) =>
      shotCast(s).length > 1 &&
      Object.values(b.shots[s.id] ?? {}).some((m) => m.toX !== null && m.toZ !== null),
  );
}

/**
 * Blocking `b` (`base` as `doc` stages it aside, its walks those of `b` or longer: framedWalks) with the walks of
 * `brief`'s still shots, not over a shoulder, that would end one of the cast behind another of it in their picture, or
 * in front of it (checks.ts figuresMerge: subjects_merged, one MERGE_DEPTH_M or more deeper, at the shot's last frame
 * through its camera, the two on one level and not in one place, OVERLAP_M), ended sooner along their own path and at
 * their own pace (arriving as much sooner: steps.ts arrivedAt) where CLEARED_GAP_SHARE of the narrower figure's width
 * still shows between them; shorter than FRAMED_WALK_LEAST_M, left out, its walker standing where it starts. Not one
 * that starts so (ending it sooner parts nothing), nor one that meets another (MEETING_POSES). Its walker's marks in
 * the shots after it that stood where it ended (within FRAMED_SAME_MARK_M) stand where it ends now, to the first that
 * walks off from there. With the warnings saying so. The hiking film's round 53, C1·S5: "settles boots-planted at
 * 0.58 — short of Rosie's screen position — with a visible band of grass between the silhouettes in every frame",
 * Sammy's walk on the near line ending in front of Rosie as the meadow station sees them, and C1·S7 opening there,
 * "exactly where S5 left him".
 */
function clearedWalks(
  b: BriefBlocking,
  base: BriefBlocking,
  brief: SceneBrief,
  doc: SceneDoc,
): { blocking: BriefBlocking; warnings: string[] } | null {
  const byHost = hostShots(doc, brief.id);
  const actors = stagedActors(doc, brief.id);
  const scene = new DeskScene(doc);
  const shots: BriefBlocking['shots'] = { ...b.shots };
  const warnings: string[] = [];
  let changed = false;
  for (const [i, s] of brief.shots.entries()) {
    const ds = byHost.get(s.id);
    if (!ds?.camera || (ds.move && ds.move !== 'locked_off') || ds.framing === 'over_shoulder') continue;
    const view = scene.camera(ds.camera, ds.frame_end);
    if (!view || view.ortho) continue;
    for (const [castId, m] of Object.entries(shots[s.id] ?? {})) {
      const m0 = base.shots[s.id]?.[castId];
      if (m.toX === null || m.toZ === null || !m0 || m0.toX === null || m0.toZ === null) continue;
      if ([m.pose, ...m.beats.map((x) => x.pose)].some((p) => !!p && MEETING_POSES.has(p))) continue;
      const actor = actors.get(castId);
      const first = actor ? scene.subject(actor.id, ds.frame_start) : null;
      const last = actor ? scene.subject(actor.id, ds.frame_end) : null;
      if (!actor || !first || !last || first.hidden || last.hidden) continue;
      const full = Math.hypot(m0.toX - m0.x, m0.toZ - m0.z);
      if (full < FRAMED_WALK_LEAST_M) continue;
      // as far along its walk as it goes now (framedWalks may have ended it sooner)
      const most = Math.min(1, Math.hypot(m.toX - m.x, m.toZ - m.z) / full);
      // the others it would end behind or in front of: on its level, in the picture, not in one place with it
      const others = ds.subjects
        .filter((id) => id !== actor.id && scene.isActor(id))
        .map((id) => scene.subject(id, ds.frame_end))
        .filter(
          (x): x is NonNullable<typeof x> => !!x && !x.hidden && Math.abs(x.feet[2] - last.feet[2]) < 0.5,
        )
        .map((x) => ({ x, box: figureBox(view, x) }))
        .filter((o) => !!o.box);
      if (!others.length) continue;
      const lerp = (p: Readonly<Vec3>, q: Readonly<Vec3>, t: number): Vec3 => [
        p[0] + (q[0] - p[0]) * t,
        p[1] + (q[1] - p[1]) * t,
        p[2] + (q[2] - p[2]) * t,
      ];
      // its figure ended `t` along its walk (its chest's path, first to last), and whom it merges with there
      const merged = (t: number, gap?: number) => {
        const feet = lerp(first.feet, last.feet, t);
        const box = figureBox(view, {
          chest: lerp(first.chest, last.chest, t),
          head: lerp(first.head, last.head, t),
          feet,
          height: last.height,
        });
        return box
          ? others.find(
              (o) =>
                Math.hypot(o.x.feet[0] - feet[0], o.x.feet[1] - feet[1]) >= OVERLAP_M &&
                figuresMerge(box, o.box!, { gap, behind: true }),
            )
          : undefined;
      };
      const by = merged(most);
      if (!by || merged(0, CLEARED_GAP_SHARE)) continue;
      let [lo, hi] = [0, most];
      for (let k = 0; k < 40; k++) {
        const mid = (lo + hi) / 2;
        if (merged(mid, CLEARED_GAP_SHARE)) hi = mid;
        else lo = mid;
      }
      const kept = lo * full >= FRAMED_WALK_LEAST_M;
      const { arriveSec: _arrive, ...rest } = m;
      const ended: BriefShotMark = kept
        ? {
            ...arrivedAt(m, Math.max(0.2, (m0.arriveSec ?? s.durationSec) * lo), s.durationSec),
            toX: m0.x + (m0.toX - m0.x) * lo,
            toZ: m0.z + (m0.toZ - m0.z) * lo,
          }
        : {
            ...rest,
            toX: null,
            toZ: null,
            pose: m.pose === 'walk' || m.pose === 'run' ? 'stand' : m.pose,
            beats: m.beats.map((x) => (x.pose === 'walk' || x.pose === 'run' ? { ...x, pose: 'stand' } : x)),
          };
      shots[s.id] = { ...shots[s.id], [castId]: ended };
      changed = true;
      // the marks after it that stood where it ended, where it ends now
      const [nx, nz] = kept ? [ended.toX!, ended.toZ!] : [m.x, m.z];
      for (const later of brief.shots.slice(i + 1)) {
        const lm = shots[later.id]?.[castId];
        if (!lm) continue;
        if (Math.hypot(lm.x - m.toX, lm.z - m.toZ) > FRAMED_SAME_MARK_M) break;
        shots[later.id] = { ...shots[later.id], [castId]: { ...lm, x: nx, z: nz } };
        if (lm.toX !== null) break;
      }
      const name = brief.cast.find((c) => c.id === castId)?.name ?? actor.name;
      const other = scene.name(by.x.id);
      const where = by.box!.c.depth > (figureBox(view, last)?.c.depth ?? 0) ? 'in front of' : 'behind';
      warnings.push(
        `Shot '${ds.name}': ${name}'s walk ended ${where} ${other} in its picture: ${
          kept
            ? `ended clear of ${other}, ${(lo * full).toFixed(2)} m of its ${full.toFixed(2)}`
            : `left out, ${name} standing where it started`
        }`,
      );
    }
  }
  return changed ? { blocking: { ...b, shots }, warnings } : null;
}

/** `raw` staged with `opts` in a document of its own, its walks at stations as blocked (framedWalks reads it). */
function stagedAside(raw: unknown, opts: StageBriefOptions): SceneDoc {
  const aside = SceneDoc.create({ empty: true });
  aside.transact(() =>
    stageBriefIn(docContext(aside), raw, { ...opts, frameWalks: false, lineage: undefined }),
  );
  return aside;
}

/**
 * Stages a host's SceneBrief in an empty project, in one transaction (one undo step): see the module
 * comment. `preRollFrames` (0 to MAX_BRIEF_PRE_ROLL, default 12): the gap the SceneBlocking import
 * puts before a cut where marks jump: in a brief, where a rider gets on or off a mount between two
 * shots (its shots' words say who rides whom), and with a host's blocking where its marks jump.
 * `units`: the library units the desk holds for the brief's pins (see the module comment; without it
 * pins are staged from the words). `blocking`: a host's blocking (blocking.ts). `lineage`: written
 * into the document's meta with the staging. Throws an OperatorError (INVALID_PARAMS) for a brief or
 * blocking that does not validate, a pre-roll out of range, or a project that has shots or is staged
 * from a brief already (updateFromBrief updates that; it takes no blocking). Runs in a web worker:
 * no DOM, no Node API.
 */
export function stageBrief(doc: SceneDoc, brief: SceneBrief, opts: StageBriefOptions = {}): StageBriefReport {
  return doc.transact(() => stageBriefIn(docContext(doc), brief, opts));
}

/**
 * Words standing the camera on a side of the set, anywhere in a shot's words: "from the fern-bank side", "fern-bank
 * side,", "on the meadow side" (not "both sides of the trail").
 */
const CAMERA_SIDE = /\b(?:(?:from|on|at)\s+)?(?:the\s+)?[a-z]+(?:[- ][a-z]+)?[- ]side\b/gi;

/**
 * A shot description without where it stands the camera: what follows "from" in its first clause ("Wide at panda eye
 * height from the fern bank, uphill frame right" stands the camera on the fern bank: the bank is not what the wide
 * frames; the hiking film's round 18 framed it too, an extreme wide where the trip was a few pixels), and a side of
 * the set it films from (CAMERA_SIDE; round 66's C2·S7, "tracking follow from the fern-bank side but swung 40° further
 * up-trail", framed the bank with the pair, the follow carrying the camera two thirds as far as they walked and the
 * pair a fifth of the frame high: "Closing pair tiny, at the right edge, and not level").
 */
function withoutCameraPlace(description: string): string {
  const end = description.search(/[,.;:]/);
  const first = end < 0 ? description : description.slice(0, end);
  const from = first.search(/\bfrom\b/i);
  return (from < 0 ? description : description.slice(0, from) + description.slice(first.length)).replace(
    CAMERA_SIDE,
    ' ',
  );
}

/**
 * The landmark ids (`p:<id>`) of a host's set pieces that shot `shotId` names in its words (its
 * description and its action): every word of a piece's label, but numbers, is one of a sentence of the shot's
 * ("a tall pine" names the piece "tall pine"), but for where its first clause stands the camera
 * (withoutCameraPlace). Words scattered over sentences name nothing (the hiking film's round 46, C2·S1: "Tight
 * wide at panda eye height, uphill frame right. Hero pine frame right with a thick root" named the 5.5 m "uphill
 * pine" behind the pair, framed whole: "a very wide frame … the 'hero pine' reads as one more thin pole").
 */
function namedPieces(brief: SceneBrief, blocking: BriefBlocking, shotId: string): string[] {
  const shot = brief.shots.find((s) => s.id === shotId);
  // none where the words size the figures in the frame: a tree's crown pulled the camera back (sizesFromWords)
  if (!shot || (shot.framing && wordsSize(brief, shot, shot.framing) !== null)) return [];
  // the words of each of its sentences (a stop before a digit is a decimal's: "at 0.45")
  const sentences = `${withoutCameraPlace(shot.description)}\n${shot.action}`
    .toLowerCase()
    .split(/(?:[.;:!?](?!\d))+|\n+/)
    .map((x) => new Set(x.match(/[a-z]+/g) ?? []));
  return blocking.pieces
    .filter((p) => {
      const label = p.label.toLowerCase().match(/[a-z]+/g) ?? [];
      return label.length > 0 && sentences.some((words) => label.every((w) => words.has(w)));
    })
    .map((p) => pieceLandmarkId(p.id));
}

/** Framings whose words placing a prop at a side of the frame frame it whole: the whole figure, or wider. */
const PLACED_FRAMINGS: ReadonlySet<string> = new Set(['full', 'wide', 'extreme_wide']);

/**
 * The elements of shot `shotId` of `brief` whose words ask for them whole (words.ts askedWhole), or a part of them
 * (THING_KIN: "the whole plank inside frame", a sign's; the hiking film's round 53, C1·S1: "sign centred at 0.50 with
 * the whole plank inside frame and at least a full head height of sky above the post top", the plank cut by the top
 * border, "No sky headroom above the sign in the establish"), or, in a shot framed whole figure or wider
 * (PLACED_FRAMINGS), place them at a side of the frame (words.ts placedInFrame), or pull its camera back so they, or a
 * part of them, stand at a side of the frame (words.ts pulledBackFor: a medium too, the hiking film's rounds 68 and
 * 69, C1·S6, "S6 has no sign in frame"): props it frames.
 */
function wholeProps(brief: SceneBrief, shotId: string): string[] {
  const shot = brief.shots.find((s) => s.id === shotId);
  if (!shot) return [];
  const placed = PLACED_FRAMINGS.has(shotFraming(shot.framing, shot.description, shot.action));
  // the parts a thing's head noun answers to ("Wooden Trail Sign": a sign, its post, shaft and plank)
  const parts = (name: string) => {
    const head = (name.toLowerCase().match(/[a-z]+/g) ?? []).pop() ?? '';
    return Object.entries(THING_KIN)
      .filter(([, kin]) => kin.includes(head))
      .map(([part]) => part);
  };
  return brief.elements
    .filter(
      (e) =>
        shot.elementIds.includes(e.id) &&
        (askedWhole(e.name, shot.description, shot.action) ||
          parts(e.name).some((part) => askedWhole(part, shot.description, shot.action)) ||
          (placed && placedInFrame(e.name, shot.description, shot.action)) ||
          [e.name, ...parts(e.name)].some((part) => pulledBackFor(part, shot.description, shot.action))),
    )
    .map((e) => e.id);
}

/**
 * Blocking `b` with the crouches of the shots of `brief` whose words make them half ones (words.ts halfCrouched) posed
 * `half_crouch` (poses.ts): their marks' and their beats'. Before the stances are carried over the cuts (steps.ts
 * carriedStances), so a half-crouch carried into the next shot stays one.
 */
function halfCrouches(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const half = new Set(brief.shots.filter((s) => halfCrouched(s.description, s.action)).map((s) => s.id));
  if (!half.size) return b;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots)) {
    if (!half.has(shotId)) {
      shots[shotId] = marks;
      continue;
    }
    shots[shotId] = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => [
        id,
        {
          ...m,
          pose: m.pose === 'crouch' ? 'half_crouch' : m.pose,
          beats: m.beats.map((x) => (x.pose === 'crouch' ? { ...x, pose: 'half_crouch' as const } : x)),
        },
      ]),
    );
  }
  return { ...b, shots };
}

/** The gestures a contact is held with: an offered hand, a reach for it (heldContacts). */
const CONTACT_GESTURES: ReadonlySet<string> = new Set(['offer_hand', 'reach']);

/**
 * Blocking `b` with the clasps the words of `brief`'s shots join from their first frame (words.ts claspedFromFrameOne)
 * there: in a shot of two of the cast, neither walking, each that offers a hand or reaches for one later
 * (CONTACT_GESTURES, a beat's) does so from the first moment, over the stance it stands in there (on a beat there of
 * no pose of its own, else in that beat's stead, its stance the mark's); where neither does, the one holding the clasp
 * (words.ts claspHolder, else the first of them its words name) offers its hand from then, which the other takes
 * (reach.ts). The hiking film's round 69, C2·S5: "Frame one: paws already clasped in clear air between their chests",
 * blocked kneeling and seated with no hand held out, "The clasp of paws never happens"; C2·S6, "Frame one identical to
 * C2·S5 last: … his left paw closed in her right paw", the hands offered and reached for 1.8 s in.
 */
function claspedStarts(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const names = new Map(brief.cast.map((c) => [c.id, c.name]));
  let changed = false;
  const shots: BriefBlocking['shots'] = { ...b.shots };
  for (const s of brief.shots) {
    const marks = b.shots[s.id];
    if (!marks || !claspedFromFrameOne(s.description, s.action)) continue;
    const pair = Object.keys(marks).filter((id) => names.has(id));
    if (pair.length !== 2 || pair.some((id) => marks[id]!.toX !== null && marks[id]!.toZ !== null)) continue;
    // the gesture each holds the clasp with: its own, else the holder's offered hand
    const gestureOf = (m: BriefShotMark) =>
      CONTACT_GESTURES.has(m.pose)
        ? m.pose
        : [...m.beats].sort((x, y) => x.atSec - y.atSec).find((x) => x.pose && CONTACT_GESTURES.has(x.pose))
            ?.pose;
    const gestures = new Map(pair.map((id) => [id, gestureOf(marks[id]!)]));
    if (pair.every((id) => !gestures.get(id))) {
      const words = `${s.description}\n${s.action}`.toLowerCase();
      const held = claspHolder(
        s.description,
        s.action,
        pair.map((id) => names.get(id)!),
      );
      const named = (id: string) => {
        const at = words.indexOf(names.get(id)!.toLowerCase());
        return at < 0 ? Infinity : at;
      };
      const holder =
        pair.find((id) => names.get(id) === held) ?? [...pair].sort((x, y) => named(x) - named(y))[0]!;
      gestures.set(holder, 'offer_hand');
    }
    const out = { ...marks };
    for (const id of pair) {
      const m = marks[id]!;
      const pose = gestures.get(id);
      if (!pose || CONTACT_GESTURES.has(m.pose)) continue;
      const first = m.beats.findIndex((x) => x.atSec <= 1e-6);
      const at = first < 0 ? undefined : m.beats[first]!;
      if (at?.pose && CONTACT_GESTURES.has(at.pose)) continue;
      // the stance it holds the clasp from: the first beat's own, else the mark's (a gesture is layered over a stand)
      const stance = at?.pose && !isGesture('adult', at.pose) ? at.pose : m.pose;
      out[id] = {
        ...m,
        pose: (isGesture('adult', stance) ? 'stand' : stance) as BriefShotMark['pose'],
        beats:
          first < 0
            ? [{ atSec: 0, pose: pose as BriefShotMark['pose'] }, ...m.beats]
            : m.beats.map((x, j) => (j === first ? { ...x, pose: pose as BriefShotMark['pose'] } : x)),
      };
      shots[s.id] = out;
      changed = true;
    }
  }
  return changed ? { ...b, shots } : b;
}

/**
 * Blocking `b` with the contacts the words of `brief`'s shots hold to their end (words.ts contactHeld) held so: a mark
 * that offers a hand or reaches (CONTACT_GESTURES, its pose or a beat's) is not let go of it by a later beat that stands
 * it again in the stance it offered from: that beat keeps its turn and its look, not its pose, and goes where it has
 * neither (the hiking film's round 61, C2·S5: "Contact holds unchanged to the final beat", Rosie kneeling, her paw
 * offered from 0.4 s and let go by a kneel at 1 s, "The offered paw and the clasp never happen").
 */
function heldContacts(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const held = new Set(brief.shots.filter((s) => contactHeld(s.description, s.action)).map((s) => s.id));
  if (!held.size) return b;
  let changed = false;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots)) {
    if (!held.has(shotId)) {
      shots[shotId] = marks;
      continue;
    }
    shots[shotId] = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => {
        const beats = [...m.beats].sort((x, y) => x.atSec - y.atSec);
        // the stance it offers from (a gesture is layered over a stand when its mark is one), and when it offers
        let stance: string = CONTACT_GESTURES.has(m.pose) || isGesture('adult', m.pose) ? 'stand' : m.pose;
        let from: number | null = CONTACT_GESTURES.has(m.pose) ? 0 : null;
        for (const x of beats) {
          if (from !== null) break;
          if (x.pose && CONTACT_GESTURES.has(x.pose)) from = x.atSec;
          else if (x.pose && !isGesture('adult', x.pose)) stance = x.pose;
        }
        if (from === null) return [id, m];
        const after = from;
        const kept = beats.flatMap((x) => {
          if (x.atSec <= after || x.pose !== stance) return [x];
          changed = true;
          const { pose: _, ...rest } = x;
          return rest.facingDeg !== undefined || rest.faceTo !== undefined || rest.lookAt !== undefined
            ? [rest]
            : [];
        });
        return [id, { ...m, beats: kept }];
      }),
    );
  }
  return changed ? { ...b, shots } : b;
}

/** The stances a checked stride stands in for (checkedStrides). */
const CHECKED_STANCES: ReadonlySet<string> = new Set(['stand', 'idle']);

/**
 * Blocking `b` with those whose shot's words check their stride (words.ts strideCheckers) standing in a `check`
 * (poses.ts: the front boot ahead and light, the weight back on the rear one): a mark that stands (stand, idle), or is
 * posed to walk and goes nowhere (a stride held: the hiking film's round 67, C2·S1, "still in a walking pose, not
 * weight-back with the front boot lifted"), and its beats that stand it; one who walks, the beats that stand it from
 * its arrival on (steps.ts stoppedWalks stands a walk beat there), else one at its arrival (the hiking film's rounds 53 and 55, C2·S1: "Rosie checks her stride … rear boot
 * weighted, front boot lifted, weight back … never feet together", stood with her boots together, "a dead stand").
 */
function checkedStrides(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const names = new Map(brief.cast.map((c) => [c.id, c.name]));
  let changed = false;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const s = brief.shots.find((x) => x.id === shotId);
    const who = s
      ? strideCheckers(
          s.description,
          s.action,
          Object.keys(marks).flatMap((id) => (names.has(id) ? [names.get(id)!] : [])),
        )
      : [];
    if (!s || !who.length) {
      shots[shotId] = marks;
      continue;
    }
    shots[shotId] = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => {
        if (!who.includes(names.get(id) ?? '')) return [id, m];
        changed = true;
        const walks = m.toX !== null && m.toZ !== null;
        // a walk arrives at its arriveSec, else at the shot's end
        const arrived = walks ? (m.arriveSec ?? s.durationSec) : 0;
        const beats = m.beats.map((x) =>
          x.atSec >= arrived - 1e-6 && x.pose && CHECKED_STANCES.has(x.pose)
            ? { ...x, pose: 'check' as const }
            : x,
        );
        const standsThere = beats.some((x) => x.atSec >= arrived - 1e-6 && x.pose);
        return [
          id,
          {
            ...m,
            pose: !walks && (CHECKED_STANCES.has(m.pose) || m.pose === 'walk') ? ('check' as const) : m.pose,
            beats:
              walks && !standsThere && arrived < s.durationSec
                ? [...beats, { atSec: arrived, pose: 'check' as const }].sort((x, y) => x.atSec - y.atSec)
                : beats,
          },
        ];
      }),
    );
  }
  return changed ? { ...b, shots } : b;
}

/** The stances a fear freeze stands in for (frozenStances): a checked stride too (its weight on the rear boot). */
const FROZEN_STANCES: ReadonlySet<string> = new Set(['stand', 'idle', 'check']);

/**
 * Blocking `b` with those whose shot's words freeze them in fear (words.ts fearFrozen) standing in a `freeze` (poses.ts:
 * the chin down, the shoulders up, the elbows out and back, the weight on the rear boot): a mark that stands (stand,
 * idle, check) and its beats that stand it; one who walks, the beats that stand it from its arrival on, else one at its
 * arrival (the hiking film's rounds 40 to 64, C3·S1: "Sammy holds an unmistakable fear freeze for the whole shot: chin
 * buried against the chest, shoulders lifted toward the ears, elbows out and back", stood neutral, "Fear freeze not
 * staged in the opening image").
 */
function frozenStances(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const names = new Map(brief.cast.map((c) => [c.id, c.name]));
  let changed = false;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const s = brief.shots.find((x) => x.id === shotId);
    const who = s
      ? fearFrozen(
          s.description,
          s.action,
          Object.keys(marks).flatMap((id) => (names.has(id) ? [names.get(id)!] : [])),
        )
      : [];
    if (!s || !who.length) {
      shots[shotId] = marks;
      continue;
    }
    shots[shotId] = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => {
        if (!who.includes(names.get(id) ?? '')) return [id, m];
        changed = true;
        const walks = m.toX !== null && m.toZ !== null;
        // a walk arrives at its arriveSec, else at the shot's end
        const arrived = walks ? (m.arriveSec ?? s.durationSec) : 0;
        const beats = m.beats.map((x) =>
          x.atSec >= arrived - 1e-6 && x.pose && FROZEN_STANCES.has(x.pose)
            ? { ...x, pose: 'freeze' as const }
            : x,
        );
        const standsThere = beats.some((x) => x.atSec >= arrived - 1e-6 && x.pose);
        return [
          id,
          {
            ...m,
            pose: !walks && FROZEN_STANCES.has(m.pose) ? ('freeze' as const) : m.pose,
            beats:
              walks && !standsThere && arrived < s.durationSec
                ? [...beats, { atSec: arrived, pose: 'freeze' as const }].sort((x, y) => x.atSec - y.atSec)
                : beats,
          },
        ];
      }),
    );
  }
  return changed ? { ...b, shots } : b;
}

/** The brief's shots whose words keep an offered hand clear of whom it is offered to (words.ts offerKeptClear). */
function offersKeptClear(brief: SceneBrief): Set<string> {
  return new Set(brief.shots.filter((s) => offerKeptClear(s.description, s.action)).map((s) => s.id));
}

/** The angles (degrees) a brief's shots' words raise an arm above the shoulder line (words.ts armRiseOf), by shot. */
function armRises(brief: SceneBrief): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of brief.shots) {
    const rise = armRiseOf(s.description, s.action);
    if (rise !== null) out.set(s.id, rise);
  }
  return out;
}

/** How far into its shot (s) a look a head turns to comes, at most a fifth of the shot (turnedHeads). */
const HEAD_TURN_AT_SEC = 0.3;
/** How near its shot's first frame (s) a look is at the cut, for turnedHeads. */
const HEAD_TURN_CUT_SEC = 0.05;

/**
 * Blocking `b` with the first look of each one whose shot's action turns the head (words.ts headTurners) taken off the
 * cut: a look at the shot's first frame comes HEAD_TURN_AT_SEC on (a fifth of the shot at most), the beat's pose and
 * turn left at the cut and its turn kept with the look, so the head is ahead there and turns after it (beats.ts blends
 * a later look in from its beat); not when another look of theirs comes by then. The hiking film's round 56, C2·S2: "In the first second the head
 * swings a full 90 degrees back over his LEFT shoulder", Sammy's look over his shoulder already there at the cut: "The
 * head turn never happens".
 */
function turnedHeads(b: BriefBlocking, brief: SceneBrief): BriefBlocking {
  const names = new Map(brief.cast.map((c) => [c.id, c.name]));
  let changed = false;
  const shots: BriefBlocking['shots'] = {};
  for (const [shotId, marks] of Object.entries(b.shots)) {
    const s = brief.shots.find((x) => x.id === shotId);
    const who = s
      ? headTurners(
          s.action,
          Object.keys(marks).flatMap((id) => (names.has(id) ? [names.get(id)!] : [])),
        )
      : [];
    if (!s || !who.length) {
      shots[shotId] = marks;
      continue;
    }
    const later = Math.min(HEAD_TURN_AT_SEC, s.durationSec / 5);
    shots[shotId] = Object.fromEntries(
      Object.entries(marks).map(([id, m]) => {
        if (!who.includes(names.get(id) ?? '')) return [id, m];
        const looks = m.beats.filter((x) => x.lookAt !== undefined).sort((x, y) => x.atSec - y.atSec);
        const first = looks[0];
        if (!first?.lookAt || first.atSec > HEAD_TURN_CUT_SEC || (looks[1] && looks[1].atSec <= later))
          return [id, m];
        const { lookAt, ...rest } = first;
        const kept = rest.pose !== undefined || rest.facingDeg !== undefined || rest.faceTo !== undefined;
        // the look keeps the beat's turn: a body it holds is not turned round to what is behind it (beats.ts)
        const turn =
          rest.facingDeg !== undefined
            ? { facingDeg: rest.facingDeg }
            : rest.faceTo !== undefined
              ? { faceTo: rest.faceTo }
              : {};
        const beats = [
          ...m.beats.filter((x) => x !== first),
          ...(kept ? [rest] : []),
          { atSec: later, ...turn, lookAt },
        ].sort((x, y) => x.atSec - y.atSec);
        if (beats.length > BRIEF_BLOCKING_LIMITS.beats) return [id, m];
        changed = true;
        return [id, { ...m, beats }];
      }),
    );
  }
  return changed ? { ...b, shots } : b;
}

/**
 * The walks a brief's shots' words take out of the frame (words.ts frameExits), on the desk: each of the desk's shots
 * `ids` with its walker's actor and the side (exits.ts walkOutOfFrame).
 */
function exitsOf(
  doc: SceneDoc,
  brief: SceneBrief,
  r: RideoImportResult,
  ids: readonly string[],
): FrameExit[] {
  const byHost = hostShots(doc, brief.id);
  const actor = new Map(r.actors.map((a) => [a.character_id, a.id]));
  return brief.shots.flatMap((s) => {
    const shot = byHost.get(s.id);
    if (!shot || !ids.includes(shot.id)) return [];
    const cast = shotCast(s).flatMap((id) => brief.cast.filter((c) => c.id === id));
    const exits = frameExits(
      s.description,
      s.action,
      cast.map((c) => c.name),
    );
    return cast.flatMap((c) => {
      const side = exits.get(c.name);
      const id = actor.get(c.id);
      return side && id ? [{ shot, actor: id, side }] : [];
    });
  });
}

/**
 * The cast ids each of a brief's shots' words name by any of `named` (of its cast's names: words.ts shoulderLookers,
 * those whose heads they turn back over a shoulder; headOnlyLooks, those whose looks they keep to the head), by its shot
 * id.
 */
function castOfWords(
  brief: SceneBrief,
  ...named: ((description: string, action: string, names: readonly string[]) => readonly string[])[]
): Map<string, Set<string>> {
  const names = new Map(brief.cast.map((c) => [c.id, c.name]));
  return new Map(
    brief.shots.map((s) => {
      const cast = s.castIds.filter((id) => names.has(id));
      const who = new Set(
        named.flatMap((words) =>
          words(
            s.description,
            s.action,
            cast.map((id) => names.get(id)!),
          ),
        ),
      );
      return [s.id, new Set(cast.filter((id) => who.has(names.get(id)!)))];
    }),
  );
}

/** The tilts a brief's shots' words give their cameras (words.ts cameraTilt), by the desk's shot id. */
function tiltsFromWords(doc: SceneDoc, brief: SceneBrief): Record<string, CameraTilt> {
  const byHost = hostShots(doc, brief.id);
  const out: Record<string, CameraTilt> = {};
  for (const s of brief.shots) {
    const shot = byHost.get(s.id);
    const tilt = shot ? cameraTilt(s.description) : null;
    if (shot && tilt) out[shot.id] = tilt;
  }
  return out;
}

/**
 * The frame sizes a brief's shots' words give (words.ts chestUp: solver.ts CHEST_UP), by desk shot id: a medium, a
 * medium close or a close-up its description frames chest-up; else the share of the frame's height they give its
 * figures (wordsSize); else a wide or an extreme wide they tighten (words.ts tightWide), solver.ts TIGHT_SHARE of its
 * coverage.
 */
function sizesFromWords(doc: SceneDoc, brief: SceneBrief): Record<string, FrameSize> {
  const byHost = hostShots(doc, brief.id);
  const out: Record<string, FrameSize> = {};
  for (const s of brief.shots) {
    const shot = byHost.get(s.id);
    if (!shot) continue;
    if (CHEST_UP_FRAMINGS.has(shot.framing ?? 'medium') && chestUp(s.description)) out[shot.id] = CHEST_UP;
    else {
      const size = wordsSize(brief, s, shot.framing ?? 'medium');
      if (size) out[shot.id] = size;
      // a wide its words tighten ("Tight wide"): TIGHT_SHARE of its coverage
      else if ((shot.framing === 'wide' || shot.framing === 'extreme_wide') && tightWide(s.description)) {
        const f = FRAMING_TABLE[shot.framing];
        out[shot.id] = { coverage_m: f.coverage_m * TIGHT_SHARE, look: f.look };
      }
    }
  }
  return out;
}

/** Framings whose words giving the figures a share of the frame's height size the frame (figureShare). */
const SHARE_FRAMINGS: ReadonlySet<string> = new Set(['medium', 'full', 'wide', 'extreme_wide']);
/**
 * How much tighter than its framing's (a share of its coverage) the frame a shot's words size must be to be taken: a
 * little tighter is what the framing's word means already (round 43's C1·S2, a wide "at about half frame height",
 * sized so, was solved from another side, the sign's plank end-on and the walks at its camera coming at the lens); a
 * frame wider than its framing's is taken (a medium "head to boots at roughly two-thirds frame height").
 */
const SHARE_TIGHTER = 0.7;

/**
 * The frame brief shot `s` (framed `framing`) is sized to by the share of the frame's height its words give its figures
 * (words.ts figureShare, solver.ts figureShareSize), where taken (SHARE_FRAMINGS, SHARE_TIGHTER); else null.
 */
function wordsSize(brief: SceneBrief, s: SceneBrief['shots'][number], framing: string): FrameSize | null {
  if (!SHARE_FRAMINGS.has(framing)) return null;
  const share = figureShare(
    s.description,
    brief.cast.map((c) => c.name),
  );
  const size = share === null ? null : figureShareSize(share);
  const ratio = size ? size.coverage_m / FRAMING_TABLE[framing as keyof typeof FRAMING_TABLE].coverage_m : 1;
  return size && (ratio <= SHARE_TIGHTER || ratio >= 1) ? size : null;
}

/**
 * The cameras a brief's shots' words stand where another shot's stands (words.ts cameraMatchOf), and those of the shots
 * they open on the last frame of the still shot before (words.ts opensOnLastOf: "First frame identical to C2·S5's
 * last", its own move made from there; the hiking film's round 60, C2·S6: its pull-out solved afresh from behind the
 * pine, "Foreground trunk cuts through Sammy for the whole shot"), by desk shot id: the desk id of the shot whose camera
 * each takes.
 */
function matchesFromWords(doc: SceneDoc, brief: SceneBrief): Record<string, string> {
  const byHost = hostShots(doc, brief.id);
  const out: Record<string, string> = {};
  for (const s of brief.shots) {
    const opens = opensOnLastOf(s.description, s.action);
    const still = (n: number) => {
      const o = brief.shots[n - 1];
      return !!o && (!o.move || o.move === 'locked_off');
    };
    const n =
      cameraMatchOf(s.description) ?? (opens !== null && opens === s.index && still(opens) ? opens : null);
    const other = n !== null ? brief.shots[n - 1] : undefined;
    const shot = byHost.get(s.id);
    const ref = other && other.id !== s.id ? byHost.get(other.id) : undefined;
    if (shot && ref) out[shot.id] = ref.id;
  }
  return out;
}

/** The desk shots of a brief's shots whose words keep their pair at one depth (words.ts sameDepthAsked). */
function levelsFromWords(doc: SceneDoc, brief: SceneBrief): string[] {
  const byHost = hostShots(doc, brief.id);
  return brief.shots.flatMap((s) => {
    const shot = byHost.get(s.id);
    return shot && s.castIds.length >= 2 && sameDepthAsked(s.description, s.action) ? [shot.id] : [];
  });
}

/** The over-the-shoulder shots whose words keep its near head whole in frame (words.ts nearHeadWhole), by desk shot id. */
function nearWholeFromWords(doc: SceneDoc, brief: SceneBrief): string[] {
  const byHost = hostShots(doc, brief.id);
  return brief.shots.flatMap((s) => {
    const shot = byHost.get(s.id);
    return shot &&
      shotFraming(s.framing, s.description, s.action) === 'over_shoulder' &&
      nearHeadWhole(s.description, s.action)
      ? [shot.id]
      : [];
  });
}

/** The over-the-shoulder shots whose words cut its near head out of the frame (words.ts nearHeadCut), by desk shot id. */
function nearCutFromWords(doc: SceneDoc, brief: SceneBrief): string[] {
  const byHost = hostShots(doc, brief.id);
  return brief.shots.flatMap((s) => {
    const shot = byHost.get(s.id);
    return shot &&
      shotFraming(s.framing, s.description, s.action) === 'over_shoulder' &&
      nearHeadCut(s.description, s.action)
      ? [shot.id]
      : [];
  });
}

/** The shots whose words keep a rail below their feet (words.ts railBelowFeet), by desk shot id. */
function feetFromWords(doc: SceneDoc, brief: SceneBrief): string[] {
  const byHost = hostShots(doc, brief.id);
  return brief.shots.flatMap((s) => {
    const shot = byHost.get(s.id);
    return shot && railBelowFeet(s.description, s.action) ? [shot.id] : [];
  });
}

/**
 * The lines of a brief's cast its shots' words keep below another's feet in the picture (words.ts belowLinesOf: "his
 * shoulder line stays below Rosie's boots line"), by desk shot id, as actors: raiseBelow raises the camera, or the
 * station of those a shot's words stand where its camera stands, until they show so.
 */
function belowsFromWords(
  doc: SceneDoc,
  brief: SceneBrief,
): Record<string, { near: string; far: string; line: number }[]> {
  const byHost = hostShots(doc, brief.id);
  const actors = stagedActors(doc, brief.id);
  const out: Record<string, { near: string; far: string; line: number }[]> = {};
  for (const s of brief.shots) {
    const shot = byHost.get(s.id);
    const cast = brief.cast.filter((c) => shotCast(s).includes(c.id));
    if (!shot || cast.length < 2) continue;
    const idOf = (name: string) => actors.get(cast.find((c) => c.name === name)?.id ?? '')?.id;
    const lines = belowLinesOf(
      s.description,
      s.action,
      cast.map((c) => c.name),
    ).flatMap(({ near, far, line }) => {
      const [n, f] = [idOf(near), idOf(far)];
      return n && f ? [{ near: n, far: f, line }] : [];
    });
    if (lines.length) out[shot.id] = lines;
  }
  return out;
}

/**
 * Where across the frame a brief's singles' words put their one cast member (words.ts frameShareOf: a share of the
 * frame's width from its left border), by desk shot id: placeSingles pans them there.
 */
function placesFromWords(doc: SceneDoc, brief: SceneBrief): Record<string, number> {
  const byHost = hostShots(doc, brief.id);
  const out: Record<string, number> = {};
  for (const s of brief.shots) {
    const shot = byHost.get(s.id);
    const who = s.castIds.length === 1 ? brief.cast.find((c) => c.id === s.castIds[0]) : undefined;
    const share = shot && who ? frameShareOf(who.name, s.description) : null;
    if (shot && share !== null) out[shot.id] = share;
  }
  return out;
}

/**
 * Where the words of a brief's shots of two or more of the cast put some of them across the frame (words.ts
 * frameSharesOf, as its record keeps them: sharesOf), and the things they put there that are none of the cast (words.ts
 * thingSharesOf: "post shaft at frame 0.45", the nearest of the words before it that names one of the scene's props or
 * set pieces, and only one: thingNames, or a part of one: THING_KIN), by desk shot id and object id: placeGroups pans
 * them nearest there.
 */
function sharesFromWords(
  doc: SceneDoc,
  brief: SceneBrief,
): Record<string, Record<string, { start: number | null; end: number | null }>> {
  const byHost = hostShots(doc, brief.id);
  const actors = stagedActors(doc, brief.id);
  const things = [
    ...stagedBy(doc, 'prop', brief.id, (o) => o.id).values(),
    ...stagedBy(doc, 'landmark', brief.id, (o) => o.id).values(),
  ].map((o) => ({ id: o.id, names: thingNames(o) }));
  const names = brief.cast.map((c) => c.name);
  const out: Record<string, Record<string, { start: number | null; end: number | null }>> = {};
  for (const s of brief.shots) {
    const shot = byHost.get(s.id);
    if (!shot || shotCast(s).length < 2) continue;
    const byId: Record<string, { start: number | null; end: number | null }> = {};
    for (const [castId, want] of Object.entries(sharesOf(brief, s).shares ?? {})) {
      const actor = actors.get(castId);
      if (actor) byId[actor.id] = want;
    }
    for (const { words, share } of thingSharesOf(s.description, names)) {
      for (const w of words.map(singular)) {
        const named = things.filter((t) => [w, ...(THING_KIN[w] ?? [])].some((k) => t.names.has(k)));
        if (named.length === 1) byId[named[0]!.id] ??= { start: share, end: null };
        if (named.length) break;
      }
    }
    if (Object.keys(byId).length) out[shot.id] = byId;
  }
  return out;
}

/**
 * The words of a thing's names a word for a part of it stands for (sharesFromWords): a trail sign's post and plank, a
 * tree's trunk, a footbridge's deck and rails.
 */
const THING_KIN: Readonly<Record<string, readonly string[]>> = {
  post: ['sign', 'signpost'],
  shaft: ['sign', 'signpost'],
  plank: ['sign'],
  trunk: ['tree', 'pine'],
  deck: ['bridge', 'footbridge'],
  rail: ['bridge', 'footbridge'],
  handrail: ['bridge', 'footbridge'],
};

/** A word without a plural's s ("posts": "post"; "grass" kept). */
const singular = (w: string): string => (/[^s]s$/.test(w) ? w.slice(0, -1) : w);

/**
 * The words a staged prop or set piece answers to in a shot's words: its name's, its built-in model's id's, and that
 * model's synonyms' ("Wooden Trail Sign", a signpost: wooden, trail, sign, signpost, fingerpost, guidepost, post …).
 */
function thingNames(o: ObjectData): Set<string> {
  const words = (x: string) => (x.toLowerCase().match(/[a-z]+/g) ?? []).map(singular);
  const out = new Set(words(String(o.custom_props?.[DESK_PROPS.label] ?? o.name)));
  let model: unknown = null;
  try {
    const build: unknown = JSON.parse(String(o.custom_props?.[RIDEO_PROPS.build] ?? 'null'));
    model = Array.isArray(build) ? build[1] : null;
  } catch {
    model = null;
  }
  const entry = typeof model === 'string' && !model.startsWith('unit:') ? getCatalogEntry(model) : null;
  for (const w of [model, ...(entry?.synonyms ?? [])]
    .filter((x): x is string => typeof x === 'string')
    .flatMap(words))
    out.add(w);
  return out;
}

/**
 * The looks the words of the shots of `brief` staged in `ids` (desk shot ids) send off a side of the frame at another of
 * the cast (words.ts eyelinesOf, eyelineSideOf: "eyes off frame right after Sammy"), for beats.ts sideEyelines.
 */
function sidedLooks(
  doc: SceneDoc,
  brief: SceneBrief,
  r: RideoImportResult,
  ids: readonly string[],
): SidedLook[] {
  const byHost = hostShots(doc, brief.id);
  const actor = new Map(r.actors.map((a) => [a.character_id, a.id]));
  const castId = new Map(brief.cast.map((c) => [c.name, c.id]));
  const names = brief.cast.map((c) => c.name);
  return brief.shots.flatMap((s) => {
    const shot = byHost.get(s.id);
    if (!shot || !ids.includes(shot.id)) return [];
    const lookers = shotCast(s).flatMap((id) => brief.cast.filter((c) => c.id === id).map((c) => c.name));
    return [...eyelinesOf(s.description, s.action, names, lookers)].flatMap(([who, whom]) => {
      const side = eyelineSideOf(s.description, s.action, whom);
      const looker = actor.get(castId.get(who) ?? '');
      const target = actor.get(castId.get(whom) ?? '');
      return side && looker && target ? [{ shot, looker, target, side }] : [];
    });
  });
}

/** The shares of the move library's push or pull a brief's shots' words ask (words.ts moveAmount), by desk shot id. */
function amountsFromWords(doc: SceneDoc, brief: SceneBrief): Record<string, number> {
  const byHost = hostShots(doc, brief.id);
  const out: Record<string, number> = {};
  for (const s of brief.shots) {
    const shot = byHost.get(s.id);
    const amount = shot ? moveAmount(s.description, s.action) : null;
    if (shot && amount !== null) out[shot.id] = amount;
  }
  return out;
}

/**
 * How far round from where its chest faces (degrees) a face looks back over the shoulder for a face's profile its
 * shot's words ask to be filmed as the face's, not the body's (profilesFromWords).
 */
const LOOK_BACK_DEG = 75;

/** The framings a shot's words may frame chest-up (sizesFromWords). */
const CHEST_UP_FRAMINGS: ReadonlySet<string> = new Set(['medium', 'medium_close', 'close_up']);

/** solveShotCameras' options for the hug shots hugsFromTheSide found, and the profile shots profilesFromWords did. */
const hugsKept = (
  h: { keep: string[]; turns: Record<string, number> },
  profiles: readonly string[] = [],
) => ({
  keep_angle: [...h.keep, ...profiles.filter((id) => !h.keep.includes(id))],
  turn_deg: h.turns,
});

/**
 * The shots of a host's blocking `b` whose words ask for a profile of their subjects (words.ts profileAsked: "in
 * clean profile from her RIGHT side"), not framed over a shoulder, that frame one of the cast, facing across the
 * set at the shot's first frame: each given the profile angle from the side the audience sees the set from,
 * as a hug's (`profile_right` for those facing +x, `profile_left` for −x), and kept at it (the hiking film's
 * round 23: Rosie, asked "in clean right-side profile", refitted to a three-quarter front by her plan's sides:
 * "Rosie is frontal to camera, not in right profile"). Returns their ids.
 */
function profilesFromWords(doc: SceneDoc, b: BriefBlocking, brief: SceneBrief): string[] {
  const byHost = hostShots(doc, brief.id);
  const actors = new Map(
    doc
      .listObjects()
      .filter((o) => o.custom_props?.[DESK_PROPS.role] === 'actor')
      .map((o) => [String(o.custom_props?.[DESK_PROPS.characterId]), o.id]),
  );
  const scene = new DeskScene(doc, { physics: false });
  const shots = getShots(doc);
  const keep: string[] = [];
  let changed = false;
  for (const s of brief.shots) {
    const shot = byHost.get(s.id);
    const marks = Object.keys(b.shots[s.id] ?? {});
    if (!shot || !marks.length || !profileAsked(s.description, s.action)) continue;
    if (shotFraming(s.framing, s.description, s.action) === 'over_shoulder') continue;
    // a lone subject's (as a hug's: hugsFromTheSide): a shot framing more of the cast is solved round the line between
    // two of them, where a profile looks along that line, one hiding the other; it is left to its plan
    if (shot.subjects.filter((id) => scene.subject(id, shot.frame_start)?.actor).length > 1) continue;
    // which way across the set each faces at the shot's first frame (editor x), 60° of it at most
    const across = marks.map((cid) => {
      const id = actors.get(cid);
      const f = id ? scene.subject(id, shot.frame_start)?.facing : undefined;
      return f && Math.abs(f[0]) >= 0.5 ? Math.sign(f[0]) : 0;
    });
    if (across.some((x) => x === 0) || new Set(across).size !== 1) continue;
    // a face's profile, the face looking back over the shoulder (LOOK_BACK_DEG): not the body's, which films that face
    // at the lens; left to its plan
    const lookingBack = marks.some((cid) => {
      const id = actors.get(cid);
      const x = id ? scene.subject(id, shot.frame_start) : null;
      return (
        !!x?.face &&
        x.face[0] * x.facing[0] + x.face[1] * x.facing[1] < Math.cos((LOOK_BACK_DEG * Math.PI) / 180)
      );
    });
    if (lookingBack && faceProfileAsked(s.description, s.action)) continue;
    const angle = across[0]! < 0 ? 'profile_left' : 'profile_right';
    const i = shots.findIndex((x) => x.id === shot.id);
    if (i < 0) continue;
    if (shots[i]!.angle !== angle) {
      shots[i] = { ...shots[i]!, angle };
      changed = true;
    }
    keep.push(shot.id);
  }
  if (changed) setShots(doc, shots);
  return keep;
}

/**
 * The shots of a host's blocking `b` where someone hugs (a shot mark posed `hug` that does not walk, or one a
 * beat poses so: its facing then, the hiking film's round 22's Sammy braced against the pine before he hugs it)
 * and that frame no other of the cast, each given the profile angle that films the hugger from the side the
 * audience sees the set from
 * (`profile_right` when it faces +x, `profile_left` when it faces −x): the hugger whole against what it
 * hugs, the near arm round it. From its front (round 17) what it hugs hides the hugger; from behind, its
 * arms read as hanging. The brief names no angles, so a hug shot's angle is always the desk's: an earlier
 * solve's (the import solves more than once) or an earlier staging's. Returns their ids, whose cameras keep
 * that angle (solveShotCameras keep_angle: not turned to the line's side), and, for a hugger a beat turns to
 * what it hugs, how far it turns (turn_deg: the camera is solved at the shot's first frame, before the turn).
 */
function hugsFromTheSide(
  doc: SceneDoc,
  b: BriefBlocking,
  briefId: string,
  fps: number,
): { keep: string[]; turns: Record<string, number> } {
  const byHost = hostShots(doc, briefId);
  const actorOf = (castId: string) =>
    doc
      .listObjects()
      .find(
        (o) =>
          o.custom_props?.[DESK_PROPS.role] === 'actor' &&
          o.custom_props?.[DESK_PROPS.characterId] === castId,
      );
  const scene = new DeskScene(doc, { physics: false });
  const shots = getShots(doc);
  const keep: string[] = [];
  const turns: Record<string, number> = {};
  let changed = false;
  for (const [hostId, marks] of Object.entries(b.shots)) {
    const shot = byHost.get(hostId);
    // posed so at its mark, or by a beat: its facing once that beat has turned it (beats.ts)
    const hugAt = (m: (typeof marks)[string]): number | null => {
      if (m.toX !== null && m.toZ !== null) return null;
      if (m.pose === 'hug') return 0;
      const beat = [...m.beats].sort((x, y) => x.atSec - y.atSec).find((x) => x.pose === 'hug');
      return beat ? beat.atSec : null;
    };
    const hugger = Object.entries(marks).find(([, m]) => hugAt(m) !== null);
    if (!shot || !hugger) continue;
    // a lone hugger's: the solver turns a shot that frames more of the cast round the line between two of them
    // (solver.ts), so a profile there looks along that line from behind one of them, and an over-the-shoulder's
    // angle is its framing's; such a shot is left to its plan (the hiking film's round 46: C2·S1, Sammy hugging
    // the pine a stride ahead of Rosie, filmed along their line from behind him, "back to lens"; C2·S4, an
    // over-the-shoulder kept in profile, "not an over-shoulder")
    if (shot.subjects.filter((id) => scene.subject(id, shot.frame_start)?.actor).length > 1) continue;
    const actor = actorOf(hugger[0]);
    const at = Math.min(shot.frame_end, shot.frame_start + Math.round(hugAt(hugger[1])! * fps));
    const facing = actor ? scene.subject(actor.id, at)?.facing : undefined;
    const first = actor ? scene.subject(actor.id, shot.frame_start)?.facing : undefined;
    const i = shots.findIndex((s) => s.id === shot.id);
    if (!facing || !first || i < 0) continue;
    // a lone hugger's profile: for one facing +x (editor) its right side is the audience's (editor −y)
    const angle = facing[0] < 0 ? 'profile_left' : 'profile_right';
    if (shot.angle !== angle) {
      shots[i] = { ...shots[i]!, angle };
      changed = true;
    }
    keep.push(shot.id);
    // one a beat turns to what it hugs: the camera, solved at the shot's first frame, turned with it
    const turn =
      (Math.atan2(first[0] * facing[1] - first[1] * facing[0], first[0] * facing[0] + first[1] * facing[1]) *
        180) /
      Math.PI;
    if (Math.abs(turn) > HUG_TURN_MIN_DEG) turns[shot.id] = turn;
  }
  if (changed) setShots(doc, shots);
  return { keep, turns };
}

/** The least a beat turns a hugger round (degrees) for its hug's camera to be turned with it (hugsFromTheSide). */
const HUG_TURN_MIN_DEG = 5;
