import { z } from 'zod';
import { ACTOR_PALETTE, type ActorKind } from '../characters/types';
import {
  actsAsPerson,
  flyerKind,
  humanKindOf,
  isHumanoid,
  isRideable,
  holdersByText,
  modelFor,
  plainText,
  ridersByText,
  rideoPose,
  type KindEvidence,
} from '../rideo/rules';
import { ADULT_HEIGHT_M, openingMarks } from '../rideo/import';
import { STEP_SHARE } from '../checks';
import { defaultActorHeight } from '../characters';
import {
  RideoBlockingActorSchema,
  RideoBlockingLandmarkSchema,
  RideoBlockingPropSchema,
  RideoBlockingShotSchema,
  RideoImportInputSchema,
  type RideoBlockingMark,
} from '../rideo/schema';
import { blockingCounts, blockingOpeningMarks, type BlockingCounts, type BriefBlocking } from './blocking';
import type { BriefShot, BriefUnitPin, SceneBrief } from './schema';
import { pinKey, type PlannedFigure, type PropPlanInfo, type SetPiece, type SetPlanInfo } from './units';
import {
  WATER_SIZES,
  animalOf,
  castWords,
  shotFraming,
  groundFromWords,
  interiorFromWords,
  lengthSaid,
  lowCameraAsked,
  movementOf,
  opensOnLastOf,
  personKind,
  readKindHint,
  sunOf,
  waterFromWords,
  type AnimalWords,
} from './words';

/*
 * A brief as the desk stages it (stage.ts hands the result to the SceneBlocking import, its staging
 * engine): each cast member's actor kind, who holds which prop, where the props stand, the set (its
 * size, ground, interior, sun and water) and the import's input, with the warnings of what the desk
 * read differently from the brief's words. Pure: the same brief, the same plan.
 *
 * - Kinds: the hint when it names a kind the desk builds ("child", "dog", "golden retriever"), a
 *   person's kind from the words when it says "person"; without a hint, the words (an animal is a
 *   person when it rides, holds a prop or acts as one, as SceneBlocking imports read rideo's cast).
 *   An animal the desk has no figure for (a duck, a bird) stands in as the built kind nearest its
 *   size, with a warning; an unknown hint falls back to the words, with a warning.
 * - Props: elements of kind 'prop' (and 'other' ones whose name names a built-in model: a style is
 *   not staged), each held by the first cast member a shot's words say holds it ("runs with the
 *   kite"; a held kite or balloon flies on its string), else standing beside the first cast member
 *   of the first shot that lists it, on the side away from the others.
 * - The set: interior from the brief, else from the words; its ground from the places' words; the
 *   sun from the time of day; a pond, a lake, a river or the sea named by the set or a location is a
 *   water landmark on the side the words give it (behind the cast when they give none), clear of the
 *   cast; a stream, a creek or a river with a footbridge among the standing props runs under it
 *   instead, across its span (along z), where along the span it keeps clearest of whoever does not
 *   stand on the deck; the set grows to hold the cast, the props and the water.
 *
 * A host's blocking (`blocking`, blocking.ts): the cast's opening marks are its own (its `actors`', else
 * a member's mark in the first shot that gives one; the layouts' for the others), the import gets its
 * marks per shot and walks (state 'ready', no cameras: every camera is solved and fitted to the planned
 * layout as without it), and the desk pose of every member's mark per shot (`poses`: the import keys
 * the desk's own poses its JSON cannot carry). A prop stands where the blocking pins it (`props`: where
 * the host saw it), else beside its first cast member where that member stands in the first shot that
 * lists it, and the set grows to hold every mark and every walk's end too. Without one the plan is what
 * it always was.
 *
 * Library units (`units`, brief/units.ts: what the scene will hold after staging): a set unit gives
 * the stage (its size), the interior and the ground, no water and no landmarks from the words, the
 * set does not grow, and the opening marks and the standing props keep clear of its pieces
 * (clearOfPieces); its planned set digests as its pin and the sun. A figure fixes its member's kind
 * (warning when the brief's kind or height says otherwise). A prop unit gives its prop's size, and
 * an element of kind 'other' with one is staged. A location's pin is ignored, with a warning.
 */

/** How far beside its first cast member a prop stands (m), and the clearance it keeps from the others. */
export const PROP_OFFSET_M = 0.7;
export const PROP_CLEARANCE_M = 0.6;
/** How far the water keeps from the cast (m). */
export const WATER_CLEARANCE_M = 1.5;
/** The smallest set (m) and the margin around what stands on it. */
export const MIN_SET_WIDTH_M = 12;
export const MIN_SET_DEPTH_M = 10;
const SET_MARGIN_M = 2;
const MAX_SET_M = 200;

/** Colours the words for a prop or a piece of clothing may name (sRGB). */
export const COLOR_WORDS: Readonly<Record<string, string>> = {
  red: '#c8322d',
  crimson: '#a51d2d',
  orange: '#e8772e',
  yellow: '#f2c230',
  gold: '#d4a017',
  golden: '#d4a017',
  green: '#3d9a4f',
  blue: '#2f6fd0',
  navy: '#1f3466',
  purple: '#7b3fbf',
  violet: '#7b3fbf',
  pink: '#ee6fa5',
  white: '#f2f0ea',
  black: '#222222',
  grey: '#8d9096',
  gray: '#8d9096',
  silver: '#b8bcc2',
  brown: '#7b5236',
  tan: '#c8a77e',
};

/** The default colour of a SceneBlocking prop (the import keeps a model's own colours for it). */
const DEFAULT_PROP_COLOR = '#c9a227';

export interface BriefCastPlan {
  kind: ActorKind;
  /** Why it is that kind, in words. */
  reason: string;
}

export interface BriefPlan {
  /**
   * The SceneBlocking import's input: a blocking of the set and props only (state 'missing'), or, with
   * a host's blocking, of the cast's opening marks and their marks per shot too (state 'ready').
   */
  input: z.input<typeof RideoImportInputSchema>;
  /** Kind of each cast member staged, by cast id. */
  cast: Map<string, BriefCastPlan>;
  /** Cast members in the order the import stages them (first shot first), and those in no shot. */
  order: string[];
  unstaged: string[];
  /** The cast member holding each held prop, by element id. */
  holders: Map<string, string>;
  /** Elements staged as props (in brief order), and those left out with why. */
  props: string[];
  skipped: { id: string; why: string }[];
  /** The opening marks the import gives the cast, by cast id. */
  marks: Map<string, RideoBlockingMark>;
  /** The set as planned (the blocking's set in the import's input). */
  set: BriefPlannedSet;
  /** The props as planned (the blocking's props in the import's input), each with its element id. */
  blockingProps: z.input<typeof RideoBlockingPropSchema>[];
  /** The library units the plan stages with (NO_PLAN_UNITS: none). */
  units: PlanUnits;
  /** What a host's blocking gives the staging (blocking.ts blockingCounts); null without one. */
  blocking: BlockingCounts | null;
  /**
   * With a host's blocking, the desk pose of each staged member's mark per shot (shot id → cast id →
   * pose: its own mark's in the shot, else its opening mark's), for the import's `pose` hook; null
   * without one.
   */
  poses: Map<string, Map<string, string>> | null;
  warnings: string[];
}

/** The set a plan stages: its size, ground, interior, sun and landmarks (the water). */
export interface BriefPlannedSet {
  width: number;
  depth: number;
  ground: string;
  interior: boolean;
  sun: { azimuthDeg: number; elevationDeg: number };
  landmarks: z.input<typeof RideoBlockingLandmarkSchema>[];
  /** A set unit's pin (present only for a set planned from a unit: setDigest digests it and the sun). */
  unit?: BriefUnitPin;
}

/**
 * What a scene will hold of library units after staging (brief/units.ts afterOf): the set unit (its
 * pin and facts), the cast members' figures and the elements' props (a prop's facts null when they
 * are not known: its words' size is kept).
 */
export interface PlanUnits {
  set: { pin: BriefUnitPin; info: SetPlanInfo } | null;
  figures: ReadonlyMap<string, PlannedFigure>;
  props: ReadonlyMap<string, { pin: BriefUnitPin; info: PropPlanInfo | null }>;
}

/** No library units: the plan is the words' alone. */
export const NO_PLAN_UNITS: PlanUnits = { set: null, figures: new Map(), props: new Map() };

/** How far (m) a mark or a standing prop keeps from a set unit's pieces, and marks from each other. */
export const PIECE_CLEARANCE_M = 0.3;
export const MARK_CLEARANCE_M = 0.6;
/** The rings clearOfPieces searches: this far apart (m), out to RING_MAX_M, in RING_DIRECTIONS directions. */
export const RING_STEP_M = 0.3;
export const RING_MAX_M = 3;
export const RING_DIRECTIONS = 16;

/** Distance (m) from editor point (x, y) to piece `p`'s footprint (0 inside it). */
export function pieceDistance(x: number, y: number, p: SetPiece): number {
  const t = (p.rotationDeg * Math.PI) / 180;
  const dx = x - p.x;
  const dy = y - p.y;
  const lx = dx * Math.cos(t) + dy * Math.sin(t);
  const ly = -dx * Math.sin(t) + dy * Math.cos(t);
  return Math.hypot(Math.max(Math.abs(lx) - p.width / 2, 0), Math.max(Math.abs(ly) - p.depth / 2, 0));
}

/** Whether rideo floor point (x, z) keeps PIECE_CLEARANCE_M from every piece (water included). */
const clearOfAll = (at: { x: number; z: number }, pieces: readonly SetPiece[]) =>
  pieces.every((p) => pieceDistance(at.x, -at.z, p) >= PIECE_CLEARANCE_M);

/**
 * A spot for a mark at rideo floor point `at` that keeps clear of a set unit's pieces: `at` itself
 * when it is 0.3 m from every piece (water included) and 0.6 m from the marks `taken`, else the
 * nearest such spot on rings 0.3 m apart out to 3 m, in 16 directions starting toward the audience,
 * inside the stage (`stage`, centred on the origin); null when none is free.
 */
export function clearOfPieces(
  at: { x: number; z: number },
  pieces: readonly SetPiece[],
  taken: readonly { x: number; z: number }[],
  stage: { width: number; depth: number },
): { x: number; z: number } | null {
  const free = (p: { x: number; z: number }) =>
    Math.abs(p.x) <= stage.width / 2 &&
    Math.abs(p.z) <= stage.depth / 2 &&
    clearOfAll(p, pieces) &&
    taken.every((t) => Math.hypot(t.x - p.x, t.z - p.z) >= MARK_CLEARANCE_M);
  if (free(at)) return at;
  for (let r = RING_STEP_M; r <= RING_MAX_M + 1e-9; r += RING_STEP_M)
    for (let k = 0; k < RING_DIRECTIONS; k++) {
      const a = (2 * Math.PI * k) / RING_DIRECTIONS;
      const p = { x: round3(at.x + r * Math.sin(a)), z: round3(at.z + r * Math.cos(a)) };
      if (free(p)) return p;
    }
  return null;
}

/** A shot's cast as the desk stages it: its castIds, then the members its planned layout names besides (each once). */
export function shotCast(s: Pick<BriefShot, 'castIds' | 'layout'>): string[] {
  const out: string[] = [];
  for (const id of [...s.castIds, ...s.layout.map((e) => e.castId)]) if (!out.includes(id)) out.push(id);
  return out;
}

/** The words of a shot: description and action. */
const shotWords = (s: Pick<BriefShot, 'description' | 'action'>) =>
  [s.description, s.action].filter(Boolean).join('. ');

/** What an animal carries in its mouth (holding it does not make it a person; as the import reads it). */
const MOUTH_ITEM = /\b(balls?|sticks?|bones?|frisbees?|newspapers?|slippers?|leash(es)?|toys?)\b/;

/** The head noun of a name ("Red kite" → "kite"): the words a shot may call the prop by. */
function nameWords(name: string): string[] {
  const words = plainText(name).match(/[a-z]+/g) ?? [];
  const head = words.at(-1);
  return head && head.length >= 3 ? [head] : [];
}

/** The colour a prop's words name (its name first), else the default. */
function colorOf(name: string, description: string): string {
  for (const text of [name, description.split(/[.!?\n]/)[0] ?? '']) {
    const words = plainText(text).match(/[a-z]+/g) ?? [];
    for (const w of words) if (COLOR_WORDS[w]) return COLOR_WORDS[w];
  }
  return DEFAULT_PROP_COLOR;
}

/**
 * The actor kind of each cast member (see the module comment), with the warnings of hints the desk
 * cannot follow as they are.
 */
export function castKinds(
  brief: SceneBrief,
  evidence: { holders: ReadonlySet<string> } = { holders: new Set() },
  figures: ReadonlyMap<string, PlannedFigure> = new Map(),
): { kinds: Map<string, BriefCastPlan>; warnings: string[] } {
  const warnings: string[] = [];
  const kinds = new Map<string, BriefCastPlan>();
  const fixed = new Map<string, BriefCastPlan>();
  const words = (c: SceneBrief['cast'][number]) => castWords(c.name, c.description);
  for (const c of brief.cast) {
    const f = figures.get(c.id);
    if (f) {
      // a library figure is the member: its kind and height, whatever the brief's say
      fixed.set(c.id, { kind: f.kind, reason: `the library figure '${f.name}' (a ${f.kind})` });
      const h = c.kind === null ? null : readKindHint(c.kind);
      if (h?.type === 'kind' && h.kind !== f.kind)
        warnings.push(
          `${c.name}'s library figure '${f.name}' is a ${f.kind}: the brief's kind '${c.kind}' is not used`,
        );
      if (c.heightM !== null && Math.abs(c.heightM - f.heightM) > 0.01)
        warnings.push(
          `${c.name}'s library figure '${f.name}' is ${f.heightM} m tall: the brief's height ${c.heightM} m is not used`,
        );
      continue;
    }
    if (c.kind === null) continue;
    const h = readKindHint(c.kind);
    if (h.type === 'kind') fixed.set(c.id, { kind: h.kind, reason: `the brief's kind '${c.kind}'` });
    else if (h.type === 'person')
      fixed.set(c.id, {
        kind: personKind(c.name, c.description),
        reason: `a person (the brief's kind '${c.kind}'), from the words`,
      });
    else if (h.type === 'stand_in') {
      fixed.set(c.id, { kind: h.kind, reason: `a ${h.word} staged as a ${h.kind} (no ${h.word} figure)` });
      warnings.push(
        `${c.name} is a ${h.word}: the desk has no ${h.word} figure, so a ${h.kind} of its size stands in (the brief's kind '${c.kind}')`,
      );
    } else
      warnings.push(
        `${c.name}'s kind '${c.kind}' is not one the desk builds: the kind is read from the words instead`,
      );
  }
  // the animal each member's own words make it (null: a person), read once
  const animals = new Map(brief.cast.map((c) => [c.id, animalOf(c.name, c.description)]));
  // who rides whom by the shots' words, before the kinds (as the SceneBlocking import reads them):
  // a ridden animal stays one, an animal that rides is a person
  const firstPass = (c: SceneBrief['cast'][number]): ActorKind => {
    const animal = animals.get(c.id);
    return fixed.get(c.id)?.kind ?? (animal?.builtIn ? animal.kind : humanKindOf(words(c)));
  };
  const byId = new Map(brief.cast.map((c) => [c.id, c]));
  const riders = new Set<string>();
  const ridden = new Set<string>();
  for (const s of brief.shots) {
    const ids = shotCast(s).filter((id) => byId.has(id));
    const kindOf = new Map(ids.map((id) => [id, firstPass(byId.get(id)!)]));
    const steeds = ids.filter((id) => isRideable(kindOf.get(id)!));
    const people = ids.filter(
      (id) => !steeds.includes(id) && (!fixed.has(id) || isHumanoid(fixed.get(id)!.kind)),
    );
    for (const p of ridersByText(
      shotWords(s),
      people.map((id) => ({ id, name: byId.get(id)!.name })),
      steeds.map((id) => ({ id, name: byId.get(id)!.name, kind: kindOf.get(id)! })),
    )) {
      riders.add(p.rider);
      ridden.add(p.mount);
    }
  }
  for (const c of brief.cast) {
    const f = fixed.get(c.id);
    if (f) {
      kinds.set(c.id, f);
      continue;
    }
    const ev: KindEvidence = {
      holds: evidence.holders.has(c.id),
      personPose: false,
      ridden: ridden.has(c.id),
      rides: riders.has(c.id),
    };
    const kind = kindOfAnimal(animals.get(c.id) ?? null, words(c), ev);
    kinds.set(c.id, kind);
    const stand = animals.get(c.id);
    if (stand && !stand.builtIn && kind.kind === stand.kind)
      warnings.push(
        `${c.name} is a ${stand.word}: the desk has no ${stand.word} figure, so a ${stand.kind} of its size stands in`,
      );
  }
  return { kinds, warnings };
}

/**
 * The kind of a member without a hint whose own words make it `animal` (null: a person), as the
 * SceneBlocking import reads rideo's cast: a ridden animal stays one; one that rides, holds a prop or
 * acts as a person (talks, dresses) is a person; an animal the desk has no figure for stands in as
 * the built kind nearest its size.
 */
function kindOfAnimal(
  animal: AnimalWords | null,
  c: ReturnType<typeof castWords>,
  ev: KindEvidence,
): BriefCastPlan {
  if (!animal) return { kind: humanKindOf(c), reason: 'a person' };
  // a built kind by its name ("a small_dog", as the import says it), else the animal's word
  const what = animal.builtIn ? animal.kind : animal.word;
  if (animal.builtIn && ev.ridden) return { kind: animal.kind, reason: `a ${what} another character rides` };
  if (ev.rides) return { kind: humanKindOf(c), reason: `a ${what} that rides: a person` };
  if (ev.holds) return { kind: humanKindOf(c), reason: `a ${what} that holds a prop: a person` };
  if (actsAsPerson(c)) return { kind: humanKindOf(c), reason: `a ${what} that acts as a person` };
  return animal.builtIn
    ? { kind: animal.kind, reason: `a ${what}` }
    : { kind: animal.kind, reason: `a ${what} staged as a ${animal.kind} (no ${what} figure)` };
}

/** How far a stream under a footbridge keeps from the bridge's ends (m): its banks hold the bridge. */
const BRIDGE_BANK_M = 0.6;

/**
 * Where along a footbridge's span (x) a stream of width `w` runs under it: the spot within its banks
 * (BRIDGE_BANK_M from each end) farthest from every spot of `reach` that is not on the deck (people on a
 * bank are not in the water), the middle of the span when nothing is near.
 */
function waterUnder(
  b: { x: number; z: number; span: number; width: number },
  w: number,
  reach: readonly { x: number; z: number }[],
): number {
  const lo = b.x - b.span / 2 + BRIDGE_BANK_M + w / 2;
  const hi = b.x + b.span / 2 - BRIDGE_BANK_M - w / 2;
  if (hi <= lo) return b.x;
  const off = reach.filter((p) => !(Math.abs(p.x - b.x) <= b.span / 2 && Math.abs(p.z - b.z) <= b.width / 2));
  let best = b.x;
  let room = -Infinity;
  for (let k = 0; k <= 20; k++) {
    const x = lo + ((hi - lo) * k) / 20;
    const near = Math.min(Infinity, ...off.map((p) => Math.abs(p.x - x) - w / 2));
    // the farthest from whoever stands off the deck, the middle of the span on a tie
    const score = Math.min(near, 3) - Math.abs(x - b.x) * 1e-3;
    if (score > room) {
      room = score;
      best = x;
    }
  }
  return round3(best);
}

/** A spot beside `mark` at distance `d` on the side `k` tries (right, left, behind, front), and the next ring out. */
function besideSpots(mark: RideoBlockingMark): { x: number; z: number }[] {
  const f = (mark.facingDeg * Math.PI) / 180;
  const fwd = { x: Math.sin(f), z: Math.cos(f) };
  // the figure's right hand: forward × up (x right, y up, z towards the audience)
  const right = { x: -Math.cos(f), z: Math.sin(f) };
  const out: { x: number; z: number }[] = [];
  for (const d of [PROP_OFFSET_M, PROP_OFFSET_M + 0.5, PROP_OFFSET_M + 1])
    for (const dir of [right, { x: -right.x, z: -right.z }, { x: -fwd.x, z: -fwd.z }, fwd])
      out.push({ x: mark.x + dir.x * d, z: mark.z + dir.z * d });
  return out;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** A blocking's mark as a SceneBlocking mark: its nearest SceneBlocking pose (the desk pose goes to the import's `pose` hook). */
const sceneMark = (m: {
  x: number;
  z: number;
  facingDeg: number;
  pose: string;
  toX?: number | null;
  toZ?: number | null;
}): RideoBlockingMark => ({
  x: m.x,
  z: m.z,
  facingDeg: m.facingDeg,
  pose: rideoPose(m.pose),
  toX: m.toX ?? null,
  toZ: m.toZ ?? null,
});

/** Every spot a blocking's shots put the cast on: their marks and where their walks end. */
function blockingSpots(b: BriefBlocking): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  for (const marks of Object.values(b.shots))
    for (const m of Object.values(marks)) {
      out.push({ x: m.x, z: m.z });
      if (m.toX !== null && m.toZ !== null) out.push({ x: m.toX, z: m.toZ });
    }
  return out;
}

/** The landmark id of a host's set piece (its own id, apart from the set's landmarks' `l<n>`). */
export const pieceLandmarkId = (id: string): string => `p:${id}`;

/**
 * A brief shot's continuity at the desk: `continuous` where its words open it on the last frame of the shot before it
 * (words.ts opensOnLastOf: "First frame identical to C2·S5's last"), a cut they continue by design, neither turned off
 * a jump cut nor pulled back from one nor reported as one (checks.ts jumpCut; the hiking film's round 46, C2·S6, pulled
 * back half again off C2·S5 as no turn cleared the pine: "S6 opens much wider from a different height"); else the
 * brief's.
 */
export function shotContinuity(
  s: Pick<BriefShot, 'index' | 'description' | 'action' | 'continuity'>,
): BriefShot['continuity'] {
  return s.index > 0 && opensOnLastOf(s.description, s.action) === s.index ? 'continuous' : s.continuity;
}

/** Plans a validated brief, with a host's blocking validated against it (see the module comment). */
export function planBrief(
  brief: SceneBrief,
  o: { preRollFrames?: number; units?: PlanUnits; blocking?: BriefBlocking } = {},
): BriefPlan {
  const warnings: string[] = [];
  const units = o.units ?? NO_PLAN_UNITS;
  const castById = new Map(brief.cast.map((c) => [c.id, c]));
  const elementById = new Map(brief.elements.map((e) => [e.id, e]));

  // ------------------------------------------------------------ props and who holds them
  const props: string[] = [];
  const skipped: { id: string; why: string }[] = [];
  for (const e of brief.elements) {
    if (e.kind === 'location') {
      if (e.unit)
        warnings.push(
          `${e.name}'s library unit ${pinKey(e.unit)} is ignored: the place's set is the set's own pin (set.unit)`,
        );
      continue;
    }
    if (
      e.kind === 'other' &&
      !units.props.has(e.id) &&
      !modelFor([e.name], { exclude: brief.cast.map((c) => c.name) })
    ) {
      skipped.push({
        id: e.id,
        why: 'names no built-in model (not staged: a style, or something the desk has no model of)',
      });
      continue;
    }
    props.push(e.id);
  }
  const holders = new Map<string, string>();
  for (const s of brief.shots) {
    const here = s.elementIds.filter((id) => props.includes(id) && !holders.has(id));
    if (!here.length) continue;
    const cast = shotCast(s).filter((id) => castById.has(id));
    for (const h of holdersByText(
      shotWords(s),
      cast.map((id) => ({ id, name: castById.get(id)!.name })),
      here.map((id) => ({
        id,
        name: elementById.get(id)!.name,
        words: nameWords(elementById.get(id)!.name),
      })),
    ))
      if (!holders.has(h.prop)) holders.set(h.prop, h.holder);
  }
  // holding a prop makes an animal a person, unless it carries it in its mouth
  const personHolders = new Set(
    [...holders].filter(([e]) => !MOUTH_ITEM.test(plainText(elementById.get(e)!.name))).map(([, c]) => c),
  );

  // ------------------------------------------------------------ the cast
  const { kinds, warnings: kindWarnings } = castKinds(brief, { holders: personHolders }, units.figures);
  warnings.push(...kindWarnings);
  const order: string[] = [];
  for (const s of brief.shots)
    for (const id of shotCast(s)) if (castById.has(id) && !order.includes(id)) order.push(id);
  const unstaged = brief.cast.filter((c) => !order.includes(c.id)).map((c) => c.id);
  for (const id of unstaged) warnings.push(`${castById.get(id)!.name} is in no shot: not staged`);
  for (const s of brief.shots) {
    const extra = s.layout
      .map((e) => e.castId)
      .filter((id, i, all) => !s.castIds.includes(id) && all.indexOf(id) === i);
    if (extra.length)
      warnings.push(
        `shot ${s.id} plans ${extra.map((id) => castById.get(id)!.name).join(' and ')} in its layout but not in its cast: staged in it`,
      );
  }
  const shotsIn = brief.shots.map((s) => ({
    layout: s.layout.map((e) => ({ characterId: e.castId, side: e.side, facing: e.facing })),
  }));
  const marks = openingMarks(shotsIn, order);
  // a host's blocking: the opening marks it gives stand in for the layouts' (as the host has them:
  // only the layouts' keep clear of a set unit's pieces below)
  const blocking = o.blocking ?? null;
  const given = blocking ? blockingOpeningMarks(blocking, brief, order) : null;
  if (given) for (const [id, m] of given) marks.set(id, sceneMark(m));
  // a member's mark in a shot: the blocking's, else its opening mark
  const markIn = (shotId: string, id: string): RideoBlockingMark => {
    const own = blocking?.shots[shotId]?.[id];
    return own ? sceneMark(own) : marks.get(id)!;
  };
  // a set unit's pieces: the opening marks keep clear of them (where they are first placed)
  const pieces = units.set?.info.pieces ?? [];
  if (units.set) {
    const placed: { x: number; z: number }[] = given
      ? [...given.values()].map((m) => ({ x: m.x, z: m.z }))
      : [];
    for (const [id, m] of marks) {
      if (given?.has(id)) continue;
      const at = clearOfPieces({ x: m.x, z: m.z }, pieces, placed, units.set.info.stage);
      if (at) marks.set(id, { ...m, x: at.x, z: at.z });
      else
        warnings.push(
          `${castById.get(id)!.name}'s opening mark is in or near a piece of the library set '${units.set.info.name}', with no free spot within ${RING_MAX_M} m: it stays`,
        );
      placed.push(at ?? { x: m.x, z: m.z });
    }
  }

  // ------------------------------------------------------------ the water
  // (before the props: a footbridge over it is never shorter than it and its banks)
  const locations = brief.elements.filter((e) => e.kind === 'location');
  const setUnit = units.set;
  let water: { noun: string; side: 'left' | 'right' | 'behind' | 'front' | null } | null = null;
  let waterElement: string | null = null;
  // a library set is the place: no water from the words
  if (!setUnit)
    for (const [text, element] of [
      [brief.set.description, null] as const,
      ...locations.map((e) => [`${e.name}. ${e.description}`, e.id] as const),
    ]) {
      water = waterFromWords(text);
      if (water) {
        waterElement = element;
        break;
      }
    }
  const crossed = water ? (WATER_SIZES[water.noun] ?? WATER_SIZES.pond) : null;
  // the least span of a footbridge a strip of water runs under: the water and a bank at each end
  const leastSpan = crossed?.strip ? crossed.depth + 2 * BRIDGE_BANK_M : 0;

  // ------------------------------------------------------------ where the props stand
  // a step of the cast's tallest member on two legs (of its tallest, with none): the measure a prop's length is given
  // in ("a few slow panda steps long")
  const tall = order.map((id) => {
    const kind = kinds.get(id)!.kind;
    const h = units.figures.get(id)?.heightM ?? castById.get(id)!.heightM ?? defaultActorHeight(kind);
    return { h, two: isHumanoid(kind) };
  });
  const tallest =
    Math.max(0, ...tall.filter((t) => t.two).map((t) => t.h)) || Math.max(0, ...tall.map((t) => t.h));
  const step = STEP_SHARE * (tallest || ADULT_HEIGHT_M);
  // the words about the set: a sentence of them whose subject is the prop may give its length
  const setWords = [brief.set.description, ...locations.map((e) => e.description)];
  const taken: { x: number; z: number }[] = [...marks.values()].map((m) => ({ x: m.x, z: m.z }));
  const blockingProps: z.input<typeof RideoBlockingPropSchema>[] = [];
  /** The first standing footbridge: a stream runs under it (the set, below). */
  let bridge: { x: number; z: number; span: number; width: number } | null = null;
  props.forEach((id, i) => {
    const e = elementById.get(id)!;
    const holder = holders.get(id) ?? null;
    const flies = holder ? flyerKind(`${e.name} ${e.description}`) : null;
    const unitFacts = units.props.get(id)?.info ?? null;
    const found = unitFacts
      ? null
      : modelFor(flies ? [flies] : [e.name], { exclude: brief.cast.map((c) => c.name) });
    // a built-in model nobody holds as long as its words make it (its longer side on the ground), a footbridge over
    // the water (a held one's words give its parts' lengths: "a kite with a tail two metres long")
    const said =
      found && !holder
        ? (lengthSaid(e.description, step) ??
          setWords.map((w) => lengthSaid(w, step, e.name)).find((l) => l !== null) ??
          null)
        : null;
    const dims = found?.entry.dimensions_m;
    const along = dims ? Math.max(dims[0], dims[1]) : 0;
    const isBridge = !!found?.entry.tags.includes('bridge');
    const raw = unitFacts
      ? Math.max(...unitFacts.dimensions)
      : dims
        ? (Math.max(...dims) *
            (said !== null && along > 0 ? Math.max(said, isBridge ? leastSpan : 0) : along)) /
          (along || 1)
        : 0.4;
    const size = Math.min(20, Math.max(0.05, round3(raw)));
    let at: { x: number; z: number };
    const pin = holder ? undefined : blocking?.props[id];
    if (holder) {
      const m = marks.get(holder)!;
      at = { x: m.x, z: m.z };
    } else if (pin) {
      // where the host saw it, so the marks it blocked onto it hold
      at = { x: pin.x, z: pin.z };
      taken.push(at);
    } else {
      const first = brief.shots.find((s) => s.elementIds.includes(id));
      const owner = first ? shotCast(first).find((c) => marks.has(c)) : undefined;
      const anchor: RideoBlockingMark =
        first && owner
          ? { ...markIn(first.id, owner), toX: null, toZ: null }
          : { x: 0, z: -1.5, facingDeg: 0, pose: 'stand', toX: null, toZ: null };
      const free = (p: { x: number; z: number }) =>
        taken.every((t) => Math.hypot(t.x - p.x, t.z - p.z) >= PROP_CLEARANCE_M) && clearOfAll(p, pieces);
      at = besideSpots(anchor).find(free) ?? { x: anchor.x + PROP_OFFSET_M * (i + 1), z: anchor.z };
      taken.push(at);
    }
    if (!holder && !bridge && isBridge && dims) {
      // built at `size` as its largest side
      const k = size / Math.max(...dims);
      bridge = { x: at.x, z: at.z, span: dims[0] * k, width: dims[1] * k };
    }
    blockingProps.push({
      id: `p${i + 1}`,
      elementId: id,
      ...(pin?.rotationDeg ? { rotationDeg: pin.rotationDeg } : {}),
      label: e.name.slice(0, 80),
      x: round3(at.x),
      z: round3(at.z),
      size,
      color: colorOf(e.name, e.description),
      heldBy: holder,
    });
  });

  // ------------------------------------------------------------ the set
  const placeWords = [...locations.map((e) => `${e.name}. ${e.description}`), brief.set.description].join(
    '. ',
  );
  if (setUnit && brief.set.interior !== null && brief.set.interior !== setUnit.info.interior)
    warnings.push(
      `the library set '${setUnit.info.name}' is ${setUnit.info.interior ? 'an interior' : 'outdoors'}: the brief's interior ${brief.set.interior} is not used`,
    );
  const interior = setUnit
    ? setUnit.info.interior
    : (brief.set.interior ?? interiorFromWords(placeWords) ?? false);
  const ground = setUnit ? setUnit.info.ground : groundFromWords(placeWords, interior);
  const landmarks: z.input<typeof RideoBlockingLandmarkSchema>[] = [];
  // the set holds the cast, the props and, with a host's blocking, every mark and walk's end of it
  const reach = blocking ? [...taken, ...blockingSpots(blocking)] : taken;
  const xs = reach.map((t) => t.x);
  const zs = reach.map((t) => t.z);
  const minX = Math.min(0, ...xs);
  const maxX = Math.max(0, ...xs);
  const minZ = Math.min(0, ...zs);
  const maxZ = Math.max(0, ...zs);
  let extent = { x: Math.max(Math.abs(minX), Math.abs(maxX)), z: Math.max(Math.abs(minZ), Math.abs(maxZ)) };
  if (water) {
    const size = WATER_SIZES[water.noun] ?? WATER_SIZES.pond;
    const side = water.side ?? 'behind';
    // a strip under a footbridge runs across its span (along z); else a strip (a river, the sea) runs
    // across the view behind or in front, along it on a side
    // (set in the props' forEach above, which the compiler does not follow)
    const standing = bridge as { x: number; z: number; span: number; width: number } | null;
    const under = size.strip && standing && size.depth < standing.span ? standing : null;
    const along = !!under || (size.strip && (side === 'left' || side === 'right'));
    const w = along ? size.depth : size.width;
    const d = along ? size.width : size.depth;
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const at = under
      ? { x: waterUnder(under, w, reach), z: under.z }
      : side === 'left'
        ? { x: minX - WATER_CLEARANCE_M - w / 2, z: cz }
        : side === 'right'
          ? { x: maxX + WATER_CLEARANCE_M + w / 2, z: cz }
          : side === 'front'
            ? { x: cx, z: maxZ + WATER_CLEARANCE_M + d / 2 }
            : { x: cx, z: minZ - WATER_CLEARANCE_M - d / 2 };
    landmarks.push({
      id: 'l1',
      label: water.noun,
      shape: 'water',
      x: round3(at.x),
      z: round3(at.z),
      width: w,
      depth: d,
      height: 0.5,
      elementId: waterElement,
    });
    extent = {
      x: Math.max(extent.x, Math.abs(at.x) + w / 2),
      z: Math.max(extent.z, Math.abs(at.z) + d / 2),
    };
  }
  // a host's set pieces (blocking.ts): landmarks of their model or shape, ids apart from the set's own
  // (`p:<id>`), and the set grown to hold them
  for (const p of blocking?.pieces ?? []) {
    landmarks.push({
      id: pieceLandmarkId(p.id),
      label: p.label,
      shape: p.shape,
      x: round3(p.x),
      z: round3(p.z),
      width: p.width,
      depth: p.depth,
      height: p.height,
      rotationDeg: p.rotationDeg,
      elementId: null,
      model: p.model ?? null,
    });
    const r = Math.hypot(p.width, p.depth) / 2;
    extent = { x: Math.max(extent.x, Math.abs(p.x) + r), z: Math.max(extent.z, Math.abs(p.z) + r) };
  }
  // a library set's stage is its own: it does not grow
  const width = setUnit
    ? setUnit.info.stage.width
    : Math.min(MAX_SET_M, Math.max(MIN_SET_WIDTH_M, Math.ceil(2 * (extent.x + SET_MARGIN_M))));
  const depth = setUnit
    ? setUnit.info.stage.depth
    : Math.min(MAX_SET_M, Math.max(MIN_SET_DEPTH_M, Math.ceil(2 * (extent.z + SET_MARGIN_M))));

  // ------------------------------------------------------------ the shots
  const shots = brief.shots.map((s) => {
    const m = movementOf(s.movement);
    if (!m.known)
      warnings.push(`shot ${s.id}: movement '${s.movement}' is not one the desk knows: read as static`);
    // its own framing, else the one its words name; a medium they ask the whole figure of a full shot
    // (desk/brief words.ts shotFraming)
    const framing = shotFraming(s.framing, s.description, s.action);
    return {
      id: s.id,
      index: s.index,
      durationSec: s.durationSec,
      name: `Shot ${s.index + 1}`.slice(0, 64),
      description: s.description,
      action: s.action,
      camera: { framing, movement: m.movement, lensMm: s.lensMm, move: s.move ?? m.move },
      // a camera its words stand low ("dropped to knee height": words.ts lowCameraAsked)
      ...(lowCameraAsked(s.description) ? { height: 'low' as const } : {}),
      characterIds: shotCast(s).filter((id) => castById.has(id)),
      elementIds: s.elementIds,
      layout: s.layout.map((e) => ({ characterId: e.castId, side: e.side, facing: e.facing })),
      continuity: shotContinuity(s),
    };
  });
  const castOverrides = Object.fromEntries(
    [...kinds].filter(([id]) => order.includes(id)).map(([id, k]) => [id, k.kind]),
  );
  const set: BriefPlannedSet = {
    width,
    depth,
    ground,
    interior,
    sun: plannedSun(brief),
    landmarks,
    ...(setUnit ? { unit: setUnit.pin } : {}),
  };
  const { unit: _unit, ...blockingSet } = set;
  // a host's blocking: the cast's opening marks (the brief's heights and colours are the import's own
  // for a brief) and each shot's marks, without a camera (the import solves every one)
  const cast: z.input<typeof RideoBlockingActorSchema>[] = order.map((id, i) => {
    const m = marks.get(id)!;
    return {
      id: `a${i + 1}`,
      characterId: id,
      color: ACTOR_PALETTE[i % ACTOR_PALETTE.length],
      x: m.x,
      z: m.z,
      facingDeg: m.facingDeg,
      pose: m.pose,
    };
  });
  const blockedShots: Record<string, z.input<typeof RideoBlockingShotSchema>> = {};
  if (blocking)
    for (const s of brief.shots) {
      const own = Object.entries(blocking.shots[s.id] ?? {});
      if (own.length)
        blockedShots[s.id] = {
          marks: Object.fromEntries(own.map(([id, m]) => [id, sceneMark(m)])),
          camera: null,
          spec: null,
        };
    }
  const input: z.input<typeof RideoImportInputSchema> = {
    blocking: blocking
      ? { set: blockingSet, props: blockingProps, actors: cast, shots: blockedShots }
      : { set: blockingSet, props: blockingProps },
    state: blocking ? 'ready' : 'missing',
    shots,
    characters: brief.cast
      .filter((c) => order.includes(c.id))
      .map((c) => ({
        id: c.id,
        name: c.name,
        summary: c.description,
        heightM: c.heightM,
        kind: castOverrides[c.id],
      })),
    elements: brief.elements.map((e) => ({
      id: e.id,
      name: e.name,
      kind: e.kind === 'other' ? null : e.kind,
      description: e.description,
    })),
    settings: { fps: brief.fps, width: brief.width, height: brief.height },
    castOverrides,
    clip: brief.id,
    preRollFrames: o.preRollFrames ?? 12,
    update: false,
    source: 'host',
  };
  return {
    input,
    cast: kinds,
    order,
    unstaged,
    holders,
    props,
    skipped,
    marks,
    set,
    blockingProps,
    units,
    blocking: blocking ? blockingCounts(blocking) : null,
    poses: blocking
      ? new Map(
          brief.shots.map((s) => [
            s.id,
            new Map(
              order.map((id) => [id, blocking.shots[s.id]?.[id]?.pose ?? given!.get(id)?.pose ?? 'stand']),
            ),
          ]),
        )
      : null,
    warnings,
  };
}

/** The sun a plan gives the set (the time of day's, at least 2° up). */
export function plannedSun(brief: Pick<SceneBrief, 'set'>): { azimuthDeg: number; elevationDeg: number } {
  const sun = sunOf(brief.set.timeOfDay);
  return { azimuthDeg: sun.azimuthDeg, elevationDeg: Math.max(2, sun.elevationDeg) };
}
